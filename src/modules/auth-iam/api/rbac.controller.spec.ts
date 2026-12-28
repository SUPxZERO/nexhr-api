import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../../common/decorators';
import type { AuthIamService } from '../services/auth-iam.service';
import { RbacController } from './rbac.controller';

describe('RbacController (Wave 2 Hardening)', () => {
  const tenantId = '00000000-0000-0000-0000-0000000000a1';
  const actor: AuthenticatedUser = {
    userId: '00000000-0000-0000-0000-0000000000b1',
    email: 'hr-admin@jl-enterprise.local',
    tenantId,
    roleKeys: ['HR_ADMIN'],
    tokenVersion: 1,
    sessionId: 'sid-1',
  };

  let authIamService: {
    listRoles: ReturnType<typeof vi.fn>;
    createRole: ReturnType<typeof vi.fn>;
    replaceRoleGrants: ReturnType<typeof vi.fn>;
    explainPermission: ReturnType<typeof vi.fn>;
    listBreakGlassLeases: ReturnType<typeof vi.fn>;
    requestBreakGlassLease: ReturnType<typeof vi.fn>;
    approveBreakGlassLease: ReturnType<typeof vi.fn>;
    revokeBreakGlassLease: ReturnType<typeof vi.fn>;
  };
  let controller: RbacController;

  beforeEach(() => {
    authIamService = {
      listRoles: vi.fn().mockResolvedValue([]),
      createRole: vi.fn().mockResolvedValue({
        roleId: 'role-1',
        tenantId,
        roleName: 'PAYROLL_VIEWER',
        permissionStrings: ['payroll:cycles:read'],
        roleVersion: 1,
        isSystemDefault: false,
        grants: [],
      }),
      replaceRoleGrants: vi.fn().mockResolvedValue([]),
      explainPermission: vi.fn().mockResolvedValue({
        allowed: false,
        effectiveScope: null,
        roleVersion: 1,
        decisionCode: 'DENIED_NO_MATCHING_GRANT',
        matchedAllowGrantIds: [],
        matchedDenyGrantIds: [],
        evaluatedRoles: [],
      }),
      listBreakGlassLeases: vi.fn().mockResolvedValue([]),
      requestBreakGlassLease: vi.fn(),
      approveBreakGlassLease: vi.fn(),
      revokeBreakGlassLease: vi.fn(),
    };
    controller = new RbacController(authIamService as unknown as AuthIamService);
  });

  it('fails closed when actor context is missing on createRole and replaceRoleGrants (prevents PRM-13 bypass)', async () => {
    await expect(
      controller.createRole(tenantId, undefined, {
        roleName: 'CUSTOM_ROLE',
        permissionStrings: ['core-hr:employees:read'],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.createRole(tenantId, { ...actor, userId: '   ' }, {
        roleName: 'CUSTOM_ROLE',
        permissionStrings: ['core-hr:employees:read'],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.replaceRoleGrants(tenantId, undefined, 'role-1', {
        grants: [
          {
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'SELF',
          },
        ],
      }),
    ).rejects.toThrow(ForbiddenException);

    expect(authIamService.createRole).not.toHaveBeenCalled();
    expect(authIamService.replaceRoleGrants).not.toHaveBeenCalled();
  });

  it('fails closed when tenant or actor context is missing on evaluate and break-glass endpoints', async () => {
    await expect(
      controller.createRole('   ', actor, {
        roleName: 'CUSTOM_ROLE',
        permissionStrings: [],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.evaluate(tenantId, undefined, {
        permissionTarget: 'core-hr:employees:read',
        requestedScope: 'SELF',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.requestBreakGlass(tenantId, undefined, {
        reason: 'Emergency payroll review before cutoff',
        ttlMinutes: 30,
        grantedScopes: ['payroll:cycles:approve'],
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.approveBreakGlass(tenantId, undefined, 'lease-1'),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.revokeBreakGlass(tenantId, undefined, 'lease-1', {}),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks creating a custom role named OWNER (case-insensitive)', async () => {
    await expect(
      controller.createRole(tenantId, actor, {
        roleName: ' owner ',
        permissionStrings: ['core-hr:employees:read'],
      }),
    ).rejects.toThrow(ForbiddenException);

    expect(authIamService.createRole).not.toHaveBeenCalled();
  });

  it('rejects arbitrary/unknown permission strings outside permissions.catalog.ts on createRole and replaceRoleGrants', async () => {
    await expect(
      controller.createRole(tenantId, actor, {
        roleName: 'CUSTOM_BAD',
        permissionStrings: ['foo:bar:baz'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.createRole(tenantId, actor, {
        roleName: 'CUSTOM_BAD_DENY',
        permissionStrings: ['!unknown:perm:write'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.replaceRoleGrants(tenantId, actor, 'role-1', {
        grants: [
          {
            effect: 'ALLOW',
            permissionTarget: 'payrol:cycles:read',
            scopeTier: 'TENANT',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    expect(authIamService.createRole).not.toHaveBeenCalled();
    expect(authIamService.replaceRoleGrants).not.toHaveBeenCalled();
  });

  it('allows valid catalog permissions including leading ! DENY syntax on createRole and forwards actor.userId', async () => {
    await controller.createRole(tenantId, actor, {
      roleName: 'PAYROLL_VIEWER',
      permissionStrings: ['payroll:cycles:read', '!payroll:cycles:approve'],
    });

    expect(authIamService.createRole).toHaveBeenCalledWith(
      tenantId,
      'PAYROLL_VIEWER',
      ['payroll:cycles:read', '!payroll:cycles:approve'],
      actor.userId,
    );
  });
});
