import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnprocessableEntityException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { describe, expect, it, vi } from 'vitest';
import type { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import {
  parseOpening6mWageHistory,
  type EmployeeDisbursementAccountRecord,
  type IPayrollRepository,
  type PayrollEmployeeFact,
  type PayslipDetailRecord,
} from '../data-access/interfaces/payroll.repository.interface';
import {
  PayrollComplianceService,
  buildPayslipRenderInputFromDetail,
} from './payroll-compliance.service';
import { CambodianStatutoryEnginesService } from './sub-modules/cambodian-statutory-engines.service';
import { PayrollCycleTwoPhaseCommitService } from './sub-modules/payroll-cycle-two-phase-commit.service';
import { PayslipPdfDeliveryService } from './sub-modules/payslip-pdf-delivery.service';
import { StatutoryBankKhqrExportsService } from './sub-modules/statutory-bank-khqr-exports.service';
import {
  StatutoryInheritanceFormulaService,
  type FormulaNode,
} from './sub-modules/statutory-inheritance-formula.service';

interface ManifestEmployeeBaseline {
  Employee_Code: string;
  Base_Salary_KHR: number;
  Day_OT_KHR: number;
  Night_Shift_Diff_KHR: number;
  Night_OT_KHR: number;
  Holiday_OT_KHR: number;
  Unpaid_Leave_Ded_KHR: number;
  Sick_Leave_Ded_KHR: number;
  Gross_Taxable_Salary_KHR: number;
  NSSF_Clamped_Wage_KHR: number;
  NSSF_Risk_Emp_KHR: number;
  NSSF_Health_Emp_KHR: number;
  NSSF_Pension_Emp_KHR: number;
  NSSF_Pension_Ee_KHR: number;
  Tax_Relief_KHR: number;
  Taxable_Salary_KHR: number;
  GDT_ToS_Tax_KHR: number;
  Prakas443_Seniority_KHR: number;
  FDC_Severance_KHR: number;
  Excel_Net_KHR: number;
}

interface FrozenManifest {
  snapshot_id: string;
  statutory_parameters: Record<string, unknown>;
  payroll_baseline_verified: {
    totals: {
      staff_count: number;
      total_excel_net_khr: number;
      total_gdt_tos_tax_khr: number;
      total_nssf_pension_employee_khr: number;
      total_prakas443_seniority_khr: number;
      total_fdc_severance_khr: number;
    };
    employees: ManifestEmployeeBaseline[];
  };
}

interface SeedStaffInput {
  code: string;
  contractType: 'UDC' | 'FDC';
  tenureMonths: number;
  prior6mAvgWageKhr: number;
  semesterWorkedDays: number;
  isPayoutMonth: boolean;
  priorFdcGrossKhr: number;
  isFdcExpiry: boolean;
  currency: 'USD' | 'KHR';
  baseNative: number;
  dayOtH: number;
  nightDiffH: number;
  nightOtH: number;
  holidayOtH: number;
  unpaidLeaveDays: number;
  priorSickDays: number;
  currSickDays: number;
  dependents: number;
  isResident: boolean;
}

const JL_SEED_V1_STAFF_INPUTS: SeedStaffInput[] = [
  { code: 'JL-001', contractType: 'UDC', tenureMonths: 57, prior6mAvgWageKhr: 3200000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 800, dayOtH: 4, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 2, isResident: true },
  { code: 'JL-002', contractType: 'UDC', tenureMonths: 47, prior6mAvgWageKhr: 2025000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 500, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 5, dependents: 1, isResident: true },
  { code: 'JL-003', contractType: 'UDC', tenureMonths: 66, prior6mAvgWageKhr: 10125000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 2500, dayOtH: 6, nightDiffH: 0, nightOtH: 0, holidayOtH: 8, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 3, isResident: true },
  { code: 'JL-004', contractType: 'UDC', tenureMonths: 82, prior6mAvgWageKhr: 14580000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 3600, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 2, isResident: true },
  { code: 'JL-005', contractType: 'UDC', tenureMonths: 32, prior6mAvgWageKhr: 1450000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1450000, dayOtH: 10, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 25, currSickDays: 10, dependents: 1, isResident: true },
  { code: 'JL-006', contractType: 'UDC', tenureMonths: 27, prior6mAvgWageKhr: 1800000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1800000, dayOtH: 8, nightDiffH: 24, nightOtH: 6, holidayOtH: 0, unpaidLeaveDays: 1, priorSickDays: 0, currSickDays: 0, dependents: 0, isResident: true },
  { code: 'JL-007', contractType: 'UDC', tenureMonths: 41, prior6mAvgWageKhr: 1150000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1150000, dayOtH: 0, nightDiffH: 112, nightOtH: 12, holidayOtH: 8, unpaidLeaveDays: 0, priorSickDays: 30, currSickDays: 15, dependents: 2, isResident: true },
  { code: 'JL-008', contractType: 'FDC', tenureMonths: 23, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 24300000, isFdcExpiry: false, currency: 'USD', baseNative: 300, dayOtH: 12, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 1, isResident: true },
  { code: 'JL-009', contractType: 'FDC', tenureMonths: 24, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 28500000, isFdcExpiry: true, currency: 'KHR', baseNative: 1300000, dayOtH: 4, nightDiffH: 0, nightOtH: 0, holidayOtH: 8, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 0, isResident: true },
  { code: 'JL-010', contractType: 'UDC', tenureMonths: 4, prior6mAvgWageKhr: 1620000, semesterWorkedDays: 104, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 400, dayOtH: 5, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 2, priorSickDays: 0, currSickDays: 0, dependents: 0, isResident: true },
  { code: 'JL-011', contractType: 'UDC', tenureMonths: 9, prior6mAvgWageKhr: 1400000, semesterWorkedDays: 110, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1400000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 85, currSickDays: 10, dependents: 1, isResident: true },
  { code: 'JL-012', contractType: 'FDC', tenureMonths: 11, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 15400000, isFdcExpiry: true, currency: 'KHR', baseNative: 1400000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 2, isResident: true },
  { code: 'JL-013', contractType: 'UDC', tenureMonths: 49, prior6mAvgWageKhr: 1050000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1050000, dayOtH: 0, nightDiffH: 84, nightOtH: 8, holidayOtH: 16, unpaidLeaveDays: 0, priorSickDays: 110, currSickDays: 20, dependents: 0, isResident: true },
  { code: 'JL-014', contractType: 'UDC', tenureMonths: 43, prior6mAvgWageKhr: 4860000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 1200, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 4, isResident: true },
  { code: 'JL-015', contractType: 'UDC', tenureMonths: 52, prior6mAvgWageKhr: 2835000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 700, dayOtH: 8, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 3, isResident: true },
  { code: 'JL-016', contractType: 'UDC', tenureMonths: 44, prior6mAvgWageKhr: 1250000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1250000, dayOtH: 6, nightDiffH: 40, nightOtH: 4, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 1, isResident: true },
  { code: 'JL-017', contractType: 'UDC', tenureMonths: 35, prior6mAvgWageKhr: 1950000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1950000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 15, currSickDays: 10, dependents: 0, isResident: true },
  { code: 'JL-018', contractType: 'FDC', tenureMonths: 17, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 16500000, isFdcExpiry: false, currency: 'USD', baseNative: 260, dayOtH: 10, nightDiffH: 0, nightOtH: 0, holidayOtH: 8, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 1, isResident: true },
  { code: 'JL-019', contractType: 'FDC', tenureMonths: 25, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 22000000, isFdcExpiry: true, currency: 'KHR', baseNative: 980000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 0, isResident: true },
  { code: 'JL-020', contractType: 'UDC', tenureMonths: 39, prior6mAvgWageKhr: 920000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 920000, dayOtH: 0, nightDiffH: 96, nightOtH: 10, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 180, currSickDays: 15, dependents: 1, isResident: true },
  { code: 'JL-021', contractType: 'UDC', tenureMonths: 22, prior6mAvgWageKhr: 180000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 180000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 0, isResident: true },
  { code: 'JL-022', contractType: 'UDC', tenureMonths: 62, prior6mAvgWageKhr: 8910000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 2200, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 2, isResident: true },
  { code: 'JL-023', contractType: 'UDC', tenureMonths: 55, prior6mAvgWageKhr: 3442500, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'USD', baseNative: 850, dayOtH: 6, nightDiffH: 0, nightOtH: 0, holidayOtH: 8, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 2, isResident: true },
  { code: 'JL-024', contractType: 'UDC', tenureMonths: 30, prior6mAvgWageKhr: 1750000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 1750000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 3, priorSickDays: 0, currSickDays: 0, dependents: 1, isResident: true },
  { code: 'JL-025', contractType: 'UDC', tenureMonths: 45, prior6mAvgWageKhr: 13200000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 13200000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 1, isResident: true },
  { code: 'JL-026', contractType: 'FDC', tenureMonths: 21, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 19800000, isFdcExpiry: false, currency: 'USD', baseNative: 280, dayOtH: 14, nightDiffH: 20, nightOtH: 4, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 0, isResident: true },
  { code: 'JL-027', contractType: 'FDC', tenureMonths: 5, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 4800000, isFdcExpiry: false, currency: 'KHR', baseNative: 1200000, dayOtH: 4, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 40, currSickDays: 10, dependents: 1, isResident: true },
  { code: 'JL-028', contractType: 'UDC', tenureMonths: 34, prior6mAvgWageKhr: 990000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 990000, dayOtH: 0, nightDiffH: 104, nightOtH: 8, holidayOtH: 8, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 3, isResident: true },
  { code: 'JL-029', contractType: 'FDC', tenureMonths: 15, prior6mAvgWageKhr: 0, semesterWorkedDays: 0, isPayoutMonth: false, priorFdcGrossKhr: 12000000, isFdcExpiry: false, currency: 'KHR', baseNative: 1100000, dayOtH: 8, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 1, priorSickDays: 0, currSickDays: 0, dependents: 0, isResident: true },
  { code: 'JL-030', contractType: 'UDC', tenureMonths: 71, prior6mAvgWageKhr: 7500000, semesterWorkedDays: 156, isPayoutMonth: true, priorFdcGrossKhr: 0, isFdcExpiry: false, currency: 'KHR', baseNative: 7500000, dayOtH: 0, nightDiffH: 0, nightOtH: 0, holidayOtH: 0, unpaidLeaveDays: 0, priorSickDays: 0, currSickDays: 0, dependents: 2, isResident: true },
];

const FX_RATE = new Decimal('4050');
const ROUND = (d: Decimal) => d.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

function loadFrozenManifest(): FrozenManifest {
  const manifestPath = path.resolve(
    __dirname,
    '../../../../../doc/thesis/datasets/jl_seed_v1/FROZEN_MANIFEST.json',
  );
  return JSON.parse(readFileSync(manifestPath, 'utf8')) as FrozenManifest;
}

function computeSeedOvertimeAndDeductions(emp: SeedStaffInput, baseKhr: Decimal) {
  const hourly = baseKhr.div(208);
  const daily = baseKhr.div(26);

  const dayOt = ROUND(hourly.mul(emp.dayOtH).mul('1.5'));
  const nightDiff = ROUND(hourly.mul(emp.nightDiffH).mul('0.3'));
  const nightOt = ROUND(hourly.mul(emp.nightOtH).mul('2.0'));
  const holidayOt = ROUND(hourly.mul(emp.holidayOtH).mul('2.0'));
  const unpaidDed = ROUND(daily.mul(emp.unpaidLeaveDays));

  // Sick leave tiers: days 1-30 (0% ded), 31-90 (40% ded), 91+ (100% ded)
  const startDay = emp.priorSickDays + 1;
  const endDay = emp.priorSickDays + emp.currSickDays;
  let tier2 = 0;
  let tier3 = 0;
  for (let d = startDay; d <= endDay; d += 1) {
    if (d >= 31 && d <= 90) tier2 += 1;
    else if (d >= 91) tier3 += 1;
  }
  const sickDed = ROUND(daily.mul(new Decimal(tier2).mul('0.4').plus(tier3)));

  return {
    adjustmentsKhr: dayOt.plus(nightDiff).plus(nightOt).plus(holidayOt).minus(unpaidDed).minus(sickDed),
    currentGrossForFdc: baseKhr.plus(dayOt).plus(nightDiff).plus(nightOt).plus(holidayOt).minus(unpaidDed).minus(sickDed),
  };
}

export function createMockRepo(overrides?: Partial<IPayrollRepository>): IPayrollRepository {
  return {
    findStatutorySnapshot: vi.fn().mockResolvedValue(null),
    findSnapshotById: vi.fn().mockResolvedValue(null),
    loadPayrollFacts: vi.fn().mockResolvedValue([]),
    savePayrollRunAndTraces: vi.fn().mockResolvedValue({
      cycleId: 'cycle-1',
      savedPayslipCount: 0,
      savedTraceCount: 0,
      savedLineItemCount: 0,
    }),
    upsertFinalSettlementPayslip: vi.fn().mockResolvedValue({
      cycleId: 'cycle-1',
      payslipSeq: 1,
      totalDisbursementKhr: '0',
    }),
    findPreviousCycleTotals: vi.fn().mockResolvedValue(null),
    recordBankExportArtifact: vi.fn().mockResolvedValue({ artifactId: 'audit-1', batchId: 'b-1' }),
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

export function buildService(
  repo: IPayrollRepository,
  customDelivery?: PayslipPdfDeliveryService,
) {
  const inheritance = new StatutoryInheritanceFormulaService();
  const engine = new CambodianStatutoryEnginesService();
  const commit = new PayrollCycleTwoPhaseCommitService();
  const delivery = customDelivery ?? new PayslipPdfDeliveryService();
  const exports = new StatutoryBankKhqrExportsService();
  const encryption = {
    encrypt: (value: string) => `enc:${value}`,
    decrypt: (value: string) => value.replace(/^enc:/, ''),
  } as unknown as FieldEncryptionService;
  const pipelineRunner = new RulePipelineRunner();
  return new PayrollComplianceService(
    repo,
    inheritance,
    engine,
    commit,
    delivery,
    exports,
    encryption,
    pipelineRunner as never,
  );
}

describe('JL-SEED-V1 Parity & Cambodian Statutory Compliance Suite', () => {
  const inheritance = new StatutoryInheritanceFormulaService();
  const engine = new CambodianStatutoryEnginesService();
  const exportsService = new StatutoryBankKhqrExportsService();

  it('achieves 30/30 exact 0 KHR variance against FROZEN_MANIFEST.json (total net = 118,390,525 KHR)', () => {
    const manifest = loadFrozenManifest();
    const policy = inheritance.resolveEffectivePolicy(
      'snap-jl-seed-v1',
      'JL-SEED-V1-PARITY',
      true,
      {
        overrideReason: 'JL-SEED-V1 frozen parity baseline verification',
        statutory_parameters: {
          ...manifest.statutory_parameters,
          nssf: {
            ...(manifest.statutory_parameters.nssf as Record<string, unknown>),
            pension_min_khr: 200_000,
          },
          gdt_tos_2024: {
            ...(manifest.statutory_parameters.gdt_tos_2024 as Record<string, unknown>),
            deduct_nssf_employee: false,
          },
          prakas_443: {
            ...(manifest.statutory_parameters.prakas_443 as Record<string, unknown>),
            tax_exempt_all: true,
          },
        },
      },
    );

    const baselineByCode = new Map(
      manifest.payroll_baseline_verified.employees.map((e) => [e.Employee_Code, e]),
    );

    let totalNetKhr = new Decimal('0');
    let zeroVarianceCount = 0;

    for (const emp of JL_SEED_V1_STAFF_INPUTS) {
      const expected = baselineByCode.get(emp.code);
      expect(expected).toBeDefined();

      const baseKhr =
        emp.currency === 'USD'
          ? new Decimal(emp.baseNative).mul(FX_RATE)
          : new Decimal(emp.baseNative);

      const { adjustmentsKhr, currentGrossForFdc } = computeSeedOvertimeAndDeductions(emp, baseKhr);

      const calc = engine.computeEmployeePayroll(
        {
          employeeId: emp.code,
          contractType: emp.contractType,
          residencyStatus: emp.isResident ? 'RESIDENT' : 'NON_RESIDENT',
          dependentsCount: emp.dependents,
          enableSalaryTax: true,
          enableSeniority: emp.contractType === 'UDC',
          baseSalaryKhr: baseKhr,
          allowancesKhr: new Decimal('0'),
          overtimePayKhr: adjustmentsKhr,
          bonusKhr: new Decimal('0'),
          fringeBenefitAmountKhr: new Decimal('0'),
          loanDeductionKhr: new Decimal('0'),
          advanceDeductionKhr: new Decimal('0'),
          workedDaysInSemester: emp.semesterWorkedDays,
          tenureMonths: emp.tenureMonths,
          opening6mWageHistoryKhr: Array.from(
            { length: 6 },
            () => new Decimal(emp.prior6mAvgWageKhr),
          ),
          priorFdcGrossWagesTotalKhr: new Decimal(emp.priorFdcGrossKhr),
          currentFdcGrossWagesTotalKhr: currentGrossForFdc,
          isSeniorityPayoutMonth: emp.isPayoutMonth,
          isFdcFinalSettlement: emp.isFdcExpiry,
          roundNetTo100Khr: false,
        },
        policy,
      );

      expect(calc.grossSalaryKhr.toNumber(), `${emp.code} Gross`).toBe(expected!.Gross_Taxable_Salary_KHR);
      expect(calc.nssf.riskEmployerKhr.toNumber(), `${emp.code} NSSF Risk`).toBe(expected!.NSSF_Risk_Emp_KHR);
      expect(calc.nssf.healthEmployerKhr.toNumber(), `${emp.code} NSSF Health`).toBe(expected!.NSSF_Health_Emp_KHR);
      expect(calc.nssf.pensionEmployerKhr.toNumber(), `${emp.code} NSSF Pension ER`).toBe(expected!.NSSF_Pension_Emp_KHR);
      expect(calc.nssf.pensionEmployeeKhr.toNumber(), `${emp.code} NSSF Pension EE`).toBe(expected!.NSSF_Pension_Ee_KHR);
      expect(calc.gdtTos.taxOnSalaryKhr.toNumber(), `${emp.code} GDT ToS`).toBe(expected!.GDT_ToS_Tax_KHR);
      expect(calc.prakas443.grossIndemnityKhr.toNumber(), `${emp.code} Prakas 443`).toBe(expected!.Prakas443_Seniority_KHR);
      expect(calc.fdcSeveranceKhr.toNumber(), `${emp.code} FDC 5%`).toBe(expected!.FDC_Severance_KHR);
      expect(calc.netPayRoundedKhr.toNumber(), `${emp.code} Net KHR`).toBe(expected!.Excel_Net_KHR);

      if (calc.netPayRoundedKhr.toNumber() === expected!.Excel_Net_KHR) {
        zeroVarianceCount += 1;
      }
      totalNetKhr = totalNetKhr.plus(calc.netPayRoundedKhr);
    }

    expect(zeroVarianceCount).toBe(30);
    expect(totalNetKhr.toNumber()).toBe(118_390_525);
  });

  it('executes full 30/30 calculateCycle pipeline at exact 118,390,525 KHR parity, pins snapshotId, and redacts baseSalaryKhr in traces', async () => {
    const manifest = loadFrozenManifest();
    const facts: PayrollEmployeeFact[] = JL_SEED_V1_STAFF_INPUTS.map((emp) => {
      const baseKhr =
        emp.currency === 'USD'
          ? new Decimal(emp.baseNative).mul(FX_RATE)
          : new Decimal(emp.baseNative);
      const { adjustmentsKhr } = computeSeedOvertimeAndDeductions(emp, baseKhr);
      return {
        employeeId: `00000000-0000-0000-0000-${emp.code.slice(3).padStart(12, '0')}`,
        employeeCode: emp.code,
        fullNameEn: `Staff ${emp.code}`,
        fullNameKh: `បុគ្គលិក ${emp.code}`,
        contractType: emp.contractType,
        residencyStatus: emp.isResident ? 'RESIDENT' : 'NON_RESIDENT',
        dependentsCount: emp.dependents,
        enableSalaryTax: true,
        enableSeniority: emp.contractType === 'UDC',
        baseSalaryAmount: String(emp.baseNative),
        salaryCurrency: emp.currency,
        workedDaysInSemester: emp.semesterWorkedDays,
        tenureMonths: emp.tenureMonths,
        opening6mWageHistoryKhr: Array.from({ length: 6 }, () => String(emp.prior6mAvgWageKhr)),
        priorFdcGrossWagesTotalKhr: String(emp.priorFdcGrossKhr),
        currentFdcGrossWagesTotalKhr: '0',
        isFdcExpiryInPeriod: emp.isFdcExpiry,
        fringeBenefitAmountKhr: '0',
        loanDeductionKhr: '0',
        advanceDeductionKhr: '0',
        allowancesKhr: '0',
        overtimePayKhr: adjustmentsKhr.toFixed(0),
        bonusKhr: '0',
        bankCode: 'ABA',
        bankAccountMasked: '****0001',
      };
    });

    const savePayrollRunAndTraces = vi.fn().mockResolvedValue({
      cycleId: 'cycle-parity',
      savedPayslipCount: 30,
      savedTraceCount: 30,
      savedLineItemCount: 150,
    });

    const repo = createMockRepo({
      findCycleById: vi.fn().mockResolvedValue({
        cycleId: 'cycle-parity',
        tenantId: 'tenant-jl',
        branchId: null,
        payGroupId: null,
        snapshotId: 'snap-jl-seed-v1',
        periodMonth: '2026-11',
        cycleCode: 'MAIN',
        cycleType: 'MONTHLY',
        payCycleDays: 30,
        serviceStartDate: new Date('2026-11-01T00:00:00Z'),
        serviceEndDate: new Date('2026-11-30T00:00:00Z'),
        nbcUsdKhrRate: '4050.00',
        cycleStatus: 'DRAFT',
        totalDisbursement: '0',
        preparerId: 'hr-1',
        approverId: null,
        glExportBatchId: null,
        lockedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findSnapshotById: vi.fn().mockResolvedValue({
        snapshotId: 'snap-jl-seed-v1',
        tenantId: 'tenant-jl',
        moduleKey: 'PAYROLL',
        versionTag: 'JL-SEED-V1-PARITY',
        rulePayload: {
          overrideReason: 'JL-SEED-V1 frozen parity baseline verification',
          parity_baseline_total_net_khr: 118390525,
          statutory_parameters: {
            ...manifest.statutory_parameters,
            nssf: {
              ...(manifest.statutory_parameters.nssf as Record<string, unknown>),
              pension_min_khr: 200_000,
            },
          },
        },
        validFrom: new Date('2025-12-01T00:00:00Z'),
        validTo: new Date('2026-01-01T00:00:00Z'),
        frozenHash: 'f'.repeat(64),
        isStatutoryOverride: true,
        status: 'SUPERSEDED',
      }),
      loadPayrollFacts: vi.fn().mockResolvedValue(facts),
      savePayrollRunAndTraces,
    });

    const service = buildService(repo);
    const result = await service.calculateCycle({
      tenantId: 'tenant-jl',
      cycleId: 'cycle-parity',
      periodMonth: '2026-11',
      cycleCode: 'MAIN',
      nbcUsdKhrRate: '4050',
      preparerId: 'hr-1',
      isSeniorityPayoutMonth: true,
      isFdcFinalSettlement: false,
    });

    expect(result.processedEmployees).toBe(30);
    expect(result.totalDisbursementKhr).toBe('118390525');
    expect(savePayrollRunAndTraces).toHaveBeenCalledOnce();

    const savedPayload = savePayrollRunAndTraces.mock.calls[0][0];
    expect(savedPayload.traces).toHaveLength(30);
    for (const trace of savedPayload.traces) {
      expect(trace.factsSummary).not.toHaveProperty('baseSalaryKhr');
      expect(trace.factsSummary.baseSalaryRedacted).toBe('[REDACTED]');
    }
  });

  it('throws 422 when pinned snapshotId is missing instead of silently skipping persistence', async () => {
    const repo = createMockRepo({
      findCycleById: vi.fn().mockResolvedValue({
        cycleId: 'cycle-no-snap',
        tenantId: 'tenant-1',
        branchId: null,
        payGroupId: null,
        snapshotId: 'missing-snap-uuid',
        periodMonth: '2026-12',
        cycleCode: 'MAIN',
        cycleType: 'MONTHLY',
        payCycleDays: 30,
        serviceStartDate: new Date('2026-12-01T00:00:00Z'),
        serviceEndDate: new Date('2026-12-31T00:00:00Z'),
        nbcUsdKhrRate: '4050.00',
        cycleStatus: 'DRAFT',
        totalDisbursement: '0',
        preparerId: 'user-1',
        approverId: null,
        glExportBatchId: null,
        lockedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      findSnapshotById: vi.fn().mockResolvedValue(null),
    });
    const service = buildService(repo);
    await expect(
      service.calculateCycle({
        tenantId: 'tenant-1',
        cycleId: 'cycle-no-snap',
        periodMonth: '2026-12',
        cycleCode: 'MAIN',
        nbcUsdKhrRate: '4050',
        preparerId: 'user-1',
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(repo.savePayrollRunAndTraces).not.toHaveBeenCalled();
  });

  it('uses Sub-Decree 32 default nssf.pension_min_khr = 400,000 and closes fractional GDT ToS bracket gaps', () => {
    const defaultPolicy = inheritance.resolveEffectivePolicy(null, null, false);
    expect(defaultPolicy.versionTag).toBe('KH-MLVT-GDT-2026.1');
    expect(defaultPolicy.nssfPensionMinKhr.toNumber()).toBe(400_000);
    expect(defaultPolicy.nssfRiskHealthMinKhr.toNumber()).toBe(200_000);
    expect(defaultPolicy.nssfRiskHealthMaxKhr.toNumber()).toBe(1_200_000);

    const nssf = engine.calculateNssf(new Decimal('180000'), defaultPolicy);
    expect(nssf.riskHealthBaseKhr.toNumber()).toBe(200_000);
    expect(nssf.riskEmployerKhr.toNumber()).toBe(1_600);
    expect(nssf.healthEmployerKhr.toNumber()).toBe(5_200);
    expect(nssf.pensionBaseKhr.toNumber()).toBe(400_000);
    expect(nssf.pensionEmployeeKhr.toNumber()).toBe(8_000);
    expect(nssf.pensionEmployerKhr.toNumber()).toBe(8_000);

    // Fractional KHR value 12,500,000.50 in (12,500,000, 12,500,001) MUST hit 20% bracket (never fall through to 0%!)
    const tosFractional = engine.calculateGdtTosAndFbt(
      new Decimal('12500000.50'),
      new Decimal('0'),
      0,
      'RESIDENT',
      new Decimal('0'),
      true,
      defaultPolicy,
    );
    expect(tosFractional.appliedBracketRate.toNumber()).toBe(0.2);
    expect(tosFractional.taxOnSalaryKhr.toNumber()).toBe(1_275_000);
  });

  it('throws 422 Unprocessable Entity when NBC FX rate is missing, zero, negative, or invalid (no 4100 fallback)', async () => {
    const service = buildService(createMockRepo());
    for (const badRate of ['', '   ', '0', '-4050', 'abc']) {
      await expect(
        service.calculateCycle({
          tenantId: 'tenant-1',
          cycleId: 'cycle-1',
          periodMonth: '2026-12',
          cycleCode: 'MAIN',
          nbcUsdKhrRate: badRate,
          preparerId: 'user-1',
        }),
      ).rejects.toBeInstanceOf(UnprocessableEntityException);
    }
  });

  it('enforces Prakas 443 78-day mid-semester threshold, 156-day full semester, and 6-month minimum tenure', () => {
    const policy = inheritance.resolveEffectivePolicy(null, null, false);
    expect(policy.prakas443MidSemesterMinDays).toBe(78);

    const wages6m = Array.from({ length: 6 }, () => new Decimal('1400000'));
    expect(engine.calculatePrakas443Seniority('UDC', true, true, 77, wages6m, policy, 12).entitledDays.toNumber()).toBe(0);
    expect(engine.calculatePrakas443Seniority('UDC', true, true, 78, wages6m, policy, 12).entitledDays.toNumber()).toBe(3.75);
    expect(engine.calculatePrakas443Seniority('UDC', true, true, 110, wages6m, policy, 9).grossIndemnityKhr.toNumber()).toBe(201_923);
    expect(engine.calculatePrakas443Seniority('UDC', true, true, 156, wages6m, policy, 12).entitledDays.toNumber()).toBe(7.5);
    expect(engine.calculatePrakas443Seniority('UDC', true, true, 104, wages6m, policy, 4).entitledDays.toNumber()).toBe(0);
  });

  it('computes FDC 5% severance on final settlement only', () => {
    const policy = inheritance.resolveEffectivePolicy(null, null, false);
    expect(
      engine.calculateFdcSeverance('FDC', true, new Decimal('15400000'), new Decimal('1400000'), policy).toNumber(),
    ).toBe(840_000);
    expect(
      engine.calculateFdcSeverance('FDC', false, new Decimal('15400000'), new Decimal('1400000'), policy).toNumber(),
    ).toBe(0);
    expect(
      engine.calculateFdcSeverance('UDC', true, new Decimal('15400000'), new Decimal('1400000'), policy).toNumber(),
    ).toBe(0);
  });

  it('enforces AST DAG depth <= 8, node <= 64, finite CONST, prototype-safe VAR, and Kahn DAG cycle detection', async () => {
    const valid: FormulaNode = {
      op: 'MUL',
      args: [
        { op: 'VAR', name: 'BASE_SALARY' },
        { op: 'CONST', value: '0.05' },
      ],
    };
    expect(inheritance.validateFormulaAst(valid).valid).toBe(true);
    expect(
      inheritance.evaluateFormulaAst(valid, { BASE_SALARY: new Decimal('2000000') }).toNumber(),
    ).toBe(100_000);

    // Rejects Infinity / NaN and prototype properties (constructor, toString)
    expect(inheritance.validateFormulaAst({ op: 'CONST', value: 'Infinity' }).valid).toBe(false);
    expect(inheritance.validateFormulaAst({ op: 'CONST', value: 'NaN' }).valid).toBe(false);
    expect(inheritance.validateFormulaAst({ op: 'VAR', name: 'constructor' }).valid).toBe(false);
    expect(() =>
      inheritance.evaluateFormulaAst({ op: 'VAR', name: 'toString' }, {}),
    ).toThrow(/Unknown formula variable/);

    // Depth 9 chain
    let deep: FormulaNode = { op: 'CONST', value: '1' };
    for (let i = 0; i < 9; i += 1) {
      deep = { op: 'ADD', args: [deep] };
    }
    expect(inheritance.validateFormulaAst(deep).valid).toBe(false);

    // > 64 nodes
    const wide: FormulaNode = {
      op: 'ADD',
      args: Array.from({ length: 65 }, () => ({ op: 'CONST', value: '1' })),
    };
    expect(inheritance.validateFormulaAst(wide).valid).toBe(false);

    // Kahn DAG cycle detection on createComponent
    const service = buildService(
      createMockRepo({
        listComponents: vi.fn().mockResolvedValue([
          {
            componentId: 'c-1',
            tenantId: 'tenant-1',
            code: 'COMP_A',
            nameEn: 'Comp A',
            nameKh: 'A',
            phase: 'EARNING',
            calcMode: 'FORMULA_AST',
            formulaAst: null,
            dependsOnCodes: ['COMP_B'],
            currency: 'KHR',
            taxTreatment: 'TAXABLE_TOS',
            nssfIncludable: false,
            seniorityBaseIncludable: false,
            shortfallPolicy: 'CARRY_FORWARD',
            priorityOrder: 100,
            isSystemLocked: false,
            isEnabled: true,
            visibleOnPayslip: true,
            version: 1,
            status: 'PUBLISHED',
            createdAt: new Date(),
          },
        ]),
      }),
    );

    await expect(
      service.createComponent({
        tenantId: 'tenant-1',
        code: 'COMP_B',
        nameEn: 'Comp B',
        nameKh: 'B',
        phase: 'EARNING',
        calcMode: 'FIXED',
        dependsOnCodes: ['COMP_A'],
      }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('enforces server-side reconciliation & Four-Eyes SoD on approveCycle, decrypts real bank accounts, persists balanced GL with rounding variance, and emits valid EMVCo Bakong KHQR', async () => {
    const samplePayslips: PayslipDetailRecord[] = [
      {
        payslipId: 'cycle-1:1',
        cycleId: 'cycle-1',
        payslipSeq: 1,
        tenantId: 'tenant-1',
        companyNameEn: 'Acme Cambodia Co., Ltd',
        companyNameKh: 'ក្រុមហ៊ុន អេកមី ខេមបូឌា',
        employeeId: 'emp-1',
        employeeUserId: 'emp-user-1',
        employeeCode: 'JL-001',
        fullNameEn: 'Sok Dara',
        fullNameKh: 'សុខ ដារ៉ា',
        departmentName: 'Production',
        positionTitle: 'Line Lead',
        contractType: 'UDC',
        nssfId: 'NSSF-001',
        bankCode: 'ABA',
        bankAccountMasked: '*****1234',
        periodMonth: '2026-12',
        nbcUsdKhrRate: '4050.00',
        currency: 'KHR',
        grossPayKhr: '3333462',
        nssfContributions: {
          riskEmployerKhr: '9600',
          healthEmployerKhr: '31200',
          healthEmployeeKhr: '0',
          pensionEmployeeKhr: '24000',
          pensionEmployerKhr: '24000',
        },
        gdtTosTax: '128346',
        fbtEmployerTax: '0',
        seniorityIndemnity: '923077',
        fdcSeverance: '0',
        loanDeduction: '50000',
        advanceDeduction: '100000',
        netPay: '3954193',
        netPayRoundedKhr: '3954200',
        snapshotSetHash: 'a'.repeat(64),
        status: 'CALCULATED',
        pdfObjectKey: null,
        isReversed: false,
        createdAt: new Date('2026-12-23T00:00:00Z'),
        lineItems: [],
      },
    ];

    const disbursementMap = new Map<string, EmployeeDisbursementAccountRecord>([
      [
        'emp-1',
        {
          employeeId: 'emp-1',
          employeeCode: 'JL-001',
          bankCode: 'ABA',
          bankAccountEnc: 'enc:0009871234',
          bakongAccountId: 'sok_dara@aba',
        },
      ],
    ]);

    const approveCycleAndAudit = vi.fn().mockResolvedValue({
      cycleId: 'cycle-1',
      cycleStatus: 'LOCKED' as const,
      approverId: 'approver-2',
      lockedAt: new Date('2026-12-23T00:00:00Z'),
      auditId: 'audit-99',
    });
    const recordBankExportArtifact = vi
      .fn()
      .mockResolvedValue({ artifactId: 'audit-exp-1', batchId: 'b-1' });

    const repo = createMockRepo({
      findCycleById: vi.fn().mockResolvedValue({
        cycleId: 'cycle-1',
        tenantId: 'tenant-1',
        branchId: null,
        payGroupId: null,
        snapshotId: 'snap-1',
        periodMonth: '2026-12',
        cycleCode: 'MAIN',
        cycleType: 'MONTHLY',
        payCycleDays: 30,
        serviceStartDate: new Date('2026-12-01'),
        serviceEndDate: new Date('2026-12-31'),
        nbcUsdKhrRate: '4050.00',
        cycleStatus: 'RECONCILED',
        totalDisbursement: '3954200',
        preparerId: 'preparer-1',
        approverId: null,
        glExportBatchId: null,
        lockedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      approveCycleAndAudit,
      recordBankExportArtifact,
      listPayslipsForCycle: vi.fn().mockResolvedValue(samplePayslips),
      findEmployeeDisbursementAccounts: vi.fn().mockResolvedValue(disbursementMap),
    });

    const service = buildService(repo);

    // Same preparer & approver -> 403 Forbidden
    await expect(
      service.approveCycle('tenant-1', 'cycle-1', 'preparer-1', []),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Server-side reconciliation catches tampered cycle totalDisbursement even if client sends blockingErrors: []
    const mismatchedService = buildService(
      createMockRepo({
        findCycleById: vi.fn().mockResolvedValue({
          cycleId: 'cycle-1',
          tenantId: 'tenant-1',
          branchId: null,
          payGroupId: null,
          snapshotId: 'snap-1',
          periodMonth: '2026-12',
          cycleCode: 'MAIN',
          cycleType: 'MONTHLY',
          payCycleDays: 30,
          serviceStartDate: new Date('2026-12-01'),
          serviceEndDate: new Date('2026-12-31'),
          nbcUsdKhrRate: '4050.00',
          cycleStatus: 'CALCULATED',
          totalDisbursement: '9999999', // Mismatch against payslip sum 3954200
          preparerId: 'preparer-1',
          approverId: null,
          glExportBatchId: null,
          lockedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        listPayslipsForCycle: vi.fn().mockResolvedValue(samplePayslips),
      }),
    );
    await expect(
      mismatchedService.approveCycle('tenant-1', 'cycle-1', 'approver-2', []),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Reconciled cycle + different approver -> LOCKED + WORM audit + PDF queue job
    const approved = await service.approveCycle('tenant-1', 'cycle-1', 'approver-2', []);
    expect(approved.status).toBe('LOCKED');
    expect(approved.auditId).toBe('audit-99');
    expect(approved.pdfQueue.queue).toBe('payroll-pdf-generate');
    expect(approved.pdfQueue.enqueuedCount).toBe(1);
    expect(approveCycleAndAudit).toHaveBeenCalledOnce();

    // Bank CSV export decrypts real account number (0009871234), NEVER masked ****1234!
    const bankCsv = await service.exportBankFile('tenant-1', 'cycle-1', '2026-12', 'ABA', 'approver-2');
    expect(bankCsv.recordCount).toBe(1);
    expect(bankCsv.totalAmountKhr).toBe('3954200');
    expect(bankCsv.content).toContain('JL-001');
    expect(bankCsv.content).toContain('0009871234');
    expect(bankCsv.content).not.toContain('****');

    // UI payslip detail still keeps bankAccountMasked!
    const uiSlips = await service.listCyclePayslips('tenant-1', 'cycle-1');
    expect(uiSlips.items[0].bankAccountMasked).toBe('*****1234');
    expect(uiSlips.pageInfo.total).toBe(1);

    // GL journal export persists journalPayload, includes Seniority, Loan/Advance receivables & +7 KHR rounding variance, and DEBIT === CREDIT
    const gl = await service.exportGlJournal('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    const parsed = JSON.parse(gl.content) as {
      roundingVarianceKhr: string;
      lines: Array<{ account: string; side: 'DEBIT' | 'CREDIT'; amountKhr: string }>;
    };
    const totalDebit = parsed.lines
      .filter((l) => l.side === 'DEBIT')
      .reduce((acc, l) => acc.plus(l.amountKhr), new Decimal('0'));
    const totalCredit = parsed.lines
      .filter((l) => l.side === 'CREDIT')
      .reduce((acc, l) => acc.plus(l.amountKhr), new Decimal('0'));
    expect(totalDebit.toFixed(0)).toBe(totalCredit.toFixed(0));
    expect(parsed.roundingVarianceKhr).toBe('7');
    expect(parsed.lines.some((l) => l.account === '6420-SENIORITY-SEVERANCE-EXPENSE' && l.amountKhr === '923077')).toBe(true);
    expect(parsed.lines.some((l) => l.account === '1410-STAFF-LOAN-RECEIVABLE' && l.amountKhr === '50000')).toBe(true);
    expect(parsed.lines.some((l) => l.account === '1420-STAFF-ADVANCE-RECEIVABLE' && l.amountKhr === '100000')).toBe(true);
    expect(parsed.lines.some((l) => l.account === '6490-PAYROLL-ROUNDING-VARIANCE' && l.amountKhr === '7')).toBe(true);

    const glRecordCall = recordBankExportArtifact.mock.calls.find(
      (c) => c[0].exportType === 'GL_JOURNAL',
    );
    expect(glRecordCall?.[0].journalPayload).toBeDefined();

    // Statutory exports: NSSF Portal & GDT e-Tax
    const nssfExport = await service.exportNssfPortal('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    expect(nssfExport.exportType).toBe('NSSF_PORTAL');
    expect(nssfExport.content).toContain('NSSF-001');
    expect(nssfExport.sha256Checksum).toHaveLength(64);

    const gdtExport = await service.exportGdtEtax('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    expect(gdtExport.exportType).toBe('GDT_ETAX');
    expect(gdtExport.content).toContain('128346');
    expect(gdtExport.sha256Checksum).toHaveLength(64);

    // Valid EMVCo Bakong KHQR with Tag 29, Tag 52/53/54, Tag 58 KH, Tag 59, Tag 60 Phnom Penh, Tag 99 timestamp & byte-accurate CRC-16
    expect(exportsService.computeCrc16CcittFalse('123456789')).toBe('29B1');
    const khqrExport = await service.exportBakongKhqr('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    expect(khqrExport.exportType).toBe('BAKONG_KHQR');
    const khqrJson = JSON.parse(khqrExport.content) as {
      entries: Array<{ khqrPayload: string; amountKhr: string; crc16: string; bakongAccountId: string; qrType: string }>;
    };
    expect(khqrJson.entries).toHaveLength(1);
    const entry = khqrJson.entries[0];
    expect(entry.khqrPayload).toMatch(/^000201010212/); // Dynamic 12 when amount > 0
    expect(entry.khqrPayload).toContain('29260006bakong0112sok_dara@aba');
    expect(entry.khqrPayload).toContain('520459995303116540739542005802KH');
    expect(entry.khqrPayload).toContain('6010Phnom Penh');
    expect(entry.khqrPayload).toContain('99');
    expect(entry.amountKhr).toBe('3954200');

    // Verify trailing 4-hex CRC matches exact CRC-16/CCITT-FALSE over payload body up to '6304'
    const bodyUpTo6304 = entry.khqrPayload.slice(0, -4);
    expect(bodyUpTo6304.endsWith('6304')).toBe(true);
    expect(entry.khqrPayload.slice(-4)).toBe(exportsService.computeCrc16CcittFalse(bodyUpTo6304));

    // Static QR ('11', no Tag 54) when amount is 0
    const zeroKhqr = exportsService.buildBakongKhqrBatch(
      'cycle-1',
      '2026-12',
      [
        {
          employeeCode: 'JL-099',
          fullNameEn: 'Zero Net Staff With Very Long Name Beyond Twenty Five Chars',
          fullNameKh: 'សុខ ចាន់ថា',
          nssfId: null,
          bankCode: 'ABA',
          bankAccountMasked: null,
          netPayRoundedKhr: '0',
          gdtTosTaxKhr: '0',
          fbtEmployerTaxKhr: '0',
          nssfEmployeeKhr: '0',
          nssfEmployerKhr: '0',
        },
      ],
      1735000000000,
    );
    const zeroEntry = (JSON.parse(zeroKhqr.content) as { entries: Array<{ khqrPayload: string; qrType: string }> }).entries[0];
    expect(zeroEntry.qrType).toBe('STATIC');
    expect(zeroEntry.khqrPayload).toMatch(/^000201010211/);
    expect(zeroEntry.khqrPayload).not.toContain('54010');
  });

  it('computes PAY-18/19 final settlement for both FDC (Art. 73 5% + AL encashment - StaffAdvance) and UDC (Prakas 443 Art. 4 7-day exit + AL encashment - StaffAdvance)', async () => {
    const baseCycle = {
      cycleId: 'cycle-off-1',
      tenantId: 'tenant-1',
      branchId: null,
      payGroupId: null,
      snapshotId: 'snap-prod-1',
      periodMonth: '2026-12',
      cycleCode: 'OFF-FINAL',
      cycleType: 'OFF_CYCLE',
      payCycleDays: 30,
      serviceStartDate: new Date('2026-12-01T00:00:00Z'),
      serviceEndDate: new Date('2026-12-31T00:00:00Z'),
      nbcUsdKhrRate: '4050.00',
      cycleStatus: 'DRAFT',
      totalDisbursement: '0',
      preparerId: 'hr-1',
      approverId: null,
      glExportBatchId: null,
      lockedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const prodSnap = {
      snapshotId: 'snap-prod-1',
      tenantId: 'tenant-1',
      moduleKey: 'PAYROLL',
      versionTag: 'KH-MLVT-GDT-2026.1',
      rulePayload: {},
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
      frozenHash: 'b'.repeat(64),
      isStatutoryOverride: false,
      status: 'PUBLISHED',
    };

    const fdcFact: PayrollEmployeeFact = {
      employeeId: 'emp-fdc-exit',
      employeeCode: 'JL-009',
      fullNameEn: 'Sorn Makara',
      fullNameKh: 'សន មករា',
      contractType: 'FDC',
      residencyStatus: 'RESIDENT',
      dependentsCount: 0,
      enableSalaryTax: true,
      enableSeniority: false,
      baseSalaryAmount: '1300000',
      fullContractBaseSalaryAmount: '1300000',
      salaryCurrency: 'KHR',
      divisorMode: 'FIXED_26',
      hireDate: new Date('2024-12-01T00:00:00Z'),
      terminationDate: new Date('2026-12-15T00:00:00Z'),
      workedDaysInSemester: 0,
      tenureMonths: 24,
      opening6mWageHistoryKhr: [],
      priorFdcGrossWagesTotalKhr: '28500000',
      priorLockedNexhrFdcGrossKhr: '1500000',
      currentFdcGrossWagesTotalKhr: '0',
      fringeBenefitAmountKhr: '0',
      loanDeductionKhr: '0',
      advanceDeductionKhr: '300000',
      totalActiveAdvanceBalanceKhr: '300000',
      unusedAnnualLeaveDays: '4',
      allowancesKhr: '0',
      overtimePayKhr: '0',
      bonusKhr: '0',
      bankCode: 'ABA',
      bankAccountMasked: '****0009',
    };

    const udcFact: PayrollEmployeeFact = {
      employeeId: 'emp-udc-exit',
      employeeCode: 'JL-011',
      fullNameEn: 'Mouk Rathana',
      fullNameKh: 'ម៉ុក រតនា',
      contractType: 'UDC',
      residencyStatus: 'RESIDENT',
      dependentsCount: 1,
      enableSalaryTax: true,
      enableSeniority: true,
      baseSalaryAmount: '1560000',
      fullContractBaseSalaryAmount: '1560000',
      salaryCurrency: 'KHR',
      divisorMode: 'FIXED_26',
      hireDate: new Date('2026-03-15T00:00:00Z'),
      terminationDate: new Date('2026-12-15T00:00:00Z'),
      workedDaysInSemester: 60, // >= 26 days unfinished semester -> Prakas 443 Art. 4 = 7 days!
      tenureMonths: 9,
      opening6mWageHistoryKhr: Array.from({ length: 6 }, () => '1560000'),
      priorFdcGrossWagesTotalKhr: '0',
      currentFdcGrossWagesTotalKhr: '0',
      fringeBenefitAmountKhr: '0',
      loanDeductionKhr: '0',
      advanceDeductionKhr: '200000',
      totalActiveAdvanceBalanceKhr: '200000',
      unusedAnnualLeaveDays: '5',
      allowancesKhr: '0',
      overtimePayKhr: '0',
      bonusKhr: '0',
      bankCode: 'ABA',
      bankAccountMasked: '****0011',
    };

    const upsertFinalSettlementPayslip = vi.fn().mockResolvedValue({
      cycleId: 'cycle-off-1',
      payslipSeq: 1,
      totalDisbursementKhr: '1000000',
    });

    const repo = createMockRepo({
      findCycleById: vi.fn().mockResolvedValue(baseCycle),
      findSnapshotById: vi.fn().mockResolvedValue(prodSnap),
      loadPayrollFacts: vi.fn().mockResolvedValue([fdcFact, udcFact]),
      upsertFinalSettlementPayslip,
    });
    const service = buildService(repo);

    // 1. FDC Final Settlement (Dec 1..Dec 15 = 13 Mon-Sat working days out of 26 -> 0.50 proration = 650,000 KHR)
    const fdcRes = await service.calculateFinalSettlement({
      tenantId: 'tenant-1',
      cycleId: 'cycle-off-1',
      employeeId: 'emp-fdc-exit',
      terminationDate: '2026-12-15',
      actorUserId: 'hr-1',
    });
    expect(fdcRes.activeServiceDays).toBe(13);
    expect(fdcRes.proRataBaseSalaryKhr).toBe('650000');
    // 4 unused AL days * (1,300,000 / 26) = 200,000 KHR
    expect(fdcRes.unusedLeaveEncashmentKhr).toBe('200000');
    // FDC 5% = (28,500,000 + 1,500,000 + 650,000) * 0.05 = 30,650,000 * 0.05 = 1,532,500 KHR
    expect(fdcRes.fdcSeveranceKhr).toBe('1532500');
    expect(fdcRes.appliedAdvanceDeductionKhr).toBe('300000');
    expect(fdcRes.unrecoveredAdvanceShortfallKhr).toBe('0');
    expect(upsertFinalSettlementPayslip).toHaveBeenCalledOnce();

    // 2. UDC Final Settlement (workedDaysInSemester = 60 -> 7 days Prakas 443 Art. 4 indemnity)
    const udcRes = await service.calculateFinalSettlement({
      tenantId: 'tenant-1',
      cycleId: 'cycle-off-1',
      employeeId: 'emp-udc-exit',
      terminationDate: '2026-12-15',
      actorUserId: 'hr-1',
    });
    expect(udcRes.proRataBaseSalaryKhr).toBe('780000'); // 13/26 * 1,560,000
    expect(udcRes.unusedLeaveEncashmentKhr).toBe('300000'); // 5 * (1,560,000 / 26)
    expect(udcRes.udcTerminationSeniorityDays).toBe('7.00');
    // 6m total = 6 * 1,560,000 = 9,360,000; daily = 9,360,000 / 156 = 60,000; * 7 days = 420,000 KHR
    expect(udcRes.udcTerminationSeniorityKhr).toBe('420000');
    expect(udcRes.appliedAdvanceDeductionKhr).toBe('200000');
  });

  it('guards calculateCycle (409), approveCycle (409), and markCyclePaid (LOCKED -> PAID only)', async () => {
    const baseCycle = {
      cycleId: 'cycle-locked',
      tenantId: 'tenant-1',
      branchId: null,
      payGroupId: null,
      snapshotId: 'snap-1',
      periodMonth: '2026-12',
      cycleCode: 'MAIN',
      cycleType: 'MONTHLY',
      payCycleDays: 30,
      serviceStartDate: new Date('2026-12-01'),
      serviceEndDate: new Date('2026-12-31'),
      nbcUsdKhrRate: '4050.00',
      cycleStatus: 'LOCKED',
      totalDisbursement: '4104200',
      preparerId: 'preparer-1',
      approverId: 'approver-2',
      glExportBatchId: null,
      lockedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const markCyclePaidAndAudit = vi.fn().mockResolvedValue({
      cycleId: 'cycle-locked',
      cycleStatus: 'PAID' as const,
      paidByUserId: 'owner-1',
      paidAt: new Date('2026-12-25T00:00:00Z'),
      totalDisbursementKhr: '4104200',
      auditId: 'audit-paid-1',
    });

    const repo = createMockRepo({
      findCycleById: vi.fn().mockResolvedValue(baseCycle),
      markCyclePaidAndAudit,
    });
    const service = buildService(repo);

    await expect(
      service.calculateCycle({
        tenantId: 'tenant-1',
        cycleId: 'cycle-locked',
        periodMonth: '2026-12',
        cycleCode: 'MAIN',
        nbcUsdKhrRate: '4050',
        preparerId: 'preparer-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    // Approve on already-LOCKED cycle -> 409 Conflict
    await expect(
      service.approveCycle('tenant-1', 'cycle-locked', 'approver-2', []),
    ).rejects.toBeInstanceOf(ConflictException);

    // LOCKED -> PAID succeeds
    const paid = await service.markCyclePaid({
      tenantId: 'tenant-1',
      cycleId: 'cycle-locked',
      actorUserId: 'owner-1',
      paymentReference: 'ABA-TX-9001',
    });
    expect(paid.status).toBe('PAID');
    expect(paid.auditId).toBe('audit-paid-1');

    // CALCULATED -> PAID fails with 409 Conflict (must LOCK first!)
    repo.findCycleById = vi.fn().mockResolvedValue({ ...baseCycle, cycleStatus: 'CALCULATED' });
    await expect(
      service.markCyclePaid({
        tenantId: 'tenant-1',
        cycleId: 'cycle-locked',
        actorUserId: 'owner-1',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('enforces SELF ownership + custom TENANT scope on getPayslipExplain/renderPayslipPdf and streams frozen R2 PDF when LOCKED', async () => {
    const payslip: PayslipDetailRecord = {
      payslipId: 'cycle-1:1',
      cycleId: 'cycle-1',
      payslipSeq: 1,
      tenantId: 'tenant-1',
      companyNameEn: 'Dynamic Co',
      companyNameKh: 'ក្រុមហ៊ុន',
      employeeId: 'emp-1',
      employeeUserId: 'owner-user',
      employeeCode: 'JL-001',
      fullNameEn: 'Sok Dara',
      fullNameKh: 'សុខ ដារ៉ា',
      departmentName: 'Finance',
      positionTitle: 'Accountant',
      contractType: 'UDC',
      nssfId: null,
      bankCode: 'ABA',
      bankAccountMasked: '****1234',
      periodMonth: '2026-12',
      nbcUsdKhrRate: '4050.00',
      currency: 'KHR',
      grossPayKhr: '1500000',
      nssfContributions: {
        riskEmployerKhr: '12000',
        healthEmployerKhr: '31200',
        pensionEmployerKhr: '24000',
        pensionEmployeeKhr: '24000',
      },
      gdtTosTax: '0',
      fbtEmployerTax: '40000',
      seniorityIndemnity: '150000',
      fdcSeverance: '0',
      loanDeduction: '10000',
      advanceDeduction: '20000',
      netPay: '1596000',
      netPayRoundedKhr: '1596000',
      snapshotSetHash: 'a'.repeat(64),
      status: 'LOCKED',
      pdfObjectKey: 'tenants/tenant-1/payroll/cycle-1/payslip-1.pdf',
      isReversed: false,
      lockedAt: new Date('2026-12-25T10:00:00Z'),
      createdAt: new Date('2026-12-20T10:00:00Z'),
      lineItems: [
        {
          payslipSeq: 1,
          lineSeq: 1,
          componentCode: 'BASIC_SALARY',
          componentVer: 1,
          phase: 'EARNING',
          qty: '1',
          rate: '1350001',
          currency: 'KHR',
          amountNative: '1350001',
          amountKhr: '1350001',
          fxRate: '4050.00',
          explainText: 'Exact integer KHR base',
        },
        {
          payslipSeq: 1,
          lineSeq: 2,
          componentCode: 'DAY_OT',
          componentVer: 1,
          phase: 'EARNING',
          qty: '4.50',
          rate: '149999',
          currency: 'KHR',
          amountNative: '149999',
          amountKhr: '149999',
          fxRate: '4050.00',
          explainText: 'Day OT',
        },
      ],
    };

    const frozenBytes = Buffer.from('%PDF-1.4\n%FROZEN-R2-ARTIFACT\n%%EOF\n', 'utf8');
    const tryFetchStoredPayslipPdf = vi.fn().mockResolvedValue(frozenBytes);
    const renderAndStorePayslipPdf = vi.fn();
    const delivery = {
      tryFetchStoredPayslipPdf,
      renderAndStorePayslipPdf,
      enqueueBatchSafe: vi.fn(),
      enqueueBatch: vi.fn(),
    } as unknown as PayslipPdfDeliveryService;

    const service = buildService(
      createMockRepo({ findPayslipDetail: vi.fn().mockResolvedValue(payslip) }),
      delivery,
    );

    // Another EMPLOYEE without TENANT scope -> 403 Forbidden
    await expect(
      service.getPayslipExplain('tenant-1', 'cycle-1:1', {
        userId: 'other-user',
        roleKeys: ['EMPLOYEE'],
        hasTenantScope: false,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Custom role ('FINANCE_AUDITOR') with hasTenantScope: true -> ALLOWED (no false 403!)
    const customRoleExplain = await service.getPayslipExplain('tenant-1', 'cycle-1:1', {
      userId: 'auditor-user',
      roleKeys: ['FINANCE_AUDITOR'],
      hasTenantScope: true,
    });
    expect(customRoleExplain.employeeCode).toBe('JL-001');

    // Streams frozen R2 PDF directly when status === 'LOCKED' and pdfObjectKey exists!
    const streamed = await service.renderPayslipPdf('tenant-1', 'cycle-1:1', {
      userId: 'auditor-user',
      roleKeys: ['FINANCE_AUDITOR'],
      hasTenantScope: true,
    });
    expect(streamed.buffer.equals(frozenBytes)).toBe(true);
    expect(tryFetchStoredPayslipPdf).toHaveBeenCalledWith(
      'tenant-1',
      'tenants/tenant-1/payroll/cycle-1/payslip-1.pdf',
    );
    expect(renderAndStorePayslipPdf).not.toHaveBeenCalled();

    // Reusable worker mapper preserves exact integer KHR (1350001 + 149999) and lockedAt payDate
    const workerInput = buildPayslipRenderInputFromDetail(payslip);
    expect(workerInput.baseSalaryKhr).toBe(1350001);
    expect(workerInput.dayOtHours).toBe(4.5);
    expect(workerInput.dayOtPayKhr).toBe(149999);
    expect(workerInput.prakas443SeniorityKhr).toBe(150000);
    expect(workerInput.loanDeductionKhr).toBe(10000);
    expect(workerInput.advanceDeductionKhr).toBe(20000);
    expect(workerInput.fbtEmployerKhr).toBe(40000);
    expect(workerInput.payDate).toBe('2026-12-25');

    // Rejects missing/zero FX rate on payslip instead of falling back to 4100
    expect(() =>
      buildPayslipRenderInputFromDetail({ ...payslip, nbcUsdKhrRate: '0' }),
    ).toThrow(UnprocessableEntityException);

    // opening6mWageHistory standardized object array + legacy string array
    expect(
      parseOpening6mWageHistory([
        { period: '2026-06', grossWageKhr: 1200000 },
        { period: '2026-07', grossWageKhr: '1300000' },
      ]),
    ).toEqual(['1200000', '1300000']);
  });

  it('rejects NaN, Infinity, negative statutory inputs, division-by-zero, and uncovered GDT brackets', () => {
    const policy = inheritance.resolveEffectivePolicy(null, null, false);

    // NSSF rejects NaN, Infinity, negative gross wages
    expect(() => engine.calculateNssf(new Decimal('NaN'), policy)).toThrow(UnprocessableEntityException);
    expect(() => engine.calculateNssf(new Decimal('Infinity'), policy)).toThrow(UnprocessableEntityException);
    expect(() => engine.calculateNssf(new Decimal('-1'), policy)).toThrow(UnprocessableEntityException);

    // GDT ToS rejects negative dependents, negative gross, negative FBT, empty/uncovered brackets
    expect(() =>
      engine.calculateGdtTosAndFbt(new Decimal('1000000'), new Decimal('0'), -1, 'RESIDENT', new Decimal('0'), true, policy),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      engine.calculateGdtTosAndFbt(new Decimal('-100'), new Decimal('0'), 0, 'RESIDENT', new Decimal('0'), true, policy),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      engine.calculateGdtTosAndFbt(new Decimal('1000000'), new Decimal('0'), 0, 'RESIDENT', new Decimal('-5'), true, policy),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      engine.calculateGdtTosAndFbt(
        new Decimal('5000000'),
        new Decimal('0'),
        0,
        'RESIDENT',
        new Decimal('0'),
        true,
        { ...policy, gdtTosBrackets: [] },
      ),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      engine.calculateGdtTosAndFbt(
        new Decimal('5000000'),
        new Decimal('0'),
        0,
        'RESIDENT',
        new Decimal('0'),
        true,
        {
          ...policy,
          gdtTosBrackets: [
            {
              minInclusiveKhr: new Decimal('0'),
              maxInclusiveKhr: new Decimal('1500000'),
              rate: new Decimal('0'),
              deductionKhr: new Decimal('0'),
            },
          ],
        },
      ),
    ).toThrow(UnprocessableEntityException);

    // Prakas 443 rejects divisor <= 0 and negative worked days / wages
    expect(() =>
      engine.calculatePrakas443Seniority(
        'UDC',
        true,
        true,
        156,
        [new Decimal('1000000')],
        { ...policy, prakas443Divisor: new Decimal('0') },
        12,
      ),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      engine.calculatePrakas443UdcTerminationSeniority(
        true,
        60,
        [new Decimal('1000000')],
        { ...policy, prakas443Divisor: new Decimal('0') },
      ),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      engine.calculatePrakas443Seniority('UDC', true, true, -10, [new Decimal('1000000')], policy, 12),
    ).toThrow(UnprocessableEntityException);

    // FDC severance rejects negative prior/current wages
    expect(() =>
      engine.calculateFdcSeverance('FDC', true, new Decimal('-100'), new Decimal('0'), policy),
    ).toThrow(UnprocessableEntityException);
  });

  it('enforces statutory override governance, rejects invalid override params, and blocks AST bypasses', () => {
    // Deviation with isStatutoryOverride = false -> rejected
    expect(() =>
      inheritance.resolveEffectivePolicy('snap-bad-1', 'CUSTOM-1', false, {
        nssf: { pension_min_khr: 200000 },
      }),
    ).toThrow(UnprocessableEntityException);

    // Deviation with isStatutoryOverride = true but missing/blank overrideReason -> rejected
    expect(() =>
      inheritance.resolveEffectivePolicy('snap-bad-2', 'CUSTOM-2', true, {
        nssf: { pension_min_khr: 200000 },
      }),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      inheritance.resolveEffectivePolicy('snap-bad-3', 'CUSTOM-3', true, {
        overrideReason: '   ',
        nssf: { pension_min_khr: 200000 },
      }),
    ).toThrow(UnprocessableEntityException);

    // Valid deviation with isStatutoryOverride = true and non-empty overrideReason -> accepted
    const validOverride = inheritance.resolveEffectivePolicy(
      'snap-ok',
      'CUSTOM-OK',
      true,
      { nssf: { pension_min_khr: 200000 } },
      'Advisor-approved transitional policy',
    );
    expect(validOverride.nssfPensionMinKhr.toNumber()).toBe(200000);
    expect(validOverride.overrideReason).toBe('Advisor-approved transitional policy');

    // Invalid clamp range (min > max) & negative rate -> rejected
    expect(() =>
      inheritance.resolveEffectivePolicy('snap-clamp', 'CLAMP', true, {
        overrideReason: 'test',
        nssf: { risk_health_min_khr: 2000000, risk_health_max_khr: 1200000 },
      }),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      inheritance.resolveEffectivePolicy('snap-neg', 'NEG', true, {
        overrideReason: 'test',
        nssf: { occupational_risk_employer: -0.01 },
      }),
    ).toThrow(UnprocessableEntityException);
    expect(() =>
      inheritance.resolveEffectivePolicy('snap-nan', 'NAN', true, {
        overrideReason: 'test',
        gdt_tos: { fbt_employer_rate: 'NaN' },
      }),
    ).toThrow(UnprocessableEntityException);

    // Formula AST safety: div-by-zero, prototype pollution, non-array args, empty ADD/MUL, DAG dupes
    expect(() =>
      inheritance.evaluateFormulaAst(
        { op: 'DIV', args: [{ op: 'CONST', value: '100' }, { op: 'CONST', value: '0' }] },
        {},
      ),
    ).toThrow(/Division by zero/);
    expect(inheritance.validateFormulaAst({ op: 'VAR', name: '__proto__' }).valid).toBe(false);
    expect(inheritance.validateFormulaAst({ op: 'VAR', name: 'prototype' }).valid).toBe(false);
    expect(inheritance.validateFormulaAst({ op: 'ADD', args: 'bad' as unknown as FormulaNode[] }).valid).toBe(false);
    expect(() => inheritance.evaluateFormulaAst({ op: 'ADD', args: [] }, {})).toThrow(/at least 1 argument/);
    expect(() => inheritance.evaluateFormulaAst({ op: 'MUL', args: [] }, {})).toThrow(/at least 1 argument/);
    expect(inheritance.validateFormulaAst({ op: 'CONST', value: '1e10abc' }).valid).toBe(false);
    expect(
      inheritance.validateAndSortComponentsDag([
        { code: 'DUP', dependsOnCodes: [] },
        { code: 'dup', dependsOnCodes: [] },
      ]).valid,
    ).toBe(false);
  });
});
