import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import safeRegex from 'safe-regex2';
import { z, type ZodTypeAny } from 'zod';
import type { SpreadsheetFormat } from '../../../../common/dto/spreadsheet-io.dto';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  buildUtf8BomCsv,
} from '../../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  buildStyledExcelWorkbook,
  type ExcelColumnDef,
} from '../../../../common/utils/excel-workbook.util';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type CustomFieldDataType,
  type CustomFieldDefinitionRecord,
  type CustomFieldValidationRules,
  type IDynamicConfigRepository,
  type ListFilterSortQuery,
  type SaveCustomFieldDefinitionInput,
  type SensitivityTier,
  type UpdateCustomFieldDefinitionInput,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

export const CUSTOM_FIELDS_EXPORT_CSV_HEADERS = [
  'fieldDefId',
  'entityType',
  'fieldKey',
  'labelEn',
  'labelKh',
  'dataType',
  'sensitivity',
  'version',
  'validationJson',
  'createdAt',
] as const;

const CUSTOM_FIELDS_EXCEL_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'fieldDefId', header: 'Field Def ID', type: 'text', width: 38 },
  { key: 'entityType', header: 'Entity Type', type: 'text', width: 22 },
  { key: 'fieldKey', header: 'Field Key', type: 'text', width: 24 },
  { key: 'labelEn', header: 'Label (EN)', type: 'text', width: 26 },
  { key: 'labelKh', header: 'ស្លាក (KH)', type: 'text', width: 26 },
  { key: 'dataType', header: 'Data Type', type: 'text', align: 'center', width: 14 },
  {
    key: 'sensitivity',
    header: 'Sensitivity',
    type: 'text',
    align: 'center',
    width: 14,
  },
  { key: 'version', header: 'Version', type: 'integer', align: 'right', width: 12 },
  {
    key: 'validationJson',
    header: 'Validation Rules (JSON)',
    type: 'text',
    width: 42,
  },
  { key: 'createdAt', header: 'Created At (UTC)', type: 'datetime', width: 20 },
];

export interface CustomFieldsSpreadsheetExportResult {
  format: SpreadsheetFormat;
  filenameBase: string;
  filename: string;
  mimeType: string;
  rowCount: number;
  xlsxBuffer?: Buffer;
  csv?: string;
}

const MAX_VALIDATION_DEFINITIONS = 100;

const VALID_SENSITIVITY_TIERS: ReadonlySet<SensitivityTier> = new Set([
  'Basic',
  'Personal',
  'Sensitive',
]);

const MAX_REGEX_PATTERN_LENGTH = 200;
const MAX_REGEX_QUANTIFIER_BOUND = 1000;
const MAX_COMPILED_CACHE_ENTRIES = 500;
const MAX_JSON_DEPTH = 8;
const MAX_JSON_KEYS = 100;
const MAX_JSON_ARRAY_LENGTH = 500;
const MAX_JSON_BYTES = 65_536;
const MAX_ENUM_VALUES = 200;
const MAX_ENUM_VALUE_LENGTH = 128;

export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export const ALLOWED_CUSTOM_FIELD_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'employees',
  'attendance_punches',
  'daily_attendance_summaries',
  'leave_requests',
  'payroll_cycles',
  'change_requests',
  'job_postings',
  'candidates',
  'applications',
  'departments',
  'branches',
  'positions',
  'contracts',
  'payslips',
]);

const FIELD_KEY_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;

/**
 * Recursively inspects a raw JSON-like value to reject forbidden prototype keys
 * (`__proto__`, `constructor`, `prototype`), excessive nesting depth, excessive
 * total key count, excessive array length, circular references, and oversized payloads.
 */
export function assertSafeJsonValue(
  value: unknown,
  label = 'JSON payload',
  limits: {
    maxDepth?: number;
    maxKeys?: number;
    maxArrayLength?: number;
    maxBytes?: number;
  } = {},
): void {
  const maxDepth = limits.maxDepth ?? MAX_JSON_DEPTH;
  const maxKeys = limits.maxKeys ?? MAX_JSON_KEYS;
  const maxArrayLength = limits.maxArrayLength ?? MAX_JSON_ARRAY_LENGTH;
  const maxBytes = limits.maxBytes ?? MAX_JSON_BYTES;

  let totalKeys = 0;
  const activeAncestors = new WeakSet<object>();

  const walk = (node: unknown, depth: number): void => {
    if (node === null || typeof node !== 'object') {
      return;
    }

    if (depth > maxDepth) {
      throw new BadRequestException(
        `${label} exceeds maximum nesting depth of ${maxDepth}.`,
      );
    }

    if (activeAncestors.has(node)) {
      throw new BadRequestException(
        `${label} contains a circular reference and cannot be processed.`,
      );
    }

    activeAncestors.add(node);
    try {
      if (Array.isArray(node)) {
        if (node.length > maxArrayLength) {
          throw new BadRequestException(
            `${label} array exceeds maximum length of ${maxArrayLength} items.`,
          );
        }
        for (let i = 0; i < node.length; i += 1) {
          walk(node[i], depth + 1);
        }
        return;
      }

      const ownKeys = Object.getOwnPropertyNames(node);
      for (const key of ownKeys) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
          throw new BadRequestException(
            `${label} contains forbidden prototype key "${key}".`,
          );
        }
        totalKeys += 1;
        if (totalKeys > maxKeys) {
          throw new BadRequestException(
            `${label} exceeds maximum allowed key count of ${maxKeys}.`,
          );
        }
        walk((node as Record<string, unknown>)[key], depth + 1);
      }
    } finally {
      activeAncestors.delete(node);
    }
  };

  walk(value, 0);

  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? '';
  } catch (err) {
    throw new BadRequestException(
      `${label} is not valid serializable JSON: ${err instanceof Error ? err.message : 'serialization error'}.`,
    );
  }

  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength > maxBytes) {
    throw new BadRequestException(
      `${label} exceeds maximum allowed size of ${maxBytes} bytes.`,
    );
  }
}

export function assertSafeEntityType(entityType: string): string {
  const normalized = typeof entityType === 'string' ? entityType.trim() : '';
  if (!ALLOWED_CUSTOM_FIELD_ENTITY_TYPES.has(normalized)) {
    throw new BadRequestException(
      `Invalid custom field entityType "${String(entityType)}". Must be an allowlisted entity type.`,
    );
  }
  return normalized;
}

export function assertSafeFieldKey(fieldKey: string): string {
  if (typeof fieldKey !== 'string' || !FIELD_KEY_PATTERN.test(fieldKey)) {
    throw new BadRequestException(
      'fieldKey must start with a lowercase letter and contain only lowercase letters, digits, or underscores (2-64 chars).',
    );
  }
  if (FORBIDDEN_PROTOTYPE_KEYS.has(fieldKey)) {
    throw new BadRequestException(
      `fieldKey "${fieldKey}" is forbidden because it is a prototype property name.`,
    );
  }
  return fieldKey;
}

function isValidIsoCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) {
    return false;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

const strictServiceValidationRulesSchema = z
  .object({
    required: z.boolean().optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(0).optional(),
    pattern: z.string().max(MAX_REGEX_PATTERN_LENGTH).optional(),
    enumValues: z
      .array(z.string().trim().min(1).max(MAX_ENUM_VALUE_LENGTH))
      .max(MAX_ENUM_VALUES)
      .refine((values) => new Set(values).size === values.length, {
        message: 'enumValues must not contain duplicate entries.',
      })
      .optional(),
    defaultValue: z.unknown().optional(),
  })
  .strict()
  .refine(
    (v) =>
      (v.min === undefined || v.minLength === undefined || v.min === v.minLength) &&
      (v.max === undefined || v.maxLength === undefined || v.max === v.maxLength),
    {
      message:
        'Conflicting min/minLength or max/maxLength values in validationJson.',
    },
  )
  .transform(({ minLength, maxLength, min, max, ...rest }) => ({
    ...rest,
    ...(min !== undefined
      ? { min }
      : minLength !== undefined
        ? { min: minLength }
        : {}),
    ...(max !== undefined
      ? { max }
      : maxLength !== undefined
        ? { max: maxLength }
        : {}),
  }))
  .refine(
    (v) => v.min === undefined || v.max === undefined || v.min <= v.max,
    {
      message: 'validationJson min/minLength cannot exceed max/maxLength.',
    },
  );

export function normalizeCustomFieldValidationRules(
  raw: CustomFieldValidationRules | null | undefined,
): CustomFieldValidationRules | null | undefined {
  if (raw === undefined || raw === null) {
    return raw;
  }
  assertSafeJsonValue(raw, 'validationJson');
  const parsed = strictServiceValidationRulesSchema.safeParse(raw);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Invalid custom field validationJson schema',
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

export interface CustomFieldValidationDefinitionInput {
  fieldDefId: string;
  entityType: string;
  fieldKey: string;
  labelEn: string;
  labelKh: string;
  dataType: CustomFieldDataType;
  validationJson: CustomFieldValidationRules | null;
  sensitivity: SensitivityTier;
  version: number;
  createdAt: Date;
}

export interface CustomFieldValidationResult {
  valid: boolean;
  data?: Record<string, unknown>;
  errors?: Array<{ path: string; message: string }>;
}

interface CachedFieldSchema {
  signature: string;
  schema: ZodTypeAny;
}

/**
 * Checks for null bytes, numeric/named backreferences, excessive `{m,n}` repeat
 * bounds, nested quantifiers inside groups, and repeated alternation groups
 * (e.g. `(a|aa)+$`) that some star-height analyzers do not reject on their own.
 */
function hasBackrefOrQuantifiedAlternation(pattern: string): string | null {
  if (pattern.includes('\0')) {
    return 'Regex pattern must not contain null bytes.';
  }

  let inCharClass = false;
  const groupStack: Array<{ hasAlt: boolean; hasQuantifier: boolean }> = [];

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];

    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!inCharClass && next && (/[1-9]/.test(next) || next === 'k')) {
        return 'Regex backreferences are not allowed due to ReDoS risk.';
      }
      i += 1;
      continue;
    }

    if (inCharClass) {
      if (ch === ']') {
        inCharClass = false;
      }
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      continue;
    }

    if (ch === '(') {
      if (
        pattern[i + 1] === '?' &&
        (pattern[i + 2] === '=' ||
          pattern[i + 2] === '!' ||
          (pattern[i + 2] === '<' &&
            (pattern[i + 3] === '=' || pattern[i + 3] === '!')))
      ) {
        return 'Regex lookahead and lookbehind assertions are not allowed due to ReDoS risk.';
      }
      groupStack.push({ hasAlt: false, hasQuantifier: false });
      continue;
    }

    if (ch === '|' && groupStack.length > 0) {
      groupStack[groupStack.length - 1].hasAlt = true;
      continue;
    }

    if (ch === '{') {
      const closeIdx = pattern.indexOf('}', i + 1);
      if (closeIdx !== -1) {
        const inner = pattern.slice(i + 1, closeIdx);
        const match = /^(\d+)(?:,(\d*))?$/.exec(inner);
        if (match) {
          const minBound = Number(match[1]);
          const maxBound =
            match[2] !== undefined && match[2] !== ''
              ? Number(match[2])
              : undefined;
          if (
            minBound > MAX_REGEX_QUANTIFIER_BOUND ||
            (maxBound !== undefined && maxBound > MAX_REGEX_QUANTIFIER_BOUND)
          ) {
            return `Regex quantifier bound exceeds maximum allowed limit of ${MAX_REGEX_QUANTIFIER_BOUND}.`;
          }
          if (groupStack.length > 0) {
            groupStack[groupStack.length - 1].hasQuantifier = true;
          }
        }
      }
      continue;
    }

    if ((ch === '+' || ch === '*') && groupStack.length > 0) {
      groupStack[groupStack.length - 1].hasQuantifier = true;
      continue;
    }

    if (ch === ')') {
      const popped = groupStack.pop();
      const next = pattern[i + 1];
      const isQuantified = next === '+' || next === '*' || next === '{';
      if (popped?.hasAlt && isQuantified) {
        return 'Regex pattern contains a quantified alternation group and is rejected to prevent ReDoS.';
      }
      if (popped?.hasQuantifier && isQuantified) {
        return 'Regex pattern contains nested quantifiers and is rejected to prevent ReDoS.';
      }
      if (isQuantified && groupStack.length > 0) {
        groupStack[groupStack.length - 1].hasQuantifier = true;
      }
    }
  }

  return null;
}

/**
 * Validates that a user-supplied regex pattern is bounded in length,
 * syntactically valid, and free of ReDoS backtracking risk via `safe-regex2`.
 */
export function assertSafeRegexPattern(pattern: string): RegExp {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new BadRequestException(
      `Regex pattern exceeds maximum allowed length of ${MAX_REGEX_PATTERN_LENGTH} characters.`,
    );
  }

  let compiled: RegExp;
  try {
    compiled = new RegExp(pattern);
  } catch (err) {
    throw new BadRequestException(
      `Invalid regex pattern: ${err instanceof Error ? err.message : 'syntax error'}.`,
    );
  }

  const extraRisk = hasBackrefOrQuantifiedAlternation(pattern);
  if (extraRisk) {
    throw new BadRequestException(extraRisk);
  }

  if (!safeRegex(pattern)) {
    throw new BadRequestException(
      'Regex pattern is unsafe and rejected to prevent catastrophic backtracking (ReDoS).',
    );
  }

  return compiled;
}

@Injectable()
export class JsonbZodCustomFieldsService {
  /**
   * Bounded LRU cache strictly scoped as `${tenantId}:${fieldKey}` (max 500 entries).
   */
  private readonly compiledFieldCache = new Map<string, CachedFieldSchema>();

  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
  ) {}

  getCompiledCacheSize(): number {
    return this.compiledFieldCache.size;
  }

  listCustomFields(
    tenantId: string,
    entityType?: string,
    options?: ListFilterSortQuery,
  ): Promise<CustomFieldDefinitionRecord[]> {
    if (!tenantId?.trim()) {
      throw new BadRequestException('Active tenant context is required.');
    }
    const safeEntityType =
      entityType !== undefined && entityType !== ''
        ? assertSafeEntityType(entityType)
        : undefined;
    return this.repository.listCustomFieldDefinitions(
      tenantId,
      safeEntityType,
      options,
    );
  }

  async exportCustomFields(
    tenantId: string,
    entityType?: string,
    options?: Omit<ListFilterSortQuery, 'limit'>,
    format: SpreadsheetFormat = 'xlsx',
  ): Promise<CustomFieldsSpreadsheetExportResult> {
    const definitions = await this.listCustomFields(
      tenantId,
      entityType,
      options,
    );
    const filenameBase = 'nexhr-custom-fields';

    if (format === 'csv') {
      const rows = definitions.map((def) => [
        def.fieldDefId,
        def.entityType,
        def.fieldKey,
        def.labelEn,
        def.labelKh,
        def.dataType,
        def.sensitivity,
        def.version,
        def.validationJson ? JSON.stringify(def.validationJson) : '',
        def.createdAt,
      ]);
      const csv = buildUtf8BomCsv(CUSTOM_FIELDS_EXPORT_CSV_HEADERS, rows, {
        maxRows: DEFAULT_MAX_EXPORT_ROWS,
      });
      return {
        format: 'csv',
        filenameBase,
        filename: `${filenameBase}.csv`,
        mimeType: CSV_MIME_TYPE,
        rowCount: definitions.length,
        csv,
      };
    }

    const excelRows = definitions.map((def) => ({
      fieldDefId: def.fieldDefId,
      entityType: def.entityType,
      fieldKey: def.fieldKey,
      labelEn: def.labelEn,
      labelKh: def.labelKh,
      dataType: def.dataType,
      sensitivity: def.sensitivity,
      version: def.version,
      validationJson: def.validationJson
        ? JSON.stringify(def.validationJson)
        : '',
      createdAt: def.createdAt,
    }));

    const xlsxBuffer = await buildStyledExcelWorkbook({
      sheetName: 'Custom Fields',
      title: 'NEXHR Dynamic Custom Field Definitions',
      subtitle: entityType
        ? `Entity: ${entityType} | Definitions: ${definitions.length}`
        : `All Entities | Definitions: ${definitions.length}`,
      columns: CUSTOM_FIELDS_EXCEL_COLUMNS,
      rows: excelRows,
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });

    return {
      format: 'xlsx',
      filenameBase,
      filename: `${filenameBase}.xlsx`,
      mimeType: XLSX_MIME_TYPE,
      rowCount: definitions.length,
      xlsxBuffer,
    };
  }

  async exportCustomFieldsCsv(
    tenantId: string,
    entityType?: string,
    options?: Omit<ListFilterSortQuery, 'limit'>,
  ): Promise<string> {
    const exported = await this.exportCustomFields(
      tenantId,
      entityType,
      options,
      'csv',
    );
    return exported.csv ?? '';
  }

  async registerCustomField(
    input: SaveCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    if (!input.tenantId?.trim()) {
      throw new BadRequestException('Active tenant context is required.');
    }

    if (!VALID_SENSITIVITY_TIERS.has(input.sensitivity)) {
      throw new BadRequestException(
        `Invalid sensitivity tier "${String(input.sensitivity)}". Must be Basic, Personal, or Sensitive.`,
      );
    }

    const safeEntityType = assertSafeEntityType(input.entityType);
    const safeFieldKey = assertSafeFieldKey(input.fieldKey);

    const normalizedValidation = normalizeCustomFieldValidationRules(
      input.validationJson,
    );

    if (
      input.dataType === 'ENUM' &&
      (!normalizedValidation?.enumValues ||
        normalizedValidation.enumValues.length === 0)
    ) {
      throw new BadRequestException(
        'ENUM custom fields must define at least one value in validationJson.enumValues.',
      );
    }

    if (normalizedValidation?.pattern) {
      assertSafeRegexPattern(normalizedValidation.pattern);
    }

    const saved = await this.repository.saveCustomFieldDefinition({
      ...input,
      entityType: safeEntityType,
      fieldKey: safeFieldKey,
      validationJson: normalizedValidation,
    });
    this.invalidateFieldCache(input.tenantId, safeFieldKey);
    return saved;
  }

  async updateCustomField(
    input: UpdateCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    if (!input.tenantId?.trim()) {
      throw new BadRequestException('Active tenant context is required.');
    }

    const existing = await this.repository.findCustomFieldDefinitionById(
      input.tenantId,
      input.fieldDefId,
    );
    if (!existing) {
      throw new NotFoundException(
        `Custom field definition "${input.fieldDefId}" not found.`,
      );
    }

    if (input.sensitivity && !VALID_SENSITIVITY_TIERS.has(input.sensitivity)) {
      throw new BadRequestException(
        `Invalid sensitivity tier "${String(input.sensitivity)}". Must be Basic, Personal, or Sensitive.`,
      );
    }

    const normalizedValidation = normalizeCustomFieldValidationRules(
      input.validationJson,
    );
    const effectiveType = input.dataType ?? existing.dataType;
    const effectiveValidation =
      normalizedValidation === undefined
        ? existing.validationJson
        : normalizedValidation;

    if (
      effectiveType === 'ENUM' &&
      (!effectiveValidation?.enumValues ||
        effectiveValidation.enumValues.length === 0)
    ) {
      throw new BadRequestException(
        'ENUM custom fields must define at least one value in validationJson.enumValues.',
      );
    }

    if (effectiveValidation?.pattern) {
      assertSafeRegexPattern(effectiveValidation.pattern);
    }

    const updated = await this.repository.updateCustomFieldDefinition({
      ...input,
      validationJson: normalizedValidation,
    });
    this.invalidateFieldCache(existing.tenantId, existing.fieldKey);
    return updated;
  }

  compileSchema(
    tenantId: string,
    definitions: CustomFieldValidationDefinitionInput[],
  ): z.ZodObject<Record<string, ZodTypeAny>> {
    if (!tenantId?.trim()) {
      throw new BadRequestException('Active tenant context is required.');
    }
    if (definitions.length > MAX_VALIDATION_DEFINITIONS) {
      throw new BadRequestException(
        `Custom field definitions exceed maximum allowed count of ${MAX_VALIDATION_DEFINITIONS}.`,
      );
    }

    const shape: Record<string, ZodTypeAny> = {};
    for (const def of definitions) {
      const safeFieldKey = assertSafeFieldKey(def.fieldKey);
      if (def.validationJson !== null && def.validationJson !== undefined) {
        assertSafeJsonValue(def.validationJson, 'validationJson');
      }
      const cacheKey = `${tenantId}:${safeFieldKey}`;
      const signature = JSON.stringify({
        dataType: def.dataType,
        version: def.version,
        validationJson: def.validationJson ?? null,
      });

      const cached = this.getCachedSchema(cacheKey, signature);
      if (cached) {
        shape[safeFieldKey] = cached;
        continue;
      }

      const fieldSchema = this.buildFieldSchema({
        ...def,
        fieldKey: safeFieldKey,
      });
      this.setCachedSchema(cacheKey, signature, fieldSchema);
      shape[safeFieldKey] = fieldSchema;
    }

    return z.object(shape).strict();
  }

  validatePayload(
    tenantId: string,
    definitions: CustomFieldValidationDefinitionInput[],
    payload: Record<string, unknown>,
  ): CustomFieldValidationResult {
    assertSafeJsonValue(payload, 'Custom field payload');
    const schema = this.compileSchema(tenantId, definitions);
    const result = schema.safeParse(payload);
    if (result.success) {
      return { valid: true, data: result.data };
    }

    return {
      valid: false,
      errors: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    };
  }

  invalidateFieldCache(tenantId: string, fieldKey: string): void {
    this.compiledFieldCache.delete(`${tenantId}:${fieldKey}`);
  }

  invalidateCache(tenantId: string): void {
    const prefix = `${tenantId}:`;
    for (const key of this.compiledFieldCache.keys()) {
      if (key.startsWith(prefix)) {
        this.compiledFieldCache.delete(key);
      }
    }
  }

  private getCachedSchema(key: string, signature: string): ZodTypeAny | null {
    const entry = this.compiledFieldCache.get(key);
    if (!entry || entry.signature !== signature) {
      if (entry) {
        this.compiledFieldCache.delete(key);
      }
      return null;
    }

    // Refresh LRU recency order
    this.compiledFieldCache.delete(key);
    this.compiledFieldCache.set(key, entry);
    return entry.schema;
  }

  private setCachedSchema(
    key: string,
    signature: string,
    schema: ZodTypeAny,
  ): void {
    if (this.compiledFieldCache.has(key)) {
      this.compiledFieldCache.delete(key);
    } else if (this.compiledFieldCache.size >= MAX_COMPILED_CACHE_ENTRIES) {
      const oldestKey = this.compiledFieldCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.compiledFieldCache.delete(oldestKey);
      }
    }
    this.compiledFieldCache.set(key, { signature, schema });
  }

  private buildFieldSchema(
    def: CustomFieldValidationDefinitionInput,
  ): ZodTypeAny {
    const rules = def.validationJson ?? {};
    const effectiveMin = rules.min ?? rules.minLength;
    const effectiveMax = rules.max ?? rules.maxLength;
    let fieldSchema: ZodTypeAny;

    switch (def.dataType) {
      case 'STRING': {
        let s = z.string();
        if (effectiveMin !== undefined) s = s.min(effectiveMin);
        if (effectiveMax !== undefined) s = s.max(effectiveMax);
        if (rules.pattern) {
          s = s.regex(assertSafeRegexPattern(rules.pattern));
        }
        fieldSchema = s;
        break;
      }
      case 'NUMBER': {
        let n = z.number().finite();
        if (effectiveMin !== undefined) n = n.min(effectiveMin);
        if (effectiveMax !== undefined) n = n.max(effectiveMax);
        fieldSchema = n;
        break;
      }
      case 'BOOLEAN':
        fieldSchema = z.boolean();
        break;
      case 'DATE':
        fieldSchema = z
          .string()
          .datetime({ offset: true })
          .or(
            z
              .string()
              .refine(isValidIsoCalendarDate, {
                message: 'Invalid ISO calendar date (expected YYYY-MM-DD).',
              }),
          );
        break;
      case 'ENUM': {
        const values = rules.enumValues ?? [];
        if (values.length === 0) {
          fieldSchema = z.never();
        } else {
          fieldSchema = z.enum([values[0], ...values.slice(1)]);
        }
        break;
      }
      case 'ARRAY': {
        let arr = z.array(z.unknown());
        if (effectiveMin !== undefined) arr = arr.min(effectiveMin);
        arr = arr.max(
          effectiveMax !== undefined
            ? Math.min(effectiveMax, MAX_JSON_ARRAY_LENGTH)
            : MAX_JSON_ARRAY_LENGTH,
        );
        fieldSchema = arr;
        break;
      }
      default:
        fieldSchema = z.unknown();
    }

    if (!rules.required) {
      fieldSchema = fieldSchema.optional().nullable();
    }

    return fieldSchema;
  }
}
