import type {
  ApprovalActionLogEntity,
  ApprovalDecisionStatus,
  ApprovalDelegationEntity,
  ApprovalPolicyEntity,
  ApprovalStageEntity,
  ApprovalStageMode,
  ApprovalWorkflowEntity,
  ChangeRequestEntity,
  ChangeRequestStatusType,
  MutationOperationTypeValue,
  RevisionResumeModeValue,
} from '../interfaces/approvals.repository.interface';

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function toOptionalDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return toDate(value);
}

export function mapApprovalStageRow(
  row: Record<string, unknown>,
): ApprovalStageEntity {
  return {
    stageId: String(row.stageId),
    tenantId: String(row.tenantId),
    policyId: String(row.policyId),
    stageOrder: Number(row.stageOrder),
    mode: String(row.mode) as ApprovalStageMode,
    quorum: Number(row.quorum),
    approverType: String(row.approverType),
    approverRef: String(row.approverRef),
    labelEn: row.labelEn == null ? null : String(row.labelEn),
    labelKh: row.labelKh == null ? null : String(row.labelKh),
    onRevisionAction: (row.onRevisionAction == null
      ? 'RESTART_STAGE_1'
      : String(row.onRevisionAction)) as RevisionResumeModeValue,
    slaHours: Number(row.slaHours ?? 24),
    escalateToRef: row.escalateToRef == null ? null : String(row.escalateToRef),
    allowInlineEdit: Boolean(row.allowInlineEdit),
  };
}

export function mapApprovalPolicyRow(
  row: Record<string, unknown>,
  stages: readonly ApprovalStageEntity[],
): ApprovalPolicyEntity {
  const rawFallback = row.fallbackChainJson;
  const fallbackChainJson = Array.isArray(rawFallback)
    ? rawFallback.map((item) => String(item))
    : null;

  return {
    policyId: String(row.policyId),
    tenantId: String(row.tenantId),
    actionKey: String(row.actionKey),
    nameEn: row.nameEn == null ? null : String(row.nameEn),
    nameKh: row.nameKh == null ? null : String(row.nameKh),
    requireApproval: Boolean(row.requireApproval),
    isActive: row.isActive === undefined ? true : Boolean(row.isActive),
    isLockedFloor: Boolean(row.isLockedFloor),
    ownerBypassOptional:
      row.ownerBypassOptional === undefined
        ? true
        : Boolean(row.ownerBypassOptional),
    allowTelegramTap: Boolean(row.allowTelegramTap),
    requireStepUpMfa: Boolean(row.requireStepUpMfa),
    conditionsJson:
      (row.conditionsJson as Record<string, unknown> | null) ?? null,
    fallbackChainJson,
    priority: Number(row.priority ?? 100),
    validFrom: toDate(row.validFrom),
    validTo: toOptionalDate(row.validTo),
    version: Number(row.version ?? 1),
    updatedAt: row.updatedAt ? toDate(row.updatedAt) : toDate(row.validFrom),
    updatedByUserId:
      row.updatedByUserId == null ? null : String(row.updatedByUserId),
    stages: [...stages].sort((a, b) => a.stageOrder - b.stageOrder),
  };
}

export function mapApprovalDelegationRow(
  row: Record<string, unknown>,
): ApprovalDelegationEntity {
  const fromUser = row.fromUser as Record<string, unknown> | undefined;
  const toUser = row.toUser as Record<string, unknown> | undefined;
  return {
    delegationId: String(row.delegationId),
    tenantId: String(row.tenantId),
    fromUserId: String(row.fromUserId),
    toUserId: String(row.toUserId),
    fromUserName:
      fromUser?.email != null ? String(fromUser.email) : undefined,
    toUserName: toUser?.email != null ? String(toUser.email) : undefined,
    actionKeys: Array.isArray(row.actionKeys)
      ? row.actionKeys.map((k) => String(k))
      : [],
    validFrom: toDate(row.validFrom),
    validTo: toDate(row.validTo),
    isActive: Boolean(row.isActive),
  };
}

export function mapApprovalWorkflowRow(
  row: Record<string, unknown>,
): ApprovalWorkflowEntity {
  return {
    workflowId: String(row.workflowId),
    tenantId: String(row.tenantId),
    snapshotId: row.snapshotId == null ? null : String(row.snapshotId),
    changeRequestId:
      row.changeRequestId == null ? null : String(row.changeRequestId),
    actionKey: row.actionKey == null ? null : String(row.actionKey),
    policyId: row.policyId == null ? null : String(row.policyId),
    policyVersion: row.policyVersion == null ? null : Number(row.policyVersion),
    requesterId: String(row.requesterId),
    subjectUserId: row.subjectUserId == null ? null : String(row.subjectUserId),
    branchId: row.branchId == null ? null : String(row.branchId),
    departmentId: row.departmentId == null ? null : String(row.departmentId),
    approverId: row.approverId == null ? null : String(row.approverId),
    delegatedFromId:
      row.delegatedFromId == null ? null : String(row.delegatedFromId),
    targetEntityType: String(row.targetEntityType),
    targetEntityId: String(row.targetEntityId),
    targetVersion: Number(row.targetVersion ?? 1),
    payloadHash: String(row.payloadHash ?? '').trim(),
    currentStage: Number(row.currentStage ?? 1),
    totalStages: Number(row.totalStages ?? 1),
    revisionTargetStage:
      row.revisionTargetStage == null ? null : Number(row.revisionTargetStage),
    soloOwnerOverride: Boolean(row.soloOwnerOverride ?? false),
    stepsSnapshot:
      (row.stepsSnapshot as Record<string, unknown> | null) ?? null,
    decision: String(row.decision) as ApprovalDecisionStatus,
    dueAt: toOptionalDate(row.dueAt),
    escalateAt: toOptionalDate(row.escalateAt),
    decidedAt: toOptionalDate(row.decidedAt),
    comment: row.comment == null ? null : String(row.comment),
    createdAt: toDate(row.createdAt),
    updatedAt: toDate(row.updatedAt),
  };
}

export function mapApprovalActionLogRow(
  row: Record<string, unknown>,
): ApprovalActionLogEntity {
  return {
    actionLogId: String(row.actionLogId),
    tenantId: String(row.tenantId),
    workflowId: String(row.workflowId),
    stageOrder: Number(row.stageOrder),
    actorUserId: String(row.actorUserId),
    onBehalfOfId: row.onBehalfOfId == null ? null : String(row.onBehalfOfId),
    decision: String(row.decision) as ApprovalDecisionStatus,
    channel: String(row.channel ?? 'WEB'),
    comment: row.comment == null ? null : String(row.comment),
    wormAuditId: row.wormAuditId == null ? null : String(row.wormAuditId),
    decidedAt: toDate(row.decidedAt),
  };
}

export function mapChangeRequestRow(
  row: Record<string, unknown>,
): ChangeRequestEntity {
  return {
    changeRequestId: String(row.changeRequestId),
    tenantId: String(row.tenantId),
    entityType: String(row.entityType),
    entityId: row.entityId == null ? null : String(row.entityId),
    actionKey: row.actionKey == null ? null : String(row.actionKey),
    operationType:
      row.operationType == null
        ? null
        : (String(row.operationType) as MutationOperationTypeValue),
    baseVersion: Number(row.baseVersion ?? 1),
    beforeJson: (row.beforeJson as Record<string, unknown> | null) ?? null,
    beforeHash: row.beforeHash == null ? null : String(row.beforeHash).trim(),
    proposedJson: (row.proposedJson as Record<string, unknown>) ?? {},
    diffJson: Array.isArray(row.diffJson) ? row.diffJson : [],
    sensitivePayloadEnc:
      row.sensitivePayloadEnc == null ? null : String(row.sensitivePayloadEnc),
    impactJson: (row.impactJson as Record<string, unknown> | null) ?? null,
    summaryEn: String(row.summaryEn ?? ''),
    summaryKh: String(row.summaryKh ?? ''),
    effectiveFrom: toDate(row.effectiveFrom),
    revertOfId: row.revertOfId == null ? null : String(row.revertOfId),
    status: String(row.status) as ChangeRequestStatusType,
    workflowId: row.workflowId == null ? null : String(row.workflowId),
    requestedById: String(row.requestedById),
    subjectEmployeeId:
      row.subjectEmployeeId == null ? null : String(row.subjectEmployeeId),
    artifactObjectKey:
      row.artifactObjectKey == null ? null : String(row.artifactObjectKey),
    executedAt: toOptionalDate(row.executedAt),
    executionResultJson:
      (row.executionResultJson as Record<string, unknown> | null) ?? null,
    executionError:
      row.executionError == null ? null : String(row.executionError),
    createdAt: toDate(row.createdAt),
    updatedAt: toDate(row.updatedAt),
  };
}
