import { Injectable } from '@nestjs/common';
import { Prisma, RuleModuleKey } from '@prisma/client';
import { createHash } from 'node:crypto';
import { TenantPrismaService } from '../prisma/tenant-prisma.service';
import type {
  AppendWormRecordInput,
  DryRunSandboxInput,
  DryRunVarianceReport,
  FreezeSnapshotInput,
  IDryRunSandboxHook,
  ISnapshotFreezeHook,
  IWormChainRecorderHook,
  KnowledgeSnapshot,
  WormAuditEntry,
} from './knowledge-prep.interfaces';
import diff from 'microdiff';

export const KNOWLEDGE_REPOSITORY_TOKEN = Symbol('KNOWLEDGE_REPOSITORY_TOKEN');

export interface IKnowledgeRepository
  extends IDryRunSandboxHook,
    ISnapshotFreezeHook,
    IWormChainRecorderHook {}

class DryRunRollbackSentinel extends Error {
  constructor(readonly report: DryRunVarianceReport) {
    super('DRY_RUN_ROLLBACK_SENTINEL');
    this.name = 'DryRunRollbackSentinel';
  }
}

const VALID_RULE_MODULES = new Set<string>(Object.values(RuleModuleKey));
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function resolveRuleModuleKey(raw: string): RuleModuleKey {
  const normalized = raw.trim().toUpperCase();
  if (VALID_RULE_MODULES.has(normalized)) {
    return normalized as RuleModuleKey;
  }
  return RuleModuleKey.CUSTOM_FIELDS;
}

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).sort()) {
    sorted[key] = canonicalize(record[key]);
  }
  return sorted;
}

function computeRowHash(
  prevHash: string,
  payload: Record<string, unknown>,
): string {
  const serialized = JSON.stringify(canonicalize(payload));
  return createHash('sha256')
    .update(`${prevHash}||${serialized}`, 'utf8')
    .digest('hex');
}

/**
 * Prisma-backed implementation of KnowledgePrepCore persistence hooks.
 * Executes all operations inside tenant-scoped RLS transactions via
 * `TenantPrismaService.runInTenantTransaction`.
 */
@Injectable()
export class PrismaKnowledgeRepository implements IKnowledgeRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async execute(input: DryRunSandboxInput): Promise<DryRunVarianceReport> {
    const moduleKey = resolveRuleModuleKey(input.moduleKey);
    const createdByUserId = UUID_RE.test(input.actorId) ? input.actorId : null;
    const probeHash = createHash('sha256')
      .update(JSON.stringify(canonicalize(input.proposed)), 'utf8')
      .digest('hex');

    try {
      await this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;

        const latest = await tx.knowledgeRuleSnapshot.findFirst({
          where: { tenantId: input.tenantId, moduleKey },
          orderBy: { version: 'desc' },
          select: { version: true, rulePayload: true },
        });

        const baselineObj =
          input.baseline && Object.keys(input.baseline).length > 0
            ? input.baseline
            : ((latest?.rulePayload as Record<string, unknown> | null) ?? {});

        // Exercise real DB constraints/triggers inside the transaction, then always roll back.
        await tx.knowledgeRuleSnapshot.create({
          data: {
            tenantId: input.tenantId,
            moduleKey,
            versionTag: `dryrun-${probeHash.slice(0, 8)}-${Date.now()}`,
            rulePayload: input.proposed as Prisma.InputJsonValue,
            validFrom: new Date(),
            validTo: null,
            frozenHash: probeHash,
            status: 'DRAFT',
            version: (latest?.version ?? 0) + 1,
            createdByUserId,
          },
        });

        const changes = diff(baselineObj, input.proposed);
        let addedCount = 0;
        let changedCount = 0;
        let removedCount = 0;
        for (const change of changes) {
          if (change.type === 'CREATE') addedCount += 1;
          else if (change.type === 'CHANGE') changedCount += 1;
          else if (change.type === 'REMOVE') removedCount += 1;
        }

        const report: DryRunVarianceReport = {
          moduleKey: input.moduleKey,
          hasChanges: changes.length > 0,
          changes,
          addedCount,
          changedCount,
          removedCount,
          executedAt: new Date(),
        };

        throw new DryRunRollbackSentinel(report);
      }, input.tenantId);
    } catch (err) {
      if (err instanceof DryRunRollbackSentinel) {
        return err.report;
      }
      throw err;
    }

    throw new Error('Dry-run sandbox failed to roll back transaction.');
  }

  async freeze<TPayload = Record<string, unknown>>(
    input: FreezeSnapshotInput<TPayload>,
    frozenHash: string,
  ): Promise<KnowledgeSnapshot<TPayload>> {
    const moduleKey = resolveRuleModuleKey(input.moduleKey);
    const createdByUserId = UUID_RE.test(input.createdBy)
      ? input.createdBy
      : null;

    return this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as Prisma.TransactionClient;

      const latest = await tx.knowledgeRuleSnapshot.findFirst({
        where: { tenantId: input.tenantId, moduleKey },
        orderBy: { version: 'desc' },
        select: { version: true },
      });

      const nextVersion = (latest?.version ?? 0) + 1;
      const versionTag = `v${nextVersion}-${frozenHash.slice(0, 8)}`;

      const created = await tx.knowledgeRuleSnapshot.create({
        data: {
          tenantId: input.tenantId,
          moduleKey,
          versionTag,
          rulePayload: input.payload as Prisma.InputJsonValue,
          validFrom: input.validFrom,
          validTo: input.validTo ?? null,
          frozenHash,
          status: 'PUBLISHED',
          version: nextVersion,
          createdByUserId,
          publishedAt: new Date(),
        },
      });

      return {
        snapshotId: created.snapshotId,
        tenantId: created.tenantId,
        moduleKey: created.moduleKey,
        version: created.version,
        stage: 'FREEZE',
        validFrom: created.validFrom,
        validTo: created.validTo,
        frozenHash: created.frozenHash.trim(),
        payload: created.rulePayload as Readonly<TPayload>,
        createdBy: created.createdByUserId ?? input.createdBy,
        createdAt: created.createdAt,
      };
    }, input.tenantId);
  }

  async append(input: AppendWormRecordInput): Promise<WormAuditEntry> {
    return this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as Prisma.TransactionClient;

      const prev = await tx.wormAuditLog.findFirst({
        where: { tenantId: input.tenantId },
        orderBy: { tenantSeq: 'desc' },
        select: { tenantSeq: true, rowHash: true },
      });

      const nextSeq = (prev?.tenantSeq ?? 0n) + 1n;
      const prevHash = prev?.rowHash?.trim() || '0'.repeat(64);
      const beforeAfterJson = {
        before: input.beforeState,
        after: input.afterState,
      };
      const snapshotId = UUID_RE.test(input.snapshotId)
        ? input.snapshotId
        : null;

      const rowHash = computeRowHash(prevHash, {
        tenantId: input.tenantId,
        tenantSeq: nextSeq.toString(),
        actorUserId: input.actorId,
        snapshotId,
        action: input.action,
        entityType: input.moduleKey,
        beforeAfterJson,
      });

      const created = await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          tenantSeq: nextSeq,
          actorUserId: input.actorId,
          snapshotId,
          action: input.action,
          entityType: input.moduleKey,
          entityId: snapshotId,
          beforeAfterJson: beforeAfterJson as Prisma.InputJsonValue,
          prevHash,
          rowHash,
        },
      });

      return {
        entryId: created.auditId,
        tenantId: created.tenantId,
        moduleKey: created.entityType,
        snapshotId: created.snapshotId ?? input.snapshotId,
        action: created.action,
        actorId: created.actorUserId,
        beforeState: input.beforeState,
        afterState: input.afterState,
        prevHash: created.prevHash.trim(),
        entryHash: created.rowHash.trim(),
        recordedAt: created.createdAt,
      };
    }, input.tenantId);
  }
}
