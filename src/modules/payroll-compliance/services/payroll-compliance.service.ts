import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { authenticator } from 'otplib';
import type { RequiredScopeTier } from '../../../common/decorators';
import { MAX_BULK_ITEMS } from '../../../common/dto/bulk-action.dto';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import {
  SortDirection,
  decodeCursor,
  encodeCursor,
  parseListQuery,
  type ListEnvelope,
} from '../../../common/dto/list-query.dto';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../common/utils/bilingual-search.util';
import type { FrozenRuleContext } from '../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import type {
  PayslipRenderInput,
  PayslipRenderResult,
} from '../../../core/typst/typst-payslip.service';
import {
  PAYROLL_REPOSITORY,
  type IPayrollRepository,
  type PayGroupRecord,
  type PayrollComponentRecord,
  type PayrollCycleSummary,
  type PayrollEmployeeFact,
  type PayslipDetailRecord,
  type PayslipLineItemPersistRecord,
  type PayslipPersistRecord,
  type RecordPayrollWormAuditInput,
  type RuleTracePersistRecord,
} from '../data-access/interfaces/payroll.repository.interface';
import {
  FDC_SEVERANCE_RATE,
  GDT_DEPENDENT_RELIEF_KHR,
  GDT_FBT_EMPLOYER_RATE,
  GDT_NON_RESIDENT_TOS_RATE,
  GDT_TOS_BRACKETS_KHR,
  NET_PAY_ROUNDING_KHR,
  NSSF_HEALTH_EMPLOYER_CAP_KHR,
  NSSF_HEALTH_EMPLOYER_RATE,
  NSSF_PENSION_EMPLOYEE_RATE,
  NSSF_PENSION_EMPLOYER_RATE,
  NSSF_PENSION_MAX_KHR,
  NSSF_PENSION_MIN_KHR,
  NSSF_RISK_EMPLOYER_RATE,
  NSSF_RISK_HEALTH_MAX_KHR,
  NSSF_RISK_HEALTH_MIN_KHR,
  PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
  PRAKAS_443_MID_SEMESTER_MIN_DAYS,
  PRAKAS_443_MIN_TENURE_MONTHS,
  PRAKAS_443_SEMESTER_DAYS_BASE,
  PRAKAS_443_WORKING_DAYS_DIVISOR,
  STATUTORY_DEFAULT_VERSION,
  roundToNearest100Khr,
} from './constants/cambodian-statutory.constants';
import {
  CambodianStatutoryEnginesService,
  type EmployeePayrollCalculation,
} from './sub-modules/cambodian-statutory-engines.service';
import {
  StatutoryInheritanceFormulaService,
  type FormulaNode,
  type FormulaValidationResult,
} from './sub-modules/statutory-inheritance-formula.service';
import {
  PayrollCycleTwoPhaseCommitService,
  type CycleVarianceReport,
  type PayrollLifecycleStatus,
} from './sub-modules/payroll-cycle-two-phase-commit.service';
import { PayslipPdfDeliveryService } from './sub-modules/payslip-pdf-delivery.service';
import {
  StatutoryBankKhqrExportsService,
  type CycleCsvExportRow,
  type CyclesExcelArtifact,
  type ExportLineItem,
  type PayslipRegisterCsvArtifact,
  type PayslipRegisterExcelArtifact,
  type SupportedBankCode,
} from './sub-modules/statutory-bank-khqr-exports.service';

export interface CreateCycleInput {
  tenantId: string;
  periodMonth: string;
  cycleCode: string;
  cycleType?: string;
  branchId?: string | null;
  payGroupId?: string | null;
  payCycleDays?: number;
  serviceStartDate?: string;
  serviceEndDate?: string;
  nbcUsdKhrRate: string;
  snapshotId?: string | null;
  preparerId: string;
}

export interface PayslipAccessActor {
  userId: string;
  roleKeys?: string[];
  /** Explicit effectiveScope tier from Dynamic RBAC guard (strictly honored, never escalated). */
  effectiveScope?: RequiredScopeTier;
  /** Legacy compatibility flag (treated as TENANT when true, SELF when false). */
  hasTenantScope?: boolean;
  actorEmployeeId?: string | null;
  actorBranchId?: string | null;
  actorDepartmentId?: string | null;
}

interface ResolvedPayslipScopeContext {
  scope: RequiredScopeTier;
  userId: string;
  employeeId: string | null;
  branchId: string | null;
  departmentId: string | null;
}

const STRICT_POSITIVE_INT_RE = /^[1-9]\d{0,9}$/;
const BULK_PAYSLIP_TARGET_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?::[1-9]\d{0,9})?$/i;

export interface AdditiveListFilter {
  q?: string;
  sortBy?: string;
  sortDir?: SortDirection | 'asc' | 'desc';
  limit?: number;
}

export interface CycleListFilter extends AdditiveListFilter {
  cycleId?: string;
  branchId?: string;
  status?: string;
  period?: string;
}

export interface CyclePayslipListFilter extends AdditiveListFilter {
  cycleId?: string;
  branchId?: string;
  departmentId?: string;
  status?: string;
  period?: string;
  cursor?: string;
  includeFacets?: boolean | string;
}

const PAYSLIP_SORT_ALLOWLIST = {
  payslipSeq: 'payslipSeq',
  employeeCode: 'employeeCode',
  fullNameEn: 'fullNameEn',
  fullNameKh: 'fullNameKh',
  branchName: 'branchName',
  departmentName: 'departmentName',
  periodMonth: 'periodMonth',
  grossPayKhr: 'grossPayKhr',
  netPayRoundedKhr: 'netPayRoundedKhr',
  status: 'status',
  createdAt: 'createdAt',
} as const;

const CYCLE_SORT_ALLOWLIST = {
  periodMonth: 'periodMonth',
  cycleCode: 'cycleCode',
  cycleStatus: 'cycleStatus',
  totalDisbursement: 'totalDisbursement',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
} as const;

const MY_PAYSLIP_SORT_ALLOWLIST = {
  createdAt: 'createdAt',
  periodMonth: 'periodMonth',
  netPayRoundedKhr: 'netPayRoundedKhr',
  grossPayKhr: 'grossPayKhr',
  status: 'status',
  payslipSeq: 'payslipSeq',
} as const;

const PAY_GROUP_SORT_ALLOWLIST = {
  code: 'code',
  nameEn: 'nameEn',
  nameKh: 'nameKh',
  cycleType: 'cycleType',
  createdAt: 'createdAt',
} as const;

const COMPONENT_SORT_ALLOWLIST = {
  priorityOrder: 'priorityOrder',
  code: 'code',
  nameEn: 'nameEn',
  nameKh: 'nameKh',
  phase: 'phase',
  calcMode: 'calcMode',
  createdAt: 'createdAt',
} as const;

function matchesBilingual(normalizedNeedle: string, values: Array<string | null | undefined>): boolean {
  const lowerNeedle = normalizedNeedle.toLowerCase();
  for (const val of values) {
    const normalized = normalizeBilingualQuery(val ?? undefined);
    if (normalized && normalized.toLowerCase().includes(lowerNeedle)) {
      return true;
    }
  }
  return false;
}

function compareValues(a: unknown, b: unknown, dir: SortDirection): number {
  const mult = dir === SortDirection.ASC ? 1 : -1;
  if (a instanceof Date && b instanceof Date) {
    return (a.getTime() - b.getTime()) * mult;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return (a - b) * mult;
  }
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  return sa.localeCompare(sb) * mult;
}

function compareDecimalStrings(a: string, b: string, dir: SortDirection): number {
  const mult = dir === SortDirection.ASC ? 1 : -1;
  try {
    return new Decimal(a || '0').comparedTo(new Decimal(b || '0')) * mult;
  } catch {
    return a.localeCompare(b) * mult;
  }
}

function applyAdditiveLimit<T>(items: T[], limit?: number): T[] {
  if (limit === undefined || limit === null || !Number.isFinite(limit)) {
    return items;
  }
  const safe = Math.min(200, Math.max(1, Math.trunc(limit)));
  return items.slice(0, safe);
}

export interface CalculateCycleInput {
  tenantId: string;
  cycleId: string;
  periodMonth: string;
  cycleCode: string;
  nbcUsdKhrRate: string;
  preparerId: string;
  isSeniorityPayoutMonth?: boolean;
  isFdcFinalSettlement?: boolean;
}

export interface CalculateCycleResult {
  cycleId: string;
  periodMonth: string;
  snapshotVersionTag: string;
  processedEmployees: number;
  savedLineItems: number;
  totalDisbursementKhr: string;
  variance: CycleVarianceReport;
  pipelineTrace: {
    traceId: string;
    snapshotId: string;
    frozenHash: string;
    ruleMatchesCount: number;
    filteredCount: number;
    rankedCount: number;
    stageTimingsMs: Record<string, number>;
  };
  sampleCalculations: Array<{
    employeeId: string;
    explain: EmployeePayrollCalculation['explain'];
  }>;
}

export interface CalculateFinalSettlementInput {
  tenantId: string;
  cycleId: string;
  employeeId: string;
  terminationDate: string;
  nbcUsdKhrRate?: string;
  unusedAnnualLeaveDays?: string;
  unpaidAdvanceOverrideKhr?: string;
  includePre2019BackPayDays?: string;
  persistToCycle?: boolean;
  actorUserId: string;
}

export interface FinalSettlementResult {
  cycleId: string;
  payslipSeq: number | null;
  persisted: boolean;
  employeeId: string;
  employeeCode: string;
  contractType: 'UDC' | 'FDC';
  terminationDate: string;
  snapshotVersionTag: string;
  nbcUsdKhrRate: string;
  activeServiceDays: number;
  divisorDays: number;
  prorationFactor: string;
  proRataBaseSalaryKhr: string;
  overtimeAndAllowancesKhr: string;
  unusedAnnualLeaveDays: string;
  unusedLeaveEncashmentKhr: string;
  fdcSeveranceKhr: string;
  udcTerminationSeniorityDays: string;
  udcTerminationSeniorityKhr: string;
  udcTerminationSeniorityTaxExemptKhr: string;
  grossTaxableSettlementKhr: string;
  nssfEmployeeKhr: string;
  nssfEmployerKhr: string;
  gdtTosTaxKhr: string;
  totalUnpaidAdvanceKhr: string;
  appliedAdvanceDeductionKhr: string;
  unrecoveredAdvanceShortfallKhr: string;
  loanDeductionKhr: string;
  netSettlementExactKhr: string;
  netSettlementRoundedKhr: string;
}

export interface MarkCyclePaidInput {
  tenantId: string;
  cycleId: string;
  actorUserId: string;
  paymentReference?: string | null;
  paidNote?: string | null;
}

export interface ApproveCycleOptions {
  soloOwnerOverride?: boolean;
  overrideReason?: string | null;
  stepUpMfaCode?: string | null;
  /** Internal/upstream Step-Up MFA verification flag (never populated from untrusted HTTP body). */
  stepUpMfaVerified?: boolean;
}

const STEP_UP_TOTP_VERIFIER = authenticator.clone({ window: 1 });
const STEP_UP_TOTP_REPLAY_TTL_MS = 90_000;

export interface StatutoryPreviewInput {
  baseSalaryKhr: string;
  allowancesKhr?: string;
  overtimePayKhr?: string;
  bonusKhr?: string;
  fringeBenefitAmountKhr?: string;
  dependentsCount?: number;
  residencyStatus?: 'RESIDENT' | 'NON_RESIDENT';
  contractType?: 'UDC' | 'FDC';
  enableSalaryTax?: boolean;
  enableSeniority?: boolean;
  workedDaysInSemester?: number;
  tenureMonths?: number;
  opening6mWageHistoryKhr?: string[];
  isSeniorityPayoutMonth?: boolean;
  priorFdcGrossWagesTotalKhr?: string;
  currentFdcGrossWagesTotalKhr?: string;
  isFdcFinalSettlement?: boolean;
  loanDeductionKhr?: string;
  advanceDeductionKhr?: string;
}

export interface CreatePayGroupServiceInput {
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  cycleType?: string;
  divisorMode?: string;
  defaultCurrency?: string;
  mtdTaxTrueUp?: boolean;
  minNetPayKhr?: string;
}

export interface CreateComponentServiceInput {
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  phase: 'EARNING' | 'STATUTORY' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';
  calcMode:
    | 'FIXED'
    | 'RATE_X_METRIC'
    | 'PERCENT_OF'
    | 'TIERED_BRACKET'
    | 'FORMULA_AST'
    | 'STATUTORY_NSSF'
    | 'STATUTORY_TOS'
    | 'STATUTORY_PRAKAS443'
    | 'STATUTORY_FDC';
  formulaAst?: FormulaNode | null;
  dependsOnCodes?: string[];
  currency?: string;
  taxTreatment?: 'TAXABLE_TOS' | 'FRINGE_BENEFIT_20PCT' | 'TAX_EXEMPT';
  nssfIncludable?: boolean;
  seniorityBaseIncludable?: boolean;
  shortfallPolicy?: 'CARRY_FORWARD' | 'PARTIAL' | 'WRITE_OFF_APPROVAL' | 'BLOCK';
  priorityOrder?: number;
  visibleOnPayslip?: boolean;
}

const ROUND0 = (d: Decimal): Decimal =>
  d.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

function toUtcDateOnly(value: Date | string): Date {
  const d = value instanceof Date ? value : new Date(`${String(value).slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException(`Invalid ISO date value: "${String(value)}"`);
  }
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function countCalendarDaysInclusive(start: Date, end: Date): number {
  const diffMs = end.getTime() - start.getTime();
  if (diffMs < 0) return 0;
  return Math.floor(diffMs / 86_400_000) + 1;
}

function countMonSatWorkingDaysInclusive(start: Date, end: Date): number {
  if (end.getTime() < start.getTime()) return 0;
  let count = 0;
  const cursor = new Date(start.getTime());
  while (cursor.getTime() <= end.getTime()) {
    if (cursor.getUTCDay() !== 0) {
      count += 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return count;
}

function parsePayslipCompositeId(id: string): { cycleId: string; payslipSeq: number } {
  const parts = id.split(':');
  if (parts.length !== 2) {
    throw new BadRequestException(
      'Invalid payslip id format. Expected "<cycleId>:<payslipSeq>".',
    );
  }
  const cycleId = parts[0].trim();
  const rawSeq = parts[1].trim();
  if (!cycleId || !STRICT_POSITIVE_INT_RE.test(rawSeq)) {
    throw new BadRequestException(
      'Invalid payslip id format. Expected "<cycleId>:<positiveInt>".',
    );
  }
  const payslipSeq = Number.parseInt(rawSeq, 10);
  if (!Number.isSafeInteger(payslipSeq) || payslipSeq <= 0) {
    throw new BadRequestException(
      'Invalid payslip id format. Expected "<cycleId>:<positiveInt>".',
    );
  }
  return { cycleId, payslipSeq };
}

/**
 * Pure reusable mapper converting a DB `PayslipDetailRecord` + `PayslipLineItem`s
 * into an exact-integer-KHR `PayslipRenderInput` (shared by HTTP controller PDF
 * rendering and BullMQ `payroll-pdf-generate` worker!).
 *
 * Rejects missing or non-positive NBC FX rates (zero hardcoded `4100` fallback!).
 */
export function buildPayslipRenderInputFromDetail(
  payslip: PayslipDetailRecord,
  payDateOverride?: string,
): PayslipRenderInput {
  let fxRate: Decimal;
  try {
    fxRate = new Decimal((payslip.nbcUsdKhrRate ?? '').trim());
  } catch {
    throw new UnprocessableEntityException({
      title: 'Invalid NBC FX Rate on Payslip',
      detail: `Payslip ${payslip.payslipId} has an invalid NBC USD/KHR exchange rate.`,
      code: 'PAYROLL_FX_RATE_INVALID',
    });
  }
  if (!fxRate.isFinite() || fxRate.lte(0)) {
    throw new UnprocessableEntityException({
      title: 'Missing NBC FX Rate on Payslip',
      detail: `Payslip ${payslip.payslipId} is missing a strictly positive NBC USD/KHR exchange rate.`,
      code: 'PAYROLL_FX_RATE_MISSING',
    });
  }

  const toUsd = (khr: Decimal): number =>
    Number(khr.div(fxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2));
  const toIntKhr = (khr: Decimal): number => Number(ROUND0(khr).toFixed(0));

  const sumCodesKhr = (codes: string[]): Decimal => {
    const codeSet = new Set(codes);
    return payslip.lineItems
      .filter((li) => codeSet.has(li.componentCode))
      .reduce((acc, li) => acc.plus(li.amountKhr || '0'), new Decimal('0'));
  };

  const lineByCode = new Map<string, PayslipLineItemPersistRecord>();
  for (const li of payslip.lineItems) {
    if (!lineByCode.has(li.componentCode)) {
      lineByCode.set(li.componentCode, li);
    }
  }

  const grossKhr = ROUND0(new Decimal(payslip.grossPayKhr || '0'));
  const baseLine =
    lineByCode.get('BASIC_SALARY') ?? lineByCode.get('BASE_SALARY');
  const baseSalaryKhr = baseLine
    ? ROUND0(new Decimal(baseLine.amountKhr || '0'))
    : grossKhr;

  const dayOtLine = lineByCode.get('DAY_OT');
  const nightOtLine = lineByCode.get('NIGHT_OT');
  const dayOtKhr = dayOtLine
    ? ROUND0(new Decimal(dayOtLine.amountKhr || '0'))
    : ROUND0(sumCodesKhr(['OVERTIME_PAY', 'HOLIDAY_OT']));
  const nightOtKhr = ROUND0(
    sumCodesKhr(['NIGHT_OT', 'NIGHT_SHIFT_DIFF']).plus(
      dayOtLine ? sumCodesKhr(['OVERTIME_PAY', 'HOLIDAY_OT']) : new Decimal('0'),
    ),
  );
  const dayOtHours = Number(new Decimal(dayOtLine?.qty ?? '0').toDecimalPlaces(2).toFixed(2));
  const nightOtHours = Number(new Decimal(nightOtLine?.qty ?? '0').toDecimalPlaces(2).toFixed(2));

  const bonusKhr = ROUND0(sumCodesKhr(['BONUS']));
  const allowancesKhr = ROUND0(
    sumCodesKhr(['ALLOWANCES', 'UNUSED_AL_ENCASHMENT']).plus(
      payslip.lineItems
        .filter(
          (li) =>
            li.phase === 'EARNING' &&
            ![
              'BASIC_SALARY',
              'BASE_SALARY',
              'DAY_OT',
              'NIGHT_OT',
              'NIGHT_SHIFT_DIFF',
              'HOLIDAY_OT',
              'OVERTIME_PAY',
              'ALLOWANCES',
              'UNUSED_AL_ENCASHMENT',
              'BONUS',
              'PRAKAS_443_SENIORITY',
              'PRAKAS_443_TERMINATION_SENIORITY',
              'FDC_SEVERANCE_5PCT',
            ].includes(li.componentCode),
        )
        .reduce((acc, li) => acc.plus(li.amountKhr || '0'), new Decimal('0')),
    ),
  );

  const prakas443SeniorityKhr = ROUND0(new Decimal(payslip.seniorityIndemnity || '0'));
  const fdcSeveranceKhr = ROUND0(new Decimal(payslip.fdcSeverance || '0'));
  const totalEarningsKhr = grossKhr.plus(prakas443SeniorityKhr).plus(fdcSeveranceKhr);

  const nssf = payslip.nssfContributions ?? {};
  const riskErKhr = ROUND0(new Decimal(String(nssf.riskEmployerKhr ?? '0')));
  const healthErKhr = ROUND0(new Decimal(String(nssf.healthEmployerKhr ?? '0')));
  const pensionErKhr = ROUND0(new Decimal(String(nssf.pensionEmployerKhr ?? '0')));
  const pensionEeKhr = ROUND0(
    new Decimal(String(nssf.pensionEmployeeKhr ?? '0')).plus(
      String(nssf.healthEmployeeKhr ?? '0'),
    ),
  );
  const gdtTosKhr = ROUND0(new Decimal(payslip.gdtTosTax || '0'));
  const fbtErKhr = ROUND0(new Decimal(payslip.fbtEmployerTax || '0'));
  const loanDeductionKhr = ROUND0(new Decimal(payslip.loanDeduction || '0'));
  const advanceDeductionKhr = ROUND0(new Decimal(payslip.advanceDeduction || '0'));

  const totalDeductionsKhr = pensionEeKhr
    .plus(gdtTosKhr)
    .plus(loanDeductionKhr)
    .plus(advanceDeductionKhr);
  const totalEmployerContribKhr = riskErKhr
    .plus(healthErKhr)
    .plus(pensionErKhr)
    .plus(fbtErKhr);
  const netKhr = ROUND0(new Decimal(payslip.netPayRoundedKhr || '0'));

  const effectivePayDate =
    payDateOverride ??
    (payslip.lockedAt
      ? new Date(payslip.lockedAt).toISOString().slice(0, 10)
      : new Date(payslip.createdAt).toISOString().slice(0, 10));

  return {
    companyNameKh: payslip.companyNameKh ?? payslip.companyNameEn ?? 'Organization',
    companyNameEn: payslip.companyNameEn ?? 'Organization',
    employeeNameKh: payslip.fullNameKh,
    employeeNameEn: payslip.fullNameEn,
    employeeCode: payslip.employeeCode,
    department: payslip.departmentName ?? 'N/A',
    position: payslip.positionTitle ?? 'Staff',
    contractType: payslip.contractType ?? 'UDC',
    payPeriod: payslip.periodMonth,
    payDate: effectivePayDate,
    payslipSeq: payslip.payslipSeq,
    nbcFxRate: Number(fxRate.toFixed(2)),

    baseSalaryUsd: toUsd(baseSalaryKhr),
    baseSalaryKhr: toIntKhr(baseSalaryKhr),
    dayOtHours,
    dayOtPayUsd: toUsd(dayOtKhr),
    dayOtPayKhr: toIntKhr(dayOtKhr),
    nightOtHours,
    nightOtPayUsd: toUsd(nightOtKhr),
    nightOtPayKhr: toIntKhr(nightOtKhr),
    allowancesUsd: toUsd(allowancesKhr),
    allowancesKhr: toIntKhr(allowancesKhr),
    bonusUsd: toUsd(bonusKhr),
    bonusKhr: toIntKhr(bonusKhr),
    prakas443SeniorityUsd: toUsd(prakas443SeniorityKhr),
    prakas443SeniorityKhr: toIntKhr(prakas443SeniorityKhr),
    fdcSeveranceUsd: toUsd(fdcSeveranceKhr),
    fdcSeveranceKhr: toIntKhr(fdcSeveranceKhr),
    prakas443FdcUsd: toUsd(prakas443SeniorityKhr.plus(fdcSeveranceKhr)),
    grossPayUsd: toUsd(grossKhr),
    grossPayKhr: toIntKhr(grossKhr),
    totalEarningsUsd: toUsd(totalEarningsKhr),
    totalEarningsKhr: toIntKhr(totalEarningsKhr),

    nssfPensionEmployeeUsd: toUsd(pensionEeKhr),
    nssfPensionEmployeeKhr: toIntKhr(pensionEeKhr),
    gdtTosUsd: toUsd(gdtTosKhr),
    gdtTosKhr: toIntKhr(gdtTosKhr),
    loanDeductionUsd: toUsd(loanDeductionKhr),
    loanDeductionKhr: toIntKhr(loanDeductionKhr),
    advanceDeductionUsd: toUsd(advanceDeductionKhr),
    advanceDeductionKhr: toIntKhr(advanceDeductionKhr),
    totalDeductionsUsd: toUsd(totalDeductionsKhr),
    totalDeductionsKhr: toIntKhr(totalDeductionsKhr),

    nssfEmploymentInjuryUsd: toUsd(riskErKhr),
    nssfEmploymentInjuryKhr: toIntKhr(riskErKhr),
    nssfHealthCareUsd: toUsd(healthErKhr),
    nssfHealthCareKhr: toIntKhr(healthErKhr),
    nssfPensionEmployerUsd: toUsd(pensionErKhr),
    nssfPensionEmployerKhr: toIntKhr(pensionErKhr),
    fbtEmployerUsd: toUsd(fbtErKhr),
    fbtEmployerKhr: toIntKhr(fbtErKhr),
    totalEmployerContribUsd: toUsd(totalEmployerContribKhr),
    totalEmployerContribKhr: toIntKhr(totalEmployerContribKhr),

    netPayUsd: toUsd(netKhr),
    netPayKhr: toIntKhr(netKhr),
  };
}

interface EvaluatedDynamicLine {
  componentCode: string;
  componentVer: number;
  phase: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';
  amountKhr: Decimal;
  explainText: string;
  adjustmentId?: string | null;
}

interface NormalizedPayrollFact {
  fact: PayrollEmployeeFact;
  baseSalaryKhr: Decimal;
  allowancesKhr: Decimal;
  overtimePayKhr: Decimal;
  bonusKhr: Decimal;
  fringeBenefitAmountKhr: Decimal;
  requestedLoanDeductionKhr: Decimal;
  requestedAdvanceDeductionKhr: Decimal;
  dynamicLines: EvaluatedDynamicLine[];
}

interface EvaluatedPayrollFact {
  fact: PayrollEmployeeFact;
  baseSalaryKhr: Decimal;
  allowancesKhr: Decimal;
  overtimePayKhr: Decimal;
  bonusKhr: Decimal;
  fringeBenefitAmountKhr: Decimal;
  appliedLoanDeductionKhr: Decimal;
  appliedAdvanceDeductionKhr: Decimal;
  dynamicLines: EvaluatedDynamicLine[];
  calc: EmployeePayrollCalculation;
}

@Injectable()
export class PayrollComplianceService {
  private readonly usedStepUpTotpCodes = new Map<string, number>();

  constructor(
    @Inject(PAYROLL_REPOSITORY)
    private readonly payrollRepo: IPayrollRepository,
    private readonly inheritanceService: StatutoryInheritanceFormulaService,
    private readonly statutoryEngine: CambodianStatutoryEnginesService,
    private readonly cycleCommitService: PayrollCycleTwoPhaseCommitService,
    private readonly payslipDeliveryService: PayslipPdfDeliveryService,
    private readonly exportsService: StatutoryBankKhqrExportsService,
    private readonly encryption: FieldEncryptionService,
    private readonly pipelineRunner: RulePipelineRunner<
      PayrollEmployeeFact[],
      NormalizedPayrollFact[],
      EvaluatedPayrollFact,
      EvaluatedPayrollFact[],
      Array<{ employeeId: string; explain: EmployeePayrollCalculation['explain'] }>
    >,
  ) {}

  private resolveEffectivePayslipScope(actor: PayslipAccessActor): RequiredScopeTier {
    if (
      actor.effectiveScope === 'SELF' ||
      actor.effectiveScope === 'GROUP' ||
      actor.effectiveScope === 'BRANCH' ||
      actor.effectiveScope === 'TENANT'
    ) {
      return actor.effectiveScope;
    }
    if (actor.hasTenantScope === true) {
      return 'TENANT';
    }
    // Fail closed to SELF whenever no explicit higher Dynamic RBAC effectiveScope was granted.
    return 'SELF';
  }

  private async resolveActorScopeContext(
    tenantId: string,
    actor: PayslipAccessActor,
  ): Promise<ResolvedPayslipScopeContext> {
    const scope = this.resolveEffectivePayslipScope(actor);
    let employeeId = actor.actorEmployeeId ?? null;
    let branchId = actor.actorBranchId ?? null;
    let departmentId = actor.actorDepartmentId ?? null;

    if (scope !== 'TENANT') {
      const needsLookup =
        (scope === 'SELF' && !employeeId) ||
        (scope === 'BRANCH' && !branchId) ||
        (scope === 'GROUP' && (!employeeId || !departmentId || !branchId));

      if (
        needsLookup &&
        typeof this.payrollRepo.resolveActorEmployeeScope === 'function'
      ) {
        const dbScope = await this.payrollRepo.resolveActorEmployeeScope(
          tenantId,
          actor.userId,
        );
        if (dbScope) {
          employeeId = employeeId ?? dbScope.employeeId;
          branchId = branchId ?? dbScope.branchId;
          departmentId = departmentId ?? dbScope.departmentId;
        }
      }
    }

    return {
      scope,
      userId: actor.userId,
      employeeId,
      branchId,
      departmentId,
    };
  }

  private isSelfPayslip(
    payslip: PayslipDetailRecord,
    ctx: ResolvedPayslipScopeContext,
  ): boolean {
    if (
      ctx.employeeId &&
      payslip.employeeId &&
      payslip.employeeId.toLowerCase() === ctx.employeeId.toLowerCase()
    ) {
      return true;
    }
    if (
      ctx.userId &&
      payslip.employeeUserId &&
      payslip.employeeUserId.toLowerCase() === ctx.userId.toLowerCase()
    ) {
      return true;
    }
    return false;
  }

  private matchesPayslipScope(
    payslip: PayslipDetailRecord,
    ctx: ResolvedPayslipScopeContext,
  ): boolean {
    if (ctx.scope === 'TENANT') {
      return true;
    }
    if (this.isSelfPayslip(payslip, ctx)) {
      return true;
    }
    if (ctx.scope === 'BRANCH') {
      if (!ctx.branchId || !payslip.branchId) {
        return false;
      }
      return payslip.branchId.toLowerCase() === ctx.branchId.toLowerCase();
    }
    if (ctx.scope === 'GROUP') {
      if (!ctx.departmentId && !ctx.employeeId) {
        return false;
      }
      if (
        ctx.branchId &&
        payslip.branchId &&
        ctx.branchId.toLowerCase() !== payslip.branchId.toLowerCase()
      ) {
        return false;
      }
      const inSameDepartment = Boolean(
        ctx.departmentId &&
          payslip.departmentId &&
          ctx.departmentId.toLowerCase() === payslip.departmentId.toLowerCase(),
      );
      const isDirectReport = Boolean(
        ctx.employeeId &&
          payslip.employeeManagerId &&
          ctx.employeeId.toLowerCase() === payslip.employeeManagerId.toLowerCase(),
      );
      return inSameDepartment || isDirectReport;
    }
    return false;
  }

  private async assertPayslipReadAccess(
    tenantId: string,
    payslip: PayslipDetailRecord,
    actor?: PayslipAccessActor,
  ): Promise<void> {
    if (!actor) {
      return;
    }
    const scopeCtx = await this.resolveActorScopeContext(tenantId, actor);
    if (this.matchesPayslipScope(payslip, scopeCtx)) {
      return;
    }
    if (scopeCtx.scope === 'BRANCH') {
      throw new ForbiddenException(
        'Access denied: payslip belongs to an employee outside your BRANCH scope.',
      );
    }
    if (scopeCtx.scope === 'GROUP') {
      throw new ForbiddenException(
        'Access denied: payslip belongs to an employee outside your GROUP (department/direct-reports) scope.',
      );
    }
    throw new ForbiddenException(
      'Access denied: you can only access your own payslip under SELF scope.',
    );
  }

  private async filterPayslipsByScope(
    tenantId: string,
    payslips: PayslipDetailRecord[],
    actor?: PayslipAccessActor,
    requestedBranchId?: string,
  ): Promise<PayslipDetailRecord[]> {
    if (!actor) {
      return payslips;
    }
    const scopeCtx = await this.resolveActorScopeContext(tenantId, actor);
    if (scopeCtx.scope === 'TENANT') {
      return payslips;
    }
    if (scopeCtx.scope === 'BRANCH') {
      if (!scopeCtx.branchId) {
        throw new ForbiddenException(
          'Access denied: BRANCH scope requires an assigned branch.',
        );
      }
      if (
        requestedBranchId &&
        requestedBranchId.toLowerCase() !== scopeCtx.branchId.toLowerCase()
      ) {
        throw new ForbiddenException(
          'Access denied: cannot query payslips for another branch under BRANCH scope.',
        );
      }
    } else if (scopeCtx.scope === 'GROUP') {
      if (!scopeCtx.departmentId && !scopeCtx.employeeId) {
        throw new ForbiddenException(
          'Access denied: GROUP scope requires an assigned department or employee record.',
        );
      }
      if (
        requestedBranchId &&
        scopeCtx.branchId &&
        requestedBranchId.toLowerCase() !== scopeCtx.branchId.toLowerCase()
      ) {
        throw new ForbiddenException(
          'Access denied: cannot query payslips for another branch under GROUP scope.',
        );
      }
    }
    return payslips.filter((p) => this.matchesPayslipScope(p, scopeCtx));
  }

  private async recordWormAuditSafe(
    input: RecordPayrollWormAuditInput,
  ): Promise<void> {
    if (typeof this.payrollRepo.recordWormAuditLog === 'function') {
      await this.payrollRepo.recordWormAuditLog(input);
    }
  }

  private parseRequiredFxRate(rawRate: string | undefined | null): Decimal {
    const trimmed = typeof rawRate === 'string' ? rawRate.trim() : '';
    if (!trimmed) {
      throw new UnprocessableEntityException({
        title: 'Missing NBC FX Rate',
        detail: 'A strictly positive NBC USD/KHR exchange rate is required for payroll calculation.',
        code: 'PAYROLL_FX_RATE_MISSING',
      });
    }
    let parsed: Decimal;
    try {
      parsed = new Decimal(trimmed);
    } catch {
      throw new UnprocessableEntityException({
        title: 'Invalid NBC FX Rate',
        detail: `NBC USD/KHR exchange rate "${trimmed}" is not a valid decimal number.`,
        code: 'PAYROLL_FX_RATE_INVALID',
      });
    }
    if (!parsed.isFinite() || parsed.lte(0)) {
      throw new UnprocessableEntityException({
        title: 'Invalid NBC FX Rate',
        detail: 'NBC USD/KHR exchange rate must be strictly greater than 0.',
        code: 'PAYROLL_FX_RATE_NON_POSITIVE',
      });
    }
    return parsed;
  }

  private encryptPayslipAmount(
    tenantId: string,
    column: 'gross_pay_enc' | 'net_pay_enc',
    plaintext: string,
  ): string {
    return this.encryption.encrypt(
      plaintext,
      FieldEncryptionService.formatAad(tenantId, 'payslips', column),
    );
  }

  private mapPayslipToExportItem(
    p: PayslipDetailRecord,
    disbursement?: {
      bankCode: string | null;
      bankAccountNumber: string | null;
      bakongAccountId?: string | null;
    },
  ): ExportLineItem {
    const nssf = p.nssfContributions ?? {};
    const riskEr = new Decimal(String(nssf.riskEmployerKhr ?? '0'));
    const healthEr = new Decimal(String(nssf.healthEmployerKhr ?? '0'));
    const pensionEr = new Decimal(String(nssf.pensionEmployerKhr ?? '0'));
    const healthEe = new Decimal(String(nssf.healthEmployeeKhr ?? '0'));
    const pensionEe = new Decimal(String(nssf.pensionEmployeeKhr ?? '0'));

    return {
      employeeCode: p.employeeCode,
      fullNameEn: p.fullNameEn,
      fullNameKh: p.fullNameKh,
      nssfId: p.nssfId,
      bankCode: disbursement?.bankCode ?? p.bankCode,
      bankAccountMasked: p.bankAccountMasked,
      bankAccountNumber: disbursement?.bankAccountNumber ?? null,
      bakongAccountId: disbursement?.bakongAccountId ?? null,
      grossPayKhr: p.grossPayKhr,
      seniorityIndemnityKhr: p.seniorityIndemnity,
      fdcSeveranceKhr: p.fdcSeverance,
      loanDeductionKhr: p.loanDeduction,
      advanceDeductionKhr: p.advanceDeduction,
      netPayExactKhr: p.netPay,
      netPayRoundedKhr: p.netPayRoundedKhr,
      gdtTosTaxKhr: p.gdtTosTax,
      fbtEmployerTaxKhr: p.fbtEmployerTax,
      nssfEmployeeKhr: healthEe.plus(pensionEe).toFixed(0),
      nssfEmployerKhr: riskEr.plus(healthEr).plus(pensionEr).toFixed(0),
    };
  }

  private assertCycleExportableStatus(cycle: PayrollCycleSummary): void {
    const blocked = new Set(['DRAFT', 'VOIDED']);
    if (blocked.has(cycle.cycleStatus)) {
      throw new ConflictException(
        `Payroll cycle ${cycle.cycleId} is in ${cycle.cycleStatus} status and cannot be exported.`,
      );
    }
  }

  getStatutoryParameters() {
    return {
      rulesetVersion: STATUTORY_DEFAULT_VERSION,
      precisionEngine: 'decimal.js (ROUND_HALF_EVEN)',
      nssf: {
        riskHealthClampKhr: [
          NSSF_RISK_HEALTH_MIN_KHR.toFixed(0),
          NSSF_RISK_HEALTH_MAX_KHR.toFixed(0),
        ],
        riskEmployerRate: NSSF_RISK_EMPLOYER_RATE.toFixed(3),
        healthEmployerRate: NSSF_HEALTH_EMPLOYER_RATE.toFixed(3),
        healthEmployerCapKhr: NSSF_HEALTH_EMPLOYER_CAP_KHR.toFixed(0),
        pensionClampKhr: [
          NSSF_PENSION_MIN_KHR.toFixed(0),
          NSSF_PENSION_MAX_KHR.toFixed(0),
        ],
        pensionEmployeeRate: NSSF_PENSION_EMPLOYEE_RATE.toFixed(3),
        pensionEmployerRate: NSSF_PENSION_EMPLOYER_RATE.toFixed(3),
      },
      prakas443: {
        workingDaysDivisor: PRAKAS_443_WORKING_DAYS_DIVISOR.toFixed(0),
        semesterDaysBase: PRAKAS_443_SEMESTER_DAYS_BASE,
        midSemesterMinDays: PRAKAS_443_MID_SEMESTER_MIN_DAYS,
        minTenureMonths: PRAKAS_443_MIN_TENURE_MONTHS,
        annualExemptionCapKhr: PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR.toFixed(0),
      },
      fdc: {
        severanceRate: FDC_SEVERANCE_RATE.toFixed(2),
      },
      gdtTos: {
        dependentReliefKhr: GDT_DEPENDENT_RELIEF_KHR.toFixed(0),
        nonResidentRate: GDT_NON_RESIDENT_TOS_RATE.toFixed(2),
        fbtEmployerRate: GDT_FBT_EMPLOYER_RATE.toFixed(2),
        bracketsKhr: GDT_TOS_BRACKETS_KHR.map((b) => ({
          minInclusiveKhr: b.minInclusiveKhr.toFixed(0),
          maxInclusiveKhr: b.maxInclusiveKhr?.toFixed(0) ?? null,
          rate: b.rate.toFixed(2),
          deductionKhr: b.deductionKhr.toFixed(0),
        })),
      },
      netRoundingKhr: NET_PAY_ROUNDING_KHR.toFixed(0),
    };
  }

  validateFormula(ast: FormulaNode): FormulaValidationResult {
    return this.inheritanceService.validateFormulaAst(ast);
  }

  async listPayGroups(
    tenantId: string,
    query?: AdditiveListFilter,
  ): Promise<PayGroupRecord[]> {
    const rows = await this.payrollRepo.listPayGroups(tenantId);
    if (!query || (!query.q && !query.sortBy && !query.sortDir && !query.limit)) {
      return rows;
    }
    const q = normalizeBilingualQuery(query.q);
    const filtered = q
      ? rows.filter((pg) =>
          matchesBilingual(q, [pg.code, pg.nameEn, pg.nameKh, pg.cycleType, pg.divisorMode]),
        )
      : [...rows];
    if (query.sortBy || query.sortDir) {
      const sortField = resolveSortField(query.sortBy, PAY_GROUP_SORT_ALLOWLIST, 'createdAt');
      const dir =
        query.sortDir === SortDirection.DESC
          ? SortDirection.DESC
          : SortDirection.ASC;
      filtered.sort((a, b) => compareValues(a[sortField], b[sortField], dir));
    }
    return applyAdditiveLimit(filtered, query.limit);
  }

  createPayGroup(input: CreatePayGroupServiceInput): Promise<PayGroupRecord> {
    return this.payrollRepo.createPayGroup(input);
  }

  async listComponents(
    tenantId: string,
    query?: AdditiveListFilter,
  ): Promise<PayrollComponentRecord[]> {
    const rows = await this.payrollRepo.listComponents(tenantId);
    if (!query || (!query.q && !query.sortBy && !query.sortDir && !query.limit)) {
      return rows;
    }
    const q = normalizeBilingualQuery(query.q);
    const filtered = q
      ? rows.filter((c) =>
          matchesBilingual(q, [c.code, c.nameEn, c.nameKh, c.phase, c.calcMode]),
        )
      : [...rows];
    if (query.sortBy || query.sortDir) {
      const sortField = resolveSortField(query.sortBy, COMPONENT_SORT_ALLOWLIST, 'priorityOrder');
      const dir =
        query.sortDir === SortDirection.DESC
          ? SortDirection.DESC
          : SortDirection.ASC;
      filtered.sort(
        (a, b) =>
          compareValues(a[sortField], b[sortField], dir) || a.code.localeCompare(b.code),
      );
    }
    return applyAdditiveLimit(filtered, query.limit);
  }

  async createComponent(input: CreateComponentServiceInput): Promise<PayrollComponentRecord> {
    const normalizedCode = input.code.trim().toUpperCase();
    const normalizedDeps = (input.dependsOnCodes ?? []).map((d) => d.trim().toUpperCase());

    let formulaAstStr: string | null = null;
    if (input.formulaAst) {
      const validation = this.inheritanceService.validateFormulaAst(input.formulaAst);
      if (!validation.valid) {
        throw new UnprocessableEntityException({
          title: 'Invalid Payroll Formula AST',
          detail: validation.error ?? 'Formula AST validation failed.',
          code: 'PAYROLL_FORMULA_AST_INVALID',
        });
      }
      formulaAstStr = JSON.stringify(input.formulaAst);
    }

    // Kahn's algorithm DAG acyclicity check across tenant payroll components
    const existingComponents = await this.payrollRepo.listComponents(input.tenantId);
    const candidateGraph = [
      ...existingComponents
        .filter((c) => c.code.toUpperCase() !== normalizedCode)
        .map((c) => ({
          code: c.code.toUpperCase(),
          dependsOnCodes: c.dependsOnCodes.map((d) => d.toUpperCase()),
          priorityOrder: c.priorityOrder,
        })),
      {
        code: normalizedCode,
        dependsOnCodes: normalizedDeps,
        priorityOrder: input.priorityOrder ?? 100,
      },
    ];
    const dagCheck = this.inheritanceService.validateAndSortComponentsDag(candidateGraph);
    if (!dagCheck.valid) {
      throw new UnprocessableEntityException({
        title: 'Circular Payroll Component Dependency',
        detail: dagCheck.error ?? 'Component dependency graph contains a cycle.',
        code: 'PAYROLL_COMPONENT_DAG_CYCLE',
      });
    }

    return this.payrollRepo.createComponent({
      tenantId: input.tenantId,
      code: normalizedCode,
      nameEn: input.nameEn,
      nameKh: input.nameKh,
      phase: input.phase,
      calcMode: input.calcMode,
      formulaAst: formulaAstStr,
      dependsOnCodes: normalizedDeps,
      currency: input.currency,
      taxTreatment: input.taxTreatment,
      nssfIncludable: input.nssfIncludable,
      seniorityBaseIncludable: input.seniorityBaseIncludable,
      shortfallPolicy: input.shortfallPolicy,
      priorityOrder: input.priorityOrder,
      visibleOnPayslip: input.visibleOnPayslip,
    });
  }

  private filterAndSortCycles(
    rows: PayrollCycleSummary[],
    query?: CycleListFilter,
  ): PayrollCycleSummary[] {
    if (
      !query ||
      (!query.q &&
        !query.cycleId &&
        !query.branchId &&
        !query.status &&
        !query.period &&
        !query.sortBy &&
        !query.sortDir)
    ) {
      return [...rows];
    }
    const q = normalizeBilingualQuery(query.q);
    const cycleIdFilter = query.cycleId?.trim() || undefined;
    const branchIdFilter = query.branchId?.trim() || undefined;
    const statusFilter = query.status?.trim().toUpperCase() || undefined;
    const periodFilter = query.period?.trim() || undefined;

    let filtered = q
      ? rows.filter((c) =>
          matchesBilingual(q, [c.periodMonth, c.cycleCode, c.cycleStatus, c.cycleType]),
        )
      : [...rows];
    if (cycleIdFilter) {
      filtered = filtered.filter(
        (c) => c.cycleId.toLowerCase() === cycleIdFilter.toLowerCase(),
      );
    }
    if (branchIdFilter) {
      filtered = filtered.filter(
        (c) => (c.branchId ?? '').toLowerCase() === branchIdFilter.toLowerCase(),
      );
    }
    if (statusFilter) {
      filtered = filtered.filter((c) => c.cycleStatus.toUpperCase() === statusFilter);
    }
    if (periodFilter) {
      filtered = filtered.filter((c) => c.periodMonth === periodFilter);
    }
    if (query.sortBy || query.sortDir) {
      const sortField = resolveSortField(query.sortBy, CYCLE_SORT_ALLOWLIST, 'periodMonth');
      const dir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;
      filtered.sort((a, b) => {
        if (sortField === 'totalDisbursement') {
          return (
            compareDecimalStrings(a.totalDisbursement, b.totalDisbursement, dir) ||
            a.cycleCode.localeCompare(b.cycleCode)
          );
        }
        return (
          compareValues(a[sortField], b[sortField], dir) ||
          a.cycleCode.localeCompare(b.cycleCode)
        );
      });
    }
    return filtered;
  }

  async listCycles(
    tenantId: string,
    query?: CycleListFilter,
  ): Promise<PayrollCycleSummary[]> {
    const rows = await this.payrollRepo.listCycles(tenantId);
    if (
      !query ||
      (!query.q &&
        !query.cycleId &&
        !query.branchId &&
        !query.status &&
        !query.period &&
        !query.sortBy &&
        !query.sortDir &&
        !query.limit)
    ) {
      return rows;
    }
    const filtered = this.filterAndSortCycles(rows, query);
    return applyAdditiveLimit(filtered, query.limit);
  }

  private async prepareCycleExportRows(
    tenantId: string,
    query?: CycleListFilter,
  ): Promise<CycleCsvExportRow[]> {
    const [allCycles, payGroups] = await Promise.all([
      this.payrollRepo.listCycles(tenantId),
      this.payrollRepo.listPayGroups(tenantId),
    ]);
    const filtered = this.filterAndSortCycles(allCycles, query);
    const payGroupNameById = new Map<string, string>();
    for (const pg of payGroups) {
      payGroupNameById.set(pg.payGroupId, pg.nameEn || pg.code);
    }

    const aggregates =
      filtered.length > 0 &&
      typeof this.payrollRepo.findCycleExportAggregates === 'function'
        ? await this.payrollRepo.findCycleExportAggregates(
            tenantId,
            filtered.map((c) => c.cycleId),
          )
        : new Map();

    return filtered.map((c) => {
      const agg = aggregates.get(c.cycleId);
      let fx: Decimal | null = null;
      if (
        c.nbcUsdKhrRate !== undefined &&
        c.nbcUsdKhrRate !== null &&
        String(c.nbcUsdKhrRate).trim() !== ''
      ) {
        try {
          const parsedFx = new Decimal(String(c.nbcUsdKhrRate).trim());
          if (parsedFx.isFinite() && parsedFx.gt(0)) {
            fx = parsedFx;
          }
        } catch {
          fx = null;
        }
      }
      const grossKhrStr = agg?.totalGrossKhr ?? '0';
      const netKhrStr = agg?.totalNetKhr ?? c.totalDisbursement ?? '0';
      const grossKhr = new Decimal(grossKhrStr);
      const netKhr = new Decimal(netKhrStr);
      const totalGrossUsd = fx
        ? grossKhr.div(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2)
        : undefined;
      const totalNetUsd = fx
        ? netKhr.div(fx).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2)
        : undefined;

      return {
        cycleId: c.cycleId,
        periodLabel: `${c.periodMonth} (${c.cycleCode})`,
        payGroupName: (c.payGroupId ? payGroupNameById.get(c.payGroupId) : null) ?? '',
        status: c.cycleStatus,
        employeeCount: agg?.employeeCount ?? c.payslipCount ?? 0,
        totalGrossUsd,
        totalGrossKhr: grossKhrStr,
        totalNetUsd,
        totalNetKhr: netKhrStr,
        totalTaxKhr: agg?.totalTaxKhr ?? '0',
        totalNssfKhr: agg?.totalNssfKhr ?? '0',
        fxRate: fx ? fx.toFixed(2) : null,
        createdAt: c.createdAt,
        approvedAt: c.lockedAt ?? null,
        paidAt: c.cycleStatus === 'PAID' ? c.updatedAt : null,
      };
    });
  }

  async exportCyclesCsv(
    tenantId: string,
    query?: CycleListFilter,
  ): Promise<string> {
    const csvRows = await this.prepareCycleExportRows(tenantId, query);
    const artifact = this.exportsService.buildCyclesCsvExport(csvRows);
    return artifact.content;
  }

  async exportCyclesExcel(
    tenantId: string,
    query?: CycleListFilter,
  ): Promise<CyclesExcelArtifact> {
    const rows = await this.prepareCycleExportRows(tenantId, query);
    return this.exportsService.buildCyclesExcelExport(rows, {
      periodLabel: query?.period ? `Period: ${query.period}` : undefined,
    });
  }

  async getCycleById(tenantId: string, cycleId: string): Promise<PayrollCycleSummary> {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    return cycle;
  }

  async createCycle(input: CreateCycleInput): Promise<PayrollCycleSummary> {
    const fxRate = this.parseRequiredFxRate(input.nbcUsdKhrRate);

    let snapshotId = input.snapshotId?.trim() || null;
    if (snapshotId) {
      const explicitSnap = await this.payrollRepo.findSnapshotById(
        input.tenantId,
        snapshotId,
      );
      if (!explicitSnap) {
        throw new UnprocessableEntityException({
          title: 'Payroll Snapshot Not Found',
          detail: `Published PAYROLL snapshot ${snapshotId} was not found for this tenant.`,
          code: 'PAYROLL_SNAPSHOT_MISSING',
        });
      }
    } else {
      const snapshot = await this.payrollRepo.findStatutorySnapshot(input.tenantId);
      if (!snapshot) {
        throw new UnprocessableEntityException({
          title: 'No Published Payroll Snapshot',
          detail: 'A published PAYROLL knowledge rule snapshot is required to create a payroll cycle.',
          code: 'PAYROLL_SNAPSHOT_MISSING',
        });
      }
      snapshotId = snapshot.snapshotId;
    }

    const periodMatch = /^(\d{4})-(\d{2})$/.exec(input.periodMonth.trim());
    if (!periodMatch) {
      throw new BadRequestException('periodMonth must be in YYYY-MM format.');
    }
    const year = Number.parseInt(periodMatch[1], 10);
    const month = Number.parseInt(periodMatch[2], 10);
    const defaultStart = new Date(Date.UTC(year, month - 1, 1));
    const defaultEnd = new Date(Date.UTC(year, month, 0));

    return this.payrollRepo.createCycle({
      tenantId: input.tenantId,
      branchId: input.branchId ?? null,
      payGroupId: input.payGroupId ?? null,
      snapshotId,
      periodMonth: input.periodMonth.trim(),
      cycleCode: input.cycleCode.trim().toUpperCase(),
      cycleType: input.cycleType ?? 'MONTHLY',
      payCycleDays: input.payCycleDays ?? 30,
      serviceStartDate: input.serviceStartDate ? toUtcDateOnly(input.serviceStartDate) : defaultStart,
      serviceEndDate: input.serviceEndDate ? toUtcDateOnly(input.serviceEndDate) : defaultEnd,
      nbcUsdKhrRate: fxRate.toFixed(2),
      preparerId: input.preparerId,
    });
  }

  async previewCalculation(
    input: StatutoryPreviewInput,
    tenantId?: string | null,
  ): Promise<EmployeePayrollCalculation['explain']> {
    const snapshot = tenantId
      ? await this.payrollRepo.findStatutorySnapshot(tenantId)
      : null;
    const policy = this.inheritanceService.resolveEffectivePolicy(
      snapshot?.snapshotId ?? null,
      snapshot?.versionTag ?? STATUTORY_DEFAULT_VERSION,
      snapshot?.isStatutoryOverride ?? false,
      snapshot?.rulePayload,
    );
    const result = this.statutoryEngine.computeEmployeePayroll(
      {
        employeeId: 'preview',
        contractType: input.contractType ?? 'UDC',
        residencyStatus: input.residencyStatus ?? 'RESIDENT',
        dependentsCount: input.dependentsCount ?? 0,
        enableSalaryTax: input.enableSalaryTax ?? true,
        enableSeniority: input.enableSeniority ?? true,
        baseSalaryKhr: ROUND0(new Decimal(input.baseSalaryKhr || '0')),
        allowancesKhr: ROUND0(new Decimal(input.allowancesKhr ?? '0')),
        overtimePayKhr: ROUND0(new Decimal(input.overtimePayKhr ?? '0')),
        bonusKhr: ROUND0(new Decimal(input.bonusKhr ?? '0')),
        fringeBenefitAmountKhr: ROUND0(new Decimal(input.fringeBenefitAmountKhr ?? '0')),
        loanDeductionKhr: Decimal.max(new Decimal('0'), ROUND0(new Decimal(input.loanDeductionKhr ?? '0'))),
        advanceDeductionKhr: Decimal.max(new Decimal('0'), ROUND0(new Decimal(input.advanceDeductionKhr ?? '0'))),
        workedDaysInSemester: input.workedDaysInSemester ?? 0,
        tenureMonths: input.tenureMonths,
        opening6mWageHistoryKhr: (input.opening6mWageHistoryKhr ?? []).map((w) => new Decimal(w)),
        priorFdcGrossWagesTotalKhr: new Decimal(input.priorFdcGrossWagesTotalKhr ?? '0'),
        currentFdcGrossWagesTotalKhr: new Decimal(input.currentFdcGrossWagesTotalKhr ?? '0'),
        isSeniorityPayoutMonth: input.isSeniorityPayoutMonth ?? false,
        isFdcFinalSettlement: input.isFdcFinalSettlement ?? false,
      },
      policy,
    );
    return result.explain;
  }

  private evaluateDynamicComponentsForFact(
    fact: PayrollEmployeeFact,
    baseSalaryKhr: Decimal,
    fxRate: Decimal,
    sortedComponents: PayrollComponentRecord[],
  ): {
    extraAllowancesKhr: Decimal;
    extraBonusKhr: Decimal;
    extraFringeBenefitKhr: Decimal;
    extraLoanDeductionKhr: Decimal;
    dynamicLines: EvaluatedDynamicLine[];
  } {
    let extraAllowancesKhr = new Decimal('0');
    let extraBonusKhr = new Decimal('0');
    let extraFringeBenefitKhr = new Decimal('0');
    let extraLoanDeductionKhr = new Decimal('0');
    const dynamicLines: EvaluatedDynamicLine[] = [];

    const assignments = fact.dynamicComponentAssignments ?? [];
    const adjustments = fact.approvedAdjustments ?? [];
    if (assignments.length === 0 && adjustments.length === 0) {
      return {
        extraAllowancesKhr,
        extraBonusKhr,
        extraFringeBenefitKhr,
        extraLoanDeductionKhr,
        dynamicLines,
      };
    }

    const assignByCode = new Map<string, { rateOrAmount: Decimal; currency: string }>();
    for (const a of assignments) {
      assignByCode.set(a.componentCode.toUpperCase(), {
        rateOrAmount: new Decimal(a.rateOrAmount || '0'),
        currency: a.currency.toUpperCase(),
      });
    }

    const compByCode = new Map<string, PayrollComponentRecord>();
    for (const c of sortedComponents) {
      compByCode.set(c.code.toUpperCase(), c);
    }

    const vars: Record<string, Decimal> = Object.create(null) as Record<string, Decimal>;
    vars.BASE_SALARY = baseSalaryKhr;
    vars.GROSS = baseSalaryKhr;
    vars.WORKED_DAYS = new Decimal(fact.activeServiceDays ?? 26);
    vars.DIVISOR_DAYS = new Decimal(fact.divisorDays ?? 26);
    vars.FX_RATE = fxRate;

    for (const [mKey, mVal] of Object.entries(fact.metricValues ?? {})) {
      const safeVar = mKey.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
      vars[safeVar] = new Decimal(mVal || '0');
    }

    for (const comp of sortedComponents) {
      const code = comp.code.toUpperCase();
      const assigned = assignByCode.get(code);
      if (!assigned && comp.calcMode !== 'FORMULA_AST') {
        continue;
      }
      // Only auto-evaluate unassigned FORMULA_AST components when explicitly assigned or non-system custom
      if (!assigned) {
        continue;
      }

      const assignedKhr =
        assigned.currency === 'USD'
          ? ROUND0(assigned.rateOrAmount.mul(fxRate))
          : ROUND0(assigned.rateOrAmount);

      let amountKhr = new Decimal('0');
      if (comp.calcMode === 'FORMULA_AST' && comp.formulaAst) {
        try {
          const parsedAst = JSON.parse(comp.formulaAst) as FormulaNode;
          vars.ASSIGNED_RATE = assigned.rateOrAmount;
          vars.ASSIGNED_AMOUNT_KHR = assignedKhr;
          amountKhr = ROUND0(this.inheritanceService.evaluateFormulaAst(parsedAst, vars));
        } catch {
          amountKhr = new Decimal('0');
        }
      } else if (comp.calcMode === 'PERCENT_OF') {
        amountKhr = ROUND0(baseSalaryKhr.mul(assigned.rateOrAmount));
      } else if (comp.calcMode === 'RATE_X_METRIC') {
        const metricVal = Object.prototype.hasOwnProperty.call(vars, code)
          ? vars[code]
          : new Decimal('1');
        amountKhr = ROUND0(assignedKhr.mul(metricVal));
      } else {
        amountKhr = assignedKhr;
      }

      vars[code] = amountKhr;
      if (amountKhr.isZero()) continue;

      if (comp.phase === 'EARNING') {
        if (comp.taxTreatment === 'FRINGE_BENEFIT_20PCT') {
          extraFringeBenefitKhr = extraFringeBenefitKhr.plus(amountKhr);
        } else if (code.includes('BONUS')) {
          extraBonusKhr = extraBonusKhr.plus(amountKhr);
        } else {
          extraAllowancesKhr = extraAllowancesKhr.plus(amountKhr);
        }
        vars.GROSS = vars.GROSS.plus(amountKhr);
        dynamicLines.push({
          componentCode: code,
          componentVer: comp.version,
          phase: 'EARNING',
          amountKhr,
          explainText: `${comp.nameEn} (${comp.calcMode})`,
        });
      } else if (comp.phase === 'DEDUCTION' && amountKhr.gt(0)) {
        extraLoanDeductionKhr = extraLoanDeductionKhr.plus(amountKhr);
        dynamicLines.push({
          componentCode: code,
          componentVer: comp.version,
          phase: 'DEDUCTION',
          amountKhr,
          explainText: `${comp.nameEn} (${comp.calcMode})`,
        });
      }
    }

    // Apply approved forward-only PayrollAdjustments targeted at this cycle
    for (const adj of adjustments) {
      const code = adj.componentCode.toUpperCase();
      const deltaKhr = ROUND0(new Decimal(adj.deltaAmountKhr || '0'));
      if (deltaKhr.isZero()) continue;
      const comp = compByCode.get(code);
      if (deltaKhr.gt(0) && comp?.phase !== 'DEDUCTION') {
        if (comp?.taxTreatment === 'FRINGE_BENEFIT_20PCT') {
          extraFringeBenefitKhr = extraFringeBenefitKhr.plus(deltaKhr);
        } else if (code.includes('BONUS')) {
          extraBonusKhr = extraBonusKhr.plus(deltaKhr);
        } else {
          extraAllowancesKhr = extraAllowancesKhr.plus(deltaKhr);
        }
        dynamicLines.push({
          componentCode: `ADJ_${code}`,
          componentVer: comp?.version ?? 1,
          phase: 'EARNING',
          amountKhr: deltaKhr,
          explainText: `Payroll adjustment (${adj.sourceType}) for ${code}`,
          adjustmentId: adj.adjustmentId,
        });
      } else {
        const dedAmt = deltaKhr.abs();
        extraLoanDeductionKhr = extraLoanDeductionKhr.plus(dedAmt);
        dynamicLines.push({
          componentCode: `ADJ_${code}`,
          componentVer: comp?.version ?? 1,
          phase: 'DEDUCTION',
          amountKhr: dedAmt,
          explainText: `Payroll deduction adjustment (${adj.sourceType}) for ${code}`,
          adjustmentId: adj.adjustmentId,
        });
      }
    }

    return {
      extraAllowancesKhr,
      extraBonusKhr,
      extraFringeBenefitKhr,
      extraLoanDeductionKhr,
      dynamicLines,
    };
  }

  async calculateCycle(input: CalculateCycleInput): Promise<CalculateCycleResult> {
    // Strictly reject missing or non-positive NBC FX rate (zero hardcoded '4100' fallback)
    const fxRate = this.parseRequiredFxRate(input.nbcUsdKhrRate);

    // Guard cycle lifecycle: cycle must exist and be in DRAFT or CALCULATED
    const existingCycle = await this.payrollRepo.findCycleById(input.tenantId, input.cycleId);
    if (!existingCycle) {
      throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
    }
    this.cycleCommitService.assertMutableForCalculation(
      existingCycle.cycleStatus as PayrollLifecycleStatus,
    );

    // Load the cycle's pinned snapshotId (or active tenant snapshot); NEVER silently skip persistence!
    const snapshot = existingCycle.snapshotId
      ? await this.payrollRepo.findSnapshotById(input.tenantId, existingCycle.snapshotId)
      : await this.payrollRepo.findStatutorySnapshot(input.tenantId);

    if (!snapshot) {
      throw new UnprocessableEntityException({
        title: 'Payroll Snapshot Missing',
        detail: `Pinned PAYROLL knowledge rule snapshot (${existingCycle.snapshotId || 'none'}) is missing or unpublished.`,
        code: 'PAYROLL_SNAPSHOT_MISSING',
      });
    }

    const policy = this.inheritanceService.resolveEffectivePolicy(
      snapshot.snapshotId,
      snapshot.versionTag,
      snapshot.isStatutoryOverride,
      snapshot.rulePayload,
    );

    const [payGroups, allComponents, facts] = await Promise.all([
      this.payrollRepo.listPayGroups(input.tenantId),
      this.payrollRepo.listComponents(input.tenantId),
      this.payrollRepo.loadPayrollFacts(
        input.tenantId,
        input.cycleId,
        input.periodMonth,
        fxRate.toFixed(2),
      ),
    ]);

    const activePayGroup = existingCycle.payGroupId
      ? payGroups.find((pg) => pg.payGroupId === existingCycle.payGroupId)
      : payGroups[0];
    const minNetPayKhr = ROUND0(new Decimal(activePayGroup?.minNetPayKhr ?? '0'));

    const publishedComponents = allComponents.filter(
      (c) => c.isEnabled && c.status === 'PUBLISHED',
    );
    const dagSorted = this.inheritanceService.validateAndSortComponentsDag(
      publishedComponents,
    );
    const sortedComponents = dagSorted.valid ? dagSorted.sorted : publishedComponents;

    const ctx: FrozenRuleContext = {
      snapshotId: snapshot.snapshotId,
      tenantId: input.tenantId,
      moduleKey: 'PAYROLL',
      frozenHash: snapshot.frozenHash,
      validFrom: snapshot.validFrom,
      validTo: snapshot.validTo,
      rulesPayload: snapshot.rulePayload,
    };

    // Execute 5-stage deterministic rule pipeline: Facts -> Rule -> Filter -> Rank -> Explain
    const pipelineResult = await this.pipelineRunner.execute(
      facts,
      ctx,
      {
        factNormalizer: {
          normalize: (rawFacts) =>
            rawFacts.map((fact) => {
              const baseSalaryKhr =
                fact.salaryCurrency === 'USD'
                  ? ROUND0(new Decimal(fact.baseSalaryAmount || '0').mul(fxRate))
                  : ROUND0(new Decimal(fact.baseSalaryAmount || '0'));

              const dyn = this.evaluateDynamicComponentsForFact(
                fact,
                baseSalaryKhr,
                fxRate,
                sortedComponents,
              );

              return {
                fact,
                baseSalaryKhr,
                allowancesKhr: ROUND0(
                  new Decimal(fact.allowancesKhr || '0').plus(dyn.extraAllowancesKhr),
                ),
                overtimePayKhr: ROUND0(new Decimal(fact.overtimePayKhr || '0')),
                bonusKhr: ROUND0(new Decimal(fact.bonusKhr || '0').plus(dyn.extraBonusKhr)),
                fringeBenefitAmountKhr: ROUND0(
                  new Decimal(fact.fringeBenefitAmountKhr || '0').plus(
                    dyn.extraFringeBenefitKhr,
                  ),
                ),
                requestedLoanDeductionKhr: Decimal.max(
                  new Decimal('0'),
                  ROUND0(
                    new Decimal(fact.loanDeductionKhr || '0').plus(
                      dyn.extraLoanDeductionKhr,
                    ),
                  ),
                ),
                requestedAdvanceDeductionKhr: Decimal.max(
                  new Decimal('0'),
                  ROUND0(new Decimal(fact.advanceDeductionKhr || '0')),
                ),
                dynamicLines: dyn.dynamicLines,
              };
            }),
        },
        ruleEvaluator: {
          evaluate: (normalizedFacts) =>
            normalizedFacts.map((item) => {
              const {
                fact,
                baseSalaryKhr,
                allowancesKhr,
                overtimePayKhr,
                bonusKhr,
                fringeBenefitAmountKhr,
                requestedLoanDeductionKhr,
                requestedAdvanceDeductionKhr,
                dynamicLines,
              } = item;

              // Ensure gross salary never drops below 0 when unpaid/sick leave deductions exceed base
              const rawGrossKhr = baseSalaryKhr
                .plus(allowancesKhr)
                .plus(overtimePayKhr)
                .plus(bonusKhr);
              const clampedOvertimePayKhr = rawGrossKhr.lt(0)
                ? overtimePayKhr.minus(rawGrossKhr)
                : overtimePayKhr;
              const effectiveGrossKhr = Decimal.max(new Decimal('0'), rawGrossKhr);

              const explicitCurrentFdc = new Decimal(
                fact.currentFdcGrossWagesTotalKhr || '0',
              );
              const currentFdcGrossKhr = explicitCurrentFdc.gt(0)
                ? explicitCurrentFdc
                : effectiveGrossKhr.plus(fact.priorLockedNexhrFdcGrossKhr || '0');
              const empIsFdcSettlement = Boolean(
                input.isFdcFinalSettlement || fact.isFdcExpiryInPeriod,
              );

              // First pass without non-statutory deductions to enforce minNetPayKhr cap
              const preDedCalc = this.statutoryEngine.computeEmployeePayroll(
                {
                  employeeId: fact.employeeId,
                  contractType: fact.contractType,
                  residencyStatus: fact.residencyStatus,
                  dependentsCount: fact.dependentsCount,
                  enableSalaryTax: fact.enableSalaryTax,
                  enableSeniority: fact.enableSeniority,
                  baseSalaryKhr,
                  allowancesKhr,
                  overtimePayKhr: clampedOvertimePayKhr,
                  bonusKhr,
                  fringeBenefitAmountKhr,
                  loanDeductionKhr: new Decimal('0'),
                  advanceDeductionKhr: new Decimal('0'),
                  workedDaysInSemester: fact.workedDaysInSemester,
                  tenureMonths: fact.tenureMonths,
                  opening6mWageHistoryKhr: fact.opening6mWageHistoryKhr.map(
                    (w) => new Decimal(w),
                  ),
                  priorFdcGrossWagesTotalKhr: new Decimal(
                    fact.priorFdcGrossWagesTotalKhr || '0',
                  ),
                  currentFdcGrossWagesTotalKhr: currentFdcGrossKhr,
                  isSeniorityPayoutMonth: input.isSeniorityPayoutMonth ?? false,
                  isFdcFinalSettlement: empIsFdcSettlement,
                },
                policy,
              );

              const maxDeductibleKhr = Decimal.max(
                new Decimal('0'),
                ROUND0(preDedCalc.netPayExactKhr).minus(minNetPayKhr),
              );
              const appliedLoanDeductionKhr = Decimal.min(
                requestedLoanDeductionKhr,
                maxDeductibleKhr,
              );
              const appliedAdvanceDeductionKhr = Decimal.min(
                requestedAdvanceDeductionKhr,
                Decimal.max(
                  new Decimal('0'),
                  maxDeductibleKhr.minus(appliedLoanDeductionKhr),
                ),
              );

              const calc =
                appliedLoanDeductionKhr.isZero() && appliedAdvanceDeductionKhr.isZero()
                  ? preDedCalc
                  : this.statutoryEngine.computeEmployeePayroll(
                      {
                        employeeId: fact.employeeId,
                        contractType: fact.contractType,
                        residencyStatus: fact.residencyStatus,
                        dependentsCount: fact.dependentsCount,
                        enableSalaryTax: fact.enableSalaryTax,
                        enableSeniority: fact.enableSeniority,
                        baseSalaryKhr,
                        allowancesKhr,
                        overtimePayKhr: clampedOvertimePayKhr,
                        bonusKhr,
                        fringeBenefitAmountKhr,
                        loanDeductionKhr: appliedLoanDeductionKhr,
                        advanceDeductionKhr: appliedAdvanceDeductionKhr,
                        workedDaysInSemester: fact.workedDaysInSemester,
                        tenureMonths: fact.tenureMonths,
                        opening6mWageHistoryKhr: fact.opening6mWageHistoryKhr.map(
                          (w) => new Decimal(w),
                        ),
                        priorFdcGrossWagesTotalKhr: new Decimal(
                          fact.priorFdcGrossWagesTotalKhr || '0',
                        ),
                        currentFdcGrossWagesTotalKhr: currentFdcGrossKhr,
                        isSeniorityPayoutMonth: input.isSeniorityPayoutMonth ?? false,
                        isFdcFinalSettlement: empIsFdcSettlement,
                      },
                      policy,
                    );

              return {
                fact,
                baseSalaryKhr,
                allowancesKhr,
                overtimePayKhr: clampedOvertimePayKhr,
                bonusKhr,
                fringeBenefitAmountKhr,
                appliedLoanDeductionKhr,
                appliedAdvanceDeductionKhr,
                dynamicLines,
                calc,
              };
            }),
        },
        filterStrategy: {
          filter: (evaluated) => evaluated,
        },
        rankStrategy: {
          rank: (filtered) =>
            [...filtered].sort((a, b) =>
              a.fact.employeeCode.localeCompare(b.fact.employeeCode),
            ),
        },
        explainBuilder: {
          build: (_normalized, ranked) =>
            ranked.slice(0, 10).map((item) => ({
              employeeId: item.fact.employeeId,
              explain: item.calc.explain,
            })),
        },
      },
      input.preparerId,
    );

    let totalDisbursementKhr = new Decimal('0');
    const payslips: PayslipPersistRecord[] = [];
    const lineItems: PayslipLineItemPersistRecord[] = [];
    const traces: RuleTracePersistRecord[] = [];
    const sampleCalculations = pipelineResult.explain;

    for (let i = 0; i < pipelineResult.ranked.length; i += 1) {
      const {
        fact,
        baseSalaryKhr,
        allowancesKhr,
        overtimePayKhr,
        bonusKhr,
        appliedLoanDeductionKhr,
        appliedAdvanceDeductionKhr,
        dynamicLines,
        calc,
      } = pipelineResult.ranked[i];
      const payslipSeq = i + 1;

      totalDisbursementKhr = totalDisbursementKhr.plus(calc.netPayRoundedKhr);

      const grossPlain = calc.grossSalaryKhr.toFixed(0);
      const netRoundedPlain = calc.netPayRoundedKhr.toFixed(0);

      payslips.push({
        payslipSeq,
        employeeId: fact.employeeId,
        currency: 'KHR',
        grossPayEnc: this.encryptPayslipAmount(
          input.tenantId,
          'gross_pay_enc',
          grossPlain,
        ),
        nssfContributions: {
          riskHealthBaseKhr: calc.nssf.riskHealthBaseKhr.toFixed(0),
          pensionBaseKhr: calc.nssf.pensionBaseKhr.toFixed(0),
          riskEmployerKhr: calc.nssf.riskEmployerKhr.toFixed(0),
          healthEmployerKhr: calc.nssf.healthEmployerKhr.toFixed(0),
          healthEmployeeKhr: calc.nssf.healthEmployeeKhr.toFixed(0),
          pensionEmployeeKhr: calc.nssf.pensionEmployeeKhr.toFixed(0),
          pensionEmployerKhr: calc.nssf.pensionEmployerKhr.toFixed(0),
        },
        gdtTosTax: calc.gdtTos.taxOnSalaryKhr.toFixed(0),
        fbtEmployerTax: calc.gdtTos.fbtEmployerTaxKhr.toFixed(0),
        seniorityIndemnity: calc.prakas443.grossIndemnityKhr.toFixed(0),
        fdcSeverance: calc.fdcSeveranceKhr.toFixed(0),
        loanDeduction: appliedLoanDeductionKhr.toFixed(0),
        advanceDeduction: appliedAdvanceDeductionKhr.toFixed(0),
        netPay: calc.netPayExactKhr.toFixed(2),
        netPayEnc: this.encryptPayslipAmount(
          input.tenantId,
          'net_pay_enc',
          netRoundedPlain,
        ),
        netPayRoundedKhr: netRoundedPlain,
        snapshotSetHash: snapshot.frozenHash,
        status: 'CALCULATED',
      });

      let lineSeq = 1;
      const pushLine = (
        code: string,
        phase: PayslipLineItemPersistRecord['phase'],
        amountKhr: Decimal,
        explainText: string,
        options?: {
          qty?: string;
          currency?: string;
          amountNative?: Decimal;
          componentVer?: number;
          adjustmentId?: string | null;
        },
      ) => {
        if (amountKhr.isZero()) return;
        const currency = options?.currency ?? 'KHR';
        const nativeDec = options?.amountNative ?? amountKhr;
        const qtyStr = options?.qty ?? '1';
        lineItems.push({
          payslipSeq,
          lineSeq: lineSeq++,
          componentCode: code,
          componentVer: options?.componentVer ?? 1,
          phase,
          qty: qtyStr,
          rate: nativeDec.toFixed(2),
          currency,
          amountNative: nativeDec.toFixed(2),
          amountKhr: amountKhr.toFixed(0),
          fxRate: fxRate.toFixed(2),
          explainText,
          adjustmentId: options?.adjustmentId ?? null,
        });
      };

      const prorationNote =
        fact.prorationFactor && Number(fact.prorationFactor) < 1
          ? ` [prorated ${fact.activeServiceDays}/${fact.divisorDays} ${fact.divisorMode ?? 'FIXED_26'}]`
          : '';
      pushLine(
        'BASIC_SALARY',
        'EARNING',
        baseSalaryKhr,
        `Base salary (${fact.salaryCurrency}) converted at ${fxRate.toFixed(2)} KHR/USD${prorationNote}`,
        {
          currency: fact.salaryCurrency,
          amountNative: new Decimal(fact.baseSalaryAmount || '0'),
        },
      );

      // Emit split Day OT / Night OT (22:00-05:00) / Leave adjustments when hydrated, else fallback OVERTIME_PAY
      const dayOtKhr = new Decimal(fact.dayOtPayKhr || '0');
      const nightOtKhr = new Decimal(fact.nightOtPayKhr || '0');
      const holidayOtKhr = new Decimal(fact.holidayOtPayKhr || '0');
      const unpaidDedKhr = new Decimal(fact.unpaidLeaveDeductionKhr || '0');
      const sickDedKhr = new Decimal(fact.sickLeaveDeductionKhr || '0');
      const hasSplitOtBreakdown =
        !dayOtKhr.isZero() ||
        !nightOtKhr.isZero() ||
        !holidayOtKhr.isZero() ||
        !unpaidDedKhr.isZero() ||
        !sickDedKhr.isZero();

      if (hasSplitOtBreakdown) {
        pushLine(
          'DAY_OT',
          'EARNING',
          dayOtKhr,
          'Day overtime (05:00-22:00 @ 1.5x)',
          { qty: fact.dayOtHours ?? '1' },
        );
        pushLine(
          'NIGHT_OT',
          'EARNING',
          nightOtKhr,
          'Night overtime & shift differential (22:00-05:00 @ 2.0x / +30%)',
          { qty: fact.nightOtHours ?? '1' },
        );
        pushLine('HOLIDAY_OT', 'EARNING', holidayOtKhr, 'Public holiday overtime (@ 2.0x)');
        if (unpaidDedKhr.gt(0)) {
          pushLine(
            'UNPAID_LEAVE_ADJ',
            'EARNING',
            unpaidDedKhr.negated(),
            `Unpaid leave adjustment (${fact.unpaidLeaveDays ?? '0'} days)`,
          );
        }
        if (sickDedKhr.gt(0)) {
          pushLine(
            'SICK_LEAVE_TIER_ADJ',
            'EARNING',
            sickDedKhr.negated(),
            'MLVT 3-tier sick leave adjustment',
          );
        }
      } else {
        pushLine('OVERTIME_PAY', 'EARNING', overtimePayKhr, 'Overtime pay');
      }

      const dynamicEarningSum = dynamicLines
        .filter((d) => d.phase === 'EARNING' && !d.componentCode.includes('BONUS'))
        .reduce((acc, d) => acc.plus(d.amountKhr), new Decimal('0'));
      const dynamicBonusSum = dynamicLines
        .filter((d) => d.phase === 'EARNING' && d.componentCode.includes('BONUS'))
        .reduce((acc, d) => acc.plus(d.amountKhr), new Decimal('0'));

      const baseAllowancesOnly = allowancesKhr.minus(dynamicEarningSum);
      const baseBonusOnly = bonusKhr.minus(dynamicBonusSum);
      pushLine('ALLOWANCES', 'EARNING', baseAllowancesOnly, 'Allowances');
      pushLine('BONUS', 'EARNING', baseBonusOnly, 'Bonus');

      for (const dl of dynamicLines.filter((d) => d.phase === 'EARNING')) {
        pushLine(dl.componentCode, 'EARNING', dl.amountKhr, dl.explainText, {
          componentVer: dl.componentVer,
          adjustmentId: dl.adjustmentId,
        });
      }

      pushLine(
        'PRAKAS_443_SENIORITY',
        'EARNING',
        calc.prakas443.grossIndemnityKhr,
        `Prakas 443 (${calc.prakas443.entitledDays.toFixed(2)} days)`,
      );
      pushLine(
        'FDC_SEVERANCE_5PCT',
        'EARNING',
        calc.fdcSeveranceKhr,
        'FDC 5% severance (Art. 73)',
      );
      pushLine(
        'NSSF_PENSION_EE',
        'STATUTORY',
        calc.nssf.pensionEmployeeKhr,
        'NSSF Pension employee 2%',
      );
      pushLine(
        'GDT_TOS',
        'STATUTORY',
        calc.gdtTos.taxOnSalaryKhr,
        `GDT ToS (${calc.gdtTos.appliedBracketRate.mul(100).toFixed(0)}%)`,
      );
      pushLine('LOAN_DEDUCTION', 'DEDUCTION', appliedLoanDeductionKhr, 'Loan & carry-forward deduction');
      pushLine('ADVANCE_DEDUCTION', 'DEDUCTION', appliedAdvanceDeductionKhr, 'FIFO StaffAdvance deduction');
      pushLine(
        'NSSF_RISK_ER',
        'EMPLOYER_CONTRIB',
        calc.nssf.riskEmployerKhr,
        'NSSF Occupational Risk employer 0.8%',
      );
      pushLine(
        'NSSF_HEALTH_ER',
        'EMPLOYER_CONTRIB',
        calc.nssf.healthEmployerKhr,
        'NSSF Health Care employer 2.6%',
      );
      pushLine(
        'NSSF_PENSION_ER',
        'EMPLOYER_CONTRIB',
        calc.nssf.pensionEmployerKhr,
        'NSSF Pension employer 2%',
      );
      pushLine(
        'GDT_FBT_ER',
        'EMPLOYER_CONTRIB',
        calc.gdtTos.fbtEmployerTaxKhr,
        'GDT Fringe Benefit Tax employer 20%',
      );

      // Redact raw baseSalaryKhr from factsSummary (Sensitive PII protection) while keeping full formula auditability
      traces.push({
        snapshotId: snapshot.snapshotId,
        traceSeq: payslipSeq,
        targetRecordId: fact.employeeId,
        factsSummary: {
          cycleId: input.cycleId,
          contractType: fact.contractType,
          residencyStatus: fact.residencyStatus,
          salaryCurrency: fact.salaryCurrency,
          baseSalaryRedacted: '[REDACTED]',
          prorationFactor: fact.prorationFactor ?? '1.000000',
          activeServiceDays: fact.activeServiceDays ?? 26,
          divisorDays: fact.divisorDays ?? 26,
          dependentsCount: fact.dependentsCount,
          tenureMonths: fact.tenureMonths ?? null,
          workedDaysInSemester: fact.workedDaysInSemester,
        },
        filterVerdict: 'ELIGIBLE',
        rankPosition: payslipSeq,
        explainJson: {
          ...calc.explain,
          pipelineTraceId: pipelineResult.trace.traceId,
        },
      });
    }

    const previousTotals = await this.payrollRepo.findPreviousCycleTotals(
      input.tenantId,
      input.periodMonth,
    );
    const variance = this.cycleCommitService.evaluateVariance(
      totalDisbursementKhr,
      previousTotals,
      policy.varianceThreshold,
    );

    await this.payrollRepo.savePayrollRunAndTraces({
      tenantId: input.tenantId,
      cycleId: input.cycleId,
      snapshotId: snapshot.snapshotId,
      periodMonth: input.periodMonth,
      cycleCode: input.cycleCode,
      nbcUsdKhrRate: fxRate.toFixed(2),
      cycleStatus: 'CALCULATED',
      totalDisbursement: totalDisbursementKhr.toFixed(2),
      preparerId: input.preparerId,
      payslips,
      lineItems,
      traces,
    });

    return {
      cycleId: input.cycleId,
      periodMonth: input.periodMonth,
      snapshotVersionTag: policy.versionTag,
      processedEmployees: pipelineResult.ranked.length,
      savedLineItems: lineItems.length,
      totalDisbursementKhr: totalDisbursementKhr.toFixed(0),
      variance,
      pipelineTrace: {
        traceId: pipelineResult.trace.traceId,
        snapshotId: pipelineResult.trace.snapshotId,
        frozenHash: pipelineResult.trace.frozenHash,
        ruleMatchesCount: pipelineResult.trace.ruleMatchesCount,
        filteredCount: pipelineResult.trace.filteredCount,
        rankedCount: pipelineResult.trace.rankedCount,
        stageTimingsMs: { ...pipelineResult.trace.stageTimingsMs },
      },
      sampleCalculations,
    };
  }

  /**
   * Consolidated Cambodian statutory Final Settlement (`PAY-18`, `PAY-19`, `EMP-19`, `LVP-03`):
   * Pro-rata wages + unused Annual Leave encashment + Art. 73 5% FDC severance (or Prakas 443
   * Art. 4 UDC termination seniority) - NSSF - GDT ToS - accelerated unpaid StaffAdvance balance.
   */
  async calculateFinalSettlement(
    input: CalculateFinalSettlementInput,
  ): Promise<FinalSettlementResult> {
    const cycle = await this.payrollRepo.findCycleById(input.tenantId, input.cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
    }
    const shouldPersist = input.persistToCycle !== false;
    if (shouldPersist) {
      this.cycleCommitService.assertMutableForCalculation(
        cycle.cycleStatus as PayrollLifecycleStatus,
      );
    }

    const fxRate = this.parseRequiredFxRate(
      input.nbcUsdKhrRate ?? cycle.nbcUsdKhrRate,
    );
    const termDate = toUtcDateOnly(input.terminationDate);

    const snapshot = cycle.snapshotId
      ? await this.payrollRepo.findSnapshotById(input.tenantId, cycle.snapshotId)
      : await this.payrollRepo.findStatutorySnapshot(input.tenantId);
    if (!snapshot) {
      throw new UnprocessableEntityException({
        title: 'Payroll Snapshot Missing',
        detail: `Pinned PAYROLL snapshot (${cycle.snapshotId || 'none'}) is missing or unpublished.`,
        code: 'PAYROLL_SNAPSHOT_MISSING',
      });
    }

    const policy = this.inheritanceService.resolveEffectivePolicy(
      snapshot.snapshotId,
      snapshot.versionTag,
      snapshot.isStatutoryOverride,
      snapshot.rulePayload,
    );

    const facts = await this.payrollRepo.loadPayrollFacts(
      input.tenantId,
      input.cycleId,
      cycle.periodMonth,
      fxRate.toFixed(2),
    );
    const fact = facts.find((f) => f.employeeId === input.employeeId);
    if (!fact) {
      throw new NotFoundException(
        `Employee ${input.employeeId} not found in active/terminating scope for cycle ${input.cycleId}`,
      );
    }

    const periodStart = toUtcDateOnly(cycle.serviceStartDate);
    const periodEnd = toUtcDateOnly(cycle.serviceEndDate);
    const hireDate = fact.hireDate ? toUtcDateOnly(fact.hireDate) : periodStart;
    const divisorMode = fact.divisorMode ?? 'FIXED_26';

    const divisorDays =
      divisorMode === 'CALENDAR_DAYS'
        ? Math.max(1, countCalendarDaysInclusive(periodStart, periodEnd))
        : divisorMode === 'SCHEDULED_WORKING_DAYS'
          ? Math.max(1, countMonSatWorkingDaysInclusive(periodStart, periodEnd))
          : 26;

    const activeStart = hireDate.getTime() > periodStart.getTime() ? hireDate : periodStart;
    const activeEnd = termDate.getTime() < periodEnd.getTime() ? termDate : periodEnd;
    let activeServiceDays = 0;
    if (activeStart.getTime() <= activeEnd.getTime()) {
      if (divisorMode === 'CALENDAR_DAYS') {
        activeServiceDays = countCalendarDaysInclusive(activeStart, activeEnd);
      } else if (divisorMode === 'SCHEDULED_WORKING_DAYS') {
        activeServiceDays = countMonSatWorkingDaysInclusive(activeStart, activeEnd);
      } else {
        activeServiceDays =
          activeStart.getTime() === periodStart.getTime() &&
          activeEnd.getTime() === periodEnd.getTime()
            ? divisorDays
            : Math.min(26, countMonSatWorkingDaysInclusive(activeStart, activeEnd));
      }
    }
    const prorationRatio = Decimal.min(
      new Decimal('1'),
      new Decimal(activeServiceDays).div(divisorDays),
    );

    const rawFullBaseStr = fact.fullContractBaseSalaryAmount ?? fact.baseSalaryAmount;
    const fullMonthlyBaseKhr =
      fact.salaryCurrency === 'USD'
        ? ROUND0(new Decimal(rawFullBaseStr || '0').mul(fxRate))
        : ROUND0(new Decimal(rawFullBaseStr || '0'));

    const proRataBaseSalaryKhr = ROUND0(fullMonthlyBaseKhr.mul(prorationRatio));
    const overtimeAndAllowancesKhr = ROUND0(
      new Decimal(fact.overtimePayKhr || '0')
        .plus(fact.allowancesKhr || '0')
        .plus(fact.bonusKhr || '0'),
    );

    // Unused Annual Leave Encashment (Labor Law Art. 167 / LVP-03)
    const unusedAlDays = Decimal.max(
      new Decimal('0'),
      new Decimal(input.unusedAnnualLeaveDays ?? fact.unusedAnnualLeaveDays ?? '0'),
    );
    const dailyWageForLeaveKhr = fullMonthlyBaseKhr.div(divisorDays);
    const unusedLeaveEncashmentKhr = ROUND0(dailyWageForLeaveKhr.mul(unusedAlDays));

    const contributoryWageKhr = Decimal.max(
      new Decimal('0'),
      proRataBaseSalaryKhr.plus(overtimeAndAllowancesKhr),
    );
    const nssf = this.statutoryEngine.calculateNssf(contributoryWageKhr, policy);

    // Severance / Termination Seniority (PAY-18)
    let fdcSeveranceKhr = new Decimal('0');
    let udcSeniorityDays = new Decimal('0');
    let udcSeniorityKhr = new Decimal('0');
    let udcSeniorityExemptKhr = new Decimal('0');
    let udcSeniorityTaxableKhr = new Decimal('0');

    if (fact.contractType === 'FDC') {
      const priorFdcGross = new Decimal(fact.priorFdcGrossWagesTotalKhr || '0').plus(
        fact.priorLockedNexhrFdcGrossKhr || '0',
      );
      fdcSeveranceKhr = this.statutoryEngine.calculateFdcSeverance(
        'FDC',
        true,
        priorFdcGross,
        contributoryWageKhr,
        policy,
      );
    } else {
      const pre2019Days = Decimal.max(
        new Decimal('0'),
        new Decimal(input.includePre2019BackPayDays ?? '0'),
      );
      const opening6m =
        fact.opening6mWageHistoryKhr.length > 0
          ? fact.opening6mWageHistoryKhr.map((w) => new Decimal(w))
          : Array.from({ length: 6 }, () => fullMonthlyBaseKhr);
      const udcTerm = this.statutoryEngine.calculatePrakas443UdcTerminationSeniority(
        fact.enableSeniority,
        fact.workedDaysInSemester,
        opening6m,
        policy,
        fact.departureReason,
        pre2019Days,
      );
      udcSeniorityDays = udcTerm.entitledDays;
      udcSeniorityKhr = udcTerm.grossIndemnityKhr;
      udcSeniorityExemptKhr = udcTerm.taxExemptKhr;
      udcSeniorityTaxableKhr = udcTerm.taxablePortionKhr;
    }

    const grossTaxableSettlementKhr = contributoryWageKhr
      .plus(unusedLeaveEncashmentKhr)
      .plus(udcSeniorityTaxableKhr);

    const gdtTos = this.statutoryEngine.calculateGdtTosAndFbt(
      grossTaxableSettlementKhr,
      nssf.totalEmployeeKhr,
      fact.dependentsCount,
      fact.residencyStatus,
      new Decimal(fact.fringeBenefitAmountKhr || '0'),
      fact.enableSalaryTax,
      policy,
    );

    const preAdvanceNetKhr = Decimal.max(
      new Decimal('0'),
      contributoryWageKhr
        .plus(unusedLeaveEncashmentKhr)
        .plus(fdcSeveranceKhr)
        .plus(udcSeniorityKhr)
        .minus(nssf.totalEmployeeKhr)
        .minus(gdtTos.taxOnSalaryKhr),
    );

    const loanDeductionKhr = Decimal.min(
      Decimal.max(new Decimal('0'), ROUND0(new Decimal(fact.loanDeductionKhr || '0'))),
      preAdvanceNetKhr,
    );

    const totalUnpaidAdvanceKhr = Decimal.max(
      new Decimal('0'),
      ROUND0(
        new Decimal(
          input.unpaidAdvanceOverrideKhr ??
            fact.totalActiveAdvanceBalanceKhr ??
            fact.advanceDeductionKhr ??
            '0',
        ),
      ),
    );
    const availableForAdvanceKhr = Decimal.max(
      new Decimal('0'),
      preAdvanceNetKhr.minus(loanDeductionKhr),
    );
    const appliedAdvanceDeductionKhr = Decimal.min(
      totalUnpaidAdvanceKhr,
      availableForAdvanceKhr,
    );
    const unrecoveredAdvanceShortfallKhr = Decimal.max(
      new Decimal('0'),
      totalUnpaidAdvanceKhr.minus(appliedAdvanceDeductionKhr),
    );

    const netSettlementExactKhr = Decimal.max(
      new Decimal('0'),
      preAdvanceNetKhr
        .minus(loanDeductionKhr)
        .minus(appliedAdvanceDeductionKhr),
    );
    const netSettlementRoundedKhr =
      policy.roundNetTo100Khr === false
        ? ROUND0(netSettlementExactKhr)
        : roundToNearest100Khr(netSettlementExactKhr, policy.netRoundingQuantumKhr);

    let persistedSeq: number | null = null;
    if (shouldPersist) {
      const grossForPayslipKhr = contributoryWageKhr.plus(unusedLeaveEncashmentKhr);
      let lineSeq = 1;
      const settlementLines: Array<Omit<PayslipLineItemPersistRecord, 'payslipSeq'>> = [];
      const addSettlementLine = (
        code: string,
        phase: PayslipLineItemPersistRecord['phase'],
        amountKhr: Decimal,
        explainText: string,
        qty = '1',
      ) => {
        if (amountKhr.isZero()) return;
        settlementLines.push({
          lineSeq: lineSeq++,
          componentCode: code,
          componentVer: 1,
          phase,
          qty,
          rate: amountKhr.toFixed(2),
          currency: 'KHR',
          amountNative: amountKhr.toFixed(2),
          amountKhr: amountKhr.toFixed(0),
          fxRate: fxRate.toFixed(2),
          explainText,
        });
      };

      addSettlementLine(
        'BASIC_SALARY',
        'EARNING',
        proRataBaseSalaryKhr,
        `Final settlement pro-rata salary (${activeServiceDays}/${divisorDays} ${divisorMode})`,
      );
      addSettlementLine(
        'OVERTIME_PAY',
        'EARNING',
        overtimeAndAllowancesKhr,
        'Period overtime & allowances',
      );
      addSettlementLine(
        'UNUSED_AL_ENCASHMENT',
        'EARNING',
        unusedLeaveEncashmentKhr,
        `Unused annual leave encashment (${unusedAlDays.toFixed(2)} days, Art. 167)`,
        unusedAlDays.toFixed(2),
      );
      addSettlementLine(
        'PRAKAS_443_SENIORITY',
        'EARNING',
        udcSeniorityKhr,
        `Prakas 443 Art. 4 UDC termination seniority (${udcSeniorityDays.toFixed(2)} days)`,
      );
      addSettlementLine(
        'FDC_SEVERANCE_5PCT',
        'EARNING',
        fdcSeveranceKhr,
        'Cambodia Labor Law Art. 73 FDC 5% final severance',
      );
      addSettlementLine(
        'NSSF_PENSION_EE',
        'STATUTORY',
        nssf.pensionEmployeeKhr,
        'NSSF Pension employee 2%',
      );
      addSettlementLine(
        'GDT_TOS',
        'STATUTORY',
        gdtTos.taxOnSalaryKhr,
        `GDT Tax on Salary (${gdtTos.appliedBracketRate.mul(100).toFixed(0)}%)`,
      );
      addSettlementLine(
        'LOAN_DEDUCTION',
        'DEDUCTION',
        loanDeductionKhr,
        'Loan / carry-forward settlement deduction',
      );
      addSettlementLine(
        'ADVANCE_DEDUCTION',
        'DEDUCTION',
        appliedAdvanceDeductionKhr,
        'Accelerated StaffAdvance final settlement deduction',
      );
      addSettlementLine(
        'NSSF_RISK_ER',
        'EMPLOYER_CONTRIB',
        nssf.riskEmployerKhr,
        'NSSF Occupational Risk employer 0.8%',
      );
      addSettlementLine(
        'NSSF_HEALTH_ER',
        'EMPLOYER_CONTRIB',
        nssf.healthEmployerKhr,
        'NSSF Health Care employer 2.6%',
      );
      addSettlementLine(
        'NSSF_PENSION_ER',
        'EMPLOYER_CONTRIB',
        nssf.pensionEmployerKhr,
        'NSSF Pension employer 2%',
      );

      const saved = await this.payrollRepo.upsertFinalSettlementPayslip({
        tenantId: input.tenantId,
        cycleId: input.cycleId,
        snapshotId: snapshot.snapshotId,
        nbcUsdKhrRate: fxRate.toFixed(2),
        employeeId: fact.employeeId,
        appliedAdvanceDeductionKhr: appliedAdvanceDeductionKhr.toFixed(0),
        payslip: {
          employeeId: fact.employeeId,
          currency: 'KHR',
          grossPayEnc: this.encryptPayslipAmount(
            input.tenantId,
            'gross_pay_enc',
            grossForPayslipKhr.toFixed(0),
          ),
          nssfContributions: {
            riskHealthBaseKhr: nssf.riskHealthBaseKhr.toFixed(0),
            pensionBaseKhr: nssf.pensionBaseKhr.toFixed(0),
            riskEmployerKhr: nssf.riskEmployerKhr.toFixed(0),
            healthEmployerKhr: nssf.healthEmployerKhr.toFixed(0),
            healthEmployeeKhr: nssf.healthEmployeeKhr.toFixed(0),
            pensionEmployeeKhr: nssf.pensionEmployeeKhr.toFixed(0),
            pensionEmployerKhr: nssf.pensionEmployerKhr.toFixed(0),
          },
          gdtTosTax: gdtTos.taxOnSalaryKhr.toFixed(0),
          fbtEmployerTax: gdtTos.fbtEmployerTaxKhr.toFixed(0),
          seniorityIndemnity: udcSeniorityKhr.toFixed(0),
          fdcSeverance: fdcSeveranceKhr.toFixed(0),
          loanDeduction: loanDeductionKhr.toFixed(0),
          advanceDeduction: appliedAdvanceDeductionKhr.toFixed(0),
          netPay: netSettlementExactKhr.toFixed(2),
          netPayEnc: this.encryptPayslipAmount(
            input.tenantId,
            'net_pay_enc',
            netSettlementRoundedKhr.toFixed(0),
          ),
          netPayRoundedKhr: netSettlementRoundedKhr.toFixed(0),
          snapshotSetHash: snapshot.frozenHash,
          status: 'CALCULATED',
        },
        lineItems: settlementLines,
        trace: {
          snapshotId: snapshot.snapshotId,
          targetRecordId: fact.employeeId,
          factsSummary: {
            cycleId: input.cycleId,
            settlementMode: 'FINAL_SETTLEMENT_PAY18_19',
            contractType: fact.contractType,
            terminationDate: termDate.toISOString().slice(0, 10),
            baseSalaryRedacted: '[REDACTED]',
            prorationFactor: prorationRatio.toFixed(6),
            activeServiceDays,
            divisorDays,
            unusedAnnualLeaveDays: unusedAlDays.toFixed(2),
            dependentsCount: fact.dependentsCount,
          },
          filterVerdict: 'ELIGIBLE',
          rankPosition: 1,
          explainJson: {
            snapshotVersion: policy.versionTag,
            isStatutoryOverride: policy.isStatutoryOverride,
            contractType: fact.contractType,
            grossSalaryKhr: grossForPayslipKhr.toFixed(0),
            nssfRiskHealthBaseKhr: nssf.riskHealthBaseKhr.toFixed(0),
            nssfPensionBaseKhr: nssf.pensionBaseKhr.toFixed(0),
            nssfEmployeeKhr: nssf.totalEmployeeKhr.toFixed(0),
            gdtBracketRate: gdtTos.appliedBracketRate.toFixed(2),
            gdtDependentReliefKhr: gdtTos.dependentReliefKhr.toFixed(0),
            gdtTosTaxKhr: gdtTos.taxOnSalaryKhr.toFixed(0),
            fbtEmployerTaxKhr: gdtTos.fbtEmployerTaxKhr.toFixed(0),
            prakas443EntitledDays: udcSeniorityDays.toFixed(2),
            prakas443GrossKhr: udcSeniorityKhr.toFixed(0),
            prakas443TaxExemptKhr: udcSeniorityExemptKhr.toFixed(0),
            fdcSeveranceKhr: fdcSeveranceKhr.toFixed(0),
            unusedLeaveEncashmentKhr: unusedLeaveEncashmentKhr.toFixed(0),
            appliedAdvanceDeductionKhr: appliedAdvanceDeductionKhr.toFixed(0),
            unrecoveredAdvanceShortfallKhr: unrecoveredAdvanceShortfallKhr.toFixed(0),
            netPayExactKhr: netSettlementExactKhr.toFixed(0),
            netPayRoundedKhr: netSettlementRoundedKhr.toFixed(0),
          },
        },
      });
      persistedSeq = saved.payslipSeq;
    }

    return {
      cycleId: input.cycleId,
      payslipSeq: persistedSeq,
      persisted: shouldPersist,
      employeeId: fact.employeeId,
      employeeCode: fact.employeeCode,
      contractType: fact.contractType,
      terminationDate: termDate.toISOString().slice(0, 10),
      snapshotVersionTag: policy.versionTag,
      nbcUsdKhrRate: fxRate.toFixed(2),
      activeServiceDays,
      divisorDays,
      prorationFactor: prorationRatio.toFixed(6),
      proRataBaseSalaryKhr: proRataBaseSalaryKhr.toFixed(0),
      overtimeAndAllowancesKhr: overtimeAndAllowancesKhr.toFixed(0),
      unusedAnnualLeaveDays: unusedAlDays.toFixed(2),
      unusedLeaveEncashmentKhr: unusedLeaveEncashmentKhr.toFixed(0),
      fdcSeveranceKhr: fdcSeveranceKhr.toFixed(0),
      udcTerminationSeniorityDays: udcSeniorityDays.toFixed(2),
      udcTerminationSeniorityKhr: udcSeniorityKhr.toFixed(0),
      udcTerminationSeniorityTaxExemptKhr: udcSeniorityExemptKhr.toFixed(0),
      grossTaxableSettlementKhr: grossTaxableSettlementKhr.toFixed(0),
      nssfEmployeeKhr: nssf.totalEmployeeKhr.toFixed(0),
      nssfEmployerKhr: nssf.totalEmployerKhr.toFixed(0),
      gdtTosTaxKhr: gdtTos.taxOnSalaryKhr.toFixed(0),
      totalUnpaidAdvanceKhr: totalUnpaidAdvanceKhr.toFixed(0),
      appliedAdvanceDeductionKhr: appliedAdvanceDeductionKhr.toFixed(0),
      unrecoveredAdvanceShortfallKhr: unrecoveredAdvanceShortfallKhr.toFixed(0),
      loanDeductionKhr: loanDeductionKhr.toFixed(0),
      netSettlementExactKhr: netSettlementExactKhr.toFixed(0),
      netSettlementRoundedKhr: netSettlementRoundedKhr.toFixed(0),
    };
  }

  private computeServerReconciliationErrors(
    cycle: PayrollCycleSummary,
    payslips: PayslipDetailRecord[],
    minNetPayKhr: Decimal,
    netRoundingQuantumKhr: Decimal = NET_PAY_ROUNDING_KHR,
  ): string[] {
    const errors: string[] = [];
    if (payslips.length === 0) {
      errors.push('RECONCILIATION_EMPTY_CYCLE: Payroll cycle has 0 calculated payslips.');
      return errors;
    }

    let sumNetRoundedKhr = new Decimal('0');
    for (const p of payslips) {
      const grossKhr = ROUND0(new Decimal(p.grossPayKhr || '0'));
      const seniorityKhr = ROUND0(new Decimal(p.seniorityIndemnity || '0'));
      const fdcKhr = ROUND0(new Decimal(p.fdcSeverance || '0'));
      const nssf = p.nssfContributions ?? {};
      const nssfEeKhr = ROUND0(
        new Decimal(String(nssf.pensionEmployeeKhr ?? '0')).plus(
          String(nssf.healthEmployeeKhr ?? '0'),
        ),
      );
      const tosKhr = ROUND0(new Decimal(p.gdtTosTax || '0'));
      const loanKhr = ROUND0(new Decimal(p.loanDeduction || '0'));
      const advanceKhr = ROUND0(new Decimal(p.advanceDeduction || '0'));
      const netExactKhr = new Decimal(p.netPay || '0');
      const netRoundedKhr = ROUND0(new Decimal(p.netPayRoundedKhr || '0'));

      sumNetRoundedKhr = sumNetRoundedKhr.plus(netRoundedKhr);

      if (netExactKhr.lt(0) || netRoundedKhr.lt(0)) {
        errors.push(
          `RECONCILIATION_NEGATIVE_NET_PAY: Payslip ${p.employeeCode} (#${p.payslipSeq}) has negative net pay (${netRoundedKhr.toFixed(0)} KHR).`,
        );
      } else if (netRoundedKhr.lt(minNetPayKhr)) {
        errors.push(
          `RECONCILIATION_BELOW_MIN_NET_PAY: Payslip ${p.employeeCode} (#${p.payslipSeq}) net pay (${netRoundedKhr.toFixed(0)} KHR) is below PayGroup minimum (${minNetPayKhr.toFixed(0)} KHR).`,
        );
      }

      if (grossKhr.lt(0) || nssfEeKhr.lt(0) || tosKhr.lt(0)) {
        errors.push(
          `RECONCILIATION_NEGATIVE_STATUTORY_COMPONENT: Payslip ${p.employeeCode} (#${p.payslipSeq}) contains negative gross/NSSF/ToS values.`,
        );
      }

      const expectedNetExact = grossKhr
        .plus(seniorityKhr)
        .plus(fdcKhr)
        .minus(nssfEeKhr)
        .minus(tosKhr)
        .minus(loanKhr)
        .minus(advanceKhr);

      if (ROUND0(netExactKhr).minus(expectedNetExact).abs().gt(1)) {
        errors.push(
          `RECONCILIATION_CROSS_FOOT_MISMATCH: Payslip ${p.employeeCode} (#${p.payslipSeq}) netPay (${ROUND0(netExactKhr).toFixed(0)} KHR) != gross + statutory additions - deductions (${expectedNetExact.toFixed(0)} KHR).`,
        );
      }

      const expectedRounded100 = roundToNearest100Khr(netExactKhr, netRoundingQuantumKhr);
      const expectedUnrounded0 = ROUND0(netExactKhr);
      if (!netRoundedKhr.eq(expectedRounded100) && !netRoundedKhr.eq(expectedUnrounded0)) {
        errors.push(
          `RECONCILIATION_ROUNDING_MISMATCH: Payslip ${p.employeeCode} (#${p.payslipSeq}) netPayRoundedKhr (${netRoundedKhr.toFixed(0)} KHR) does not match rounded (${expectedRounded100.toFixed(0)} KHR) or exact (${expectedUnrounded0.toFixed(0)} KHR) net pay.`,
        );
      }

      if (p.lineItems.length > 0) {
        const tosLine = p.lineItems.find(
          (li) => li.componentCode === 'GDT_TOS' || li.componentCode === 'GDT_TOS_TAX',
        );
        if (tosLine && !ROUND0(new Decimal(tosLine.amountKhr || '0')).eq(tosKhr)) {
          errors.push(
            `RECONCILIATION_LINE_TOS_MISMATCH: Payslip ${p.employeeCode} (#${p.payslipSeq}) GDT ToS line (${tosLine.amountKhr}) != payslip gdtTosTax (${tosKhr.toFixed(0)}).`,
          );
        }
        const nssfEeLine = p.lineItems.find(
          (li) => li.componentCode === 'NSSF_PENSION_EE',
        );
        if (nssfEeLine && !ROUND0(new Decimal(nssfEeLine.amountKhr || '0')).eq(nssfEeKhr)) {
          errors.push(
            `RECONCILIATION_LINE_NSSF_MISMATCH: Payslip ${p.employeeCode} (#${p.payslipSeq}) NSSF EE line (${nssfEeLine.amountKhr}) != payslip nssfEmployee (${nssfEeKhr.toFixed(0)}).`,
          );
        }
      }
    }

    const cycleDisbursementKhr = ROUND0(new Decimal(cycle.totalDisbursement || '0'));
    if (!sumNetRoundedKhr.eq(cycleDisbursementKhr)) {
      errors.push(
        `RECONCILIATION_TOTAL_DISBURSEMENT_MISMATCH: Sum of payslip netPayRoundedKhr (${sumNetRoundedKhr.toFixed(0)} KHR) != cycle totalDisbursement (${cycleDisbursementKhr.toFixed(0)} KHR).`,
      );
    }

    return errors;
  }

  private claimStepUpTotpCode(userId: string, code: string): boolean {
    const key = `${userId.trim().toLowerCase()}:${code.trim()}`;
    const now = Date.now();
    const existing = this.usedStepUpTotpCodes.get(key);
    if (existing !== undefined && existing > now) {
      return false;
    }
    this.usedStepUpTotpCodes.set(key, now + STEP_UP_TOTP_REPLAY_TTL_MS);
    if (this.usedStepUpTotpCodes.size > 5_000) {
      for (const [k, exp] of this.usedStepUpTotpCodes) {
        if (exp <= now) {
          this.usedStepUpTotpCodes.delete(k);
        }
      }
    }
    return true;
  }

  private verifyStepUpTotpForUser(
    userId: string,
    totpSecretEnc: string | null,
    mfaEnabled: boolean,
    stepUpMfaCode: string | null | undefined,
  ): boolean {
    const trimmedCode = typeof stepUpMfaCode === 'string' ? stepUpMfaCode.trim() : '';
    if (!mfaEnabled || !totpSecretEnc || !trimmedCode) {
      return false;
    }
    let secret: string;
    try {
      const aad = FieldEncryptionService.formatAad(
        userId,
        'user_accounts',
        'totp_secret_enc',
      );
      secret = this.encryption.decrypt(totpSecretEnc, aad);
    } catch {
      return false;
    }
    if (!secret || !STEP_UP_TOTP_VERIFIER.verify({ token: trimmedCode, secret })) {
      return false;
    }
    return this.claimStepUpTotpCode(userId, trimmedCode);
  }

  async approveCycle(
    tenantId: string,
    cycleId: string,
    approverId: string,
    clientBlockingErrors: string[] = [],
    options?: ApproveCycleOptions,
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    this.cycleCommitService.assertValidTransition(
      cycle.cycleStatus as PayrollLifecycleStatus,
      'LOCKED',
    );

    const isSelfApproval =
      cycle.preparerId.trim().toLowerCase() === approverId.trim().toLowerCase();
    let effectiveSoloOwnerOverride = false;
    let normalizedOverrideReason: string | null = null;

    if (isSelfApproval && options?.soloOwnerOverride === true) {
      const trimmedReason = options.overrideReason?.trim() ?? '';
      if (!trimmedReason) {
        throw new BadRequestException({
          type: 'https://docs.nexhr.io/problems/solo-owner-override-reason-required',
          title: 'Solo-Owner Override Reason Required',
          message:
            'A non-empty overrideReason is required when approving a payroll cycle with soloOwnerOverride.',
          detail:
            'A non-empty overrideReason is required when approving a payroll cycle with soloOwnerOverride.',
          code: 'SOLO_OWNER_OVERRIDE_REASON_REQUIRED',
        });
      }

      const eligibility =
        typeof this.payrollRepo.getSoloOwnerOverrideEligibility === 'function'
          ? await this.payrollRepo.getSoloOwnerOverrideEligibility(
              tenantId,
              approverId,
            )
          : null;

      const isSoleSystemOwner =
        eligibility !== null &&
        eligibility.isActiveSystemDefaultOwner === true &&
        eligibility.activeOwnerCount === 1;

      if (!isSoleSystemOwner) {
        const detail =
          'Solo-Owner override denied: caller must be the sole active system-default OWNER in this tenant (active OWNER count must equal 1).';
        await this.recordWormAuditSafe({
          tenantId,
          actorUserId: approverId,
          action: 'PAYROLL_CYCLE_APPROVE_SOD_DENIED',
          entityType: 'PayrollCycle',
          entityId: cycleId,
          summaryEn: `Solo-Owner override denied for cycle ${cycle.periodMonth} (${cycle.cycleCode}): ${detail}`,
          beforeAfterJson: {
            cycleId,
            periodMonth: cycle.periodMonth,
            cycleCode: cycle.cycleCode,
            attemptedAction: 'APPROVE_SOLO_OWNER_OVERRIDE',
            preparerId: cycle.preparerId,
            actorUserId: approverId,
            isActiveSystemDefaultOwner: eligibility?.isActiveSystemDefaultOwner ?? false,
            activeOwnerCount: eligibility?.activeOwnerCount ?? null,
            decision: 'DENIED_SOLO_OWNER_INELIGIBLE',
          },
        });
        throw new ForbiddenException({
          type: 'https://docs.nexhr.io/problems/solo-owner-override-denied',
          title: 'Solo-Owner Override Denied',
          message: detail,
          detail,
          code: 'SOLO_OWNER_OVERRIDE_NOT_ELIGIBLE',
        });
      }

      const stepUpVerified =
        options.stepUpMfaVerified === true ||
        this.verifyStepUpTotpForUser(
          approverId,
          eligibility.totpSecretEnc,
          eligibility.mfaEnabled,
          options.stepUpMfaCode,
        );

      if (!stepUpVerified) {
        const detail =
          'Solo-Owner override denied: verified Step-Up MFA (valid TOTP code with MFA enabled) is required.';
        await this.recordWormAuditSafe({
          tenantId,
          actorUserId: approverId,
          action: 'PAYROLL_CYCLE_APPROVE_SOD_DENIED',
          entityType: 'PayrollCycle',
          entityId: cycleId,
          summaryEn: `Solo-Owner override denied for cycle ${cycle.periodMonth} (${cycle.cycleCode}): Step-Up MFA verification failed`,
          beforeAfterJson: {
            cycleId,
            periodMonth: cycle.periodMonth,
            cycleCode: cycle.cycleCode,
            attemptedAction: 'APPROVE_SOLO_OWNER_OVERRIDE',
            preparerId: cycle.preparerId,
            actorUserId: approverId,
            mfaEnabled: eligibility.mfaEnabled,
            decision: 'DENIED_STEP_UP_MFA_REQUIRED',
          },
        });
        throw new ForbiddenException({
          type: 'https://docs.nexhr.io/problems/step-up-mfa-required',
          title: 'Step-Up MFA Verification Required',
          message: detail,
          detail,
          code: 'STEP_UP_MFA_REQUIRED',
        });
      }

      effectiveSoloOwnerOverride = true;
      normalizedOverrideReason = trimmedReason;
    } else {
      try {
        this.cycleCommitService.assertFourEyesSod(cycle.preparerId, approverId);
      } catch (err) {
        if (err instanceof ForbiddenException) {
          await this.recordWormAuditSafe({
            tenantId,
            actorUserId: approverId,
            action: 'PAYROLL_CYCLE_APPROVE_SOD_DENIED',
            entityType: 'PayrollCycle',
            entityId: cycleId,
            summaryEn: `Four-Eyes SoD denied approval for cycle ${cycle.periodMonth} (${cycle.cycleCode}): preparer attempted self-approval`,
            beforeAfterJson: {
              cycleId,
              periodMonth: cycle.periodMonth,
              cycleCode: cycle.cycleCode,
              attemptedAction: 'APPROVE',
              preparerId: cycle.preparerId,
              actorUserId: approverId,
              decision: 'DENIED_FOUR_EYES_SOD',
            },
          });
        }
        throw err;
      }
    }

    const [payslips, payGroups, snapshot] = await Promise.all([
      this.payrollRepo.listPayslipsForCycle(tenantId, cycleId),
      this.payrollRepo.listPayGroups(tenantId),
      cycle.snapshotId
        ? this.payrollRepo.findSnapshotById(tenantId, cycle.snapshotId)
        : Promise.resolve(null),
    ]);
    const policy = this.inheritanceService.resolveEffectivePolicy(
      snapshot?.snapshotId ?? null,
      snapshot?.versionTag ?? null,
      snapshot?.isStatutoryOverride ?? false,
      snapshot?.rulePayload,
    );
    const activePayGroup = cycle.payGroupId
      ? payGroups.find((pg) => pg.payGroupId === cycle.payGroupId)
      : undefined;
    const minNetPayKhr = ROUND0(new Decimal(activePayGroup?.minNetPayKhr ?? '0'));

    const serverErrors = this.computeServerReconciliationErrors(
      cycle,
      payslips,
      minNetPayKhr,
      policy.netRoundingQuantumKhr,
    );
    const combinedBlockingErrors = [...serverErrors, ...clientBlockingErrors];
    this.cycleCommitService.assertZeroBlockingErrors(combinedBlockingErrors);

    const persisted = await this.payrollRepo.approveCycleAndAudit({
      tenantId,
      cycleId,
      approverId,
      preparerId: cycle.preparerId,
      summaryEn: effectiveSoloOwnerOverride
        ? `Payroll cycle ${cycle.periodMonth} (${cycle.cycleCode}) approved and locked via Solo-Owner Step-Up MFA override by ${approverId}`
        : `Payroll cycle ${cycle.periodMonth} (${cycle.cycleCode}) approved and locked by ${approverId}`,
      ...(effectiveSoloOwnerOverride
        ? {
            soloOwnerOverride: true,
            overrideReason: normalizedOverrideReason,
          }
        : {}),
    });

    const pdfBatch = await this.payslipDeliveryService.enqueueBatchSafe(
      tenantId,
      cycleId,
      payslips.map((p) => ({ employeeId: p.employeeId, payslipSeq: p.payslipSeq })),
    );

    return {
      cycleId: persisted.cycleId,
      status: persisted.cycleStatus,
      approverId: persisted.approverId,
      lockedAt: persisted.lockedAt,
      auditId: persisted.auditId,
      ...(effectiveSoloOwnerOverride ? { soloOwnerOverride: true } : {}),
      pdfQueue: {
        queue: pdfBatch.queue,
        concurrency: pdfBatch.concurrency,
        enqueuedCount: pdfBatch.jobs.length,
        dispatched: pdfBatch.dispatched,
      },
    };
  }

  async markCyclePaid(input: MarkCyclePaidInput) {
    const cycle = await this.payrollRepo.findCycleById(input.tenantId, input.cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
    }

    this.cycleCommitService.assertValidTransition(
      cycle.cycleStatus as PayrollLifecycleStatus,
      'PAID',
    );

    try {
      this.cycleCommitService.assertMarkPaidFourEyesSod(
        cycle.preparerId,
        input.actorUserId,
      );
    } catch (err) {
      if (err instanceof ForbiddenException) {
        await this.recordWormAuditSafe({
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          action: 'PAYROLL_CYCLE_MARK_PAID_SOD_DENIED',
          entityType: 'PayrollCycle',
          entityId: input.cycleId,
          summaryEn: `Four-Eyes SoD denied mark-paid for cycle ${cycle.periodMonth} (${cycle.cycleCode}): preparer attempted self-disbursement confirmation`,
          beforeAfterJson: {
            cycleId: input.cycleId,
            periodMonth: cycle.periodMonth,
            cycleCode: cycle.cycleCode,
            attemptedAction: 'MARK_PAID',
            preparerId: cycle.preparerId,
            actorUserId: input.actorUserId,
            decision: 'DENIED_FOUR_EYES_SOD',
          },
        });
      }
      throw err;
    }

    const persisted = await this.payrollRepo.markCyclePaidAndAudit({
      tenantId: input.tenantId,
      cycleId: input.cycleId,
      paidByUserId: input.actorUserId,
      paymentReference: input.paymentReference ?? null,
      paidNote: input.paidNote ?? null,
    });

    return {
      cycleId: persisted.cycleId,
      status: persisted.cycleStatus,
      paidByUserId: persisted.paidByUserId,
      paidAt: persisted.paidAt,
      totalDisbursementKhr: persisted.totalDisbursementKhr,
      auditId: persisted.auditId,
    };
  }

  private async queryScopedCyclePayslips(
    tenantId: string,
    cycleId: string,
    rawQuery?: CyclePayslipListFilter,
    actor?: PayslipAccessActor,
  ): Promise<{
    parsed: ReturnType<typeof parseListQuery>;
    searchFiltered: PayslipDetailRecord[];
    filtered: PayslipDetailRecord[];
  }> {
    const parsed = parseListQuery({
      ...(rawQuery ?? {}),
      sortDir: rawQuery?.sortDir ?? SortDirection.ASC,
    });
    const cycleIdFilter = rawQuery?.cycleId?.trim() || undefined;
    const branchIdFilter = rawQuery?.branchId?.trim() || undefined;
    const departmentIdFilter = rawQuery?.departmentId?.trim() || undefined;
    const statusFilter = rawQuery?.status?.trim().toUpperCase() || undefined;
    const periodFilter = rawQuery?.period?.trim() || undefined;

    const allPayslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const scopedPayslips = await this.filterPayslipsByScope(
      tenantId,
      allPayslips,
      actor,
      branchIdFilter,
    );

    const searchFiltered = parsed.q
      ? scopedPayslips.filter((p) =>
          matchesBilingual(parsed.q!, [p.employeeCode, p.fullNameEn, p.fullNameKh]),
        )
      : scopedPayslips;

    const filtered = searchFiltered.filter((p) => {
      if (cycleIdFilter && p.cycleId.toLowerCase() !== cycleIdFilter.toLowerCase()) {
        return false;
      }
      if (
        branchIdFilter &&
        (p.branchId ?? '').toLowerCase() !== branchIdFilter.toLowerCase()
      ) {
        return false;
      }
      if (
        departmentIdFilter &&
        (p.departmentId ?? '').toLowerCase() !== departmentIdFilter.toLowerCase()
      ) {
        return false;
      }
      if (statusFilter && p.status.toUpperCase() !== statusFilter) return false;
      if (periodFilter && p.periodMonth !== periodFilter) return false;
      return true;
    });

    const sortField = resolveSortField(
      parsed.sortBy,
      PAYSLIP_SORT_ALLOWLIST,
      'payslipSeq',
    );
    const dir = parsed.sortDir;

    filtered.sort((a, b) => {
      if (sortField === 'grossPayKhr' || sortField === 'netPayRoundedKhr') {
        return (
          compareDecimalStrings(a[sortField], b[sortField], dir) ||
          a.payslipSeq - b.payslipSeq
        );
      }
      return (
        compareValues(a[sortField], b[sortField], dir) ||
        a.payslipSeq - b.payslipSeq
      );
    });

    return { parsed, searchFiltered, filtered };
  }

  async listCyclePayslips(
    tenantId: string,
    cycleId: string,
    rawQuery?: CyclePayslipListFilter,
    actor?: PayslipAccessActor,
  ): Promise<ListEnvelope<PayslipDetailRecord>> {
    const { parsed, searchFiltered, filtered } =
      await this.queryScopedCyclePayslips(tenantId, cycleId, rawQuery, actor);

    const countBy = (selector: (p: PayslipDetailRecord) => string | null | undefined) =>
      buildFacetBuckets(
        Array.from(
          searchFiltered.reduce((map, p) => {
            const key = selector(p);
            if (key) {
              map.set(key, (map.get(key) ?? 0) + 1);
            }
            return map;
          }, new Map<string, number>()),
        ).map(([value, count]) => ({ value, count })),
      );

    const facets = parsed.includeFacets
      ? {
          status: countBy((p) => p.status),
          currency: countBy((p) => p.currency),
          branchId: countBy((p) => p.branchId),
          departmentId: countBy((p) => p.departmentId),
        }
      : undefined;

    let startIndex = 0;
    if (parsed.cursor) {
      const decoded = decodeCursor<{ payslipSeq?: number; payslipId?: string }>(
        parsed.cursor,
      );
      if (decoded) {
        const idx = filtered.findIndex(
          (p) =>
            (decoded.payslipId && p.payslipId === decoded.payslipId) ||
            (typeof decoded.payslipSeq === 'number' && p.payslipSeq === decoded.payslipSeq),
        );
        if (idx >= 0) {
          startIndex = idx + 1;
        }
      }
    }

    const window = filtered.slice(startIndex, startIndex + parsed.limit + 1);
    const hasNextPage = window.length > parsed.limit;
    const items = hasNextPage ? window.slice(0, parsed.limit) : window;
    const lastItem = items[items.length - 1];
    const nextCursor =
      hasNextPage && lastItem
        ? encodeCursor({
            payslipSeq: lastItem.payslipSeq,
            payslipId: lastItem.payslipId,
          })
        : null;

    return {
      items,
      pageInfo: {
        nextCursor,
        hasNextPage,
        limit: parsed.limit,
        total: filtered.length,
      },
      ...(facets !== undefined ? { facets } : {}),
    };
  }

  async exportCyclePayslipsCsvArtifact(
    tenantId: string,
    cycleId: string,
    rawQuery?: CyclePayslipListFilter,
    actor?: PayslipAccessActor,
  ): Promise<PayslipRegisterCsvArtifact> {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    const { filtered } = await this.queryScopedCyclePayslips(
      tenantId,
      cycleId,
      rawQuery,
      actor,
    );
    return this.exportsService.buildPayslipRegisterCsvExport(cycle, filtered);
  }

  async exportCyclePayslipsCsv(
    tenantId: string,
    cycleId: string,
    rawQuery?: CyclePayslipListFilter,
    actor?: PayslipAccessActor,
  ): Promise<string> {
    const artifact = await this.exportCyclePayslipsCsvArtifact(
      tenantId,
      cycleId,
      rawQuery,
      actor,
    );
    return artifact.content;
  }

  async exportCyclePayslipsExcel(
    tenantId: string,
    cycleId: string,
    rawQuery?: CyclePayslipListFilter,
    actor?: PayslipAccessActor,
  ): Promise<PayslipRegisterExcelArtifact> {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    const { filtered } = await this.queryScopedCyclePayslips(
      tenantId,
      cycleId,
      rawQuery,
      actor,
    );
    return this.exportsService.buildPayslipRegisterExcelExport(cycle, filtered);
  }

  async bulkDownloadCyclePayslipsZip(
    tenantId: string,
    cycleId: string,
    rawIds: string[],
    actor: PayslipAccessActor,
  ): Promise<{ buffer: Buffer; filename: string; count: number }> {
    if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > MAX_BULK_ITEMS) {
      throw new BadRequestException(
        `ids must contain between 1 and ${MAX_BULK_ITEMS} payslip identifiers.`,
      );
    }

    const seenRaw = new Set<string>();
    const normalizedIds: string[] = [];
    for (let i = 0; i < rawIds.length; i += 1) {
      const value = typeof rawIds[i] === 'string' ? rawIds[i].trim() : '';
      if (!BULK_PAYSLIP_TARGET_ID_RE.test(value)) {
        throw new BadRequestException(
          `ids[${i}] must be a valid composite payslip identifier "<cycleUuid>:<positiveInt>" or employee UUID.`,
        );
      }
      const lower = value.toLowerCase();
      if (seenRaw.has(lower)) {
        throw new BadRequestException(
          `ids must not contain duplicate identifiers (duplicate at index ${i}).`,
        );
      }
      seenRaw.add(lower);
      normalizedIds.push(value);
    }

    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    const scopeCtx = await this.resolveActorScopeContext(tenantId, actor);
    const cyclePayslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);

    const bySeq = new Map<number, PayslipDetailRecord>();
    const byEmployeeId = new Map<string, PayslipDetailRecord>();
    for (const p of cyclePayslips) {
      bySeq.set(p.payslipSeq, p);
      byEmployeeId.set(p.employeeId.toLowerCase(), p);
    }

    // Fail-closed verification pass BEFORE rendering a single PDF
    const targetPayslips: PayslipDetailRecord[] = [];
    const seenResolved = new Set<string>();
    for (const id of normalizedIds) {
      let matched: PayslipDetailRecord | undefined;
      const colonIdx = id.indexOf(':');
      if (colonIdx > 0) {
        const idCyclePart = id.slice(0, colonIdx);
        const seqPart = Number.parseInt(id.slice(colonIdx + 1), 10);
        if (idCyclePart.toLowerCase() !== cycleId.toLowerCase()) {
          throw new NotFoundException(
            `Payslip ${id} does not belong to payroll cycle ${cycleId}.`,
          );
        }
        matched = bySeq.get(seqPart);
      } else {
        matched = byEmployeeId.get(id.toLowerCase());
      }

      if (!matched) {
        throw new NotFoundException(
          `Payslip ${id} was not found in payroll cycle ${cycleId}.`,
        );
      }
      if (seenResolved.has(matched.payslipId)) {
        throw new BadRequestException(
          `Duplicate payslip target resolved for identifier "${id}".`,
        );
      }
      if (!this.matchesPayslipScope(matched, scopeCtx)) {
        throw new ForbiddenException(
          `Access denied: payslip ${id} is outside your ${scopeCtx.scope} RBAC scope.`,
        );
      }
      seenResolved.add(matched.payslipId);
      targetPayslips.push(matched);
    }

    const entries: Array<{ filename: string; pdfBuffer: Buffer }> = [];
    for (const slip of targetPayslips) {
      const rendered = await this.renderPayslipForRecord(tenantId, slip);
      entries.push({
        filename: rendered.filename,
        pdfBuffer: rendered.buffer,
      });
    }

    const zipBuffer = this.payslipDeliveryService.buildBulkPayslipZipBuffer(entries);
    const filename = `nexhr-payslips-${cycle.periodMonth}-${cycle.cycleCode}.zip`;

    await this.recordWormAuditSafe({
      tenantId,
      actorUserId: actor.userId,
      action: 'PAYSLIPS_BULK_PDF_EXPORTED',
      entityType: 'PayrollCycle',
      entityId: cycleId,
      summaryEn: `Bulk exported ${entries.length} payslip PDF(s) as ZIP for cycle ${cycle.periodMonth} (${cycle.cycleCode})`,
      beforeAfterJson: {
        cycleId,
        periodMonth: cycle.periodMonth,
        cycleCode: cycle.cycleCode,
        payslipCount: entries.length,
        payslipSeqs: targetPayslips.map((p) => p.payslipSeq),
        effectiveScope: scopeCtx.scope,
        archiveBytes: zipBuffer.byteLength,
      },
    });

    return {
      buffer: zipBuffer,
      filename,
      count: entries.length,
    };
  }

  async listMyPayslips(
    tenantId: string,
    userId: string,
    query?: AdditiveListFilter,
  ): Promise<PayslipDetailRecord[]> {
    const rows = await this.payrollRepo.listPayslipsForUser(tenantId, userId);
    if (!query || (!query.q && !query.sortBy && !query.sortDir && !query.limit)) {
      return rows;
    }
    const q = normalizeBilingualQuery(query.q);
    const filtered = q
      ? rows.filter((p) =>
          matchesBilingual(q, [
            p.periodMonth,
            p.employeeCode,
            p.fullNameEn,
            p.fullNameKh,
            p.status,
          ]),
        )
      : [...rows];
    if (query.sortBy || query.sortDir) {
      const sortField = resolveSortField(
        query.sortBy,
        MY_PAYSLIP_SORT_ALLOWLIST,
        'createdAt',
      );
      const dir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;
      filtered.sort((a, b) => {
        if (sortField === 'grossPayKhr' || sortField === 'netPayRoundedKhr') {
          return (
            compareDecimalStrings(a[sortField], b[sortField], dir) ||
            a.payslipSeq - b.payslipSeq
          );
        }
        return (
          compareValues(a[sortField], b[sortField], dir) ||
          a.payslipSeq - b.payslipSeq
        );
      });
    }
    return applyAdditiveLimit(filtered, query.limit);
  }

  async getPayslipExplain(
    tenantId: string,
    payslipId: string,
    actor?: PayslipAccessActor,
  ) {
    const { cycleId, payslipSeq } = parsePayslipCompositeId(payslipId);
    const payslip = await this.payrollRepo.findPayslipDetail(tenantId, cycleId, payslipSeq);
    if (!payslip) {
      throw new NotFoundException(`Payslip ${payslipId} not found`);
    }
    await this.assertPayslipReadAccess(tenantId, payslip, actor);

    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    const trace = await this.payrollRepo.findPayslipTrace(
      tenantId,
      cycle?.snapshotId ?? null,
      payslip.employeeId,
      cycleId,
    );

    return {
      payslipId: payslip.payslipId,
      cycleId: payslip.cycleId,
      employeeId: payslip.employeeId,
      employeeCode: payslip.employeeCode,
      periodMonth: payslip.periodMonth,
      netPayRoundedKhr: payslip.netPayRoundedKhr,
      lineItems: payslip.lineItems,
      trace,
    };
  }

  /**
   * Reusable worker helper: loads the real DB `PayslipDetailRecord` and maps
   * exact integer KHR line amounts into `PayslipRenderInput` (zero `$0.00` or `4100` fallback!).
   */
  async buildPayslipRenderInputForWorker(
    tenantId: string,
    cycleId: string,
    payslipSeq: number,
  ): Promise<PayslipRenderInput> {
    const payslip = await this.payrollRepo.findPayslipDetail(tenantId, cycleId, payslipSeq);
    if (!payslip) {
      throw new NotFoundException(`Payslip ${cycleId}:${payslipSeq} not found`);
    }
    return buildPayslipRenderInputFromDetail(payslip);
  }

  private async renderPayslipForRecord(
    tenantId: string,
    payslip: PayslipDetailRecord,
  ): Promise<PayslipRenderResult & { filename: string; objectKey: string }> {
    const filename = `payslip-${payslip.employeeCode}-${payslip.periodMonth}.pdf`;
    const objectKey =
      payslip.pdfObjectKey ??
      `tenants/${tenantId}/payroll/${payslip.cycleId}/payslip-${payslip.payslipSeq}.pdf`;

    // Once LOCKED (or PAID) and pdfObjectKey exists in R2, stream the frozen R2 PDF directly!
    if (
      (payslip.status === 'LOCKED' || payslip.status === 'PAID') &&
      payslip.pdfObjectKey
    ) {
      const frozenBuffer = await this.payslipDeliveryService.tryFetchStoredPayslipPdf(
        tenantId,
        payslip.pdfObjectKey,
      );
      if (frozenBuffer) {
        return {
          buffer: frozenBuffer,
          renderer: 'typst',
          contentType: 'application/pdf',
          byteLength: frozenBuffer.byteLength,
          objectKey: payslip.pdfObjectKey,
          filename,
        };
      }
    }

    const renderInput = buildPayslipRenderInputFromDetail(payslip);
    const rendered = await this.payslipDeliveryService.renderAndStorePayslipPdf(
      objectKey,
      renderInput,
      tenantId,
    );

    if (rendered.stored && !payslip.pdfObjectKey) {
      await this.payrollRepo.updatePayslipPdfKey(
        tenantId,
        payslip.cycleId,
        payslip.payslipSeq,
        objectKey,
      );
    }

    return {
      ...rendered,
      filename,
    };
  }

  async renderPayslipPdf(
    tenantId: string,
    payslipId: string,
    actor?: PayslipAccessActor,
  ): Promise<PayslipRenderResult & { filename: string; objectKey: string }> {
    const { cycleId, payslipSeq } = parsePayslipCompositeId(payslipId);
    const payslip = await this.payrollRepo.findPayslipDetail(tenantId, cycleId, payslipSeq);
    if (!payslip) {
      throw new NotFoundException(`Payslip ${payslipId} not found`);
    }
    await this.assertPayslipReadAccess(tenantId, payslip, actor);
    return this.renderPayslipForRecord(tenantId, payslip);
  }

  queuePayslipPdfs(
    tenantId: string,
    cycleId: string,
    items: Array<{ employeeId: string; payslipSeq: number }>,
  ) {
    return this.payslipDeliveryService.enqueueBatch(tenantId, cycleId, items);
  }

  async exportBankFile(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    bankCode: SupportedBankCode,
    actorUserId: string,
    format: 'csv' | 'xlsx' = 'csv',
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    this.assertCycleExportableStatus(cycle);
    const effectivePeriod = periodMonth || cycle.periodMonth;

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const employeeIds = Array.from(new Set(payslips.map((p) => p.employeeId)));
    const disbursementAccounts = await this.payrollRepo.findEmployeeDisbursementAccounts(
      tenantId,
      employeeIds,
    );

    const aad = FieldEncryptionService.formatAad(
      tenantId,
      'employees',
      'bank_account_enc',
    );

    const exportItems = payslips.map((p) => {
      const acc = disbursementAccounts.get(p.employeeId);
      let bankAccountNumber: string | null = null;
      if (acc?.bankAccountEnc) {
        bankAccountNumber = this.encryption.decrypt(acc.bankAccountEnc, aad).trim() || null;
      }
      return this.mapPayslipToExportItem(p, {
        bankCode: acc?.bankCode ?? p.bankCode,
        bankAccountNumber,
        bakongAccountId: acc?.bakongAccountId ?? null,
      });
    });

    const artifact =
      format === 'xlsx'
        ? await this.exportsService.buildBankExcelExport(
            cycleId,
            effectivePeriod,
            bankCode,
            exportItems,
            cycle.nbcUsdKhrRate,
          )
        : this.exportsService.buildBankCsvExport(
            cycleId,
            effectivePeriod,
            bankCode,
            exportItems,
          );
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'BANK_CSV',
      bankCode,
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  async exportGlJournal(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
    format: 'json' | 'csv' | 'xlsx' = 'json',
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    this.assertCycleExportableStatus(cycle);
    const effectivePeriod = periodMonth || cycle.periodMonth;

    const [payslips, glMappings] = await Promise.all([
      this.payrollRepo.listPayslipsForCycle(tenantId, cycleId),
      this.payrollRepo.findGlAccountMappings(tenantId),
    ]);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));

    let artifact;
    let journalPayload: Record<string, unknown>;
    if (format === 'xlsx') {
      const built = await this.exportsService.buildGlJournalExcel(
        cycleId,
        effectivePeriod,
        exportItems,
        glMappings,
        cycle.nbcUsdKhrRate,
      );
      artifact = built.artifact;
      journalPayload = built.journalPayload as unknown as Record<string, unknown>;
    } else if (format === 'csv') {
      const built = this.exportsService.buildGlJournalCsv(
        cycleId,
        effectivePeriod,
        exportItems,
        glMappings,
      );
      artifact = built.artifact;
      journalPayload = built.journalPayload as unknown as Record<string, unknown>;
    } else {
      artifact = this.exportsService.buildGlJournalSummary(
        cycleId,
        effectivePeriod,
        exportItems,
        glMappings,
      );
      journalPayload = JSON.parse(artifact.content) as Record<string, unknown>;
    }

    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'GL_JOURNAL',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      journalPayload,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  async exportNssfPortal(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
    format: 'csv' | 'xlsx' = 'csv',
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    this.assertCycleExportableStatus(cycle);
    const effectivePeriod = periodMonth || cycle.periodMonth;

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));
    const artifact =
      format === 'xlsx'
        ? await this.exportsService.buildNssfPortalExcel(
            cycleId,
            effectivePeriod,
            exportItems,
            cycle.nbcUsdKhrRate,
          )
        : this.exportsService.buildNssfPortalCsv(
            cycleId,
            effectivePeriod,
            exportItems,
          );
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'NSSF_PORTAL',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  async exportGdtEtax(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
    format: 'csv' | 'xlsx' = 'csv',
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    this.assertCycleExportableStatus(cycle);
    const effectivePeriod = periodMonth || cycle.periodMonth;

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));
    const artifact =
      format === 'xlsx'
        ? await this.exportsService.buildGdtEtaxExcel(
            cycleId,
            effectivePeriod,
            exportItems,
            cycle.nbcUsdKhrRate,
          )
        : this.exportsService.buildGdtEtaxCsv(
            cycleId,
            effectivePeriod,
            exportItems,
          );
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'GDT_ETAX',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  async exportBakongKhqr(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    this.assertCycleExportableStatus(cycle);
    const effectivePeriod = periodMonth || cycle.periodMonth;

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const employeeIds = Array.from(new Set(payslips.map((p) => p.employeeId)));
    const disbursementAccounts = await this.payrollRepo.findEmployeeDisbursementAccounts(
      tenantId,
      employeeIds,
    );
    const exportItems = payslips.map((p) => {
      const acc = disbursementAccounts.get(p.employeeId);
      return this.mapPayslipToExportItem(p, {
        bankCode: acc?.bankCode ?? p.bankCode,
        bankAccountNumber: null,
        bakongAccountId: acc?.bakongAccountId ?? null,
      });
    });

    const artifact = this.exportsService.buildBakongKhqrBatch(
      cycleId,
      effectivePeriod,
      exportItems,
    );
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'BAKONG_KHQR',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }
}
