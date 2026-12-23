import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import diff, { type Difference } from 'microdiff';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type IDynamicConfigRepository,
  type RuleModuleKeyValue,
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
  ) {}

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

  async prepareRollbackSnapshot(
    input: PrepareRollbackInput,
  ): Promise<SandboxPreviewResult> {
    // Forward-only rollback (D18): never deletes or mutates prior frozen snapshots.
    const changes = this.computeDiff(
      input.currentPayload,
      input.rollbackTargetPayload,
    );
    const frozenHash = this.computeFrozenHash(input.rollbackTargetPayload);

    const persisted = await this.repository.saveSnapshotAndDiff({
      tenantId: input.tenantId,
      moduleKey: input.moduleKey,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      versionTag: input.newVersionTag,
      baseVersion: input.baseVersion,
      rulePayload: input.rollbackTargetPayload,
      proposedJson: input.rollbackTargetPayload,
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
