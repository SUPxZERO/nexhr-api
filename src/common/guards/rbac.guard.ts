import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  PERMISSIONS,
  SENSITIVE_SALARY_PERMISSION_TARGETS,
} from '../constants/permissions.catalog';
import {
  ALLOW_AUTHENTICATED_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
  type RequiredScopeTier,
  type RequiredSensitivityTier,
} from '../decorators';
import { AuthIamService } from '../../modules/auth-iam/services/auth-iam.service';
import { DynamicRbacEngineService } from '../../modules/auth-iam/services/sub-modules/dynamic-rbac-engine.service';

export interface RbacContext {
  effectiveScope: RequiredScopeTier;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
  hasSensitiveSalaryGrant?: boolean;
  hasPiiUnmask?: boolean;
  grantedClassifications?: RequiredSensitivityTier[];
}

interface RbacRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: RbacContext;
}

const SENSITIVE_SALARY_TARGET_SET: ReadonlySet<string> = new Set(
  SENSITIVE_SALARY_PERMISSION_TARGETS,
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

    const decision = await this.dynamicRbac.evaluatePermission({
      tenantId,
      userId,
      permissionTarget: requirement!.target,
      requestedScope: requirement!.scope ?? 'TENANT',
      fieldSensitivity: requirement!.sensitivity,
      context: evalContext,
    });

    if (!decision.allowed || !decision.effectiveScope) {
      throw new ForbiddenException(
        `Access denied (${decision.decisionCode}) for ${requirement!.target}.`,
      );
    }

    const { hasSensitiveSalaryGrant, hasPiiUnmask, grantedClassifications } =
      await this.resolveSensitiveCapabilities({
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
      grantedClassifications,
    };

    return true;
  }

  /**
   * Resolves Sensitive field-classification flags strictly from Dynamic RBAC
   * grants (never hardcoded role keys).
   *
   * Uses `getEffectivePermissions()` as a zero-audit pre-filter so normal
   * EMPLOYEE/BRANCH_MANAGER requests without explicit non-wildcard Sensitive
   * grants do not generate false-positive WORM permission-denial logs, then
   * confirms scope sufficiency & ABAC conditions via `evaluatePermission()`.
   */
  private async resolveSensitiveCapabilities(params: {
    tenantId: string;
    userId: string;
    requirement: PermissionRequirement;
    effectiveScope: RequiredScopeTier;
    evalContext: {
      actorEmployeeId: string | null;
      branchId: string | null;
      departmentId: string | null;
    };
  }): Promise<{
    hasSensitiveSalaryGrant: boolean;
    hasPiiUnmask: boolean;
    grantedClassifications: RequiredSensitivityTier[];
  }> {
    const primaryPassedSensitive = params.requirement.sensitivity === 'Sensitive';

    let hasSensitiveSalaryGrant =
      primaryPassedSensitive &&
      SENSITIVE_SALARY_TARGET_SET.has(params.requirement.target);
    let hasPiiUnmask =
      primaryPassedSensitive &&
      params.requirement.target === PERMISSIONS.RECRUITMENT_PII_UNMASK;

    if (
      (!hasSensitiveSalaryGrant || !hasPiiUnmask) &&
      typeof this.dynamicRbac.getEffectivePermissions === 'function'
    ) {
      const effective = await this.dynamicRbac.getEffectivePermissions(
        params.tenantId,
        params.userId,
      );
      const explicitNonWildcardPerms = new Set(
        (effective?.permissions ?? []).filter((perm) => !perm.includes('*')),
      );

      const candidateSalaryTargets = !hasSensitiveSalaryGrant
        ? SENSITIVE_SALARY_PERMISSION_TARGETS.filter((target) =>
            explicitNonWildcardPerms.has(target),
          )
        : [];
      const checkPiiUnmask =
        !hasPiiUnmask &&
        explicitNonWildcardPerms.has(PERMISSIONS.RECRUITMENT_PII_UNMASK);

      const [salaryAllowed, piiAllowed] = await Promise.all([
        candidateSalaryTargets.length > 0
          ? this.evaluateAnySensitiveTarget(
              candidateSalaryTargets,
              params.tenantId,
              params.userId,
              params.effectiveScope,
              params.evalContext,
            )
          : Promise.resolve(hasSensitiveSalaryGrant),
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

      hasSensitiveSalaryGrant = salaryAllowed;
      hasPiiUnmask = piiAllowed;
    }

    const grantedClassifications: RequiredSensitivityTier[] = ['Basic'];
    const targetDomainSensitive =
      primaryPassedSensitive ||
      (params.requirement.target.startsWith('core-hr:') &&
        hasSensitiveSalaryGrant) ||
      (params.requirement.target.startsWith('recruitment:') && hasPiiUnmask);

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
      grantedClassifications,
    };
  }

  private async evaluateAnySensitiveTarget(
    targets: readonly string[],
    tenantId: string,
    userId: string,
    requestedScope: RequiredScopeTier,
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
    requestedScope: RequiredScopeTier,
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
