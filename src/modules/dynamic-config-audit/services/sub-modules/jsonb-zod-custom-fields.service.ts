import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { z, type ZodTypeAny } from 'zod';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type CustomFieldDefinitionRecord,
  type IDynamicConfigRepository,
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

export interface CustomFieldValidationResult {
  valid: boolean;
  data?: Record<string, unknown>;
  errors?: Array<{ path: string; message: string }>;
}

/**
 * Validates that a user-supplied regex pattern is bounded in length,
 * syntactically valid, and free of nested quantifiers / backreferences
 * that can trigger catastrophic backtracking (ReDoS).
 */
export function assertSafeRegexPattern(pattern: string): RegExp {
  if (pattern.length > MAX_REGEX_PATTERN_LENGTH) {
    throw new BadRequestException(
      `Regex pattern exceeds maximum allowed length of ${MAX_REGEX_PATTERN_LENGTH} characters.`,
    );
  }

  let inCharClass = false;
  let prevWasQuantifier = false;
  const groupStack: boolean[] = [];

  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];

    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!inCharClass && next && /[1-9]/.test(next)) {
        throw new BadRequestException(
          'Regex backreferences are not allowed due to ReDoS risk.',
        );
      }
      prevWasQuantifier = false;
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
      prevWasQuantifier = false;
      continue;
    }

    if (ch === '(') {
      groupStack.push(false);
      prevWasQuantifier = false;
      continue;
    }

    if (ch === ')') {
      const groupHasQuantifier = groupStack.pop() ?? false;
      const next = pattern[i + 1];
      const followedByQuantifier =
        next === '+' || next === '*' || next === '{';

      if (groupHasQuantifier && followedByQuantifier) {
        throw new BadRequestException(
          'Regex pattern contains nested quantifiers and is rejected to prevent ReDoS.',
        );
      }

      if (groupHasQuantifier && groupStack.length > 0) {
        groupStack[groupStack.length - 1] = true;
      }
      prevWasQuantifier = false;
      continue;
    }

    const isQuantifier = ch === '+' || ch === '*' || ch === '{';
    if (isQuantifier) {
      if (prevWasQuantifier) {
        throw new BadRequestException(
          'Regex pattern contains consecutive quantifiers and is rejected to prevent ReDoS.',
        );
      }
      if (groupStack.length > 0) {
        groupStack[groupStack.length - 1] = true;
      }
      prevWasQuantifier = true;
      if (ch === '{') {
        const closeIdx = pattern.indexOf('}', i + 1);
        if (closeIdx !== -1) {
          i = closeIdx;
        }
      }
      continue;
    }

    if (ch === '?') {
      // Allow lazy modifier like +?, *?, {m,n}? without treating it as consecutive
      prevWasQuantifier = false;
      continue;
    }

    prevWasQuantifier = false;
  }

  try {
    return new RegExp(pattern);
  } catch (err) {
    throw new BadRequestException(
      `Invalid regex pattern: ${err instanceof Error ? err.message : 'syntax error'}.`,
    );
  }
}

@Injectable()
export class JsonbZodCustomFieldsService {
  private readonly compiledSchemaCache = new Map<
    string,
    z.ZodObject<Record<string, ZodTypeAny>>
  >();

  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
  ) {}

  listCustomFields(
    tenantId: string,
    entityType?: string,
  ): Promise<CustomFieldDefinitionRecord[]> {
    return this.repository.listCustomFieldDefinitions(tenantId, entityType);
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

    if (
      input.dataType === 'ENUM' &&
      (!input.validationJson?.enumValues || input.validationJson.enumValues.length === 0)
    ) {
      throw new BadRequestException(
        'ENUM custom fields must define at least one value in validationJson.enumValues.',
      );
    }

    if (input.validationJson?.pattern) {
      assertSafeRegexPattern(input.validationJson.pattern);
    }

    const saved = await this.repository.saveCustomFieldDefinition(input);
    this.invalidateCache(input.tenantId, input.entityType);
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

    const effectiveType = input.dataType ?? existing.dataType;
    const effectiveValidation =
      input.validationJson === undefined
        ? existing.validationJson
        : input.validationJson;

    if (
      effectiveType === 'ENUM' &&
      (!effectiveValidation?.enumValues ||
        effectiveValidation.enumValues.length === 0)
    ) {
      throw new BadRequestException(
        'ENUM custom fields must define at least one value in validationJson.enumValues.',
      );
    }

    if (input.validationJson?.pattern) {
      assertSafeRegexPattern(input.validationJson.pattern);
    }

    const updated = await this.repository.updateCustomFieldDefinition(input);
    this.invalidateCache(existing.tenantId, existing.entityType);
    return updated;
  }

  compileSchema(
    definitions: CustomFieldDefinitionRecord[],
    cacheKey?: string,
  ): z.ZodObject<Record<string, ZodTypeAny>> {
    if (cacheKey) {
      const cached = this.compiledSchemaCache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    const shape: Record<string, ZodTypeAny> = {};
    for (const def of definitions) {
      shape[def.fieldKey] = this.buildFieldSchema(def);
    }

    const schema = z.object(shape).strict();
    if (cacheKey) {
      this.compiledSchemaCache.set(cacheKey, schema);
    }
    return schema;
  }

  validatePayload(
    definitions: CustomFieldDefinitionRecord[],
    payload: Record<string, unknown>,
    cacheKey?: string,
  ): CustomFieldValidationResult {
    const schema = this.compileSchema(definitions, cacheKey);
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

  invalidateCache(tenantId: string, entityType: string): void {
    const prefix = `${tenantId}:${entityType}:`;
    for (const key of this.compiledSchemaCache.keys()) {
      if (key.startsWith(prefix)) {
        this.compiledSchemaCache.delete(key);
      }
    }
  }

  private buildFieldSchema(def: CustomFieldDefinitionRecord): ZodTypeAny {
    const rules = def.validationJson ?? {};
    let fieldSchema: ZodTypeAny;

    switch (def.dataType) {
      case 'STRING': {
        let s = z.string();
        if (rules.min !== undefined) s = s.min(rules.min);
        if (rules.max !== undefined) s = s.max(rules.max);
        if (rules.pattern) {
          s = s.regex(assertSafeRegexPattern(rules.pattern));
        }
        fieldSchema = s;
        break;
      }
      case 'NUMBER': {
        let n = z.number().finite();
        if (rules.min !== undefined) n = n.min(rules.min);
        if (rules.max !== undefined) n = n.max(rules.max);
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
        if (rules.min !== undefined) arr = arr.min(rules.min);
        if (rules.max !== undefined) arr = arr.max(rules.max);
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
