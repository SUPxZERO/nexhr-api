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

export const GATEWAY_SHUTDOWN_TIMEOUT_MS = 15_000;

const gatewayMainLogger = new Logger('DeviceGateway');

/**
 * Builds an idempotent, timeout-bounded graceful shutdown handler for
 * `nexhr-device-gateway` / `tcp-relay` (`SIGTERM`/`SIGINT`):
 * 1. Drains WebSocket & TCP HTTP sockets via `handle.close()`,
 * 2. Closes the BullMQ attendance ingest producer queue,
 * 3. Closes the NestJS application context (disconnecting Prisma).
 * Each teardown step is isolated so an error in one step never leaks downstream resources.
 */
export function createGracefulGatewayShutdown(deps: {
  handle: { close: () => Promise<void> };
  ingestQueue: { close: () => Promise<void> };
  app: { close: () => Promise<void> };
  drainTimeoutMs?: number;
  logger?: Pick<Logger, 'log' | 'warn' | 'error'>;
}): (signal: NodeJS.Signals) => Promise<number> {
  const log = deps.logger ?? gatewayMainLogger;
  const drainTimeoutMs = deps.drainTimeoutMs ?? GATEWAY_SHUTDOWN_TIMEOUT_MS;
  let shutdownPromise: Promise<number> | null = null;

  return (signal: NodeJS.Signals): Promise<number> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      let exitCode = 0;
      log.log(
        `Received ${signal}; draining device gateway WebSocket & TCP connections (timeout=${drainTimeoutMs}ms)...`,
      );

      const teardown = async () => {
        try {
          await deps.handle.close();
        } catch (err) {
          exitCode = 1;
          log.error(
            `Error closing device gateway server: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        try {
          await deps.ingestQueue.close();
        } catch (err) {
          exitCode = 1;
          log.error(
            `Error closing attendance ingest queue: ${err instanceof Error ? err.message : String(err)}`,
          );
        }

        try {
          await deps.app.close();
        } catch (err) {
          exitCode = 1;
          log.error(
            `Error closing device gateway application context: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      };

      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const timedOut = await Promise.race([
        teardown().then(() => false),
        new Promise<boolean>((resolveTimeout) => {
          timeoutHandle = setTimeout(() => resolveTimeout(true), drainTimeoutMs);
          timeoutHandle.unref?.();
        }),
      ]);
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }

      if (timedOut) {
        exitCode = 1;
        log.warn(
          `Device gateway graceful drain exceeded ${drainTimeoutMs}ms; forcing exit.`,
        );
      } else if (exitCode === 0) {
        log.log('nexhr-device-gateway graceful shutdown complete.');
      }

      return exitCode;
    })();

    return shutdownPromise;
  };
}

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

  let handle: DeviceGatewayHandle;
  try {
    handle = await createDeviceGatewayServer({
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
  } catch (err) {
    await ingestQueue.close().catch(() => undefined);
    await app.close().catch(() => undefined);
    throw err;
  }

  logger.log(
    `nexhr-device-gateway listening on http://${cfg.bindHost}:${handle.port} (Railway WSS :443 + TCP Proxy ws://, ${cfg.pinnedDevices.size} pinned devices, ${cfg.allowedIps.size} allowed IPs)`,
  );

  const shutdown = createGracefulGatewayShutdown({
    handle,
    ingestQueue,
    app,
    logger,
  });

  process.once('SIGINT', () => {
    void shutdown('SIGINT').then((code) => process.exit(code));
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM').then((code) => process.exit(code));
  });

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
