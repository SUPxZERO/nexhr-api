import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  DEFAULT_PAY_GROUP_DIVISOR,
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
  PAYROLL_VARIANCE_FLAG_RATIO,
  PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
  PRAKAS_443_MID_SEMESTER_DAYS,
  PRAKAS_443_MID_SEMESTER_MIN_DAYS,
  PRAKAS_443_MIN_TENURE_MONTHS,
  PRAKAS_443_SEMESTER_DAYS,
  PRAKAS_443_SEMESTER_DAYS_BASE,
  PRAKAS_443_UDC_EXIT_MIN_WORKED_DAYS,
  PRAKAS_443_UDC_EXIT_UNFINISHED_DAYS,
  PRAKAS_443_WORKING_DAYS_DIVISOR,
  STATUTORY_DEFAULT_VERSION,
  type GdtTosBracket,
} from '../constants/cambodian-statutory.constants';

export interface EffectiveStatutoryPolicy {
  snapshotId: string | null;
  versionTag: string;
  isStatutoryOverride: boolean;
  overrideReason: string | null;
  nssfRiskHealthMinKhr: Decimal;
  nssfRiskHealthMaxKhr: Decimal;
  nssfRiskEmployerRate: Decimal;
  nssfHealthEmployerRate: Decimal;
  nssfHealthEmployerCapKhr: Decimal;
  nssfPensionMinKhr: Decimal;
  nssfPensionMaxKhr: Decimal;
  nssfPensionEmployeeRate: Decimal;
  nssfPensionEmployerRate: Decimal;
  gdtDependentReliefKhr: Decimal;
  gdtNonResidentRate: Decimal;
  gdtFbtRate: Decimal;
  gdtTosBrackets: readonly GdtTosBracket[];
  deductNssfFromTaxableSalary: boolean;
  prakas443Divisor: Decimal;
  prakas443SemesterDaysBase: number;
  prakas443MidSemesterMinDays: number;
  prakas443FullSemesterDays: Decimal;
  prakas443MidSemesterDays: Decimal;
  prakas443MinTenureMonths: number;
  prakas443AnnualExemptionCapKhr: Decimal;
  prakas443UdcExitMinWorkedDays: number;
  prakas443UdcExitUnfinishedDays: Decimal;
  prakas443TaxExemptAll: boolean;
  fdcSeveranceRate: Decimal;
  payGroupDivisor: Decimal;
  roundNetTo100Khr: boolean;
  netRoundingQuantumKhr: Decimal;
  varianceThreshold: Decimal;
}

export interface FormulaNode {
  op: 'CONST' | 'VAR' | 'ADD' | 'SUB' | 'MUL' | 'DIV' | 'MIN' | 'MAX';
  value?: string;
  name?: string;
  args?: FormulaNode[];
}

export interface FormulaValidationResult {
  valid: boolean;
  depth: number;
  nodeCount: number;
  variables: string[];
  error?: string;
}

export interface ComponentDagNode {
  code: string;
  dependsOnCodes: string[];
  priorityOrder?: number;
}

export interface ComponentDagSortResult<T extends ComponentDagNode> {
  valid: boolean;
  sorted: T[];
  cycleCodes: string[];
  error?: string;
}

const MAX_AST_DEPTH = 8;
const MAX_AST_NODES = 64;
const AST_EVAL_BUDGET_MS = 50;
const MAX_CONST_LENGTH = 64;
const MAX_VAR_NAME_LENGTH = 64;
const DECIMAL_LITERAL_RE = /^-?\d+(\.\d+)?([eE][+-]?\d+)?$/;
const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ALLOWED_OPS = new Set(['CONST', 'VAR', 'ADD', 'SUB', 'MUL', 'DIV', 'MIN', 'MAX']);
const FORBIDDEN_VAR_NAMES = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
]);

function getNestedValue(obj: Record<string, unknown> | undefined, path: string[]): unknown {
  let cursor: unknown = obj;
  for (const key of path) {
    if (
      FORBIDDEN_VAR_NAMES.has(key) ||
      cursor === null ||
      typeof cursor !== 'object' ||
      Array.isArray(cursor) ||
      !Object.prototype.hasOwnProperty.call(cursor, key)
    ) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
}

function bracketsEqualDefault(brackets: readonly GdtTosBracket[]): boolean {
  if (brackets.length !== GDT_TOS_BRACKETS_KHR.length) {
    return false;
  }
  for (let i = 0; i < brackets.length; i += 1) {
    const a = brackets[i];
    const b = GDT_TOS_BRACKETS_KHR[i];
    if (!a.minInclusiveKhr.eq(b.minInclusiveKhr)) return false;
    if (a.maxInclusiveKhr === null || b.maxInclusiveKhr === null) {
      if (a.maxInclusiveKhr !== b.maxInclusiveKhr) return false;
    } else if (!a.maxInclusiveKhr.eq(b.maxInclusiveKhr)) {
      return false;
    }
    if (!a.rate.eq(b.rate) || !a.deductionKhr.eq(b.deductionKhr)) return false;
  }
  return true;
}

/**
 * 2-Tier Statutory Inheritance + Safe Pure `decimal.js` AST Formula Evaluator
 * + Kahn's Algorithm Component Dependency DAG Validator.
 * Zero `eval()` / `new Function()`; bounded depth (<=8), node count (<=64), and 50ms budget.
 */
@Injectable()
export class StatutoryInheritanceFormulaService {
  resolveEffectivePolicy(
    snapshotId: string | null,
    versionTag: string | null,
    isStatutoryOverride: boolean,
    overridePayload?: Record<string, unknown>,
    overrideReason?: string | null,
  ): EffectiveStatutoryPolicy {
    // Support both `{ statutory_parameters: { ... } }` envelopes and flat/nested payloads
    const nestedParams = getNestedValue(overridePayload, ['statutory_parameters']);
    const root: Record<string, unknown> | undefined =
      nestedParams && typeof nestedParams === 'object' && !Array.isArray(nestedParams)
        ? (nestedParams as Record<string, unknown>)
        : overridePayload;

    const readDecimal = (
      paths: string[][],
      fallback: Decimal,
      opts?: { min?: Decimal; max?: Decimal; positiveOnly?: boolean },
    ): Decimal => {
      for (const path of paths) {
        const raw = getNestedValue(root, path) ?? getNestedValue(overridePayload, path);
        if (raw === undefined || raw === null) {
          continue;
        }
        if (typeof raw !== 'string' && typeof raw !== 'number') {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" must be a finite numeric value`,
          );
        }
        if (typeof raw === 'number' && !Number.isFinite(raw)) {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" must be finite`,
          );
        }
        let parsed: Decimal;
        try {
          parsed = new Decimal(raw);
        } catch {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" is not a valid decimal`,
          );
        }
        if (!parsed.isFinite()) {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" must be finite`,
          );
        }
        if (opts?.positiveOnly && parsed.lte(0)) {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" must be greater than zero`,
          );
        }
        if (opts?.min !== undefined && parsed.lt(opts.min)) {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" cannot be less than ${opts.min.toString()}`,
          );
        }
        if (opts?.max !== undefined && parsed.gt(opts.max)) {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" cannot exceed ${opts.max.toString()}`,
          );
        }
        return parsed;
      }
      return fallback;
    };

    const readInt = (paths: string[][], fallback: number, minVal = 0): number => {
      for (const path of paths) {
        const raw = getNestedValue(root, path) ?? getNestedValue(overridePayload, path);
        if (raw === undefined || raw === null) {
          continue;
        }
        let parsed: number;
        if (typeof raw === 'number') {
          if (!Number.isFinite(raw) || !Number.isInteger(raw)) {
            throw new UnprocessableEntityException(
              `Statutory parameter "${path.join('.')}" must be a finite integer`,
            );
          }
          parsed = raw;
        } else if (typeof raw === 'string' && raw.trim() !== '') {
          if (!/^-?\d+$/.test(raw.trim())) {
            throw new UnprocessableEntityException(
              `Statutory parameter "${path.join('.')}" must be a valid integer`,
            );
          }
          parsed = Number.parseInt(raw.trim(), 10);
        } else {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" must be an integer`,
          );
        }
        if (parsed < minVal) {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" cannot be less than ${minVal}`,
          );
        }
        return parsed;
      }
      return fallback;
    };

    const readBool = (paths: string[][], fallback: boolean): boolean => {
      for (const path of paths) {
        const raw = getNestedValue(root, path) ?? getNestedValue(overridePayload, path);
        if (typeof raw === 'boolean') {
          return raw;
        }
      }
      return fallback;
    };

    const readBrackets = (): readonly GdtTosBracket[] => {
      const candidatePaths = [
        ['gdt_tos', 'brackets_khr'],
        ['gdt_tos_2024', 'brackets_khr'],
        ['gdtTosBrackets'],
      ];
      for (const path of candidatePaths) {
        const raw = getNestedValue(root, path) ?? getNestedValue(overridePayload, path);
        if (raw === undefined || raw === null) {
          continue;
        }
        if (!Array.isArray(raw) || raw.length === 0) {
          throw new UnprocessableEntityException(
            `Statutory parameter "${path.join('.')}" must be a non-empty array`,
          );
        }
        const parsed: GdtTosBracket[] = [];
        for (let i = 0; i < raw.length; i += 1) {
          const item = raw[i];
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            throw new UnprocessableEntityException(
              `GDT ToS bracket at index ${i} must be an object`,
            );
          }
          const rec = item as Record<string, unknown>;
          const minRaw = rec.minInclusiveKhr ?? rec.min_inclusive;
          const maxRaw =
            rec.maxInclusiveKhr !== undefined ? rec.maxInclusiveKhr : rec.max_inclusive;
          const rateRaw = rec.rate;
          const dedRaw = rec.deductionKhr ?? rec.deduction_khr ?? '0';
          let minDec: Decimal;
          let maxDec: Decimal | null;
          let rateDec: Decimal;
          let dedDec: Decimal;
          try {
            minDec = new Decimal(String(minRaw));
            maxDec =
              maxRaw === null || maxRaw === undefined ? null : new Decimal(String(maxRaw));
            rateDec = new Decimal(String(rateRaw));
            dedDec = new Decimal(String(dedRaw));
          } catch {
            throw new UnprocessableEntityException(
              `GDT ToS bracket at index ${i} contains invalid numeric values`,
            );
          }
          if (
            !minDec.isFinite() ||
            minDec.lt(0) ||
            (maxDec !== null && (!maxDec.isFinite() || maxDec.lt(minDec))) ||
            !rateDec.isFinite() ||
            rateDec.lt(0) ||
            rateDec.gt(1) ||
            !dedDec.isFinite() ||
            dedDec.lt(0)
          ) {
            throw new UnprocessableEntityException(
              `GDT ToS bracket at index ${i} is out of valid statutory bounds`,
            );
          }
          parsed.push({
            minInclusiveKhr: minDec,
            maxInclusiveKhr: maxDec,
            rate: rateDec,
            deductionKhr: dedDec,
          });
        }
        return parsed;
      }
      return GDT_TOS_BRACKETS_KHR;
    };

    const zero = new Decimal('0');
    const one = new Decimal('1');

    const nssfRiskHealthMinKhr = readDecimal(
      [
        ['nssf', 'risk_health_min_khr'],
        ['nssf', 'risk_health_floor_khr'],
        ['nssf', 'wage_floor_khr'],
        ['nssfRiskHealthMinKhr'],
      ],
      NSSF_RISK_HEALTH_MIN_KHR,
      { min: zero },
    );

    const nssfRiskHealthMaxKhr = readDecimal(
      [
        ['nssf', 'risk_health_max_khr'],
        ['nssf', 'wage_ceiling_khr'],
        ['nssfRiskHealthMaxKhr'],
      ],
      NSSF_RISK_HEALTH_MAX_KHR,
      { min: zero },
    );
    if (nssfRiskHealthMinKhr.gt(nssfRiskHealthMaxKhr)) {
      throw new UnprocessableEntityException(
        'NSSF risk/health minimum wage clamp cannot exceed maximum wage clamp',
      );
    }

    // Production statutory default KH-MLVT-GDT-2026.1 = 400,000 KHR (Sub-Decree 32).
    // JL-SEED-V1-PARITY explicitly sets `nssf.pension_min_khr: 200_000`.
    const nssfPensionMinKhr = readDecimal(
      [
        ['nssf', 'pension_min_khr'],
        ['nssf', 'pension_floor_khr'],
        ['nssfPensionMinKhr'],
      ],
      NSSF_PENSION_MIN_KHR,
      { min: zero },
    );

    const nssfPensionMaxKhr = readDecimal(
      [
        ['nssf', 'pension_max_khr'],
        ['nssf', 'wage_ceiling_khr'],
        ['nssfPensionMaxKhr'],
      ],
      NSSF_PENSION_MAX_KHR,
      { min: zero },
    );
    if (nssfPensionMinKhr.gt(nssfPensionMaxKhr)) {
      throw new UnprocessableEntityException(
        'NSSF pension minimum wage clamp cannot exceed maximum wage clamp',
      );
    }

    const resolvedTag = versionTag ?? STATUTORY_DEFAULT_VERSION;
    const isParitySnapshot =
      resolvedTag === 'JL-SEED-V1-PARITY' ||
      getNestedValue(overridePayload, ['parity_baseline_total_net_khr']) !== undefined;

    const nssfRiskEmployerRate = readDecimal(
      [['nssf', 'occupational_risk_employer'], ['nssfRiskEmployerRate']],
      NSSF_RISK_EMPLOYER_RATE,
      { min: zero, max: one },
    );
    const nssfHealthEmployerRate = readDecimal(
      [['nssf', 'health_employer'], ['nssfHealthEmployerRate']],
      NSSF_HEALTH_EMPLOYER_RATE,
      { min: zero, max: one },
    );
    const nssfHealthEmployerCapKhr = readDecimal(
      [['nssf', 'health_employer_cap_khr'], ['nssfHealthEmployerCapKhr']],
      NSSF_HEALTH_EMPLOYER_CAP_KHR,
      { min: zero },
    );
    const nssfPensionEmployeeRate = readDecimal(
      [['nssf', 'pension_employee'], ['nssfPensionEmployeeRate']],
      NSSF_PENSION_EMPLOYEE_RATE,
      { min: zero, max: one },
    );
    const nssfPensionEmployerRate = readDecimal(
      [['nssf', 'pension_employer'], ['nssfPensionEmployerRate']],
      NSSF_PENSION_EMPLOYER_RATE,
      { min: zero, max: one },
    );
    const gdtDependentReliefKhr = readDecimal(
      [
        ['gdt_tos', 'dependent_relief_khr'],
        ['gdt_tos_2024', 'dependent_relief_khr'],
        ['gdtDependentReliefKhr'],
      ],
      GDT_DEPENDENT_RELIEF_KHR,
      { min: zero },
    );
    const gdtNonResidentRate = readDecimal(
      [
        ['gdt_tos', 'non_resident_flat_rate'],
        ['gdt_tos_2024', 'non_resident_flat_rate'],
        ['gdtNonResidentRate'],
      ],
      GDT_NON_RESIDENT_TOS_RATE,
      { min: zero, max: one },
    );
    const gdtFbtRate = readDecimal(
      [
        ['gdt_tos', 'fbt_employer_rate'],
        ['gdt_tos', 'fringe_benefits_tax_rate'],
        ['gdt_tos_2024', 'fbt_employer_rate'],
        ['gdt_tos_2024', 'fringe_benefits_tax_rate'],
        ['gdtFbtRate'],
      ],
      GDT_FBT_EMPLOYER_RATE,
      { min: zero, max: one },
    );
    const gdtTosBrackets = readBrackets();
    const deductNssfFromTaxableSalary = readBool(
      [
        ['gdt_tos', 'deduct_nssf_employee'],
        ['gdt_tos_2024', 'deduct_nssf_employee'],
        ['deductNssfFromTaxableSalary'],
      ],
      !isParitySnapshot,
    );
    const prakas443Divisor = readDecimal(
      [['prakas_443', 'semester_days_base'], ['prakas443Divisor']],
      PRAKAS_443_WORKING_DAYS_DIVISOR,
      { positiveOnly: true },
    );
    const prakas443SemesterDaysBase = readInt(
      [['prakas_443', 'semester_days_base'], ['prakas443SemesterDaysBase']],
      PRAKAS_443_SEMESTER_DAYS_BASE,
      1,
    );
    const prakas443MidSemesterMinDays = readInt(
      [['prakas_443', 'mid_semester_min_days'], ['prakas443MidSemesterMinDays']],
      PRAKAS_443_MID_SEMESTER_MIN_DAYS,
      0,
    );
    const prakas443FullSemesterDays = readDecimal(
      [['prakas_443', 'full_semester_indemnity_days'], ['prakas443FullSemesterDays']],
      PRAKAS_443_SEMESTER_DAYS,
      { min: zero },
    );
    const prakas443MidSemesterDays = readDecimal(
      [['prakas_443', 'mid_semester_indemnity_days'], ['prakas443MidSemesterDays']],
      PRAKAS_443_MID_SEMESTER_DAYS,
      { min: zero },
    );
    const prakas443MinTenureMonths = readInt(
      [['prakas_443', 'min_tenure_months'], ['prakas443MinTenureMonths']],
      PRAKAS_443_MIN_TENURE_MONTHS,
      0,
    );
    const prakas443AnnualExemptionCapKhr = readDecimal(
      [
        ['prakas_443', 'annual_tax_exempt_cap_khr'],
        ['prakas_443', 'annual_exemption_cap_khr'],
        ['prakas443AnnualExemptionCapKhr'],
      ],
      PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
      { min: zero },
    );
    const prakas443UdcExitMinWorkedDays = readInt(
      [
        ['prakas_443', 'udc_exit_min_worked_days'],
        ['prakas443UdcExitMinWorkedDays'],
      ],
      PRAKAS_443_UDC_EXIT_MIN_WORKED_DAYS,
      0,
    );
    const prakas443UdcExitUnfinishedDays = readDecimal(
      [
        ['prakas_443', 'udc_exit_unfinished_days'],
        ['prakas443UdcExitUnfinishedDays'],
      ],
      PRAKAS_443_UDC_EXIT_UNFINISHED_DAYS,
      { min: zero },
    );
    const prakas443TaxExemptAll = readBool(
      [['prakas_443', 'tax_exempt_all'], ['prakas443TaxExemptAll']],
      isParitySnapshot,
    );
    const fdcSeveranceRate = readDecimal(
      [['fdc', 'severance_rate'], ['fdcSeveranceRate']],
      FDC_SEVERANCE_RATE,
      { min: zero, max: one },
    );
    const payGroupDivisor = readDecimal(
      [['working_days_per_month'], ['payGroupDivisor']],
      DEFAULT_PAY_GROUP_DIVISOR,
      { positiveOnly: true },
    );
    const roundNetTo100Khr = readBool(
      [['round_net_to_100_khr'], ['roundNetTo100Khr']],
      !isParitySnapshot,
    );
    const netRoundingQuantumKhr = readDecimal(
      [
        ['net_rounding_quantum_khr'],
        ['cash_rounding_quantum_khr'],
        ['netRoundingQuantumKhr'],
      ],
      NET_PAY_ROUNDING_KHR,
      { positiveOnly: true },
    );
    const varianceThreshold = readDecimal(
      [['variance_threshold'], ['varianceThreshold']],
      PAYROLL_VARIANCE_FLAG_RATIO,
      { min: zero, max: one },
    );

    const deviatesFromStatutoryDefaults =
      !nssfRiskHealthMinKhr.eq(NSSF_RISK_HEALTH_MIN_KHR) ||
      !nssfRiskHealthMaxKhr.eq(NSSF_RISK_HEALTH_MAX_KHR) ||
      !nssfRiskEmployerRate.eq(NSSF_RISK_EMPLOYER_RATE) ||
      !nssfHealthEmployerRate.eq(NSSF_HEALTH_EMPLOYER_RATE) ||
      !nssfHealthEmployerCapKhr.eq(NSSF_HEALTH_EMPLOYER_CAP_KHR) ||
      !nssfPensionMinKhr.eq(NSSF_PENSION_MIN_KHR) ||
      !nssfPensionMaxKhr.eq(NSSF_PENSION_MAX_KHR) ||
      !nssfPensionEmployeeRate.eq(NSSF_PENSION_EMPLOYEE_RATE) ||
      !nssfPensionEmployerRate.eq(NSSF_PENSION_EMPLOYER_RATE) ||
      !gdtDependentReliefKhr.eq(GDT_DEPENDENT_RELIEF_KHR) ||
      !gdtNonResidentRate.eq(GDT_NON_RESIDENT_TOS_RATE) ||
      !gdtFbtRate.eq(GDT_FBT_EMPLOYER_RATE) ||
      !bracketsEqualDefault(gdtTosBrackets) ||
      !deductNssfFromTaxableSalary ||
      !prakas443Divisor.eq(PRAKAS_443_WORKING_DAYS_DIVISOR) ||
      prakas443SemesterDaysBase !== PRAKAS_443_SEMESTER_DAYS_BASE ||
      prakas443MidSemesterMinDays !== PRAKAS_443_MID_SEMESTER_MIN_DAYS ||
      !prakas443FullSemesterDays.eq(PRAKAS_443_SEMESTER_DAYS) ||
      !prakas443MidSemesterDays.eq(PRAKAS_443_MID_SEMESTER_DAYS) ||
      prakas443MinTenureMonths !== PRAKAS_443_MIN_TENURE_MONTHS ||
      !prakas443AnnualExemptionCapKhr.eq(PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR) ||
      prakas443UdcExitMinWorkedDays !== PRAKAS_443_UDC_EXIT_MIN_WORKED_DAYS ||
      !prakas443UdcExitUnfinishedDays.eq(PRAKAS_443_UDC_EXIT_UNFINISHED_DAYS) ||
      prakas443TaxExemptAll ||
      !fdcSeveranceRate.eq(FDC_SEVERANCE_RATE) ||
      !netRoundingQuantumKhr.eq(NET_PAY_ROUNDING_KHR) ||
      !varianceThreshold.eq(PAYROLL_VARIANCE_FLAG_RATIO);

    const payloadReasonRaw =
      getNestedValue(overridePayload, ['overrideReason']) ??
      getNestedValue(overridePayload, ['override_reason']) ??
      getNestedValue(overridePayload, ['justification']);
    const resolvedReason =
      typeof overrideReason === 'string' && overrideReason.trim().length > 0
        ? overrideReason.trim()
        : typeof payloadReasonRaw === 'string' && payloadReasonRaw.trim().length > 0
          ? payloadReasonRaw.trim()
          : null;

    if (deviatesFromStatutoryDefaults) {
      if (!isStatutoryOverride) {
        throw new UnprocessableEntityException(
          'Statutory override governance violation: deviating from Cambodian statutory defaults requires isStatutoryOverride=true',
        );
      }
      if (!resolvedReason) {
        throw new UnprocessableEntityException(
          'Statutory override governance violation: deviating from Cambodian statutory defaults requires a non-empty overrideReason/justification',
        );
      }
    }

    return {
      snapshotId,
      versionTag: resolvedTag,
      isStatutoryOverride,
      overrideReason: resolvedReason,
      nssfRiskHealthMinKhr,
      nssfRiskHealthMaxKhr,
      nssfRiskEmployerRate,
      nssfHealthEmployerRate,
      nssfHealthEmployerCapKhr,
      nssfPensionMinKhr,
      nssfPensionMaxKhr,
      nssfPensionEmployeeRate,
      nssfPensionEmployerRate,
      gdtDependentReliefKhr,
      gdtNonResidentRate,
      gdtFbtRate,
      gdtTosBrackets,
      deductNssfFromTaxableSalary,
      prakas443Divisor,
      prakas443SemesterDaysBase,
      prakas443MidSemesterMinDays,
      prakas443FullSemesterDays,
      prakas443MidSemesterDays,
      prakas443MinTenureMonths,
      prakas443AnnualExemptionCapKhr,
      prakas443UdcExitMinWorkedDays,
      prakas443UdcExitUnfinishedDays,
      prakas443TaxExemptAll,
      fdcSeveranceRate,
      payGroupDivisor,
      roundNetTo100Khr,
      netRoundingQuantumKhr,
      varianceThreshold,
    };
  }

  /**
   * Kahn's algorithm topological sort & circular dependency detector for
   * dynamic PayrollComponentDefinitions.
   */
  validateAndSortComponentsDag<T extends ComponentDagNode>(
    components: T[],
  ): ComponentDagSortResult<T> {
    const byCode = new Map<string, T>();
    for (const comp of components) {
      const code = comp.code.trim().toUpperCase();
      if (!code || FORBIDDEN_VAR_NAMES.has(code)) {
        return {
          valid: false,
          sorted: [],
          cycleCodes: [],
          error: `Invalid payroll component code: "${comp.code}"`,
        };
      }
      if (byCode.has(code)) {
        return {
          valid: false,
          sorted: [],
          cycleCodes: [code],
          error: `Duplicate payroll component code "${code}" in DAG.`,
        };
      }
      byCode.set(code, comp);
      for (const rawDep of comp.dependsOnCodes ?? []) {
        if (rawDep.trim().toUpperCase() === code) {
          return {
            valid: false,
            sorted: [],
            cycleCodes: [code],
            error: `Payroll component "${code}" cannot depend on itself.`,
          };
        }
      }
    }

    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();

    for (const [code, comp] of byCode.entries()) {
      let deg = 0;
      for (const rawDep of comp.dependsOnCodes ?? []) {
        const depCode = rawDep.trim().toUpperCase();
        if (byCode.has(depCode)) {
          deg += 1;
          const list = dependents.get(depCode) ?? [];
          list.push(code);
          dependents.set(depCode, list);
        }
      }
      inDegree.set(code, deg);
    }

    const compareCodes = (a: string, b: string): number => {
      const pa = byCode.get(a)?.priorityOrder ?? 100;
      const pb = byCode.get(b)?.priorityOrder ?? 100;
      if (pa !== pb) return pa - pb;
      return a.localeCompare(b);
    };

    const queue = Array.from(inDegree.entries())
      .filter(([, deg]) => deg === 0)
      .map(([code]) => code)
      .sort(compareCodes);

    const sorted: T[] = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      const comp = byCode.get(current);
      if (comp) {
        sorted.push(comp);
      }
      for (const next of dependents.get(current) ?? []) {
        const remaining = (inDegree.get(next) ?? 0) - 1;
        inDegree.set(next, remaining);
        if (remaining === 0) {
          queue.push(next);
          queue.sort(compareCodes);
        }
      }
    }

    if (sorted.length !== byCode.size) {
      const cycleCodes = Array.from(inDegree.entries())
        .filter(([, deg]) => deg > 0)
        .map(([code]) => code)
        .sort();
      return {
        valid: false,
        sorted: [],
        cycleCodes,
        error: `Circular dependency detected in payroll component DAG: ${cycleCodes.join(' -> ')}`,
      };
    }

    return {
      valid: true,
      sorted,
      cycleCodes: [],
    };
  }

  validateFormulaAst(node: FormulaNode): FormulaValidationResult {
    let maxDepth = 0;
    let nodeCount = 0;
    const variables = new Set<string>();

    const walk = (current: FormulaNode, depth: number): void => {
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        throw new Error('Formula AST node must be a plain object');
      }
      if (!ALLOWED_OPS.has(current.op)) {
        throw new Error(`Unsupported formula AST operator: ${String(current.op)}`);
      }
      if (depth > MAX_AST_DEPTH) {
        throw new Error(`Formula AST exceeds maximum allowed depth (${MAX_AST_DEPTH})`);
      }
      nodeCount += 1;
      if (nodeCount > MAX_AST_NODES) {
        throw new Error(`Formula AST exceeds maximum allowed node count (${MAX_AST_NODES})`);
      }
      if (depth > maxDepth) {
        maxDepth = depth;
      }

      if (current.op === 'CONST') {
        if (typeof current.value !== 'string' && typeof current.value !== 'number') {
          throw new Error('CONST node requires a numeric value string');
        }
        const strVal = String(current.value).trim();
        if (strVal === '' || strVal.length > MAX_CONST_LENGTH || !DECIMAL_LITERAL_RE.test(strVal)) {
          throw new Error('CONST node value must be a finite decimal literal');
        }
        const parsed = new Decimal(strVal);
        if (!parsed.isFinite()) {
          throw new Error('CONST node value must be a finite decimal number');
        }
        return;
      }

      if (current.op === 'VAR') {
        if (
          typeof current.name !== 'string' ||
          current.name.length === 0 ||
          current.name.length > MAX_VAR_NAME_LENGTH ||
          !VAR_NAME_RE.test(current.name) ||
          FORBIDDEN_VAR_NAMES.has(current.name)
        ) {
          throw new Error(`Invalid formula variable name: ${typeof current.name === 'string' ? current.name : '<invalid>'}`);
        }
        variables.add(current.name);
        return;
      }

      if (current.args !== undefined && !Array.isArray(current.args)) {
        throw new Error(`${current.op} args must be an array`);
      }
      const args = current.args ?? [];
      if (current.op === 'SUB' && args.length < 2) {
        throw new Error('SUB requires at least 2 arguments');
      }
      if (current.op === 'DIV' && args.length !== 2) {
        throw new Error('DIV requires exactly 2 arguments');
      }
      if (
        (current.op === 'MIN' || current.op === 'MAX' || current.op === 'ADD' || current.op === 'MUL') &&
        args.length === 0
      ) {
        throw new Error(`${current.op} requires at least 1 argument`);
      }

      for (const arg of args) {
        walk(arg, depth + 1);
      }
    };

    try {
      walk(node, 1);
      return {
        valid: true,
        depth: maxDepth,
        nodeCount,
        variables: Array.from(variables),
      };
    } catch (err) {
      return {
        valid: false,
        depth: maxDepth,
        nodeCount,
        variables: Array.from(variables),
        error: err instanceof Error ? err.message : 'Invalid formula AST',
      };
    }
  }

  evaluateFormulaAst(node: FormulaNode, variables: Record<string, Decimal>): Decimal {
    let visitedNodes = 0;
    const deadlineMs = performance.now() + AST_EVAL_BUDGET_MS;

    const evalNode = (current: FormulaNode, depth: number): Decimal => {
      if (performance.now() > deadlineMs) {
        throw new Error(`Formula AST evaluation exceeded ${AST_EVAL_BUDGET_MS}ms budget`);
      }
      if (!current || typeof current !== 'object' || Array.isArray(current)) {
        throw new Error('Formula AST node must be a plain object');
      }
      if (depth > MAX_AST_DEPTH) {
        throw new Error(`Formula AST exceeds maximum allowed depth (${MAX_AST_DEPTH})`);
      }
      visitedNodes += 1;
      if (visitedNodes > MAX_AST_NODES) {
        throw new Error(`Formula AST exceeds maximum allowed node count (${MAX_AST_NODES})`);
      }

      switch (current.op) {
        case 'CONST': {
          if (typeof current.value !== 'string' && typeof current.value !== 'number') {
            throw new Error('CONST node requires a numeric value string');
          }
          const strVal = String(current.value).trim();
          if (strVal === '' || strVal.length > MAX_CONST_LENGTH || !DECIMAL_LITERAL_RE.test(strVal)) {
            throw new Error('CONST node value must be a finite decimal literal');
          }
          const parsed = new Decimal(strVal);
          if (!parsed.isFinite()) {
            throw new Error('CONST node value must be a finite decimal number');
          }
          return parsed;
        }
        case 'VAR': {
          if (
            typeof current.name !== 'string' ||
            current.name.length === 0 ||
            current.name.length > MAX_VAR_NAME_LENGTH ||
            !VAR_NAME_RE.test(current.name) ||
            FORBIDDEN_VAR_NAMES.has(current.name) ||
            !Object.prototype.hasOwnProperty.call(variables, current.name)
          ) {
            throw new Error(`Unknown formula variable: ${typeof current.name === 'string' ? current.name : '<invalid>'}`);
          }
          const val = variables[current.name];
          if (!(val instanceof Decimal) || !val.isFinite()) {
            throw new Error(`Formula variable "${current.name}" is not a finite Decimal`);
          }
          return val;
        }
        case 'ADD': {
          if (!Array.isArray(current.args) || current.args.length === 0) {
            throw new Error('ADD requires at least 1 argument');
          }
          const res = current.args.reduce(
            (acc, arg) => acc.plus(evalNode(arg, depth + 1)),
            new Decimal('0'),
          );
          if (!res.isFinite()) {
            throw new Error('Non-finite result in payroll formula AST ADD');
          }
          return res;
        }
        case 'SUB': {
          if (!Array.isArray(current.args) || current.args.length < 2) {
            throw new Error('SUB requires at least 2 arguments');
          }
          const head = evalNode(current.args[0], depth + 1);
          const res = current.args
            .slice(1)
            .reduce((acc, arg) => acc.minus(evalNode(arg, depth + 1)), head);
          if (!res.isFinite()) {
            throw new Error('Non-finite result in payroll formula AST SUB');
          }
          return res;
        }
        case 'MUL': {
          if (!Array.isArray(current.args) || current.args.length === 0) {
            throw new Error('MUL requires at least 1 argument');
          }
          const res = current.args.reduce(
            (acc, arg) => acc.mul(evalNode(arg, depth + 1)),
            new Decimal('1'),
          );
          if (!res.isFinite()) {
            throw new Error('Non-finite result in payroll formula AST MUL');
          }
          return res;
        }
        case 'DIV': {
          if (!Array.isArray(current.args) || current.args.length !== 2) {
            throw new Error('DIV requires exactly 2 arguments');
          }
          const numerator = evalNode(current.args[0], depth + 1);
          const denominator = evalNode(current.args[1], depth + 1);
          if (denominator.isZero()) {
            throw new Error('Division by zero in payroll formula AST');
          }
          const res = numerator.div(denominator);
          if (!res.isFinite()) {
            throw new Error('Non-finite result in payroll formula AST DIV');
          }
          return res;
        }
        case 'MIN': {
          if (!Array.isArray(current.args) || current.args.length === 0) {
            throw new Error('MIN requires at least 1 argument');
          }
          return Decimal.min(...current.args.map((arg) => evalNode(arg, depth + 1)));
        }
        case 'MAX': {
          if (!Array.isArray(current.args) || current.args.length === 0) {
            throw new Error('MAX requires at least 1 argument');
          }
          return Decimal.max(...current.args.map((arg) => evalNode(arg, depth + 1)));
        }
        default:
          throw new Error(`Unsupported formula AST operator: ${String(current.op)}`);
      }
    };

    const result = evalNode(node, 1);
    if (!result.isFinite()) {
      throw new Error('Formula AST evaluation produced a non-finite result');
    }
    return result;
  }
}
