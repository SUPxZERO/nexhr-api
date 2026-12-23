import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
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

const ROLE_VER_CACHE_TTL_SECONDS = 300;

@Injectable()
export class DynamicRbacEngineService implements OnModuleDestroy {
  private redis: Redis | null = null;
  private redisAttempted = false;

  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
      this.redis = null;
    }
  }

  private getRedis(): Redis | null {
    if (this.redisAttempted) {
      return this.redis;
    }
    this.redisAttempted = true;
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl || process.env.NODE_ENV === 'test') {
      return null;
    }
    try {
      const client = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      client.on('error', () => {
        // Fallback cleanly to DB on Redis errors
      });
      this.redis = client;
      return client;
    } catch {
      return null;
    }
  }

  private async getCachedRoleVersion(tenantId: string): Promise<number> {
    const client = this.getRedis();
    const key = `rbac:role_ver:${tenantId}`;
    if (client) {
      try {
        const cached = await client.get(key);
        if (cached !== null) {
          const parsed = Number.parseInt(cached, 10);
          if (Number.isFinite(parsed) && parsed > 0) {
            return parsed;
          }
        }
      } catch {
        // Clean DB fallback
      }
    }

    const dbVersion = await this.authRbacRepo.getTenantRoleVersion(tenantId);
    if (client) {
      await client
        .set(key, String(dbVersion), 'EX', ROLE_VER_CACHE_TTL_SECONDS)
        .catch(() => {});
    }
    return dbVersion;
  }

  private async getCachedRolesAndGrants(
    tenantId: string,
    userId: string,
    roleVersion: number,
  ): Promise<{
    activeRoles: ActiveUserRoleRecord[];
    grants: RoleGrantRecord[];
  }> {
    const client = this.getRedis();
    const cacheKey = `rbac:grants:${tenantId}:v${roleVersion}:${userId}`;
    if (client) {
      try {
        const raw = await client.get(cacheKey);
        if (raw) {
          const parsed = JSON.parse(raw) as {
            activeRoles: ActiveUserRoleRecord[];
            grants: RoleGrantRecord[];
          };
          if (
            Array.isArray(parsed.activeRoles) &&
            Array.isArray(parsed.grants)
          ) {
            return parsed;
          }
        }
      } catch {
        // Clean DB fallback
      }
    }

    const activeRoles = await this.authRbacRepo.findActiveUserRoles(
      tenantId,
      userId,
    );
    const roleIds = activeRoles.map((r) => r.roleId);
    const grants = await this.authRbacRepo.findRoleGrants(tenantId, roleIds);

    if (client) {
      await client
        .set(
          cacheKey,
          JSON.stringify({ activeRoles, grants }),
          'EX',
          ROLE_VER_CACHE_TTL_SECONDS,
        )
        .catch(() => {});
    }

    return { activeRoles, grants };
  }

  async evaluatePermission(
    request: PermissionEvaluationRequest,
  ): Promise<PermissionEvaluationExplanation> {
    const roleVersion = await this.getCachedRoleVersion(request.tenantId);
    const { activeRoles, grants } = await this.getCachedRolesAndGrants(
      request.tenantId,
      request.userId,
      roleVersion,
    );

    const matchedGrants = grants.filter((grant) =>
      this.matchesPermissionPattern(
        grant.permissionTarget,
        request.permissionTarget,
      ),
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
    const nextVersion =
      await this.authRbacRepo.incrementTenantRoleVersion(tenantId);
    const client = this.getRedis();
    if (client) {
      await client
        .set(
          `rbac:role_ver:${tenantId}`,
          String(nextVersion),
          'EX',
          ROLE_VER_CACHE_TTL_SECONDS,
        )
        .catch(() => {});
    }
    return nextVersion;
  }

  private matchesPermissionPattern(pattern: string, target: string): boolean {
    if (
      pattern === '*' ||
      pattern === '*:*' ||
      pattern === '*:*:*' ||
      pattern === target
    ) {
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
