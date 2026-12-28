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
  permission?: { target: string; scope?: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT' };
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
});
