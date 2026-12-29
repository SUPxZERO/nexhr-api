import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';
import {
  IdempotencyInterceptor,
  computeRequestHash,
  isBypassedAuthEndpoint,
} from './idempotency.interceptor';

function createHttpContext(reqOverrides: {
  method?: string;
  originalUrl?: string;
  headers?: Record<string, string | undefined>;
  body?: unknown;
  query?: unknown;
  params?: unknown;
  user?: { tenantId?: string; userId?: string };
}): {
  context: ExecutionContext;
  statusCalls: number[];
  setHeaders: Record<string, string>;
} {
  const headers = Object.fromEntries(
    Object.entries(reqOverrides.headers ?? {}).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  const statusCalls: number[] = [];
  const setHeaders: Record<string, string> = {};

  const request = {
    method: reqOverrides.method ?? 'POST',
    originalUrl: reqOverrides.originalUrl ?? '/api/v1/leave/requests',
    url: reqOverrides.originalUrl ?? '/api/v1/leave/requests',
    body: reqOverrides.body ?? { days: 1 },
    query: reqOverrides.query,
    params: reqOverrides.params,
    user: reqOverrides.user,
    header: (name: string) => headers[name.toLowerCase()],
  };

  const response = {
    statusCode: 201,
    status: (code: number) => {
      statusCalls.push(code);
      response.statusCode = code;
      return response;
    },
    setHeader: (name: string, value: string) => {
      setHeaders[name] = value;
    },
  };

  const context = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;

  return { context, statusCalls, setHeaders };
}

describe('IdempotencyInterceptor hardening', () => {
  it('scopes computeRequestHash by userId so two users in the same tenant cannot collide', () => {
    const hashUserA = computeRequestHash(
      'POST',
      '/api/v1/leave/requests',
      { leaveTypeCode: 'ANNUAL' },
      'user-a',
    );
    const hashUserB = computeRequestHash(
      'POST',
      '/api/v1/leave/requests',
      { leaveTypeCode: 'ANNUAL' },
      'user-b',
    );

    expect(hashUserA).not.toBe(hashUserB);
  });

  it('bypasses /api/v1/auth/* cookie-issuing and MFA/WebAuthn endpoints', async () => {
    const bypassed = [
      '/api/v1/auth/login',
      '/api/v1/auth/refresh',
      '/api/v1/auth/logout',
      '/api/v1/auth/switch-tenant',
      '/api/v1/auth/totp/setup',
      '/api/v1/auth/webauthn/register/options',
      '/api/v1/auth/webauthn/register/verify',
      '/api/v1/auth/webauthn/login/options',
      '/api/v1/auth/webauthn/login/verify',
    ];

    for (const path of bypassed) {
      expect(isBypassedAuthEndpoint(path), `Expected bypass on ${path}`).toBe(
        true,
      );
    }
    expect(isBypassedAuthEndpoint('/api/v1/employees')).toBe(false);

    const runInTenantTransaction = vi.fn();
    const interceptor = new IdempotencyInterceptor(
      { runInTenantTransaction } as unknown as TenantPrismaService,
      { get: () => 'tenant-1' } as unknown as ClsService,
    );

    const { context } = createHttpContext({
      method: 'POST',
      originalUrl: '/api/v1/auth/switch-tenant',
      headers: { 'idempotency-key': 'same-key' },
      user: { tenantId: 'tenant-1', userId: 'user-1' },
    });

    const result = await lastValueFrom(
      interceptor.intercept(context, { handle: () => of({ switched: true }) }),
    );
    expect(result).toEqual({ switched: true });
    expect(runInTenantTransaction).not.toHaveBeenCalled();
  });

  it('prevents cross-user response replay on colliding Idempotency-Key within the same tenant', async () => {
    const store = new Map<
      string,
      {
        tenantId: string;
        idempotencyKey: string;
        requestHash: string;
        statusCode: number;
        responseBody: unknown;
        expiresAt: Date;
      }
    >();

    const mockPrisma = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          idempotencyRecord: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              const k = `${String(data.tenantId)}:${String(data.idempotencyKey)}`;
              if (store.has(k)) {
                const err = new Error('Unique constraint') as Error & {
                  code: string;
                };
                err.code = 'P2002';
                throw err;
              }
              store.set(k, {
                tenantId: String(data.tenantId),
                idempotencyKey: String(data.idempotencyKey),
                requestHash: String(data.requestHash),
                statusCode: Number(data.statusCode),
                responseBody: data.responseBody,
                expiresAt: data.expiresAt as Date,
              });
            },
            findUnique: async ({
              where,
            }: {
              where: {
                tenantId_idempotencyKey: {
                  tenantId: string;
                  idempotencyKey: string;
                };
              };
            }) => {
              const { tenantId, idempotencyKey } = where.tenantId_idempotencyKey;
              return store.get(`${tenantId}:${idempotencyKey}`) ?? null;
            },
            updateMany: async ({
              where,
              data,
            }: {
              where: { tenantId: string; idempotencyKey: string };
              data: Record<string, unknown>;
            }) => {
              const k = `${where.tenantId}:${where.idempotencyKey}`;
              const row = store.get(k);
              if (!row) return { count: 0 };
              store.set(k, {
                ...row,
                statusCode: Number(data.statusCode ?? row.statusCode),
                responseBody: data.responseBody ?? row.responseBody,
                expiresAt: (data.expiresAt as Date) ?? row.expiresAt,
              });
              return { count: 1 };
            },
          },
        }),
    } as unknown as TenantPrismaService;

    let activeUserId = 'user-a';
    const mockCls = {
      get: (key: string) =>
        key === 'tenantId' ? 'tenant-1' : key === 'userId' ? activeUserId : undefined,
    } as unknown as ClsService;

    const interceptor = new IdempotencyInterceptor(mockPrisma, mockCls);

    // User A executes request
    const ctxA = createHttpContext({
      headers: { 'idempotency-key': 'shared-idem-key' },
      body: { amount: 100 },
    });
    const resA = await lastValueFrom(
      interceptor.intercept(ctxA.context, {
        handle: () => of({ owner: 'user-a', secret: 'alpha' }),
      }),
    );
    expect(resA).toEqual({ owner: 'user-a', secret: 'alpha' });

    // User A retries -> replays cleanly
    const ctxARetry = createHttpContext({
      headers: { 'idempotency-key': 'shared-idem-key' },
      body: { amount: 100 },
    });
    const resARetry = await lastValueFrom(
      interceptor.intercept(ctxARetry.context, {
        handle: () => of({ owner: 'should-not-run' }),
      }),
    );
    expect(resARetry).toEqual({ owner: 'user-a', secret: 'alpha' });
    expect(ctxARetry.setHeaders['Idempotency-Replayed']).toBe('true');

    // User B in same tenant reuses same key & body -> 409 Conflict (never sees User A's response)
    activeUserId = 'user-b';
    const ctxB = createHttpContext({
      headers: { 'idempotency-key': 'shared-idem-key' },
      body: { amount: 100 },
    });
    await expect(
      lastValueFrom(
        interceptor.intercept(ctxB.context, {
          handle: () => of({ owner: 'user-b' }),
        }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('fails closed with 503 ServiceUnavailableException on non-P2002 database errors', async () => {
    const mockPrisma = {
      runInTenantTransaction: async () => {
        const dbErr = new Error('canceling statement due to lock timeout') as Error & {
          code: string;
        };
        dbErr.code = '55P03';
        throw dbErr;
      },
    } as unknown as TenantPrismaService;

    const mockCls = {
      get: (key: string) =>
        key === 'tenantId' ? 'tenant-1' : key === 'userId' ? 'user-1' : undefined,
    } as unknown as ClsService;

    const interceptor = new IdempotencyInterceptor(mockPrisma, mockCls);
    const handlerSpy = vi.fn(() => of({ ok: true }));
    const { context } = createHttpContext({
      headers: { 'idempotency-key': 'idem-db-down' },
    });

    await expect(
      lastValueFrom(interceptor.intercept(context, { handle: handlerSpy })),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(handlerSpy).not.toHaveBeenCalled();
  });

  it('rejects overly long or control-character Idempotency-Key values', () => {
    const interceptor = new IdempotencyInterceptor(
      { runInTenantTransaction: vi.fn() } as unknown as TenantPrismaService,
      { get: () => 'tenant-1' } as unknown as ClsService,
    );

    const longCtx = createHttpContext({
      headers: { 'idempotency-key': 'a'.repeat(129) },
    });
    expect(() =>
      interceptor.intercept(longCtx.context, { handle: () => of({ ok: true }) }),
    ).toThrow();

    const crlfCtx = createHttpContext({
      headers: { 'idempotency-key': 'bad\r\nkey' },
    });
    expect(() =>
      interceptor.intercept(crlfCtx.context, { handle: () => of({ ok: true }) }),
    ).toThrow();
  });

  it('releases the IN_PROGRESS lock instead of caching 5xx responses', async () => {
    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const updateMany = vi.fn().mockResolvedValue({ count: 1 });
    const mockPrisma = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          idempotencyRecord: {
            create: async () => undefined,
            updateMany,
            deleteMany,
          },
        }),
    } as unknown as TenantPrismaService;

    const interceptor = new IdempotencyInterceptor(
      mockPrisma,
      {
        get: (key: string) =>
          key === 'tenantId' ? 'tenant-1' : key === 'userId' ? 'user-1' : undefined,
      } as unknown as ClsService,
    );

    const { context } = createHttpContext({
      headers: { 'idempotency-key': 'key-500' },
    });
    const res = context.switchToHttp().getResponse<{ statusCode: number }>();
    res.statusCode = 500;

    const result = await lastValueFrom(
      interceptor.intercept(context, {
        handle: () => of({ error: 'downstream failure' }),
      }),
    );

    expect(result).toEqual({ error: 'downstream failure' });
    expect(updateMany).not.toHaveBeenCalled();
    expect(deleteMany).toHaveBeenCalledTimes(1);
  });

  it('rejects raw JSON prototype-pollution keys in body or query BEFORE ValidationPipe / controller runs', () => {
    const interceptor = new IdempotencyInterceptor(
      { runInTenantTransaction: vi.fn() } as unknown as TenantPrismaService,
      { get: () => 'tenant-1' } as unknown as ClsService,
    );
    const handlerSpy = vi.fn(() => of({ ok: true }));

    // Poisoned POST body without Idempotency-Key (even on /auth/login)
    const poisonedBodyCtx = createHttpContext({
      method: 'POST',
      originalUrl: '/api/v1/auth/login',
      body: JSON.parse('{"email":"a@b.c","__proto__":{"isAdmin":true}}'),
    });
    expect(() =>
      interceptor.intercept(poisonedBodyCtx.context, { handle: handlerSpy }),
    ).toThrow(BadRequestException);

    // Poisoned GET query object
    const poisonedQueryCtx = createHttpContext({
      method: 'GET',
      originalUrl: '/api/v1/employees',
      body: undefined,
      query: JSON.parse('{"filter":{"constructor":{"prototype":{"x":1}}}}'),
    });
    expect(() =>
      interceptor.intercept(poisonedQueryCtx.context, { handle: handlerSpy }),
    ).toThrow(BadRequestException);

    expect(handlerSpy).not.toHaveBeenCalled();
  });
});
