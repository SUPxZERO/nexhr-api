import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  DEFAULT_PAY_GROUP_DIVISOR,
  FDC_SEVERANCE_RATE,
  GDT_DEPENDENT_RELIEF_KHR,
  GDT_FBT_EMPLOYER_RATE,
  GDT_NON_RESIDENT_TOS_RATE,
  NSSF_HEALTH_EMPLOYER_RATE,
  NSSF_PENSION_EMPLOYEE_RATE,
  NSSF_PENSION_EMPLOYER_RATE,
  NSSF_PENSION_MAX_KHR,
  NSSF_PENSION_MIN_KHR,
  NSSF_RISK_EMPLOYER_RATE,
  NSSF_RISK_HEALTH_MAX_KHR,
  NSSF_RISK_HEALTH_MIN_KHR,
  PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
  PRAKAS_443_MID_SEMESTER_DAYS,
  PRAKAS_443_MID_SEMESTER_MIN_DAYS,
  PRAKAS_443_MIN_TENURE_MONTHS,
  PRAKAS_443_SEMESTER_DAYS,
  PRAKAS_443_SEMESTER_DAYS_BASE,
  PRAKAS_443_WORKING_DAYS_DIVISOR,
  STATUTORY_DEFAULT_VERSION,
} from '../constants/cambodian-statutory.constants';

export interface EffectiveStatutoryPolicy {
  snapshotId: string | null;
  versionTag: string;
  isStatutoryOverride: boolean;
  nssfRiskHealthMinKhr: Decimal;
  nssfRiskHealthMaxKhr: Decimal;
  nssfRiskEmployerRate: Decimal;
  nssfHealthEmployerRate: Decimal;
  nssfPensionMinKhr: Decimal;
  nssfPensionMaxKhr: Decimal;
  nssfPensionEmployeeRate: Decimal;
  nssfPensionEmployerRate: Decimal;
  gdtDependentReliefKhr: Decimal;
  gdtNonResidentRate: Decimal;
  gdtFbtRate: Decimal;
  deductNssfFromTaxableSalary: boolean;
  prakas443Divisor: Decimal;
  prakas443SemesterDaysBase: number;
  prakas443MidSemesterMinDays: number;
  prakas443FullSemesterDays: Decimal;
  prakas443MidSemesterDays: Decimal;
  prakas443MinTenureMonths: number;
  prakas443AnnualExemptionCapKhr: Decimal;
  prakas443TaxExemptAll: boolean;
  fdcSeveranceRate: Decimal;
  payGroupDivisor: Decimal;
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

const MAX_AST_DEPTH = 8;
const MAX_AST_NODES = 64;
const ALLOWED_OPS = new Set(['CONST', 'VAR', 'ADD', 'SUB', 'MUL', 'DIV', 'MIN', 'MAX']);

function getNestedValue(obj: Record<string, unknown> | undefined, path: string[]): unknown {
  let cursor: unknown = obj;
  for (const key of path) {
    if (cursor === null || typeof cursor !== 'object' || Array.isArray(cursor)) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[key];
  }
  return cursor;
}

/**
 * 2-Tier Statutory Inheritance + Safe Pure `decimal.js` AST Formula Evaluator.
 * Zero `eval()` / `new Function()`; bounded depth (<=8) and node count (<=64).
 */
@Injectable()
export class StatutoryInheritanceFormulaService {
  resolveEffectivePolicy(
    snapshotId: string | null,
    versionTag: string | null,
    isStatutoryOverride: boolean,
    overridePayload?: Record<string, unknown>,
  ): EffectiveStatutoryPolicy {
    // Support both `{ statutory_parameters: { ... } }` envelopes and flat/nested payloads
    const nestedParams = getNestedValue(overridePayload, ['statutory_parameters']);
    const root: Record<string, unknown> | undefined =
      nestedParams && typeof nestedParams === 'object' && !Array.isArray(nestedParams)
        ? (nestedParams as Record<string, unknown>)
        : overridePayload;

    const readDecimal = (paths: string[][], fallback: Decimal): Decimal => {
      for (const path of paths) {
        const raw = getNestedValue(root, path) ?? getNestedValue(overridePayload, path);
        if (typeof raw === 'string' || typeof raw === 'number') {
          try {
            const parsed = new Decimal(raw);
            if (parsed.isFinite()) {
              return parsed;
            }
          } catch {
            // continue to next candidate path
          }
        }
      }
      return fallback;
    };

    const readInt = (paths: string[][], fallback: number): number => {
      for (const path of paths) {
        const raw = getNestedValue(root, path) ?? getNestedValue(overridePayload, path);
        if (typeof raw === 'number' && Number.isFinite(raw)) {
          return Math.trunc(raw);
        }
        if (typeof raw === 'string' && raw.trim() !== '') {
          const parsed = Number.parseInt(raw, 10);
          if (Number.isFinite(parsed)) {
            return parsed;
          }
        }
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

    const nssfRiskHealthMinKhr = readDecimal(
      [
        ['nssf', 'risk_health_min_khr'],
        ['nssf', 'wage_floor_khr'],
        ['nssfRiskHealthMinKhr'],
      ],
      NSSF_RISK_HEALTH_MIN_KHR,
    );

    const nssfRiskHealthMaxKhr = readDecimal(
      [
        ['nssf', 'risk_health_max_khr'],
        ['nssf', 'wage_ceiling_khr'],
        ['nssfRiskHealthMaxKhr'],
      ],
      NSSF_RISK_HEALTH_MAX_KHR,
    );

    // Production statutory default KH-MLVT-GDT-2026.1 = 400,000 KHR (Sub-Decree 32).
    // JL-SEED-V1-PARITY explicitly sets `nssf.pension_min_khr: 200_000`.
    const nssfPensionMinKhr = readDecimal(
      [
        ['nssf', 'pension_min_khr'],
        ['nssfPensionMinKhr'],
      ],
      NSSF_PENSION_MIN_KHR,
    );

    const nssfPensionMaxKhr = readDecimal(
      [
        ['nssf', 'pension_max_khr'],
        ['nssf', 'wage_ceiling_khr'],
        ['nssfPensionMaxKhr'],
      ],
      NSSF_PENSION_MAX_KHR,
    );

    return {
      snapshotId,
      versionTag: versionTag ?? STATUTORY_DEFAULT_VERSION,
      isStatutoryOverride,
      nssfRiskHealthMinKhr,
      nssfRiskHealthMaxKhr,
      nssfRiskEmployerRate: readDecimal(
        [['nssf', 'occupational_risk_employer'], ['nssfRiskEmployerRate']],
        NSSF_RISK_EMPLOYER_RATE,
      ),
      nssfHealthEmployerRate: readDecimal(
        [['nssf', 'health_employer'], ['nssfHealthEmployerRate']],
        NSSF_HEALTH_EMPLOYER_RATE,
      ),
      nssfPensionMinKhr,
      nssfPensionMaxKhr,
      nssfPensionEmployeeRate: readDecimal(
        [['nssf', 'pension_employee'], ['nssfPensionEmployeeRate']],
        NSSF_PENSION_EMPLOYEE_RATE,
      ),
      nssfPensionEmployerRate: readDecimal(
        [['nssf', 'pension_employer'], ['nssfPensionEmployerRate']],
        NSSF_PENSION_EMPLOYER_RATE,
      ),
      gdtDependentReliefKhr: readDecimal(
        [
          ['gdt_tos', 'dependent_relief_khr'],
          ['gdt_tos_2024', 'dependent_relief_khr'],
          ['gdtDependentReliefKhr'],
        ],
        GDT_DEPENDENT_RELIEF_KHR,
      ),
      gdtNonResidentRate: readDecimal(
        [
          ['gdt_tos', 'non_resident_flat_rate'],
          ['gdt_tos_2024', 'non_resident_flat_rate'],
          ['gdtNonResidentRate'],
        ],
        GDT_NON_RESIDENT_TOS_RATE,
      ),
      gdtFbtRate: readDecimal(
        [
          ['gdt_tos', 'fbt_employer_rate'],
          ['gdt_tos_2024', 'fbt_employer_rate'],
          ['gdtFbtRate'],
        ],
        GDT_FBT_EMPLOYER_RATE,
      ),
      deductNssfFromTaxableSalary: readBool(
        [
          ['gdt_tos', 'deduct_nssf_employee'],
          ['gdt_tos_2024', 'deduct_nssf_employee'],
          ['deductNssfFromTaxableSalary'],
        ],
        true,
      ),
      prakas443Divisor: readDecimal(
        [['prakas_443', 'semester_days_base'], ['prakas443Divisor']],
        PRAKAS_443_WORKING_DAYS_DIVISOR,
      ),
      prakas443SemesterDaysBase: readInt(
        [['prakas_443', 'semester_days_base'], ['prakas443SemesterDaysBase']],
        PRAKAS_443_SEMESTER_DAYS_BASE,
      ),
      prakas443MidSemesterMinDays: readInt(
        [['prakas_443', 'mid_semester_min_days'], ['prakas443MidSemesterMinDays']],
        PRAKAS_443_MID_SEMESTER_MIN_DAYS,
      ),
      prakas443FullSemesterDays: readDecimal(
        [['prakas_443', 'full_semester_indemnity_days'], ['prakas443FullSemesterDays']],
        PRAKAS_443_SEMESTER_DAYS,
      ),
      prakas443MidSemesterDays: readDecimal(
        [['prakas_443', 'mid_semester_indemnity_days'], ['prakas443MidSemesterDays']],
        PRAKAS_443_MID_SEMESTER_DAYS,
      ),
      prakas443MinTenureMonths: readInt(
        [['prakas_443', 'min_tenure_months'], ['prakas443MinTenureMonths']],
        PRAKAS_443_MIN_TENURE_MONTHS,
      ),
      prakas443AnnualExemptionCapKhr: readDecimal(
        [
          ['prakas_443', 'annual_tax_exempt_cap_khr'],
          ['prakas_443', 'annual_exemption_cap_khr'],
          ['prakas443AnnualExemptionCapKhr'],
        ],
        PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
      ),
      prakas443TaxExemptAll: readBool(
        [['prakas_443', 'tax_exempt_all'], ['prakas443TaxExemptAll']],
        false,
      ),
      fdcSeveranceRate: readDecimal(
        [['fdc', 'severance_rate'], ['fdcSeveranceRate']],
        FDC_SEVERANCE_RATE,
      ),
      payGroupDivisor: readDecimal(
        [['working_days_per_month'], ['payGroupDivisor']],
        DEFAULT_PAY_GROUP_DIVISOR,
      ),
    };
  }

  validateFormulaAst(node: FormulaNode): FormulaValidationResult {
    let maxDepth = 0;
    let nodeCount = 0;
    const variables = new Set<string>();

    const walk = (current: FormulaNode, depth: number): void => {
      if (!current || typeof current !== 'object') {
        throw new Error('Formula AST node must be an object');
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
        if (current.value === undefined || current.value === '') {
          throw new Error('CONST node requires a numeric value string');
        }
        new Decimal(current.value);
        return;
      }

      if (current.op === 'VAR') {
        if (!current.name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(current.name)) {
          throw new Error(`Invalid formula variable name: ${current.name ?? '<empty>'}`);
        }
        variables.add(current.name);
        return;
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

    const evalNode = (current: FormulaNode, depth: number): Decimal => {
      if (depth > MAX_AST_DEPTH) {
        throw new Error(`Formula AST exceeds maximum allowed depth (${MAX_AST_DEPTH})`);
      }
      visitedNodes += 1;
      if (visitedNodes > MAX_AST_NODES) {
        throw new Error(`Formula AST exceeds maximum allowed node count (${MAX_AST_NODES})`);
      }

      switch (current.op) {
        case 'CONST':
          return new Decimal(current.value ?? '0');
        case 'VAR': {
          if (!current.name || !(current.name in variables)) {
            throw new Error(`Unknown formula variable: ${current.name ?? '<empty>'}`);
          }
          return variables[current.name];
        }
        case 'ADD':
          return (current.args ?? []).reduce(
            (acc, arg) => acc.plus(evalNode(arg, depth + 1)),
            new Decimal('0'),
          );
        case 'SUB': {
          const args = current.args ?? [];
          if (args.length < 2) {
            throw new Error('SUB requires at least 2 arguments');
          }
          const head = evalNode(args[0], depth + 1);
          return args.slice(1).reduce((acc, arg) => acc.minus(evalNode(arg, depth + 1)), head);
        }
        case 'MUL':
          return (current.args ?? []).reduce(
            (acc, arg) => acc.mul(evalNode(arg, depth + 1)),
            new Decimal('1'),
          );
        case 'DIV': {
          const args = current.args ?? [];
          if (args.length !== 2) {
            throw new Error('DIV requires exactly 2 arguments');
          }
          const numerator = evalNode(args[0], depth + 1);
          const denominator = evalNode(args[1], depth + 1);
          if (denominator.isZero()) {
            throw new Error('Division by zero in payroll formula AST');
          }
          return numerator.div(denominator);
        }
        case 'MIN': {
          const args = current.args ?? [];
          if (args.length === 0) {
            throw new Error('MIN requires at least 1 argument');
          }
          return Decimal.min(...args.map((arg) => evalNode(arg, depth + 1)));
        }
        case 'MAX': {
          const args = current.args ?? [];
          if (args.length === 0) {
            throw new Error('MAX requires at least 1 argument');
          }
          return Decimal.max(...args.map((arg) => evalNode(arg, depth + 1)));
        }
        default:
          throw new Error(`Unsupported formula AST operator: ${String(current.op)}`);
      }
    };

    return evalNode(node, 1);
  }
}
