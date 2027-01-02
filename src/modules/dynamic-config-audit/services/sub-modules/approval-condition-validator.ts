import { BadRequestException } from '@nestjs/common';
import { assertNoPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import type {
  ApprovalDelegationRecord,
  ApprovalPolicyRecord,
  ApprovalStageRecord,
  ApprovalWorkflowInstanceRecord,
  RuleModuleKeyValue,
  StageModeValue,
  WorkflowDagRecord,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

export const ALLOWED_APPROVAL_CONDITION_KEYS: ReadonlySet<string> = new Set([
  'actorId', 'creatorId', 'ownerId', 'requesterId', 'subjectUserId',
  'branchId', 'departmentId', 'status', 'periodStatus',
  'days', 'totalDays', 'amount', 'amountKhr', 'amountUsd', 'varianceRatio',
  'otMinutes', 'otHours', 'includesNight2205', 'leaveType', 'contractType',
  'effectiveDate', 'backdateDays', 'isStatutoryOverride',
  'hourUtc', 'dayOfWeekUtc', 'riskScore', 'headcount',
  'targetEntityType', 'moduleKey',
]);

export const ALLOWED_APPROVAL_CONDITION_OPERATORS: ReadonlySet<string> =
  new Set(['eq', 'neq', 'in', 'notIn', 'gt', 'gte', 'lt', 'lte', 'between']);

const MAX_CONDITION_DEPTH = 4;
const MAX_CONDITION_RULES = 32;
const ISO_DATE_LIKE_RE = /^\d{4}-\d{2}-\d{2}(?:T[\d:.+-Z]+)?$/;

function throwInvalidConditionRule(detail: string): never {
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

function isScalarConditionValue(
  value: unknown,
): value is string | number | boolean | null {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string') return value.length <= 256;
  return false;
}

function isComparableValue(value: unknown): value is number | string {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string' && ISO_DATE_LIKE_RE.test(value)) {
    return Number.isFinite(Date.parse(value));
  }
  return false;
}

function validateOperatorValue(
  field: string,
  op: string,
  value: unknown,
): void {
  if (!ALLOWED_APPROVAL_CONDITION_OPERATORS.has(op)) {
    throwInvalidConditionRule(
      `Operator "${op}" on field "${field}" is not in the allowed operator set (${Array.from(ALLOWED_APPROVAL_CONDITION_OPERATORS).join(', ')}).`,
    );
  }

  switch (op) {
    case 'eq':
    case 'neq': {
      if (!isScalarConditionValue(value)) {
        throwInvalidConditionRule(
          `Operator "${op}" on field "${field}" requires a finite scalar value (string, number, boolean, or null).`,
        );
      }
      return;
    }
    case 'in':
    case 'notIn': {
      if (
        !Array.isArray(value) ||
        value.length === 0 ||
        value.length > 100 ||
        !value.every((entry) => isScalarConditionValue(entry))
      ) {
        throwInvalidConditionRule(
          `Operator "${op}" on field "${field}" requires a non-empty array (<= 100) of scalar values.`,
        );
      }
      return;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (!isComparableValue(value)) {
        throwInvalidConditionRule(
          `Operator "${op}" on field "${field}" requires a finite number or ISO-8601 date string.`,
        );
      }
      return;
    }
    case 'between': {
      if (
        !Array.isArray(value) ||
        value.length !== 2 ||
        !isComparableValue(value[0]) ||
        !isComparableValue(value[1]) ||
        typeof value[0] !== typeof value[1]
      ) {
        throwInvalidConditionRule(
          `Operator "between" on field "${field}" requires a [min, max] pair of matching finite numbers or ISO-8601 date strings.`,
        );
      }
      const low =
        typeof value[0] === 'number' ? value[0] : Date.parse(value[0]);
      const high =
        typeof value[1] === 'number' ? value[1] : Date.parse(value[1]);
      if (low > high) {
        throwInvalidConditionRule(
          `Operator "between" on field "${field}" requires min <= max.`,
        );
      }
      return;
    }
  }
}

function validateConditionNode(
  node: unknown,
  depth: number,
  counter: { rules: number },
): void {
  if (depth > MAX_CONDITION_DEPTH) {
    throwInvalidConditionRule(
      `Condition nesting exceeds maximum allowed depth of ${MAX_CONDITION_DEPTH}.`,
    );
  }
  if (!isPlainRecord(node)) {
    throwInvalidConditionRule('Condition node must be a plain JSON object.');
  }

  const keys = Object.keys(node);
  if (keys.length === 0) {
    return;
  }

  // Combinator node: { all: [...] } or { any: [...] }
  if ('all' in node || 'any' in node) {
    for (const k of keys) {
      if (k !== 'all' && k !== 'any') {
        throwInvalidConditionRule(
          `Combinator object may only contain "all" or "any" keys; found unexpected key "${k}".`,
        );
      }
      const children = node[k];
      if (!Array.isArray(children) || children.length === 0) {
        throwInvalidConditionRule(
          `Combinator "${k}" must be a non-empty array of condition nodes.`,
        );
      }
      for (const child of children) {
        validateConditionNode(child, depth + 1, counter);
      }
    }
    return;
  }

  // Explicit leaf predicate: { field, op, value }
  if ('field' in node || 'op' in node || 'value' in node) {
    for (const k of keys) {
      if (k !== 'field' && k !== 'op' && k !== 'value') {
        throwInvalidConditionRule(
          `Condition leaf predicate contains unsupported key "${k}".`,
        );
      }
    }
    if (
      typeof node.field !== 'string' ||
      !ALLOWED_APPROVAL_CONDITION_KEYS.has(node.field)
    ) {
      throwInvalidConditionRule(
        `Condition field "${String(node.field)}" is not in the allowlist.`,
      );
    }
    if (typeof node.op !== 'string') {
      throwInvalidConditionRule(
        `Condition operator on field "${node.field}" must be a string.`,
      );
    }
    if (!('value' in node)) {
      throwInvalidConditionRule(
        `Condition leaf predicate for field "${node.field}" must include "value".`,
      );
    }
    counter.rules += 1;
    if (counter.rules > MAX_CONDITION_RULES) {
      throwInvalidConditionRule(
        `Condition policy exceeds maximum of ${MAX_CONDITION_RULES} predicates.`,
      );
    }
    validateOperatorValue(node.field, node.op, node.value);
    return;
  }

  // Shorthand field map: { days: { gte: 3 }, leaveType: 'ANNUAL' }
  for (const [field, expr] of Object.entries(node)) {
    if (!ALLOWED_APPROVAL_CONDITION_KEYS.has(field)) {
      throwInvalidConditionRule(
        `Condition key "${field}" is not in the allowlist.`,
      );
    }
    if (isPlainRecord(expr)) {
      const opEntries = Object.entries(expr);
      if (opEntries.length === 0) {
        throwInvalidConditionRule(
          `Condition operator object for field "${field}" must not be empty.`,
        );
      }
      for (const [op, opValue] of opEntries) {
        counter.rules += 1;
        if (counter.rules > MAX_CONDITION_RULES) {
          throwInvalidConditionRule(
            `Condition policy exceeds maximum of ${MAX_CONDITION_RULES} predicates.`,
          );
        }
        validateOperatorValue(field, op, opValue);
      }
    } else if (isScalarConditionValue(expr)) {
      counter.rules += 1;
      if (counter.rules > MAX_CONDITION_RULES) {
        throwInvalidConditionRule(
          `Condition policy exceeds maximum of ${MAX_CONDITION_RULES} predicates.`,
        );
      }
    } else {
      throwInvalidConditionRule(
        `Condition value for field "${field}" must be a scalar or allowlisted operator map.`,
      );
    }
  }
}

export function validateApprovalPolicyConditions(
  conditionsJson: Record<string, unknown> | null | undefined,
): void {
  if (conditionsJson === null || conditionsJson === undefined) {
    return;
  }
  assertNoPrototypePollution(conditionsJson, 'conditionsJson');
  validateConditionNode(conditionsJson, 0, { rules: 0 });
}

const VALID_STAGE_MODES: ReadonlySet<string> = new Set([
  'SEQ',
  'PAR_ALL',
  'PAR_ANY',
]);

/**
 * Reconstructs an immutable WorkflowDagRecord directly from a workflow instance's
 * frozen `stepsSnapshot.stages` payload. Returns `null` ONLY for legacy pre-0009 rows
 * where `stepsSnapshot` is null or lacks a frozen `stages` array.
 */
export function extractFrozenDagFromStepsSnapshot(
  instance: ApprovalWorkflowInstanceRecord,
  activeDelegations: ApprovalDelegationRecord[] = [],
): WorkflowDagRecord | null {
  const snap = instance.stepsSnapshot;
  if (!snap || typeof snap !== 'object' || Array.isArray(snap)) {
    return null;
  }

  const rawStages = snap.stages;
  if (!Array.isArray(rawStages) || rawStages.length === 0) {
    return null;
  }

  const resolvedActionKey =
    instance.actionKey ??
    (typeof snap.actionKey === 'string' && snap.actionKey.trim().length > 0
      ? snap.actionKey.trim()
      : instance.targetEntityType);

  const resolvedPolicyId =
    instance.policyId ??
    (typeof snap.policyId === 'string' && snap.policyId.trim().length > 0
      ? snap.policyId.trim()
      : `frozen:${instance.workflowId}`);

  const resolvedPolicyVersion =
    instance.policyVersion ??
    (typeof snap.policyVersion === 'number' &&
    Number.isInteger(snap.policyVersion)
      ? snap.policyVersion
      : 1);

  const stages: ApprovalStageRecord[] = [];
  for (let idx = 0; idx < rawStages.length; idx += 1) {
    const item = rawStages[idx];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return null;
    }
    const rec = item as Record<string, unknown>;
    const stageOrder = Number(rec.stageOrder);
    const quorum = Number(rec.quorum ?? 1);
    const modeRaw = String(rec.mode ?? 'SEQ');
    const approverType =
      typeof rec.approverType === 'string' ? rec.approverType : '';
    const approverRef =
      typeof rec.approverRef === 'string' ? rec.approverRef : '';

    if (
      !Number.isInteger(stageOrder) ||
      stageOrder < 1 ||
      !Number.isInteger(quorum) ||
      quorum < 1 ||
      !VALID_STAGE_MODES.has(modeRaw) ||
      !approverType.trim() ||
      !approverRef.trim()
    ) {
      return null;
    }

    stages.push({
      stageId:
        typeof rec.stageId === 'string' && rec.stageId.trim()
          ? rec.stageId
          : `frozen-stage-${stageOrder}`,
      tenantId:
        typeof rec.tenantId === 'string' && rec.tenantId.trim()
          ? rec.tenantId
          : instance.tenantId,
      policyId:
        typeof rec.policyId === 'string' && rec.policyId.trim()
          ? rec.policyId
          : resolvedPolicyId,
      stageOrder,
      mode: modeRaw as StageModeValue,
      quorum,
      approverType,
      approverRef,
      slaHours:
        typeof rec.slaHours === 'number' && Number.isFinite(rec.slaHours)
          ? rec.slaHours
          : 24,
      escalateToRef:
        typeof rec.escalateToRef === 'string' ? rec.escalateToRef : null,
      allowInlineEdit: Boolean(rec.allowInlineEdit),
    });
  }

  const conditionsJson =
    snap.conditionsJson &&
    typeof snap.conditionsJson === 'object' &&
    !Array.isArray(snap.conditionsJson)
      ? (snap.conditionsJson as Record<string, unknown>)
      : null;

  const policy: ApprovalPolicyRecord = {
    policyId: resolvedPolicyId,
    tenantId: instance.tenantId,
    actionKey: resolvedActionKey,
    requireApproval:
      typeof snap.requireApproval === 'boolean' ? snap.requireApproval : true,
    allowTelegramTap: Boolean(snap.allowTelegramTap),
    requireStepUpMfa: Boolean(snap.requireStepUpMfa),
    conditionsJson,
    priority:
      typeof snap.priority === 'number' && Number.isFinite(snap.priority)
        ? snap.priority
        : 100,
    validFrom: instance.createdAt,
    validTo: null,
    version: resolvedPolicyVersion,
  };

  return {
    policy,
    stages,
    activeDelegations,
  };
}

// ============================================================================
// Cambodia Labor Law Statutory Floor Enforcement (Server-Side Governance)
// ============================================================================

const STATUTORY_FLOOR_MODULES: ReadonlySet<string> = new Set([
  'ATTENDANCE_LEAVE',
  'LEAVE_POLICY',
  'PAYROLL',
  'PAYROLL_COMPLIANCE',
]);

export interface StatutoryFloorViolation {
  field: string;
  actual: unknown;
  required: string;
  lawRef: string;
}

const NIGHT_WINDOW_START_KEYS = new Set([
  'nightWindowStart',
  'night_window_start',
]);
const NIGHT_WINDOW_END_KEYS = new Set(['nightWindowEnd', 'night_window_end']);
const NIGHT_WINDOW_COMBINED_KEYS = new Set(['night_window', 'nightWindow']);
const DAY_OT_KEYS = new Set([
  'dayOtMultiplier',
  'weekdayDayOtMultiplier',
  'day_ot',
  'day_ot_multiplier',
  'otRate',
]);
const NIGHT_OT_KEYS = new Set([
  'nightOtMultiplier',
  'night_ot_22_05',
  'night_ot_multiplier',
]);
const ANNUAL_LEAVE_KEYS = new Set([
  'annualLeaveDaysPerYear',
  'annualLeaveQuotaDays',
  'annual_leave_days_per_year',
  'annual_leave_days',
]);
const MATERNITY_LEAVE_KEYS = new Set([
  'maternityDays',
  'maternityLeaveDays',
  'maternity_leave_days',
  'maternity_days',
]);

function collectStatutoryFloorViolations(
  obj: Record<string, unknown>,
  pathPrefix: string,
  depth: number,
  violations: StatutoryFloorViolation[],
): void {
  if (depth > 4) return;

  for (const [key, val] of Object.entries(obj)) {
    if (val === undefined || val === null) continue;
    const fieldPath = pathPrefix ? `${pathPrefix}.${key}` : key;

    if (NIGHT_WINDOW_START_KEYS.has(key)) {
      if (typeof val !== 'string' || val.trim() !== '22:00') {
        violations.push({
          field: fieldPath,
          actual: val,
          required: "=== '22:00'",
          lawRef: 'Cambodia Labor Law Art. 144 (Night work starts 22:00)',
        });
      }
      continue;
    }

    if (NIGHT_WINDOW_END_KEYS.has(key)) {
      if (typeof val !== 'string' || val.trim() !== '05:00') {
        violations.push({
          field: fieldPath,
          actual: val,
          required: "=== '05:00'",
          lawRef: 'Cambodia Labor Law Art. 144 (Night work ends 05:00)',
        });
      }
      continue;
    }

    if (NIGHT_WINDOW_COMBINED_KEYS.has(key)) {
      if (typeof val !== 'string' || val.trim() !== '22:00-05:00') {
        violations.push({
          field: fieldPath,
          actual: val,
          required: "=== '22:00-05:00'",
          lawRef: 'Cambodia Labor Law Art. 144 (Night work window 22:00-05:00)',
        });
      }
      continue;
    }

    if (DAY_OT_KEYS.has(key)) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 1.5) {
        violations.push({
          field: fieldPath,
          actual: val,
          required: '>= 1.5',
          lawRef: 'Cambodia Labor Law Art. 139 (Daytime OT >= 150%)',
        });
      }
      continue;
    }

    if (NIGHT_OT_KEYS.has(key)) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 2.0) {
        violations.push({
          field: fieldPath,
          actual: val,
          required: '>= 2.0',
          lawRef: 'Cambodia Labor Law Art. 139/144 (Night OT 22:00-05:00 >= 200%)',
        });
      }
      continue;
    }

    if (ANNUAL_LEAVE_KEYS.has(key)) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 18) {
        violations.push({
          field: fieldPath,
          actual: val,
          required: '>= 18',
          lawRef: 'Cambodia Labor Law Art. 166 (Annual leave >= 18 days/year)',
        });
      }
      continue;
    }

    if (MATERNITY_LEAVE_KEYS.has(key)) {
      if (typeof val !== 'number' || !Number.isFinite(val) || val < 90) {
        violations.push({
          field: fieldPath,
          actual: val,
          required: '>= 90',
          lawRef: 'Cambodia Labor Law Art. 182 (Maternity leave >= 90 days)',
        });
      }
      continue;
    }

    if (isPlainRecord(val)) {
      collectStatutoryFloorViolations(val, fieldPath, depth + 1, violations);
    }
  }
}

export function validateCambodiaStatutoryFloors(
  moduleKey: RuleModuleKeyValue | string,
  proposedPayload: Record<string, unknown>,
  isStatutoryOverride: boolean,
  overrideJustification?: string | null,
): void {
  if (!STATUTORY_FLOOR_MODULES.has(String(moduleKey).trim().toUpperCase())) {
    return;
  }

  const violations: StatutoryFloorViolation[] = [];
  collectStatutoryFloorViolations(proposedPayload, '', 0, violations);

  if (violations.length === 0) {
    return;
  }

  const hasValidWaiver =
    isStatutoryOverride === true &&
    typeof overrideJustification === 'string' &&
    overrideJustification.trim().length > 0;

  if (hasValidWaiver) {
    return;
  }

  const summary = violations
    .map((v) => `${v.field}=${JSON.stringify(v.actual)} (requires ${v.required})`)
    .join('; ');

  throw new BadRequestException({
    type: 'https://docs.nexhr.io/problems/statutory-floor-violation',
    title: 'Statutory Floor Violation',
    code: 'STATUTORY_FLOOR_VIOLATION',
    message: `STATUTORY_FLOOR_VIOLATION: Cambodia statutory floor check failed for ${moduleKey}: ${summary}. Set isStatutoryOverride=true with a non-empty overrideJustification to record a governed waiver.`,
    violations,
  });
}
