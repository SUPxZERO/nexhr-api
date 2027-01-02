import {
  ALLOWLISTED_MERGE_TOKENS,
  ALLOWLISTED_MERGE_TOKEN_SET,
  type AllowlistedMergeTokenKey,
  type DocumentBodyBlock,
  type InterpolatedBodyBlock,
  type MergeTokenContext,
} from './document-template.types';

/**
 * Pure zero-`eval` merge-token interpolator & Typst anti-injection sanitizer (CWE-94).
 * Strips/rejects raw Typst directives (`#read`, `#include`, `#import`, `#eval`, etc.)
 * and guarantees ONLY allowlisted `{{...}}` tokens resolve.
 */

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
const MERGE_TOKEN_RE = /\{\{\s*([A-Za-z0-9_.-]{1,80})\s*\}\}/g;
const TYPST_DANGEROUS_DIRECTIVE_RE =
  /#\s*(?:read|include|import|eval|plugin|sys|bytes|csv|json|toml|xml|yaml|image|cbor|let|set|show)\b(?:\s*\([^()]*\))?/gi;
const FORBIDDEN_TOKEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export interface TokenInterpolationResult {
  readonly text: string;
  readonly replacedTokens: readonly string[];
  readonly strippedUnknownTokens: readonly string[];
  readonly sanitizedDirectives: boolean;
}

export interface InterpolateOptions {
  readonly strictUnknownTokens?: boolean;
  readonly maxLength?: number;
}

export function containsTypstDirective(raw: string): boolean {
  TYPST_DANGEROUS_DIRECTIVE_RE.lastIndex = 0;
  return TYPST_DANGEROUS_DIRECTIVE_RE.test(raw);
}

export function assertNoTypstInjection(raw: string, fieldName = 'text'): void {
  if (containsTypstDirective(raw)) {
    throw new Error(
      `Invalid ${fieldName}: raw Typst directives (#read, #include, #import, #eval, etc.) are forbidden.`,
    );
  }
}

export function sanitizePlainDocumentText(
  raw: unknown,
  maxLength = 4000,
): { text: string; hadDirective: boolean } {
  const asStr = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  const noCtrl = asStr.replace(CONTROL_CHARS_RE, '');
  TYPST_DANGEROUS_DIRECTIVE_RE.lastIndex = 0;
  const hadDirective = TYPST_DANGEROUS_DIRECTIVE_RE.test(noCtrl);
  TYPST_DANGEROUS_DIRECTIVE_RE.lastIndex = 0;
  const cleaned = noCtrl
    .replace(TYPST_DANGEROUS_DIRECTIVE_RE, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
    .slice(0, maxLength);
  return { text: cleaned, hadDirective };
}

export function extractMergeTokens(text: string): {
  readonly valid: readonly AllowlistedMergeTokenKey[];
  readonly unknown: readonly string[];
} {
  const valid = new Set<AllowlistedMergeTokenKey>();
  const unknown = new Set<string>();
  MERGE_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MERGE_TOKEN_RE.exec(text)) !== null) {
    const key = match[1];
    if (ALLOWLISTED_MERGE_TOKEN_SET.has(key)) valid.add(key as AllowlistedMergeTokenKey);
    else unknown.add(key);
  }
  return { valid: [...valid], unknown: [...unknown] };
}

export function assertAllowlistedTokensOnly(text: string, fieldName = 'template'): void {
  const { unknown } = extractMergeTokens(text);
  if (unknown.length > 0) {
    throw new Error(
      `Invalid ${fieldName}: disallowed merge token(s) [${unknown.join(', ')}].`,
    );
  }
}

function resolveAllowlistedValue(
  key: AllowlistedMergeTokenKey,
  ctx: MergeTokenContext,
): string {
  const salaryVal = ctx.contract?.baseSalaryUsd;
  const formattedSalary =
    typeof salaryVal === 'number' && Number.isFinite(salaryVal)
      ? `$${salaryVal.toFixed(2)}`
      : salaryVal == null
        ? ''
        : String(salaryVal);

  const lookup: Record<AllowlistedMergeTokenKey, string> = {
    'employee.fullNameKh': ctx.employee?.fullNameKh ?? '',
    'employee.fullNameEn': ctx.employee?.fullNameEn ?? '',
    'employee.code': ctx.employee?.code ?? '',
    'employee.position': ctx.employee?.position ?? '',
    'employee.department': ctx.employee?.department ?? '',
    'employee.branch': ctx.employee?.branch ?? '',
    'employee.hireDate': ctx.employee?.hireDate ?? '',
    'contract.type': ctx.contract?.type ?? '',
    'contract.baseSalaryUsd': formattedSalary,
    'contract.validFrom': ctx.contract?.validFrom ?? '',
    'contract.validTo': ctx.contract?.validTo ?? '',
    'tenant.companyName': ctx.tenant?.companyName ?? '',
    'tenant.khmerName': ctx.tenant?.khmerName ?? '',
    'tenant.taxId': ctx.tenant?.taxId ?? '',
    'tenant.nssfId': ctx.tenant?.nssfId ?? '',
    'tenant.address': ctx.tenant?.address ?? '',
    'tenant.phone': ctx.tenant?.phone ?? '',
    'document.issueDate': ctx.document?.issueDate ?? '',
    'document.referenceNo': ctx.document?.referenceNo ?? '',
  };
  return lookup[key];
}

export function interpolateMergeTokens(
  templateText: string,
  context: MergeTokenContext,
  options: InterpolateOptions = {},
): TokenInterpolationResult {
  const maxLength = options.maxLength ?? 4000;
  const preSanitized = sanitizePlainDocumentText(templateText, maxLength * 2);
  let sanitizedDirectives = preSanitized.hadDirective;
  const replacedTokens: string[] = [];
  const strippedUnknownTokens: string[] = [];

  const interpolated = preSanitized.text.replace(
    MERGE_TOKEN_RE,
    (_full, rawKey: string) => {
      if (
        rawKey.split('.').some((seg) => FORBIDDEN_TOKEN_SEGMENTS.has(seg)) ||
        !ALLOWLISTED_MERGE_TOKEN_SET.has(rawKey)
      ) {
        if (options.strictUnknownTokens) {
          throw new Error(`Disallowed merge token "{{${rawKey}}}".`);
        }
        strippedUnknownTokens.push(rawKey);
        return '';
      }
      const cleanVal = sanitizePlainDocumentText(
        resolveAllowlistedValue(rawKey as AllowlistedMergeTokenKey, context),
        400,
      );
      if (cleanVal.hadDirective) sanitizedDirectives = true;
      replacedTokens.push(rawKey);
      return cleanVal.text;
    },
  );

  const finalClean = sanitizePlainDocumentText(interpolated, maxLength);
  return {
    text: finalClean.text,
    replacedTokens,
    strippedUnknownTokens,
    sanitizedDirectives: sanitizedDirectives || finalClean.hadDirective,
  };
}

export function buildResolvedTokenMap(
  context: MergeTokenContext,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const def of ALLOWLISTED_MERGE_TOKENS) {
    const val = resolveAllowlistedValue(def.key, context);
    map[def.key] = sanitizePlainDocumentText(val || def.sampleValue, 400).text;
  }
  return map;
}

export function interpolateBodyBlocks(
  blocks: readonly DocumentBodyBlock[],
  context: MergeTokenContext,
  options: InterpolateOptions = {},
): InterpolatedBodyBlock[] {
  return blocks
    .filter((block) => block.enabled !== false)
    .map((block) => ({
      ...(block.id ? { id: block.id } : {}),
      headingEn: interpolateMergeTokens(block.headingEn, context, { ...options, maxLength: 200 }).text,
      headingKh: interpolateMergeTokens(block.headingKh, context, { ...options, maxLength: 200 }).text,
      bodyEn: interpolateMergeTokens(block.bodyEn, context, options).text,
      bodyKh: interpolateMergeTokens(block.bodyKh, context, options).text,
      enabled: true,
    }));
}
