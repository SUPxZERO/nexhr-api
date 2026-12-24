import { createHash, timingSafeEqual } from 'node:crypto';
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

const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const MAX_SENDLOG_RECORDS_PER_FRAME = 200;
const MAX_MALFORMED_JSON_FRAMES = 3;
const PING_INTERVAL_MS = 30_000;
const IDLE_TIMEOUT_MS = 90_000;
const COMMAND_FLUSH_INTERVAL_MS = 15_000;
const UPGRADE_RATE_WINDOW_MS = 60_000;
const UPGRADE_RATE_MAX_PER_IP = 30;
const HTTP_HEADERS_TIMEOUT_MS = 15_000;
const HTTP_REQUEST_TIMEOUT_MS = 30_000;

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

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function isPinnedDevice(
  cfg: DeviceGatewayConfig,
  serialNumber: string | undefined,
  hwFingerprint: string | undefined,
): boolean {
  if (!serialNumber || !hwFingerprint) return false;
  if (cfg.pinnedDevices.size === 0) return false;
  const candidate = `${serialNumber}:${hwFingerprint}`;
  for (const pin of cfg.pinnedDevices) {
    if (safeTimingEqual(pin, candidate)) {
      return true;
    }
  }
  return false;
}

function normalizeIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  const normalized = ip.replace(/^::ffff:/, '').trim();
  return normalized.length > 0 ? normalized : undefined;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    result = ((result << 8) | n) >>> 0;
  }
  return result;
}

export function ipMatchesCidr(ip: string, cidrOrIp: string): boolean {
  const target = cidrOrIp.trim();
  if (!target) return false;
  if (!target.includes('/')) {
    return ip === target;
  }
  const [networkStr, prefixStr] = target.split('/');
  const prefix = Number.parseInt(prefixStr ?? '', 10);
  if (!Number.isFinite(prefix) || prefix < 0 || prefix > 32) return false;
  const ipInt = ipv4ToInt(ip);
  const netInt = ipv4ToInt(networkStr ?? '');
  if (ipInt === null || netInt === null) return false;
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
}

export function isAllowedClientIp(
  cfg: DeviceGatewayConfig,
  remoteIp: string | undefined,
): boolean {
  if (cfg.allowedIps.size === 0) return true;
  const normalized = normalizeIp(remoteIp);
  if (!normalized) return false;
  for (const entry of cfg.allowedIps) {
    if (ipMatchesCidr(normalized, entry)) return true;
  }
  return false;
}

export function isIpInDeviceAllowedCidrs(
  allowedCidrs: string[] | null | undefined,
  remoteIp: string | undefined,
): boolean {
  if (!allowedCidrs || allowedCidrs.length === 0) return true;
  const normalized = normalizeIp(remoteIp);
  if (!normalized) return false;
  return allowedCidrs.some((cidr) => ipMatchesCidr(normalized, cidr));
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

/**
 * Always uses the TCP socket peer address on the device gateway so
 * spoofed `X-Forwarded-For` headers can never bypass IP allowlists.
 */
function extractClientIp(req: IncomingMessage): string | undefined {
  return normalizeIp(req.socket.remoteAddress);
}

interface ActiveDeviceConnection {
  ws: WebSocket;
  device: ResolvedDeviceContext;
  adapter: IDeviceProtocolAdapter;
  remoteIp?: string;
  isAlive: boolean;
  lastActivityAt: number;
  malformedJsonCount: number;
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
  const upgradeHitsByIp = new Map<string, number[]>();

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  function allowUpgradeRate(ip: string): boolean {
    const now = Date.now();
    const cutoff = now - UPGRADE_RATE_WINDOW_MS;
    const prev = upgradeHitsByIp.get(ip) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= UPGRADE_RATE_MAX_PER_IP) {
      upgradeHitsByIp.set(ip, recent);
      return false;
    }
    recent.push(now);
    upgradeHitsByIp.set(ip, recent);
    return true;
  }

  const server = createServer((req, res) => {
    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname === '/health' || pathname === '/api/v1/health') {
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

  server.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
  server.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;

  async function flushPendingCommands(conn: ActiveDeviceConnection): Promise<void> {
    if (conn.ws.readyState !== conn.ws.OPEN) return;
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
    conn.lastActivityAt = Date.now();
    conn.isAlive = true;

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawData) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Frame must be a JSON object');
      }
      payload = parsed as Record<string, unknown>;
      conn.malformedJsonCount = 0;
    } catch {
      conn.malformedJsonCount += 1;
      if (conn.malformedJsonCount >= MAX_MALFORMED_JSON_FRAMES) {
        conn.ws.close(1008, 'too_many_malformed_frames');
      }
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
      if (frame.records.length > MAX_SENDLOG_RECORDS_PER_FRAME) {
        conn.ws.close(1009, 'sendlog_record_limit_exceeded');
        return;
      }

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

  const heartbeatTimer = setInterval(() => {
    const now = Date.now();
    for (const [sn, conn] of activeDevices.entries()) {
      if (!conn.isAlive || now - conn.lastActivityAt > IDLE_TIMEOUT_MS) {
        conn.ws.terminate();
        activeDevices.delete(sn);
        continue;
      }
      conn.isAlive = false;
      conn.ws.ping();
    }
  }, PING_INTERVAL_MS);
  heartbeatTimer.unref?.();

  const commandFlushTimer = setInterval(() => {
    for (const conn of activeDevices.values()) {
      void flushPendingCommands(conn).catch((err) => {
        console.error(
          `[device-gateway] periodic command flush error (sn=${conn.device.serialNumber}):`,
          err instanceof Error ? err.message : String(err),
        );
      });
    }
  }, COMMAND_FLUSH_INTERVAL_MS);
  commandFlushTimer.unref?.();

  server.on('upgrade', (req, socket, head) => {
    const clientIp = extractClientIp(req);
    const rateKey = clientIp ?? 'unknown';

    if (!allowUpgradeRate(rateKey)) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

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

        if (
          resolved.deviceStatus !== undefined &&
          resolved.deviceStatus !== null &&
          resolved.deviceStatus !== 'ACTIVE'
        ) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        if (
          resolved.hwFingerprint !== undefined &&
          resolved.hwFingerprint !== null &&
          !safeTimingEqual(resolved.hwFingerprint, hwFingerprint)
        ) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        if (!isIpInDeviceAllowedCidrs(resolved.allowedCidrs, clientIp)) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }

        // Never trust client-supplied `x-device-profile`; always use DB-configured profile.
        const adapter = getDeviceProtocolAdapter(resolved.fieldMapProfile);

        wss.handleUpgrade(req, socket, head, (ws) => {
          const existing = activeDevices.get(resolved.serialNumber);
          if (existing && existing.ws !== ws) {
            existing.ws.close(1000, 'replaced_by_new_connection');
          }

          const conn: ActiveDeviceConnection = {
            ws,
            device: resolved,
            adapter,
            remoteIp: clientIp,
            isAlive: true,
            lastActivityAt: Date.now(),
            malformedJsonCount: 0,
            inFlightCommands: new Map(),
          };
          activeDevices.set(resolved.serialNumber, conn);

          ws.on('pong', () => {
            conn.isAlive = true;
            conn.lastActivityAt = Date.now();
          });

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
      clearInterval(heartbeatTimer);
      clearInterval(commandFlushTimer);
      for (const conn of activeDevices.values()) {
        conn.ws.close();
      }
      activeDevices.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
