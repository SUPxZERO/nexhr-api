import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type {
  BreakGlassLeaseRecord,
  IAuthRbacRepository,
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import {
  BreakGlassJitService,
  MAX_BREAK_GLASS_TTL_MINUTES,
} from './break-glass-jit.service';

function makeRepo(existing?: BreakGlassLeaseRecord | null): IAuthRbacRepository {
  return {
    findActiveUserRoles: vi.fn().mockResolvedValue([]),
    findRoleGrants: vi.fn().mockResolvedValue([]),
    listRoles: vi.fn().mockResolvedValue([]),
    createRole: vi.fn(),
    replaceRoleGrants: vi.fn(),
    savePermissionDenial: vi.fn().mockResolvedValue(undefined),
    logSecurityEvent: vi.fn().mockResolvedValue(undefined),
    getTenantRoleVersion: vi.fn().mockResolvedValue(1),
    incrementTenantRoleVersion: vi.fn().mockResolvedValue(2),
    listBreakGlassLeases: vi.fn().mockResolvedValue([]),
    findBreakGlassLeaseById: vi.fn().mockResolvedValue(existing ?? null),
    createBreakGlassLease: vi.fn().mockImplementation(async (input) => ({
      leaseId: 'lease-1',
      ...input,
      createdAt: new Date(),
    })),
    approveBreakGlassLease: vi
      .fn()
      .mockImplementation(async (tenantId, leaseId, approverUserId, expiresAt) => ({
        ...(existing as BreakGlassLeaseRecord),
        tenantId,
        leaseId,
        approverUserId,
        status: 'APPROVED',
        expiresAt,
      })),
    revokeBreakGlassLease: vi
      .fn()
      .mockImplementation(async (tenantId, leaseId, actorUserId) => ({
        ...(existing as BreakGlassLeaseRecord),
        tenantId,
        leaseId,
        revokedByUserId: actorUserId,
        revokedAt: new Date(),
        status: 'REVOKED',
        expiresAt: new Date(),
      })),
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

describe('BreakGlassJitService (Wave 2 Hardening)', () => {
  const tenantId = '00000000-0000-0000-0000-0000000000a1';
  const otherTenantId = '00000000-0000-0000-0000-0000000000a2';
  const requesterId = '00000000-0000-0000-0000-0000000000b1';
  const approverId = '00000000-0000-0000-0000-0000000000b2';

  it('rejects unknown/non-catalog scopes, wildcards, short reasons, and out-of-bounds TTL', async () => {
    const repo = makeRepo();
    const service = new BreakGlassJitService(repo);

    await expect(
      service.requestEmergencyLease({
        tenantId,
        requesterUserId: requesterId,
        reason: 'Emergency payroll review before cutoff',
        ttlMinutes: 60,
        grantedScopes: ['unknown:arbitrary:scope'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.requestEmergencyLease({
        tenantId,
        requesterUserId: requesterId,
        reason: 'Emergency payroll review before cutoff',
        ttlMinutes: 60,
        grantedScopes: ['payroll:*'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.requestEmergencyLease({
        tenantId,
        requesterUserId: requesterId,
        reason: 'short',
        ttlMinutes: 60,
        grantedScopes: ['payroll:cycles:approve'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.requestEmergencyLease({
        tenantId,
        requesterUserId: requesterId,
        reason: 'Emergency payroll review before cutoff',
        ttlMinutes: MAX_BREAK_GLASS_TTL_MINUTES + 1,
        grantedScopes: ['payroll:cycles:approve'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.requestEmergencyLease({
        tenantId: '   ',
        requesterUserId: requesterId,
        reason: 'Emergency payroll review before cutoff',
        ttlMinutes: 30,
        grantedScopes: ['payroll:cycles:approve'],
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('deduplicates valid catalog scopes on requestEmergencyLease', async () => {
    const repo = makeRepo();
    const service = new BreakGlassJitService(repo);

    const lease = await service.requestEmergencyLease({
      tenantId,
      requesterUserId: requesterId,
      reason: 'Emergency payroll correction for close',
      ttlMinutes: 45,
      grantedScopes: ['payroll:cycles:approve', ' payroll:cycles:approve '],
    });

    expect(lease.grantedScopes).toEqual(['payroll:cycles:approve']);
    expect(lease.status).toBe('PENDING_APPROVAL');
  });

  it('refuses to approve an expired PENDING_APPROVAL request', async () => {
    const expiredPending: BreakGlassLeaseRecord = {
      leaseId: 'lease-exp',
      tenantId,
      requesterUserId: requesterId,
      approverUserId: null,
      reason: 'Emergency payroll correction for close',
      ttlMinutes: 30,
      grantedScopes: ['payroll:cycles:approve'],
      status: 'PENDING_APPROVAL',
      expiresAt: new Date(Date.now() - 10_000),
      createdAt: new Date(Date.now() - 60_000),
    };
    const repo = makeRepo(expiredPending);
    const service = new BreakGlassJitService(repo);

    await expect(
      service.approveEmergencyLease(tenantId, 'lease-exp', approverId),
    ).rejects.toThrow(ConflictException);
    expect(repo.approveBreakGlassLease).not.toHaveBeenCalled();
  });

  it('enforces strict Four-Eyes SoD with trimmed IDs and rejects cross-tenant lease access', async () => {
    const pending: BreakGlassLeaseRecord = {
      leaseId: 'lease-1',
      tenantId,
      requesterUserId: requesterId,
      approverUserId: null,
      reason: 'Emergency payroll correction for close',
      ttlMinutes: 30,
      grantedScopes: ['payroll:cycles:approve'],
      status: 'PENDING_APPROVAL',
      expiresAt: new Date(Date.now() + 30 * 60_000),
      createdAt: new Date(),
    };
    const repo = makeRepo(pending);
    const service = new BreakGlassJitService(repo);

    await expect(
      service.approveEmergencyLease(tenantId, 'lease-1', ` ${requesterId} `),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      service.approveEmergencyLease(otherTenantId, 'lease-1', approverId),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.revokeEmergencyLease(otherTenantId, 'lease-1', approverId),
    ).rejects.toThrow(NotFoundException);
  });

  it('rejects approving a pending lease with corrupted/out-of-bounds TTL', async () => {
    const badTtl: BreakGlassLeaseRecord = {
      leaseId: 'lease-bad-ttl',
      tenantId,
      requesterUserId: requesterId,
      approverUserId: null,
      reason: 'Emergency payroll correction for close',
      ttlMinutes: MAX_BREAK_GLASS_TTL_MINUTES + 60,
      grantedScopes: ['payroll:cycles:approve'],
      status: 'PENDING_APPROVAL',
      expiresAt: new Date(Date.now() + 30 * 60_000),
      createdAt: new Date(),
    };
    const repo = makeRepo(badTtl);
    const service = new BreakGlassJitService(repo);

    await expect(
      service.approveEmergencyLease(tenantId, 'lease-bad-ttl', approverId),
    ).rejects.toThrow(BadRequestException);
    expect(repo.approveBreakGlassLease).not.toHaveBeenCalled();
  });
});
