import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import diff, { type Difference } from 'microdiff';
import type { KnowledgeSnapshot } from '../../../../core/knowledge-prep/knowledge-prep.interfaces';
import { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type IDynamicConfigRepository,
  type ListFilterSortQuery,
  type RuleModuleKeyValue,
  type RuleSnapshotRecord,
  type SaveSnapshotAndDiffResult,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

export interface RunSandboxDraftInput {
  tenantId: string;
  moduleKey: RuleModuleKeyValue;
  entityType: string;
  entityId?: string | null;
  versionTag: string;
  baseVersion: number;
  currentPayload: Record<string, unknown>;
  proposedPayload: Record<string, unknown>;
  impactJson?: Record<string, unknown> | null;
  summaryEn: string;
  summaryKh: string;
  validFrom: Date;
  validTo?: Date | null;
  isStatutoryOverride: boolean;
  overrideJustification?: string | null;
  supersedesId?: string | null;
  requestedById: string;
}

export interface PrepareRollbackInput {
  tenantId: string;
  moduleKey: RuleModuleKeyValue;
  entityType: string;
  entityId?: string | null;
  targetSnapshotId: string;
  newVersionTag: string;
  baseVersion: number;
  currentPayload: Record<string, unknown>;
  rollbackTargetPayload: Record<string, unknown>;
  summaryEn: string;
  summaryKh: string;
  validFrom: Date;
  requestedById: string;
}

export interface SandboxPreviewResult {
  diff: Difference[];
  hasChanges: boolean;
  frozenHash: string;
  persisted: SaveSnapshotAndDiffResult;
}

@Injectable()
export class SandboxRollbackGovernanceService {
  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
    private readonly knowledgePrep: KnowledgePrepService,
  ) {}

  listSnapshots(
    tenantId: string,
    moduleKey?: RuleModuleKeyValue,
    options?: ListFilterSortQuery,
  ): Promise<RuleSnapshotRecord[]> {
    return this.repository.listSnapshots(tenantId, moduleKey, options);
  }

  computeDiff(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
  ): Difference[] {
    return diff(before, after);
  }

  computeFrozenHash(payload: Record<string, unknown>): string {
    const canonical = this.canonicalize(payload);
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
  }

  async runSandboxAndSaveSnapshot(
    input: RunSandboxDraftInput,
  ): Promise<SandboxPreviewResult> {
    if (input.isStatutoryOverride && !input.overrideJustification?.trim()) {
      throw new BadRequestException(
        'Statutory override changes require a non-empty overrideJustification for WORM governance.',
      );
    }

    if (input.validTo && input.validTo.getTime() <= input.validFrom.getTime()) {
      throw new BadRequestException('validTo must be strictly after validFrom.');
    }

    const changes = this.computeDiff(input.currentPayload, input.proposedPayload);
    const frozenHash = this.computeFrozenHash(input.proposedPayload);

    const persisted = await this.repository.saveSnapshotAndDiff({
      tenantId: input.tenantId,
      moduleKey: input.moduleKey,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      versionTag: input.versionTag,
      baseVersion: input.baseVersion,
      rulePayload: input.proposedPayload,
      proposedJson: input.proposedPayload,
      diffJson: changes,
      impactJson: {
        ...(input.impactJson ?? {}),
        diffCount: changes.length,
        ...(input.isStatutoryOverride
          ? { overrideJustification: input.overrideJustification?.trim() }
          : {}),
      },
      frozenHash,
      summaryEn: input.summaryEn,
      summaryKh: input.summaryKh,
      validFrom: input.validFrom,
      validTo: input.validTo ?? null,
      isStatutoryOverride: input.isStatutoryOverride,
      status: 'SANDBOXED',
      supersedesId: input.supersedesId ?? null,
      revertOfId: null,
      requestedById: input.requestedById,
    });

    return {
      diff: changes,
      hasChanges: changes.length > 0,
      frozenHash,
      persisted,
    };
  }

  async freezeSnapshotById(
    tenantId: string,
    snapshotId: string,
    actorUserId: string,
  ): Promise<KnowledgeSnapshot<Record<string, unknown>>> {
    const source = await this.repository.findSnapshotById(tenantId, snapshotId);
    if (!source) {
      throw new NotFoundException(`Snapshot "${snapshotId}" not found.`);
    }

    if (source.status !== 'SANDBOXED' && source.status !== 'DRAFT') {
      throw new ConflictException(
        `Snapshot "${snapshotId}" cannot be frozen from status "${source.status}" (expected SANDBOXED or DRAFT).`,
      );
    }

    const workflows =
      (await this.repository.findRulePublishWorkflowsForSnapshot?.(
        tenantId,
        source.snapshotId,
        source.changeRequestId,
      )) ?? [];

    const rejectedWorkflow = workflows.find((wf) => wf.decision === 'REJECTED');
    if (rejectedWorkflow) {
      throw new ForbiddenException(
        `Cannot freeze snapshot "${snapshotId}" because rule.publish workflow "${rejectedWorkflow.workflowId}" was REJECTED.`,
      );
    }

    const creatorId = source.createdByUserId ?? null;
    const approvedWorkflow =
      workflows.find(
        (wf) =>
          wf.decision === 'APPROVED' &&
          (!creatorId || wf.approverId !== creatorId),
      ) ?? null;

    // Four-Eyes SoD: frozenBy !== createdBy OR an APPROVED ApprovalWorkflowInstance for rule.publish.
    // Fail closed if creatorId is missing and no APPROVED rule.publish workflow exists.
    if ((!creatorId || actorUserId === creatorId) && !approvedWorkflow) {
      throw new ForbiddenException(
        'Four-Eyes SoD violation: snapshot creator cannot freeze their own snapshot without an APPROVED rule.publish workflow instance.',
      );
    }

    // Promotes SANDBOXED -> PUBLISHED (preserving isStatutoryOverride, supersedesId, revertOfId),
    // marks prior PUBLISHED snapshots SUPERSEDED (validTo = now), updates linked ChangeRequest -> PUBLISHED,
    // and appends SNAPSHOT_FROZEN WORM entry inside a single transaction.
    return this.knowledgePrep.freezeSnapshot<Record<string, unknown>>({
      tenantId,
      moduleKey: source.moduleKey,
      payload: source.rulePayload,
      validFrom: source.validFrom,
      validTo: source.validTo,
      createdBy: creatorId ?? actorUserId,
      frozenBy: actorUserId,
      snapshotId: source.snapshotId,
      isStatutoryOverride: source.isStatutoryOverride,
      supersedesId: source.supersedesId,
      revertOfId: source.revertOfId,
      approvalWorkflowId:
        approvedWorkflow?.workflowId ?? source.approvalWorkflowId ?? null,
      changeRequestId: source.changeRequestId ?? null,
      recordWormAudit: true,
    });
  }

  async prepareRollbackSnapshot(
    input: PrepareRollbackInput,
  ): Promise<SandboxPreviewResult> {
    // Forward-only rollback (D18): never deletes or mutates prior frozen snapshots.
    const targetSnapshot = await this.repository.findSnapshotById(
      input.tenantId,
      input.targetSnapshotId,
    );
    if (!targetSnapshot) {
      throw new NotFoundException(
        `Target rollback snapshot "${input.targetSnapshotId}" not found.`,
      );
    }

    if (targetSnapshot.moduleKey !== input.moduleKey) {
      throw new BadRequestException(
        `Target rollback snapshot moduleKey "${targetSnapshot.moduleKey}" does not match requested moduleKey "${input.moduleKey}".`,
      );
    }

    // Use the immutable stored rulePayload of the target snapshot when rolling back
    // so callers cannot spoof an arbitrary rollback target payload.
    const authoritativeRollbackPayload = targetSnapshot.rulePayload;
    const changes = this.computeDiff(
      input.currentPayload,
      authoritativeRollbackPayload,
    );
    const frozenHash = this.computeFrozenHash(authoritativeRollbackPayload);

    const persisted = await this.repository.saveSnapshotAndDiff({
      tenantId: input.tenantId,
      moduleKey: input.moduleKey,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      versionTag: input.newVersionTag,
      baseVersion: input.baseVersion,
      rulePayload: authoritativeRollbackPayload,
      proposedJson: authoritativeRollbackPayload,
      diffJson: changes,
      impactJson: {
        rollbackTargetSnapshotId: input.targetSnapshotId,
        diffCount: changes.length,
      },
      frozenHash,
      summaryEn: input.summaryEn,
      summaryKh: input.summaryKh,
      validFrom: input.validFrom,
      validTo: null,
      isStatutoryOverride: false,
      status: 'SANDBOXED',
      supersedesId: null,
      revertOfId: input.targetSnapshotId,
      requestedById: input.requestedById,
    });

    return {
      diff: changes,
      hasChanges: changes.length > 0,
      frozenHash,
      persisted,
    };
  }

  private canonicalize(value: unknown): string {
    if (value === null || typeof value !== 'object') {
      return JSON.stringify(value);
    }

    if (Array.isArray(value)) {
      return `[${value.map((item) => this.canonicalize(item)).join(',')}]`;
    }

    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries = keys.map(
      (key) => `${JSON.stringify(key)}:${this.canonicalize(record[key])}`,
    );
    return `{${entries.join(',')}}`;
  }
}
