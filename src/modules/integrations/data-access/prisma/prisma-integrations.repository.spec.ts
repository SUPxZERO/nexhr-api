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
});
