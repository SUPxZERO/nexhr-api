import { ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type {
  ActiveUserRoleRecord,
  BreakGlassLeaseRecord,
  IAuthRbacRepository,
  RoleGrantRecord,
  ScopeTierType,
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import {
  DynamicRbacEngineService,
  evaluateConditionsJson,
  matchesPermissionPattern,
} from './dynamic-rbac-engine.service';

function makeRepo(overrides?: {
  roles?: ActiveUserRoleRecord[];
  grants?: RoleGrantRecord[];
  leases?: BreakGlassLeaseRecord[];
  roleVersion?: number;
}): IAuthRbacRepository {
  return {
    findActiveUserRoles: vi.fn().mockResolvedValue(overrides?.roles ?? []),
    findRoleGrants: vi.fn().mockResolvedValue(overrides?.grants ?? []),
    listRoles: vi.fn().mockResolvedValue([]),
    createRole: vi.fn(),
    replaceRoleGrants: vi.fn(),
    savePermissionDenial: vi.fn().mockResolvedValue(undefined),
    logSecurityEvent: vi.fn().mockResolvedValue(undefined),
    getTenantRoleVersion: vi.fn().mockResolvedValue(overrides?.roleVersion ?? 1),
    incrementTenantRoleVersion: vi.fn().mockResolvedValue(2),
    listBreakGlassLeases: vi.fn().mockResolvedValue(overrides?.leases ?? []),
    findBreakGlassLeaseById: vi.fn().mockResolvedValue(null),
    findActiveBreakGlassLeasesForUser: vi
      .fn()
      .mockResolvedValue(overrides?.leases ?? []),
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

describe('DynamicRbacEngineService (Wave 2 Hardening)', () => {
  const tenantId = '00000000-0000-0000-0000-0000000000a1';
  const otherTenantId = '00000000-0000-0000-0000-0000000000a2';
  const userId = '00000000-0000-0000-0000-0000000000b1';
  const otherUserId = '00000000-0000-0000-0000-0000000000b2';

  const baseRole: ActiveUserRoleRecord = {
    userRoleId: 'ur-1',
    tenantId,
    membershipId: 'm-1',
    roleId: 'r-1',
    roleName: 'BRANCH_MANAGER',
    roleVersion: 1,
    permissionStrings: [],
    assignedAt: new Date(),
  };

  it('fails closed on empty/invalid tenantId, userId, permissionTarget, or invalid requestedScope', async () => {
    const repo = makeRepo({
      roles: [baseRole],
      grants: [
        {
          grantId: 'g-1',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 1,
        },
      ],
    });
    const engine = new DynamicRbacEngineService(repo);

    for (const badReq of [
      {
        tenantId: '   ',
        userId,
        permissionTarget: 'core-hr:employees:read',
        requestedScope: 'SELF' as ScopeTierType,
      },
      {
        tenantId,
        userId: '',
        permissionTarget: 'core-hr:employees:read',
        requestedScope: 'SELF' as ScopeTierType,
      },
      {
        tenantId,
        userId,
        permissionTarget: '   ',
        requestedScope: 'SELF' as ScopeTierType,
      },
      {
        tenantId,
        userId,
        permissionTarget: 'core-hr:employees:read',
        requestedScope: 'GLOBAL' as unknown as ScopeTierType,
      },
    ]) {
      const res = await engine.evaluatePermission(badReq);
      expect(res.allowed).toBe(false);
      expect(res.decisionCode).toBe('DENIED_NO_MATCHING_GRANT');
    }

    expect(repo.findActiveUserRoles).not.toHaveBeenCalled();
  });

  it('fails closed in evaluateConditionsJson on missing keys, empty/unknown operators, and malformed notIn', () => {
    expect(evaluateConditionsJson({ branchId: { neq: 'B2' } }, {})).toBe(false);
    expect(evaluateConditionsJson({ branchId: { notIn: ['B2'] } }, {})).toBe(
      false,
    );
    expect(
      evaluateConditionsJson({ branchId: { notIn: 'B2' } }, { branchId: 'B1' }),
    ).toBe(false);
    expect(evaluateConditionsJson({ branchId: {} }, { branchId: 'B1' })).toBe(
      false,
    );
    expect(
      evaluateConditionsJson({ branchId: { regex: '.*' } }, { branchId: 'B1' }),
    ).toBe(false);
    expect(
      evaluateConditionsJson({ branchId: { notIn: ['B2'] } }, { branchId: 'B1' }),
    ).toBe(true);
  });

  it('rejects empty patterns/targets in matchesPermissionPattern', () => {
    expect(matchesPermissionPattern('', 'core-hr:employees:read')).toBe(false);
    expect(matchesPermissionPattern('core-hr:employees:read', '   ')).toBe(
      false,
    );
    expect(
      matchesPermissionPattern(' core-hr:* ', ' core-hr:employees:read '),
    ).toBe(true);
  });

  it('suppresses wildcard-matched DENY grants and break-glass scopes in getEffectivePermissions', async () => {
    const repo = makeRepo({
      roles: [baseRole],
      grants: [
        {
          grantId: 'g-allow',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'payroll:cycles:read',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 1,
        },
        {
          grantId: 'g-allow-hr',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'BRANCH',
          conditionsJson: null,
          version: 2,
        },
        {
          grantId: 'g-deny-wild',
          tenantId,
          roleId: 'r-1',
          effect: 'DENY',
          permissionTarget: 'payroll:*',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 3,
        },
      ],
      leases: [
        {
          leaseId: 'bg-1',
          tenantId,
          requesterUserId: userId,
          approverUserId: otherUserId,
          reason: 'Emergency payroll review',
          ttlMinutes: 30,
          grantedScopes: ['payroll:cycles:approve', 'leave:requests:approve'],
          status: 'APPROVED',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
        },
      ],
    });
    const engine = new DynamicRbacEngineService(repo);

    const effective = await engine.getEffectivePermissions(tenantId, userId);
    expect(effective.permissions).toContain('core-hr:employees:read');
    expect(effective.permissions).toContain('leave:requests:approve');
    expect(effective.permissions).not.toContain('payroll:cycles:read');
    expect(effective.permissions).not.toContain('payroll:cycles:approve');
  });

  it('never honors expired, non-APPROVED, cross-tenant, or cross-user break-glass leases even if returned by repo', async () => {
    const repo = makeRepo({
      roles: [baseRole],
      grants: [],
      leases: [
        {
          leaseId: 'expired',
          tenantId,
          requesterUserId: userId,
          approverUserId: otherUserId,
          reason: 'Expired lease',
          ttlMinutes: 15,
          grantedScopes: ['payroll:cycles:approve'],
          status: 'APPROVED',
          expiresAt: new Date(Date.now() - 1_000),
          createdAt: new Date(Date.now() - 60_000),
        },
        {
          leaseId: 'revoked',
          tenantId,
          requesterUserId: userId,
          approverUserId: otherUserId,
          reason: 'Revoked lease',
          ttlMinutes: 15,
          grantedScopes: ['payroll:cycles:approve'],
          status: 'REVOKED',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
        },
        {
          leaseId: 'wrong-tenant',
          tenantId: otherTenantId,
          requesterUserId: userId,
          approverUserId: otherUserId,
          reason: 'Wrong tenant lease',
          ttlMinutes: 15,
          grantedScopes: ['payroll:cycles:approve'],
          status: 'APPROVED',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
        },
        {
          leaseId: 'wrong-user',
          tenantId,
          requesterUserId: otherUserId,
          approverUserId: userId,
          reason: 'Wrong user lease',
          ttlMinutes: 15,
          grantedScopes: ['payroll:cycles:approve'],
          status: 'APPROVED',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
        },
      ],
    });
    const engine = new DynamicRbacEngineService(repo);

    const res = await engine.evaluatePermission({
      tenantId,
      userId,
      permissionTarget: 'payroll:cycles:approve',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });

    expect(res.allowed).toBe(false);
    expect(res.decisionCode).toBe('DENIED_NO_MATCHING_GRANT');
  });

  it('rejects missing actor, invalid effect, or invalid scopeTier in assertCallerCanAssignGrants', async () => {
    const repo = makeRepo({
      roles: [baseRole],
      grants: [
        {
          grantId: 'g-1',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'BRANCH',
          conditionsJson: null,
          version: 1,
        },
      ],
    });
    const engine = new DynamicRbacEngineService(repo);

    await expect(
      engine.assertCallerCanAssignGrants(tenantId, '   ', []),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      engine.assertCallerCanAssignGrants(tenantId, userId, [
        {
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'INVALID' as unknown as ScopeTierType,
        },
      ]),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      engine.assertCallerCanAssignGrants(tenantId, userId, [
        {
          effect: 'ALLOW_ALL' as unknown as 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'SELF',
        },
      ]),
    ).rejects.toThrow(ForbiddenException);
  });
});
