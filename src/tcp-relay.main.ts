import { Logger } from '@nestjs/common';
import { bootstrapDeviceGateway } from './device-gateway.main';

// Backward-compatible re-export for legacy `start:tcp-relay` entrypoint.
// `bootstrapDeviceGateway()` owns both WSS :443 and TCP Proxy ws:// listeners,
// env validation (`device-gateway` profile), and SIGTERM/SIGINT graceful drain.
export * from './device-gateway.main';

if (require.main === module) {
  bootstrapDeviceGateway().catch((err) => {
    new Logger('TcpRelay').error(
      `TCP relay / device gateway bootstrap failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(1);
  });
}
