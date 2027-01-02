import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ApprovalRegistryService,
  FIELD_DIFF_ROUTING_RULES,
  redactSensitivePayload,
  routeFieldDiffActions,
  type BeforeSnapshotResult,
} from '../../../core/approvals';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import {
  getActionNode,
  isMandatoryApprovalFloor,
} from '../../../core/registry';
import {
  APPROVALS_REPOSITORY,
  type ApprovalPolicyEntity,
  type ApprovalWorkflowEntity,
  type IApprovalsRepository,
  type MutationOperationTypeValue,
} from '../data-access/interfaces/approvals.repository.interface';
import { evaluatePolicyConditions } from './approval-conditions.util';
import {
  buildDiffItems,
  buildSyntheticFallbackPolicy,
  methodToOperationType,
  restoreChangeRequestPayload,
  sha256Canonical,
} from './approval-decision-guards.util';
import { ApproverFallbackResolverService } from './approver-fallback-resolver.service';

export interface StageMakerCheckerInput {
  readonly tenantId: string;
  readonly actionKey: string;
  readonly entityId: string | null;
  readonly operationType: MutationOperationTypeValue;
  readonly proposedPayload: Record<string, unknown>;
  readonly requesterUserId: string;
  readonly policy: ApprovalPolicyEntity;
  readonly summaryEn?: string;
  readonly summaryKh?: string;
}

export interface EnvelopeInterceptionEvaluation {
  readonly intercepted: boolean;
  readonly response?: {
    readonly status: 'PENDING_APPROVAL';
    readonly workflowId: string;
    readonly changeRequestId: string;
    readonly actionKey: string;
    readonly targetEntityType: string;
    readonly targetEntityId: string;
    readonly message: string;
  };
}

@Injectable()
export class ApprovalEnvelopeStagingService {
  constructor(
    @Inject(APPROVALS_REPOSITORY)
    private readonly repository: IApprovalsRepository,
    private readonly fallbackResolver: ApproverFallbackResolverService,
    private readonly registry: ApprovalRegistryService,
    @Optional()
    private readonly fieldEncryption?: FieldEncryptionService,
  ) {}

  async evaluateAndStageEnvelopeMutation(params: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly baseActionId: string;
    readonly entityId: string | null;
    readonly method: string;
    readonly proposedPayload: Record<string, unknown>;
  }): Promise<EnvelopeInterceptionEvaluation> {
    const fieldRules = FIELD_DIFF_ROUTING_RULES[params.baseActionId] ?? [];
    const candidateActionIds = Array.from(
      new Set([
        params.baseActionId,
        ...fieldRules.map((r) => r.targetActionId),
      ]),
    );

    const activePoliciesByAction = new Map<string, ApprovalPolicyEntity[]>();
    let anyActivePolicy = false;
    for (const candidateId of candidateActionIds) {
      const list = await this.repository.findActivePoliciesForAction(
        params.tenantId,
        candidateId,
      );
      const enabled = list.filter((p) => p.isActive && p.requireApproval);
      if (enabled.length > 0) {
        activePoliciesByAction.set(candidateId, enabled);
        anyActivePolicy = true;
      }
    }

    if (!anyActivePolicy) return { intercepted: false };

    let beforeSnapshot: Record<string, unknown> | null = null;
    if (params.entityId) {
      const baseExecutor =
        this.registry.getMutationExecutor(params.baseActionId) ??
        candidateActionIds
          .map((id) => this.registry.getMutationExecutor(id))
          .find((ex) => ex !== undefined);
      if (baseExecutor) {
        const snapRes: BeforeSnapshotResult =
          await this.repository.runInTransaction(params.tenantId, (uow) =>
            baseExecutor.loadBeforeSnapshot(
              uow,
              params.tenantId,
              params.entityId,
            ),
          );
        beforeSnapshot = snapRes.snapshot;
      }
    }

    const routed = routeFieldDiffActions({
      baseActionId: params.baseActionId,
      beforeSnapshot,
      proposedPatch: params.proposedPayload,
    });

    const actorIdentity = await this.repository.getActorIdentity(
      params.tenantId,
      params.actorUserId,
    );

    for (const resolvedActionId of routed.resolvedActionIds) {
      const policies = activePoliciesByAction.get(resolvedActionId) ?? [];
      const matchedPolicy = policies.find((p) =>
        evaluatePolicyConditions(p.conditionsJson, {
          ...params.proposedPayload,
          requesterRole: actorIdentity.roleNames[0] ?? null,
          branchId: actorIdentity.branchId,
          departmentId: actorIdentity.departmentId,
        }),
      );
      if (!matchedPolicy) continue;

      const isFloor =
        matchedPolicy.isLockedFloor ||
        isMandatoryApprovalFloor(resolvedActionId);

      if (
        !isFloor &&
        matchedPolicy.ownerBypassOptional &&
        actorIdentity.hasSystemDefaultOwner
      ) {
        await this.repository.appendWormAudit({
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          actorKind: 'HUMAN',
          action: 'APPROVAL_OWNER_BYPASS',
          entityType: 'APPROVAL_ROUTING',
          entityId: params.entityId,
          summaryEn: `Owner bypassed optional approval gate for "${resolvedActionId}".`,
          summaryKh: `ម្ចាស់ក្រុមហ៊ុនបានរំលងការអនុម័តស្រេចចិត្តសម្រាប់ "${resolvedActionId}"`,
          beforeAfterJson: {
            actionKey: resolvedActionId,
            policyId: matchedPolicy.policyId,
            entityId: params.entityId,
            changedFields: routed.changedFields,
          },
        });
        continue;
      }

      const staged = await this.stageMakerCheckerChange({
        tenantId: params.tenantId,
        actionKey: resolvedActionId,
        entityId: params.entityId,
        operationType: methodToOperationType(params.method),
        proposedPayload: params.proposedPayload,
        requesterUserId: params.actorUserId,
        policy: matchedPolicy,
      });

      return {
        intercepted: true,
        response: {
          status: 'PENDING_APPROVAL',
          workflowId: staged.workflow.workflowId,
          changeRequestId: staged.changeRequest.changeRequestId,
          actionKey: resolvedActionId,
          targetEntityType: staged.workflow.targetEntityType,
          targetEntityId: staged.workflow.targetEntityId,
          message: `Change staged for Maker-Checker approval (${resolvedActionId}).`,
        },
      };
    }

    return { intercepted: false };
  }

  async stageMakerCheckerChange(input: StageMakerCheckerInput): Promise<{
    changeRequest: { changeRequestId: string };
    workflow: ApprovalWorkflowEntity;
  }> {
    const executor = this.registry.requireMutationExecutor(input.actionKey);
    const node = getActionNode(input.actionKey);

    return this.repository.runInTransaction(input.tenantId, async (uow) => {
      const beforeResult = await executor.loadBeforeSnapshot(
        uow,
        input.tenantId,
        input.entityId,
      );
      const rawDiff = buildDiffItems(
        beforeResult.snapshot,
        input.proposedPayload,
      );
      const redacted = redactSensitivePayload({
        actionIdOrNode: input.actionKey,
        before: beforeResult.snapshot,
        proposed: input.proposedPayload,
        diff: rawDiff,
      });

      let sensitivePayloadEnc: string | null = null;
      if (redacted.sensitiveBag) {
        if (!this.fieldEncryption) {
          throw new BadRequestException(
            'FieldEncryptionService unavailable; refusing to persist unencrypted Sensitive approval payload.',
          );
        }
        const aad = FieldEncryptionService.formatAad(
          input.tenantId,
          'change_requests',
          'sensitive_payload_enc',
        );
        sensitivePayloadEnc = this.fieldEncryption.encrypt(
          JSON.stringify(redacted.sensitiveBag),
          aad,
        );
      }

      const changeRequest = await this.repository.createChangeRequestInUow(
        uow,
        {
          tenantId: input.tenantId,
          entityType: executor.entityType,
          entityId: input.entityId,
          actionKey: input.actionKey,
          operationType: input.operationType,
          baseVersion: beforeResult.version,
          beforeJson: redacted.safeBefore,
          beforeHash: sha256Canonical(beforeResult.snapshot),
          proposedJson: redacted.safeProposed ?? {},
          diffJson: [...redacted.safeDiff],
          sensitivePayloadEnc,
          summaryEn:
            input.summaryEn ??
            node?.labelEn ??
            `Maker-Checker change for ${input.actionKey}`,
          summaryKh:
            input.summaryKh ??
            node?.labelKh ??
            `សំណើកែប្រែសម្រាប់ ${input.actionKey}`,
          requestedById: input.requesterUserId,
          subjectEmployeeId: beforeResult.subjectEmployeeId ?? null,
          status: 'PENDING_APPROVAL',
        },
      );

      const built = await this.fallbackResolver.buildFrozenStepsSnapshot({
        tenantId: input.tenantId,
        policy: input.policy,
        requesterUserId: input.requesterUserId,
        subjectUserId: beforeResult.subjectUserId ?? null,
        branchId: beforeResult.branchId ?? null,
        departmentId: beforeResult.departmentId ?? null,
        uow,
      });

      const firstStage = built.stages[0];
      const dueAt = new Date(
        Date.now() + Math.max(1, firstStage?.slaHours ?? 24) * 3_600_000,
      );

      const workflow = await this.repository.createWorkflowInUow(uow, {
        tenantId: input.tenantId,
        changeRequestId: changeRequest.changeRequestId,
        actionKey: input.actionKey,
        policyId: input.policy.policyId,
        policyVersion: input.policy.version,
        requesterId: input.requesterUserId,
        subjectUserId: beforeResult.subjectUserId ?? null,
        branchId: built.branchId,
        departmentId: built.departmentId,
        targetEntityType: executor.entityType,
        targetEntityId: input.entityId ?? changeRequest.changeRequestId,
        targetVersion: beforeResult.version,
        payloadHash: sha256Canonical(input.proposedPayload),
        totalStages: Math.max(1, built.stages.length),
        stepsSnapshot: built as unknown as Record<string, unknown>,
        dueAt,
        escalateAt: dueAt,
      });

      await this.repository.linkChangeRequestWorkflowInUow(
        uow,
        input.tenantId,
        changeRequest.changeRequestId,
        workflow.workflowId,
      );

      await this.repository.appendWormAudit(
        {
          tenantId: input.tenantId,
          actorUserId: input.requesterUserId,
          actorKind: 'HUMAN',
          changeRequestId: changeRequest.changeRequestId,
          workflowId: workflow.workflowId,
          action: 'APPROVAL_REQUEST_STAGED',
          entityType: executor.entityType,
          entityId: input.entityId ?? changeRequest.changeRequestId,
          summaryEn: changeRequest.summaryEn,
          summaryKh: changeRequest.summaryKh,
          beforeAfterJson: {
            actionKey: input.actionKey,
            baseVersion: beforeResult.version,
            hasRedactedFields: redacted.hasRedactedFields,
            changedFields: rawDiff.map((d) => d.field),
          },
        },
        uow,
      );

      return { changeRequest, workflow };
    });
  }

  async rebaseStaleChangeRequest(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    isTenantAdmin = false,
  ): Promise<{
    previousWorkflowId: string;
    workflowId: string;
    changeRequestId: string;
    targetVersion: number;
  }> {
    const details = await this.repository.findWorkflowWithDetails(
      tenantId,
      workflowId,
    );
    if (!details) {
      throw new NotFoundException(`Approval workflow "${workflowId}" not found.`);
    }
    const { instance, changeRequest } = details;
    if (!changeRequest || !changeRequest.actionKey) {
      throw new BadRequestException(
        'Only Pattern B Maker-Checker ChangeRequest workflows can be rebased.',
      );
    }
    if (
      instance.decision !== 'INVALIDATED' &&
      instance.decision !== 'REVISION_REQUESTED'
    ) {
      throw new ConflictException(
        `Workflow "${workflowId}" is in status "${instance.decision}" and cannot be rebased.`,
      );
    }
    if (
      !isTenantAdmin &&
      instance.requesterId.toLowerCase() !== actorUserId.toLowerCase()
    ) {
      throw new ForbiddenException(
        'Only the original requester or a TENANT admin may rebase this request.',
      );
    }

    const policies = await this.repository.findActivePoliciesForAction(
      tenantId,
      changeRequest.actionKey,
    );
    const activePolicy =
      policies.find((p) => p.isActive && p.requireApproval) ??
      policies[0] ??
      buildSyntheticFallbackPolicy(tenantId, changeRequest.actionKey);

    const originalPayload = restoreChangeRequestPayload(
      tenantId,
      changeRequest.proposedJson,
      changeRequest.sensitivePayloadEnc,
      this.fieldEncryption,
    );

    // Close/supersede prior REVISION_REQUESTED workflow & changeRequest so it
    // no longer matches partial unique index uq_approval_pending_target
    // (WHERE decision IN ('PENDING', 'ESCALATED', 'REVISION_REQUESTED'))
    // before inserting the new PENDING workflow row.
    if (instance.decision === 'REVISION_REQUESTED') {
      await this.repository.markWorkflowInvalidated(
        tenantId,
        workflowId,
        actorUserId,
        `Superseded by rebased change request for ${changeRequest.actionKey}.`,
        changeRequest.changeRequestId,
      );
    }

    const restaged = await this.stageMakerCheckerChange({
      tenantId,
      actionKey: changeRequest.actionKey,
      entityId: changeRequest.entityId,
      operationType: changeRequest.operationType ?? 'UPDATE',
      proposedPayload: originalPayload,
      requesterUserId: actorUserId,
      policy: activePolicy,
      summaryEn: changeRequest.summaryEn,
      summaryKh: changeRequest.summaryKh,
    });

    return {
      previousWorkflowId: workflowId,
      workflowId: restaged.workflow.workflowId,
      changeRequestId: restaged.changeRequest.changeRequestId,
      targetVersion: restaged.workflow.targetVersion,
    };
  }
}
