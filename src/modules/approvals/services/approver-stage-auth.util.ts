import type {
  ActorApprovalIdentity,
  ApprovalDelegationEntity,
  ApprovalStageMode,
  ApprovalWorkflowEntity,
  RevisionResumeModeValue,
} from '../data-access/interfaces/approvals.repository.interface';

export const NON_DELEGABLE_ACTION_FLOORS: ReadonlySet<string> = new Set([
  'rbac.grants.update',
  'rbac.roles.create',
  'rbac.roles.update',
  'rbac.roles.delete',
  'rbac.users.assign',
  'rbac.break-glass.approve',
  'config.snapshots.freeze',
  'payroll.cycles.lock',
  'payroll.lock',
  'rule.publish',
  'rbac.tenant_grant',
]);

export function isNonDelegableAction(actionKey: string): boolean {
  const norm = actionKey.trim().toLowerCase();
  if (NON_DELEGABLE_ACTION_FLOORS.has(norm)) return true;
  return norm.startsWith('rbac:') || norm.startsWith('rbac.');
}

export type FallbackTierName =
  | 'PRIMARY'
  | 'OOO_DELEGATE'
  | 'BACKUP_APPROVER'
  | 'BRANCH_MANAGER_OR_HR'
  | 'OWNER';

export interface FrozenStageSnapshot {
  readonly stageId: string;
  readonly stageOrder: number;
  readonly originalStageOrder: number;
  readonly mode: ApprovalStageMode;
  readonly quorum: number;
  readonly approverType: string;
  readonly approverRef: string;
  readonly labelEn: string | null;
  readonly labelKh: string | null;
  readonly onRevisionAction: RevisionResumeModeValue;
  readonly slaHours: number;
  readonly escalateToRef: string | null;
  readonly allowInlineEdit: boolean;
  readonly allowTelegramTap: boolean;
  readonly requireStepUpMfa: boolean;
  readonly resolvedApproverUserIds: readonly string[];
  readonly fallbackTierUsed: FallbackTierName;
  readonly fallbackReason: string | null;
  readonly delegatedFromUserIds: readonly string[];
  readonly escalatedToUserIds?: readonly string[];
  readonly escalatedToRef?: string | null;
}

export interface DeduplicatedStageNote {
  readonly collapsedStageOrder: number;
  readonly mergedIntoStageOrder: number;
  readonly approverUserId: string;
  readonly reason: string;
}

export interface BuiltStepsSnapshot {
  readonly actionKey: string;
  readonly policyId: string;
  readonly policyVersion: number;
  readonly requireApproval: boolean;
  readonly allowTelegramTap: boolean;
  readonly requireStepUpMfa: boolean;
  readonly ownerBypassOptional: boolean;
  readonly isLockedFloor: boolean;
  readonly subjectUserId: string | null;
  readonly branchId: string | null;
  readonly departmentId: string | null;
  readonly frozenAt: string;
  readonly fallbackChain: readonly string[];
  readonly stages: readonly FrozenStageSnapshot[];
  readonly deduplicatedStages: readonly DeduplicatedStageNote[];
  readonly soloOwnerRequired: boolean;
  readonly warnings: readonly string[];
}

export interface StageAuthorizationResult {
  readonly authorized: boolean;
  readonly viaEscalation: boolean;
  readonly actedOnBehalfOfId: string | null;
  readonly reason: string;
  readonly duplicateDelegatorBlocked?: boolean;
}

export interface ActorViewPermissions {
  readonly canAct: boolean;
  readonly canViewUpcoming: boolean;
  readonly isRequester: boolean;
  readonly actedOnBehalfOfId: string | null;
  readonly viewRole:
    | 'APPROVER'
    | 'UPCOMING_VIEW_ONLY'
    | 'REQUESTER'
    | 'ADMIN'
    | 'NONE';
}

export function normId(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function uniqueIds(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of ids) {
    const k = normId(raw);
    if (k && !seen.has(k)) {
      seen.add(k);
      out.push(raw.trim());
    }
  }
  return out;
}

export function extractStagesFromSnapshotUtil(
  instance: ApprovalWorkflowEntity,
): FrozenStageSnapshot[] {
  const raw = instance.stepsSnapshot?.stages;
  if (!Array.isArray(raw)) return [];
  const out: FrozenStageSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const r = item as Record<string, unknown>;
    out.push({
      stageId: String(r.stageId ?? `stage-${r.stageOrder}`),
      stageOrder: Number(r.stageOrder ?? 1),
      originalStageOrder: Number(r.originalStageOrder ?? r.stageOrder ?? 1),
      mode: String(r.mode ?? 'SEQ') as ApprovalStageMode,
      quorum: Number(r.quorum ?? 1),
      approverType: String(r.approverType ?? 'ROLE'),
      approverRef: String(r.approverRef ?? 'OWNER'),
      labelEn: r.labelEn == null ? null : String(r.labelEn),
      labelKh: r.labelKh == null ? null : String(r.labelKh),
      onRevisionAction: String(
        r.onRevisionAction ?? 'RESTART_STAGE_1',
      ) as RevisionResumeModeValue,
      slaHours: Number(r.slaHours ?? 24),
      escalateToRef: r.escalateToRef == null ? null : String(r.escalateToRef),
      allowInlineEdit: Boolean(r.allowInlineEdit),
      allowTelegramTap: Boolean(
        r.allowTelegramTap ?? instance.stepsSnapshot?.allowTelegramTap,
      ),
      requireStepUpMfa: Boolean(
        r.requireStepUpMfa ?? instance.stepsSnapshot?.requireStepUpMfa,
      ),
      resolvedApproverUserIds: Array.isArray(r.resolvedApproverUserIds)
        ? r.resolvedApproverUserIds.map(String)
        : [],
      fallbackTierUsed: String(
        r.fallbackTierUsed ?? 'PRIMARY',
      ) as FallbackTierName,
      fallbackReason: r.fallbackReason == null ? null : String(r.fallbackReason),
      delegatedFromUserIds: Array.isArray(r.delegatedFromUserIds)
        ? r.delegatedFromUserIds.map(String)
        : [],
      escalatedToUserIds: Array.isArray(r.escalatedToUserIds)
        ? r.escalatedToUserIds.map(String)
        : undefined,
      escalatedToRef:
        r.escalatedToRef == null ? null : String(r.escalatedToRef),
    });
  }
  return out.sort((a, b) => a.stageOrder - b.stageOrder);
}

export function matchesStageDirectlyUtil(
  identity: ActorApprovalIdentity,
  stage: FrozenStageSnapshot,
): boolean {
  const actorNorm = normId(identity.userId);
  if (
    stage.resolvedApproverUserIds.length > 0 &&
    stage.resolvedApproverUserIds.some((id) => normId(id) === actorNorm)
  ) {
    return true;
  }
  const typeUpper = stage.approverType.trim().toUpperCase();
  const refTrim = stage.approverRef.trim();
  if (refTrim === '*' || typeUpper === 'ANY') return true;
  if (typeUpper === 'USER') return actorNorm === normId(refTrim);
  if (typeUpper === 'ROLE') {
    const refUpper = refTrim.toUpperCase();
    return (
      identity.roleNames.some((r) => r.trim().toUpperCase() === refUpper) ||
      identity.roleIds.includes(refTrim)
    );
  }
  return false;
}

export function matchesEscalationTargetUtil(
  identity: ActorApprovalIdentity,
  stage: FrozenStageSnapshot,
): boolean {
  const actorNorm = normId(identity.userId);
  if ((stage.escalatedToUserIds ?? []).some((id) => normId(id) === actorNorm)) {
    return true;
  }
  const escRef = (stage.escalatedToRef ?? stage.escalateToRef ?? '').trim();
  if (!escRef) return identity.hasSystemDefaultOwner;
  return (
    normId(escRef) === actorNorm ||
    identity.roleNames.some(
      (r) => r.trim().toUpperCase() === escRef.toUpperCase(),
    ) ||
    identity.roleIds.includes(escRef) ||
    identity.hasSystemDefaultOwner
  );
}

export async function authorizeActorForStageUtil(params: {
  readonly instance: ApprovalWorkflowEntity;
  readonly stage: FrozenStageSnapshot;
  readonly actorIdentity: ActorApprovalIdentity;
  readonly activeDelegations: readonly ApprovalDelegationEntity[];
  readonly votedActorIds: ReadonlySet<string>;
  readonly votedOnBehalfOfIds: ReadonlySet<string>;
  readonly getUserIdentity: (userId: string) => Promise<ActorApprovalIdentity>;
  readonly now?: Date;
}): Promise<StageAuthorizationResult> {
  const nowMs = (params.now ?? new Date()).getTime();
  const actorNorm = normId(params.actorIdentity.userId);
  const requesterNorm = normId(params.instance.requesterId);
  const subjectNorm = normId(params.instance.subjectUserId);
  const actionKey =
    params.instance.actionKey ?? params.instance.targetEntityType;

  if (matchesStageDirectlyUtil(params.actorIdentity, params.stage)) {
    return {
      authorized: true,
      viaEscalation: false,
      actedOnBehalfOfId: null,
      reason: 'Actor directly authorized for current approval stage.',
    };
  }

  // Fixed ESCALATED Matcher: authorize escalateToRef / escalatedToUserIds / OWNER fallback
  if (
    params.instance.decision === 'ESCALATED' &&
    matchesEscalationTargetUtil(params.actorIdentity, params.stage)
  ) {
    const escRef =
      params.stage.escalatedToRef ?? params.stage.escalateToRef ?? 'OWNER';
    return {
      authorized: true,
      viaEscalation: true,
      actedOnBehalfOfId: null,
      reason: `Actor authorized via SLA escalation target (${escRef}).`,
    };
  }

  if (!isNonDelegableAction(actionKey)) {
    let blockedBecauseDelegatorVoted = false;

    for (const del of params.activeDelegations) {
      if (!del.isActive) continue;
      const fromNorm = normId(del.fromUserId);
      const toNorm = normId(del.toUserId);
      if (
        toNorm !== actorNorm ||
        fromNorm === requesterNorm ||
        (subjectNorm && fromNorm === subjectNorm) ||
        fromNorm === toNorm
      ) {
        continue;
      }
      if (nowMs < del.validFrom.getTime() || nowMs > del.validTo.getTime()) {
        continue;
      }
      if (
        del.actionKeys.length > 0 &&
        !del.actionKeys.includes('*') &&
        !del.actionKeys.includes(actionKey)
      ) {
        continue;
      }

      const delegatorIdentity = await params.getUserIdentity(del.fromUserId);
      if (!matchesStageDirectlyUtil(delegatorIdentity, params.stage)) {
        continue;
      }
      if (
        params.votedActorIds.has(fromNorm) ||
        params.votedOnBehalfOfIds.has(fromNorm)
      ) {
        blockedBecauseDelegatorVoted = true;
        continue;
      }
      return {
        authorized: true,
        viaEscalation: false,
        actedOnBehalfOfId: del.fromUserId,
        reason: `Actor authorized via active delegation from ${del.fromUserId}.`,
      };
    }

    if (blockedBecauseDelegatorVoted) {
      return {
        authorized: false,
        viaEscalation: false,
        actedOnBehalfOfId: null,
        duplicateDelegatorBlocked: true,
        reason:
          'Delegated vote rejected: delegator has already voted on this approval stage.',
      };
    }
  }

  return {
    authorized: false,
    viaEscalation: false,
    actedOnBehalfOfId: null,
    reason: `Actor does not hold required approval authority "${params.stage.approverRef}" for stage ${params.stage.stageOrder}.`,
  };
}

export function computeActorViewPermissionsUtil(params: {
  readonly instance: ApprovalWorkflowEntity;
  readonly stages: readonly FrozenStageSnapshot[];
  readonly actorIdentity: ActorApprovalIdentity;
  readonly activeDelegations: readonly ApprovalDelegationEntity[];
  readonly isTenantAdmin?: boolean;
}): ActorViewPermissions {
  const actorNorm = normId(params.actorIdentity.userId);
  const requesterNorm = normId(params.instance.requesterId);
  const subjectNorm = normId(params.instance.subjectUserId);
  const isRequester = actorNorm === requesterNorm;
  const isSelf = isRequester || (Boolean(subjectNorm) && actorNorm === subjectNorm);
  const isActiveDecision =
    params.instance.decision === 'PENDING' ||
    params.instance.decision === 'ESCALATED';
  const currentStage = params.stages.find(
    (s) => s.stageOrder === params.instance.currentStage,
  );

  let canAct = false;
  let actedOnBehalfOfId: string | null = null;

  if (isActiveDecision && currentStage && !isSelf) {
    if (matchesStageDirectlyUtil(params.actorIdentity, currentStage)) {
      canAct = true;
    } else if (
      params.instance.decision === 'ESCALATED' &&
      matchesEscalationTargetUtil(params.actorIdentity, currentStage)
    ) {
      canAct = true;
    } else {
      const actionKey =
        params.instance.actionKey ?? params.instance.targetEntityType;
      if (!isNonDelegableAction(actionKey)) {
        const matchingDel = params.activeDelegations.find(
          (d) =>
            d.isActive &&
            normId(d.toUserId) === actorNorm &&
            normId(d.fromUserId) !== requesterNorm &&
            (!subjectNorm || normId(d.fromUserId) !== subjectNorm) &&
            (currentStage.resolvedApproverUserIds.some(
              (id) => normId(id) === normId(d.fromUserId),
            ) ||
              currentStage.delegatedFromUserIds.some(
                (id) => normId(id) === normId(d.fromUserId),
              )),
        );
        if (matchingDel) {
          canAct = true;
          actedOnBehalfOfId = matchingDel.fromUserId;
        }
      }
    }
  }

  let canViewUpcoming = false;
  if (isActiveDecision && !canAct && !isSelf) {
    const futureStages = params.stages.filter(
      (s) => s.stageOrder > params.instance.currentStage,
    );
    canViewUpcoming = futureStages.some((st) =>
      matchesStageDirectlyUtil(params.actorIdentity, st),
    );
  }

  const viewRole = canAct
    ? 'APPROVER'
    : canViewUpcoming
      ? 'UPCOMING_VIEW_ONLY'
      : isRequester
        ? 'REQUESTER'
        : params.isTenantAdmin
          ? 'ADMIN'
          : 'NONE';

  return { canAct, canViewUpcoming, isRequester, actedOnBehalfOfId, viewRole };
}
