import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import type { z } from 'zod';
import type { AuthenticatedUser } from '../../../common/decorators';

export type EffectiveScope = 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';

export interface CoreHrRbacContext {
  effectiveScope: EffectiveScope;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
  hasSensitiveSalaryGrant?: boolean;
}

export interface CoreHrRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: {
    effectiveScope?: EffectiveScope | 'DEPARTMENT';
    actorUserId?: string;
    actorEmployeeId?: string | null;
    actorBranchId?: string | null;
    actorDepartmentId?: string | null;
    hasSensitiveSalaryGrant?: boolean;
  };
}

const SENSITIVE_SALARY_ROLES = new Set([
  'OWNER',
  'TENANT_OWNER',
  'HR_ADMIN',
  'PAYROLL_OFFICER',
  'PAYROLL_ADMIN',
  'SUPER_ADMIN',
  'ADMIN',
]);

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
  rawScope?: EffectiveScope | 'DEPARTMENT',
): EffectiveScope {
  if (!rawScope) return 'SELF';
  if (rawScope === 'DEPARTMENT') return 'GROUP';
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

/**
 * Resolves caller RBAC scope context and FAILS CLOSED (403) whenever a
 * `BRANCH`- or `GROUP`-scoped actor lacks a bound `actorBranchId` / `actorDepartmentId`.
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
  const actorEmployeeId =
    typeof request.rbacContext?.actorEmployeeId === 'string' &&
    request.rbacContext.actorEmployeeId.trim().length > 0
      ? request.rbacContext.actorEmployeeId.trim()
      : null;
  const actorBranchId =
    typeof request.rbacContext?.actorBranchId === 'string' &&
    request.rbacContext.actorBranchId.trim().length > 0
      ? request.rbacContext.actorBranchId.trim()
      : null;
  const actorDepartmentId =
    typeof request.rbacContext?.actorDepartmentId === 'string' &&
    request.rbacContext.actorDepartmentId.trim().length > 0
      ? request.rbacContext.actorDepartmentId.trim()
      : null;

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

  return {
    effectiveScope,
    actorUserId,
    actorEmployeeId,
    actorBranchId,
    actorDepartmentId,
    hasSensitiveSalaryGrant: request.rbacContext?.hasSensitiveSalaryGrant,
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
    if (!rbac.actorBranchId || employee.branchId !== rbac.actorBranchId) {
      throw new ForbiddenException('Access denied outside BRANCH scope.');
    }
    return;
  }

  if (rbac.effectiveScope === 'GROUP') {
    if (
      !rbac.actorDepartmentId ||
      employee.departmentId !== rbac.actorDepartmentId
    ) {
      throw new ForbiddenException('Access denied outside GROUP scope.');
    }
  }
}

export function canViewSensitiveSalary(
  rbacContext: CoreHrRbacContext,
  user: AuthenticatedUser | undefined,
): boolean {
  if (typeof rbacContext.hasSensitiveSalaryGrant === 'boolean') {
    return rbacContext.hasSensitiveSalaryGrant;
  }
  if (!user?.roleKeys || user.roleKeys.length === 0) {
    return false;
  }
  return user.roleKeys.some((role) =>
    SENSITIVE_SALARY_ROLES.has(role.toUpperCase()),
  );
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
