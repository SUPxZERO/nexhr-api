import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import {
  TenantBrandTokensDto,
  TenantBrandingDto,
  tenantBrandingSchema,
} from './tenant-branch-config.dto';

export * from './tenant-branch-config.dto';
import {
  BulkIdsRequestDto,
  bulkIdsSchema,
} from '../../../../common/dto/bulk-action.dto';
import {
  FacetBucketDto,
  PageInfoDto,
  SortDirection,
  type ListEnvelope,
} from '../../../../common/dto/list-query.dto';
import {
  SpreadsheetImportRequestDto,
  spreadsheetFormatQuerySchema,
  spreadsheetImportBaseSchema,
  spreadsheetImportRequestSchema,
} from '../../../../common/dto/spreadsheet-io.dto';
import {
  BULK_EMPLOYEE_ACTIONS,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  DEPARTURE_REASONS,
  EMPLOYEE_SORT_FIELDS,
  EMPLOYEE_STATUSES,
  FDC_ALERT_FILTERS,
  PAY_BASES,
  RESIDENCY_STATUSES,
  type BulkEmployeeActionValue,
  type ContractStatusValue,
  type ContractTypeValue,
  type DepartureReasonValue,
  type EmployeeSortFieldValue,
  type EmployeeStatusValue,
  type FdcAlertFilterValue,
  type PayBasisValue,
  type ResidencyStatusValue,
} from '../../data-access/interfaces/core-hr.repository.interface';

export {
  BULK_EMPLOYEE_ACTIONS,
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  DEPARTURE_REASONS,
  EMPLOYEE_SORT_FIELDS,
  EMPLOYEE_STATUSES,
  FDC_ALERT_FILTERS,
  PAY_BASES,
  RESIDENCY_STATUSES,
};
export type { BulkEmployeeActionValue };

export const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const ISO_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
export const DEVICE_PIN_REGEX = /^[0-9]{1,9}$/;
export const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{3,8}$/;
export const CURRENCY_CODE_REGEX = /^[A-Za-z]{3,8}$/;
export const NON_NEGATIVE_DECIMAL_STRING_REGEX = /^\d{1,12}(\.\d{1,4})?$/;
export const CSV_FORMULA_PREFIX_REGEX = /^[=+\-@\t\r]/;

const DANGEROUS_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_JSON_DEPTH = 6;
const MAX_JSON_KEYS = 100;
const MAX_JSON_BYTES = 65_536;

function inspectSafeJsonValue(
  value: unknown,
  depth: number,
  state: { keyCount: number },
  ctx: z.RefinementCtx,
  path: (string | number)[],
): void {
  if (depth > MAX_JSON_DEPTH) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message: `JSON nesting depth cannot exceed ${MAX_JSON_DEPTH}.`,
    });
    return;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path,
      message: 'Non-finite numbers (NaN/Infinity) are not allowed in JSON.',
    });
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      inspectSafeJsonValue(value[i], depth + 1, state, ctx, [...path, i]);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (DANGEROUS_JSON_KEYS.has(key)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [...path, key],
          message: `Forbidden object key "${key}".`,
        });
        return;
      }
      state.keyCount += 1;
      if (state.keyCount > MAX_JSON_KEYS) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path,
          message: `JSON object cannot exceed ${MAX_JSON_KEYS} total keys.`,
        });
        return;
      }
      inspectSafeJsonValue(
        (value as Record<string, unknown>)[key],
        depth + 1,
        state,
        ctx,
        [...path, key],
      );
    }
  }
}

export const safeJsonObjectSchema = z
  .unknown()
  .superRefine((val, ctx) => {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Expected a plain JSON object.',
      });
      return;
    }
    inspectSafeJsonValue(val, 1, { keyCount: 0 }, ctx, []);
    try {
      if (Buffer.byteLength(JSON.stringify(val), 'utf8') > MAX_JSON_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `JSON payload cannot exceed ${MAX_JSON_BYTES} bytes.`,
        });
      }
    } catch {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'JSON payload must be serializable.',
      });
    }
  })
  .pipe(z.record(z.unknown()));

export const nonNegativeDecimalInputSchema = z.union([
  z
    .string()
    .trim()
    .max(32)
    .regex(
      NON_NEGATIVE_DECIMAL_STRING_REGEX,
      'Must be a non-negative decimal string (up to 4 decimal places).',
    ),
  z.number().finite().nonnegative().max(1_000_000_000),
]);

export function isValidIsoDateString(value: string): boolean {
  if (!ISO_DATE_REGEX.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export const isoDateSchema = z
  .string()
  .regex(ISO_DATE_REGEX, 'Expected ISO date in YYYY-MM-DD format')
  .refine(isValidIsoDateString, 'Invalid calendar date in YYYY-MM-DD format');

export const nullableIsoDateSchema = z
  .union([isoDateSchema, z.literal(''), z.null()])
  .optional()
  .transform((val): string | null | undefined => (val === '' ? null : val));

export const isoMonthOrDateSchema = z
  .string()
  .refine(
    (val) => ISO_MONTH_REGEX.test(val) || isValidIsoDateString(val),
    'Expected ISO period in YYYY-MM or YYYY-MM-DD format',
  );

export const nullableDevicePinSchema = z
  .union([
    z
      .string()
      .regex(DEVICE_PIN_REGEX, 'devicePin must be 1 to 9 numeric digits'),
    z.literal(''),
    z.null(),
  ])
  .optional()
  .transform((val): string | null | undefined => (val === '' ? null : val));

/**
 * Canonical contract status schema (`RUNNING | SUPERSEDED | TERMINATED | EXPIRED | CANCELLED`).
 * Maps legacy incoming `'ACTIVE'` -> `'RUNNING'` cleanly while rejecting bogus values.
 */
export const contractStatusInputSchema = z
  .enum([...CONTRACT_STATUSES, 'ACTIVE'] as const)
  .transform(
    (val): ContractStatusValue => (val === 'ACTIVE' ? 'RUNNING' : val),
  );

// ---------------------------------------------------------------------------
// Tenants
// ---------------------------------------------------------------------------

export const updateTenantSchema = z
  .object({
    companyName: z.string().min(1).max(200).optional(),
    khmerName: z.string().min(1).max(200).optional(),
    taxId: z.string().max(64).nullable().optional(),
    defaultCurrency: z.string().min(3).max(8).optional(),
    retentionPolicyJson: safeJsonObjectSchema.nullable().optional(),
    brandingJson: tenantBrandingSchema.nullable().optional(),
  })
  .strict();

export class UpdateTenantDto {
  @ApiPropertyOptional({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'JL Enterprise Co., Ltd.',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  companyName?: string;

  @ApiPropertyOptional({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'សិប្បកម្ម ជេអិល',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  khmerName?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 64,
    example: 'K001-901234567',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  taxId?: string | null;

  @ApiPropertyOptional({
    type: String,
    minLength: 3,
    maxLength: 8,
    example: 'USD',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(8)
  defaultCurrency?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  retentionPolicyJson?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: () => TenantBrandingDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TenantBrandingDto)
  brandingJson?: TenantBrandingDto | null;
}

export class TenantResponseDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty()
  companyName!: string;

  @ApiProperty()
  khmerName!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  taxId!: string | null;

  @ApiProperty()
  domainSlug!: string;

  @ApiProperty()
  status!: string;

  @ApiProperty()
  defaultCurrency!: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  retentionPolicyJson!: unknown | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  brandingJson!: unknown | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '/api/v1/tenants/current/assets/logo',
  })
  logoUrl?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '/api/v1/tenants/current/assets/stamp',
  })
  stampUrl?: string | null;

  @ApiPropertyOptional({
    type: () => TenantBrandTokensDto,
    nullable: true,
  })
  tokens?: TenantBrandTokensDto | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class AuditEntrySummaryDto {
  @ApiProperty({ format: 'uuid' })
  auditId!: string;

  @ApiProperty()
  action!: string;

  @ApiProperty()
  entityType!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  entityId!: string | null;

  @ApiProperty({ format: 'uuid' })
  actorUserId!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  summaryEn!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  summaryKh!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class TenantSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty()
  totalEmployees!: number;

  @ApiProperty()
  activeEmployees!: number;

  @ApiProperty()
  branchCount!: number;

  @ApiProperty()
  departmentCount!: number;

  @ApiProperty()
  pendingLeaveRequests!: number;

  @ApiProperty()
  pendingLeaveCount!: number;

  @ApiPropertyOptional({ type: String, nullable: true, example: '2026-12' })
  latestPayrollPeriod!: string | null;

  @ApiProperty({ example: 42500000 })
  latestPayrollNetKhr!: number;

  @ApiProperty()
  activeJobsCount!: number;

  @ApiProperty()
  openJobsCount!: number;

  @ApiProperty()
  activeCandidatesCount!: number;

  @ApiProperty({ type: [AuditEntrySummaryDto] })
  recentAuditEntries!: AuditEntrySummaryDto[];
}

// ---------------------------------------------------------------------------
// Branches
// ---------------------------------------------------------------------------

export const createBranchSchema = z
  .object({
    branchName: z.string().min(1).max(200),
    isPilot: z.boolean().optional(),
    radiusMeters: z.number().int().min(10).max(50000).optional(),
    deviceIps: z.array(z.string().min(1).max(64)).max(200).optional(),
    latitude: z.number().finite().min(-90).max(90).nullable().optional(),
    longitude: z.number().finite().min(-180).max(180).nullable().optional(),
    geofencePolygon: safeJsonObjectSchema.nullable().optional(),
  })
  .strict();

export const updateBranchSchema = z
  .object({
    branchName: z.string().min(1).max(200).optional(),
    isPilot: z.boolean().optional(),
    radiusMeters: z.number().int().min(10).max(50000).optional(),
    deviceIps: z.array(z.string().min(1).max(64)).max(200).optional(),
    latitude: z.number().finite().min(-90).max(90).nullable().optional(),
    longitude: z.number().finite().min(-180).max(180).nullable().optional(),
    geofencePolygon: safeJsonObjectSchema.nullable().optional(),
  })
  .strict();

export class CreateBranchDto {
  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'Phnom Penh HQ',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  branchName!: string;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isPilot?: boolean;

  @ApiPropertyOptional({
    type: Number,
    default: 150,
    minimum: 10,
    maximum: 50000,
  })
  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(50000)
  radiusMeters?: number;

  @ApiPropertyOptional({ type: [String], maxItems: 200 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  deviceIps?: string[];

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: -90,
    maximum: 90,
    example: 11.5564,
  })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: -180,
    maximum: 180,
    example: 104.9282,
  })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  geofencePolygon?: Record<string, unknown> | null;
}

export class UpdateBranchDto {
  @ApiPropertyOptional({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'Phnom Penh HQ - Main',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  branchName?: string;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  isPilot?: boolean;

  @ApiPropertyOptional({ type: Number, minimum: 10, maximum: 50000 })
  @IsOptional()
  @IsInt()
  @Min(10)
  @Max(50000)
  radiusMeters?: number;

  @ApiPropertyOptional({ type: [String], maxItems: 200 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  deviceIps?: string[];

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: -90,
    maximum: 90,
    example: 11.5564,
  })
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude?: number | null;

  @ApiPropertyOptional({
    type: Number,
    nullable: true,
    minimum: -180,
    maximum: 180,
    example: 104.9282,
  })
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude?: number | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  geofencePolygon?: Record<string, unknown> | null;
}

export class BranchResponseDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty()
  branchName!: string;

  @ApiProperty()
  isPilot!: boolean;

  @ApiProperty()
  radiusMeters!: number;

  @ApiProperty({ type: [String] })
  deviceIps!: string[];

  @ApiPropertyOptional({ type: Number, nullable: true, example: 11.5564 })
  latitude!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 104.9282 })
  longitude!: number | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  geofencePolygon!: Record<string, unknown> | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

// ---------------------------------------------------------------------------
// Departments
// ---------------------------------------------------------------------------

export const createDepartmentSchema = z
  .object({
    branchId: z.string().uuid().nullable().optional(),
    parentDeptId: z.string().uuid().nullable().optional(),
    deptName: z.string().min(1).max(200),
    costCenterCode: z.string().max(64).nullable().optional(),
    defaultRoleId: z.string().uuid().nullable().optional(),
    defaultApproverRef: z.string().max(128).nullable().optional(),
  })
  .strict();

export const updateDepartmentSchema = z
  .object({
    branchId: z.string().uuid().nullable().optional(),
    parentDeptId: z.string().uuid().nullable().optional(),
    deptName: z.string().min(1).max(200).optional(),
    costCenterCode: z.string().max(64).nullable().optional(),
    defaultRoleId: z.string().uuid().nullable().optional(),
    defaultApproverRef: z.string().max(128).nullable().optional(),
  })
  .strict();

export class CreateDepartmentDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  branchId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  parentDeptId?: string | null;

  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'Production Operations',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  deptName!: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 64,
    example: 'CC-PROD-01',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  costCenterCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Optional default RBAC Role UUID auto-suggested for new hires in this department',
  })
  @IsOptional()
  @IsUUID('all')
  defaultRoleId?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 128,
    example: 'role:HR_ADMIN',
    nullable: true,
    description:
      'Optional fallback approver reference (user UUID, role key, or manager marker)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  defaultApproverRef?: string | null;
}

export class UpdateDepartmentDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  branchId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  parentDeptId?: string | null;

  @ApiPropertyOptional({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'Production & QA',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  deptName?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 64,
    example: 'CC-PROD-02',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  costCenterCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Optional default RBAC Role UUID auto-suggested for new hires in this department',
  })
  @IsOptional()
  @IsUUID('all')
  defaultRoleId?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 128,
    example: 'role:BRANCH_MANAGER',
    nullable: true,
    description:
      'Optional fallback approver reference (user UUID, role key, or manager marker)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  defaultApproverRef?: string | null;
}

export class DepartmentResponseDto {
  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  parentDeptId!: string | null;

  @ApiProperty()
  deptName!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  costCenterCode!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  defaultRoleId?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 128, nullable: true })
  defaultApproverRef?: string | null;

  @ApiPropertyOptional({ type: Number })
  version?: number;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

// ---------------------------------------------------------------------------
// Initial Contract & Contracts Schemas (shared by Employee atomic create)
// ---------------------------------------------------------------------------

export const initialContractSchema = z
  .object({
    contractType: z.enum(CONTRACT_TYPES),
    payBasis: z.enum(PAY_BASES).default('MONTHLY_FIXED'),
    baseSalary: nonNegativeDecimalInputSchema,
    salaryCurrency: z.string().min(3).max(8).optional(),
    validFrom: isoDateSchema,
    validTo: nullableIsoDateSchema,
    cumulativeFdcMonths: z.number().finite().min(0).max(600).optional(),
    priorCumulativeFdcMonths: z.number().finite().min(0).max(600).optional(),
    priorFdcStartDate: nullableIsoDateSchema,
    priorFdcGrossWagesTotal: z
      .number()
      .finite()
      .min(0)
      .max(100_000_000)
      .optional(),
    probationMonths: z.number().int().min(0).max(3).optional(),
    status: contractStatusInputSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.contractType === 'FDC' && !data.validTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validTo'],
        message:
          'Fixed-Duration Contracts (FDC) require an explicit validTo date (YYYY-MM-DD).',
      });
    }
  });

export class InitialContractDto {
  @ApiProperty({ enum: CONTRACT_TYPES })
  @IsIn(CONTRACT_TYPES)
  contractType!: ContractTypeValue;

  @ApiPropertyOptional({ enum: PAY_BASES, default: 'MONTHLY_FIXED' })
  @IsOptional()
  @IsIn(PAY_BASES)
  payBasis?: PayBasisValue;

  @ApiProperty({
    type: String,
    maxLength: 32,
    example: '450.00',
    description: 'Encrypted server-side with AES-256-GCM',
  })
  @IsString()
  @MaxLength(32)
  @Matches(NON_NEGATIVE_DECIMAL_STRING_REGEX)
  baseSalary!: string;

  @ApiPropertyOptional({
    type: String,
    minLength: 3,
    maxLength: 8,
    default: 'USD',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(8)
  salaryCurrency?: string;

  @ApiProperty({ type: String, format: 'date', example: '2026-01-01' })
  @IsString()
  @Matches(ISO_DATE_REGEX)
  validFrom!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2026-12-31',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  validTo?: string | null;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 600, example: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(600)
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 100_000_000,
    example: 0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  priorFdcGrossWagesTotal?: number;

  @ApiPropertyOptional({ type: Number, default: 3, minimum: 0, maximum: 3 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  probationMonths?: number;

  @ApiPropertyOptional({ enum: CONTRACT_STATUSES, default: 'RUNNING' })
  @IsOptional()
  @IsIn(CONTRACT_STATUSES)
  status?: ContractStatusValue;
}

// ---------------------------------------------------------------------------
// Employees
// ---------------------------------------------------------------------------

export const listEmployeesQuerySchema = z
  .object({
    branchId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    status: z.enum(EMPLOYEE_STATUSES).optional(),
    contractType: z.enum(CONTRACT_TYPES).optional(),
    fdcAlert: z.enum(FDC_ALERT_FILTERS).optional(),
    q: z.string().max(120).optional(),
    search: z.string().max(120).optional(),
    sortBy: z.enum(EMPLOYEE_SORT_FIELDS).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    cursor: z.string().max(512).optional(),
    limit: z.preprocess((v) => {
      if (v === undefined || v === null || v === '') return undefined;
      const n = typeof v === 'number' ? v : Number(v);
      return Number.isFinite(n) ? Math.trunc(n) : v;
    }, z.number().int().min(1).max(200).optional()),
    includeFacets: z.preprocess((v) => {
      if (v === undefined || v === null || v === '') return undefined;
      if (v === true || v === 'true' || v === '1') return true;
      if (v === false || v === 'false' || v === '0') return false;
      return v;
    }, z.boolean().optional()),
  })
  .strict();

export const exportEmployeesQuerySchema = z
  .object({
    branchId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    status: z.enum(EMPLOYEE_STATUSES).optional(),
    contractType: z.enum(CONTRACT_TYPES).optional(),
    fdcAlert: z.enum(FDC_ALERT_FILTERS).optional(),
    q: z.string().max(120).optional(),
    search: z.string().max(120).optional(),
    sortBy: z.enum(EMPLOYEE_SORT_FIELDS).optional(),
    sortDir: z.enum(['asc', 'desc']).optional(),
    format: spreadsheetFormatQuerySchema.shape.format,
  })
  .strict();

export class ExportEmployeesQueryDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  branchId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  departmentId?: string;

  @ApiPropertyOptional({ enum: EMPLOYEE_STATUSES, example: 'ACTIVE' })
  @IsOptional()
  @IsIn(EMPLOYEE_STATUSES)
  status?: EmployeeStatusValue;

  @ApiPropertyOptional({
    enum: CONTRACT_TYPES,
    example: 'FDC',
    description: 'Filter exported employees by active RUNNING contract type.',
  })
  @IsOptional()
  @IsIn(CONTRACT_TYPES)
  contractType?: ContractTypeValue;

  @ApiPropertyOptional({
    enum: FDC_ALERT_FILTERS,
    example: 'WARN_90D_CAP',
    description:
      'Filter exported employees by computed 24-month FDC statutory tenure alert.',
  })
  @IsOptional()
  @IsIn(FDC_ALERT_FILTERS)
  fdcAlert?: FdcAlertFilterValue;

  @ApiPropertyOptional({
    type: String,
    maxLength: 120,
    example: 'សុភា',
    description:
      'Bilingual EN/KH search across employeeCode, fullNameEn, fullNameKh, and linked userAccount.email.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 120,
    example: 'Sok',
    deprecated: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({
    enum: EMPLOYEE_SORT_FIELDS,
    example: 'employeeCode',
    default: 'employeeCode',
  })
  @IsOptional()
  @IsIn(EMPLOYEE_SORT_FIELDS)
  sortBy?: EmployeeSortFieldValue;

  @ApiPropertyOptional({ enum: SortDirection, default: SortDirection.ASC })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortDir?: SortDirection;
}

export class ListEmployeesQueryDto extends ExportEmployeesQueryDto {
  @ApiPropertyOptional({ type: String, maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiPropertyOptional({ type: Number, default: 25, minimum: 1, maximum: 200 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  includeFacets?: boolean;
}

export const bulkEmployeesActionSchema = bulkIdsSchema
  .extend({
    action: z.enum(BULK_EMPLOYEE_ACTIONS),
    targetStatus: z.enum(EMPLOYEE_STATUSES).optional(),
    targetBranchId: z.string().uuid().optional(),
    targetDepartmentId: z.string().uuid().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.action === 'CHANGE_STATUS' && !data.targetStatus) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetStatus'],
        message: 'targetStatus is required when action is CHANGE_STATUS.',
      });
    }
    if (data.action === 'TRANSFER_BRANCH' && !data.targetBranchId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetBranchId'],
        message: 'targetBranchId is required when action is TRANSFER_BRANCH.',
      });
    }
    if (data.action === 'TRANSFER_DEPARTMENT' && !data.targetDepartmentId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['targetDepartmentId'],
        message:
          'targetDepartmentId is required when action is TRANSFER_DEPARTMENT.',
      });
    }
  });

export class BulkEmployeesActionDto extends BulkIdsRequestDto {
  @ApiProperty({
    enum: BULK_EMPLOYEE_ACTIONS,
    description:
      'Bulk operation to apply across validated in-scope employee IDs.',
    example: 'CHANGE_STATUS',
  })
  @IsIn(BULK_EMPLOYEE_ACTIONS)
  action!: BulkEmployeeActionValue;

  @ApiPropertyOptional({
    enum: EMPLOYEE_STATUSES,
    description: 'Target employee status (required when action=CHANGE_STATUS).',
    example: 'ACTIVE',
  })
  @IsOptional()
  @IsIn(EMPLOYEE_STATUSES)
  targetStatus?: EmployeeStatusValue;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description:
      'Target branch UUID in active tenant (required when action=TRANSFER_BRANCH).',
  })
  @IsOptional()
  @IsUUID('all')
  targetBranchId?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description:
      'Target department UUID in active tenant (required when action=TRANSFER_DEPARTMENT; optional compatible department when action=TRANSFER_BRANCH).',
  })
  @IsOptional()
  @IsUUID('all')
  targetDepartmentId?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 500,
    description: 'Optional audit reason recorded in the WORM audit log.',
    example: 'Quarterly branch realignment',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export const createEmployeeSchema = z
  .object({
    branchId: z.string().uuid(),
    departmentId: z.string().uuid(),
    managerId: z.string().uuid().nullable().optional(),
    userId: z.string().uuid().nullable().optional(),
    employeeCode: z.string().min(1).max(64),
    fullNameEn: z.string().min(1).max(200),
    fullNameKh: z.string().min(1).max(200),
    nationalId: z.string().max(128).nullable().optional(),
    nationalIdEnc: z.string().max(1024).nullable().optional(),
    nssfId: z.string().max(64).nullable().optional(),
    bankCode: z.string().max(32).nullable().optional(),
    bankAccount: z.string().max(128).nullable().optional(),
    bankAccountEnc: z.string().max(1024).nullable().optional(),
    dependentsCount: z.number().int().min(0).max(20).optional(),
    residencyStatus: z.enum(RESIDENCY_STATUSES).optional(),
    enableSalaryTax: z.boolean().optional(),
    enableSeniority: z.boolean().optional(),
    payGroupId: z.string().uuid().nullable().optional(),
    devicePin: nullableDevicePinSchema,
    hireDate: isoDateSchema,
    status: z.enum(EMPLOYEE_STATUSES).optional(),
    customFields: safeJsonObjectSchema.nullable().optional(),
    initialContract: initialContractSchema.nullable().optional(),
  })
  .strict();

export const updateEmployeeSchema = z
  .object({
    branchId: z.string().uuid().optional(),
    departmentId: z.string().uuid().optional(),
    managerId: z.string().uuid().nullable().optional(),
    userId: z.string().uuid().nullable().optional(),
    fullNameEn: z.string().min(1).max(200).optional(),
    fullNameKh: z.string().min(1).max(200).optional(),
    nationalId: z.string().max(128).nullable().optional(),
    nationalIdEnc: z.string().max(1024).nullable().optional(),
    nssfId: z.string().max(64).nullable().optional(),
    bankCode: z.string().max(32).nullable().optional(),
    bankAccount: z.string().max(128).nullable().optional(),
    bankAccountEnc: z.string().max(1024).nullable().optional(),
    dependentsCount: z.number().int().min(0).max(20).optional(),
    residencyStatus: z.enum(RESIDENCY_STATUSES).optional(),
    enableSalaryTax: z.boolean().optional(),
    enableSeniority: z.boolean().optional(),
    payGroupId: z.string().uuid().nullable().optional(),
    devicePin: nullableDevicePinSchema,
    status: z.enum(EMPLOYEE_STATUSES).optional(),
    customFields: safeJsonObjectSchema.nullable().optional(),
  })
  .strict();

export class CreateEmployeeDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  branchId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  departmentId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  managerId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  userId?: string | null;

  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: 64,
    example: 'EMP-0001',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  employeeCode!: string;

  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'Sok Dara',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullNameEn!: string;

  @ApiProperty({
    type: String,
    minLength: 1,
    maxLength: 200,
    example: 'សុខ ដារ៉ា',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullNameKh!: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 128,
    nullable: true,
    description:
      'Plaintext national ID (encrypted server-side via AES-256-GCM with AAD)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nationalId?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1024,
    nullable: true,
    description:
      'Legacy alias for nationalId (encrypted server-side if plaintext)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  nationalIdEnc?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 64, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  nssfId?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 32,
    example: 'ABA',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  bankCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 128,
    nullable: true,
    description:
      'Plaintext bank account number (encrypted server-side via AES-256-GCM with AAD)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  bankAccount?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1024,
    nullable: true,
    description:
      'Legacy alias for bankAccount (encrypted server-side if plaintext)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  bankAccountEnc?: string | null;

  @ApiPropertyOptional({ type: Number, default: 0, minimum: 0, maximum: 20 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  dependentsCount?: number;

  @ApiPropertyOptional({ enum: RESIDENCY_STATUSES, default: 'RESIDENT' })
  @IsOptional()
  @IsIn(RESIDENCY_STATUSES)
  residencyStatus?: ResidencyStatusValue;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  enableSalaryTax?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  enableSeniority?: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  payGroupId?: string | null;

  @ApiPropertyOptional({
    type: String,
    pattern: '^[0-9]{1,9}$',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Matches(DEVICE_PIN_REGEX)
  devicePin?: string | null;

  @ApiProperty({ type: String, format: 'date', example: '2026-01-01' })
  @IsString()
  @Matches(ISO_DATE_REGEX)
  hireDate!: string;

  @ApiPropertyOptional({ enum: EMPLOYEE_STATUSES, default: 'ACTIVE' })
  @IsOptional()
  @IsIn(EMPLOYEE_STATUSES)
  status?: EmployeeStatusValue;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  customFields?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: () => InitialContractDto,
    nullable: true,
    description:
      'Optional initial RUNNING contract created atomically in the same transaction',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => InitialContractDto)
  initialContract?: InitialContractDto | null;
}

export class UpdateEmployeeDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  branchId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  departmentId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  managerId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  userId?: string | null;

  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullNameEn?: string;

  @ApiPropertyOptional({ type: String, minLength: 1, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fullNameKh?: string;

  @ApiPropertyOptional({ type: String, maxLength: 128, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nationalId?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 1024, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  nationalIdEnc?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 64, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  nssfId?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 32, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  bankCode?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 128, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  bankAccount?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 1024, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  bankAccountEnc?: string | null;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 20 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  dependentsCount?: number;

  @ApiPropertyOptional({ enum: RESIDENCY_STATUSES })
  @IsOptional()
  @IsIn(RESIDENCY_STATUSES)
  residencyStatus?: ResidencyStatusValue;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  enableSalaryTax?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  enableSeniority?: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  payGroupId?: string | null;

  @ApiPropertyOptional({
    type: String,
    pattern: '^[0-9]{1,9}$',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Matches(DEVICE_PIN_REGEX)
  devicePin?: string | null;

  @ApiPropertyOptional({ enum: EMPLOYEE_STATUSES })
  @IsOptional()
  @IsIn(EMPLOYEE_STATUSES)
  status?: EmployeeStatusValue;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @IsObject()
  customFields?: Record<string, unknown> | null;
}

export class FdcAlertSummaryDto {
  @ApiProperty({ example: 23 })
  totalCumulativeFdcMonths!: number;

  @ApiProperty({ example: 1 })
  remainingMonths!: number;

  @ApiPropertyOptional({
    type: String,
    enum: ['WARN_90D_CAP', 'TACIT_UDC_CONVERSION_PENDING'],
    nullable: true,
  })
  fdcCapAlert!: 'WARN_90D_CAP' | 'TACIT_UDC_CONVERSION_PENDING' | null;

  @ApiProperty({ example: false })
  tacitUdcConversionPending!: boolean;
}

export class ExtendedModuleCapabilityDto {
  @ApiProperty({ example: 'EXT-01' })
  code!: string;

  @ApiProperty({ example: 'Document Register & Expiry Alerts' })
  name!: string;

  @ApiProperty({ enum: ['R1B', 'R2', 'R3'] })
  phase!: 'R1B' | 'R2' | 'R3';
}

export class EmployeePublicResponseDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  managerId!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  userId!: string | null;

  @ApiProperty()
  employeeCode!: string;

  @ApiProperty()
  fullNameEn!: string;

  @ApiProperty()
  fullNameKh!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: '*****6789' })
  nationalIdMasked!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  nssfId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  bankCode!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '*****4321' })
  bankAccountMasked!: string | null;

  @ApiProperty()
  dependentsCount!: number;

  @ApiProperty({ enum: RESIDENCY_STATUSES })
  residencyStatus!: string;

  @ApiProperty()
  enableSalaryTax!: boolean;

  @ApiProperty()
  enableSeniority!: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  payGroupId!: string | null;

  @ApiProperty()
  version!: number;

  @ApiProperty({ type: Date })
  hireDate!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  terminationDate!: Date | null;

  @ApiPropertyOptional({
    type: String,
    enum: DEPARTURE_REASONS,
    nullable: true,
  })
  departureReason!: DepartureReasonValue | null;

  @ApiProperty({ enum: EMPLOYEE_STATUSES })
  status!: string;

  @ApiProperty()
  openingWorkedDaysInSemester!: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  customFields!: unknown | null;

  @ApiPropertyOptional({ type: FdcAlertSummaryDto })
  fdcAlert?: FdcAlertSummaryDto;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

// ---------------------------------------------------------------------------
// Org Tree (PEO-08: GET /api/v1/employees/org-tree)
// ---------------------------------------------------------------------------

export class OrgTreeNodeDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ example: 'JL-001' })
  employeeCode!: string;

  @ApiProperty({ example: 'Sok Dara' })
  fullNameEn!: string;

  @ApiProperty({ example: 'សុខ ដារ៉ា' })
  fullNameKh!: string;

  @ApiProperty({ enum: EMPLOYEE_STATUSES })
  status!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  branchName!: string;

  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiProperty()
  deptName!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  managerId!: string | null;

  @ApiPropertyOptional({ type: () => FdcAlertSummaryDto, nullable: true })
  fdcAlert!: FdcAlertSummaryDto | null;

  @ApiProperty({ type: () => [OrgTreeNodeDto] })
  directReports!: OrgTreeNodeDto[];
}

export class OrgTreeDepartmentNodeDto {
  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiProperty()
  deptName!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  costCenterCode!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  parentDeptId!: string | null;

  @ApiProperty()
  employeeCount!: number;

  @ApiProperty({ type: () => [OrgTreeNodeDto] })
  employees!: OrgTreeNodeDto[];

  @ApiProperty({ type: () => [OrgTreeDepartmentNodeDto] })
  childDepartments!: OrgTreeDepartmentNodeDto[];
}

export class OrgTreeBranchNodeDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty()
  branchName!: string;

  @ApiProperty()
  isPilot!: boolean;

  @ApiProperty()
  employeeCount!: number;

  @ApiProperty({ type: () => [OrgTreeDepartmentNodeDto] })
  departments!: OrgTreeDepartmentNodeDto[];
}

export class OrgTreeStatusSummaryDto {
  @ApiProperty()
  totalCount!: number;

  @ApiProperty()
  activeCount!: number;

  @ApiProperty()
  probationCount!: number;

  @ApiProperty()
  onLeaveCount!: number;

  @ApiProperty()
  suspendedCount!: number;

  @ApiProperty()
  terminatedCount!: number;

  @ApiProperty()
  fdcWarningCount!: number;
}

export class OrgTreeResponseDto extends OrgTreeStatusSummaryDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: () => OrgTreeStatusSummaryDto })
  summary!: OrgTreeStatusSummaryDto;

  @ApiProperty({ type: () => [OrgTreeBranchNodeDto] })
  branches!: OrgTreeBranchNodeDto[];

  @ApiProperty({ type: () => [OrgTreeNodeDto] })
  nodes!: OrgTreeNodeDto[];
}

// ---------------------------------------------------------------------------
// Excel (.xlsx) & CSV Bulk Import (PEO-05: POST /api/v1/employees/import-csv)
// ---------------------------------------------------------------------------

export const importEmployeesCsvSchema = spreadsheetImportRequestSchema;

export class ImportEmployeesCsvDto extends SpreadsheetImportRequestDto {}

export class CsvImportRowPreviewDto {
  @ApiProperty({ example: 2 })
  rowNumber!: number;

  @ApiProperty({ example: 'JL-101' })
  employeeCode!: string;

  @ApiProperty({ example: 'សុខ ដារ៉ា' })
  fullNameKh!: string;

  @ApiProperty({ example: 'Sok Dara' })
  fullNameEn!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'MALE' })
  gender!: string | null;

  @ApiProperty({ example: '2026-01-01' })
  hireDate!: string;

  @ApiProperty({ example: 'JL-PP-HQ' })
  branchCode!: string;

  @ApiProperty({ example: 'CC-PRODUCTION' })
  departmentCode!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  resolvedBranchId!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  resolvedDepartmentId!: string | null;

  @ApiProperty({ example: 'FDC' })
  contractType!: string;

  @ApiProperty({ example: '2026-01-01' })
  validFrom!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: '2026-12-31' })
  validTo!: string | null;

  @ApiProperty({ example: '450.00' })
  baseSalary!: string;

  @ApiProperty({ example: 'USD' })
  salaryCurrency!: string;

  @ApiProperty({ example: 12 })
  computedFdcMonths!: number;

  @ApiProperty({ example: true })
  valid!: boolean;

  @ApiProperty({ type: [String] })
  errors!: string[];
}

export class ImportEmployeesCsvResponseDto {
  @ApiProperty()
  dryRun!: boolean;

  @ApiProperty()
  valid!: boolean;

  @ApiProperty()
  totalRows!: number;

  @ApiProperty()
  validRows!: number;

  @ApiProperty()
  invalidRows!: number;

  @ApiProperty()
  createdCount!: number;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  auditId!: string | null;

  @ApiProperty({ type: [CsvImportRowPreviewDto] })
  rows!: CsvImportRowPreviewDto[];
}

// ---------------------------------------------------------------------------
// Opening Balances & Offboarding
// ---------------------------------------------------------------------------

const wageEntrySchema = z
  .object({
    period: isoMonthOrDateSchema,
    grossWage: z.number().finite().nonnegative().max(100_000_000),
    currency: z
      .string()
      .trim()
      .regex(CURRENCY_CODE_REGEX, 'Expected a 3-8 letter currency code.'),
    workedDays: z.number().finite().nonnegative().max(156),
  })
  .strict();

const leaveEntrySchema = z
  .object({
    leaveTypeCode: z
      .string()
      .trim()
      .min(1)
      .max(32)
      .refine(
        (val) => !CSV_FORMULA_PREFIX_REGEX.test(val),
        'leaveTypeCode cannot start with a formula-injection character.',
      ),
    balanceDays: z.number().finite().nonnegative().max(3650),
    asOfDate: isoDateSchema,
  })
  .strict();

export const saveOpeningBalancesSchema = z
  .object({
    opening6mWageHistory: z.array(wageEntrySchema).max(60),
    openingWorkedDaysInSemester: z.number().finite().min(0).max(156),
    openingLeaveBalances: z.array(leaveEntrySchema).max(50),
    priorCumulativeFdcMonths: z.number().finite().min(0).max(600).optional(),
    priorFdcStartDate: nullableIsoDateSchema,
    priorFdcGrossWagesTotal: z
      .number()
      .finite()
      .min(0)
      .max(100_000_000)
      .optional(),
  })
  .strict();

export const importOpeningBalanceItemSchema = saveOpeningBalancesSchema
  .extend({
    employeeId: z.string().uuid().optional(),
    employeeCode: z.string().min(1).max(64).optional(),
  })
  .strict()
  .refine(
    (item) =>
      Boolean(item.employeeId) ||
      Boolean(item.employeeCode && item.employeeCode.trim().length > 0),
    {
      message: 'Either employeeId or employeeCode must be provided.',
      path: ['employeeCode'],
    },
  );

export const importOpeningBalancesSchema = spreadsheetImportBaseSchema
  .extend({
    items: z.array(importOpeningBalanceItemSchema).min(1).max(500).optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const hasItems = Array.isArray(input.items) && input.items.length > 0;
    const hasFile =
      typeof input.fileBase64 === 'string' &&
      input.fileBase64.trim().length > 0;
    const hasCsv =
      typeof input.csvText === 'string' && input.csvText.trim().length > 0;

    if (!hasItems && !hasFile && !hasCsv) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Provide either items (non-empty array), fileBase64 (.xlsx/.csv), or csvText.',
      });
    }
    if (hasItems && (hasFile || hasCsv)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Provide either structured items OR a spreadsheet payload (fileBase64/csvText), not both.',
      });
    }
  });

export class OpeningWageHistoryEntryDto {
  @ApiProperty({ type: String, example: '2025-12' })
  @IsString()
  period!: string;

  @ApiProperty({
    type: Number,
    minimum: 0,
    maximum: 100_000_000,
    example: 500,
  })
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  grossWage!: number;

  @ApiProperty({ type: String, minLength: 3, maxLength: 8, example: 'USD' })
  @IsString()
  @Matches(CURRENCY_CODE_REGEX)
  currency!: string;

  @ApiProperty({ type: Number, minimum: 0, maximum: 156, example: 26 })
  @IsNumber()
  @Min(0)
  @Max(156)
  workedDays!: number;
}

export class OpeningLeaveBalanceEntryDto {
  @ApiProperty({ type: String, minLength: 1, maxLength: 32, example: 'AL' })
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  leaveTypeCode!: string;

  @ApiProperty({ type: Number, minimum: 0, maximum: 3650, example: 18 })
  @IsNumber()
  @Min(0)
  @Max(3650)
  balanceDays!: number;

  @ApiProperty({ type: String, format: 'date', example: '2026-01-01' })
  @IsString()
  @Matches(ISO_DATE_REGEX)
  asOfDate!: string;
}

export class SaveOpeningBalancesDto {
  @ApiProperty({ type: [OpeningWageHistoryEntryDto], maxItems: 60 })
  @IsArray()
  @ArrayMaxSize(60)
  @ValidateNested({ each: true })
  @Type(() => OpeningWageHistoryEntryDto)
  opening6mWageHistory!: OpeningWageHistoryEntryDto[];

  @ApiProperty({ type: Number, example: 156, minimum: 0, maximum: 156 })
  @IsNumber()
  @Min(0)
  @Max(156)
  openingWorkedDaysInSemester!: number;

  @ApiProperty({ type: [OpeningLeaveBalanceEntryDto], maxItems: 50 })
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => OpeningLeaveBalanceEntryDto)
  openingLeaveBalances!: OpeningLeaveBalanceEntryDto[];

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 600, example: 6 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(600)
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2025-07-01',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 100_000_000,
    example: 1800,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  priorFdcGrossWagesTotal?: number;
}

export class ImportOpeningBalanceItemDto extends SaveOpeningBalancesDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  employeeId?: string;

  @ApiPropertyOptional({
    type: String,
    minLength: 1,
    maxLength: 64,
    example: 'JL-001',
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  employeeCode?: string;
}

export class ImportOpeningBalancesDto extends SpreadsheetImportRequestDto {
  @ApiPropertyOptional({
    type: [ImportOpeningBalanceItemDto],
    minItems: 1,
    maxItems: 500,
    description:
      'Structured JSON batch of opening balances (optional when uploading fileBase64 or csvText).',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => ImportOpeningBalanceItemDto)
  items?: ImportOpeningBalanceItemDto[];
}

export class ImportOpeningBalanceResultItemDto {
  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiPropertyOptional({ type: String, example: 'JL-001' })
  employeeCode?: string;

  @ApiPropertyOptional({ type: Number, example: 2 })
  rowNumber?: number;

  @ApiProperty({ type: Boolean })
  ok!: boolean;

  @ApiPropertyOptional({ type: String })
  error?: string;
}

export class ImportOpeningBalancesResponseDto {
  @ApiPropertyOptional({ type: Boolean, default: false })
  dryRun?: boolean;

  @ApiProperty({ type: Number })
  total!: number;

  @ApiProperty({ type: Number })
  succeeded!: number;

  @ApiProperty({ type: Number })
  failed!: number;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  auditId!: string | null;

  @ApiProperty({ type: [ImportOpeningBalanceResultItemDto] })
  results!: ImportOpeningBalanceResultItemDto[];
}

export const executeOffboardingBundleSchema = z
  .object({
    terminationDate: isoDateSchema,
    departureReason: z.enum(DEPARTURE_REASONS),
    reasonNote: z.string().max(1000).optional(),
  })
  .strict();

export class ExecuteOffboardingBundleDto {
  @ApiProperty({ type: String, format: 'date', example: '2026-12-31' })
  @IsString()
  @Matches(ISO_DATE_REGEX)
  terminationDate!: string;

  @ApiProperty({ enum: DEPARTURE_REASONS })
  @IsIn(DEPARTURE_REASONS)
  departureReason!: DepartureReasonValue;

  @ApiPropertyOptional({ type: String, maxLength: 1000 })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reasonNote?: string;
}

export class OffboardingBundleResponseDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ enum: EMPLOYEE_STATUSES })
  status!: string;

  @ApiProperty({ type: Date })
  terminationDate!: Date;

  @ApiProperty({ enum: DEPARTURE_REASONS })
  departureReason!: DepartureReasonValue;

  @ApiProperty()
  contractsClosedCount!: number;

  @ApiProperty()
  userAccountDeactivated!: boolean;

  @ApiProperty()
  biometricWipeQueued!: boolean;

  @ApiProperty({ format: 'uuid' })
  auditId!: string;
}

// ---------------------------------------------------------------------------
// Contracts & FDC Tenure
// ---------------------------------------------------------------------------

export const createContractSchema = z
  .object({
    contractType: z.enum(CONTRACT_TYPES),
    payBasis: z.enum(PAY_BASES).default('MONTHLY_FIXED'),
    baseSalary: nonNegativeDecimalInputSchema,
    salaryCurrency: z.string().min(3).max(8).optional(),
    validFrom: isoDateSchema,
    validTo: nullableIsoDateSchema,
    supersedesContractId: z.string().uuid().nullable().optional(),
    cumulativeFdcMonths: z.number().finite().min(0).max(600).optional(),
    priorCumulativeFdcMonths: z.number().finite().min(0).max(600).optional(),
    priorFdcStartDate: nullableIsoDateSchema,
    priorFdcGrossWagesTotal: z
      .number()
      .finite()
      .min(0)
      .max(100_000_000)
      .optional(),
    probationMonths: z.number().int().min(0).max(3).optional(),
    status: contractStatusInputSchema.optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.contractType === 'FDC' && !data.validTo) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validTo'],
        message:
          'Fixed-Duration Contracts (FDC) require an explicit validTo date (YYYY-MM-DD).',
      });
    }
  });

export const updateContractSchema = z
  .object({
    contractType: z.enum(CONTRACT_TYPES).optional(),
    payBasis: z.enum(PAY_BASES).optional(),
    baseSalary: nonNegativeDecimalInputSchema.optional(),
    salaryCurrency: z.string().min(3).max(8).optional(),
    validFrom: isoDateSchema.optional(),
    validTo: nullableIsoDateSchema,
    cumulativeFdcMonths: z.number().finite().min(0).max(600).optional(),
    priorCumulativeFdcMonths: z.number().finite().min(0).max(600).optional(),
    priorFdcStartDate: nullableIsoDateSchema,
    priorFdcGrossWagesTotal: z
      .number()
      .finite()
      .min(0)
      .max(100_000_000)
      .optional(),
    probationMonths: z.number().int().min(0).max(3).optional(),
    tacitUdcConversionPending: z.boolean().optional(),
    status: contractStatusInputSchema.optional(),
  })
  .strict();

export class CreateContractDto {
  @ApiProperty({ enum: CONTRACT_TYPES })
  @IsIn(CONTRACT_TYPES)
  contractType!: ContractTypeValue;

  @ApiProperty({ enum: PAY_BASES, default: 'MONTHLY_FIXED' })
  @IsIn(PAY_BASES)
  payBasis!: PayBasisValue;

  @ApiProperty({
    type: String,
    maxLength: 32,
    example: '450.00',
    description: 'Encrypted server-side with AES-256-GCM',
  })
  @IsString()
  @MaxLength(32)
  @Matches(NON_NEGATIVE_DECIMAL_STRING_REGEX)
  baseSalary!: string;

  @ApiPropertyOptional({
    type: String,
    minLength: 3,
    maxLength: 8,
    default: 'USD',
  })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(8)
  salaryCurrency?: string;

  @ApiProperty({ type: String, format: 'date', example: '2026-01-01' })
  @IsString()
  @Matches(ISO_DATE_REGEX)
  validFrom!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2026-12-31',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  validTo?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  supersedesContractId?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 600,
    example: 12,
    description: 'Server-computed from validFrom..validTo for FDC contracts',
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(600)
  cumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 600, example: 0 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(600)
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 100_000_000,
    example: 0,
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  priorFdcGrossWagesTotal?: number;

  @ApiPropertyOptional({ type: Number, default: 3, minimum: 0, maximum: 3 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  probationMonths?: number;

  @ApiPropertyOptional({ enum: CONTRACT_STATUSES, default: 'RUNNING' })
  @IsOptional()
  @IsIn(CONTRACT_STATUSES)
  status?: ContractStatusValue;
}

export class UpdateContractDto {
  @ApiPropertyOptional({ enum: CONTRACT_TYPES })
  @IsOptional()
  @IsIn(CONTRACT_TYPES)
  contractType?: ContractTypeValue;

  @ApiPropertyOptional({ enum: PAY_BASES })
  @IsOptional()
  @IsIn(PAY_BASES)
  payBasis?: PayBasisValue;

  @ApiPropertyOptional({ type: String, maxLength: 32, example: '500.00' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(NON_NEGATIVE_DECIMAL_STRING_REGEX)
  baseSalary?: string;

  @ApiPropertyOptional({ type: String, minLength: 3, maxLength: 8 })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(8)
  salaryCurrency?: string;

  @ApiPropertyOptional({ type: String, format: 'date' })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  validFrom?: string;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  validTo?: string | null;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 600 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(600)
  cumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 600 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(600)
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_REGEX)
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 100_000_000 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(100_000_000)
  priorFdcGrossWagesTotal?: number;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 3 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(3)
  probationMonths?: number;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  tacitUdcConversionPending?: boolean;

  @ApiPropertyOptional({ enum: CONTRACT_STATUSES })
  @IsOptional()
  @IsIn(CONTRACT_STATUSES)
  status?: ContractStatusValue;
}

export class ContractResponseDto {
  @ApiProperty({ format: 'uuid' })
  contractId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ enum: CONTRACT_TYPES })
  contractType!: ContractTypeValue;

  @ApiProperty({ enum: PAY_BASES })
  payBasis!: PayBasisValue;

  @ApiPropertyOptional({ type: String, example: '450.00', nullable: true })
  baseSalary!: string | null;

  @ApiPropertyOptional({ type: String, example: 'USD', nullable: true })
  salaryCurrency!: string | null;

  @ApiProperty({ type: Date })
  validFrom!: Date;

  @ApiPropertyOptional({ type: Date, nullable: true })
  validTo!: Date | null;

  @ApiProperty()
  version!: number;

  @ApiProperty()
  cumulativeFdcMonths!: number;

  @ApiProperty()
  priorCumulativeFdcMonths!: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  priorFdcGrossWagesTotal!: number | null;

  @ApiProperty()
  probationMonths!: number;

  @ApiProperty()
  tacitUdcConversionPending!: boolean;

  @ApiProperty({ enum: CONTRACT_STATUSES })
  status!: ContractStatusValue;
}

export class FdcTenureEvaluationResponseDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty()
  totalCumulativeFdcMonths!: number;

  @ApiProperty({ example: 24 })
  maxAllowedMonths!: number;

  @ApiProperty()
  remainingMonths!: number;

  @ApiProperty()
  tacitUdcConversionPending!: boolean;

  @ApiPropertyOptional({
    type: String,
    enum: ['WARN_90D_CAP', 'TACIT_UDC_CONVERSION_PENDING'],
    nullable: true,
  })
  fdcCapAlert!: 'WARN_90D_CAP' | 'TACIT_UDC_CONVERSION_PENDING' | null;

  @ApiProperty({ example: 3 })
  probationCapMonths!: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  alertThresholdDays!: number | null;
}

export class EmployeeDetailResponseDto extends EmployeePublicResponseDto {
  @ApiPropertyOptional({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    nullable: true,
  })
  opening6mWageHistory?: unknown | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  devicePin?: string | null;

  @ApiPropertyOptional({ type: () => ContractResponseDto, nullable: true })
  activeContract!: ContractResponseDto | null;

  @ApiProperty({ type: () => FdcTenureEvaluationResponseDto })
  fdcTenure!: FdcTenureEvaluationResponseDto;
}

export class EmployeeListFacetsDto {
  @ApiProperty({ type: [FacetBucketDto] })
  status!: FacetBucketDto[];

  @ApiProperty({ type: [FacetBucketDto] })
  branchId!: FacetBucketDto[];

  @ApiProperty({ type: [FacetBucketDto] })
  departmentId!: FacetBucketDto[];

  @ApiPropertyOptional({ type: [FacetBucketDto] })
  contractType?: FacetBucketDto[];

  @ApiPropertyOptional({ type: [FacetBucketDto] })
  fdcAlert?: FacetBucketDto[];
}

export class EmployeeListEnvelopeDto
  implements ListEnvelope<EmployeePublicResponseDto>
{
  @ApiProperty({ type: [EmployeePublicResponseDto] })
  items!: EmployeePublicResponseDto[];

  @ApiProperty({ type: PageInfoDto })
  pageInfo!: PageInfoDto;

  @ApiPropertyOptional({ type: () => EmployeeListFacetsDto })
  facets?: EmployeeListFacetsDto & Record<string, FacetBucketDto[]>;
}
