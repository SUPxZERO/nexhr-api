import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ClsService } from 'nestjs-cls';
import { describe, expect, it, vi } from 'vitest';
import { IS_PUBLIC_KEY } from '../decorators';
import { JwtAuthGuard } from './jwt-auth.guard';
import type { AuthIamService } from '../../modules/auth-iam/services/auth-iam.service';
import type { LeanNestAuthRtrService } from '../../modules/auth-iam/services/sub-modules/lean-nest-auth-rtr.service';

function makeContext(params: {
  isPublic?: boolean;
  cookies?: Record<string, string | undefined>;
  headers?: Record<string, string | string[] | undefined>;
}) {
  const handler = () => {};
  const cls = class TestController {};
  if (params.isPublic) {
    Reflect.defineMetadata(IS_PUBLIC_KEY, true, handler);
  }
  const request: Record<string, unknown> = {
    cookies: params.cookies ?? {},
    headers: params.headers ?? {},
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

describe('JwtAuthGuard', () => {
  it('allows @Public() routes without a token', async () => {
    const guard = new JwtAuthGuard(
      new Reflector(),
      { verifyToken: vi.fn() } as unknown as LeanNestAuthRtrService,
      {} as unknown as AuthIamService,
      { set: vi.fn() } as unknown as ClsService,
    );

    const { context } = makeContext({ isPublic: true });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('rejects requests with missing or whitespace-only tokens', async () => {
    const verifyToken = vi.fn();
    const guard = new JwtAuthGuard(
      new Reflector(),
      { verifyToken } as unknown as LeanNestAuthRtrService,
      {} as unknown as AuthIamService,
      { set: vi.fn() } as unknown as ClsService,
    );

    const missing = makeContext({});
    await expect(guard.canActivate(missing.context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const blankCookie = makeContext({ cookies: { nexhr_access: '   ' } });
    await expect(guard.canActivate(blankCookie.context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('accepts case-insensitive Authorization Bearer header and rejects missing claims.sub', async () => {
    const verifyToken = vi
      .fn()
      .mockResolvedValueOnce({ typ: 'access', sub: '', sid: 's1', tv: 1 });
    const guard = new JwtAuthGuard(
      new Reflector(),
      { verifyToken } as unknown as LeanNestAuthRtrService,
      {} as unknown as AuthIamService,
      { set: vi.fn() } as unknown as ClsService,
    );

    const { context } = makeContext({
      headers: { Authorization: 'bearer eyJ.token' },
    });
    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(verifyToken).toHaveBeenCalledWith('eyJ.token');
  });

  it('accepts arbitrary Authorization header casing (e.g. AUTHORIZATION)', async () => {
    const verifyToken = vi.fn().mockResolvedValueOnce({
      typ: 'access',
      sub: 'user-1',
      email: 'u@nexhr.io',
      tid: 'tenant-1',
      sid: 'sess-1',
      tv: 1,
    });
    const validateAccessTokenAccount = vi
      .fn()
      .mockResolvedValueOnce({ email: 'u@nexhr.io' });
    const isSessionActive = vi.fn().mockResolvedValueOnce(true);
    const getUserRoleKeys = vi.fn().mockResolvedValueOnce(['HR_ADMIN']);
    const clsSet = vi.fn();

    const guard = new JwtAuthGuard(
      new Reflector(),
      { verifyToken } as unknown as LeanNestAuthRtrService,
      {
        validateAccessTokenAccount,
        isSessionActive,
        getUserRoleKeys,
      } as unknown as AuthIamService,
      { set: clsSet } as unknown as ClsService,
    );

    const { context, request } = makeContext({
      headers: { AUTHORIZATION: 'Bearer upper.case.token' },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(verifyToken).toHaveBeenCalledWith('upper.case.token');
    expect(request.tenantId).toBe('tenant-1');
    expect(clsSet).toHaveBeenCalledWith('tenantId', 'tenant-1');
  });

  it('rejects blank sid, non-integer tokenVersion, and multi-token Bearer headers', async () => {
    const verifyToken = vi
      .fn()
      .mockResolvedValueOnce({ typ: 'access', sub: 'user-1', sid: '   ', tv: 1 })
      .mockResolvedValueOnce({ typ: 'access', sub: 'user-1', sid: 's1', tv: 0 });
    const guard = new JwtAuthGuard(
      new Reflector(),
      { verifyToken } as unknown as LeanNestAuthRtrService,
      {} as unknown as AuthIamService,
      { set: vi.fn() } as unknown as ClsService,
    );

    await expect(
      guard.canActivate(
        makeContext({ headers: { authorization: 'Bearer tok.one' } }).context,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    await expect(
      guard.canActivate(
        makeContext({ headers: { authorization: 'Bearer tok.two' } }).context,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    // Multi-segment Bearer header rejected before verifyToken
    await expect(
      guard.canActivate(
        makeContext({
          headers: { authorization: 'Bearer tok1 tok2' },
        }).context,
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(verifyToken).toHaveBeenCalledTimes(2);
  });
});
