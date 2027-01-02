import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  isRecordInOrgScope,
  mergeScopeBindings,
  normalizeOrgScopeTier,
  resolveEffectiveOrgFilter,
} from './org-scope-resolver';

describe('org-scope-resolver (5-Tier Org Scope + Scope Bindings)', () => {
  const userId = '00000000-0000-0000-0000-0000000000u1'.replace('u', 'a');
  const empId = '00000000-0000-0000-0000-0000000000e1';
  const branchA = '00000000-0000-0000-0000-0000000000b1';
  const branchB = '00000000-0000-0000-0000-0000000000b2';
  const branchC = '00000000-0000-0000-0000-0000000000b3';
  const deptA = '00000000-0000-0000-0000-0000000000d1';
  const deptB = '00000000-0000-0000-0000-0000000000d2';

  it('normalizes legacy GROUP onto DEPARTMENT, defaults missing to SELF, and rejects invalid scopes', () => {
    expect(normalizeOrgScopeTier('GROUP')).toBe('DEPARTMENT');
    expect(normalizeOrgScopeTier('DEPARTMENT')).toBe('DEPARTMENT');
    expect(normalizeOrgScopeTier('TEAM')).toBe('TEAM');
    expect(normalizeOrgScopeTier('BRANCH')).toBe('BRANCH');
    expect(normalizeOrgScopeTier('TENANT')).toBe('TENANT');
    expect(normalizeOrgScopeTier(null)).toBe('SELF');
    expect(normalizeOrgScopeTier(undefined)).toBe('SELF');
    expect(() =>
      normalizeOrgScopeTier('GLOBAL' as unknown as 'TENANT'),
    ).toThrow(ForbiddenException);
  });

  it('merges and deduplicates multi-role scopeBindingsJson payloads case-insensitively', () => {
    expect(mergeScopeBindings([null, undefined, {}])).toBeNull();

    const merged = mergeScopeBindings([
      { branchIds: [branchA, 'not-a-uuid'], includeSubDepts: false },
      {
        branchIds: [branchA.toUpperCase(), branchB],
        departmentIds: [deptA],
        includeSubDepts: true,
      },
      { departmentIds: [deptB, deptA.toUpperCase()] },
    ]);

    expect(merged).toEqual({
      branchIds: [branchA, branchB],
      departmentIds: [deptA, deptB],
      includeSubDepts: true,
    });
  });

  it('resolves TENANT as unrestricted and SELF strictly to actor identity', () => {
    const tenantFilter = resolveEffectiveOrgFilter({
      effectiveScope: 'TENANT',
      actorUserId: userId,
      actorEmployeeId: empId,
      actorBranchId: branchA,
      actorDepartmentId: deptA,
    });
    expect(tenantFilter).toEqual({ scope: 'TENANT', unrestricted: true });
    expect(isRecordInOrgScope(tenantFilter, { branchId: branchC })).toBe(true);

    const selfFilter = resolveEffectiveOrgFilter({
      effectiveScope: 'SELF',
      actorUserId: userId,
      actorEmployeeId: empId,
      actorBranchId: branchA,
      actorDepartmentId: deptA,
    });
    expect(selfFilter.scope).toBe('SELF');
    expect(selfFilter.unrestricted).toBe(false);
    expect(isRecordInOrgScope(selfFilter, { employeeId: empId })).toBe(true);
    expect(isRecordInOrgScope(selfFilter, { userId })).toBe(true);
    expect(
      isRecordInOrgScope(selfFilter, {
        employeeId: '00000000-0000-0000-0000-0000000000e9',
        branchId: branchA,
      }),
    ).toBe(false);
  });

  it('resolves TEAM scope to self OR direct reports and fails closed without employee/dept binding', () => {
    const teamFilter = resolveEffectiveOrgFilter({
      effectiveScope: 'TEAM',
      actorUserId: userId,
      actorEmployeeId: empId,
      actorBranchId: branchA,
      actorDepartmentId: deptA,
    });
    expect(teamFilter.scope).toBe('TEAM');
    expect(isRecordInOrgScope(teamFilter, { employeeId: empId })).toBe(true);
    expect(isRecordInOrgScope(teamFilter, { managerId: empId })).toBe(true);
    expect(
      isRecordInOrgScope(teamFilter, {
        employeeId: '00000000-0000-0000-0000-0000000000e2',
        managerId: '00000000-0000-0000-0000-0000000000e9',
        departmentId: deptA,
      }),
    ).toBe(false);

    expect(() =>
      resolveEffectiveOrgFilter({
        effectiveScope: 'TEAM',
        actorUserId: userId,
        actorEmployeeId: null,
        actorBranchId: branchA,
        actorDepartmentId: null,
      }),
    ).toThrow(ForbiddenException);
  });

  it('resolves DEPARTMENT (and legacy GROUP) using scopeBindings or actor department and fails closed when unbound', () => {
    const deptFilter = resolveEffectiveOrgFilter({
      effectiveScope: 'GROUP',
      actorUserId: userId,
      actorEmployeeId: empId,
      actorBranchId: branchA,
      actorDepartmentId: deptA,
      scopeBindings: { departmentIds: [deptA, deptB], includeSubDepts: true },
    });
    expect(deptFilter.scope).toBe('DEPARTMENT');
    expect(deptFilter.departmentIds).toEqual([deptA, deptB]);
    expect(deptFilter.includeSubDepts).toBe(true);
    expect(
      isRecordInOrgScope(deptFilter, { branchId: branchA, departmentId: deptB }),
    ).toBe(true);
    expect(
      isRecordInOrgScope(deptFilter, { branchId: branchC, departmentId: deptB }),
    ).toBe(false);

    expect(() =>
      resolveEffectiveOrgFilter({
        effectiveScope: 'DEPARTMENT',
        actorUserId: userId,
        actorEmployeeId: empId,
        actorBranchId: branchA,
        actorDepartmentId: null,
      }),
    ).toThrow(ForbiddenException);
  });

  it('resolves multi-branch scopeBindings on BRANCH scope and fails closed when actor lacks branch & binding', () => {
    const branchFilter = resolveEffectiveOrgFilter({
      effectiveScope: 'BRANCH',
      actorUserId: userId,
      actorEmployeeId: empId,
      actorBranchId: branchA,
      actorDepartmentId: deptA,
      scopeBindings: { branchIds: [branchA, branchB] },
    });
    expect(branchFilter.scope).toBe('BRANCH');
    expect(branchFilter.branchIds).toEqual([branchA, branchB]);
    expect(isRecordInOrgScope(branchFilter, { branchId: branchB })).toBe(true);
    expect(isRecordInOrgScope(branchFilter, { branchId: branchC })).toBe(false);

    expect(() =>
      resolveEffectiveOrgFilter({
        effectiveScope: 'BRANCH',
        actorUserId: userId,
        actorEmployeeId: empId,
        actorBranchId: null,
        actorDepartmentId: deptA,
      }),
    ).toThrow(ForbiddenException);
  });
});
