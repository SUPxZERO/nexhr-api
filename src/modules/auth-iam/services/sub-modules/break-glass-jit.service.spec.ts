import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ALL_PERMISSION_TARGETS } from '../../../../common/constants/permissions.catalog';
import type {
  BreakGlassLeaseRecord,
  IAuthRbacRepository,
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import {
  BreakGlassJitService,
  MAX_BREAK_GLASS_SCOPES,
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
      leaseId: '00000000-0000-0000-0000-0000000000d1',
      ...input,
      createdAt: new Date(),
    })),
    approveBreakGlassLease: vi
      .fn()
      .mockImplementation(
        async (tenantId, leaseId, approverUserId, expiresAt) => ({
          ...(existing as BreakGlassLeaseRecord),
          tenantId,
          leaseId,
          approverUserId,
          status: 'APPROVED',
          expiresAt,
        }),
      ),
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
  const leaseId = '00000000-0000-0000-0000-0000000000d1';

  it('rejects unknown/non-catalog scopes, wildcards, >32 scopes, invalid reasons, and negative/zero/fractional/excessive TTL', async () => {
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

    const tooManyScopes = ALL_PERMISSION_TARGETS.filter(
      (p) => !p.includes('*'),
    ).slice(0, MAX_BREAK_GLASS_SCOPES + 1);
    expect(tooManyScopes.length).toBeGreaterThan(MAX_BREAK_GLASS_SCOPES);
    await expect(
      service.requestEmergencyLease({
        tenantId,
        requesterUserId: requesterId,
        reason: 'Emergency payroll review before cutoff',
        ttlMinutes: 60,
        grantedScopes: tooManyScopes,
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
        reason: 'A'.repeat(501),
        ttlMinutes: 60,
        grantedScopes: ['payroll:cycles:approve'],
      }),
    ).rejects.toThrow(BadRequestException);

    for (const badTtl of [0, -15, 12.5, Number.NaN, MAX_BREAK_GLASS_TTL_MINUTES + 1]) {
      await expect(
        service.requestEmergencyLease({
          tenantId,
          requesterUserId: requesterId,
          reason: 'Emergency payroll review before cutoff',
          ttlMinutes: badTtl,
          grantedScopes: ['payroll:cycles:approve'],
        }),
      ).rejects.toThrow(BadRequestException);
    }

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

  it('prevents whitespace-only approverUserId from auto-approving and deduplicates valid catalog scopes', async () => {
    const repo = makeRepo();
    const service = new BreakGlassJitService(repo);

    const lease = await service.requestEmergencyLease({
      tenantId,
      requesterUserId: requesterId,
      approverUserId: '   ',
      reason: 'Emergency payroll correction for close',
      ttlMinutes: 45,
      grantedScopes: ['payroll:cycles:approve', ' payroll:cycles:approve '],
    });

    expect(lease.grantedScopes).toEqual(['payroll:cycles:approve']);
    expect(lease.status).toBe('PENDING_APPROVAL');
    expect(lease.approverUserId).toBeNull();
  });

  it('enforces case-insensitive Four-Eyes SoD on both request and approve and logs EMERGENCY_JIT_SOD_VIOLATION WORM audit', async () => {
    const pending: BreakGlassLeaseRecord = {
      leaseId,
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

    // Case-variant self-approval on requestEmergencyLease blocked + audited
    await expect(
      service.requestEmergencyLease({
        tenantId,
        requesterUserId: requesterId,
        approverUserId: requesterId.toUpperCase(),
        reason: 'Emergency payroll correction for close',
        ttlMinutes: 30,
        grantedScopes: ['payroll:cycles:approve'],
      }),
    ).rejects.toThrow(ForbiddenException);

    // Trimmed & uppercase self-approval on approveEmergencyLease blocked + audited
    await expect(
      service.approveEmergencyLease(
        tenantId,
        leaseId,
        ` ${requesterId.toUpperCase()} `,
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(repo.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        action: 'EMERGENCY_JIT_SOD_VIOLATION',
        entityType: 'BREAK_GLASS_LEASE',
      }),
    );

    // Cross-tenant approve/revoke blocked with NotFoundException
    await expect(
      service.approveEmergencyLease(otherTenantId, leaseId, approverId),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.revokeEmergencyLease(otherTenantId, leaseId, approverId),
    ).rejects.toThrow(NotFoundException);
  });

  it('enforces strict FSM transitions on approve (rejects expired, NaN expiresAt, APPROVED, REVOKED, and corrupted scopes/TTL)', async () => {
    const base: BreakGlassLeaseRecord = {
      leaseId,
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

    // Expired pending
    const expiredRepo = makeRepo({
      ...base,
      expiresAt: new Date(Date.now() - 10_000),
    });
    await expect(
      new BreakGlassJitService(expiredRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(ConflictException);

    // Invalid Date (NaN) pending
    const nanDateRepo = makeRepo({
      ...base,
      expiresAt: new Date('invalid'),
    });
    await expect(
      new BreakGlassJitService(nanDateRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(ConflictException);

    // Already APPROVED
    const approvedRepo = makeRepo({
      ...base,
      status: 'APPROVED',
      approverUserId: approverId,
    });
    await expect(
      new BreakGlassJitService(approvedRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(ConflictException);

    // Already REVOKED
    const revokedRepo = makeRepo({
      ...base,
      status: 'REVOKED',
    });
    await expect(
      new BreakGlassJitService(revokedRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(ConflictException);

    // Corrupted out-of-bounds TTL
    const badTtlRepo = makeRepo({
      ...base,
      ttlMinutes: MAX_BREAK_GLASS_TTL_MINUTES + 60,
    });
    await expect(
      new BreakGlassJitService(badTtlRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(BadRequestException);

    // Corrupted wildcard scope stored in pending lease
    const badScopeRepo = makeRepo({
      ...base,
      grantedScopes: ['payroll:*'],
    });
    await expect(
      new BreakGlassJitService(badScopeRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(badScopeRepo.approveBreakGlassLease).not.toHaveBeenCalled();
  });

  it('enforces strict FSM transitions and reason bounds on revoke (allows PENDING & active APPROVED, rejects REVOKED & expired APPROVED)', async () => {
    const activeApproved: BreakGlassLeaseRecord = {
      leaseId,
      tenantId,
      requesterUserId: requesterId,
      approverUserId: approverId,
      reason: 'Emergency payroll correction for close',
      ttlMinutes: 30,
      grantedScopes: ['payroll:cycles:approve'],
      status: 'APPROVED',
      expiresAt: new Date(Date.now() + 15 * 60_000),
      createdAt: new Date(),
    };

    // Short (<3 chars) or overlong (>500 chars) revoke reason rejected
    const activeRepo = makeRepo(activeApproved);
    const activeSvc = new BreakGlassJitService(activeRepo);
    await expect(
      activeSvc.revokeEmergencyLease(tenantId, leaseId, approverId, 'ok'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      activeSvc.revokeEmergencyLease(
        tenantId,
        leaseId,
        approverId,
        'R'.repeat(501),
      ),
    ).rejects.toThrow(BadRequestException);

    // Active APPROVED lease revokes cleanly
    const revoked = await activeSvc.revokeEmergencyLease(
      tenantId,
      leaseId,
      approverId,
      'Completed early',
    );
    expect(revoked.status).toBe('REVOKED');

    // Already REVOKED lease rejected
    const alreadyRevokedRepo = makeRepo({
      ...activeApproved,
      status: 'REVOKED',
    });
    await expect(
      new BreakGlassJitService(alreadyRevokedRepo).revokeEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(ConflictException);

    // Expired APPROVED lease rejected
    const expiredApprovedRepo = makeRepo({
      ...activeApproved,
      expiresAt: new Date(Date.now() - 5_000),
    });
    await expect(
      new BreakGlassJitService(expiredApprovedRepo).revokeEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(ConflictException);
    expect(expiredApprovedRepo.revokeBreakGlassLease).not.toHaveBeenCalled();

    // PENDING_APPROVAL lease can be cancelled/revoked cleanly
    const pendingRepo = makeRepo({
      ...activeApproved,
      status: 'PENDING_APPROVAL',
      approverUserId: null,
    });
    const cancelled = await new BreakGlassJitService(
      pendingRepo,
    ).revokeEmergencyLease(
      tenantId,
      leaseId,
      approverId,
      'No longer required',
    );
    expect(cancelled.status).toBe('REVOKED');
  });

  it('enforces PRM-13 ceiling on approveEmergencyLease: blocks non-OWNER approver lacking scopes and allows system OWNER', async () => {
    const pending: BreakGlassLeaseRecord = {
      leaseId,
      tenantId,
      requesterUserId: requesterId,
      approverUserId: null,
      reason: 'Emergency payroll tax adjustment prior to cutoff',
      ttlMinutes: 60,
      grantedScopes: ['payroll:cycles:approve'],
      status: 'PENDING_APPROVAL',
      expiresAt: new Date(Date.now() + 30 * 60_000),
      createdAt: new Date(),
    };

    // 1. Non-OWNER approver without payroll:cycles:approve is blocked by PRM-13
    const weakRepo = makeRepo(pending);
    (weakRepo.findActiveUserRoles as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        userRoleId: 'ur-weak',
        tenantId,
        membershipId: 'm-weak',
        roleId: 'r-weak',
        roleName: 'HR_ADMIN',
        roleVersion: 1,
        isSystemDefault: true,
        permissionStrings: ['rbac:break-glass:approve'],
        assignedAt: new Date(),
      },
    ]);
    (weakRepo.findRoleGrants as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        grantId: 'g-1',
        tenantId,
        roleId: 'r-weak',
        effect: 'ALLOW',
        permissionTarget: 'rbac:break-glass:approve',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 1,
      },
    ]);

    await expect(
      new BreakGlassJitService(weakRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(/PRM-13/);
    expect(weakRepo.approveBreakGlassLease).not.toHaveBeenCalled();

    // 2. Spoofed custom role named 'OWNER' with isSystemDefault=false is also blocked!
    const spoofedRepo = makeRepo(pending);
    (spoofedRepo.findActiveUserRoles as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        userRoleId: 'ur-spoof',
        tenantId,
        membershipId: 'm-spoof',
        roleId: 'r-spoof',
        roleName: 'OWNER',
        roleVersion: 1,
        isSystemDefault: false,
        permissionStrings: [],
        assignedAt: new Date(),
      },
    ]);
    await expect(
      new BreakGlassJitService(spoofedRepo).approveEmergencyLease(
        tenantId,
        leaseId,
        approverId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // 3. System default OWNER approves cleanly
    const ownerRepo = makeRepo(pending);
    (ownerRepo.findActiveUserRoles as ReturnType<typeof vi.fn>).mockResolvedValue([
      {
        userRoleId: 'ur-owner',
        tenantId,
        membershipId: 'm-owner',
        roleId: 'r-owner',
        roleName: 'OWNER',
        roleVersion: 1,
        isSystemDefault: true,
        permissionStrings: ['*:*'],
        assignedAt: new Date(),
      },
    ]);
    const approved = await new BreakGlassJitService(ownerRepo).approveEmergencyLease(
      tenantId,
      leaseId,
      approverId,
    );
    expect(approved.status).toBe('APPROVED');
    expect(approved.approverUserId).toBe(approverId);
  });
});
