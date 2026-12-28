import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import safeRegex from 'safe-regex2';
import { z, type ZodTypeAny } from 'zod';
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

const VALID_SENSITIVITY_TIERS: ReadonlySet<SensitivityTier> = new Set([
  'Basic',
  'Personal',
  'Sensitive',
]);

const MAX_REGEX_PATTERN_LENGTH = 200;
const MAX_COMPILED_CACHE_ENTRIES = 500;

const strictServiceValidationRulesSchema = z
  .object({
    required: z.boolean().optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(0).optional(),
    pattern: z.string().max(MAX_REGEX_PATTERN_LENGTH).optional(),
    enumValues: z.array(z.string()).optional(),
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
  }));

export function normalizeCustomFieldValidationRules(
  raw: CustomFieldValidationRules | null | undefined,
): CustomFieldValidationRules | null | undefined {
  if (raw === undefined || raw === null) {
    return raw;
  }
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
 * Checks for backreferences and repeated alternation groups (e.g. `(a|aa)+$`)
 * that some star-height analyzers do not reject on their own.
 */
function hasBackrefOrQuantifiedAlternation(pattern: string): string | null {
  let inCharClass = false;
  const groupHasAltStack: boolean[] = [];

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];

    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!inCharClass && next && /[1-9]/.test(next)) {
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
      groupHasAltStack.push(false);
      continue;
    }

    if (ch === '|' && groupHasAltStack.length > 0) {
      groupHasAltStack[groupHasAltStack.length - 1] = true;
      continue;
    }

    if (ch === ')') {
      const hasAlt = groupHasAltStack.pop() ?? false;
      const next = pattern[i + 1];
      if (hasAlt && (next === '+' || next === '*' || next === '{')) {
        return 'Regex pattern contains a quantified alternation group and is rejected to prevent ReDoS.';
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
    return this.repository.listCustomFieldDefinitions(
      tenantId,
      entityType,
      options,
    );
  }

  async registerCustomField(
    input: SaveCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    if (!VALID_SENSITIVITY_TIERS.has(input.sensitivity)) {
      throw new BadRequestException(
        `Invalid sensitivity tier "${String(input.sensitivity)}". Must be Basic, Personal, or Sensitive.`,
      );
    }

    if (!/^[a-z][a-z0-9_]{1,63}$/.test(input.fieldKey)) {
      throw new BadRequestException(
        'fieldKey must start with a lowercase letter and contain only lowercase letters, digits, or underscores (2-64 chars).',
      );
    }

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
      validationJson: normalizedValidation,
    });
    this.invalidateFieldCache(input.tenantId, input.fieldKey);
    return saved;
  }

  async updateCustomField(
    input: UpdateCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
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

    if (normalizedValidation?.pattern) {
      assertSafeRegexPattern(normalizedValidation.pattern);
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

    const shape: Record<string, ZodTypeAny> = {};
    for (const def of definitions) {
      const cacheKey = `${tenantId}:${def.fieldKey}`;
      const signature = JSON.stringify({
        dataType: def.dataType,
        version: def.version,
        validationJson: def.validationJson ?? null,
      });

      const cached = this.getCachedSchema(cacheKey, signature);
      if (cached) {
        shape[def.fieldKey] = cached;
        continue;
      }

      const fieldSchema = this.buildFieldSchema(def);
      this.setCachedSchema(cacheKey, signature, fieldSchema);
      shape[def.fieldKey] = fieldSchema;
    }

    return z.object(shape).strict();
  }

  validatePayload(
    tenantId: string,
    definitions: CustomFieldValidationDefinitionInput[],
    payload: Record<string, unknown>,
  ): CustomFieldValidationResult {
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
          .or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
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
        if (effectiveMax !== undefined) arr = arr.max(effectiveMax);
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
