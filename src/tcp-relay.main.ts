import { Logger } from '@nestjs/common';
import {
  setActiveServiceProfile,
  validateEnv,
} from './core/config/env.schema';
import { bootstrapDeviceGateway } from './device-gateway.main';

// Backward-compatible re-export for legacy `start:tcp-relay` entrypoint.
export * from './device-gateway.main';

if (require.main === module) {
  setActiveServiceProfile('device-gateway');
  validateEnv(process.env, 'device-gateway');
  bootstrapDeviceGateway().catch((err) => {
    new Logger('TcpRelay').error(
      `TCP relay / device gateway bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
