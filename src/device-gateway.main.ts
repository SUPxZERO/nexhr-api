import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Queue } from 'bullmq';
import {
  setActiveServiceProfile,
  validateEnv,
} from './core/config/env.schema';
import { TenantPrismaService } from './core/prisma/tenant-prisma.service';
import {
  CORE_QUEUE_NAMES,
  getQueueDefaultJobOptions,
} from './core/queues/queues.tokens';
import { DeviceGatewayModule } from './device-gateway/device-gateway.module';
import {
  createDeviceGatewayServer,
  extractClientIp,
  ipMatchesCidr,
  isAllowedClientIp,
  isPinnedDevice,
  loadGatewayConfig,
  type DeviceGatewayHandle,
} from './device-gateway/device-gateway.server';
import { PrismaDeviceGatewayStore } from './device-gateway/device-gateway.store';
import type { DeviceGatewayConfig } from './device-gateway/device-gateway.types';
import { parseRedisConnectionOptions } from './worker/worker-queues';

export {
  extractClientIp,
  ipMatchesCidr,
  isAllowedClientIp,
  isPinnedDevice,
  loadGatewayConfig,
  type DeviceGatewayConfig,
};

export async function bootstrapDeviceGateway(): Promise<DeviceGatewayHandle> {
  setActiveServiceProfile('device-gateway');
  validateEnv(process.env, 'device-gateway');

  const cfg = loadGatewayConfig();
  const app = await NestFactory.createApplicationContext(DeviceGatewayModule, {
    logger: ['error', 'warn', 'log'],
  });
  app.enableShutdownHooks();

  const prisma = app.get(TenantPrismaService, { strict: false });
  const store = new PrismaDeviceGatewayStore(prisma);

  const connection = parseRedisConnectionOptions(
    process.env.REDIS_URL ?? 'redis://localhost:6379',
  );
  const ingestOpts = getQueueDefaultJobOptions(
    CORE_QUEUE_NAMES.ATTENDANCE_INGEST,
  );
  const logger = new Logger('DeviceGateway');
  const ingestQueue = new Queue(CORE_QUEUE_NAMES.ATTENDANCE_INGEST, {
    connection,
    defaultJobOptions: { ...ingestOpts },
  });
  ingestQueue.on('error', (err) => {
    logger.error(
      `Attendance ingest queue error: ${err instanceof Error ? err.message : String(err)}`,
    );
  });

  const handle = await createDeviceGatewayServer({
    config: cfg,
    store,
    healthChecks: {
      checkDatabase: () => store.pingDatabase(),
      checkRedis: async () => {
        const client = (await ingestQueue.client) as unknown as {
          ping(): Promise<string>;
        };
        const pong = await client.ping();
        return pong === 'PONG';
      },
    },
    enqueueAttendanceIngest: async (payload) => {
      await ingestQueue.add('device-raw-log', payload, {
        ...ingestOpts,
        jobId: `rawlog-${payload.rawLogId}`,
      });
    },
  });

  logger.log(
    `nexhr-device-gateway listening on http://${cfg.bindHost}:${handle.port} (Railway WSS :443 + TCP Proxy ws://, ${cfg.pinnedDevices.size} pinned devices, ${cfg.allowedIps.size} allowed IPs)`,
  );

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (signal: string) => {
    if (!shutdownPromise) {
      logger.log(`Received ${signal}; shutting down device gateway gracefully`);
      shutdownPromise = (async () => {
        await handle.close();
        await ingestQueue.close();
        await app.close();
      })();
    }
    return shutdownPromise;
  };
  process.on('SIGINT', () => void shutdown('SIGINT').finally(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown('SIGTERM').finally(() => process.exit(0)));

  return handle;
}

if (require.main === module) {
  bootstrapDeviceGateway().catch((err) => {
    new Logger('DeviceGateway').error(
      `Device gateway bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
