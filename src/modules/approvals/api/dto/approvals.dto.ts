import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  Allow,
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import { MAX_BULK_ITEMS } from '../../../../common/dto/bulk-action.dto';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const strictUuidSchema = z.string().regex(UUID_RE, 'Must be a valid UUID.');

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasNoForbiddenKeys(val: unknown, depth = 0): boolean {
  if (depth > 8 || val === null || typeof val !== 'object') return true;
  if (Array.isArray(val)) return val.every((v) => hasNoForbiddenKeys(v, depth + 1));
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k) || !hasNoForbiddenKeys(v, depth + 1)) return false;
  }
  return true;
}

const safeJsonRecordSchema = z
  .record(z.string(), z.unknown())
  .refine((obj) => hasNoForbiddenKeys(obj), {
    message: 'Payload contains forbidden prototype keys.',
  });

export const INBOX_TABS = [
  'NEEDS_MY_ACTION',
  'SUBMITTED_BY_ME',
  'TEAM_UPCOMING',
  'HISTORY',
] as const;

export const DECIDE_WORKFLOW_DECISIONS = [
  'APPROVED',
  'REJECTED',
  'REVISION_REQUESTED',
] as const;

export const BULK_WORKFLOW_DECISIONS = ['APPROVED', 'REJECTED'] as const;
export const APPROVAL_CHANNELS = ['WEB', 'TELEGRAM'] as const;
export const STAGE_MODES = ['SEQ', 'PAR_ALL', 'PAR_ANY'] as const;
export const REVISION_RESUME_MODES = [
  'RESTART_STAGE_1',
  'RESUME_CURRENT_STAGE',
] as const;
export const GOVERNANCE_PRESETS = [
  'lean_sme',
  'standard_growth',
  'strict_audit',
] as const;

export const listApprovalsInboxQuerySchema = z
  .object({
    tab: z.enum(INBOX_TABS).default('NEEDS_MY_ACTION'),
    q: z.string().max(200).optional(),
    category: z.string().max(64).optional(),
    actionKey: z.string().max(96).optional(),
    status: z.string().max(32).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const decideWorkflowBodySchema = z
  .object({
    decision: z.enum(DECIDE_WORKFLOW_DECISIONS),
    expectedTargetVersion: z.number().int().min(1).optional(),
    comment: z.string().max(1000).optional(),
    revisionTargetStage: z.number().int().min(1).optional(),
    soloOwnerOverride: z.boolean().optional(),
    overrideReason: z.string().max(1000).optional(),
    stepUpMfaCode: z
      .string()
      .regex(/^\d{6,8}$/, 'stepUpMfaCode must be 6 to 8 digits.')
      .optional(),
    channel: z.enum(APPROVAL_CHANNELS).optional(),
  })
  .strict();

export const bulkDecideWorkflowItemSchema = z
  .object({
    id: strictUuidSchema,
    expectedTargetVersion: z.number().int().min(1),
  })
  .strict();

export const bulkDecideWorkflowBodySchema = z
  .object({
    items: z
      .array(bulkDecideWorkflowItemSchema)
      .min(1)
      .max(MAX_BULK_ITEMS)
      .refine(
        (items) =>
          new Set(items.map((i) => i.id.toLowerCase())).size === items.length,
        { message: 'items must not contain duplicate workflow UUIDs.' },
      ),
    decision: z.enum(BULK_WORKFLOW_DECISIONS),
    comment: z.string().max(1000).optional(),
    channel: z.enum(APPROVAL_CHANNELS).optional(),
  })
  .strict();

export const approvalPolicyStageInputSchema = z
  .object({
    stageOrder: z.number().int().min(1),
    mode: z.enum(STAGE_MODES).default('SEQ'),
    quorum: z.number().int().min(1).default(1),
    approverType: z.string().min(1).max(32),
    approverRef: z.string().min(1).max(128),
    labelEn: z.string().max(96).nullable().optional(),
    labelKh: z.string().max(96).nullable().optional(),
    onRevisionAction: z.enum(REVISION_RESUME_MODES).optional(),
    slaHours: z.number().int().min(1).max(720).optional(),
    escalateToRef: z.string().max(128).nullable().optional(),
    allowInlineEdit: z.boolean().optional(),
  })
  .strict();

export const upsertApprovalPolicyBodySchema = z
  .object({
    nameEn: z.string().max(128).nullable().optional(),
    nameKh: z.string().max(128).nullable().optional(),
    isActive: z.boolean().optional(),
    requireApproval: z.boolean().optional(),
    ownerBypassOptional: z.boolean().optional(),
    allowTelegramTap: z.boolean().optional(),
    requireStepUpMfa: z.boolean().optional(),
    conditionsJson: safeJsonRecordSchema.nullable().optional(),
    fallbackChainJson: z.array(z.string().min(1).max(64)).max(8).nullable().optional(),
    priority: z.number().int().min(1).max(10000).optional(),
    validFrom: z.coerce.date().optional(),
    validTo: z.coerce.date().nullable().optional(),
    stages: z.array(approvalPolicyStageInputSchema).min(1).max(12),
  })
  .strict();

export const applyGovernancePresetBodySchema = z
  .object({
    preset: z.enum(GOVERNANCE_PRESETS),
  })
  .strict();

export const simulatePolicyBodySchema = z
  .object({
    actionKey: z.string().min(1).max(96),
    employeeId: strictUuidSchema.nullable().optional(),
    requesterUserId: strictUuidSchema.nullable().optional(),
    samplePayload: safeJsonRecordSchema.optional(),
  })
  .strict();

export const createDelegationBodySchema = z
  .object({
    fromUserId: strictUuidSchema.optional(),
    toUserId: strictUuidSchema,
    actionKeys: z.array(z.string().min(1).max(96)).max(64).optional(),
    validFrom: z.coerce.date(),
    validTo: z.coerce.date(),
  })
  .strict();

export const listDelegationsQuerySchema = z
  .object({
    activeOnly: z
      .union([
        z.boolean(),
        z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1'),
      ])
      .optional(),
  })
  .strict();

// ============================================================================
// Class-Validator & Swagger Request DTOs (Zero bare `type: object`)
// ============================================================================

export class DecideWorkflowDto {
  @ApiProperty({ type: String, enum: [...DECIDE_WORKFLOW_DECISIONS] })
  @IsIn(DECIDE_WORKFLOW_DECISIONS)
  decision!: (typeof DECIDE_WORKFLOW_DECISIONS)[number];

  @ApiPropertyOptional({ type: Number, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedTargetVersion?: number;

  @ApiPropertyOptional({ type: String, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @ApiPropertyOptional({ type: Number, minimum: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  revisionTargetStage?: number;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  soloOwnerOverride?: boolean;

  @ApiPropertyOptional({ type: String, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  overrideReason?: string;

  @ApiPropertyOptional({
    type: String,
    description: '6-8 digit authenticator TOTP code for Step-Up MFA verification.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6,8}$/)
  stepUpMfaCode?: string;

  @ApiPropertyOptional({ type: String, enum: [...APPROVAL_CHANNELS], default: 'WEB' })
  @IsOptional()
  @IsIn(APPROVAL_CHANNELS)
  channel?: (typeof APPROVAL_CHANNELS)[number];
}

export class BulkDecideWorkflowItemDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  id!: string;

  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  expectedTargetVersion!: number;
}

export class BulkDecideWorkflowDto {
  @ApiProperty({
    type: () => [BulkDecideWorkflowItemDto],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => BulkDecideWorkflowItemDto)
  items!: BulkDecideWorkflowItemDto[];

  @ApiProperty({ type: String, enum: [...BULK_WORKFLOW_DECISIONS] })
  @IsIn(BULK_WORKFLOW_DECISIONS)
  decision!: (typeof BULK_WORKFLOW_DECISIONS)[number];

  @ApiPropertyOptional({ type: String, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;

  @ApiPropertyOptional({ type: String, enum: [...APPROVAL_CHANNELS], default: 'WEB' })
  @IsOptional()
  @IsIn(APPROVAL_CHANNELS)
  channel?: (typeof APPROVAL_CHANNELS)[number];
}

export class ApprovalPolicyStageDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  stageOrder!: number;

  @ApiProperty({ type: String, enum: [...STAGE_MODES], default: 'SEQ' })
  @IsIn(STAGE_MODES)
  mode!: (typeof STAGE_MODES)[number];

  @ApiProperty({ type: Number, minimum: 1, default: 1 })
  @IsInt()
  @Min(1)
  quorum!: number;

  @ApiProperty({ type: String, example: 'DIRECT_MANAGER' })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  approverType!: string;

  @ApiProperty({ type: String, example: 'DIRECT_MANAGER' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  approverRef!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(96)
  labelEn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(96)
  labelKh?: string | null;

  @ApiPropertyOptional({ type: String, enum: [...REVISION_RESUME_MODES] })
  @IsOptional()
  @IsIn(REVISION_RESUME_MODES)
  onRevisionAction?: (typeof REVISION_RESUME_MODES)[number];

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 720, default: 24 })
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

export class UpsertApprovalPolicyDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nameEn?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nameKh?: string | null;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  requireApproval?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  ownerBypassOptional?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  allowTelegramTap?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  requireStepUpMfa?: boolean;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  @IsOptional()
  @IsObject()
  conditionsJson?: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: [String], nullable: true })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(8)
  @IsString({ each: true })
  fallbackChainJson?: string[] | null;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 10000 })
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

  @ApiProperty({ type: () => [ApprovalPolicyStageDto], minItems: 1, maxItems: 12 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => ApprovalPolicyStageDto)
  stages!: ApprovalPolicyStageDto[];
}

export class ApplyGovernancePresetDto {
  @ApiProperty({ type: String, enum: [...GOVERNANCE_PRESETS] })
  @IsIn(GOVERNANCE_PRESETS)
  preset!: (typeof GOVERNANCE_PRESETS)[number];
}

export class SimulateApprovalPolicyDto {
  @ApiProperty({ type: String, example: 'leave.requests.create' })
  @IsString()
  @MinLength(1)
  @MaxLength(96)
  actionKey!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  employeeId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  requesterUserId?: string | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  samplePayload?: Record<string, unknown>;
}

export class CreateApprovalDelegationDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  fromUserId?: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  toUserId!: string;

  @ApiPropertyOptional({ type: [String], example: ['*'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ArrayUnique()
  @IsString({ each: true })
  actionKeys?: string[];

  @ApiProperty({ type: String, format: 'date-time' })
  @Allow()
  validFrom!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  @Allow()
  validTo!: string;
}
