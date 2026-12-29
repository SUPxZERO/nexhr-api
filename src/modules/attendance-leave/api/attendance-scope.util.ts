import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { ZodSchema } from 'zod';
import type {
  AuthenticatedUser,
  RequiredScopeTier,
} from '../../../common/decorators';
import { SortDirection } from '../../../common/dto/list-query.dto';
import type { UserEmployeeScopeRecord } from '../data-access/interfaces/attendance.repository.interface';
import type { AttendanceLeaveService } from '../services/attendance-leave.service';
import { isValidStrictIsoDate } from './dto/attendance-leave.dto';

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const POSITIVE_INTEGER_REGEX = /^\d+$/;

/**
 * Strictly parses an ISO-8601 calendar date or timestamp into a UTC Date bound.
 * Rejects malformed strings and impossible calendar dates (e.g. `2026-02-31`) with 400.
 * For date-only strings used as upper bounds (`isEnd = true`), extends to 23:59:59.999Z.
 */
export function parseDateBound(
  raw: string | undefined,
  isEnd = false,
  fieldName = 'date',
): Date | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      `${fieldName} must be a valid ISO-8601 calendar date/time.`,
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!isValidStrictIsoDate(trimmed)) {
    throw new BadRequestException(
      `${fieldName} must be a valid ISO-8601 calendar date/time.`,
    );
  }
  const iso =
    isEnd && DATE_ONLY_REGEX.test(trimmed)
      ? `${trimmed}T23:59:59.999Z`
      : trimmed;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(
      `${fieldName} must be a valid ISO-8601 calendar date/time.`,
    );
  }
  return parsed;
}

export function assertDateRangeOrder(
  fromDate: Date | undefined,
  toDate: Date | undefined,
  fromField = 'dateFrom',
  toField = 'dateTo',
): void {
  if (fromDate && toDate && toDate.getTime() < fromDate.getTime()) {
    throw new BadRequestException(
      `${toField} must be on or after ${fromField}.`,
    );
  }
}

export function parseBoundedQueryString(
  raw: unknown,
  fieldName: string,
  maxLength = 128,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} cannot exceed ${maxLength} characters.`,
    );
  }
  return trimmed;
}

export function parseOptionalSortDir(
  raw: string | undefined,
): SortDirection | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException('sortDir must be "asc" or "desc".');
  }
  const lower = raw.trim().toLowerCase();
  if (!lower) return undefined;
  if (lower === SortDirection.ASC) return SortDirection.ASC;
  if (lower === SortDirection.DESC) return SortDirection.DESC;
  throw new BadRequestException('sortDir must be "asc" or "desc".');
}

export function parseOptionalLimit(
  raw: string | undefined,
  maxLimit?: number,
): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException('limit must be a positive integer.');
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!POSITIVE_INTEGER_REGEX.test(trimmed)) {
    throw new BadRequestException('limit must be a positive integer.');
  }
  const n = Number(trimmed);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new BadRequestException('limit must be a positive integer.');
  }
  return maxLimit !== undefined ? Math.min(n, maxLimit) : n;
}

export interface AttendanceRbacContextLike {
  effectiveScope?: RequiredScopeTier;
  actorUserId?: string;
  actorEmployeeId?: string | null;
  actorBranchId?: string | null;
  actorDepartmentId?: string | null;
}

export interface AttendanceRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: AttendanceRbacContextLike;
}

export interface ResolvedReadScopeFilter {
  employeeId?: string;
  branchId?: string;
  departmentId?: string;
  managerEmployeeId?: string;
}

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

const BRANCH_SCOPED_ROLES = new Set(['BRANCH_MANAGER', 'MANAGER']);

const GROUP_SCOPED_ROLES = new Set([
  'DEPT_MANAGER',
  'TEAM_LEAD',
  'SUPERVISOR',
  'GROUP_LEAD',
]);

function stripUndefinedDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item));
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date)
  ) {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        cleaned[k] = stripUndefinedDeep(v);
      }
    }
    return cleaned;
  }
  return value;
}

export function parseAttendanceDto<T>(schema: ZodSchema<T>, payload: unknown): T {
  const normalized = stripUndefinedDeep(payload ?? {});
  const parsed = schema.safeParse(normalized);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Request payload validation failed.',
      errors: parsed.error.flatten(),
    });
  }
  return parsed.data;
}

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

export function hasBranchManagerRole(
  user: AuthenticatedUser | undefined,
): boolean {
  const roles = user?.roleKeys ?? [];
  return roles.some((role) => BRANCH_SCOPED_ROLES.has(role.toUpperCase()));
}

export function hasGroupManagerRole(
  user: AuthenticatedUser | undefined,
): boolean {
  const roles = user?.roleKeys ?? [];
  return roles.some((role) => GROUP_SCOPED_ROLES.has(role.toUpperCase()));
}

export function hasBranchOrManagerRole(
  user: AuthenticatedUser | undefined,
): boolean {
  return (
    hasTenantWideRole(user) ||
    hasBranchManagerRole(user) ||
    hasGroupManagerRole(user)
  );
}

export function inferRoleScopeTier(
  user: AuthenticatedUser | undefined,
): RequiredScopeTier {
  if (!user) return 'SELF';
  if (hasTenantWideRole(user)) return 'TENANT';
  if (hasBranchManagerRole(user)) return 'BRANCH';
  if (hasGroupManagerRole(user)) return 'GROUP';
  return 'SELF';
}

export function resolveEffectiveScope(
  user: AuthenticatedUser | undefined,
  req?: AttendanceRequestLike,
): RequiredScopeTier {
  const guardScope = req?.rbacContext?.effectiveScope;
  if (
    guardScope === 'SELF' ||
    guardScope === 'GROUP' ||
    guardScope === 'BRANCH' ||
    guardScope === 'TENANT'
  ) {
    return guardScope;
  }
  return inferRoleScopeTier(user);
}

async function resolveActorEmployeeScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  req?: AttendanceRequestLike,
): Promise<UserEmployeeScopeRecord | null> {
  const ctx = req?.rbacContext;
  if (ctx?.actorEmployeeId && ctx?.actorBranchId) {
    return {
      employeeId: ctx.actorEmployeeId,
      branchId: ctx.actorBranchId,
      departmentId: ctx.actorDepartmentId ?? null,
    };
  }
  if (!user?.userId) return null;
  return service.resolveUserEmployeeScope(tenantId, user.userId);
}

/**
 * Enforces SELF / GROUP / BRANCH / TENANT scope on employee-targeted reads.
 */
export async function enforceEmployeeReadScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  requestedEmployeeId?: string,
  requestedBranchId?: string,
  req?: AttendanceRequestLike,
): Promise<ResolvedReadScopeFilter> {
  requireActor(user);
  const effectiveScope = resolveEffectiveScope(user, req);
  if (effectiveScope === 'TENANT') {
    return {
      employeeId: requestedEmployeeId,
      branchId: requestedBranchId,
    };
  }

  const scope = await resolveActorEmployeeScope(service, tenantId, user, req);

  if (effectiveScope === 'BRANCH') {
    if (!scope?.branchId) {
      throw new ForbiddenException(
        'BRANCH scope violation: user is not assigned to a branch.',
      );
    }
    if (requestedBranchId && requestedBranchId !== scope.branchId) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot access another branch.',
      );
    }
    if (requestedEmployeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        requestedEmployeeId,
      );
      if (target && target.branchId !== scope.branchId) {
        throw new ForbiddenException(
          'BRANCH scope violation: employee belongs to another branch.',
        );
      }
    }
    return {
      employeeId: requestedEmployeeId,
      branchId: scope.branchId,
    };
  }

  if (effectiveScope === 'GROUP') {
    if (!scope) {
      throw new ForbiddenException(
        'GROUP scope violation: user is not linked to an employee record.',
      );
    }
    if (
      requestedBranchId &&
      scope.branchId &&
      requestedBranchId !== scope.branchId
    ) {
      throw new ForbiddenException(
        'GROUP scope violation: cannot access another branch.',
      );
    }
    if (requestedEmployeeId && requestedEmployeeId !== scope.employeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        requestedEmployeeId,
      );
      if (target) {
        if (
          target.branchId &&
          scope.branchId &&
          target.branchId !== scope.branchId
        ) {
          throw new ForbiddenException(
            'GROUP scope violation: cannot access employee in another branch.',
          );
        }
        const inSameGroup =
          (Boolean(scope.departmentId) &&
            target.departmentId === scope.departmentId) ||
          target.managerId === scope.employeeId;
        if (!inSameGroup) {
          throw new ForbiddenException(
            'GROUP scope violation: cannot access employee outside your group.',
          );
        }
      }
    }
    return {
      employeeId: requestedEmployeeId,
      branchId: requestedBranchId ?? scope.branchId,
      departmentId: scope.departmentId ?? undefined,
      managerEmployeeId: scope.employeeId,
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
  req?: AttendanceRequestLike,
): Promise<void> {
  requireActor(user);
  const effectiveScope = resolveEffectiveScope(user, req);
  if (effectiveScope === 'TENANT') {
    return;
  }

  const scope = await resolveActorEmployeeScope(service, tenantId, user, req);

  if (effectiveScope === 'BRANCH') {
    if (!scope?.branchId) {
      throw new ForbiddenException(
        'BRANCH scope violation: user is not assigned to a branch.',
      );
    }
    if (targetBranchId && targetBranchId !== scope.branchId) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot write records for another branch.',
      );
    }
    const target = await service.findEmployeeScopeTarget(
      tenantId,
      targetEmployeeId,
    );
    if (!target || target.branchId !== scope.branchId) {
      throw new ForbiddenException(
        'BRANCH scope violation: target employee belongs to another branch.',
      );
    }
    return;
  }

  if (effectiveScope === 'GROUP') {
    if (!scope) {
      throw new ForbiddenException(
        'GROUP scope violation: user is not linked to an employee record.',
      );
    }
    if (
      targetBranchId &&
      scope.branchId &&
      targetBranchId !== scope.branchId
    ) {
      throw new ForbiddenException(
        'GROUP scope violation: cannot write records for another branch.',
      );
    }
    if (targetEmployeeId !== scope.employeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        targetEmployeeId,
      );
      if (!target) {
        throw new ForbiddenException(
          'GROUP scope violation: target employee is outside your group.',
        );
      }
      if (
        target.branchId &&
        scope.branchId &&
        target.branchId !== scope.branchId
      ) {
        throw new ForbiddenException(
          'GROUP scope violation: target employee belongs to another branch.',
        );
      }
      const inSameGroup =
        (Boolean(scope.departmentId) &&
          target.departmentId === scope.departmentId) ||
        target.managerId === scope.employeeId;
      if (!inSameGroup) {
        throw new ForbiddenException(
          'GROUP scope violation: target employee is outside your group.',
        );
      }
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
  req?: AttendanceRequestLike,
): Promise<void> {
  requireActor(user);
  const effectiveScope = resolveEffectiveScope(user, req);
  if (effectiveScope === 'TENANT') {
    return;
  }
  const scope = await resolveActorEmployeeScope(service, tenantId, user, req);
  if (!scope?.branchId || targetBranchId !== scope.branchId) {
    throw new ForbiddenException(
      'BRANCH scope violation: cannot act on another branch.',
    );
  }
}

/**
 * Enforces TENANT / BRANCH / GROUP / SELF branch read scope even when `requestedBranchId`
 * is omitted (ATT-02). Non-tenant actors are always pinned to their own branch.
 */
export async function enforceBranchReadScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  requestedBranchId?: string,
  req?: AttendanceRequestLike,
): Promise<{ branchId?: string; effectiveScope: RequiredScopeTier }> {
  requireActor(user);
  const effectiveScope = resolveEffectiveScope(user, req);
  if (effectiveScope === 'TENANT') {
    return {
      branchId: requestedBranchId,
      effectiveScope,
    };
  }
  const scope = await resolveActorEmployeeScope(service, tenantId, user, req);
  if (!scope?.branchId) {
    throw new ForbiddenException(
      'BRANCH scope violation: user is not assigned to a branch.',
    );
  }
  if (requestedBranchId && requestedBranchId !== scope.branchId) {
    throw new ForbiddenException(
      'BRANCH scope violation: cannot act on another branch.',
    );
  }
  return {
    branchId: scope.branchId,
    effectiveScope,
  };
}

/**
 * Enforces BRANCH / GROUP / TENANT scope on leave approve & reject actions (S5-04).
 */
export async function enforceLeaveDecisionScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  leaveId: string,
  req?: AttendanceRequestLike,
): Promise<void> {
  requireActor(user);
  const effectiveScope = resolveEffectiveScope(user, req);
  if (effectiveScope === 'TENANT') {
    return;
  }
  if (effectiveScope === 'SELF') {
    throw new ForbiddenException(
      'SELF scope violation: cannot approve or reject leave requests.',
    );
  }

  const target = await service.findLeaveRequestScopeTarget(tenantId, leaveId);
  if (!target) {
    // Allow service to raise canonical 404 NotFoundException
    return;
  }

  const actorScope = await resolveActorEmployeeScope(
    service,
    tenantId,
    user,
    req,
  );

  if (effectiveScope === 'BRANCH') {
    if (
      !actorScope?.branchId ||
      !target.branchId ||
      target.branchId !== actorScope.branchId
    ) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot approve or reject leave for another branch.',
      );
    }
    return;
  }

  // GROUP scope
  if (!actorScope) {
    throw new ForbiddenException(
      'GROUP scope violation: user is not linked to an employee record.',
    );
  }
  if (
    target.branchId &&
    actorScope.branchId &&
    target.branchId !== actorScope.branchId
  ) {
    throw new ForbiddenException(
      'GROUP scope violation: cannot approve or reject leave for another branch.',
    );
  }
  const inGroup =
    (Boolean(actorScope.departmentId) &&
      target.departmentId === actorScope.departmentId) ||
    target.managerId === actorScope.employeeId;
  if (!inGroup) {
    throw new ForbiddenException(
      'GROUP scope violation: target employee is outside your department or reporting group.',
    );
  }
}

/**
 * Enforces scope & authorization for leave cancellation (`POST /leave/requests/:leaveId/cancel`):
 * - Self-cancel is permitted on PENDING / DRAFT leave requests.
 * - Cancelling APPROVED leave (or another employee's leave) requires HR/Manager within TENANT/BRANCH/GROUP scope.
 */
export async function authorizeLeaveCancelScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  leaveId: string,
  req?: AttendanceRequestLike,
): Promise<{ allowApprovedCancel: boolean }> {
  const actorUserId = requireActor(user);
  // ATT-03: Respect Dynamic RBAC guardScope strictly without hardcoded role-key escalation.
  const managementScope: RequiredScopeTier = resolveEffectiveScope(user, req);

  const target = await service.findLeaveRequestScopeTarget(tenantId, leaveId);
  if (!target) {
    return { allowApprovedCancel: managementScope !== 'SELF' };
  }

  const actorScope = await resolveActorEmployeeScope(
    service,
    tenantId,
    user,
    req,
  );
  const isSelf =
    (Boolean(target.userId) && target.userId === actorUserId) ||
    (Boolean(target.requesterId) && target.requesterId === actorUserId) ||
    (Boolean(actorScope?.employeeId) &&
      target.employeeId === actorScope!.employeeId);

  if (
    isSelf &&
    (target.status === 'PENDING' || target.status === 'DRAFT')
  ) {
    return { allowApprovedCancel: false };
  }

  if (managementScope === 'TENANT') {
    return { allowApprovedCancel: true };
  }

  if (managementScope === 'BRANCH') {
    if (
      !actorScope?.branchId ||
      !target.branchId ||
      target.branchId !== actorScope.branchId
    ) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot cancel leave for another branch.',
      );
    }
    return { allowApprovedCancel: true };
  }

  if (managementScope === 'GROUP') {
    if (!actorScope) {
      throw new ForbiddenException(
        'GROUP scope violation: user is not linked to an employee record.',
      );
    }
    const inGroup =
      (Boolean(actorScope.departmentId) &&
        target.departmentId === actorScope.departmentId) ||
      target.managerId === actorScope.employeeId;
    if (
      !inGroup ||
      (target.branchId &&
        actorScope.branchId &&
        target.branchId !== actorScope.branchId)
    ) {
      throw new ForbiddenException(
        'GROUP scope violation: cannot cancel leave outside your department or reporting group.',
      );
    }
    return { allowApprovedCancel: true };
  }

  throw new ForbiddenException(
    isSelf
      ? 'Four-Eyes Segregation of Duties violation: employees cannot self-cancel an already APPROVED leave request.'
      : 'SELF scope violation: cannot cancel another employee leave request.',
  );
}

/**
 * Enforces BRANCH / GROUP / TENANT scope on attendance exception resolution (S5-14).
 */
export async function enforceExceptionResolutionScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  exceptionId: string,
  req?: AttendanceRequestLike,
): Promise<void> {
  requireActor(user);
  const effectiveScope = resolveEffectiveScope(user, req);
  if (effectiveScope === 'TENANT') {
    return;
  }
  if (effectiveScope === 'SELF') {
    throw new ForbiddenException(
      'SELF scope violation: cannot resolve attendance exceptions.',
    );
  }

  const target = await service.findAttendanceExceptionScopeTarget(
    tenantId,
    exceptionId,
  );
  if (!target) {
    return;
  }

  const actorScope = await resolveActorEmployeeScope(
    service,
    tenantId,
    user,
    req,
  );

  if (effectiveScope === 'BRANCH') {
    if (
      !actorScope?.branchId ||
      !target.branchId ||
      target.branchId !== actorScope.branchId
    ) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot resolve attendance exception for another branch.',
      );
    }
    return;
  }

  if (!actorScope) {
    throw new ForbiddenException(
      'GROUP scope violation: user is not linked to an employee record.',
    );
  }
  if (
    target.branchId &&
    actorScope.branchId &&
    target.branchId !== actorScope.branchId
  ) {
    throw new ForbiddenException(
      'GROUP scope violation: cannot resolve attendance exception for another branch.',
    );
  }
  const inGroup =
    (Boolean(actorScope.departmentId) &&
      target.departmentId === actorScope.departmentId) ||
    target.managerId === actorScope.employeeId;
  if (!inGroup) {
    throw new ForbiddenException(
      'GROUP scope violation: target employee is outside your department or reporting group.',
    );
  }
}
