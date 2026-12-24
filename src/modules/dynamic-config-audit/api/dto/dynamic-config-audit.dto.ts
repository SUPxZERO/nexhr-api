import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';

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

const validationRulesSchema = z
  .object({
    required: z.boolean().optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    pattern: z.string().max(200).optional(),
    enumValues: z.array(z.string()).optional(),
    defaultValue: z.unknown().optional(),
  })
  .nullable()
  .optional();

export const registerCustomFieldSchema = z.object({
  entityType: z.string().min(1).max(64),
  fieldKey: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  labelEn: z.string().min(1).max(128),
  labelKh: z.string().min(1).max(128),
  dataType: customFieldDataTypeSchema,
  validationJson: validationRulesSchema,
  sensitivity: sensitivityTierSchema,
  version: z.number().int().min(1).optional(),
});

export const updateCustomFieldSchema = z.object({
  labelEn: z.string().min(1).max(128).optional(),
  labelKh: z.string().min(1).max(128).optional(),
  dataType: customFieldDataTypeSchema.optional(),
  validationJson: validationRulesSchema,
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
      validationJson: z
        .object({
          required: z.boolean().optional(),
          min: z.number().optional(),
          max: z.number().optional(),
          pattern: z.string().max(200).optional(),
          enumValues: z.array(z.string()).optional(),
          defaultValue: z.unknown().optional(),
        })
        .nullable(),
      sensitivity: sensitivityTierSchema,
      version: z.number().int(),
      createdAt: z.coerce.date(),
    }),
  ),
  payload: z.record(z.string(), z.unknown()),
});

export const upsertWorkflowPolicySchema = z.object({
  requireApproval: z.boolean(),
  allowTelegramTap: z.boolean().optional(),
  requireStepUpMfa: z.boolean().optional(),
  conditionsJson: z.record(z.string(), z.unknown()).nullable().optional(),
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
  currentPayload: z.record(z.string(), z.unknown()),
  proposedPayload: z.record(z.string(), z.unknown()),
  impactJson: z.record(z.string(), z.unknown()).nullable().optional(),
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
  currentPayload: z.record(z.string(), z.unknown()),
  rollbackTargetPayload: z.record(z.string(), z.unknown()),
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
  beforeAfterJson: z.record(z.string(), z.unknown()),
});

export const listWormAuditLogsQuerySchema = z.object({
  entityType: z.string().min(1).max(64).optional(),
  action: z.string().min(1).max(128).optional(),
  actorUserId: z.string().uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(50),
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

export class RegisterCustomFieldDto {
  @ApiProperty({ example: 'employee' }) entityType!: string;
  @ApiProperty({ example: 'shirt_size' }) fieldKey!: string;
  @ApiProperty({ example: 'Shirt Size' }) labelEn!: string;
  @ApiProperty({ example: 'ទំហំអាវ' }) labelKh!: string;
  @ApiProperty({ enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'] })
  dataType!: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  validationJson?: Record<string, unknown> | null;
  @ApiProperty({ enum: ['Basic', 'Personal', 'Sensitive'] })
  sensitivity!: string;
  @ApiPropertyOptional({ example: 1 }) version?: number;
}

export class UpdateCustomFieldDto {
  @ApiPropertyOptional() labelEn?: string;
  @ApiPropertyOptional() labelKh?: string;
  @ApiPropertyOptional({ enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'] })
  dataType?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  validationJson?: Record<string, unknown> | null;
  @ApiPropertyOptional({ enum: ['Basic', 'Personal', 'Sensitive'] })
  sensitivity?: string;
}

export class ValidateCustomFieldPayloadDto {
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  definitions!: Record<string, unknown>[];
  @ApiProperty({ type: 'object', additionalProperties: true })
  payload!: Record<string, unknown>;
}

export class UpsertWorkflowPolicyDto {
  @ApiProperty() requireApproval!: boolean;
  @ApiPropertyOptional() allowTelegramTap?: boolean;
  @ApiPropertyOptional() requireStepUpMfa?: boolean;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  conditionsJson?: Record<string, unknown> | null;
  @ApiPropertyOptional({ default: 100 }) priority?: number;
  @ApiPropertyOptional() validFrom?: string;
  @ApiPropertyOptional() validTo?: string | null;
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  stages!: Record<string, unknown>[];
}

export class EvaluateWorkflowDto {
  @ApiProperty() actionKey!: string;
  @ApiProperty() requesterId!: string;
  @ApiProperty() currentStageOrder!: number;
  @ApiProperty({
    enum: ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'ESCALATED', 'CANCELLED', 'INVALIDATED'],
  })
  currentState!: string;
  @ApiProperty({ enum: ['APPROVE', 'REJECT', 'CANCEL', 'ESCALATE'] })
  decision!: string;
  @ApiProperty() expectedTargetVersion!: number;
  @ApiProperty() actualTargetVersion!: number;
  @ApiPropertyOptional() approvalsInStage?: number;
  @ApiPropertyOptional() workflowId?: string;
  @ApiPropertyOptional() comment?: string | null;
}

export class DecideApprovalDto {
  @ApiProperty({ enum: ['APPROVE', 'REJECT', 'CANCEL', 'ESCALATE'] })
  decision!: string;
  @ApiProperty({ example: 1 })
  actualTargetVersion!: number;
  @ApiPropertyOptional() comment?: string | null;
  @ApiPropertyOptional({ enum: ['WEB', 'TELEGRAM', 'MOBILE', 'API'], default: 'WEB' })
  channel?: string;
}

export class RunSandboxDraftDto {
  @ApiProperty({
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
  @ApiProperty() entityType!: string;
  @ApiPropertyOptional() entityId?: string | null;
  @ApiProperty() versionTag!: string;
  @ApiProperty() baseVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  currentPayload!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  proposedPayload!: Record<string, unknown>;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  impactJson?: Record<string, unknown> | null;
  @ApiProperty() summaryEn!: string;
  @ApiProperty() summaryKh!: string;
  @ApiProperty() validFrom!: string;
  @ApiPropertyOptional() validTo?: string | null;
  @ApiProperty() isStatutoryOverride!: boolean;
  @ApiPropertyOptional() overrideJustification?: string | null;
  @ApiPropertyOptional() supersedesId?: string | null;
}

export class PrepareRollbackDto {
  @ApiProperty({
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
  @ApiProperty() entityType!: string;
  @ApiPropertyOptional() entityId?: string | null;
  @ApiProperty() targetSnapshotId!: string;
  @ApiProperty() newVersionTag!: string;
  @ApiProperty() baseVersion!: number;
  @ApiProperty({ type: 'object', additionalProperties: true })
  currentPayload!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  rollbackTargetPayload!: Record<string, unknown>;
  @ApiProperty() summaryEn!: string;
  @ApiProperty() summaryKh!: string;
  @ApiProperty() validFrom!: string;
}

export class AppendWormAuditDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  snapshotId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  changeRequestId?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  workflowId?: string | null;
  @ApiProperty() action!: string;
  @ApiProperty() entityType!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  entityId?: string | null;
  @ApiPropertyOptional() isStatutoryOverride?: boolean;
  @ApiPropertyOptional({ type: String, nullable: true })
  summaryEn?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  summaryKh?: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  beforeAfterJson!: Record<string, unknown>;
}

export class ReadOnlyReportQueryDto {
  @ApiProperty({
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
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  orderBy?: { field: string; direction: 'asc' | 'desc' };
  @ApiPropertyOptional({ default: 50, maximum: 500 }) limit?: number;
  @ApiPropertyOptional({ default: 0, minimum: 0 }) offset?: number;
}

// ============================================================================
// RFC 9457 Problem Details & Typed OpenAPI Response DTOs
// ============================================================================

export class ProblemDetailsErrorDto {
  @ApiPropertyOptional({ type: String }) field?: string;
  @ApiPropertyOptional({ type: String }) code?: string;
  @ApiProperty({ type: String }) message!: string;
}

export class ProblemDetailsDto {
  @ApiProperty({ type: String, example: 'https://docs.nexhr.io/problems/http-400' })
  type!: string;
  @ApiProperty({ type: String, example: 'BAD REQUEST' })
  title!: string;
  @ApiProperty({ type: Number, example: 400 })
  status!: number;
  @ApiProperty({ type: String, example: 'Validation failed' })
  detail!: string;
  @ApiProperty({ type: String, example: '/api/v1/config/custom-fields' })
  instance!: string;
  @ApiPropertyOptional({ type: [ProblemDetailsErrorDto] })
  errors?: ProblemDetailsErrorDto[];
}

export class ValidationIssueDto {
  @ApiProperty({ type: String, example: 'badge_code' })
  path!: string;
  @ApiProperty({ type: String, example: 'Invalid input' })
  message!: string;
}

export class CustomFieldValidationRulesDto {
  @ApiPropertyOptional({ type: Boolean }) required?: boolean;
  @ApiPropertyOptional({ type: Number }) min?: number;
  @ApiPropertyOptional({ type: Number }) max?: number;
  @ApiPropertyOptional({ type: String }) pattern?: string;
  @ApiPropertyOptional({ type: [String] }) enumValues?: string[];
  @ApiPropertyOptional({ type: Object, nullable: true }) defaultValue?: unknown;
}

export class CustomFieldDefinitionResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) fieldDefId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiProperty({ type: String, example: 'employee' }) entityType!: string;
  @ApiProperty({ type: String, example: 'shirt_size' }) fieldKey!: string;
  @ApiProperty({ type: String, example: 'Shirt Size' }) labelEn!: string;
  @ApiProperty({ type: String, example: 'ទំហំអាវ' }) labelKh!: string;
  @ApiProperty({ enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'] })
  dataType!: string;
  @ApiProperty({ type: () => CustomFieldValidationRulesDto, nullable: true })
  validationJson!: CustomFieldValidationRulesDto | null;
  @ApiProperty({ enum: ['Basic', 'Personal', 'Sensitive'] })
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
  @ApiProperty({ enum: ['SEQ', 'PAR_ALL', 'PAR_ANY'] }) mode!: string;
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
    enum: ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'ESCALATED', 'CANCELLED', 'INVALIDATED'],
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
    enum: ['DRAFT', 'PENDING', 'APPROVED', 'REJECTED', 'ESCALATED', 'CANCELLED', 'INVALIDATED'],
  })
  nextState?: string;
  @ApiPropertyOptional({ type: Number, nullable: true }) nextStageOrder?: number | null;
  @ApiPropertyOptional({ type: String, nullable: true }) escalateToRef?: string | null;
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
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  diffJson!: unknown[];
  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  impactJson!: Record<string, unknown> | null;
  @ApiProperty({ type: String }) summaryEn!: string;
  @ApiProperty({ type: String }) summaryKh!: string;
  @ApiProperty({ type: String, format: 'date-time' }) effectiveFrom!: Date;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  revertOfId!: string | null;
  @ApiProperty({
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
  @ApiProperty({ type: 'array', items: { type: 'object' }, nullable: true })
  sandboxDiffJson!: unknown[] | null;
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
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  diff!: unknown[];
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
  @ApiProperty({ type: Number }) total!: number;
  @ApiProperty({ type: Number }) page!: number;
  @ApiProperty({ type: Number }) limit!: number;
}

export class ChainVerificationResponseDto {
  @ApiProperty({ type: Boolean }) valid!: boolean;
  @ApiProperty({ type: Number }) entryCount!: number;
  @ApiProperty({ type: String, nullable: true }) headHash!: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  brokenAtId!: string | null;
  @ApiProperty({ type: String }) reason!: string;
}

export class ReadOnlyReportQueryResponseDto {
  @ApiProperty({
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
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  rows!: Record<string, unknown>[];
  @ApiProperty({ type: Number }) limit!: number;
  @ApiProperty({ type: Number }) offset!: number;
  @ApiProperty({ type: Number }) returnedCount!: number;
}
