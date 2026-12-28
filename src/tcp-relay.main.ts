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
    console.error('TCP relay / device gateway bootstrap failed:', err);
    process.exit(1);
  });
}
