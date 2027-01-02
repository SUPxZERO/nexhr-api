import {
  getActionNode,
  type ActionNode,
  type PiiPrivacyTier,
} from '../registry';
import type {
  ActorPiiClearance,
  ApprovalDiffItem,
} from './approval-registry.types';

export const REDACTED_SENSITIVE_MARKER = '[REDACTED_SENSITIVE]' as const;

const FORBIDDEN_PROTO_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Default Sensitive PII & secret keys always stripped from plaintext
 * `ChangeRequest.beforeJson`, `proposedJson`, `diffJson`, `stepsSnapshot`,
 * `WormAuditLog.beforeAfterJson`, and Telegram payloads (ADM-15).
 */
export const DEFAULT_SENSITIVE_FIELD_KEYS: readonly string[] = [
  'baseSalary',
  'baseSalaryUsd',
  'baseSalaryEnc',
  'grossPay',
  'grossPayEnc',
  'netPay',
  'netPayEnc',
  'priorFdcGrossWagesTotal',
  'opening6mWageHistory',
  'principalAmt',
  'remainingAmt',
  'bankCode',
  'bankAccount',
  'bankAccountEnc',
  'nationalId',
  'nationalIdEnc',
  'nssfId',
  'candidatePiiEnc',
  'selfieObjectKey',
  'botToken',
  'botTokenEnc',
  'webhookSecret',
  'totpSecret',
  'totpSecretEnc',
  'passwordHash',
  'secretHash',
  'devicePin',
];

const COMPENSATION_KEYS = new Set(
  [
    'baseSalary',
    'baseSalaryUsd',
    'baseSalaryEnc',
    'grossPay',
    'grossPayEnc',
    'netPay',
    'netPayEnc',
    'priorFdcGrossWagesTotal',
    'opening6mWageHistory',
    'principalAmt',
    'remainingAmt',
  ].map((k) => normalizeFieldName(k)),
);

const IDENTITY_BANK_KEYS = new Set(
  [
    'bankCode',
    'bankAccount',
    'bankAccountEnc',
    'nationalId',
    'nationalIdEnc',
    'nssfId',
    'candidatePiiEnc',
    'selfieObjectKey',
    'botToken',
    'botTokenEnc',
    'webhookSecret',
    'totpSecret',
    'totpSecretEnc',
    'passwordHash',
    'secretHash',
    'devicePin',
  ].map((k) => normalizeFieldName(k)),
);

export interface SensitivePayloadBag {
  readonly before: Record<string, unknown>;
  readonly proposed: Record<string, unknown>;
  readonly redactedPaths: readonly string[];
}

export interface RedactedPayloadResult {
  readonly safeBefore: Record<string, unknown> | null;
  readonly safeProposed: Record<string, unknown> | null;
  readonly safeDiff: readonly ApprovalDiffItem[];
  readonly sensitiveBag: SensitivePayloadBag | null;
  readonly hasRedactedFields: boolean;
}

function normalizeFieldName(name: string): string {
  return name.replaceAll('_', '').toLowerCase();
}

function resolveActionNode(
  actionIdOrNode?: string | ActionNode,
): ActionNode | undefined {
  if (!actionIdOrNode) {
    return undefined;
  }
  return typeof actionIdOrNode === 'string'
    ? getActionNode(actionIdOrNode)
    : actionIdOrNode;
}

/**
 * Returns normalized sensitive key lookup merging `DEFAULT_SENSITIVE_FIELD_KEYS`,
 * `ActionNode.approval.sensitiveFields`, and any caller-supplied `extraKeys`.
 */
export function collectSensitiveKeysForAction(
  actionIdOrNode?: string | ActionNode,
  extraKeys?: readonly string[],
): ReadonlySet<string> {
  const node = resolveActionNode(actionIdOrNode);
  const set = new Set<string>();
  for (const key of DEFAULT_SENSITIVE_FIELD_KEYS) {
    set.add(normalizeFieldName(key));
  }
  for (const key of node?.approval.sensitiveFields ?? []) {
    set.add(normalizeFieldName(key));
  }
  for (const key of extraKeys ?? []) {
    set.add(normalizeFieldName(key));
  }
  return set;
}

export function classifyFieldPiiTier(
  fieldPath: string,
  actionIdOrNode?: string | ActionNode,
): PiiPrivacyTier {
  const leaf = fieldPath.split('.').pop() ?? fieldPath;
  const norm = normalizeFieldName(leaf);
  if (COMPENSATION_KEYS.has(norm)) {
    return 'COMPENSATION_PAYROLL';
  }
  if (IDENTITY_BANK_KEYS.has(norm)) {
    return 'IDENTITY_BANKING';
  }
  const node = resolveActionNode(actionIdOrNode);
  return node?.piiTier ?? 'BASIC_DIRECTORY';
}

export function canClearanceDecryptPiiTier(
  tier: PiiPrivacyTier,
  clearance: ActorPiiClearance,
): boolean {
  if (tier === 'BASIC_DIRECTORY') {
    return true;
  }
  if (tier === 'IDENTITY_BANKING') {
    return clearance.hasIdentityBankingPii === true;
  }
  return clearance.hasCompensationPayrollPii === true;
}

function redactRecordDeep(
  input: Record<string, unknown>,
  sensitiveKeys: ReadonlySet<string>,
  extracted: Record<string, unknown>,
  redactedPaths: Set<string>,
  prefix = '',
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      continue;
    }
    const path = prefix ? `${prefix}.${key}` : key;
    if (sensitiveKeys.has(normalizeFieldName(key))) {
      if (value !== undefined && value !== null) {
        extracted[path] = value;
        redactedPaths.add(path);
        safe[key] = REDACTED_SENSITIVE_MARKER;
      } else {
        safe[key] = value;
      }
      continue;
    }
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date)
    ) {
      safe[key] = redactRecordDeep(
        value as Record<string, unknown>,
        sensitiveKeys,
        extracted,
        redactedPaths,
        path,
      );
    } else if (Array.isArray(value)) {
      safe[key] = value.map((item, idx) =>
        item !== null &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        !(item instanceof Date)
          ? redactRecordDeep(
              item as Record<string, unknown>,
              sensitiveKeys,
              extracted,
              redactedPaths,
              `${path}[${idx}]`,
            )
          : item,
      );
    } else {
      safe[key] = value;
    }
  }
  return safe;
}

/**
 * Strips all Sensitive PII & secret fields from `before`, `proposed`, and `diff`
 * without mutating inputs, placing originals into `sensitiveBag` for AAD-bound
 * AES-256-GCM encryption (`ChangeRequest.sensitivePayloadEnc`).
 */
export function redactSensitivePayload(params: {
  readonly actionIdOrNode?: string | ActionNode;
  readonly before?: Record<string, unknown> | null;
  readonly proposed?: Record<string, unknown> | null;
  readonly diff?: readonly ApprovalDiffItem[];
  readonly extraSensitiveKeys?: readonly string[];
}): RedactedPayloadResult {
  const sensitiveKeys = collectSensitiveKeysForAction(
    params.actionIdOrNode,
    params.extraSensitiveKeys,
  );
  const bagBefore: Record<string, unknown> = {};
  const bagProposed: Record<string, unknown> = {};
  const redactedPaths = new Set<string>();

  const safeBefore = params.before
    ? redactRecordDeep(params.before, sensitiveKeys, bagBefore, redactedPaths)
    : null;
  const safeProposed = params.proposed
    ? redactRecordDeep(
        params.proposed,
        sensitiveKeys,
        bagProposed,
        redactedPaths,
      )
    : null;

  const safeDiff: ApprovalDiffItem[] = (params.diff ?? []).map((item) => {
    const leaf = item.field.split('.').pop() ?? item.field;
    const isSensitive = sensitiveKeys.has(normalizeFieldName(leaf));
    if (!isSensitive) {
      return { ...item };
    }
    if (item.before !== undefined && item.before !== null) {
      bagBefore[item.field] = item.before;
    }
    if (item.after !== undefined && item.after !== null) {
      bagProposed[item.field] = item.after;
    }
    redactedPaths.add(item.field);
    return {
      ...item,
      before:
        item.before === null || item.before === undefined
          ? item.before
          : REDACTED_SENSITIVE_MARKER,
      after:
        item.after === null || item.after === undefined
          ? item.after
          : REDACTED_SENSITIVE_MARKER,
      redacted: true,
      requiredPiiTier:
        item.requiredPiiTier ??
        classifyFieldPiiTier(item.field, params.actionIdOrNode),
    };
  });

  const sortedPaths = [...redactedPaths].sort((a, b) => a.localeCompare(b));
  const hasRedactedFields = sortedPaths.length > 0;

  return {
    safeBefore,
    safeProposed,
    safeDiff,
    sensitiveBag: hasRedactedFields
      ? {
          before: bagBefore,
          proposed: bagProposed,
          redactedPaths: sortedPaths,
        }
      : null,
    hasRedactedFields,
  };
}

/**
 * Strips all sensitive fields from Telegram summary payloads so chat cards
 * never transmit plaintext salaries, bank accounts, National IDs, or tokens.
 */
export function sanitizeTelegramApprovalSummary(
  summary: Record<string, unknown>,
  actionIdOrNode?: string | ActionNode,
): Record<string, unknown> {
  const sensitiveKeys = collectSensitiveKeysForAction(actionIdOrNode);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(summary)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      continue;
    }
    if (sensitiveKeys.has(normalizeFieldName(key))) {
      continue;
    }
    if (
      value !== null &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date)
    ) {
      out[key] = sanitizeTelegramApprovalSummary(
        value as Record<string, unknown>,
        actionIdOrNode,
      );
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Selectively restores redacted diff items ONLY when the reviewing approver
 * holds the required ADM-15 PII tier in `actorClearance`.
 */
export function rehydrateReviewDiff(
  safeDiff: readonly ApprovalDiffItem[],
  decryptedBag: SensitivePayloadBag | null,
  actorClearance: ActorPiiClearance,
  actionIdOrNode?: string | ActionNode,
): readonly ApprovalDiffItem[] {
  return safeDiff.map((item) => {
    if (!item.redacted) {
      return item;
    }
    const requiredTier =
      item.requiredPiiTier ??
      classifyFieldPiiTier(item.field, actionIdOrNode);
    if (
      !decryptedBag ||
      !canClearanceDecryptPiiTier(requiredTier, actorClearance)
    ) {
      return {
        ...item,
        before:
          item.before === null || item.before === undefined
            ? item.before
            : REDACTED_SENSITIVE_MARKER,
        after:
          item.after === null || item.after === undefined
            ? item.after
            : REDACTED_SENSITIVE_MARKER,
        redacted: true,
        requiredPiiTier: requiredTier,
      };
    }

    const restoredBefore = Object.prototype.hasOwnProperty.call(
      decryptedBag.before,
      item.field,
    )
      ? decryptedBag.before[item.field]
      : item.before;
    const restoredAfter = Object.prototype.hasOwnProperty.call(
      decryptedBag.proposed,
      item.field,
    )
      ? decryptedBag.proposed[item.field]
      : item.after;

    return {
      ...item,
      before: restoredBefore,
      after: restoredAfter,
      redacted: false,
      requiredPiiTier: requiredTier,
    };
  });
}
