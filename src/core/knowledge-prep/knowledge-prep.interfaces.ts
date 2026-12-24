import type { Difference } from 'microdiff';

/**
 * 6-stage KnowledgePrepCore lifecycle:
 *   Define -> Create -> Rule -> Freeze -> Execute -> Record
 */
export type KnowledgePrepStage =
  | 'DEFINE'
  | 'CREATE'
  | 'RULE'
  | 'FREEZE'
  | 'EXECUTE'
  | 'RECORD';

export interface KnowledgeSnapshot<TPayload = Record<string, unknown>> {
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly version: number;
  readonly stage: KnowledgePrepStage;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly frozenHash: string;
  readonly payload: Readonly<TPayload>;
  readonly createdBy: string;
  readonly createdAt: Date;
  readonly versionTag?: string;
  readonly status?: string;
  readonly isStatutoryOverride?: boolean;
  readonly supersedesId?: string | null;
  readonly revertOfId?: string | null;
  readonly approvedBy?: string | null;
  readonly approvalWorkflowId?: string | null;
  readonly publishedAt?: Date | null;
}

export interface DryRunVarianceReport {
  readonly moduleKey: string;
  readonly hasChanges: boolean;
  readonly changes: readonly Difference[];
  readonly addedCount: number;
  readonly changedCount: number;
  readonly removedCount: number;
  readonly executedAt: Date;
}

export interface WormAuditEntry {
  readonly entryId: string;
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly snapshotId: string;
  readonly action: string;
  readonly actorId: string;
  readonly beforeState: Readonly<Record<string, unknown>> | null;
  readonly afterState: Readonly<Record<string, unknown>> | null;
  readonly prevHash: string;
  readonly entryHash: string;
  readonly recordedAt: Date;
}

export interface DryRunSandboxInput {
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly baseline: Record<string, unknown>;
  readonly proposed: Record<string, unknown>;
  readonly actorId: string;
}

export interface FreezeSnapshotInput<TPayload = Record<string, unknown>> {
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly payload: TPayload;
  readonly validFrom: Date;
  readonly validTo?: Date | null;
  readonly createdBy: string;
  readonly snapshotId?: string;
  readonly frozenBy?: string;
  readonly isStatutoryOverride?: boolean;
  readonly supersedesId?: string | null;
  readonly revertOfId?: string | null;
  readonly approvalWorkflowId?: string | null;
  readonly changeRequestId?: string | null;
  readonly recordWormAudit?: boolean;
}

export interface AppendWormRecordInput {
  readonly tenantId: string;
  readonly moduleKey: string;
  readonly snapshotId: string;
  readonly action: string;
  readonly actorId: string;
  readonly actorKind?: 'HUMAN' | 'SYSTEM' | 'BOT';
  readonly changeRequestId?: string | null;
  readonly workflowId?: string | null;
  readonly entityId?: string | null;
  readonly isStatutoryOverride?: boolean;
  readonly summaryEn?: string | null;
  readonly summaryKh?: string | null;
  readonly beforeState: Record<string, unknown> | null;
  readonly afterState: Record<string, unknown> | null;
}

export interface IDryRunSandboxHook {
  execute(input: DryRunSandboxInput): Promise<DryRunVarianceReport>;
}

export interface ISnapshotFreezeHook {
  freeze<TPayload = Record<string, unknown>>(
    input: FreezeSnapshotInput<TPayload>,
    frozenHash: string,
  ): Promise<KnowledgeSnapshot<TPayload>>;
}

export interface IWormChainRecorderHook {
  append(input: AppendWormRecordInput): Promise<WormAuditEntry>;
}
