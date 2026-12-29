import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { afterEach, describe, expect, it } from 'vitest';
import { LeanNestAuthRtrService } from '../../modules/auth-iam/services/sub-modules/lean-nest-auth-rtr.service';
import { CsrfGuard, isParsedOriginAllowed, parseHttpOrigin } from './csrf.guard';

function makeContext(params: {
  method?: string;
  path?: string;
  isPublic?: boolean;
  cookies?: Record<string, string | undefined>;
  headers?: Record<string, string | string[] | undefined>;
}): ExecutionContext {
  const handler = () => {};
  const cls = class TestController {};
  if (params.isPublic) {
    Reflect.defineMetadata('nexhr:isPublic', true, handler);
  }
  return {
    getHandler: () => handler,
    getClass: () => cls,
    switchToHttp: () => ({
      getRequest: () => ({
        method: params.method ?? 'POST',
        path: params.path ?? '/api/v1/employees',
        originalUrl: params.path ?? '/api/v1/employees',
        cookies: params.cookies ?? {},
        headers: params.headers ?? {},
      }),
    }),
  } as unknown as ExecutionContext;
}

describe('CsrfGuard parsed origin and non-test /auth/refresh enforcement', () => {
  const origNodeEnv = process.env.NODE_ENV;
  const origCorsOrigin = process.env.CORS_ORIGIN;
  const origAllowedOrigins = process.env.ALLOWED_ORIGINS;

  afterEach(() => {
    if (origNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = origNodeEnv;

    if (origCorsOrigin === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = origCorsOrigin;

    if (origAllowedOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
    else process.env.ALLOWED_ORIGINS = origAllowedOrigins;
  });

  it('compares parsed URL origins so trailing slashes in CORS_ORIGIN never break valid requests', () => {
    expect(parseHttpOrigin('https://app.nexhr.io/')).toBe('https://app.nexhr.io');
    expect(parseHttpOrigin('null')).toBeNull();
    expect(
      isParsedOriginAllowed('https://app.nexhr.io', ['https://app.nexhr.io/']),
    ).toBe(true);
    expect(
      isParsedOriginAllowed('https://app.nexhr.io/en-US/dashboard?x=1', [
        'https://app.nexhr.io/',
      ]),
    ).toBe(true);
    expect(
      isParsedOriginAllowed('https://app.nexhr.io.evil.example', [
        'https://app.nexhr.io',
      ]),
    ).toBe(false);

    process.env.CORS_ORIGIN = 'https://app.nexhr.io/';
    const guard = new CsrfGuard(new Reflector(), new LeanNestAuthRtrService());

    expect(
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookies: { nexhr_access: 'jwt', nexhr_csrf: 'token-1' },
          headers: {
            origin: 'https://app.nexhr.io',
            'x-csrf-token': 'token-1',
          },
        }),
      ),
    ).toBe(true);
  });

  it('requires Origin/Referer header on /auth/refresh whenever NODE_ENV !== test', () => {
    process.env.CORS_ORIGIN = 'https://app.nexhr.io/';
    const guard = new CsrfGuard(new Reflector(), new LeanNestAuthRtrService());

    // Staging without Origin -> rejected
    process.env.NODE_ENV = 'staging';
    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'POST',
          path: '/api/v1/auth/refresh',
          isPublic: true,
          cookies: { nexhr_refresh: 'rt' },
          headers: {},
        }),
      ),
    ).toThrow(ForbiddenException);

    // Development without Origin -> rejected
    process.env.NODE_ENV = 'development';
    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'POST',
          path: '/api/v1/auth/refresh',
          isPublic: true,
          cookies: { nexhr_refresh: 'rt' },
          headers: {},
        }),
      ),
    ).toThrow(ForbiddenException);

    // Development with matching Origin -> allowed
    expect(
      guard.canActivate(
        makeContext({
          method: 'POST',
          path: '/api/v1/auth/refresh',
          isPublic: true,
          cookies: { nexhr_refresh: 'rt' },
          headers: { origin: 'https://app.nexhr.io' },
        }),
      ),
    ).toBe(true);

    // Test environment without Origin -> allowed for supertest convenience
    process.env.NODE_ENV = 'test';
    expect(
      guard.canActivate(
        makeContext({
          method: 'POST',
          path: '/api/v1/auth/refresh',
          isPublic: true,
          cookies: { nexhr_refresh: 'rt' },
          headers: {},
        }),
      ),
    ).toBe(true);
  });

  it('rejects whitespace-only CSRF token and handles alternate header casing & /auth/REFRESH', () => {
    process.env.CORS_ORIGIN = 'https://app.nexhr.io';
    const guard = new CsrfGuard(new Reflector(), new LeanNestAuthRtrService());
    process.env.NODE_ENV = 'production';

    // Whitespace-only cookie + header must fail closed
    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookies: { nexhr_access: 'jwt', nexhr_csrf: '   ' },
          headers: {
            origin: 'https://app.nexhr.io',
            'x-csrf-token': '   ',
          },
        }),
      ),
    ).toThrow(ForbiddenException);

    // Uppercase header names still validate properly (matching succeeds)
    expect(
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookies: { nexhr_access: 'jwt', nexhr_csrf: 'tok-abc' },
          headers: {
            Origin: 'https://app.nexhr.io',
            'X-CSRF-Token': 'tok-abc',
          },
        }),
      ),
    ).toBe(true);

    // Uppercase Origin with evil domain must still be rejected
    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookies: { nexhr_access: 'jwt', nexhr_csrf: 'tok-abc' },
          headers: {
            Origin: 'https://evil.example',
            'X-CSRF-Token': 'tok-abc',
          },
        }),
      ),
    ).toThrow(ForbiddenException);

    // Mixed-case /auth/REFRESH cannot bypass Origin requirement
    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'POST',
          path: '/api/v1/auth/REFRESH',
          isPublic: true,
          cookies: { nexhr_refresh: 'rt' },
          headers: {},
        }),
      ),
    ).toThrow(ForbiddenException);

    // Case-insensitive Bearer header allows cookie-less API call
    expect(
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookies: {},
          headers: { Authorization: 'bearer eyJ.valid.token' },
        }),
      ),
    ).toBe(true);
  });

  it('fails closed on duplicate array Origin headers and wildcard-only CORS_ORIGIN in production', () => {
    process.env.NODE_ENV = 'development';
    process.env.CORS_ORIGIN = 'https://app.nexhr.io';
    const guard = new CsrfGuard(new Reflector(), new LeanNestAuthRtrService());

    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookies: { nexhr_access: 'jwt', nexhr_csrf: 'tok-1' },
          headers: {
            origin: ['https://app.nexhr.io', 'https://evil.example'],
            'x-csrf-token': 'tok-1',
          },
        }),
      ),
    ).toThrow(ForbiddenException);

    process.env.NODE_ENV = 'production';
    process.env.CORS_ORIGIN = '*';
    expect(() =>
      guard.canActivate(
        makeContext({
          method: 'POST',
          cookies: { nexhr_access: 'jwt', nexhr_csrf: 'tok-1' },
          headers: {
            origin: 'https://app.nexhr.io',
            'x-csrf-token': 'tok-1',
          },
        }),
      ),
    ).toThrow(ForbiddenException);
  });
});
