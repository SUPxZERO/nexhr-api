import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  DEFAULT_PAY_GROUP_DIVISOR,
  GDT_DEPENDENT_RELIEF_KHR,
  GDT_FBT_EMPLOYER_RATE,
  GDT_NON_RESIDENT_TOS_RATE,
  NSSF_PENSION_EMPLOYEE_RATE,
  NSSF_PENSION_EMPLOYER_RATE,
  NSSF_PENSION_MAX_KHR,
  NSSF_PENSION_MIN_KHR,
  NSSF_RISK_HEALTH_MAX_KHR,
  NSSF_RISK_HEALTH_MIN_KHR,
  PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
  PRAKAS_443_WORKING_DAYS_DIVISOR,
} from '../constants/cambodian-statutory.constants';

export interface EffectiveStatutoryPolicy {
  snapshotId: string | null;
  versionTag: string;
  isStatutoryOverride: boolean;
  nssfRiskHealthMinKhr: Decimal;
  nssfRiskHealthMaxKhr: Decimal;
  nssfPensionMinKhr: Decimal;
  nssfPensionMaxKhr: Decimal;
  nssfPensionEmployeeRate: Decimal;
  nssfPensionEmployerRate: Decimal;
  gdtDependentReliefKhr: Decimal;
  gdtNonResidentRate: Decimal;
  gdtFbtRate: Decimal;
  prakas443Divisor: Decimal;
  prakas443AnnualExemptionCapKhr: Decimal;
  payGroupDivisor: Decimal;
}

export interface FormulaNode {
  op: 'CONST' | 'VAR' | 'ADD' | 'SUB' | 'MUL' | 'DIV' | 'MIN' | 'MAX';
  value?: string;
  name?: string;
  args?: FormulaNode[];
}

const MAX_AST_DEPTH = 8;
const MAX_AST_NODES = 64;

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
    const readDecimal = (key: string, fallback: Decimal): Decimal => {
      const raw = overridePayload?.[key];
      if (typeof raw === 'string' || typeof raw === 'number') {
        try {
          return new Decimal(raw);
        } catch {
          return fallback;
        }
      }
      return fallback;
    };

    return {
      snapshotId,
      versionTag: versionTag ?? 'THESIS-BENCH-V1',
      isStatutoryOverride,
      nssfRiskHealthMinKhr: readDecimal('nssfRiskHealthMinKhr', NSSF_RISK_HEALTH_MIN_KHR),
      nssfRiskHealthMaxKhr: readDecimal('nssfRiskHealthMaxKhr', NSSF_RISK_HEALTH_MAX_KHR),
      nssfPensionMinKhr: readDecimal('nssfPensionMinKhr', NSSF_PENSION_MIN_KHR),
      nssfPensionMaxKhr: readDecimal('nssfPensionMaxKhr', NSSF_PENSION_MAX_KHR),
      nssfPensionEmployeeRate: readDecimal('nssfPensionEmployeeRate', NSSF_PENSION_EMPLOYEE_RATE),
      nssfPensionEmployerRate: readDecimal('nssfPensionEmployerRate', NSSF_PENSION_EMPLOYER_RATE),
      gdtDependentReliefKhr: readDecimal('gdtDependentReliefKhr', GDT_DEPENDENT_RELIEF_KHR),
      gdtNonResidentRate: readDecimal('gdtNonResidentRate', GDT_NON_RESIDENT_TOS_RATE),
      gdtFbtRate: readDecimal('gdtFbtRate', GDT_FBT_EMPLOYER_RATE),
      prakas443Divisor: readDecimal('prakas443Divisor', PRAKAS_443_WORKING_DAYS_DIVISOR),
      prakas443AnnualExemptionCapKhr: readDecimal(
        'prakas443AnnualExemptionCapKhr',
        PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
      ),
      payGroupDivisor: readDecimal('payGroupDivisor', DEFAULT_PAY_GROUP_DIVISOR),
    };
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
