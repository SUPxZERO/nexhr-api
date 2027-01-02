import type { UnitOfWork } from '../../../../common/types/unit-of-work';

export const APPROVALS_REPOSITORY = Symbol('APPROVALS_REPOSITORY');

export type ApprovalStageMode = 'SEQ' | 'PAR_ALL' | 'PAR_ANY';
export type RevisionResumeModeValue =
  | 'RESTART_STAGE_1'
  | 'RESUME_CURRENT_STAGE';
export type MutationOperationTypeValue =
  | 'CREATE'
  | 'UPDATE'
  | 'DELETE'
  | 'UTILITY';
export type ApprovalDecisionStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'ESCALATED'
  | 'CANCELLED'
  | 'REVISION_REQUESTED'
  | 'EXPIRED'
  | 'INVALIDATED'
  | 'EDITED_AND_APPROVED';
export type ChangeRequestStatusType =
  | 'DRAFT'
  | 'SANDBOXED'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'PUBLISHED'
  | 'REJECTED'
  | 'INVALIDATED'
  | 'CANCELLED'
  | 'EXECUTION_FAILED';

export type ApprovalsInboxTab =
  | 'NEEDS_MY_ACTION'
  | 'SUBMITTED_BY_ME'
  | 'TEAM_UPCOMING'
  | 'HISTORY';

export type ApprovalScopeTier =
  | 'SELF'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'GROUP'
  | 'BRANCH'
  | 'TENANT';

export interface ApprovalStageEntity {
  readonly stageId: string;
  readonly tenantId: string;
  readonly policyId: string;
  readonly stageOrder: number;
  readonly mode: ApprovalStageMode;
  readonly quorum: number;
  readonly approverType: string;
  readonly approverRef: string;
  readonly labelEn: string | null;
  readonly labelKh: string | null;
  readonly onRevisionAction: RevisionResumeModeValue;
  readonly slaHours: number;
  readonly escalateToRef: string | null;
  readonly allowInlineEdit: boolean;
}

export interface ApprovalPolicyEntity {
  readonly policyId: string;
  readonly tenantId: string;
  readonly actionKey: string;
  readonly nameEn: string | null;
  readonly nameKh: string | null;
  readonly requireApproval: boolean;
  readonly isActive: boolean;
  readonly isLockedFloor: boolean;
  readonly ownerBypassOptional: boolean;
  readonly allowTelegramTap: boolean;
  readonly requireStepUpMfa: boolean;
  readonly conditionsJson: Record<string, unknown> | null;
  readonly fallbackChainJson: readonly string[] | null;
  readonly priority: number;
  readonly validFrom: Date;
  readonly validTo: Date | null;
  readonly version: number;
  readonly updatedAt: Date;
  readonly updatedByUserId: string | null;
  readonly stages: readonly ApprovalStageEntity[];
}

export interface ApprovalDelegationEntity {
  readonly delegationId: string;
  readonly tenantId: string;
  readonly fromUserId: string;
  readonly toUserId: string;
  readonly fromUserName?: string | null;
  readonly toUserName?: string | null;
  readonly actionKeys: readonly string[];
  readonly validFrom: Date;
  readonly validTo: Date;
  readonly isActive: boolean;
}

export interface ApprovalWorkflowEntity {
  readonly workflowId: string;
  readonly tenantId: string;
  readonly snapshotId: string | null;
  readonly changeRequestId: string | null;
  readonly actionKey: string | null;
  readonly policyId: string | null;
  readonly policyVersion: number | null;
  readonly requesterId: string;
  readonly subjectUserId: string | null;
  readonly branchId: string | null;
  readonly departmentId: string | null;
  readonly approverId: string | null;
  readonly delegatedFromId: string | null;
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly targetVersion: number;
  readonly payloadHash: string;
  readonly currentStage: number;
  readonly totalStages: number;
  readonly revisionTargetStage: number | null;
  readonly soloOwnerOverride: boolean;
  readonly stepsSnapshot: Record<string, unknown> | null;
  readonly decision: ApprovalDecisionStatus;
  readonly dueAt: Date | null;
  readonly escalateAt: Date | null;
  readonly decidedAt: Date | null;
  readonly comment: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ApprovalActionLogEntity {
  readonly actionLogId: string;
  readonly tenantId: string;
  readonly workflowId: string;
  readonly stageOrder: number;
  readonly actorUserId: string;
  readonly onBehalfOfId: string | null;
  readonly decision: ApprovalDecisionStatus;
  readonly channel: string;
  readonly comment: string | null;
  readonly wormAuditId: string | null;
  readonly decidedAt: Date;
}

export interface ChangeRequestEntity {
  readonly changeRequestId: string;
  readonly tenantId: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly actionKey: string | null;
  readonly operationType: MutationOperationTypeValue | null;
  readonly baseVersion: number;
  readonly beforeJson: Record<string, unknown> | null;
  readonly beforeHash: string | null;
  readonly proposedJson: Record<string, unknown>;
  readonly diffJson: unknown[];
  readonly sensitivePayloadEnc: string | null;
  readonly impactJson: Record<string, unknown> | null;
  readonly summaryEn: string;
  readonly summaryKh: string;
  readonly effectiveFrom: Date;
  readonly revertOfId: string | null;
  readonly status: ChangeRequestStatusType;
  readonly workflowId: string | null;
  readonly requestedById: string;
  readonly subjectEmployeeId: string | null;
  readonly artifactObjectKey: string | null;
  readonly executedAt: Date | null;
  readonly executionResultJson: Record<string, unknown> | null;
  readonly executionError: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface ActorApprovalIdentity {
  readonly userId: string;
  readonly roleNames: readonly string[];
  readonly roleIds: readonly string[];
  readonly hasSystemDefaultOwner: boolean;
  readonly employeeId: string | null;
  readonly branchId: string | null;
  readonly departmentId: string | null;
  readonly mfaEnabled: boolean;
  readonly totpSecretEnc: string | null;
}

export interface EmployeeOrgTarget {
  readonly employeeId: string | null;
  readonly userId: string | null;
  readonly fullNameEn: string | null;
  readonly fullNameKh: string | null;
  readonly branchId: string | null;
  readonly departmentId: string | null;
  readonly managerEmployeeId: string | null;
  readonly managerUserId: string | null;
  readonly secondLineManagerUserId: string | null;
  readonly departmentDefaultApproverRef: string | null;
}

export interface ApproverUserCandidate {
  readonly userId: string;
  readonly fullName: string | null;
  readonly roleNames: readonly string[];
  readonly branchId: string | null;
  readonly departmentId: string | null;
  readonly isActive: boolean;
}

export interface ApprovalStageInputRecord {
  readonly stageOrder: number;
  readonly mode: ApprovalStageMode;
  readonly quorum: number;
  readonly approverType: string;
  readonly approverRef: string;
  readonly labelEn?: string | null;
  readonly labelKh?: string | null;
  readonly onRevisionAction?: RevisionResumeModeValue;
  readonly slaHours?: number;
  readonly escalateToRef?: string | null;
  readonly allowInlineEdit?: boolean;
}

export interface UpsertApprovalPolicyRepoInput {
  readonly tenantId: string;
  readonly actionKey: string;
  readonly nameEn?: string | null;
  readonly nameKh?: string | null;
  readonly requireApproval: boolean;
  readonly isActive: boolean;
  readonly isLockedFloor: boolean;
  readonly ownerBypassOptional: boolean;
  readonly allowTelegramTap: boolean;
  readonly requireStepUpMfa: boolean;
  readonly conditionsJson?: Record<string, unknown> | null;
  readonly fallbackChainJson?: readonly string[] | null;
  readonly priority?: number;
  readonly validFrom?: Date;
  readonly validTo?: Date | null;
  readonly stages: readonly ApprovalStageInputRecord[];
  readonly actorUserId: string;
}

export interface CreateWorkflowRecordInput {
  readonly tenantId: string;
  readonly snapshotId?: string | null;
  readonly changeRequestId?: string | null;
  readonly actionKey: string;
  readonly policyId?: string | null;
  readonly policyVersion?: number | null;
  readonly requesterId: string;
  readonly subjectUserId?: string | null;
  readonly branchId?: string | null;
  readonly departmentId?: string | null;
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly targetVersion: number;
  readonly payloadHash: string;
  readonly totalStages: number;
  readonly stepsSnapshot: Record<string, unknown>;
  readonly dueAt?: Date | null;
  readonly escalateAt?: Date | null;
}

export interface CreateChangeRequestRecordInput {
  readonly tenantId: string;
  readonly entityType: string;
  readonly entityId?: string | null;
  readonly actionKey: string;
  readonly operationType: MutationOperationTypeValue;
  readonly baseVersion: number;
  readonly beforeJson: Record<string, unknown> | null;
  readonly beforeHash: string | null;
  readonly proposedJson: Record<string, unknown>;
  readonly diffJson: unknown[];
  readonly sensitivePayloadEnc: string | null;
  readonly summaryEn: string;
  readonly summaryKh: string;
  readonly requestedById: string;
  readonly subjectEmployeeId?: string | null;
  readonly status?: ChangeRequestStatusType;
}

export interface WormAuditInput {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly actorKind?: 'HUMAN' | 'SYSTEM' | 'BOT';
  readonly snapshotId?: string | null;
  readonly changeRequestId?: string | null;
  readonly workflowId?: string | null;
  readonly action: string;
  readonly entityType: string;
  readonly entityId?: string | null;
  readonly summaryEn?: string | null;
  readonly summaryKh?: string | null;
  readonly beforeAfterJson: Record<string, unknown>;
}

export interface PersistDecisionInput {
  readonly tenantId: string;
  readonly workflowId: string;
  readonly stageOrder: number;
  readonly actorUserId: string;
  readonly onBehalfOfId?: string | null;
  readonly nextDecision: ApprovalDecisionStatus;
  readonly actionDecision: ApprovalDecisionStatus;
  readonly nextStage: number;
  readonly revisionTargetStage?: number | null;
  readonly soloOwnerOverride?: boolean;
  readonly channel: string;
  readonly comment?: string | null;
  readonly dueAt?: Date | null;
  readonly escalateAt?: Date | null;
  readonly stepsSnapshot?: Record<string, unknown>;
  readonly worm: WormAuditInput;
}

export interface LockedWorkflowContext {
  readonly uow: UnitOfWork;
  readonly instance: ApprovalWorkflowEntity | null;
  readonly changeRequest: ChangeRequestEntity | null;
  readonly actionLogs: readonly ApprovalActionLogEntity[];
  readonly actorIdentity: ActorApprovalIdentity;
  readonly activeOwnerCount: number;
  findActiveDelegations(actionKey: string): Promise<ApprovalDelegationEntity[]>;
  findPolicyByAction(actionKey: string): Promise<ApprovalPolicyEntity | null>;
  getUserIdentity(userId: string): Promise<ActorApprovalIdentity>;
  persistDecisionAndWorm(input: PersistDecisionInput): Promise<{
    instance: ApprovalWorkflowEntity;
    actionLog: ApprovalActionLogEntity;
  }>;
  updateChangeRequest(
    changeRequestId: string,
    patch: {
      status?: ChangeRequestStatusType;
      workflowId?: string | null;
      executedAt?: Date | null;
      executionResultJson?: Record<string, unknown> | null;
      executionError?: string | null;
    },
  ): Promise<ChangeRequestEntity>;
}

export interface InboxQueryOptions {
  readonly tenantId: string;
  readonly actorUserId: string;
  readonly actorRoleNames: readonly string[];
  readonly actorBranchId: string | null;
  readonly actorDepartmentId: string | null;
  readonly scopeTier: ApprovalScopeTier;
  readonly tab: ApprovalsInboxTab;
  readonly q?: string;
  readonly actionKey?: string;
  readonly status?: string;
  readonly page: number;
  readonly limit: number;
}

export interface ApprovalInboxCounts {
  readonly needsMyAction: number;
  readonly submittedByMe: number;
  readonly needsRevision: number;
  readonly teamUpcoming: number;
  readonly overdue: number;
}

export interface CreateDelegationRepoInput {
  readonly tenantId: string;
  readonly fromUserId: string;
  readonly toUserId: string;
  readonly actionKeys: readonly string[];
  readonly validFrom: Date;
  readonly validTo: Date;
  readonly actorUserId: string;
}

export interface IApprovalsRepository {
  runInTransaction<T>(
    tenantId: string,
    work: (uow: UnitOfWork) => Promise<T>,
  ): Promise<T>;

  withLockedWorkflow<T>(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    work: (ctx: LockedWorkflowContext) => Promise<T>,
  ): Promise<T>;

  listActivePolicies(
    tenantId: string,
    uow?: UnitOfWork,
  ): Promise<ApprovalPolicyEntity[]>;

  findActivePoliciesForAction(
    tenantId: string,
    actionKey: string,
    uow?: UnitOfWork,
  ): Promise<ApprovalPolicyEntity[]>;

  upsertPolicyVersioned(
    input: UpsertApprovalPolicyRepoInput,
  ): Promise<ApprovalPolicyEntity>;

  createWorkflowInUow(
    uow: UnitOfWork,
    input: CreateWorkflowRecordInput,
  ): Promise<ApprovalWorkflowEntity>;

  createChangeRequestInUow(
    uow: UnitOfWork,
    input: CreateChangeRequestRecordInput,
  ): Promise<ChangeRequestEntity>;

  linkChangeRequestWorkflowInUow(
    uow: UnitOfWork,
    tenantId: string,
    changeRequestId: string,
    workflowId: string,
  ): Promise<void>;

  findWorkflowWithDetails(
    tenantId: string,
    workflowId: string,
    uow?: UnitOfWork,
  ): Promise<{
    instance: ApprovalWorkflowEntity;
    changeRequest: ChangeRequestEntity | null;
    actionLogs: ApprovalActionLogEntity[];
  } | null>;

  markWorkflowInvalidated(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    reason: string,
    changeRequestId?: string | null,
  ): Promise<void>;

  listTenantWorkflowsForInbox(
    tenantId: string,
    filter: {
      decisions?: readonly ApprovalDecisionStatus[];
      requesterId?: string;
      actionKey?: string;
      q?: string;
      take?: number;
    },
  ): Promise<ApprovalWorkflowEntity[]>;

  findActiveDelegations(
    tenantId: string,
    actionKey: string,
    uow?: UnitOfWork,
    now?: Date,
  ): Promise<ApprovalDelegationEntity[]>;

  listDelegations(
    tenantId: string,
    filter?: { userId?: string; activeOnly?: boolean },
  ): Promise<ApprovalDelegationEntity[]>;

  createDelegation(
    input: CreateDelegationRepoInput,
  ): Promise<ApprovalDelegationEntity>;

  revokeDelegation(
    tenantId: string,
    delegationId: string,
    actorUserId: string,
    isTenantAdmin: boolean,
  ): Promise<ApprovalDelegationEntity>;

  getActorIdentity(
    tenantId: string,
    userId: string,
    uow?: UnitOfWork,
  ): Promise<ActorApprovalIdentity>;

  findEmployeeOrgTarget(
    tenantId: string,
    lookup: { employeeId?: string | null; userId?: string | null },
    uow?: UnitOfWork,
  ): Promise<EmployeeOrgTarget | null>;

  findActiveUsersByRole(
    tenantId: string,
    roleName: string,
    options?: { branchId?: string | null; systemDefaultOnly?: boolean },
    uow?: UnitOfWork,
  ): Promise<ApproverUserCandidate[]>;

  findActiveUserCandidate(
    tenantId: string,
    userId: string,
    uow?: UnitOfWork,
  ): Promise<ApproverUserCandidate | null>;

  findUsersOnApprovedLeave(
    tenantId: string,
    userIds: readonly string[],
    atDate: Date,
    uow?: UnitOfWork,
  ): Promise<Set<string>>;

  appendWormAudit(input: WormAuditInput, uow?: UnitOfWork): Promise<string>;

  tryAcquireSchedulerLease(
    jobKey: string,
    holderId: string,
    ttlMs: number,
  ): Promise<boolean>;

  listActiveTenantIds(): Promise<string[]>;

  findOverdueWorkflows(
    tenantId: string,
    now: Date,
    limit: number,
  ): Promise<ApprovalWorkflowEntity[]>;

  markWorkflowEscalated(
    tenantId: string,
    workflowId: string,
    escalateMeta: {
      stageOrder: number;
      actorUserId: string;
      escalatedToRef: string | null;
      escalatedToUserIds: readonly string[];
      stepsSnapshot: Record<string, unknown>;
      nextEscalateAt: Date | null;
      reason: string;
    },
  ): Promise<ApprovalWorkflowEntity>;
}
