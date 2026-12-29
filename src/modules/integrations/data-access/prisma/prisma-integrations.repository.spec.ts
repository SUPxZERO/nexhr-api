import { describe, expect, it, vi } from 'vitest';
import { PrismaIntegrationsRepository } from './prisma-integrations.repository';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';

describe('PrismaIntegrationsRepository (Layer 4)', () => {
  it('closes prior open-ended validTo and appends a new versioned FX row instead of mutating historical valueJson in place', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const creates: Array<Record<string, unknown>> = [];

    const priorOpenRow = {
      paramId: 'param-dec-20',
      tenantId: TENANT_ID,
      paramKey: 'NBC_USD_KHR_RATE',
      valueJson: {
        usdToKhr: '4050',
        source: 'NBC_DAILY_FX',
        effectiveDate: '2026-12-20',
      },
      validFrom: new Date('2026-12-20T00:00:00.000Z'),
      validTo: null,
      status: 'PUBLISHED',
      version: 1,
      createdAt: new Date('2026-12-20T01:00:00.000Z'),
    };

    const findFirst = vi
      .fn()
      .mockResolvedValueOnce(priorOpenRow) // coveringRow
      .mockResolvedValueOnce(null); // nextFutureRow

    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          statutoryParameterTable: {
            findFirst,
            update: vi.fn(async (args: Record<string, unknown>) => {
              updates.push(args);
              return priorOpenRow;
            }),
            create: vi.fn(async (args: { data: Record<string, unknown> }) => {
              creates.push(args.data);
              return {
                paramId: 'param-dec-24',
                ...args.data,
                createdAt: new Date('2026-12-24T01:00:00.000Z'),
              };
            }),
          },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    const saved = await repo.upsertNbcRate(
      TENANT_ID,
      '2026-12-24',
      '4075',
      'NBC_DAILY_FX',
    );

    expect(saved.usdToKhr).toBe('4075');
    expect(updates).toHaveLength(1);
    // Historical valueJson MUST NOT be mutated; only validTo is closed to 2026-12-24T00:00:00Z
    expect(updates[0]).toEqual({
      where: { paramId: 'param-dec-20', tenantId: TENANT_ID },
      data: { validTo: new Date('2026-12-24T00:00:00.000Z') },
    });
    expect(creates).toHaveLength(1);
    expect(creates[0]).toMatchObject({
      tenantId: TENANT_ID,
      paramKey: 'NBC_USD_KHR_RATE',
      valueJson: {
        usdToKhr: '4075',
        source: 'NBC_DAILY_FX',
        effectiveDate: '2026-12-24',
      },
      validFrom: new Date('2026-12-24T00:00:00.000Z'),
      validTo: null,
      status: 'PUBLISHED',
      version: 2,
      supersedesId: 'param-dec-20',
    });
  });

  it('retires same-day prior FX revision as SUPERSEDED without mutating historical valueJson', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const creates: Array<Record<string, unknown>> = [];

    const sameDayRow = {
      paramId: 'param-dec-24-v1',
      tenantId: TENANT_ID,
      paramKey: 'NBC_USD_KHR_RATE',
      valueJson: {
        usdToKhr: '4060',
        source: 'MANUAL_PUBLISH',
        effectiveDate: '2026-12-24',
      },
      validFrom: new Date('2026-12-24T00:00:00.000Z'),
      validTo: null,
      status: 'PUBLISHED',
      version: 1,
      createdAt: new Date('2026-12-24T01:00:00.000Z'),
    };

    const findFirst = vi
      .fn()
      .mockResolvedValueOnce(sameDayRow)
      .mockResolvedValueOnce(null);

    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          statutoryParameterTable: {
            findFirst,
            update: vi.fn(async (args: Record<string, unknown>) => {
              updates.push(args);
              return sameDayRow;
            }),
            create: vi.fn(async (args: { data: Record<string, unknown> }) => {
              creates.push(args.data);
              return {
                paramId: 'param-dec-24-v2',
                ...args.data,
                createdAt: new Date('2026-12-24T02:00:00.000Z'),
              };
            }),
          },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    await repo.upsertNbcRate(TENANT_ID, '2026-12-24', '4080', 'NBC_DAILY_FX');

    expect(updates[0]).toEqual({
      where: { paramId: 'param-dec-24-v1', tenantId: TENANT_ID },
      data: {
        status: 'SUPERSEDED',
        validTo: new Date('2026-12-24T00:00:00.000Z'),
      },
    });
    expect(creates[0]).toMatchObject({
      status: 'PUBLISHED',
      version: 2,
      supersedesId: 'param-dec-24-v1',
    });
  });

  it('returns keyset-paginated ListEnvelope with facets for listDeviceRawLogs', async () => {
    const t1 = new Date('2026-12-24T03:00:00.000Z');
    const t2 = new Date('2026-12-24T02:00:00.000Z');
    const findMany = vi.fn().mockResolvedValue([
      {
        rawLogId: 'log-1',
        tenantId: TENANT_ID,
        deviceId: 'dev-1',
        deviceSn: 'TM-AI06F-0001',
        enrollId: 101,
        deviceTime: t1,
        verifyMode: 15,
        inoutFlag: 0,
        clockSuspect: false,
        mapStatus: 'MAPPED',
        receivedAt: t1,
      },
      {
        rawLogId: 'log-2',
        tenantId: TENANT_ID,
        deviceId: 'dev-1',
        deviceSn: 'TM-AI06F-0001',
        enrollId: 101,
        deviceTime: t2,
        verifyMode: 15,
        inoutFlag: 1,
        clockSuspect: false,
        mapStatus: 'PENDING',
        receivedAt: t2,
      },
    ]);
    const groupBy = vi.fn().mockResolvedValue([
      { mapStatus: 'MAPPED', _count: { _all: 4 } },
      { mapStatus: 'PENDING', _count: { _all: 2 } },
    ]);

    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          biometricRawLog: { findMany, groupBy },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    const envelope = await repo.listDeviceRawLogs(TENANT_ID, 'dev-1', {
      q: '101',
      status: 'MAPPED',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-31',
      sortBy: 'receivedAt',
      sortDir: 'desc',
      limit: 1,
      includeFacets: true,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ receivedAt: 'desc' }, { rawLogId: 'desc' }],
        take: 2,
      }),
    );
    expect(envelope.items).toHaveLength(1);
    expect(envelope.items[0].rawLogId).toBe('log-1');
    expect(envelope.pageInfo.hasNextPage).toBe(true);
    expect(envelope.pageInfo.limit).toBe(1);
    expect(envelope.pageInfo.nextCursor).toBeTruthy();
    expect(envelope.facets).toEqual({
      status: [
        { value: 'MAPPED', count: 4 },
        { value: 'PENDING', count: 2 },
      ],
    });
  });

  it('returns keyset-paginated ListEnvelope with facets for listTelegramOutbox and falls back safely on unknown sortBy', async () => {
    const t1 = new Date('2026-12-24T04:00:00.000Z');
    const findMany = vi.fn().mockResolvedValue([
      {
        outboxId: 'out-1',
        tenantId: TENANT_ID,
        chatId: '-100123456',
        messageType: 'TELEGRAM:TEST_MESSAGE',
        payloadJson: { text: 'hello' },
        dedupeKey: 'dedupe-1',
        status: 'SENT',
        retryCount: 0,
        lastError: null,
        createdAt: t1,
        updatedAt: t1,
      },
    ]);
    const groupBy = vi
      .fn()
      .mockResolvedValue([{ status: 'SENT', _count: { _all: 7 } }]);

    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          telegramOutbox: { findMany, groupBy },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    const envelope = await repo.listTelegramOutbox(TENANT_ID, {
      q: 'TEST',
      status: 'SENT',
      sortBy: '__proto__',
      sortDir: 'asc',
      limit: 10,
      includeFacets: true,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ createdAt: 'asc' }, { outboxId: 'asc' }],
        take: 11,
      }),
    );
    expect(envelope.items).toHaveLength(1);
    expect(envelope.items[0].outboxId).toBe('out-1');
    expect(envelope.pageInfo).toEqual({
      nextCursor: null,
      hasNextPage: false,
      limit: 10,
    });
    expect(envelope.facets).toEqual({
      status: [{ value: 'SENT', count: 7 }],
    });
  });

  it('applies additive q, status, sortBy, sortDir, and limit filters on listDevices', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          biometricDevice: { findMany },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    const devices = await repo.listDevices(TENANT_ID, {
      q: 'TM-AI06F',
      status: 'ACTIVE',
      sortBy: 'serialNumber',
      sortDir: 'asc',
      limit: 5,
    });

    expect(devices).toEqual([]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT_ID,
          deviceStatus: 'ACTIVE',
          OR: expect.any(Array),
        }),
        orderBy: [{ serialNumber: 'asc' }, { deviceId: 'asc' }],
        take: 5,
      }),
    );
  });

  it('includes explicit tenantId in updateDevice where clause', async () => {
    const existing = {
      deviceId: 'dev-1',
      tenantId: TENANT_ID,
      branchId: 'branch-1',
      serialNumber: 'TM-AI06F-0001',
      modelName: 'TM-AI06F',
      protocol: 'TIMMY_AIFACE_WS',
      deviceStatus: 'PENDING_APPROVAL',
      syncMode: 'MANUAL_ON_DEMAND',
      fieldMapProfile: 'TIMMY_V1',
      hwFingerprint: null,
      allowedCidrs: [],
      firmwareVersion: null,
      lastSeenIp: null,
      isActive: true,
    };
    const update = vi.fn().mockResolvedValue({ ...existing, deviceStatus: 'ACTIVE' });
    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          biometricDevice: {
            findFirst: vi.fn().mockResolvedValue(existing),
            update,
          },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    await repo.updateDevice(TENANT_ID, 'dev-1', { deviceStatus: 'ACTIVE' });

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deviceId: 'dev-1', tenantId: TENANT_ID },
      }),
    );
  });

  it('rejects impossible calendar dates and non-positive FX rates at repo boundary', async () => {
    const findFirst = vi.fn();
    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({ statutoryParameterTable: { findFirst } }),
    };
    const repo = new PrismaIntegrationsRepository(prismaMock as never);

    expect(await repo.getCachedNbcRate(TENANT_ID, '2026-02-31')).toBeNull();
    expect(findFirst).not.toHaveBeenCalled();

    await expect(
      repo.upsertNbcRate(TENANT_ID, '2026-02-31', '4085', 'NBC_DAILY_FX'),
    ).rejects.toThrow(/effectiveDate/);
    await expect(
      repo.upsertNbcRate(TENANT_ID, '2026-12-24', '0', 'NBC_DAILY_FX'),
    ).rejects.toThrow(/usdToKhr/);
    await expect(
      repo.upsertNbcRate(TENANT_ID, '2026-12-24', 'NaN', 'NBC_DAILY_FX'),
    ).rejects.toThrow(/usdToKhr/);
    await expect(
      repo.upsertNbcRate(TENANT_ID, '2026-12-24', '4085.1234567', 'NBC_DAILY_FX'),
    ).rejects.toThrow(/usdToKhr/);
  });

  it('clamps retryCount and lastError length in logDeliveryAttempt', async () => {
    const upsert = vi.fn(async (args: { create: Record<string, unknown> }) => ({
      outboxId: 'out-99',
      tenantId: TENANT_ID,
      chatId: '-100123456',
      status: 'FAILED',
      retryCount: args.create.retryCount,
      lastError: args.create.lastError,
      updatedAt: new Date('2026-12-24T04:00:00.000Z'),
    }));
    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({ telegramOutbox: { upsert } }),
    };
    const repo = new PrismaIntegrationsRepository(prismaMock as never);

    const record = await repo.logDeliveryAttempt({
      tenantId: TENANT_ID,
      channel: 'TELEGRAM',
      recipient: '-100123456',
      messageType: 'TEST',
      dedupeKey: 'dk-1',
      payload: { text: 'test' },
      status: 'FAILED',
      retryCount: 9999,
      lastError: 'x'.repeat(2500),
    });

    expect(record.retryCount).toBe(100);
    expect(record.lastError?.length).toBe(1000);
  });

  it('ignores oversized cursors and invalid calendar date bounds on listDeviceRawLogs', async () => {
    const findMany = vi.fn().mockResolvedValue([]);
    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({ biometricRawLog: { findMany } }),
    };
    const repo = new PrismaIntegrationsRepository(prismaMock as never);

    await repo.listDeviceRawLogs(TENANT_ID, 'dev-1', {
      dateFrom: '2026-02-31',
      dateTo: '2026-13-01',
      cursor: 'a'.repeat(600),
      limit: 10,
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT_ID, deviceId: 'dev-1' },
      }),
    );
  });

  it('uses composite tenantId_branchId on updateDevice branch connect and explicit tenantId on export & employee queries', async () => {
    const existing = {
      deviceId: 'dev-1',
      tenantId: TENANT_ID,
      branchId: 'branch-1',
      serialNumber: 'TM-AI06F-0001',
      modelName: 'TM-AI06F',
      protocol: 'TIMMY_AIFACE_WS',
      deviceStatus: 'ACTIVE',
      syncMode: 'MANUAL_ON_DEMAND',
      fieldMapProfile: 'TIMMY_V1',
      hwFingerprint: null,
      allowedCidrs: [],
      firmwareVersion: null,
      lastSeenIp: null,
      isActive: true,
    };
    const update = vi.fn().mockResolvedValue({ ...existing, branchId: 'branch-2' });
    const deviceFindMany = vi.fn().mockResolvedValue([existing]);
    const rawLogFindMany = vi.fn().mockResolvedValue([]);
    const outboxFindMany = vi.fn().mockResolvedValue([]);
    const employeeFindMany = vi.fn().mockResolvedValue([]);
    const enrollmentFindMany = vi.fn().mockResolvedValue([]);

    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          biometricDevice: {
            findFirst: vi.fn().mockResolvedValue(existing),
            update,
            findMany: deviceFindMany,
          },
          biometricRawLog: { findMany: rawLogFindMany },
          telegramOutbox: { findMany: outboxFindMany },
          employee: { findMany: employeeFindMany },
          employeeDeviceEnrollment: { findMany: enrollmentFindMany },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    await repo.updateDevice(TENANT_ID, 'dev-1', { branchId: 'branch-2' });
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { deviceId: 'dev-1', tenantId: TENANT_ID },
        data: expect.objectContaining({
          branch: {
            connect: {
              tenantId_branchId: { tenantId: TENANT_ID, branchId: 'branch-2' },
            },
          },
        }),
      }),
    );

    await repo.exportDevices(TENANT_ID, { status: 'ACTIVE', maxRows: 500 });
    expect(deviceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT_ID, deviceStatus: 'ACTIVE' }),
        take: 501,
      }),
    );

    await repo.exportDeviceRawLogs(TENANT_ID, 'dev-1', { maxRows: 100 });
    expect(rawLogFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT_ID, deviceId: 'dev-1' },
        take: 101,
      }),
    );

    await repo.exportTelegramOutbox(TENANT_ID, { status: 'SENT', maxRows: 100 });
    expect(outboxFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT_ID, status: 'SENT' },
        take: 101,
      }),
    );

    await repo.findEmployeesByCodes(TENANT_ID, ['EMP-001', 'EMP-002']);
    expect(employeeFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT_ID, employeeCode: { in: ['EMP-001', 'EMP-002'] } },
      }),
    );

    await repo.listActiveEnrollmentsForEmployee(TENANT_ID, 'emp-1');
    expect(enrollmentFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: TENANT_ID,
          employeeId: 'emp-1',
          validTo: null,
          device: { tenantId: TENANT_ID, isActive: true },
        },
      }),
    );
  });

  it('upserts biometric device enrollments atomically and idempotently with tenant-scoped updates and GiST-safe close/reopen', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const creates: Array<Record<string, unknown>> = [];
    const baseTime = new Date('2026-01-01T00:00:00.000Z');

    const prismaMock = {
      runInTenantTransaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          employeeDeviceEnrollment: {
            findMany: vi.fn().mockResolvedValue([
              {
                enrollmentId: 'enr-unchanged',
                employeeId: 'emp-1',
                enrollId: 101,
                syncSource: 'CSV_IMPORT:FACE',
                version: 1,
                validFrom: baseTime,
              },
              {
                enrollmentId: 'enr-repin',
                employeeId: 'emp-2',
                enrollId: 102,
                syncSource: 'MANUAL',
                version: 1,
                validFrom: baseTime,
              },
            ]),
            update: vi.fn(async (args: Record<string, unknown>) => {
              updates.push(args);
              return { syncSource: 'CSV_IMPORT:CARD', version: 2 };
            }),
            create: vi.fn(async (args: { data: Record<string, unknown> }) => {
              creates.push(args.data);
              return {
                enrollmentId: `new-${creates.length}`,
                employeeId: args.data.employeeId,
                enrollId: args.data.enrollId,
                syncSource: args.data.syncSource,
                version: args.data.version ?? 1,
                validFrom: args.data.validFrom ?? new Date(),
              };
            }),
          },
        }),
    };

    const repo = new PrismaIntegrationsRepository(prismaMock as never);
    const result = await repo.upsertDeviceEnrollmentsBatch(TENANT_ID, 'dev-1', [
      { employeeId: 'emp-1', enrollId: 101, syncSource: 'CSV_IMPORT:FACE' }, // unchanged -> skip
      { employeeId: 'emp-2', enrollId: 202, syncSource: 'CSV_IMPORT:FINGERPRINT' }, // changed enrollId -> close & create
      { employeeId: 'emp-3', enrollId: 303, syncSource: 'CSV_IMPORT:CARD' }, // new -> create
    ]);

    expect(result).toEqual({ createdCount: 1, updatedCount: 1, skippedCount: 1 });
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      where: { enrollmentId: 'enr-repin', tenantId: TENANT_ID },
    });
    expect(creates).toHaveLength(2);
    expect(creates[0]).toMatchObject({
      tenantId: TENANT_ID,
      employeeId: 'emp-2',
      enrollId: 202,
      version: 2,
    });
    expect(creates[1]).toMatchObject({
      tenantId: TENANT_ID,
      employeeId: 'emp-3',
      enrollId: 303,
    });
  });

  it('rejects leading-zero NBC FX rates and outlier calendar years at repo boundary', async () => {
    const prismaMock = {
      runInTenantTransaction: vi.fn(),
    };
    const repo = new PrismaIntegrationsRepository(prismaMock as never);

    await expect(
      repo.upsertNbcRate(TENANT_ID, '2026-12-24', '004085', 'NBC_DAILY_FX'),
    ).rejects.toThrow(/usdToKhr/);
    await expect(
      repo.upsertNbcRate(TENANT_ID, '1800-01-01', '4085', 'NBC_DAILY_FX'),
    ).rejects.toThrow(/effectiveDate/);
    expect(prismaMock.runInTenantTransaction).not.toHaveBeenCalled();
  });
});
