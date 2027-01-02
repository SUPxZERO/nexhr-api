import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { authenticator } from 'otplib';
import {
  ApprovalRegistryService,
  computeChangedFields,
  type ApprovalDecisionMeta,
  type ApprovalDiffItem,
  type ApprovalEntityAdapter,
  type ApprovalWorkflowRef,
  type SensitivePayloadBag,
} from '../../../core/approvals';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import {
  getActionNode,
  isMandatoryApprovalFloor,
} from '../../../core/registry';
import type {
  ApprovalPolicyEntity,
  ApprovalWorkflowEntity,
  LockedWorkflowContext,
  MutationOperationTypeValue,
} from '../data-access/interfaces/approvals.repository.interface';
import { DEFAULT_APPROVAL_FALLBACK_CHAIN } from './approval-conditions.util';
import type { FrozenStageSnapshot } from './approver-fallback-resolver.service';

const totpVerifier = authenticator.clone({ window: 1 });
const STEP_UP_TOTP_REPLAY_TTL_MS = 90_000;
const MAX_STEP_UP_TOTP_REPLAY_ENTRIES = 5_000;
const usedStepUpTotpCodes = new Map<string, number>();
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function claimStepUpTotpCode(
  userId: string,
  code: string,
  nowMs: number = Date.now(),
): boolean {
  const normalizedCode = code.trim();
  if (!normalizedCode) {
    return false;
  }
  const key = `${userId.trim().toLowerCase()}:${normalizedCode}`;
  const existing = usedStepUpTotpCodes.get(key);
  if (existing !== undefined && existing > nowMs) {
    return false;
  }
  usedStepUpTotpCodes.set(key, nowMs + STEP_UP_TOTP_REPLAY_TTL_MS);
  if (usedStepUpTotpCodes.size > MAX_STEP_UP_TOTP_REPLAY_ENTRIES) {
    for (const [k, exp] of usedStepUpTotpCodes) {
      if (exp <= nowMs) {
        usedStepUpTotpCodes.delete(k);
      }
    }
    if (usedStepUpTotpCodes.size > MAX_STEP_UP_TOTP_REPLAY_ENTRIES) {
      const overflow =
        usedStepUpTotpCodes.size - MAX_STEP_UP_TOTP_REPLAY_ENTRIES;
      let removed = 0;
      for (const k of usedStepUpTotpCodes.keys()) {
        usedStepUpTotpCodes.delete(k);
        removed += 1;
        if (removed >= overflow) break;
      }
    }
  }
  return true;
}

export function clearStepUpTotpReplayCacheForTest(): void {
  usedStepUpTotpCodes.clear();
}

export function sha256Canonical(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(value ?? null), 'utf8')
    .digest('hex');
}

export function methodToOperationType(method: string): MutationOperationTypeValue {
  const upper = method.trim().toUpperCase();
  if (upper === 'POST') return 'CREATE';
  if (upper === 'DELETE') return 'DELETE';
  if (upper === 'PUT' || upper === 'PATCH') return 'UPDATE';
  return 'UTILITY';
}

export function setNestedPathSafe(
  target: Record<string, unknown>,
  path: string,
  value: unknown,
): void {
  const parts = path.split('.');
  let cursor: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i];
    if (FORBIDDEN_PATH_SEGMENTS.has(seg)) return;
    const next = cursor[seg];
    if (next === null || typeof next !== 'object' || Array.isArray(next)) {
      cursor[seg] = {};
    }
    cursor = cursor[seg] as Record<string, unknown>;
  }
  const leaf = parts[parts.length - 1];
  if (!leaf || FORBIDDEN_PATH_SEGMENTS.has(leaf)) return;
  cursor[leaf] = value;
}

export function buildDiffItems(
  before: Record<string, unknown> | null,
  proposed: Record<string, unknown>,
): ApprovalDiffItem[] {
  const changedFields = computeChangedFields(before, proposed);
  const srcBefore = before ?? {};
  return changedFields.map((field: string) => ({
    field,
    before: Object.prototype.hasOwnProperty.call(srcBefore, field)
      ? srcBefore[field]
      : null,
    after: proposed[field],
  }));
}

export function toWorkflowRef(wf: ApprovalWorkflowEntity): ApprovalWorkflowRef {
  return {
    workflowId: wf.workflowId,
    tenantId: wf.tenantId,
    actionKey: wf.actionKey,
    targetEntityType: wf.targetEntityType,
    targetEntityId: wf.targetEntityId,
    targetVersion: wf.targetVersion,
    requesterId: wf.requesterId,
    subjectUserId: wf.subjectUserId,
    branchId: wf.branchId,
    departmentId: wf.departmentId,
    changeRequestId: wf.changeRequestId,
    currentStage: wf.currentStage,
    totalStages: wf.totalStages,
    decision: wf.decision,
  };
}

export function restoreChangeRequestPayload(
  tenantId: string,
  safeProposed: Record<string, unknown>,
  sensitivePayloadEnc: string | null,
  fieldEncryption?: FieldEncryptionService,
): Record<string, unknown> {
  const cloned = JSON.parse(
    JSON.stringify(safeProposed ?? {}),
  ) as Record<string, unknown>;
  if (!sensitivePayloadEnc) return cloned;
  if (!fieldEncryption) {
    throw new BadRequestException(
      'FieldEncryptionService unavailable; cannot decrypt Sensitive ChangeRequest payload.',
    );
  }
  const aad = FieldEncryptionService.formatAad(
    tenantId,
    'change_requests',
    'sensitive_payload_enc',
  );
  const bag = JSON.parse(
    fieldEncryption.decryptStrict(sensitivePayloadEnc, aad),
  ) as SensitivePayloadBag;

  for (const [path, val] of Object.entries(bag.proposed ?? {})) {
    setNestedPathSafe(cloned, path, val);
  }
  return cloned;
}

export function assertTelegramChannelAllowed(
  actionKey: string,
  stage: FrozenStageSnapshot,
): void {
  const node = getActionNode(actionKey);
  const isHighRisk =
    node?.sensitivity === 'Sensitive' ||
    node?.approval.mode === 'APPROVAL_MANDATORY' ||
    node?.approval.floor.allowTelegramTap === false ||
    stage.requireStepUpMfa ||
    !stage.allowTelegramTap;

  if (isHighRisk) {
    throw new ForbiddenException({
      type: 'https://docs.nexhr.io/problems/telegram-approval-forbidden',
      title: 'Telegram 1-Tap Forbidden',
      code: 'TELEGRAM_APPROVAL_FORBIDDEN',
      message: `TELEGRAM_APPROVAL_FORBIDDEN: Action "${actionKey}" requires web review (high-risk, Sensitive, Step-Up MFA, or Telegram 1-tap disabled).`,
    });
  }
}

export function verifySoloOwnerOverrideUtil(params: {
  readonly actorIdentity: {
    readonly userId: string;
    readonly hasSystemDefaultOwner: boolean;
    readonly mfaEnabled: boolean;
    readonly totpSecretEnc: string | null;
  };
  readonly activeOwnerCount: number;
  readonly overrideReason: string;
  readonly stepUpVerified: boolean;
  readonly stepUpMfaCode?: string;
  readonly fieldEncryption?: FieldEncryptionService;
}): { ok: true } | { ok: false; reason: string; badRequest?: boolean } {
  if (!params.overrideReason) {
    return {
      ok: false,
      badRequest: true,
      reason:
        'SOLO_OWNER_OVERRIDE_REASON_REQUIRED: Solo-owner override requires a non-empty overrideReason.',
    };
  }
  if (!params.actorIdentity.hasSystemDefaultOwner) {
    return {
      ok: false,
      reason:
        'SOLO_OWNER_OVERRIDE_DENIED: Solo-owner override requires an active system-default OWNER role.',
    };
  }
  if (params.activeOwnerCount !== 1) {
    return {
      ok: false,
      reason: `SOLO_OWNER_OVERRIDE_DENIED: Active OWNER count must be exactly 1 (found ${params.activeOwnerCount}).`,
    };
  }
  if (params.stepUpVerified) return { ok: true };

  const trimmedCode =
    typeof params.stepUpMfaCode === 'string'
      ? params.stepUpMfaCode.trim()
      : '';
  if (
    params.actorIdentity.mfaEnabled === true &&
    trimmedCode &&
    params.actorIdentity.totpSecretEnc &&
    params.fieldEncryption
  ) {
    try {
      const aad = FieldEncryptionService.formatAad(
        params.actorIdentity.userId,
        'user_accounts',
        'totp_secret_enc',
      );
      const secret = params.fieldEncryption.decrypt(
        params.actorIdentity.totpSecretEnc,
        aad,
      );
      if (
        secret &&
        totpVerifier.verify({ token: trimmedCode, secret }) &&
        claimStepUpTotpCode(params.actorIdentity.userId, trimmedCode)
      ) {
        return { ok: true };
      }
    } catch {
      // Fall through fail closed
    }
  }

  return {
    ok: false,
    reason:
      'SOLO_OWNER_OVERRIDE_STEP_UP_REQUIRED: Solo-owner override requires verified Step-Up MFA or valid TOTP code.',
  };
}

export function buildSyntheticFallbackPolicy(
  tenantId: string,
  actionKey: string,
): ApprovalPolicyEntity {
  const node = getActionNode(actionKey);
  const isSensitive =
    node?.sensitivity === 'Sensitive' || isMandatoryApprovalFloor(actionKey);
  return {
    policyId: `synthetic:${actionKey}`,
    tenantId,
    actionKey,
    nameEn: node?.labelEn ?? actionKey,
    nameKh: node?.labelKh ?? actionKey,
    requireApproval: true,
    isActive: true,
    isLockedFloor: isMandatoryApprovalFloor(actionKey),
    ownerBypassOptional: !isMandatoryApprovalFloor(actionKey),
    allowTelegramTap: false,
    requireStepUpMfa: Boolean(node?.approval.floor.stepUpMfa),
    conditionsJson: null,
    fallbackChainJson: [...DEFAULT_APPROVAL_FALLBACK_CHAIN],
    priority: 100,
    validFrom: new Date(),
    validTo: null,
    version: 1,
    updatedAt: new Date(),
    updatedByUserId: null,
    stages: [
      {
        stageId: 'synthetic-stage-1',
        tenantId,
        policyId: `synthetic:${actionKey}`,
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: isSensitive ? 'ROLE' : 'DIRECT_MANAGER',
        approverRef: isSensitive ? 'OWNER' : 'DIRECT_MANAGER',
        labelEn: isSensitive ? 'Company Owner' : 'Direct Manager',
        labelKh: isSensitive ? 'ម្ចាស់ក្រុមហ៊ុន' : 'អ្នកគ្រប់គ្រងផ្ទាល់',
        onRevisionAction: 'RESTART_STAGE_1',
        slaHours: 24,
        escalateToRef: isSensitive ? null : 'OWNER',
        allowInlineEdit: false,
      },
    ],
  };
}

export function mapBulkDecisionError(err: unknown): {
  code: string;
  message: string;
} {
  if (err instanceof NotFoundException) {
    return { code: 'NOT_FOUND', message: err.message };
  }
  if (err instanceof ConflictException) {
    const msg = err.message || 'Conflict';
    return msg.includes('APPROVAL_TARGET_STALE')
      ? { code: 'APPROVAL_TARGET_STALE', message: msg }
      : { code: 'DUPLICATE_VOTE', message: msg };
  }
  if (err instanceof ForbiddenException) {
    const msg = err.message || 'Forbidden';
    return msg.includes('Four-Eyes')
      ? { code: 'FOUR_EYES_VIOLATION', message: msg }
      : { code: 'FORBIDDEN', message: msg };
  }
  if (err instanceof BadRequestException) {
    const msg = err.message || 'Bad request';
    return msg.includes('non-actionable')
      ? { code: 'ALREADY_DECIDED', message: msg }
      : { code: 'INVALID_REQUEST', message: msg };
  }
  return { code: 'INTERNAL_ERROR', message: 'Failed to decide workflow.' };
}

export async function commitRejectDecisionInTx(params: {
  readonly ctx: LockedWorkflowContext;
  readonly instance: ApprovalWorkflowEntity;
  readonly actorUserId: string;
  readonly actedOnBehalfOfId: string | null;
  readonly soloOwnerVerified: boolean;
  readonly comment: string;
  readonly decisionMeta: ApprovalDecisionMeta;
  readonly adapter?: ApprovalEntityAdapter;
}): Promise<{
  workflowId: string;
  decision: string;
  currentStage: number;
  totalStages: number;
  executed: boolean;
}> {
  const { ctx, instance, comment, soloOwnerVerified, decisionMeta, adapter } =
    params;
  const persisted = await ctx.persistDecisionAndWorm({
    tenantId: instance.tenantId,
    workflowId: instance.workflowId,
    stageOrder: instance.currentStage,
    actorUserId: params.actorUserId,
    onBehalfOfId: params.actedOnBehalfOfId,
    nextDecision: 'REJECTED',
    actionDecision: 'REJECTED',
    nextStage: instance.currentStage,
    soloOwnerOverride: soloOwnerVerified,
    channel: decisionMeta.channel,
    comment,
    worm: {
      tenantId: instance.tenantId,
      actorUserId: params.actorUserId,
      actorKind: 'HUMAN',
      workflowId: instance.workflowId,
      changeRequestId: instance.changeRequestId,
      action: soloOwnerVerified ? 'SOLO_OWNER_OVERRIDE' : 'APPROVAL_REJECTED',
      entityType: 'APPROVAL_ROUTING',
      entityId: instance.workflowId,
      summaryEn: comment,
      beforeAfterJson: { decision: 'REJECTED', comment },
    },
  });
  if (ctx.changeRequest) {
    await ctx.updateChangeRequest(ctx.changeRequest.changeRequestId, {
      status: 'REJECTED',
    });
  }
  if (adapter?.onRejected) {
    await adapter.onRejected(
      ctx.uow,
      toWorkflowRef(persisted.instance),
      decisionMeta,
    );
  }
  return {
    workflowId: instance.workflowId,
    decision: 'REJECTED',
    currentStage: instance.currentStage,
    totalStages: instance.totalStages,
    executed: false,
  };
}

export async function commitRevisionDecisionInTx(params: {
  readonly ctx: LockedWorkflowContext;
  readonly instance: ApprovalWorkflowEntity;
  readonly currentStage: FrozenStageSnapshot;
  readonly actorUserId: string;
  readonly actedOnBehalfOfId: string | null;
  readonly soloOwnerVerified: boolean;
  readonly comment: string;
  readonly revisionTargetStage?: number;
  readonly decisionMeta: ApprovalDecisionMeta;
  readonly adapter?: ApprovalEntityAdapter;
}): Promise<{
  workflowId: string;
  decision: string;
  currentStage: number;
  totalStages: number;
  executed: boolean;
}> {
  const { ctx, instance, currentStage, comment, soloOwnerVerified, decisionMeta } =
    params;
  const defaultTarget =
    currentStage.onRevisionAction === 'RESUME_CURRENT_STAGE'
      ? instance.currentStage
      : 1;
  const targetStage = params.revisionTargetStage ?? defaultTarget;
  if (
    !Number.isInteger(targetStage) ||
    targetStage < 1 ||
    targetStage > instance.currentStage
  ) {
    throw new BadRequestException(
      `revisionTargetStage must be between 1 and ${instance.currentStage}.`,
    );
  }
  const persisted = await ctx.persistDecisionAndWorm({
    tenantId: instance.tenantId,
    workflowId: instance.workflowId,
    stageOrder: instance.currentStage,
    actorUserId: params.actorUserId,
    onBehalfOfId: params.actedOnBehalfOfId,
    nextDecision: 'REVISION_REQUESTED',
    actionDecision: 'REVISION_REQUESTED',
    nextStage: targetStage,
    revisionTargetStage: targetStage,
    soloOwnerOverride: soloOwnerVerified,
    channel: decisionMeta.channel,
    comment,
    worm: {
      tenantId: instance.tenantId,
      actorUserId: params.actorUserId,
      actorKind: 'HUMAN',
      workflowId: instance.workflowId,
      changeRequestId: instance.changeRequestId,
      action: 'APPROVAL_REVISION_REQUESTED',
      entityType: 'APPROVAL_ROUTING',
      entityId: instance.workflowId,
      summaryEn: comment,
      beforeAfterJson: {
        decision: 'REVISION_REQUESTED',
        revisionTargetStage: targetStage,
        comment,
      },
    },
  });
  if (params.adapter?.onRevisionRequested) {
    await params.adapter.onRevisionRequested(
      ctx.uow,
      toWorkflowRef(persisted.instance),
      { ...decisionMeta, revisionTargetStage: targetStage },
    );
  }
  return {
    workflowId: instance.workflowId,
    decision: 'REVISION_REQUESTED',
    currentStage: targetStage,
    totalStages: instance.totalStages,
    executed: false,
  };
}

export async function executeFinalApprovalHookInTx(params: {
  readonly ctx: LockedWorkflowContext;
  readonly instance: ApprovalWorkflowEntity;
  readonly actorUserId: string;
  readonly decisionMeta: ApprovalDecisionMeta;
  readonly registry: ApprovalRegistryService;
  readonly adapter?: ApprovalEntityAdapter;
  readonly fieldEncryption?: FieldEncryptionService;
  readonly onStale: (info: {
    workflowId: string;
    changeRequestId: string | null;
    reason: string;
  }) => void;
}): Promise<{ executed: boolean; executionSummary?: Record<string, unknown> }> {
  const { ctx, instance } = params;
  if (ctx.changeRequest && ctx.changeRequest.actionKey) {
    const executor = params.registry.requireMutationExecutor(
      ctx.changeRequest.actionKey,
    );
    const liveBefore = await executor.loadBeforeSnapshot(
      ctx.uow,
      instance.tenantId,
      ctx.changeRequest.entityId,
    );
    if (liveBefore.version !== ctx.changeRequest.baseVersion) {
      const reason = `APPROVAL_TARGET_STALE: Target drifted from v${ctx.changeRequest.baseVersion} to v${liveBefore.version}.`;
      params.onStale({
        workflowId: instance.workflowId,
        changeRequestId: ctx.changeRequest.changeRequestId,
        reason,
      });
      throw new ConflictException({
        type: 'https://docs.nexhr.io/problems/approval-target-stale',
        title: 'Approval Target Stale',
        code: 'APPROVAL_TARGET_STALE',
        message: reason,
      });
    }
    const restoredPayload = restoreChangeRequestPayload(
      instance.tenantId,
      ctx.changeRequest.proposedJson,
      ctx.changeRequest.sensitivePayloadEnc,
      params.fieldEncryption,
    );
    const execRes = await executor.execute(ctx.uow, instance.tenantId, {
      entityId: ctx.changeRequest.entityId,
      payload: restoredPayload,
      actorUserId: instance.requesterId,
      approverUserId: params.actorUserId,
      changeRequestId: ctx.changeRequest.changeRequestId,
      workflowId: instance.workflowId,
    });
    const executionSummary: Record<string, unknown> = {
      entityId: execRes.entityId,
      ...(execRes.summary ?? {}),
    };
    await ctx.updateChangeRequest(ctx.changeRequest.changeRequestId, {
      status: 'PUBLISHED',
      executedAt: new Date(),
      executionResultJson: executionSummary,
    });
    return { executed: true, executionSummary };
  }

  if (params.adapter) {
    const hookRes = await params.adapter.onFinalApproved(
      ctx.uow,
      toWorkflowRef({ ...instance, decision: 'APPROVED' }),
      params.decisionMeta,
    );
    return { executed: true, executionSummary: hookRes ?? undefined };
  }

  return { executed: false };
}
