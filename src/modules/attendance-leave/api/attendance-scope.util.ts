import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../../common/decorators';
import type { AttendanceLeaveService } from '../services/attendance-leave.service';

const TENANT_WIDE_ROLES = new Set([
  'SUPER_ADMIN',
  'TENANT_OWNER',
  'OWNER',
  'ADMIN',
  'HR_ADMIN',
  'HR_MANAGER',
  'PAYROLL_OFFICER',
  'PAYROLL_ADMIN',
  'AUDITOR',
]);

const BRANCH_SCOPED_ROLES = new Set([
  'BRANCH_MANAGER',
  'DEPT_MANAGER',
  'MANAGER',
  'TEAM_LEAD',
  'SUPERVISOR',
]);

export function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new ForbiddenException('Authenticated tenant context is required.');
  }
  return tenantId;
}

export function requireActor(user: AuthenticatedUser | undefined): string {
  if (!user?.userId) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return user.userId;
}

export function hasTenantWideRole(user: AuthenticatedUser | undefined): boolean {
  const roles = user?.roleKeys ?? [];
  return roles.some((role) => TENANT_WIDE_ROLES.has(role.toUpperCase()));
}

export function hasBranchOrManagerRole(
  user: AuthenticatedUser | undefined,
): boolean {
  const roles = user?.roleKeys ?? [];
  return roles.some(
    (role) =>
      TENANT_WIDE_ROLES.has(role.toUpperCase()) ||
      BRANCH_SCOPED_ROLES.has(role.toUpperCase()),
  );
}

/**
 * Enforces SELF / BRANCH / TENANT scope on employee-targeted reads and writes.
 * - Tenant-wide roles: unrestricted within tenant.
 * - Branch/manager roles: branch-scoped when branchId is requested.
 * - Self-only users: strictly restricted to their own linked Employee record.
 */
export async function enforceEmployeeReadScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  requestedEmployeeId?: string,
  requestedBranchId?: string,
): Promise<{ employeeId?: string; branchId?: string }> {
  if (!user || hasTenantWideRole(user)) {
    return { employeeId: requestedEmployeeId, branchId: requestedBranchId };
  }

  const scope = await service.resolveUserEmployeeScope(tenantId, user.userId);
  if (hasBranchOrManagerRole(user)) {
    if (requestedBranchId && scope?.branchId && requestedBranchId !== scope.branchId) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot access another branch.',
      );
    }
    return {
      employeeId: requestedEmployeeId,
      branchId: requestedBranchId ?? scope?.branchId,
    };
  }

  // SELF scope
  if (!scope) {
    throw new ForbiddenException(
      'SELF scope violation: user is not linked to an employee record.',
    );
  }
  if (requestedEmployeeId && requestedEmployeeId !== scope.employeeId) {
    throw new ForbiddenException(
      'SELF scope violation: cannot access another employee record.',
    );
  }
  if (requestedBranchId && requestedBranchId !== scope.branchId) {
    throw new ForbiddenException(
      'SELF scope violation: cannot access another branch.',
    );
  }
  return {
    employeeId: scope.employeeId,
    branchId: scope.branchId,
  };
}

export async function enforceEmployeeWriteScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  targetEmployeeId: string,
  targetBranchId?: string,
): Promise<void> {
  if (!user || hasTenantWideRole(user)) {
    return;
  }

  const scope = await service.resolveUserEmployeeScope(tenantId, user.userId);
  if (hasBranchOrManagerRole(user)) {
    if (targetBranchId && scope?.branchId && targetBranchId !== scope.branchId) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot write records for another branch.',
      );
    }
    return;
  }

  if (!scope || targetEmployeeId !== scope.employeeId) {
    throw new ForbiddenException(
      'SELF scope violation: cannot mutate another employee record.',
    );
  }
  if (targetBranchId && targetBranchId !== scope.branchId) {
    throw new ForbiddenException(
      'SELF scope violation: cannot submit records for another branch.',
    );
  }
}

export async function enforceBranchScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  targetBranchId: string,
): Promise<void> {
  if (!user || hasTenantWideRole(user)) {
    return;
  }
  const scope = await service.resolveUserEmployeeScope(tenantId, user.userId);
  if (scope?.branchId && targetBranchId !== scope.branchId) {
    throw new ForbiddenException(
      'BRANCH scope violation: cannot act on another branch.',
    );
  }
}
