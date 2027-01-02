import { BadRequestException, ForbiddenException } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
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
  RBAC_UPDATED_EVENT,
  SCOPE_ORDER,
  evaluateConditionsJson,
  matchesPermissionPattern,
  roleVerRedisKey,
  validateConditionsJson,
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

  const ownerRole: ActiveUserRoleRecord = {
    userRoleId: 'ur-owner',
    tenantId,
    membershipId: 'm-owner',
    roleId: 'r-owner',
    roleName: 'OWNER',
    roleVersion: 1,
    isSystemDefault: true,
    permissionStrings: ['*:*'],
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

  it('fails closed in evaluateConditionsJson on missing keys, prototype keys, NaN/Infinity bounds, empty/unknown operators, and malformed notIn', () => {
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

    // Reject Object.prototype inherited lookups and prototype-pollution keys
    expect(
      evaluateConditionsJson({ toString: { neq: 'x' } }, { branchId: 'B1' }),
    ).toBe(false);
    expect(
      evaluateConditionsJson(
        JSON.parse('{"__proto__":{"neq":"x"}}') as Record<string, unknown>,
        { branchId: 'B1' },
      ),
    ).toBe(false);
    expect(
      evaluateConditionsJson(
        { constructor: { neq: 'x' } },
        { branchId: 'B1' },
      ),
    ).toBe(false);

    // Reject NaN and Infinity in numeric range checks (never fail open)
    expect(
      evaluateConditionsJson({ hourUtc: { gte: 8, lte: 17 } }, { hourUtc: Number.NaN }),
    ).toBe(false);
    expect(
      evaluateConditionsJson({ hourUtc: { gte: Number.NaN } }, { hourUtc: 10 }),
    ).toBe(false);
    expect(
      evaluateConditionsJson({ hourUtc: { lte: Number.POSITIVE_INFINITY } }, { hourUtc: 10 }),
    ).toBe(false);
    expect(
      evaluateConditionsJson({ hourUtc: { gte: 8, lte: 17 } }, { hourUtc: 10 }),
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

  it('never honors expired, Invalid Date (NaN), non-APPROVED, cross-tenant, or cross-user break-glass leases even if returned by repo', async () => {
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
          leaseId: 'invalid-date',
          tenantId,
          requesterUserId: userId,
          approverUserId: otherUserId,
          reason: 'Corrupted NaN date lease',
          ttlMinutes: 15,
          grantedScopes: ['payroll:cycles:approve'],
          status: 'APPROVED',
          expiresAt: new Date('invalid'),
          createdAt: new Date(),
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

  it('rejects missing actor, invalid effect, invalid scopeTier, and prototype-polluted conditionsJson even for OWNER in assertCallerCanAssignGrants', async () => {
    const repo = makeRepo({
      roles: [ownerRole],
      grants: [],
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

    await expect(
      engine.assertCallerCanAssignGrants(tenantId, userId, [
        {
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'SELF',
          conditionsJson: JSON.parse(
            '{"__proto__":{"polluted":true}}',
          ) as Record<string, unknown>,
        },
      ]),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces PRM-13/ADM-15 for non-OWNER: blocks global wildcards, Sensitive via wildcard, scope escalation, break-glass permanence, and logs WORM audit', async () => {
    const repo = makeRepo({
      roles: [baseRole],
      grants: [
        {
          grantId: 'g-wild-hr',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'core-hr:*',
          scopeTier: 'TENANT',
          conditionsJson: null,
          version: 1,
        },
        {
          grantId: 'g-leave-branch',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'leave:requests:read',
          scopeTier: 'BRANCH',
          conditionsJson: null,
          version: 2,
        },
      ],
      leases: [
        // Active temporary break-glass lease MUST NOT grant permanent assignment rights!
        {
          leaseId: 'bg-active',
          tenantId,
          requesterUserId: userId,
          approverUserId: otherUserId,
          reason: 'Temporary payroll emergency',
          ttlMinutes: 60,
          grantedScopes: ['payroll:cycles:approve'],
          status: 'APPROVED',
          expiresAt: new Date(Date.now() + 60_000),
          createdAt: new Date(),
        },
      ],
    });
    const engine = new DynamicRbacEngineService(repo);

    // 1. Global wildcard variants (*, *:*, *:*:*, *:*:*:*) blocked
    for (const wild of ['*', '*:*', '*:*:*', '*:*:*:*']) {
      await expect(
        engine.assertCallerCanAssignGrants(tenantId, userId, [
          { effect: 'ALLOW', permissionTarget: wild, scopeTier: 'TENANT' },
        ]),
      ).rejects.toThrow(/PRM-13/);
    }

    // 2. Non-OWNER holding only `core-hr:*` cannot mint explicit Sensitive `core-hr:salary:read`
    await expect(
      engine.assertCallerCanAssignGrants(tenantId, userId, [
        {
          effect: 'ALLOW',
          permissionTarget: 'core-hr:salary:read',
          scopeTier: 'TENANT',
        },
      ]),
    ).rejects.toThrow(/PRM-13/);

    // 3. Scope tier escalation BRANCH -> TENANT blocked
    await expect(
      engine.assertCallerCanAssignGrants(tenantId, userId, [
        {
          effect: 'ALLOW',
          permissionTarget: 'leave:requests:read',
          scopeTier: 'TENANT',
        },
      ]),
    ).rejects.toThrow(/PRM-13/);

    // 4. Active temporary break-glass lease cannot be laundered into a permanent role grant
    await expect(
      engine.assertCallerCanAssignGrants(tenantId, userId, [
        {
          effect: 'ALLOW',
          permissionTarget: 'payroll:cycles:approve',
          scopeTier: 'TENANT',
        },
      ]),
    ).rejects.toThrow(/PRM-13/);

    // 5. All blocked escalation attempts wrote WORM audit events
    expect(repo.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        actorUserId: userId,
        action: 'RBAC_PRIVILEGE_ESCALATION_BLOCKED',
        entityType: 'ROLE_GRANT',
      }),
    );

    // 6. Valid subset (SELF <= BRANCH on non-Sensitive target) succeeds
    await expect(
      engine.assertCallerCanAssignGrants(tenantId, userId, [
        {
          effect: 'ALLOW',
          permissionTarget: 'leave:requests:read',
          scopeTier: 'SELF',
        },
      ]),
    ).resolves.toBeUndefined();
  });

  it('writes ROLE_CREATED WORM audit via recordRoleCreatedAudit and evicts stale Redis cache on set failure / invalidateTenantCache', async () => {
    const repo = makeRepo();
    const engine = new DynamicRbacEngineService(repo);

    await engine.recordRoleCreatedAudit({
      tenantId,
      actorUserId: userId,
      roleId: '00000000-0000-0000-0000-0000000000c1',
      roleName: 'AUDITOR_VIEWER',
      permissionStrings: ['audit:worm:read'],
    });
    expect(repo.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        actorUserId: userId,
        action: 'ROLE_CREATED',
        entityType: 'ROLE',
        entityId: '00000000-0000-0000-0000-0000000000c1',
      }),
    );

    // Inject mock Redis client to verify bumpTenantRoleVersion fallback eviction & invalidateTenantCache
    const mockRedis = {
      set: vi.fn().mockRejectedValueOnce(new Error('Redis write timeout')),
      del: vi.fn().mockResolvedValue(1),
      quit: vi.fn().mockResolvedValue('OK'),
    };
    (engine as unknown as { redis: unknown; redisAttempted: boolean }).redis =
      mockRedis;
    (
      engine as unknown as { redis: unknown; redisAttempted: boolean }
    ).redisAttempted = true;

    const nextVer = await engine.bumpTenantRoleVersion(tenantId);
    expect(nextVer).toBe(2);
    expect(mockRedis.set).toHaveBeenCalledWith(
      roleVerRedisKey(tenantId),
      '2',
      'EX',
      300,
    );
    expect(mockRedis.del).toHaveBeenCalledWith(roleVerRedisKey(tenantId));

    mockRedis.del.mockClear();
    await engine.invalidateTenantCache(tenantId);
    expect(mockRedis.del).toHaveBeenCalledWith(roleVerRedisKey(tenantId));
  });

  it('requires isSystemDefault===true for OWNER bypass, enforces 5-tier SCOPE_ORDER, validates conditionsJson allowlist, emits SSE event, and computes EffectiveAccessSnapshot', async () => {
    // 1. Spoofed custom role named 'OWNER' with isSystemDefault=false MUST NOT bypass PRM-13!
    const spoofedRepo = makeRepo({
      roles: [
        {
          ...ownerRole,
          roleId: 'r-spoof',
          isSystemDefault: false,
        },
      ],
      grants: [],
    });
    const spoofEngine = new DynamicRbacEngineService(spoofedRepo);
    await expect(
      spoofEngine.assertCallerCanAssignGrants(tenantId, userId, [
        { effect: 'ALLOW', permissionTarget: '*:*', scopeTier: 'TENANT' },
      ]),
    ).rejects.toThrow(/PRM-13/);

    // 2. 5-tier SCOPE_ORDER hierarchy: SELF < TEAM < DEPARTMENT === GROUP < BRANCH < TENANT
    expect(SCOPE_ORDER.SELF).toBeLessThan(SCOPE_ORDER.TEAM);
    expect(SCOPE_ORDER.TEAM).toBeLessThan(SCOPE_ORDER.DEPARTMENT);
    expect(SCOPE_ORDER.DEPARTMENT).toBe(SCOPE_ORDER.GROUP);
    expect(SCOPE_ORDER.DEPARTMENT).toBeLessThan(SCOPE_ORDER.BRANCH);
    expect(SCOPE_ORDER.BRANCH).toBeLessThan(SCOPE_ORDER.TENANT);

    const teamRepo = makeRepo({
      roles: [
        {
          ...baseRole,
          roleName: 'LINE_SUPERVISOR',
          scopeBindingsJson: {
            branchIds: ['00000000-0000-0000-0000-0000000000d1'],
          },
        },
      ],
      grants: [
        {
          grantId: 'g-team',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'leave:requests:approve',
          scopeTier: 'TEAM',
          conditionsJson: null,
          version: 1,
        },
        {
          grantId: 'g-self-slip',
          tenantId,
          roleId: 'r-1',
          effect: 'ALLOW',
          permissionTarget: 'payroll:payslips:read',
          scopeTier: 'SELF',
          conditionsJson: null,
          version: 2,
        },
      ],
      roleVersion: 6,
    });
    const emitMock = vi.fn();
    const teamEngine = new DynamicRbacEngineService(
      teamRepo,
      undefined,
      { emit: emitMock } as unknown as EventEmitter2,
    );

    const teamOk = await teamEngine.evaluatePermission({
      tenantId,
      userId,
      permissionTarget: 'leave:requests:approve',
      requestedScope: 'TEAM',
    });
    expect(teamOk.allowed).toBe(true);
    expect(teamOk.effectiveScope).toBe('TEAM');

    const deptDenied = await teamEngine.evaluatePermission({
      tenantId,
      userId,
      permissionTarget: 'leave:requests:approve',
      requestedScope: 'DEPARTMENT',
    });
    expect(deptDenied.allowed).toBe(false);
    expect(deptDenied.decisionCode).toBe('DENIED_SCOPE_INSUFFICIENT');

    // 3. validateConditionsJson rejects non-allowlisted keys & operators with HTTP 400 INVALID_CONDITION_RULE
    expect(() =>
      validateConditionsJson({ hourUtc: { gte: 8, lte: 17 }, status: 'PENDING' }),
    ).not.toThrow();
    expect(() => validateConditionsJson({ arbitraryKey: true })).toThrow(
      BadRequestException,
    );
    expect(() =>
      validateConditionsJson({ amount: { regex: '^100' } }),
    ).toThrow(/INVALID_CONDITION_RULE/);

    // 4. getEffectiveAccessSnapshot returns scopeByTarget, scopeBindings, rbacVersion, and accurate piiTiers
    const snapshot = await teamEngine.getEffectiveAccessSnapshot(tenantId, userId);
    expect(snapshot.rbacVersion).toBe(6);
    expect(snapshot.scopeByTarget).toEqual({
      'leave:requests:approve': 'TEAM',
      'payroll:payslips:read': 'SELF',
    });
    expect(snapshot.scopeBindings).toEqual({
      branchIds: ['00000000-0000-0000-0000-0000000000d1'],
    });
    // SELF payslip alone MUST NOT mark compensationPayroll=true
    expect(snapshot.piiTiers).toEqual({
      identityBanking: false,
      compensationPayroll: false,
    });

    // 5. bumpTenantRoleVersion emits RBAC_UPDATED_EVENT for SSE listeners
    await teamEngine.bumpTenantRoleVersion(tenantId);
    expect(emitMock).toHaveBeenCalledWith(
      RBAC_UPDATED_EVENT,
      expect.objectContaining({
        tenantId,
        rbacVersion: 2,
      }),
    );
  });
});
