import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOW_AUTHENTICATED_KEY,
  IS_PUBLIC_KEY,
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
} from '../decorators';
import { RbacGuard } from './rbac.guard';
import type { AuthIamService } from '../../modules/auth-iam/services/auth-iam.service';
import type { DynamicRbacEngineService } from '../../modules/auth-iam/services/sub-modules/dynamic-rbac-engine.service';

function makeContext(params: {
  isPublic?: boolean;
  allowAuthenticated?: boolean;
  permission?: {
    target: string;
    scope?: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';
    sensitivity?: 'Basic' | 'Personal' | 'Sensitive';
  };
  user?: AuthenticatedUser;
}) {
  const handler = () => {};
  const cls = class TestController {};
  if (params.isPublic) {
    Reflect.defineMetadata(IS_PUBLIC_KEY, true, handler);
  }
  if (params.allowAuthenticated) {
    Reflect.defineMetadata(ALLOW_AUTHENTICATED_KEY, true, handler);
  }
  if (params.permission) {
    Reflect.defineMetadata(REQUIRE_PERMISSION_KEY, params.permission, handler);
  }
  const request: { user?: AuthenticatedUser; rbacContext?: unknown } = {
    user: params.user,
  };
  const context = {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
  return { context, request };
}

describe('RbacGuard default-deny enforcement', () => {
  const baseUser: AuthenticatedUser = {
    userId: 'user-1',
    email: 'user@nexhr.io',
    tenantId: 'tenant-1',
    roleKeys: ['EMPLOYEE'],
    tokenVersion: 1,
    sessionId: 'sess-1',
  };

  it('denies routes missing @Public(), @AllowAuthenticated(), or @RequirePermission()', async () => {
    const guard = new RbacGuard(
      new Reflector(),
      { evaluatePermission: vi.fn() } as unknown as DynamicRbacEngineService,
      { getActorEmployeeContext: vi.fn() } as unknown as AuthIamService,
    );

    const { context } = makeContext({ user: baseUser });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('allows @Public() routes without user context', async () => {
    const guard = new RbacGuard(
      new Reflector(),
      { evaluatePermission: vi.fn() } as unknown as DynamicRbacEngineService,
      { getActorEmployeeContext: vi.fn() } as unknown as AuthIamService,
    );

    const { context } = makeContext({ isPublic: true });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('enforces @RequirePermission() when both @AllowAuthenticated() and @RequirePermission() are present', async () => {
    const evaluatePermission = vi.fn().mockResolvedValue({
      allowed: false,
      decisionCode: 'DENIED_NO_GRANT',
      effectiveScope: null,
    });
    const guard = new RbacGuard(
      new Reflector(),
      { evaluatePermission } as unknown as DynamicRbacEngineService,
      {
        getActorEmployeeContext: vi.fn().mockResolvedValue({
          employeeId: 'emp-1',
          branchId: 'br-1',
          departmentId: 'dep-1',
        }),
      } as unknown as AuthIamService,
    );

    const { context } = makeContext({
      allowAuthenticated: true,
      permission: { target: 'payroll:cycles:approve', scope: 'TENANT' },
      user: baseUser,
    });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(evaluatePermission).toHaveBeenCalledTimes(1);
  });

  it('sets SELF rbacContext on @AllowAuthenticated() routes when user is present', async () => {
    const guard = new RbacGuard(
      new Reflector(),
      { evaluatePermission: vi.fn() } as unknown as DynamicRbacEngineService,
      {
        getActorEmployeeContext: vi.fn().mockResolvedValue({
          employeeId: 'emp-1',
          branchId: 'br-1',
          departmentId: 'dep-1',
        }),
      } as unknown as AuthIamService,
    );

    const { context, request } = makeContext({
      allowAuthenticated: true,
      user: baseUser,
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.rbacContext).toEqual({
      effectiveScope: 'SELF',
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dep-1',
    });
  });

  it('denies @RequirePermission() when tenantId is missing', async () => {
    const guard = new RbacGuard(
      new Reflector(),
      { evaluatePermission: vi.fn() } as unknown as DynamicRbacEngineService,
      { getActorEmployeeContext: vi.fn() } as unknown as AuthIamService,
    );

    const { context } = makeContext({
      permission: { target: 'core-hr:employees:read', scope: 'TENANT' },
      user: { ...baseUser, tenantId: null },
    });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('denies @RequirePermission() when tenantId is whitespace-only', async () => {
    const guard = new RbacGuard(
      new Reflector(),
      { evaluatePermission: vi.fn() } as unknown as DynamicRbacEngineService,
      { getActorEmployeeContext: vi.fn() } as unknown as AuthIamService,
    );

    const { context } = makeContext({
      permission: { target: 'core-hr:employees:read', scope: 'TENANT' },
      user: { ...baseUser, tenantId: '   ' },
    });

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('populates hasSensitiveSalaryGrant strictly from Dynamic RBAC grants (custom role allowed, revoked HR_ADMIN denied, wildcard-only denied)', async () => {
    const actorService = {
      getActorEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: 'emp-1',
        branchId: 'br-1',
        departmentId: 'dep-1',
      }),
    } as unknown as AuthIamService;

    // 1. Custom non-hardcoded role with explicit core-hr:contracts:read -> hasSensitiveSalaryGrant = true
    const evalCustom = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true, effectiveScope: 'BRANCH', decisionCode: 'ALLOWED' })
      .mockResolvedValueOnce({ allowed: true, effectiveScope: 'BRANCH', decisionCode: 'ALLOWED' });
    const guardCustom = new RbacGuard(
      new Reflector(),
      {
        evaluatePermission: evalCustom,
        getEffectivePermissions: vi.fn().mockResolvedValue({
          roleKeys: ['COMPENSATION_ANALYST'],
          permissions: ['core-hr:employees:read', 'core-hr:contracts:read'],
        }),
      } as unknown as DynamicRbacEngineService,
      actorService,
    );
    const ctxCustom = makeContext({
      permission: {
        target: 'core-hr:employees:read',
        scope: 'SELF',
        sensitivity: 'Personal',
      },
      user: { ...baseUser, roleKeys: ['COMPENSATION_ANALYST'] },
    });
    await expect(guardCustom.canActivate(ctxCustom.context)).resolves.toBe(true);
    expect(ctxCustom.request.rbacContext).toEqual({
      effectiveScope: 'BRANCH',
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dep-1',
      hasSensitiveSalaryGrant: true,
      hasPiiUnmask: false,
      grantedClassifications: ['Basic', 'Personal', 'Sensitive'],
    });
    expect(evalCustom).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        permissionTarget: 'core-hr:contracts:read',
        requestedScope: 'BRANCH',
        fieldSensitivity: 'Sensitive',
      }),
    );

    // 2. Named HR_ADMIN whose core-hr:contracts:read was revoked -> hasSensitiveSalaryGrant = false (NO role-name fallback!)
    const evalRevoked = vi.fn().mockResolvedValueOnce({
      allowed: true,
      effectiveScope: 'TENANT',
      decisionCode: 'ALLOWED',
    });
    const guardRevoked = new RbacGuard(
      new Reflector(),
      {
        evaluatePermission: evalRevoked,
        getEffectivePermissions: vi.fn().mockResolvedValue({
          roleKeys: ['HR_ADMIN'],
          permissions: ['core-hr:*', 'core-hr:employees:read'],
        }),
      } as unknown as DynamicRbacEngineService,
      actorService,
    );
    const ctxRevoked = makeContext({
      permission: {
        target: 'core-hr:employees:read',
        scope: 'SELF',
        sensitivity: 'Personal',
      },
      user: { ...baseUser, roleKeys: ['HR_ADMIN'] },
    });
    await expect(guardRevoked.canActivate(ctxRevoked.context)).resolves.toBe(true);
    expect(ctxRevoked.request.rbacContext).toEqual(
      expect.objectContaining({
        hasSensitiveSalaryGrant: false,
        hasPiiUnmask: false,
        grantedClassifications: ['Basic', 'Personal'],
      }),
    );
    // Zero extra evaluatePermission calls -> zero false-positive WORM denial audit logs!
    expect(evalRevoked).toHaveBeenCalledTimes(1);

    // 3. OWNER with ONLY *:* wildcard -> ADM-15 forbids wildcard Sensitive salary grant
    const evalWildcard = vi.fn().mockResolvedValueOnce({
      allowed: true,
      effectiveScope: 'TENANT',
      decisionCode: 'ALLOWED',
    });
    const guardWildcard = new RbacGuard(
      new Reflector(),
      {
        evaluatePermission: evalWildcard,
        getEffectivePermissions: vi.fn().mockResolvedValue({
          roleKeys: ['OWNER'],
          permissions: ['*:*'],
        }),
      } as unknown as DynamicRbacEngineService,
      actorService,
    );
    const ctxWildcard = makeContext({
      permission: {
        target: 'core-hr:employees:read',
        scope: 'SELF',
        sensitivity: 'Personal',
      },
      user: { ...baseUser, roleKeys: ['OWNER'] },
    });
    await expect(guardWildcard.canActivate(ctxWildcard.context)).resolves.toBe(true);
    expect(ctxWildcard.request.rbacContext).toEqual(
      expect.objectContaining({
        hasSensitiveSalaryGrant: false,
        hasPiiUnmask: false,
        grantedClassifications: ['Basic', 'Personal'],
      }),
    );
  });

  it('keeps recruitment:pii:unmask domain-isolated from core-hr Sensitive salary and respects ABAC condition failures', async () => {
    const actorService = {
      getActorEmployeeContext: vi.fn().mockResolvedValue({
        employeeId: 'emp-1',
        branchId: 'br-1',
        departmentId: 'dep-1',
      }),
    } as unknown as AuthIamService;

    // Recruiter with recruitment:pii:unmask calling GET /employees -> hasPiiUnmask=true, hasSensitiveSalaryGrant=false, NOT Sensitive on core-hr!
    const evalRecruiter = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true, effectiveScope: 'TENANT', decisionCode: 'ALLOWED' })
      .mockResolvedValueOnce({ allowed: true, effectiveScope: 'TENANT', decisionCode: 'ALLOWED' });
    const guardRecruiter = new RbacGuard(
      new Reflector(),
      {
        evaluatePermission: evalRecruiter,
        getEffectivePermissions: vi.fn().mockResolvedValue({
          roleKeys: ['RECRUITER'],
          permissions: ['core-hr:employees:read', 'recruitment:pii:unmask'],
        }),
      } as unknown as DynamicRbacEngineService,
      actorService,
    );
    const ctxRecruiter = makeContext({
      permission: {
        target: 'core-hr:employees:read',
        scope: 'SELF',
        sensitivity: 'Personal',
      },
      user: { ...baseUser, roleKeys: ['RECRUITER'] },
    });
    await expect(guardRecruiter.canActivate(ctxRecruiter.context)).resolves.toBe(true);
    expect(ctxRecruiter.request.rbacContext).toEqual(
      expect.objectContaining({
        hasSensitiveSalaryGrant: false,
        hasPiiUnmask: true,
        grantedClassifications: ['Basic', 'Personal'],
      }),
    );

    // Custom role with core-hr:salary:read whose ABAC condition fails -> hasSensitiveSalaryGrant=false
    const evalAbacFail = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true, effectiveScope: 'TENANT', decisionCode: 'ALLOWED' })
      .mockResolvedValueOnce({ allowed: false, effectiveScope: null, decisionCode: 'DENIED_CONDITION_FAILED' });
    const guardAbacFail = new RbacGuard(
      new Reflector(),
      {
        evaluatePermission: evalAbacFail,
        getEffectivePermissions: vi.fn().mockResolvedValue({
          roleKeys: ['CONDITIONAL_PAYROLL'],
          permissions: ['core-hr:employees:read', 'core-hr:salary:read'],
        }),
      } as unknown as DynamicRbacEngineService,
      actorService,
    );
    const ctxAbacFail = makeContext({
      permission: {
        target: 'core-hr:employees:read',
        scope: 'SELF',
        sensitivity: 'Personal',
      },
      user: { ...baseUser, roleKeys: ['CONDITIONAL_PAYROLL'] },
    });
    await expect(guardAbacFail.canActivate(ctxAbacFail.context)).resolves.toBe(true);
    expect(ctxAbacFail.request.rbacContext).toEqual(
      expect.objectContaining({
        hasSensitiveSalaryGrant: false,
        grantedClassifications: ['Basic', 'Personal'],
      }),
    );
  });
});
