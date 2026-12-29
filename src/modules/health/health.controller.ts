import {
  Controller,
  Get,
  Header,
  HttpStatus,
  OnModuleDestroy,
  Res,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiProperty,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import Redis from 'ioredis';
import { Public } from '../../common/decorators';
import { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';

export class HealthResponseDto {
  @ApiProperty({ type: String, enum: ['ok', 'degraded'], example: 'ok' })
  status!: 'ok' | 'degraded';

  @ApiProperty({ type: String, enum: ['up', 'down'], example: 'up' })
  db!: 'up' | 'down';

  @ApiProperty({
    type: String,
    enum: ['up', 'down', 'unconfigured'],
    example: 'up',
  })
  redis!: 'up' | 'down' | 'unconfigured';

  @ApiProperty({ type: String, example: '2026-12-24T00:00:00.000Z' })
  timestamp!: string;
}

export const HEALTH_CHECK_TIMEOUT_MS = 2000;
const HEALTH_SHUTDOWN_QUIT_TIMEOUT_MS = 500;

interface HealthProbeSnapshot {
  isHealthy: boolean;
  db: 'up' | 'down';
  redis: 'up' | 'down' | 'unconfigured';
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Health check timed out'));
    }, timeoutMs);
    if (
      timer &&
      typeof timer === 'object' &&
      'unref' in timer &&
      typeof timer.unref === 'function'
    ) {
      timer.unref();
    }
    promise.then(
      (value) => {
        if (timer) clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      },
    );
  });
}

@ApiTags('health')
@Controller('health')
export class HealthController implements OnModuleDestroy {
  private redisClient: Redis | null = null;
  private redisInitUrl: string | null = null;
  private inflightProbe: Promise<HealthProbeSnapshot> | null = null;

  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async onModuleDestroy(): Promise<void> {
    const client = this.redisClient;
    this.redisClient = null;
    this.redisInitUrl = null;
    if (client) {
      try {
        await withTimeout(client.quit(), HEALTH_SHUTDOWN_QUIT_TIMEOUT_MS);
      } catch {
        // Fallback to immediate disconnect so container shutdown never hangs
      } finally {
        try {
          client.disconnect();
        } catch {
          // Ignore teardown errors
        }
      }
    }
  }

  @Public()
  @Get()
  @Throttle({ default: { ttl: 60000, limit: 60 } })
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({ summary: 'Service liveness and dependency health check' })
  @ApiOkResponse({ type: HealthResponseDto, description: 'Service is healthy' })
  @ApiServiceUnavailableResponse({
    type: HealthResponseDto,
    description: 'Database, Redis, or RLS privilege check failed',
  })
  async getHealth(
    @Res({ passthrough: true }) res: Response,
  ): Promise<HealthResponseDto> {
    const probe = await this.runCoalescedProbe();

    res.status(
      probe.isHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE,
    );

    // Deliberately return ONLY minimal safe readiness fields — never leak
    // rlsRole, DB/Redis URLs, credentials, hostnames, OS/Node versions, or errors.
    return {
      status: probe.isHealthy ? 'ok' : 'degraded',
      db: probe.db,
      redis: probe.redis,
      timestamp: new Date().toISOString(),
    };
  }

  private runCoalescedProbe(): Promise<HealthProbeSnapshot> {
    if (this.inflightProbe) {
      return this.inflightProbe;
    }

    const probePromise = (async (): Promise<HealthProbeSnapshot> => {
      const [dbCheck, redisStatus] = await Promise.all([
        this.checkDatabaseAndRls(),
        this.checkRedis(),
      ]);

      // Fail closed: require verified least-privilege DB role (reject unknown/privileged/error)
      const isHealthy =
        dbCheck.db === 'up' &&
        dbCheck.rlsRole === 'least-privilege' &&
        redisStatus !== 'down';

      return {
        isHealthy,
        db: dbCheck.db,
        redis: redisStatus,
      };
    })().finally(() => {
      if (this.inflightProbe === probePromise) {
        this.inflightProbe = null;
      }
    });

    this.inflightProbe = probePromise;
    return probePromise;
  }

  private async checkDatabaseAndRls(): Promise<{
    db: 'up' | 'down';
    rlsRole: 'least-privilege' | 'privileged' | 'unknown' | 'error';
  }> {
    try {
      return await withTimeout(
        (async () => {
          await this.tenantPrisma.$queryRaw`SELECT 1`;
          const rows = await this.tenantPrisma.$queryRaw<
            Array<{
              rolname?: string;
              rolsuper: boolean;
              rolbypassrls: boolean;
              rolcreaterole?: boolean;
              rolcreatedb?: boolean;
            }>
          >`SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = current_user`;

          const role = Array.isArray(rows) ? rows[0] : undefined;
          if (!role) {
            return { db: 'up' as const, rlsRole: 'unknown' as const };
          }

          const isPrivileged =
            role.rolsuper !== false ||
            role.rolbypassrls !== false ||
            role.rolcreaterole === true ||
            role.rolcreatedb === true ||
            role.rolname === 'nexhr_migrator';

          const rlsRole = isPrivileged ? 'privileged' : 'least-privilege';
          return { db: 'up' as const, rlsRole };
        })(),
        HEALTH_CHECK_TIMEOUT_MS,
      );
    } catch {
      return { db: 'down', rlsRole: 'error' };
    }
  }

  protected createRedisClient(redisUrl: string): Redis {
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null,
      enableReadyCheck: false,
      connectTimeout: HEALTH_CHECK_TIMEOUT_MS,
      commandTimeout: HEALTH_CHECK_TIMEOUT_MS,
      enableOfflineQueue: false,
    });
    client.on('error', () => {
      // Errors surface via ping() catch below without crashing the process
    });
    return client;
  }

  private resetRedisClient(): void {
    const client = this.redisClient;
    this.redisClient = null;
    this.redisInitUrl = null;
    if (client) {
      try {
        client.disconnect();
      } catch {
        // Ignore disconnect errors on failed sockets
      }
    }
  }

  private getRedisClient(redisUrl: string): Redis {
    if (
      this.redisClient &&
      this.redisInitUrl === redisUrl &&
      this.redisClient.status !== 'end' &&
      this.redisClient.status !== 'close'
    ) {
      return this.redisClient;
    }

    this.resetRedisClient();

    const client = this.createRedisClient(redisUrl);
    this.redisClient = client;
    this.redisInitUrl = redisUrl;
    return client;
  }

  private async checkRedis(): Promise<'up' | 'down' | 'unconfigured'> {
    const redisUrl = process.env.REDIS_URL?.trim();
    if (!redisUrl) {
      this.resetRedisClient();
      return 'unconfigured';
    }

    try {
      const client = this.getRedisClient(redisUrl);
      const pong = await withTimeout(
        (async () => {
          if (client.status === 'wait') {
            await client.connect();
          }
          return client.ping();
        })(),
        HEALTH_CHECK_TIMEOUT_MS,
      );
      if (pong === 'PONG') {
        return 'up';
      }
      this.resetRedisClient();
      return 'down';
    } catch {
      this.resetRedisClient();
      return 'down';
    }
  }
}
