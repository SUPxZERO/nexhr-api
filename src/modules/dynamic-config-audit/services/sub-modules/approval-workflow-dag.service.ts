import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type ApprovalDecisionValue,
  type ApprovalStageRecord,
  type ApprovalWorkflowInstanceRecord,
  type CreateWorkflowInstanceInput,
  type IDynamicConfigRepository,
  type RecordWorkflowDecisionResult,
  type UpsertWorkflowPolicyInput,
  type WorkflowDagRecord,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

export type UnifiedWorkflowState =
  | 'DRAFT'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'ESCALATED'
  | 'CANCELLED'
  | 'INVALIDATED';

export interface EvaluateStageTransitionInput {
  actionKey: string;
  tenantId?: string;
  requesterId: string;
  actorUserId: string;
  currentStageOrder: number;
  currentState: UnifiedWorkflowState;
  decision: 'APPROVE' | 'REJECT' | 'CANCEL' | 'ESCALATE';
  expectedTargetVersion: number;
  actualTargetVersion: number;
  approvalsInStage?: number;
}

export interface DecideApprovalInput {
  tenantId: string;
  workflowId: string;
  actorUserId: string;
  decision: 'APPROVE' | 'REJECT' | 'CANCEL' | 'ESCALATE';
  actualTargetVersion: number;
  comment?: string | null;
  channel?: string;
}

export interface StageTransitionResult {
  allowed: boolean;
  nextState: UnifiedWorkflowState;
  nextStageOrder: number | null;
  escalateToRef: string | null;
  reason: string;
  actedOnBehalfOfId: string | null;
}

export interface DecideApprovalResult {
  transition: StageTransitionResult;
  persisted: RecordWorkflowDecisionResult;
}

const DECISION_TO_ENUM: Record<
  'APPROVE' | 'REJECT' | 'CANCEL' | 'ESCALATE',
  ApprovalDecisionValue
> = {
  APPROVE: 'APPROVED',
  REJECT: 'REJECTED',
  CANCEL: 'CANCELLED',
  ESCALATE: 'ESCALATED',
};

@Injectable()
export class ApprovalWorkflowDagService {
  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
    private readonly knowledgePrep: KnowledgePrepService,
  ) {}

  async resolveWorkflowDag(
    actionKey: string,
    tenantId?: string,
  ): Promise<WorkflowDagRecord | null> {
    const dag = await this.repository.findWorkflowDag(actionKey, tenantId);
    if (!dag) {
      return null;
    }

    this.assertAcyclicStageOrder(dag.stages);
    return dag;
  }

  async upsertWorkflowPolicy(
    input: UpsertWorkflowPolicyInput,
  ): Promise<WorkflowDagRecord> {
    if (input.stages.length === 0) {
      throw new BadRequestException(
        'Workflow policy must define at least one approval stage.',
      );
    }

    const seen = new Set<number>();
    for (const stage of input.stages) {
      if (seen.has(stage.stageOrder)) {
        throw new BadRequestException(
          `Duplicate stageOrder ${stage.stageOrder} in workflow policy.`,
        );
      }
      seen.add(stage.stageOrder);
    }

    return this.repository.upsertWorkflowPolicy(input);
  }

  listPendingApprovals(
    tenantId: string,
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    return this.repository.listPendingApprovals(tenantId);
  }

  createWorkflowInstance(
    input: CreateWorkflowInstanceInput,
  ): Promise<ApprovalWorkflowInstanceRecord> {
    return this.repository.createWorkflowInstance(input);
  }

  async evaluateStageTransition(
    input: EvaluateStageTransitionInput,
  ): Promise<StageTransitionResult> {
    // Optimistic targetVersion guard (D18): auto-invalidate stale approvals
    if (input.expectedTargetVersion !== input.actualTargetVersion) {
      return {
        allowed: false,
        nextState: 'INVALIDATED',
        nextStageOrder: null,
        escalateToRef: null,
        reason: `Stale approval target version: expected ${input.expectedTargetVersion}, actual ${input.actualTargetVersion}.`,
        actedOnBehalfOfId: null,
      };
    }

    if (input.decision === 'CANCEL') {
      return {
        allowed: true,
        nextState: 'CANCELLED',
        nextStageOrder: null,
        escalateToRef: null,
        reason: 'Workflow cancelled.',
        actedOnBehalfOfId: null,
      };
    }

    // Strict Four-Eyes Segregation of Duties (D18): NO self-approval bypass
    if (input.decision === 'APPROVE' && input.actorUserId === input.requesterId) {
      return {
        allowed: false,
        nextState: input.currentState,
        nextStageOrder: input.currentStageOrder,
        escalateToRef: null,
        reason: 'Four-Eyes SoD violation: requester cannot approve their own submission.',
        actedOnBehalfOfId: null,
      };
    }

    const dag = await this.resolveWorkflowDag(input.actionKey, input.tenantId);
    if (!dag) {
      throw new BadRequestException(
        `No active ApprovalPolicy found for actionKey "${input.actionKey}".`,
      );
    }

    const orderedStages = [...dag.stages].sort((a, b) => a.stageOrder - b.stageOrder);
    const currentIndex = orderedStages.findIndex(
      (stage) => stage.stageOrder === input.currentStageOrder,
    );
    if (currentIndex === -1) {
      throw new BadRequestException(
        `Stage order ${input.currentStageOrder} does not exist in policy "${dag.policy.policyId}".`,
      );
    }

    const currentStage = orderedStages[currentIndex];
    const delegation = dag.activeDelegations.find(
      (entry) =>
        entry.toUserId === input.actorUserId &&
        entry.fromUserId !== input.requesterId,
    );
    const actedOnBehalfOfId = delegation ? delegation.fromUserId : null;

    if (input.decision === 'ESCALATE') {
      // SLA breach auto-escalates; never auto-approves.
      return {
        allowed: true,
        nextState: 'ESCALATED',
        nextStageOrder: currentStage.stageOrder,
        escalateToRef: currentStage.escalateToRef,
        reason: 'SLA breached; escalated to configured target without auto-approval.',
        actedOnBehalfOfId,
      };
    }

    if (input.decision === 'REJECT') {
      return {
        allowed: true,
        nextState: 'REJECTED',
        nextStageOrder: null,
        escalateToRef: null,
        reason: 'Rejected at current approval stage.',
        actedOnBehalfOfId,
      };
    }

    const requiredQuorum = currentStage.mode === 'PAR_ANY' ? 1 : currentStage.quorum;
    const approvalsAfterThis = (input.approvalsInStage ?? 0) + 1;
    if (approvalsAfterThis < requiredQuorum) {
      return {
        allowed: true,
        nextState: 'PENDING',
        nextStageOrder: currentStage.stageOrder,
        escalateToRef: null,
        reason: `Quorum pending (${approvalsAfterThis}/${requiredQuorum}).`,
        actedOnBehalfOfId,
      };
    }

    const nextStage = orderedStages[currentIndex + 1];
    if (!nextStage) {
      return {
        allowed: true,
        nextState: 'APPROVED',
        nextStageOrder: null,
        escalateToRef: null,
        reason: 'All approval stages satisfied.',
        actedOnBehalfOfId,
      };
    }

    return {
      allowed: true,
      nextState: 'PENDING',
      nextStageOrder: nextStage.stageOrder,
      escalateToRef: null,
      reason: `Advanced to stage ${nextStage.stageOrder}.`,
      actedOnBehalfOfId,
    };
  }

  async decideApproval(
    input: DecideApprovalInput,
  ): Promise<DecideApprovalResult> {
    const instance = await this.repository.findWorkflowInstanceById(
      input.tenantId,
      input.workflowId,
    );
    if (!instance) {
      throw new NotFoundException(
        `Approval workflow instance "${input.workflowId}" not found.`,
      );
    }

    if (instance.decision !== 'PENDING' && instance.decision !== 'ESCALATED') {
      throw new BadRequestException(
        `Workflow "${input.workflowId}" is already in terminal state "${instance.decision}".`,
      );
    }

    const actionKey =
      typeof instance.stepsSnapshot?.actionKey === 'string'
        ? instance.stepsSnapshot.actionKey
        : instance.targetEntityType;

    const existingApprovals = await this.repository.countStageApprovals(
      input.tenantId,
      instance.workflowId,
      instance.currentStage,
    );

    const transition = await this.evaluateStageTransition({
      actionKey,
      tenantId: input.tenantId,
      requesterId: instance.requesterId,
      actorUserId: input.actorUserId,
      currentStageOrder: instance.currentStage,
      currentState: instance.decision as UnifiedWorkflowState,
      decision: input.decision,
      expectedTargetVersion: instance.targetVersion,
      actualTargetVersion: input.actualTargetVersion,
      approvalsInStage: existingApprovals,
    });

    if (!transition.allowed && transition.nextState !== 'INVALIDATED') {
      throw new BadRequestException(transition.reason);
    }

    const wormRecord = await this.knowledgePrep.appendWormRecord({
      tenantId: input.tenantId,
      moduleKey: 'APPROVAL_ROUTING',
      snapshotId: instance.snapshotId ?? instance.workflowId,
      action: `APPROVAL_${transition.nextState}`,
      actorId: input.actorUserId,
      beforeState: {
        workflowId: instance.workflowId,
        decision: instance.decision,
        currentStage: instance.currentStage,
        targetVersion: instance.targetVersion,
      },
      afterState: {
        workflowId: instance.workflowId,
        decision: transition.nextState,
        nextStageOrder: transition.nextStageOrder,
        actualTargetVersion: input.actualTargetVersion,
        reason: transition.reason,
      },
    });

    const nextDecision: ApprovalDecisionValue =
      transition.nextState === 'INVALIDATED'
        ? 'INVALIDATED'
        : transition.nextState === 'PENDING'
          ? 'PENDING'
          : (transition.nextState as ApprovalDecisionValue);

    const persisted = await this.repository.recordWorkflowDecision({
      tenantId: input.tenantId,
      workflowId: instance.workflowId,
      stageOrder: instance.currentStage,
      actorUserId: input.actorUserId,
      onBehalfOfId: transition.actedOnBehalfOfId,
      nextDecision,
      actionDecision:
        transition.nextState === 'INVALIDATED'
          ? 'INVALIDATED'
          : DECISION_TO_ENUM[input.decision],
      nextStage: transition.nextStageOrder ?? instance.currentStage,
      channel: input.channel ?? 'WEB',
      comment: input.comment ?? transition.reason,
      wormAuditId: wormRecord.entryId,
    });

    return { transition, persisted };
  }

  private assertAcyclicStageOrder(stages: ApprovalStageRecord[]): void {
    const seen = new Set<number>();
    for (const stage of stages) {
      if (seen.has(stage.stageOrder)) {
        throw new BadRequestException(
          `Duplicate stageOrder ${stage.stageOrder} detected in workflow DAG.`,
        );
      }
      seen.add(stage.stageOrder);
    }
  }
}
