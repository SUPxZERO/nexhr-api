import type { UnitOfWork } from '../../../../common/types/unit-of-work';

export const DYNAMIC_CONFIG_REPOSITORY = Symbol('DYNAMIC_CONFIG_REPOSITORY');

export type SensitivityTier = 'Basic' | 'Personal' | 'Sensitive';

export type CustomFieldDataType =
  | 'STRING'
  | 'NUMBER'
  | 'BOOLEAN'
  | 'DATE'
  | 'ENUM'
  | 'ARRAY';

export type RuleModuleKeyValue =
  | 'AUTH_RBAC'
  | 'ATTENDANCE_LEAVE'
  | 'PAYROLL'
  | 'PAY_COMPONENTS'
  | 'RECRUITMENT'
  | 'APPROVAL_ROUTING'
  | 'SCHEDULING'
  | 'LEAVE_POLICY'
  | 'CUSTOM_FIELDS';

export type ChangeRequestStatusValue =
  | 'DRAFT'
  | 'SANDBOXED'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'PUBLISHED'
  | 'REJECTED'
  | 'INVALIDATED'
  | 'CANCELLED';

export type StageModeValue = 'SEQ' | 'PAR_ALL' | 'PAR_ANY';

export type ApprovalDecisionValue =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'ESCALATED'
  | 'CANCELLED'
  | 'REVISION_REQUESTED'
  | 'EXPIRED'
  | 'INVALIDATED'
  | 'EDITED_AND_APPROVED';

export type ReportScopeTier =
  | 'SELF'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'GROUP'
  | 'BRANCH'
  | 'TENANT';

export interface ReportScopeContext {
  effectiveScope: ReportScopeTier;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
}

export interface CustomFieldValidationRules {
  required?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enumValues?: string[];
  defaultValue?: unknown;
}

export interface SaveCustomFieldDefinitionInput {
  tenantId: string;
  entityType: string;
  fieldKey: string;
  labelEn: string;
  labelKh: string;
  dataType: CustomFieldDataType;
  validationJson?: CustomFieldValidationRules | null;
  sensitivity: SensitivityTier;
  version?: number;
}

export interface UpdateCustomFieldDefinitionInput {
  tenantId: string;
  fieldDefId: string;
  labelEn?: string;
  labelKh?: string;
  dataType?: CustomFieldDataType;
  validationJson?: CustomFieldValidationRules | null;
  sensitivity?: SensitivityTier;
}

export interface CustomFieldDefinitionRecord {
  fieldDefId: string;
  tenantId: string;
  entityType: string;
  fieldKey: string;
  labelEn: string;
  labelKh: string;
  dataType: CustomFieldDataType;
  validationJson: CustomFieldValidationRules | null;
  sensitivity: SensitivityTier;
  version: number;
  createdAt: Date;
}

export interface ApprovalStageInput {
  stageOrder: number;
  mode: StageModeValue;
  quorum: number;
  approverType: string;
  approverRef: string;
  slaHours?: number;
  escalateToRef?: string | null;
  allowInlineEdit?: boolean;
}

export interface UpsertWorkflowPolicyInput {
  tenantId: string;
  actionKey: string;
  requireApproval: boolean;
  allowTelegramTap?: boolean;
  requireStepUpMfa?: boolean;
  conditionsJson?: Record<string, unknown> | null;
  priority?: number;
  validFrom?: Date;
  validTo?: Date | null;
  stages: ApprovalStageInput[];
  actorUserId?: string;
}

export interface ApprovalStageRecord {
  stageId: string;
  tenantId: string;
  policyId: string;
  stageOrder: number;
  mode: StageModeValue;
  quorum: number;
  approverType: string;
  approverRef: string;
  slaHours: number;
  escalateToRef: string | null;
  allowInlineEdit: boolean;
}

export interface ApprovalPolicyRecord {
  policyId: string;
  tenantId: string;
  actionKey: string;
  requireApproval: boolean;
  allowTelegramTap: boolean;
  requireStepUpMfa: boolean;
  conditionsJson: Record<string, unknown> | null;
  priority: number;
  validFrom: Date;
  validTo: Date | null;
  version: number;
}

export interface ApprovalDelegationRecord {
  delegationId: string;
  tenantId: string;
  fromUserId: string;
  toUserId: string;
  actionKeys: string[];
  validFrom: Date;
  validTo: Date;
  isActive: boolean;
}

export interface WorkflowDagRecord {
  policy: ApprovalPolicyRecord;
  stages: ApprovalStageRecord[];
  activeDelegations: ApprovalDelegationRecord[];
}

export interface ApprovalWorkflowInstanceRecord {
  workflowId: string;
  tenantId: string;
  snapshotId: string | null;
  changeRequestId: string | null;
  actionKey?: string | null;
  policyId?: string | null;
  policyVersion?: number | null;
  requesterId: string;
  subjectUserId?: string | null;
  branchId?: string | null;
  departmentId?: string | null;
  approverId: string | null;
  delegatedFromId: string | null;
  targetEntityType: string;
  targetEntityId: string;
  targetVersion: number;
  payloadHash: string;
  currentStage: number;
  totalStages: number;
  revisionTargetStage?: number | null;
  soloOwnerOverride?: boolean;
  stepsSnapshot: Record<string, unknown> | null;
  decision: ApprovalDecisionValue;
  dueAt: Date | null;
  escalateAt: Date | null;
  decidedAt: Date | null;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWorkflowInstanceInput {
  tenantId: string;
  snapshotId?: string | null;
  changeRequestId?: string | null;
  actionKey?: string | null;
  policyId?: string | null;
  policyVersion?: number | null;
  requesterId: string;
  subjectUserId?: string | null;
  branchId?: string | null;
  departmentId?: string | null;
  targetEntityType: string;
  targetEntityId: string;
  targetVersion: number;
  payloadHash: string;
  totalStages: number;
  revisionTargetStage?: number | null;
  stepsSnapshot?: Record<string, unknown> | null;
  dueAt?: Date | null;
  escalateAt?: Date | null;
}

export interface ApprovalActionLogRecord {
  actionLogId: string;
  tenantId: string;
  workflowId: string;
  stageOrder: number;
  actorUserId: string;
  onBehalfOfId: string | null;
  decision: ApprovalDecisionValue;
  channel: string;
  comment: string | null;
  wormAuditId: string | null;
  decidedAt: Date;
}

export interface RecordWorkflowDecisionInput {
  tenantId: string;
  workflowId: string;
  stageOrder: number;
  actorUserId: string;
  onBehalfOfId?: string | null;
  nextDecision: ApprovalDecisionValue;
  actionDecision: ApprovalDecisionValue;
  nextStage: number;
  channel?: string;
  comment?: string | null;
  wormAuditId?: string | null;
  soloOwnerOverride?: boolean;
}

export interface RecordWorkflowDecisionResult {
  instance: ApprovalWorkflowInstanceRecord;
  actionLog: ApprovalActionLogRecord;
}

export interface ActorApprovalRoles {
  roleNames: string[];
  roleIds: string[];
  hasSystemDefaultOwner?: boolean;
}

export interface UserOrgScopeRecord {
  userId: string;
  employeeId: string | null;
  branchId: string | null;
  departmentId: string | null;
}

export interface StageVoteSummary {
  distinctApprovalCount: number;
  votedActorIds: string[];
  votedOnBehalfOfIds: string[];
}

export interface ActorStepUpMfaState {
  mfaEnabled: boolean;
  totpSecretEnc: string | null;
}

export interface LockedApprovalDecisionPort {
  readonly instance: ApprovalWorkflowInstanceRecord | null;
  readonly actorRoles: ActorApprovalRoles;
  getStageVoteSummary(stageOrder: number): Promise<StageVoteSummary>;
  findWorkflowDag(actionKey: string): Promise<WorkflowDagRecord | null>;
  findActiveDelegations?(actionKey: string): Promise<ApprovalDelegationRecord[]>;
  countActiveOwners?(): Promise<number>;
  getActorMfaState?(): Promise<ActorStepUpMfaState | null>;
  getUserRoles(userId: string): Promise<ActorApprovalRoles>;
  getRequesterOrgScope?(requesterId: string): Promise<UserOrgScopeRecord | null>;
  persistDecisionAndWorm(params: {
    worm: AppendWormAuditEntryInput;
    decision: Omit<RecordWorkflowDecisionInput, 'wormAuditId'>;
  }): Promise<RecordWorkflowDecisionResult>;
}

export interface SaveSnapshotAndDiffInput {
  tenantId: string;
  moduleKey: RuleModuleKeyValue;
  entityType: string;
  entityId?: string | null;
  versionTag: string;
  baseVersion: number;
  rulePayload: Record<string, unknown>;
  proposedJson: Record<string, unknown>;
  diffJson: unknown[];
  impactJson?: Record<string, unknown> | null;
  frozenHash: string;
  summaryEn: string;
  summaryKh: string;
  validFrom: Date;
  validTo?: Date | null;
  isStatutoryOverride: boolean;
  status: ChangeRequestStatusValue;
  supersedesId?: string | null;
  revertOfId?: string | null;
  requestedById: string;
}

export interface ChangeRequestRecord {
  changeRequestId: string;
  tenantId: string;
  entityType: string;
  entityId: string | null;
  baseVersion: number;
  proposedJson: Record<string, unknown>;
  diffJson: unknown[];
  impactJson: Record<string, unknown> | null;
  summaryEn: string;
  summaryKh: string;
  effectiveFrom: Date;
  revertOfId: string | null;
  status: ChangeRequestStatusValue;
  workflowId: string | null;
  requestedById: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface RuleSnapshotRecord {
  snapshotId: string;
  tenantId: string;
  moduleKey: RuleModuleKeyValue;
  entityType?: string;
  versionTag: string;
  rulePayload: Record<string, unknown>;
  validFrom: Date;
  validTo: Date | null;
  frozenHash: string;
  isStatutoryOverride: boolean;
  status: string;
  supersedesId: string | null;
  revertOfId: string | null;
  sandboxDiffJson: unknown[] | null;
  version: number;
  createdAt: Date;
  createdByUserId?: string | null;
  approvedByUserId?: string | null;
  approvalWorkflowId?: string | null;
  changeRequestId?: string | null;
}

export interface SaveSnapshotAndDiffResult {
  changeRequest: ChangeRequestRecord;
  snapshot: RuleSnapshotRecord;
}

export interface AppendWormAuditEntryInput {
  tenantId: string;
  actorUserId: string;
  actorKind?: 'HUMAN' | 'SYSTEM' | 'BOT';
  snapshotId?: string | null;
  changeRequestId?: string | null;
  workflowId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  isStatutoryOverride?: boolean;
  summaryEn?: string | null;
  summaryKh?: string | null;
  beforeAfterJson: Record<string, unknown>;
}

export interface WormAuditEntryRecord {
  auditId: string;
  tenantId: string;
  tenantSeq: string;
  actorUserId: string;
  actorKind: string;
  snapshotId: string | null;
  changeRequestId: string | null;
  workflowId: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  isStatutoryOverride: boolean;
  summaryEn: string | null;
  summaryKh: string | null;
  beforeAfterJson: Record<string, unknown>;
  prevHash: string;
  rowHash: string;
  createdAt: Date;
}

export interface WormChainDbVerificationRow {
  isValid: boolean;
  totalRows: number;
  headHash?: string | null;
  brokenAuditId: string | null;
  reason: string;
}

export interface ListWormAuditLogsQuery {
  tenantId: string;
  q?: string;
  dateFrom?: string;
  dateTo?: string;
  entityType?: string;
  action?: string;
  actorUserId?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  cursor?: string;
  page?: number;
  limit: number;
  includeFacets?: boolean;
}

export interface ExportWormAuditLogsQuery {
  tenantId: string;
  q?: string;
  dateFrom?: string;
  dateTo?: string;
  entityType?: string;
  action?: string;
  actorUserId?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  maxRows: number;
}

export interface ExportWormAuditLogsRepositoryResult {
  items: WormAuditEntryRecord[];
  chainHeadHash: string;
}

export interface ListFacetBucket {
  value: string;
  count: number;
}

export interface ListPageInfo {
  nextCursor: string | null;
  hasNextPage: boolean;
  limit: number;
  total?: number;
}

export interface PaginatedWormAuditLogsResult {
  items: WormAuditEntryRecord[];
  pageInfo: ListPageInfo;
  facets?: Record<string, ListFacetBucket[]>;
}

export interface ListFilterSortQuery {
  q?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
}

export interface SavedFilterViewRecord {
  viewId: string;
  tenantId: string;
  ownerUserId: string;
  entityKey: string;
  nameEn: string;
  nameKh: string;
  queryJson: Record<string, unknown>;
  columnsJson: Record<string, unknown> | unknown[] | null;
  isShared: boolean;
  isDefault: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateSavedFilterViewInput {
  tenantId: string;
  ownerUserId: string;
  entityKey: string;
  nameEn: string;
  nameKh: string;
  queryJson: Record<string, unknown>;
  columnsJson?: Record<string, unknown> | unknown[] | null;
  isShared?: boolean;
  isDefault?: boolean;
}

export interface UpdateSavedFilterViewInput {
  tenantId: string;
  viewId: string;
  entityKey?: string;
  nameEn?: string;
  nameKh?: string;
  queryJson?: Record<string, unknown>;
  columnsJson?: Record<string, unknown> | unknown[] | null;
  isShared?: boolean;
  isDefault?: boolean;
}

export interface FeatureFlagRecord {
  flagId: string;
  tenantId: string;
  branchId: string | null;
  flagKey: string;
  enabled: boolean;
  configJson: Record<string, unknown> | null;
  description: string | null;
  updatedAt: Date;
}

export interface UpsertFeatureFlagInput {
  tenantId: string;
  flagKey: string;
  branchId?: string | null;
  enabled: boolean;
  configJson?: Record<string, unknown> | null;
  description?: string | null;
  actorUserId: string;
}

export interface FreezeSnapshotInUowInput {
  tenantId: string;
  snapshotId: string;
  actorUserId: string;
  workflowId: string;
  changeRequestId?: string | null;
}

export interface FreezeSnapshotInUowResult {
  snapshotId: string;
  moduleKey: string;
  versionTag: string;
  version: number;
  status: string;
  frozenHash: string;
  alreadyPublished: boolean;
  supersededSnapshotIds: string[];
  cappedSnapshotIds: string[];
}

export interface RejectSnapshotInUowInput {
  tenantId: string;
  snapshotId: string;
  actorUserId: string;
  workflowId: string;
  changeRequestId?: string | null;
  comment?: string | null;
}

export type LayoutSurface = 'sidebar' | 'dashboard';

export interface RoleLayoutPreferenceRecord {
  layoutId: string;
  tenantId: string;
  roleId: string | null;
  userId: string | null;
  surface: LayoutSurface;
  layoutJson: Record<string, unknown>;
  isLocked?: boolean;
  updatedAt: Date;
}

export interface UpsertRoleLayoutPreferenceInput {
  tenantId: string;
  surface: LayoutSurface;
  roleId?: string | null;
  userId?: string | null;
  layoutJson: Record<string, unknown>;
  isLocked?: boolean;
}

export interface DeleteRoleLayoutPreferenceInput {
  tenantId: string;
  surface: LayoutSurface;
  roleId?: string | null;
  userId?: string | null;
}

export type AllowedReportEntity =
  | 'employees'
  | 'attendance_punches'
  | 'daily_attendance_summaries'
  | 'leave_requests'
  | 'payroll_cycles'
  | 'worm_audit_logs'
  | 'change_requests'
  | 'custom_field_definitions'
  | 'job_requisitions'
  | 'candidate_applications';

export interface ReadOnlyReportQueryInput {
  tenantId: string;
  entity: AllowedReportEntity;
  selectFields: string[];
  filters?: Record<string, unknown>;
  orderBy?: { field: string; direction: 'asc' | 'desc' };
  limit: number;
  offset: number;
  scopeContext?: ReportScopeContext;
}

export interface ReadOnlyReportQueryResult {
  entity: AllowedReportEntity;
  rows: Record<string, unknown>[];
  limit: number;
  offset: number;
  returnedCount: number;
}

export interface IDynamicConfigRepository {
  listCustomFieldDefinitions(
    tenantId: string,
    entityType?: string,
    options?: ListFilterSortQuery,
  ): Promise<CustomFieldDefinitionRecord[]>;

  findCustomFieldDefinitionById(
    tenantId: string,
    fieldDefId: string,
  ): Promise<CustomFieldDefinitionRecord | null>;

  saveCustomFieldDefinition(
    input: SaveCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord>;

  updateCustomFieldDefinition(
    input: UpdateCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord>;

  findWorkflowDag(
    actionKey: string,
    tenantId?: string,
  ): Promise<WorkflowDagRecord | null>;

  findActiveDelegations?(
    tenantId: string,
    actionKey: string,
  ): Promise<ApprovalDelegationRecord[]>;

  countActiveOwners?(tenantId: string): Promise<number>;

  upsertWorkflowPolicy(
    input: UpsertWorkflowPolicyInput,
  ): Promise<WorkflowDagRecord>;

  listPendingApprovals(
    tenantId: string,
    options?: ListFilterSortQuery,
    scopeContext?: ReportScopeContext,
  ): Promise<ApprovalWorkflowInstanceRecord[]>;

  getUserOrgScope?(
    tenantId: string,
    userId: string,
  ): Promise<UserOrgScopeRecord | null>;

  findWorkflowInstanceById(
    tenantId: string,
    workflowId: string,
  ): Promise<ApprovalWorkflowInstanceRecord | null>;

  createWorkflowInstance(
    input: CreateWorkflowInstanceInput,
  ): Promise<ApprovalWorkflowInstanceRecord>;

  countStageApprovals(
    tenantId: string,
    workflowId: string,
    stageOrder: number,
  ): Promise<number>;

  getStageVoteSummary?(
    tenantId: string,
    workflowId: string,
    stageOrder: number,
  ): Promise<StageVoteSummary>;

  getActorApprovalContext?(
    tenantId: string,
    userId: string,
  ): Promise<ActorApprovalRoles>;

  getUserMfaState?(
    tenantId: string,
    userId: string,
  ): Promise<ActorStepUpMfaState | null>;

  executeLockedApprovalDecision?<T>(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    work: (port: LockedApprovalDecisionPort) => Promise<T>,
  ): Promise<T>;

  recordWorkflowDecision(
    input: RecordWorkflowDecisionInput,
  ): Promise<RecordWorkflowDecisionResult>;

  listSnapshots(
    tenantId: string,
    moduleKey?: RuleModuleKeyValue,
    options?: ListFilterSortQuery,
  ): Promise<RuleSnapshotRecord[]>;

  findSnapshotById(
    tenantId: string,
    snapshotId: string,
  ): Promise<RuleSnapshotRecord | null>;

  findRulePublishWorkflowsForSnapshot?(
    tenantId: string,
    snapshotId: string,
    changeRequestId?: string | null,
  ): Promise<ApprovalWorkflowInstanceRecord[]>;

  saveSnapshotAndDiff(
    input: SaveSnapshotAndDiffInput,
  ): Promise<SaveSnapshotAndDiffResult>;

  listWormAuditLogs(
    query: ListWormAuditLogsQuery,
  ): Promise<PaginatedWormAuditLogsResult>;

  listWormAuditLogsForExport?(
    query: ExportWormAuditLogsQuery,
  ): Promise<ExportWormAuditLogsRepositoryResult>;

  listAllWormAuditLogsForVerify(
    tenantId: string,
  ): Promise<WormAuditEntryRecord[]>;

  verifyWormAuditChainDb(
    tenantId: string,
  ): Promise<WormChainDbVerificationRow>;

  appendWormAuditEntry(
    input: AppendWormAuditEntryInput,
  ): Promise<WormAuditEntryRecord>;

  executeReadOnlyReportQuery(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReadOnlyReportQueryResult>;

  listSavedFilterViews?(
    tenantId: string,
    userId: string,
    entityKey?: string,
  ): Promise<SavedFilterViewRecord[]>;

  findSavedFilterViewById?(
    tenantId: string,
    viewId: string,
  ): Promise<SavedFilterViewRecord | null>;

  createSavedFilterView?(
    input: CreateSavedFilterViewInput,
  ): Promise<SavedFilterViewRecord>;

  updateSavedFilterView?(
    input: UpdateSavedFilterViewInput,
  ): Promise<SavedFilterViewRecord>;

  deleteSavedFilterView?(tenantId: string, viewId: string): Promise<void>;

  listFeatureFlags?(
    tenantId: string,
    branchId?: string,
  ): Promise<FeatureFlagRecord[]>;

  upsertFeatureFlagWithAudit?(
    input: UpsertFeatureFlagInput,
  ): Promise<FeatureFlagRecord>;

  findRoleLayoutPreferences?(
    tenantId: string,
    surface: LayoutSurface,
    userId: string,
    roleIds: string[],
  ): Promise<RoleLayoutPreferenceRecord[]>;

  upsertRoleLayoutPreference?(
    input: UpsertRoleLayoutPreferenceInput,
  ): Promise<RoleLayoutPreferenceRecord>;

  deleteRoleLayoutPreference?(
    input: DeleteRoleLayoutPreferenceInput,
  ): Promise<{ deleted: boolean }>;

  findSnapshotByIdInUow?(
    uow: UnitOfWork,
    tenantId: string,
    snapshotId: string,
  ): Promise<RuleSnapshotRecord | null>;

  freezeSnapshotInUow?(
    uow: UnitOfWork,
    input: FreezeSnapshotInUowInput,
  ): Promise<FreezeSnapshotInUowResult>;

  rejectSnapshotInUow?(
    uow: UnitOfWork,
    input: RejectSnapshotInUowInput,
  ): Promise<void>;

  findCustomFieldDefinitionByIdInUow?(
    uow: UnitOfWork,
    tenantId: string,
    fieldDefId: string,
  ): Promise<CustomFieldDefinitionRecord | null>;

  saveCustomFieldDefinitionInUow?(
    uow: UnitOfWork,
    input: SaveCustomFieldDefinitionInput & {
      actorUserId?: string;
      workflowId?: string | null;
      changeRequestId?: string | null;
    },
  ): Promise<CustomFieldDefinitionRecord>;

  updateCustomFieldDefinitionInUow?(
    uow: UnitOfWork,
    input: UpdateCustomFieldDefinitionInput & {
      actorUserId?: string;
      workflowId?: string | null;
      changeRequestId?: string | null;
    },
  ): Promise<CustomFieldDefinitionRecord>;

  findFeatureFlagInUow?(
    uow: UnitOfWork,
    tenantId: string,
    flagIdOrKey: string,
    branchId?: string | null,
  ): Promise<FeatureFlagRecord | null>;

  upsertFeatureFlagWithAuditInUow?(
    uow: UnitOfWork,
    input: UpsertFeatureFlagInput & {
      workflowId?: string | null;
      changeRequestId?: string | null;
    },
  ): Promise<FeatureFlagRecord>;
}
