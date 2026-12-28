import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type ActorApprovalRoles,
  type ApprovalDecisionValue,
  type ApprovalStageRecord,
  type ApprovalWorkflowInstanceRecord,
  type CreateWorkflowInstanceInput,
  type IDynamicConfigRepository,
  type ListFilterSortQuery,
  type LockedApprovalDecisionPort,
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
  actorRoles?: ActorApprovalRoles;
  votedActorIds?: readonly string[];
  votedOnBehalfOfIds?: readonly string[];
  preloadedDag?: WorkflowDagRecord | null;
  resolveUserRoles?: (userId: string) => Promise<ActorApprovalRoles>;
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
  denialKind?: 'FOUR_EYES' | 'DUPLICATE_VOTE' | 'FORBIDDEN' | 'STALE_VERSION';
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

const CANCEL_ADMIN_ROLES = new Set(['OWNER', 'HR_ADMIN']);

function matchesStageApprover(
  userId: string,
  roles: ActorApprovalRoles,
  stage: ApprovalStageRecord,
): boolean {
  const approverType = stage.approverType.trim().toUpperCase();
  const approverRef = stage.approverRef.trim();

  if (approverRef === '*' || approverType === 'ANY') {
    return true;
  }

  if (approverType === 'USER') {
    return userId === approverRef;
  }

  const normalizedRef = approverRef.toUpperCase();
  return (
    roles.roleNames.some((r) => r.trim().toUpperCase() === normalizedRef) ||
    roles.roleIds.includes(approverRef)
  );
}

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
    options?: ListFilterSortQuery,
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    return this.repository.listPendingApprovals(tenantId, options);
  }

  createWorkflowInstance(
    input: CreateWorkflowInstanceInput,
  ): Promise<ApprovalWorkflowInstanceRecord> {
    return this.repository.createWorkflowInstance(input);
  }

  async evaluateStageTransition(
    input: EvaluateStageTransitionInput,
  ): Promise<StageTransitionResult> {
    const actorRoles = await this.loadActorRoles(
      input.tenantId,
      input.actorUserId,
      input.actorRoles,
    );

    // 1. CANCEL is strictly restricted to requesterId or OWNER / HR_ADMIN
    if (input.decision === 'CANCEL') {
      const isRequester = input.actorUserId === input.requesterId;
      const isAdmin =
        actorRoles !== undefined &&
        actorRoles.roleNames.some((role) =>
          CANCEL_ADMIN_ROLES.has(role.trim().toUpperCase()),
        );

      if (!isRequester && !isAdmin) {
        return {
          allowed: false,
          nextState: input.currentState,
          nextStageOrder: input.currentStageOrder,
          escalateToRef: null,
          reason:
            'Only the workflow requester or an OWNER/HR_ADMIN may cancel an approval workflow.',
          actedOnBehalfOfId: null,
          denialKind: 'FORBIDDEN',
        };
      }

      if (input.expectedTargetVersion !== input.actualTargetVersion) {
        return {
          allowed: false,
          nextState: 'INVALIDATED',
          nextStageOrder: null,
          escalateToRef: null,
          reason: `Stale approval target version: expected ${input.expectedTargetVersion}, actual ${input.actualTargetVersion}.`,
          actedOnBehalfOfId: null,
          denialKind: 'STALE_VERSION',
        };
      }

      return {
        allowed: true,
        nextState: 'CANCELLED',
        nextStageOrder: null,
        escalateToRef: null,
        reason: 'Workflow cancelled.',
        actedOnBehalfOfId: null,
      };
    }

    // 2. Strict Four-Eyes Segregation of Duties (D18): requester cannot decide their own submission
    if (input.actorUserId === input.requesterId) {
      return {
        allowed: false,
        nextState: input.currentState,
        nextStageOrder: input.currentStageOrder,
        escalateToRef: null,
        reason:
          'Four-Eyes SoD violation: requester cannot approve or decide their own submission.',
        actedOnBehalfOfId: null,
        denialKind: 'FOUR_EYES',
      };
    }

    // 3. Optimistic targetVersion guard (D18): auto-invalidate stale approvals
    if (input.expectedTargetVersion !== input.actualTargetVersion) {
      return {
        allowed: false,
        nextState: 'INVALIDATED',
        nextStageOrder: null,
        escalateToRef: null,
        reason: `Stale approval target version: expected ${input.expectedTargetVersion}, actual ${input.actualTargetVersion}.`,
        actedOnBehalfOfId: null,
        denialKind: 'STALE_VERSION',
      };
    }

    // 4. Sybil duplicate-vote check on the current stage
    const votedActors = new Set(input.votedActorIds ?? []);
    const votedDelegators = new Set(input.votedOnBehalfOfIds ?? []);

    if (votedActors.has(input.actorUserId)) {
      return {
        allowed: false,
        nextState: input.currentState,
        nextStageOrder: input.currentStageOrder,
        escalateToRef: null,
        reason:
          'Duplicate vote rejected: actor has already voted on this approval stage.',
        actedOnBehalfOfId: null,
        denialKind: 'DUPLICATE_VOTE',
      };
    }

    if (votedDelegators.has(input.actorUserId)) {
      return {
        allowed: false,
        nextState: input.currentState,
        nextStageOrder: input.currentStageOrder,
        escalateToRef: null,
        reason:
          'Duplicate vote rejected: a delegate has already voted on behalf of this approver on the current stage.',
        actedOnBehalfOfId: null,
        denialKind: 'DUPLICATE_VOTE',
      };
    }

    const dag =
      input.preloadedDag !== undefined
        ? input.preloadedDag
        : await this.resolveWorkflowDag(input.actionKey, input.tenantId);
    if (!dag) {
      throw new BadRequestException(
        `No active ApprovalPolicy found for actionKey "${input.actionKey}".`,
      );
    }
    this.assertAcyclicStageOrder(dag.stages);

    const orderedStages = [...dag.stages].sort(
      (a, b) => a.stageOrder - b.stageOrder,
    );
    const currentIndex = orderedStages.findIndex(
      (stage) => stage.stageOrder === input.currentStageOrder,
    );
    if (currentIndex === -1) {
      throw new BadRequestException(
        `Stage order ${input.currentStageOrder} does not exist in policy "${dag.policy.policyId}".`,
      );
    }

    const currentStage = orderedStages[currentIndex];

    // 5. Verify actor holds currentStage.approverRef directly, OR holds an active eligible delegation
    //    where fromUserId holds currentStage.approverRef and fromUserId has NOT also voted on this stage.
    let actedOnBehalfOfId: string | null = null;
    if (actorRoles !== undefined) {
      const holdsDirectRole = matchesStageApprover(
        input.actorUserId,
        actorRoles,
        currentStage,
      );

      if (!holdsDirectRole) {
        const candidateDelegations = dag.activeDelegations.filter(
          (entry) =>
            entry.toUserId === input.actorUserId &&
            entry.fromUserId !== input.requesterId,
        );

        let matchedDelegationFromId: string | null = null;
        let blockedBecauseDelegatorVoted = false;

        for (const delegation of candidateDelegations) {
          const delegatorRoles = input.resolveUserRoles
            ? await input.resolveUserRoles(delegation.fromUserId)
            : await this.loadActorRoles(input.tenantId, delegation.fromUserId);

          const delegatorEligible =
            delegatorRoles !== undefined &&
            matchesStageApprover(
              delegation.fromUserId,
              delegatorRoles,
              currentStage,
            );

          if (!delegatorEligible) {
            continue;
          }

          if (
            votedActors.has(delegation.fromUserId) ||
            votedDelegators.has(delegation.fromUserId)
          ) {
            blockedBecauseDelegatorVoted = true;
            continue;
          }

          matchedDelegationFromId = delegation.fromUserId;
          break;
        }

        if (!matchedDelegationFromId) {
          if (blockedBecauseDelegatorVoted) {
            return {
              allowed: false,
              nextState: input.currentState,
              nextStageOrder: input.currentStageOrder,
              escalateToRef: null,
              reason:
                'Delegated vote rejected: delegator has already voted on this approval stage.',
              actedOnBehalfOfId: null,
              denialKind: 'DUPLICATE_VOTE',
            };
          }

          return {
            allowed: false,
            nextState: input.currentState,
            nextStageOrder: input.currentStageOrder,
            escalateToRef: null,
            reason: `Actor does not hold required approver role "${currentStage.approverRef}" (or an active eligible delegation) for stage ${currentStage.stageOrder}.`,
            actedOnBehalfOfId: null,
            denialKind: 'FORBIDDEN',
          };
        }

        actedOnBehalfOfId = matchedDelegationFromId;
      }
    } else {
      const delegation = dag.activeDelegations.find(
        (entry) =>
          entry.toUserId === input.actorUserId &&
          entry.fromUserId !== input.requesterId &&
          !votedActors.has(entry.fromUserId) &&
          !votedDelegators.has(entry.fromUserId),
      );
      actedOnBehalfOfId = delegation ? delegation.fromUserId : null;
    }

    if (input.decision === 'ESCALATE') {
      // SLA breach auto-escalates; never auto-approves.
      return {
        allowed: true,
        nextState: 'ESCALATED',
        nextStageOrder: currentStage.stageOrder,
        escalateToRef: currentStage.escalateToRef,
        reason:
          'SLA breached; escalated to configured target without auto-approval.',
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

    const requiredQuorum =
      currentStage.mode === 'PAR_ANY' ? 1 : currentStage.quorum;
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
    if (this.repository.executeLockedApprovalDecision) {
      return this.repository.executeLockedApprovalDecision(
        input.tenantId,
        input.workflowId,
        input.actorUserId,
        (port) => this.executeDecideWithPort(input, port),
      );
    }

    // Fallback path for lightweight mock repositories in isolated unit specs
    const instance = await this.repository.findWorkflowInstanceById(
      input.tenantId,
      input.workflowId,
    );
    const actorRoles =
      (await this.loadActorRoles(input.tenantId, input.actorUserId)) ?? {
        roleNames: [],
        roleIds: [],
      };

    const fallbackPort: LockedApprovalDecisionPort = {
      instance,
      actorRoles,
      getStageVoteSummary: async (stageOrder: number) => {
        if (this.repository.getStageVoteSummary) {
          return this.repository.getStageVoteSummary(
            input.tenantId,
            input.workflowId,
            stageOrder,
          );
        }
        const distinctApprovalCount = await this.repository.countStageApprovals(
          input.tenantId,
          input.workflowId,
          stageOrder,
        );
        return {
          distinctApprovalCount,
          votedActorIds: [],
          votedOnBehalfOfIds: [],
        };
      },
      findWorkflowDag: (actionKey: string) =>
        this.repository.findWorkflowDag(actionKey, input.tenantId),
      getUserRoles: async (userId: string) =>
        (await this.loadActorRoles(input.tenantId, userId)) ?? {
          roleNames: [],
          roleIds: [],
        },
      persistDecisionAndWorm: async ({ worm, decision }) => {
        const wormRecord = await this.knowledgePrep.appendWormRecord({
          tenantId: worm.tenantId,
          moduleKey: worm.entityType,
          snapshotId: worm.snapshotId ?? input.workflowId,
          workflowId: worm.workflowId,
          changeRequestId: worm.changeRequestId,
          action: worm.action,
          actorId: worm.actorUserId,
          beforeState:
            (worm.beforeAfterJson.before as Record<string, unknown> | null) ??
            null,
          afterState:
            (worm.beforeAfterJson.after as Record<string, unknown> | null) ??
            null,
        });
        return this.repository.recordWorkflowDecision({
          ...decision,
          wormAuditId: wormRecord.entryId,
        });
      },
    };

    return this.executeDecideWithPort(input, fallbackPort);
  }

  private async executeDecideWithPort(
    input: DecideApprovalInput,
    port: LockedApprovalDecisionPort,
  ): Promise<DecideApprovalResult> {
    const instance = port.instance;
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

    const voteSummary = await port.getStageVoteSummary(instance.currentStage);
    const needsDag =
      input.decision !== 'CANCEL' &&
      input.actorUserId !== instance.requesterId &&
      instance.targetVersion === input.actualTargetVersion;
    const preloadedDag = needsDag
      ? await port.findWorkflowDag(actionKey)
      : undefined;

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
      approvalsInStage: voteSummary.distinctApprovalCount,
      actorRoles: port.actorRoles,
      votedActorIds: voteSummary.votedActorIds,
      votedOnBehalfOfIds: voteSummary.votedOnBehalfOfIds,
      preloadedDag,
      resolveUserRoles: (userId) => port.getUserRoles(userId),
    });

    if (!transition.allowed && transition.nextState !== 'INVALIDATED') {
      if (transition.denialKind === 'DUPLICATE_VOTE') {
        throw new ConflictException(transition.reason);
      }
      if (transition.denialKind === 'FORBIDDEN') {
        throw new ForbiddenException(transition.reason);
      }
      throw new BadRequestException(transition.reason);
    }

    const nextDecision: ApprovalDecisionValue =
      transition.nextState === 'INVALIDATED'
        ? 'INVALIDATED'
        : transition.nextState === 'PENDING'
          ? 'PENDING'
          : (transition.nextState as ApprovalDecisionValue);

    const persisted = await port.persistDecisionAndWorm({
      worm: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        snapshotId: instance.snapshotId,
        changeRequestId: instance.changeRequestId,
        workflowId: instance.workflowId,
        action: `APPROVAL_${transition.nextState}`,
        entityType: 'APPROVAL_ROUTING',
        entityId: instance.workflowId,
        beforeAfterJson: {
          before: {
            workflowId: instance.workflowId,
            decision: instance.decision,
            currentStage: instance.currentStage,
            targetVersion: instance.targetVersion,
          },
          after: {
            workflowId: instance.workflowId,
            decision: transition.nextState,
            nextStageOrder: transition.nextStageOrder,
            actualTargetVersion: input.actualTargetVersion,
            actedOnBehalfOfId: transition.actedOnBehalfOfId,
            reason: transition.reason,
          },
        },
      },
      decision: {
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
      },
    });

    return { transition, persisted };
  }

  private async loadActorRoles(
    tenantId: string | undefined,
    userId: string,
    provided?: ActorApprovalRoles,
  ): Promise<ActorApprovalRoles | undefined> {
    if (provided !== undefined) {
      return provided;
    }
    if (!tenantId || !this.repository.getActorApprovalContext) {
      return undefined;
    }
    return this.repository.getActorApprovalContext(tenantId, userId);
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
