import { createServer, type Server } from 'node:http';

export interface DeviceGatewayConfig {
  bindHost: string;
  port: number;
  pinnedDevices: ReadonlySet<string>;
  allowedIps: ReadonlySet<string>;
}

export function loadGatewayConfig(): DeviceGatewayConfig {
  const rawPins = process.env.DEVICE_ALLOWED_PINS ?? '';
  const pinnedDevices = new Set(
    rawPins
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

  const rawIps = process.env.DEVICE_ALLOWED_IPS ?? '';
  const allowedIps = new Set(
    rawIps
      .split(',')
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0),
  );

  return {
    bindHost: '0.0.0.0',
    port: Number(process.env.PORT ?? process.env.DEVICE_GATEWAY_PORT ?? 7788),
    pinnedDevices,
    allowedIps,
  };
}

/**
 * Validates Timmy AiFace device identity using serial number (SN) +
 * hardware fingerprint pinning (`sn:hwFingerprint`).
 */
export function isPinnedDevice(
  cfg: DeviceGatewayConfig,
  serialNumber: string | undefined,
  hwFingerprint: string | undefined,
): boolean {
  if (!serialNumber || !hwFingerprint) return false;
  if (cfg.pinnedDevices.size === 0) return false;
  return cfg.pinnedDevices.has(`${serialNumber}:${hwFingerprint}`);
}

/**
 * Optional IP allowlist check (useful when Railway TCP Proxy exposes plain `ws://`
 * for legacy TM-AI06F firmware without TLS).
 */
export function isAllowedClientIp(
  cfg: DeviceGatewayConfig,
  remoteIp: string | undefined,
): boolean {
  if (cfg.allowedIps.size === 0) return true;
  if (!remoteIp) return false;
  const normalized = remoteIp.replace(/^::ffff:/, '').trim();
  return cfg.allowedIps.has(normalized);
}

/**
 * nexhr-device-gateway bootstrap (Loophole #5 — Dual TM-AI06F Transport on Railway):
 *   1. TLS-capable firmware: connect via Railway public HTTPS/WSS edge (`wss://<domain>:443`).
 *   2. Legacy firmware without TLS: connect via Railway TCP Proxy (plain `ws://` forwarded to this port).
 * Both paths enforce SN + `hwFingerprint` pinning and optional `DEVICE_ALLOWED_IPS` allowlist.
 * Full Timmy AiFace WS frame handling plugs into IntegrationsModule.
 */
export async function bootstrapDeviceGateway(): Promise<{ server: Server }> {
  const cfg = loadGatewayConfig();

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'nexhr-device-gateway',
          transports: ['railway-wss-443', 'railway-tcp-proxy-ws'],
          pinnedCount: cfg.pinnedDevices.size,
          ipAllowlistCount: cfg.allowedIps.size,
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }

    res.writeHead(426, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: 'Upgrade Required',
        detail:
          'Connect via WebSocket (Railway WSS :443 or TCP Proxy ws://) with x-device-sn and x-device-fingerprint.',
      }),
    );
  });

  server.on('upgrade', (req, socket) => {
    const forwardedFor = req.headers['x-forwarded-for'];
    const clientIp =
      (Array.isArray(forwardedFor) ? forwardedFor[0] : forwardedFor)
        ?.split(',')[0]
        ?.trim() ?? req.socket.remoteAddress;

    if (!isAllowedClientIp(cfg, clientIp)) {
      console.warn(
        `[device-gateway] rejected IP outside DEVICE_ALLOWED_IPS (ip=${clientIp ?? 'unknown'})`,
      );
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const sn = req.headers['x-device-sn'];
    const fp = req.headers['x-device-fingerprint'];
    const serialNumber = Array.isArray(sn) ? sn[0] : sn;
    const hwFingerprint = Array.isArray(fp) ? fp[0] : fp;

    if (!isPinnedDevice(cfg, serialNumber, hwFingerprint)) {
      console.warn(
        `[device-gateway] rejected unpinned upgrade (sn=${serialNumber ?? 'missing'}, ip=${clientIp ?? 'unknown'})`,
      );
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    console.log(
      `[device-gateway] accepted pinned device handshake stub (sn=${serialNumber}, ip=${clientIp ?? 'unknown'})`,
    );
    socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.bindHost, () => resolve());
  });

  console.log(
    `nexhr-device-gateway listening on http://${cfg.bindHost}:${cfg.port} (Railway WSS :443 + TCP Proxy ws://, ${cfg.pinnedDevices.size} pinned devices, ${cfg.allowedIps.size} allowed IPs)`,
  );

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  return { server };
}

if (require.main === module) {
  bootstrapDeviceGateway().catch((err) => {
    console.error('Device gateway bootstrap failed:', err);
    process.exit(1);
  });
}
