import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { z, type ZodTypeAny } from 'zod';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type CustomFieldDefinitionRecord,
  type IDynamicConfigRepository,
  type SaveCustomFieldDefinitionInput,
  type SensitivityTier,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

const VALID_SENSITIVITY_TIERS: ReadonlySet<SensitivityTier> = new Set([
  'Basic',
  'Personal',
  'Sensitive',
]);

export interface CustomFieldValidationResult {
  valid: boolean;
  data?: Record<string, unknown>;
  errors?: Array<{ path: string; message: string }>;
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

    const saved = await this.repository.saveCustomFieldDefinition(input);
    this.invalidateCache(input.tenantId, input.entityType);
    return saved;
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
          s = s.regex(new RegExp(rules.pattern));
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
        fieldSchema = z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/));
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
