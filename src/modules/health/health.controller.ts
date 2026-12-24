import {
  Controller,
  Get,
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
import type { Response } from 'express';
import Redis from 'ioredis';
import { Public } from '../../common/decorators';
import { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';

export class HealthResponseDto {
  @ApiProperty({ enum: ['ok', 'degraded'], example: 'ok' })
  status!: 'ok' | 'degraded';

  @ApiProperty({ enum: ['up', 'down'], example: 'up' })
  db!: 'up' | 'down';

  @ApiProperty({ enum: ['up', 'down', 'unconfigured'], example: 'up' })
  redis!: 'up' | 'down' | 'unconfigured';

  @ApiProperty({ type: String, example: '2026-12-24T00:00:00.000Z' })
  timestamp!: string;
}

@ApiTags('health')
@Controller('health')
export class HealthController implements OnModuleDestroy {
  private redisClient: Redis | null = null;
  private redisInitUrl: string | null = null;

  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async onModuleDestroy(): Promise<void> {
    if (this.redisClient) {
      await this.redisClient.quit().catch(() => {});
      this.redisClient = null;
      this.redisInitUrl = null;
    }
  }

  @Public()
  @Get()
  @ApiOperation({ summary: 'Service liveness and dependency health check' })
  @ApiOkResponse({ type: HealthResponseDto, description: 'Service is healthy' })
  @ApiServiceUnavailableResponse({
    type: HealthResponseDto,
    description: 'Database, Redis, or RLS privilege check failed',
  })
  async getHealth(
    @Res({ passthrough: true }) res: Response,
  ): Promise<HealthResponseDto> {
    const [dbCheck, redisStatus] = await Promise.all([
      this.checkDatabaseAndRls(),
      this.checkRedis(),
    ]);

    const isHealthy =
      dbCheck.db === 'up' &&
      dbCheck.rlsRole !== 'privileged' &&
      redisStatus !== 'down';

    res.status(isHealthy ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE);

    // Deliberately omit internal rlsRole metadata from public response
    return {
      status: isHealthy ? 'ok' : 'degraded',
      db: dbCheck.db,
      redis: redisStatus,
      timestamp: new Date().toISOString(),
    };
  }

  private async checkDatabaseAndRls(): Promise<{
    db: 'up' | 'down';
    rlsRole: 'least-privilege' | 'privileged' | 'unknown' | 'error';
  }> {
    try {
      await this.tenantPrisma.$queryRaw`SELECT 1`;
      const rows = await this.tenantPrisma.$queryRaw<
        Array<{ rolsuper: boolean; rolbypassrls: boolean }>
      >`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

      const role = rows[0];
      if (!role) {
        return { db: 'up', rlsRole: 'unknown' };
      }

      const rlsRole =
        role.rolsuper || role.rolbypassrls ? 'privileged' : 'least-privilege';
      return { db: 'up', rlsRole };
    } catch {
      return { db: 'down', rlsRole: 'error' };
    }
  }

  private getRedisClient(redisUrl: string): Redis {
    if (this.redisClient && this.redisInitUrl === redisUrl) {
      return this.redisClient;
    }

    if (this.redisClient) {
      this.redisClient.disconnect();
    }

    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      enableOfflineQueue: false,
    });
    client.on('error', () => {
      // Errors surface via ping() catch below without crashing the process
    });
    this.redisClient = client;
    this.redisInitUrl = redisUrl;
    return client;
  }

  private async checkRedis(): Promise<'up' | 'down' | 'unconfigured'> {
    const redisUrl = process.env.REDIS_URL?.trim();
    if (!redisUrl) {
      return 'unconfigured';
    }

    const client = this.getRedisClient(redisUrl);
    try {
      if (client.status === 'wait') {
        await client.connect();
      }
      const pong = await client.ping();
      return pong === 'PONG' ? 'up' : 'down';
    } catch {
      return 'down';
    }
  }
}
