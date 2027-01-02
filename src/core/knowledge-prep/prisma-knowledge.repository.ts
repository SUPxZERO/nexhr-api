import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, RuleModuleKey } from '@prisma/client';
import { createHash } from 'node:crypto';
import diff from 'microdiff';
import { TenantPrismaService } from '../prisma/tenant-prisma.service';
import {
  KNOWLEDGE_REPOSITORY_TOKEN,
  type FrozenRuleContext,
  type IKnowledgeRepository,
  type RuleExecutionTraceRecord,
} from '../rule-engine/rule-engine.interfaces';
import type {
  AppendWormRecordInput,
  DryRunSandboxInput,
  DryRunVarianceReport,
  FreezeSnapshotInput,
  KnowledgeSnapshot,
  WormAuditEntry,
} from './knowledge-prep.interfaces';

export { KNOWLEDGE_REPOSITORY_TOKEN, type IKnowledgeRepository };

class DryRunRollbackSentinel extends Error {
  constructor(readonly report: DryRunVarianceReport) {
    super('DRY_RUN_ROLLBACK_SENTINEL');
    this.name = 'DryRunRollbackSentinel';
  }
}

const VALID_RULE_MODULES = new Set<string>(Object.values(RuleModuleKey));
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GENESIS_HASH = '0'.repeat(64);

const DEFAULT_MODULE_RULE_PAYLOADS: Readonly<
  Record<RuleModuleKey, Readonly<Record<string, unknown>>>
> = {
  AUTH_RBAC: {
    denyPrecedence: true,
    forbidSensitiveWildcards: true,
    defaultScope: 'SELF',
  },
  ATTENDANCE_LEAVE: {
    debounceSeconds: 120,
    nightWindowStart: '22:00',
    nightWindowEnd: '05:00',
    dayOtMultiplier: 1.5,
    nightOtMultiplier: 2.0,
  },
  PAYROLL: {
    divisorDays: 26,
    seniorityDaysPerYear: 15,
    fdcMinSeverancePct: 0.05,
  },
  PAY_COMPONENTS: {
    defaultCurrency: 'KHR',
  },
  RECRUITMENT: {
    w_det: 0.45,
    w_bm25: 0.3,
    w_sem: 0.25,
    tier_cutoffs: { A: 85, B: 70, C: 50 },
  },
  APPROVAL_ROUTING: {
    enforceFourEyes: true,
    defaultSlaHours: 24,
  },
  SCHEDULING: {
    defaultGraceMinutes: 15,
    defaultRoundingMinutes: 5,
  },
  LEAVE_POLICY: {
    annualLeaveQuotaDays: 18,
    tenureBonusEveryYears: 3,
    maternityLeaveDays: 90,
    specialLeaveMaxDays: 7,
  },
  CUSTOM_FIELDS: {
    strictValidation: true,
  },
};

export function resolveRuleModuleKey(raw: string): RuleModuleKey {
  const normalized = raw.trim().replace(/[\s-]+/g, '_').toUpperCase();
  if (VALID_RULE_MODULES.has(normalized)) {
    return normalized as RuleModuleKey;
  }
  return RuleModuleKey.CUSTOM_FIELDS;
}

const MAX_CANONICAL_DEPTH = 64;
const FORBIDDEN_CANONICAL_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

function canonicalize(
  value: unknown,
  depth = 0,
  ancestors = new WeakSet<object>(),
): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth > MAX_CANONICAL_DEPTH) {
    throw new Error(
      `Canonical payload exceeds maximum nesting depth (${MAX_CANONICAL_DEPTH}).`,
    );
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (ancestors.has(value)) {
    throw new Error('Circular reference detected in canonical payload.');
  }
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => canonicalize(item, depth + 1, ancestors));
    }
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of Object.keys(record).sort()) {
      if (FORBIDDEN_CANONICAL_KEYS.has(key)) {
        throw new Error(
          `Forbidden key "${key}" rejected in canonical payload.`,
        );
      }
      sorted[key] = canonicalize(record[key], depth + 1, ancestors);
    }
    return sorted;
  } finally {
    ancestors.delete(value);
  }
}

function computeCanonicalSha256(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonicalize(value)), 'utf8')
    .digest('hex');
}

function isRulePublishWorkflow(row: {
  targetEntityType: string;
  stepsSnapshot: Prisma.JsonValue | null;
}): boolean {
  if (row.targetEntityType === 'rule.publish') {
    return true;
  }
  if (
    row.stepsSnapshot &&
    typeof row.stepsSnapshot === 'object' &&
    !Array.isArray(row.stepsSnapshot)
  ) {
    const snap = row.stepsSnapshot as Record<string, unknown>;
    if (snap.actionKey === 'rule.publish') {
      return true;
    }
  }
  return false;
}

/**
 * Prisma-backed implementation of the unified `IKnowledgeRepository`.
 * Executes all operations inside tenant-scoped RLS transactions via
 * `TenantPrismaService.runInTenantTransaction`.
 */
@Injectable()
export class PrismaKnowledgeRepository implements IKnowledgeRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async findActiveSnapshot(
    tenantId: string,
    moduleKey: string,
    at: Date = new Date(),
    fallbackPayload?: Readonly<Record<string, unknown>>,
  ): Promise<FrozenRuleContext> {
    const resolvedModuleKey = resolveRuleModuleKey(moduleKey);

    if (UUID_RE.test(tenantId)) {
      const published = await this.tenantPrisma.runInTenantTransaction(
        async (txRaw) => {
          const tx = txRaw as Prisma.TransactionClient;
          return tx.knowledgeRuleSnapshot.findFirst({
            where: {
              tenantId,
              moduleKey: resolvedModuleKey,
              status: { in: ['PUBLISHED', 'FROZEN'] },
              validFrom: { lte: at },
              OR: [{ validTo: null }, { validTo: { gt: at } }],
            },
            orderBy: [{ version: 'desc' }, { validFrom: 'desc' }],
          });
        },
        tenantId,
      );

      if (published) {
        const rulesPayload =
          published.rulePayload &&
          typeof published.rulePayload === 'object' &&
          !Array.isArray(published.rulePayload)
            ? (published.rulePayload as Readonly<Record<string, unknown>>)
            : {};

        return {
          snapshotId: published.snapshotId,
          tenantId: published.tenantId,
          moduleKey: published.moduleKey,
          frozenHash: published.frozenHash.trim(),
          validFrom: published.validFrom,
          validTo: published.validTo,
          rulesPayload,
          metadata: {
            versionTag: published.versionTag,
            version: published.version,
            status: published.status,
            isStatutoryOverride: published.isStatutoryOverride,
            source: 'PUBLISHED_SNAPSHOT',
          },
        };
      }
    }

    const effectiveFallback =
      fallbackPayload ?? DEFAULT_MODULE_RULE_PAYLOADS[resolvedModuleKey] ?? {};
    const fallbackHash = computeCanonicalSha256({
      tenantId,
      moduleKey: resolvedModuleKey,
      payload: effectiveFallback,
    });

    return {
      snapshotId: `fallback:${tenantId}:${resolvedModuleKey}`,
      tenantId,
      moduleKey: resolvedModuleKey,
      frozenHash: fallbackHash,
      validFrom: new Date(0),
      validTo: null,
      rulesPayload: effectiveFallback,
      metadata: {
        source: 'DETERMINISTIC_FALLBACK',
        isFallback: true,
      },
    };
  }

  async saveExecutionTraces(
    traces: readonly RuleExecutionTraceRecord[],
  ): Promise<void> {
    const persistable = traces.filter(
      (t) => UUID_RE.test(t.tenantId) && UUID_RE.test(t.snapshotId),
    );
    if (persistable.length === 0) {
      return;
    }

    const byTenant = new Map<string, RuleExecutionTraceRecord[]>();
    for (const trace of persistable) {
      const bucket = byTenant.get(trace.tenantId) ?? [];
      bucket.push(trace);
      byTenant.set(trace.tenantId, bucket);
    }

    for (const [tenantId, tenantTraces] of byTenant.entries()) {
      await this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
        const tx = txRaw as Prisma.TransactionClient;

        const bySnapshot = new Map<string, RuleExecutionTraceRecord[]>();
        for (const t of tenantTraces) {
          const list = bySnapshot.get(t.snapshotId) ?? [];
          list.push(t);
          bySnapshot.set(t.snapshotId, list);
        }

        for (const [snapshotId, snapTraces] of bySnapshot.entries()) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${snapshotId} || ':trace_seq', 0))`;

          const agg = await tx.ruleExecutionTrace.aggregate({
            where: { tenantId, snapshotId },
            _max: { traceSeq: true },
          });
          let nextSeq = (agg._max.traceSeq ?? 0) + 1;

          await tx.ruleExecutionTrace.createMany({
            data: snapTraces.map((t) => {
              const seq = nextSeq;
              nextSeq += 1;
              const targetRecordId =
                t.actorId && UUID_RE.test(t.actorId)
                  ? t.actorId
                  : UUID_RE.test(t.traceId)
                    ? t.traceId
                    : snapshotId;
              return {
                snapshotId,
                traceSeq: seq,
                tenantId,
                moduleKey: resolveRuleModuleKey(t.moduleKey),
                targetRecordId,
                factsSummary: {
                  traceId: t.traceId,
                  frozenHash: t.frozenHash,
                  actorId: t.actorId ?? null,
                } as Prisma.InputJsonValue,
                filterVerdict: 'EXECUTED',
                rankPosition: t.rankedCount,
                explainJson: {
                  stageTimingsMs: { ...t.stageTimingsMs },
                  ruleMatchesCount: t.ruleMatchesCount,
                  filteredCount: t.filteredCount,
                  rankedCount: t.rankedCount,
                } as Prisma.InputJsonValue,
                executedAt: t.executedAt,
              };
            }),
          });
        }
      }, tenantId);
    }
  }

  async execute(input: DryRunSandboxInput): Promise<DryRunVarianceReport> {
    if (!UUID_RE.test(input.tenantId)) {
      throw new BadRequestException(
        'Valid tenant UUID is required for dry-run sandbox.',
      );
    }
    const moduleKey = resolveRuleModuleKey(input.moduleKey);
    const createdByUserId = UUID_RE.test(input.actorId) ? input.actorId : null;
    const probeHash = computeCanonicalSha256(input.proposed);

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
    if (!UUID_RE.test(input.tenantId)) {
      throw new BadRequestException(
        'Valid tenant UUID is required to freeze a knowledge snapshot.',
      );
    }
    if (input.snapshotId && !UUID_RE.test(input.snapshotId)) {
      throw new BadRequestException(
        'Valid snapshot UUID is required when promoting an existing snapshot.',
      );
    }
    const freezerRaw = input.frozenBy ?? input.createdBy;
    const freezerUserId = UUID_RE.test(freezerRaw) ? freezerRaw : null;
    if (input.recordWormAudit && !freezerUserId) {
      throw new BadRequestException(
        'Valid actor UUID (frozenBy or createdBy) is required when recordWormAudit is enabled.',
      );
    }

    return this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as Prisma.TransactionClient;
      const now = new Date();

      if (input.snapshotId) {
        await tx.$queryRaw`
          SELECT snapshot_id
            FROM knowledge_rule_snapshots
           WHERE tenant_id = ${input.tenantId}::uuid
             AND snapshot_id = ${input.snapshotId}::uuid
           FOR UPDATE
        `;

        const source = await tx.knowledgeRuleSnapshot.findFirst({
          where: {
            tenantId: input.tenantId,
            snapshotId: input.snapshotId,
          },
        });
        if (!source) {
          throw new NotFoundException(
            `Snapshot "${input.snapshotId}" not found.`,
          );
        }

        if (source.status !== 'SANDBOXED' && source.status !== 'DRAFT') {
          throw new ConflictException(
            `Snapshot "${input.snapshotId}" cannot be frozen from status "${source.status}" (expected SANDBOXED or DRAFT).`,
          );
        }

        // Locate linked ChangeRequest (by explicit changeRequestId, entityId=snapshotId, impactJson.snapshotId, or effectiveFrom+revertOfId)
        let linkedChangeRequest = input.changeRequestId
          ? await tx.changeRequest.findFirst({
              where: {
                tenantId: input.tenantId,
                changeRequestId: input.changeRequestId,
              },
            })
          : null;

        if (!linkedChangeRequest) {
          const candidates = await tx.changeRequest.findMany({
            where: {
              tenantId: input.tenantId,
              status: {
                in: ['SANDBOXED', 'DRAFT', 'PENDING_APPROVAL', 'APPROVED'],
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 25,
          });

          linkedChangeRequest =
            candidates.find((cr) => {
              if (cr.entityId === source.snapshotId) {
                return true;
              }
              if (
                cr.impactJson &&
                typeof cr.impactJson === 'object' &&
                !Array.isArray(cr.impactJson) &&
                (cr.impactJson as Record<string, unknown>).snapshotId ===
                  source.snapshotId
              ) {
                return true;
              }
              return false;
            }) ??
            candidates.find(
              (cr) =>
                cr.effectiveFrom.getTime() === source.validFrom.getTime() &&
                (cr.revertOfId ?? null) === (source.revertOfId ?? null) &&
                computeCanonicalSha256(cr.proposedJson) ===
                  source.frozenHash.trim(),
            ) ??
            null;
        }

        // Check ApprovalWorkflowInstance for rule.publish
        const workflowTargets = [
          source.snapshotId,
          ...(linkedChangeRequest
            ? [linkedChangeRequest.changeRequestId]
            : []),
        ];
        const workflows = await tx.approvalWorkflowInstance.findMany({
          where: {
            tenantId: input.tenantId,
            OR: [
              { snapshotId: source.snapshotId },
              { targetEntityId: { in: workflowTargets } },
              ...(linkedChangeRequest
                ? [{ changeRequestId: linkedChangeRequest.changeRequestId }]
                : []),
            ],
          },
          orderBy: { createdAt: 'desc' },
        });

        const rulePublishWorkflows = workflows.filter((wf) =>
          isRulePublishWorkflow(wf),
        );
        const rejectedWorkflow = rulePublishWorkflows.find(
          (wf) => wf.decision === 'REJECTED',
        );
        if (rejectedWorkflow) {
          throw new ForbiddenException(
            `Cannot freeze snapshot "${source.snapshotId}" because rule.publish workflow "${rejectedWorkflow.workflowId}" was REJECTED.`,
          );
        }

        const creatorId =
          source.createdByUserId ?? linkedChangeRequest?.requestedById ?? null;
        const approvedWorkflow =
          rulePublishWorkflows.find(
            (wf) =>
              wf.decision === 'APPROVED' &&
              (!creatorId || wf.approverId !== creatorId),
          ) ?? null;

        // Enforce Four-Eyes SoD: frozenBy !== createdBy OR an APPROVED ApprovalWorkflowInstance for rule.publish
        if (creatorId && freezerRaw === creatorId && !approvedWorkflow) {
          throw new ForbiddenException(
            'Four-Eyes SoD violation: snapshot creator cannot freeze their own snapshot without an APPROVED rule.publish workflow instance.',
          );
        }

        // Serialize concurrent freeze promotions for the same (tenantId, moduleKey)
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId} || ':' || ${source.moduleKey} || ':snapshot_freeze', 0))`;

        const priorPublished = await tx.knowledgeRuleSnapshot.findMany({
          where: {
            tenantId: input.tenantId,
            moduleKey: source.moduleKey,
            status: { in: ['PUBLISHED', 'FROZEN'] },
            snapshotId: { not: source.snapshotId },
          },
          orderBy: { version: 'desc' },
          select: { snapshotId: true, validFrom: true, validTo: true },
        });

        const { supersededIds, cappedIds } =
          await this.reconcilePriorPublishedSnapshotsInTx(
            tx,
            input.tenantId,
            priorPublished,
            source.validFrom,
            now,
          );

        const effectiveFrozenHash = computeCanonicalSha256(source.rulePayload);
        const preservedSupersedesId =
          source.supersedesId ??
          input.supersedesId ??
          priorPublished[0]?.snapshotId ??
          null;
        const resolvedWorkflowId =
          input.approvalWorkflowId ??
          approvedWorkflow?.workflowId ??
          source.approvalWorkflowId ??
          null;

        const promoted = await tx.knowledgeRuleSnapshot.update({
          where: { snapshotId: source.snapshotId },
          data: {
            status: 'PUBLISHED',
            frozenHash: effectiveFrozenHash,
            isStatutoryOverride: source.isStatutoryOverride,
            supersedesId: preservedSupersedesId,
            revertOfId: source.revertOfId,
            approvedByUserId: freezerUserId ?? source.approvedByUserId,
            approvalWorkflowId: resolvedWorkflowId,
            publishedAt: now,
          },
        });

        if (linkedChangeRequest) {
          await tx.changeRequest.update({
            where: { changeRequestId: linkedChangeRequest.changeRequestId },
            data: {
              status: 'PUBLISHED',
              ...(resolvedWorkflowId ? { workflowId: resolvedWorkflowId } : {}),
            },
          });
        }

        if (input.recordWormAudit && freezerUserId) {
          await tx.wormAuditLog.create({
            data: {
              tenantId: input.tenantId,
              actorUserId: freezerUserId,
              actorKind: 'HUMAN',
              snapshotId: promoted.snapshotId,
              changeRequestId: linkedChangeRequest?.changeRequestId ?? null,
              workflowId: resolvedWorkflowId,
              action: 'SNAPSHOT_FROZEN',
              entityType: promoted.moduleKey,
              entityId: promoted.snapshotId,
              isStatutoryOverride: promoted.isStatutoryOverride,
              beforeAfterJson: {
                before: {
                  snapshotId: source.snapshotId,
                  status: source.status,
                  supersededSnapshotIds: supersededIds,
                  cappedSnapshotIds: cappedIds,
                  changeRequestId:
                    linkedChangeRequest?.changeRequestId ?? null,
                  changeRequestStatus: linkedChangeRequest?.status ?? null,
                },
                after: {
                  snapshotId: promoted.snapshotId,
                  status: promoted.status,
                  frozenHash: promoted.frozenHash.trim(),
                  version: promoted.version,
                  isStatutoryOverride: promoted.isStatutoryOverride,
                  supersedesId: promoted.supersedesId,
                  revertOfId: promoted.revertOfId,
                  changeRequestStatus: linkedChangeRequest ? 'PUBLISHED' : null,
                },
              } as Prisma.InputJsonValue,
            },
          });
        }

        return {
          snapshotId: promoted.snapshotId,
          tenantId: promoted.tenantId,
          moduleKey: promoted.moduleKey,
          version: promoted.version,
          versionTag: promoted.versionTag,
          stage: 'FREEZE',
          status: promoted.status,
          validFrom: promoted.validFrom,
          validTo: promoted.validTo,
          frozenHash: promoted.frozenHash.trim(),
          payload: promoted.rulePayload as Readonly<TPayload>,
          isStatutoryOverride: promoted.isStatutoryOverride,
          supersedesId: promoted.supersedesId,
          revertOfId: promoted.revertOfId,
          createdBy: promoted.createdByUserId ?? input.createdBy,
          approvedBy: promoted.approvedByUserId,
          approvalWorkflowId: promoted.approvalWorkflowId,
          publishedAt: promoted.publishedAt,
          createdAt: promoted.createdAt,
        };
      }

      // Direct mint mode (when no existing SANDBOXED snapshotId is supplied)
      const moduleKey = resolveRuleModuleKey(input.moduleKey);
      const createdByUserId = UUID_RE.test(input.createdBy)
        ? input.createdBy
        : null;

      // Serialize concurrent version allocations & superseding for (tenantId, moduleKey)
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${input.tenantId} || ':' || ${moduleKey} || ':snapshot_freeze', 0))`;

      const priorPublished = await tx.knowledgeRuleSnapshot.findMany({
        where: {
          tenantId: input.tenantId,
          moduleKey,
          status: { in: ['PUBLISHED', 'FROZEN'] },
        },
        orderBy: { version: 'desc' },
        select: { snapshotId: true, validFrom: true, validTo: true },
      });

      const { supersededIds: directSupersededIds, cappedIds: directCappedIds } =
        await this.reconcilePriorPublishedSnapshotsInTx(
          tx,
          input.tenantId,
          priorPublished,
          input.validFrom,
          now,
        );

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
          isStatutoryOverride: input.isStatutoryOverride ?? false,
          supersedesId:
            input.supersedesId ?? priorPublished[0]?.snapshotId ?? null,
          revertOfId: input.revertOfId ?? null,
          approvalWorkflowId: input.approvalWorkflowId ?? null,
          status: 'PUBLISHED',
          version: nextVersion,
          createdByUserId,
          approvedByUserId: freezerUserId,
          publishedAt: now,
        },
      });

      if (input.recordWormAudit && freezerUserId) {
        await tx.wormAuditLog.create({
          data: {
            tenantId: input.tenantId,
            actorUserId: freezerUserId,
            actorKind: 'HUMAN',
            snapshotId: created.snapshotId,
            changeRequestId: null,
            workflowId: created.approvalWorkflowId,
            action: 'SNAPSHOT_FROZEN',
            entityType: created.moduleKey,
            entityId: created.snapshotId,
            isStatutoryOverride: created.isStatutoryOverride,
            beforeAfterJson: {
              before: {
                supersededSnapshotIds: directSupersededIds,
                cappedSnapshotIds: directCappedIds,
              },
              after: {
                snapshotId: created.snapshotId,
                status: created.status,
                frozenHash: created.frozenHash.trim(),
                version: created.version,
                isStatutoryOverride: created.isStatutoryOverride,
                supersedesId: created.supersedesId,
                revertOfId: created.revertOfId,
              },
            } as Prisma.InputJsonValue,
          },
        });
      }

      return {
        snapshotId: created.snapshotId,
        tenantId: created.tenantId,
        moduleKey: created.moduleKey,
        version: created.version,
        versionTag: created.versionTag,
        stage: 'FREEZE',
        status: created.status,
        validFrom: created.validFrom,
        validTo: created.validTo,
        frozenHash: created.frozenHash.trim(),
        payload: created.rulePayload as Readonly<TPayload>,
        isStatutoryOverride: created.isStatutoryOverride,
        supersedesId: created.supersedesId,
        revertOfId: created.revertOfId,
        createdBy: created.createdByUserId ?? input.createdBy,
        approvedBy: created.approvedByUserId,
        approvalWorkflowId: created.approvalWorkflowId,
        publishedAt: created.publishedAt,
        createdAt: created.createdAt,
      };
    }, input.tenantId);
  }

  async append(input: AppendWormRecordInput): Promise<WormAuditEntry> {
    if (!UUID_RE.test(input.tenantId)) {
      throw new BadRequestException(
        'Valid tenant UUID is required for WORM audit entry.',
      );
    }
    if (!UUID_RE.test(input.actorId)) {
      throw new BadRequestException(
        'Valid actor UUID is required for WORM audit entry.',
      );
    }

    return this.tenantPrisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as Prisma.TransactionClient;
      const beforeAfterJson = {
        before: input.beforeState,
        after: input.afterState,
      };
      const snapshotId = UUID_RE.test(input.snapshotId)
        ? input.snapshotId
        : null;
      const entityId =
        input.entityId && UUID_RE.test(input.entityId)
          ? input.entityId
          : snapshotId;

      // Delegate tenant_seq, prev_hash, and row_hash strictly to PostgreSQL BEFORE INSERT trigger
      // compute_worm_audit_hash_chain() under pg_advisory_xact_lock.
      const created = await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorId,
          actorKind: input.actorKind ?? 'HUMAN',
          snapshotId,
          changeRequestId:
            input.changeRequestId && UUID_RE.test(input.changeRequestId)
              ? input.changeRequestId
              : null,
          workflowId:
            input.workflowId && UUID_RE.test(input.workflowId)
              ? input.workflowId
              : null,
          action: input.action,
          entityType: input.moduleKey,
          entityId,
          isStatutoryOverride: input.isStatutoryOverride ?? false,
          summaryEn: input.summaryEn ?? null,
          summaryKh: input.summaryKh ?? null,
          beforeAfterJson: beforeAfterJson as Prisma.InputJsonValue,
        },
      });

      const prevHash = created.prevHash?.trim() || GENESIS_HASH;
      const entryHash =
        created.rowHash?.trim() ||
        computeCanonicalSha256({
          prevHash,
          tenantId: created.tenantId,
          action: created.action,
          beforeAfterJson,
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
        prevHash,
        entryHash,
        recordedAt: created.createdAt,
      };
    }, input.tenantId);
  }

  /**
   * Reconciles prior PUBLISHED/FROZEN snapshots when activating a new snapshot at `effectiveValidFrom`.
   *
   * - Immediate or backdated activation (`effectiveValidFrom <= now`): marks prior active
   *   snapshots `SUPERSEDED` with `validTo = now`.
   * - Future-dated activation (`effectiveValidFrom > now`): preserves currently active
   *   earlier snapshots as `PUBLISHED` and caps their `validTo = effectiveValidFrom` so
   *   zero blackout window occurs during `[now, effectiveValidFrom)`, while satisfying the
   *   GiST `[)` half-open non-overlapping validity range constraint. Any previously scheduled
   *   future snapshots starting at or after `effectiveValidFrom` are marked `SUPERSEDED`.
   */
  private async reconcilePriorPublishedSnapshotsInTx(
    tx: Prisma.TransactionClient,
    tenantId: string,
    priorPublished: Array<{
      snapshotId: string;
      validFrom?: Date | null;
      validTo?: Date | null;
    }>,
    effectiveValidFrom: Date,
    now: Date,
  ): Promise<{ supersededIds: string[]; cappedIds: string[] }> {
    if (priorPublished.length === 0) {
      return { supersededIds: [], cappedIds: [] };
    }

    if (effectiveValidFrom.getTime() <= now.getTime()) {
      const ids = priorPublished.map((p) => p.snapshotId);
      await tx.knowledgeRuleSnapshot.updateMany({
        where: {
          tenantId,
          snapshotId: { in: ids },
        },
        data: {
          status: 'SUPERSEDED',
          validTo: now,
        },
      });
      return { supersededIds: ids, cappedIds: [] };
    }

    const cappedIds: string[] = [];
    const overlappingFuture: Array<{ snapshotId: string; validFrom: Date }> =
      [];

    for (const prior of priorPublished) {
      const priorStartMs =
        prior.validFrom instanceof Date ? prior.validFrom.getTime() : null;
      const priorEndMs =
        prior.validTo instanceof Date ? prior.validTo.getTime() : null;

      if (
        priorStartMs !== null &&
        priorStartMs >= effectiveValidFrom.getTime()
      ) {
        overlappingFuture.push({
          snapshotId: prior.snapshotId,
          validFrom: prior.validFrom!,
        });
      } else if (
        priorEndMs === null ||
        priorEndMs > effectiveValidFrom.getTime()
      ) {
        cappedIds.push(prior.snapshotId);
      }
    }

    if (cappedIds.length > 0) {
      await tx.knowledgeRuleSnapshot.updateMany({
        where: {
          tenantId,
          snapshotId: { in: cappedIds },
        },
        data: {
          validTo: effectiveValidFrom,
        },
      });
    }

    const supersededIds: string[] = [];
    for (const futureSnap of overlappingFuture) {
      await tx.knowledgeRuleSnapshot.update({
        where: { snapshotId: futureSnap.snapshotId },
        data: {
          status: 'SUPERSEDED',
          validTo: futureSnap.validFrom,
        },
      });
      supersededIds.push(futureSnap.snapshotId);
    }

    return { supersededIds, cappedIds };
  }
}
