import { BadRequestException } from '@nestjs/common';
import { assertNoPrototypePollution } from '../../../common/utils/prototype-pollution.util';
import type { ApprovalStageInputRecord } from '../data-access/interfaces/approvals.repository.interface';

export const DEFAULT_APPROVAL_FALLBACK_CHAIN = [
  'OOO_DELEGATE',
  'BACKUP_APPROVER',
  'BRANCH_MANAGER_OR_HR',
  'OWNER',
] as const;

export const ALLOWED_CONDITION_KEYS: ReadonlySet<string> = new Set([
  'actorId', 'creatorId', 'ownerId', 'requesterId', 'subjectUserId',
  'requesterRole', 'branchId', 'departmentId', 'status', 'periodStatus',
  'days', 'totalDays', 'amount', 'amountKhr', 'amountUsd',
  'principalAmt', 'salaryDeltaPct', 'newBaseSalaryUsd', 'variancePct',
  'varianceRatio', 'otMinutes', 'requestedOtMinutes', 'otHours',
  'includesNight2205', 'isNightWindow', 'leaveType', 'contractType',
  'effectiveDate', 'backdateDays', 'isStatutoryOverride',
  'hourUtc', 'dayOfWeekUtc', 'riskScore', 'headcount',
  'targetEntityType', 'moduleKey',
]);

const OPERATOR_ALIASES: Readonly<Record<string, string>> = {
  eq: 'eq', '=': 'eq',
  neq: 'neq', '!=': 'neq',
  in: 'in', notIn: 'notIn',
  gt: 'gt', '>': 'gt',
  gte: 'gte', '>=': 'gte',
  lt: 'lt', '<': 'lt',
  lte: 'lte', '<=': 'lte',
  between: 'between',
};

const MAX_CONDITION_DEPTH = 4;
const MAX_CONDITION_RULES = 32;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.+-Z]+)?$/;

function throwInvalidCondition(detail: string): never {
  throw new BadRequestException({
    type: 'https://docs.nexhr.io/problems/invalid-condition-rule',
    title: 'Invalid Condition Rule',
    code: 'INVALID_CONDITION_RULE',
    message: `INVALID_CONDITION_RULE: ${detail}`,
  });
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function isScalar(value: unknown): value is string | number | boolean | null {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= 256;
  return false;
}

function isComparable(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string' && ISO_DATE_RE.test(value)) {
    return Number.isFinite(Date.parse(value));
  }
  return false;
}

function normalizeOp(rawOp: string, field: string): string {
  const canonical = OPERATOR_ALIASES[rawOp];
  if (!canonical) {
    throwInvalidCondition(
      `Unsupported operator "${rawOp}" on field "${field}".`,
    );
  }
  return canonical;
}

function validateOpValue(field: string, rawOp: string, value: unknown): void {
  const op = normalizeOp(rawOp, field);
  if (op === 'eq' || op === 'neq') {
    if (!isScalar(value)) {
      throwInvalidCondition(`Operator "${rawOp}" on "${field}" requires a scalar value.`);
    }
    return;
  }
  if (op === 'in' || op === 'notIn') {
    if (!Array.isArray(value) || value.length === 0 || value.length > 100 || !value.every(isScalar)) {
      throwInvalidCondition(`Operator "${rawOp}" on "${field}" requires a non-empty scalar array.`);
    }
    return;
  }
  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    if (!isComparable(value)) {
      throwInvalidCondition(`Operator "${rawOp}" on "${field}" requires a number or ISO date.`);
    }
    return;
  }
  if (op === 'between') {
    if (
      !Array.isArray(value) ||
      value.length !== 2 ||
      !isComparable(value[0]) ||
      !isComparable(value[1]) ||
      typeof value[0] !== typeof value[1]
    ) {
      throwInvalidCondition(`Operator "between" on "${field}" requires [min, max].`);
    }
    const low = typeof value[0] === 'number' ? value[0] : Date.parse(value[0]);
    const high = typeof value[1] === 'number' ? value[1] : Date.parse(value[1]);
    if (low > high) {
      throwInvalidCondition(`Operator "between" on "${field}" requires min <= max.`);
    }
  }
}

function validateNode(node: unknown, depth: number, counter: { rules: number }): void {
  if (depth > MAX_CONDITION_DEPTH) {
    throwInvalidCondition(`Condition nesting exceeds depth ${MAX_CONDITION_DEPTH}.`);
  }
  if (!isPlainRecord(node)) {
    throwInvalidCondition('Condition node must be a plain object.');
  }
  const keys = Object.keys(node);
  if (keys.length === 0) return;

  if ('all' in node || 'any' in node) {
    for (const k of keys) {
      if (k !== 'all' && k !== 'any') {
        throwInvalidCondition(`Unexpected key "${k}" alongside combinator.`);
      }
      const children = node[k];
      if (!Array.isArray(children) || children.length === 0) {
        throwInvalidCondition(`Combinator "${k}" must be a non-empty array.`);
      }
      for (const child of children) {
        validateNode(child, depth + 1, counter);
      }
    }
    return;
  }

  if ('field' in node || 'op' in node || 'value' in node) {
    for (const k of keys) {
      if (k !== 'field' && k !== 'op' && k !== 'value') {
        throwInvalidCondition(`Unsupported predicate key "${k}".`);
      }
    }
    if (typeof node.field !== 'string' || !ALLOWED_CONDITION_KEYS.has(node.field)) {
      throwInvalidCondition(`Field "${String(node.field)}" is not allowlisted.`);
    }
    if (typeof node.op !== 'string' || !('value' in node)) {
      throwInvalidCondition(`Predicate on "${node.field}" requires "op" and "value".`);
    }
    counter.rules += 1;
    if (counter.rules > MAX_CONDITION_RULES) {
      throwInvalidCondition(`Condition rule count exceeds ${MAX_CONDITION_RULES}.`);
    }
    validateOpValue(node.field, node.op, node.value);
    return;
  }

  for (const [field, expr] of Object.entries(node)) {
    if (!ALLOWED_CONDITION_KEYS.has(field)) {
      throwInvalidCondition(`Condition key "${field}" is not allowlisted.`);
    }
    if (isPlainRecord(expr)) {
      const entries = Object.entries(expr);
      if (entries.length === 0) {
        throwInvalidCondition(`Empty operator map for "${field}".`);
      }
      for (const [op, val] of entries) {
        counter.rules += 1;
        if (counter.rules > MAX_CONDITION_RULES) {
          throwInvalidCondition(`Condition rule count exceeds ${MAX_CONDITION_RULES}.`);
        }
        validateOpValue(field, op, val);
      }
    } else if (isScalar(expr)) {
      counter.rules += 1;
      if (counter.rules > MAX_CONDITION_RULES) {
        throwInvalidCondition(`Condition rule count exceeds ${MAX_CONDITION_RULES}.`);
      }
    } else {
      throwInvalidCondition(`Unsupported condition value on "${field}".`);
    }
  }
}

export function validatePolicyConditionsJson(
  conditionsJson: Record<string, unknown> | null | undefined,
): void {
  if (conditionsJson === null || conditionsJson === undefined) return;
  assertNoPrototypePollution(conditionsJson, 'conditionsJson');
  validateNode(conditionsJson, 0, { rules: 0 });
}

function toComparableNumber(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'string') {
    if (ISO_DATE_RE.test(val)) {
      const parsed = Date.parse(val);
      return Number.isFinite(parsed) ? parsed : null;
    }
    const num = Number(val);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function evaluateSingleOp(actual: unknown, rawOp: string, expected: unknown): boolean {
  const op = OPERATOR_ALIASES[rawOp] ?? rawOp;
  switch (op) {
    case 'eq':
      return actual === expected || String(actual ?? '') === String(expected ?? '');
    case 'neq':
      return !(actual === expected || String(actual ?? '') === String(expected ?? ''));
    case 'in':
      return Array.isArray(expected) && expected.some((v) => v === actual || String(v) === String(actual));
    case 'notIn':
      return Array.isArray(expected) && !expected.some((v) => v === actual || String(v) === String(actual));
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const a = toComparableNumber(actual);
      const b = toComparableNumber(expected);
      if (a === null || b === null) return false;
      if (op === 'gt') return a > b;
      if (op === 'gte') return a >= b;
      if (op === 'lt') return a < b;
      return a <= b;
    }
    case 'between': {
      if (!Array.isArray(expected) || expected.length !== 2) return false;
      const a = toComparableNumber(actual);
      const low = toComparableNumber(expected[0]);
      const high = toComparableNumber(expected[1]);
      return a !== null && low !== null && high !== null && a >= low && a <= high;
    }
    default:
      return false;
  }
}

/**
 * Evaluates a validated `ApprovalPolicy.conditionsJson` tree against a runtime context.
 * Empty/null conditions always match (`true`).
 */
export function evaluatePolicyConditions(
  conditionsJson: Record<string, unknown> | null | undefined,
  context: Record<string, unknown> | null | undefined,
): boolean {
  if (!conditionsJson || Object.keys(conditionsJson).length === 0) {
    return true;
  }
  const ctx = context ?? {};

  if ('all' in conditionsJson && Array.isArray(conditionsJson.all)) {
    return conditionsJson.all.every((child) =>
      isPlainRecord(child) ? evaluatePolicyConditions(child, ctx) : false,
    );
  }
  if ('any' in conditionsJson && Array.isArray(conditionsJson.any)) {
    return conditionsJson.any.some((child) =>
      isPlainRecord(child) ? evaluatePolicyConditions(child, ctx) : false,
    );
  }
  if (
    typeof conditionsJson.field === 'string' &&
    typeof conditionsJson.op === 'string' &&
    'value' in conditionsJson
  ) {
    return evaluateSingleOp(
      ctx[conditionsJson.field],
      conditionsJson.op,
      conditionsJson.value,
    );
  }

  for (const [field, expr] of Object.entries(conditionsJson)) {
    const actual = ctx[field];
    if (isPlainRecord(expr)) {
      for (const [op, expected] of Object.entries(expr)) {
        if (!evaluateSingleOp(actual, op, expected)) {
          return false;
        }
      }
    } else if (!evaluateSingleOp(actual, 'eq', expr)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates that approval policy stages form a valid non-empty sequential/parallel DAG
 * without duplicate orders, non-positive quorums, or self-referential escalation loops.
 */
export function validateApprovalStagesList(
  stages: readonly ApprovalStageInputRecord[],
): void {
  if (!stages || stages.length === 0) {
    throw new BadRequestException(
      'Approval policy must define at least one stage.',
    );
  }
  const seenOrders = new Set<number>();
  for (const stage of stages) {
    if (!Number.isInteger(stage.stageOrder) || stage.stageOrder < 1) {
      throw new BadRequestException(
        `Invalid stageOrder "${stage.stageOrder}": must be a positive integer.`,
      );
    }
    if (seenOrders.has(stage.stageOrder)) {
      throw new BadRequestException(
        `Duplicate stageOrder ${stage.stageOrder} in approval policy.`,
      );
    }
    seenOrders.add(stage.stageOrder);

    if (!Number.isInteger(stage.quorum) || stage.quorum < 1) {
      throw new BadRequestException(
        `Invalid quorum "${stage.quorum}" at stage ${stage.stageOrder}.`,
      );
    }
    if (
      stage.escalateToRef &&
      stage.approverRef &&
      stage.escalateToRef.trim().toUpperCase() ===
        stage.approverRef.trim().toUpperCase()
    ) {
      throw new BadRequestException(
        `Self-referential escalation loop at stage ${stage.stageOrder}: escalateToRef cannot equal approverRef.`,
      );
    }
  }
}
