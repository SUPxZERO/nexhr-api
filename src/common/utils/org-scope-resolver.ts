import { ForbiddenException } from '@nestjs/common';

export type CanonicalOrgScopeTier =
  | 'SELF'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'BRANCH'
  | 'TENANT';

export type OrgScopeTierInput = CanonicalOrgScopeTier | 'GROUP';

export interface ScopeBindings {
  branchIds?: string[];
  departmentIds?: string[];
  includeSubDepts?: boolean;
}

export interface OrgScopeRbacContextLike {
  effectiveScope?: OrgScopeTierInput | null;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
  scopeBindings?: ScopeBindings | null;
}

export interface ResolvedOrgFilter {
  scope: CanonicalOrgScopeTier;
  unrestricted: boolean;
  userId?: string;
  employeeId?: string;
  managerEmployeeId?: string;
  branchIds?: string[];
  departmentIds?: string[];
  includeSubDepts?: boolean;
}

export interface OrgScopedTargetRecord {
  employeeId?: string | null;
  userId?: string | null;
  branchId?: string | null;
  departmentId?: string | null;
  managerId?: string | null;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeId(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeUuidList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || !UUID_RE.test(trimmed)) continue;
    const lower = trimmed.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Normalizes legacy `GROUP` scope onto canonical `DEPARTMENT`.
 * Defaults missing scope to `SELF` (fail-closed least privilege).
 */
export function normalizeOrgScopeTier(
  rawScope?: OrgScopeTierInput | null,
): CanonicalOrgScopeTier {
  if (!rawScope) {
    return 'SELF';
  }
  if (rawScope === 'GROUP' || rawScope === 'DEPARTMENT') {
    return 'DEPARTMENT';
  }
  if (
    rawScope === 'SELF' ||
    rawScope === 'TEAM' ||
    rawScope === 'BRANCH' ||
    rawScope === 'TENANT'
  ) {
    return rawScope;
  }
  throw new ForbiddenException(
    `Invalid RBAC org scope tier: ${String(rawScope)}`,
  );
}

/**
 * Merges multiple active `UserRole.scopeBindingsJson` payloads into a single
 * deduplicated union. Returns `null` if no bindings are configured.
 */
export function mergeScopeBindings(
  entries: ReadonlyArray<ScopeBindings | null | undefined>,
): ScopeBindings | null {
  const branchSet = new Map<string, string>();
  const deptSet = new Map<string, string>();
  let includeSubDepts = false;
  let hasAnyField = false;

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    for (const id of normalizeUuidList(entry.branchIds)) {
      const lower = id.toLowerCase();
      if (!branchSet.has(lower)) {
        branchSet.set(lower, id);
      }
      hasAnyField = true;
    }
    for (const id of normalizeUuidList(entry.departmentIds)) {
      const lower = id.toLowerCase();
      if (!deptSet.has(lower)) {
        deptSet.set(lower, id);
      }
      hasAnyField = true;
    }
    if (entry.includeSubDepts === true) {
      includeSubDepts = true;
      hasAnyField = true;
    }
  }

  if (!hasAnyField) {
    return null;
  }

  const branchIds = Array.from(branchSet.values());
  const departmentIds = Array.from(deptSet.values());

  return {
    ...(branchIds.length > 0 ? { branchIds } : {}),
    ...(departmentIds.length > 0 ? { departmentIds } : {}),
    ...(includeSubDepts ? { includeSubDepts: true } : {}),
  };
}

/**
 * Resolves a caller's RBAC context (`effectiveScope` + actor org IDs +
 * per-user `scopeBindings`) into a canonical, fail-closed org filter usable
 * across CoreHR, Attendance/Leave, Payroll, Approvals, and Global Search.
 */
export function resolveEffectiveOrgFilter(
  rbacContext: OrgScopeRbacContextLike,
): ResolvedOrgFilter {
  const scope = normalizeOrgScopeTier(rbacContext.effectiveScope);
  const actorUserId = normalizeId(rbacContext.actorUserId);
  const actorEmployeeId = normalizeId(rbacContext.actorEmployeeId);
  const actorBranchId = normalizeId(rbacContext.actorBranchId);
  const actorDepartmentId = normalizeId(rbacContext.actorDepartmentId);

  if (!actorUserId) {
    throw new ForbiddenException('Authenticated actor context is required.');
  }

  const boundBranchIds = normalizeUuidList(
    rbacContext.scopeBindings?.branchIds,
  );
  const boundDepartmentIds = normalizeUuidList(
    rbacContext.scopeBindings?.departmentIds,
  );
  const includeSubDepts = rbacContext.scopeBindings?.includeSubDepts === true;

  if (scope === 'TENANT') {
    return {
      scope: 'TENANT',
      unrestricted: true,
    };
  }

  if (scope === 'BRANCH') {
    const branchIds =
      boundBranchIds.length > 0
        ? boundBranchIds
        : actorBranchId
          ? [actorBranchId]
          : [];
    if (branchIds.length === 0) {
      throw new ForbiddenException(
        'Access denied: BRANCH-scoped actor lacks an assigned branch or branch scope binding.',
      );
    }
    return {
      scope: 'BRANCH',
      unrestricted: false,
      branchIds,
      ...(boundDepartmentIds.length > 0
        ? { departmentIds: boundDepartmentIds, includeSubDepts }
        : {}),
    };
  }

  if (scope === 'DEPARTMENT') {
    const departmentIds =
      boundDepartmentIds.length > 0
        ? boundDepartmentIds
        : actorDepartmentId
          ? [actorDepartmentId]
          : [];
    if (departmentIds.length === 0) {
      throw new ForbiddenException(
        'Access denied: DEPARTMENT-scoped actor lacks an assigned department or department scope binding.',
      );
    }
    const branchIds =
      boundBranchIds.length > 0
        ? boundBranchIds
        : actorBranchId
          ? [actorBranchId]
          : undefined;
    return {
      scope: 'DEPARTMENT',
      unrestricted: false,
      departmentIds,
      includeSubDepts,
      ...(branchIds ? { branchIds } : {}),
      ...(actorEmployeeId ? { managerEmployeeId: actorEmployeeId } : {}),
    };
  }

  if (scope === 'TEAM') {
    if (!actorEmployeeId && boundDepartmentIds.length === 0) {
      throw new ForbiddenException(
        'Access denied: TEAM-scoped actor lacks an employee record or department scope binding.',
      );
    }
    return {
      scope: 'TEAM',
      unrestricted: false,
      ...(actorEmployeeId
        ? { employeeId: actorEmployeeId, managerEmployeeId: actorEmployeeId }
        : {}),
      ...(boundDepartmentIds.length > 0
        ? { departmentIds: boundDepartmentIds, includeSubDepts }
        : actorDepartmentId
          ? { departmentIds: [actorDepartmentId], includeSubDepts }
          : {}),
      ...(boundBranchIds.length > 0
        ? { branchIds: boundBranchIds }
        : actorBranchId
          ? { branchIds: [actorBranchId] }
          : {}),
    };
  }

  // SELF scope
  return {
    scope: 'SELF',
    unrestricted: false,
    userId: actorUserId,
    ...(actorEmployeeId ? { employeeId: actorEmployeeId } : {}),
    ...(actorBranchId ? { branchIds: [actorBranchId] } : {}),
    ...(actorDepartmentId ? { departmentIds: [actorDepartmentId] } : {}),
  };
}

/**
 * Pure predicate checking whether a single target record falls inside a
 * resolved org filter (case-insensitive UUID comparison).
 */
export function isRecordInOrgScope(
  filter: ResolvedOrgFilter,
  target: OrgScopedTargetRecord,
): boolean {
  if (filter.unrestricted || filter.scope === 'TENANT') {
    return true;
  }

  const eq = (a?: string | null, b?: string | null): boolean =>
    Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
  const inList = (list: string[] | undefined, value?: string | null): boolean =>
    Boolean(
      list &&
        list.length > 0 &&
        value &&
        list.some((item) => eq(item, value)),
    );

  if (filter.scope === 'SELF') {
    return (
      eq(filter.employeeId, target.employeeId) ||
      eq(filter.userId, target.userId)
    );
  }

  if (filter.scope === 'BRANCH') {
    const branchMatch = inList(filter.branchIds, target.branchId);
    if (!branchMatch) {
      return false;
    }
    if (filter.departmentIds && filter.departmentIds.length > 0) {
      return inList(filter.departmentIds, target.departmentId);
    }
    return true;
  }

  if (filter.scope === 'DEPARTMENT') {
    if (
      filter.branchIds &&
      filter.branchIds.length > 0 &&
      target.branchId &&
      !inList(filter.branchIds, target.branchId)
    ) {
      return false;
    }
    return (
      inList(filter.departmentIds, target.departmentId) ||
      eq(filter.managerEmployeeId, target.managerId)
    );
  }

  // TEAM scope: self OR direct report (managerId === actorEmployeeId)
  return (
    eq(filter.employeeId, target.employeeId) ||
    eq(filter.managerEmployeeId, target.managerId)
  );
}
