import { ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  SENSITIVE_COMPENSATION_PAYROLL_TARGETS,
  SENSITIVE_IDENTITY_BANKING_TARGETS,
} from '../../../../common/constants/permissions.catalog';
import { mergeScopeBindings } from '../../../../common/utils/org-scope-resolver';
import { inspectPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import {
  FEATURE_REGISTRY,
  MODULE_METADATA_BY_KEY,
} from '../../../../core/registry';
import type {
  IAuthRbacRepository,
  RoleGrantInput,
  RoleGrantRecord,
  RoleRecord,
  ScopeTierType,
  UserRoleScopeBindings,
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import {
  SCOPE_ORDER,
  matchesPermissionPattern,
  validateConditionsJson,
} from './dynamic-rbac-engine.service';
import type { RbacSafetyGuardService } from './rbac-safety-guard.service';

const SELF_PAYSLIP_TARGETS: ReadonlySet<string> = new Set([
  'payroll:payslips:read',
  'payroll:payslips:pdf',
  'payroll:payslips:explain',
]);

export interface RoleStudioView extends RoleRecord {
  grants: RoleGrantRecord[];
}

export interface CloneRoleInput {
  roleName: string;
  displayNameKh?: string | null;
  descriptionEn?: string | null;
  descriptionKh?: string | null;
  landingRoute?: string | null;
}

export interface AssignedRoleSummaryView {
  userRoleId: string;
  roleId: string;
  roleName: string;
  displayNameKh: string | null;
  isSystemDefault: boolean;
  scopeBindingsJson: UserRoleScopeBindings | null;
  assignedAt: string;
}

export interface TenantUserWithRolesView {
  membershipId: string;
  userId: string;
  email: string;
  status: string;
  mfaEnabled: boolean;
  employeeId: string | null;
  employeeCode: string | null;
  fullNameEn: string | null;
  fullNameKh: string | null;
  branchId: string | null;
  branchName: string | null;
  departmentId: string | null;
  deptName: string | null;
  roles: AssignedRoleSummaryView[];
}

export interface PaginatedTenantUsersView {
  items: TenantUserWithRolesView[];
  total: number;
  page: number;
  limit: number;
}

export interface AssignUserRolesResult {
  userId: string;
  tenantId: string;
  rbacVersion: number;
  roles: AssignedRoleSummaryView[];
}

export interface SimulateAccessInput {
  roleId?: string;
  userId?: string;
  draftGrants?: RoleGrantInput[];
  draftScopeBindings?: UserRoleScopeBindings | null;
}

export interface SimulateAccessResult {
  effectivePermissions: string[];
  scopeByTarget: Record<string, ScopeTierType>;
  piiTiers: {
    identityBanking: boolean;
    compensationPayroll: boolean;
  };
  visibleRoutes: string[];
  scopeBindings: UserRoleScopeBindings | null;
  summary: {
    totalActions: number;
    grantedActions: number;
    sensitiveGrantedActions: number;
    deniedActions: number;
  };
}

export function toGrantInputs(
  grants: readonly RoleGrantRecord[],
): RoleGrantInput[] {
  return grants.map((g) => ({
    effect: g.effect,
    permissionTarget: g.permissionTarget,
    scopeTier: g.scopeTier,
    conditionsJson: g.conditionsJson ?? null,
  }));
}

function pickBestScope(scopes: ScopeTierType[]): ScopeTierType | null {
  let highest: ScopeTierType | null = null;
  for (const scope of scopes) {
    if (!Object.prototype.hasOwnProperty.call(SCOPE_ORDER, scope)) {
      continue;
    }
    if (
      highest === null ||
      SCOPE_ORDER[scope] > SCOPE_ORDER[highest] ||
      (SCOPE_ORDER[scope] === SCOPE_ORDER[highest] &&
        highest === 'GROUP' &&
        scope === 'DEPARTMENT')
    ) {
      highest = scope;
    }
  }
  return highest;
}

export function assertDraftGrantConditionsSafe(
  draftGrants: readonly RoleGrantInput[],
): void {
  for (const grant of draftGrants) {
    if (grant.conditionsJson !== undefined && grant.conditionsJson !== null) {
      const pollution = inspectPrototypePollution(grant.conditionsJson);
      if (!pollution.safe) {
        throw new ForbiddenException(
          `Unsafe draftGrants conditionsJson (${pollution.reason ?? 'PROTOTYPE_POLLUTION'}).`,
        );
      }
      validateConditionsJson(grant.conditionsJson);
    }
  }
}

export async function runRbacAccessSimulation(params: {
  tenantId: string;
  input: SimulateAccessInput;
  authRbacRepo: IAuthRbacRepository;
  rbacSafetyGuard: RbacSafetyGuardService;
}): Promise<SimulateAccessResult> {
  const { tenantId, input, authRbacRepo, rbacSafetyGuard } = params;
  if (Array.isArray(input.draftGrants)) {
    assertDraftGrantConditionsSafe(input.draftGrants);
  }

  let simulatedGrants: RoleGrantInput[] = [];
  let scopeBindings: UserRoleScopeBindings | null = null;

  if (input.userId) {
    const userRoles = await authRbacRepo.findActiveUserRoles(
      tenantId,
      input.userId,
    );
    scopeBindings = mergeScopeBindings(
      userRoles.map((r) => r.scopeBindingsJson ?? null),
    );
    const otherRoleIds = userRoles
      .filter((r) => !input.roleId || r.roleId !== input.roleId)
      .map((r) => r.roleId);
    simulatedGrants = toGrantInputs(
      await authRbacRepo.findRoleGrants(tenantId, otherRoleIds),
    );
    if (Array.isArray(input.draftGrants)) {
      simulatedGrants.push(...input.draftGrants);
    } else if (input.roleId) {
      simulatedGrants.push(
        ...toGrantInputs(
          await authRbacRepo.findRoleGrants(tenantId, [input.roleId]),
        ),
      );
    }
  } else if (input.roleId) {
    const role = authRbacRepo.findRoleById
      ? await authRbacRepo.findRoleById(tenantId, input.roleId)
      : ((await authRbacRepo.listRoles(tenantId)).find(
          (r) => r.roleId === input.roleId,
        ) ?? null);
    if (!role || role.tenantId !== tenantId) {
      throw new NotFoundException('Role not found in active tenant.');
    }
    simulatedGrants = Array.isArray(input.draftGrants)
      ? [...input.draftGrants]
      : toGrantInputs(
          Array.isArray(role.grants)
            ? role.grants
            : await authRbacRepo.findRoleGrants(tenantId, [role.roleId]),
        );
  } else if (Array.isArray(input.draftGrants)) {
    simulatedGrants = [...input.draftGrants];
  }

  if (input.draftScopeBindings !== undefined) {
    scopeBindings = rbacSafetyGuard.validateScopeBindingsShape(
      input.draftScopeBindings,
    );
  }

  return computeSimulatedAccess(simulatedGrants, scopeBindings);
}

/**
 * Pure zero-mutation evaluation of effective permissions, 3-Pack PII tiers,
 * scopes, and visible navigation routes against `FEATURE_REGISTRY`.
 */
export function computeSimulatedAccess(
  simulatedGrants: readonly RoleGrantInput[],
  scopeBindings: UserRoleScopeBindings | null,
): SimulateAccessResult {
  const allows = simulatedGrants.filter((g) => g.effect === 'ALLOW');
  const denies = simulatedGrants.filter((g) => g.effect === 'DENY');

  const effectivePermSet = new Set<string>();
  const scopeByTarget: Record<string, ScopeTierType> = {};
  const visibleRouteSet = new Set<string>();
  let grantedActions = 0;
  let sensitiveGrantedActions = 0;
  let deniedActions = 0;

  for (const node of FEATURE_REGISTRY) {
    const blockedByDeny = denies.some((d) =>
      matchesPermissionPattern(d.permissionTarget, node.permissionTarget),
    );
    if (blockedByDeny) {
      deniedActions += 1;
      continue;
    }

    const matchedAllows = allows.filter((a) => {
      if (!matchesPermissionPattern(a.permissionTarget, node.permissionTarget)) {
        return false;
      }
      // ADM-15: wildcards NEVER satisfy Sensitive actions
      if (node.sensitivity === 'Sensitive' && a.permissionTarget.includes('*')) {
        return false;
      }
      return true;
    });

    if (matchedAllows.length === 0) {
      continue;
    }

    const bestScope = pickBestScope(matchedAllows.map((a) => a.scopeTier));
    if (!bestScope) {
      continue;
    }

    grantedActions += 1;
    if (node.sensitivity === 'Sensitive') {
      sensitiveGrantedActions += 1;
    }
    effectivePermSet.add(node.permissionTarget);

    const prevScope = scopeByTarget[node.permissionTarget];
    scopeByTarget[node.permissionTarget] =
      prevScope && SCOPE_ORDER[prevScope] >= SCOPE_ORDER[bestScope]
        ? prevScope
        : bestScope;

    const routePath =
      node.ui?.routePath ?? MODULE_METADATA_BY_KEY.get(node.module)?.routePath;
    if (routePath && node.ui?.navVisibleWhenGranted !== false) {
      visibleRouteSet.add(routePath);
    }
  }

  const explicitNonWildcardAllows = new Set<string>();
  for (const allow of allows) {
    const target = allow.permissionTarget.trim();
    if (!target) continue;
    const blockedByDeny = denies.some((d) =>
      matchesPermissionPattern(d.permissionTarget, target),
    );
    if (blockedByDeny) continue;
    if (!target.includes('*')) {
      explicitNonWildcardAllows.add(target);
      effectivePermSet.add(target);
      const prev = scopeByTarget[target];
      scopeByTarget[target] =
        prev && SCOPE_ORDER[prev] >= SCOPE_ORDER[allow.scopeTier]
          ? prev
          : allow.scopeTier;
    }
  }

  const identityBanking = SENSITIVE_IDENTITY_BANKING_TARGETS.some((t) =>
    explicitNonWildcardAllows.has(t),
  );
  const compensationPayroll = SENSITIVE_COMPENSATION_PAYROLL_TARGETS.some(
    (t) => {
      if (!explicitNonWildcardAllows.has(t)) {
        return false;
      }
      if (!SELF_PAYSLIP_TARGETS.has(t)) {
        return true;
      }
      const scope = scopeByTarget[t];
      return Boolean(scope && SCOPE_ORDER[scope] > SCOPE_ORDER.SELF);
    },
  );

  return {
    effectivePermissions: Array.from(effectivePermSet).sort(),
    scopeByTarget,
    piiTiers: {
      identityBanking,
      compensationPayroll,
    },
    visibleRoutes: Array.from(visibleRouteSet).sort(),
    scopeBindings,
    summary: {
      totalActions: FEATURE_REGISTRY.length,
      grantedActions,
      sensitiveGrantedActions,
      deniedActions,
    },
  };
}
