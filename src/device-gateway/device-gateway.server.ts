import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { isIP } from 'node:net';
import { Logger } from '@nestjs/common';
import { WebSocketServer, type WebSocket } from 'ws';
import { assertNoPrototypePollution } from '../common/utils/prototype-pollution.util';
import {
  assertOutboundCommandAllowed,
  getDeviceProtocolAdapter,
  isValidEnrollId,
  parseSafeDeviceTimestamp,
  sanitizeProtocolString,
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

export const DEFAULT_MAX_WS_PAYLOAD_BYTES = 256 * 1024;
const HARD_MAX_WS_PAYLOAD_BYTES = 1024 * 1024;
const MAX_SENDLOG_RECORDS_PER_FRAME = 200;
const MAX_MALFORMED_JSON_FRAMES = 3;
const PING_INTERVAL_MS = 30_000;
const IDLE_TIMEOUT_MS = 90_000;
const COMMAND_FLUSH_INTERVAL_MS = 15_000;
export const STALE_IN_FLIGHT_MS = 60_000;
const UPGRADE_RATE_WINDOW_MS = 60_000;
const UPGRADE_RATE_MAX_PER_IP = 30;
const UPGRADE_RATE_MAX_TRACKED_IPS = 10_000;
const HTTP_HEALTH_RATE_WINDOW_MS = 60_000;
const HTTP_HEALTH_RATE_MAX_PER_IP = 60;
const WS_MSG_RATE_WINDOW_MS = 10_000;
const WS_MSG_RATE_MAX_PER_CONN = 100;
const WS_MSG_RATE_MAX_PER_IP = 300;
const MAX_ACTIVE_CONNECTIONS = 5_000;
const MAX_IN_FLIGHT_COMMANDS_PER_CONN = 500;
const MAX_FINGERPRINT_HEADER_LENGTH = 256;
const SAFE_DEVICE_SN_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const FINGERPRINT_FAILURE_WINDOW_MS = 10 * 60_000;
const DEFAULT_QUARANTINE_AFTER_FP_FAILURES = 5;
const MAX_TRACKED_FP_FAILURE_KEYS = 5_000;
const HTTP_HEADERS_TIMEOUT_MS = 15_000;
const HTTP_REQUEST_TIMEOUT_MS = 30_000;
const HEALTH_PROBE_TIMEOUT_MS = 3_000;
const DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS = 5_000;

const gatewayLogger = new Logger('DeviceGatewayServer');

const DEFAULT_PRIVATE_L7_PROXY_CIDRS = Object.freeze([
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '100.64.0.0/10',
  'fc00::/7',
]);

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function sanitizeLogToken(value: string | undefined, maxLen = 64): string {
  return sanitizeProtocolString(value, maxLen) ?? '<empty>';
}

function hashFingerprintPrefix(fingerprint: string): string {
  return createHash('sha256')
    .update(fingerprint, 'utf8')
    .digest('hex')
    .slice(0, 16);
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

  const rawTrustedProxies =
    process.env.DEVICE_TRUSTED_PROXIES ?? process.env.TRUSTED_PROXY_CIDRS ?? '';
  const explicitProxies = rawTrustedProxies
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  const rawTrustProxy = process.env.DEVICE_TRUST_PROXY?.trim().toLowerCase();
  const trustProxy =
    rawTrustProxy === 'true'
      ? true
      : rawTrustProxy === 'false'
        ? false
        : Boolean(process.env.RAILWAY_ENVIRONMENT?.trim());

  const trustedProxyCidrs = new Set(
    !trustProxy && rawTrustProxy === 'false'
      ? []
      : explicitProxies.length > 0
        ? explicitProxies
        : trustProxy
          ? DEFAULT_PRIVATE_L7_PROXY_CIDRS
          : [],
  );

  const rawPort =
    process.env.PORT?.trim() || process.env.DEVICE_GATEWAY_PORT?.trim();
  const parsedPort =
    rawPort !== undefined && /^\d+$/.test(rawPort)
      ? Number.parseInt(rawPort, 10)
      : 7788;
  const port =
    Number.isInteger(parsedPort) && parsedPort >= 0 && parsedPort <= 65535
      ? parsedPort
      : 7788;

  const quarantineOnFingerprintMismatch =
    process.env.DEVICE_AUTO_QUARANTINE_ON_MISMATCH?.trim().toLowerCase() ===
    'true';

  return {
    bindHost: '0.0.0.0',
    port,
    pinnedDevices,
    allowedIps,
    trustedProxyCidrs,
    trustProxy,
    quarantineOnFingerprintMismatch,
  };
}

/**
 * Constant-time string equality immune to byte-length timing oracles via
 * fixed-width SHA-256 comparison plus byte-length verification.
 */
function safeTimingEqual(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  const hashesEqual = timingSafeEqual(hashA, hashB);
  return (
    hashesEqual && Buffer.byteLength(a, 'utf8') === Buffer.byteLength(b, 'utf8')
  );
}

export function isPinnedDevice(
  cfg: DeviceGatewayConfig,
  serialNumber: string | undefined,
  hwFingerprint: string | undefined,
): boolean {
  if (!serialNumber || !hwFingerprint) return false;
  if (cfg.pinnedDevices.size === 0) return false;
  const candidate = `${serialNumber}:${hwFingerprint}`;
  let matched = false;
  for (const pin of cfg.pinnedDevices) {
    if (safeTimingEqual(pin, candidate)) {
      matched = true;
    }
  }
  return matched;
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

function intToIpv4(v4: number): string {
  return `${(v4 >>> 24) & 0xff}.${(v4 >>> 16) & 0xff}.${(v4 >>> 8) & 0xff}.${v4 & 0xff}`;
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
 * Normalizes IPv4, bracketed IPv6, zone-suffixed IPv6, and ALL IPv4-mapped IPv6
 * representations (`::ffff:1.2.3.4`, `::ffff:0102:0304`, `0:0:0:0:0:ffff:1.2.3.4`)
 * to canonical lowercase IP strings.
 */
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
  cleaned = cleaned.toLowerCase();
  const family = isIP(cleaned);
  if (family === 4) {
    const v4 = ipv4ToInt(cleaned);
    return v4 !== null ? intToIpv4(v4) : undefined;
  }
  if (family === 6) {
    const v6 = ipv6ToBigInt(cleaned);
    if (v6 === null) return undefined;
    // Canonicalize ::ffff:0:0/96 (both dotted and hex/expanded forms) to IPv4
    if ((v6 >> 32n) === 0xffffn) {
      return intToIpv4(Number(v6 & 0xffffffffn));
    }
    return cleaned;
  }
  return undefined;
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
  const netTrimmed = networkRaw.trim();

  // Preserve IPv6 CIDR semantics when networkRaw is written in IPv6 notation (e.g. ::ffff:203.0.113.0/120)
  if (netTrimmed.includes(':')) {
    const netV6 = ipv6ToBigInt(netTrimmed);
    if (netV6 === null || prefix < 0 || prefix > 128) return false;
    let ipV6 = ipv6ToBigInt(ip);
    if (ipV6 === null) {
      const ipV4 = ipv4ToInt(ip);
      if (ipV4 !== null) {
        ipV6 = (0xffffn << 32n) | BigInt(ipV4);
      }
    }
    if (ipV6 === null) return false;
    const shift = BigInt(128 - prefix);
    const mask = prefix === 0 ? 0n : ((1n << BigInt(prefix)) - 1n) << shift;
    return (ipV6 & mask) === (netV6 & mask);
  }

  const netV4 = ipv4ToInt(netTrimmed);
  if (netV4 !== null) {
    if (prefix < 0 || prefix > 32) return false;
    const ipV4 = ipv4ToInt(ip);
    if (ipV4 === null) return false;
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return (ipV4 & mask) === (netV4 & mask);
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

/**
 * Extracts a strictly single-valued header (rejects duplicate header smuggling).
 */
function extractSingleHeader(
  req: IncomingMessage,
  name: string,
): string | undefined {
  const value = req.headers[name];
  if (Array.isArray(value)) {
    return undefined;
  }
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function extractForwardedForHeader(req: IncomingMessage): string | undefined {
  const value = req.headers['x-forwarded-for'];
  const joined = Array.isArray(value) ? value.join(', ') : value;
  const trimmed = joined?.trim();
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
 * - On raw TCP `:7788` (no trusted proxy match or `trustProxy === false`): uses `req.socket.remoteAddress`
 *   and ignores spoofed `X-Forwarded-For`.
 * - Behind a trusted TLS L7 proxy (`:443`, socket peer matches `trustedProxyCidrs`): walks `X-Forwarded-For`
 *   right-to-left and returns the right-most non-proxy hop, failing closed to `socketIp` on malformed hops.
 */
export function extractClientIp(
  req: IncomingMessage,
  cfg?: Pick<DeviceGatewayConfig, 'trustedProxyCidrs' | 'trustProxy'>,
): string | undefined {
  const socketIp = normalizeIp(req.socket?.remoteAddress);
  if (!socketIp) return undefined;

  if (cfg?.trustProxy === false) {
    return socketIp;
  }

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

  const rawXff = extractForwardedForHeader(req);
  if (!rawXff) {
    return socketIp;
  }

  const rawHops = rawXff.split(',');
  if (rawHops.length === 0) {
    return socketIp;
  }

  for (let i = rawHops.length - 1; i >= 0; i -= 1) {
    const normalizedHop = normalizeIp(rawHops[i]);
    // Fail closed on malformed hop so attacker cannot inject garbage between proxy & spoofed left-most IP
    if (!normalizedHop) {
      return socketIp;
    }
    if (!isTrustedProxyIp(normalizedHop, effectiveProxyCidrs)) {
      return normalizedHop;
    }
  }

  return socketIp;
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
        timer.unref?.();
      }),
    ]);
    return ok ? 'up' : 'down';
  } catch {
    return 'down';
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function safeWsSend(ws: WebSocket, payload: string): boolean {
  if (ws.readyState !== ws.OPEN) {
    return false;
  }
  try {
    ws.send(payload);
    return true;
  } catch {
    return false;
  }
}

interface InFlightCommandEntry {
  commandId: string;
  sentAt: number;
}

interface ActiveDeviceConnection {
  ws: WebSocket;
  device: ResolvedDeviceContext;
  presentedFingerprint: string;
  adapter: IDeviceProtocolAdapter;
  remoteIp?: string;
  isAlive: boolean;
  lastActivityAt: number;
  malformedJsonCount: number;
  messageTimestamps: number[];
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

const SECURITY_HTTP_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
});

export async function createDeviceGatewayServer(
  options: CreateDeviceGatewayOptions,
): Promise<DeviceGatewayHandle> {
  const { config, store, enqueueAttendanceIngest, healthChecks } = options;
  const activeDevices = new Map<string, ActiveDeviceConnection>();
  const upgradeHitsByIp = new Map<string, number[]>();
  const httpHitsByIp = new Map<string, number[]>();
  const wsMessageHitsByIp = new Map<string, number[]>();
  const fingerprintFailuresBySn = new Map<string, number[]>();
  const inFlightMessages = new Set<Promise<void>>();

  let isDraining = false;
  let closePromise: Promise<void> | null = null;

  const effectiveMaxPayloadBytes = Math.min(
    Math.max(config.maxPayloadBytes ?? DEFAULT_MAX_WS_PAYLOAD_BYTES, 1024),
    HARD_MAX_WS_PAYLOAD_BYTES,
  );
  const effectiveMaxMsgPerConn = Math.max(
    config.maxMessagesPerConnWindow ?? WS_MSG_RATE_MAX_PER_CONN,
    1,
  );
  const effectiveMaxMsgPerIp = Math.max(
    config.maxMessagesPerIpWindow ?? WS_MSG_RATE_MAX_PER_IP,
    1,
  );
  const effectiveHealthRateMax = Math.max(
    config.healthRateMaxPerIp ?? HTTP_HEALTH_RATE_MAX_PER_IP,
    1,
  );
  const effectiveFpQuarantineThreshold = config.quarantineOnFingerprintMismatch
    ? 1
    : Math.max(
        config.quarantineAfterFingerprintFailures ??
          DEFAULT_QUARANTINE_AFTER_FP_FAILURES,
        1,
      );
  const effectiveDrainTimeoutMs = Math.max(
    config.shutdownDrainTimeoutMs ?? DEFAULT_SHUTDOWN_DRAIN_TIMEOUT_MS,
    100,
  );

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: effectiveMaxPayloadBytes,
    perMessageDeflate: false,
  });

  function pruneWindowMap(
    map: Map<string, number[]>,
    windowMs: number,
    now: number,
  ): void {
    const cutoff = now - windowMs;
    for (const [key, timestamps] of map.entries()) {
      const recent = timestamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        map.delete(key);
      } else {
        map.set(key, recent);
      }
    }
  }

  function allowWindowRate(
    map: Map<string, number[]>,
    key: string,
    windowMs: number,
    maxPerWindow: number,
    maxTrackedKeys: number,
  ): boolean {
    const now = Date.now();
    if (map.size >= maxTrackedKeys && !map.has(key)) {
      pruneWindowMap(map, windowMs, now);
      if (map.size >= maxTrackedKeys) {
        const oldestKey = map.keys().next().value;
        if (oldestKey !== undefined) {
          map.delete(oldestKey);
        }
      }
    }
    const cutoff = now - windowMs;
    const prev = map.get(key) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= maxPerWindow) {
      map.set(key, recent);
      return false;
    }
    recent.push(now);
    map.set(key, recent);
    return true;
  }

  function allowMessageRate(conn: ActiveDeviceConnection): boolean {
    const now = Date.now();
    const cutoff = now - WS_MSG_RATE_WINDOW_MS;
    const recent = conn.messageTimestamps.filter((ts) => ts > cutoff);
    if (recent.length >= effectiveMaxMsgPerConn) {
      conn.messageTimestamps = recent;
      return false;
    }
    recent.push(now);
    conn.messageTimestamps = recent;
    return allowWindowRate(
      wsMessageHitsByIp,
      conn.remoteIp ?? 'unknown',
      WS_MSG_RATE_WINDOW_MS,
      effectiveMaxMsgPerIp,
      UPGRADE_RATE_MAX_TRACKED_IPS,
    );
  }

  function recordFingerprintFailureAndCheckThreshold(sn: string): number {
    const now = Date.now();
    if (
      fingerprintFailuresBySn.size >= MAX_TRACKED_FP_FAILURE_KEYS &&
      !fingerprintFailuresBySn.has(sn)
    ) {
      pruneWindowMap(fingerprintFailuresBySn, FINGERPRINT_FAILURE_WINDOW_MS, now);
      if (fingerprintFailuresBySn.size >= MAX_TRACKED_FP_FAILURE_KEYS) {
        const oldestKey = fingerprintFailuresBySn.keys().next().value;
        if (oldestKey !== undefined) {
          fingerprintFailuresBySn.delete(oldestKey);
        }
      }
    }
    const cutoff = now - FINGERPRINT_FAILURE_WINDOW_MS;
    const prev = fingerprintFailuresBySn.get(sn) ?? [];
    const recent = prev.filter((ts) => ts > cutoff);
    recent.push(now);
    fingerprintFailuresBySn.set(sn, recent);
    return recent.length;
  }

  async function recordSecurityAuditSafe(input: {
    tenantId: string;
    deviceId?: string | null;
    serialNumber: string;
    action: string;
    summaryEn: string;
    details: Record<string, unknown>;
  }): Promise<void> {
    if (!store.recordSecurityAudit) return;
    try {
      await store.recordSecurityAudit(input);
    } catch (err) {
      gatewayLogger.warn(
        `Security audit write failed (${input.action}, sn=${sanitizeLogToken(input.serialNumber)}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async function quarantineDeviceSafe(input: {
    tenantId: string;
    deviceId: string;
    serialNumber: string;
    reason: string;
    remoteIp?: string;
  }): Promise<void> {
    const active = activeDevices.get(input.serialNumber);
    if (active) {
      activeDevices.delete(input.serialNumber);
      active.ws.close(1008, 'device_quarantined');
    }
    if (!store.quarantineDevice) return;
    try {
      await store.quarantineDevice(input);
    } catch (err) {
      gatewayLogger.error(
        `Failed to quarantine device sn=${sanitizeLogToken(input.serialNumber)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Fail-closed live device gate: re-verifies that a connected device is STILL
   * `ACTIVE`, not quarantined/decommissioned, still pinned, and still within
   * its allowed CIDRs BEFORE ingesting punches or dispatching employee templates.
   */
  async function verifyConnectionStillActive(
    conn: ActiveDeviceConnection,
  ): Promise<boolean> {
    let live: ResolvedDeviceContext | null;
    try {
      live = await store.resolveBiometricDeviceTenant(conn.device.serialNumber);
    } catch (err) {
      gatewayLogger.error(
        `Live device status check failed (sn=${sanitizeLogToken(conn.device.serialNumber)}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }

    const dbFp = live?.hwFingerprint?.trim() ?? '';
    const revokedReason = !live
      ? 'device_unregistered_or_inactive'
      : live.deviceStatus !== 'ACTIVE' || live.isActive === false
        ? `device_status_${sanitizeLogToken(live.deviceStatus ?? 'UNKNOWN', 32)}`
        : live.tenantId !== conn.device.tenantId ||
            live.deviceId !== conn.device.deviceId
          ? 'device_tenant_context_changed'
          : dbFp && !safeTimingEqual(dbFp, conn.presentedFingerprint)
            ? 'device_fingerprint_rotated_or_mismatched'
            : !isIpInDeviceAllowedCidrs(live.allowedCidrs, conn.remoteIp)
              ? 'device_ip_allowlist_revoked'
              : null;

    if (!revokedReason) {
      return true;
    }

    gatewayLogger.warn(
      `Revoking live device session sn=${sanitizeLogToken(conn.device.serialNumber)} reason=${revokedReason}`,
    );
    if (activeDevices.get(conn.device.serialNumber)?.ws === conn.ws) {
      activeDevices.delete(conn.device.serialNumber);
    }
    await recordSecurityAuditSafe({
      tenantId: conn.device.tenantId,
      deviceId: conn.device.deviceId,
      serialNumber: conn.device.serialNumber,
      action: 'DEVICE_SESSION_REVOKED',
      summaryEn: `Revoked active gateway session for ${conn.device.serialNumber}: ${revokedReason}`,
      details: {
        reason: revokedReason,
        remoteIp: conn.remoteIp ?? null,
      },
    });
    if (conn.ws.readyState === conn.ws.OPEN) {
      conn.ws.close(1008, 'device_access_revoked');
    }
    return false;
  }

  const server = createServer((req, res) => {
    const clientIp = extractClientIp(req, config) ?? 'unknown';
    if (
      !allowWindowRate(
        httpHitsByIp,
        clientIp,
        HTTP_HEALTH_RATE_WINDOW_MS,
        effectiveHealthRateMax,
        UPGRADE_RATE_MAX_TRACKED_IPS,
      )
    ) {
      res.writeHead(429, {
        ...SECURITY_HTTP_HEADERS,
        'retry-after': '60',
      });
      res.end(
        JSON.stringify({
          error: 'Too Many Requests',
        }),
      );
      return;
    }

    const pathname = (req.url ?? '/').split('?')[0];
    if (pathname === '/health' || pathname === '/api/v1/health') {
      const method = (req.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, {
          ...SECURITY_HTTP_HEADERS,
          allow: 'GET, HEAD',
        });
        res.end(JSON.stringify({ error: 'Method Not Allowed' }));
        return;
      }

      if (isDraining) {
        res.writeHead(503, SECURITY_HTTP_HEADERS);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        res.end(
          JSON.stringify({
            status: 'degraded',
            service: 'device-gateway',
            dependencies: {
              postgres: 'down',
              redis: 'down',
            },
            timestamp: new Date().toISOString(),
          }),
        );
        return;
      }

      const dbProbe =
        healthChecks?.checkDatabase ??
        (store.pingDatabase ? () => store.pingDatabase!() : undefined);
      const redisProbe = healthChecks?.checkRedis;

      void Promise.all([
        runProbeWithTimeout(dbProbe),
        runProbeWithTimeout(redisProbe),
      ]).then(([postgres, redis]) => {
        if (res.writableEnded || res.destroyed) return;
        const healthy = !isDraining && postgres === 'up' && redis === 'up';
        res.writeHead(healthy ? 200 : 503, SECURITY_HTTP_HEADERS);
        if (method === 'HEAD') {
          res.end();
          return;
        }
        // Minimal public health probe: zero internal topology, device counts, or secrets
        res.end(
          JSON.stringify({
            status: healthy ? 'ok' : 'degraded',
            service: 'device-gateway',
            dependencies: {
              postgres,
              redis,
            },
            timestamp: new Date().toISOString(),
          }),
        );
      });
      return;
    }

    res.writeHead(426, {
      ...SECURITY_HTTP_HEADERS,
      upgrade: 'websocket',
      connection: 'Upgrade',
    });
    res.end(
      JSON.stringify({
        error: 'Upgrade Required',
        detail: 'WebSocket connection required.',
      }),
    );
  });

  server.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
  server.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;

  async function flushPendingCommands(
    conn: ActiveDeviceConnection,
  ): Promise<void> {
    if (isDraining || conn.ws.readyState !== conn.ws.OPEN) return;
    if (!(await verifyConnectionStillActive(conn))) return;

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
      if (conn.ws.readyState !== conn.ws.OPEN) break;
      try {
        assertNoPrototypePollution(item.command, 'outbound_command');
        // Strict allowlist + blocklist enforcement before any command hits the wire
        const safeCmd = assertOutboundCommandAllowed(item.command.cmd);
        const encoded = conn.adapter.encodeOutboundCommand(item.command);
        const enrollKey =
          'enrollId' in item.command && item.command.enrollId !== undefined
            ? String(item.command.enrollId)
            : '';
        if (conn.inFlightCommands.size >= MAX_IN_FLIGHT_COMMANDS_PER_CONN) {
          const oldestKey = conn.inFlightCommands.keys().next().value;
          if (oldestKey !== undefined) {
            conn.inFlightCommands.delete(oldestKey);
          }
        }
        conn.inFlightCommands.set(`${safeCmd}:${enrollKey}`, {
          commandId: item.commandId,
          sentAt: Date.now(),
        });
        safeWsSend(conn.ws, JSON.stringify(encoded));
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

    if (!allowMessageRate(conn)) {
      gatewayLogger.warn(
        `Rate limit exceeded for device sn=${sanitizeLogToken(conn.device.serialNumber)}; closing socket`,
      );
      await recordSecurityAuditSafe({
        tenantId: conn.device.tenantId,
        deviceId: conn.device.deviceId,
        serialNumber: conn.device.serialNumber,
        action: 'DEVICE_MESSAGE_RATE_LIMIT_EXCEEDED',
        summaryEn: `Closed socket for ${conn.device.serialNumber}: WebSocket message rate limit exceeded`,
        details: { remoteIp: conn.remoteIp ?? null },
      });
      conn.ws.close(1008, 'rate_limit_exceeded');
      return;
    }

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

    // Enforce prototype-pollution & nesting-depth protection BEFORE routing to any protocol adapter
    try {
      assertNoPrototypePollution(payload, 'ws_frame');
    } catch (err) {
      gatewayLogger.warn(
        `Prototype pollution or nesting-depth violation rejected from device sn=${sanitizeLogToken(conn.device.serialNumber)}: ${err instanceof Error ? err.message : String(err)}`,
      );
      await recordSecurityAuditSafe({
        tenantId: conn.device.tenantId,
        deviceId: conn.device.deviceId,
        serialNumber: conn.device.serialNumber,
        action: 'DEVICE_PROTOTYPE_POLLUTION_REJECTED',
        summaryEn: `Rejected prototype-pollution/deep-nesting frame from ${conn.device.serialNumber}`,
        details: {
          remoteIp: conn.remoteIp ?? null,
          reason: sanitizeLogToken(
            err instanceof Error ? err.message : String(err),
            200,
          ),
        },
      });
      conn.ws.close(1008, 'prototype_pollution_rejected');
      return;
    }

    const frame = conn.adapter.parseInbound(payload);

    if (
      frame.kind !== 'unknown' &&
      frame.serialNumber &&
      frame.serialNumber !== conn.device.serialNumber
    ) {
      gatewayLogger.warn(
        `Serial number mismatch on authenticated socket (auth=${sanitizeLogToken(conn.device.serialNumber)}, frame=${sanitizeLogToken(frame.serialNumber)})`,
      );
      await recordSecurityAuditSafe({
        tenantId: conn.device.tenantId,
        deviceId: conn.device.deviceId,
        serialNumber: conn.device.serialNumber,
        action: 'DEVICE_FRAME_SN_MISMATCH',
        summaryEn: `Closed socket for ${conn.device.serialNumber}: spoofed frame serial number`,
        details: {
          remoteIp: conn.remoteIp ?? null,
          frameSerialNumber: sanitizeLogToken(frame.serialNumber, 64),
        },
      });
      conn.ws.close(1008, 'serial_number_mismatch');
      return;
    }

    if (frame.kind === 'reg') {
      if (!(await verifyConnectionStillActive(conn))) {
        return;
      }
      if (store.recordHeartbeat) {
        await store.recordHeartbeat({
          tenantId: conn.device.tenantId,
          deviceId: conn.device.deviceId,
          remoteIp: conn.remoteIp,
          modelName: frame.modelName,
          firmwareVersion: frame.firmwareVersion,
        });
      }
      safeWsSend(
        conn.ws,
        JSON.stringify(conn.adapter.buildRegAck(conn.device.serialNumber)),
      );
      await flushPendingCommands(conn);
      return;
    }

    if (frame.kind === 'sendlog') {
      if (
        frame.rawRecordCount > MAX_SENDLOG_RECORDS_PER_FRAME ||
        frame.records.length > MAX_SENDLOG_RECORDS_PER_FRAME
      ) {
        conn.ws.close(1009, 'sendlog_record_limit_exceeded');
        return;
      }

      // Fail-closed quarantine/status gate BEFORE saving any attendance punches
      if (!(await verifyConnectionStillActive(conn))) {
        return;
      }

      const now = new Date();
      let persistedCount = 0;
      // DURABLE ACK: Persist EVERY valid raw log BEFORE sending ret:'sendlog', result:true
      for (const rec of frame.records) {
        if (
          !isValidEnrollId(
            rec.enrollId,
            conn.adapter.capabilities.maxEnrollDigits,
          )
        ) {
          gatewayLogger.warn(
            `Skipping sendlog record with invalid enrollId=${rec.enrollId} (sn=${sanitizeLogToken(conn.device.serialNumber)})`,
          );
          continue;
        }
        const deviceTime = parseSafeDeviceTimestamp(rec.deviceTime, now);
        if (!deviceTime) {
          gatewayLogger.warn(
            `Skipping sendlog record with invalid/out-of-range timestamp="${sanitizeLogToken(rec.deviceTime, 64)}" (sn=${sanitizeLogToken(conn.device.serialNumber)})`,
          );
          continue;
        }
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
        persistedCount += 1;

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

      safeWsSend(
        conn.ws,
        JSON.stringify(
          conn.adapter.buildSendLogAck(persistedCount, frame.logIndex),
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
    pruneWindowMap(upgradeHitsByIp, UPGRADE_RATE_WINDOW_MS, now);
    pruneWindowMap(httpHitsByIp, HTTP_HEALTH_RATE_WINDOW_MS, now);
    pruneWindowMap(wsMessageHitsByIp, WS_MSG_RATE_WINDOW_MS, now);
    pruneWindowMap(fingerprintFailuresBySn, FINGERPRINT_FAILURE_WINDOW_MS, now);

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
    if (isDraining) return;
    for (const conn of activeDevices.values()) {
      void flushPendingCommands(conn).catch((err) => {
        gatewayLogger.error(
          `Periodic command flush error (sn=${sanitizeLogToken(conn.device.serialNumber)}): ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  }, COMMAND_FLUSH_INTERVAL_MS);
  commandFlushTimer.unref?.();

  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {
      if (!socket.destroyed) {
        socket.destroy();
      }
    });

    const rejectUpgrade = (statusLine: string) => {
      if (!socket.destroyed && socket.writable) {
        socket.write(`${statusLine}\r\nConnection: close\r\n\r\n`);
      }
      if (!socket.destroyed) {
        socket.destroy();
      }
    };

    if (isDraining || activeDevices.size >= MAX_ACTIVE_CONNECTIONS) {
      rejectUpgrade('HTTP/1.1 503 Service Unavailable');
      return;
    }

    const clientIp = extractClientIp(req, config);
    const rateKey = clientIp ?? 'unknown';

    if (
      !allowWindowRate(
        upgradeHitsByIp,
        rateKey,
        UPGRADE_RATE_WINDOW_MS,
        UPGRADE_RATE_MAX_PER_IP,
        UPGRADE_RATE_MAX_TRACKED_IPS,
      )
    ) {
      rejectUpgrade('HTTP/1.1 429 Too Many Requests');
      return;
    }

    if (!isAllowedClientIp(config, clientIp)) {
      gatewayLogger.warn(
        `Rejected device upgrade from disallowed client IP=${sanitizeLogToken(clientIp, 64)}`,
      );
      rejectUpgrade('HTTP/1.1 403 Forbidden');
      return;
    }

    const serialNumber = extractSingleHeader(req, 'x-device-sn');
    const hwFingerprint = extractSingleHeader(req, 'x-device-fingerprint');
    if (
      !serialNumber ||
      !hwFingerprint ||
      !SAFE_DEVICE_SN_RE.test(serialNumber) ||
      hwFingerprint.length > MAX_FINGERPRINT_HEADER_LENGTH ||
      hasControlChars(hwFingerprint)
    ) {
      rejectUpgrade('HTTP/1.1 401 Unauthorized');
      return;
    }

    const hasEnvPinAllowlist = config.pinnedDevices.size > 0;
    const envPinMatched = hasEnvPinAllowlist
      ? isPinnedDevice(config, serialNumber, hwFingerprint)
      : true;

    void store
      .resolveBiometricDeviceTenant(serialNumber)
      .then(async (resolved) => {
        if (socket.destroyed || !socket.writable || isDraining) {
          if (isDraining) rejectUpgrade('HTTP/1.1 503 Service Unavailable');
          return;
        }

        if (
          !resolved ||
          !resolved.tenantId?.trim() ||
          !resolved.deviceId?.trim()
        ) {
          gatewayLogger.warn(
            `Rejected upgrade for unregistered device sn=${sanitizeLogToken(serialNumber)} ip=${sanitizeLogToken(clientIp, 64)}`,
          );
          rejectUpgrade('HTTP/1.1 403 Forbidden');
          return;
        }

        // Fail-closed status gate: ONLY explicitly ACTIVE devices may connect
        if (resolved.deviceStatus !== 'ACTIVE' || resolved.isActive === false) {
          gatewayLogger.warn(
            `Rejected upgrade for non-ACTIVE device sn=${sanitizeLogToken(serialNumber)} status=${sanitizeLogToken(resolved.deviceStatus ?? 'NULL', 32)}`,
          );
          await recordSecurityAuditSafe({
            tenantId: resolved.tenantId,
            deviceId: resolved.deviceId,
            serialNumber,
            action: 'DEVICE_UPGRADE_REJECTED_NOT_ACTIVE',
            summaryEn: `Rejected WebSocket upgrade for non-ACTIVE device ${serialNumber} (status=${resolved.deviceStatus ?? 'NULL'})`,
            details: {
              deviceStatus: resolved.deviceStatus ?? null,
              isActive: resolved.isActive ?? null,
              remoteIp: clientIp ?? null,
            },
          });
          rejectUpgrade('HTTP/1.1 403 Forbidden');
          return;
        }

        // Enforce per-device allowed CIDRs BEFORE fingerprint mismatch quarantine tracking
        if (!isIpInDeviceAllowedCidrs(resolved.allowedCidrs, clientIp)) {
          gatewayLogger.warn(
            `Rejected upgrade for device sn=${sanitizeLogToken(serialNumber)}: IP=${sanitizeLogToken(clientIp, 64)} not in device allowedCidrs`,
          );
          await recordSecurityAuditSafe({
            tenantId: resolved.tenantId,
            deviceId: resolved.deviceId,
            serialNumber,
            action: 'DEVICE_UPGRADE_REJECTED_IP',
            summaryEn: `Rejected WebSocket upgrade for ${serialNumber}: source IP not in allowedCidrs`,
            details: {
              remoteIp: clientIp ?? null,
            },
          });
          rejectUpgrade('HTTP/1.1 403 Forbidden');
          return;
        }

        const dbFingerprint = resolved.hwFingerprint?.trim() ?? '';
        const dbPinMatched = !hasEnvPinAllowlist
          ? Boolean(dbFingerprint) &&
            safeTimingEqual(dbFingerprint, hwFingerprint)
          : !dbFingerprint || safeTimingEqual(dbFingerprint, hwFingerprint);

        if (!envPinMatched || !dbPinMatched) {
          const presentedHashPrefix = hashFingerprintPrefix(hwFingerprint);
          const failureCount =
            recordFingerprintFailureAndCheckThreshold(serialNumber);
          const shouldAutoQuarantine =
            failureCount >= effectiveFpQuarantineThreshold;

          gatewayLogger.warn(
            `Hardware fingerprint mismatch for sn=${sanitizeLogToken(serialNumber)} ip=${sanitizeLogToken(clientIp, 64)} presentedSha256Prefix=${presentedHashPrefix} failures=${failureCount}/${effectiveFpQuarantineThreshold}`,
          );

          await recordSecurityAuditSafe({
            tenantId: resolved.tenantId,
            deviceId: resolved.deviceId,
            serialNumber,
            action: 'DEVICE_FINGERPRINT_MISMATCH',
            summaryEn: `Rejected WebSocket upgrade for ${serialNumber}: hardware fingerprint mismatch`,
            details: {
              remoteIp: clientIp ?? null,
              presentedSha256Prefix: presentedHashPrefix,
              failureCount,
              autoQuarantined: shouldAutoQuarantine,
            },
          });

          if (shouldAutoQuarantine) {
            await quarantineDeviceSafe({
              tenantId: resolved.tenantId,
              deviceId: resolved.deviceId,
              serialNumber,
              reason: `hardware_fingerprint_mismatch_threshold_reached (${failureCount})`,
              remoteIp: clientIp,
            });
          }

          rejectUpgrade('HTTP/1.1 403 Forbidden');
          return;
        }

        // Clear prior mismatch tracking after verified authentication
        fingerprintFailuresBySn.delete(serialNumber);

        // Never trust client-supplied `x-device-profile`; always use DB-configured profile.
        const adapter = getDeviceProtocolAdapter(resolved.fieldMapProfile);

        if (socket.destroyed || !socket.writable || isDraining) {
          if (isDraining) rejectUpgrade('HTTP/1.1 503 Service Unavailable');
          return;
        }

        wss.handleUpgrade(req, socket, head, (ws) => {
          const existing = activeDevices.get(resolved.serialNumber);
          if (existing && existing.ws !== ws) {
            existing.ws.close(1000, 'replaced_by_new_connection');
          }

          const conn: ActiveDeviceConnection = {
            ws,
            device: resolved,
            presentedFingerprint: hwFingerprint,
            adapter,
            remoteIp: clientIp,
            isAlive: true,
            lastActivityAt: Date.now(),
            malformedJsonCount: 0,
            messageTimestamps: [],
            inFlightCommands: new Map(),
          };
          activeDevices.set(resolved.serialNumber, conn);

          ws.on('error', (err) => {
            gatewayLogger.warn(
              `WebSocket error (sn=${sanitizeLogToken(resolved.serialNumber)}): ${err.message}`,
            );
            if (activeDevices.get(resolved.serialNumber)?.ws === ws) {
              activeDevices.delete(resolved.serialNumber);
            }
          });

          ws.on('pong', () => {
            conn.isAlive = true;
            conn.lastActivityAt = Date.now();
          });

          ws.on('message', (data, isBinary) => {
            if (isBinary) {
              gatewayLogger.warn(
                `Rejecting binary frame from device sn=${sanitizeLogToken(resolved.serialNumber)}`,
              );
              ws.close(1003, 'binary_frames_not_supported');
              return;
            }
            const text =
              typeof data === 'string' ? data : data.toString('utf8');
            const task = handleDeviceMessage(conn, text).catch((err) => {
              gatewayLogger.error(
                `Frame error (sn=${sanitizeLogToken(resolved.serialNumber)}): ${err instanceof Error ? err.message : String(err)}`,
              );
            });
            inFlightMessages.add(task);
            void task.finally(() => {
              inFlightMessages.delete(task);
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
      .catch((err) => {
        gatewayLogger.error(
          `Upgrade lookup error (sn=${sanitizeLogToken(serialNumber)}): ${err instanceof Error ? err.message : String(err)}`,
        );
        rejectUpgrade('HTTP/1.1 500 Internal Server Error');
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
      assertNoPrototypePollution(command, 'outbound_command');
      const safeCmd = assertOutboundCommandAllowed(command.cmd);
      const conn = activeDevices.get(serialNumber);
      if (!conn || conn.ws.readyState !== conn.ws.OPEN) {
        throw new Error(`Device "${serialNumber}" is not connected`);
      }
      if (!(await verifyConnectionStillActive(conn))) {
        throw new Error(
          `Device "${serialNumber}" is not active or has been quarantined`,
        );
      }
      const encoded = conn.adapter.encodeOutboundCommand(command);
      const enrollKey =
        'enrollId' in command && command.enrollId !== undefined
          ? String(command.enrollId)
          : '';
      if (conn.inFlightCommands.size >= MAX_IN_FLIGHT_COMMANDS_PER_CONN) {
        const oldestKey = conn.inFlightCommands.keys().next().value;
        if (oldestKey !== undefined) {
          conn.inFlightCommands.delete(oldestKey);
        }
      }
      conn.inFlightCommands.set(`${safeCmd}:${enrollKey}`, {
        commandId,
        sentAt: Date.now(),
      });
      safeWsSend(conn.ws, JSON.stringify(encoded));
    },
    close() {
      if (closePromise) {
        return closePromise;
      }
      isDraining = true;
      closePromise = (async () => {
        clearInterval(heartbeatTimer);
        clearInterval(commandFlushTimer);

        // 1. Wait briefly for in-flight raw log persistence / ACKs to finish cleanly
        if (inFlightMessages.size > 0) {
          let drainMsgTimer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            Promise.allSettled([...inFlightMessages]),
            new Promise<void>((resolve) => {
              drainMsgTimer = setTimeout(
                resolve,
                Math.min(effectiveDrainTimeoutMs, 2_000),
              );
              drainMsgTimer.unref?.();
            }),
          ]);
          if (drainMsgTimer) clearTimeout(drainMsgTimer);
        }

        // 2. Gracefully close active WebSocket sessions, terminating unresponsive peers after deadline
        const openConnections = [...activeDevices.values()];
        if (openConnections.length > 0) {
          const closeWaiters = openConnections.map(
            (conn) =>
              new Promise<void>((resolve) => {
                if (conn.ws.readyState === conn.ws.CLOSED) {
                  resolve();
                  return;
                }
                conn.ws.once('close', () => resolve());
                try {
                  conn.ws.close(1001, 'server_shutting_down');
                } catch {
                  resolve();
                }
              }),
          );
          let wsTimer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([
            Promise.allSettled(closeWaiters),
            new Promise<void>((resolve) => {
              wsTimer = setTimeout(
                resolve,
                Math.min(effectiveDrainTimeoutMs, 2_000),
              );
              wsTimer.unref?.();
            }),
          ]);
          if (wsTimer) clearTimeout(wsTimer);

          for (const conn of openConnections) {
            if (conn.ws.readyState !== conn.ws.CLOSED) {
              conn.ws.terminate();
            }
          }
        }

        activeDevices.clear();
        upgradeHitsByIp.clear();
        httpHitsByIp.clear();
        wsMessageHitsByIp.clear();
        fingerprintFailuresBySn.clear();

        // 3. Close WebSocketServer and HTTP/TCP server with bounded keep-alive eviction
        server.closeIdleConnections?.();
        let closeTimer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([
          Promise.all([
            new Promise<void>((resolve) => wss.close(() => resolve())),
            new Promise<void>((resolve) => server.close(() => resolve())),
          ]),
          new Promise<void>((resolve) => {
            closeTimer = setTimeout(() => {
              server.closeAllConnections?.();
              resolve();
            }, effectiveDrainTimeoutMs);
            closeTimer.unref?.();
          }),
        ]);
        if (closeTimer) clearTimeout(closeTimer);
      })();

      return closePromise;
    },
  };
}
