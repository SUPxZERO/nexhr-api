import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  getActionNode,
  getApprovableActions,
  isDirectOnlyAction,
  isMandatoryApprovalFloor,
  type ActionNode,
} from '../../../core/registry';
import {
  APPROVALS_REPOSITORY,
  type ApprovalPolicyEntity,
  type ApprovalStageInputRecord,
  type IApprovalsRepository,
} from '../data-access/interfaces/approvals.repository.interface';
import {
  DEFAULT_APPROVAL_FALLBACK_CHAIN,
  evaluatePolicyConditions,
  validateApprovalStagesList,
  validatePolicyConditionsJson,
} from './approval-conditions.util';
import { ApproverFallbackResolverService } from './approver-fallback-resolver.service';

export type GovernancePresetKey =
  | 'lean_sme'
  | 'standard_growth'
  | 'strict_audit';

const LOCKED_STATUTORY_FLOOR_KEYS: ReadonlySet<string> = new Set([
  'payroll.cycles.lock',
  'config.snapshots.freeze',
  'rbac.grants.update',
]);

const LEAN_SME_ENABLED_ACTIONS: ReadonlySet<string> = new Set([
  'leave.requests.create',
  'attendance.exceptions.resolve',
  'payroll.cycles.lock',
  'config.snapshots.freeze',
  'rbac.grants.update',
  'integrations.devices.approve',
  'core-hr.contracts.salary.update',
]);

const STANDARD_GROWTH_EXTRA_ACTIONS: ReadonlySet<string> = new Set([
  'core-hr.employees.bank.update',
  'core-hr.employees.identity.update',
  'core-hr.employees.offboard',
  'payroll.components.update',
  'schedules.shifts.delete',
  'config.custom-fields.write',
]);

export interface MergedApprovalPolicyItem {
  readonly actionId: string;
  readonly permissionTarget: string;
  readonly module: string;
  readonly subModule: string;
  readonly labelEn: string;
  readonly labelKh: string;
  readonly descriptionEn: string;
  readonly descriptionKh: string;
  readonly approvalMode: string;
  readonly pattern: string;
  readonly sensitivity: string;
  readonly piiTier: string;
  readonly fieldDiffGroup: string | null;
  readonly conditionFields: readonly string[];
  readonly floor: {
    readonly fourEyes: boolean;
    readonly stepUpMfa: boolean;
    readonly allowTelegramTap: boolean;
  };
  readonly isLockedFloor: boolean;
  readonly hasCustomPolicy: boolean;
  readonly policyId: string | null;
  readonly version: number;
  readonly isActive: boolean;
  readonly requireApproval: boolean;
  readonly ownerBypassOptional: boolean;
  readonly allowTelegramTap: boolean;
  readonly requireStepUpMfa: boolean;
  readonly conditionsJson: Record<string, unknown> | null;
  readonly fallbackChainJson: readonly string[];
  readonly stages: ApprovalPolicyEntity['stages'];
  readonly updatedAt: Date | null;
}

export interface UpsertApprovalPolicyInput {
  readonly nameEn?: string | null;
  readonly nameKh?: string | null;
  readonly isActive?: boolean;
  readonly requireApproval?: boolean;
  readonly ownerBypassOptional?: boolean;
  readonly allowTelegramTap?: boolean;
  readonly requireStepUpMfa?: boolean;
  readonly conditionsJson?: Record<string, unknown> | null;
  readonly fallbackChainJson?: readonly string[] | null;
  readonly priority?: number;
  readonly validFrom?: Date;
  readonly validTo?: Date | null;
  readonly stages: readonly ApprovalStageInputRecord[];
}

export interface SimulateApprovalPolicyInput {
  readonly actionKey: string;
  readonly employeeId?: string | null;
  readonly requesterUserId?: string | null;
  readonly samplePayload?: Record<string, unknown>;
}

@Injectable()
export class ApprovalPolicyService {
  constructor(
    @Inject(APPROVALS_REPOSITORY)
    private readonly repository: IApprovalsRepository,
    private readonly fallbackResolver: ApproverFallbackResolverService,
  ) {}

  /**
   * Merges all approvable `FEATURE_REGISTRY` actions (`approval.mode !== 'DIRECT_ONLY'`)
   * with the tenant's active `ApprovalPolicy` rows so Approval Studio renders both
   * Active Rules and the full All Actions Matrix cleanly.
   */
  async listAllPolicies(tenantId: string): Promise<MergedApprovalPolicyItem[]> {
    const [approvableNodes, activePolicies] = await Promise.all([
      Promise.resolve(getApprovableActions()),
      this.repository.listActivePolicies(tenantId),
    ]);

    const policyByAction = new Map<string, ApprovalPolicyEntity>();
    for (const pol of activePolicies) {
      if (!policyByAction.has(pol.actionKey)) {
        policyByAction.set(pol.actionKey, pol);
      }
    }

    return approvableNodes.map((node) => {
      const policy = policyByAction.get(node.actionId) ?? null;
      const lockedFloor = this.isLockedFloorAction(node);
      return {
        actionId: node.actionId,
        permissionTarget: node.permissionTarget,
        module: node.module,
        subModule: node.subModule,
        labelEn: policy?.nameEn ?? node.labelEn,
        labelKh: policy?.nameKh ?? node.labelKh,
        descriptionEn: node.descriptionEn,
        descriptionKh: node.descriptionKh,
        approvalMode: node.approval.mode,
        pattern: node.approval.pattern,
        sensitivity: node.sensitivity,
        piiTier: node.piiTier,
        fieldDiffGroup: node.approval.fieldDiffGroup ?? null,
        conditionFields: node.approval.conditionFields ?? [],
        floor: node.approval.floor,
        isLockedFloor: lockedFloor || Boolean(policy?.isLockedFloor),
        hasCustomPolicy: policy !== null,
        policyId: policy?.policyId ?? null,
        version: policy?.version ?? 0,
        isActive: lockedFloor
          ? true
          : (policy?.isActive ?? node.approval.defaultEnabled),
        requireApproval: lockedFloor
          ? true
          : (policy?.requireApproval ?? node.approval.defaultEnabled),
        ownerBypassOptional: lockedFloor
          ? false
          : (policy?.ownerBypassOptional ?? true),
        allowTelegramTap:
          node.sensitivity === 'Sensitive' || !node.approval.floor.allowTelegramTap
            ? false
            : (policy?.allowTelegramTap ?? false),
        requireStepUpMfa: node.approval.floor.stepUpMfa
          ? true
          : (policy?.requireStepUpMfa ?? false),
        conditionsJson: policy?.conditionsJson ?? null,
        fallbackChainJson:
          policy?.fallbackChainJson && policy.fallbackChainJson.length > 0
            ? policy.fallbackChainJson
            : [...DEFAULT_APPROVAL_FALLBACK_CHAIN],
        stages: policy?.stages ?? [],
        updatedAt: policy?.updatedAt ?? null,
      };
    });
  }

  async upsertPolicy(
    tenantId: string,
    actionKey: string,
    input: UpsertApprovalPolicyInput,
    actorUserId: string,
  ): Promise<ApprovalPolicyEntity> {
    const trimmedKey = actionKey.trim();
    const node = getActionNode(trimmedKey);
    if (!node || isDirectOnlyAction(trimmedKey)) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/direct-only-action',
        title: 'Direct-Only Action Cannot Be Gated',
        code: 'DIRECT_ONLY_ACTION_FORBIDDEN',
        message: `Action "${trimmedKey}" is DIRECT_ONLY or unregistered in FEATURE_REGISTRY and cannot be configured as an approval policy (anti-loop guard).`,
      });
    }

    const lockedFloor = this.isLockedFloorAction(node);
    const requestedActive = input.isActive ?? input.requireApproval ?? true;
    const requestedRequire = input.requireApproval ?? requestedActive;

    if (lockedFloor) {
      if (!requestedActive || !requestedRequire) {
        throw new ForbiddenException({
          type: 'https://docs.nexhr.io/problems/statutory-floor-locked',
          title: 'Statutory Floor Locked',
          code: 'LOCKED_STATUTORY_FLOOR',
          message: `Action "${trimmedKey}" is a mandatory statutory floor; approval and Four-Eyes enforcement cannot be disabled.`,
        });
      }
      if (node.approval.floor.stepUpMfa && input.requireStepUpMfa === false) {
        throw new ForbiddenException({
          type: 'https://docs.nexhr.io/problems/statutory-floor-locked',
          title: 'Step-Up MFA Locked',
          code: 'LOCKED_STATUTORY_FLOOR',
          message: `Action "${trimmedKey}" mandates Step-Up MFA and cannot disable requireStepUpMfa.`,
        });
      }
      if (input.ownerBypassOptional === true) {
        throw new ForbiddenException({
          type: 'https://docs.nexhr.io/problems/statutory-floor-locked',
          title: 'Owner Bypass Forbidden on Floor',
          code: 'LOCKED_STATUTORY_FLOOR',
          message: `Action "${trimmedKey}" is a locked floor and cannot enable ownerBypassOptional.`,
        });
      }
    }

    if (
      input.allowTelegramTap === true &&
      (node.sensitivity === 'Sensitive' ||
        lockedFloor ||
        !node.approval.floor.allowTelegramTap)
    ) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/telegram-tap-forbidden',
        title: 'Telegram 1-Tap Forbidden for High-Risk Action',
        code: 'TELEGRAM_TAP_FORBIDDEN',
        message: `Action "${trimmedKey}" is high-risk/Sensitive and cannot enable allowTelegramTap.`,
      });
    }

    validatePolicyConditionsJson(input.conditionsJson);
    validateApprovalStagesList(input.stages);

    const fallbackChain =
      input.fallbackChainJson && input.fallbackChainJson.length > 0
        ? input.fallbackChainJson
        : [...DEFAULT_APPROVAL_FALLBACK_CHAIN];

    return this.repository.upsertPolicyVersioned({
      tenantId,
      actionKey: node.actionId,
      nameEn: input.nameEn ?? node.labelEn,
      nameKh: input.nameKh ?? node.labelKh,
      requireApproval: lockedFloor ? true : requestedRequire,
      isActive: lockedFloor ? true : requestedActive,
      isLockedFloor: lockedFloor,
      ownerBypassOptional: lockedFloor
        ? false
        : (input.ownerBypassOptional ?? true),
      allowTelegramTap:
        node.sensitivity === 'Sensitive' || lockedFloor
          ? false
          : (input.allowTelegramTap ?? false),
      requireStepUpMfa: node.approval.floor.stepUpMfa
        ? true
        : (input.requireStepUpMfa ?? false),
      conditionsJson: input.conditionsJson ?? null,
      fallbackChainJson: fallbackChain,
      priority: input.priority ?? 100,
      validFrom: input.validFrom,
      validTo: input.validTo ?? null,
      stages: input.stages,
      actorUserId,
    });
  }

  /**
   * 1-click Governance Preset switcher across all approvable actions in `FEATURE_REGISTRY`.
   */
  async applyGovernancePreset(
    tenantId: string,
    preset: GovernancePresetKey,
    actorUserId: string,
  ): Promise<{
    preset: GovernancePresetKey;
    updatedCount: number;
    enabledActions: string[];
    disabledActions: string[];
  }> {
    const nodes = getApprovableActions();
    const enabledActions: string[] = [];
    const disabledActions: string[] = [];

    for (const node of nodes) {
      const lockedFloor = this.isLockedFloorAction(node);
      const shouldEnable =
        lockedFloor ||
        preset === 'strict_audit' ||
        LEAN_SME_ENABLED_ACTIONS.has(node.actionId) ||
        (preset === 'standard_growth' &&
          STANDARD_GROWTH_EXTRA_ACTIONS.has(node.actionId));

      const defaultStages = this.defaultStagesForPreset(node, preset);
      await this.repository.upsertPolicyVersioned({
        tenantId,
        actionKey: node.actionId,
        nameEn: node.labelEn,
        nameKh: node.labelKh,
        requireApproval: shouldEnable,
        isActive: shouldEnable,
        isLockedFloor: lockedFloor,
        ownerBypassOptional: lockedFloor ? false : preset !== 'strict_audit',
        allowTelegramTap:
          !lockedFloor &&
          node.sensitivity !== 'Sensitive' &&
          node.approval.floor.allowTelegramTap,
        requireStepUpMfa:
          node.approval.floor.stepUpMfa ||
          (preset === 'strict_audit' && node.sensitivity === 'Sensitive'),
        conditionsJson: null,
        fallbackChainJson: [...DEFAULT_APPROVAL_FALLBACK_CHAIN],
        priority: 100,
        stages: defaultStages,
        actorUserId,
      });

      if (shouldEnable) {
        enabledActions.push(node.actionId);
      } else {
        disabledActions.push(node.actionId);
      }
    }

    await this.repository.appendWormAudit({
      tenantId,
      actorUserId,
      actorKind: 'HUMAN',
      action: 'APPROVAL_PRESET_APPLIED',
      entityType: 'APPROVAL_ROUTING',
      summaryEn: `Applied governance preset "${preset}" (${enabledActions.length} enabled, ${disabledActions.length} disabled).`,
      summaryKh: `បានអនុវត្តគំរូអនុម័ត "${preset}"`,
      beforeAfterJson: {
        preset,
        enabledCount: enabledActions.length,
        disabledCount: disabledActions.length,
      },
    });

    return {
      preset,
      updatedCount: nodes.length,
      enabledActions,
      disabledActions,
    };
  }

  /**
   * Dry-run "Simulate for Employee X" — zero DB mutations!
   * Resolves active policy matching `samplePayload`, runs 4-tier fallback & Lark-style
   * deduplication, and returns the exact chain, active delegates, and warnings.
   */
  async simulatePolicy(
    tenantId: string,
    input: SimulateApprovalPolicyInput,
  ): Promise<{
    actionKey: string;
    policyActive: boolean;
    policyVersion: number;
    conditionMatched: boolean;
    ownerBypassOptional: boolean;
    isLockedFloor: boolean;
    soloOwnerRequired: boolean;
    stages: readonly unknown[];
    deduplicatedStages: readonly unknown[];
    activeDelegates: readonly {
      delegationId: string;
      fromUserId: string;
      toUserId: string;
      validTo: Date;
    }[];
    warnings: readonly string[];
  }> {
    const actionKey = input.actionKey.trim();
    const node = getActionNode(actionKey);
    if (!node || isDirectOnlyAction(actionKey)) {
      throw new BadRequestException(
        `Action "${actionKey}" is DIRECT_ONLY or unregistered and cannot be simulated.`,
      );
    }

    const policies = await this.repository.findActivePoliciesForAction(
      tenantId,
      actionKey,
    );
    const activeMatching =
      policies.find(
        (p) =>
          p.isActive &&
          p.requireApproval &&
          evaluatePolicyConditions(p.conditionsJson, input.samplePayload),
      ) ?? null;

    const policy = activeMatching ?? policies[0] ?? null;
    const conditionMatched = policy
      ? evaluatePolicyConditions(policy.conditionsJson, input.samplePayload)
      : false;

    const orgTarget = await this.repository.findEmployeeOrgTarget(tenantId, {
      employeeId: input.employeeId ?? null,
      userId: input.requesterUserId ?? null,
    });

    const delegates = await this.repository.findActiveDelegations(
      tenantId,
      actionKey,
    );

    if (!policy || !policy.isActive || !policy.requireApproval || !conditionMatched) {
      return {
        actionKey,
        policyActive: Boolean(policy?.isActive && policy?.requireApproval),
        policyVersion: policy?.version ?? 0,
        conditionMatched,
        ownerBypassOptional: policy?.ownerBypassOptional ?? true,
        isLockedFloor: this.isLockedFloorAction(node),
        soloOwnerRequired: false,
        stages: [],
        deduplicatedStages: [],
        activeDelegates: delegates.map((d) => ({
          delegationId: d.delegationId,
          fromUserId: d.fromUserId,
          toUserId: d.toUserId,
          validTo: d.validTo,
        })),
        warnings: policy
          ? ['Policy is inactive or samplePayload did not match policy conditions; action would execute directly.']
          : ['No custom ApprovalPolicy configured for this action; action executes directly unless enabled.'],
      };
    }

    const requesterUserId =
      input.requesterUserId ??
      orgTarget?.userId ??
      '00000000-0000-4000-8000-000000000000';

    const built = await this.fallbackResolver.buildFrozenStepsSnapshot({
      tenantId,
      policy,
      requesterUserId,
      subjectUserId: orgTarget?.userId ?? null,
      branchId: orgTarget?.branchId ?? null,
      departmentId: orgTarget?.departmentId ?? null,
      employeeOrgTarget: orgTarget,
    });

    return {
      actionKey,
      policyActive: true,
      policyVersion: policy.version,
      conditionMatched: true,
      ownerBypassOptional: built.ownerBypassOptional,
      isLockedFloor: built.isLockedFloor,
      soloOwnerRequired: built.soloOwnerRequired,
      stages: built.stages,
      deduplicatedStages: built.deduplicatedStages,
      activeDelegates: delegates.map((d) => ({
        delegationId: d.delegationId,
        fromUserId: d.fromUserId,
        toUserId: d.toUserId,
        validTo: d.validTo,
      })),
      warnings: built.warnings,
    };
  }

  private isLockedFloorAction(node: ActionNode): boolean {
    return (
      LOCKED_STATUTORY_FLOOR_KEYS.has(node.actionId) ||
      isMandatoryApprovalFloor(node.actionId)
    );
  }

  private defaultStagesForPreset(
    node: ActionNode,
    preset: GovernancePresetKey,
  ): ApprovalStageInputRecord[] {
    if (
      this.isLockedFloorAction(node) ||
      node.actionId === 'core-hr.contracts.salary.update'
    ) {
      return [
        {
          stageOrder: 1,
          mode: 'SEQ',
          quorum: 1,
          approverType: 'ROLE',
          approverRef: 'OWNER',
          labelEn: 'Company Owner Sign-Off',
          labelKh: 'ការអនុម័តពីម្ចាស់ក្រុមហ៊ុន',
          slaHours: 24,
          escalateToRef: null,
          onRevisionAction: 'RESTART_STAGE_1',
        },
      ];
    }

    if (node.actionId === 'leave.requests.create') {
      return [
        {
          stageOrder: 1,
          mode: 'SEQ',
          quorum: 1,
          approverType: 'DIRECT_MANAGER',
          approverRef: 'DIRECT_MANAGER',
          labelEn: 'Direct Manager',
          labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
          slaHours: 24,
          escalateToRef: 'HR_ADMIN',
          onRevisionAction: 'RESTART_STAGE_1',
        },
        {
          stageOrder: 2,
          mode: 'SEQ',
          quorum: 1,
          approverType: 'ROLE',
          approverRef: 'HR_ADMIN',
          labelEn: 'HR Manager',
          labelKh: 'ប្រធានធនធានមនុស្ស',
          slaHours: 24,
          escalateToRef: 'OWNER',
          onRevisionAction: 'RESUME_CURRENT_STAGE',
        },
      ];
    }

    if (preset === 'strict_audit' && node.sensitivity === 'Sensitive') {
      return [
        {
          stageOrder: 1,
          mode: 'SEQ',
          quorum: 1,
          approverType: 'ROLE',
          approverRef: 'HR_ADMIN',
          labelEn: 'HR Review',
          labelKh: 'ការត្រួតពិនិត្យដោយធនធានមនុស្ស',
          slaHours: 24,
          escalateToRef: 'OWNER',
          onRevisionAction: 'RESTART_STAGE_1',
        },
        {
          stageOrder: 2,
          mode: 'SEQ',
          quorum: 1,
          approverType: 'ROLE',
          approverRef: 'OWNER',
          labelEn: 'Owner Final Approval',
          labelKh: 'ការអនុម័តចុងក្រោយពីម្ចាស់ក្រុមហ៊ុន',
          slaHours: 24,
          escalateToRef: null,
          onRevisionAction: 'RESUME_CURRENT_STAGE',
        },
      ];
    }

    return [
      {
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: node.sensitivity === 'Sensitive' ? 'OWNER' : 'HR_ADMIN',
        labelEn:
          node.sensitivity === 'Sensitive' ? 'Company Owner' : 'HR Manager',
        labelKh:
          node.sensitivity === 'Sensitive'
            ? 'ម្ចាស់ក្រុមហ៊ុន'
            : 'ប្រធានធនធានមនុស្ស',
        slaHours: 24,
        escalateToRef: node.sensitivity === 'Sensitive' ? null : 'OWNER',
        onRevisionAction: 'RESTART_STAGE_1',
      },
    ];
  }
}
