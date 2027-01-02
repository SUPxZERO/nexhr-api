import { Inject, Injectable } from '@nestjs/common';
import type { UnitOfWork } from '../../../common/types/unit-of-work';
import {
  APPROVALS_REPOSITORY,
  type ActorApprovalIdentity,
  type ApprovalDelegationEntity,
  type ApprovalPolicyEntity,
  type ApprovalStageEntity,
  type ApprovalWorkflowEntity,
  type ApproverUserCandidate,
  type EmployeeOrgTarget,
  type IApprovalsRepository,
} from '../data-access/interfaces/approvals.repository.interface';
import { DEFAULT_APPROVAL_FALLBACK_CHAIN } from './approval-conditions.util';
import {
  NON_DELEGABLE_ACTION_FLOORS,
  authorizeActorForStageUtil,
  computeActorViewPermissionsUtil,
  extractStagesFromSnapshotUtil,
  isNonDelegableAction,
  normId,
  uniqueIds,
  type ActorViewPermissions,
  type BuiltStepsSnapshot,
  type DeduplicatedStageNote,
  type FallbackTierName,
  type FrozenStageSnapshot,
  type StageAuthorizationResult,
} from './approver-stage-auth.util';

export {
  NON_DELEGABLE_ACTION_FLOORS,
  isNonDelegableAction,
  type ActorViewPermissions,
  type BuiltStepsSnapshot,
  type DeduplicatedStageNote,
  type FallbackTierName,
  type FrozenStageSnapshot,
  type StageAuthorizationResult,
};

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class ApproverFallbackResolverService {
  constructor(
    @Inject(APPROVALS_REPOSITORY)
    private readonly repository: IApprovalsRepository,
  ) {}

  async buildFrozenStepsSnapshot(params: {
    readonly tenantId: string;
    readonly policy: ApprovalPolicyEntity;
    readonly requesterUserId: string;
    readonly subjectUserId?: string | null;
    readonly branchId?: string | null;
    readonly departmentId?: string | null;
    readonly employeeOrgTarget?: EmployeeOrgTarget | null;
    readonly uow?: UnitOfWork;
    readonly now?: Date;
  }): Promise<BuiltStepsSnapshot> {
    const now = params.now ?? new Date();
    const fallbackChain =
      params.policy.fallbackChainJson &&
      params.policy.fallbackChainJson.length > 0
        ? params.policy.fallbackChainJson
        : [...DEFAULT_APPROVAL_FALLBACK_CHAIN];

    const excludedIds = new Set<string>([normId(params.requesterUserId)]);
    if (params.subjectUserId) excludedIds.add(normId(params.subjectUserId));

    const orgTarget =
      params.employeeOrgTarget !== undefined
        ? params.employeeOrgTarget
        : await this.repository.findEmployeeOrgTarget(
            params.tenantId,
            { userId: params.subjectUserId ?? params.requesterUserId },
            params.uow,
          );

    const effectiveBranchId = params.branchId ?? orgTarget?.branchId ?? null;
    const effectiveDeptId =
      params.departmentId ?? orgTarget?.departmentId ?? null;

    const delegations = isNonDelegableAction(params.policy.actionKey)
      ? []
      : await this.repository.findActiveDelegations(
          params.tenantId,
          params.policy.actionKey,
          params.uow,
          now,
        );

    const rawResolved: FrozenStageSnapshot[] = [];
    const warnings: string[] = [];
    let soloOwnerRequired = false;

    for (const stage of [...params.policy.stages].sort(
      (a, b) => a.stageOrder - b.stageOrder,
    )) {
      const resolved = await this.resolveSingleStage({
        tenantId: params.tenantId,
        policy: params.policy,
        stage,
        orgTarget,
        branchId: effectiveBranchId,
        excludedIds,
        delegations,
        fallbackChain,
        now,
        uow: params.uow,
      });
      if (resolved.warning) warnings.push(resolved.warning);
      if (resolved.soloOwnerRequired) soloOwnerRequired = true;
      rawResolved.push(resolved.snapshot);
    }

    // Lark-Style Same-Approver Auto-Dedup
    const dedupedStages: FrozenStageSnapshot[] = [];
    const deduplicatedNotes: DeduplicatedStageNote[] = [];
    const singleApproverToStage = new Map<string, number>();

    for (const stage of rawResolved) {
      const singleUser =
        stage.mode === 'SEQ' &&
        stage.quorum === 1 &&
        stage.resolvedApproverUserIds.length === 1
          ? normId(stage.resolvedApproverUserIds[0])
          : null;

      if (singleUser && singleApproverToStage.has(singleUser)) {
        const mergedInto = singleApproverToStage.get(singleUser)!;
        deduplicatedNotes.push({
          collapsedStageOrder: stage.originalStageOrder,
          mergedIntoStageOrder: mergedInto,
          approverUserId: stage.resolvedApproverUserIds[0],
          reason: `Collapsed duplicate stage ${stage.originalStageOrder} into stage ${mergedInto} (same single approver).`,
        });
        warnings.push(
          `Stage ${stage.originalStageOrder} (${stage.labelEn ?? stage.approverRef}) collapsed into stage ${mergedInto} because both resolved to the same approver.`,
        );
        continue;
      }

      const nextOrder = dedupedStages.length + 1;
      dedupedStages.push({ ...stage, stageOrder: nextOrder });
      if (singleUser) singleApproverToStage.set(singleUser, nextOrder);
    }

    return {
      actionKey: params.policy.actionKey,
      policyId: params.policy.policyId,
      policyVersion: params.policy.version,
      requireApproval: params.policy.requireApproval,
      allowTelegramTap: params.policy.allowTelegramTap,
      requireStepUpMfa: params.policy.requireStepUpMfa,
      ownerBypassOptional: params.policy.ownerBypassOptional,
      isLockedFloor: params.policy.isLockedFloor,
      subjectUserId: params.subjectUserId ?? null,
      branchId: effectiveBranchId,
      departmentId: effectiveDeptId,
      frozenAt: now.toISOString(),
      fallbackChain,
      stages: dedupedStages,
      deduplicatedStages: deduplicatedNotes,
      soloOwnerRequired,
      warnings,
    };
  }

  async resolveEscalationTargets(params: {
    readonly tenantId: string;
    readonly stage: FrozenStageSnapshot;
    readonly excludedIds: ReadonlySet<string>;
    readonly branchId: string | null;
    readonly now?: Date;
    readonly uow?: UnitOfWork;
  }): Promise<{ escalatedToRef: string | null; userIds: string[] }> {
    const now = params.now ?? new Date();
    const tryRef = async (ref: string | null): Promise<string[]> => {
      if (!ref?.trim()) return [];
      const users = await this.findCandidatesByRef(
        params.tenantId,
        ref,
        params.branchId,
        params.uow,
      );
      return this.filterAvailableApprovers(
        params.tenantId,
        users,
        params.excludedIds,
        now,
        params.uow,
      );
    };

    if (params.stage.escalateToRef) {
      const explicit = await tryRef(params.stage.escalateToRef);
      if (explicit.length > 0) {
        return { escalatedToRef: params.stage.escalateToRef, userIds: explicit };
      }
    }
    const hrUsers = await tryRef('HR_ADMIN');
    if (hrUsers.length > 0) {
      return { escalatedToRef: 'HR_ADMIN', userIds: hrUsers };
    }
    const owners = await this.repository.findActiveUsersByRole(
      params.tenantId,
      'OWNER',
      { systemDefaultOnly: true },
      params.uow,
    );
    return {
      escalatedToRef: 'OWNER',
      userIds: uniqueIds(
        owners
          .map((o) => o.userId)
          .filter((id) => !params.excludedIds.has(normId(id))),
      ),
    };
  }

  authorizeActorForStage(params: {
    readonly instance: ApprovalWorkflowEntity;
    readonly stage: FrozenStageSnapshot;
    readonly actorIdentity: ActorApprovalIdentity;
    readonly activeDelegations: readonly ApprovalDelegationEntity[];
    readonly votedActorIds: ReadonlySet<string>;
    readonly votedOnBehalfOfIds: ReadonlySet<string>;
    readonly getUserIdentity: (userId: string) => Promise<ActorApprovalIdentity>;
    readonly now?: Date;
  }): Promise<StageAuthorizationResult> {
    return authorizeActorForStageUtil(params);
  }

  computeActorViewPermissions(params: {
    readonly instance: ApprovalWorkflowEntity;
    readonly stages: readonly FrozenStageSnapshot[];
    readonly actorIdentity: ActorApprovalIdentity;
    readonly activeDelegations: readonly ApprovalDelegationEntity[];
    readonly isTenantAdmin?: boolean;
  }): ActorViewPermissions {
    return computeActorViewPermissionsUtil(params);
  }

  extractStagesFromSnapshot(
    instance: ApprovalWorkflowEntity,
  ): FrozenStageSnapshot[] {
    return extractStagesFromSnapshotUtil(instance);
  }

  private async resolveSingleStage(params: {
    readonly tenantId: string;
    readonly policy: ApprovalPolicyEntity;
    readonly stage: ApprovalStageEntity;
    readonly orgTarget: EmployeeOrgTarget | null;
    readonly branchId: string | null;
    readonly excludedIds: ReadonlySet<string>;
    readonly delegations: readonly ApprovalDelegationEntity[];
    readonly fallbackChain: readonly string[];
    readonly now: Date;
    readonly uow?: UnitOfWork;
  }): Promise<{
    snapshot: FrozenStageSnapshot;
    warning?: string;
    soloOwnerRequired: boolean;
  }> {
    const { tenantId, stage, orgTarget, branchId, excludedIds, delegations, now, uow } =
      params;

    const primaryCandidates = await this.findPrimaryStageCandidates(
      tenantId,
      stage,
      orgTarget,
      branchId,
      uow,
    );
    const primaryUserIds = uniqueIds(primaryCandidates.map((c) => c.userId));
    const availablePrimary = await this.filterAvailableApprovers(
      tenantId,
      primaryCandidates,
      excludedIds,
      now,
      uow,
    );

    if (availablePrimary.length > 0) {
      return {
        snapshot: this.toFrozenStage(params.policy, stage, {
          resolvedApproverUserIds: availablePrimary,
          fallbackTierUsed: 'PRIMARY',
          fallbackReason: null,
          delegatedFromUserIds: [],
        }),
        soloOwnerRequired: false,
      };
    }

    // 4-Tier Absence/Orphan Fallback (NEVER auto-approves!)
    for (const tierRaw of params.fallbackChain) {
      const tier = tierRaw.trim().toUpperCase();

      if (tier === 'OOO_DELEGATE' && primaryUserIds.length > 0) {
        const primarySet = new Set(primaryUserIds.map(normId));
        const delegateTargets: string[] = [];
        const delegatedFrom: string[] = [];
        for (const del of delegations) {
          if (
            del.isActive &&
            primarySet.has(normId(del.fromUserId)) &&
            !excludedIds.has(normId(del.toUserId))
          ) {
            delegateTargets.push(del.toUserId);
            delegatedFrom.push(del.fromUserId);
          }
        }
        const activeDelegates = await this.filterAvailableUserIds(
          tenantId,
          uniqueIds(delegateTargets),
          excludedIds,
          now,
          uow,
        );
        if (activeDelegates.length > 0) {
          return {
            snapshot: this.toFrozenStage(params.policy, stage, {
              resolvedApproverUserIds: activeDelegates,
              fallbackTierUsed: 'OOO_DELEGATE',
              fallbackReason:
                'Primary approver unavailable; routed to active OOO delegate.',
              delegatedFromUserIds: uniqueIds(delegatedFrom),
            }),
            warning: `Stage ${stage.stageOrder}: primary approver unavailable; routed via Tier 1 (OOO Delegate).`,
            soloOwnerRequired: false,
          };
        }
      }

      if (tier === 'BACKUP_APPROVER') {
        const backup: ApproverUserCandidate[] = [];
        if (stage.escalateToRef) {
          backup.push(
            ...(await this.findCandidatesByRef(
              tenantId,
              stage.escalateToRef,
              branchId,
              uow,
            )),
          );
        }
        if (orgTarget?.secondLineManagerUserId) {
          const mgr2 = await this.repository.findActiveUserCandidate(
            tenantId,
            orgTarget.secondLineManagerUserId,
            uow,
          );
          if (mgr2) backup.push(mgr2);
        }
        if (orgTarget?.departmentDefaultApproverRef) {
          backup.push(
            ...(await this.findCandidatesByRef(
              tenantId,
              orgTarget.departmentDefaultApproverRef,
              branchId,
              uow,
            )),
          );
        }
        const availableBackup = await this.filterAvailableApprovers(
          tenantId,
          backup,
          excludedIds,
          now,
          uow,
        );
        if (availableBackup.length > 0) {
          return {
            snapshot: this.toFrozenStage(params.policy, stage, {
              resolvedApproverUserIds: availableBackup,
              fallbackTierUsed: 'BACKUP_APPROVER',
              fallbackReason: 'Routed to Tier 2 Backup Approver.',
              delegatedFromUserIds: [],
            }),
            warning: `Stage ${stage.stageOrder}: routed via Tier 2 (Backup Approver).`,
            soloOwnerRequired: false,
          };
        }
      }

      if (tier === 'BRANCH_MANAGER_OR_HR') {
        for (const role of ['BRANCH_MANAGER', 'HR_ADMIN'] as const) {
          if (role === 'BRANCH_MANAGER' && !branchId) continue;
          const cands = await this.repository.findActiveUsersByRole(
            tenantId,
            role,
            role === 'BRANCH_MANAGER' ? { branchId } : {},
            uow,
          );
          const avail = await this.filterAvailableApprovers(
            tenantId,
            cands,
            excludedIds,
            now,
            uow,
          );
          if (avail.length > 0) {
            return {
              snapshot: this.toFrozenStage(params.policy, stage, {
                resolvedApproverUserIds: avail,
                fallbackTierUsed: 'BRANCH_MANAGER_OR_HR',
                fallbackReason: `Routed via Tier 3 fallback to ${role}.`,
                delegatedFromUserIds: [],
              }),
              warning: `Stage ${stage.stageOrder}: routed via Tier 3 (${role}).`,
              soloOwnerRequired: false,
            };
          }
        }
      }

      if (tier === 'OWNER') {
        const owners = await this.repository.findActiveUsersByRole(
          tenantId,
          'OWNER',
          { systemDefaultOnly: true },
          uow,
        );
        const eligibleOwners = owners
          .map((o) => o.userId)
          .filter((id) => !excludedIds.has(normId(id)));
        if (eligibleOwners.length > 0) {
          return {
            snapshot: this.toFrozenStage(params.policy, stage, {
              resolvedApproverUserIds: uniqueIds(eligibleOwners),
              fallbackTierUsed: 'OWNER',
              fallbackReason:
                'Routed via Tier 4 fallback to OWNER (never auto-approved).',
              delegatedFromUserIds: [],
            }),
            warning: `Stage ${stage.stageOrder}: routed via Tier 4 (OWNER fallback).`,
            soloOwnerRequired: false,
          };
        }
      }
    }

    const allOwners = await this.repository.findActiveUsersByRole(
      tenantId,
      'OWNER',
      { systemDefaultOnly: true },
      uow,
    );
    return {
      snapshot: this.toFrozenStage(params.policy, stage, {
        resolvedApproverUserIds: uniqueIds(allOwners.map((o) => o.userId)),
        fallbackTierUsed: 'OWNER',
        fallbackReason:
          'Zero distinct approvers available; solo-owner Step-Up MFA override required (never auto-approved).',
        delegatedFromUserIds: [],
      }),
      warning: `Stage ${stage.stageOrder}: no distinct approver available; Solo-Owner Step-Up MFA override required.`,
      soloOwnerRequired: true,
    };
  }

  private async findPrimaryStageCandidates(
    tenantId: string,
    stage: ApprovalStageEntity,
    orgTarget: EmployeeOrgTarget | null,
    branchId: string | null,
    uow?: UnitOfWork,
  ): Promise<ApproverUserCandidate[]> {
    const typeUpper = stage.approverType.trim().toUpperCase();
    const refTrim = stage.approverRef.trim();
    if (
      typeUpper === 'DIRECT_MANAGER' ||
      refTrim.toUpperCase() === 'DIRECT_MANAGER'
    ) {
      if (!orgTarget?.managerUserId) return [];
      const mgr = await this.repository.findActiveUserCandidate(
        tenantId,
        orgTarget.managerUserId,
        uow,
      );
      return mgr ? [mgr] : [];
    }
    if (typeUpper === 'USER') {
      const user = await this.repository.findActiveUserCandidate(
        tenantId,
        refTrim,
        uow,
      );
      return user ? [user] : [];
    }
    return this.findCandidatesByRef(tenantId, refTrim, branchId, uow);
  }

  private findCandidatesByRef(
    tenantId: string,
    ref: string,
    branchId: string | null,
    uow?: UnitOfWork,
  ): Promise<ApproverUserCandidate[]> {
    const trimmed = ref.trim();
    if (!trimmed || trimmed === '*') return Promise.resolve([]);
    if (UUID_RE.test(trimmed)) {
      return this.repository
        .findActiveUserCandidate(tenantId, trimmed, uow)
        .then((u) => (u ? [u] : []));
    }
    return this.repository.findActiveUsersByRole(
      tenantId,
      trimmed,
      {
        branchId: trimmed.toUpperCase() === 'BRANCH_MANAGER' ? branchId : null,
      },
      uow,
    );
  }

  private async filterAvailableApprovers(
    tenantId: string,
    candidates: readonly ApproverUserCandidate[],
    excludedIds: ReadonlySet<string>,
    now: Date,
    uow?: UnitOfWork,
  ): Promise<string[]> {
    const eligibleIds = uniqueIds(
      candidates
        .filter((c) => c.isActive && !excludedIds.has(normId(c.userId)))
        .map((c) => c.userId),
    );
    if (eligibleIds.length === 0) return [];
    const onLeave = await this.repository.findUsersOnApprovedLeave(
      tenantId,
      eligibleIds,
      now,
      uow,
    );
    return eligibleIds.filter((id) => !onLeave.has(normId(id)));
  }

  private async filterAvailableUserIds(
    tenantId: string,
    userIds: readonly string[],
    excludedIds: ReadonlySet<string>,
    now: Date,
    uow?: UnitOfWork,
  ): Promise<string[]> {
    const candidates: ApproverUserCandidate[] = [];
    for (const id of userIds) {
      if (excludedIds.has(normId(id))) continue;
      const c = await this.repository.findActiveUserCandidate(tenantId, id, uow);
      if (c) candidates.push(c);
    }
    return this.filterAvailableApprovers(tenantId, candidates, excludedIds, now, uow);
  }

  private toFrozenStage(
    policy: ApprovalPolicyEntity,
    stage: ApprovalStageEntity,
    resolved: {
      resolvedApproverUserIds: readonly string[];
      fallbackTierUsed: FallbackTierName;
      fallbackReason: string | null;
      delegatedFromUserIds: readonly string[];
    },
  ): FrozenStageSnapshot {
    return {
      stageId: stage.stageId,
      stageOrder: stage.stageOrder,
      originalStageOrder: stage.stageOrder,
      mode: stage.mode,
      quorum: stage.quorum,
      approverType: stage.approverType,
      approverRef: stage.approverRef,
      labelEn: stage.labelEn,
      labelKh: stage.labelKh,
      onRevisionAction: stage.onRevisionAction,
      slaHours: stage.slaHours,
      escalateToRef: stage.escalateToRef,
      allowInlineEdit: stage.allowInlineEdit,
      allowTelegramTap: policy.allowTelegramTap,
      requireStepUpMfa: policy.requireStepUpMfa,
      resolvedApproverUserIds: resolved.resolvedApproverUserIds,
      fallbackTierUsed: resolved.fallbackTierUsed,
      fallbackReason: resolved.fallbackReason,
      delegatedFromUserIds: resolved.delegatedFromUserIds,
    };
  }
}
