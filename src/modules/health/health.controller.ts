import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import Redis from 'ioredis';
import { Public } from '../../common/decorators';
import { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';

export interface HealthResponse {
  status: 'ok' | 'degraded';
  db: 'up' | 'down';
  redis: 'up' | 'down' | 'unconfigured';
  rlsRole: 'least-privilege' | 'privileged' | 'unknown' | 'error';
  timestamp: string;
}

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  @Public()
  @Get()
  @ApiOperation({ summary: 'Service liveness and dependency health check' })
  @ApiResponse({ status: 200, description: 'Health status payload' })
  async getHealth(): Promise<HealthResponse> {
    const [dbCheck, redisStatus] = await Promise.all([
      this.checkDatabaseAndRls(),
      this.checkRedis(),
    ]);

    const isHealthy = dbCheck.db === 'up' && redisStatus !== 'down';

    return {
      status: isHealthy ? 'ok' : 'degraded',
      db: dbCheck.db,
      redis: redisStatus,
      rlsRole: dbCheck.rlsRole,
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

  private async checkRedis(): Promise<'up' | 'down' | 'unconfigured'> {
    const redisUrl = process.env.REDIS_URL?.trim();
    if (!redisUrl) {
      return 'unconfigured';
    }

    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
    });

    try {
      await client.connect();
      const pong = await client.ping();
      return pong === 'PONG' ? 'up' : 'down';
    } catch {
      return 'down';
    } finally {
      client.disconnect();
    }
  }
}
