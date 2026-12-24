import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import type { ZodSchema } from 'zod';
import type { AuthenticatedUser } from '../../../common/decorators';

export type EffectiveScope = 'SELF' | 'BRANCH' | 'DEPARTMENT' | 'TENANT';

export interface CoreHrRbacContext {
  effectiveScope: EffectiveScope;
  actorUserId: string;
  actorEmployeeId?: string | null;
  actorBranchId?: string | null;
  actorDepartmentId?: string | null;
  hasSensitiveSalaryGrant?: boolean;
}

export interface CoreHrRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: Partial<CoreHrRbacContext>;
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
  if (!tenantId) {
    throw new ForbiddenException(
      'Active tenant context is required for this endpoint.',
    );
  }
  return tenantId;
}

export function requireActorUser(
  user: AuthenticatedUser | undefined,
): AuthenticatedUser {
  if (!user || !user.userId) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return user;
}

export function resolveRbacContext(
  request: CoreHrRequestLike,
  user: AuthenticatedUser | undefined,
): CoreHrRbacContext {
  const actorUserId = request.rbacContext?.actorUserId ?? user?.userId;
  if (!actorUserId) {
    throw new ForbiddenException('Authenticated RBAC context is required.');
  }
  const effectiveScope: EffectiveScope =
    request.rbacContext?.effectiveScope ?? 'SELF';
  return {
    effectiveScope,
    actorUserId,
    actorEmployeeId: request.rbacContext?.actorEmployeeId ?? null,
    actorBranchId: request.rbacContext?.actorBranchId ?? null,
    actorDepartmentId: request.rbacContext?.actorDepartmentId ?? null,
    hasSensitiveSalaryGrant: request.rbacContext?.hasSensitiveSalaryGrant,
  };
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

export function parseBody<T>(schema: ZodSchema<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Validation failed',
      errors: parsed.error.flatten(),
    });
  }
  return parsed.data;
}
