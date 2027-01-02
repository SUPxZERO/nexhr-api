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

export type AttendanceScopeTier =
  | RequiredScopeTier
  | 'TEAM'
  | 'DEPARTMENT';

export interface AttendanceScopeBindings {
  branchIds?: string[];
  departmentIds?: string[];
  includeSubDepts?: boolean;
}

export interface AttendanceRbacContextLike {
  effectiveScope?: AttendanceScopeTier;
  actorUserId?: string;
  actorEmployeeId?: string | null;
  actorBranchId?: string | null;
  actorDepartmentId?: string | null;
  scopeBindings?: AttendanceScopeBindings | null;
}

export interface AttendanceRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: AttendanceRbacContextLike;
}

export interface ResolvedReadScopeFilter {
  employeeId?: string;
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  managerEmployeeId?: string;
}

const VALID_ATTENDANCE_SCOPES: ReadonlySet<string> = new Set([
  'SELF',
  'TEAM',
  'DEPARTMENT',
  'GROUP',
  'BRANCH',
  'TENANT',
]);

function normalizeIdList(values?: readonly string[] | null): string[] {
  if (!Array.isArray(values) || values.length === 0) return [];
  const unique = new Set<string>();
  for (const raw of values) {
    if (typeof raw !== 'string') continue;
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique);
}

function resolveAllowedBranchIds(
  actorScope: UserEmployeeScopeRecord | null,
  req?: AttendanceRequestLike,
): string[] {
  const bound = normalizeIdList(req?.rbacContext?.scopeBindings?.branchIds);
  if (bound.length > 0) return bound;
  const single =
    typeof req?.rbacContext?.actorBranchId === 'string' &&
    req.rbacContext.actorBranchId.trim().length > 0
      ? req.rbacContext.actorBranchId.trim()
      : actorScope?.branchId ?? null;
  return single ? [single] : [];
}

function resolveAllowedDepartmentIds(
  actorScope: UserEmployeeScopeRecord | null,
  req?: AttendanceRequestLike,
): string[] {
  const bound = normalizeIdList(req?.rbacContext?.scopeBindings?.departmentIds);
  if (bound.length > 0) return bound;
  const single =
    typeof req?.rbacContext?.actorDepartmentId === 'string' &&
    req.rbacContext.actorDepartmentId.trim().length > 0
      ? req.rbacContext.actorDepartmentId.trim()
      : actorScope?.departmentId ?? null;
  return single ? [single] : [];
}

function matchesBranchFilter(
  allowedBranchIds: readonly string[],
  targetBranchId: string | null | undefined,
): boolean {
  if (allowedBranchIds.length === 0) return false;
  return Boolean(targetBranchId) && allowedBranchIds.includes(targetBranchId!);
}

function toBranchQueryFields(
  allowedBranchIds: readonly string[],
  requestedBranchId?: string,
): { branchId?: string; branchIds?: string[] } {
  if (requestedBranchId) {
    return { branchId: requestedBranchId };
  }
  if (allowedBranchIds.length === 1) {
    return { branchId: allowedBranchIds[0] };
  }
  if (allowedBranchIds.length > 1) {
    return { branchIds: [...allowedBranchIds] };
  }
  return {};
}

function toDepartmentQueryFields(
  allowedDepartmentIds: readonly string[],
): { departmentId?: string; departmentIds?: string[] } {
  if (allowedDepartmentIds.length === 1) {
    return { departmentId: allowedDepartmentIds[0] };
  }
  if (allowedDepartmentIds.length > 1) {
    return { departmentIds: [...allowedDepartmentIds] };
  }
  return {};
}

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

/**
 * Resolves effective caller scope strictly from Dynamic RBAC (`req.rbacContext.effectiveScope`).
 * Zero hardcoded role-name fallbacks: unannotated/missing RBAC context fails closed to `'SELF'`.
 */
export function resolveEffectiveScope(
  _user: AuthenticatedUser | undefined,
  req?: AttendanceRequestLike,
): AttendanceScopeTier {
  const guardScope = req?.rbacContext?.effectiveScope;
  if (
    typeof guardScope === 'string' &&
    VALID_ATTENDANCE_SCOPES.has(guardScope)
  ) {
    return guardScope as AttendanceScopeTier;
  }
  return 'SELF';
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
  const dbScope = user?.userId
    ? await service.resolveUserEmployeeScope(tenantId, user.userId)
    : null;
  if (dbScope) {
    return {
      employeeId: ctx?.actorEmployeeId ?? dbScope.employeeId,
      branchId: ctx?.actorBranchId ?? dbScope.branchId,
      departmentId: ctx?.actorDepartmentId ?? dbScope.departmentId ?? null,
    };
  }
  if (ctx?.actorEmployeeId || ctx?.actorBranchId || ctx?.actorDepartmentId) {
    return {
      employeeId: ctx.actorEmployeeId ?? '',
      branchId: ctx.actorBranchId ?? '',
      departmentId: ctx.actorDepartmentId ?? null,
    };
  }
  return null;
}

/**
 * Enforces SELF / TEAM / DEPARTMENT / GROUP / BRANCH / TENANT scope on employee-targeted reads.
 * Honors `rbacContext.scopeBindings` (`branchIds`, `departmentIds`) alongside actor org bindings.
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
  const allowedBranchIds = resolveAllowedBranchIds(scope, req);
  const allowedDepartmentIds = resolveAllowedDepartmentIds(scope, req);

  if (effectiveScope === 'BRANCH') {
    if (allowedBranchIds.length === 0) {
      throw new ForbiddenException(
        'BRANCH scope violation: user is not assigned to a branch.',
      );
    }
    if (
      requestedBranchId &&
      !matchesBranchFilter(allowedBranchIds, requestedBranchId)
    ) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot access another branch.',
      );
    }
    if (requestedEmployeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        requestedEmployeeId,
      );
      if (target && !matchesBranchFilter(allowedBranchIds, target.branchId)) {
        throw new ForbiddenException(
          'BRANCH scope violation: employee belongs to another branch.',
        );
      }
    }
    return {
      employeeId: requestedEmployeeId,
      ...toBranchQueryFields(allowedBranchIds, requestedBranchId),
    };
  }

  if (effectiveScope === 'DEPARTMENT') {
    if (allowedDepartmentIds.length === 0) {
      throw new ForbiddenException(
        'DEPARTMENT scope violation: user has no department scope binding.',
      );
    }
    if (
      requestedBranchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, requestedBranchId)
    ) {
      throw new ForbiddenException(
        'DEPARTMENT scope violation: cannot access another branch.',
      );
    }
    if (requestedEmployeeId && requestedEmployeeId !== scope?.employeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        requestedEmployeeId,
      );
      if (target) {
        if (
          target.branchId &&
          allowedBranchIds.length > 0 &&
          !matchesBranchFilter(allowedBranchIds, target.branchId)
        ) {
          throw new ForbiddenException(
            'DEPARTMENT scope violation: cannot access employee in another branch.',
          );
        }
        if (
          !target.departmentId ||
          !allowedDepartmentIds.includes(target.departmentId)
        ) {
          throw new ForbiddenException(
            'DEPARTMENT scope violation: cannot access employee outside your department.',
          );
        }
      }
    }
    return {
      employeeId: requestedEmployeeId,
      ...toBranchQueryFields(allowedBranchIds, requestedBranchId),
      ...toDepartmentQueryFields(allowedDepartmentIds),
    };
  }

  if (effectiveScope === 'TEAM') {
    if (!scope?.employeeId) {
      throw new ForbiddenException(
        'TEAM scope violation: user is not linked to an employee record.',
      );
    }
    if (
      requestedBranchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, requestedBranchId)
    ) {
      throw new ForbiddenException(
        'TEAM scope violation: cannot access another branch.',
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
          allowedBranchIds.length > 0 &&
          !matchesBranchFilter(allowedBranchIds, target.branchId)
        ) {
          throw new ForbiddenException(
            'TEAM scope violation: cannot access employee in another branch.',
          );
        }
        if (target.managerId !== scope.employeeId) {
          throw new ForbiddenException(
            'TEAM scope violation: cannot access employee outside your direct reporting team.',
          );
        }
      }
    }
    return {
      employeeId: requestedEmployeeId,
      ...toBranchQueryFields(allowedBranchIds, requestedBranchId),
      managerEmployeeId: scope.employeeId,
    };
  }

  if (effectiveScope === 'GROUP') {
    if (!scope?.employeeId && allowedDepartmentIds.length === 0) {
      throw new ForbiddenException(
        'GROUP scope violation: user is not linked to an employee or department binding.',
      );
    }
    if (
      requestedBranchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, requestedBranchId)
    ) {
      throw new ForbiddenException(
        'GROUP scope violation: cannot access another branch.',
      );
    }
    if (requestedEmployeeId && requestedEmployeeId !== scope?.employeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        requestedEmployeeId,
      );
      if (target) {
        if (
          target.branchId &&
          allowedBranchIds.length > 0 &&
          !matchesBranchFilter(allowedBranchIds, target.branchId)
        ) {
          throw new ForbiddenException(
            'GROUP scope violation: cannot access employee in another branch.',
          );
        }
        const inSameGroup =
          (allowedDepartmentIds.length > 0 &&
            Boolean(target.departmentId) &&
            allowedDepartmentIds.includes(target.departmentId)) ||
          (Boolean(scope?.employeeId) && target.managerId === scope?.employeeId);
        if (!inSameGroup) {
          throw new ForbiddenException(
            'GROUP scope violation: cannot access employee outside your group.',
          );
        }
      }
    }
    return {
      employeeId: requestedEmployeeId,
      ...toBranchQueryFields(allowedBranchIds, requestedBranchId),
      ...toDepartmentQueryFields(allowedDepartmentIds),
      ...(scope?.employeeId ? { managerEmployeeId: scope.employeeId } : {}),
    };
  }

  // SELF scope
  if (!scope?.employeeId) {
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
  const allowedBranchIds = resolveAllowedBranchIds(scope, req);
  const allowedDepartmentIds = resolveAllowedDepartmentIds(scope, req);

  if (effectiveScope === 'BRANCH') {
    if (allowedBranchIds.length === 0) {
      throw new ForbiddenException(
        'BRANCH scope violation: user is not assigned to a branch.',
      );
    }
    if (
      targetBranchId &&
      !matchesBranchFilter(allowedBranchIds, targetBranchId)
    ) {
      throw new ForbiddenException(
        'BRANCH scope violation: cannot write records for another branch.',
      );
    }
    const target = await service.findEmployeeScopeTarget(
      tenantId,
      targetEmployeeId,
    );
    if (!target || !matchesBranchFilter(allowedBranchIds, target.branchId)) {
      throw new ForbiddenException(
        'BRANCH scope violation: target employee belongs to another branch.',
      );
    }
    return;
  }

  if (effectiveScope === 'DEPARTMENT') {
    if (allowedDepartmentIds.length === 0) {
      throw new ForbiddenException(
        'DEPARTMENT scope violation: user has no department scope binding.',
      );
    }
    if (
      targetBranchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, targetBranchId)
    ) {
      throw new ForbiddenException(
        'DEPARTMENT scope violation: cannot write records for another branch.',
      );
    }
    if (targetEmployeeId !== scope?.employeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        targetEmployeeId,
      );
      if (!target) {
        throw new ForbiddenException(
          'DEPARTMENT scope violation: target employee is outside your department.',
        );
      }
      if (
        target.branchId &&
        allowedBranchIds.length > 0 &&
        !matchesBranchFilter(allowedBranchIds, target.branchId)
      ) {
        throw new ForbiddenException(
          'DEPARTMENT scope violation: target employee belongs to another branch.',
        );
      }
      if (
        !target.departmentId ||
        !allowedDepartmentIds.includes(target.departmentId)
      ) {
        throw new ForbiddenException(
          'DEPARTMENT scope violation: target employee is outside your department.',
        );
      }
    }
    return;
  }

  if (effectiveScope === 'TEAM') {
    if (!scope?.employeeId) {
      throw new ForbiddenException(
        'TEAM scope violation: user is not linked to an employee record.',
      );
    }
    if (
      targetBranchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, targetBranchId)
    ) {
      throw new ForbiddenException(
        'TEAM scope violation: cannot write records for another branch.',
      );
    }
    if (targetEmployeeId !== scope.employeeId) {
      const target = await service.findEmployeeScopeTarget(
        tenantId,
        targetEmployeeId,
      );
      if (!target) {
        throw new ForbiddenException(
          'TEAM scope violation: target employee is outside your direct reporting team.',
        );
      }
      if (
        target.branchId &&
        allowedBranchIds.length > 0 &&
        !matchesBranchFilter(allowedBranchIds, target.branchId)
      ) {
        throw new ForbiddenException(
          'TEAM scope violation: target employee belongs to another branch.',
        );
      }
      if (target.managerId !== scope.employeeId) {
        throw new ForbiddenException(
          'TEAM scope violation: target employee is outside your direct reporting team.',
        );
      }
    }
    return;
  }

  if (effectiveScope === 'GROUP') {
    if (!scope?.employeeId && allowedDepartmentIds.length === 0) {
      throw new ForbiddenException(
        'GROUP scope violation: user is not linked to an employee record.',
      );
    }
    if (
      targetBranchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, targetBranchId)
    ) {
      throw new ForbiddenException(
        'GROUP scope violation: cannot write records for another branch.',
      );
    }
    if (targetEmployeeId !== scope?.employeeId) {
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
        allowedBranchIds.length > 0 &&
        !matchesBranchFilter(allowedBranchIds, target.branchId)
      ) {
        throw new ForbiddenException(
          'GROUP scope violation: target employee belongs to another branch.',
        );
      }
      const inSameGroup =
        (allowedDepartmentIds.length > 0 &&
          Boolean(target.departmentId) &&
          allowedDepartmentIds.includes(target.departmentId)) ||
        (Boolean(scope?.employeeId) && target.managerId === scope?.employeeId);
      if (!inSameGroup) {
        throw new ForbiddenException(
          'GROUP scope violation: target employee is outside your group.',
        );
      }
    }
    return;
  }

  if (!scope?.employeeId || targetEmployeeId !== scope.employeeId) {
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
  const allowedBranchIds = resolveAllowedBranchIds(scope, req);
  if (!matchesBranchFilter(allowedBranchIds, targetBranchId)) {
    throw new ForbiddenException(
      'BRANCH scope violation: cannot act on another branch.',
    );
  }
}

/**
 * Enforces TENANT / BRANCH / DEPARTMENT / TEAM / GROUP / SELF branch read scope even when
 * `requestedBranchId` is omitted (ATT-02). Non-tenant actors are always pinned to their allowed branches.
 */
export async function enforceBranchReadScope(
  service: AttendanceLeaveService,
  tenantId: string,
  user: AuthenticatedUser | undefined,
  requestedBranchId?: string,
  req?: AttendanceRequestLike,
): Promise<{
  branchId?: string;
  branchIds?: string[];
  effectiveScope: AttendanceScopeTier;
}> {
  requireActor(user);
  const effectiveScope = resolveEffectiveScope(user, req);
  if (effectiveScope === 'TENANT') {
    return {
      branchId: requestedBranchId,
      effectiveScope,
    };
  }
  const scope = await resolveActorEmployeeScope(service, tenantId, user, req);
  const allowedBranchIds = resolveAllowedBranchIds(scope, req);
  if (allowedBranchIds.length === 0) {
    throw new ForbiddenException(
      'BRANCH scope violation: user is not assigned to a branch.',
    );
  }
  if (
    requestedBranchId &&
    !matchesBranchFilter(allowedBranchIds, requestedBranchId)
  ) {
    throw new ForbiddenException(
      'BRANCH scope violation: cannot act on another branch.',
    );
  }
  return {
    ...toBranchQueryFields(allowedBranchIds, requestedBranchId),
    effectiveScope,
  };
}

function assertTargetInScopedOrg(params: {
  effectiveScope: Exclude<AttendanceScopeTier, 'TENANT' | 'SELF'>;
  actorScope: UserEmployeeScopeRecord | null;
  allowedBranchIds: readonly string[];
  allowedDepartmentIds: readonly string[];
  target: {
    branchId: string | null;
    departmentId: string | null;
    managerId: string | null;
  };
  actionLabel: string;
}): void {
  const {
    effectiveScope,
    actorScope,
    allowedBranchIds,
    allowedDepartmentIds,
    target,
    actionLabel,
  } = params;

  if (effectiveScope === 'BRANCH') {
    if (!matchesBranchFilter(allowedBranchIds, target.branchId)) {
      throw new ForbiddenException(
        `BRANCH scope violation: cannot ${actionLabel} for another branch.`,
      );
    }
    return;
  }

  if (effectiveScope === 'DEPARTMENT') {
    if (allowedDepartmentIds.length === 0) {
      throw new ForbiddenException(
        `DEPARTMENT scope violation: user has no department scope binding.`,
      );
    }
    if (
      target.branchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, target.branchId)
    ) {
      throw new ForbiddenException(
        `DEPARTMENT scope violation: cannot ${actionLabel} for another branch.`,
      );
    }
    if (
      !target.departmentId ||
      !allowedDepartmentIds.includes(target.departmentId)
    ) {
      throw new ForbiddenException(
        `DEPARTMENT scope violation: target employee is outside your department.`,
      );
    }
    return;
  }

  if (effectiveScope === 'TEAM') {
    if (!actorScope?.employeeId) {
      throw new ForbiddenException(
        `TEAM scope violation: user is not linked to an employee record.`,
      );
    }
    if (
      target.branchId &&
      allowedBranchIds.length > 0 &&
      !matchesBranchFilter(allowedBranchIds, target.branchId)
    ) {
      throw new ForbiddenException(
        `TEAM scope violation: cannot ${actionLabel} for another branch.`,
      );
    }
    if (target.managerId !== actorScope.employeeId) {
      throw new ForbiddenException(
        `TEAM scope violation: target employee is outside your direct reporting team.`,
      );
    }
    return;
  }

  // GROUP scope (department OR direct reports)
  if (!actorScope?.employeeId && allowedDepartmentIds.length === 0) {
    throw new ForbiddenException(
      `GROUP scope violation: user is not linked to an employee record.`,
    );
  }
  if (
    target.branchId &&
    allowedBranchIds.length > 0 &&
    !matchesBranchFilter(allowedBranchIds, target.branchId)
  ) {
    throw new ForbiddenException(
      `GROUP scope violation: cannot ${actionLabel} for another branch.`,
    );
  }
  const inGroup =
    (allowedDepartmentIds.length > 0 &&
      Boolean(target.departmentId) &&
      allowedDepartmentIds.includes(target.departmentId!)) ||
    (Boolean(actorScope?.employeeId) &&
      target.managerId === actorScope?.employeeId);
  if (!inGroup) {
    throw new ForbiddenException(
      `GROUP scope violation: target employee is outside your department or reporting group.`,
    );
  }
}

/**
 * Enforces BRANCH / DEPARTMENT / TEAM / GROUP / TENANT scope on leave approve & reject actions (S5-04).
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
  assertTargetInScopedOrg({
    effectiveScope,
    actorScope,
    allowedBranchIds: resolveAllowedBranchIds(actorScope, req),
    allowedDepartmentIds: resolveAllowedDepartmentIds(actorScope, req),
    target,
    actionLabel: 'approve or reject leave',
  });
}

/**
 * Enforces scope & authorization for leave cancellation (`POST /leave/requests/:leaveId/cancel`):
 * - Self-cancel is permitted on PENDING / DRAFT leave requests.
 * - Cancelling APPROVED leave (or another employee's leave) requires TENANT/BRANCH/DEPARTMENT/TEAM/GROUP scope.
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
  const managementScope: AttendanceScopeTier = resolveEffectiveScope(user, req);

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

  if (managementScope === 'SELF') {
    throw new ForbiddenException(
      isSelf
        ? 'Four-Eyes Segregation of Duties violation: employees cannot self-cancel an already APPROVED leave request.'
        : 'SELF scope violation: cannot cancel another employee leave request.',
    );
  }

  assertTargetInScopedOrg({
    effectiveScope: managementScope,
    actorScope,
    allowedBranchIds: resolveAllowedBranchIds(actorScope, req),
    allowedDepartmentIds: resolveAllowedDepartmentIds(actorScope, req),
    target,
    actionLabel: 'cancel leave',
  });
  return { allowApprovedCancel: true };
}

/**
 * Enforces BRANCH / DEPARTMENT / TEAM / GROUP / TENANT scope on attendance exception resolution (S5-14).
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
  assertTargetInScopedOrg({
    effectiveScope,
    actorScope,
    allowedBranchIds: resolveAllowedBranchIds(actorScope, req),
    allowedDepartmentIds: resolveAllowedDepartmentIds(actorScope, req),
    target,
    actionLabel: 'resolve attendance exception',
  });
}
