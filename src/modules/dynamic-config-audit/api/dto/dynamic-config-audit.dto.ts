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

export const registerCustomFieldSchema = z.object({
  tenantId: z.string().uuid(),
  entityType: z.string().min(1).max(64),
  fieldKey: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
  labelEn: z.string().min(1).max(128),
  labelKh: z.string().min(1).max(128),
  dataType: customFieldDataTypeSchema,
  validationJson: z
    .object({
      required: z.boolean().optional(),
      min: z.number().optional(),
      max: z.number().optional(),
      pattern: z.string().optional(),
      enumValues: z.array(z.string()).optional(),
      defaultValue: z.unknown().optional(),
    })
    .nullable()
    .optional(),
  sensitivity: sensitivityTierSchema,
  version: z.number().int().min(1).optional(),
});

export const validateCustomFieldPayloadSchema = z.object({
  definitions: z.array(
    z.object({
      fieldDefId: z.string(),
      tenantId: z.string().uuid(),
      entityType: z.string(),
      fieldKey: z.string(),
      labelEn: z.string(),
      labelKh: z.string(),
      dataType: customFieldDataTypeSchema,
      validationJson: z
        .object({
          required: z.boolean().optional(),
          min: z.number().optional(),
          max: z.number().optional(),
          pattern: z.string().optional(),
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
  cacheKey: z.string().optional(),
});

export const evaluateWorkflowSchema = z.object({
  actionKey: z.string().min(1).max(64),
  tenantId: z.string().uuid().optional(),
  requesterId: z.string().uuid(),
  actorUserId: z.string().uuid(),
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
});

export const runSandboxDraftSchema = z.object({
  tenantId: z.string().uuid(),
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
  requestedById: z.string().uuid(),
});

export const prepareRollbackSchema = z.object({
  tenantId: z.string().uuid(),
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
  requestedById: z.string().uuid(),
});

export const appendWormAuditSchema = z.object({
  tenantId: z.string().uuid(),
  actorUserId: z.string().uuid(),
  actorKind: z.enum(['HUMAN', 'SYSTEM', 'BOT']).optional(),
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

export const readOnlyReportQuerySchema = z.object({
  tenantId: z.string().uuid(),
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
  @ApiProperty() tenantId!: string;
  @ApiProperty() entityType!: string;
  @ApiProperty() fieldKey!: string;
  @ApiProperty() labelEn!: string;
  @ApiProperty() labelKh!: string;
  @ApiProperty({ enum: ['STRING', 'NUMBER', 'BOOLEAN', 'DATE', 'ENUM', 'ARRAY'] })
  dataType!: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  validationJson?: Record<string, unknown> | null;
  @ApiProperty({ enum: ['Basic', 'Personal', 'Sensitive'] })
  sensitivity!: string;
  @ApiPropertyOptional() version?: number;
}

export class ValidateCustomFieldPayloadDto {
  @ApiProperty({ type: 'array', items: { type: 'object' } })
  definitions!: Record<string, unknown>[];
  @ApiProperty({ type: 'object', additionalProperties: true })
  payload!: Record<string, unknown>;
  @ApiPropertyOptional() cacheKey?: string;
}

export class EvaluateWorkflowDto {
  @ApiProperty() actionKey!: string;
  @ApiPropertyOptional() tenantId?: string;
  @ApiProperty() requesterId!: string;
  @ApiProperty() actorUserId!: string;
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
}

export class RunSandboxDraftDto {
  @ApiProperty() tenantId!: string;
  @ApiProperty() moduleKey!: string;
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
  @ApiProperty() requestedById!: string;
}

export class PrepareRollbackDto {
  @ApiProperty() tenantId!: string;
  @ApiProperty() moduleKey!: string;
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
  @ApiProperty() requestedById!: string;
}

export class AppendWormAuditDto {
  @ApiProperty() tenantId!: string;
  @ApiProperty() actorUserId!: string;
  @ApiPropertyOptional({ enum: ['HUMAN', 'SYSTEM', 'BOT'] })
  actorKind?: string;
  @ApiPropertyOptional() snapshotId?: string | null;
  @ApiPropertyOptional() changeRequestId?: string | null;
  @ApiPropertyOptional() workflowId?: string | null;
  @ApiProperty() action!: string;
  @ApiProperty() entityType!: string;
  @ApiPropertyOptional() entityId?: string | null;
  @ApiPropertyOptional() isStatutoryOverride?: boolean;
  @ApiPropertyOptional() summaryEn?: string | null;
  @ApiPropertyOptional() summaryKh?: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  beforeAfterJson!: Record<string, unknown>;
}

export class ReadOnlyReportQueryDto {
  @ApiProperty() tenantId!: string;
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
