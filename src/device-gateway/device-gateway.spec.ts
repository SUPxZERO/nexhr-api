import WebSocket from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDeviceGatewayServer,
  type DeviceGatewayHandle,
} from './device-gateway.server';
import type {
  AttendanceIngestEnqueuePayload,
  IDeviceGatewayStore,
  PendingDeviceCommand,
  ResolvedDeviceContext,
  SaveRawLogInput,
} from './device-gateway.types';

function createInMemoryGatewayStore(
  devices: Record<string, ResolvedDeviceContext>,
  activeEnrollIds: Set<string>,
  pendingCommands: PendingDeviceCommand[] = [],
) {
  const savedLogs: Array<SaveRawLogInput & { rawLogId: string; order: number }> = [];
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
      seq += 1;
      const rawLogId = `raw-${seq}`;
      savedLogs.push({ ...input, rawLogId, order: seq });
      events.push(`rawlog_saved:${rawLogId}`);
      return { rawLogId, duplicate: false };
    },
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
    const timer = setTimeout(() => reject(new Error('WS message timeout')), 3000);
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

  it('exposes /health and enforces IP allowlist + SN:hwFingerprint pinning (401/403)', async () => {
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
    });

    const healthRes = await fetch(`http://127.0.0.1:${gateway.port}/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; service: string; connectedDevices: number };
    expect(health).toMatchObject({
      status: 'ok',
      service: 'nexhr-device-gateway',
      connectedDevices: 0,
    });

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

    // /api/v1/health alias also returns 200
    const healthV1Res = await fetch(`http://127.0.0.1:${gateway.port}/api/v1/health`);
    expect(healthV1Res.status).toBe(200);

    // Spoofed x-forwarded-for must NOT override req.socket.remoteAddress (127.0.0.1 is allowed)
    const allowedWs = new WebSocket(wsUrl, {
      headers: {
        'x-forwarded-for': '203.0.113.99',
        'x-device-sn': 'TM-001',
        'x-device-fingerprint': 'fp-valid',
      },
    });
    await new Promise<void>((resolve) => allowedWs.once('open', () => resolve()));
    allowedWs.close();
  });

  it('TIMMY_V1: persists BiometricRawLog BEFORE sendlog ACK, enqueues job, and flags UNMAPPED_ENROLL_ID', async () => {
    const enqueued: AttendanceIngestEnqueuePayload[] = [];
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

    const regAckPromise = waitForJsonMessage(ws);
    ws.send(JSON.stringify({ cmd: 'reg', sn: 'TM-V1', devinfo: { modelname: 'TM-AI06F' } }));
    const regAck = await regAckPromise;
    expect(regAck.ret).toBe('reg');
    expect(regAck.result).toBe(true);

    const logAckPromise = waitForJsonMessage(ws).then((msg) => {
      mem.events.push('sendlog_ack_received');
      return msg;
    });
    ws.send(
      JSON.stringify({
        cmd: 'sendlog',
        sn: 'TM-V1',
        count: 2,
        logindex: 42,
        record: [
          { enrollid: 101, time: '2026-12-23T08:00:00Z', mode: 1, inout: 0 },
          { enrollid: 999, time: '2026-12-23T08:05:00Z', mode: 1, inout: 0 },
        ],
      }),
    );

    const logAck = await logAckPromise;
    expect(logAck.ret).toBe('sendlog');
    expect(logAck.result).toBe(true);
    expect(logAck.count).toBe(2);

    // Durable ACK order proof: both raw logs persisted BEFORE sendlog ACK received
    expect(mem.events).toEqual([
      'rawlog_saved:raw-1',
      'rawlog_saved:raw-2',
      'sendlog_ack_received',
    ]);
    expect(mem.savedLogs[0].mapStatus).toBe('PENDING');
    expect(mem.savedLogs[1].mapStatus).toBe('UNMAPPED_ENROLL_ID');
    expect(enqueued).toHaveLength(2);
    ws.close();
  });

  it('TIMMY_ALT: normalizes alternate field casing and envelope keys', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM-ALT': {
          tenantId: 't-2',
          deviceId: 'd-2',
          serialNumber: 'TM-ALT',
          fieldMapProfile: 'TIMMY_ALT',
        },
      },
      new Set(['t-2:d-2:202']),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM-ALT:fp-alt']),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: { 'x-device-sn': 'TM-ALT', 'x-device-fingerprint': 'fp-alt' },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const ackPromise = waitForJsonMessage(ws);
    ws.send(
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

    const ack = await ackPromise;
    expect(ack.ret).toBe('sendlog');
    expect(ack.result).toBe(true);
    expect(mem.savedLogs[0].enrollId).toBe(202);
    expect(mem.savedLogs[0].verifyMode).toBe(8);
    expect(mem.savedLogs[0].inoutFlag).toBe(1);
    ws.close();
  });

  it('TM20: handshakes with TM20 capability metadata', async () => {
    const mem = createInMemoryGatewayStore(
      {
        'TM20-01': {
          tenantId: 't-3',
          deviceId: 'd-3',
          serialNumber: 'TM20-01',
          fieldMapProfile: 'TM20',
        },
      },
      new Set(),
    );

    gateway = await createDeviceGatewayServer({
      config: {
        bindHost: '127.0.0.1',
        port: 0,
        pinnedDevices: new Set(['TM20-01:fp-tm20']),
        allowedIps: new Set(),
      },
      store: mem.store,
    });

    const ws = new WebSocket(`ws://127.0.0.1:${gateway.port}/pub/chat`, {
      headers: { 'x-device-sn': 'TM20-01', 'x-device-fingerprint': 'fp-tm20' },
    });
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    const ackPromise = waitForJsonMessage(ws);
    ws.send(JSON.stringify({ cmd: 'reg', sn: 'TM20-01' }));
    const ack = await ackPromise;
    expect(ack.ret).toBe('reg');
    expect(ack.protocol).toBe('TM20');
    expect(ack.maxEnrollDigits).toBe(8);
    ws.close();
  });

  it('dispatches outbound setuserinfo/deleteuser commands, records ACK, and blocks factory-wipe commands', async () => {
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
      received.push(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
    });

    ws.send(JSON.stringify({ cmd: 'reg', sn: 'TM-CMD' }));
    await new Promise((r) => setTimeout(r, 80));

    // Only reg ACK + setuserinfo should arrive; cleanlog MUST be blocked
    expect(received.some((m) => m.cmd === 'cleanlog')).toBe(false);
    expect(received.some((m) => m.cmd === 'setuserinfo' && m.enrollid === 303)).toBe(true);
    expect(mem.ackedCommands.find((a) => a.commandId === 'cmd-wipe')?.success).toBe(false);

    // Send ACK for setuserinfo
    ws.send(JSON.stringify({ ret: 'setuserinfo', sn: 'TM-CMD', enrollid: 303, result: true }));
    await new Promise((r) => setTimeout(r, 50));
    expect(mem.ackedCommands.find((a) => a.commandId === 'cmd-set')?.success).toBe(true);

    // Direct programmatic dispatch of factory-wipe commands MUST also throw
    await expect(
      gateway.dispatchCommandToDevice('TM-CMD', 'cmd-init', { cmd: 'initsys' }),
    ).rejects.toThrow('permanently blocked');
    await expect(
      gateway.dispatchCommandToDevice('TM-CMD', 'cmd-clear', { cmd: 'clearadmin' }),
    ).rejects.toThrow('permanently blocked');

    ws.close();
  });
});
