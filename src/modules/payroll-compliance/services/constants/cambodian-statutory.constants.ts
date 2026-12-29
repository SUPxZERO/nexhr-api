import Decimal from 'decimal.js';

/**
 * Cambodian Statutory Payroll Constants (Advisor-verified defaults — Sek Socheat).
 *
 * STRICT INVARIANT: All monetary thresholds, caps, rates, and brackets use
 * arbitrary-precision `decimal.js` instances — NEVER IEEE-754 floating-point math.
 */

// Configure decimal.js with Banker's rounding (ROUND_HALF_EVEN) for statutory precision.
Decimal.set({
  precision: 28,
  rounding: Decimal.ROUND_HALF_EVEN,
});

/** NSSF Occupational Risk & Health Care contributory wage clamp (KHR). */
export const NSSF_RISK_HEALTH_MIN_KHR = new Decimal('200000');
export const NSSF_RISK_HEALTH_MAX_KHR = new Decimal('1200000');

/** NSSF Occupational Risk rate (Employer only: 0.8%). */
export const NSSF_RISK_EMPLOYER_RATE = new Decimal('0.008');

/** NSSF Health Care rate (Employer: 2.6%, Employee: 0%; cap 31,200 KHR/mo). */
export const NSSF_HEALTH_EMPLOYER_RATE = new Decimal('0.026');
export const NSSF_HEALTH_EMPLOYEE_RATE = new Decimal('0');
export const NSSF_HEALTH_EMPLOYER_CAP_KHR = new Decimal('31200');

/** NSSF Pension contributory wage clamp (KHR) — mandatory baseline [400,000, 1,200,000]. */
export const NSSF_PENSION_MIN_KHR = new Decimal('400000');
export const NSSF_PENSION_MAX_KHR = new Decimal('1200000');

/** NSSF Pension contribution rates (2.0% employee + 2.0% employer). */
export const NSSF_PENSION_EMPLOYEE_RATE = new Decimal('0.02');
export const NSSF_PENSION_EMPLOYER_RATE = new Decimal('0.02');

/** Default production statutory ruleset version (Sub-Decree 32 / MLVT / GDT). */
export const STATUTORY_DEFAULT_VERSION = 'KH-MLVT-GDT-2026.1';

/** Prakas 443 Seniority Indemnity parameters (UDC contracts). */
export const PRAKAS_443_WORKING_DAYS_DIVISOR = new Decimal('156');
export const PRAKAS_443_SEMESTER_DAYS_BASE = 156;
export const PRAKAS_443_MID_SEMESTER_MIN_DAYS = 78;
export const PRAKAS_443_MIN_TENURE_MONTHS = 6;
export const PRAKAS_443_SEMESTER_DAYS = new Decimal('7.5');
export const PRAKAS_443_MID_SEMESTER_DAYS = new Decimal('3.75');
export const PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR = new Decimal('4000000');
export const PRAKAS_443_SEMESTER_EXEMPTION_CAP_KHR = new Decimal('2000000');
export const PRAKAS_443_UDC_EXIT_MIN_WORKED_DAYS = 26;
export const PRAKAS_443_UDC_EXIT_UNFINISHED_DAYS = new Decimal('7');

/** Cambodia Labor Law Art. 73 FDC Severance rate (5% of cumulative gross wages). */
export const FDC_SEVERANCE_RATE = new Decimal('0.05');

/** 2024 GDT Tax on Salary (ToS) progressive bracket definition (KHR). */
export interface GdtTosBracket {
  readonly minInclusiveKhr: Decimal;
  readonly maxInclusiveKhr: Decimal | null;
  readonly rate: Decimal;
  readonly deductionKhr: Decimal;
}

export const GDT_TOS_BRACKETS_KHR: readonly GdtTosBracket[] = [
  {
    minInclusiveKhr: new Decimal('0'),
    maxInclusiveKhr: new Decimal('1500000'),
    rate: new Decimal('0'),
    deductionKhr: new Decimal('0'),
  },
  {
    minInclusiveKhr: new Decimal('1500001'),
    maxInclusiveKhr: new Decimal('2000000'),
    rate: new Decimal('0.05'),
    deductionKhr: new Decimal('75000'),
  },
  {
    minInclusiveKhr: new Decimal('2000001'),
    maxInclusiveKhr: new Decimal('8500000'),
    rate: new Decimal('0.10'),
    deductionKhr: new Decimal('175000'),
  },
  {
    minInclusiveKhr: new Decimal('8500001'),
    maxInclusiveKhr: new Decimal('12500000'),
    rate: new Decimal('0.15'),
    deductionKhr: new Decimal('600000'),
  },
  {
    minInclusiveKhr: new Decimal('12500001'),
    maxInclusiveKhr: null,
    rate: new Decimal('0.20'),
    deductionKhr: new Decimal('1225000'),
  },
] as const;

/** GDT monthly family relief per dependent spouse or child (150,000 KHR). */
export const GDT_DEPENDENT_RELIEF_KHR = new Decimal('150000');

/** Flat 20% rate for Non-Resident Tax on Salary and Employer Fringe Benefit Tax (FBT). */
export const GDT_NON_RESIDENT_TOS_RATE = new Decimal('0.20');
export const GDT_FBT_EMPLOYER_RATE = new Decimal('0.20');

/** Net pay cash rounding quantum (100 KHR). */
export const NET_PAY_ROUNDING_KHR = new Decimal('100');

/** Default monthly working days divisor (PayGroup default FIXED_26). */
export const DEFAULT_PAY_GROUP_DIVISOR = new Decimal('26');

/** Default variance threshold for microdiff anomaly flagging (15%). */
export const PAYROLL_VARIANCE_FLAG_RATIO = new Decimal('0.15');

/** Statutory night work window per Cambodia Labor Law Art. 144 & Prakas 80 (strictly 22:00-05:00). */
export const STATUTORY_NIGHT_START_HOUR = 22;
export const STATUTORY_NIGHT_END_HOUR = 5;
export const STATUTORY_NIGHT_WINDOW_LABEL = '22:00-05:00';

const STRICT_ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_PERIOD_MONTH_RE = /^(\d{4})-(\d{2})$/;
const MIN_CALENDAR_YEAR = 1900;
const MAX_CALENDAR_YEAR = 2999;

export interface ParsedCalendarDate {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly utcDate: Date;
  readonly isoDate: string;
}

export interface ParsedPeriodMonth {
  readonly year: number;
  readonly month: number;
  readonly periodMonth: string;
  readonly periodStart: Date;
  readonly periodEnd: Date;
  readonly calendarDays: number;
}

/**
 * Strictly validates and parses an ISO calendar date (`YYYY-MM-DD`).
 * Rejects JavaScript Date overflow tricks such as `2026-02-29`, `2026-02-31`, or `2026-04-31`.
 */
export function parseStrictIsoCalendarDate(
  raw: string,
  label = 'date',
): ParsedCalendarDate {
  if (typeof raw !== 'string') {
    throw new RangeError(`${label} must be a YYYY-MM-DD calendar date string`);
  }
  const trimmed = raw.trim();
  const match = STRICT_ISO_DATE_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`${label} ("${trimmed}") must be in strict YYYY-MM-DD format`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);

  if (
    year < MIN_CALENDAR_YEAR ||
    year > MAX_CALENDAR_YEAR ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    throw new RangeError(`${label} ("${trimmed}") is outside valid calendar bounds`);
  }

  const utcDate = new Date(Date.UTC(year, month - 1, day));
  if (
    Number.isNaN(utcDate.getTime()) ||
    utcDate.getUTCFullYear() !== year ||
    utcDate.getUTCMonth() !== month - 1 ||
    utcDate.getUTCDate() !== day
  ) {
    throw new RangeError(`${label} ("${trimmed}") is not a valid calendar date`);
  }

  return {
    year,
    month,
    day,
    utcDate,
    isoDate: trimmed,
  };
}

/**
 * Strictly validates and parses a payroll period month (`YYYY-MM`) and returns
 * exact UTC month start/end dates and calendar day count.
 */
export function parseStrictPeriodMonth(
  raw: string,
  label = 'periodMonth',
): ParsedPeriodMonth {
  if (typeof raw !== 'string') {
    throw new RangeError(`${label} must be a YYYY-MM string`);
  }
  const trimmed = raw.trim();
  const match = STRICT_PERIOD_MONTH_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(`${label} ("${trimmed}") must be in strict YYYY-MM format`);
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  if (year < MIN_CALENDAR_YEAR || year > MAX_CALENDAR_YEAR || month < 1 || month > 12) {
    throw new RangeError(`${label} ("${trimmed}") is outside valid period bounds`);
  }
  const periodStart = new Date(Date.UTC(year, month - 1, 1));
  const periodEnd = new Date(Date.UTC(year, month, 0));
  return {
    year,
    month,
    periodMonth: trimmed,
    periodStart,
    periodEnd,
    calendarDays: periodEnd.getUTCDate(),
  };
}

/** Helper to clamp a finite Decimal within [min, max]. */
export function clampDecimal(value: Decimal, min: Decimal, max: Decimal): Decimal {
  if (
    !(value instanceof Decimal) ||
    !(min instanceof Decimal) ||
    !(max instanceof Decimal) ||
    !value.isFinite() ||
    !min.isFinite() ||
    !max.isFinite()
  ) {
    throw new RangeError('clampDecimal requires finite Decimal arguments');
  }
  if (min.gt(max)) {
    throw new RangeError(`clampDecimal invalid range: min (${min.toString()}) > max (${max.toString()})`);
  }
  if (value.lt(min)) {
    return min;
  }
  if (value.gt(max)) {
    return max;
  }
  return value;
}

/** Helper to round KHR net pay to nearest rounding quantum (default 100 KHR) using Banker's rounding (ROUND_HALF_EVEN). */
export function roundToNearest100Khr(
  amountKhr: Decimal,
  quantum: Decimal = NET_PAY_ROUNDING_KHR,
): Decimal {
  if (!(amountKhr instanceof Decimal) || !amountKhr.isFinite()) {
    throw new RangeError('roundToNearest100Khr requires a finite amount');
  }
  if (!(quantum instanceof Decimal) || !quantum.isFinite() || quantum.lte(0)) {
    throw new RangeError('roundToNearest100Khr requires a finite strictly positive quantum');
  }
  return amountKhr
    .div(quantum)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
    .mul(quantum);
}
