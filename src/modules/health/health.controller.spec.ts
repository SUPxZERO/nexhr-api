import { HttpStatus } from '@nestjs/common';
import { HEADERS_METADATA } from '@nestjs/common/constants';
import type { Response } from 'express';
import type Redis from 'ioredis';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IS_PUBLIC_KEY } from '../../common/decorators';
import type { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';
import {
  HEALTH_CHECK_TIMEOUT_MS,
  HealthController,
  HealthResponseDto,
} from './health.controller';

function makeResponse() {
  const status = vi.fn();
  return {
    res: { status } as unknown as Response,
    status,
  };
}

class TestableHealthController extends HealthController {
  constructor(
    tenantPrisma: TenantPrismaService,
    private readonly redisFactory?: (redisUrl: string) => Redis,
  ) {
    super(tenantPrisma);
  }

  protected override createRedisClient(redisUrl: string): Redis {
    if (this.redisFactory) {
      return this.redisFactory(redisUrl);
    }
    return super.createRedisClient(redisUrl);
  }
}

describe('HealthController', () => {
  const originalRedisUrl = process.env.REDIS_URL;

  afterEach(() => {
    vi.useRealTimers();
    if (originalRedisUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = originalRedisUrl;
    }
  });

  it('declares @Public(), Cache-Control: no-store, X-Content-Type-Options: nosniff, @Throttle(60/60s), and explicit DTO types', () => {
    const handler = HealthController.prototype.getHealth;
    expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBe(true);

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as
      | Array<{ name: string; value: string }>
      | undefined;
    expect(headers).toEqual(
      expect.arrayContaining([
        { name: 'Cache-Control', value: 'no-store' },
        { name: 'X-Content-Type-Options', value: 'nosniff' },
      ]),
    );
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(60);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60000);

    const keys =
      (Reflect.getMetadata(
        'swagger/apiModelPropertiesArray',
        HealthResponseDto.prototype,
      ) as string[] | undefined) ?? [];
    expect(keys.length).toBe(4);
    for (const rawKey of keys) {
      const field = rawKey.replace(/^:/, '');
      const meta = Reflect.getMetadata(
        'swagger/apiModelProperties',
        HealthResponseDto.prototype,
        field,
      ) as { type?: unknown } | undefined;
      expect(meta?.type).toBe(String);
    }
  });

  it('returns 200 ok when DB is least-privilege and Redis is unconfigured', async () => {
    delete process.env.REDIS_URL;
    const $queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce([
        {
          rolname: 'nexhr_app',
          rolsuper: false,
          rolbypassrls: false,
          rolcreaterole: false,
          rolcreatedb: false,
        },
      ]);
    const controller = new HealthController({
      $queryRaw,
    } as unknown as TenantPrismaService);
    const { res, status } = makeResponse();

    const body = await controller.getHealth(res);

    expect(status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(body).toEqual({
      status: 'ok',
      db: 'up',
      redis: 'unconfigured',
      timestamp: expect.any(String),
    });
    expect('rlsRole' in body).toBe(false);
    expect(Object.keys(body).sort()).toEqual([
      'db',
      'redis',
      'status',
      'timestamp',
    ]);
  });

  it('fails closed with 503 degraded when DB role is privileged, migrator, createrole/createdb, or unknown (empty pg_roles)', async () => {
    delete process.env.REDIS_URL;

    const unsafeRoleRows = [
      [{ rolsuper: true, rolbypassrls: false }],
      [{ rolsuper: false, rolbypassrls: true }],
      [{ rolsuper: false, rolbypassrls: false, rolcreaterole: true }],
      [{ rolsuper: false, rolbypassrls: false, rolcreatedb: true }],
      [{ rolname: 'nexhr_migrator', rolsuper: false, rolbypassrls: false }],
      [], // empty pg_roles -> unknown -> MUST fail closed
    ];

    for (const rows of unsafeRoleRows) {
      const $queryRaw = vi
        .fn()
        .mockResolvedValueOnce([{ '?column?': 1 }])
        .mockResolvedValueOnce(rows);
      const controller = new HealthController({
        $queryRaw,
      } as unknown as TenantPrismaService);
      const { res, status } = makeResponse();

      const body = await controller.getHealth(res);

      expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
      expect(body.status).toBe('degraded');
      expect(body.db).toBe('up');
      expect(Object.keys(body).sort()).toEqual([
        'db',
        'redis',
        'status',
        'timestamp',
      ]);
    }
  });

  it('returns 503 degraded without leaking credentials, host, OS/Node version, or stack on DB error', async () => {
    delete process.env.REDIS_URL;
    const $queryRaw = vi
      .fn()
      .mockRejectedValueOnce(
        new Error(
          'connect ECONNREFUSED postgres://admin:secret@db.internal:5432/nexhr (Node v22.13.0)',
        ),
      );
    const controller = new HealthController({
      $queryRaw,
    } as unknown as TenantPrismaService);
    const { res, status } = makeResponse();

    const body = await controller.getHealth(res);

    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(body).toEqual({
      status: 'degraded',
      db: 'down',
      redis: 'unconfigured',
      timestamp: expect.any(String),
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('secret');
    expect(serialized).not.toContain('db.internal');
    expect(serialized).not.toContain('ECONNREFUSED');
    expect(serialized).not.toContain('v22');
  });

  it('handles malformed REDIS_URL constructor errors safely without throwing 500 or leaking credentials', async () => {
    process.env.REDIS_URL = 'rediss://:supersecret@redis.internal:6379';
    const $queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce([{ rolsuper: false, rolbypassrls: false }]);
    const controller = new TestableHealthController(
      { $queryRaw } as unknown as TenantPrismaService,
      () => {
        throw new Error(
          'Invalid Redis URI rediss://:supersecret@redis.internal:6379',
        );
      },
    );
    const { res, status } = makeResponse();

    const body = await controller.getHealth(res);

    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(body).toEqual({
      status: 'degraded',
      db: 'up',
      redis: 'down',
      timestamp: expect.any(String),
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('supersecret');
    expect(serialized).not.toContain('redis.internal');
  });

  it('resets failed Redis client and recovers cleanly to 200 ok when Redis returns PONG', async () => {
    process.env.REDIS_URL = 'redis://localhost:6379';
    let attempt = 0;
    const disconnectSpies: Array<ReturnType<typeof vi.fn>> = [];

    const $queryRaw = vi.fn().mockImplementation(() => {
      if ($queryRaw.mock.calls.length % 2 === 1) {
        return Promise.resolve([{ '?column?': 1 }]);
      }
      return Promise.resolve([{ rolsuper: false, rolbypassrls: false }]);
    });

    const controller = new TestableHealthController(
      { $queryRaw } as unknown as TenantPrismaService,
      () => {
        attempt += 1;
        const disconnect = vi.fn();
        disconnectSpies.push(disconnect);
        if (attempt === 1) {
          return {
            status: 'wait',
            connect: vi
              .fn()
              .mockRejectedValue(
                new Error('ECONNREFUSED redis://:pw@redis.internal:6379'),
              ),
            ping: vi.fn(),
            disconnect,
            quit: vi.fn().mockResolvedValue('OK'),
          } as unknown as Redis;
        }
        return {
          status: 'ready',
          connect: vi.fn(),
          ping: vi.fn().mockResolvedValue('PONG'),
          disconnect,
          quit: vi.fn().mockResolvedValue('OK'),
        } as unknown as Redis;
      },
    );

    const first = makeResponse();
    const firstBody = await controller.getHealth(first.res);
    expect(first.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(firstBody.redis).toBe('down');
    expect(disconnectSpies[0]).toHaveBeenCalledTimes(1);

    const second = makeResponse();
    const secondBody = await controller.getHealth(second.res);
    expect(second.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(secondBody.status).toBe('ok');
    expect(secondBody.redis).toBe('up');

    await controller.onModuleDestroy();
    expect(disconnectSpies[1]).toHaveBeenCalledTimes(1);
  });

  it('times out hanging DB and Redis checks cleanly instead of hanging sockets forever', async () => {
    vi.useFakeTimers();
    process.env.REDIS_URL = 'redis://localhost:6379';
    const disconnect = vi.fn();
    const $queryRaw = vi.fn().mockReturnValue(new Promise(() => {}));
    const controller = new TestableHealthController(
      { $queryRaw } as unknown as TenantPrismaService,
      () =>
        ({
          status: 'ready',
          connect: vi.fn(),
          ping: vi.fn().mockReturnValue(new Promise(() => {})),
          disconnect,
          quit: vi.fn().mockReturnValue(new Promise(() => {})),
        }) as unknown as Redis,
    );
    const { res, status } = makeResponse();

    const pending = controller.getHealth(res);
    await vi.advanceTimersByTimeAsync(HEALTH_CHECK_TIMEOUT_MS + 10);
    const body = await pending;

    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(body.status).toBe('degraded');
    expect(body.db).toBe('down');
    expect(body.redis).toBe('down');
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('coalesces concurrent public /health probes into a single in-flight DB check', async () => {
    delete process.env.REDIS_URL;
    let resolvePing!: (val: unknown) => void;
    const pingPromise = new Promise((resolve) => {
      resolvePing = resolve;
    });

    const $queryRaw = vi
      .fn()
      .mockReturnValueOnce(pingPromise)
      .mockResolvedValueOnce([{ rolsuper: false, rolbypassrls: false }]);

    const controller = new HealthController({
      $queryRaw,
    } as unknown as TenantPrismaService);

    const responses = Array.from({ length: 5 }, () => makeResponse());
    const pendingAll = Promise.all(
      responses.map(({ res }) => controller.getHealth(res)),
    );

    resolvePing([{ '?column?': 1 }]);
    const bodies = await pendingAll;

    // 5 concurrent callers share 1 SELECT 1 + 1 pg_roles check = 2 queries total
    expect($queryRaw).toHaveBeenCalledTimes(2);
    for (let i = 0; i < responses.length; i += 1) {
      expect(responses[i].status).toHaveBeenCalledWith(HttpStatus.OK);
      expect(bodies[i].status).toBe('ok');
    }
  });
});
