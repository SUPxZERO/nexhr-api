import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PERMISSIONS,
  SENSITIVE_COMPENSATION_PAYROLL_TARGETS,
  SENSITIVE_SALARY_PERMISSION_TARGETS,
} from '../constants/permissions.catalog';
import {
  ALLOW_AUTHENTICATED_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
  type RequiredSensitivityTier,
} from '../decorators';
import { ACTION_SCOPE_META } from '../decorators/action.decorator';
import type { ActionScopeTier } from '../../core/registry';
import type {
  ScopeTierType,
  UserRoleScopeBindings,
} from '../../modules/auth-iam/data-access/interfaces/auth-rbac.repository.interface';
import { AuthIamService } from '../../modules/auth-iam/services/auth-iam.service';
import { DynamicRbacEngineService } from '../../modules/auth-iam/services/sub-modules/dynamic-rbac-engine.service';

export interface RbacContext {
  effectiveScope: ScopeTierType;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
  hasSensitiveSalaryGrant?: boolean;
  hasPiiUnmask?: boolean;
  hasIdentityBankingPii?: boolean;
  hasCompensationPayrollPii?: boolean;
  scopeBindings?: UserRoleScopeBindings | null;
  grantedClassifications?: RequiredSensitivityTier[];
}

export type RbacRequestContext = RbacContext;

interface RbacRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: RbacContext;
}

const CORE_HR_IDENTITY_BANKING_TARGETS: readonly string[] = [
  PERMISSIONS.CORE_HR_PII_IDENTITY_READ,
  PERMISSIONS.CORE_HR_PII_BANK_READ,
  PERMISSIONS.CORE_HR_PII_BANK_WRITE,
];

const CORE_HR_COMPENSATION_TARGETS: readonly string[] = [
  ...SENSITIVE_SALARY_PERMISSION_TARGETS,
  PERMISSIONS.CORE_HR_SALARY_WRITE,
  PERMISSIONS.CORE_HR_CONTRACTS_WRITE,
  PERMISSIONS.CORE_HR_CONTRACTS_EXPORT,
  PERMISSIONS.CORE_HR_ADVANCES_READ,
  PERMISSIONS.CORE_HR_ADVANCES_WRITE,
  PERMISSIONS.CORE_HR_EMPLOYEES_OPENING_BALANCES_WRITE,
];

const CORE_HR_IDENTITY_BANKING_SET: ReadonlySet<string> = new Set(
  CORE_HR_IDENTITY_BANKING_TARGETS,
);

const CORE_HR_COMPENSATION_SET: ReadonlySet<string> = new Set(
  CORE_HR_COMPENSATION_TARGETS,
);

const COMPENSATION_PAYROLL_TARGET_SET: ReadonlySet<string> = new Set(
  SENSITIVE_COMPENSATION_PAYROLL_TARGETS,
);

@Injectable()
export class RbacGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly authIamService: AuthIamService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];

    const isPublic = this.reflector.getAllAndOverride<boolean>(
      IS_PUBLIC_KEY,
      targets,
    );
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest<RbacRequestLike>();
    const user = request.user;

    const allowAuthenticated = this.reflector.getAllAndOverride<boolean>(
      ALLOW_AUTHENTICATED_KEY,
      targets,
    );
    const requirement = this.reflector.getAllAndOverride<
      PermissionRequirement | undefined
    >(REQUIRE_PERMISSION_KEY, targets);

    // Deny-by-default: every non-public route MUST declare @AllowAuthenticated() or @RequirePermission(...)
    if (!allowAuthenticated && !requirement) {
      throw new ForbiddenException(
        'Access denied: route is missing an explicit authorization policy.',
      );
    }

    if (allowAuthenticated && !requirement) {
      if (!user) {
        throw new ForbiddenException('Authenticated user context is required.');
      }
      const actorCtx = await this.authIamService.getActorEmployeeContext(
        user.tenantId,
        user.userId,
      );
      request.rbacContext = {
        effectiveScope: 'SELF',
        actorUserId: user.userId,
        actorEmployeeId: actorCtx?.employeeId ?? null,
        actorBranchId: actorCtx?.branchId ?? null,
        actorDepartmentId: actorCtx?.departmentId ?? null,
        hasSensitiveSalaryGrant: false,
        hasPiiUnmask: false,
        hasIdentityBankingPii: false,
        hasCompensationPayrollPii: false,
        scopeBindings: null,
      };
      return true;
    }

    const tenantId =
      typeof user?.tenantId === 'string' ? user.tenantId.trim() : '';
    const userId = typeof user?.userId === 'string' ? user.userId.trim() : '';

    if (!user || !tenantId || !userId) {
      throw new ForbiddenException(
        'Active tenant context is required for permission evaluation.',
      );
    }

    const actorCtx = await this.authIamService.getActorEmployeeContext(
      tenantId,
      userId,
    );

    const evalContext = {
      actorEmployeeId: actorCtx?.employeeId ?? null,
      branchId: actorCtx?.branchId ?? null,
      departmentId: actorCtx?.departmentId ?? null,
    };

    const actionScope = this.reflector.getAllAndOverride<
      ActionScopeTier | undefined
    >(ACTION_SCOPE_META, targets);
    const requestedScope: ScopeTierType =
      actionScope ?? requirement!.scope ?? 'TENANT';

    const decision = await this.dynamicRbac.evaluatePermission({
      tenantId,
      userId,
      permissionTarget: requirement!.target,
      requestedScope,
      fieldSensitivity: requirement!.sensitivity,
      context: evalContext,
    });

    if (!decision.allowed || !decision.effectiveScope) {
      throw new ForbiddenException(
        `Access denied (${decision.decisionCode}) for ${requirement!.target}.`,
      );
    }

    const {
      hasSensitiveSalaryGrant,
      hasPiiUnmask,
      hasIdentityBankingPii,
      hasCompensationPayrollPii,
      scopeBindings,
      grantedClassifications,
    } = await this.resolveSensitiveCapabilities({
      tenantId,
      userId,
      requirement: requirement!,
      effectiveScope: decision.effectiveScope,
      evalContext,
    });

    request.rbacContext = {
      effectiveScope: decision.effectiveScope,
      actorUserId: userId,
      actorEmployeeId: actorCtx?.employeeId ?? null,
      actorBranchId: actorCtx?.branchId ?? null,
      actorDepartmentId: actorCtx?.departmentId ?? null,
      hasSensitiveSalaryGrant,
      hasPiiUnmask,
      hasIdentityBankingPii,
      hasCompensationPayrollPii,
      scopeBindings,
      grantedClassifications,
    };

    return true;
  }

  /**
   * Resolves 3-Pack Sensitive PII capabilities and per-user `scopeBindings`
   * strictly from Dynamic RBAC grants (never hardcoded role keys).
   *
   * Uses `getEffectiveAccessSnapshot()` / `getEffectivePermissions()` as a
   * zero-audit pre-filter so normal EMPLOYEE/BRANCH_MANAGER requests without
   * explicit non-wildcard Sensitive grants do not generate false-positive WORM
   * permission-denial logs, then confirms scope sufficiency & ABAC conditions
   * via `evaluatePermission()`.
   */
  private async resolveSensitiveCapabilities(params: {
    tenantId: string;
    userId: string;
    requirement: PermissionRequirement;
    effectiveScope: ScopeTierType;
    evalContext: {
      actorEmployeeId: string | null;
      branchId: string | null;
      departmentId: string | null;
    };
  }): Promise<{
    hasSensitiveSalaryGrant: boolean;
    hasPiiUnmask: boolean;
    hasIdentityBankingPii: boolean;
    hasCompensationPayrollPii: boolean;
    scopeBindings: UserRoleScopeBindings | null;
    grantedClassifications: RequiredSensitivityTier[];
  }> {
    const target = params.requirement.target;
    const primaryPassedSensitive = params.requirement.sensitivity === 'Sensitive';
    const isCoreHrRoute = target.startsWith('core-hr:');
    const isPayrollRoute = target.startsWith('payroll:');
    const isRecruitmentRoute = target.startsWith('recruitment:');

    const compensationTargetList = isPayrollRoute
      ? SENSITIVE_COMPENSATION_PAYROLL_TARGETS
      : CORE_HR_COMPENSATION_TARGETS;
    const compensationTargetSet = isPayrollRoute
      ? COMPENSATION_PAYROLL_TARGET_SET
      : CORE_HR_COMPENSATION_SET;

    let hasCompensationPayrollPii =
      primaryPassedSensitive && compensationTargetSet.has(target);
    let hasPiiUnmask =
      primaryPassedSensitive && target === PERMISSIONS.RECRUITMENT_PII_UNMASK;
    let hasIdentityBankingPii =
      primaryPassedSensitive &&
      (isRecruitmentRoute
        ? target === PERMISSIONS.RECRUITMENT_PII_UNMASK
        : CORE_HR_IDENTITY_BANKING_SET.has(target));

    let scopeBindings: UserRoleScopeBindings | null = null;
    let effectivePerms: string[] | null = null;

    if (typeof this.dynamicRbac.getEffectiveAccessSnapshot === 'function') {
      const snapshot = await this.dynamicRbac.getEffectiveAccessSnapshot(
        params.tenantId,
        params.userId,
      );
      effectivePerms = snapshot?.permissions ?? [];
      scopeBindings = snapshot?.scopeBindings ?? null;
    } else if (typeof this.dynamicRbac.getEffectivePermissions === 'function') {
      const effective = await this.dynamicRbac.getEffectivePermissions(
        params.tenantId,
        params.userId,
      );
      effectivePerms = effective?.permissions ?? [];
    }

    if (effectivePerms !== null) {
      const explicitNonWildcardPerms = new Set(
        effectivePerms.filter((perm) => !perm.includes('*')),
      );

      const candidateCompTargets = !hasCompensationPayrollPii
        ? compensationTargetList.filter((t) => explicitNonWildcardPerms.has(t))
        : [];
      const candidateIdentityTargets =
        !hasIdentityBankingPii && !isRecruitmentRoute
          ? CORE_HR_IDENTITY_BANKING_TARGETS.filter((t) =>
              explicitNonWildcardPerms.has(t),
            )
          : [];
      const checkPiiUnmask =
        !hasPiiUnmask &&
        explicitNonWildcardPerms.has(PERMISSIONS.RECRUITMENT_PII_UNMASK);

      const [compAllowed, identityAllowed, piiAllowed] = await Promise.all([
        candidateCompTargets.length > 0
          ? this.evaluateAnySensitiveTarget(
              candidateCompTargets,
              params.tenantId,
              params.userId,
              params.effectiveScope,
              params.evalContext,
            )
          : Promise.resolve(hasCompensationPayrollPii),
        candidateIdentityTargets.length > 0
          ? this.evaluateAnySensitiveTarget(
              candidateIdentityTargets,
              params.tenantId,
              params.userId,
              params.effectiveScope,
              params.evalContext,
            )
          : Promise.resolve(hasIdentityBankingPii),
        checkPiiUnmask
          ? this.evaluateSensitiveTarget(
              PERMISSIONS.RECRUITMENT_PII_UNMASK,
              params.tenantId,
              params.userId,
              params.effectiveScope,
              params.evalContext,
            )
          : Promise.resolve(hasPiiUnmask),
      ]);

      hasCompensationPayrollPii = compAllowed;
      hasPiiUnmask = piiAllowed;
      hasIdentityBankingPii = isRecruitmentRoute ? piiAllowed : identityAllowed;
    }

    const hasSensitiveSalaryGrant = hasCompensationPayrollPii;

    const grantedClassifications: RequiredSensitivityTier[] = ['Basic'];
    const targetDomainSensitive =
      primaryPassedSensitive ||
      (isCoreHrRoute &&
        (hasCompensationPayrollPii || hasIdentityBankingPii)) ||
      (isPayrollRoute && hasCompensationPayrollPii) ||
      (isRecruitmentRoute && hasPiiUnmask);

    if (
      targetDomainSensitive ||
      params.requirement.sensitivity === 'Personal'
    ) {
      grantedClassifications.push('Personal');
    }
    if (targetDomainSensitive) {
      grantedClassifications.push('Sensitive');
    }

    return {
      hasSensitiveSalaryGrant,
      hasPiiUnmask,
      hasIdentityBankingPii,
      hasCompensationPayrollPii,
      scopeBindings,
      grantedClassifications,
    };
  }

  private async evaluateAnySensitiveTarget(
    targets: readonly string[],
    tenantId: string,
    userId: string,
    requestedScope: ScopeTierType,
    evalContext: {
      actorEmployeeId: string | null;
      branchId: string | null;
      departmentId: string | null;
    },
  ): Promise<boolean> {
    for (const target of targets) {
      const allowed = await this.evaluateSensitiveTarget(
        target,
        tenantId,
        userId,
        requestedScope,
        evalContext,
      );
      if (allowed) {
        return true;
      }
    }
    return false;
  }

  private async evaluateSensitiveTarget(
    permissionTarget: string,
    tenantId: string,
    userId: string,
    requestedScope: ScopeTierType,
    evalContext: {
      actorEmployeeId: string | null;
      branchId: string | null;
      departmentId: string | null;
    },
  ): Promise<boolean> {
    const res = await this.dynamicRbac.evaluatePermission({
      tenantId,
      userId,
      permissionTarget,
      requestedScope,
      fieldSensitivity: 'Sensitive',
      context: evalContext,
    });
    return Boolean(res?.allowed);
  }
}
