import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import { MAX_BULK_ITEMS } from '../../../../common/dto/bulk-action.dto';
import {
  FacetBucketDto,
  PageInfoDto,
} from '../../../../common/dto/list-query.dto';
import {
  SPREADSHEET_FORMATS,
  type SpreadsheetFormat,
} from '../../../../common/dto/spreadsheet-io.dto';
import { buildContentDispositionHeader } from '../../../../common/utils/csv-export.util';
import { XLSX_MIME_TYPE } from '../../../../common/utils/excel-workbook.util';
import { inspectPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import { UUID_REGEX } from '../../../../common/utils/uuid.util';

export const AUDIT_LOGS_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader('nexhr-worm-audit-logs.csv');
export const CUSTOM_FIELDS_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader('nexhr-custom-fields.csv');
export const SNAPSHOT_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader('nexhr-snapshot-export.csv');

function normalizeOptionalSpreadsheetFormat(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed.length === 0 ? undefined : trimmed;
  }
  return value;
}

const optionalSpreadsheetFormatSchema = z
  .preprocess(
    (raw) => normalizeOptionalSpreadsheetFormat(raw),
    z.enum(SPREADSHEET_FORMATS).optional(),
  )
  .optional();

const MAX_JSON_DEPTH = 16;
const FIELD_KEY_RE = /^[a-z][a-z0-9_]{1,63}$/;

const strictUuidSchema = z
  .string()
  .regex(UUID_REGEX, 'Must be a valid UUID.');

function hasPrototypePollutionKey(value: unknown): boolean {
  return !inspectPrototypePollution(value, MAX_JSON_DEPTH).safe;
}

const SENSITIVITY_TIERS = ['Basic', 'Personal', 'Sensitive'] as const;
const CUSTOM_FIELD_DATA_TYPES = [
  'STRING',
  'NUMBER',
  'BOOLEAN',
  'DATE',
  'ENUM',
  'ARRAY',
] as const;
const RULE_MODULE_KEYS = [
  'AUTH_RBAC',
  'ATTENDANCE_LEAVE',
  'PAYROLL',
  'PAY_COMPONENTS',
  'RECRUITMENT',
  'APPROVAL_ROUTING',
  'SCHEDULING',
  'LEAVE_POLICY',
  'CUSTOM_FIELDS',
] as const;
const ALLOWED_REPORT_ENTITIES = [
  'employees',
  'attendance_punches',
  'daily_attendance_summaries',
  'leave_requests',
  'payroll_cycles',
  'worm_audit_logs',
  'change_requests',
  'custom_field_definitions',
  'job_requisitions',
  'candidate_applications',
] as const;
const STAGE_MODES = ['SEQ', 'PAR_ALL', 'PAR_ANY'] as const;
const WORKFLOW_STATES = [
  'DRAFT',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'ESCALATED',
  'CANCELLED',
  'INVALIDATED',
] as const;
const WORKFLOW_DECISIONS = ['APPROVE', 'REJECT', 'CANCEL', 'ESCALATE'] as const;
const APPROVAL_CHANNELS = ['WEB', 'TELEGRAM', 'MOBILE', 'API'] as const;

export enum BulkApprovalDecisionEnum {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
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
  'job_requisitions',
  'candidate_applications',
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

export const registerCustomFieldSchema = z
  .object({
    entityType: z.string().min(1).max(64),
    fieldKey: z.string().regex(FIELD_KEY_RE),
    labelEn: z.string().min(1).max(128),
    labelKh: z.string().min(1).max(128),
    dataType: customFieldDataTypeSchema,
    validationJson: customFieldValidationJsonSchema.nullable().optional(),
    sensitivity: sensitivityTierSchema,
    version: z.number().int().min(1).optional(),
  })
  .strict();

export const updateCustomFieldSchema = z
  .object({
    labelEn: z.string().min(1).max(128).optional(),
    labelKh: z.string().min(1).max(128).optional(),
    dataType: customFieldDataTypeSchema.optional(),
    validationJson: customFieldValidationJsonSchema.nullable().optional(),
    sensitivity: sensitivityTierSchema.optional(),
  })
  .strict();

export const validateCustomFieldPayloadSchema = z
  .object({
    definitions: z
      .array(
        z
          .object({
            fieldDefId: z.string(),
            entityType: z.string(),
            fieldKey: z.string().regex(FIELD_KEY_RE),
            labelEn: z.string(),
            labelKh: z.string(),
            dataType: customFieldDataTypeSchema,
            validationJson: customFieldValidationJsonSchema.nullable(),
            sensitivity: sensitivityTierSchema,
            version: z.number().int(),
            createdAt: z.coerce.date(),
          })
          .strict(),
      )
      .max(100),
    payload: safeJsonRecordSchema,
  })
  .strict();

export const upsertWorkflowPolicySchema = z
  .object({
    requireApproval: z.boolean(),
    allowTelegramTap: z.boolean().optional(),
    requireStepUpMfa: z.boolean().optional(),
    conditionsJson: safeJsonRecordSchema.nullable().optional(),
    priority: z.number().int().min(1).max(10000).optional(),
    validFrom: z.coerce.date().optional(),
    validTo: z.coerce.date().nullable().optional(),
    stages: z
      .array(
        z
          .object({
            stageOrder: z.number().int().min(1),
            mode: z.enum(STAGE_MODES),
            quorum: z.number().int().min(1),
            approverType: z.string().min(1).max(32),
            approverRef: z.string().min(1).max(128),
            slaHours: z.number().int().min(1).max(720).optional(),
            escalateToRef: z.string().max(128).nullable().optional(),
            allowInlineEdit: z.boolean().optional(),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export const evaluateWorkflowSchema = z
  .object({
    actionKey: z.string().min(1).max(64),
    requesterId: strictUuidSchema,
    currentStageOrder: z.number().int().min(1),
    currentState: z.enum(WORKFLOW_STATES),
    decision: z.enum(WORKFLOW_DECISIONS),
    expectedTargetVersion: z.number().int().min(1),
    actualTargetVersion: z.number().int().min(1),
    approvalsInStage: z.number().int().min(0).optional(),
    workflowId: strictUuidSchema.optional(),
    comment: z.string().max(1000).nullable().optional(),
  })
  .strict();

export const decideApprovalSchema = z
  .object({
    decision: z.enum(WORKFLOW_DECISIONS),
    actualTargetVersion: z.number().int().min(1),
    comment: z.string().max(1000).nullable().optional(),
    channel: z.enum(APPROVAL_CHANNELS).optional(),
    soloOwnerOverride: z.boolean().optional(),
    overrideReason: z.string().max(1000).nullable().optional(),
    stepUpMfaCode: z
      .string()
      .trim()
      .regex(/^\d{6}$/, 'stepUpMfaCode must be a 6-digit TOTP code.')
      .nullable()
      .optional(),
  })
  .strict();

export const bulkDecideApprovalItemSchema = z
  .object({
    id: strictUuidSchema,
    expectedTargetVersion: z.number().int().min(1),
  })
  .strict();

export const bulkDecideApprovalsSchema = z
  .object({
    ids: z
      .array(strictUuidSchema)
      .min(1, 'At least one approval workflow id is required.')
      .max(
        MAX_BULK_ITEMS,
        `At most ${MAX_BULK_ITEMS} approval workflows are allowed per bulk request.`,
      )
      .refine(
        (items) =>
          new Set(items.map((id) => id.toLowerCase())).size === items.length,
        { message: 'ids must not contain duplicate UUIDs.' },
      )
      .optional(),
    items: z
      .array(bulkDecideApprovalItemSchema)
      .min(1, 'At least one approval workflow item is required.')
      .max(
        MAX_BULK_ITEMS,
        `At most ${MAX_BULK_ITEMS} approval workflows are allowed per bulk request.`,
      )
      .refine(
        (items) =>
          new Set(items.map((item) => item.id.toLowerCase())).size ===
          items.length,
        { message: 'items must not contain duplicate workflow UUIDs.' },
      )
      .optional(),
    expectedTargetVersions: z
      .record(strictUuidSchema, z.number().int().min(1))
      .optional(),
    decision: z.enum(['APPROVE', 'REJECT']),
    comment: z.string().max(1000).nullable().optional(),
    channel: z.enum(APPROVAL_CHANNELS).optional(),
  })
  .strict()
  .refine(
    (data) =>
      (Array.isArray(data.items) && data.items.length > 0) ||
      (Array.isArray(data.ids) && data.ids.length > 0),
    {
      message: 'Either items or ids must be provided with at least one workflow.',
    },
  );

export const runSandboxDraftSchema = z
  .object({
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
    supersedesId: strictUuidSchema.nullable().optional(),
  })
  .strict();

export const prepareRollbackSchema = z
  .object({
    moduleKey: ruleModuleKeySchema,
    entityType: z.string().min(1).max(64),
    entityId: z.string().max(128).nullable().optional(),
    targetSnapshotId: strictUuidSchema,
    newVersionTag: z.string().min(1).max(64),
    baseVersion: z.number().int().min(1),
    currentPayload: safeJsonRecordSchema,
    rollbackTargetPayload: safeJsonRecordSchema,
    summaryEn: z.string().min(1).max(500),
    summaryKh: z.string().min(1).max(500),
    validFrom: z.coerce.date(),
  })
  .strict();

export const appendWormAuditSchema = z
  .object({
    snapshotId: strictUuidSchema.nullable().optional(),
    changeRequestId: strictUuidSchema.nullable().optional(),
    workflowId: strictUuidSchema.nullable().optional(),
    action: z.string().min(1).max(128),
    entityType: z.string().min(1).max(64),
    entityId: strictUuidSchema.nullable().optional(),
    isStatutoryOverride: z.boolean().optional(),
    summaryEn: z.string().max(500).nullable().optional(),
    summaryKh: z.string().max(500).nullable().optional(),
    beforeAfterJson: safeJsonRecordSchema,
  })
  .strict();

const optionalBooleanQuerySchema = z
  .union([
    z.boolean(),
    z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1'),
  ])
  .optional();

export const listWormAuditLogsQuerySchema = z
  .object({
    q: z.string().max(500).optional(),
    dateFrom: z.string().max(64).optional(),
    dateTo: z.string().max(64).optional(),
    entityType: z.string().min(1).max(64).optional(),
    action: z.string().min(1).max(128).optional(),
    actorUserId: strictUuidSchema.optional(),
    actorId: strictUuidSchema.optional(),
    sortBy: z.string().max(64).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    cursor: z.string().max(2048).optional(),
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    includeFacets: optionalBooleanQuerySchema,
  })
  .strict();

export const exportWormAuditLogsQuerySchema = z
  .object({
    q: z.string().max(500).optional(),
    dateFrom: z.string().max(64).optional(),
    dateTo: z.string().max(64).optional(),
    entityType: z.string().min(1).max(64).optional(),
    action: z.string().min(1).max(128).optional(),
    actorUserId: strictUuidSchema.optional(),
    actorId: strictUuidSchema.optional(),
    sortBy: z.string().max(64).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    format: optionalSpreadsheetFormatSchema,
  })
  .strict();

export const listFilterSortQuerySchema = z
  .object({
    q: z.string().max(200).optional(),
    sortBy: z.string().max(64).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

export const listCustomFieldsQuerySchema = z
  .object({
    entityType: z.string().min(1).max(64).optional(),
    q: z.string().max(200).optional(),
    sortBy: z.string().max(64).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

export const exportCustomFieldsQuerySchema = z
  .object({
    entityType: z.string().min(1).max(64).optional(),
    q: z.string().max(200).optional(),
    sortBy: z.string().max(64).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    format: optionalSpreadsheetFormatSchema,
  })
  .strict();

export const exportSnapshotQuerySchema = z
  .object({
    format: optionalSpreadsheetFormatSchema,
  })
  .strict();

export const listSnapshotsQuerySchema = z
  .object({
    moduleKey: ruleModuleKeySchema.optional(),
    q: z.string().max(200).optional(),
    sortBy: z.string().max(64).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
  })
  .strict();

export const layoutSurfaceSchema = z.enum(['sidebar', 'dashboard']);

export const createSavedFilterViewSchema = z
  .object({
    entityKey: z.string().min(1).max(64),
    nameEn: z.string().min(1).max(120),
    nameKh: z.string().min(1).max(120),
    queryJson: safeJsonRecordSchema,
    columnsJson: safeJsonObjectOrArraySchema.nullable().optional(),
    isShared: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict();

export const updateSavedFilterViewSchema = z
  .object({
    entityKey: z.string().min(1).max(64).optional(),
    nameEn: z.string().min(1).max(120).optional(),
    nameKh: z.string().min(1).max(120).optional(),
    queryJson: safeJsonRecordSchema.optional(),
    columnsJson: safeJsonObjectOrArraySchema.nullable().optional(),
    isShared: z.boolean().optional(),
    isDefault: z.boolean().optional(),
  })
  .strict();

export const upsertFeatureFlagSchema = z
  .object({
    branchId: strictUuidSchema.nullable().optional(),
    enabled: z.boolean(),
    configJson: safeJsonRecordSchema.nullable().optional(),
    description: z.string().max(255).nullable().optional(),
  })
  .strict();

export const upsertRoleLayoutPreferenceSchema = z
  .object({
    roleId: strictUuidSchema.nullable().optional(),
    layoutJson: safeJsonRecordSchema,
    isLocked: z.boolean().optional(),
  })
  .strict();

export const readOnlyReportQuerySchema = z
  .object({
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
      .strict()
      .optional(),
    limit: z.number().int().min(1).max(500).default(50),
    offset: z.number().int().min(0).default(0),
  })
  .strict();

export const exportReportQuerySchema = readOnlyReportQuerySchema
  .extend({
    format: optionalSpreadsheetFormatSchema,
  })
  .strict();

// ============================================================================
// Typed Sub-DTOs & Request DTOs (Zero bare `type: object` properties)
// ============================================================================

export class CustomFieldValidationRulesDto {
  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber()
  min?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber()
  max?: number;

  @ApiPropertyOptional({
    type: Number,
    description: 'Alias for min on string/array fields',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  minLength?: number;

  @ApiPropertyOptional({
    type: Number,
    description: 'Alias for max on string/array fields',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  maxLength?: number;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  pattern?: string;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  enumValues?: string[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional default scalar value',
  })
  @IsOptional()
  @Allow()
  defaultValue?: string | null;
}

export class RegisterCustomFieldDto {
  @ApiProperty({ type: String, example: 'employees' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  entityType!: string;

  @ApiProperty({ type: String, example: 'shirt_size' })
  @IsString()
  @Matches(FIELD_KEY_RE)
  fieldKey!: string;

  @ApiProperty({ type: String, example: 'Shirt Size' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  labelEn!: string;

  @ApiProperty({ type: String, example: 'ទំហំអាវ' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  labelKh!: string;

  @ApiProperty({
    type: String,
    enum: [...CUSTOM_FIELD_DATA_TYPES],
  })
  @IsIn(CUSTOM_FIELD_DATA_TYPES)
  dataType!: string;

  @ApiPropertyOptional({
    type: () => CustomFieldValidationRulesDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomFieldValidationRulesDto)
  validationJson?: CustomFieldValidationRulesDto | null;

  @ApiProperty({
    type: String,
    enum: [...SENSITIVITY_TIERS],
  })
  @IsIn(SENSITIVITY_TIERS)
  sensitivity!: string;

  @ApiPropertyOptional({ type: Number, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;
}

export class UpdateCustomFieldDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  labelEn?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  labelKh?: string;

  @ApiPropertyOptional({
    type: String,
    enum: [...CUSTOM_FIELD_DATA_TYPES],
  })
  @IsOptional()
  @IsIn(CUSTOM_FIELD_DATA_TYPES)
  dataType?: string;

  @ApiPropertyOptional({
    type: () => CustomFieldValidationRulesDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => CustomFieldValidationRulesDto)
  validationJson?: CustomFieldValidationRulesDto | null;

  @ApiPropertyOptional({
    type: String,
    enum: [...SENSITIVITY_TIERS],
  })
  @IsOptional()
  @IsIn(SENSITIVITY_TIERS)
  sensitivity?: string;
}

export class ValidateCustomFieldDefinitionInputDto {
  @ApiProperty({ type: String })
  @IsString()
  fieldDefId!: string;

  @ApiProperty({ type: String, example: 'employees' })
  @IsString()
  entityType!: string;

  @ApiProperty({ type: String, example: 'shirt_size' })
  @IsString()
  @Matches(FIELD_KEY_RE)
  fieldKey!: string;

  @ApiProperty({ type: String })
  @IsString()
  labelEn!: string;

  @ApiProperty({ type: String })
  @IsString()
  labelKh!: string;

  @ApiProperty({
    type: String,
    enum: [...CUSTOM_FIELD_DATA_TYPES],
  })
  @IsIn(CUSTOM_FIELD_DATA_TYPES)
  dataType!: string;

  @ApiProperty({
    type: () => CustomFieldValidationRulesDto,
    nullable: true,
  })
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @ValidateNested()
  @Type(() => CustomFieldValidationRulesDto)
  validationJson!: CustomFieldValidationRulesDto | null;

  @ApiProperty({
    type: String,
    enum: [...SENSITIVITY_TIERS],
  })
  @IsIn(SENSITIVITY_TIERS)
  sensitivity!: string;

  @ApiProperty({ type: Number, example: 1 })
  @IsInt()
  version!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  @Allow()
  createdAt!: string;
}

export class ValidateCustomFieldPayloadDto {
  @ApiProperty({ type: () => [ValidateCustomFieldDefinitionInputDto] })
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => ValidateCustomFieldDefinitionInputDto)
  definitions!: ValidateCustomFieldDefinitionInputDto[];

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  payload!: Record<string, unknown>;
}

export class ApprovalStageInputDto {
  @ApiProperty({ type: Number, example: 1 })
  @IsInt()
  @Min(1)
  stageOrder!: number;

  @ApiProperty({ type: String, enum: [...STAGE_MODES] })
  @IsIn(STAGE_MODES)
  mode!: string;

  @ApiProperty({ type: Number, example: 1 })
  @IsInt()
  @Min(1)
  quorum!: number;

  @ApiProperty({ type: String, example: 'ROLE' })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  approverType!: string;

  @ApiProperty({ type: String, example: 'OWNER' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  approverRef!: string;

  @ApiPropertyOptional({ type: Number, example: 24 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  slaHours?: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  escalateToRef?: string | null;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  allowInlineEdit?: boolean;
}

export class UpsertWorkflowPolicyDto {
  @ApiProperty({ type: Boolean })
  @IsBoolean()
  requireApproval!: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  allowTelegramTap?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  requireStepUpMfa?: boolean;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  conditionsJson?: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: Number, default: 100 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10000)
  priority?: number;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Allow()
  validFrom?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @Allow()
  validTo?: string | null;

  @ApiProperty({ type: () => [ApprovalStageInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ApprovalStageInputDto)
  stages!: ApprovalStageInputDto[];
}

export class EvaluateWorkflowDto {
  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  actionKey!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  requesterId!: string;

  @ApiProperty({ type: Number })
  @IsInt()
  @Min(1)
  currentStageOrder!: number;

  @ApiProperty({
    type: String,
    enum: [...WORKFLOW_STATES],
  })
  @IsIn(WORKFLOW_STATES)
  currentState!: string;

  @ApiProperty({
    type: String,
    enum: [...WORKFLOW_DECISIONS],
  })
  @IsIn(WORKFLOW_DECISIONS)
  decision!: string;

  @ApiProperty({ type: Number })
  @IsInt()
  @Min(1)
  expectedTargetVersion!: number;

  @ApiProperty({ type: Number })
  @IsInt()
  @Min(1)
  actualTargetVersion!: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsInt()
  @Min(0)
  approvalsInStage?: number;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  workflowId?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string | null;
}

export class DecideApprovalDto {
  @ApiProperty({
    type: String,
    enum: [...WORKFLOW_DECISIONS],
  })
  @IsIn(WORKFLOW_DECISIONS)
  decision!: string;

  @ApiProperty({ type: Number, example: 1 })
  @IsInt()
  @Min(1)
  actualTargetVersion!: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string | null;

  @ApiPropertyOptional({
    type: String,
    enum: [...APPROVAL_CHANNELS],
    default: 'WEB',
  })
  @IsOptional()
  @IsIn(APPROVAL_CHANNELS)
  channel?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Solo-owner Four-Eyes SoD override flag; only allowed when caller holds active system-default OWNER role, active tenant OWNER count === 1, Step-Up MFA is verified, and overrideReason is non-empty.',
  })
  @IsOptional()
  @IsBoolean()
  soloOwnerOverride?: boolean;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1000,
    nullable: true,
    description:
      'Mandatory WORM audit justification when soloOwnerOverride is true.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  overrideReason?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '123456',
    description:
      '6-digit TOTP Step-Up MFA code required for soloOwnerOverride when not already verified by upstream session context.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'stepUpMfaCode must be a 6-digit TOTP code',
  })
  stepUpMfaCode?: string | null;
}

export class BulkDecideApprovalItemDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    description: 'Target approval workflow UUID.',
    example: '55555555-5555-4555-8555-555555555555',
  })
  @IsUUID('all')
  id!: string;

  @ApiProperty({
    type: Number,
    minimum: 1,
    example: 1,
    description:
      'Expected targetVersion of the workflow target for optimistic concurrency control.',
  })
  @IsInt()
  @Min(1)
  expectedTargetVersion!: number;
}

export class BulkDecideApprovalsDto {
  @ApiPropertyOptional({
    type: [String],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
    uniqueItems: true,
    description: `Target approval workflow UUIDs (1 to ${MAX_BULK_ITEMS} case-insensitive unique identifiers). Pair with expectedTargetVersions or use items[].`,
    example: ['55555555-5555-4555-8555-555555555555'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ArrayUnique((id: unknown) =>
    typeof id === 'string' ? id.toLowerCase() : id,
  )
  @IsUUID('all', { each: true })
  ids?: string[];

  @ApiPropertyOptional({
    type: () => [BulkDecideApprovalItemDto],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
    description: `Per-item approval workflow UUIDs with explicit expectedTargetVersion for optimistic locking (1 to ${MAX_BULK_ITEMS} items).`,
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => BulkDecideApprovalItemDto)
  items?: BulkDecideApprovalItemDto[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'integer', minimum: 1 },
    description:
      'Optional map of workflow UUID -> expected targetVersion when using ids[].',
  })
  @IsOptional()
  @IsObject()
  expectedTargetVersions?: Record<string, number>;

  @ApiProperty({
    enum: BulkApprovalDecisionEnum,
    enumName: 'BulkApprovalDecisionEnum',
    example: BulkApprovalDecisionEnum.APPROVE,
    description: 'Bulk decision applied to each eligible pending approval workflow.',
  })
  @IsEnum(BulkApprovalDecisionEnum)
  decision!: BulkApprovalDecisionEnum;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1000,
    nullable: true,
    description: 'Optional decision comment recorded on each processed workflow and WORM audit entry.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string | null;

  @ApiPropertyOptional({
    type: String,
    enum: [...APPROVAL_CHANNELS],
    default: 'WEB',
  })
  @IsOptional()
  @IsIn(APPROVAL_CHANNELS)
  channel?: string;
}

export class RunSandboxDraftDto {
  @ApiProperty({
    type: String,
    enum: [...RULE_MODULE_KEYS],
  })
  @IsIn(RULE_MODULE_KEYS)
  moduleKey!: string;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  entityType!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  entityId?: string | null;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  versionTag!: string;

  @ApiProperty({ type: Number })
  @IsInt()
  @Min(1)
  baseVersion!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  currentPayload!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  proposedPayload!: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  impactJson?: Record<string, unknown> | null;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  summaryEn!: string;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  summaryKh!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @Allow()
  validFrom!: string;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  @IsOptional()
  @Allow()
  validTo?: string | null;

  @ApiProperty({ type: Boolean })
  @IsBoolean()
  isStatutoryOverride!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  overrideJustification?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  supersedesId?: string | null;
}

export class PrepareRollbackDto {
  @ApiProperty({
    type: String,
    enum: [...RULE_MODULE_KEYS],
  })
  @IsIn(RULE_MODULE_KEYS)
  moduleKey!: string;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  entityType!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  entityId?: string | null;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  targetSnapshotId!: string;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  newVersionTag!: string;

  @ApiProperty({ type: Number })
  @IsInt()
  @Min(1)
  baseVersion!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  currentPayload!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  rollbackTargetPayload!: Record<string, unknown>;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  summaryEn!: string;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  summaryKh!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @Allow()
  validFrom!: string;
}

export class AppendWormAuditDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  snapshotId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  changeRequestId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  workflowId?: string | null;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  action!: string;

  @ApiProperty({ type: String })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  entityType!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  entityId?: string | null;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  isStatutoryOverride?: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  summaryEn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  summaryKh?: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  beforeAfterJson!: Record<string, unknown>;
}

export class ReportOrderByDto {
  @ApiProperty({ type: String, example: 'createdAt' })
  @IsString()
  @MinLength(1)
  field!: string;

  @ApiProperty({ type: String, enum: ['asc', 'desc'], example: 'desc' })
  @IsIn(['asc', 'desc'])
  direction!: 'asc' | 'desc';
}

export class ReadOnlyReportQueryDto {
  @ApiProperty({
    type: String,
    enum: [...ALLOWED_REPORT_ENTITIES],
  })
  @IsIn(ALLOWED_REPORT_ENTITIES)
  entity!: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @IsString({ each: true })
  selectFields!: string[];

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  filters?: Record<string, string | number | boolean | null>;

  @ApiPropertyOptional({ type: () => ReportOrderByDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ReportOrderByDto)
  orderBy?: ReportOrderByDto;

  @ApiPropertyOptional({ type: Number, default: 50, maximum: 500 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;

  @ApiPropertyOptional({ type: Number, default: 0, minimum: 0 })
  @IsOptional()
  @IsInt()
  @Min(0)
  offset?: number;
}

export class ExportReportRequestDto extends ReadOnlyReportQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM RFC 4180 CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    normalizeOptionalSpreadsheetFormat(value),
  )
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;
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
  @ApiPropertyOptional({ type: String, nullable: true })
  actionKey?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  policyId?: string | null;
  @ApiPropertyOptional({ type: Number, nullable: true })
  policyVersion?: number | null;
  @ApiProperty({ type: String, format: 'uuid' }) requesterId!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  subjectUserId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId?: string | null;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  departmentId?: string | null;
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
  @ApiPropertyOptional({ type: Number, nullable: true })
  revisionTargetStage?: number | null;
  @ApiPropertyOptional({ type: Boolean })
  soloOwnerOverride?: boolean;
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
  @ApiProperty({ type: String, example: 'employees' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  entityKey!: string;

  @ApiProperty({ type: String, example: 'Active Phnom Penh Staff' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nameEn!: string;

  @ApiProperty({ type: String, example: 'បុគ្គលិកសកម្មភ្នំពេញ' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nameKh!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  queryJson!: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @Allow()
  columnsJson?: Record<string, unknown> | unknown[] | null;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isShared?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
}

export class UpdateSavedFilterViewDto {
  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  entityKey?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nameEn?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  nameKh?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  queryJson?: Record<string, unknown>;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @Allow()
  columnsJson?: Record<string, unknown> | unknown[] | null;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  isShared?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  isDefault?: boolean;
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
  @IsOptional()
  @IsUUID('all')
  branchId?: string | null;

  @ApiProperty({ type: Boolean, example: true })
  @IsBoolean()
  enabled!: boolean;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  configJson?: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(255)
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
  @IsOptional()
  @IsUUID('all')
  roleId?: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
  @IsObject()
  layoutJson!: Record<string, unknown>;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'When saving a role layout template, locks the surface so users assigned to this role cannot override it personally.',
  })
  @IsOptional()
  @IsBoolean()
  isLocked?: boolean;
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
  @ApiProperty({ type: Boolean, default: false })
  isLocked!: boolean;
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
  @ApiProperty({ type: Boolean, default: false })
  isLocked!: boolean;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

export class DeleteRoleLayoutPreferenceResponseDto {
  @ApiProperty({ type: Boolean, example: true }) reset!: boolean;
  @ApiProperty({ type: String, enum: ['sidebar', 'dashboard'] })
  surface!: string;
  @ApiProperty({ type: String, enum: ['user', 'role'] })
  scope!: string;
  @ApiProperty({ type: Boolean }) deleted!: boolean;
}

export class ReportCsvExportResponseDto {
  @ApiProperty({ type: String, example: 'employees_export_20261229.xlsx' })
  filename!: string;

  @ApiProperty({ type: String, example: XLSX_MIME_TYPE })
  mimeType!: string;

  @ApiProperty({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    example: 'xlsx',
    description:
      'Resolved spreadsheet format ("xlsx" executive workbook default, or "csv" UTF-8 BOM fallback).',
  })
  format!: SpreadsheetFormat;

  @ApiProperty({
    type: String,
    enum: ['base64', 'utf-8'],
    example: 'base64',
    description:
      'Payload encoding: "base64" (see contentBase64) for ".xlsx" workbooks, or "utf-8" (see csv) for ".csv" exports.',
  })
  contentEncoding!: 'base64' | 'utf-8';

  @ApiProperty({ type: Number, example: 42 })
  rowCount!: number;

  @ApiProperty({
    type: String,
    description:
      'UTF-8 BOM RFC 4180 CSV payload (populated when format is "csv"; empty string when format is "xlsx").',
  })
  csv!: string;

  @ApiPropertyOptional({
    type: String,
    description:
      'Base64-encoded executive styled .xlsx workbook bytes (PK\\x03\\x04) populated when format is "xlsx".',
  })
  contentBase64?: string;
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
      'job_requisitions',
      'candidate_applications',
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
