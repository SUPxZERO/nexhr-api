import { describe, expect, it, vi } from 'vitest';
import { PrismaPayrollRepository } from './prisma-payroll.repository';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

describe('PrismaPayrollRepository — DEF-M06-001 AdvanceStatus PAID_OFF regression', () => {
  it('never references invalid AdvanceStatus SETTLED in repository source', () => {
    const src = readFileSync(
      path.join(__dirname, 'prisma-payroll.repository.ts'),
      'utf8',
    );
    expect(src).not.toContain("'SETTLED'");
    expect(src).not.toContain('"SETTLED"');
    expect(src).toContain("'PAID_OFF'");
  });

  it('transitions fully repaid advances to PAID_OFF (not SETTLED) during FIFO allocation', async () => {
    const staffAdvanceUpdate = vi.fn().mockResolvedValue({});
    const staffAdvanceDeductionCreate = vi.fn().mockResolvedValue({});
    const db = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      staffAdvance: {
        findMany: vi.fn().mockResolvedValue([
          {
            advanceId: 'adv-1',
            employeeId: 'emp-1',
            currency: 'USD',
            remainingAmt: '100.00',
            status: 'ACTIVE',
          },
        ]),
        update: staffAdvanceUpdate,
      },
      staffAdvanceDeduction: {
        create: staffAdvanceDeductionCreate,
      },
    };

    const repo = new PrismaPayrollRepository({} as never);
    // Access private helper directly for targeted regression testing
    await (
      repo as unknown as {
        allocateFifoAdvanceDeductionsInTx: (
          db: unknown,
          tenantId: string,
          cycleId: string,
          fxRate: unknown,
          items: Array<{ employeeId: string; advanceDeductionKhr: unknown }>,
        ) => Promise<void>;
      }
    ).allocateFifoAdvanceDeductionsInTx(
      db,
      'tenant-1',
      'cycle-1',
      {
        eq: () => false,
        mul: () => ({ toDecimalPlaces: () => ({}) }),
      },
      [],
    );

    const { Decimal } = await import('decimal.js');
    await (
      repo as unknown as {
        allocateFifoAdvanceDeductionsInTx: (
          db: unknown,
          tenantId: string,
          cycleId: string,
          fxRate: InstanceType<typeof Decimal>,
          items: Array<{
            employeeId: string;
            advanceDeductionKhr: InstanceType<typeof Decimal>;
          }>,
        ) => Promise<void>;
      }
    ).allocateFifoAdvanceDeductionsInTx(
      db,
      'tenant-1',
      'cycle-1',
      new Decimal('4050'),
      [{ employeeId: 'emp-1', advanceDeductionKhr: new Decimal('405000') }],
    );

    expect(staffAdvanceUpdate).toHaveBeenCalledWith({
      where: { advanceId: 'adv-1', tenantId: 'tenant-1' },
      data: {
        remainingAmt: '0.00',
        status: 'PAID_OFF',
      },
    });
  });

  it('restores zero-balance advances as PAID_OFF (not SETTLED)', async () => {
    const staffAdvanceUpdate = vi.fn().mockResolvedValue({});
    const db = {
      staffAdvanceDeduction: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ advanceId: 'adv-zero', amount: '0.00' }]),
        deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      staffAdvance: {
        findMany: vi.fn().mockResolvedValue([
          {
            advanceId: 'adv-zero',
            employeeId: 'emp-1',
            remainingAmt: '0.00',
            status: 'PAID_OFF',
          },
        ]),
        update: staffAdvanceUpdate,
      },
    };

    const repo = new PrismaPayrollRepository({} as never);
    await (
      repo as unknown as {
        restorePriorCycleAdvanceDeductionsInTx: (
          db: unknown,
          tenantId: string,
          cycleId: string,
          employeeId?: string,
        ) => Promise<void>;
      }
    ).restorePriorCycleAdvanceDeductionsInTx(db, 'tenant-1', 'cycle-1', 'emp-1');

    expect(staffAdvanceUpdate).toHaveBeenCalledWith({
      where: { advanceId: 'adv-zero', tenantId: 'tenant-1' },
      data: {
        remainingAmt: '0.00',
        status: 'PAID_OFF',
      },
    });
  });
});
