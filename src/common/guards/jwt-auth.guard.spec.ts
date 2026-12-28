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
});
