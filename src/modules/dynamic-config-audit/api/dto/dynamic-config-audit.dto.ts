import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import {
  FacetBucketDto,
  PageInfoDto,
} from '../../../../common/dto/list-query.dto';

const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JSON_DEPTH = 16;

function hasPrototypePollutionKey(value: unknown, depth = 0): boolean {
  if (depth > MAX_JSON_DEPTH) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasPrototypePollutionKey(item, depth + 1));
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (DANGEROUS_PROTO_KEYS.has(key)) {
        return true;
      }
      if (
        hasPrototypePollutionKey(
          (value as Record<string, unknown>)[key],
          depth + 1,
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

export const safeJsonRecordSchema = z
  .unknown()
  .refine((val) => !hasPrototypePollutionKey(val), {
    message:
      'JSON payload contains forbidden prototype keys or exceeds maximum nesting depth.',
  })
  .pipe(z.record(z.string(), z.unknown())) as z.ZodType<Record<string, unknown>>;

const safeJsonObjectOrArraySchema = z
  .unknown()
  .refine((val) => !hasPrototypePollutionKey(val), {
    message:
      'JSON payload contains forbidden prototype keys or exceeds maximum nesting depth.',
  })
  .pipe(z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())])) as z.ZodType<
  Record<string, unknown> | unknown[]
>;

export const sensitivityTierSchema = z.enum(['Basic', 'Personal', 'Sensitive']);

export const customFieldDataTypeSchema = z.enum([
  'STRING',
  'NUMBER',
  'BOOLEAN',
  'DATE',
  'ENUM',
  'ARRAY',
]);

export const ruleModuleKeySchema = z.enum([
  'AUTH_RBAC',
  'ATTENDANCE_LEAVE',
  'PAYROLL',
  'PAY_COMPONENTS',
  'RECRUITMENT',
  'APPROVAL_ROUTING',
  'SCHEDULING',
  'LEAVE_POLICY',
  'CUSTOM_FIELDS',
]);

export const allowedReportEntitySchema = z.enum([
  'employees',
  'attendance_punches',
  'daily_attendance_summaries',
  'leave_requests',
  'payroll_cycles',
  'worm_audit_logs',
  'change_requests',
  'custom_field_definitions',
]);

/**
 * Strict validation schema for custom-field `validationJson`.
 * Rejects unrecognized keys while cleanly aliasing UI `minLength -> min` and `maxLength -> max`.
 */
export const customFieldValidationJsonSchema = z
  .object({
    required: z.boolean().optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(0).optional(),
    pattern: z.string().max(200).optional(),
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

export const registerCustomFieldSchema = z.object({
  entityType: z.string().min(1).max(64),
  fieldKey: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  labelEn: z.string().min(1).max(128),
  labelKh: z.string().min(1).max(128),
  dataType: customFieldDataTypeSchema,
  validationJson: customFieldValidationJsonSchema.nullable().optional(),
  sensitivity: sensitivityTierSchema,
  version: z.number().int().min(1).optional(),
});

export const updateCustomFieldSchema = z.object({
  labelEn: z.string().min(1).max(128).optional(),
  labelKh: z.string().min(1).max(128).optional(),
  dataType: customFieldDataTypeSchema.optional(),
  validationJson: customFieldValidationJsonSchema.nullable().optional(),
  sensitivity: sensitivityTierSchema.optional(),
});

export const validateCustomFieldPayloadSchema = z.object({
  definitions: z.array(
    z.object({
      fieldDefId: z.string(),
      entityType: z.string(),
      fieldKey: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
      labelEn: z.string(),
      labelKh: z.string(),
      dataType: customFieldDataTypeSchema,
      validationJson: customFieldValidationJsonSchema.nullable(),
      sensitivity: sensitivityTierSchema,
      version: z.number().int(),
      createdAt: z.coerce.date(),
    }),
  ),
  payload: safeJsonRecordSchema,
});

export const upsertWorkflowPolicySchema = z.object({
  requireApproval: z.boolean(),
  allowTelegramTap: z.boolean().optional(),
  requireStepUpMfa: z.boolean().optional(),
  conditionsJson: safeJsonRecordSchema.nullable().optional(),
  priority: z.number().int().min(1).max(10000).optional(),
  validFrom: z.coerce.date().optional(),
  validTo: z.coerce.date().nullable().optional(),
  stages: z
    .array(
      z.object({
        stageOrder: z.number().int().min(1),
        mode: z.enum(['SEQ', 'PAR_ALL', 'PAR_ANY']),
        quorum: z.number().int().min(1),
        approverType: z.string().min(1).max(32),
        approverRef: z.string().min(1).max(128),
        slaHours: z.number().int().min(1).max(720).optional(),
        escalateToRef: z.string().max(128).nullable().optional(),
        allowInlineEdit: z.boolean().optional(),
      }),
    )
    .min(1),
});

export const evaluateWorkflowSchema = z.object({
  actionKey: z.string().min(1).max(64),
  requesterId: z.string().uuid(),
  currentStageOrder: z.number().int().min(1),
  currentState: z.enum([
    'DRAFT',
    'PENDING',
    'APPROVED',
    'REJECTED',
    'ESCALATED',
    'CANCELLED',
    'INVALIDATED',
  ]),
  decision: z.enum(['APPROVE', 'REJECT', 'CANCEL', 'ESCALATE']),
  expectedTargetVersion: z.number().int().min(1),
  actualTargetVersion: z.number().int().min(1),
  approvalsInStage: z.number().int().min(0).optional(),
  workflowId: z.string().uuid().optional(),
  comment: z.string().max(1000).nullable().optional(),
});

export const decideApprovalSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'CANCEL', 'ESCALATE']),
  actualTargetVersion: z.number().int().min(1),
  comment: z.string().max(1000).nullable().optional(),
  channel: z.enum(['WEB', 'TELEGRAM', 'MOBILE', 'API']).optional(),
});

export const runSandboxDraftSchema = z.object({
  moduleKey: ruleModuleKeySchema,
  entityType: z.string().min(1).max(64),
  entityId: z.string().max(128).nullable().optional(),
  versionTag: z.string().min(1).max(64),
  baseVersion: z.number().int().min(1),
  currentPayload: safeJsonRecordSchema,
  proposedPayload: safeJsonRecordSchema,
  impactJson: safeJsonRecordSchema.nullable().optional(),
  summaryEn: z.string().min(1).max(500),
  summaryKh: z.string().min(1).max(500),
  validFrom: z.coerce.date(),
  validTo: z.coerce.date().nullable().optional(),
  isStatutoryOverride: z.boolean(),
  overrideJustification: z.string().max(1000).nullable().optional(),
  supersedesId: z.string().uuid().nullable().optional(),
});

export const prepareRollbackSchema = z.object({
  moduleKey: ruleModuleKeySchema,
  entityType: z.string().min(1).max(64),
  entityId: z.string().max(128).nullable().optional(),
  targetSnapshotId: z.string().uuid(),
  newVersionTag: z.string().min(1).max(64),
  baseVersion: z.number().int().min(1),
  currentPayload: safeJsonRecordSchema,
  rollbackTargetPayload: safeJsonRecordSchema,
  summaryEn: z.string().min(1).max(500),
  summaryKh: z.string().min(1).max(500),
  validFrom: z.coerce.date(),
});

export const appendWormAuditSchema = z.object({
  snapshotId: z.string().uuid().nullable().optional(),
  changeRequestId: z.string().uuid().nullable().optional(),
  workflowId: z.string().uuid().nullable().optional(),
  action: z.string().min(1).max(128),
  entityType: z.string().min(1).max(64),
  entityId: z.string().uuid().nullable().optional(),
  isStatutoryOverride: z.boolean().optional(),
  summaryEn: z.string().max(500).nullable().optional(),
  summaryKh: z.string().max(500).nullable().optional(),
  beforeAfterJson: safeJsonRecordSchema,
});

export const listWormAuditLogsQuerySchema = z.object({
  entityType: z.string().min(1).max(64).optional(),
  action: z.string().min(1).max(128).optional(),
  actorUserId: z.string().uuid().optional(),
  actorId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const listFilterSortQuerySchema = z.object({
  q: z.string().max(200).optional(),
  sortBy: z.string().max(64).optional(),
  sortDir: z.enum(['asc', 'desc']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const layoutSurfaceSchema = z.enum(['sidebar', 'dashboard']);

export const createSavedFilterViewSchema = z.object({
  entityKey: z.string().min(1).max(64),
  nameEn: z.string().min(1).max(120),
  nameKh: z.string().min(1).max(120),
  queryJson: safeJsonRecordSchema,
  columnsJson: safeJsonObjectOrArraySchema.nullable().optional(),
  isShared: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export const updateSavedFilterViewSchema = z.object({
  entityKey: z.string().min(1).max(64).optional(),
  nameEn: z.string().min(1).max(120).optional(),
  nameKh: z.string().min(1).max(120).optional(),
  queryJson: safeJsonRecordSchema.optional(),
  columnsJson: safeJsonObjectOrArraySchema.nullable().optional(),
  isShared: z.boolean().optional(),
  isDefault: z.boolean().optional(),
});

export const upsertFeatureFlagSchema = z.object({
  branchId: z.string().uuid().nullable().optional(),
  enabled: z.boolean(),
  configJson: safeJsonRecordSchema.nullable().optional(),
  description: z.string().max(255).nullable().optional(),
});

export const upsertRoleLayoutPreferenceSchema = z.object({
  roleId: z.string().uuid().nullable().optional(),
  layoutJson: safeJsonRecordSchema,
});

export const readOnlyReportQuerySchema = z.object({
  entity: allowedReportEntitySchema,
  selectFields: z.array(z.string().min(1)).min(1),
  filters: z
    .record(
      z.string(),
      z.union([z.string(), z.number(), z.boolean(), z.null()]),
    )
    .optional(),
  orderBy: z
    .object({
      field: z.string().min(1),
      direction: z.enum(['asc', 'desc']),
    })
    .optional(),
  limit: z.number().int().min(1).max(500).default(50),
  offset: z.number().int().min(0).default(0),
});

// ============================================================================
// Typed Sub-DTOs & Request DTOs (Zero bare `type: object` properties)
// ============================================================================

export class CustomFieldValidationRulesDto {
  @ApiPropertyOptional({ type: Boolean }) required?: boolean;
  @ApiPropertyOptional({ type: Number }) min?: number;
  @ApiPropertyOptional({ type: Number }) max?: number;
  @ApiPropertyOptional({
    type: Number,
    description: 'Alias for min on string/array fields',
  })
  minLength?: number;
  @ApiPropertyOptional({
    type: Number,
    description: 'Alias for max on string/array fields',
  })
  maxLength?: number;
  @ApiPropertyOptional({ type: String }) pattern?: string;
  @ApiPropertyOptional({ type: [String] }) enumValues?: string[];
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional default scalar value',
  })
  defaultValue?: string | null;
}

export class RegisterCustomFieldDto {
  @ApiProperty({ type: String, example: 'employees' }) entityType!: string;
  @ApiProperty({ type: String, example: 'shirt_size' }) fieldKey!: string;
  @ApiProperty({ type: String, example: 'Shirt Size' }) labelEn!: string;
  @ApiProperty({ type: String, example: 'ទំហំអាវ' }) labelKh!: string;
  @ApiProperty({
    type: String,
    enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'],
  })
  dataType!: string;
  @ApiPropertyOptional({
    type: () => CustomFieldValidationRulesDto,
    nullable: true,
  })
  validationJson?: CustomFieldValidationRulesDto | null;
  @ApiProperty({
    type: String,
    enum: ['Basic', 'Personal', 'Sensitive'],
  })
  sensitivity!: string;
  @ApiPropertyOptional({ type: Number, example: 1 }) version?: number;
}

export class UpdateCustomFieldDto {
  @ApiPropertyOptional({ type: String }) labelEn?: string;
  @ApiPropertyOptional({ type: String }) labelKh?: string;
  @ApiPropertyOptional({
    type: String,
    enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'],
  })
  dataType?: string;
  @ApiPropertyOptional({
    type: () => CustomFieldValidationRulesDto,
    nullable: true,
  })
  validationJson?: CustomFieldValidationRulesDto | null;
  @ApiPropertyOptional({
    type: String,
    enum: ['Basic', 'Personal', 'Sensitive'],
  })
  sensitivity?: string;
}

export class ValidateCustomFieldDefinitionInputDto {
  @ApiProperty({ type: String }) fieldDefId!: string;
  @ApiProperty({ type: String, example: 'employees' }) entityType!: string;
  @ApiProperty({ type: String, example: 'shirt_size' }) fieldKey!: string;
  @ApiProperty({ type: String }) labelEn!: string;
  @ApiProperty({ type: String }) labelKh!: string;
  @ApiProperty({
    type: String,
    enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'],
  })
  dataType!: string;
  @ApiProperty({
    type: () => CustomFieldValidationRulesDto,
    nullable: true,
  })
  validationJson!: CustomFieldValidationRulesDto | null;
  @ApiProperty({
    type: String,
    enum: ['Basic', 'Personal', 'Sensitive'],
  })
  sensitivity!: string;
  @ApiProperty({ type: Number, example: 1 }) version!: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: string;
}

export class ValidateCustomFieldPayloadDto {
  @ApiProperty({ type: () => [ValidateCustomFieldDefinitionInputDto] })
  definitions!: ValidateCustomFieldDefinitionInputDto[];
  @ApiProperty({ type: 'object', additionalProperties: true })
  payload!: Record<string, unknown>;
}

export class ApprovalStageInputDto {
  @ApiProperty({ type: Number, example: 1 }) stageOrder!: number;
  @ApiProperty({ type: String, enum: ['SEQ', 'PAR_ALL', 'PAR_ANY'] })
  mode!: string;
  @ApiProperty({ type: Number, example: 1 }) quorum!: number;
  @ApiProperty({ type: String, example: 'ROLE' }) approverType!: string;
  @ApiProperty({ type: String, example: 'OWNER' }) approverRef!: string;
  @ApiPropertyOptional({ type: Number, example: 24 }) slaHours?: number;
  @ApiPropertyOptional({ type: String, nullable: true })
  escalateToRef?: string | null;
  @ApiPropertyOptional({ type: Boolean }) allowInlineEdit?: boolean;
}

export class UpsertWorkflowPolicyDto {
  @ApiProperty({ type: Boolean }) requireApproval!: boolean;
  @ApiPropertyOptional({ type: Boolean }) allowTelegramTap?: boolean;
  @ApiPropertyOptional({ type: Boolean }) requireStepUpMfa?: boolean;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  conditionsJson?: Record<string, unknown> | null;
  @ApiPropertyOptional({ type: Number, default: 100 }) priority?: number;
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  validFrom?: string;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  validTo?: string | null;
  @ApiProperty({ type: () => [ApprovalStageInputDto] })
  stages!: ApprovalStageInputDto[];
}

export class EvaluateWorkflowDto {
  @ApiProperty({ type: String }) actionKey!: string;
  @ApiProperty({ type: String, format: 'uuid' }) requesterId!: string;
  @ApiProperty({ type: Number }) currentStageOrder!: number;
  @ApiProperty({
    type: String,
    enum: [
      'DRAFT',
      'PENDING',
      'APPROVED',
      'REJECTED',
      'ESCALATED',
      'CANCELLED',
      'INVALIDATED',
    ],
  })
  currentState!: string;
  @ApiProperty({
    type: String,
    enum: ['APPROVE', 'REJECT', 'CANCEL', 'ESCALATE'],
  })
  decision!: string;
  @ApiProperty({ type: Number }) expectedTargetVersion!: number;
  @ApiProperty({ type: Number }) actualTargetVersion!: number;
  @ApiPropertyOptional({ type: Number }) approvalsInStage?: number;
  @ApiPropertyOptional({ type: String, format: 'uuid' }) workflowId?: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  comment?: string | null;
}

export class DecideApprovalDto {
  @ApiProperty({
    type: String,
    enum: ['APPROVE', 'REJECT', 'CANCEL', 'ESCALATE'],
  })
  decision!: string;
  @ApiProperty({ type: Number, example: 1 })
  actualTargetVersion!: number;
  @ApiPropertyOptional({ type: String, nullable: true })
  comment?: string | null;
  @ApiPropertyOptional({
    type: String,
    enum: ['WEB', 'TELEGRAM', 'MOBILE', 'API'],
    default: 'WEB',
  })
  channel?: string;
}

export class RunSandboxDraftDto {
  @ApiProperty({
    type: String,
    enum: [
      'AUTH_RBAC',
      'ATTENDANCE_LEAVE',
      'PAYROLL',
      'PAY_COMPONENTS',
      'RECRUITMENT',
      'APPROVAL_ROUTING',
      'SCHEDULING',
      'LEAVE_POLICY',
      'CUSTOM_FIELDS',
    ],
  })
  moduleKey!: string;
  @ApiProperty({ type: String }) entityType!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  entityId?: string | null;
  @ApiProperty({ type: String }) versionTag!: string;
  @ApiProperty({ type: Number }) baseVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  currentPayload!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  proposedPayload!: Record<string, unknown>;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  impactJson?: Record<string, unknown> | null;
  @ApiProperty({ type: String }) summaryEn!: string;
  @ApiProperty({ type: String }) summaryKh!: string;
  @ApiProperty({ type: String, format: 'date-time' }) validFrom!: string;
  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  validTo?: string | null;
  @ApiProperty({ type: Boolean }) isStatutoryOverride!: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  overrideJustification?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  supersedesId?: string | null;
}

export class PrepareRollbackDto {
  @ApiProperty({
    type: String,
    enum: [
      'AUTH_RBAC',
      'ATTENDANCE_LEAVE',
      'PAYROLL',
      'PAY_COMPONENTS',
      'RECRUITMENT',
      'APPROVAL_ROUTING',
      'SCHEDULING',
      'LEAVE_POLICY',
      'CUSTOM_FIELDS',
    ],
  })
  moduleKey!: string;
  @ApiProperty({ type: String }) entityType!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  entityId?: string | null;
  @ApiProperty({ type: String, format: 'uuid' }) targetSnapshotId!: string;
  @ApiProperty({ type: String }) newVersionTag!: string;
  @ApiProperty({ type: Number }) baseVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  currentPayload!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  rollbackTargetPayload!: Record<string, unknown>;
  @ApiProperty({ type: String }) summaryEn!: string;
  @ApiProperty({ type: String }) summaryKh!: string;
  @ApiProperty({ type: String, format: 'date-time' }) validFrom!: string;
}

export class AppendWormAuditDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  snapshotId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  changeRequestId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  workflowId?: string | null;
  @ApiProperty({ type: String }) action!: string;
  @ApiProperty({ type: String }) entityType!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  entityId?: string | null;
  @ApiPropertyOptional({ type: Boolean }) isStatutoryOverride?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  summaryEn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  summaryKh?: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  beforeAfterJson!: Record<string, unknown>;
}

export class ReportOrderByDto {
  @ApiProperty({ type: String, example: 'createdAt' })
  field!: string;
  @ApiProperty({ type: String, enum: ['asc', 'desc'], example: 'desc' })
  direction!: 'asc' | 'desc';
}

export class ReadOnlyReportQueryDto {
  @ApiProperty({
    type: String,
    enum: [
      'employees',
      'attendance_punches',
      'daily_attendance_summaries',
      'leave_requests',
      'payroll_cycles',
      'worm_audit_logs',
      'change_requests',
      'custom_field_definitions',
    ],
  })
  entity!: string;
  @ApiProperty({ type: [String] }) selectFields!: string[];
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  filters?: Record<string, string | number | boolean | null>;
  @ApiPropertyOptional({ type: () => ReportOrderByDto })
  orderBy?: ReportOrderByDto;
  @ApiPropertyOptional({ type: Number, default: 50, maximum: 500 })
  limit?: number;
  @ApiPropertyOptional({ type: Number, default: 0, minimum: 0 })
  offset?: number;
}

// ============================================================================
// Typed OpenAPI Response DTOs (Zero bare `type: object` properties)
// ============================================================================

export class ValidationIssueDto {
  @ApiProperty({ type: String, example: 'badge_code' })
  path!: string;
  @ApiProperty({ type: String, example: 'Invalid input' })
  message!: string;
}

export class CustomFieldDefinitionResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) fieldDefId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, example: 'employees' }) entityType!: string;
  @ApiProperty({ type: String, example: 'shirt_size' }) fieldKey!: string;
  @ApiProperty({ type: String, example: 'Shirt Size' }) labelEn!: string;
  @ApiProperty({ type: String, example: 'ទំហំអាវ' }) labelKh!: string;
  @ApiProperty({
    type: String,
    enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'],
  })
  dataType!: string;
  @ApiProperty({ type: () => CustomFieldValidationRulesDto, nullable: true })
  validationJson!: CustomFieldValidationRulesDto | null;
  @ApiProperty({
    type: String,
    enum: ['Basic', 'Personal', 'Sensitive'],
  })
  sensitivity!: string;
  @ApiProperty({ type: Number, example: 1 }) version!: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class CustomFieldValidationResponseDto {
  @ApiProperty({ type: Boolean }) valid!: boolean;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  data?: Record<string, unknown>;
  @ApiPropertyOptional({ type: [ValidationIssueDto] })
  errors?: ValidationIssueDto[];
}

export class ApprovalPolicyResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) policyId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, example: 'LEAVE_APPROVAL' }) actionKey!: string;
  @ApiProperty({ type: Boolean }) requireApproval!: boolean;
  @ApiProperty({ type: Boolean }) allowTelegramTap!: boolean;
  @ApiProperty({ type: Boolean }) requireStepUpMfa!: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  conditionsJson!: Record<string, unknown> | null;
  @ApiProperty({ type: Number, example: 100 }) priority!: number;
  @ApiProperty({ type: String, format: 'date-time' }) validFrom!: Date;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  validTo!: Date | null;
  @ApiProperty({ type: Number, example: 1 }) version!: number;
}

export class ApprovalStageResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) stageId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) policyId!: string;
  @ApiProperty({ type: Number, example: 1 }) stageOrder!: number;
  @ApiProperty({ type: String, enum: ['SEQ', 'PAR_ALL', 'PAR_ANY'] })
  mode!: string;
  @ApiProperty({ type: Number, example: 1 }) quorum!: number;
  @ApiProperty({ type: String }) approverType!: string;
  @ApiProperty({ type: String }) approverRef!: string;
  @ApiProperty({ type: Number, example: 24 }) slaHours!: number;
  @ApiProperty({ type: String, nullable: true }) escalateToRef!: string | null;
  @ApiProperty({ type: Boolean }) allowInlineEdit!: boolean;
}

export class ApprovalDelegationResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) delegationId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) fromUserId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) toUserId!: string;
  @ApiProperty({ type: [String] }) actionKeys!: string[];
  @ApiProperty({ type: String, format: 'date-time' }) validFrom!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) validTo!: Date;
  @ApiProperty({ type: Boolean }) isActive!: boolean;
}

export class WorkflowDagResponseDto {
  @ApiProperty({ type: () => ApprovalPolicyResponseDto })
  policy!: ApprovalPolicyResponseDto;
  @ApiProperty({ type: [ApprovalStageResponseDto] })
  stages!: ApprovalStageResponseDto[];
  @ApiProperty({ type: [ApprovalDelegationResponseDto] })
  activeDelegations!: ApprovalDelegationResponseDto[];
}

export class StageTransitionResponseDto {
  @ApiProperty({ type: Boolean }) allowed!: boolean;
  @ApiProperty({
    type: String,
    enum: [
      'DRAFT',
      'PENDING',
      'APPROVED',
      'REJECTED',
      'ESCALATED',
      'CANCELLED',
      'INVALIDATED',
    ],
  })
  nextState!: string;
  @ApiProperty({ type: Number, nullable: true }) nextStageOrder!: number | null;
  @ApiProperty({ type: String, nullable: true }) escalateToRef!: string | null;
  @ApiProperty({ type: String }) reason!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  actedOnBehalfOfId!: string | null;
}

export class ApprovalWorkflowInstanceResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) workflowId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  snapshotId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  changeRequestId!: string | null;
  @ApiProperty({ type: String, format: 'uuid' }) requesterId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  approverId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  delegatedFromId!: string | null;
  @ApiProperty({ type: String }) targetEntityType!: string;
  @ApiProperty({ type: String }) targetEntityId!: string;
  @ApiProperty({ type: Number }) targetVersion!: number;
  @ApiProperty({ type: String }) payloadHash!: string;
  @ApiProperty({ type: Number }) currentStage!: number;
  @ApiProperty({ type: Number }) totalStages!: number;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  stepsSnapshot!: Record<string, unknown> | null;
  @ApiProperty({
    type: String,
    enum: [
      'PENDING',
      'APPROVED',
      'REJECTED',
      'ESCALATED',
      'CANCELLED',
      'REVISION_REQUESTED',
      'EXPIRED',
      'INVALIDATED',
      'EDITED_AND_APPROVED',
    ],
  })
  decision!: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  dueAt!: Date | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  escalateAt!: Date | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  decidedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

export class ApprovalActionLogResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) actionLogId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) workflowId!: string;
  @ApiProperty({ type: Number }) stageOrder!: number;
  @ApiProperty({ type: String, format: 'uuid' }) actorUserId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  onBehalfOfId!: string | null;
  @ApiProperty({ type: String }) decision!: string;
  @ApiProperty({ type: String }) channel!: string;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  wormAuditId!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) decidedAt!: Date;
}

export class RecordWorkflowDecisionResponseDto {
  @ApiProperty({ type: () => ApprovalWorkflowInstanceResponseDto })
  instance!: ApprovalWorkflowInstanceResponseDto;
  @ApiProperty({ type: () => ApprovalActionLogResponseDto })
  actionLog!: ApprovalActionLogResponseDto;
}

export class DecideApprovalResponseDto {
  @ApiProperty({ type: () => StageTransitionResponseDto })
  transition!: StageTransitionResponseDto;
  @ApiProperty({ type: () => RecordWorkflowDecisionResponseDto })
  persisted!: RecordWorkflowDecisionResponseDto;
}

export class EvaluateWorkflowResponseDto {
  @ApiPropertyOptional({ type: Boolean }) allowed?: boolean;
  @ApiPropertyOptional({
    type: String,
    enum: [
      'DRAFT',
      'PENDING',
      'APPROVED',
      'REJECTED',
      'ESCALATED',
      'CANCELLED',
      'INVALIDATED',
    ],
  })
  nextState?: string;
  @ApiPropertyOptional({ type: Number, nullable: true })
  nextStageOrder?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  escalateToRef?: string | null;
  @ApiPropertyOptional({ type: String }) reason?: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  actedOnBehalfOfId?: string | null;
  @ApiPropertyOptional({ type: () => StageTransitionResponseDto })
  transition?: StageTransitionResponseDto;
  @ApiPropertyOptional({ type: () => RecordWorkflowDecisionResponseDto })
  persisted?: RecordWorkflowDecisionResponseDto;
}

export class ChangeRequestResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) changeRequestId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String }) entityType!: string;
  @ApiProperty({ type: String, nullable: true }) entityId!: string | null;
  @ApiProperty({ type: Number }) baseVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  proposedJson!: Record<string, unknown>;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  diffJson!: Record<string, unknown>[];
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  impactJson!: Record<string, unknown> | null;
  @ApiProperty({ type: String }) summaryEn!: string;
  @ApiProperty({ type: String }) summaryKh!: string;
  @ApiProperty({ type: String, format: 'date-time' }) effectiveFrom!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  revertOfId!: string | null;
  @ApiProperty({
    type: String,
    enum: [
      'DRAFT',
      'SANDBOXED',
      'PENDING_APPROVAL',
      'APPROVED',
      'PUBLISHED',
      'REJECTED',
      'INVALIDATED',
      'CANCELLED',
    ],
  })
  status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  workflowId!: string | null;
  @ApiProperty({ type: String, format: 'uuid' }) requestedById!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

export class RuleSnapshotResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) snapshotId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({
    type: String,
    enum: [
      'AUTH_RBAC',
      'ATTENDANCE_LEAVE',
      'PAYROLL',
      'PAY_COMPONENTS',
      'RECRUITMENT',
      'APPROVAL_ROUTING',
      'SCHEDULING',
      'LEAVE_POLICY',
      'CUSTOM_FIELDS',
    ],
  })
  moduleKey!: string;
  @ApiProperty({ type: String, example: 'statutory_policy' })
  entityType!: string;
  @ApiProperty({ type: String }) versionTag!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  rulePayload!: Record<string, unknown>;
  @ApiProperty({ type: String, format: 'date-time' }) validFrom!: Date;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  validTo!: Date | null;
  @ApiProperty({ type: String }) frozenHash!: string;
  @ApiProperty({ type: Boolean }) isStatutoryOverride!: boolean;
  @ApiProperty({ type: String }) status!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  supersedesId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  revertOfId!: string | null;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    nullable: true,
  })
  sandboxDiffJson!: Record<string, unknown>[] | null;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class SaveSnapshotAndDiffResponseDto {
  @ApiProperty({ type: () => ChangeRequestResponseDto })
  changeRequest!: ChangeRequestResponseDto;
  @ApiProperty({ type: () => RuleSnapshotResponseDto })
  snapshot!: RuleSnapshotResponseDto;
}

export class SandboxPreviewResponseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  diff!: Record<string, unknown>[];
  @ApiProperty({ type: Boolean }) hasChanges!: boolean;
  @ApiProperty({ type: String }) frozenHash!: string;
  @ApiProperty({ type: () => SaveSnapshotAndDiffResponseDto })
  persisted!: SaveSnapshotAndDiffResponseDto;
}

export class FrozenSnapshotResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) snapshotId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String }) moduleKey!: string;
  @ApiProperty({ type: Number }) version!: number;
  @ApiProperty({ type: String, example: 'FREEZE' }) stage!: string;
  @ApiProperty({ type: String, format: 'date-time' }) validFrom!: Date;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  validTo!: Date | null;
  @ApiProperty({ type: String }) frozenHash!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  payload!: Record<string, unknown>;
  @ApiProperty({ type: String, format: 'uuid' }) createdBy!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class WormAuditEntryResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) auditId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, example: '1' }) tenantSeq!: string;
  @ApiProperty({ type: String, format: 'uuid' }) actorUserId!: string;
  @ApiProperty({ type: String, example: 'HUMAN' }) actorKind!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  snapshotId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  changeRequestId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  workflowId!: string | null;
  @ApiProperty({ type: String }) action!: string;
  @ApiProperty({ type: String }) entityType!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  entityId!: string | null;
  @ApiProperty({ type: Boolean }) isStatutoryOverride!: boolean;
  @ApiProperty({ type: String, nullable: true }) summaryEn!: string | null;
  @ApiProperty({ type: String, nullable: true }) summaryKh!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  beforeAfterJson!: Record<string, unknown>;
  @ApiProperty({ type: String }) prevHash!: string;
  @ApiProperty({ type: String }) rowHash!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
}

export class PaginatedWormAuditLogsResponseDto {
  @ApiProperty({ type: [WormAuditEntryResponseDto] })
  items!: WormAuditEntryResponseDto[];
  @ApiProperty({ type: () => PageInfoDto })
  pageInfo!: PageInfoDto;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          value: { type: 'string' },
          count: { type: 'number' },
        },
        required: ['value', 'count'],
      },
    },
  })
  facets?: Record<string, FacetBucketDto[]>;
}

export class CreateSavedFilterViewDto {
  @ApiProperty({ type: String, example: 'employees' }) entityKey!: string;
  @ApiProperty({ type: String, example: 'Active Phnom Penh Staff' })
  nameEn!: string;
  @ApiProperty({ type: String, example: 'បុគ្គលិកសកម្មភ្នំពេញ' })
  nameKh!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  queryJson!: Record<string, unknown>;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  columnsJson?: Record<string, unknown> | unknown[] | null;
  @ApiPropertyOptional({ type: Boolean, default: false }) isShared?: boolean;
  @ApiPropertyOptional({ type: Boolean, default: false }) isDefault?: boolean;
}

export class UpdateSavedFilterViewDto {
  @ApiPropertyOptional({ type: String }) entityKey?: string;
  @ApiPropertyOptional({ type: String }) nameEn?: string;
  @ApiPropertyOptional({ type: String }) nameKh?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  queryJson?: Record<string, unknown>;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  columnsJson?: Record<string, unknown> | unknown[] | null;
  @ApiPropertyOptional({ type: Boolean }) isShared?: boolean;
  @ApiPropertyOptional({ type: Boolean }) isDefault?: boolean;
}

export class SavedFilterViewResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) viewId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) ownerUserId!: string;
  @ApiProperty({ type: String, example: 'employees' }) entityKey!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiProperty({ type: String }) nameKh!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  queryJson!: Record<string, unknown>;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  columnsJson!: Record<string, unknown> | unknown[] | null;
  @ApiProperty({ type: Boolean }) isShared!: boolean;
  @ApiProperty({ type: Boolean }) isDefault!: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

export class DeleteSavedFilterViewResponseDto {
  @ApiProperty({ type: Boolean, example: true }) deleted!: boolean;
  @ApiProperty({ type: String, format: 'uuid' }) viewId!: string;
}

export class UpsertFeatureFlagDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId?: string | null;
  @ApiProperty({ type: Boolean, example: true }) enabled!: boolean;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  configJson?: Record<string, unknown> | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  description?: string | null;
}

export class FeatureFlagResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) flagId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;
  @ApiProperty({ type: String, example: 'payroll.auto_lock' }) flagKey!: string;
  @ApiProperty({ type: Boolean }) enabled!: boolean;
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  configJson!: Record<string, unknown> | null;
  @ApiProperty({ type: String, nullable: true }) description!: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

export class UpsertRoleLayoutPreferenceDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  roleId?: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  layoutJson!: Record<string, unknown>;
}

export class MergedLayoutPreferenceResponseDto {
  @ApiProperty({ type: String, enum: ['sidebar', 'dashboard'] })
  surface!: string;
  @ApiProperty({ type: String, enum: ['user', 'role', 'default'] })
  source!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  layoutJson!: Record<string, unknown>;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  roleId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  userId!: string | null;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  updatedAt!: Date | null;
}

export class RoleLayoutPreferenceResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) layoutId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  roleId!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  userId!: string | null;
  @ApiProperty({ type: String, enum: ['sidebar', 'dashboard'] })
  surface!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  layoutJson!: Record<string, unknown>;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

export class ReportCsvExportResponseDto {
  @ApiProperty({ type: String, example: 'employees_export_20261225.csv' })
  filename!: string;
  @ApiProperty({ type: String, example: 'text/csv; charset=utf-8' })
  mimeType!: string;
  @ApiProperty({ type: Number, example: 42 })
  rowCount!: number;
  @ApiProperty({ type: String })
  csv!: string;
}

export class ChainVerificationResponseDto {
  @ApiProperty({ type: Boolean }) valid!: boolean;
  @ApiProperty({ type: Number }) entryCount!: number;
  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Latest SHA-256 rowHash in the tenant WORM chain (or 64-zero genesis hash when empty)',
  })
  headHash!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  brokenAtId!: string | null;
  @ApiProperty({ type: String }) reason!: string;
}

export { ChainVerificationResponseDto as WormVerifyResponseDto };

export class ReadOnlyReportQueryResponseDto {
  @ApiProperty({
    type: String,
    enum: [
      'employees',
      'attendance_punches',
      'daily_attendance_summaries',
      'leave_requests',
      'payroll_cycles',
      'worm_audit_logs',
      'change_requests',
      'custom_field_definitions',
    ],
  })
  entity!: string;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  rows!: Record<string, unknown>[];
  @ApiProperty({ type: Number }) limit!: number;
  @ApiProperty({ type: Number }) offset!: number;
  @ApiProperty({ type: Number }) returnedCount!: number;
}
