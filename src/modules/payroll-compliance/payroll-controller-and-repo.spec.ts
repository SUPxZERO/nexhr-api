import 'reflect-metadata';
import { UnprocessableEntityException } from '@nestjs/common';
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
  requireValidFxRate,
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
      where: { cycleId, tenantId },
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
      where: { cycleId, tenantId },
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
          overrideReason: 'Approved tenant policy override for unit test',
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

  it('fails closed with UnprocessableEntityException (MISSING_NBC_FX_RATE) when NBC FX rate is missing, empty, non-finite, or <= 0', async () => {
    for (const invalidRate of [undefined, null, '', '   ', '0', '-4050', 'NaN', 'Infinity', 'abc']) {
      expect(() => requireValidFxRate(invalidRate, 'unit-test')).toThrow(
        UnprocessableEntityException,
      );
      try {
        requireValidFxRate(invalidRate, 'unit-test');
      } catch (err) {
        const res = (err as UnprocessableEntityException).getResponse();
        expect(JSON.stringify(res)).toContain('MISSING_NBC_FX_RATE');
      }
    }

    expect(requireValidFxRate('4050.00', 'unit-test').toFixed(2)).toBe('4050.00');

    const encryption = new FieldEncryptionService({
      piiKey: TEST_HEX_KEY_32,
      telegramKey: TEST_TG_KEY_32,
    });
    const tenantId = '00000000-0000-0000-0000-000000000001';
    const cycleId = '00000000-0000-0000-0000-000000000010';
    const mockTx = {
      payrollCycle: {
        findFirst: vi.fn().mockResolvedValue({
          cycleId,
          tenantId,
          periodMonth: '2026-12',
          serviceStartDate: new Date('2026-12-01T00:00:00Z'),
          serviceEndDate: new Date('2026-12-31T00:00:00Z'),
          nbcUsdKhrRate: null,
        }),
      },
      payslip: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockResolvedValue({ payslipSeq: 1 }),
      },
      payslipLineItem: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
        deleteMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      ruleExecutionTrace: {
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockTx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaPayrollRepository(tenantPrisma, encryption);

    await expect(
      repo.loadPayrollFacts(tenantId, cycleId, '2026-12'),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      repo.loadPayrollFacts(tenantId, cycleId, '2026-12', '0'),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      repo.savePayrollRunAndTraces({
        tenantId,
        cycleId,
        snapshotId: '00000000-0000-0000-0000-000000000020',
        nbcUsdKhrRate: '',
        payslips: [],
        lineItems: [],
        traces: [],
      } as never),
    ).rejects.toThrow(UnprocessableEntityException);
    await expect(
      repo.upsertFinalSettlementPayslip({
        tenantId,
        cycleId,
        snapshotId: '00000000-0000-0000-0000-000000000020',
        employeeId: '00000000-0000-0000-0000-000000000099',
        nbcUsdKhrRate: '0',
        appliedAdvanceDeductionKhr: '0',
        payslip: {
          employeeId: '00000000-0000-0000-0000-000000000099',
          contractId: 'contract-1',
          grossPayKhr: '0',
          nssfContributions: {},
          gdtTosTax: '0',
          fbtEmployerTax: '0',
          seniorityIndemnity: '0',
          fdcSeverance: '0',
          loanDeduction: '0',
          advanceDeduction: '0',
          netPay: '0',
          netPayEnc: 'enc:0',
          netPayRoundedKhr: '0',
          snapshotSetHash: 'a'.repeat(64),
          status: 'DRAFT',
        },
        lineItems: [],
        trace: {
          snapshotId: '00000000-0000-0000-0000-000000000020',
          targetRecordId: '00000000-0000-0000-0000-000000000099',
          factsSummary: {},
          firedRules: [],
          outputSummary: {},
        },
      } as never),
    ).rejects.toThrow(UnprocessableEntityException);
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

  it('returns ListEnvelope with bilingual search, status filter, allowlisted sort, keyset cursor, and facets on listCyclePayslips', async () => {
    const makePayslip = (
      seq: number,
      employeeCode: string,
      fullNameEn: string,
      fullNameKh: string,
      status: string,
      currency: string,
      netPayRoundedKhr: string,
    ) => ({
      payslipId: `cycle-1:${seq}`,
      cycleId: 'cycle-1',
      payslipSeq: seq,
      tenantId: 'tenant-1',
      companyNameEn: 'JL Enterprise',
      companyNameKh: 'សិប្បកម្ម ជេអិល',
      employeeId: `emp-${seq}`,
      employeeUserId: `user-${seq}`,
      employeeCode,
      fullNameEn,
      fullNameKh,
      departmentName: 'Production',
      positionTitle: 'Operator',
      contractType: 'UDC',
      nssfId: null,
      bankCode: 'ABA',
      bankAccountMasked: '****0001',
      periodMonth: '2026-12',
      nbcUsdKhrRate: '4050.00',
      currency,
      grossPayKhr: netPayRoundedKhr,
      nssfContributions: {},
      gdtTosTax: '0',
      fbtEmployerTax: '0',
      seniorityIndemnity: '0',
      fdcSeverance: '0',
      loanDeduction: '0',
      advanceDeduction: '0',
      netPay: netPayRoundedKhr,
      netPayRoundedKhr,
      snapshotSetHash: 'a'.repeat(64),
      status,
      pdfObjectKey: null,
      isReversed: false,
      createdAt: new Date(`2026-12-0${seq}T00:00:00Z`),
      lineItems: [],
    });

    const payslips = [
      makePayslip(1, 'JL-001', 'Sok Dara', 'សុខ ដារ៉ា', 'LOCKED', 'USD', '3200000'),
      makePayslip(2, 'JL-002', 'Chan Sophea', 'ចាន់ សុភា', 'CALCULATED', 'KHR', '1800000'),
      makePayslip(3, 'JL-003', 'Keo Pisey', 'កែវ ពិសី', 'LOCKED', 'KHR', '2500000'),
    ];

    const repo = createLocalMockRepo({
      listPayslipsForCycle: vi.fn().mockResolvedValue(payslips),
    });
    const controller = new PayrollComplianceController(buildLocalService(repo));

    // Bilingual Khmer search with zero-width space + facets
    const khResult = await controller.listCyclePayslips('tenant-1', 'cycle-1', {
      q: 'សុ\u200Bភា',
      includeFacets: true,
      limit: 25,
      sortDir: 'asc' as never,
    });
    expect(khResult.items).toHaveLength(1);
    expect(khResult.items[0].employeeCode).toBe('JL-002');
    expect(khResult.pageInfo.total).toBe(1);
    expect(khResult.facets?.status).toEqual([{ value: 'CALCULATED', count: 1 }]);
    expect(khResult.facets?.currency).toEqual([{ value: 'KHR', count: 1 }]);

    // Full facets + allowlisted sort by netPayRoundedKhr desc + keyset cursor pagination
    const page1 = await controller.listCyclePayslips('tenant-1', 'cycle-1', {
      includeFacets: true,
      sortBy: 'netPayRoundedKhr',
      sortDir: 'desc' as never,
      limit: 2,
    });
    expect(page1.items.map((p) => p.employeeCode)).toEqual(['JL-001', 'JL-003']);
    expect(page1.pageInfo.hasNextPage).toBe(true);
    expect(page1.pageInfo.nextCursor).toBeTruthy();
    expect(page1.pageInfo.total).toBe(3);
    expect(page1.facets?.status).toEqual([
      { value: 'LOCKED', count: 2 },
      { value: 'CALCULATED', count: 1 },
    ]);
    expect(page1.facets?.currency).toEqual([
      { value: 'KHR', count: 2 },
      { value: 'USD', count: 1 },
    ]);

    const page2 = await controller.listCyclePayslips('tenant-1', 'cycle-1', {
      includeFacets: false,
      sortBy: 'netPayRoundedKhr',
      sortDir: 'desc' as never,
      cursor: page1.pageInfo.nextCursor ?? undefined,
      limit: 2,
    });
    expect(page2.items.map((p) => p.employeeCode)).toEqual(['JL-002']);
    expect(page2.pageInfo.hasNextPage).toBe(false);
    expect(page2.pageInfo.nextCursor).toBeNull();

    // Status filter + facets computed on search-filtered set before status filter
    const lockedOnly = await controller.listCyclePayslips('tenant-1', 'cycle-1', {
      status: 'LOCKED',
      includeFacets: true,
      limit: 25,
      sortDir: 'asc' as never,
    });
    expect(lockedOnly.items.map((p) => p.employeeCode)).toEqual(['JL-001', 'JL-003']);
    expect(lockedOnly.facets?.status).toEqual([
      { value: 'LOCKED', count: 2 },
      { value: 'CALCULATED', count: 1 },
    ]);
  });

  it('supports additive q, sortBy, sortDir, limit on Tier-2 payroll routes without changing array response shapes', async () => {
    const repo = createLocalMockRepo({
      listCycles: vi.fn().mockResolvedValue([
        {
          cycleId: 'c-1',
          tenantId: 't-1',
          branchId: null,
          payGroupId: null,
          snapshotId: 's-1',
          periodMonth: '2026-11',
          cycleCode: 'MAIN',
          cycleType: 'MONTHLY',
          payCycleDays: 30,
          serviceStartDate: new Date('2026-11-01'),
          serviceEndDate: new Date('2026-11-30'),
          nbcUsdKhrRate: '4050.00',
          cycleStatus: 'LOCKED',
          totalDisbursement: '10000000',
          preparerId: 'u-1',
          approverId: 'u-2',
          glExportBatchId: null,
          lockedAt: null,
          createdAt: new Date('2026-11-01'),
          updatedAt: new Date('2026-11-01'),
        },
        {
          cycleId: 'c-2',
          tenantId: 't-1',
          branchId: null,
          payGroupId: null,
          snapshotId: 's-1',
          periodMonth: '2026-12',
          cycleCode: 'BONUS',
          cycleType: 'OFF_CYCLE',
          payCycleDays: 30,
          serviceStartDate: new Date('2026-12-01'),
          serviceEndDate: new Date('2026-12-31'),
          nbcUsdKhrRate: '4050.00',
          cycleStatus: 'DRAFT',
          totalDisbursement: '5000000',
          preparerId: 'u-1',
          approverId: null,
          glExportBatchId: null,
          lockedAt: null,
          createdAt: new Date('2026-12-01'),
          updatedAt: new Date('2026-12-01'),
        },
      ]),
      listPayGroups: vi.fn().mockResolvedValue([
        {
          payGroupId: 'pg-1',
          tenantId: 't-1',
          code: 'HQ-MONTHLY',
          nameEn: 'HQ Staff',
          nameKh: 'បុគ្គលិកទីស្នាក់ការ',
          cycleType: 'MONTHLY',
          divisorMode: 'FIXED_26',
          defaultCurrency: 'USD',
          mtdTaxTrueUp: true,
          minNetPayKhr: '0',
          version: 1,
          createdAt: new Date('2026-01-01'),
        },
        {
          payGroupId: 'pg-2',
          tenantId: 't-1',
          code: 'PLANT-BI',
          nameEn: 'Plant Workers',
          nameKh: 'កម្មកររោងចក្រ',
          cycleType: 'BIMONTHLY_15D',
          divisorMode: 'FIXED_26',
          defaultCurrency: 'KHR',
          mtdTaxTrueUp: true,
          minNetPayKhr: '0',
          version: 1,
          createdAt: new Date('2026-01-02'),
        },
      ]),
      listComponents: vi.fn().mockResolvedValue([
        {
          componentId: 'cmp-1',
          tenantId: 't-1',
          code: 'BASE_SALARY',
          nameEn: 'Base Salary',
          nameKh: 'ប្រាក់បៀវត្សមូលដ្ឋាន',
          phase: 'EARNING',
          calcMode: 'FIXED',
          formulaAst: null,
          dependsOnCodes: [],
          currency: 'USD',
          taxTreatment: 'TAXABLE_TOS',
          nssfIncludable: true,
          seniorityBaseIncludable: true,
          shortfallPolicy: 'CARRY_FORWARD',
          priorityOrder: 10,
          isSystemLocked: true,
          isEnabled: true,
          visibleOnPayslip: true,
          version: 1,
          status: 'PUBLISHED',
          createdAt: new Date('2026-01-01'),
        },
        {
          componentId: 'cmp-2',
          tenantId: 't-1',
          code: 'MEAL_ALLOWANCE',
          nameEn: 'Meal Allowance',
          nameKh: 'ប្រាក់ឧបត្ថម្ភអាហារ',
          phase: 'EARNING',
          calcMode: 'FIXED',
          formulaAst: null,
          dependsOnCodes: [],
          currency: 'KHR',
          taxTreatment: 'TAX_EXEMPT',
          nssfIncludable: false,
          seniorityBaseIncludable: false,
          shortfallPolicy: 'CARRY_FORWARD',
          priorityOrder: 20,
          isSystemLocked: false,
          isEnabled: true,
          visibleOnPayslip: true,
          version: 1,
          status: 'PUBLISHED',
          createdAt: new Date('2026-01-02'),
        },
      ]),
      listPayslipsForUser: vi.fn().mockResolvedValue([
        {
          payslipId: 'c-1:1',
          cycleId: 'c-1',
          payslipSeq: 1,
          tenantId: 't-1',
          companyNameEn: 'JL',
          companyNameKh: 'ជេអិល',
          employeeId: 'e-1',
          employeeUserId: 'u-1',
          employeeCode: 'JL-001',
          fullNameEn: 'Sok Dara',
          fullNameKh: 'សុខ ដារ៉ា',
          departmentName: null,
          positionTitle: null,
          contractType: 'UDC',
          nssfId: null,
          bankCode: null,
          bankAccountMasked: null,
          periodMonth: '2026-11',
          nbcUsdKhrRate: '4050.00',
          currency: 'USD',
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
          snapshotSetHash: null,
          status: 'LOCKED',
          pdfObjectKey: null,
          isReversed: false,
          createdAt: new Date('2026-11-30'),
          lineItems: [],
        },
        {
          payslipId: 'c-2:1',
          cycleId: 'c-2',
          payslipSeq: 1,
          tenantId: 't-1',
          companyNameEn: 'JL',
          companyNameKh: 'ជេអិល',
          employeeId: 'e-1',
          employeeUserId: 'u-1',
          employeeCode: 'JL-001',
          fullNameEn: 'Sok Dara',
          fullNameKh: 'សុខ ដារ៉ា',
          departmentName: null,
          positionTitle: null,
          contractType: 'UDC',
          nssfId: null,
          bankCode: null,
          bankAccountMasked: null,
          periodMonth: '2026-12',
          nbcUsdKhrRate: '4050.00',
          currency: 'KHR',
          grossPayKhr: '500000',
          nssfContributions: {},
          gdtTosTax: '0',
          fbtEmployerTax: '0',
          seniorityIndemnity: '0',
          fdcSeverance: '0',
          loanDeduction: '0',
          advanceDeduction: '0',
          netPay: '500000',
          netPayRoundedKhr: '500000',
          snapshotSetHash: null,
          status: 'DRAFT',
          pdfObjectKey: null,
          isReversed: false,
          createdAt: new Date('2026-12-30'),
          lineItems: [],
        },
      ]),
    });

    const controller = new PayrollComplianceController(buildLocalService(repo));

    const cycles = await controller.listCycles('t-1', { q: 'BONUS', limit: 1 });
    expect(Array.isArray(cycles)).toBe(true);
    expect(cycles).toHaveLength(1);
    expect(cycles[0].cycleCode).toBe('BONUS');

    const payGroups = await controller.listPayGroups('t-1', { q: 'រោងចក្រ' });
    expect(Array.isArray(payGroups)).toBe(true);
    expect(payGroups.map((pg) => pg.code)).toEqual(['PLANT-BI']);

    const components = await controller.listComponents('t-1', {
      sortBy: 'priorityOrder',
      sortDir: 'desc' as never,
      limit: 1,
    });
    expect(Array.isArray(components)).toBe(true);
    expect(components[0].code).toBe('MEAL_ALLOWANCE');

    const mySlips = await controller.listMyPayslips(
      't-1',
      {
        userId: 'u-1',
        sessionId: 's-1',
        tenantId: 't-1',
        email: 'dara@jl.kh',
        roleKeys: ['EMPLOYEE'],
        tokenVersion: 1,
      },
      { q: '2026-12', limit: 1 },
    );
    expect(Array.isArray(mySlips)).toBe(true);
    expect(mySlips).toHaveLength(1);
    expect(mySlips[0].periodMonth).toBe('2026-12');
  });

  it('wires UDC exit thresholds (26, 7), cash rounding quantum (100), and varianceThreshold (0.15) into EffectiveStatutoryPolicy with snapshot overrides', () => {
    const inheritance = new StatutoryInheritanceFormulaService();
    const engine = new CambodianStatutoryEnginesService();
    const commit = new PayrollCycleTwoPhaseCommitService();

    // Defaults preserve exact Cambodian statutory values
    const defaults = inheritance.resolveEffectivePolicy(null, null, false);
    expect(defaults.prakas443UdcExitMinWorkedDays).toBe(26);
    expect(defaults.prakas443UdcExitUnfinishedDays.toNumber()).toBe(7);
    expect(defaults.netRoundingQuantumKhr.toNumber()).toBe(100);
    expect(defaults.varianceThreshold.toNumber()).toBe(0.15);

    // Override via PAYROLL KnowledgeRuleSnapshot payload
    const overridden = inheritance.resolveEffectivePolicy(
      'snap-ov',
      'CUSTOM-2026.9',
      true,
      {
        overrideReason: 'Approved statutory parameter override for unit test',
        prakas_443: {
          udc_exit_min_worked_days: 20,
          udc_exit_unfinished_days: 8,
        },
        net_rounding_quantum_khr: 500,
        variance_threshold: 0.25,
      },
    );
    expect(overridden.prakas443UdcExitMinWorkedDays).toBe(20);
    expect(overridden.prakas443UdcExitUnfinishedDays.toNumber()).toBe(8);
    expect(overridden.netRoundingQuantumKhr.toNumber()).toBe(500);
    expect(overridden.varianceThreshold.toNumber()).toBe(0.25);

    // Verify UDC exit engine honors overridden 20-day threshold & 8-day indemnity
    const wages6m = Array.from({ length: 6 }, () => new Decimal('1560000'));
    const defaultExit = engine.calculatePrakas443UdcTerminationSeniority(
      true,
      22,
      wages6m,
      defaults,
      'RESIGNATION',
    );
    expect(defaultExit.entitledDays.toNumber()).toBe(0);

    const overriddenExit = engine.calculatePrakas443UdcTerminationSeniority(
      true,
      22,
      wages6m,
      overridden,
      'RESIGNATION',
    );
    expect(overriddenExit.entitledDays.toNumber()).toBe(8);

    // Verify computeEmployeePayroll uses overridden 500 KHR rounding quantum
    const calc = engine.computeEmployeePayroll(
      {
        employeeId: 'e-1',
        contractType: 'UDC',
        residencyStatus: 'RESIDENT',
        dependentsCount: 0,
        enableSalaryTax: false,
        enableSeniority: false,
        baseSalaryKhr: new Decimal('1000260'),
        allowancesKhr: new Decimal('0'),
        overtimePayKhr: new Decimal('0'),
        bonusKhr: new Decimal('0'),
        fringeBenefitAmountKhr: new Decimal('0'),
        loanDeductionKhr: new Decimal('0'),
        advanceDeductionKhr: new Decimal('0'),
        workedDaysInSemester: 156,
        opening6mWageHistoryKhr: wages6m,
        priorFdcGrossWagesTotalKhr: new Decimal('0'),
        currentFdcGrossWagesTotalKhr: new Decimal('0'),
        isSeniorityPayoutMonth: false,
        isFdcFinalSettlement: false,
      },
      overridden,
    );
    expect(calc.netPayRoundedKhr.mod(500).toNumber()).toBe(0);

    // Verify varianceThreshold override (20% variance flagged under 0.15 default, not under 0.25 override)
    const prev = {
      cycleId: 'p-1',
      periodMonth: '2026-11',
      cycleCode: 'MAIN',
      totalDisbursement: '1000000',
      payslipCount: 1,
      totalGdtTosTax: '0',
      totalSeniorityIndemnity: '0',
      totalFdcSeverance: '0',
    };
    expect(
      commit.evaluateVariance(new Decimal('1200000'), prev, defaults.varianceThreshold)
        .flaggedAnomaly,
    ).toBe(true);
    expect(
      commit.evaluateVariance(new Decimal('1200000'), prev, overridden.varianceThreshold)
        .flaggedAnomaly,
    ).toBe(false);
  });

  it('supports branchId, departmentId, period, cycleId multi-facet filters and live branchId/departmentId facets', async () => {
    const branchHq = '00000000-0000-0000-0000-00000000b001';
    const branchSite = '00000000-0000-0000-0000-00000000b002';
    const deptProd = '00000000-0000-0000-0000-00000000d001';
    const deptAdmin = '00000000-0000-0000-0000-00000000d002';
    const cycleDec = '00000000-0000-0000-0000-00000000c001';
    const cycleNov = '00000000-0000-0000-0000-00000000c002';

    const makeSlip = (
      seq: number,
      employeeCode: string,
      branchId: string,
      departmentId: string,
      status: string,
      periodMonth: string,
      cycleId: string,
    ) => ({
      payslipId: `${cycleId}:${seq}`,
      cycleId,
      payslipSeq: seq,
      tenantId: 't-1',
      companyNameEn: 'JL Enterprise',
      companyNameKh: 'សិប្បកម្ម ជេអិល',
      employeeId: `emp-${seq}`,
      employeeUserId: `user-${seq}`,
      employeeCode,
      fullNameEn: `Staff ${seq}`,
      fullNameKh: `បុគ្គលិក ${seq}`,
      branchId,
      branchName: branchId === branchHq ? 'HQ' : 'Site B',
      departmentId,
      departmentName: departmentId === deptProd ? 'Production' : 'Admin',
      positionTitle: 'Operator',
      contractType: 'UDC',
      nssfId: null,
      bankCode: 'ABA',
      bankAccountMasked: '****0001',
      periodMonth,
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
      snapshotSetHash: 'a'.repeat(64),
      status,
      pdfObjectKey: null,
      isReversed: false,
      createdAt: new Date(`2026-12-0${seq}T00:00:00Z`),
      lineItems: [],
    });

    const repo = createLocalMockRepo({
      listPayslipsForCycle: vi.fn().mockResolvedValue([
        makeSlip(1, 'JL-001', branchHq, deptProd, 'LOCKED', '2026-12', cycleDec),
        makeSlip(2, 'JL-002', branchHq, deptAdmin, 'CALCULATED', '2026-12', cycleDec),
        makeSlip(3, 'JL-003', branchSite, deptProd, 'LOCKED', '2026-12', cycleDec),
      ]),
      listCycles: vi.fn().mockResolvedValue([
        {
          cycleId: cycleDec,
          tenantId: 't-1',
          branchId: branchHq,
          payGroupId: null,
          snapshotId: 's-1',
          periodMonth: '2026-12',
          cycleCode: 'MAIN',
          cycleType: 'MONTHLY',
          payCycleDays: 30,
          serviceStartDate: new Date('2026-12-01'),
          serviceEndDate: new Date('2026-12-31'),
          nbcUsdKhrRate: '4050.00',
          cycleStatus: 'LOCKED',
          totalDisbursement: '6000000',
          preparerId: 'u-1',
          approverId: 'u-2',
          glExportBatchId: null,
          lockedAt: null,
          createdAt: new Date('2026-12-01'),
          updatedAt: new Date('2026-12-01'),
        },
        {
          cycleId: cycleNov,
          tenantId: 't-1',
          branchId: branchSite,
          payGroupId: null,
          snapshotId: 's-1',
          periodMonth: '2026-11',
          cycleCode: 'MAIN',
          cycleType: 'MONTHLY',
          payCycleDays: 30,
          serviceStartDate: new Date('2026-11-01'),
          serviceEndDate: new Date('2026-11-30'),
          nbcUsdKhrRate: '4050.00',
          cycleStatus: 'DRAFT',
          totalDisbursement: '2000000',
          preparerId: 'u-1',
          approverId: null,
          glExportBatchId: null,
          lockedAt: null,
          createdAt: new Date('2026-11-01'),
          updatedAt: new Date('2026-11-01'),
        },
      ]),
    });

    const controller = new PayrollComplianceController(buildLocalService(repo));

    const slipRes = await controller.listCyclePayslips('t-1', cycleDec, {
      branchId: branchHq,
      departmentId: deptProd,
      period: '2026-12',
      cycleId: cycleDec,
      includeFacets: true,
      limit: 25,
      sortDir: 'asc' as never,
    });
    expect(slipRes.items.map((p) => p.employeeCode)).toEqual(['JL-001']);
    expect(slipRes.pageInfo.total).toBe(1);
    expect(slipRes.facets?.branchId).toEqual([
      { value: branchHq, count: 2 },
      { value: branchSite, count: 1 },
    ]);
    expect(slipRes.facets?.departmentId).toEqual([
      { value: deptProd, count: 2 },
      { value: deptAdmin, count: 1 },
    ]);
    expect(slipRes.facets?.status).toEqual([
      { value: 'LOCKED', count: 2 },
      { value: 'CALCULATED', count: 1 },
    ]);

    const cycleRes = await controller.listCycles('t-1', {
      branchId: branchSite,
      status: 'DRAFT',
      period: '2026-11',
      cycleId: cycleNov,
    });
    expect(cycleRes).toHaveLength(1);
    expect(cycleRes[0].cycleId).toBe(cycleNov);
  });

  it('enforces SELF ownership even if roleKeys contains HR_ADMIN when hasTenantScope is explicitly false', async () => {
    const repo = createLocalMockRepo({
      findPayslipDetail: vi.fn().mockResolvedValue({
        payslipId: 'cycle-1:1',
        cycleId: 'cycle-1',
        payslipSeq: 1,
        tenantId: 'tenant-1',
        companyNameEn: 'JL',
        companyNameKh: 'ជេអិល',
        employeeId: 'emp-owner',
        employeeUserId: 'user-owner',
        employeeCode: 'JL-001',
        fullNameEn: 'Owner',
        fullNameKh: 'ម្ចាស់',
        departmentName: null,
        positionTitle: null,
        contractType: 'UDC',
        nssfId: null,
        bankCode: 'ABA',
        bankAccountMasked: '****0001',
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
        snapshotSetHash: 'a'.repeat(64),
        status: 'LOCKED',
        pdfObjectKey: null,
        isReversed: false,
        createdAt: new Date(),
        lineItems: [],
      }),
    });
    const controller = new PayrollComplianceController(buildLocalService(repo));

    await expect(
      controller.getPayslipExplain(
        'tenant-1',
        {
          userId: 'other-user',
          sessionId: 'sess-2',
          tenantId: 'tenant-1',
          email: 'hr@jl.kh',
          roleKeys: ['HR_ADMIN'],
          tokenVersion: 1,
        },
        'cycle-1:1',
        {
          rbacContext: {
            effectiveScope: 'SELF',
            actorUserId: 'other-user',
            actorEmployeeId: 'emp-other',
            actorBranchId: null,
            actorDepartmentId: null,
          },
        },
      ),
    ).rejects.toThrow('Access denied');

    await expect(
      controller.getPayslipPdf(
        'tenant-1',
        {
          userId: 'other-user',
          sessionId: 'sess-2',
          tenantId: 'tenant-1',
          email: 'hr@jl.kh',
          roleKeys: ['HR_ADMIN'],
          tokenVersion: 1,
        },
        'cycle-1:1',
      ),
    ).rejects.toThrow('Access denied');
  });

  it('enforces approveCycleAndAudit fallback status/SoD guards and explicit tenantId, and prevents cross-cycle trace leaks', async () => {
    const encryption = new FieldEncryptionService({
      piiKey: TEST_HEX_KEY_32,
      telegramKey: TEST_TG_KEY_32,
    });
    const tenantId = '00000000-0000-0000-0000-000000000001';
    const cycleId = '00000000-0000-0000-0000-000000000010';
    const mockTx = {
      payrollCycle: {
        findFirst: vi.fn().mockResolvedValue({
          cycleId,
          tenantId,
          cycleStatus: 'CALCULATED',
          preparerId: 'prep-1',
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      payslip: {
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      wormAuditLog: {
        create: vi.fn().mockResolvedValue({ auditId: 'audit-1' }),
      },
      ruleExecutionTrace: {
        findMany: vi.fn().mockResolvedValue([
          {
            snapshotId: 'snap-1',
            traceSeq: 1,
            targetRecordId: 'emp-1',
            factsSummary: { cycleId: 'other-cycle-999' },
            filterVerdict: 'ELIGIBLE',
            rankPosition: 1,
            explainJson: {},
            executedAt: new Date(),
          },
        ]),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockTx),
      ),
    } as unknown as TenantPrismaService;
    const repo = new PrismaPayrollRepository(tenantPrisma, encryption);

    // Same preparer/approver MUST fail even without $queryRaw
    await expect(
      repo.approveCycleAndAudit({
        tenantId,
        cycleId,
        preparerId: 'prep-1',
        approverId: 'prep-1',
        summaryEn: 'Self approve attempt',
      }),
    ).rejects.toThrow('Four-Eyes Segregation of Duties');

    // Different approver succeeds with explicit tenantId in WHERE
    const res = await repo.approveCycleAndAudit({
      tenantId,
      cycleId,
      preparerId: 'prep-1',
      approverId: 'approver-2',
      summaryEn: 'Approved',
    });
    expect(res.cycleStatus).toBe('LOCKED');
    expect(mockTx.payrollCycle.update).toHaveBeenCalledWith({
      where: { cycleId, tenantId },
      data: expect.objectContaining({ cycleStatus: 'LOCKED', approverId: 'approver-2' }),
    });

    // findPayslipTrace must NOT leak trace from another cycleId
    const trace = await repo.findPayslipTrace(tenantId, 'snap-1', 'emp-1', cycleId);
    expect(trace).toBeNull();
  });

  it('neutralizes CSV formula injection across ABA/NSSF/GDT exports and validates KHQR CRC-16/CCITT-FALSE', () => {
    const exportsSvc = new StatutoryBankKhqrExportsService();
    const evilItem = {
      employeeCode: '=CMD|"/C calc"!A0',
      fullNameEn: '+HYPERLINK("http://evil")',
      fullNameKh: '-SUM(A1:A2)',
      nssfId: '@NSSF',
      bankCode: 'ABA',
      bankAccountMasked: '****1234',
      bankAccountNumber: '\t001234567',
      grossPayKhr: '2000000',
      netPayRoundedKhr: '1800000',
      gdtTosTaxKhr: '100000',
      fbtEmployerTaxKhr: '50000',
      nssfEmployeeKhr: '24000',
      nssfEmployerKhr: '64800',
    };

    for (const art of [
      exportsSvc.buildBankCsvExport('cycle-1234', '2026-12', 'ABA', [evilItem]),
      exportsSvc.buildNssfPortalCsv('cycle-1234', '2026-12', [evilItem]),
      exportsSvc.buildGdtEtaxCsv('cycle-1234', '2026-12', [evilItem]),
    ]) {
      const dataLine = art.content.split('\n')[1];
      expect(dataLine).toContain("'=CMD");
      expect(dataLine).toContain("'+HYPERLINK");
      if (art.exportType === 'NSSF_PORTAL' || art.exportType === 'GDT_ETAX') {
        expect(dataLine).toContain("'-SUM");
      }
      if (art.exportType === 'NSSF_PORTAL') {
        expect(dataLine).toContain("'@NSSF");
      }
    }
    expect(exportsSvc.csvEscape('\t=1+1')).toBe("'\t=1+1");
    expect(exportsSvc.csvEscape('\r=1+1')).toBe("\"'\\r=1+1\"".replace('\\r', '\r'));

    const gl = exportsSvc.buildGlJournalSummary('cycle-1234', '2026-12', [
      { ...evilItem, employeeCode: 'JL-001', fullNameEn: 'Sok Dara', bankAccountNumber: '001234567' },
    ]);
    const glParsed = JSON.parse(gl.content) as { totalDebitKhr: string; totalCreditKhr: string };
    expect(glParsed.totalDebitKhr).toBe(glParsed.totalCreditKhr);

    const khqr = exportsSvc.buildBakongKhqrBatch(
      'cycle-1234',
      '2026-12',
      [{ ...evilItem, employeeCode: 'JL-001', fullNameEn: 'Sok Dara', bankAccountNumber: '001234567' }],
      1700000000000,
    );
    const khqrParsed = JSON.parse(khqr.content) as {
      entries: Array<{ crc16: string; khqrPayload: string }>;
    };
    const payload = khqrParsed.entries[0].khqrPayload;
    expect(payload.slice(-4)).toBe(
      exportsSvc.computeCrc16CcittFalse(payload.slice(0, -4)),
    );
    expect(payload.slice(-4)).toBe(khqrParsed.entries[0].crc16);
  });

  it('rejects prototype keys in FormulaAstNodeDto and CreatePayrollComponentDto via class-validator', async () => {
    const { validate } = await import('class-validator');
    const astDto = new PayrollDtos.FormulaAstNodeDto();
    astDto.op = 'VAR';
    astDto.name = '__proto__';
    const astErrs = await validate(astDto);
    expect(astErrs.length).toBeGreaterThan(0);

    const compDto = new PayrollDtos.CreatePayrollComponentDto();
    compDto.code = 'constructor';
    compDto.nameEn = 'Bad';
    compDto.nameKh = 'ខូច';
    compDto.phase = 'EARNING';
    compDto.calcMode = 'FIXED';
    const compErrs = await validate(compDto);
    expect(compErrs.length).toBeGreaterThan(0);
  });
});
