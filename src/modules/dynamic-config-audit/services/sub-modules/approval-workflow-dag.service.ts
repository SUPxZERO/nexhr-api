import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type ActorApprovalRoles,
  type ApprovalDecisionValue,
  type ApprovalStageInput,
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

export const DEFAULT_BACKDATE_EXTRA_STAGE_DAYS = 31;
const MS_PER_DAY = 86_400_000;
const MIN_HMAC_SECRET_LENGTH = 32;

export type WorkflowStageNodeInput = Pick<
  ApprovalStageInput,
  'stageOrder' | 'quorum' | 'approverRef' | 'escalateToRef'
> & {
  nextStageOrder?: number | null;
  dependsOn?: readonly number[];
  escalateToStageOrder?: number | null;
};

export interface ApprovalTokenPayload {
  workflowId: string;
  stageOrder: number;
  approverUserId: string;
  targetVersion: number;
  expiresAt: number;
}

export function resolveBackdateExtraStageDays(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.BACKDATE_EXTRA_STAGE_DAYS;
  if (!raw) {
    return DEFAULT_BACKDATE_EXTRA_STAGE_DAYS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < 1) {
    return DEFAULT_BACKDATE_EXTRA_STAGE_DAYS;
  }
  return parsed;
}

export function isBackdateBeyondThreshold(
  effectiveDate: Date | string,
  referenceDate: Date | string = new Date(),
  thresholdDays: number = resolveBackdateExtraStageDays(),
): boolean {
  const effMs =
    effectiveDate instanceof Date
      ? effectiveDate.getTime()
      : Date.parse(effectiveDate);
  const refMs =
    referenceDate instanceof Date
      ? referenceDate.getTime()
      : Date.parse(referenceDate);

  if (!Number.isFinite(effMs) || !Number.isFinite(refMs)) {
    throw new BadRequestException(
      'Invalid effectiveDate or referenceDate supplied for backdate policy check.',
    );
  }

  return refMs - effMs > thresholdDays * MS_PER_DAY;
}

export function resolveApprovalHmacSecret(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const secret = env.APPROVAL_HMAC_SECRET ?? env.APPROVAL_TOKEN_SECRET ?? '';
  if (!secret || secret.trim().length === 0) {
    throw new ForbiddenException(
      'Approval HMAC secret is not configured; refusing to verify or sign approval tokens.',
    );
  }
  if (env.NODE_ENV === 'production' && secret.length < MIN_HMAC_SECRET_LENGTH) {
    throw new ForbiddenException(
      `Approval HMAC secret must be at least ${MIN_HMAC_SECRET_LENGTH} characters in production.`,
    );
  }
  return secret;
}

export function signApprovalToken(
  payload: ApprovalTokenPayload,
  secret?: string,
): string {
  const resolvedSecret = secret ?? resolveApprovalHmacSecret();
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  const signature = createHmac('sha256', resolvedSecret)
    .update(encodedPayload)
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function verifyApprovalToken(
  token: string,
  expected: {
    workflowId: string;
    stageOrder: number;
    approverUserId: string;
    targetVersion: number;
  },
  options: { secret?: string; nowMs?: number } = {},
): ApprovalTokenPayload {
  const resolvedSecret = options.secret ?? resolveApprovalHmacSecret();
  const nowMs = options.nowMs ?? Date.now();

  if (typeof token !== 'string' || !token.includes('.')) {
    throw new UnauthorizedException('Malformed approval token.');
  }
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new UnauthorizedException('Malformed approval token.');
  }

  const [encodedPayload, providedSigB64] = parts;
  const expectedSigBuf = createHmac('sha256', resolvedSecret)
    .update(encodedPayload)
    .digest();
  let providedSigBuf: Buffer;
  try {
    providedSigBuf = Buffer.from(providedSigB64, 'base64url');
  } catch {
    throw new UnauthorizedException('Invalid approval token signature encoding.');
  }

  if (
    providedSigBuf.length !== expectedSigBuf.length ||
    !timingSafeEqual(providedSigBuf, expectedSigBuf)
  ) {
    throw new UnauthorizedException('Invalid approval token signature.');
  }

  let parsed: Partial<ApprovalTokenPayload>;
  try {
    parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as Partial<ApprovalTokenPayload>;
  } catch {
    throw new UnauthorizedException('Invalid approval token payload.');
  }

  if (
    typeof parsed.workflowId !== 'string' ||
    typeof parsed.approverUserId !== 'string' ||
    typeof parsed.stageOrder !== 'number' ||
    typeof parsed.targetVersion !== 'number' ||
    typeof parsed.expiresAt !== 'number' ||
    !Number.isFinite(parsed.expiresAt)
  ) {
    throw new UnauthorizedException('Incomplete approval token payload.');
  }

  if (parsed.expiresAt <= nowMs) {
    throw new UnauthorizedException('Approval token has expired.');
  }

  if (
    normalizeUserId(parsed.workflowId) !==
      normalizeUserId(expected.workflowId) ||
    normalizeUserId(parsed.approverUserId) !==
      normalizeUserId(expected.approverUserId) ||
    parsed.stageOrder !== expected.stageOrder ||
    parsed.targetVersion !== expected.targetVersion
  ) {
    throw new ForbiddenException(
      'Approval token does not match the requested workflow, stage, actor, or target version.',
    );
  }

  return parsed as ApprovalTokenPayload;
}

function normalizeUserId(id: string): string {
  return id.trim().toLowerCase();
}

/**
 * Validates that a workflow stage graph is a valid, non-empty Directed Acyclic Graph (DAG):
 * - Unique positive integer stageOrder and positive integer quorum.
 * - Rejects self-loops (node -> node) and multi-node cycles via Kahn's algorithm.
 * - Rejects dangling edge targets, orphan/unreachable nodes (when explicit edges exist),
 *   missing terminal states, and self-referential `escalateToRef === approverRef`.
 */
export function validateWorkflowDagGraph(
  stages: readonly WorkflowStageNodeInput[],
): void {
  if (!stages || stages.length === 0) {
    throw new BadRequestException(
      'Workflow policy must define at least one approval stage.',
    );
  }

  const nodes = new Set<number>();
  for (const stage of stages) {
    if (!Number.isInteger(stage.stageOrder) || stage.stageOrder < 1) {
      throw new BadRequestException(
        `Invalid stageOrder "${String(stage.stageOrder)}". Must be a positive integer.`,
      );
    }
    if (nodes.has(stage.stageOrder)) {
      throw new BadRequestException(
        `Duplicate stageOrder ${stage.stageOrder} detected in workflow DAG.`,
      );
    }
    if (!Number.isInteger(stage.quorum) || stage.quorum < 1) {
      throw new BadRequestException(
        `Invalid quorum "${String(stage.quorum)}" at stage ${stage.stageOrder}. Must be a positive integer.`,
      );
    }
    if (
      stage.escalateToRef &&
      stage.approverRef &&
      stage.escalateToRef.trim().toUpperCase() ===
        stage.approverRef.trim().toUpperCase()
    ) {
      throw new BadRequestException(
        `Self-referential escalation loop detected at stage ${stage.stageOrder}: escalateToRef cannot equal approverRef.`,
      );
    }
    nodes.add(stage.stageOrder);
  }

  const adjacency = new Map<number, Set<number>>();
  const inDegree = new Map<number, number>();
  const outDegree = new Map<number, number>();
  for (const order of nodes) {
    adjacency.set(order, new Set());
    inDegree.set(order, 0);
    outDegree.set(order, 0);
  }

  let hasExplicitEdges = false;
  const addEdge = (from: number, to: number): void => {
    hasExplicitEdges = true;
    if (from === to) {
      throw new BadRequestException(
        `DAG self-loop detected at stage ${from}.`,
      );
    }
    if (!nodes.has(to)) {
      throw new BadRequestException(
        `Workflow DAG edge from stage ${from} references missing target stage ${to}.`,
      );
    }
    const targets = adjacency.get(from)!;
    if (!targets.has(to)) {
      targets.add(to);
      inDegree.set(to, (inDegree.get(to) ?? 0) + 1);
      outDegree.set(from, (outDegree.get(from) ?? 0) + 1);
    }
  };

  for (const stage of stages) {
    if (stage.nextStageOrder !== undefined && stage.nextStageOrder !== null) {
      addEdge(stage.stageOrder, stage.nextStageOrder);
    }
    if (
      stage.escalateToStageOrder !== undefined &&
      stage.escalateToStageOrder !== null
    ) {
      addEdge(stage.stageOrder, stage.escalateToStageOrder);
    }
    if (Array.isArray(stage.dependsOn)) {
      for (const dep of stage.dependsOn) {
        if (!nodes.has(dep)) {
          throw new BadRequestException(
            `Workflow DAG stage ${stage.stageOrder} dependsOn missing stage ${dep}.`,
          );
        }
        addEdge(dep, stage.stageOrder);
      }
    }
  }

  if (!hasExplicitEdges) {
    // Implicit sequential DAG ordered ascending by stageOrder
    const sorted = [...nodes].sort((a, b) => a - b);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      addEdge(sorted[i], sorted[i + 1]);
    }
  }

  // Kahn's topological sort for multi-node cycle detection
  const queue: number[] = [];
  for (const [order, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(order);
    }
  }

  const visited: number[] = [];
  const workingInDegree = new Map(inDegree);
  while (queue.length > 0) {
    const current = queue.shift()!;
    visited.push(current);
    for (const next of adjacency.get(current) ?? []) {
      const nextDeg = (workingInDegree.get(next) ?? 0) - 1;
      workingInDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }

  if (visited.length !== nodes.size) {
    throw new BadRequestException(
      'Cycle detected in approval workflow DAG; stages must form a directed acyclic graph.',
    );
  }

  // Terminal state check (at least one stage with out-degree 0)
  let terminalCount = 0;
  for (const deg of outDegree.values()) {
    if (deg === 0) {
      terminalCount += 1;
    }
  }
  if (terminalCount === 0) {
    throw new BadRequestException(
      'Workflow DAG must contain at least one terminal stage.',
    );
  }

  // Reachability check from primary root (lowest stageOrder) when explicit edges exist
  const root = Math.min(...nodes);
  const reachable = new Set<number>([root]);
  const bfs: number[] = [root];
  while (bfs.length > 0) {
    const cur = bfs.shift()!;
    for (const next of adjacency.get(cur) ?? []) {
      if (!reachable.has(next)) {
        reachable.add(next);
        bfs.push(next);
      }
    }
  }
  if (reachable.size !== nodes.size) {
    const orphans = [...nodes]
      .filter((order) => !reachable.has(order))
      .sort((a, b) => a - b);
    throw new BadRequestException(
      `Unreachable orphan stage(s) detected in workflow DAG: ${orphans.join(', ')}.`,
    );
  }
}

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
  effectiveDate?: Date | string | null;
  referenceDate?: Date | string | null;
  extraBackdateApproved?: boolean;
}

export interface DecideApprovalInput {
  tenantId: string;
  workflowId: string;
  actorUserId: string;
  decision: 'APPROVE' | 'REJECT' | 'CANCEL' | 'ESCALATE';
  actualTargetVersion: number;
  comment?: string | null;
  channel?: string;
  approvalToken?: string;
  effectiveDate?: Date | string | null;
  referenceDate?: Date | string | null;
}

export interface StageTransitionResult {
  allowed: boolean;
  nextState: UnifiedWorkflowState;
  nextStageOrder: number | null;
  escalateToRef: string | null;
  reason: string;
  actedOnBehalfOfId: string | null;
  denialKind?:
    | 'FOUR_EYES'
    | 'DUPLICATE_VOTE'
    | 'FORBIDDEN'
    | 'STALE_VERSION'
    | 'BACKDATE_EXTRA_STAGE';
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
const TERMINAL_STATES: ReadonlySet<UnifiedWorkflowState> = new Set([
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'INVALIDATED',
]);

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
    return normalizeUserId(userId) === normalizeUserId(approverRef);
  }

  const normalizedRef = approverRef.toUpperCase();
  return (
    roles.roleNames.some((r) => r.trim().toUpperCase() === normalizedRef) ||
    roles.roleIds.includes(approverRef)
  );
}

function isDelegationEligibleNow(
  delegation: WorkflowDagRecord['activeDelegations'][number],
  actionKey: string,
  requesterNorm: string,
  actorNorm: string,
  nowMs: number,
): boolean {
  if (!delegation.isActive) {
    return false;
  }
  const fromNorm = normalizeUserId(delegation.fromUserId);
  const toNorm = normalizeUserId(delegation.toUserId);
  if (toNorm !== actorNorm || fromNorm === requesterNorm || fromNorm === toNorm) {
    return false;
  }
  const validFromMs =
    delegation.validFrom instanceof Date
      ? delegation.validFrom.getTime()
      : Date.parse(String(delegation.validFrom));
  const validToMs =
    delegation.validTo instanceof Date
      ? delegation.validTo.getTime()
      : Date.parse(String(delegation.validTo));
  if (
    Number.isFinite(validFromMs) &&
    Number.isFinite(validToMs) &&
    (nowMs < validFromMs || nowMs > validToMs)
  ) {
    return false;
  }
  if (
    Array.isArray(delegation.actionKeys) &&
    delegation.actionKeys.length > 0 &&
    !delegation.actionKeys.includes('*') &&
    !delegation.actionKeys.includes(actionKey)
  ) {
    return false;
  }
  return true;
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
    validateWorkflowDagGraph(input.stages);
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
    if (!input.requesterId?.trim()) {
      throw new BadRequestException('requesterId is required.');
    }
    if (!Number.isInteger(input.totalStages) || input.totalStages < 1) {
      throw new BadRequestException(
        'Workflow totalStages must be a positive integer.',
      );
    }
    if (!Number.isInteger(input.targetVersion) || input.targetVersion < 1) {
      throw new BadRequestException(
        'Workflow targetVersion must be a positive integer.',
      );
    }
    return this.repository.createWorkflowInstance(input);
  }

  async evaluateStageTransition(
    input: EvaluateStageTransitionInput,
  ): Promise<StageTransitionResult> {
    if (TERMINAL_STATES.has(input.currentState)) {
      return {
        allowed: false,
        nextState: input.currentState,
        nextStageOrder: null,
        escalateToRef: null,
        reason: `Workflow is already in terminal state "${input.currentState}".`,
        actedOnBehalfOfId: null,
        denialKind: 'FORBIDDEN',
      };
    }

    const actorNorm = normalizeUserId(input.actorUserId);
    const requesterNorm = normalizeUserId(input.requesterId);

    const actorRoles = await this.loadActorRoles(
      input.tenantId,
      input.actorUserId,
      input.actorRoles,
    );

    // 1. CANCEL is strictly restricted to requesterId or OWNER / HR_ADMIN
    if (input.decision === 'CANCEL') {
      const isRequester = actorNorm === requesterNorm;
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
    if (actorNorm === requesterNorm) {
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

    // 4. Sybil duplicate-vote check on the current stage (normalized IDs)
    const votedActors = new Set(
      (input.votedActorIds ?? []).map(normalizeUserId),
    );
    const votedDelegators = new Set(
      (input.votedOnBehalfOfIds ?? []).map(normalizeUserId),
    );

    if (votedActors.has(actorNorm)) {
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

    if (votedDelegators.has(actorNorm)) {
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
    const nowMs = Date.now();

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
        const candidateDelegations = dag.activeDelegations.filter((entry) =>
          isDelegationEligibleNow(
            entry,
            input.actionKey,
            requesterNorm,
            actorNorm,
            nowMs,
          ),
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

          const delegatorNorm = normalizeUserId(delegation.fromUserId);
          if (
            votedActors.has(delegatorNorm) ||
            votedDelegators.has(delegatorNorm)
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
      const isAnyStage =
        currentStage.approverRef.trim() === '*' ||
        currentStage.approverType.trim().toUpperCase() === 'ANY';
      if (!isAnyStage) {
        return {
          allowed: false,
          nextState: input.currentState,
          nextStageOrder: input.currentStageOrder,
          escalateToRef: null,
          reason: `Actor role context unavailable; cannot authorize stage ${currentStage.stageOrder} requiring "${currentStage.approverRef}".`,
          actedOnBehalfOfId: null,
          denialKind: 'FORBIDDEN',
        };
      }
      const delegation = dag.activeDelegations.find((entry) => {
        const delegatorNorm = normalizeUserId(entry.fromUserId);
        return (
          isDelegationEligibleNow(
            entry,
            input.actionKey,
            requesterNorm,
            actorNorm,
            nowMs,
          ) &&
          !votedActors.has(delegatorNorm) &&
          !votedDelegators.has(delegatorNorm)
        );
      });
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
      // Backdate > BACKDATE_EXTRA_STAGE_DAYS (default 31d) extra approval stage enforcement
      const rawEffectiveDate =
        input.effectiveDate ??
        (typeof dag.policy.conditionsJson?.effectiveDate === 'string'
          ? dag.policy.conditionsJson.effectiveDate
          : null);
      if (rawEffectiveDate && !input.extraBackdateApproved) {
        const thresholdDays = resolveBackdateExtraStageDays();
        if (
          isBackdateBeyondThreshold(
            rawEffectiveDate,
            input.referenceDate ?? new Date(),
            thresholdDays,
          ) &&
          orderedStages.length < 2
        ) {
          return {
            allowed: false,
            nextState: input.currentState,
            nextStageOrder: currentStage.stageOrder,
            escalateToRef: currentStage.escalateToRef,
            reason: `Action is backdated beyond ${thresholdDays} days and requires an additional approval stage.`,
            actedOnBehalfOfId,
            denialKind: 'BACKDATE_EXTRA_STAGE',
          };
        }
      }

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

    if (input.approvalToken !== undefined) {
      verifyApprovalToken(input.approvalToken, {
        workflowId: instance.workflowId,
        stageOrder: instance.currentStage,
        approverUserId: input.actorUserId,
        targetVersion: input.actualTargetVersion,
      });
    }

    const actionKey =
      typeof instance.stepsSnapshot?.actionKey === 'string'
        ? instance.stepsSnapshot.actionKey
        : instance.targetEntityType;

    const voteSummary = await port.getStageVoteSummary(instance.currentStage);
    const needsDag =
      input.decision !== 'CANCEL' &&
      normalizeUserId(input.actorUserId) !==
        normalizeUserId(instance.requesterId) &&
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
      effectiveDate: input.effectiveDate,
      referenceDate: input.referenceDate,
    });

    if (!transition.allowed && transition.nextState !== 'INVALIDATED') {
      if (transition.denialKind === 'DUPLICATE_VOTE') {
        throw new ConflictException(transition.reason);
      }
      if (
        transition.denialKind === 'FORBIDDEN' ||
        transition.denialKind === 'BACKDATE_EXTRA_STAGE'
      ) {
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
    validateWorkflowDagGraph(stages);
  }
}
