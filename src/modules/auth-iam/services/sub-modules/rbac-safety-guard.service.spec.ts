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
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import { RbacSafetyGuardService } from './rbac-safety-guard.service';

function makeRepo(overrides?: {
  activeRoles?: ActiveUserRoleRecord[];
  activeOwners?: number;
}): IAuthRbacRepository {
  return {
    findActiveUserRoles: vi.fn().mockResolvedValue(overrides?.activeRoles ?? []),
    findRoleGrants: vi.fn().mockResolvedValue([]),
    listRoles: vi.fn().mockResolvedValue([]),
    createRole: vi.fn(),
    replaceRoleGrants: vi.fn(),
    countActiveOwners: vi.fn().mockResolvedValue(overrides?.activeOwners ?? 0),
    savePermissionDenial: vi.fn().mockResolvedValue(undefined),
    logSecurityEvent: vi.fn().mockResolvedValue(undefined),
    getTenantRoleVersion: vi.fn().mockResolvedValue(1),
    incrementTenantRoleVersion: vi.fn().mockResolvedValue(2),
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
}

describe('RbacSafetyGuardService', () => {
  const tenantId = '00000000-0000-0000-0000-0000000000a1';
  const ownerUserId = '00000000-0000-0000-0000-0000000000b1';
  const ownerRoleId = '00000000-0000-0000-0000-0000000000c1';
  const hrRoleId = '00000000-0000-0000-0000-0000000000c2';

  const ownerRole: ActiveUserRoleRecord = {
    userRoleId: 'ur-1',
    tenantId,
    membershipId: 'm-1',
    roleId: ownerRoleId,
    roleName: 'OWNER',
    roleVersion: 1,
    isSystemDefault: true,
    permissionStrings: ['*:*'],
    assignedAt: new Date(),
  };

  it('blocks removing the last active OWNER with ConflictException LAST_OWNER_LOCKOUT and logs WORM audit', async () => {
    const repo = makeRepo({ activeRoles: [ownerRole], activeOwners: 0 });
    const guard = new RbacSafetyGuardService(repo);

    await expect(
      guard.assertNotRemovingLastOwner({
        tenantId,
        targetUserId: ownerUserId,
        actorUserId: ownerUserId,
        nextRoleIds: [hrRoleId],
      }),
    ).rejects.toThrow(ConflictException);

    expect(repo.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        action: 'RBAC_LAST_OWNER_LOCKOUT_BLOCKED',
      }),
    );

    // Retaining OWNER in nextRoleIds succeeds even with 0 other owners
    await expect(
      guard.assertNotRemovingLastOwner({
        tenantId,
        targetUserId: ownerUserId,
        nextRoleIds: [ownerRoleId, hrRoleId],
      }),
    ).resolves.toBeUndefined();

    // Removing OWNER when another active OWNER exists (>= 1) succeeds
    const multiOwnerRepo = makeRepo({ activeRoles: [ownerRole], activeOwners: 1 });
    await expect(
      new RbacSafetyGuardService(multiOwnerRepo).assertNotRemovingLastOwner({
        tenantId,
        targetUserId: ownerUserId,
        nextRoleIds: [hrRoleId],
      }),
    ).resolves.toBeUndefined();
  });

  it('blocks non-OWNER from stripping own rbac:grants:write or rbac:roles:write (SELF_RBAC_LOCKOUT)', () => {
    const guard = new RbacSafetyGuardService(makeRepo());
    const hrRole: ActiveUserRoleRecord = {
      userRoleId: 'ur-hr',
      tenantId,
      membershipId: 'm-hr',
      roleId: hrRoleId,
      roleName: 'HR_ADMIN',
      roleVersion: 1,
      isSystemDefault: true,
      permissionStrings: ['rbac:grants:write', 'rbac:roles:write'],
      assignedAt: new Date(),
    };
    const hrGrants: RoleGrantRecord[] = [
      {
        grantId: 'g-1',
        tenantId,
        roleId: hrRoleId,
        effect: 'ALLOW',
        permissionTarget: 'rbac:grants:write',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 1,
      },
      {
        grantId: 'g-2',
        tenantId,
        roleId: hrRoleId,
        effect: 'ALLOW',
        permissionTarget: 'rbac:roles:write',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 2,
      },
    ];

    // Stripping rbac:grants:write from own role -> blocked
    expect(() =>
      guard.assertNotSelfStrippingRbac({
        callerRoles: [hrRole],
        callerGrants: hrGrants,
        targetRoleId: hrRoleId,
        nextGrants: [
          {
            effect: 'ALLOW',
            permissionTarget: 'rbac:roles:write',
            scopeTier: 'TENANT',
          },
        ],
      }),
    ).toThrow(/SELF_RBAC_LOCKOUT/);

    // Retaining both critical grants -> allowed
    expect(() =>
      guard.assertNotSelfStrippingRbac({
        callerRoles: [hrRole],
        callerGrants: hrGrants,
        targetRoleId: hrRoleId,
        nextGrants: [
          {
            effect: 'ALLOW',
            permissionTarget: 'rbac:grants:write',
            scopeTier: 'TENANT',
          },
          {
            effect: 'ALLOW',
            permissionTarget: 'rbac:roles:write',
            scopeTier: 'TENANT',
          },
        ],
      }),
    ).not.toThrow();

    // System OWNER editing another role -> allowed
    expect(() =>
      guard.assertNotSelfStrippingRbac({
        callerRoles: [ownerRole],
        callerGrants: hrGrants,
        targetRoleId: hrRoleId,
        nextGrants: [],
      }),
    ).not.toThrow();
  });

  it('blocks deleting system-default roles or in-use custom roles', () => {
    const guard = new RbacSafetyGuardService(makeRepo());

    expect(() =>
      guard.assertRoleDeletable(
        { roleId: hrRoleId, roleName: 'HR_ADMIN', isSystemDefault: true },
        0,
      ),
    ).toThrow(ForbiddenException);

    expect(() =>
      guard.assertRoleDeletable(
        { roleId: hrRoleId, roleName: 'CUSTOM_OPS', isSystemDefault: false },
        2,
      ),
    ).toThrow(ConflictException);

    expect(() =>
      guard.assertRoleDeletable(
        { roleId: hrRoleId, roleName: 'CUSTOM_OPS', isSystemDefault: false },
        0,
      ),
    ).not.toThrow();
  });

  it('strictly validates scopeBindingsJson shape, UUIDs, unknown keys, and prototype pollution', () => {
    const guard = new RbacSafetyGuardService(makeRepo());
    const b1 = '00000000-0000-0000-0000-0000000000b1';
    const d1 = '00000000-0000-0000-0000-0000000000d1';

    expect(guard.validateScopeBindingsShape(null)).toBeNull();
    expect(guard.validateScopeBindingsShape({})).toBeNull();
    expect(
      guard.validateScopeBindingsShape({
        branchIds: [b1, b1.toUpperCase()],
        departmentIds: [d1],
        includeSubDepts: true,
      }),
    ).toEqual({
      branchIds: [b1],
      departmentIds: [d1],
      includeSubDepts: true,
    });

    expect(() =>
      guard.validateScopeBindingsShape({ branchIds: ['not-a-uuid'] }),
    ).toThrow(BadRequestException);
    expect(() =>
      guard.validateScopeBindingsShape({ unknownKey: true }),
    ).toThrow(BadRequestException);
    expect(() =>
      guard.validateScopeBindingsShape(
        JSON.parse('{"__proto__":{"polluted":true}}'),
      ),
    ).toThrow(ForbiddenException);
  });
});
