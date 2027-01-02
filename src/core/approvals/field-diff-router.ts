/**
 * V1 Field-Diff Sub-Action Router for Universal Maker-Checker Approvals.
 *
 * Inspects exact changed fields between `beforeSnapshot` and `proposedPatch`
 * on multi-field mutation endpoints (`core-hr.employees.update`,
 * `core-hr.contracts.update`, `core-hr.contracts.create`) so gating high-risk
 * sub-actions (`salary`, `bank`, `identity`) NEVER blocks routine edits
 * (`phone`, `address`, `fullNameEn`, `departmentId`) and unchanged echoed
 * values NEVER trigger false-positive approval prompts.
 */

export type FieldDiffGroupKey = 'salary' | 'bank' | 'identity';

export interface FieldDiffGroupRule {
  readonly group: FieldDiffGroupKey;
  readonly targetActionId: string;
  readonly fields: readonly string[];
}

export interface FieldDiffRouteResult {
  readonly baseActionId: string;
  readonly changedFields: readonly string[];
  readonly matchedGroups: readonly FieldDiffGroupKey[];
  readonly fieldChangesByGroup: Readonly<Record<string, readonly string[]>>;
  readonly routineChangedFields: readonly string[];
  readonly resolvedActionIds: readonly string[];
  readonly hasRoutineOnlyChanges: boolean;
}

const IGNORED_PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const SALARY_GROUP_RULE: FieldDiffGroupRule = {
  group: 'salary',
  targetActionId: 'core-hr.contracts.salary.update',
  fields: [
    'baseSalary',
    'baseSalaryUsd',
    'baseSalaryEnc',
    'salaryCurrency',
    'payBasis',
    'opening6mWageHistory',
    'priorFdcGrossWagesTotal',
  ],
};

const BANK_GROUP_RULE: FieldDiffGroupRule = {
  group: 'bank',
  targetActionId: 'core-hr.employees.bank.update',
  fields: ['bankCode', 'bankAccount', 'bankAccountEnc'],
};

const IDENTITY_GROUP_RULE: FieldDiffGroupRule = {
  group: 'identity',
  targetActionId: 'core-hr.employees.identity.update',
  fields: [
    'nationalId',
    'nationalIdEnc',
    'nssfId',
    'dependentsCount',
    'residencyStatus',
  ],
};

export const FIELD_DIFF_ROUTING_RULES: Readonly<
  Record<string, readonly FieldDiffGroupRule[]>
> = {
  'core-hr.employees.update': [
    BANK_GROUP_RULE,
    IDENTITY_GROUP_RULE,
    SALARY_GROUP_RULE,
  ],
  'core-hr.contracts.update': [SALARY_GROUP_RULE],
  'core-hr.contracts.create': [SALARY_GROUP_RULE],
};

function normalizeKey(key: string): string {
  return key.replaceAll('_', '').toLowerCase();
}

function deepEqualValues(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) {
    return true;
  }
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object'
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualValues(a[i], b[i])) {
        return false;
      }
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA).filter((k) => !IGNORED_PROTOTYPE_KEYS.has(k));
  const keysB = Object.keys(objB).filter((k) => !IGNORED_PROTOTYPE_KEYS.has(k));
  if (keysA.length !== keysB.length) {
    return false;
  }
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) {
      return false;
    }
    if (!deepEqualValues(objA[key], objB[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Returns the exact top-level field keys in `proposedPatch` whose value
 * genuinely differs from `beforeSnapshot` (ignoring `undefined` patch keys).
 */
export function computeChangedFields(
  beforeSnapshot: Record<string, unknown> | null | undefined,
  proposedPatch: Record<string, unknown> | null | undefined,
): readonly string[] {
  if (!proposedPatch || typeof proposedPatch !== 'object') {
    return [];
  }
  const before = beforeSnapshot ?? {};
  const changed: string[] = [];

  for (const key of Object.keys(proposedPatch)) {
    if (IGNORED_PROTOTYPE_KEYS.has(key)) {
      continue;
    }
    const nextVal = proposedPatch[key];
    if (nextVal === undefined) {
      continue;
    }
    const prevVal = Object.prototype.hasOwnProperty.call(before, key)
      ? before[key]
      : undefined;
    if (!deepEqualValues(prevVal, nextVal)) {
      changed.push(key);
    }
  }

  return changed.sort((a, b) => a.localeCompare(b));
}

/**
 * Resolves exact sub-action IDs for a multi-field mutation based on what
 * actually changed in `proposedPatch` vs `beforeSnapshot`.
 */
export function routeFieldDiffActions(params: {
  readonly baseActionId: string;
  readonly beforeSnapshot: Record<string, unknown> | null | undefined;
  readonly proposedPatch: Record<string, unknown> | null | undefined;
  readonly customRules?: readonly FieldDiffGroupRule[];
}): FieldDiffRouteResult {
  const baseActionId = params.baseActionId.trim();
  const changedFields = computeChangedFields(
    params.beforeSnapshot,
    params.proposedPatch,
  );
  const rules =
    params.customRules ?? FIELD_DIFF_ROUTING_RULES[baseActionId] ?? [];

  if (changedFields.length === 0 || rules.length === 0) {
    return {
      baseActionId,
      changedFields,
      matchedGroups: [],
      fieldChangesByGroup: {},
      routineChangedFields: changedFields,
      resolvedActionIds: [baseActionId],
      hasRoutineOnlyChanges: true,
    };
  }

  const normalizedRuleLookup = new Map<string, FieldDiffGroupRule>();
  for (const rule of rules) {
    for (const field of rule.fields) {
      normalizedRuleLookup.set(normalizeKey(field), rule);
    }
  }

  const matchedGroupSet = new Set<FieldDiffGroupKey>();
  const resolvedActionSet = new Set<string>();
  const fieldChangesByGroup: Record<string, string[]> = {};
  const routineChangedFields: string[] = [];

  for (const field of changedFields) {
    const matchedRule = normalizedRuleLookup.get(normalizeKey(field));
    if (matchedRule) {
      matchedGroupSet.add(matchedRule.group);
      resolvedActionSet.add(matchedRule.targetActionId);
      const bucket = fieldChangesByGroup[matchedRule.group] ?? [];
      bucket.push(field);
      fieldChangesByGroup[matchedRule.group] = bucket;
    } else {
      routineChangedFields.push(field);
    }
  }

  if (resolvedActionSet.size === 0) {
    return {
      baseActionId,
      changedFields,
      matchedGroups: [],
      fieldChangesByGroup: {},
      routineChangedFields,
      resolvedActionIds: [baseActionId],
      hasRoutineOnlyChanges: true,
    };
  }

  // If routine fields ALSO changed alongside sensitive sub-action fields, include
  // `baseActionId` too so a tenant gating routine updates evaluates both cleanly;
  // if ONLY sensitive sub-action fields changed, route exclusively to the sub-actions!
  if (routineChangedFields.length > 0) {
    resolvedActionSet.add(baseActionId);
  }

  return {
    baseActionId,
    changedFields,
    matchedGroups: [...matchedGroupSet],
    fieldChangesByGroup,
    routineChangedFields,
    resolvedActionIds: [...resolvedActionSet],
    hasRoutineOnlyChanges: false,
  };
}
