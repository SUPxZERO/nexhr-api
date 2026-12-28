import type { IncomingMessage } from 'node:http';
import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeviceGatewayServer,
  extractClientIp,
  ipMatchesCidr,
  loadGatewayConfig,
  type DeviceGatewayHandle,
} from './device-gateway.server';
import {
  parseBooleanResult,
  parseIntOrUndefined,
  parseSafeDeviceTimestamp,
  Tm20Adapter,
} from './protocol';
import { PrismaDeviceGatewayStore } from './device-gateway.store';
import * as tcpRelayEntry from '../tcp-relay.main';
import type {
  AttendanceIngestEnqueuePayload,
  IDeviceGatewayStore,
  PendingDeviceCommand,
  ResolvedDeviceContext,
  SaveRawLogInput,
  SavedRawLogResult,
} from './device-gateway.types';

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
  };

  return { store, savedLogs, ackedCommands, events };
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

describe('Timmy TM-AI06F Dual WS/TCP Device Gateway Simulator', () => {
  let gateway: DeviceGatewayHandle | null = null;

  afterEach(async () => {
    if (gateway) {
      await gateway.close();
      gateway = null;
    }
  });

  it('re-exports bootstrapDeviceGateway from tcp-relay.main.ts', () => {
    expect(typeof tcpRelayEntry.bootstrapDeviceGateway).toBe('function');
  });

  it('exposes /health + /api/v1/health probing Postgres & Redis (503 when degraded) and enforces IP allowlist + SN:hwFingerprint pinning', async () => {
    let redisHealthy = true;
    const mem = createInMemoryGatewayStore(
      {
        'TM-001': {
          tenantId: 't-1',
          deviceId: 'd-1',
          serialNumber: 'TM-001',
          fieldMapProfile: 'TIMMY_V1',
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
      },
      store: mem.store,
      healthChecks: {
        checkDatabase: async () => true,
        checkRedis: async () => redisHealthy,
      },
    });

    const healthRes = await fetch(`http://127.0.0.1:${gateway.port}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      status: string;
      service: string;
      connectedDevices: number;
      dependencies: { postgres: string; redis: string };
    };
    expect(health).toMatchObject({
      status: 'ok',
      service: 'nexhr-device-gateway',
      connectedDevices: 0,
      dependencies: { postgres: 'up', redis: 'up' },
    });

    // Degrade Redis -> /api/v1/health MUST return 503
    redisHealthy = false;
    const degradedRes = await fetch(
      `http://127.0.0.1:${gateway.port}/api/v1/health`,
    );
    expect(degradedRes.status).toBe(503);
    const degradedBody = (await degradedRes.json()) as {
      status: string;
      dependencies: { postgres: string; redis: string };
    };
    expect(degradedBody).toMatchObject({
      status: 'degraded',
      dependencies: { postgres: 'up', redis: 'down' },
    });

    redisHealthy = true;
    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;

    // Missing headers -> 401
    expect(await expectUpgradeRejected(wsUrl, {})).toBe(401);

    // Wrong fingerprint -> 403
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-001',
        'x-device-fingerprint': 'fp-wrong',
      }),
    ).toBe(403);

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

  it('falls back to DB hwFingerprint when DEVICE_ALLOWED_PINS env is blank and rejects missing/mismatched DB fingerprints', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-DB-PIN': {
          tenantId: 't-1',
          deviceId: 'd-db-1',
          serialNumber: 'TM-DB-PIN',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          hwFingerprint: 'db-pinned-sha256',
        },
        'TM-NO-FP': {
          tenantId: 't-1',
          deviceId: 'd-db-2',
          serialNumber: 'TM-NO-FP',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
          hwFingerprint: null,
        },
      },
      new Set(),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(), // Blank DEVICE_ALLOWED_PINS
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;

    // Wrong fingerprint against DB hwFingerprint -> 403
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-DB-PIN',
        'x-device-fingerprint': 'wrong-fp',
      }),
    ).toBe(403);

    // Null DB hwFingerprint when DEVICE_ALLOWED_PINS is blank -> fails closed with 403
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-NO-FP',
        'x-device-fingerprint': 'any-fp',
      }),
    ).toBe(403);

    // Matching DB hwFingerprint -> connects cleanly
    const ws = new WebSocket(wsUrl, {
      headers: {
        'x-device-sn': 'TM-DB-PIN',
        'x-device-fingerprint': 'db-pinned-sha256',
      },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.close();
  });

  it('TIMMY_V1: persists BiometricRawLog BEFORE sendlog ACK, enqueues duplicate raw logs when mapStatus === PENDING, and skips MAPPED duplicates', async () => {
    const enqueued: AttendanceIngestEnqueuePayload[] = [];
    let callCount = 0;
    const mem = createInMemoryGatewayStore(
      {
        'TM-V1': {
          tenantId: 't-1',
          deviceId: 'd-1',
          serialNumber: 'TM-V1',
          fieldMapProfile: 'TIMMY_V1',
        },
      },
      new Set(['t-1:d-1:101']),
      [],
      async (input) => {
        callCount += 1;
        if (callCount === 1) {
          // Duplicate raw log stuck in PENDING from a prior transient BullMQ blip -> MUST re-enqueue
          return { rawLogId: 'raw-pending-dup', duplicate: true, mapStatus: 'PENDING' };
        }
        if (callCount === 2) {
          // Duplicate raw log already MAPPED -> MUST NOT re-enqueue
          return { rawLogId: 'raw-mapped-dup', duplicate: true, mapStatus: 'MAPPED' };
        }
        return { rawLogId: `raw-${callCount}`, duplicate: false, mapStatus: input.mapStatus };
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

  it('TIMMY_ALT & TM20: normalizes alternate field casing and TM20 capability metadata', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-ALT': {
          tenantId: 't-2',
          deviceId: 'd-2',
          serialNumber: 'TM-ALT',
          fieldMapProfile: 'TIMMY_ALT',
        },
        'TM20-01': {
          tenantId: 't-3',
          deviceId: 'd-3',
          serialNumber: 'TM20-01',
          fieldMapProfile: 'TM20',
        },
      },
      new Set(['t-2:d-2:202']),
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
    wsTm20.close();
  });

  it('requeues stale IN_FLIGHT (> 60s) commands, dispatches safe commands, and blocks factory-wipe commands', async () => {
    const updateManyCalls: Array<Record<string, unknown>> = [];
    const mockPrisma = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          deviceCommandQueue: {
            updateMany: vi.fn(async (args: Record<string, unknown>) => {
              updateManyCalls.push(args);
              return { count: 1 };
            }),
            findMany: vi.fn(async () => [
              {
                commandId: 'cmd-requeued-1',
                tenantId: 't-1',
                deviceId: 'd-1',
                cmd: 'GET_NEW_LOG',
                payloadRefJson: null,
              },
            ]),
          },
        }),
    };
    const prismaStore = new PrismaDeviceGatewayStore(mockPrisma as never);
    const fetched = await prismaStore.fetchPendingCommands('t-1', 'd-1');
    expect(fetched).toHaveLength(1);
    // 1) expire exhausted IN_FLIGHT, 2) requeue stale IN_FLIGHT -> PENDING, 3) claim PENDING -> IN_FLIGHT (+60s lease)
    expect(updateManyCalls).toHaveLength(3);
    expect(updateManyCalls[1]).toMatchObject({
      where: expect.objectContaining({ status: 'IN_FLIGHT' }),
      data: { status: 'PENDING' },
    });
    expect(updateManyCalls[2]).toMatchObject({
      data: expect.objectContaining({
        status: 'IN_FLIGHT',
        nextRetryAt: expect.any(Date),
      }),
    });

    const pending: PendingDeviceCommand[] = [
      {
        commandId: 'cmd-wipe',
        tenantId: 't-1',
        deviceId: 'd-1',
        command: { cmd: 'cleanlog' },
      },
      {
        commandId: 'cmd-set',
        tenantId: 't-1',
        deviceId: 'd-1',
        command: { cmd: 'setuserinfo', enrollId: 303, name: 'Sokha' },
      },
    ];

    const mem = createInMemoryGatewayStore(
      {
        'TM-CMD': {
          tenantId: 't-1',
          deviceId: 'd-1',
          serialNumber: 'TM-CMD',
          fieldMapProfile: 'TIMMY_V1',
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
    expect(
      received.some((m) => m.cmd === 'setuserinfo' && m.enrollid === 303),
    ).toBe(true);
    expect(
      mem.ackedCommands.find((a) => a.commandId === 'cmd-wipe')?.success,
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
    ws.close();
  });

  it('supports IPv6 CIDR matching and right-to-left trusted L7 proxy X-Forwarded-For extraction', () => {
    expect(ipMatchesCidr('2001:db8:abcd::1', '2001:db8:abcd::/48')).toBe(true);
    expect(ipMatchesCidr('2001:db8:abce::1', '2001:db8:abcd::/48')).toBe(false);
    expect(ipMatchesCidr('2001:db8::1', '2001:0db8:0:0:0:0:0:1')).toBe(true);
    expect(ipMatchesCidr('2001:db8::1', '2001:db8::1/128')).toBe(true);
    expect(ipMatchesCidr('::ffff:203.0.113.5', '203.0.113.0/24')).toBe(true);

    const makeReq = (
      remoteAddress: string,
      xff?: string,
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

    // Trusted Railway L7 TLS proxy (100.64.0.5) -> picks right-most non-proxy IP, defeating attacker-prepended spoof
    expect(
      extractClientIp(
        makeReq('100.64.0.5', '198.51.100.99, 203.0.113.42, 100.64.0.2'),
        {
          trustedProxyCidrs: new Set(['100.64.0.0/10', 'fd00::/8']),
        },
      ),
    ).toBe('203.0.113.42');

    // Trusted IPv6 L7 proxy -> extracts real IPv6 client IP
    expect(
      extractClientIp(
        makeReq('fd12::10', '2001:db8:abcd::55, fd12::2'),
        {
          trustedProxyCidrs: new Set(['fd00::/8']),
        },
      ),
    ).toBe('2001:db8:abcd::55');

    // All hops are trusted proxies -> returns socketIp instead of trusting left-most hop
    expect(
      extractClientIp(
        makeReq('100.64.0.5', '10.0.0.1, 100.64.0.2'),
        {
          trustedProxyCidrs: new Set(['100.64.0.0/10', '10.0.0.0/8']),
        },
      ),
    ).toBe('100.64.0.5');
  });

  it('rejects quarantined, pending, and null-status devices BEFORE accepting logs or issuing commands', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-QUAR': {
          tenantId: 't-1',
          deviceId: 'd-q',
          serialNumber: 'TM-QUAR',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'QUARANTINED',
        },
        'TM-PEND': {
          tenantId: 't-1',
          deviceId: 'd-p',
          serialNumber: 'TM-PEND',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'PENDING',
        },
        'TM-NULL': {
          tenantId: 't-1',
          deviceId: 'd-n',
          serialNumber: 'TM-NULL',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: null,
        },
      },
      new Set(),
      [
        {
          commandId: 'cmd-should-not-send',
          tenantId: 't-1',
          deviceId: 'd-q',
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
        ]),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const wsUrl = `ws://127.0.0.1:${gateway.port}/pub/chat`;
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-QUAR',
        'x-device-fingerprint': 'fp-q',
      }),
    ).toBe(403);
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-PEND',
        'x-device-fingerprint': 'fp-p',
      }),
    ).toBe(403);
    expect(
      await expectUpgradeRejected(wsUrl, {
        'x-device-sn': 'TM-NULL',
        'x-device-fingerprint': 'fp-n',
      }),
    ).toBe(403);
    expect(gateway.getConnectedDeviceCount()).toBe(0);
    expect(mem.savedLogs).toHaveLength(0);
  });

  it('rejects binary frames, spoofed frame serial numbers, and invalid/future timestamps without fabricating punches', async () => {
    const enqueued: AttendanceIngestEnqueuePayload[] = [];
    const mem = createInMemoryGatewayStore(
      {
        'TM-SAFE': {
          tenantId: 't-1',
          deviceId: 'd-s',
          serialNumber: 'TM-SAFE',
          fieldMapProfile: 'TIMMY_V1',
          deviceStatus: 'ACTIVE',
        },
      },
      new Set(['t-1:d-s:101']),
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

    // 2. Spoofed serial number inside frame closes socket with 1008
    const spoofCloseCode = await new Promise<number>((resolve) => {
      ws1.once('close', (code) => resolve(code));
      ws1.send(JSON.stringify({ cmd: 'reg', sn: 'TM-OTHER' }));
    });
    expect(spoofCloseCode).toBe(1008);

    // 3. Binary frame rejected with close code 1003
    const ws2 = new WebSocket(wsUrl, { headers });
    await new Promise<void>((resolve) => ws2.once('open', () => resolve()));
    const binaryCloseCode = await new Promise<number>((resolve) => {
      ws2.once('close', (code) => resolve(code));
      ws2.send(Buffer.from([0xde, 0xad, 0xbe, 0xef]), { binary: true });
    });
    expect(binaryCloseCode).toBe(1003);
  });

  it('hardens protocol helpers, TM20 enrollId bounds, Prisma store P2002 race, and config port parsing', async () => {
    const fixedNow = new Date('2026-12-28T09:00:00Z');
    expect(parseSafeDeviceTimestamp('2026-02-31T08:00:00Z', fixedNow)).toBeNull();
    expect(parseSafeDeviceTimestamp('2099-01-01T00:00:00Z', fixedNow)).toBeNull();
    expect(parseSafeDeviceTimestamp('2019-12-31T23:59:59Z', fixedNow)).toBeNull();
    expect(parseSafeDeviceTimestamp('2026-12-28 08:30:00', fixedNow)?.toISOString()).toBe(
      '2026-12-28T08:30:00.000Z',
    );

    expect(parseBooleanResult('false')).toBe(false);
    expect(parseBooleanResult('true')).toBe(true);
    expect(parseBooleanResult(0)).toBe(false);
    expect(parseBooleanResult(1)).toBe(true);
    expect(parseIntOrUndefined('12abc')).toBeUndefined();
    expect(parseIntOrUndefined(1.5)).toBeUndefined();
    expect(parseIntOrUndefined('42')).toBe(42);

    const tm20 = new Tm20Adapter();
    const parsed = tm20.parseInbound({
      cmd: 'sendlog',
      sn: 'TM20-01',
      record: [
        { enrollid: 123456789, time: '2026-12-28 08:00:00' }, // 9 digits exceeds TM20 cap (8)
        { enrollid: 12345678, time: '2026-12-28 08:00:00' },
      ],
    });
    expect(parsed.kind).toBe('sendlog');
    if (parsed.kind === 'sendlog') {
      expect(parsed.records.map((r) => r.enrollId)).toEqual([12345678]);
    }

    const findFirst = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ rawLogId: 'raw-race', mapStatus: 'MAPPED' });
    const create = vi.fn().mockRejectedValueOnce({ code: 'P2002' });
    const prismaStore = new PrismaDeviceGatewayStore({
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({ biometricRawLog: { findFirst, create } }),
    } as never);
    const raceResult = await prismaStore.saveRawLog({
      tenantId: 't-1',
      deviceId: 'd-1',
      deviceSn: 'TM-001',
      enrollId: 101,
      deviceTime: fixedNow,
      logIndex: 1.5, // non-integer must NOT throw BigInt RangeError
      dedupKey: 'dup-key',
      rawPayload: {},
      mapStatus: 'PENDING',
    });
    expect(raceResult).toEqual({
      rawLogId: 'raw-race',
      duplicate: true,
      mapStatus: 'MAPPED',
    });

    const prevPort = process.env.PORT;
    try {
      process.env.PORT = 'not-a-number';
      expect(loadGatewayConfig().port).toBe(7788);
    } finally {
      if (prevPort === undefined) delete process.env.PORT;
      else process.env.PORT = prevPort;
    }
  });
});
