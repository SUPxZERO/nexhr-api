import type { UnitOfWork } from '../../common/types/unit-of-work';
import type { PiiPrivacyTier } from '../registry';

/**
 * Approver ADM-15 PII clearance derived from Dynamic RBAC grants.
 * Used by `loadReviewContext()` and `rehydrateReviewDiff()` to guarantee
 * Sensitive diffs are never decrypted for unauthorized reviewers.
 */
export interface ActorPiiClearance {
  readonly hasIdentityBankingPii: boolean;
  readonly hasCompensationPayrollPii: boolean;
  readonly hasPiiUnmask?: boolean;
  readonly effectiveScope?: string;
}

export type ApprovalMetricTone =
  | 'neutral'
  | 'info'
  | 'success'
  | 'warning'
  | 'danger';

export interface ApprovalReviewMetric {
  readonly labelEn: string;
  readonly labelKh: string;
  readonly value: string;
  readonly tone?: ApprovalMetricTone;
}

export interface ApprovalDiffItem {
  readonly field: string;
  readonly labelEn?: string;
  readonly labelKh?: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly redacted?: boolean;
  readonly requiredPiiTier?: PiiPrivacyTier;
}

export interface ApprovalReviewContext {
  readonly titleEn: string;
  readonly titleKh: string;
  readonly summaryEn: string;
  readonly summaryKh: string;
  readonly requesterName?: string | null;
  readonly subjectName?: string | null;
  readonly subjectEmployeeCode?: string | null;
  readonly metrics?: readonly ApprovalReviewMetric[];
  readonly warnings?: readonly string[];
  readonly beforeAfterDiff?: readonly ApprovalDiffItem[];
  readonly deepLinkPath?: string | null;
}

/**
 * Pure workflow snapshot passed to Pattern A adapters on lifecycle transitions.
 */
export interface ApprovalWorkflowRef {
  readonly workflowId: string;
  readonly tenantId: string;
  readonly actionKey: string | null;
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly targetVersion: number;
  readonly requesterId: string;
  readonly subjectUserId?: string | null;
  readonly branchId?: string | null;
  readonly departmentId?: string | null;
  readonly changeRequestId?: string | null;
  readonly currentStage: number;
  readonly totalStages: number;
  readonly decision: string;
}

export interface ApprovalDecisionMeta {
  readonly actorUserId: string;
  readonly onBehalfOfId?: string | null;
  readonly channel: string;
  readonly comment?: string | null;
  readonly revisionTargetStage?: number | null;
  readonly soloOwnerOverride?: boolean;
  readonly decidedAt: Date;
}

/**
 * Pattern A — Native Domain State Workflow Adapter.
 * Implemented by domain modules (`attendance-leave`, `payroll-compliance`,
 * `integrations`, `dynamic-config-audit`, `auth-iam`) and registered via `OnModuleInit`.
 */
export interface ApprovalEntityAdapter<
  TContext extends ApprovalReviewContext = ApprovalReviewContext,
> {
  readonly entityType: string;
  readonly actionIds: readonly string[];

  loadReviewContext(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string,
    actorClearance: ActorPiiClearance,
  ): Promise<TContext>;

  onSubmitted?(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
  ): Promise<Record<string, unknown> | void>;

  onRevisionRequested?(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown> | void>;

  onFinalApproved(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown> | void>;

  onRejected?(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown> | void>;

  onCancelled?(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown> | void>;

  onInvalidated?(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    reason: string,
  ): Promise<Record<string, unknown> | void>;
}

export interface BeforeSnapshotResult {
  readonly version: number;
  readonly snapshot: Record<string, unknown> | null;
  readonly subjectEmployeeId?: string | null;
  readonly subjectUserId?: string | null;
  readonly branchId?: string | null;
  readonly departmentId?: string | null;
}

export interface MutationExecutionContext<
  TPayload = Record<string, unknown>,
> {
  readonly entityId?: string | null;
  readonly payload: TPayload;
  readonly actorUserId: string;
  readonly approverUserId: string;
  readonly changeRequestId: string;
  readonly workflowId?: string | null;
}

export interface MutationExecutionResult {
  readonly entityId: string;
  readonly summary?: Record<string, unknown>;
}

/**
 * Pattern B — Universal Maker-Checker Mutation Executor.
 * Stages arbitrary Create/Update/Delete/Utility mutations inside `ChangeRequest`
 * and commits atomically inside the approval transaction on final sign-off.
 */
export interface MutationExecutor<TPayload = Record<string, unknown>> {
  readonly actionId: string;
  readonly entityType: string;

  loadBeforeSnapshot(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string | null,
  ): Promise<BeforeSnapshotResult>;

  execute(
    uow: UnitOfWork,
    tenantId: string,
    ctx: MutationExecutionContext<TPayload>,
  ): Promise<MutationExecutionResult>;
}

export interface RegistryHealthReport {
  readonly ok: boolean;
  readonly registeredAdapters: number;
  readonly registeredExecutors: number;
  readonly missingNativeActionIds: readonly string[];
  readonly missingEnvelopeActionIds: readonly string[];
  readonly missingRequiredActionIds: readonly string[];
}
