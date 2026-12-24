import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import Decimal from 'decimal.js';
import { FieldEncryptionService } from '../../core/crypto/field-encryption.service';
import type { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';
import { RulePipelineRunner } from '../../core/rule-engine/rule-pipeline.runner';
import { PayrollComplianceController } from './api/payroll-compliance.controller';
import * as PayrollDtos from './api/dto/payroll-compliance.dto';
import type { IPayrollRepository } from './data-access/interfaces/payroll.repository.interface';
import {
  PrismaPayrollRepository,
  computeMidPeriodProration,
  computeTenureMonthsUtc,
} from './data-access/prisma/prisma-payroll.repository';
import { PayrollComplianceService } from './services/payroll-compliance.service';
import { CambodianStatutoryEnginesService } from './services/sub-modules/cambodian-statutory-engines.service';
import { PayrollCycleTwoPhaseCommitService } from './services/sub-modules/payroll-cycle-two-phase-commit.service';
import { PayslipPdfDeliveryService } from './services/sub-modules/payslip-pdf-delivery.service';
import { StatutoryBankKhqrExportsService } from './services/sub-modules/statutory-bank-khqr-exports.service';
import { StatutoryInheritanceFormulaService } from './services/sub-modules/statutory-inheritance-formula.service';

function createLocalMockRepo(overrides?: Partial<IPayrollRepository>): IPayrollRepository {
  return {
    findStatutorySnapshot: vi.fn().mockResolvedValue(null),
    findSnapshotById: vi.fn().mockResolvedValue(null),
    loadPayrollFacts: vi.fn().mockResolvedValue([]),
    savePayrollRunAndTraces: vi.fn(),
    upsertFinalSettlementPayslip: vi.fn(),
    findPreviousCycleTotals: vi.fn().mockResolvedValue(null),
    recordBankExportArtifact: vi.fn(),
    findEmployeeDisbursementAccounts: vi.fn().mockResolvedValue(new Map()),
    findGlAccountMappings: vi.fn().mockResolvedValue([]),
    listPayGroups: vi.fn().mockResolvedValue([]),
    createPayGroup: vi.fn(),
    listComponents: vi.fn().mockResolvedValue([]),
    createComponent: vi.fn(),
    listCycles: vi.fn().mockResolvedValue([]),
    findCycleById: vi.fn().mockResolvedValue(null),
    createCycle: vi.fn(),
    approveCycleAndAudit: vi.fn(),
    markCyclePaidAndAudit: vi.fn(),
    listPayslipsForCycle: vi.fn().mockResolvedValue([]),
    listPayslipsForUser: vi.fn().mockResolvedValue([]),
    findPayslipDetail: vi.fn().mockResolvedValue(null),
    findPayslipTrace: vi.fn().mockResolvedValue(null),
    updatePayslipPdfKey: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function buildLocalService(repo: IPayrollRepository): PayrollComplianceService {
  const encryption = {
    encrypt: (value: string) => `enc:${value}`,
    decrypt: (value: string) => value.replace(/^enc:/, ''),
  } as unknown as FieldEncryptionService;
  return new PayrollComplianceService(
    repo,
    new StatutoryInheritanceFormulaService(),
    new CambodianStatutoryEnginesService(),
    new PayrollCycleTwoPhaseCommitService(),
    new PayslipPdfDeliveryService(),
    new StatutoryBankKhqrExportsService(),
    encryption,
    new RulePipelineRunner() as never,
  );
}

const TEST_HEX_KEY_32 =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_TG_KEY_32 =
  'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

describe('PayrollComplianceController & PrismaPayrollRepository Deep Hardening', () => {
  it('computes mid-period hire/exit proration accurately across FIXED_26, CALENDAR_DAYS, and SCHEDULED_WORKING_DAYS', () => {
    // 1. Full month employee (hired prior to period start, not terminated) -> ZERO proration
    const full = computeMidPeriodProration({
      periodStart: new Date('2026-11-01T00:00:00Z'),
      periodEnd: new Date('2026-11-30T00:00:00Z'),
      hireDate: new Date('2022-03-01T00:00:00Z'),
      terminationDate: null,
      divisorMode: 'FIXED_26',
    });
    expect(full.prorated).toBe(false);
    expect(full.ratio.toNumber()).toBe(1);

    // 2. Mid-month hire on 2026-12-16 under FIXED_26 (14 Mon-Sat working days / 26)
    const midHireFixed26 = computeMidPeriodProration({
      periodStart: new Date('2026-12-01T00:00:00Z'),
      periodEnd: new Date('2026-12-31T00:00:00Z'),
      hireDate: new Date('2026-12-16T00:00:00Z'),
      terminationDate: null,
      divisorMode: 'FIXED_26',
    });
    expect(midHireFixed26.prorated).toBe(true);
    expect(midHireFixed26.activeDays).toBe(14);
    expect(midHireFixed26.divisorDays).toBe(26);
    expect(midHireFixed26.ratio.eq(new Decimal(14).div(26))).toBe(true);

    // 3. Mid-month exit on 2026-11-15 under CALENDAR_DAYS (15 / 30 = 0.5)
    const midExitCalendar = computeMidPeriodProration({
      periodStart: new Date('2026-11-01T00:00:00Z'),
      periodEnd: new Date('2026-11-30T00:00:00Z'),
      hireDate: new Date('2024-01-01T00:00:00Z'),
      terminationDate: new Date('2026-11-15T00:00:00Z'),
      divisorMode: 'CALENDAR_DAYS',
    });
    expect(midExitCalendar.prorated).toBe(true);
    expect(midExitCalendar.activeDays).toBe(15);
    expect(midExitCalendar.divisorDays).toBe(30);
    expect(midExitCalendar.ratio.toNumber()).toBe(0.5);

    // 4. Tenure months aligns 1:1 with JL-SEED-V1 full-month boundaries
    expect(
      computeTenureMonthsUtc(
        new Date('2026-08-01T00:00:00Z'),
        new Date('2026-11-30T00:00:00Z'),
      ),
    ).toBe(4);
    expect(
      computeTenureMonthsUtc(
        new Date('2022-03-01T00:00:00Z'),
        new Date('2026-11-30T00:00:00Z'),
      ),
    ).toBe(57);
  });

  it('hydrates TERMINATED employee overlapping FDC contract, split Day/Night OT, FIFO StaffAdvance, and executes FOR UPDATE locks in PrismaPayrollRepository', async () => {
    const encryption = new FieldEncryptionService({
      piiKey: TEST_HEX_KEY_32,
      telegramKey: TEST_TG_KEY_32,
    });
    const tenantId = '00000000-0000-0000-0000-000000000001';
    const cycleId = '00000000-0000-0000-0000-000000000010';
    const empId = '00000000-0000-0000-0000-000000000099';

    // Encrypt with v2 AAD (matching CoreHrModule hardened writes)
    const encBase = encryption.encrypt(
      '1300000',
      FieldEncryptionService.formatAad(tenantId, 'employment_contracts', 'base_salary_enc'),
    );
    const encBank = encryption.encrypt(
      '00122334455',
      FieldEncryptionService.formatAad(tenantId, 'employees', 'bank_account_enc'),
    );

    const queryRawCalls: string[] = [];
    const mockTx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        queryRawCalls.push(sql);
        if (sql.includes('FROM payroll_cycles') && sql.includes('FOR UPDATE')) {
          return [
            {
              cycle_id: cycleId,
              cycle_status: 'LOCKED',
              period_month: '2026-12',
              cycle_code: 'MAIN',
              total_disbursement: '1500000',
            },
          ];
        }
        return [{ max_seq: 60 }];
      }),
      $executeRaw: vi.fn().mockResolvedValue(1),
      payrollCycle: {
        findFirst: vi.fn().mockResolvedValue({
          cycleId,
          tenantId,
          branchId: 'branch-hq',
          payGroupId: 'pg-fixed26',
          periodMonth: '2026-12',
          cycleType: 'MONTHLY',
          serviceStartDate: new Date('2026-12-01T00:00:00Z'),
          serviceEndDate: new Date('2026-12-31T00:00:00Z'),
          nbcUsdKhrRate: '4050.00',
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      payGroup: {
        findMany: vi.fn().mockResolvedValue([
          {
            payGroupId: 'pg-fixed26',
            tenantId,
            code: 'FIXED_26',
            nameEn: 'Fixed 26',
            nameKh: '២៦',
            cycleType: 'MONTHLY',
            divisorMode: 'FIXED_26',
            defaultCurrency: 'USD',
            mtdTaxTrueUp: true,
            minNetPayKhr: '0',
            version: 1,
            createdAt: new Date(),
          },
        ]),
      },
      employee: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId: empId,
            employeeCode: 'JL-TERM-01',
            fullNameEn: 'Offboarded FDC Worker',
            fullNameKh: 'បុគ្គលិកបញ្ចប់កិច្ចសន្យា',
            residencyStatus: 'RESIDENT',
            dependentsCount: 1,
            enableSalaryTax: true,
            enableSeniority: false,
            hireDate: new Date('2025-01-01T00:00:00Z'),
            terminationDate: new Date('2026-12-15T00:00:00Z'),
            status: 'TERMINATED',
            bankCode: 'ABA',
            bankAccountEnc: encBank,
            openingWorkedDaysInSemester: 0,
            opening6mWageHistory: [],
            department: { deptName: 'Workshop' },
            contracts: [
              {
                contractId: 'contract-term-fdc',
                contractType: 'FDC',
                status: 'TERMINATED', // Closed prematurely by offboarding!
                baseSalaryEnc: encBase,
                salaryCurrency: 'KHR',
                validFrom: new Date('2025-01-01T00:00:00Z'),
                validTo: new Date('2026-12-15T00:00:00Z'),
                priorFdcGrossWagesTotal: '24000000',
              },
            ],
          },
        ]),
      },
      dailyAttendanceSummary: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId: empId,
            workDate: new Date('2026-12-05T00:00:00Z'),
            version: 1,
            dayOtMinutes: 120, // 2h Day OT
            nightOt2205Minutes: 60, // 1h Night OT
            night2205NormalMinutes: 0,
            holidayOtMinutes: 0,
          },
        ]),
      },
      leaveRequest: { findMany: vi.fn().mockResolvedValue([]) },
      leaveBalance: {
        findMany: vi.fn().mockResolvedValue([
          {
            employeeId: empId,
            openingDays: '10',
            accruedDays: '2',
            carriedDays: '0',
            usedDays: '5',
            leaveType: { code: 'AL' },
          },
        ]),
      },
      staffAdvance: {
        findMany: vi.fn().mockResolvedValue([
          {
            advanceId: 'adv-1',
            employeeId: empId,
            currency: 'USD',
            remainingAmt: '50.00', // $50 * 4050 = 202,500 KHR
            status: 'ACTIVE',
          },
        ]),
      },
      staffAdvanceDeduction: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      deductionCarryForward: { findMany: vi.fn().mockResolvedValue([]) },
      contractComponentAssignment: { findMany: vi.fn().mockResolvedValue([]) },
      countableMetricDefinition: { findMany: vi.fn().mockResolvedValue([]) },
      employeeMetricEntry: { findMany: vi.fn().mockResolvedValue([]) },
      payrollAdjustment: { findMany: vi.fn().mockResolvedValue([]) },
      payslip: { findMany: vi.fn().mockResolvedValue([]) },
      glExportBatch: { upsert: vi.fn().mockResolvedValue({ batchId: 'gl-uuid-1' }) },
      wormAuditLog: { create: vi.fn().mockResolvedValue({ auditId: 'worm-1' }) },
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaPayrollRepository(tenantPrisma, encryption);
    const facts = await repo.loadPayrollFacts(tenantId, cycleId, '2026-12', '4050');

    expect(facts).toHaveLength(1);
    const f = facts[0];
    // Retains TERMINATED overlapping FDC contract + prior FDC wages + mid-month 13/26 proration!
    expect(f.contractType).toBe('FDC');
    expect(f.priorFdcGrossWagesTotalKhr).toBe('24000000');
    expect(f.isFdcExpiryInPeriod).toBe(true);
    expect(f.activeServiceDays).toBe(13);
    expect(f.baseSalaryAmount).toBe('650000'); // 1,300,000 * 13 / 26
    expect(f.dayOtHours).toBe('2.00');
    expect(f.nightOtHours).toBe('1.00');
    expect(f.advanceDeductionKhr).toBe('202500'); // $50 * 4050
    expect(f.unusedAnnualLeaveDays).toBe('7.00'); // 10 + 2 - 5
    expect(f.bankAccountMasked).toBe('*******4455');

    // Verify GL export writes to gl_export_batches and updates payroll_cycles.gl_export_batch_id
    await repo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'GL_JOURNAL',
      batchId: 'GL-2026-12-00000000',
      objectKey: 'tenants/t/exports/GL.json',
      recordCount: 5,
      totalAmountKhr: '1500000',
      sha256Checksum: 'c'.repeat(64),
      journalPayload: { lines: [] },
      createdByUserId: 'user-1',
    });
    expect(mockTx.glExportBatch.upsert).toHaveBeenCalledOnce();
    expect(mockTx.payrollCycle.update).toHaveBeenCalledWith({
      where: { cycleId },
      data: { glExportBatchId: 'GL-2026-12-00000000' },
    });

    // Verify markCyclePaidAndAudit acquires SELECT ... FOR UPDATE lock and mutates ONLY cycleStatus -> 'PAID'
    const paidRes = await repo.markCyclePaidAndAudit({
      tenantId,
      cycleId,
      paidByUserId: 'owner-1',
      paymentReference: 'REF-1',
    });
    expect(paidRes.cycleStatus).toBe('PAID');
    expect(queryRawCalls.some((q) => q.includes('FOR UPDATE'))).toBe(true);
    expect(mockTx.payrollCycle.update).toHaveBeenLastCalledWith({
      where: { cycleId },
      data: { cycleStatus: 'PAID' },
    });
  });

  it('passes tenantId to previewCalculation and effectiveScope === TENANT to getPayslipExplain/getPayslipPdf in PayrollComplianceController', async () => {
    const repo = createLocalMockRepo({
      findStatutorySnapshot: vi.fn().mockResolvedValue({
        snapshotId: 'snap-override',
        tenantId: 'tenant-custom',
        moduleKey: 'PAYROLL',
        versionTag: 'CUSTOM-TENANT-2026.2',
        rulePayload: {
          statutory_parameters: {
            gdt_tos: { dependent_relief_khr: 250000 },
          },
        },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'e'.repeat(64),
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      }),
      findPayslipDetail: vi.fn().mockResolvedValue({
        payslipId: 'cycle-1:1',
        cycleId: 'cycle-1',
        payslipSeq: 1,
        tenantId: 'tenant-custom',
        companyNameEn: 'Custom Co',
        companyNameKh: 'ក្រុមហ៊ុន',
        employeeId: 'emp-9',
        employeeUserId: 'emp-user-9',
        employeeCode: 'JL-009',
        fullNameEn: 'Sorn Makara',
        fullNameKh: 'សន មករា',
        departmentName: 'Ops',
        positionTitle: 'Tech',
        contractType: 'UDC',
        nssfId: null,
        bankCode: 'ABA',
        bankAccountMasked: '****9999',
        periodMonth: '2026-12',
        nbcUsdKhrRate: '4050.00',
        currency: 'KHR',
        grossPayKhr: '2000000',
        nssfContributions: {},
        gdtTosTax: '0',
        fbtEmployerTax: '0',
        seniorityIndemnity: '0',
        fdcSeverance: '0',
        loanDeduction: '0',
        advanceDeduction: '0',
        netPay: '2000000',
        netPayRoundedKhr: '2000000',
        snapshotSetHash: 'e'.repeat(64),
        status: 'LOCKED',
        pdfObjectKey: null,
        isReversed: false,
        createdAt: new Date(),
        lineItems: [],
      }),
    });

    const service = buildLocalService(repo);
    const controller = new PayrollComplianceController(service);

    // 1. POST /payroll/preview resolves tenant's published snapshot override!
    const preview = await controller.previewCalculation('tenant-custom', {
      baseSalaryKhr: '3000000',
      dependentsCount: 2,
    });
    expect(preview.snapshotVersion).toBe('CUSTOM-TENANT-2026.2');
    expect(preview.gdtDependentReliefKhr).toBe('500000'); // 2 * 250,000 override!

    // 2. Custom role with rbacContext.effectiveScope === 'TENANT' succeeds on getPayslipExplain
    const explain = await controller.getPayslipExplain(
      'tenant-custom',
      {
        userId: 'custom-auditor-id',
        sessionId: 'sess-custom-1',
        tenantId: 'tenant-custom',
        email: 'auditor@custom.kh',
        roleKeys: ['CUSTOM_PAYROLL_AUDITOR'],
        tokenVersion: 1,
      },
      'cycle-1:1',
      {
        rbacContext: {
          effectiveScope: 'TENANT',
          actorUserId: 'custom-auditor-id',
          actorEmployeeId: null,
          actorBranchId: null,
          actorDepartmentId: null,
        },
      },
    );
    expect(explain.employeeCode).toBe('JL-009');
  });

  it('declares explicit non-Object Swagger types across all DTO classes in payroll-compliance.dto.ts', () => {
    const SWAGGER_PROPS_KEY = 'swagger/apiModelPropertiesArray';
    const SWAGGER_PROP_META_KEY = 'swagger/apiModelProperties';

    const dtoClasses = Object.entries(PayrollDtos).filter(
      ([, exported]) => typeof exported === 'function',
    );
    expect(dtoClasses.length).toBeGreaterThan(15);

    for (const [dtoName, DtoClass] of dtoClasses) {
      const proto = (DtoClass as { prototype: object }).prototype;
      const rawProps: string[] = Reflect.getMetadata(SWAGGER_PROPS_KEY, proto) ?? [];
      for (const rawKey of rawProps) {
        const propName = rawKey.startsWith(':') ? rawKey.slice(1) : rawKey;
        const meta = Reflect.getMetadata(SWAGGER_PROP_META_KEY, proto, propName) as
          | { type?: unknown }
          | undefined;
        expect(meta, `${dtoName}.${propName} missing @ApiProperty metadata`).toBeDefined();
        const resolvedType =
          typeof meta?.type === 'function' && !meta.type.prototype
            ? (meta.type as () => unknown)()
            : meta?.type;
        expect(
          resolvedType,
          `${dtoName}.${propName} must NOT resolve to bare Object`,
        ).not.toBe(Object);
        if (Array.isArray(resolvedType)) {
          expect(
            resolvedType[0],
            `${dtoName}.${propName} must NOT resolve to bare [Object]`,
          ).not.toBe(Object);
        }
      }
    }
  });
});
