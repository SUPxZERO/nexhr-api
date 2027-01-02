import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { authenticator } from 'otplib';
import {
  BulkActionResponseDto,
  BulkItemResultDto,
  BulkItemStatus,
  MAX_BULK_ITEMS,
  buildBulkActionResponse,
} from '../../../../common/dto/bulk-action.dto';
import { assertUuidArray } from '../../../../common/utils/uuid.util';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type ActorApprovalRoles,
  type ActorStepUpMfaState,
  type AppendWormAuditEntryInput,
  type ApprovalDecisionValue,
  type ApprovalStageInput,
  type ApprovalStageRecord,
  type ApprovalWorkflowInstanceRecord,
  type CreateWorkflowInstanceInput,
  type IDynamicConfigRepository,
  type ListFilterSortQuery,
  type LockedApprovalDecisionPort,
  type RecordWorkflowDecisionResult,
  type ReportScopeContext,
  type UpsertWorkflowPolicyInput,
  type UserOrgScopeRecord,
  type WorkflowDagRecord,
} from '../../data-access/interfaces/dynamic-config.repository.interface';
import {
  extractFrozenDagFromStepsSnapshot,
  validateApprovalPolicyConditions,
} from './approval-condition-validator';

export const DEFAULT_BACKDATE_EXTRA_STAGE_DAYS = 31;
const MS_PER_DAY = 86_400_000;
const MIN_HMAC_SECRET_LENGTH = 32;
const MIN_HMAC_UNIQUE_CHARS = 8;
const STEP_UP_TOTP_VERIFIER = authenticator.clone({ window: 1 });
const STEP_UP_TOTP_REPLAY_TTL_MS = 90_000;
const WEAK_HMAC_SECRET_PREFIX_RE =
  /^(?:changeme|change[-_]?me|default[-_]?secret|dev[-_]?secret|test[-_]?secret|local[-_]?secret|secret|password|placeholder|nexhr[-_]?dev)/i;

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
  const hmacRaw = env.APPROVAL_HMAC_SECRET?.trim() ?? '';
  const tokenRaw = env.APPROVAL_TOKEN_SECRET?.trim() ?? '';
  const secret = hmacRaw || tokenRaw;
  if (!secret) {
    throw new ForbiddenException(
      'Approval HMAC secret is not configured; refusing to verify or sign approval tokens.',
    );
  }
  if (env.NODE_ENV === 'production') {
    if (secret.length < MIN_HMAC_SECRET_LENGTH) {
      throw new ForbiddenException(
        `Approval HMAC secret must be at least ${MIN_HMAC_SECRET_LENGTH} characters in production.`,
      );
    }
    const uniqueChars = new Set(secret).size;
    if (
      WEAK_HMAC_SECRET_PREFIX_RE.test(secret) ||
      uniqueChars < MIN_HMAC_UNIQUE_CHARS
    ) {
      throw new ForbiddenException(
        'Approval HMAC secret is weak or uses a placeholder value; configure a high-entropy secret in production.',
      );
    }
  }
  return secret;
}

export function signApprovalToken(
  payload: ApprovalTokenPayload,
  secret?: string,
): string {
  const resolvedSecret =
    secret !== undefined ? secret.trim() : resolveApprovalHmacSecret();
  if (!resolvedSecret) {
    throw new ForbiddenException(
      'Approval HMAC secret is not configured; refusing to sign approval tokens.',
    );
  }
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
  const resolvedSecret =
    options.secret !== undefined
      ? options.secret.trim()
      : resolveApprovalHmacSecret();
  if (!resolvedSecret) {
    throw new ForbiddenException(
      'Approval HMAC secret is not configured; refusing to verify approval tokens.',
    );
  }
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
  subjectUserId?: string | null;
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
  scopeContext?: ReportScopeContext;
  /** Internal flag set by decideApproval only after verifying all 4 solo-owner override invariants. */
  soloOwnerOverrideVerified?: boolean;
  /** Internal flag set by decideApproval so SoD WORM audit is written outside the locked tx once. */
  skipSodWormAudit?: boolean;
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
  scopeContext?: ReportScopeContext;
  soloOwnerOverride?: boolean;
  overrideReason?: string | null;
  /** Optional 6-digit TOTP code verified server-side for HTTP Solo-Owner Override. */
  stepUpMfaCode?: string | null;
  /** Server-verified Step-Up MFA indicator (never sourced from untrusted request body). */
  stepUpVerified?: boolean;
  idempotencyKey?: string;
  /** Internal option for bulkDecideApprovals: reject version mismatches cleanly with APPROVAL_TARGET_STALE without mutating the row. */
  rejectStaleWithoutMutating?: boolean;
}

export interface BulkDecideApprovalItemInput {
  id: string;
  expectedTargetVersion: number;
}

export interface BulkDecideApprovalsInput {
  tenantId: string;
  actorUserId: string;
  ids?: string[];
  items?: BulkDecideApprovalItemInput[];
  expectedTargetVersions?: Record<string, number>;
  decision: 'APPROVE' | 'REJECT';
  comment?: string | null;
  channel?: string;
  idempotencyKey?: string;
  scopeContext?: ReportScopeContext;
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
  subjectNorm: string | null = null,
): boolean {
  if (!delegation.isActive) {
    return false;
  }
  const fromNorm = normalizeUserId(delegation.fromUserId);
  const toNorm = normalizeUserId(delegation.toUserId);
  if (
    toNorm !== actorNorm ||
    fromNorm === requesterNorm ||
    (subjectNorm !== null && fromNorm === subjectNorm) ||
    fromNorm === toNorm
  ) {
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
  private readonly usedStepUpTotpCodes = new Map<string, number>();

  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
    private readonly knowledgePrep: KnowledgePrepService,
    @Optional()
    private readonly fieldEncryption?: FieldEncryptionService,
  ) {}

  private claimStepUpTotpCode(userId: string, code: string): boolean {
    const key = `${userId.trim().toLowerCase()}:${code.trim()}`;
    const now = Date.now();
    const existing = this.usedStepUpTotpCodes.get(key);
    if (existing !== undefined && existing > now) {
      return false;
    }
    this.usedStepUpTotpCodes.set(key, now + STEP_UP_TOTP_REPLAY_TTL_MS);
    if (this.usedStepUpTotpCodes.size > 5_000) {
      for (const [k, exp] of this.usedStepUpTotpCodes) {
        if (exp <= now) {
          this.usedStepUpTotpCodes.delete(k);
        }
      }
    }
    return true;
  }

  private verifyStepUpTotpForUser(
    userId: string,
    mfaState: ActorStepUpMfaState | null,
    stepUpMfaCode: string | null | undefined,
  ): boolean {
    const trimmedCode =
      typeof stepUpMfaCode === 'string' ? stepUpMfaCode.trim() : '';
    if (
      !this.fieldEncryption ||
      !mfaState ||
      !mfaState.mfaEnabled ||
      !mfaState.totpSecretEnc ||
      !/^\d{6}$/.test(trimmedCode)
    ) {
      return false;
    }
    let secret: string;
    try {
      const aad = FieldEncryptionService.formatAad(
        userId,
        'user_accounts',
        'totp_secret_enc',
      );
      secret = this.fieldEncryption.decrypt(mfaState.totpSecretEnc, aad);
    } catch {
      return false;
    }
    if (
      !secret ||
      !STEP_UP_TOTP_VERIFIER.verify({ token: trimmedCode, secret })
    ) {
      return false;
    }
    return this.claimStepUpTotpCode(userId, trimmedCode);
  }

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
    validateApprovalPolicyConditions(input.conditionsJson);
    validateWorkflowDagGraph(input.stages);
    return this.repository.upsertWorkflowPolicy(input);
  }

  listPendingApprovals(
    tenantId: string,
    options?: ListFilterSortQuery,
    scopeContext?: ReportScopeContext,
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    if (scopeContext) {
      if (scopeContext.effectiveScope === 'BRANCH' && !scopeContext.actorBranchId) {
        throw new ForbiddenException(
          'Scope violation: BRANCH approval listing requires an assigned employee branch.',
        );
      }
      if (
        (scopeContext.effectiveScope === 'GROUP' ||
          scopeContext.effectiveScope === 'DEPARTMENT' ||
          scopeContext.effectiveScope === 'TEAM') &&
        !scopeContext.actorDepartmentId
      ) {
        throw new ForbiddenException(
          `Scope violation: ${scopeContext.effectiveScope} approval listing requires an assigned employee department.`,
        );
      }
    }
    return this.repository.listPendingApprovals(tenantId, options, scopeContext);
  }

  async createWorkflowInstance(
    input: CreateWorkflowInstanceInput,
  ): Promise<ApprovalWorkflowInstanceRecord> {
    if (!input.requesterId?.trim()) {
      throw new BadRequestException('requesterId is required.');
    }
    if (!Number.isInteger(input.targetVersion) || input.targetVersion < 1) {
      throw new BadRequestException(
        'Workflow targetVersion must be a positive integer.',
      );
    }

    const existingSnapshot =
      input.stepsSnapshot &&
      typeof input.stepsSnapshot === 'object' &&
      !Array.isArray(input.stepsSnapshot)
        ? { ...input.stepsSnapshot }
        : {};

    const resolvedActionKey =
      input.actionKey?.trim() ||
      (typeof existingSnapshot.actionKey === 'string' &&
      existingSnapshot.actionKey.trim().length > 0
        ? existingSnapshot.actionKey.trim()
        : input.targetEntityType);

    const resolvedSubjectUserId =
      input.subjectUserId ??
      (typeof existingSnapshot.subjectUserId === 'string' &&
      existingSnapshot.subjectUserId.trim().length > 0
        ? existingSnapshot.subjectUserId.trim()
        : null);

    let resolvedBranchId =
      input.branchId ??
      (typeof existingSnapshot.branchId === 'string' &&
      existingSnapshot.branchId.trim().length > 0
        ? existingSnapshot.branchId.trim()
        : null);

    let resolvedDepartmentId =
      input.departmentId ??
      (typeof existingSnapshot.departmentId === 'string' &&
      existingSnapshot.departmentId.trim().length > 0
        ? existingSnapshot.departmentId.trim()
        : null);

    if (
      (resolvedBranchId === null || resolvedDepartmentId === null) &&
      typeof this.repository.getUserOrgScope === 'function'
    ) {
      const orgScope = await this.repository.getUserOrgScope(
        input.tenantId,
        resolvedSubjectUserId ?? input.requesterId,
      );
      if (orgScope) {
        resolvedBranchId = resolvedBranchId ?? orgScope.branchId ?? null;
        resolvedDepartmentId =
          resolvedDepartmentId ?? orgScope.departmentId ?? null;
      }
    }

    const alreadyHasFrozenStages =
      Array.isArray(existingSnapshot.stages) &&
      existingSnapshot.stages.length > 0;

    let resolvedPolicyId =
      input.policyId ??
      (typeof existingSnapshot.policyId === 'string'
        ? existingSnapshot.policyId
        : null);
    let resolvedPolicyVersion =
      input.policyVersion ??
      (typeof existingSnapshot.policyVersion === 'number'
        ? existingSnapshot.policyVersion
        : null);
    let resolvedTotalStages = input.totalStages;

    const frozenSnapshot: Record<string, unknown> = {
      ...existingSnapshot,
      actionKey: resolvedActionKey,
      subjectUserId: resolvedSubjectUserId,
      branchId: resolvedBranchId,
      departmentId: resolvedDepartmentId,
    };

    if (!alreadyHasFrozenStages && typeof this.repository.findWorkflowDag === 'function') {
      const activeDag = await this.repository.findWorkflowDag(
        resolvedActionKey,
        input.tenantId,
      );
      if (activeDag && activeDag.stages.length > 0) {
        this.assertAcyclicStageOrder(activeDag.stages);
        const orderedStages = [...activeDag.stages]
          .sort((a, b) => a.stageOrder - b.stageOrder)
          .map((stage) => ({
            stageId: stage.stageId,
            tenantId: stage.tenantId,
            policyId: stage.policyId,
            stageOrder: stage.stageOrder,
            mode: stage.mode,
            quorum: stage.quorum,
            approverType: stage.approverType,
            approverRef: stage.approverRef,
            slaHours: stage.slaHours,
            escalateToRef: stage.escalateToRef,
            allowInlineEdit: stage.allowInlineEdit,
          }));

        resolvedPolicyId = resolvedPolicyId ?? activeDag.policy.policyId;
        resolvedPolicyVersion =
          resolvedPolicyVersion ?? activeDag.policy.version;
        resolvedTotalStages = orderedStages.length;

        frozenSnapshot.policyId = resolvedPolicyId;
        frozenSnapshot.policyVersion = resolvedPolicyVersion;
        frozenSnapshot.requireApproval = activeDag.policy.requireApproval;
        frozenSnapshot.allowTelegramTap = activeDag.policy.allowTelegramTap;
        frozenSnapshot.requireStepUpMfa = activeDag.policy.requireStepUpMfa;
        frozenSnapshot.conditionsJson = activeDag.policy.conditionsJson;
        frozenSnapshot.priority = activeDag.policy.priority;
        frozenSnapshot.frozenAt = new Date().toISOString();
        frozenSnapshot.stages = orderedStages;
      }
    } else if (alreadyHasFrozenStages) {
      frozenSnapshot.policyId = resolvedPolicyId;
      frozenSnapshot.policyVersion = resolvedPolicyVersion;
      if (!Number.isInteger(resolvedTotalStages) || resolvedTotalStages < 1) {
        resolvedTotalStages = (existingSnapshot.stages as unknown[]).length;
      }
    }

    if (!Number.isInteger(resolvedTotalStages) || resolvedTotalStages < 1) {
      throw new BadRequestException(
        'Workflow totalStages must be a positive integer.',
      );
    }

    return this.repository.createWorkflowInstance({
      ...input,
      actionKey: resolvedActionKey,
      policyId: resolvedPolicyId,
      policyVersion: resolvedPolicyVersion,
      subjectUserId: resolvedSubjectUserId,
      branchId: resolvedBranchId,
      departmentId: resolvedDepartmentId,
      totalStages: resolvedTotalStages,
      stepsSnapshot: frozenSnapshot,
    });
  }

  async evaluateStageTransition(
    input: EvaluateStageTransitionInput,
  ): Promise<StageTransitionResult> {
    if (input.scopeContext) {
      await this.assertApprovalScope({
        tenantId: input.tenantId,
        requesterId: input.requesterId,
        decision: input.decision,
        scopeContext: input.scopeContext,
        resolveRequesterOrgScope: (requesterId) =>
          input.tenantId && this.repository.getUserOrgScope
            ? this.repository.getUserOrgScope(input.tenantId, requesterId)
            : Promise.resolve(null),
      });
    }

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
    const subjectNorm =
      typeof input.subjectUserId === 'string' &&
      input.subjectUserId.trim().length > 0
        ? normalizeUserId(input.subjectUserId)
        : null;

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

    // 2. Strict Four-Eyes Segregation of Duties (D18): neither requester nor
    //    proxy-submission beneficiary (subjectUserId) may decide their own workflow,
    //    unless explicitly authorized via a verified solo-owner override.
    const isRequesterSelf = actorNorm === requesterNorm;
    const isSubjectSelf = subjectNorm !== null && actorNorm === subjectNorm;
    if ((isRequesterSelf || isSubjectSelf) && !input.soloOwnerOverrideVerified) {
      const reason = isRequesterSelf
        ? 'Four-Eyes SoD violation: requester cannot approve or decide their own submission.'
        : 'Four-Eyes SoD violation: proxy-submission subject cannot approve or decide their own request.';
      if (!input.skipSodWormAudit && input.tenantId) {
        await this.appendSodDenialWormAudit({
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          requesterId: input.requesterId,
          subjectUserId: input.subjectUserId ?? null,
          actionKey: input.actionKey,
          stageOrder: input.currentStageOrder,
          decision: input.decision,
          workflowId: null,
          reason,
        });
      }
      return {
        allowed: false,
        nextState: input.currentState,
        nextStageOrder: input.currentStageOrder,
        escalateToRef: null,
        reason,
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
    //    A verified solo-owner override authorizes the sole system-default OWNER to decide the stage.
    let actedOnBehalfOfId: string | null = null;
    if (input.soloOwnerOverrideVerified === true) {
      actedOnBehalfOfId = null;
    } else if (actorRoles !== undefined) {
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
            subjectNorm,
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
            subjectNorm,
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
    let pendingSodAudit: AppendWormAuditEntryInput | null = null;

    const run = async (): Promise<DecideApprovalResult> => {
      if (this.repository.executeLockedApprovalDecision) {
        return this.repository.executeLockedApprovalDecision(
          input.tenantId,
          input.workflowId,
          input.actorUserId,
          (port) =>
            this.executeDecideWithPort(input, port, (audit) => {
              pendingSodAudit = audit;
            }),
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
          const distinctApprovalCount =
            await this.repository.countStageApprovals(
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
        findActiveDelegations: (actionKey: string) =>
          this.repository.findActiveDelegations
            ? this.repository.findActiveDelegations(input.tenantId, actionKey)
            : Promise.resolve([]),
        countActiveOwners: () =>
          this.repository.countActiveOwners
            ? this.repository.countActiveOwners(input.tenantId)
            : Promise.resolve(0),
        getActorMfaState: () =>
          this.repository.getUserMfaState
            ? this.repository.getUserMfaState(input.tenantId, input.actorUserId)
            : Promise.resolve(null),
        getUserRoles: async (userId: string) =>
          (await this.loadActorRoles(input.tenantId, userId)) ?? {
            roleNames: [],
            roleIds: [],
          },
        getRequesterOrgScope: (requesterId: string) =>
          this.repository.getUserOrgScope
            ? this.repository.getUserOrgScope(input.tenantId, requesterId)
            : Promise.resolve(null),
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

      return this.executeDecideWithPort(input, fallbackPort, (audit) => {
        pendingSodAudit = audit;
      });
    };

    try {
      return await run();
    } catch (err) {
      // Persist Four-Eyes SoD denial WORM entry AFTER the locked decision transaction
      // rolls back so the audit record is durably committed.
      if (pendingSodAudit) {
        await this.persistWormAuditBestEffort(pendingSodAudit);
      }
      throw err;
    }
  }

  async bulkDecideApprovals(
    input: BulkDecideApprovalsInput,
  ): Promise<BulkActionResponseDto> {
    const targets: Array<{
      id: string;
      expectedTargetVersion: number | undefined;
    }> = [];

    if (Array.isArray(input.items) && input.items.length > 0) {
      const validatedIds = assertUuidArray(
        input.items.map((item) => item.id),
        'items',
        {
          min: 1,
          max: MAX_BULK_ITEMS,
          unique: true,
        },
      );
      for (let idx = 0; idx < validatedIds.length; idx += 1) {
        targets.push({
          id: validatedIds[idx],
          expectedTargetVersion: input.items[idx]?.expectedTargetVersion,
        });
      }
    } else {
      const validatedIds = assertUuidArray(input.ids ?? [], 'ids', {
        min: 1,
        max: MAX_BULK_ITEMS,
        unique: true,
      });
      const versionLookup = new Map<string, number>();
      if (input.expectedTargetVersions) {
        for (const [k, v] of Object.entries(input.expectedTargetVersions)) {
          versionLookup.set(k.trim().toLowerCase(), v);
        }
      }
      for (const workflowId of validatedIds) {
        targets.push({
          id: workflowId,
          expectedTargetVersion: versionLookup.get(workflowId.toLowerCase()),
        });
      }
    }

    const results: BulkItemResultDto[] = [];
    for (const target of targets) {
      const { id: workflowId, expectedTargetVersion } = target;
      if (
        expectedTargetVersion === undefined ||
        !Number.isInteger(expectedTargetVersion) ||
        expectedTargetVersion < 1
      ) {
        results.push({
          id: workflowId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'APPROVAL_TARGET_STALE',
          message:
            'APPROVAL_TARGET_STALE: Explicit expectedTargetVersion is required for optimistic locking on bulk approval decisions.',
        });
        continue;
      }

      try {
        await this.decideApproval({
          tenantId: input.tenantId,
          workflowId,
          actorUserId: input.actorUserId,
          decision: input.decision,
          actualTargetVersion: expectedTargetVersion,
          rejectStaleWithoutMutating: true,
          comment: input.comment ?? null,
          channel: input.channel ?? 'WEB',
          idempotencyKey: input.idempotencyKey,
          scopeContext: input.scopeContext,
        });
        results.push({
          id: workflowId,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        });
      } catch (err) {
        const mapped = this.mapBulkItemError(err);
        results.push({
          id: workflowId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: mapped.errorCode,
          message: mapped.message,
        });
      }
    }

    return buildBulkActionResponse(results);
  }

  private async executeDecideWithPort(
    input: DecideApprovalInput,
    port: LockedApprovalDecisionPort,
    onSodDenialAudit?: (audit: AppendWormAuditEntryInput) => void,
  ): Promise<DecideApprovalResult> {
    const instance = port.instance;
    if (!instance) {
      throw new NotFoundException(
        `Approval workflow instance "${input.workflowId}" not found.`,
      );
    }

    if (input.scopeContext) {
      await this.assertApprovalScope({
        tenantId: input.tenantId,
        requesterId: instance.requesterId,
        decision: input.decision,
        scopeContext: input.scopeContext,
        stepsSnapshot: instance.stepsSnapshot,
        branchId: instance.branchId ?? null,
        departmentId: instance.departmentId ?? null,
        resolveRequesterOrgScope: (requesterId) => {
          if (port.getRequesterOrgScope) {
            return port.getRequesterOrgScope(requesterId);
          }
          if (this.repository.getUserOrgScope) {
            return this.repository.getUserOrgScope(input.tenantId, requesterId);
          }
          return Promise.resolve(null);
        },
      });
    }

    if (instance.decision !== 'PENDING' && instance.decision !== 'ESCALATED') {
      throw new BadRequestException(
        `Workflow "${input.workflowId}" is already in terminal state "${instance.decision}".`,
      );
    }

    const effectiveActualTargetVersion = input.actualTargetVersion;

    if (input.approvalToken !== undefined) {
      verifyApprovalToken(input.approvalToken, {
        workflowId: instance.workflowId,
        stageOrder: instance.currentStage,
        approverUserId: input.actorUserId,
        targetVersion: effectiveActualTargetVersion,
      });
    }

    const actionKey =
      instance.actionKey ??
      (typeof instance.stepsSnapshot?.actionKey === 'string' &&
      instance.stepsSnapshot.actionKey.trim().length > 0
        ? instance.stepsSnapshot.actionKey.trim()
        : instance.targetEntityType);

    const subjectUserId =
      instance.subjectUserId ??
      (typeof instance.stepsSnapshot?.subjectUserId === 'string' &&
      instance.stepsSnapshot.subjectUserId.trim().length > 0
        ? instance.stepsSnapshot.subjectUserId.trim()
        : null);

    const actorNorm = normalizeUserId(input.actorUserId);
    const isSelfDecision =
      input.decision !== 'CANCEL' &&
      (actorNorm === normalizeUserId(instance.requesterId) ||
        (subjectUserId !== null &&
          actorNorm === normalizeUserId(subjectUserId)));

    const buildSodDenialAudit = (reason: string): AppendWormAuditEntryInput => ({
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      actorKind: 'HUMAN',
      snapshotId: instance.snapshotId,
      changeRequestId: instance.changeRequestId,
      workflowId: instance.workflowId,
      action: 'APPROVAL_SOD_DENIED',
      entityType: 'APPROVAL_ROUTING',
      entityId: instance.workflowId,
      summaryEn: reason,
      summaryKh:
        'បដិសេធដោយសារការរំលោភគោលការណ៍ Four-Eyes SoD៖ អ្នកស្នើសុំ ឬបុគ្គលពាក់ព័ន្ធមិនអាចសម្រេចលើសំណើរបស់ខ្លួនបានទេ។',
      beforeAfterJson: {
        workflowId: instance.workflowId,
        actionKey,
        requesterId: instance.requesterId,
        subjectUserId,
        actorUserId: input.actorUserId,
        stageOrder: instance.currentStage,
        decision: input.decision,
        denialKind: 'FOUR_EYES',
        soloOwnerOverrideRequested: Boolean(input.soloOwnerOverride),
        reason,
      },
    });

    // Strict Solo-Owner Override Gate: ALL 4 invariants must hold simultaneously:
    // (a) caller holds active system-default OWNER role
    // (b) Step-Up MFA verified on server context
    // (c) active system-default OWNER count in tenantId === 1
    // (d) non-empty overrideReason provided
    let soloOwnerOverrideVerified = false;
    let verifiedOverrideReason: string | null = null;
    if (input.soloOwnerOverride === true) {
      const trimmedReason = input.overrideReason?.trim() ?? '';
      if (!trimmedReason) {
        const reason =
          'SOLO_OWNER_OVERRIDE_REASON_REQUIRED: Solo-owner override requires a non-empty overrideReason.';
        if (isSelfDecision) {
          onSodDenialAudit?.(buildSodDenialAudit(reason));
        }
        throw new BadRequestException(reason);
      }
      if (port.actorRoles?.hasSystemDefaultOwner !== true) {
        const reason =
          'SOLO_OWNER_OVERRIDE_DENIED: Solo-owner override requires an active system-default OWNER role.';
        if (isSelfDecision) {
          onSodDenialAudit?.(buildSodDenialAudit(reason));
        }
        throw new ForbiddenException(reason);
      }
      const activeOwnerCount = port.countActiveOwners
        ? await port.countActiveOwners()
        : this.repository.countActiveOwners
          ? await this.repository.countActiveOwners(input.tenantId)
          : null;
      if (activeOwnerCount !== 1) {
        const reason = `SOLO_OWNER_OVERRIDE_DENIED: Solo-owner override is only permitted when exactly 1 active system-default OWNER exists in the tenant (found ${activeOwnerCount ?? 'unknown'}).`;
        if (isSelfDecision) {
          onSodDenialAudit?.(buildSodDenialAudit(reason));
        }
        throw new ForbiddenException(reason);
      }
      let stepUpSatisfied = input.stepUpVerified === true;
      if (!stepUpSatisfied && input.stepUpMfaCode) {
        const mfaState = port.getActorMfaState
          ? await port.getActorMfaState()
          : this.repository.getUserMfaState
            ? await this.repository.getUserMfaState(
                input.tenantId,
                input.actorUserId,
              )
            : null;
        stepUpSatisfied = this.verifyStepUpTotpForUser(
          input.actorUserId,
          mfaState,
          input.stepUpMfaCode,
        );
      }
      if (!stepUpSatisfied) {
        const reason =
          'SOLO_OWNER_OVERRIDE_STEP_UP_REQUIRED: Solo-owner override requires verified Step-Up MFA.';
        if (isSelfDecision) {
          onSodDenialAudit?.(buildSodDenialAudit(reason));
        }
        throw new ForbiddenException(reason);
      }
      soloOwnerOverrideVerified = true;
      verifiedOverrideReason = trimmedReason;
    }

    if (
      input.rejectStaleWithoutMutating &&
      (!isSelfDecision || soloOwnerOverrideVerified) &&
      instance.targetVersion !== effectiveActualTargetVersion
    ) {
      throw new ConflictException(
        `APPROVAL_TARGET_STALE: Expected targetVersion ${effectiveActualTargetVersion}, actual workflow targetVersion is ${instance.targetVersion}.`,
      );
    }

    const voteSummary = await port.getStageVoteSummary(instance.currentStage);
    const needsDag =
      input.decision !== 'CANCEL' &&
      (!isSelfDecision || soloOwnerOverrideVerified) &&
      instance.targetVersion === effectiveActualTargetVersion;

    let preloadedDag: WorkflowDagRecord | null | undefined = undefined;
    if (needsDag) {
      const frozenDag = extractFrozenDagFromStepsSnapshot(instance);
      if (frozenDag !== null) {
        // Strictly evaluate in-flight instances against frozen stepsSnapshot.stages;
        // only fetch live active delegations so mid-flight policy edits cannot mutate stages.
        const liveDelegations = port.findActiveDelegations
          ? await port.findActiveDelegations(actionKey)
          : this.repository.findActiveDelegations
            ? await this.repository.findActiveDelegations(
                input.tenantId,
                actionKey,
              )
            : [];
        preloadedDag = {
          ...frozenDag,
          activeDelegations: liveDelegations,
        };
      } else {
        // Legacy fallback ONLY for pre-0009 rows where stepsSnapshot is null or lacks frozen stages.
        preloadedDag = await port.findWorkflowDag(actionKey);
      }
    }

    const transition = await this.evaluateStageTransition({
      actionKey,
      tenantId: input.tenantId,
      requesterId: instance.requesterId,
      subjectUserId,
      actorUserId: input.actorUserId,
      currentStageOrder: instance.currentStage,
      currentState: instance.decision as UnifiedWorkflowState,
      decision: input.decision,
      expectedTargetVersion: instance.targetVersion,
      actualTargetVersion: effectiveActualTargetVersion,
      approvalsInStage: voteSummary.distinctApprovalCount,
      actorRoles: port.actorRoles,
      votedActorIds: voteSummary.votedActorIds,
      votedOnBehalfOfIds: voteSummary.votedOnBehalfOfIds,
      preloadedDag,
      resolveUserRoles: (userId) => port.getUserRoles(userId),
      effectiveDate: input.effectiveDate,
      referenceDate: input.referenceDate,
      soloOwnerOverrideVerified,
      skipSodWormAudit: true,
    });

    if (!transition.allowed && transition.nextState !== 'INVALIDATED') {
      if (transition.denialKind === 'FOUR_EYES') {
        onSodDenialAudit?.(buildSodDenialAudit(transition.reason));
        throw new ForbiddenException(transition.reason);
      }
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

    const wormAction = soloOwnerOverrideVerified
      ? 'SOLO_OWNER_OVERRIDE'
      : `APPROVAL_${transition.nextState}`;

    const persisted = await port.persistDecisionAndWorm({
      worm: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        snapshotId: instance.snapshotId,
        changeRequestId: instance.changeRequestId,
        workflowId: instance.workflowId,
        action: wormAction,
        entityType: 'APPROVAL_ROUTING',
        entityId: instance.workflowId,
        ...(soloOwnerOverrideVerified
          ? {
              summaryEn: `Solo-owner override (${input.decision} -> ${transition.nextState}): ${verifiedOverrideReason}`,
              summaryKh: `ការអនុម័តពិសេសដោយម្ចាស់ក្រុមហ៊ុនតែម្នាក់ (${input.decision} -> ${transition.nextState})៖ ${verifiedOverrideReason}`,
            }
          : {}),
        beforeAfterJson: {
          before: {
            workflowId: instance.workflowId,
            decision: instance.decision,
            currentStage: instance.currentStage,
            targetVersion: instance.targetVersion,
            requesterId: instance.requesterId,
            subjectUserId,
          },
          after: {
            workflowId: instance.workflowId,
            decision: transition.nextState,
            nextStageOrder: transition.nextStageOrder,
            actualTargetVersion: effectiveActualTargetVersion,
            actedOnBehalfOfId: transition.actedOnBehalfOfId,
            reason: transition.reason,
            ...(soloOwnerOverrideVerified
              ? {
                  soloOwnerOverride: true,
                  overrideReason: verifiedOverrideReason,
                }
              : {}),
            ...(input.idempotencyKey
              ? { idempotencyKey: input.idempotencyKey }
              : {}),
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
        comment:
          input.comment ??
          (soloOwnerOverrideVerified
            ? verifiedOverrideReason
            : transition.reason),
        ...(soloOwnerOverrideVerified ? { soloOwnerOverride: true } : {}),
      },
    });

    return { transition, persisted };
  }

  private async assertApprovalScope(params: {
    tenantId?: string;
    requesterId: string;
    decision: 'APPROVE' | 'REJECT' | 'CANCEL' | 'ESCALATE';
    scopeContext: ReportScopeContext;
    stepsSnapshot?: Record<string, unknown> | null;
    branchId?: string | null;
    departmentId?: string | null;
    resolveRequesterOrgScope: (
      requesterId: string,
    ) => Promise<UserOrgScopeRecord | null>;
  }): Promise<void> {
    const { scopeContext, requesterId, decision, stepsSnapshot } = params;
    if (scopeContext.effectiveScope === 'TENANT') {
      return;
    }

    if (scopeContext.effectiveScope === 'SELF') {
      if (
        decision === 'CANCEL' &&
        normalizeUserId(requesterId) ===
          normalizeUserId(scopeContext.actorUserId)
      ) {
        return;
      }
      throw new ForbiddenException(
        'Scope violation: SELF scope cannot evaluate or decide approval workflows.',
      );
    }

    if (scopeContext.effectiveScope === 'BRANCH') {
      if (!scopeContext.actorBranchId) {
        throw new ForbiddenException(
          'Scope violation: BRANCH approval action requires an assigned employee branch.',
        );
      }
      const actorBranchNorm = normalizeUserId(scopeContext.actorBranchId);
      const declaredBranch =
        params.branchId ??
        (typeof stepsSnapshot?.branchId === 'string'
          ? stepsSnapshot.branchId
          : null);
      if (
        declaredBranch &&
        declaredBranch.trim().length > 0 &&
        normalizeUserId(declaredBranch) !== actorBranchNorm
      ) {
        throw new ForbiddenException(
          'Scope violation: BRANCH actor cannot decide approvals outside their assigned branch.',
        );
      }
      const requesterScope = await params.resolveRequesterOrgScope(requesterId);
      if (
        !requesterScope?.branchId ||
        normalizeUserId(requesterScope.branchId) !== actorBranchNorm
      ) {
        throw new ForbiddenException(
          'Scope violation: BRANCH actor cannot decide approvals for requesters outside their assigned branch.',
        );
      }
      return;
    }

    if (
      scopeContext.effectiveScope === 'GROUP' ||
      scopeContext.effectiveScope === 'DEPARTMENT' ||
      scopeContext.effectiveScope === 'TEAM'
    ) {
      if (!scopeContext.actorDepartmentId) {
        throw new ForbiddenException(
          `Scope violation: ${scopeContext.effectiveScope} approval action requires an assigned employee department.`,
        );
      }
      const actorDeptNorm = normalizeUserId(scopeContext.actorDepartmentId);
      const declaredDept =
        params.departmentId ??
        (typeof stepsSnapshot?.departmentId === 'string'
          ? stepsSnapshot.departmentId
          : null);
      if (
        declaredDept &&
        declaredDept.trim().length > 0 &&
        normalizeUserId(declaredDept) !== actorDeptNorm
      ) {
        throw new ForbiddenException(
          `Scope violation: ${scopeContext.effectiveScope} actor cannot decide approvals outside their assigned department.`,
        );
      }
      const requesterScope = await params.resolveRequesterOrgScope(requesterId);
      if (
        !requesterScope?.departmentId ||
        normalizeUserId(requesterScope.departmentId) !== actorDeptNorm
      ) {
        throw new ForbiddenException(
          `Scope violation: ${scopeContext.effectiveScope} actor cannot decide approvals for requesters outside their assigned department.`,
        );
      }
    }
  }

  private async appendSodDenialWormAudit(params: {
    tenantId: string;
    actorUserId: string;
    requesterId: string;
    subjectUserId?: string | null;
    actionKey: string;
    stageOrder: number;
    decision: 'APPROVE' | 'REJECT' | 'CANCEL' | 'ESCALATE';
    workflowId: string | null;
    reason: string;
  }): Promise<void> {
    await this.persistWormAuditBestEffort({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      actorKind: 'HUMAN',
      workflowId: params.workflowId,
      action: 'APPROVAL_SOD_DENIED',
      entityType: 'APPROVAL_ROUTING',
      entityId: params.workflowId,
      summaryEn: params.reason,
      summaryKh:
        'បដិសេធដោយសារការរំលោភគោលការណ៍ Four-Eyes SoD៖ អ្នកស្នើសុំ ឬបុគ្គលពាក់ព័ន្ធមិនអាចសម្រេចលើសំណើរបស់ខ្លួនបានទេ។',
      beforeAfterJson: {
        actionKey: params.actionKey,
        requesterId: params.requesterId,
        subjectUserId: params.subjectUserId ?? null,
        actorUserId: params.actorUserId,
        stageOrder: params.stageOrder,
        decision: params.decision,
        denialKind: 'FOUR_EYES',
        reason: params.reason,
      },
    });
  }

  private async persistWormAuditBestEffort(
    entry: AppendWormAuditEntryInput,
  ): Promise<void> {
    if (typeof this.repository.appendWormAuditEntry === 'function') {
      await this.repository.appendWormAuditEntry(entry);
    }
  }

  private mapBulkItemError(err: unknown): {
    errorCode: string;
    message: string;
  } {
    if (err instanceof NotFoundException) {
      return {
        errorCode: 'NOT_FOUND',
        message: err.message || 'Approval workflow instance not found.',
      };
    }
    if (err instanceof ConflictException) {
      const msg = err.message || 'Conflict.';
      if (msg.includes('APPROVAL_TARGET_STALE')) {
        return {
          errorCode: 'APPROVAL_TARGET_STALE',
          message: msg,
        };
      }
      return {
        errorCode: 'DUPLICATE_VOTE',
        message: err.message || 'Duplicate stage vote rejected.',
      };
    }
    if (err instanceof ForbiddenException) {
      const msg = err.message || 'Forbidden.';
      if (msg.includes('Four-Eyes')) {
        return { errorCode: 'FOUR_EYES_VIOLATION', message: msg };
      }
      if (msg.includes('Scope violation')) {
        return { errorCode: 'SCOPE_VIOLATION', message: msg };
      }
      if (msg.includes('backdated')) {
        return { errorCode: 'BACKDATE_EXTRA_STAGE_REQUIRED', message: msg };
      }
      return { errorCode: 'FORBIDDEN', message: msg };
    }
    if (err instanceof BadRequestException) {
      const msg = err.message || 'Invalid approval state.';
      if (msg.includes('terminal state')) {
        return { errorCode: 'ALREADY_DECIDED', message: msg };
      }
      return { errorCode: 'INVALID_STATE', message: msg };
    }
    return {
      errorCode: 'INTERNAL_ERROR',
      message: 'Failed to process approval decision.',
    };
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
