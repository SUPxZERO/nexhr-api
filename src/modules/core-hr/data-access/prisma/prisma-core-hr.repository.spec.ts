import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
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

  it('returns pendingLeaveCount and openJobsCount in getTenantSummary', async () => {
    const repo = buildRepoWithMockTx({
      employee: {
        count: vi.fn().mockResolvedValueOnce(12).mockResolvedValueOnce(10),
      },
      branch: { count: vi.fn().mockResolvedValue(2) },
      department: { count: vi.fn().mockResolvedValue(4) },
      leaveRequest: { count: vi.fn().mockResolvedValue(3) },
      payrollCycle: { findFirst: vi.fn().mockResolvedValue(null) },
      jobRequisition: { count: vi.fn().mockResolvedValue(5) },
      candidateApplication: { count: vi.fn().mockResolvedValue(7) },
      wormAuditLog: { findMany: vi.fn().mockResolvedValue([]) },
    });

    const summary = await repo.getTenantSummary(TENANT_ID);
    expect(summary.pendingLeaveRequests).toBe(3);
    expect(summary.pendingLeaveCount).toBe(3);
    expect(summary.activeJobsCount).toBe(5);
    expect(summary.openJobsCount).toBe(5);
  });

  it('returns paginated ListEnvelope with keyset cursor and facets in listEmployeesPage', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const makeEmpRow = (id: string, code: string) => ({
      employeeId: id,
      tenantId: TENANT_ID,
      branchId: '22222222-2222-4222-8222-222222222222',
      departmentId: '33333333-3333-4333-8333-333333333333',
      managerId: null,
      userId: null,
      employeeCode: code,
      fullNameEn: `Emp ${code}`,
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
      version: 1,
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
    });

    const findMany = vi
      .fn()
      .mockResolvedValue([
        makeEmpRow('40000000-0000-4000-8000-000000000001', 'EMP-01'),
        makeEmpRow('40000000-0000-4000-8000-000000000002', 'EMP-02'),
      ]);
    const groupBy = vi.fn().mockImplementation(async ({ by }: { by: string[] }) => {
      if (by[0] === 'status') return [{ status: 'ACTIVE', _count: { _all: 2 } }];
      if (by[0] === 'branchId')
        return [{ branchId: '22222222-2222-4222-8222-222222222222', _count: { _all: 2 } }];
      return [{ departmentId: '33333333-3333-4333-8333-333333333333', _count: { _all: 2 } }];
    });

    const contractGroupBy = vi
      .fn()
      .mockResolvedValue([{ contractType: 'FDC', _count: { _all: 2 } }]);

    const repo = buildRepoWithMockTx({
      employee: {
        findMany,
        count: vi.fn().mockResolvedValue(2),
        groupBy,
      },
      employmentContract: {
        groupBy: contractGroupBy,
      },
    });

    const result = await repo.listEmployeesPage(TENANT_ID, {
      q: 'សុខ\u200B',
      contractType: 'FDC',
      limit: 1,
      sortBy: 'employeeCode',
      sortDir: 'asc',
      includeFacets: true,
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].employeeCode).toBe('EMP-01');
    expect(result.pageInfo.hasNextPage).toBe(true);
    expect(result.pageInfo.nextCursor).toBeTruthy();
    expect(result.pageInfo.total).toBe(2);
    expect(result.facets?.status).toEqual([{ value: 'ACTIVE', count: 2 }]);
    expect(result.facets?.contractType).toEqual([{ value: 'FDC', count: 2 }]);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          contracts: {
            some: {
              tenantId: TENANT_ID,
              status: 'RUNNING',
              contractType: 'FDC',
            },
          },
          OR: expect.arrayContaining([
            {
              userAccount: {
                email: { contains: 'សុខ', mode: 'insensitive' },
              },
            },
          ]),
        }),
        orderBy: [{ employeeCode: 'asc' }, { employeeId: 'asc' }],
        take: 2,
      }),
    );
    expect(contractGroupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        by: ['contractType'],
        where: expect.objectContaining({
          tenantId: TENANT_ID,
          status: 'RUNNING',
        }),
      }),
    );
  });

  it('includes explicit tenantId and employeeId in updateContract WHERE clause', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const updateSpy = vi.fn(async () => ({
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
      supersedesContractId: null,
      version: 2,
      cumulativeFdcMonths: 0,
      priorCumulativeFdcMonths: 0,
      priorFdcStartDate: null,
      priorFdcGrossWagesTotal: 0,
      probationMonths: 0,
      tacitUdcConversionPending: false,
      status: 'RUNNING',
      createdAt: now,
      updatedAt: now,
    }));

    const repo = buildRepoWithMockTx({
      employmentContract: { update: updateSpy },
    });
    await repo.updateContract(TENANT_ID, EMP_ID, NEW_CONTRACT_ID, {
      status: 'TERMINATED',
    });

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contractId: NEW_CONTRACT_ID,
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
        },
      }),
    );
  });

  it('includes explicit tenantId in updateEmployee, updateBranch, and updateDepartment WHERE clauses', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const empUpdate = vi.fn(async () => ({
      employeeId: EMP_ID,
      tenantId: TENANT_ID,
      createdAt: now,
      updatedAt: now,
    }));
    const branchUpdate = vi.fn(async () => ({
      branchId: '22222222-2222-4222-8222-222222222222',
      tenantId: TENANT_ID,
      branchName: 'HQ',
      isPilot: false,
      radiusMeters: 150,
      deviceIps: [],
      createdAt: now,
      updatedAt: now,
    }));
    const deptUpdate = vi.fn(async () => ({
      departmentId: '33333333-3333-4333-8333-333333333333',
      tenantId: TENANT_ID,
      branchId: null,
      parentDeptId: null,
      deptName: 'Ops',
      costCenterCode: null,
      createdAt: now,
      updatedAt: now,
    }));

    const repo = buildRepoWithMockTx({
      employee: { update: empUpdate },
      branch: { update: branchUpdate },
      department: { update: deptUpdate },
      $queryRaw: vi.fn(async () => []),
    });

    await repo.updateEmployee(TENANT_ID, EMP_ID, { fullNameEn: 'Updated' });
    await repo.updateBranch(
      TENANT_ID,
      '22222222-2222-4222-8222-222222222222',
      { branchName: 'HQ 2' },
    );
    await repo.updateDepartment(
      TENANT_ID,
      '33333333-3333-4333-8333-333333333333',
      { deptName: 'Ops 2' },
    );

    expect(empUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { employeeId: EMP_ID, tenantId: TENANT_ID },
      }),
    );
    expect(branchUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          branchId: '22222222-2222-4222-8222-222222222222',
          tenantId: TENANT_ID,
        },
      }),
    );
    expect(deptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          departmentId: '33333333-3333-4333-8333-333333333333',
          tenantId: TENANT_ID,
        },
      }),
    );
  });

  it('rejects calendar rollover asOfDate and negative balanceDays in saveOpeningBalances', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const repo = buildRepoWithMockTx({
      employee: {
        findFirst: vi.fn(async () => ({ employeeId: EMP_ID })),
        update: vi.fn(async () => ({
          employeeId: EMP_ID,
          createdAt: now,
          updatedAt: now,
        })),
      },
      leaveType: {
        findMany: vi.fn(async () => [{ leaveTypeId: 'lt-1', code: 'AL' }]),
      },
      leaveBalance: { upsert: vi.fn() },
    });

    await expect(
      repo.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 10,
        openingLeaveBalances: [
          { leaveTypeCode: 'AL', balanceDays: 5, asOfDate: '2026-02-31' },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      repo.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 10,
        openingLeaveBalances: [
          { leaveTypeCode: 'AL', balanceDays: -2, asOfDate: '2026-01-01' },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects prototype-pollution keys in JSONB DTO schemas', async () => {
    const {
      safeJsonObjectSchema,
      updateTenantSchema,
      updateBranchSchema,
      updateEmployeeSchema,
      saveOpeningBalancesSchema,
    } = await import('../../api/dto/core-hr.dto');

    const polluted = JSON.parse('{"__proto__":{"isAdmin":true}}');
    expect(safeJsonObjectSchema.safeParse(polluted).success).toBe(false);
    expect(
      safeJsonObjectSchema.safeParse({ nested: { constructor: {} } }).success,
    ).toBe(false);
    expect(
      safeJsonObjectSchema.safeParse({ prototype: { x: 1 } }).success,
    ).toBe(false);
    expect(
      updateTenantSchema.safeParse({ retentionPolicyJson: polluted }).success,
    ).toBe(false);
    expect(
      updateBranchSchema.safeParse({ geofencePolygon: polluted }).success,
    ).toBe(false);
    expect(
      updateEmployeeSchema.safeParse({ customFields: polluted }).success,
    ).toBe(false);
    expect(
      saveOpeningBalancesSchema.safeParse({
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: Number.NaN,
        openingLeaveBalances: [],
      }).success,
    ).toBe(false);
    expect(
      saveOpeningBalancesSchema.safeParse({
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 10,
        openingLeaveBalances: [
          { leaveTypeCode: '=SUM(A1)', balanceDays: 5, asOfDate: '2026-01-01' },
        ],
      }).success,
    ).toBe(false);
  });

  it('writes WORM audit logs inside runInTenantTransaction via writeAuditLog', async () => {
    const createSpy = vi.fn(async () => ({
      auditId: '99999999-9999-4999-8999-999999999999',
    }));
    const repo = buildRepoWithMockTx({
      wormAuditLog: { create: createSpy },
    });

    const auditId = await repo.writeAuditLog({
      tenantId: TENANT_ID,
      actorUserId: '55555555-5555-4555-8555-555555555555',
      action: 'EMPLOYEE_UPDATED',
      entityType: 'Employee',
      entityId: EMP_ID,
      summaryEn: 'Updated employee',
      beforeAfterJson: { after: { status: 'ACTIVE' } },
    });

    expect(auditId).toBe('99999999-9999-4999-8999-999999999999');
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          actorUserId: '55555555-5555-4555-8555-555555555555',
          actorKind: 'HUMAN',
          action: 'EMPLOYEE_UPDATED',
          entityType: 'Employee',
          entityId: EMP_ID,
        }),
      }),
    );
  });

  it('enforces defense-in-depth anti-self-offboarding in executeOffboardingBundle (CHR-03)', async () => {
    const actorUserId = '55555555-5555-4555-8555-555555555555';
    const repo = buildRepoWithMockTx({
      employee: {
        findFirst: vi.fn(async () => ({
          employeeId: EMP_ID,
          employeeCode: 'JL-001',
          userId: actorUserId,
          status: 'ACTIVE',
        })),
      },
    });

    await expect(
      repo.executeOffboardingBundle({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        terminationDate: new Date('2026-12-31T00:00:00.000Z'),
        departureReason: 'RESIGNATION',
        actorUserId,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('checks duplicate employeeCode case-insensitively and maps Prisma P2002 to ConflictException on CSV import', async () => {
    const findMany = vi
      .fn()
      .mockResolvedValueOnce([{ employeeCode: 'jl-101' }])
      .mockResolvedValueOnce([]);
    const p2002Err = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed',
      { code: 'P2002', clientVersion: '6.6.0' },
    );
    const repo = buildRepoWithMockTx({
      employee: {
        findMany,
        create: vi.fn().mockRejectedValue(p2002Err),
      },
    });

    const row = {
      employee: {
        tenantId: TENANT_ID,
        branchId: '22222222-2222-4222-8222-222222222222',
        departmentId: '33333333-3333-4333-8333-333333333333',
        employeeCode: 'JL-101',
        fullNameEn: 'Sok Dara',
        fullNameKh: 'សុខ ដារ៉ា',
        hireDate: new Date('2026-01-01T00:00:00.000Z'),
      },
      contract: {
        tenantId: TENANT_ID,
        contractType: 'UDC' as const,
        payBasis: 'MONTHLY_FIXED' as const,
        baseSalaryEnc: 'v2:iv:tag:ct',
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
      },
    };

    await expect(
      repo.importEmployeesWithContractsAtomic(
        TENANT_ID,
        [row],
        '55555555-5555-4555-8555-555555555555',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      repo.importEmployeesWithContractsAtomic(
        TENANT_ID,
        [row],
        '55555555-5555-4555-8555-555555555555',
      ),
    ).rejects.toThrow(ConflictException);

    await expect(
      repo.importEmployeesWithContractsAtomic(
        TENANT_ID,
        [],
        '55555555-5555-4555-8555-555555555555',
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('blocks offboarding the sole active OWNER with LAST_OWNER_LOCKOUT, zero mutations, and WORM security log', async () => {
    const ownerUserId = '55555555-5555-4555-8555-555555555501';
    const hrActorUserId = '55555555-5555-4555-8555-555555555502';
    const employeeUpdate = vi.fn();
    const contractUpdateMany = vi.fn();
    const membershipUpdateMany = vi.fn();
    const auditCreate = vi.fn(async () => ({
      auditId: '99999999-9999-4999-8999-999999999901',
    }));

    const repo = buildRepoWithMockTx({
      employee: {
        findFirst: vi.fn(async () => ({
          employeeId: EMP_ID,
          employeeCode: 'JL-OWNER-1',
          userId: ownerUserId,
          status: 'ACTIVE',
        })),
        update: employeeUpdate,
      },
      $queryRaw: vi.fn(async () => [{ userId: ownerUserId }]),
      employmentContract: { updateMany: contractUpdateMany },
      tenantMembership: { updateMany: membershipUpdateMany },
      wormAuditLog: { create: auditCreate },
    });

    await expect(
      repo.executeOffboardingBundle({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        terminationDate: new Date('2026-12-31T00:00:00.000Z'),
        departureReason: 'RESIGNATION',
        actorUserId: hrActorUserId,
      }),
    ).rejects.toThrow(/LAST_OWNER_LOCKOUT/);

    expect(employeeUpdate).not.toHaveBeenCalled();
    expect(contractUpdateMany).not.toHaveBeenCalled();
    expect(membershipUpdateMany).not.toHaveBeenCalled();
    expect(auditCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          actorUserId: hrActorUserId,
          action: 'EMPLOYEE_OFFBOARD_LAST_OWNER_DENIED',
          entityType: 'Employee',
          entityId: EMP_ID,
        }),
      }),
    );
  });

  it('allows offboarding an OWNER when at least one other active OWNER remains in tenant', async () => {
    const owner1UserId = '55555555-5555-4555-8555-555555555501';
    const owner2UserId = '55555555-5555-4555-8555-555555555502';
    const hrActorUserId = '55555555-5555-4555-8555-555555555503';

    const repo = buildRepoWithMockTx({
        employee: {
          findFirst: vi.fn(async () => ({
            employeeId: EMP_ID,
            employeeCode: 'JL-OWNER-1',
            userId: owner1UserId,
            status: 'ACTIVE',
          })),
          update: vi.fn(async () => ({
            employeeId: EMP_ID,
            userId: owner1UserId,
            devicePin: null,
            status: 'TERMINATED',
          })),
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        $queryRaw: vi.fn(async () => [
          { userId: owner1UserId },
          { userId: owner2UserId },
        ]),
        employmentContract: {
          updateMany: vi.fn(async () => ({ count: 1 })),
        },
        employeeDeviceEnrollment: {
          updateMany: vi.fn(async () => ({ count: 0 })),
        },
        tenantMembership: {
          updateMany: vi.fn(async () => ({ count: 1 })),
          count: vi.fn(async () => 0),
        },
        userSession: {
          updateMany: vi.fn(async () => ({ count: 1 })),
        },
        userAccount: {
          update: vi.fn(async () => ({ userId: owner1UserId })),
        },
        wormAuditLog: {
          create: vi.fn(async () => ({
            auditId: '99999999-9999-4999-8999-999999999902',
          })),
        },
      });

      const result = await repo.executeOffboardingBundle({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        terminationDate: new Date('2026-12-31T00:00:00.000Z'),
        departureReason: 'RESIGNATION',
        actorUserId: hrActorUserId,
      });

      expect(result.status).toBe('TERMINATED');
      expect(result.userAccountDeactivated).toBe(true);
      expect(result.contractsClosedCount).toBe(1);
      expect(result.auditId).toBe('99999999-9999-4999-8999-999999999902');
  });

  it('persists defaultRoleId, defaultApproverRef, version on Department and checks roleExistsInTenant', async () => {
    const now = new Date('2026-01-01T00:00:00.000Z');
    const roleId = '88888888-8888-4888-8888-888888888881';
    const deptId = '33333333-3333-4333-8333-333333333333';
    const deptCreate = vi.fn(async () => ({
      departmentId: deptId,
      tenantId: TENANT_ID,
      branchId: null,
      parentDeptId: null,
      deptName: 'Payroll',
      costCenterCode: 'CC-PAY',
      defaultRoleId: roleId,
      defaultApproverRef: 'ROLE:PAYROLL_LEAD',
      version: 1,
      createdAt: now,
      updatedAt: now,
    }));
    const deptUpdate = vi.fn(async () => ({
      departmentId: deptId,
      tenantId: TENANT_ID,
      branchId: null,
      parentDeptId: null,
      deptName: 'Payroll',
      costCenterCode: 'CC-PAY',
      defaultRoleId: null,
      defaultApproverRef: null,
      version: 2,
      createdAt: now,
      updatedAt: now,
    }));
    const roleFindFirst = vi
      .fn()
      .mockResolvedValueOnce({ roleId })
      .mockResolvedValueOnce(null);

    const repo = buildRepoWithMockTx({
      department: { create: deptCreate, update: deptUpdate },
      role: { findFirst: roleFindFirst },
    });

    const created = await repo.createDepartment({
      tenantId: TENANT_ID,
      deptName: 'Payroll',
      costCenterCode: 'CC-PAY',
      defaultRoleId: roleId,
      defaultApproverRef: 'ROLE:PAYROLL_LEAD',
    });
    expect(created.defaultRoleId).toBe(roleId);
    expect(created.defaultApproverRef).toBe('ROLE:PAYROLL_LEAD');
    expect(created.version).toBe(1);

    const updated = await repo.updateDepartment(TENANT_ID, deptId, {
      defaultRoleId: null,
      defaultApproverRef: null,
    });
    expect(updated.defaultRoleId).toBeNull();
    expect(updated.defaultApproverRef).toBeNull();
    expect(updated.version).toBe(2);
    expect(deptUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          defaultRoleId: null,
          defaultApproverRef: null,
          version: { increment: 1 },
        }),
      }),
    );

    expect(await repo.roleExistsInTenant(TENANT_ID, roleId)).toBe(true);
    expect(await repo.roleExistsInTenant(TENANT_ID, 'missing-role')).toBe(
      false,
    );
  });

  it('applies multi-branch, multi-department (with includeSubDepts expansion), empty-array fail-closed, and teamManagerEmployeeId filters in listEmployees', async () => {
    const BRANCH_1 = '22222222-2222-4222-8222-222222222221';
    const BRANCH_2 = '22222222-2222-4222-8222-222222222222';
    const DEPT_ROOT = '33333333-3333-4333-8333-333333333331';
    const DEPT_CHILD = '33333333-3333-4333-8333-333333333332';
    const DEPT_GRANDCHILD = '33333333-3333-4333-8333-333333333333';

    const empFindMany = vi.fn().mockResolvedValue([]);
    const deptFindMany = vi.fn().mockResolvedValue([
      { departmentId: DEPT_ROOT, parentDeptId: null },
      { departmentId: DEPT_CHILD, parentDeptId: DEPT_ROOT },
      { departmentId: DEPT_GRANDCHILD, parentDeptId: DEPT_CHILD },
    ]);
    const repo = buildRepoWithMockTx({
      employee: { findMany: empFindMany },
      department: { findMany: deptFindMany },
    });

    await repo.listEmployees(TENANT_ID, {
      branchIds: [BRANCH_1, BRANCH_2],
      departmentIds: [DEPT_ROOT],
      includeSubDepts: true,
      teamManagerEmployeeId: EMP_ID,
      q: 'Sok',
    });

    expect(empFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT_ID,
          branchId: { in: [BRANCH_1, BRANCH_2] },
          departmentId: { in: [DEPT_ROOT, DEPT_CHILD, DEPT_GRANDCHILD] },
          AND: [
            {
              OR: [{ managerId: EMP_ID }, { employeeId: EMP_ID }],
            },
          ],
          OR: expect.any(Array),
        }),
      }),
    );

    // Empty scopeBindings array fails closed with `{ in: [] }`
    await repo.listEmployees(TENANT_ID, { branchIds: [] });
    expect(empFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId: { in: [] },
        }),
      }),
    );
  });
});
