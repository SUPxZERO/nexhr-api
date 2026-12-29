import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  FDC_SEVERANCE_RATE,
  GDT_TOS_BRACKETS_KHR,
  NSSF_HEALTH_EMPLOYEE_RATE,
  NSSF_HEALTH_EMPLOYER_CAP_KHR,
  clampDecimal,
  parseStrictIsoCalendarDate,
  roundToNearest100Khr,
} from '../constants/cambodian-statutory.constants';
import type { EffectiveStatutoryPolicy } from './statutory-inheritance-formula.service';

const ONE = new Decimal('1');

function assertFiniteDecimal(value: Decimal, label: string): Decimal {
  if (!(value instanceof Decimal) || !value.isFinite()) {
    throw new UnprocessableEntityException(`${label} must be a finite Decimal`);
  }
  return value;
}

function assertNonNegativeDecimal(value: Decimal, label: string): Decimal {
  assertFiniteDecimal(value, label);
  if (value.lt(0)) {
    throw new UnprocessableEntityException(`${label} cannot be negative`);
  }
  return value;
}

function assertPositiveDecimal(value: Decimal, label: string): Decimal {
  assertFiniteDecimal(value, label);
  if (value.lte(0)) {
    throw new UnprocessableEntityException(`${label} must be greater than zero`);
  }
  return value;
}

function assertUnitRateDecimal(value: Decimal, label: string): Decimal {
  assertNonNegativeDecimal(value, label);
  if (value.gt(ONE)) {
    throw new UnprocessableEntityException(`${label} cannot exceed 1.00 (100%)`);
  }
  return value;
}

function assertNonNegativeInt(value: number, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new UnprocessableEntityException(`${label} must be a non-negative integer`);
  }
  return value;
}

function assertPositiveInt(value: number, label: string): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value <= 0
  ) {
    throw new UnprocessableEntityException(`${label} must be a strictly positive integer`);
  }
  return value;
}

function assertContractType(value: unknown, label: string): 'UDC' | 'FDC' {
  if (value !== 'UDC' && value !== 'FDC') {
    throw new UnprocessableEntityException(`${label} must be 'UDC' or 'FDC'`);
  }
  return value;
}

function assertResidencyStatus(value: unknown, label: string): 'RESIDENT' | 'NON_RESIDENT' {
  if (value !== 'RESIDENT' && value !== 'NON_RESIDENT') {
    throw new UnprocessableEntityException(`${label} must be 'RESIDENT' or 'NON_RESIDENT'`);
  }
  return value;
}

function countUtcCalendarDaysInclusive(start: Date, end: Date): number {
  if (end.getTime() < start.getTime()) return 0;
  return Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
}

function countUtcMonSatWorkingDaysInclusive(start: Date, end: Date): number {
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

export interface PeriodProrationCalendarResult {
  periodStart: Date;
  periodEnd: Date;
  effectiveStart: Date;
  effectiveEnd: Date;
  calendarDaysInPeriod: number;
  activeCalendarDays: number;
  workingDaysInPeriod: number;
  activeWorkingDays: number;
}

export interface ProratedSalaryResult {
  prorationFactor: Decimal;
  proratedSalaryKhr: Decimal;
}

export interface NssfResult {
  riskHealthBaseKhr: Decimal;
  pensionBaseKhr: Decimal;
  riskEmployerKhr: Decimal;
  healthEmployerKhr: Decimal;
  healthEmployeeKhr: Decimal;
  pensionEmployeeKhr: Decimal;
  pensionEmployerKhr: Decimal;
  totalEmployeeKhr: Decimal;
  totalEmployerKhr: Decimal;
}

export interface GdtTosResult {
  taxableIncomeKhr: Decimal;
  dependentReliefKhr: Decimal;
  taxOnSalaryKhr: Decimal;
  fbtEmployerTaxKhr: Decimal;
  appliedBracketRate: Decimal;
}

export interface Prakas443Result {
  averageDailyWageKhr: Decimal;
  entitledDays: Decimal;
  grossIndemnityKhr: Decimal;
  taxExemptKhr: Decimal;
  taxablePortionKhr: Decimal;
}

export interface EmployeePayrollInput {
  employeeId: string;
  contractType: 'UDC' | 'FDC';
  residencyStatus: 'RESIDENT' | 'NON_RESIDENT';
  dependentsCount: number;
  enableSalaryTax: boolean;
  enableSeniority: boolean;
  baseSalaryKhr: Decimal;
  allowancesKhr: Decimal;
  overtimePayKhr: Decimal;
  bonusKhr: Decimal;
  fringeBenefitAmountKhr: Decimal;
  loanDeductionKhr: Decimal;
  advanceDeductionKhr: Decimal;
  workedDaysInSemester: number;
  tenureMonths?: number;
  opening6mWageHistoryKhr: Decimal[];
  priorFdcGrossWagesTotalKhr: Decimal;
  currentFdcGrossWagesTotalKhr: Decimal;
  isSeniorityPayoutMonth: boolean;
  isFdcFinalSettlement: boolean;
  roundNetTo100Khr?: boolean;
}

export interface EmployeePayrollCalculation {
  grossSalaryKhr: Decimal;
  nssf: NssfResult;
  gdtTos: GdtTosResult;
  prakas443: Prakas443Result;
  fdcSeveranceKhr: Decimal;
  netPayExactKhr: Decimal;
  netPayRoundedKhr: Decimal;
  explain: Record<string, string | number | boolean>;
}

/**
 * Cambodian Statutory Engines (Rule Engine Module #3: PayrollCompliance).
 * All calculations use `decimal.js` arbitrary precision (ZERO IEEE-754 float math).
 */
@Injectable()
export class CambodianStatutoryEnginesService {
  calculateNssf(grossWageKhr: Decimal, policy: EffectiveStatutoryPolicy): NssfResult {
    assertNonNegativeDecimal(grossWageKhr, 'grossWageKhr');
    assertNonNegativeDecimal(policy.nssfRiskHealthMinKhr, 'policy.nssfRiskHealthMinKhr');
    assertNonNegativeDecimal(policy.nssfRiskHealthMaxKhr, 'policy.nssfRiskHealthMaxKhr');
    assertNonNegativeDecimal(policy.nssfPensionMinKhr, 'policy.nssfPensionMinKhr');
    assertNonNegativeDecimal(policy.nssfPensionMaxKhr, 'policy.nssfPensionMaxKhr');
    if (policy.nssfRiskHealthMinKhr.gt(policy.nssfRiskHealthMaxKhr)) {
      throw new UnprocessableEntityException(
        'policy.nssfRiskHealthMinKhr cannot exceed policy.nssfRiskHealthMaxKhr',
      );
    }
    if (policy.nssfPensionMinKhr.gt(policy.nssfPensionMaxKhr)) {
      throw new UnprocessableEntityException(
        'policy.nssfPensionMinKhr cannot exceed policy.nssfPensionMaxKhr',
      );
    }
    assertUnitRateDecimal(policy.nssfRiskEmployerRate, 'policy.nssfRiskEmployerRate');
    assertUnitRateDecimal(policy.nssfHealthEmployerRate, 'policy.nssfHealthEmployerRate');
    assertUnitRateDecimal(policy.nssfPensionEmployeeRate, 'policy.nssfPensionEmployeeRate');
    assertUnitRateDecimal(policy.nssfPensionEmployerRate, 'policy.nssfPensionEmployerRate');

    const healthCapKhr = assertNonNegativeDecimal(
      policy.nssfHealthEmployerCapKhr ?? NSSF_HEALTH_EMPLOYER_CAP_KHR,
      'policy.nssfHealthEmployerCapKhr',
    );

    const riskHealthBaseKhr = clampDecimal(
      grossWageKhr,
      policy.nssfRiskHealthMinKhr,
      policy.nssfRiskHealthMaxKhr,
    );
    const pensionBaseKhr = clampDecimal(
      grossWageKhr,
      policy.nssfPensionMinKhr,
      policy.nssfPensionMaxKhr,
    );

    const riskEmployerKhr = riskHealthBaseKhr
      .mul(policy.nssfRiskEmployerRate)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
    const rawHealthEmployer = riskHealthBaseKhr
      .mul(policy.nssfHealthEmployerRate)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
    const healthEmployerKhr = Decimal.min(rawHealthEmployer, healthCapKhr);
    const healthEmployeeKhr = riskHealthBaseKhr
      .mul(NSSF_HEALTH_EMPLOYEE_RATE)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

    const pensionEmployeeKhr = pensionBaseKhr
      .mul(policy.nssfPensionEmployeeRate)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
    const pensionEmployerKhr = pensionBaseKhr
      .mul(policy.nssfPensionEmployerRate)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

    return {
      riskHealthBaseKhr,
      pensionBaseKhr,
      riskEmployerKhr,
      healthEmployerKhr,
      healthEmployeeKhr,
      pensionEmployeeKhr,
      pensionEmployerKhr,
      totalEmployeeKhr: healthEmployeeKhr.plus(pensionEmployeeKhr),
      totalEmployerKhr: riskEmployerKhr.plus(healthEmployerKhr).plus(pensionEmployerKhr),
    };
  }

  calculateGdtTosAndFbt(
    taxableGrossKhr: Decimal,
    nssfEmployeeKhr: Decimal,
    dependentsCount: number,
    residencyStatus: 'RESIDENT' | 'NON_RESIDENT',
    fringeBenefitAmountKhr: Decimal,
    enableSalaryTax: boolean,
    policy: EffectiveStatutoryPolicy,
  ): GdtTosResult {
    assertNonNegativeDecimal(taxableGrossKhr, 'taxableGrossKhr');
    assertNonNegativeDecimal(nssfEmployeeKhr, 'nssfEmployeeKhr');
    assertNonNegativeInt(dependentsCount, 'dependentsCount');
    assertResidencyStatus(residencyStatus, 'residencyStatus');
    assertNonNegativeDecimal(fringeBenefitAmountKhr, 'fringeBenefitAmountKhr');
    assertUnitRateDecimal(policy.gdtFbtRate, 'policy.gdtFbtRate');
    assertUnitRateDecimal(policy.gdtNonResidentRate, 'policy.gdtNonResidentRate');
    assertNonNegativeDecimal(policy.gdtDependentReliefKhr, 'policy.gdtDependentReliefKhr');

    const fbtEmployerTaxKhr = fringeBenefitAmountKhr
      .mul(policy.gdtFbtRate)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

    if (!enableSalaryTax) {
      return {
        taxableIncomeKhr: new Decimal('0'),
        dependentReliefKhr: new Decimal('0'),
        taxOnSalaryKhr: new Decimal('0'),
        fbtEmployerTaxKhr,
        appliedBracketRate: new Decimal('0'),
      };
    }

    if (residencyStatus === 'NON_RESIDENT') {
      const tax = taxableGrossKhr
        .mul(policy.gdtNonResidentRate)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
      return {
        taxableIncomeKhr: taxableGrossKhr,
        dependentReliefKhr: new Decimal('0'),
        taxOnSalaryKhr: tax,
        fbtEmployerTaxKhr,
        appliedBracketRate: policy.gdtNonResidentRate,
      };
    }

    const dependentReliefKhr = policy.gdtDependentReliefKhr.mul(new Decimal(dependentsCount));
    const taxableIncomeKhr = Decimal.max(
      new Decimal('0'),
      policy.deductNssfFromTaxableSalary
        ? taxableGrossKhr.minus(nssfEmployeeKhr).minus(dependentReliefKhr)
        : taxableGrossKhr.minus(dependentReliefKhr),
    );

    // Contiguous bracket matching: eliminates fractional KHR gaps (e.g. 1,500,000.50)
    // while keeping 100% identical behavior on every integer KHR value.
    const brackets = policy.gdtTosBrackets ?? GDT_TOS_BRACKETS_KHR;
    if (!Array.isArray(brackets) || brackets.length === 0) {
      throw new UnprocessableEntityException('GDT ToS bracket schedule cannot be empty');
    }
    for (let idx = 0; idx < brackets.length; idx += 1) {
      const b = brackets[idx];
      if (!b || typeof b !== 'object') {
        throw new UnprocessableEntityException(`GDT ToS bracket[${idx}] is invalid`);
      }
      assertNonNegativeDecimal(b.minInclusiveKhr, `gdtTosBrackets[${idx}].minInclusiveKhr`);
      if (b.maxInclusiveKhr !== null) {
        assertNonNegativeDecimal(b.maxInclusiveKhr, `gdtTosBrackets[${idx}].maxInclusiveKhr`);
        if (b.maxInclusiveKhr.lt(b.minInclusiveKhr)) {
          throw new UnprocessableEntityException(
            `gdtTosBrackets[${idx}].maxInclusiveKhr cannot be less than minInclusiveKhr`,
          );
        }
      } else if (idx < brackets.length - 1) {
        throw new UnprocessableEntityException(
          `gdtTosBrackets[${idx}] cannot be unbounded before the final bracket`,
        );
      }
      assertUnitRateDecimal(b.rate, `gdtTosBrackets[${idx}].rate`);
      assertNonNegativeDecimal(b.deductionKhr, `gdtTosBrackets[${idx}].deductionKhr`);
      if (idx > 0) {
        const prevMax = brackets[idx - 1].maxInclusiveKhr;
        if (prevMax !== null && b.minInclusiveKhr.lt(prevMax)) {
          throw new UnprocessableEntityException(
            `gdtTosBrackets[${idx}] overlaps previous bracket upper bound`,
          );
        }
      }
    }
    let matchedBracket = null as (typeof brackets)[number] | null;
    for (let idx = 0; idx < brackets.length; idx += 1) {
      const bracket = brackets[idx];
      const prevMax = idx > 0 ? brackets[idx - 1].maxInclusiveKhr : null;
      const meetsLower =
        idx === 0
          ? taxableIncomeKhr.gte(bracket.minInclusiveKhr)
          : prevMax !== null
            ? taxableIncomeKhr.gt(prevMax)
            : taxableIncomeKhr.gte(bracket.minInclusiveKhr);
      const meetsUpper =
        bracket.maxInclusiveKhr === null || taxableIncomeKhr.lte(bracket.maxInclusiveKhr);
      if (meetsLower && meetsUpper) {
        matchedBracket = bracket;
        break;
      }
    }
    if (!matchedBracket) {
      throw new UnprocessableEntityException(
        `Taxable income ${taxableIncomeKhr.toFixed(2)} KHR did not match any configured GDT ToS bracket`,
      );
    }

    const taxOnSalaryKhr = Decimal.max(
      new Decimal('0'),
      taxableIncomeKhr
        .mul(matchedBracket.rate)
        .minus(matchedBracket.deductionKhr)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN),
    );

    return {
      taxableIncomeKhr,
      dependentReliefKhr,
      taxOnSalaryKhr,
      fbtEmployerTaxKhr,
      appliedBracketRate: matchedBracket.rate,
    };
  }

  calculatePrakas443Seniority(
    contractType: 'UDC' | 'FDC',
    enableSeniority: boolean,
    isPayoutMonth: boolean,
    workedDaysInSemester: number,
    opening6mWageHistoryKhr: Decimal[],
    policy: EffectiveStatutoryPolicy,
    tenureMonths?: number,
  ): Prakas443Result {
    assertContractType(contractType, 'contractType');
    assertNonNegativeInt(workedDaysInSemester, 'workedDaysInSemester');
    if (tenureMonths !== undefined) {
      assertNonNegativeInt(tenureMonths, 'tenureMonths');
    }
    assertPositiveDecimal(policy.prakas443Divisor, 'policy.prakas443Divisor');
    assertPositiveInt(policy.prakas443SemesterDaysBase, 'policy.prakas443SemesterDaysBase');
    assertNonNegativeInt(policy.prakas443MidSemesterMinDays, 'policy.prakas443MidSemesterMinDays');
    assertNonNegativeInt(policy.prakas443MinTenureMonths, 'policy.prakas443MinTenureMonths');
    assertNonNegativeDecimal(policy.prakas443FullSemesterDays, 'policy.prakas443FullSemesterDays');
    assertNonNegativeDecimal(policy.prakas443MidSemesterDays, 'policy.prakas443MidSemesterDays');
    assertNonNegativeDecimal(policy.prakas443AnnualExemptionCapKhr, 'policy.prakas443AnnualExemptionCapKhr');
    if (!Array.isArray(opening6mWageHistoryKhr)) {
      throw new UnprocessableEntityException('opening6mWageHistoryKhr must be an array');
    }
    for (const wage of opening6mWageHistoryKhr) {
      assertNonNegativeDecimal(wage, 'opening6mWageHistoryKhr[]');
    }

    const zero = new Decimal('0');
    if (
      contractType !== 'UDC' ||
      !enableSeniority ||
      !isPayoutMonth ||
      workedDaysInSemester < policy.prakas443MidSemesterMinDays ||
      (tenureMonths !== undefined && tenureMonths < policy.prakas443MinTenureMonths)
    ) {
      return {
        averageDailyWageKhr: zero,
        entitledDays: zero,
        grossIndemnityKhr: zero,
        taxExemptKhr: zero,
        taxablePortionKhr: zero,
      };
    }

    const total6mWages = opening6mWageHistoryKhr.reduce((acc, w) => acc.plus(w), zero);
    const averageDailyWageKhr = total6mWages.div(policy.prakas443Divisor);
    const entitledDays =
      workedDaysInSemester >= policy.prakas443SemesterDaysBase
        ? policy.prakas443FullSemesterDays
        : policy.prakas443MidSemesterDays;

    const grossIndemnityKhr = averageDailyWageKhr
      .mul(entitledDays)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

    // Circular 003 MEF exemption cap (4,000,000 KHR/year -> 2,000,000 KHR/semester).
    const semesterCapKhr = policy.prakas443AnnualExemptionCapKhr.div(2);
    const taxExemptKhr = policy.prakas443TaxExemptAll
      ? grossIndemnityKhr
      : Decimal.min(grossIndemnityKhr, semesterCapKhr);
    const taxablePortionKhr = Decimal.max(zero, grossIndemnityKhr.minus(taxExemptKhr));

    return {
      averageDailyWageKhr: averageDailyWageKhr.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN),
      entitledDays,
      grossIndemnityKhr,
      taxExemptKhr,
      taxablePortionKhr,
    };
  }

  /**
   * Prakas 443 Art. 4 UDC final termination seniority indemnity (`PAY-18`):
   * - Unfinished semester with >= 1 month (>= 26 worked days) and < 156 days -> 7 days indemnity
   * - Full completed semester (>= 156 worked days) -> 7.5 days indemnity
   * - Plus optional accelerated pre-2019 back-pay days on non-fault exit.
   */
  calculatePrakas443UdcTerminationSeniority(
    enableSeniority: boolean,
    workedDaysInSemester: number,
    opening6mWageHistoryKhr: Decimal[],
    policy: EffectiveStatutoryPolicy,
    departureReason?: string | null,
    pre2019BackPayDays: Decimal = new Decimal('0'),
  ): Prakas443Result {
    assertNonNegativeInt(workedDaysInSemester, 'workedDaysInSemester');
    assertNonNegativeDecimal(pre2019BackPayDays, 'pre2019BackPayDays');
    assertPositiveDecimal(policy.prakas443Divisor, 'policy.prakas443Divisor');
    assertPositiveInt(policy.prakas443SemesterDaysBase, 'policy.prakas443SemesterDaysBase');
    assertNonNegativeInt(policy.prakas443UdcExitMinWorkedDays, 'policy.prakas443UdcExitMinWorkedDays');
    assertNonNegativeDecimal(policy.prakas443FullSemesterDays, 'policy.prakas443FullSemesterDays');
    assertNonNegativeDecimal(policy.prakas443UdcExitUnfinishedDays, 'policy.prakas443UdcExitUnfinishedDays');
    assertNonNegativeDecimal(policy.prakas443AnnualExemptionCapKhr, 'policy.prakas443AnnualExemptionCapKhr');
    if (!Array.isArray(opening6mWageHistoryKhr)) {
      throw new UnprocessableEntityException('opening6mWageHistoryKhr must be an array');
    }
    for (const wage of opening6mWageHistoryKhr) {
      assertNonNegativeDecimal(wage, 'opening6mWageHistoryKhr[]');
    }

    const zero = new Decimal('0');
    const exitMinDays = policy.prakas443UdcExitMinWorkedDays;
    if (
      !enableSeniority ||
      departureReason === 'SERIOUS_MISCONDUCT' ||
      (workedDaysInSemester < exitMinDays && pre2019BackPayDays.lte(0))
    ) {
      return {
        averageDailyWageKhr: zero,
        entitledDays: zero,
        grossIndemnityKhr: zero,
        taxExemptKhr: zero,
        taxablePortionKhr: zero,
      };
    }

    const total6mWages = opening6mWageHistoryKhr.reduce((acc, w) => acc.plus(w), zero);
    const averageDailyWageKhr = total6mWages.div(policy.prakas443Divisor);
    const currentSemesterDays =
      workedDaysInSemester >= policy.prakas443SemesterDaysBase
        ? policy.prakas443FullSemesterDays
        : workedDaysInSemester >= exitMinDays
          ? policy.prakas443UdcExitUnfinishedDays
          : zero;
    const entitledDays = currentSemesterDays.plus(Decimal.max(zero, pre2019BackPayDays));
    const grossIndemnityKhr = averageDailyWageKhr
      .mul(entitledDays)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

    const taxExemptKhr = policy.prakas443TaxExemptAll
      ? grossIndemnityKhr
      : Decimal.min(grossIndemnityKhr, policy.prakas443AnnualExemptionCapKhr);
    const taxablePortionKhr = Decimal.max(zero, grossIndemnityKhr.minus(taxExemptKhr));

    return {
      averageDailyWageKhr: averageDailyWageKhr.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN),
      entitledDays,
      grossIndemnityKhr,
      taxExemptKhr,
      taxablePortionKhr,
    };
  }

  calculateFdcSeverance(
    contractType: 'UDC' | 'FDC',
    isFinalSettlement: boolean,
    priorFdcGrossWagesTotalKhr: Decimal,
    currentFdcGrossWagesTotalKhr: Decimal,
    policy?: EffectiveStatutoryPolicy,
  ): Decimal {
    assertContractType(contractType, 'contractType');
    assertNonNegativeDecimal(priorFdcGrossWagesTotalKhr, 'priorFdcGrossWagesTotalKhr');
    assertNonNegativeDecimal(currentFdcGrossWagesTotalKhr, 'currentFdcGrossWagesTotalKhr');
    const rate = assertUnitRateDecimal(
      policy?.fdcSeveranceRate ?? FDC_SEVERANCE_RATE,
      'policy.fdcSeveranceRate',
    );
    if (contractType !== 'FDC' || !isFinalSettlement) {
      return new Decimal('0');
    }
    return priorFdcGrossWagesTotalKhr
      .plus(currentFdcGrossWagesTotalKhr)
      .mul(rate)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
  }

  /**
   * Strictly validates payroll period & service proration calendar dates (`YYYY-MM-DD`).
   * Rejects impossible calendar overflow dates (e.g. `2026-02-29`, `2026-02-31`, `2026-04-31`)
   * and reversed date ranges (`end < start`) with `422 Unprocessable Entity`.
   */
  validatePeriodAndProrationDates(
    periodStartIso: string,
    periodEndIso: string,
    serviceStartIso?: string,
    serviceEndIso?: string,
  ): PeriodProrationCalendarResult {
    let periodStart: Date;
    let periodEnd: Date;
    let serviceStart: Date;
    let serviceEnd: Date;
    try {
      periodStart = parseStrictIsoCalendarDate(periodStartIso, 'periodStartDate').utcDate;
      periodEnd = parseStrictIsoCalendarDate(periodEndIso, 'periodEndDate').utcDate;
      serviceStart =
        serviceStartIso !== undefined
          ? parseStrictIsoCalendarDate(serviceStartIso, 'serviceStartDate').utcDate
          : periodStart;
      serviceEnd =
        serviceEndIso !== undefined
          ? parseStrictIsoCalendarDate(serviceEndIso, 'serviceEndDate').utcDate
          : periodEnd;
    } catch (err) {
      throw new UnprocessableEntityException(
        err instanceof Error ? err.message : 'Invalid payroll calendar date',
      );
    }

    if (periodEnd.getTime() < periodStart.getTime()) {
      throw new UnprocessableEntityException(
        'periodEndDate cannot be earlier than periodStartDate',
      );
    }
    if (serviceEnd.getTime() < serviceStart.getTime()) {
      throw new UnprocessableEntityException(
        'serviceEndDate cannot be earlier than serviceStartDate',
      );
    }

    const effectiveStart =
      serviceStart.getTime() > periodStart.getTime() ? serviceStart : periodStart;
    const effectiveEnd =
      serviceEnd.getTime() < periodEnd.getTime() ? serviceEnd : periodEnd;

    const calendarDaysInPeriod = countUtcCalendarDaysInclusive(periodStart, periodEnd);
    const workingDaysInPeriod = countUtcMonSatWorkingDaysInclusive(periodStart, periodEnd);
    const activeCalendarDays =
      effectiveStart.getTime() <= effectiveEnd.getTime()
        ? countUtcCalendarDaysInclusive(effectiveStart, effectiveEnd)
        : 0;
    const activeWorkingDays =
      effectiveStart.getTime() <= effectiveEnd.getTime()
        ? countUtcMonSatWorkingDaysInclusive(effectiveStart, effectiveEnd)
        : 0;

    return {
      periodStart,
      periodEnd,
      effectiveStart,
      effectiveEnd,
      calendarDaysInPeriod,
      activeCalendarDays,
      workingDaysInPeriod,
      activeWorkingDays,
    };
  }

  /**
   * Computes exact `decimal.js` (`ROUND_HALF_EVEN`) pro-rata salary with strict
   * division-by-zero (`divisorDays <= 0`) and negative/NaN/Infinity guards.
   */
  calculateProratedSalary(
    monthlySalaryKhr: Decimal,
    activeDays: number | Decimal,
    divisorDays: number | Decimal,
  ): ProratedSalaryResult {
    assertNonNegativeDecimal(monthlySalaryKhr, 'monthlySalaryKhr');
    const activeDec =
      activeDays instanceof Decimal
        ? assertNonNegativeDecimal(activeDays, 'activeDays')
        : assertNonNegativeDecimal(
            typeof activeDays === 'number' && Number.isFinite(activeDays)
              ? new Decimal(activeDays)
              : new Decimal('NaN'),
            'activeDays',
          );
    const divisorDec =
      divisorDays instanceof Decimal
        ? assertPositiveDecimal(divisorDays, 'divisorDays')
        : assertPositiveDecimal(
            typeof divisorDays === 'number' && Number.isFinite(divisorDays)
              ? new Decimal(divisorDays)
              : new Decimal('NaN'),
            'divisorDays',
          );

    const prorationFactor = Decimal.min(ONE, activeDec.div(divisorDec));
    const proratedSalaryKhr = monthlySalaryKhr
      .mul(prorationFactor)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

    return {
      prorationFactor,
      proratedSalaryKhr,
    };
  }

  computeEmployeePayroll(
    input: EmployeePayrollInput,
    policy: EffectiveStatutoryPolicy,
  ): EmployeePayrollCalculation {
    assertContractType(input.contractType, 'contractType');
    assertResidencyStatus(input.residencyStatus, 'residencyStatus');
    assertNonNegativeDecimal(input.baseSalaryKhr, 'baseSalaryKhr');
    assertNonNegativeDecimal(input.allowancesKhr, 'allowancesKhr');
    // `overtimePayKhr` may carry signed net adjustments (OT minus unpaid/sick leave deductions)
    assertFiniteDecimal(input.overtimePayKhr, 'overtimePayKhr');
    assertNonNegativeDecimal(input.bonusKhr, 'bonusKhr');
    assertNonNegativeDecimal(input.fringeBenefitAmountKhr, 'fringeBenefitAmountKhr');
    assertNonNegativeDecimal(input.loanDeductionKhr, 'loanDeductionKhr');
    assertNonNegativeDecimal(input.advanceDeductionKhr, 'advanceDeductionKhr');
    assertNonNegativeDecimal(input.priorFdcGrossWagesTotalKhr, 'priorFdcGrossWagesTotalKhr');
    assertNonNegativeDecimal(input.currentFdcGrossWagesTotalKhr, 'currentFdcGrossWagesTotalKhr');
    assertNonNegativeInt(input.dependentsCount, 'dependentsCount');
    assertNonNegativeInt(input.workedDaysInSemester, 'workedDaysInSemester');
    if (input.tenureMonths !== undefined) {
      assertNonNegativeInt(input.tenureMonths, 'tenureMonths');
    }

    const grossSalaryKhr = input.baseSalaryKhr
      .plus(input.allowancesKhr)
      .plus(input.overtimePayKhr)
      .plus(input.bonusKhr);
    assertNonNegativeDecimal(grossSalaryKhr, 'grossSalaryKhr');

    const nssf = this.calculateNssf(grossSalaryKhr, policy);
    const prakas443 = this.calculatePrakas443Seniority(
      input.contractType,
      input.enableSeniority,
      input.isSeniorityPayoutMonth,
      input.workedDaysInSemester,
      input.opening6mWageHistoryKhr,
      policy,
      input.tenureMonths,
    );
    const fdcSeveranceKhr = this.calculateFdcSeverance(
      input.contractType,
      input.isFdcFinalSettlement,
      input.priorFdcGrossWagesTotalKhr,
      input.currentFdcGrossWagesTotalKhr,
      policy,
    );

    const taxableGrossKhr = grossSalaryKhr.plus(prakas443.taxablePortionKhr);
    const gdtTos = this.calculateGdtTosAndFbt(
      taxableGrossKhr,
      nssf.totalEmployeeKhr,
      input.dependentsCount,
      input.residencyStatus,
      input.fringeBenefitAmountKhr,
      input.enableSalaryTax,
      policy,
    );

    const netPayExactKhr = Decimal.max(
      new Decimal('0'),
      grossSalaryKhr
        .plus(prakas443.grossIndemnityKhr)
        .plus(fdcSeveranceKhr)
        .minus(nssf.totalEmployeeKhr)
        .minus(gdtTos.taxOnSalaryKhr)
        .minus(input.loanDeductionKhr)
        .minus(input.advanceDeductionKhr),
    );
    const shouldRoundTo100 =
      input.roundNetTo100Khr !== undefined ? input.roundNetTo100Khr : policy.roundNetTo100Khr;
    let netPayRoundedKhr: Decimal;
    if (shouldRoundTo100 === false) {
      netPayRoundedKhr = netPayExactKhr.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
    } else {
      assertPositiveDecimal(policy.netRoundingQuantumKhr, 'policy.netRoundingQuantumKhr');
      netPayRoundedKhr = roundToNearest100Khr(netPayExactKhr, policy.netRoundingQuantumKhr);
    }

    return {
      grossSalaryKhr,
      nssf,
      gdtTos,
      prakas443,
      fdcSeveranceKhr,
      netPayExactKhr,
      netPayRoundedKhr,
      explain: {
        snapshotVersion: policy.versionTag,
        isStatutoryOverride: policy.isStatutoryOverride,
        contractType: input.contractType,
        grossSalaryKhr: grossSalaryKhr.toFixed(0),
        nssfRiskHealthBaseKhr: nssf.riskHealthBaseKhr.toFixed(0),
        nssfPensionBaseKhr: nssf.pensionBaseKhr.toFixed(0),
        nssfEmployeeKhr: nssf.totalEmployeeKhr.toFixed(0),
        gdtBracketRate: gdtTos.appliedBracketRate.toFixed(2),
        gdtDependentReliefKhr: gdtTos.dependentReliefKhr.toFixed(0),
        gdtTosTaxKhr: gdtTos.taxOnSalaryKhr.toFixed(0),
        fbtEmployerTaxKhr: gdtTos.fbtEmployerTaxKhr.toFixed(0),
        prakas443EntitledDays: prakas443.entitledDays.toFixed(2),
        prakas443GrossKhr: prakas443.grossIndemnityKhr.toFixed(0),
        prakas443TaxExemptKhr: prakas443.taxExemptKhr.toFixed(0),
        fdcSeveranceKhr: fdcSeveranceKhr.toFixed(0),
        netPayExactKhr: netPayExactKhr.toFixed(0),
        netPayRoundedKhr: netPayRoundedKhr.toFixed(0),
      },
    };
  }
}
