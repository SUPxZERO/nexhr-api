import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Queue } from 'bullmq';
import { DeviceGatewayModule } from './device-gateway/device-gateway.module';
import { TenantPrismaService } from './core/prisma/tenant-prisma.service';
import { parseRedisConnectionOptions } from './worker/worker-queues';
import {
  createDeviceGatewayServer,
  isAllowedClientIp,
  isPinnedDevice,
  loadGatewayConfig,
  type DeviceGatewayHandle,
} from './device-gateway/device-gateway.server';
import { PrismaDeviceGatewayStore } from './device-gateway/device-gateway.store';
import type { DeviceGatewayConfig } from './device-gateway/device-gateway.types';

export {
  isAllowedClientIp,
  isPinnedDevice,
  loadGatewayConfig,
  type DeviceGatewayConfig,
};

export async function bootstrapDeviceGateway(): Promise<DeviceGatewayHandle> {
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
  const ingestQueue = new Queue('attendance-ingest', { connection });

  const handle = await createDeviceGatewayServer({
    config: cfg,
    store,
    enqueueAttendanceIngest: async (payload) => {
      await ingestQueue.add('device-raw-log', payload, {
        jobId: `rawlog-${payload.rawLogId}`,
        removeOnComplete: 500,
        removeOnFail: 1000,
      });
    },
  });

  console.log(
    `nexhr-device-gateway listening on http://${cfg.bindHost}:${handle.port} (Railway WSS :443 + TCP Proxy ws://, ${cfg.pinnedDevices.size} pinned devices, ${cfg.allowedIps.size} allowed IPs)`,
  );

  const shutdown = async () => {
    await handle.close();
    await ingestQueue.close();
    await app.close();
  };
  process.on('SIGINT', () => void shutdown().finally(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown().finally(() => process.exit(0)));

  return handle;
}

if (require.main === module) {
  bootstrapDeviceGateway().catch((err) => {
    console.error('Device gateway bootstrap failed:', err);
    process.exit(1);
  });
}
