import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  assertOutboundCommandAllowed,
  getDeviceProtocolAdapter,
  type IDeviceProtocolAdapter,
  type OutboundDeviceCommand,
} from './protocol';
import type {
  AttendanceIngestEnqueuer,
  DeviceGatewayConfig,
  IDeviceGatewayStore,
  ResolvedDeviceContext,
} from './device-gateway.types';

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

export function isPinnedDevice(
  cfg: DeviceGatewayConfig,
  serialNumber: string | undefined,
  hwFingerprint: string | undefined,
): boolean {
  if (!serialNumber || !hwFingerprint) return false;
  if (cfg.pinnedDevices.size === 0) return false;
  return cfg.pinnedDevices.has(`${serialNumber}:${hwFingerprint}`);
}

export function isAllowedClientIp(
  cfg: DeviceGatewayConfig,
  remoteIp: string | undefined,
): boolean {
  if (cfg.allowedIps.size === 0) return true;
  if (!remoteIp) return false;
  const normalized = remoteIp.replace(/^::ffff:/, '').trim();
  return cfg.allowedIps.has(normalized);
}

export function computeRawLogDedupKey(
  deviceSn: string,
  enrollId: number,
  deviceTimeIso: string,
  logIndex?: number,
): string {
  return createHash('sha256')
    .update(`${deviceSn}|${enrollId}|${deviceTimeIso}|${logIndex ?? ''}`)
    .digest('hex');
}

function extractHeader(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  const str = Array.isArray(value) ? value[0] : value;
  const trimmed = str?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function extractClientIp(req: IncomingMessage): string | undefined {
  const forwardedFor = extractHeader(req, 'x-forwarded-for');
  if (forwardedFor) {
    return forwardedFor.split(',')[0]?.trim();
  }
  return req.socket.remoteAddress;
}

interface ActiveDeviceConnection {
  ws: WebSocket;
  device: ResolvedDeviceContext;
  adapter: IDeviceProtocolAdapter;
  remoteIp?: string;
  inFlightCommands: Map<string, string>; // key: `${cmd}:${enrollId}` -> commandId
}

export interface DeviceGatewayHandle {
  server: Server;
  wss: WebSocketServer;
  port: number;
  getConnectedDeviceCount(): number;
  dispatchCommandToDevice(
    serialNumber: string,
    commandId: string,
    command: OutboundDeviceCommand,
  ): Promise<void>;
  close(): Promise<void>;
}

export interface CreateDeviceGatewayOptions {
  config: DeviceGatewayConfig;
  store: IDeviceGatewayStore;
  enqueueAttendanceIngest?: AttendanceIngestEnqueuer;
}

export async function createDeviceGatewayServer(
  options: CreateDeviceGatewayOptions,
): Promise<DeviceGatewayHandle> {
  const { config, store, enqueueAttendanceIngest } = options;
  const activeDevices = new Map<string, ActiveDeviceConnection>();
  const wss = new WebSocketServer({ noServer: true });

  const server = createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          status: 'ok',
          service: 'nexhr-device-gateway',
          connectedDevices: activeDevices.size,
          transports: ['railway-wss-443', 'railway-tcp-proxy-ws'],
          pinnedCount: config.pinnedDevices.size,
          ipAllowlistCount: config.allowedIps.size,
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

  async function flushPendingCommands(conn: ActiveDeviceConnection): Promise<void> {
    const pending = await store.fetchPendingCommands(
      conn.device.tenantId,
      conn.device.deviceId,
    );
    for (const item of pending) {
      try {
        // Hard blocklist enforcement before any command hits the wire
        const safeCmd = assertOutboundCommandAllowed(item.command.cmd);
        const encoded = conn.adapter.encodeOutboundCommand(item.command);
        const enrollKey =
          'enrollId' in item.command && item.command.enrollId !== undefined
            ? String(item.command.enrollId)
            : '';
        conn.inFlightCommands.set(`${safeCmd}:${enrollKey}`, item.commandId);
        if (conn.ws.readyState === conn.ws.OPEN) {
          conn.ws.send(JSON.stringify(encoded));
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        await store.recordCommandAck({
          tenantId: conn.device.tenantId,
          commandId: item.commandId,
          success: false,
          reason,
          ackedAt: new Date(),
        });
      }
    }
  }

  async function handleDeviceMessage(
    conn: ActiveDeviceConnection,
    rawData: string,
  ): Promise<void> {
    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawData) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return;
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      return;
    }

    const frame = conn.adapter.parseInbound(payload);

    if (frame.kind === 'reg') {
      if (store.recordHeartbeat) {
        await store.recordHeartbeat({
          tenantId: conn.device.tenantId,
          deviceId: conn.device.deviceId,
          remoteIp: conn.remoteIp,
          modelName: frame.modelName,
          firmwareVersion: frame.firmwareVersion,
        });
      }
      conn.ws.send(
        JSON.stringify(conn.adapter.buildRegAck(conn.device.serialNumber)),
      );
      await flushPendingCommands(conn);
      return;
    }

    if (frame.kind === 'sendlog') {
      // DURABLE ACK: Persist EVERY raw log BEFORE sending ret:'sendlog', result:true
      for (const rec of frame.records) {
        const parsedTime = new Date(rec.deviceTime);
        const deviceTime = Number.isNaN(parsedTime.getTime())
          ? new Date()
          : parsedTime;
        const deviceTimeIso = deviceTime.toISOString();
        const dedupKey = computeRawLogDedupKey(
          conn.device.serialNumber,
          rec.enrollId,
          deviceTimeIso,
          rec.logIndex,
        );

        const hasEnrollment = await store.hasActiveEnrollment(
          conn.device.tenantId,
          conn.device.deviceId,
          rec.enrollId,
        );

        const saved = await store.saveRawLog({
          tenantId: conn.device.tenantId,
          deviceId: conn.device.deviceId,
          deviceSn: conn.device.serialNumber,
          enrollId: rec.enrollId,
          deviceTime,
          verifyMode: rec.verifyMode ?? null,
          inoutFlag: rec.inoutFlag ?? null,
          logIndex: rec.logIndex ?? null,
          dedupKey,
          rawPayload: rec.raw,
          mapStatus: hasEnrollment ? 'PENDING' : 'UNMAPPED_ENROLL_ID',
        });

        if (enqueueAttendanceIngest && !saved.duplicate) {
          await enqueueAttendanceIngest({
            tenantId: conn.device.tenantId,
            rawLogId: saved.rawLogId,
            deviceId: conn.device.deviceId,
            deviceSn: conn.device.serialNumber,
            enrollId: rec.enrollId,
            deviceTime: deviceTimeIso,
            verifyMode: rec.verifyMode ?? null,
            inoutFlag: rec.inoutFlag ?? null,
            source: 'DEVICE_WS',
          });
        }
      }

      conn.ws.send(
        JSON.stringify(
          conn.adapter.buildSendLogAck(frame.records.length, frame.logIndex),
        ),
      );
      await flushPendingCommands(conn);
      return;
    }

    if (frame.kind === 'command_ack') {
      const enrollKey = frame.enrollId !== undefined ? String(frame.enrollId) : '';
      const lookupKey = `${frame.cmd}:${enrollKey}`;
      const commandId =
        conn.inFlightCommands.get(lookupKey) ??
        conn.inFlightCommands.get(`${frame.cmd}:`);
      if (commandId) {
        conn.inFlightCommands.delete(lookupKey);
        await store.recordCommandAck({
          tenantId: conn.device.tenantId,
          commandId,
          success: frame.result,
          reason: frame.reason,
          ackedAt: new Date(),
        });
      }
    }
  }

  server.on('upgrade', (req, socket, head) => {
    const clientIp = extractClientIp(req);
    if (!isAllowedClientIp(config, clientIp)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const serialNumber = extractHeader(req, 'x-device-sn');
    const hwFingerprint = extractHeader(req, 'x-device-fingerprint');
    if (!serialNumber || !hwFingerprint) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!isPinnedDevice(config, serialNumber, hwFingerprint)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    void store
      .resolveBiometricDeviceTenant(serialNumber)
      .then((resolved) => {
        if (!resolved) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        const profileOverride = extractHeader(req, 'x-device-profile');
        const adapter = getDeviceProtocolAdapter(
          profileOverride ?? resolved.fieldMapProfile,
        );

        wss.handleUpgrade(req, socket, head, (ws) => {
          const conn: ActiveDeviceConnection = {
            ws,
            device: resolved,
            adapter,
            remoteIp: clientIp,
            inFlightCommands: new Map(),
          };
          activeDevices.set(resolved.serialNumber, conn);

          ws.on('message', (data) => {
            const text = typeof data === 'string' ? data : data.toString('utf8');
            void handleDeviceMessage(conn, text).catch((err) => {
              console.error(
                `[device-gateway] frame error (sn=${resolved.serialNumber}):`,
                err instanceof Error ? err.message : String(err),
              );
            });
          });

          ws.on('close', () => {
            if (activeDevices.get(resolved.serialNumber)?.ws === ws) {
              activeDevices.delete(resolved.serialNumber);
            }
          });

          wss.emit('connection', ws, req);
        });
      })
      .catch(() => {
        socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n');
        socket.destroy();
      });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.bindHost, () => resolve());
  });

  const addr = server.address();
  const actualPort =
    addr && typeof addr === 'object' ? addr.port : config.port;

  return {
    server,
    wss,
    port: actualPort,
    getConnectedDeviceCount: () => activeDevices.size,
    async dispatchCommandToDevice(serialNumber, commandId, command) {
      // Always enforce blocklist even on direct programmatic dispatch
      const safeCmd = assertOutboundCommandAllowed(command.cmd);
      const conn = activeDevices.get(serialNumber);
      if (!conn || conn.ws.readyState !== conn.ws.OPEN) {
        throw new Error(`Device "${serialNumber}" is not connected`);
      }
      const encoded = conn.adapter.encodeOutboundCommand(command);
      const enrollKey =
        'enrollId' in command && command.enrollId !== undefined
          ? String(command.enrollId)
          : '';
      conn.inFlightCommands.set(`${safeCmd}:${enrollKey}`, commandId);
      conn.ws.send(JSON.stringify(encoded));
    },
    async close() {
      for (const conn of activeDevices.values()) {
        conn.ws.close();
      }
      activeDevices.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
