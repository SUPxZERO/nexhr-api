import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { ConflictException, ForbiddenException, UnprocessableEntityException } from '@nestjs/common';
import Decimal from 'decimal.js';
import { describe, expect, it, vi } from 'vitest';
import type { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import {
  parseOpening6mWageHistory,
  type IPayrollRepository,
  type PayslipDetailRecord,
} from '../data-access/interfaces/payroll.repository.interface';
import { PayrollComplianceService } from './payroll-compliance.service';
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

function createMockRepo(overrides?: Partial<IPayrollRepository>): IPayrollRepository {
  return {
    findStatutorySnapshot: vi.fn().mockResolvedValue(null),
    loadPayrollFacts: vi.fn().mockResolvedValue([]),
    savePayrollRunAndTraces: vi.fn().mockResolvedValue({
      cycleId: 'cycle-1',
      savedPayslipCount: 0,
      savedTraceCount: 0,
      savedLineItemCount: 0,
    }),
    findPreviousCycleTotals: vi.fn().mockResolvedValue(null),
    recordBankExportArtifact: vi.fn().mockResolvedValue({ artifactId: 'audit-1', batchId: 'b-1' }),
    listPayGroups: vi.fn().mockResolvedValue([]),
    createPayGroup: vi.fn(),
    listComponents: vi.fn().mockResolvedValue([]),
    createComponent: vi.fn(),
    listCycles: vi.fn().mockResolvedValue([]),
    findCycleById: vi.fn().mockResolvedValue(null),
    createCycle: vi.fn(),
    approveCycleAndAudit: vi.fn(),
    listPayslipsForCycle: vi.fn().mockResolvedValue([]),
    listPayslipsForUser: vi.fn().mockResolvedValue([]),
    findPayslipDetail: vi.fn().mockResolvedValue(null),
    findPayslipTrace: vi.fn().mockResolvedValue(null),
    updatePayslipPdfKey: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function buildService(repo: IPayrollRepository) {
  const inheritance = new StatutoryInheritanceFormulaService();
  const engine = new CambodianStatutoryEnginesService();
  const commit = new PayrollCycleTwoPhaseCommitService();
  const delivery = new PayslipPdfDeliveryService();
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

  it('achieves 30/30 exact 0 KHR variance against FROZEN_MANIFEST.json (total net = 118,390,525 KHR)', () => {
    const manifest = loadFrozenManifest();
    const policy = inheritance.resolveEffectivePolicy(
      'snap-jl-seed-v1',
      'JL-SEED-V1-PARITY',
      true,
      {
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

  it('uses Sub-Decree 32 default nssf.pension_min_khr = 400,000 while keeping Risk/Health [200,000, 1,200,000]', () => {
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

  it('enforces AST DAG depth <= 8 and node <= 64 limits with zero eval', () => {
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

    // Depth 9 chain
    let deep: FormulaNode = { op: 'CONST', value: '1' };
    for (let i = 0; i < 9; i += 1) {
      deep = { op: 'ADD', args: [deep] };
    }
    expect(inheritance.validateFormulaAst(deep).valid).toBe(false);
    expect(() => inheritance.evaluateFormulaAst(deep, {})).toThrow(/maximum allowed depth/);

    // > 64 nodes
    const wide: FormulaNode = {
      op: 'ADD',
      args: Array.from({ length: 65 }, () => ({ op: 'CONST', value: '1' })),
    };
    expect(inheritance.validateFormulaAst(wide).valid).toBe(false);
    expect(() => inheritance.evaluateFormulaAst(wide, {})).toThrow(/maximum allowed node count/);
  });

  it('enforces Four-Eyes SoD on approveCycle, persists LOCKED, and exports real cycle payslips with balanced GL', async () => {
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
        bankAccountMasked: '****1234',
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
        loanDeduction: '0',
        advanceDeduction: '0',
        netPay: '4104193',
        netPayRoundedKhr: '4104200',
        snapshotSetHash: 'a'.repeat(64),
        status: 'CALCULATED',
        pdfObjectKey: null,
        isReversed: false,
        createdAt: new Date(),
        lineItems: [],
      },
    ];

    const approveCycleAndAudit = vi.fn().mockResolvedValue({
      cycleId: 'cycle-1',
      cycleStatus: 'LOCKED' as const,
      approverId: 'approver-2',
      lockedAt: new Date('2026-12-23T00:00:00Z'),
      auditId: 'audit-99',
    });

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
        totalDisbursement: '4104200',
        preparerId: 'preparer-1',
        approverId: null,
        glExportBatchId: null,
        lockedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      approveCycleAndAudit,
      listPayslipsForCycle: vi.fn().mockResolvedValue(samplePayslips),
    });

    const service = buildService(repo);

    // Same preparer & approver -> 403 Forbidden
    await expect(
      service.approveCycle('tenant-1', 'cycle-1', 'preparer-1', []),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Different approver -> LOCKED + WORM audit + PDF queue job
    const approved = await service.approveCycle('tenant-1', 'cycle-1', 'approver-2', []);
    expect(approved.status).toBe('LOCKED');
    expect(approved.auditId).toBe('audit-99');
    expect(approved.pdfQueue.queue).toBe('payroll-pdf-generate');
    expect(approved.pdfQueue.enqueuedCount).toBe(1);
    expect(approveCycleAndAudit).toHaveBeenCalledOnce();

    // Bank CSV export uses real persisted payslips (NOT [])
    const bankCsv = await service.exportBankFile('tenant-1', 'cycle-1', '2026-12', 'ABA', 'approver-2');
    expect(bankCsv.recordCount).toBe(1);
    expect(bankCsv.totalAmountKhr).toBe('4104200');
    expect(bankCsv.content).toContain('JL-001');

    // GL journal export uses real persisted payslips & DEBIT === CREDIT
    const gl = await service.exportGlJournal('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    const parsed = JSON.parse(gl.content) as {
      lines: Array<{ side: 'DEBIT' | 'CREDIT'; amountKhr: string }>;
    };
    const totalDebit = parsed.lines
      .filter((l) => l.side === 'DEBIT')
      .reduce((acc, l) => acc.plus(l.amountKhr), new Decimal('0'));
    const totalCredit = parsed.lines
      .filter((l) => l.side === 'CREDIT')
      .reduce((acc, l) => acc.plus(l.amountKhr), new Decimal('0'));
    expect(totalDebit.toFixed(0)).toBe(totalCredit.toFixed(0));
    expect(totalDebit.gt(0)).toBe(true);

    // New statutory exports: NSSF Portal, GDT e-Tax, Bakong KHQR
    const nssfExport = await service.exportNssfPortal('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    expect(nssfExport.exportType).toBe('NSSF_PORTAL');
    expect(nssfExport.content).toContain('NSSF-001');
    expect(nssfExport.sha256Checksum).toHaveLength(64);

    const gdtExport = await service.exportGdtEtax('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    expect(gdtExport.exportType).toBe('GDT_ETAX');
    expect(gdtExport.content).toContain('128346');
    expect(gdtExport.sha256Checksum).toHaveLength(64);

    const khqrExport = await service.exportBakongKhqr('tenant-1', 'cycle-1', '2026-12', 'approver-2');
    expect(khqrExport.exportType).toBe('BAKONG_KHQR');
    const khqrJson = JSON.parse(khqrExport.content) as {
      entries: Array<{ khqrPayload: string; amountKhr: string }>;
    };
    expect(khqrJson.entries).toHaveLength(1);
    expect(khqrJson.entries[0].khqrPayload).toMatch(/^000201/);
    expect(khqrJson.entries[0].amountKhr).toBe('4104200');
  });

  it('guards calculateCycle against non-DRAFT/CALCULATED cycles (409) and approveCycle via assertValidTransition (409)', async () => {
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
      totalDisbursement: '0',
      preparerId: 'preparer-1',
      approverId: 'approver-2',
      glExportBatchId: null,
      lockedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const repo = createMockRepo({
      findCycleById: vi.fn().mockResolvedValue(baseCycle),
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

    // Approve on DRAFT cycle -> 409 Conflict
    repo.findCycleById = vi.fn().mockResolvedValue({ ...baseCycle, cycleStatus: 'DRAFT' });
    await expect(
      service.approveCycle('tenant-1', 'cycle-locked', 'approver-2', []),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('enforces SELF ownership on getPayslipExplain and parses gdt_tos + annual_tax_exempt_cap_khr + opening6mWageHistory', async () => {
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
      nssfContributions: {},
      gdtTosTax: '0',
      fbtEmployerTax: '0',
      seniorityIndemnity: '0',
      fdcSeverance: '0',
      loanDeduction: '0',
      advanceDeduction: '0',
      netPay: '1476000',
      netPayRoundedKhr: '1476000',
      snapshotSetHash: 'a'.repeat(64),
      status: 'LOCKED',
      pdfObjectKey: null,
      isReversed: false,
      createdAt: new Date(),
      lineItems: [],
    };
    const service = buildService(
      createMockRepo({ findPayslipDetail: vi.fn().mockResolvedValue(payslip) }),
    );

    // Another EMPLOYEE -> 403 Forbidden
    await expect(
      service.getPayslipExplain('tenant-1', 'cycle-1:1', {
        userId: 'other-user',
        roleKeys: ['EMPLOYEE'],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // Owner -> allowed
    const own = await service.getPayslipExplain('tenant-1', 'cycle-1:1', {
      userId: 'owner-user',
      roleKeys: ['EMPLOYEE'],
    });
    expect(own.employeeCode).toBe('JL-001');

    // HR_ADMIN -> allowed
    const admin = await service.getPayslipExplain('tenant-1', 'cycle-1:1', {
      userId: 'hr-user',
      roleKeys: ['HR_ADMIN'],
    });
    expect(admin.employeeCode).toBe('JL-001');

    // gdt_tos + annual_tax_exempt_cap_khr
    const policy = inheritance.resolveEffectivePolicy('s1', 'V2', false, {
      statutory_parameters: {
        gdt_tos: {
          dependent_relief_khr: 200000,
          fbt_employer_rate: 0.2,
          deduct_nssf_employee: true,
        },
        prakas_443: {
          annual_tax_exempt_cap_khr: 5000000,
        },
      },
    });
    expect(policy.gdtDependentReliefKhr.toNumber()).toBe(200_000);
    expect(policy.prakas443AnnualExemptionCapKhr.toNumber()).toBe(5_000_000);

    // opening6mWageHistory standardized object array + legacy string array
    expect(
      parseOpening6mWageHistory([
        { period: '2026-06', grossWageKhr: 1200000 },
        { period: '2026-07', grossWageKhr: '1300000' },
      ]),
    ).toEqual(['1200000', '1300000']);
    expect(parseOpening6mWageHistory(['1100000', 1150000])).toEqual(['1100000', '1150000']);
  });
});
