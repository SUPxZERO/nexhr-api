import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { isIP } from 'node:net';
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
  DeviceGatewayHealthChecks,
  IDeviceGatewayStore,
  ResolvedDeviceContext,
} from './device-gateway.types';

const MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const MAX_SENDLOG_RECORDS_PER_FRAME = 200;
const MAX_MALFORMED_JSON_FRAMES = 3;
const PING_INTERVAL_MS = 30_000;
const IDLE_TIMEOUT_MS = 90_000;
const COMMAND_FLUSH_INTERVAL_MS = 15_000;
export const STALE_IN_FLIGHT_MS = 60_000;
const UPGRADE_RATE_WINDOW_MS = 60_000;
const UPGRADE_RATE_MAX_PER_IP = 30;
const HTTP_HEADERS_TIMEOUT_MS = 15_000;
const HTTP_REQUEST_TIMEOUT_MS = 30_000;
const HEALTH_PROBE_TIMEOUT_MS = 3_000;

const DEFAULT_PRIVATE_L7_PROXY_CIDRS = Object.freeze([
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  'fc00::/7',
]);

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

  const rawTrustedProxies =
    process.env.DEVICE_TRUSTED_PROXIES ?? process.env.TRUSTED_PROXY_CIDRS ?? '';
  const explicitProxies = rawTrustedProxies
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const trustProxy =
    process.env.DEVICE_TRUST_PROXY === 'true' ||
    Boolean(process.env.RAILWAY_ENVIRONMENT);

  const trustedProxyCidrs = new Set(
    explicitProxies.length > 0
      ? explicitProxies
      : trustProxy
        ? DEFAULT_PRIVATE_L7_PROXY_CIDRS
        : [],
  );

  return {
    bindHost: '0.0.0.0',
    port: Number(process.env.PORT ?? process.env.DEVICE_GATEWAY_PORT ?? 7788),
    pinnedDevices,
    allowedIps,
    trustedProxyCidrs,
    trustProxy,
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

export function normalizeIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  let cleaned = ip.trim();
  if (cleaned.startsWith('[') && cleaned.includes(']')) {
    cleaned = cleaned.slice(1, cleaned.indexOf(']'));
  }
  const zoneIdx = cleaned.indexOf('%');
  if (zoneIdx !== -1) {
    cleaned = cleaned.slice(0, zoneIdx);
  }
  const ipv4MappedMatch = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(cleaned);
  if (ipv4MappedMatch) {
    cleaned = ipv4MappedMatch[1];
  }
  cleaned = cleaned.toLowerCase();
  return cleaned.length > 0 && isIP(cleaned) !== 0 ? cleaned : undefined;
}

function ipv4ToInt(ip: string): number | null {
  if (isIP(ip) !== 4) return null;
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

function ipv6ToBigInt(rawIp: string): bigint | null {
  let work = rawIp.trim().toLowerCase();
  if (work.startsWith('[') && work.endsWith(']')) {
    work = work.slice(1, -1);
  }
  const zoneIdx = work.indexOf('%');
  if (zoneIdx !== -1) {
    work = work.slice(0, zoneIdx);
  }
  if (isIP(work) !== 6) {
    return null;
  }

  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.includes('.')) {
    const ipv4Part = work.slice(lastColon + 1);
    const v4Int = ipv4ToInt(ipv4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = work.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':') : [];
  const right = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
  const missing = parts.length === 2 ? 8 - (left.length + right.length) : 0;
  if (parts.length === 2 && missing < 0) return null;

  const groups =
    parts.length === 2
      ? [...left, ...Array<string>(missing).fill('0'), ...right]
      : left;
  if (groups.length !== 8) return null;

  let value = 0n;
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const hextet = BigInt(Number.parseInt(g, 16));
    value = (value << 16n) | hextet;
  }
  return value;
}

/**
 * Matches an IPv4 or IPv6 address against an exact IP or CIDR range (`/0..32` for IPv4, `/0..128` for IPv6).
 */
export function ipMatchesCidr(rawIp: string, cidrOrIp: string): boolean {
  const ip = normalizeIp(rawIp);
  const target = cidrOrIp.trim();
  if (!ip || !target) return false;

  if (!target.includes('/')) {
    const normalizedTarget = normalizeIp(target);
    if (!normalizedTarget) return false;
    const ipV4 = ipv4ToInt(ip);
    const targetV4 = ipv4ToInt(normalizedTarget);
    if (ipV4 !== null && targetV4 !== null) {
      return ipV4 === targetV4;
    }
    const ipV6 = ipv6ToBigInt(ip);
    const targetV6 = ipv6ToBigInt(normalizedTarget);
    if (ipV6 !== null && targetV6 !== null) {
      return ipV6 === targetV6;
    }
    return false;
  }

  const slashParts = target.split('/');
  if (slashParts.length !== 2) return false;
  const [networkRaw, prefixStr] = slashParts;
  if (!/^\d+$/.test(prefixStr)) return false;
  const prefix = Number.parseInt(prefixStr, 10);

  const normalizedNet = normalizeIp(networkRaw);
  const netV4 = normalizedNet ? ipv4ToInt(normalizedNet) : null;
  if (netV4 !== null) {
    if (prefix < 0 || prefix > 32) return false;
    const ipV4 = ipv4ToInt(ip);
    if (ipV4 === null) return false;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (ipV4 & mask) === (netV4 & mask);
  }

  const netV6 = ipv6ToBigInt(networkRaw);
  if (netV6 !== null) {
    if (prefix < 0 || prefix > 128) return false;
    let ipV6 = ipv6ToBigInt(ip);
    if (ipV6 === null) {
      const ipV4 = ipv4ToInt(ip);
      if (ipV4 !== null) {
        ipV6 = (0xffffn << 32n) | BigInt(ipV4);
      }
    }
    if (ipV6 === null) return false;
    const shift = BigInt(128 - prefix);
    const mask = prefix === 0 ? 0n : (((1n << BigInt(prefix)) - 1n) << shift);
    return (ipV6 & mask) === (netV6 & mask);
  }

  return false;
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

function isTrustedProxyIp(
  ip: string,
  trustedCidrs: ReadonlySet<string>,
): boolean {
  for (const cidr of trustedCidrs) {
    if (ipMatchesCidr(ip, cidr)) return true;
  }
  return false;
}

/**
 * Extracts client IP safely across dual transports:
 * - On raw TCP `:7788` (no trusted proxy match): uses `req.socket.remoteAddress` and ignores spoofed `X-Forwarded-For`.
 * - Behind a trusted TLS L7 proxy (`:443`, socket peer matches `trustedProxyCidrs`): walks `X-Forwarded-For`
 *   right-to-left and returns the right-most non-proxy hop.
 */
export function extractClientIp(
  req: IncomingMessage,
  cfg?: Pick<DeviceGatewayConfig, 'trustedProxyCidrs' | 'trustProxy'>,
): string | undefined {
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  if (!socketIp) return undefined;

  const effectiveProxyCidrs =
    cfg?.trustedProxyCidrs && cfg.trustedProxyCidrs.size > 0
      ? cfg.trustedProxyCidrs
      : cfg?.trustProxy
        ? new Set(DEFAULT_PRIVATE_L7_PROXY_CIDRS)
        : null;

  if (
    !effectiveProxyCidrs ||
    !isTrustedProxyIp(socketIp, effectiveProxyCidrs)
  ) {
    return socketIp;
  }

  const rawXff = extractHeader(req, 'x-forwarded-for');
  if (!rawXff) {
    return socketIp;
  }

  const hops = rawXff
    .split(',')
    .map((h) => normalizeIp(h))
    .filter((h): h is string => Boolean(h));

  if (hops.length === 0) {
    return socketIp;
  }

  for (let i = hops.length - 1; i >= 0; i -= 1) {
    if (!isTrustedProxyIp(hops[i], effectiveProxyCidrs)) {
      return hops[i];
    }
  }

  return hops[0];
}

async function runProbeWithTimeout(
  probe: (() => Promise<boolean>) | undefined,
): Promise<'up' | 'down'> {
  if (!probe) return 'up';
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const ok = await Promise.race([
      probe(),
      new Promise<boolean>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('health_probe_timeout')),
          HEALTH_PROBE_TIMEOUT_MS,
        );
      }),
    ]);
    return ok ? 'up' : 'down';
  } catch {
    return 'down';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface InFlightCommandEntry {
  commandId: string;
  sentAt: number;
}

interface ActiveDeviceConnection {
  ws: WebSocket;
  device: ResolvedDeviceContext;
  adapter: IDeviceProtocolAdapter;
  remoteIp?: string;
  isAlive: boolean;
  lastActivityAt: number;
  malformedJsonCount: number;
  inFlightCommands: Map<string, InFlightCommandEntry>; // key: `${cmd}:${enrollId}`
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
  healthChecks?: DeviceGatewayHealthChecks;
}

export async function createDeviceGatewayServer(
  options: CreateDeviceGatewayOptions,
): Promise<DeviceGatewayHandle> {
  const { config, store, enqueueAttendanceIngest, healthChecks } = options;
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
      const dbProbe =
        healthChecks?.checkDatabase ??
        (store.pingDatabase ? () => store.pingDatabase!() : undefined);
      const redisProbe = healthChecks?.checkRedis;

      void Promise.all([
        runProbeWithTimeout(dbProbe),
        runProbeWithTimeout(redisProbe),
      ]).then(([postgres, redis]) => {
        const healthy = postgres === 'up' && redis === 'up';
        res.writeHead(healthy ? 200 : 503, {
          'content-type': 'application/json',
        });
        res.end(
          JSON.stringify({
            status: healthy ? 'ok' : 'degraded',
            service: 'nexhr-device-gateway',
            connectedDevices: activeDevices.size,
            dependencies: {
              postgres,
              redis,
            },
            transports: ['railway-wss-443', 'railway-tcp-proxy-ws'],
            pinnedCount: config.pinnedDevices.size,
            ipAllowlistCount: config.allowedIps.size,
            timestamp: new Date().toISOString(),
          }),
        );
      });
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

  async function flushPendingCommands(
    conn: ActiveDeviceConnection,
  ): Promise<void> {
    if (conn.ws.readyState !== conn.ws.OPEN) return;

    const nowMs = Date.now();
    for (const [key, entry] of conn.inFlightCommands.entries()) {
      if (nowMs - entry.sentAt > STALE_IN_FLIGHT_MS) {
        conn.inFlightCommands.delete(key);
      }
    }

    if (store.requeueStaleInFlightCommands) {
      await store.requeueStaleInFlightCommands(
        conn.device.tenantId,
        conn.device.deviceId,
        new Date(nowMs),
      );
    }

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
        conn.inFlightCommands.set(`${safeCmd}:${enrollKey}`, {
          commandId: item.commandId,
          sentAt: Date.now(),
        });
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

        const initialMapStatus = hasEnrollment
          ? 'PENDING'
          : 'UNMAPPED_ENROLL_ID';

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
          mapStatus: initialMapStatus,
        });

        const effectiveMapStatus = saved.mapStatus ?? initialMapStatus;
        const shouldEnqueue =
          !saved.duplicate || effectiveMapStatus === 'PENDING';

        if (enqueueAttendanceIngest && shouldEnqueue) {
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
      const enrollKey =
        frame.enrollId !== undefined ? String(frame.enrollId) : '';
      const lookupKey = `${frame.cmd}:${enrollKey}`;
      const fallbackKey = `${frame.cmd}:`;
      const matchedKey = conn.inFlightCommands.has(lookupKey)
        ? lookupKey
        : conn.inFlightCommands.has(fallbackKey)
          ? fallbackKey
          : null;
      if (matchedKey) {
        const entry = conn.inFlightCommands.get(matchedKey)!;
        conn.inFlightCommands.delete(matchedKey);
        await store.recordCommandAck({
          tenantId: conn.device.tenantId,
          commandId: entry.commandId,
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
    const clientIp = extractClientIp(req, config);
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

    const hasEnvPinAllowlist = config.pinnedDevices.size > 0;
    if (hasEnvPinAllowlist && !isPinnedDevice(config, serialNumber, hwFingerprint)) {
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

        const dbFingerprint = resolved.hwFingerprint?.trim() ?? '';
        if (!hasEnvPinAllowlist) {
          // When DEVICE_ALLOWED_PINS env is blank, strictly authenticate against DB hwFingerprint
          if (!dbFingerprint || !safeTimingEqual(dbFingerprint, hwFingerprint)) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
          }
        } else if (dbFingerprint && !safeTimingEqual(dbFingerprint, hwFingerprint)) {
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
            const text =
              typeof data === 'string' ? data : data.toString('utf8');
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
        socket.write(
          'HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n',
        );
        socket.destroy();
      });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.bindHost, () => resolve());
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : config.port;

  return {
    server,
    wss,
    port: actualPort,
    getConnectedDeviceCount: () => activeDevices.size,
    async dispatchCommandToDevice(serialNumber, commandId, command) {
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
      conn.inFlightCommands.set(`${safeCmd}:${enrollKey}`, {
        commandId,
        sentAt: Date.now(),
      });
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
