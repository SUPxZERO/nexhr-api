import { Inject, Injectable } from '@nestjs/common';
import {
  AUTH_RBAC_REPOSITORY,
  type FieldSensitivityTier,
  type IAuthRbacRepository,
  type RoleGrantRecord,
  type ScopeTierType,
} from '../../data-access/interfaces/auth-rbac.repository.interface';

export interface PermissionEvaluationRequest {
  tenantId: string;
  userId: string;
  permissionTarget: string;
  requestedScope: ScopeTierType;
  fieldSensitivity?: FieldSensitivityTier;
}

export interface PermissionEvaluationExplanation {
  allowed: boolean;
  effectiveScope: ScopeTierType | null;
  roleVersion: number;
  decisionCode:
    | 'ALLOWED'
    | 'DENIED_EXPLICIT_RULE'
    | 'DENIED_SENSITIVE_WILDCARD'
    | 'DENIED_SCOPE_INSUFFICIENT'
    | 'DENIED_NO_MATCHING_GRANT';
  matchedAllowGrantIds: string[];
  matchedDenyGrantIds: string[];
  evaluatedRoles: string[];
}

const SCOPE_ORDER: Record<ScopeTierType, number> = {
  SELF: 1,
  GROUP: 2,
  BRANCH: 3,
  TENANT: 4,
};

@Injectable()
export class DynamicRbacEngineService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
  ) {}

  async evaluatePermission(
    request: PermissionEvaluationRequest,
  ): Promise<PermissionEvaluationExplanation> {
    const [activeRoles, roleVersion] = await Promise.all([
      this.authRbacRepo.findActiveUserRoles(request.tenantId, request.userId),
      this.authRbacRepo.getTenantRoleVersion(request.tenantId),
    ]);

    const roleIds = activeRoles.map((r) => r.roleId);
    const grants = await this.authRbacRepo.findRoleGrants(
      request.tenantId,
      roleIds,
    );

    const matchedGrants = grants.filter((grant) =>
      this.matchesPermissionPattern(grant.permissionTarget, request.permissionTarget),
    );
    const allowGrants = matchedGrants.filter((g) => g.effect === 'ALLOW');
    const denyGrants = matchedGrants.filter((g) => g.effect === 'DENY');
    const evaluatedRoles = activeRoles.map((r) => r.roleName);

    // Explicit !DENY always takes precedence (8-step AuthRbac Rule Engine)
    if (denyGrants.length > 0) {
      await this.authRbacRepo.savePermissionDenial({
        tenantId: request.tenantId,
        userId: request.userId,
        permissionTarget: request.permissionTarget,
        scopeTier: request.requestedScope,
        reason: 'DENIED_EXPLICIT_RULE',
        matchedGrantIds: denyGrants.map((g) => g.grantId),
        occurredAt: new Date(),
      });

      return {
        allowed: false,
        effectiveScope: null,
        roleVersion,
        decisionCode: 'DENIED_EXPLICIT_RULE',
        matchedAllowGrantIds: allowGrants.map((g) => g.grantId),
        matchedDenyGrantIds: denyGrants.map((g) => g.grantId),
        evaluatedRoles,
      };
    }

    if (allowGrants.length === 0) {
      return {
        allowed: false,
        effectiveScope: null,
        roleVersion,
        decisionCode: 'DENIED_NO_MATCHING_GRANT',
        matchedAllowGrantIds: [],
        matchedDenyGrantIds: [],
        evaluatedRoles,
      };
    }

    // Wildcards (*) MUST never grant access to Sensitive fields (ADM-15)
    if (request.fieldSensitivity === 'Sensitive') {
      const hasExactNonWildcardGrant = allowGrants.some(
        (g) => !g.permissionTarget.includes('*'),
      );
      if (!hasExactNonWildcardGrant) {
        return {
          allowed: false,
          effectiveScope: null,
          roleVersion,
          decisionCode: 'DENIED_SENSITIVE_WILDCARD',
          matchedAllowGrantIds: allowGrants.map((g) => g.grantId),
          matchedDenyGrantIds: [],
          evaluatedRoles,
        };
      }
    }

    const bestScope = this.pickHighestScope(allowGrants);
    if (SCOPE_ORDER[bestScope] < SCOPE_ORDER[request.requestedScope]) {
      return {
        allowed: false,
        effectiveScope: bestScope,
        roleVersion,
        decisionCode: 'DENIED_SCOPE_INSUFFICIENT',
        matchedAllowGrantIds: allowGrants.map((g) => g.grantId),
        matchedDenyGrantIds: [],
        evaluatedRoles,
      };
    }

    return {
      allowed: true,
      effectiveScope: bestScope,
      roleVersion,
      decisionCode: 'ALLOWED',
      matchedAllowGrantIds: allowGrants.map((g) => g.grantId),
      matchedDenyGrantIds: [],
      evaluatedRoles,
    };
  }

  async bumpTenantRoleVersion(tenantId: string): Promise<number> {
    return this.authRbacRepo.incrementTenantRoleVersion(tenantId);
  }

  private matchesPermissionPattern(pattern: string, target: string): boolean {
    if (pattern === '*' || pattern === target) {
      return true;
    }

    if (pattern.endsWith(':*')) {
      const prefix = pattern.slice(0, -1);
      return target.startsWith(prefix);
    }

    return false;
  }

  private pickHighestScope(grants: RoleGrantRecord[]): ScopeTierType {
    let highest: ScopeTierType = 'SELF';
    for (const grant of grants) {
      if (SCOPE_ORDER[grant.scopeTier] > SCOPE_ORDER[highest]) {
        highest = grant.scopeTier;
      }
    }
    return highest;
  }
}
