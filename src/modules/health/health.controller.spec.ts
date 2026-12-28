import { HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';
import {
  HEALTH_CHECK_TIMEOUT_MS,
  HealthController,
} from './health.controller';

function makeResponse() {
  const status = vi.fn();
  return {
    res: { status } as unknown as Response,
    status,
  };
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

  it('returns 200 ok when DB is least-privilege and Redis is unconfigured', async () => {
    delete process.env.REDIS_URL;
    const $queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce([{ rolsuper: false, rolbypassrls: false }]);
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
  });

  it('returns 503 degraded without leaking internal role metadata when DB role is privileged', async () => {
    delete process.env.REDIS_URL;
    const $queryRaw = vi
      .fn()
      .mockResolvedValueOnce([{ '?column?': 1 }])
      .mockResolvedValueOnce([{ rolsuper: true, rolbypassrls: false }]);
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
  });

  it('returns 503 degraded without leaking credentials, host, or stack on DB error', async () => {
    delete process.env.REDIS_URL;
    const $queryRaw = vi
      .fn()
      .mockRejectedValueOnce(
        new Error('connect ECONNREFUSED postgres://admin:secret@db.internal:5432'),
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
  });

  it('times out hanging DB checks cleanly instead of hanging sockets forever', async () => {
    vi.useFakeTimers();
    delete process.env.REDIS_URL;
    const $queryRaw = vi.fn().mockReturnValue(new Promise(() => {}));
    const controller = new HealthController({
      $queryRaw,
    } as unknown as TenantPrismaService);
    const { res, status } = makeResponse();

    const pending = controller.getHealth(res);
    await vi.advanceTimersByTimeAsync(HEALTH_CHECK_TIMEOUT_MS + 10);
    const body = await pending;

    expect(status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(body.status).toBe('degraded');
    expect(body.db).toBe('down');
  });
});
