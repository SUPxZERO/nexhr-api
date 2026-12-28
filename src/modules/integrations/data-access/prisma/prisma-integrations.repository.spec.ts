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
      where: { paramId: 'param-dec-20' },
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
      where: { paramId: 'param-dec-24-v1' },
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
});
