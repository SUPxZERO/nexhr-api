import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import { PrismaCoreHrRepository } from './prisma-core-hr.repository';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EMP_ID = '44444444-4444-4444-8444-444444444444';
const OLD_CONTRACT_ID = '66666666-6666-4666-8666-666666666661';
const NEW_CONTRACT_ID = '66666666-6666-4666-8666-666666666662';

function buildRepoWithMockTx(txMock: Record<string, unknown>) {
  const tenantPrisma = {
    runInTenantTransaction: vi.fn(
      async (fn: (tx: unknown) => Promise<unknown>) => fn(txMock),
    ),
  } as unknown as TenantPrismaService;
  return new PrismaCoreHrRepository(tenantPrisma);
}

describe('PrismaCoreHrRepository', () => {
  it('atomically updates superseded contract to SUPERSEDED before inserting new RUNNING contract in the same transaction', async () => {
    const callOrder: string[] = [];
    const now = new Date('2026-01-01T00:00:00.000Z');
    const tx = {
      employmentContract: {
        updateMany: vi.fn(async () => {
          callOrder.push('supersede_old');
          return { count: 1 };
        }),
        create: vi.fn(async () => {
          callOrder.push('create_new');
          return {
            contractId: NEW_CONTRACT_ID,
            tenantId: TENANT_ID,
            employeeId: EMP_ID,
            contractType: 'UDC',
            payBasis: 'MONTHLY_FIXED',
            baseSalaryEnc: 'v1:a:b:c',
            salaryCurrency: 'USD',
            validFrom: now,
            validTo: null,
            systemValidFrom: now,
            supersedesContractId: OLD_CONTRACT_ID,
            version: 1,
            cumulativeFdcMonths: 0,
            priorCumulativeFdcMonths: 12,
            priorFdcStartDate: null,
            priorFdcGrossWagesTotal: 0,
            probationMonths: 0,
            tacitUdcConversionPending: false,
            status: 'RUNNING',
            createdAt: now,
            updatedAt: now,
          };
        }),
      },
    };

    const repo = buildRepoWithMockTx(tx);
    const created = await repo.createContract({
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      contractType: 'UDC',
      payBasis: 'MONTHLY_FIXED',
      baseSalaryEnc: 'v1:a:b:c',
      validFrom: now,
      supersedesContractId: OLD_CONTRACT_ID,
      status: 'RUNNING',
    });

    expect(callOrder).toEqual(['supersede_old', 'create_new']);
    expect(tx.employmentContract.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractId: OLD_CONTRACT_ID,
      },
      data: {
        status: 'SUPERSEDED',
        version: { increment: 1 },
      },
    });
    expect(created.contractId).toBe(NEW_CONTRACT_ID);
  });

  it('writes Prisma.DbNull when customFields === null on updateEmployee', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const updateSpy = vi.fn(async () => ({
      employeeId: EMP_ID,
      tenantId: TENANT_ID,
      branchId: '22222222-2222-4222-8222-222222222222',
      departmentId: '33333333-3333-4333-8333-333333333333',
      managerId: null,
      userId: null,
      employeeCode: 'JL-001',
      fullNameEn: 'Sok',
      fullNameKh: 'សុខ',
      nationalIdEnc: null,
      nssfId: null,
      bankCode: null,
      bankAccountEnc: null,
      dependentsCount: 0,
      residencyStatus: 'RESIDENT',
      enableSalaryTax: true,
      enableSeniority: true,
      payGroupId: null,
      devicePin: null,
      version: 2,
      hireDate: now,
      terminationDate: null,
      departureReason: null,
      status: 'ACTIVE',
      opening6mWageHistory: null,
      openingWorkedDaysInSemester: 0,
      openingLeaveBalances: null,
      customFields: null,
      createdAt: now,
      updatedAt: now,
    }));

    const repo = buildRepoWithMockTx({ employee: { update: updateSpy } });
    await repo.updateEmployee(TENANT_ID, EMP_ID, { customFields: null });

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          customFields: Prisma.DbNull,
        }),
      }),
    );
  });

  it('throws BadRequestException on unknown leaveTypeCode during saveOpeningBalances', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const repo = buildRepoWithMockTx({
      employee: {
        findFirst: vi.fn(async () => ({ employeeId: EMP_ID })),
        update: vi.fn(async () => ({ employeeId: EMP_ID, createdAt: now, updatedAt: now })),
      },
      leaveType: {
        findMany: vi.fn(async () => [{ leaveTypeId: 'lt-1', code: 'AL' }]),
      },
      leaveBalance: {
        upsert: vi.fn(),
      },
    });

    await expect(
      repo.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 50,
        openingLeaveBalances: [
          {
            leaveTypeCode: 'UNKNOWN_LEAVE',
            balanceDays: 5,
            asOfDate: '2026-01-01',
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects re-offboarding an already TERMINATED employee with 409 ConflictException', async () => {
    const repo = buildRepoWithMockTx({
      employee: {
        findFirst: vi.fn(async () => ({
          employeeId: EMP_ID,
          employeeCode: 'JL-001',
          status: 'TERMINATED',
        })),
      },
    });

    await expect(
      repo.executeOffboardingBundle({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        terminationDate: new Date('2026-12-31T00:00:00.000Z'),
        departureReason: 'RESIGNATION',
        actorUserId: '55555555-5555-4555-8555-555555555555',
      }),
    ).rejects.toThrow(ConflictException);
  });
});
