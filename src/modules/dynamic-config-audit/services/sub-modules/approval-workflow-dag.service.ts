import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type ApprovalStageRecord,
  type IDynamicConfigRepository,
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

export interface StageTransitionResult {
  allowed: boolean;
  nextState: UnifiedWorkflowState;
  nextStageOrder: number | null;
  escalateToRef: string | null;
  reason: string;
  actedOnBehalfOfId: string | null;
}

@Injectable()
export class ApprovalWorkflowDagService {
  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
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
