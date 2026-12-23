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

export interface CustomFieldValidationRules {
  required?: boolean;
  min?: number;
  max?: number;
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

export type AllowedReportEntity =
  | 'employees'
  | 'attendance_punches'
  | 'daily_attendance_summaries'
  | 'leave_requests'
  | 'payroll_cycles'
  | 'worm_audit_logs'
  | 'change_requests'
  | 'custom_field_definitions';

export interface ReadOnlyReportQueryInput {
  tenantId: string;
  entity: AllowedReportEntity;
  selectFields: string[];
  filters?: Record<string, string | number | boolean | null>;
  orderBy?: { field: string; direction: 'asc' | 'desc' };
  limit: number;
  offset: number;
}

export interface ReadOnlyReportQueryResult {
  entity: AllowedReportEntity;
  rows: Record<string, unknown>[];
  limit: number;
  offset: number;
  returnedCount: number;
}

export interface IDynamicConfigRepository {
  saveCustomFieldDefinition(
    input: SaveCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord>;

  findWorkflowDag(
    actionKey: string,
    tenantId?: string,
  ): Promise<WorkflowDagRecord | null>;

  saveSnapshotAndDiff(
    input: SaveSnapshotAndDiffInput,
  ): Promise<SaveSnapshotAndDiffResult>;

  appendWormAuditEntry(
    input: AppendWormAuditEntryInput,
  ): Promise<WormAuditEntryRecord>;

  executeReadOnlyReportQuery(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReadOnlyReportQueryResult>;
}
