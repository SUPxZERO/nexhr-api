import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import { PrismaAuthRbacRepository } from './prisma-auth-rbac.repository';

describe('PrismaAuthRbacRepository SQL & Ephemeral Guarantees', () => {
  it('queries dedicated RLS break_glass_leases table inside runInTenantTransaction with expiresAt > NOW() in SQL', async () => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const approverId = randomUUID();
    const leaseId = randomUUID();
    const now = new Date('2026-12-24T10:00:00.000Z');
    const future = new Date('2026-12-24T12:00:00.000Z');

    const findManyMock = vi.fn().mockResolvedValue([
      {
        leaseId,
        tenantId,
        requesterUserId: userId,
        approverUserId: approverId,
        revokedByUserId: null,
        revokedAt: null,
        reason: 'Emergency payroll cutoff check',
        ttlMinutes: 120,
        grantedScopes: ['payroll:cycles:approve'],
        status: 'APPROVED',
        expiresAt: future,
        createdAt: now,
      },
    ]);

    const txClient = {
      breakGlassLease: {
        findMany: findManyMock,
      },
    };
    const mockPrisma = {
      runInTenantTransaction: vi
        .fn()
        .mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
          fn(txClient),
        ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    const active = await repo.findActiveBreakGlassLeasesForUser(
      tenantId,
      userId,
      now,
    );

    expect(findManyMock).toHaveBeenCalledWith({
      where: {
        tenantId,
        requesterUserId: userId,
        status: 'APPROVED',
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    expect(active).toHaveLength(1);
    expect(active[0].leaseId).toBe(leaseId);
    expect(active[0].grantedScopes).toEqual(['payroll:cycles:approve']);
  });

  it('scopes revokeSessionFamily strictly to familyId when valid UUID is provided', async () => {
    const userId = randomUUID();
    const familyId = randomUUID();
    const findManyMock = vi
      .fn()
      .mockResolvedValue([{ sessionId: 'sid-family-1' }]);
    const updateManyMock = vi.fn().mockResolvedValue({ count: 1 });

    const mockPrisma = {
      userSession: {
        findMany: findManyMock,
        updateMany: updateManyMock,
      },
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    const revokedIds = await repo.revokeSessionFamily(userId, familyId);

    expect(revokedIds).toEqual(['sid-family-1']);
    expect(findManyMock).toHaveBeenCalledWith({
      where: { userId, familyId, revokedAt: null },
      select: { sessionId: true },
    });
    expect(updateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId, familyId, revokedAt: null },
      }),
    );
  });

  it('preserves >128-char ephemeral payloads without truncation via payloadJson', async () => {
    const longValue = JSON.stringify({
      otpHash: 'a'.repeat(64),
      attempts: 3,
      extraPadding: 'x'.repeat(160),
    });
    type StoredLeaseRow = {
      jobKey: string;
      holderId: string;
      leasedUntil: Date;
      payloadJson: unknown;
    };
    const state: { storedRow: StoredLeaseRow | null } = { storedRow: null };

    const mockPrisma = {
      schedulerLease: {
        upsert: vi
          .fn()
          .mockImplementation(async ({ create }: { create: StoredLeaseRow }) => {
            state.storedRow = create;
            return create;
          }),
        findUnique: vi.fn().mockImplementation(async () => state.storedRow),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    await repo.saveEphemeralEntry('tg:reset:user-1', longValue, 600);

    expect(state.storedRow?.holderId).toHaveLength(128);
    const snapshot = await repo.getEphemeralEntry('tg:reset:user-1');
    expect(snapshot?.value).toBe(longValue);
    expect(snapshot?.value.length).toBeGreaterThan(200);
  });

  it('hydrates full RoleGrantRecord[] alongside permissionStrings on listRoles', async () => {
    const tenantId = randomUUID();
    const roleId = randomUUID();
    const grantId = randomUUID();

    const txClient = {
      role: {
        findMany: vi.fn().mockResolvedValue([
          {
            roleId,
            tenantId,
            roleName: 'HR_ADMIN',
            permissionStrings: ['core-hr:employees:read'],
            roleVersion: 3,
            isSystemDefault: true,
          },
        ]),
      },
      roleGrant: {
        findMany: vi.fn().mockResolvedValue([
          {
            grantId,
            tenantId,
            roleId,
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'BRANCH',
            conditionsJson: { departmentScoped: true },
            version: 1,
          },
        ]),
      },
    };

    const mockPrisma = {
      runInTenantTransaction: vi
        .fn()
        .mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
          fn(txClient),
        ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    const roles = await repo.listRoles(tenantId);

    expect(roles).toHaveLength(1);
    expect(roles[0].permissionStrings).toEqual(['core-hr:employees:read']);
    expect(roles[0].grants).toEqual([
      {
        grantId,
        tenantId,
        roleId,
        effect: 'ALLOW',
        permissionTarget: 'core-hr:employees:read',
        scopeTier: 'BRANCH',
        conditionsJson: { departmentScoped: true },
        version: 1,
      },
    ]);
  });

  it('guards replaceRoleGrants against cross-tenant or missing role before mutating', async () => {
    const tenantId = randomUUID();
    const roleId = randomUUID();
    const deleteManyMock = vi.fn();
    const txClient = {
      role: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      roleGrant: {
        deleteMany: deleteManyMock,
      },
    };
    const mockPrisma = {
      runInTenantTransaction: vi
        .fn()
        .mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
          fn(txClient),
        ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    await expect(
      repo.replaceRoleGrants(tenantId, roleId, [
        { effect: 'ALLOW', permissionTarget: 'core-hr:read', scopeTier: 'SELF' },
      ]),
    ).rejects.toThrow(/not found for tenant/i);
    expect(deleteManyMock).not.toHaveBeenCalled();
  });

  it('hashes >128-char ephemeral keys to prevent truncation collisions and rejects non-positive TTL', async () => {
    const keys: string[] = [];
    const mockPrisma = {
      schedulerLease: {
        upsert: vi.fn().mockImplementation(async ({ create }: { create: { jobKey: string } }) => {
          keys.push(create.jobKey);
          return create;
        }),
      },
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    const sharedPrefix = `ephemeral:${'a'.repeat(130)}`;
    await repo.saveEphemeralEntry(`${sharedPrefix}-user-1`, 'val-1', 60);
    await repo.saveEphemeralEntry(`${sharedPrefix}-user-2`, 'val-2', 60);

    expect(keys[0]).toHaveLength(128);
    expect(keys[1]).toHaveLength(128);
    expect(keys[0]).not.toBe(keys[1]);

    await expect(repo.saveEphemeralEntry('k', 'v', 0)).rejects.toThrow(/TTL/i);
    await expect(repo.saveEphemeralEntry('k', 'v', -10)).rejects.toThrow(/TTL/i);
  });

  it('returns empty/false safely for non-UUID tenantId or sessionId without raw SQL cast error', async () => {
    const queryRawMock = vi.fn();
    const findManyMock = vi.fn();
    const findUniqueMock = vi.fn();
    const findFirstMock = vi.fn();
    const updateManyMock = vi.fn();
    const runTxMock = vi.fn();
    const mockPrisma = {
      $queryRaw: queryRawMock,
      runInTenantTransaction: runTxMock,
      schedulerLease: { findMany: findManyMock, findUnique: findUniqueMock },
      userAccount: { findUnique: findUniqueMock },
      userSession: {
        findUnique: findUniqueMock,
        findFirst: findFirstMock,
        findMany: findManyMock,
        updateMany: updateManyMock,
      },
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    expect(await repo.listBreakGlassLeases('not-a-uuid')).toEqual([]);
    expect(await repo.findBreakGlassLeaseById('not-a-uuid', 'lease-1')).toBeNull();
    expect(await repo.listUserMemberships('not-a-uuid')).toEqual([]);
    expect(await repo.atomicRevokeSessionForRefresh('not-a-uuid')).toBe(false);
    expect(await repo.findActiveUserRoles('not-a-uuid', randomUUID())).toEqual([]);
    expect(await repo.findRoleById(randomUUID(), 'not-a-uuid')).toBeNull();
    expect(await repo.findUserAccountById('not-a-uuid')).toBeNull();
    expect(await repo.findSessionById('not-a-uuid')).toBeNull();
    expect(await repo.findActiveSessionById('not-a-uuid')).toBeNull();
    expect(await repo.revokeSessionFamily('not-a-uuid')).toEqual([]);
    expect(await repo.findActorEmployeeContext('not-a-uuid', randomUUID())).toBeNull();
    await repo.revokeSession('not-a-uuid');
    await repo.updateSessionActiveTenant('not-a-uuid', randomUUID());

    expect(findManyMock).not.toHaveBeenCalled();
    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(findFirstMock).not.toHaveBeenCalled();
    expect(updateManyMock).not.toHaveBeenCalled();
    expect(queryRawMock).not.toHaveBeenCalled();
    expect(runTxMock).not.toHaveBeenCalled();
  });

  it('enforces explicit tenantId filters on role updates, active user roles, and break-glass payload tenant validation', async () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const userId = randomUUID();
    const roleId = randomUUID();
    const leaseId = randomUUID();

    const userRoleFindMany = vi.fn().mockResolvedValue([]);
    const roleFindFirst = vi.fn().mockResolvedValue({
      roleId,
      tenantId,
      roleName: 'HR_ADMIN',
      permissionStrings: [],
      roleVersion: 2,
      isSystemDefault: false,
    });
    const roleUpdate = vi.fn().mockResolvedValue({ roleId, roleVersion: 3 });
    const roleGrantDeleteMany = vi.fn().mockResolvedValue({ count: 0 });
    const roleGrantCreateMany = vi.fn().mockResolvedValue({ count: 1 });
    const roleGrantFindMany = vi.fn().mockResolvedValue([]);

    const breakGlassFindFirst = vi.fn().mockResolvedValue({
      leaseId,
      tenantId: otherTenantId, // Cross-tenant mismatch!
      requesterUserId: userId,
      approverUserId: null,
      revokedByUserId: null,
      revokedAt: null,
      reason: 'Tampered row',
      ttlMinutes: 60,
      grantedScopes: ['payroll:cycles:read'],
      status: 'APPROVED',
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
    });
    const txClient = {
      userRole: { findMany: userRoleFindMany },
      role: { findFirst: roleFindFirst, update: roleUpdate },
      roleGrant: {
        deleteMany: roleGrantDeleteMany,
        createMany: roleGrantCreateMany,
        findMany: roleGrantFindMany,
      },
      breakGlassLease: { findFirst: breakGlassFindFirst },
    };
    const mockPrisma = {
      runInTenantTransaction: vi
        .fn()
        .mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
          fn(txClient),
        ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);

    await repo.findActiveUserRoles(tenantId, userId);
    expect(userRoleFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId,
          membership: { tenantId, userId, status: 'ACTIVE' },
        },
      }),
    );

    await repo.replaceRoleGrants(tenantId, roleId, [
      { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'SELF' },
    ]);
    expect(roleUpdate).toHaveBeenCalledWith({
      where: { tenantId_roleId: { tenantId, roleId } },
      data: { permissionStrings: ['core-hr:employees:read'] },
    });

    await repo.incrementTenantRoleVersion(tenantId);
    expect(roleUpdate).toHaveBeenCalledWith({
      where: { tenantId_roleId: { tenantId, roleId } },
      data: { roleVersion: 3 },
    });

    // Cross-tenant mismatch in break_glass_leases row must be rejected
    expect(await repo.findBreakGlassLeaseById(tenantId, leaseId)).toBeNull();
  });

  it('atomically increments tenants.rbac_version via SQL RETURNING inside tenant transaction', async () => {
    const tenantId = randomUUID();
    const queryRawMock = vi.fn().mockResolvedValue([{ rbac_version: 7 }]);
    const txClient = {
      $queryRaw: queryRawMock,
    };
    const mockPrisma = {
      runInTenantTransaction: vi
        .fn()
        .mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
          fn(txClient),
        ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaAuthRbacRepository(mockPrisma);
    const nextVersion = await repo.incrementTenantRoleVersion(tenantId);

    expect(nextVersion).toBe(7);
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });
});
