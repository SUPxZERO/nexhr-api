import { bootstrapDeviceGateway } from './device-gateway.main';

// Backward-compatible re-export for legacy `start:tcp-relay` entrypoint.
export * from './device-gateway.main';

if (require.main === module) {
  bootstrapDeviceGateway().catch((err) => {
    console.error('TCP relay / device gateway bootstrap failed:', err);
    process.exit(1);
  });
}
