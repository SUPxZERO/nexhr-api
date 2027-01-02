import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import type { z } from 'zod';
import type { AuthenticatedUser } from '../../../common/decorators';

export type EffectiveScope = 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';

export type RawRbacScopeTier =
  | EffectiveScope
  | 'TEAM'
  | 'DEPARTMENT';

export interface CoreHrScopeBindings {
  branchIds?: string[];
  departmentIds?: string[];
  includeSubDepts?: boolean;
}

export interface CoreHrRbacContext {
  effectiveScope: EffectiveScope;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
  scopeBindings?: CoreHrScopeBindings | null;
  hasSensitiveSalaryGrant?: boolean;
  hasIdentityBankingPii?: boolean;
  hasCompensationPayrollPii?: boolean;
}

export interface EmployeePiiClearance {
  includeSensitive: boolean;
  hasIdentityBankingPii: boolean;
  hasCompensationPayrollPii: boolean;
}

export interface CoreHrRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: {
    effectiveScope?: RawRbacScopeTier;
    actorUserId?: string;
    actorEmployeeId?: string | null;
    actorBranchId?: string | null;
    actorDepartmentId?: string | null;
    scopeBindings?: CoreHrScopeBindings | null;
    hasSensitiveSalaryGrant?: boolean;
    hasIdentityBankingPii?: boolean;
    hasCompensationPayrollPii?: boolean;
  };
}

export function requireTenant(tenantId: string | null): string {
  const normalized = typeof tenantId === 'string' ? tenantId.trim() : '';
  if (!normalized) {
    throw new ForbiddenException(
      'Active tenant context is required for this endpoint.',
    );
  }
  return normalized;
}

export function requireActorUser(
  user: AuthenticatedUser | undefined,
): AuthenticatedUser {
  if (
    !user ||
    typeof user.userId !== 'string' ||
    user.userId.trim().length === 0
  ) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return user;
}

function normalizeScopeTier(
  rawScope?: RawRbacScopeTier,
): EffectiveScope {
  if (!rawScope) return 'SELF';
  if (rawScope === 'DEPARTMENT' || rawScope === 'TEAM') return 'GROUP';
  if (
    rawScope === 'SELF' ||
    rawScope === 'GROUP' ||
    rawScope === 'BRANCH' ||
    rawScope === 'TENANT'
  ) {
    return rawScope;
  }
  throw new ForbiddenException(`Invalid RBAC scope tier: ${String(rawScope)}`);
}

function normalizeScopeBindings(
  raw: CoreHrScopeBindings | null | undefined,
): CoreHrScopeBindings | null {
  if (!raw || typeof raw !== 'object') return null;
  const branchIds = Array.isArray(raw.branchIds)
    ? Array.from(
        new Set(
          raw.branchIds
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim())
            .filter((v) => v.length > 0),
        ),
      )
    : undefined;
  const departmentIds = Array.isArray(raw.departmentIds)
    ? Array.from(
        new Set(
          raw.departmentIds
            .filter((v): v is string => typeof v === 'string')
            .map((v) => v.trim())
            .filter((v) => v.length > 0),
        ),
      )
    : undefined;
  const includeSubDepts =
    typeof raw.includeSubDepts === 'boolean' ? raw.includeSubDepts : undefined;
  if (
    (!branchIds || branchIds.length === 0) &&
    (!departmentIds || departmentIds.length === 0) &&
    includeSubDepts === undefined
  ) {
    return null;
  }
  return {
    ...(branchIds && branchIds.length > 0 ? { branchIds } : {}),
    ...(departmentIds && departmentIds.length > 0 ? { departmentIds } : {}),
    ...(includeSubDepts !== undefined ? { includeSubDepts } : {}),
  };
}

/**
 * Resolves caller RBAC scope context and FAILS CLOSED (403) whenever a
 * `BRANCH`- or `GROUP`-scoped actor lacks a bound `actorBranchId` / `actorDepartmentId`
 * (or matching `scopeBindings`).
 */
export function resolveRbacContext(
  request: CoreHrRequestLike,
  user: AuthenticatedUser | undefined,
): CoreHrRbacContext {
  const rawActorUserId = request.rbacContext?.actorUserId ?? user?.userId;
  const actorUserId =
    typeof rawActorUserId === 'string' ? rawActorUserId.trim() : '';
  if (!actorUserId) {
    throw new ForbiddenException('Authenticated RBAC context is required.');
  }
  const effectiveScope = normalizeScopeTier(
    request.rbacContext?.effectiveScope,
  );
  const scopeBindings = normalizeScopeBindings(
    request.rbacContext?.scopeBindings,
  );
  const actorEmployeeId =
    typeof request.rbacContext?.actorEmployeeId === 'string' &&
    request.rbacContext.actorEmployeeId.trim().length > 0
      ? request.rbacContext.actorEmployeeId.trim()
      : null;
  const actorBranchId =
    typeof request.rbacContext?.actorBranchId === 'string' &&
    request.rbacContext.actorBranchId.trim().length > 0
      ? request.rbacContext.actorBranchId.trim()
      : (scopeBindings?.branchIds?.[0] ?? null);
  const actorDepartmentId =
    typeof request.rbacContext?.actorDepartmentId === 'string' &&
    request.rbacContext.actorDepartmentId.trim().length > 0
      ? request.rbacContext.actorDepartmentId.trim()
      : (scopeBindings?.departmentIds?.[0] ?? null);

  if (effectiveScope === 'BRANCH' && !actorBranchId) {
    throw new ForbiddenException(
      'Access denied: BRANCH-scoped actor lacks an assigned branch binding.',
    );
  }
  if (effectiveScope === 'GROUP' && !actorDepartmentId) {
    throw new ForbiddenException(
      'Access denied: GROUP-scoped actor lacks an assigned department binding.',
    );
  }

  const rawRbac = request.rbacContext as
    | {
        hasSensitiveSalaryGrant?: boolean;
        hasIdentityBankingPii?: boolean;
        hasCompensationPayrollPii?: boolean;
      }
    | undefined;
  const hasSensitiveSalaryGrant = rawRbac?.hasSensitiveSalaryGrant === true;
  const hasIdentityBankingPii =
    typeof rawRbac?.hasIdentityBankingPii === 'boolean'
      ? rawRbac.hasIdentityBankingPii
      : undefined;
  const hasCompensationPayrollPii =
    typeof rawRbac?.hasCompensationPayrollPii === 'boolean'
      ? rawRbac.hasCompensationPayrollPii
      : undefined;

  return {
    effectiveScope,
    actorUserId,
    actorEmployeeId,
    actorBranchId,
    actorDepartmentId,
    ...(scopeBindings ? { scopeBindings } : {}),
    hasSensitiveSalaryGrant,
    ...(hasIdentityBankingPii !== undefined ? { hasIdentityBankingPii } : {}),
    ...(hasCompensationPayrollPii !== undefined
      ? { hasCompensationPayrollPii }
      : {}),
  };
}

export function assertEmployeeInRbacScope(
  rbac: CoreHrRbacContext,
  employee: {
    employeeId: string;
    userId: string | null;
    branchId: string;
    departmentId: string;
  },
): void {
  if (rbac.effectiveScope === 'TENANT') {
    return;
  }

  if (rbac.effectiveScope === 'SELF') {
    const matchesEmployee =
      Boolean(rbac.actorEmployeeId) &&
      employee.employeeId === rbac.actorEmployeeId;
    const matchesUser =
      Boolean(rbac.actorUserId) &&
      Boolean(employee.userId) &&
      employee.userId === rbac.actorUserId;
    if (!matchesEmployee && !matchesUser) {
      throw new ForbiddenException('Access denied outside SELF scope.');
    }
    return;
  }

  if (rbac.effectiveScope === 'BRANCH') {
    const allowedBranches =
      rbac.scopeBindings?.branchIds && rbac.scopeBindings.branchIds.length > 0
        ? rbac.scopeBindings.branchIds
        : rbac.actorBranchId
          ? [rbac.actorBranchId]
          : [];
    if (
      allowedBranches.length === 0 ||
      !allowedBranches.includes(employee.branchId)
    ) {
      throw new ForbiddenException('Access denied outside BRANCH scope.');
    }
    return;
  }

  if (rbac.effectiveScope === 'GROUP') {
    const allowedDepts =
      rbac.scopeBindings?.departmentIds &&
      rbac.scopeBindings.departmentIds.length > 0
        ? rbac.scopeBindings.departmentIds
        : rbac.actorDepartmentId
          ? [rbac.actorDepartmentId]
          : [];
    if (
      allowedDepts.length === 0 ||
      !allowedDepts.includes(employee.departmentId)
    ) {
      throw new ForbiddenException('Access denied outside GROUP scope.');
    }
  }
}

/**
 * Resolves 3-Pack PII visibility strictly from Dynamic RBAC flags:
 * - Pack 1 (BASIC_DIRECTORY): both flags false -> strips NSSF, bank, national ID, salary/wages.
 * - Pack 2 (IDENTITY_BANKING): `hasIdentityBankingPii: true` -> exposes identity & banking only.
 * - Pack 3 (COMPENSATION_PAYROLL): `hasCompensationPayrollPii: true` -> exposes compensation/salary.
 */
export function resolveEmployeePiiClearance(
  rbacContext: Pick<
    CoreHrRbacContext,
    | 'hasSensitiveSalaryGrant'
    | 'hasIdentityBankingPii'
    | 'hasCompensationPayrollPii'
  >,
): EmployeePiiClearance {
  const hasCompensationPayrollPii =
    rbacContext.hasCompensationPayrollPii ??
    rbacContext.hasSensitiveSalaryGrant === true;
  const hasIdentityBankingPii =
    rbacContext.hasIdentityBankingPii ??
    rbacContext.hasSensitiveSalaryGrant === true;
  return {
    includeSensitive: hasIdentityBankingPii && hasCompensationPayrollPii,
    hasIdentityBankingPii,
    hasCompensationPayrollPii,
  };
}

/**
 * CHR-01: Sensitive salary/compensation unmasking is derived STRICTLY from Dynamic RBAC
 * (`hasCompensationPayrollPii ?? hasSensitiveSalaryGrant`). Hardcoded role-name fallbacks
 * are forbidden so custom Sensitive roles are allowed and revoked named roles fail closed.
 */
export function canViewSensitiveSalary(
  rbacContext: Pick<
    CoreHrRbacContext,
    'hasSensitiveSalaryGrant' | 'hasCompensationPayrollPii'
  >,
  _user?: AuthenticatedUser,
): boolean {
  return (
    rbacContext.hasCompensationPayrollPii ??
    rbacContext.hasSensitiveSalaryGrant === true
  );
}

export function parseBoundedQueryString(
  raw: unknown,
  fieldName: string,
  maxLength = 200,
): string | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string.`);
  }
  if (raw.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} must not exceed ${maxLength} characters.`,
    );
  }
  return raw;
}

export function parseSortDirection(
  raw: unknown,
  defaultDir: 'asc' | 'desc',
): 'asc' | 'desc' {
  if (raw === undefined || raw === null) {
    return defaultDir;
  }
  if (typeof raw !== 'string') {
    throw new BadRequestException('sortDir must be "asc" or "desc".');
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === '') {
    return defaultDir;
  }
  if (normalized !== 'asc' && normalized !== 'desc') {
    throw new BadRequestException('sortDir must be "asc" or "desc".');
  }
  return normalized;
}

export function parseBoundedLimit(
  raw: unknown,
  maxLimit = 200,
): number | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw === 'string' && raw.trim() === '') {
    return undefined;
  }
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new BadRequestException(
      `limit must be a positive integer between 1 and ${maxLimit}.`,
    );
  }
  const parsed = typeof raw === 'number' ? raw : Number(raw.trim());
  if (
    !Number.isFinite(parsed) ||
    !Number.isInteger(parsed) ||
    parsed < 1 ||
    parsed > maxLimit
  ) {
    throw new BadRequestException(
      `limit must be a positive integer between 1 and ${maxLimit}.`,
    );
  }
  return parsed;
}

export function parseBody<S extends z.ZodTypeAny>(
  schema: S,
  body: unknown,
): z.output<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Validation failed',
      errors: parsed.error.issues.map((issue) => ({
        field: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}
