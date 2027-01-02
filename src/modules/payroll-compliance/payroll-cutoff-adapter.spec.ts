import { ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { createUnitOfWork } from '../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  REDACTED_SENSITIVE_MARKER,
} from '../../core/approvals';
import { PrismaPayrollRepository } from './data-access/prisma/prisma-payroll.repository';
import { PayrollApprovalAdapterService } from './services/sub-modules/payroll-approval-adapter.service';
import type {
  IPayrollRepository,
  PayrollCycleSummary,
  PayslipDetailRecord,
} from './data-access/interfaces/payroll.repository.interface';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const CYCLE_ID = '22222222-2222-4222-8222-222222222222';
const NEXT_CYCLE_ID = '33333333-3333-4333-8333-333333333333';
const PREPARER_ID = '44444444-4444-4444-8444-444444444444';
const APPROVER_ID = '55555555-5555-4555-8555-555555555555';
const PAY_GROUP_ID = '66666666-6666-4666-8666-666666666666';
const EMP_1 = '77777777-7777-4777-8777-777777777771';
const EMP_2 = '77777777-7777-4777-8777-777777777772';
const WORKFLOW_ID = '88888888-8888-4888-8888-888888888888';

function createMockFieldEncryption() {
  return {
    encrypt: vi.fn((val: string) => `enc:${val}`),
    decrypt: vi.fn((val: string) => val.replace(/^enc:/, '')),
  };
}

function makeCycle(overrides: Partial<PayrollCycleSummary> = {}): PayrollCycleSummary {
  return {
    cycleId: CYCLE_ID,
    tenantId: TENANT_ID,
    branchId: null,
    payGroupId: PAY_GROUP_ID,
    snapshotId: '99999999-9999-4999-8999-999999999999',
    periodMonth: '2026-12',
    cycleCode: '2026-12-MAIN',
    cycleType: 'MONTHLY',
    payCycleDays: 31,
    serviceStartDate: new Date('2026-12-01T00:00:00.000Z'),
    serviceEndDate: new Date('2026-12-31T00:00:00.000Z'),
    nbcUsdKhrRate: '4100',
    cycleStatus: 'CALCULATED',
    totalDisbursement: '8200000',
    preparerId: PREPARER_ID,
    approverId: null,
    glExportBatchId: null,
    lockedAt: null,
    createdAt: new Date('2026-12-28T00:00:00.000Z'),
    updatedAt: new Date('2026-12-28T00:00:00.000Z'),
    payslipCount: 2,
    ...overrides,
  };
}

function makePayslip(seq: number, grossKhr: string, netKhr: string, taxKhr: string): PayslipDetailRecord {
  return {
    payslipId: `${CYCLE_ID}:${seq}`,
    cycleId: CYCLE_ID,
    payslipSeq: seq,
    tenantId: TENANT_ID,
    companyNameEn: 'JL Enterprise',
    companyNameKh: 'សិប្បកម្ម ជេអិល',
    employeeId: seq === 1 ? EMP_1 : EMP_2,
    employeeUserId: null,
    employeeCode: `EMP-00${seq}`,
    fullNameEn: `Worker ${seq}`,
    fullNameKh: `កម្មករ ${seq}`,
    departmentName: 'Production',
    positionTitle: 'Operator',
    contractType: 'UDC',
    nssfId: null,
    bankCode: 'ABA',
    bankAccountMasked: '****1234',
    periodMonth: '2026-12',
    nbcUsdKhrRate: '4100',
    currency: 'KHR',
    grossPayKhr: grossKhr,
    nssfContributions: { pensionEmployeeKhr: '80000' },
    gdtTosTax: taxKhr,
    fbtEmployerTax: '0',
    seniorityIndemnity: '0',
    fdcSeverance: '0',
    loanDeduction: '0',
    advanceDeduction: '0',
    netPay: netKhr,
    netPayRoundedKhr: netKhr,
    snapshotSetHash: 'a'.repeat(64),
    status: 'CALCULATED',
    pdfObjectKey: null,
    isReversed: false,
    createdAt: new Date('2026-12-28T00:00:00.000Z'),
    lineItems: [],
  };
}

describe('Payroll Cutoff Attendance Lock, Forward Adjustments & PayrollCycleApprovalAdapter', () => {
  it('atomically locks DailyAttendanceSummary & SavedDailySchedule rows scoped to cycle payGroup inside approveCycleAndAudit', async () => {
    const summaryUpdateMany = vi.fn().mockResolvedValue({ count: 52 });
    const scheduleUpdateMany = vi.fn().mockResolvedValue({ count: 52 });
    const wormCreate = vi.fn().mockResolvedValue({ auditId: 'audit-lock-1' });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          cycle_id: CYCLE_ID,
          cycle_status: 'CALCULATED',
          preparer_id: PREPARER_ID,
          service_start_date: new Date('2026-12-01T00:00:00.000Z'),
          service_end_date: new Date('2026-12-31T00:00:00.000Z'),
          pay_group_id: PAY_GROUP_ID,
          branch_id: null,
        },
      ]),
      employee: {
        findMany: vi.fn().mockResolvedValue([
          { employeeId: EMP_1 },
          { employeeId: EMP_2 },
        ]),
      },
      payrollCycle: { update: vi.fn().mockResolvedValue({}) },
      payslip: { updateMany: vi.fn().mockResolvedValue({ count: 2 }) },
      dailyAttendanceSummary: {
        findMany: vi.fn(),
        updateMany: summaryUpdateMany,
      },
      savedDailySchedule: {
        updateMany: scheduleUpdateMany,
      },
      wormAuditLog: { create: wormCreate },
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx)),
    };

    const repo = new PrismaPayrollRepository(
      tenantPrisma as never,
      createMockFieldEncryption() as never,
    );

    const res = await repo.approveCycleAndAudit({
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      approverId: APPROVER_ID,
      preparerId: PREPARER_ID,
      summaryEn: 'Lock Dec 2026 cycle',
    });

    expect(res.cycleStatus).toBe('LOCKED');
    expect(res.lockedAttendanceSummaryCount).toBe(52);
    expect(res.lockedDailyScheduleCount).toBe(52);

    expect(tx.employee.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, payGroupId: PAY_GROUP_ID },
      select: { employeeId: true },
    });
    expect(summaryUpdateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        workDate: {
          gte: new Date('2026-12-01T00:00:00.000Z'),
          lte: new Date('2026-12-31T00:00:00.000Z'),
        },
        lockedByCycleId: null,
        employeeId: { in: [EMP_1, EMP_2] },
      },
      data: {
        lockedByCycleId: CYCLE_ID,
        status: 'LOCKED',
      },
    });
    expect(scheduleUpdateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        workDate: {
          gte: new Date('2026-12-01T00:00:00.000Z'),
          lte: new Date('2026-12-31T00:00:00.000Z'),
        },
        lockedByCycleId: null,
        employeeId: { in: [EMP_1, EMP_2] },
      },
      data: expect.objectContaining({
        lockedByCycleId: CYCLE_ID,
        isLocked: true,
        lockedByUserId: APPROVER_ID,
      }),
    });
    expect(wormCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'PAYROLL_CYCLE_APPROVED_LOCKED',
          beforeAfterJson: expect.objectContaining({
            lockedAttendanceSummaryCount: 52,
            lockedDailyScheduleCount: 52,
          }),
        }),
      }),
    );
  });

  it('locks tenant-wide attendance summaries & schedules when cycle has no payGroupId or branchId restriction', async () => {
    const summaryUpdateMany = vi.fn().mockResolvedValue({ count: 120 });
    const scheduleUpdateMany = vi.fn().mockResolvedValue({ count: 120 });
    const tx = {
      payrollCycle: {
        findFirst: vi.fn().mockResolvedValue(
          makeCycle({ payGroupId: null, branchId: null }),
        ),
        update: vi.fn().mockResolvedValue({}),
      },
      payslip: { updateMany: vi.fn().mockResolvedValue({ count: 5 }) },
      employee: { findMany: vi.fn() },
      dailyAttendanceSummary: { findMany: vi.fn(), updateMany: summaryUpdateMany },
      savedDailySchedule: { updateMany: scheduleUpdateMany },
      wormAuditLog: { create: vi.fn().mockResolvedValue({ auditId: 'audit-2' }) },
    };

    const repo = new PrismaPayrollRepository(
      { runInTenantTransaction: vi.fn() } as never,
      createMockFieldEncryption() as never,
    );
    const uow = createUnitOfWork(TENANT_ID, tx);

    const res = await repo.approveCycleAndAuditInUow(uow, {
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      approverId: APPROVER_ID,
      preparerId: PREPARER_ID,
      summaryEn: 'Unrestricted lock',
    });

    expect(res.lockedAttendanceSummaryCount).toBe(120);
    expect(tx.employee.findMany).not.toHaveBeenCalled();
    const whereArg = summaryUpdateMany.mock.calls[0][0].where;
    expect(whereArg.employeeId).toBeUndefined();
    expect(whereArg.lockedByCycleId).toBeNull();
  });

  it('createForwardPayrollAdjustmentInUow routes delta to next open cycle without mutating LOCKED origin cycle and blocks LOCKED targets', async () => {
    const adjustmentCreate = vi.fn().mockResolvedValue({
      adjustmentId: 'adj-1',
      tenantId: TENANT_ID,
      employeeId: EMP_1,
      originCycleId: CYCLE_ID,
      targetCycleId: NEXT_CYCLE_ID,
      componentCode: 'LATE_LEAVE_DEDUCTION',
      deltaAmountKhr: '-150000',
      sourceType: 'LATE_LEAVE_POST_CUTOFF',
      diffJson: { leaveDays: 1 },
      status: 'APPROVED',
      approvalWorkflowId: WORKFLOW_ID,
      createdAt: new Date('2026-12-30T00:00:00.000Z'),
    });
    const cycleUpdate = vi.fn();
    const tx = {
      payrollCycle: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce(makeCycle({ cycleStatus: 'LOCKED' }))
          .mockResolvedValueOnce(
            makeCycle({
              cycleId: NEXT_CYCLE_ID,
              periodMonth: '2027-01',
              cycleStatus: 'DRAFT',
              serviceStartDate: new Date('2027-01-01T00:00:00.000Z'),
              serviceEndDate: new Date('2027-01-31T00:00:00.000Z'),
            }),
          ),
        update: cycleUpdate,
      },
      payrollAdjustment: { findMany: vi.fn(), create: adjustmentCreate },
      wormAuditLog: { create: vi.fn().mockResolvedValue({ auditId: 'audit-adj-1' }) },
    };

    const repo = new PrismaPayrollRepository(
      { runInTenantTransaction: vi.fn() } as never,
      createMockFieldEncryption() as never,
    );
    const uow = createUnitOfWork(TENANT_ID, tx);

    const created = await repo.createForwardPayrollAdjustmentInUow(uow, {
      tenantId: TENANT_ID,
      employeeId: EMP_1,
      originCycleId: CYCLE_ID,
      componentCode: 'LATE_LEAVE_DEDUCTION',
      deltaAmountKhr: '-150000.4',
      sourceType: 'LATE_LEAVE_POST_CUTOFF',
      diffJson: { leaveDays: 1 },
      actorUserId: APPROVER_ID,
      approvalWorkflowId: WORKFLOW_ID,
    });

    expect(created.targetCycleId).toBe(NEXT_CYCLE_ID);
    expect(created.deltaAmountKhr).toBe('-150000');
    expect(cycleUpdate).not.toHaveBeenCalled();

    // Explicit LOCKED targetCycleId must be rejected with 409
    tx.payrollCycle.findFirst
      .mockResolvedValueOnce(makeCycle({ cycleStatus: 'LOCKED' }))
      .mockResolvedValueOnce(makeCycle({ cycleId: NEXT_CYCLE_ID, cycleStatus: 'PAID' }));

    await expect(
      repo.createForwardPayrollAdjustmentInUow(uow, {
        tenantId: TENANT_ID,
        employeeId: EMP_1,
        originCycleId: CYCLE_ID,
        targetCycleId: NEXT_CYCLE_ID,
        componentCode: 'LATE_OT',
        deltaAmountKhr: '50000',
        sourceType: 'ATTENDANCE_POST_CUTOFF',
        diffJson: {},
        actorUserId: APPROVER_ID,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('registers PayrollCycleApprovalAdapter, enforces ADM-15 PII redaction in loadReviewContext, flags >15% variance, and commits idempotently on final approval', async () => {
    const registry = new ApprovalRegistryService();
    const approveCycleAndAuditInUow = vi.fn().mockResolvedValue({
      cycleId: CYCLE_ID,
      cycleStatus: 'LOCKED' as const,
      approverId: APPROVER_ID,
      lockedAt: new Date('2026-12-30T01:00:00.000Z'),
      auditId: 'audit-wf-1',
      lockedAttendanceSummaryCount: 40,
      lockedDailyScheduleCount: 40,
    });

    const mockRepo: Partial<IPayrollRepository> = {
      findCycleByIdInUow: vi.fn().mockResolvedValue(makeCycle()),
      listPayslipsForCycleInUow: vi.fn().mockResolvedValue([
        makePayslip(1, '5000000', '4600000', '320000'),
        makePayslip(2, '4000000', '3600000', '220000'),
      ]),
      findPreviousCycleTotalsInUow: vi.fn().mockResolvedValue({
        cycleId: 'prev-1',
        periodMonth: '2026-11',
        cycleCode: '2026-11-MAIN',
        totalDisbursement: '6000000',
        payslipCount: 2,
        totalGdtTosTax: '400000',
        totalSeniorityIndemnity: '0',
        totalFdcSeverance: '0',
      }),
      approveCycleAndAuditInUow,
    };

    const service = new PayrollApprovalAdapterService(
      mockRepo as IPayrollRepository,
      registry,
    );
    service.onModuleInit();

    expect(registry.getEntityAdapterByActionId('payroll.cycles.lock')).toBe(
      service.adapter,
    );

    const uow = createUnitOfWork(TENANT_ID, {});

    // Authorized reviewer sees USD & KHR totals + variance warning (+36.7% > 15%)
    const ctxAuthorized = await service.loadReviewContext(uow, TENANT_ID, CYCLE_ID, {
      hasIdentityBankingPii: true,
      hasCompensationPayrollPii: true,
    });
    expect(ctxAuthorized.deepLinkPath).toBe(`/payroll/cycles/${CYCLE_ID}`);
    expect(ctxAuthorized.warnings?.some((w) => w.includes('High payroll variance'))).toBe(true);
    expect(
      ctxAuthorized.metrics?.find((m) => m.labelEn === 'Total Net Disbursement')?.value,
    ).toContain('$2,000.00');

    // Reviewer lacking Compensation PII tier gets [REDACTED_SENSITIVE]
    const ctxRedacted = await service.loadReviewContext(uow, TENANT_ID, CYCLE_ID, {
      hasIdentityBankingPii: false,
      hasCompensationPayrollPii: false,
    });
    expect(
      ctxRedacted.metrics?.find((m) => m.labelEn === 'Total Net Disbursement')?.value,
    ).toBe(REDACTED_SENSITIVE_MARKER);
    expect(
      ctxRedacted.metrics?.find((m) => m.labelEn === 'Headcount')?.value,
    ).toBe('2 employees');

    // onFinalApproved locks atomically inside UOW
    const wf = {
      workflowId: WORKFLOW_ID,
      tenantId: TENANT_ID,
      actionKey: 'payroll.cycles.lock',
      targetEntityType: 'PayrollCycle',
      targetEntityId: CYCLE_ID,
      targetVersion: 1,
      requesterId: PREPARER_ID,
      currentStage: 1,
      totalStages: 1,
      decision: 'APPROVED',
    };
    const meta = {
      actorUserId: APPROVER_ID,
      channel: 'WEB',
      decidedAt: new Date(),
    };
    const res = await service.onFinalApproved(uow, wf, meta);
    expect(res.cycleStatus).toBe('LOCKED');
    expect(res.alreadyLocked).toBe(false);
    expect(res.lockedAttendanceSummaryCount).toBe(40);
    expect(approveCycleAndAuditInUow).toHaveBeenCalledTimes(1);

    // Idempotent reconciliation if cycle is already LOCKED
    (mockRepo.findCycleByIdInUow as ReturnType<typeof vi.fn>).mockResolvedValueOnce(
      makeCycle({ cycleStatus: 'LOCKED', approverId: APPROVER_ID, lockedAt: new Date() }),
    );
    const idempotentRes = await service.onFinalApproved(uow, wf, meta);
    expect(idempotentRes.alreadyLocked).toBe(true);
    expect(approveCycleAndAuditInUow).toHaveBeenCalledTimes(1);
  });
});
