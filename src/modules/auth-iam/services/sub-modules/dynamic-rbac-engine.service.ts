import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import Redis from 'ioredis';
import {
  ROLE_DEFAULT_GRANTS,
  SENSITIVE_COMPENSATION_PAYROLL_TARGETS,
  SENSITIVE_IDENTITY_BANKING_TARGETS,
} from '../../../../common/constants/permissions.catalog';
import { mergeScopeBindings } from '../../../../common/utils/org-scope-resolver';
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  inspectPrototypePollution,
} from '../../../../common/utils/prototype-pollution.util';
import type {
  ExplainBuilder,
  FactNormalizer,
  FilterStrategy,
  FrozenRuleContext,
  RankStrategy,
  RuleEvaluator,
} from '../../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../../core/rule-engine/rule-pipeline.runner';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
  type BreakGlassLeaseRecord,
  type FieldSensitivityTier,
  type IAuthRbacRepository,
  type RoleGrantInput,
  type RoleGrantRecord,
  type ScopeTierType,
  type UserRoleScopeBindings,
} from '../../data-access/interfaces/auth-rbac.repository.interface';

export const RBAC_UPDATED_EVENT = 'rbac.updated';

export interface RbacUpdatedEventPayload {
  tenantId: string;
  rbacVersion: number;
  updatedAt: string;
}

export interface EffectiveAccessSnapshot {
  roleKeys: string[];
  permissions: string[];
  scopeByTarget: Record<string, ScopeTierType>;
  scopeBindings: UserRoleScopeBindings | null;
  piiTiers: {
    identityBanking: boolean;
    compensationPayroll: boolean;
  };
  rbacVersion: number;
}

export interface PermissionEvaluationRequest {
  tenantId: string;
  userId: string;
  permissionTarget: string;
  requestedScope: ScopeTierType;
  fieldSensitivity?: FieldSensitivityTier;
  context?: Record<string, unknown>;
}

export interface PermissionEvaluationExplanation {
  allowed: boolean;
  effectiveScope: ScopeTierType | null;
  roleVersion: number;
  decisionCode:
    | 'ALLOWED'
    | 'ALLOWED_BREAK_GLASS'
    | 'DENIED_EXPLICIT_RULE'
    | 'DENIED_SENSITIVE_WILDCARD'
    | 'DENIED_SCOPE_INSUFFICIENT'
    | 'DENIED_CONDITION_FAILED'
    | 'DENIED_NO_MATCHING_GRANT';
  matchedAllowGrantIds: string[];
  matchedDenyGrantIds: string[];
  evaluatedRoles: string[];
  matchedBreakGlassLeaseIds?: string[];
  traceId?: string;
}

interface RbacPipelineFacts {
  request: PermissionEvaluationRequest;
  roleVersion: number;
  activeRoles: ActiveUserRoleRecord[];
  grants: RoleGrantRecord[];
  breakGlassLeases: BreakGlassLeaseRecord[];
}

interface RbacRuleCandidate {
  kind: 'GRANT' | 'BREAK_GLASS';
  id: string;
  effect: 'ALLOW' | 'DENY';
  permissionTarget: string;
  scopeTier: ScopeTierType;
  conditionsJson: Record<string, unknown> | null;
  conditionPassed: boolean;
}

interface RbacRankedDecision {
  allowed: boolean;
  effectiveScope: ScopeTierType | null;
  decisionCode: PermissionEvaluationExplanation['decisionCode'];
  matchedAllowGrantIds: string[];
  matchedDenyGrantIds: string[];
  matchedBreakGlassLeaseIds: string[];
}

export const SCOPE_ORDER: Readonly<Record<ScopeTierType, number>> = {
  SELF: 1,
  TEAM: 2,
  DEPARTMENT: 3,
  GROUP: 3,
  BRANCH: 4,
  TENANT: 5,
};

export const ALLOWED_CONDITION_KEYS: ReadonlySet<string> = new Set([
  'actorId',
  'creatorId',
  'ownerId',
  'branchId',
  'departmentId',
  'status',
  'periodStatus',
  'days',
  'amount',
  'hourUtc',
  'dayOfWeekUtc',
]);

export const ALLOWED_CONDITION_OPERATORS: ReadonlySet<string> = new Set([
  'eq',
  'neq',
  'in',
  'notIn',
  'gte',
  'lte',
]);

const SELF_PAYSLIP_TARGETS: ReadonlySet<string> = new Set([
  'payroll:payslips:read',
  'payroll:payslips:pdf',
  'payroll:payslips:explain',
]);

function isFinitePrimitive(val: unknown): boolean {
  if (typeof val === 'string' || typeof val === 'boolean') {
    return true;
  }
  return typeof val === 'number' && Number.isFinite(val);
}

/**
 * Strictly validates ABAC `conditionsJson` against the canonical allowlist of
 * safe attribute keys and comparison operators. Throws HTTP 400
 * `INVALID_CONDITION_RULE` if any unknown key, unknown operator, or malformed
 * operand is supplied.
 */
export function validateConditionsJson(conditions: unknown): void {
  if (conditions === undefined || conditions === null) {
    return;
  }
  if (typeof conditions !== 'object' || Array.isArray(conditions)) {
    throw new BadRequestException(
      'INVALID_CONDITION_RULE: conditionsJson must be a plain object.',
    );
  }

  for (const [key, expected] of Object.entries(
    conditions as Record<string, unknown>,
  )) {
    if (!ALLOWED_CONDITION_KEYS.has(key)) {
      throw new BadRequestException(
        `INVALID_CONDITION_RULE: condition key '${key}' is not in the allowlist.`,
      );
    }

    if (isFinitePrimitive(expected)) {
      continue;
    }

    if (Array.isArray(expected)) {
      if (
        expected.length === 0 ||
        expected.length > 50 ||
        !expected.every((item) => isFinitePrimitive(item))
      ) {
        throw new BadRequestException(
          `INVALID_CONDITION_RULE: array condition for '${key}' must contain 1-50 finite primitives.`,
        );
      }
      continue;
    }

    if (expected !== null && typeof expected === 'object') {
      const ops = expected as Record<string, unknown>;
      const opKeys = Object.keys(ops);
      if (opKeys.length === 0) {
        throw new BadRequestException(
          `INVALID_CONDITION_RULE: operator object for '${key}' must not be empty.`,
        );
      }
      for (const op of opKeys) {
        if (!ALLOWED_CONDITION_OPERATORS.has(op)) {
          throw new BadRequestException(
            `INVALID_CONDITION_RULE: operator '${op}' on '${key}' is not supported.`,
          );
        }
        const operand = ops[op];
        if (op === 'eq' || op === 'neq') {
          if (!isFinitePrimitive(operand)) {
            throw new BadRequestException(
              `INVALID_CONDITION_RULE: operator '${op}' on '${key}' requires a finite primitive.`,
            );
          }
        } else if (op === 'in' || op === 'notIn') {
          if (
            !Array.isArray(operand) ||
            operand.length === 0 ||
            operand.length > 50 ||
            !operand.every((item) => isFinitePrimitive(item))
          ) {
            throw new BadRequestException(
              `INVALID_CONDITION_RULE: operator '${op}' on '${key}' requires 1-50 finite primitives.`,
            );
          }
        } else if (op === 'gte' || op === 'lte') {
          if (typeof operand !== 'number' || !Number.isFinite(operand)) {
            throw new BadRequestException(
              `INVALID_CONDITION_RULE: operator '${op}' on '${key}' requires a finite number.`,
            );
          }
        }
      }
      continue;
    }

    throw new BadRequestException(
      `INVALID_CONDITION_RULE: unsupported condition value for '${key}'.`,
    );
  }
}

function isValidScopeTier(scope: unknown): scope is ScopeTierType {
  return (
    typeof scope === 'string' &&
    Object.prototype.hasOwnProperty.call(SCOPE_ORDER, scope)
  );
}

/**
 * Canonical Sensitive permission targets requiring explicit non-wildcard grants (ADM-15).
 */
const SENSITIVE_PERMISSION_TARGETS: ReadonlySet<string> = new Set(
  ROLE_DEFAULT_GRANTS.OWNER.filter(
    (g) => g.effect === 'ALLOW' && !g.permissionTarget.includes('*'),
  ).map((g) => g.permissionTarget),
);

const ROLE_VER_CACHE_TTL_SECONDS = 300;

export function roleVerRedisKey(tenantId: string): string {
  return `rbac:tenant:${tenantId}:role_ver`;
}

export function matchesPermissionPattern(
  pattern: string,
  target: string,
): boolean {
  const normalizedPattern = pattern.trim();
  const normalizedTarget = target.trim();
  if (!normalizedPattern || !normalizedTarget) {
    return false;
  }

  if (
    normalizedPattern === '*' ||
    normalizedPattern === '*:*' ||
    normalizedPattern === '*:*:*' ||
    normalizedPattern === normalizedTarget
  ) {
    return true;
  }

  if (normalizedPattern.endsWith(':*')) {
    const prefix = normalizedPattern.slice(0, -1);
    return normalizedTarget.startsWith(prefix);
  }

  return false;
}

function isGlobalWildcardTarget(target: string): boolean {
  const normalized = target.trim();
  if (!normalized) {
    return false;
  }
  return normalized.split(':').every((segment) => segment === '*');
}

function hasNonEmptyConditions(
  conditions: Record<string, unknown> | null | undefined,
): boolean {
  return Boolean(conditions && Object.keys(conditions).length > 0);
}

function stableStringifyRecord(
  value: Record<string, unknown> | null | undefined,
): string {
  if (!value || Object.keys(value).length === 0) {
    return '{}';
  }
  const sortValue = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      return v.map(sortValue);
    }
    if (v !== null && typeof v === 'object') {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) {
        sorted[k] = sortValue((v as Record<string, unknown>)[k]);
      }
      return sorted;
    }
    return v;
  };
  return JSON.stringify(sortValue(value));
}

function pickHighestScope(scopes: ScopeTierType[]): ScopeTierType | null {
  let highest: ScopeTierType | null = null;
  for (const scope of scopes) {
    if (!isValidScopeTier(scope)) {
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

/**
 * Step 5 ABAC `conditionsJson` evaluator.
 * Supports:
 * - null / empty object => true (unconditional)
 * - `{ key: primitive }` => strict equality against context[key]
 * - `{ key: { eq, neq, in, notIn, gte, lte } }` => operator checks
 * Fails closed (returns false) if a declared condition key is missing or unsatisfied.
 */
export function evaluateConditionsJson(
  conditions: Record<string, unknown> | null,
  context: Record<string, unknown>,
): boolean {
  if (!conditions || Object.keys(conditions).length === 0) {
    return true;
  }

  const now = new Date();
  const effectiveContext: Record<string, unknown> = {
    hourUtc: now.getUTCHours(),
    dayOfWeekUtc: now.getUTCDay(),
    ...context,
  };

  for (const [key, expected] of Object.entries(conditions)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return false;
    }
    if (
      !Object.prototype.hasOwnProperty.call(effectiveContext, key) ||
      effectiveContext[key] === undefined
    ) {
      return false;
    }
    const actual = effectiveContext[key];

    if (
      expected !== null &&
      typeof expected === 'object' &&
      !Array.isArray(expected)
    ) {
      const ops = expected as Record<string, unknown>;
      const opKeys = Object.keys(ops);
      if (opKeys.length === 0) {
        return false;
      }
      const allowedOps = new Set(['eq', 'neq', 'in', 'notIn', 'gte', 'lte']);
      if (
        opKeys.some(
          (op) => FORBIDDEN_PROTOTYPE_KEYS.has(op) || !allowedOps.has(op),
        )
      ) {
        return false;
      }
      if (
        Object.prototype.hasOwnProperty.call(ops, 'eq') &&
        actual !== ops.eq
      ) {
        return false;
      }
      if (
        Object.prototype.hasOwnProperty.call(ops, 'neq') &&
        actual === ops.neq
      ) {
        return false;
      }
      if (Object.prototype.hasOwnProperty.call(ops, 'in')) {
        if (!Array.isArray(ops.in) || !ops.in.includes(actual)) return false;
      }
      if (Object.prototype.hasOwnProperty.call(ops, 'notIn')) {
        if (!Array.isArray(ops.notIn) || ops.notIn.includes(actual)) {
          return false;
        }
      }
      if (Object.prototype.hasOwnProperty.call(ops, 'gte')) {
        if (
          typeof actual !== 'number' ||
          typeof ops.gte !== 'number' ||
          !Number.isFinite(actual) ||
          !Number.isFinite(ops.gte) ||
          actual < ops.gte
        ) {
          return false;
        }
      }
      if (Object.prototype.hasOwnProperty.call(ops, 'lte')) {
        if (
          typeof actual !== 'number' ||
          typeof ops.lte !== 'number' ||
          !Number.isFinite(actual) ||
          !Number.isFinite(ops.lte) ||
          actual > ops.lte
        ) {
          return false;
        }
      }
      continue;
    }

    if (Array.isArray(expected)) {
      if (!expected.includes(actual)) return false;
      continue;
    }

    if (actual !== expected) {
      return false;
    }
  }

  return true;
}

@Injectable()
export class DynamicRbacEngineService implements OnModuleDestroy {
  private redis: Redis | null = null;
  private redisAttempted = false;
  private readonly pipeline: RulePipelineRunner<
    PermissionEvaluationRequest,
    RbacPipelineFacts,
    RbacRuleCandidate,
    RbacRankedDecision,
    PermissionEvaluationExplanation
  >;

  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
    @Optional()
    rulePipeline?: RulePipelineRunner,
    @Optional()
    private readonly eventEmitter?: EventEmitter2,
  ) {
    this.pipeline = (rulePipeline ??
      new RulePipelineRunner()) as RulePipelineRunner<
      PermissionEvaluationRequest,
      RbacPipelineFacts,
      RbacRuleCandidate,
      RbacRankedDecision,
      PermissionEvaluationExplanation
    >;
  }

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
    const key = roleVerRedisKey(tenantId);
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

  /**
   * PRM-13 Privilege-Escalation Prevention:
   * Non-`OWNER` callers cannot grant `*:*` or any permission/scope/condition broader
   * than their own effective permanent role grants, nor escalate past any caller `DENY`.
   */
  async assertCallerCanAssignGrants(
    tenantId: string,
    actorUserId: string,
    requestedGrants: RoleGrantInput[],
  ): Promise<void> {
    if (!tenantId?.trim() || !actorUserId?.trim()) {
      throw new ForbiddenException(
        'PRM-13 violation: valid tenant and actor context are required.',
      );
    }
    if (!Array.isArray(requestedGrants)) {
      throw new ForbiddenException(
        'PRM-13 violation: requestedGrants must be an array.',
      );
    }

    // Structural validation applies to ALL callers (including OWNER) before privilege checks
    for (const reqGrant of requestedGrants) {
      const target = reqGrant?.permissionTarget?.trim() ?? '';
      if (!target) {
        throw new ForbiddenException(
          'PRM-13 violation: permissionTarget must be non-empty.',
        );
      }
      if (reqGrant.effect !== 'ALLOW' && reqGrant.effect !== 'DENY') {
        throw new ForbiddenException(
          `PRM-13 violation: invalid grant effect '${String(reqGrant.effect)}'.`,
        );
      }
      if (!isValidScopeTier(reqGrant.scopeTier)) {
        throw new ForbiddenException(
          `PRM-13 violation: invalid scopeTier '${String(reqGrant.scopeTier)}'.`,
        );
      }
      if (
        reqGrant.conditionsJson !== undefined &&
        reqGrant.conditionsJson !== null
      ) {
        const pollutionCheck = inspectPrototypePollution(
          reqGrant.conditionsJson,
        );
        if (!pollutionCheck.safe) {
          throw new ForbiddenException(
            `PRM-13 violation: unsafe conditionsJson (${pollutionCheck.reason ?? 'PROTOTYPE_POLLUTION'}).`,
          );
        }
        validateConditionsJson(reqGrant.conditionsJson);
      }
    }

    const callerRoles = await this.authRbacRepo.findActiveUserRoles(
      tenantId,
      actorUserId,
    );
    const isCallerOwner = callerRoles.some(
      (r) =>
        r.isSystemDefault === true &&
        r.roleName.trim().toUpperCase() === 'OWNER',
    );
    if (isCallerOwner) {
      return;
    }

    const callerGrants = await this.authRbacRepo.findRoleGrants(
      tenantId,
      callerRoles.map((r) => r.roleId),
    );
    const callerAllows = callerGrants.filter((g) => g.effect === 'ALLOW');
    const callerDenies = callerGrants.filter((g) => g.effect === 'DENY');

    const rejectEscalation = async (
      reason: string,
      reqGrant: RoleGrantInput,
    ): Promise<never> => {
      await this.authRbacRepo.logSecurityEvent({
        tenantId,
        actorUserId,
        action: 'RBAC_PRIVILEGE_ESCALATION_BLOCKED',
        entityType: 'ROLE_GRANT',
        entityId: null,
        summaryEn: reason.slice(0, 500),
        details: {
          permissionTarget: reqGrant.permissionTarget.trim(),
          effect: reqGrant.effect,
          scopeTier: reqGrant.scopeTier,
          callerRoles: callerRoles.map((r) => r.roleName),
        },
      });
      throw new ForbiddenException(reason);
    };

    for (const reqGrant of requestedGrants) {
      const target = reqGrant.permissionTarget.trim();

      if (isGlobalWildcardTarget(target)) {
        await rejectEscalation(
          `PRM-13 violation: non-OWNER callers cannot grant global wildcard '${target}'.`,
          reqGrant,
        );
      }

      if (reqGrant.effect === 'ALLOW') {
        // 1. Caller must not be explicitly denied this target (or allow a wildcard spanning a caller DENY without carrying that DENY)
        for (const deny of callerDenies) {
          if (matchesPermissionPattern(deny.permissionTarget, target)) {
            await rejectEscalation(
              `PRM-13 violation: caller is explicitly denied '${target}' and cannot grant it.`,
              reqGrant,
            );
          }
          if (matchesPermissionPattern(target, deny.permissionTarget)) {
            const preservesDeny = requestedGrants.some(
              (candidate) =>
                candidate.effect === 'DENY' &&
                !hasNonEmptyConditions(candidate.conditionsJson) &&
                matchesPermissionPattern(
                  candidate.permissionTarget.trim(),
                  deny.permissionTarget,
                ),
            );
            if (!preservesDeny) {
              await rejectEscalation(
                `PRM-13 violation: wildcard '${target}' would escalate past caller DENY '${deny.permissionTarget}'.`,
                reqGrant,
              );
            }
          }
        }

        // 2. Caller must hold at least one covering ALLOW grant with >= scopeTier and compatible conditions/sensitivity
        const requiresExplicitSensitiveGrant =
          !target.includes('*') && SENSITIVE_PERMISSION_TARGETS.has(target);

        const covered = callerAllows.some((allow) => {
          if (!matchesPermissionPattern(allow.permissionTarget, target)) {
            return false;
          }
          if (
            requiresExplicitSensitiveGrant &&
            allow.permissionTarget.includes('*')
          ) {
            return false;
          }
          if (
            !isValidScopeTier(allow.scopeTier) ||
            SCOPE_ORDER[allow.scopeTier] < SCOPE_ORDER[reqGrant.scopeTier]
          ) {
            return false;
          }
          if (hasNonEmptyConditions(allow.conditionsJson)) {
            return (
              stableStringifyRecord(allow.conditionsJson) ===
              stableStringifyRecord(reqGrant.conditionsJson)
            );
          }
          return true;
        });

        if (!covered) {
          await rejectEscalation(
            `PRM-13 violation: caller cannot grant '${target}' at scope '${reqGrant.scopeTier}' beyond caller's own permissions.`,
            reqGrant,
          );
        }
      } else {
        // DENY grant: caller must at least hold coverage in that domain/target
        const hasDomainAuthority =
          callerAllows.some((allow) =>
            matchesPermissionPattern(allow.permissionTarget, target),
          ) ||
          callerDenies.some((deny) =>
            matchesPermissionPattern(deny.permissionTarget, target),
          );
        if (!hasDomainAuthority) {
          await rejectEscalation(
            `PRM-13 violation: caller lacks authority over '${target}'.`,
            reqGrant,
          );
        }
      }
    }
  }

  async recordRoleCreatedAudit(input: {
    tenantId: string;
    actorUserId: string;
    roleId: string;
    roleName: string;
    permissionStrings: string[];
  }): Promise<void> {
    await this.authRbacRepo.logSecurityEvent({
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      action: 'ROLE_CREATED',
      entityType: 'ROLE',
      entityId: input.roleId,
      summaryEn: `Created custom role ${input.roleName} with ${input.permissionStrings.length} permission(s).`,
      details: {
        roleId: input.roleId,
        roleName: input.roleName,
        permissionStrings: input.permissionStrings,
        permissionCount: input.permissionStrings.length,
      },
    });
  }

  async getEffectiveAccessSnapshot(
    tenantId: string,
    userId: string,
  ): Promise<EffectiveAccessSnapshot> {
    const rbacVersion = await this.getCachedRoleVersion(tenantId);
    const [{ activeRoles, grants }, activeLeases] = await Promise.all([
      this.getCachedRolesAndGrants(tenantId, userId, rbacVersion),
      this.getActiveBreakGlassLeases(tenantId, userId),
    ]);

    const roleKeys = Array.from(new Set(activeRoles.map((r) => r.roleName)));
    const scopeBindings = mergeScopeBindings(
      activeRoles.map((r) => r.scopeBindingsJson ?? null),
    );
    const denyPatterns = grants
      .filter((g) => g.effect === 'DENY')
      .map((g) => g.permissionTarget.trim())
      .filter(Boolean);
    const isExplicitlyDenied = (target: string): boolean =>
      denyPatterns.some((pattern) => matchesPermissionPattern(pattern, target));

    const allowed = new Set<string>();
    const scopesByTargetMap = new Map<string, ScopeTierType[]>();
    const recordScope = (target: string, scope: ScopeTierType): void => {
      const list = scopesByTargetMap.get(target);
      if (list) {
        list.push(scope);
      } else {
        scopesByTargetMap.set(target, [scope]);
      }
    };

    for (const grant of grants) {
      const target = grant.permissionTarget.trim();
      if (grant.effect === 'ALLOW' && target && !isExplicitlyDenied(target)) {
        allowed.add(target);
        recordScope(target, grant.scopeTier);
      }
    }

    // Include active non-wildcard break-glass scopes at TENANT scope
    for (const lease of activeLeases) {
      for (const scope of lease.grantedScopes) {
        const trimmed = scope.trim();
        if (trimmed && !trimmed.includes('*') && !isExplicitlyDenied(trimmed)) {
          allowed.add(trimmed);
          recordScope(trimmed, 'TENANT');
        }
      }
    }

    const scopeByTarget: Record<string, ScopeTierType> = {};
    for (const [target, scopes] of scopesByTargetMap.entries()) {
      const highest = pickHighestScope(scopes);
      if (highest) {
        scopeByTarget[target] = highest;
      }
    }

    const explicitNonWildcardAllowed = new Set(
      Array.from(allowed).filter((target) => !target.includes('*')),
    );
    const identityBanking = SENSITIVE_IDENTITY_BANKING_TARGETS.some((target) =>
      explicitNonWildcardAllowed.has(target),
    );
    const compensationPayroll = SENSITIVE_COMPENSATION_PAYROLL_TARGETS.some(
      (target) => {
        if (!explicitNonWildcardAllowed.has(target)) {
          return false;
        }
        if (!SELF_PAYSLIP_TARGETS.has(target)) {
          return true;
        }
        const highestScope = scopeByTarget[target];
        return Boolean(
          highestScope && SCOPE_ORDER[highestScope] > SCOPE_ORDER.SELF,
        );
      },
    );

    return {
      roleKeys,
      permissions: Array.from(allowed).sort(),
      scopeByTarget,
      scopeBindings,
      piiTiers: {
        identityBanking,
        compensationPayroll,
      },
      rbacVersion,
    };
  }

  async getEffectivePermissions(
    tenantId: string,
    userId: string,
  ): Promise<{ roleKeys: string[]; permissions: string[] }> {
    const snapshot = await this.getEffectiveAccessSnapshot(tenantId, userId);
    return {
      roleKeys: snapshot.roleKeys,
      permissions: snapshot.permissions,
    };
  }

  private async getActiveBreakGlassLeases(
    tenantId: string,
    userId: string,
  ): Promise<BreakGlassLeaseRecord[]> {
    const now = new Date();
    const raw = this.authRbacRepo.findActiveBreakGlassLeasesForUser
      ? await this.authRbacRepo.findActiveBreakGlassLeasesForUser(
          tenantId,
          userId,
          now,
        )
      : await this.authRbacRepo.listBreakGlassLeases(tenantId);

    const nowMs = now.getTime();
    return raw.filter(
      (lease) =>
        lease.tenantId === tenantId &&
        lease.status === 'APPROVED' &&
        lease.requesterUserId === userId &&
        lease.expiresAt instanceof Date &&
        lease.expiresAt.getTime() > nowMs,
    );
  }

  async evaluatePermission(
    request: PermissionEvaluationRequest,
  ): Promise<PermissionEvaluationExplanation> {
    if (
      !request?.tenantId?.trim() ||
      !request?.userId?.trim() ||
      !request?.permissionTarget?.trim() ||
      !isValidScopeTier(request.requestedScope)
    ) {
      return {
        allowed: false,
        effectiveScope: null,
        roleVersion: 0,
        decisionCode: 'DENIED_NO_MATCHING_GRANT',
        matchedAllowGrantIds: [],
        matchedDenyGrantIds: [],
        evaluatedRoles: [],
      };
    }
    const roleVersion = await this.getCachedRoleVersion(request.tenantId);
    const [{ activeRoles, grants }, breakGlassLeases] = await Promise.all([
      this.getCachedRolesAndGrants(
        request.tenantId,
        request.userId,
        roleVersion,
      ),
      this.getActiveBreakGlassLeases(request.tenantId, request.userId),
    ]);

    const frozenCtx: FrozenRuleContext = {
      snapshotId: `auth-rbac:v${roleVersion}`,
      tenantId: request.tenantId,
      moduleKey: 'AUTH_RBAC',
      frozenHash: `role_ver:${roleVersion}`,
      validFrom: new Date(0),
      validTo: null,
      rulesPayload: {
        roleVersion,
        requestedScope: request.requestedScope,
        fieldSensitivity: request.fieldSensitivity ?? 'Basic',
      },
    };

    const factNormalizer: FactNormalizer<
      PermissionEvaluationRequest,
      RbacPipelineFacts
    > = {
      normalize: (input) => ({
        request: input,
        roleVersion,
        activeRoles,
        grants,
        breakGlassLeases,
      }),
    };

    const ruleEvaluator: RuleEvaluator<RbacPipelineFacts, RbacRuleCandidate> = {
      evaluate: (facts) => {
        const candidates: RbacRuleCandidate[] = [];
        const evalContext: Record<string, unknown> = {
          tenantId: facts.request.tenantId,
          userId: facts.request.userId,
          scope: facts.request.requestedScope,
          sensitivity: facts.request.fieldSensitivity ?? 'Basic',
          ...(facts.request.context ?? {}),
        };

        for (const grant of facts.grants) {
          if (
            matchesPermissionPattern(
              grant.permissionTarget,
              facts.request.permissionTarget,
            )
          ) {
            candidates.push({
              kind: 'GRANT',
              id: grant.grantId,
              effect: grant.effect,
              permissionTarget: grant.permissionTarget,
              scopeTier: grant.scopeTier,
              conditionsJson: grant.conditionsJson,
              conditionPassed: evaluateConditionsJson(
                grant.conditionsJson,
                evalContext,
              ),
            });
          }
        }

        const nowMs = Date.now();
        for (const lease of facts.breakGlassLeases) {
          if (
            lease.tenantId !== facts.request.tenantId ||
            lease.requesterUserId !== facts.request.userId ||
            lease.status !== 'APPROVED' ||
            !(lease.expiresAt instanceof Date) ||
            !Number.isFinite(lease.expiresAt.getTime()) ||
            lease.expiresAt.getTime() <= nowMs
          ) {
            continue;
          }
          for (const scopePattern of lease.grantedScopes) {
            if (
              matchesPermissionPattern(
                scopePattern,
                facts.request.permissionTarget,
              )
            ) {
              candidates.push({
                kind: 'BREAK_GLASS',
                id: lease.leaseId,
                effect: 'ALLOW',
                permissionTarget: scopePattern,
                scopeTier: 'TENANT',
                conditionsJson: null,
                conditionPassed: true,
              });
            }
          }
        }

        return candidates;
      },
    };

    // Filter stage keeps all DENY candidates (deny always evaluates) and ALLOW candidates
    const filterStrategy: FilterStrategy<RbacRuleCandidate> = {
      filter: (items) => items,
    };

    // Rank stage implements the 8-step AuthRbac decision precedence
    const rankStrategy: RankStrategy<RbacRuleCandidate, RbacRankedDecision> = {
      rank: (items) => {
        const grantAllows = items.filter(
          (i) => i.kind === 'GRANT' && i.effect === 'ALLOW',
        );
        const grantDenies = items.filter(
          (i) => i.kind === 'GRANT' && i.effect === 'DENY' && i.conditionPassed,
        );
        const breakGlassAllows = items.filter(
          (i) => i.kind === 'BREAK_GLASS' && i.effect === 'ALLOW',
        );

        const matchedAllowGrantIds = grantAllows.map((i) => i.id);
        const matchedDenyGrantIds = grantDenies.map((i) => i.id);
        const matchedBreakGlassLeaseIds = Array.from(
          new Set(breakGlassAllows.map((i) => i.id)),
        );

        // Step 1: Explicit !DENY always takes precedence
        if (grantDenies.length > 0) {
          return {
            allowed: false,
            effectiveScope: null,
            decisionCode: 'DENIED_EXPLICIT_RULE',
            matchedAllowGrantIds,
            matchedDenyGrantIds,
            matchedBreakGlassLeaseIds,
          };
        }

        // Step 2: Check active Break-Glass JIT lease (dual-custody approved, unexpired)
        // Enforces Step 4 (ADM-15): wildcards (*) NEVER grant access to Sensitive fields even via Break-Glass!
        if (breakGlassAllows.length > 0) {
          const eligibleBreakGlass =
            request.fieldSensitivity === 'Sensitive'
              ? breakGlassAllows.filter(
                  (b) => !b.permissionTarget.includes('*'),
                )
              : breakGlassAllows;

          if (eligibleBreakGlass.length > 0) {
            return {
              allowed: true,
              effectiveScope: 'TENANT',
              decisionCode: 'ALLOWED_BREAK_GLASS',
              matchedAllowGrantIds,
              matchedDenyGrantIds: [],
              matchedBreakGlassLeaseIds: Array.from(
                new Set(eligibleBreakGlass.map((i) => i.id)),
              ),
            };
          }

          // Only wildcard break-glass matched a Sensitive field; fall through to check explicit non-wildcard role grants,
          // and if none exist, return DENIED_SENSITIVE_WILDCARD.
          if (grantAllows.length === 0) {
            return {
              allowed: false,
              effectiveScope: null,
              decisionCode: 'DENIED_SENSITIVE_WILDCARD',
              matchedAllowGrantIds,
              matchedDenyGrantIds: [],
              matchedBreakGlassLeaseIds,
            };
          }
        }

        // Step 3: No matching ALLOW grant
        if (grantAllows.length === 0) {
          return {
            allowed: false,
            effectiveScope: null,
            decisionCode: 'DENIED_NO_MATCHING_GRANT',
            matchedAllowGrantIds: [],
            matchedDenyGrantIds: [],
            matchedBreakGlassLeaseIds: [],
          };
        }

        // Step 4: Wildcards (*) MUST never grant access to Sensitive fields (ADM-15)
        const nonWildcardAllows = grantAllows.filter(
          (g) => !g.permissionTarget.includes('*'),
        );
        let eligibleAllows = grantAllows;
        if (request.fieldSensitivity === 'Sensitive') {
          if (nonWildcardAllows.length === 0) {
            return {
              allowed: false,
              effectiveScope: null,
              decisionCode: 'DENIED_SENSITIVE_WILDCARD',
              matchedAllowGrantIds,
              matchedDenyGrantIds: [],
              matchedBreakGlassLeaseIds,
            };
          }
          eligibleAllows = nonWildcardAllows;
        }

        // Step 5: Evaluate ABAC conditionsJson on eligible ALLOW grants
        const conditionedAllows = eligibleAllows.filter(
          (g) => g.conditionPassed,
        );
        if (conditionedAllows.length === 0) {
          return {
            allowed: false,
            effectiveScope: null,
            decisionCode: 'DENIED_CONDITION_FAILED',
            matchedAllowGrantIds,
            matchedDenyGrantIds: [],
            matchedBreakGlassLeaseIds: [],
          };
        }

        // Step 6: Scope sufficiency check
        const bestScope = pickHighestScope(
          conditionedAllows.map((g) => g.scopeTier),
        );
        if (
          bestScope === null ||
          SCOPE_ORDER[bestScope] < SCOPE_ORDER[request.requestedScope]
        ) {
          return {
            allowed: false,
            effectiveScope: bestScope,
            decisionCode: 'DENIED_SCOPE_INSUFFICIENT',
            matchedAllowGrantIds,
            matchedDenyGrantIds: [],
            matchedBreakGlassLeaseIds: [],
          };
        }

        return {
          allowed: true,
          effectiveScope: bestScope,
          decisionCode: 'ALLOWED',
          matchedAllowGrantIds,
          matchedDenyGrantIds: [],
          matchedBreakGlassLeaseIds: [],
        };
      },
    };

    const explainBuilder: ExplainBuilder<
      RbacPipelineFacts,
      RbacRankedDecision,
      PermissionEvaluationExplanation
    > = {
      build: (facts, ranked, _ctx, trace) => ({
        allowed: ranked.allowed,
        effectiveScope: ranked.effectiveScope,
        roleVersion: facts.roleVersion,
        decisionCode: ranked.decisionCode,
        matchedAllowGrantIds: ranked.matchedAllowGrantIds,
        matchedDenyGrantIds: ranked.matchedDenyGrantIds,
        evaluatedRoles: facts.activeRoles.map((r) => r.roleName),
        ...(ranked.matchedBreakGlassLeaseIds.length > 0
          ? { matchedBreakGlassLeaseIds: ranked.matchedBreakGlassLeaseIds }
          : {}),
        traceId: trace.traceId,
      }),
    };

    const result = await this.pipeline.execute(
      request,
      frozenCtx,
      {
        factNormalizer,
        ruleEvaluator,
        filterStrategy,
        rankStrategy,
        explainBuilder,
      },
      request.userId,
    );

    const explanation = result.explain;

    // Log explicit DENY and ALL Sensitive field denials to WORM audit log
    const shouldAuditDenial =
      !explanation.allowed &&
      (explanation.decisionCode === 'DENIED_EXPLICIT_RULE' ||
        request.fieldSensitivity === 'Sensitive');

    if (shouldAuditDenial) {
      await this.authRbacRepo.savePermissionDenial({
        tenantId: request.tenantId,
        userId: request.userId,
        permissionTarget: request.permissionTarget,
        scopeTier: request.requestedScope,
        reason: explanation.decisionCode,
        matchedGrantIds:
          explanation.matchedDenyGrantIds.length > 0
            ? explanation.matchedDenyGrantIds
            : explanation.matchedAllowGrantIds,
        occurredAt: new Date(),
      });
    }

    return explanation;
  }

  async bumpTenantRoleVersion(tenantId: string): Promise<number> {
    const nextVersion =
      await this.authRbacRepo.incrementTenantRoleVersion(tenantId);
    const client = this.getRedis();
    if (client) {
      const key = roleVerRedisKey(tenantId);
      try {
        await client.set(
          key,
          String(nextVersion),
          'EX',
          ROLE_VER_CACHE_TTL_SECONDS,
        );
      } catch {
        // Evict stale role_ver key if set failed so next evaluation reloads from DB
        await client.del(key).catch(() => {});
      }
    }
    this.eventEmitter?.emit(RBAC_UPDATED_EVENT, {
      tenantId,
      rbacVersion: nextVersion,
      updatedAt: new Date().toISOString(),
    } satisfies RbacUpdatedEventPayload);

    return nextVersion;
  }

  async invalidateTenantCache(tenantId: string): Promise<void> {
    if (!tenantId?.trim()) {
      return;
    }
    const client = this.getRedis();
    if (client) {
      await client.del(roleVerRedisKey(tenantId)).catch(() => {});
    }
  }
}
