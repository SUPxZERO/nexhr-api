import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type {
  ActiveUserRoleRecord,
  IAuthRbacRepository,
  RoleGrantRecord,
  RoleRecord,
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import { DynamicRbacEngineService } from './dynamic-rbac-engine.service';
import { RbacManagementService } from './rbac-management.service';
import { RbacSafetyGuardService } from './rbac-safety-guard.service';

describe('RbacManagementService (RBAC Studio + Safety Rails + Simulator)', () => {
  const tenantId = '00000000-0000-0000-0000-0000000000a1';
  const ownerUserId = '00000000-0000-0000-0000-0000000000b1';
  const hrUserId = '00000000-0000-0000-0000-0000000000b2';
  const staffUserId = '00000000-0000-0000-0000-0000000000b3';
  const ownerRoleId = '00000000-0000-0000-0000-0000000000c1';
  const hrRoleId = '00000000-0000-0000-0000-0000000000c2';
  const branchMgrRoleId = '00000000-0000-0000-0000-0000000000c3';
  const branchValid = '00000000-0000-0000-0000-0000000000d1';
  const branchForeign = '00000000-0000-0000-0000-0000000000d9';

  function createFixture() {
    const roles: RoleRecord[] = [
      {
        roleId: ownerRoleId,
        tenantId,
        roleName: 'OWNER',
        displayNameKh: 'ម្ចាស់ក្រុមហ៊ុន',
        permissionStrings: ['*:*'],
        roleVersion: 1,
        version: 1,
        isSystemDefault: true,
        presetKey: 'OWNER',
      },
      {
        roleId: hrRoleId,
        tenantId,
        roleName: 'HR_ADMIN',
        displayNameKh: 'ប្រធានធនធានមនុស្ស',
        permissionStrings: ['core-hr:employees:read', 'rbac:grants:write'],
        roleVersion: 1,
        version: 1,
        isSystemDefault: true,
        presetKey: 'HR_ADMIN',
      },
      {
        roleId: branchMgrRoleId,
        tenantId,
        roleName: 'BRANCH_MANAGER',
        displayNameKh: 'ប្រធានសាខា',
        permissionStrings: ['core-hr:employees:read'],
        roleVersion: 1,
        version: 1,
        isSystemDefault: true,
        presetKey: 'BRANCH_MANAGER',
      },
    ];

    const grantsByRole: Record<string, RoleGrantRecord[]> = {
      [ownerRoleId]: [
        {
          grantId: 'g-owner',
          tenantId,
          roleId: ownerRoleId,
          effect: 'ALLOW',
          permissionTarget: '*:*',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 1,
        },
        {
          grantId: 'g-owner-pay',
          tenantId,
          roleId: ownerRoleId,
          effect: 'ALLOW',
          permissionTarget: 'payroll:cycles:approve',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 2,
        },
      ],
      [hrRoleId]: [
        {
          grantId: 'g-hr-emp',
          tenantId,
          roleId: hrRoleId,
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 1,
        },
        {
          grantId: 'g-hr-rbac',
          tenantId,
          roleId: hrRoleId,
          effect: 'ALLOW',
          permissionTarget: 'rbac:grants:write',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 2,
        },
        {
          grantId: 'g-hr-deny-pay',
          tenantId,
          roleId: hrRoleId,
          effect: 'DENY',
          permissionTarget: 'payroll:cycles:approve',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 3,
        },
      ],
      [branchMgrRoleId]: [
        {
          grantId: 'g-bm-emp',
          tenantId,
          roleId: branchMgrRoleId,
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'BRANCH',
          conditionsJson: null,
          version: 1,
        },
      ],
    };

    const userRolesMap: Record<string, ActiveUserRoleRecord[]> = {
      [ownerUserId]: [
        {
          userRoleId: 'ur-owner',
          tenantId,
          membershipId: 'm-owner',
          roleId: ownerRoleId,
          roleName: 'OWNER',
          roleVersion: 1,
          isSystemDefault: true,
          permissionStrings: ['*:*'],
          assignedAt: new Date(),
        },
      ],
      [hrUserId]: [
        {
          userRoleId: 'ur-hr',
          tenantId,
          membershipId: 'm-hr',
          roleId: hrRoleId,
          roleName: 'HR_ADMIN',
          roleVersion: 1,
          isSystemDefault: true,
          permissionStrings: ['core-hr:employees:read', 'rbac:grants:write'],
          assignedAt: new Date(),
        },
      ],
      [staffUserId]: [
        {
          userRoleId: 'ur-staff',
          tenantId,
          membershipId: 'm-staff',
          roleId: branchMgrRoleId,
          roleName: 'BRANCH_MANAGER',
          roleVersion: 1,
          isSystemDefault: true,
          permissionStrings: ['core-hr:employees:read'],
          scopeBindingsJson: { branchIds: [branchValid] },
          assignedAt: new Date(),
        },
      ],
    };

    let rbacVersion = 1;
    const repo: IAuthRbacRepository = {
      findActiveUserRoles: vi
        .fn()
        .mockImplementation(async (_t, u) => userRolesMap[u] ?? []),
      findRoleGrants: vi
        .fn()
        .mockImplementation(async (_t, ids: string[]) =>
          ids.flatMap((id) => grantsByRole[id] ?? []),
        ),
      listRoles: vi.fn().mockResolvedValue(roles),
      findRoleById: vi
        .fn()
        .mockImplementation(async (_t, id: string) =>
          roles.find((r) => r.roleId === id) ?? null,
        ),
      createRole: vi
        .fn()
        .mockImplementation(async (t, roleName, permissionStrings, opts) => ({
          roleId: '00000000-0000-0000-0000-0000000000c9',
          tenantId: t,
          roleName,
          displayNameKh: opts?.displayNameKh ?? null,
          descriptionEn: opts?.descriptionEn ?? null,
          descriptionKh: opts?.descriptionKh ?? null,
          landingRoute: opts?.landingRoute ?? null,
          presetKey: opts?.presetKey ?? null,
          permissionStrings,
          roleVersion: 1,
          version: 1,
          isSystemDefault: false,
          grants: [],
        })),
      updateRoleMetadata: vi
        .fn()
        .mockImplementation(async (_t, id: string, input) => ({
          ...roles.find((r) => r.roleId === id)!,
          ...input,
          version: 2,
        })),
      deleteRole: vi.fn().mockResolvedValue(undefined),
      countRoleAssignments: vi.fn().mockResolvedValue(0),
      countActiveOwners: vi.fn().mockResolvedValue(0),
      validateScopeBindingIds: vi
        .fn()
        .mockImplementation(async (_t, branchIds: string[], deptIds: string[]) => ({
          validBranchIds: branchIds.filter((b) => b === branchValid),
          validDepartmentIds: deptIds,
          invalidBranchIds: branchIds.filter((b) => b !== branchValid),
          invalidDepartmentIds: [],
        })),
      assignUserRolesAtomic: vi
        .fn()
        .mockImplementation(async ({ roles: entries }) =>
          entries.map(
            (e: { roleId: string; scopeBindingsJson?: unknown }, idx: number) => ({
              userRoleId: `ur-new-${idx}`,
              roleId: e.roleId,
              roleName:
                roles.find((r) => r.roleId === e.roleId)?.roleName ?? 'CUSTOM',
              displayNameKh: null,
              isSystemDefault: true,
              scopeBindingsJson: e.scopeBindingsJson ?? null,
              assignedAt: new Date(),
            }),
          ),
        ),
      replaceRoleGrants: vi
        .fn()
        .mockImplementation(async (t, roleId, grants) =>
          grants.map((g: Record<string, unknown>, i: number) => ({
            grantId: `g-reset-${i}`,
            tenantId: t,
            roleId,
            ...g,
            conditionsJson: g.conditionsJson ?? null,
            version: i + 1,
          })),
        ),
      savePermissionDenial: vi.fn().mockResolvedValue(undefined),
      logSecurityEvent: vi.fn().mockResolvedValue(undefined),
      getTenantRoleVersion: vi.fn().mockImplementation(async () => rbacVersion),
      incrementTenantRoleVersion: vi.fn().mockImplementation(async () => {
        rbacVersion += 1;
        return rbacVersion;
      }),
      listBreakGlassLeases: vi.fn().mockResolvedValue([]),
      findBreakGlassLeaseById: vi.fn().mockResolvedValue(null),
      createBreakGlassLease: vi.fn(),
      approveBreakGlassLease: vi.fn(),
      listUserMemberships: vi.fn().mockResolvedValue([]),
      findUserAccountByEmail: vi.fn().mockResolvedValue(null),
      findUserAccountById: vi.fn().mockResolvedValue(null),
      incrementUserTokenVersion: vi.fn().mockResolvedValue(1),
      updateUserTotpSecret: vi.fn().mockResolvedValue(undefined),
      updateUserWebAuthnCredentials: vi.fn().mockResolvedValue(undefined),
      updateUserPasswordHash: vi.fn().mockResolvedValue(undefined),
      createUserSession: vi.fn(),
      findSessionById: vi.fn().mockResolvedValue(null),
      findActiveSessionById: vi.fn().mockResolvedValue(null),
      updateSessionActiveTenant: vi.fn().mockResolvedValue(undefined),
      revokeSession: vi.fn().mockResolvedValue(undefined),
      revokeSessionFamily: vi.fn().mockResolvedValue([]),
      saveEphemeralEntry: vi.fn().mockResolvedValue(undefined),
      consumeEphemeralEntry: vi.fn().mockResolvedValue(null),
    };

    const dynamicRbac = new DynamicRbacEngineService(repo);
    const safetyGuard = new RbacSafetyGuardService(repo);
    const service = new RbacManagementService(repo, dynamicRbac, safetyGuard);
    return { repo, service };
  }

  it('enforces PRM-13, non-OWNER self-edit block, cross-tenant scopeBindings rejection, and Last-Owner lockout on assignUserRoles', async () => {
    const { repo, service } = createFixture();

    // 1. Non-OWNER cannot edit their own role assignments
    await expect(
      service.assignUserRoles(
        tenantId,
        hrUserId,
        [{ roleId: branchMgrRoleId }],
        hrUserId,
      ),
    ).rejects.toThrow(ForbiddenException);

    // 2. Non-OWNER cannot assign OWNER role to anyone
    await expect(
      service.assignUserRoles(
        tenantId,
        staffUserId,
        [{ roleId: ownerRoleId }],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // 3. Non-OWNER cannot modify an existing OWNER user's roles
    await expect(
      service.assignUserRoles(
        tenantId,
        ownerUserId,
        [{ roleId: branchMgrRoleId }],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // 4. Cross-tenant / invalid branchId in scopeBindingsJson rejected with 400
    await expect(
      service.assignUserRoles(
        tenantId,
        staffUserId,
        [
          {
            roleId: branchMgrRoleId,
            scopeBindingsJson: { branchIds: [branchValid, branchForeign] },
          },
        ],
        ownerUserId,
      ),
    ).rejects.toThrow(BadRequestException);

    // 5. Even OWNER cannot remove the LAST active OWNER (LAST_OWNER_LOCKOUT -> 409)
    await expect(
      service.assignUserRoles(
        tenantId,
        ownerUserId,
        [{ roleId: branchMgrRoleId }],
        ownerUserId,
      ),
    ).rejects.toThrow(ConflictException);

    // 6. Valid HR_ADMIN assigning subset BRANCH_MANAGER with valid tenant branchId succeeds & bumps rbacVersion
    const result = await service.assignUserRoles(
      tenantId,
      staffUserId,
      [
        {
          roleId: branchMgrRoleId,
          scopeBindingsJson: { branchIds: [branchValid] },
        },
      ],
      hrUserId,
    );
    expect(result.rbacVersion).toBe(2);
    expect(result.roles).toHaveLength(1);
    expect(repo.assignUserRolesAtomic).toHaveBeenCalledTimes(1);
  });

  it('clones roles under PRM-13 and resets preset-backed roles cleanly without mutating OWNER', async () => {
    const { repo, service } = createFixture();

    // Non-OWNER HR_ADMIN cannot clone OWNER role (PRM-13 ceiling)
    await expect(
      service.cloneRole(
        tenantId,
        ownerRoleId,
        { roleName: 'SHADOW_OWNER' },
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // Cloning into a reserved system role name is blocked
    await expect(
      service.cloneRole(
        tenantId,
        branchMgrRoleId,
        { roleName: 'HR_ADMIN' },
        ownerUserId,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Valid clone by HR_ADMIN of subset role succeeds
    const cloned = await service.cloneRole(
      tenantId,
      branchMgrRoleId,
      { roleName: 'REGIONAL_MANAGER', displayNameKh: 'ប្រធានតំបន់' },
      hrUserId,
    );
    expect(cloned.roleName).toBe('REGIONAL_MANAGER');

    // OWNER cannot be reset
    await expect(
      service.resetRoleToDefault(tenantId, ownerRoleId, ownerUserId),
    ).rejects.toThrow(ForbiddenException);

    // OWNER resetting BRANCH_MANAGER restores built-in preset grants
    const reset = await service.resetRoleToDefault(
      tenantId,
      branchMgrRoleId,
      ownerUserId,
    );
    expect(reset.grants.length).toBeGreaterThan(5);
    expect(repo.replaceRoleGrants).toHaveBeenCalledTimes(1);
  });

  it('runs zero-mutation simulation returning effectivePermissions, 3-Pack piiTiers, visibleRoutes, and respecting ADM-15 & DENY', async () => {
    const { repo, service } = createFixture();

    const sim = await service.simulateAccess(tenantId, {
      draftGrants: [
        { effect: 'ALLOW', permissionTarget: 'core-hr:*', scopeTier: 'BRANCH' },
        { effect: 'ALLOW', permissionTarget: 'core-hr:pii:bank:read', scopeTier: 'BRANCH' },
        { effect: 'ALLOW', permissionTarget: 'payroll:payslips:read', scopeTier: 'SELF' },
        { effect: 'DENY', permissionTarget: 'core-hr:employees:offboard', scopeTier: 'TENANT' },
      ],
      draftScopeBindings: { branchIds: [branchValid] },
    });

    // Zero mutations performed
    expect(repo.replaceRoleGrants).not.toHaveBeenCalled();
    expect(repo.incrementTenantRoleVersion).not.toHaveBeenCalled();

    // Wildcard core-hr:* MUST NOT unlock Sensitive core-hr:salary:read (ADM-15)
    expect(sim.effectivePermissions).not.toContain('core-hr:salary:read');
    // Explicit core-hr:pii:bank:read unlocks identityBanking ONLY (SELF payslip does NOT unlock compensationPayroll)
    expect(sim.piiTiers).toEqual({
      identityBanking: true,
      compensationPayroll: false,
    });
    expect(sim.scopeBindings).toEqual({ branchIds: [branchValid] });
    expect(sim.summary.deniedActions).toBeGreaterThanOrEqual(1);
    expect(sim.visibleRoutes).toContain('/employees');
  });

  it('returns the hierarchical FeatureRegistry catalog with presets and 3-Pack PII tiers', () => {
    const { service } = createFixture();
    const catalog = service.getCatalog();
    expect(catalog.modules.length).toBeGreaterThan(5);
    expect(catalog.tree.length).toBeGreaterThan(5);
    expect(catalog.presets.some((p) => p.key === 'OWNER')).toBe(true);
    expect(catalog.piiTiers).toEqual([
      'BASIC_DIRECTORY',
      'IDENTITY_BANKING',
      'COMPENSATION_PAYROLL',
    ]);
  });
});
