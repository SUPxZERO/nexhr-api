import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeviceGatewayServer,
  DEFAULT_MAX_WS_PAYLOAD_BYTES,
  extractClientIp,
  ipMatchesCidr,
  isAllowedClientIp,
  isPinnedDevice,
  loadGatewayConfig,
  normalizeIp,
  type DeviceGatewayHandle,
} from './device-gateway.server';
import {
  assertOutboundCommandAllowed,
  parseBooleanResult,
  parseIntOrUndefined,
  parseSafeDeviceTimestamp,
  TimmyAltAdapter,
  TimmyV1Adapter,
  Tm20Adapter,
} from './protocol';
import { PrismaDeviceGatewayStore } from './device-gateway.store';
import { createGracefulGatewayShutdown } from '../device-gateway.main';
import * as tcpRelayEntry from '../tcp-relay.main';
import type {
  AttendanceIngestEnqueuePayload,
  DeviceQuarantineInput,
  DeviceSecurityAuditInput,
  IDeviceGatewayStore,
  PendingDeviceCommand,
  ResolvedDeviceContext,
  SaveRawLogInput,
  SavedRawLogResult,
} from './device-gateway.types';

const TENANT_1 = '11111111-1111-4111-8111-111111111111';
const TENANT_2 = '22222222-2222-4222-8222-222222222222';
const TENANT_3 = '33333333-3333-4333-8333-333333333333';
const DEVICE_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DEVICE_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DEVICE_3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CMD_1 = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const USER_1 = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function createInMemoryGatewayStore(
  devices: Record<string, ResolvedDeviceContext>,
  activeEnrollIds: Set<string>,
  pendingCommands: PendingDeviceCommand[] = [],
  saveOverride?: (input: SaveRawLogInput) => Promise<SavedRawLogResult>,
) {
  const savedLogs: Array<SaveRawLogInput & { rawLogId: string; order: number }> =
    [];
  const ackedCommands: Array<{
    tenantId: string;
    commandId: string;
    success: boolean;
    reason?: string;
  }> = [];
  const securityAudits: DeviceSecurityAuditInput[] = [];
  const quarantinedDevices: DeviceQuarantineInput[] = [];
  const events: string[] = [];
  let seq = 0;

  const store: IDeviceGatewayStore = {
    async resolveBiometricDeviceTenant(serialNumber) {
      return devices[serialNumber] ?? null;
    },
    async hasActiveEnrollment(tenantId, deviceId, enrollId) {
      return activeEnrollIds.has(`${tenantId}:${deviceId}:${enrollId}`);
    },
    async saveRawLog(input) {
      if (saveOverride) {
        return saveOverride(input);
      }
      seq += 1;
      const rawLogId = `raw-${seq}`;
      savedLogs.push({ ...input, rawLogId, order: seq });
      events.push(`rawlog_saved:${rawLogId}`);
      return { rawLogId, duplicate: false, mapStatus: input.mapStatus };
    },
    requeueStaleInFlightCommands: vi.fn(async () => 0),
    async fetchPendingCommands(tenantId, deviceId) {
      const due = pendingCommands.filter(
        (c) => c.tenantId === tenantId && c.deviceId === deviceId,
      );
      pendingCommands.length = 0;
      return due;
    },
    async recordCommandAck(input) {
      ackedCommands.push({
        tenantId: input.tenantId,
        commandId: input.commandId,
        success: input.success,
        reason: input.reason,
      });
    },
    recordHeartbeat: vi.fn(async () => undefined),
    async quarantineDevice(input) {
      quarantinedDevices.push(input);
      const dev = devices[input.serialNumber];
      if (dev) {
        dev.deviceStatus = 'QUARANTINED';
        dev.isActive = false;
      }
    },
    async recordSecurityAudit(input) {
      securityAudits.push(input);
    },
  };

  return {
    store,
    savedLogs,
    ackedCommands,
    securityAudits,
    quarantinedDevices,
    events,
  };
}

function waitForJsonMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('WS message timeout')),
      3000,
    );
    ws.once('message', (data) => {
      clearTimeout(timer);
      resolve(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
    });
  });
}

function expectUpgradeRejected(
  url: string,
  headers: Record<string, string>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      ws.terminate();
    });
    ws.once('open', () => {
      ws.close();
      reject(new Error('Expected upgrade rejection, but connection opened'));
    });
    ws.once('error', () => {
      // handled by unexpected-response
    });
  });
}

describe('Timmy TM-AI06F / TM20 Dual WS/TCP Device Gateway Hardening', () => {
  let gateway: DeviceGatewayHandle | null = null;

  afterEach(async () => {
    if (gateway) {
      await gateway.close();
      gateway = null;
    }
  });

  it('re-exports bootstrapDeviceGateway and createGracefulGatewayShutdown from tcp-relay.main.ts', () => {
    expect(typeof tcpRelayEntry.bootstrapDeviceGateway).toBe('function');
    expect(typeof tcpRelayEntry.createGracefulGatewayShutdown).toBe('function');
  });

  it('exposes minimal zero-topology GET/HEAD /health + /api/v1/health (503 when degraded, 405 on POST, 429 on flood) and enforces IP allowlist + pinning', async () => {
    let redisHealthy = true;
    const mem = createInMemoryGatewayStore(
      {
        'TM-001': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-001',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set(),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-001:fp-valid']),
        allowedIps: new Set(['127.0.0.1']),
        healthRateMaxPerIp: 8,
      },
      store: mem.store,
      healthChecks: {
        checkDatabase: async () => true,
        checkRedis: async () => redisHealthy,
      },
    });

    const healthRes = await fetch(`http://127.0.0.1:${gateway.port}/health`);
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('cache-control')).toBe('no-store');
    expect(healthRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(healthRes.headers.get('x-frame-options')).toBe('DENY');

    const health = (await healthRes.json()) as Record<string, unknown>;
    expect(health).toMatchObject({
      status: 'ok',
      service: 'device-gateway',
      dependencies: { postgres: 'up', redis: 'up' },
    });
    // Zero internal topology or secret counts exposed
    expect(health.connectedDevices).toBeUndefined();
    expect(health.transports).toBeUndefined();
    expect(health.pinnedCount).toBeUndefined();
    expect(health.ipAllowlistCount).toBeUndefined();

    // GET /api/v1/health returns 200 OK JSON matching Docker HEALTHCHECK contract
    const v1HealthRes = await fetch(
      `http://127.0.0.1:${gateway.port}/api/v1/health`,
    );
    expect(v1HealthRes.status).toBe(200);
    expect(await v1HealthRes.json()).toMatchObject({
      status: 'ok',
      service: 'device-gateway',
      dependencies: { postgres: 'up', redis: 'up' },
    });

    // HEAD /api/v1/health returns 200 with empty body
    const headRes = await fetch(
      `http://127.0.0.1:${gateway.port}/api/v1/health`,
      { method: 'HEAD' },
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');

    // POST /api/v1/health rejected with 405 Method Not Allowed
    const postRes = await fetch(
      `http://127.0.0.1:${gateway.port}/api/v1/health`,
      { method: 'POST' },
    );
    expect(postRes.status).toBe(405);
    expect(postRes.headers.get('allow')).toBe('GET, HEAD');

    // Non-health HTTP route returns generic 426 without leaking internal topology/headers
    const upgradeReqRes = await fetch(`http://127.0.0.1:${gateway.port}/`);
    expect(upgradeReqRes.status).toBe(426);
    const upgradeReqBody = (await upgradeReqRes.json()) as { detail: string };
    expect(upgradeReqBody.detail).not.toContain('Railway');
    expect(upgradeReqBody.detail).not.toContain('x-device-fingerprint');

    // Degrade Redis -> /api/v1/health MUST return 503
    redisHealthy = false;
    const degradedRes = await fetch(
      `http://127.0.0.1:${gateway.port}/api/v1/health`,
    );
    expect(degradedRes.status).toBe(503);
    expect(await degradedRes.json()).toMatchObject({
      status: 'degraded',
      service: 'device-gateway',
      dependencies: { postgres: 'up', redis: 'down' },
    });

    // Exhaust HTTP health rate limit -> 429 Too Many Requests
    redisHealthy = true;
    await fetch(`http://127.0.0.1:${gateway.port}/health`);
    await fetch(`http://127.0.0.1:${gateway.port}/health`);
    const rateLimitedRes = await fetch(
      `http://127.0.0.1:${gateway.port}/api/v1/health`,
    );
    expect(rateLimitedRes.status).toBe(429);
    expect(rateLimitedRes.headers.get('retry-after')).toBe('60');

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;

    // Missing headers -> 401
    expect(await expectUpgradeRejected(wsUrl, {})).toBe(401);

    // Control-char or malformed serial number -> 401
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': '../etc/passwd',
        'x-device-fingerprint': 'fp-valid',
      }),
    ).toBe(401);

    // Wrong fingerprint -> 403 + WORM security audit logged (with hashed prefix, never raw secret)
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-001',
        'x-device-fingerprint': 'fp-wrong-secret-value',
      }),
    ).toBe(403);
    expect(mem.securityAudits).toHaveLength(1);
    expect(mem.securityAudits[0].action).toBe('DEVICE_FINGERPRINT_MISMATCH');
    expect(JSON.stringify(mem.securityAudits[0])).not.toContain(
      'fp-wrong-secret-value',
    );

    // Spoofed x-forwarded-for on untrusted peer must NOT override req.socket.remoteAddress (127.0.0.1 is allowed)
    const allowedWs = new WebSocket(wsUrl, {
      headers: {
        'x-forwarded-for': '203.0.113.99',
        'x-device-sn': 'TM-001',
        'x-device-fingerprint': 'fp-valid',
      },
    });
    await new Promise<void>((resolve) =>
      allowedWs.once('open', () => resolve()),
    );
    allowedWs.close();
  });

  it('auto-quarantines device and evicts active socket on hwFingerprint mismatch when threshold is reached', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-PIN-Q': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-PIN-Q',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
          hwFingerprint: 'sha256-real-fp',
        },
      },
      new Set([`${TENANT_1}:${DEVICE_1}:101`]),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(),
        allowedIps: new Set(),
        quarantineOnFingerprintMismatch: true,
      },
      store: mem.store,
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;

    // Connect legitimate device first
    const legitWs = new WebSocket(wsUrl, {
      headers: {
        'x-device-sn': 'TM-PIN-Q',
        'x-device-fingerprint': 'sha256-real-fp',
      },
    });
    await new Promise<void>((resolve) => legitWs.once('open', () => resolve()));
    const legitClosed = new Promise<number>((resolve) =>
      legitWs.once('close', (code) => resolve(code)),
    );

    // Attacker attempts upgrade with mismatched hwFingerprint -> 403 + auto-quarantine + evicts active socket
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-PIN-Q',
        'x-device-fingerprint': 'sha256-tampered-fp',
      }),
    ).toBe(403);

    expect(await legitClosed).toBe(1008);
    expect(mem.quarantinedDevices).toHaveLength(1);
    expect(mem.quarantinedDevices[0].serialNumber).toBe('TM-PIN-Q');
    expect(
      mem.securityAudits.some(
        (a) => a.action === 'DEVICE_FINGERPRINT_MISMATCH',
      ),
    ).toBe(true);

    // Even with original fingerprint, quarantined device can no longer reconnect
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-PIN-Q',
        'x-device-fingerprint': 'sha256-real-fp',
      }),
    ).toBe(403);
  });

  it('falls back to DB hwFingerprint when DEVICE_ALLOWED_PINS env is blank and rejects missing/mismatched DB fingerprints', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-DB-PIN': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-DB-PIN',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
          hwFingerprint: 'db-pinned-sha256',
        },
        'TM-NO-FP': {
          tenantId: TENANT_1,
          deviceId: DEVICE_2,
          serialNumber: 'TM-NO-FP',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
          hwFingerprint: null,
        },
      },
      new Set(),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;

    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-DB-PIN',
        'x-device-fingerprint': 'wrong-fp',
      }),
    ).toBe(403);

    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-NO-FP',
        'x-device-fingerprint': 'any-fp',
      }),
    ).toBe(403);

    const ws = new WebSocket(wsUrl, {
      headers: {
        'x-device-sn': 'TM-DB-PIN',
        'x-device-fingerprint': 'db-pinned-sha256',
      },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.close();
  });

  it('blocks live mid-session quarantined devices from ingesting punches OR receiving employee template commands', async () => {
    const devices: Record<string, ResolvedDeviceContext> = {
      'TM-LIVE-Q': {
        tenantId: TENANT_1,
        deviceId: DEVICE_1,
        serialNumber: 'TM-LIVE-Q',
        fieldMapProfile: 'TIMMY_V1',
        deviceStatus: 'ACTIVE',
        isActive: true,
        hwFingerprint: 'fp-live',
      },
    };
    const pending: PendingDeviceCommand[] = [
      {
        commandId: CMD_1,
        tenantId: TENANT_1,
        deviceId: DEVICE_1,
        command: { cmd: 'setuserinfo', enrollId: 501, name: 'ShouldNotPush' },
      },
    ];
    const enqueued: AttendanceIngestEnqueuePayload[] = [];
    const mem = createInMemoryGatewayStore(
      devices,
      new Set([`${TENANT_1}:${DEVICE_1}:101`]),
      pending,
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-LIVE-Q:fp-live']),
        allowedIps: new Set(),
      },
      store: mem.store,
      enqueueAttendanceIngest: async (payload) => {
        enqueued.push(payload);
      },
    });

    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: {
        'x-device-sn': 'TM-LIVE-Q',
        'x-device-fingerprint': 'fp-live',
      },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    // Admin quarantines device in DB while WebSocket is ALREADY open!
    devices['TM-LIVE-Q'].deviceStatus = 'QUARANTINED';
    devices['TM-LIVE-Q'].isActive = false;

    const receivedFrames: string[] = [];
    ws.on('message', (data) => receivedFrames.push(data.toString('utf8')));

    // Attempting to dispatch template push to quarantined device MUST fail closed and close socket
    const closedPromise = new Promise<number>((resolve) =>
      ws.once('close', (code) => resolve(code)),
    );
    await expect(
      gateway.dispatchCommandToDevice('TM-LIVE-Q', CMD_1, {
        cmd: 'setuserinfo',
        enrollId: 501,
        name: 'BlockedTemplate',
      }),
    ).rejects.toThrow('quarantined');
    expect(await closedPromise).toBe(1008);
    expect(receivedFrames).toHaveLength(0);
    expect(
      mem.securityAudits.some((a) => a.action === 'DEVICE_SESSION_REVOKED'),
    ).toBe(true);

    // Re-activate temporarily to test mid-session quarantine blocking sendlog punches
    devices['TM-LIVE-Q'].deviceStatus = 'ACTIVE';
    devices['TM-LIVE-Q'].isActive = true;
    const ws2 = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: {
        'x-device-sn': 'TM-LIVE-Q',
        'x-device-fingerprint': 'fp-live',
      },
    });
    await new Promise<void>((resolve) => ws2.once('open', () => resolve()));

    devices['TM-LIVE-Q'].deviceStatus = 'QUARANTINED';
    const ws2Closed = new Promise<number>((resolve) =>
      ws2.once('close', (code) => resolve(code)),
    );
    ws2.send(
      JSON.stringify({
        cmd: 'sendlog',
        sn: 'TM-LIVE-Q',
        record: [
          { enrollid: 101, time: '2026-12-28T08:00:00Z', mode: 1, inout: 0 },
        ],
      }),
    );
    expect(await ws2Closed).toBe(1008);
    expect(mem.savedLogs).toHaveLength(0);
    expect(enqueued).toHaveLength(0);
  });

  it('TIMMY_V1: persists BiometricRawLog BEFORE sendlog ACK, enqueues duplicate raw logs when mapStatus === PENDING, and skips MAPPED duplicates', async () => {
    const enqueued: AttendanceIngestEnqueuePayload[] = [];
    let callCount = 0;
    const mem = createInMemoryGatewayStore(
      {
        'TM-V1': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-V1',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set([`${TENANT_1}:${DEVICE_1}:101`]),
      [],
      async (input) => {
        callCount += 1;
        if (callCount === 1) {
          return {
            rawLogId: 'raw-pending-dup',
            duplicate: true,
            mapStatus: 'PENDING',
          };
        }
        if (callCount === 2) {
          return {
            rawLogId: 'raw-mapped-dup',
            duplicate: true,
            mapStatus: 'MAPPED',
          };
        }
        return {
          rawLogId: `raw-${callCount}`,
          duplicate: false,
          mapStatus: input.mapStatus,
        };
      },
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-V1:fp-v1']),
        allowedIps: new Set(),
      },
      store: mem.store,
      enqueueAttendanceIngest: async (payload) => {
        enqueued.push(payload);
      },
    });

    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: { 'x-device-sn': 'TM-V1', 'x-device-fingerprint': 'fp-v1' },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const ackPromise = waitForJsonMessage(ws);
    ws.send(
      JSON.stringify({
        cmd: 'sendlog',
        sn: 'TM-V1',
        count: 3,
        logindex: 42,
        record: [
          { enrollid: 101, time: '2026-12-23T08:00:00Z', mode: 1, inout: 0 },
          { enrollid: 101, time: '2026-12-23T08:01:00Z', mode: 1, inout: 0 },
          { enrollid: 101, time: '2026-12-23T08:05:00Z', mode: 1, inout: 0 },
        ],
      }),
    );

    const logAck = await ackPromise;
    expect(logAck.ret).toBe('sendlog');
    expect(logAck.result).toBe(true);
    expect(enqueued.map((e) => e.rawLogId)).toEqual([
      'raw-pending-dup',
      'raw-3',
    ]);
    ws.close();
  });

  it('TIMMY_ALT & TM20: normalizes alternate field casing, TM20 capability metadata, and enforces TM20 face-push block & 8-digit cap', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-ALT': {
          tenantId: TENANT_2,
          deviceId: DEVICE_2,
          serialNumber: 'TM-ALT',
          fieldMapProfile: 'TIMMY_ALT',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
        'TM20-01': {
          tenantId: TENANT_3,
          deviceId: DEVICE_3,
          serialNumber: 'TM20-01',
          fieldMapProfile: 'TM20',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set([`${TENANT_2}:${DEVICE_2}:202`]),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-ALT:fp-alt', 'TM20-01:fp-tm20']),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const wsAlt = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: { 'x-device-sn': 'TM-ALT', 'x-device-fingerprint': 'fp-alt' },
    });
    await new Promise<void>((resolve) => wsAlt.once('open', () => resolve()));

    const ackAltPromise = waitForJsonMessage(wsAlt);
    wsAlt.send(
      JSON.stringify({
        Cmd: 'send_log',
        SN: 'TM-ALT',
        records: [
          {
            enroll_id: 202,
            timestamp: '2026-12-23T09:15:00Z',
            verify_mode: 8,
            in_out: 1,
          },
        ],
      }),
    );
    const ackAlt = await ackAltPromise;
    expect(ackAlt.ret).toBe('sendlog');
    expect(mem.savedLogs[0].enrollId).toBe(202);
    wsAlt.close();

    const wsTm20 = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: { 'x-device-sn': 'TM20-01', 'x-device-fingerprint': 'fp-tm20' },
    });
    await new Promise<void>((resolve) => wsTm20.once('open', () => resolve()));
    const ackTm20Promise = waitForJsonMessage(wsTm20);
    wsTm20.send(JSON.stringify({ cmd: 'reg', sn: 'TM20-01' }));
    const ackTm20 = await ackTm20Promise;
    expect(ackTm20.protocol).toBe('TM20');
    expect(ackTm20.maxEnrollDigits).toBe(8);

    // TM20 must reject face template push (backupNum=50) and 9-digit enrollIds
    await expect(
      gateway.dispatchCommandToDevice('TM20-01', CMD_1, {
        cmd: 'setuserinfo',
        enrollId: 12345678,
        name: 'FaceBlocked',
        backupNum: 50,
        record: 'base64-face-data',
      }),
    ).rejects.toThrow('does not support face template push');

    await expect(
      gateway.dispatchCommandToDevice('TM20-01', CMD_1, {
        cmd: 'deleteuser',
        enrollId: 123456789, // 9 digits exceeds TM20 maxEnrollDigits=8
      }),
    ).rejects.toThrow('Invalid enrollId');

    // Non-face setuserinfo on TM20 succeeds with default backupnum=0
    const tm20PushPromise = waitForJsonMessage(wsTm20);
    await gateway.dispatchCommandToDevice('TM20-01', CMD_1, {
      cmd: 'setuserinfo',
      enrollId: 12345678,
      name: 'ValidTm20User',
    });
    const tm20Push = await tm20PushPromise;
    expect(tm20Push).toEqual({
      cmd: 'setuserinfo',
      enrollid: 12345678,
      name: 'ValidTm20User',
      backupnum: 0,
      admin: 0,
    });
    wsTm20.close();
  });

  it('rejects prototype-pollution JSON frames and deep nesting BEFORE routing to protocol adapters', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-PROTO': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-PROTO',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set([`${TENANT_1}:${DEVICE_1}:101`]),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-PROTO:fp-proto']),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;
    const headers = {
      'x-device-sn': 'TM-PROTO',
      'x-device-fingerprint': 'fp-proto',
    };

    // 1. Top-level __proto__ frame -> immediate 1008 close + WORM audit + 0 saved logs
    const ws1 = new WebSocket(wsUrl, { headers });
    await new Promise<void>((resolve) => ws1.once('open', () => resolve()));
    const close1 = new Promise<{ code: number; reason: string }>((resolve) =>
      ws1.once('close', (code, reason) =>
        resolve({ code, reason: reason.toString('utf8') }),
      ),
    );
    ws1.send(
      '{"cmd":"sendlog","sn":"TM-PROTO","__proto__":{"polluted":true},"record":[{"enrollid":101,"time":"2026-12-28T08:00:00Z"}]}',
    );
    expect(await close1).toEqual({
      code: 1008,
      reason: 'prototype_pollution_rejected',
    });
    expect(mem.savedLogs).toHaveLength(0);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(mem.securityAudits[0]?.action).toBe(
      'DEVICE_PROTOTYPE_POLLUTION_REJECTED',
    );

    // 2. Nested constructor.prototype inside sendlog record -> immediate 1008 close
    const ws2 = new WebSocket(wsUrl, { headers });
    await new Promise<void>((resolve) => ws2.once('open', () => resolve()));
    const close2 = new Promise<number>((resolve) =>
      ws2.once('close', (code) => resolve(code)),
    );
    ws2.send(
      '{"cmd":"sendlog","sn":"TM-PROTO","record":[{"enrollid":101,"time":"2026-12-28T08:00:00Z","constructor":{"prototype":{"evil":1}}}]}',
    );
    expect(await close2).toBe(1008);
    expect(mem.savedLogs).toHaveLength(0);

    // 3. Excessive JSON nesting depth (>32) -> immediate 1008 close
    const ws3 = new WebSocket(wsUrl, { headers });
    await new Promise<void>((resolve) => ws3.once('open', () => resolve()));
    const close3 = new Promise<number>((resolve) =>
      ws3.once('close', (code) => resolve(code)),
    );
    let deep: Record<string, unknown> = { leaf: 1 };
    for (let i = 0; i < 40; i += 1) {
      deep = { nested: deep };
    }
    ws3.send(JSON.stringify({ cmd: 'reg', sn: 'TM-PROTO', devinfo: deep }));
    expect(await close3).toBe(1008);

    // 4. Direct protocol adapters also fail closed on prototype pollution
    const pollutedObj = JSON.parse('{"cmd":"reg","__proto__":{"x":1}}') as Record<
      string,
      unknown
    >;
    expect(() => new TimmyV1Adapter().parseInbound(pollutedObj)).toThrow();
    expect(() => new TimmyAltAdapter().parseInbound(pollutedObj)).toThrow();
    expect(() => new Tm20Adapter().parseInbound(pollutedObj)).toThrow();
  });

  it('enforces WebSocket maxPayload cap (256 KiB default), sendlog rawRecordCount cap, malformed JSON cap, and per-conn/per-IP message rate limits', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-LIMIT-1': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-LIMIT-1',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
        'TM-LIMIT-2': {
          tenantId: TENANT_1,
          deviceId: DEVICE_2,
          serialNumber: 'TM-LIMIT-2',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set([`${TENANT_1}:${DEVICE_1}:101`]),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-LIMIT-1:fp-1', 'TM-LIMIT-2:fp-2']),
        allowedIps: new Set(),
        maxMessagesPerConnWindow: 5,
        maxMessagesPerIpWindow: 6,
      },
      store: mem.store,
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;

    // 1. Oversized payload (> 256 KiB default maxPayload) -> closed with 1009
    const wsBig = new WebSocket(wsUrl, {
      headers: {
        'x-device-sn': 'TM-LIMIT-1',
        'x-device-fingerprint': 'fp-1',
      },
    });
    await new Promise<void>((resolve) => wsBig.once('open', () => resolve()));
    const bigCloseCode = await new Promise<number>((resolve) => {
      wsBig.once('close', (code) => resolve(code));
      const oversized = JSON.stringify({
        cmd: 'reg',
        sn: 'TM-LIMIT-1',
        pad: 'A'.repeat(DEFAULT_MAX_WS_PAYLOAD_BYTES + 4096),
      });
      wsBig.send(oversized);
    });
    expect(bigCloseCode).toBe(1009);

    // 2. sendlog with >200 raw records (even invalid enrollIds) -> closed with 1009 (no bypass via filter!)
    const wsBatch = new WebSocket(wsUrl, {
      headers: {
        'x-device-sn': 'TM-LIMIT-1',
        'x-device-fingerprint': 'fp-1',
      },
    });
    await new Promise<void>((resolve) => wsBatch.once('open', () => resolve()));
    const batchCloseCode = await new Promise<number>((resolve) => {
      wsBatch.once('close', (code) => resolve(code));
      const invalidRecords = Array.from({ length: 205 }, () => ({
        enrollid: -1,
        time: '2026-12-28T08:00:00Z',
      }));
      wsBatch.send(
        JSON.stringify({
          cmd: 'sendlog',
          sn: 'TM-LIMIT-1',
          record: invalidRecords,
        }),
      );
    });
    expect(batchCloseCode).toBe(1009);

    // 3. Per-IP message rate limit triggered across two different devices sharing 127.0.0.1
    const wsA = new WebSocket(wsUrl, {
      headers: {
        'x-device-sn': 'TM-LIMIT-1',
        'x-device-fingerprint': 'fp-1',
      },
    });
    const wsB = new WebSocket(wsUrl, {
      headers: {
        'x-device-sn': 'TM-LIMIT-2',
        'x-device-fingerprint': 'fp-2',
      },
    });
    await Promise.all([
      new Promise<void>((resolve) => wsA.once('open', () => resolve())),
      new Promise<void>((resolve) => wsB.once('open', () => resolve())),
    ]);
    // 1 message was already counted by wsBatch above; send 4 on wsA and 3 on wsB -> exceeds per-IP limit (6)
    const wsBClosed = new Promise<number>((resolve) =>
      wsB.once('close', (code) => resolve(code)),
    );
    for (let i = 0; i < 4; i += 1) {
      wsA.send(JSON.stringify({ cmd: 'unknown_ping' }));
    }
    for (let i = 0; i < 3; i += 1) {
      wsB.send(JSON.stringify({ cmd: 'unknown_ping' }));
    }
    expect(await wsBClosed).toBe(1008);
    expect(
      mem.securityAudits.some(
        (a) => a.action === 'DEVICE_MESSAGE_RATE_LIMIT_EXCEEDED',
      ),
    ).toBe(true);
    wsA.close();
  });

  it('requeues stale IN_FLIGHT (> 60s) commands, enforces strict command allowlist & UUID isolation in PrismaDeviceGatewayStore, and blocks factory-wipe commands', async () => {
    const updateManyCalls: Array<Record<string, unknown>> = [];
    const mockPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) =>
          fn({
            biometricDevice: {
              findFirst: vi.fn(async () => ({ deviceId: DEVICE_1 })),
            },
            deviceCommandQueue: {
              updateMany: vi.fn(async (args: Record<string, unknown>) => {
                updateManyCalls.push(args);
                return { count: 1 };
              }),
              findMany: vi.fn(async () => [
                {
                  commandId: CMD_1,
                  tenantId: TENANT_1,
                  deviceId: DEVICE_1,
                  cmd: 'GET_NEW_LOG',
                  payloadRefJson: null,
                },
                {
                  commandId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
                  tenantId: TENANT_1,
                  deviceId: DEVICE_1,
                  cmd: 'factoryreset', // non-allowlisted / destructive DB row -> auto-FAILED!
                  payloadRefJson: null,
                },
              ]),
            },
          }),
      ),
    };
    const prismaStore = new PrismaDeviceGatewayStore(mockPrisma as never);

    // Non-UUID tenantId / deviceId MUST be rejected BEFORE calling Prisma!
    await expect(
      prismaStore.fetchPendingCommands('not-a-uuid', DEVICE_1),
    ).rejects.toThrow('Invalid tenantId');
    await expect(
      prismaStore.fetchPendingCommands(TENANT_1, 'not-a-uuid'),
    ).rejects.toThrow('Invalid deviceId');
    await expect(
      prismaStore.hasActiveEnrollment('bad-tenant', DEVICE_1, 101),
    ).rejects.toThrow('Invalid tenantId');
    await expect(
      prismaStore.recordCommandAck({
        tenantId: TENANT_1,
        commandId: 'bad-cmd',
        success: true,
        ackedAt: new Date(),
      }),
    ).rejects.toThrow('Invalid commandId');
    expect(mockPrisma.runInTenantTransaction).not.toHaveBeenCalled();

    // Valid UUIDs -> runs inside runInTenantTransaction with explicit tenantId
    const fetched = await prismaStore.fetchPendingCommands(TENANT_1, DEVICE_1);
    expect(mockPrisma.runInTenantTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      TENANT_1,
    );
    expect(fetched).toHaveLength(1);
    expect(fetched[0].command).toEqual({ cmd: 'getnewlog', stn: true });
    // 1) expire exhausted IN_FLIGHT, 2) requeue stale IN_FLIGHT -> PENDING, 3) fail blocked DB cmd, 4) claim valid PENDING -> IN_FLIGHT
    expect(updateManyCalls).toHaveLength(4);
    expect(updateManyCalls[1]).toMatchObject({
      where: expect.objectContaining({
        tenantId: TENANT_1,
        deviceId: DEVICE_1,
        status: 'IN_FLIGHT',
      }),
      data: { status: 'PENDING' },
    });
    expect(updateManyCalls[2]).toMatchObject({
      data: expect.objectContaining({ status: 'FAILED' }),
    });
    expect(updateManyCalls[3]).toMatchObject({
      data: expect.objectContaining({
        status: 'IN_FLIGHT',
        nextRetryAt: expect.any(Date),
      }),
    });

    // Quarantined device in DB -> fetchPendingCommands returns [] and claims ZERO commands
    const quarantinedPrisma = {
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) =>
          fn({
            biometricDevice: {
              findFirst: vi.fn(async () => null),
            },
            deviceCommandQueue: {
              findMany: vi.fn(),
              updateMany: vi.fn(),
            },
          }),
      ),
    };
    const qStore = new PrismaDeviceGatewayStore(quarantinedPrisma as never);
    expect(await qStore.fetchPendingCommands(TENANT_1, DEVICE_1)).toEqual([]);

    // End-to-end gateway command dispatch + factory-wipe & non-allowlisted command blocking
    const pending: PendingDeviceCommand[] = [
      {
        commandId: 'cmd-wipe',
        tenantId: TENANT_1,
        deviceId: DEVICE_1,
        command: { cmd: 'cleanlog' },
      },
      {
        commandId: 'cmd-non-allowlisted',
        tenantId: TENANT_1,
        deviceId: DEVICE_1,
        command: { cmd: 'opendoor' },
      },
      {
        commandId: 'cmd-set',
        tenantId: TENANT_1,
        deviceId: DEVICE_1,
        command: { cmd: 'setuserinfo', enrollId: 303, name: 'Sokha' },
      },
    ];

    const mem = createInMemoryGatewayStore(
      {
        'TM-CMD': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-CMD',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set(),
      pending,
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-CMD:fp-cmd']),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: { 'x-device-sn': 'TM-CMD', 'x-device-fingerprint': 'fp-cmd' },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const received: Array<Record<string, unknown>> = [];
    ws.on('message', (data) => {
      received.push(
        JSON.parse(data.toString('utf8')) as Record<string, unknown>,
      );
    });

    ws.send(JSON.stringify({ cmd: 'reg', sn: 'TM-CMD' }));
    await new Promise((r) => setTimeout(r, 80));

    expect(mem.store.requeueStaleInFlightCommands).toHaveBeenCalled();
    expect(received.some((m) => m.cmd === 'cleanlog')).toBe(false);
    expect(received.some((m) => m.cmd === 'opendoor')).toBe(false);
    expect(
      received.some((m) => m.cmd === 'setuserinfo' && m.enrollid === 303),
    ).toBe(true);
    expect(
      mem.ackedCommands.find((a) => a.commandId === 'cmd-wipe')?.success,
    ).toBe(false);
    expect(
      mem.ackedCommands.find((a) => a.commandId === 'cmd-non-allowlisted')
        ?.success,
    ).toBe(false);

    ws.send(
      JSON.stringify({
        ret: 'setuserinfo',
        sn: 'TM-CMD',
        enrollid: 303,
        result: true,
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(
      mem.ackedCommands.find((a) => a.commandId === 'cmd-set')?.success,
    ).toBe(true);

    await expect(
      gateway.dispatchCommandToDevice('TM-CMD', 'cmd-init', { cmd: 'initsys' }),
    ).rejects.toThrow('permanently blocked');
    await expect(
      gateway.dispatchCommandToDevice('TM-CMD', 'cmd-shell', {
        cmd: 'custom_exec',
      }),
    ).rejects.toThrow('not in the gateway command allowlist');
    ws.close();
  });

  it('normalizes IPv4/IPv6-mapped (dotted & hex) addresses, enforces DEVICE_ALLOWED_IPS blocking, and blocks spoofed X-Forwarded-For', async () => {
    expect(normalizeIp('::ffff:127.0.0.1')).toBe('127.0.0.1');
    expect(normalizeIp('::ffff:7f00:1')).toBe('127.0.0.1');
    expect(normalizeIp('0:0:0:0:0:ffff:203.0.113.5')).toBe('203.0.113.5');
    expect(normalizeIp('::ffff:cb00:7105')).toBe('203.0.113.5');
    expect(normalizeIp('[2001:db8::1]%eth0')).toBe('2001:db8::1');

    expect(ipMatchesCidr('2001:db8:abcd::1', '2001:db8:abcd::/48')).toBe(true);
    expect(ipMatchesCidr('2001:db8:abce::1', '2001:db8:abcd::/48')).toBe(false);
    expect(ipMatchesCidr('2001:db8::1', '2001:0db8:0:0:0:0:0:1')).toBe(true);
    expect(ipMatchesCidr('2001:db8::1', '2001:db8::1/128')).toBe(true);
    expect(ipMatchesCidr('::ffff:203.0.113.5', '203.0.113.0/24')).toBe(true);
    expect(ipMatchesCidr('::ffff:cb00:7105', '203.0.113.0/24')).toBe(true);
    expect(ipMatchesCidr('203.0.113.5', '::ffff:203.0.113.0/120')).toBe(true);

    const cfgWithAllowlist = {
      bindHost: '127.0.0.1',
      port: 0,
      pinnedDevices: new Set<string>(),
      allowedIps: new Set(['203.0.113.0/24', '2001:db8:abcd::/48']),
    };
    expect(isAllowedClientIp(cfgWithAllowlist, '::ffff:203.0.113.42')).toBe(
      true,
    );
    expect(isAllowedClientIp(cfgWithAllowlist, '::ffff:cb00:712a')).toBe(true);
    expect(isAllowedClientIp(cfgWithAllowlist, '198.51.100.10')).toBe(false);
    expect(isAllowedClientIp(cfgWithAllowlist, undefined)).toBe(false);

    const makeReq = (
      remoteAddress: string,
      xff?: string | string[],
    ): IncomingMessage =>
      ({
        socket: { remoteAddress },
        headers: xff ? { 'x-forwarded-for': xff } : {},
      }) as unknown as IncomingMessage;

    // Untrusted peer on raw TCP :7788 -> ignores spoofed X-Forwarded-For
    expect(
      extractClientIp(makeReq('198.51.100.77', '203.0.113.1'), {
        trustedProxyCidrs: new Set(['100.64.0.0/10']),
      }),
    ).toBe('198.51.100.77');

    // Explicit trustProxy: false -> ignores X-Forwarded-For even from private proxy IP
    expect(
      extractClientIp(makeReq('100.64.0.5', '203.0.113.42'), {
        trustProxy: false,
        trustedProxyCidrs: new Set(['100.64.0.0/10']),
      }),
    ).toBe('100.64.0.5');

    // Trusted Railway L7 TLS proxy (100.64.0.5) -> picks right-most non-proxy IP, defeating attacker-prepended spoof
    expect(
      extractClientIp(
        makeReq('100.64.0.5', '198.51.100.99, 203.0.113.42, 100.64.0.2'),
        {
          trustedProxyCidrs: new Set(['100.64.0.0/10', 'fd00::/8']),
        },
      ),
    ).toBe('203.0.113.42');

    // Malformed hop in XFF behind trusted proxy -> fails closed to socketIp (never walks past garbage to spoofed left hop)
    expect(
      extractClientIp(
        makeReq('100.64.0.5', '203.0.113.42, not-an-ip, 100.64.0.2'),
        {
          trustedProxyCidrs: new Set(['100.64.0.0/10']),
        },
      ),
    ).toBe('100.64.0.5');

    // Trusted IPv6 L7 proxy -> extracts real IPv6 client IP
    expect(
      extractClientIp(makeReq('fd12::10', '2001:db8:abcd::55, fd12::2'), {
        trustedProxyCidrs: new Set(['fd00::/8']),
      }),
    ).toBe('2001:db8:abcd::55');

    // All hops are trusted proxies -> returns socketIp instead of trusting left-most hop
    expect(
      extractClientIp(makeReq('100.64.0.5', '10.0.0.1, 100.64.0.2'), {
        trustedProxyCidrs: new Set(['100.64.0.0/10', '10.0.0.0/8']),
      }),
    ).toBe('100.64.0.5');

    // Live WebSocket upgrade blocked when client 127.0.0.1 is NOT in DEVICE_ALLOWED_IPS
    const mem = createInMemoryGatewayStore(
      {
        'TM-IP-BLOCK': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-IP-BLOCK',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set(),
    );
    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-IP-BLOCK:fp-ip']),
        allowedIps: new Set(['203.0.113.0/24']),
        trustProxy: false,
      },
      store: mem.store,
    });
    expect(
      await expectUpgradeRejected(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
        'x-forwarded-for': '203.0.113.10', // spoofed allowed IP must NOT bypass
        'x-device-sn': 'TM-IP-BLOCK',
        'x-device-fingerprint': 'fp-ip',
      }),
    ).toBe(403);
  });

  it('rejects quarantined, pending, decommissioned, inactive, null-status, undefined-status, and unregistered devices fail-closed', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-QUAR': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-QUAR',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'QUARANTINED',
        },
        'TM-PEND': {
          tenantId: TENANT_1,
          deviceId: DEVICE_2,
          serialNumber: 'TM-PEND',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'PENDING_APPROVAL',
        },
        'TM-NULL': {
          tenantId: TENANT_1,
          deviceId: DEVICE_3,
          serialNumber: 'TM-NULL',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: null,
        },
        'TM-UNDEF': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-UNDEF',
          fieldMapProfile: 'TIMMY_V1',
          // deviceStatus omitted -> MUST fail closed!
        },
        'TM-INACT': {
          tenantId: TENANT_1,
          deviceId: DEVICE_2,
          serialNumber: 'TM-INACT',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: false,
        },
      },
      new Set(),
      [
        {
          commandId: CMD_1,
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          command: { cmd: 'setuserinfo', enrollId: 1, name: 'Blocked' },
        },
      ],
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set([
          'TM-QUAR:fp-q',
          'TM-PEND:fp-p',
          'TM-NULL:fp-n',
          'TM-UNDEF:fp-u',
          'TM-INACT:fp-i',
          'TM-UNREG:fp-r',
        ]),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;
    for (const [sn, fp] of [
      ['TM-QUAR', 'fp-q'],
      ['TM-PEND', 'fp-p'],
      ['TM-NULL', 'fp-n'],
      ['TM-UNDEF', 'fp-u'],
      ['TM-INACT', 'fp-i'],
      ['TM-UNREG', 'fp-r'],
    ]) {
      expect(
        await expectUpgradeRejected(wsUrl, {
          'x-device-sn': sn,
          'x-device-fingerprint': fp,
        }),
      ).toBe(403);
    }
    expect(gateway.getConnectedDeviceCount()).toBe(0);
    expect(mem.savedLogs).toHaveLength(0);
    expect(
      mem.securityAudits.filter(
        (a) => a.action === 'DEVICE_UPGRADE_REJECTED_NOT_ACTIVE',
      ).length,
    ).toBe(5);
  });

  it('rejects binary frames, spoofed frame serial numbers, and invalid/future timestamps without fabricating punches', async () => {
    const enqueued: AttendanceIngestEnqueuePayload[] = [];
    const mem = createInMemoryGatewayStore(
      {
        'TM-SAFE': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-SAFE',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set([`${TENANT_1}:${DEVICE_1}:101`]),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-SAFE:fp-s']),
        allowedIps: new Set(),
      },
      store: mem.store,
      enqueueAttendanceIngest: async (payload) => {
        enqueued.push(payload);
      },
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;
    const headers = {
      'x-device-sn': 'TM-SAFE',
      'x-device-fingerprint': 'fp-s',
    };

    // 1. Invalid/impossible/future/ancient timestamps are skipped, only valid record persisted
    const ws1 = new WebSocket(wsUrl, { headers });
    await new Promise<void>((resolve) => ws1.once('open', () => resolve()));
    const ackPromise = waitForJsonMessage(ws1);
    ws1.send(
      JSON.stringify({
        cmd: 'sendlog',
        sn: 'TM-SAFE',
        record: [
          { enrollid: 101, time: 'not-a-date', mode: 1, inout: 0 },
          { enrollid: 101, time: '2026-02-31T08:00:00Z', mode: 1, inout: 0 },
          { enrollid: 101, time: '2099-01-01T00:00:00Z', mode: 1, inout: 0 },
          { enrollid: 101, time: '2019-12-31T23:59:59Z', mode: 1, inout: 0 },
          { enrollid: 101, time: '2026-12-23T08:00:00Z', mode: 1, inout: 0 },
        ],
      }),
    );
    const ack = await ackPromise;
    expect(ack.ret).toBe('sendlog');
    expect(ack.count).toBe(1);
    expect(mem.savedLogs).toHaveLength(1);
    expect(mem.savedLogs[0].deviceTime.toISOString()).toBe(
      '2026-12-23T08:00:00.000Z',
    );
    expect(enqueued).toHaveLength(1);

    // 2. Spoofed serial number inside frame closes socket with 1008 + WORM audit
    const spoofCloseCode = await new Promise<number>((resolve) => {
      ws1.once('close', (code) => resolve(code));
      ws1.send(JSON.stringify({ cmd: 'reg', sn: 'TM-OTHER\r\nFAKE_LOG' }));
    });
    expect(spoofCloseCode).toBe(1008);
    expect(
      mem.securityAudits.some((a) => a.action === 'DEVICE_FRAME_SN_MISMATCH'),
    ).toBe(true);

    // 3. Binary frame rejected with close code 1003
    const ws2 = new WebSocket(wsUrl, { headers });
    await new Promise<void>((resolve) => ws2.once('open', () => resolve()));
    const binaryCloseCode = await new Promise<number>((resolve) => {
      ws2.once('close', (code) => resolve(code));
      ws2.send(Buffer.from([0xde, 0xad, 0xbe, 0xef]), { binary: true });
    });
    expect(binaryCloseCode).toBe(1003);
  });

  it('hardens all 3 protocol adapters, Prisma store WORM audit/quarantine/P2002 race, pinning helper, and env config parsing', async () => {
    const fixedNow = new Date('2026-12-28T09:00:00Z');
    expect(
      parseSafeDeviceTimestamp('2026-02-31T08:00:00Z', fixedNow),
    ).toBeNull();
    expect(
      parseSafeDeviceTimestamp('2099-01-01T00:00:00Z', fixedNow),
    ).toBeNull();
    expect(
      parseSafeDeviceTimestamp('2019-12-31T23:59:59Z', fixedNow),
    ).toBeNull();
    expect(
      parseSafeDeviceTimestamp('2026-12-28 08:30:00', fixedNow)?.toISOString(),
    ).toBe('2026-12-28T08:30:00.000Z');

    expect(parseBooleanResult('false')).toBe(false);
    expect(parseBooleanResult('true')).toBe(true);
    expect(parseBooleanResult(0)).toBe(false);
    expect(parseBooleanResult(1)).toBe(true);
    expect(parseIntOrUndefined('12abc')).toBeUndefined();
    expect(parseIntOrUndefined(1.5)).toBeUndefined();
    expect(parseIntOrUndefined('42')).toBe(42);

    // Command allowlist & blocklist verification
    expect(assertOutboundCommandAllowed('SET_USER_INFO')).toBe('setuserinfo');
    expect(assertOutboundCommandAllowed('GET_NEW_LOG')).toBe('getnewlog');
    expect(() => assertOutboundCommandAllowed('cleanlog')).toThrow(
      'permanently blocked',
    );
    expect(() => assertOutboundCommandAllowed('factory_reset')).toThrow(
      'permanently blocked',
    );
    expect(() => assertOutboundCommandAllowed('opendoor')).toThrow(
      'not in the gateway command allowlist',
    );

    // Pinning constant-time helper (different lengths + multiple pins)
    const pinCfg = {
      bindHost: '127.0.0.1',
      port: 0,
      pinnedDevices: new Set(['TM-A:short', 'TM-B:much-longer-sha256-pin']),
      allowedIps: new Set<string>(),
    };
    expect(isPinnedDevice(pinCfg, 'TM-A', 'short')).toBe(true);
    expect(isPinnedDevice(pinCfg, 'TM-B', 'much-longer-sha256-pin')).toBe(true);
    expect(isPinnedDevice(pinCfg, 'TM-A', 'short-plus-extra')).toBe(false);

    // All 3 adapters: TimmyV1, TimmyAlt, Tm20
    const v1 = new TimmyV1Adapter();
    const alt = new TimmyAltAdapter();
    const tm20 = new Tm20Adapter();

    const v1Reg = v1.parseInbound({
      cmd: 'reg',
      sn: 'TM-1',
      devinfo: { modelname: 'AI06F\r\nINJECT', firmware: 'v2.1' },
    });
    expect(v1Reg.kind).toBe('reg');
    if (v1Reg.kind === 'reg') {
      expect(v1Reg.modelName).toBe('AI06FINJECT');
    }

    const altAck = alt.parseInbound({
      Ret: 'set_user_info',
      SN: 'TM-ALT-1',
      Result: 'ok',
      enroll_id: '77',
    });
    expect(altAck).toMatchObject({
      kind: 'command_ack',
      cmd: 'setuserinfo',
      result: true,
      enrollId: 77,
    });
    expect(
      alt.encodeOutboundCommand({
        cmd: 'settime',
        cloudTime: '2026-12-28 09:00:00',
      }),
    ).toEqual({
      cmd: 'settime',
      cloudtime: '2026-12-28 09:00:00',
    });

    const parsedTm20 = tm20.parseInbound({
      cmd: 'sendlog',
      sn: 'TM20-01',
      record: [
        { enrollid: 123456789, time: '2026-12-28 08:00:00' }, // 9 digits exceeds TM20 cap (8)
        { enrollid: 12345678, time: '2026-12-28 08:00:00' },
      ],
    });
    expect(parsedTm20.kind).toBe('sendlog');
    if (parsedTm20.kind === 'sendlog') {
      expect(parsedTm20.rawRecordCount).toBe(2);
      expect(parsedTm20.records.map((r) => r.enrollId)).toEqual([12345678]);
    }

    // PrismaDeviceGatewayStore: saveRawLog active check + P2002 race + quarantine/WORM audit
    const findFirstRawLog = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ rawLogId: 'raw-race', mapStatus: 'MAPPED' });
    const createRawLog = vi.fn().mockRejectedValueOnce({ code: 'P2002' });
    const deviceUpdateMany = vi.fn(async () => ({ count: 1 }));
    const wormCreate = vi.fn(async () => ({ auditId: 'audit-1' }));
    const prismaStore = new PrismaDeviceGatewayStore({
      $queryRaw: vi.fn(async () => [
        {
          tenant_id: 'not-a-uuid',
          device_id: DEVICE_1,
          device_status: 'ACTIVE',
          field_map_profile: 'TIMMY_V1',
          hw_fingerprint: 'fp',
          allowed_cidrs: [],
          is_active: true,
        },
      ]),
      runInTenantTransaction: vi.fn(
        async <T>(fn: (tx: unknown) => Promise<T>) =>
          fn({
            biometricDevice: {
              findFirst: vi.fn(async () => ({ deviceId: DEVICE_1 })),
              updateMany: deviceUpdateMany,
            },
            biometricRawLog: {
              findFirst: findFirstRawLog,
              create: createRawLog,
            },
            tenantMembership: {
              findFirst: vi.fn(async () => ({ userId: USER_1 })),
            },
            wormAuditLog: {
              create: wormCreate,
            },
          }),
      ),
    } as never);

    // Malformed serial or non-UUID resolved row returns null
    expect(
      await prismaStore.resolveBiometricDeviceTenant('../bad'),
    ).toBeNull();
    expect(await prismaStore.resolveBiometricDeviceTenant('TM-001')).toBeNull();

    // P2002 race handled safely & non-integer logIndex does not throw BigInt RangeError
    const raceResult = await prismaStore.saveRawLog({
      tenantId: TENANT_1,
      deviceId: DEVICE_1,
      deviceSn: 'TM-001',
      enrollId: 101,
      deviceTime: fixedNow,
      logIndex: 1.5,
      dedupKey: 'dup-key',
      rawPayload: {},
      mapStatus: 'PENDING',
    });
    expect(raceResult).toEqual({
      rawLogId: 'raw-race',
      duplicate: true,
      mapStatus: 'MAPPED',
    });

    // quarantineDevice updates device to QUARANTINED + isActive:false and appends WORM audit
    await prismaStore.quarantineDevice({
      tenantId: TENANT_1,
      deviceId: DEVICE_1,
      serialNumber: 'TM-001',
      reason: 'fingerprint_mismatch',
      remoteIp: '203.0.113.5',
    });
    expect(deviceUpdateMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT_1, deviceId: DEVICE_1 },
      data: { deviceStatus: 'QUARANTINED', isActive: false },
    });
    expect(wormCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_1,
          actorUserId: USER_1,
          actorKind: 'SYSTEM',
          action: 'BIOMETRIC_DEVICE_QUARANTINED_BY_GATEWAY',
          entityType: 'device_gateway',
          entityId: DEVICE_1,
        }),
      }),
    );

    // Env config parsing: blank PORT falls through to DEVICE_GATEWAY_PORT, DEVICE_TRUST_PROXY=false wins over RAILWAY_ENVIRONMENT
    const prevEnv = {
      PORT: process.env.PORT,
      DEVICE_GATEWAY_PORT: process.env.DEVICE_GATEWAY_PORT,
      DEVICE_TRUST_PROXY: process.env.DEVICE_TRUST_PROXY,
      RAILWAY_ENVIRONMENT: process.env.RAILWAY_ENVIRONMENT,
    };
    try {
      process.env.PORT = 'not-a-number';
      delete process.env.DEVICE_GATEWAY_PORT;
      expect(loadGatewayConfig().port).toBe(7788);

      process.env.PORT = '';
      process.env.DEVICE_GATEWAY_PORT = '7799';
      expect(loadGatewayConfig().port).toBe(7799);

      process.env.RAILWAY_ENVIRONMENT = 'production';
      process.env.DEVICE_TRUST_PROXY = 'false';
      const cfgNoProxy = loadGatewayConfig();
      expect(cfgNoProxy.trustProxy).toBe(false);
      expect(cfgNoProxy.trustedProxyCidrs?.size).toBe(0);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('performs idempotent, timeout-bounded graceful SIGTERM/SIGINT WebSocket & TCP drain', async () => {
    const order: string[] = [];
    const handleClose = vi.fn(async () => {
      order.push('handle.close');
    });
    const queueClose = vi.fn(async () => {
      order.push('queue.close');
    });
    const appClose = vi.fn(async () => {
      order.push('app.close');
    });

    const shutdown = createGracefulGatewayShutdown({
      handle: { close: handleClose },
      ingestQueue: { close: queueClose },
      app: { close: appClose },
      drainTimeoutMs: 1000,
    });

    // Duplicate signals coalesce into a single graceful shutdown
    const [code1, code2] = await Promise.all([
      shutdown('SIGTERM'),
      shutdown('SIGINT'),
    ]);
    expect(code1).toBe(0);
    expect(code2).toBe(0);
    expect(order).toEqual(['handle.close', 'queue.close', 'app.close']);
    expect(handleClose).toHaveBeenCalledTimes(1);

    // Downstream cleanup still runs even if handle.close() throws, returning exit code 1
    const qClose2 = vi.fn(async () => undefined);
    const aClose2 = vi.fn(async () => undefined);
    const failShutdown = createGracefulGatewayShutdown({
      handle: {
        close: vi.fn(async () => {
          throw new Error('socket drain error');
        }),
      },
      ingestQueue: { close: qClose2 },
      app: { close: aClose2 },
      drainTimeoutMs: 1000,
    });
    expect(await failShutdown('SIGTERM')).toBe(1);
    expect(qClose2).toHaveBeenCalledTimes(1);
    expect(aClose2).toHaveBeenCalledTimes(1);

    // Real gateway server graceful close sends WS 1001 and is idempotent
    const mem = createInMemoryGatewayStore(
      {
        'TM-DRAIN': {
          tenantId: TENANT_1,
          deviceId: DEVICE_1,
          serialNumber: 'TM-DRAIN',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
      },
      new Set(),
    );
    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-DRAIN:fp-d']),
        allowedIps: new Set(),
        shutdownDrainTimeoutMs: 500,
      },
      store: mem.store,
    });
    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: { 'x-device-sn': 'TM-DRAIN', 'x-device-fingerprint': 'fp-d' },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    const closeInfo = new Promise<{ code: number; reason: string }>((resolve) =>
      ws.once('close', (code, reason) =>
        resolve({ code, reason: reason.toString('utf8') }),
      ),
    );
    await Promise.all([gateway.close(), gateway.close()]);
    gateway = null;
    expect(await closeInfo).toEqual({
      code: 1001,
      reason: 'server_shutting_down',
    });
  });
});
