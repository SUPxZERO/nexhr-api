import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { authenticator } from 'otplib';
import {
  BulkActionResponseDto,
  BulkItemResultDto,
  BulkItemStatus,
  MAX_BULK_ITEMS,
  buildBulkActionResponse,
} from '../../../common/dto/bulk-action.dto';
import type { UnitOfWork } from '../../../common/types/unit-of-work';
import { assertUuidArray } from '../../../common/utils/uuid.util';
import {
  ApprovalRegistryService,
  type ApprovalDecisionMeta,
} from '../../../core/approvals';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { isMandatoryApprovalFloor } from '../../../core/registry';
import {
  APPROVALS_REPOSITORY,
  type ApprovalDecisionStatus,
  type IApprovalsRepository,
} from '../data-access/interfaces/approvals.repository.interface';
import { evaluatePolicyConditions } from './approval-conditions.util';
import {
  assertTelegramChannelAllowed,
  buildSyntheticFallbackPolicy,
  claimStepUpTotpCode,
  commitRejectDecisionInTx,
  commitRevisionDecisionInTx,
  executeFinalApprovalHookInTx,
  mapBulkDecisionError,
  sha256Canonical,
  toWorkflowRef,
  verifySoloOwnerOverrideUtil,
} from './approval-decision-guards.util';
import {
  ApprovalEnvelopeStagingService,
  type EnvelopeInterceptionEvaluation,
  type StageMakerCheckerInput,
} from './approval-envelope-staging.service';
import { ApproverFallbackResolverService } from './approver-fallback-resolver.service';

export type { EnvelopeInterceptionEvaluation, StageMakerCheckerInput };

export interface StartNativeWorkflowInput {
  readonly tenantId: string;
  readonly actionKey: string;
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly targetVersion: number;
  readonly requesterUserId: string;
  readonly subjectUserId?: string | null;
  readonly branchId?: string | null;
  readonly departmentId?: string | null;
  readonly conditionContext?: Record<string, unknown>;
}
export interface StartNativeWorkflowResult {
  readonly workflowId: string;
  readonly decision: string;
  readonly currentStage: number;
  readonly totalStages: number;
}
export interface DecideWorkflowInput {
  readonly tenantId: string;
  readonly workflowId: string;
  readonly actorUserId: string;
  readonly decision: 'APPROVED' | 'REJECTED' | 'REVISION_REQUESTED';
  readonly expectedTargetVersion?: number;
  readonly comment?: string;
  readonly revisionTargetStage?: number;
  readonly soloOwnerOverride?: boolean;
  readonly overrideReason?: string;
  readonly stepUpMfaCode?: string;
  readonly stepUpVerified?: boolean;
  readonly idempotencyKey?: string;
  readonly channel?: 'WEB' | 'TELEGRAM';
}
export interface DecideWorkflowResult {
  readonly workflowId: string;
  readonly decision: string;
  readonly currentStage: number;
  readonly totalStages: number;
  readonly executed?: boolean;
  readonly executionSummary?: Record<string, unknown>;
}

@Injectable()
export class ApprovalEngineService {
  constructor(
    @Inject(APPROVALS_REPOSITORY)
    private readonly repository: IApprovalsRepository,
    private readonly fallbackResolver: ApproverFallbackResolverService,
    private readonly registry: ApprovalRegistryService,
    private readonly envelopeStaging: ApprovalEnvelopeStagingService,
    @Optional()
    private readonly fieldEncryption?: FieldEncryptionService,
  ) {}

  async startNativeWorkflow(
    uow: UnitOfWork,
    input: StartNativeWorkflowInput,
  ): Promise<StartNativeWorkflowResult> {
    const policies = await this.repository.findActivePoliciesForAction(
      input.tenantId,
      input.actionKey,
      uow,
    );
    const matchingPolicy =
      policies.find(
        (p) =>
          p.isActive &&
          p.requireApproval &&
          evaluatePolicyConditions(p.conditionsJson, input.conditionContext),
      ) ?? null;

    const mandatory = isMandatoryApprovalFloor(input.actionKey);
    const activePolicy =
      matchingPolicy ??
      (policies.length === 0 && mandatory
        ? buildSyntheticFallbackPolicy(input.tenantId, input.actionKey)
        : null);

    if (!activePolicy) {
      return { workflowId: '', decision: 'BYPASSED', currentStage: 0, totalStages: 0 };
    }

    const built = await this.fallbackResolver.buildFrozenStepsSnapshot({
      tenantId: input.tenantId,
      policy: activePolicy,
      requesterUserId: input.requesterUserId,
      subjectUserId: input.subjectUserId ?? null,
      branchId: input.branchId ?? null,
      departmentId: input.departmentId ?? null,
      uow,
    });

    const firstStage = built.stages[0];
    const dueAt = new Date(
      Date.now() + Math.max(1, firstStage?.slaHours ?? 24) * 3_600_000,
    );

    const created = await this.repository.createWorkflowInUow(uow, {
      tenantId: input.tenantId,
      actionKey: input.actionKey,
      policyId: activePolicy.policyId.startsWith('synthetic:')
        ? null
        : activePolicy.policyId,
      policyVersion: activePolicy.version,
      requesterId: input.requesterUserId,
      subjectUserId: input.subjectUserId ?? null,
      branchId: built.branchId,
      departmentId: built.departmentId,
      targetEntityType: input.targetEntityType,
      targetEntityId: input.targetEntityId,
      targetVersion: input.targetVersion,
      payloadHash: sha256Canonical({
        actionKey: input.actionKey,
        targetEntityId: input.targetEntityId,
        targetVersion: input.targetVersion,
        conditionContext: input.conditionContext ?? null,
      }),
      totalStages: Math.max(1, built.stages.length),
      stepsSnapshot: built as unknown as Record<string, unknown>,
      dueAt,
      escalateAt: dueAt,
    });

    const adapter = this.registry.resolveEntityAdapter(
      input.targetEntityType,
      input.actionKey,
    );
    if (adapter?.onSubmitted) {
      await adapter.onSubmitted(uow, toWorkflowRef(created));
    }

    return {
      workflowId: created.workflowId,
      decision: created.decision,
      currentStage: created.currentStage,
      totalStages: created.totalStages,
    };
  }

  evaluateAndStageEnvelopeMutation(params: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly baseActionId: string;
    readonly entityId: string | null;
    readonly method: string;
    readonly proposedPayload: Record<string, unknown>;
  }): Promise<EnvelopeInterceptionEvaluation> {
    return this.envelopeStaging.evaluateAndStageEnvelopeMutation(params);
  }

  stageMakerCheckerChange(input: StageMakerCheckerInput) {
    return this.envelopeStaging.stageMakerCheckerChange(input);
  }

  rebaseStaleChangeRequest(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    isTenantAdmin = false,
  ) {
    return this.envelopeStaging.rebaseStaleChangeRequest(
      tenantId,
      workflowId,
      actorUserId,
      isTenantAdmin,
    );
  }

  async decideWorkflow(
    input: DecideWorkflowInput,
  ): Promise<DecideWorkflowResult> {
    const sideEffects: {
      sodAudit: {
        tenantId: string;
        workflowId: string;
        actorUserId: string;
        reason: string;
        requesterId: string;
        subjectUserId: string | null;
      } | null;
      stale: {
        workflowId: string;
        changeRequestId: string | null;
        reason: string;
      } | null;
    } = { sodAudit: null, stale: null };

    try {
      return await this.repository.withLockedWorkflow(
        input.tenantId,
        input.workflowId,
        input.actorUserId,
        async (ctx) => {
          const instance = ctx.instance;
          if (!instance) {
            throw new NotFoundException(
              `Approval workflow "${input.workflowId}" not found.`,
            );
          }
          if (
            instance.decision !== 'PENDING' &&
            instance.decision !== 'ESCALATED'
          ) {
            throw new BadRequestException(
              `Workflow "${instance.workflowId}" is already in non-actionable state "${instance.decision}".`,
            );
          }

          const comment = input.comment?.trim() ?? '';
          if (
            (input.decision === 'REJECTED' ||
              input.decision === 'REVISION_REQUESTED') &&
            comment.length === 0
          ) {
            throw new BadRequestException(
              `COMMENT_REQUIRED: A non-empty comment is mandatory when deciding "${input.decision}".`,
            );
          }

          const actionKey = instance.actionKey ?? instance.targetEntityType;
          const stages =
            this.fallbackResolver.extractStagesFromSnapshot(instance);
          const currentStage = stages.find(
            (s) => s.stageOrder === instance.currentStage,
          );
          if (!currentStage) {
            throw new BadRequestException(
              `Current stage ${instance.currentStage} not found in workflow stepsSnapshot.`,
            );
          }

          if (input.channel === 'TELEGRAM') {
            assertTelegramChannelAllowed(actionKey, currentStage);
          }

          const actorNorm = input.actorUserId.trim().toLowerCase();
          const isSelf =
            actorNorm === instance.requesterId.trim().toLowerCase() ||
            (instance.subjectUserId !== null &&
              actorNorm === instance.subjectUserId.trim().toLowerCase());

          let soloOwnerVerified = false;
          let overrideReason: string | null = null;

          if (input.soloOwnerOverride === true) {
            overrideReason = input.overrideReason?.trim() ?? '';
            const check = verifySoloOwnerOverrideUtil({
              actorIdentity: ctx.actorIdentity,
              activeOwnerCount: ctx.activeOwnerCount,
              overrideReason,
              stepUpVerified: input.stepUpVerified === true,
              stepUpMfaCode: input.stepUpMfaCode,
              fieldEncryption: this.fieldEncryption,
            });
            if (!check.ok) {
              if (isSelf) {
                sideEffects.sodAudit = {
                  tenantId: input.tenantId,
                  workflowId: instance.workflowId,
                  actorUserId: input.actorUserId,
                  reason: check.reason,
                  requesterId: instance.requesterId,
                  subjectUserId: instance.subjectUserId,
                };
              }
              throw check.badRequest
                ? new BadRequestException(check.reason)
                : new ForbiddenException(check.reason);
            }
            soloOwnerVerified = true;
          } else if (isSelf) {
            const reason =
              actorNorm === instance.requesterId.trim().toLowerCase()
                ? 'Four-Eyes SoD violation: requester cannot decide their own workflow.'
                : 'Four-Eyes SoD violation: proxy-submission subject cannot decide their own workflow.';
            sideEffects.sodAudit = {
              tenantId: input.tenantId,
              workflowId: instance.workflowId,
              actorUserId: input.actorUserId,
              reason,
              requesterId: instance.requesterId,
              subjectUserId: instance.subjectUserId,
            };
            throw new ForbiddenException(reason);
          }

          if (
            input.expectedTargetVersion !== undefined &&
            input.expectedTargetVersion !== instance.targetVersion
          ) {
            const reason = `APPROVAL_TARGET_STALE: Expected targetVersion ${input.expectedTargetVersion}, actual is ${instance.targetVersion}.`;
            sideEffects.stale = {
              workflowId: instance.workflowId,
              changeRequestId: instance.changeRequestId,
              reason,
            };
            throw new ConflictException({
              type: 'https://docs.nexhr.io/problems/approval-target-stale',
              title: 'Approval Target Stale',
              code: 'APPROVAL_TARGET_STALE',
              message: reason,
            });
          }

          const stageLogs = ctx.actionLogs.filter(
            (l) =>
              l.stageOrder === instance.currentStage &&
              l.decision === 'APPROVED',
          );
          const votedActors = new Set(
            stageLogs.map((l) => l.actorUserId.trim().toLowerCase()),
          );
          const votedDelegators = new Set(
            stageLogs
              .filter((l) => l.onBehalfOfId)
              .map((l) => l.onBehalfOfId!.trim().toLowerCase()),
          );
          if (votedActors.has(actorNorm) || votedDelegators.has(actorNorm)) {
            throw new ConflictException(
              'Duplicate vote rejected: actor or their delegate has already voted on this stage.',
            );
          }

          let actedOnBehalfOfId: string | null = null;
          if (!soloOwnerVerified) {
            const activeDelegations = await ctx.findActiveDelegations(actionKey);
            const auth = await this.fallbackResolver.authorizeActorForStage({
              instance,
              stage: currentStage,
              actorIdentity: ctx.actorIdentity,
              activeDelegations,
              votedActorIds: votedActors,
              votedOnBehalfOfIds: votedDelegators,
              getUserIdentity: (uid) => ctx.getUserIdentity(uid),
            });
            if (!auth.authorized) {
              throw auth.duplicateDelegatorBlocked
                ? new ConflictException(auth.reason)
                : new ForbiddenException(auth.reason);
            }
            actedOnBehalfOfId = auth.actedOnBehalfOfId;
          }

          // Enforce stage-level Step-Up MFA unconditionally for ALL approvers
          // (soloOwnerOverride already validated and consumed TOTP replay slot above).
          if (!soloOwnerVerified && currentStage.requireStepUpMfa === true) {
            const mfaOk = this.verifyStageStepUpMfa({
              actorIdentity: ctx.actorIdentity,
              stepUpVerified: input.stepUpVerified === true,
              stepUpMfaCode: input.stepUpMfaCode,
            });
            if (!mfaOk) {
              throw new ForbiddenException({
                type: 'https://docs.nexhr.io/problems/step-up-mfa-required',
                title: 'Step-Up MFA Required',
                code: 'STEP_UP_MFA_REQUIRED',
                message:
                  'STEP_UP_MFA_REQUIRED: This approval stage requires verified Step-Up MFA (valid TOTP code from an MFA-enabled account).',
              });
            }
          }

          const decisionMeta: ApprovalDecisionMeta = {
            actorUserId: input.actorUserId,
            onBehalfOfId: actedOnBehalfOfId,
            channel: input.channel ?? 'WEB',
            comment: comment || overrideReason || null,
            revisionTargetStage: input.revisionTargetStage ?? null,
            soloOwnerOverride: soloOwnerVerified,
            decidedAt: new Date(),
          };
          const adapter = this.registry.resolveEntityAdapter(
            instance.targetEntityType,
            instance.actionKey,
          );

          if (input.decision === 'REJECTED') {
            return commitRejectDecisionInTx({
              ctx,
              instance,
              actorUserId: input.actorUserId,
              actedOnBehalfOfId,
              soloOwnerVerified,
              comment,
              decisionMeta,
              adapter,
            });
          }

          if (input.decision === 'REVISION_REQUESTED') {
            return commitRevisionDecisionInTx({
              ctx,
              instance,
              currentStage,
              actorUserId: input.actorUserId,
              actedOnBehalfOfId,
              soloOwnerVerified,
              comment,
              revisionTargetStage: input.revisionTargetStage,
              decisionMeta,
              adapter,
            });
          }

          const requiredQuorum =
            currentStage.mode === 'PAR_ANY' ? 1 : currentStage.quorum;
          const stageSatisfied = votedActors.size + 1 >= requiredQuorum;
          const nextStageObj = stageSatisfied
            ? stages.find((s) => s.stageOrder > currentStage.stageOrder)
            : undefined;
          const isFinalApproval = stageSatisfied && !nextStageObj;
          const nextDecision: ApprovalDecisionStatus = isFinalApproval
            ? 'APPROVED'
            : 'PENDING';
          const nextStageOrder = nextStageObj
            ? nextStageObj.stageOrder
            : currentStage.stageOrder;
          const nextDueAt = nextStageObj
            ? new Date(
                Date.now() + Math.max(1, nextStageObj.slaHours) * 3_600_000,
              )
            : undefined;

          const hookOutcome = isFinalApproval
            ? await executeFinalApprovalHookInTx({
                ctx,
                instance,
                actorUserId: input.actorUserId,
                decisionMeta,
                registry: this.registry,
                adapter,
                fieldEncryption: this.fieldEncryption,
                onStale: (stale) => {
                  sideEffects.stale = stale;
                },
              })
            : { executed: false, executionSummary: undefined };
          const { executed, executionSummary } = hookOutcome;

          await ctx.persistDecisionAndWorm({
            tenantId: input.tenantId,
            workflowId: instance.workflowId,
            stageOrder: instance.currentStage,
            actorUserId: input.actorUserId,
            onBehalfOfId: actedOnBehalfOfId,
            nextDecision,
            actionDecision: 'APPROVED',
            nextStage: nextStageOrder,
            soloOwnerOverride: soloOwnerVerified,
            channel: decisionMeta.channel,
            comment: comment || overrideReason || null,
            dueAt: nextDueAt,
            escalateAt: nextDueAt,
            worm: {
              tenantId: input.tenantId,
              actorUserId: input.actorUserId,
              actorKind: 'HUMAN',
              workflowId: instance.workflowId,
              changeRequestId: instance.changeRequestId,
              action: soloOwnerVerified
                ? 'SOLO_OWNER_OVERRIDE'
                : isFinalApproval
                  ? 'APPROVAL_APPROVED'
                  : 'APPROVAL_STAGE_ADVANCED',
              entityType: 'APPROVAL_ROUTING',
              entityId: instance.workflowId,
              summaryEn: soloOwnerVerified
                ? `Solo-owner override: ${overrideReason}`
                : comment || `Approved stage ${instance.currentStage}`,
              beforeAfterJson: {
                stageOrder: instance.currentStage,
                nextDecision,
                nextStageOrder,
                executed,
                ...(soloOwnerVerified
                  ? { soloOwnerOverride: true, overrideReason }
                  : {}),
                ...(input.idempotencyKey
                  ? { idempotencyKey: input.idempotencyKey }
                  : {}),
              },
            },
          });

          return {
            workflowId: instance.workflowId,
            decision: nextDecision,
            currentStage: nextStageOrder,
            totalStages: instance.totalStages,
            executed,
            ...(executionSummary ? { executionSummary } : {}),
          };
        },
      );
    } catch (err) {
      if (sideEffects.sodAudit) {
        const sod = sideEffects.sodAudit;
        await this.repository.appendWormAudit({
          tenantId: sod.tenantId, actorUserId: sod.actorUserId, actorKind: 'HUMAN',
          workflowId: sod.workflowId, action: 'APPROVAL_SOD_DENIED', entityType: 'APPROVAL_ROUTING',
          entityId: sod.workflowId, summaryEn: sod.reason, beforeAfterJson: sod,
        });
      }
      if (sideEffects.stale) {
        const stale = sideEffects.stale;
        await this.repository.markWorkflowInvalidated(
          input.tenantId, stale.workflowId, input.actorUserId, stale.reason, stale.changeRequestId,
        );
      }
      throw err;
    }
  }

  async bulkDecide(input: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly items: ReadonlyArray<{
      readonly id: string;
      readonly expectedTargetVersion: number;
    }>;
    readonly decision: 'APPROVED' | 'REJECTED';
    readonly comment?: string;
    readonly channel?: 'WEB' | 'TELEGRAM';
    readonly idempotencyKey?: string;
  }): Promise<BulkActionResponseDto> {
    assertUuidArray(
      input.items.map((i) => i.id),
      'items',
      { min: 1, max: MAX_BULK_ITEMS, unique: true },
    );

    const results: BulkItemResultDto[] = [];
    for (const item of input.items) {
      try {
        await this.decideWorkflow({
          tenantId: input.tenantId,
          workflowId: item.id,
          actorUserId: input.actorUserId,
          decision: input.decision,
          expectedTargetVersion: item.expectedTargetVersion,
          comment: input.comment,
          channel: input.channel ?? 'WEB',
          idempotencyKey: input.idempotencyKey,
        });
        results.push({ id: item.id, status: BulkItemStatus.SUCCEEDED, ok: true, errorCode: null, message: null });
      } catch (err) {
        const mapped = mapBulkDecisionError(err);
        results.push({ id: item.id, status: BulkItemStatus.FAILED, ok: false, errorCode: mapped.code, message: mapped.message });
      }
    }
    return buildBulkActionResponse(results);
  }

  private verifyStageStepUpMfa(params: {
    readonly actorIdentity: {
      readonly userId: string;
      readonly mfaEnabled: boolean;
      readonly totpSecretEnc: string | null;
    };
    readonly stepUpVerified: boolean;
    readonly stepUpMfaCode?: string;
  }): boolean {
    if (params.actorIdentity.mfaEnabled !== true) {
      return false;
    }
    if (params.stepUpVerified) {
      return true;
    }
    const trimmedCode =
      typeof params.stepUpMfaCode === 'string'
        ? params.stepUpMfaCode.trim()
        : '';
    if (
      !trimmedCode ||
      !params.actorIdentity.totpSecretEnc ||
      !this.fieldEncryption
    ) {
      return false;
    }
    try {
      const aad = FieldEncryptionService.formatAad(
        params.actorIdentity.userId,
        'user_accounts',
        'totp_secret_enc',
      );
      const secret = this.fieldEncryption.decrypt(
        params.actorIdentity.totpSecretEnc,
        aad,
      );
      if (!secret) {
        return false;
      }
      const verifier = authenticator.clone({ window: 1 });
      if (!verifier.verify({ token: trimmedCode, secret })) {
        return false;
      }
      return claimStepUpTotpCode(params.actorIdentity.userId, trimmedCode);
    } catch {
      return false;
    }
  }
}
