import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { z } from 'zod';
import {
  FacetBucketDto,
  PageInfoDto,
  SortDirection,
  type ListEnvelope,
} from '../../../../common/dto/list-query.dto';
import {
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  DEPARTURE_REASONS,
  EMPLOYEE_SORT_FIELDS,
  EMPLOYEE_STATUSES,
  FDC_ALERT_FILTERS,
  PAY_BASES,
  RESIDENCY_STATUSES,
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
  CONTRACT_STATUSES,
  CONTRACT_TYPES,
  DEPARTURE_REASONS,
  EMPLOYEE_SORT_FIELDS,
  EMPLOYEE_STATUSES,
  FDC_ALERT_FILTERS,
  PAY_BASES,
  RESIDENCY_STATUSES,
};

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

export const tenantBrandingSchema = z
  .object({
    primaryHex: z
      .string()
      .max(32)
      .regex(HEX_COLOR_REGEX, 'primaryHex must be a valid hex color (e.g. #1E40AF).')
      .nullable()
      .optional(),
    logoObjectKey: z
      .string()
      .max(512)
      .refine(
        (val) => !val.includes('..') && !val.startsWith('/'),
        'logoObjectKey cannot contain path traversal or start with "/".',
      )
      .nullable()
      .optional(),
  })
  .strict();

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

export class TenantBrandingDto {
  @ApiPropertyOptional({ type: String, example: '#1E40AF', nullable: true })
  primaryHex?: string | null;

  @ApiPropertyOptional({
    type: String,
    example: 'tenants/jl-enterprise/logo.png',
    nullable: true,
  })
  logoObjectKey?: string | null;
}

export class UpdateTenantDto {
  @ApiPropertyOptional({ example: 'JL Enterprise Co., Ltd.' })
  companyName?: string;

  @ApiPropertyOptional({ example: 'សិប្បកម្ម ជេអិល' })
  khmerName?: string;

  @ApiPropertyOptional({
    type: String,
    example: 'K001-901234567',
    nullable: true,
  })
  taxId?: string | null;

  @ApiPropertyOptional({ example: 'USD' })
  defaultCurrency?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  retentionPolicyJson?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: () => TenantBrandingDto,
    nullable: true,
  })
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
  @ApiProperty({ example: 'Phnom Penh HQ' })
  branchName!: string;

  @ApiPropertyOptional({ default: false })
  isPilot?: boolean;

  @ApiPropertyOptional({ default: 150 })
  radiusMeters?: number;

  @ApiPropertyOptional({ type: [String] })
  deviceIps?: string[];

  @ApiPropertyOptional({ type: Number, nullable: true, example: 11.5564 })
  latitude?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 104.9282 })
  longitude?: number | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  geofencePolygon?: Record<string, unknown> | null;
}

export class UpdateBranchDto {
  @ApiPropertyOptional({ example: 'Phnom Penh HQ - Main' })
  branchName?: string;

  @ApiPropertyOptional()
  isPilot?: boolean;

  @ApiPropertyOptional()
  radiusMeters?: number;

  @ApiPropertyOptional({ type: [String] })
  deviceIps?: string[];

  @ApiPropertyOptional({ type: Number, nullable: true, example: 11.5564 })
  latitude?: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 104.9282 })
  longitude?: number | null;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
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
  })
  .strict();

export const updateDepartmentSchema = z
  .object({
    branchId: z.string().uuid().nullable().optional(),
    parentDeptId: z.string().uuid().nullable().optional(),
    deptName: z.string().min(1).max(200).optional(),
    costCenterCode: z.string().max(64).nullable().optional(),
  })
  .strict();

export class CreateDepartmentDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  parentDeptId?: string | null;

  @ApiProperty({ example: 'Production Operations' })
  deptName!: string;

  @ApiPropertyOptional({ type: String, example: 'CC-PROD-01', nullable: true })
  costCenterCode?: string | null;
}

export class UpdateDepartmentDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  parentDeptId?: string | null;

  @ApiPropertyOptional({ example: 'Production & QA' })
  deptName?: string;

  @ApiPropertyOptional({ type: String, example: 'CC-PROD-02', nullable: true })
  costCenterCode?: string | null;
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
  contractType!: ContractTypeValue;

  @ApiPropertyOptional({ enum: PAY_BASES, default: 'MONTHLY_FIXED' })
  payBasis?: PayBasisValue;

  @ApiProperty({
    example: '450.00',
    description: 'Encrypted server-side with AES-256-GCM',
  })
  baseSalary!: string;

  @ApiPropertyOptional({ default: 'USD' })
  salaryCurrency?: string;

  @ApiProperty({ format: 'date', example: '2026-01-01' })
  validFrom!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2026-12-31',
    nullable: true,
  })
  validTo?: string | null;

  @ApiPropertyOptional({ example: 0 })
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({ example: 0 })
  priorFdcGrossWagesTotal?: number;

  @ApiPropertyOptional({ default: 3, minimum: 0, maximum: 3 })
  probationMonths?: number;

  @ApiPropertyOptional({ enum: CONTRACT_STATUSES, default: 'RUNNING' })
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

export class ListEmployeesQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  branchId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  departmentId?: string;

  @ApiPropertyOptional({ enum: EMPLOYEE_STATUSES, example: 'ACTIVE' })
  status?: EmployeeStatusValue;

  @ApiPropertyOptional({
    enum: CONTRACT_TYPES,
    example: 'FDC',
    description: 'Filter employees by active RUNNING contract type.',
  })
  contractType?: ContractTypeValue;

  @ApiPropertyOptional({
    enum: FDC_ALERT_FILTERS,
    example: 'WARN_90D_CAP',
    description:
      'Filter employees by computed 24-month FDC statutory tenure alert.',
  })
  fdcAlert?: FdcAlertFilterValue;

  @ApiPropertyOptional({
    example: 'សុភា',
    description:
      'Bilingual EN/KH search across employeeCode, fullNameEn, fullNameKh, and linked userAccount.email.',
  })
  q?: string;

  @ApiPropertyOptional({ example: 'Sok', deprecated: true })
  search?: string;

  @ApiPropertyOptional({
    enum: EMPLOYEE_SORT_FIELDS,
    example: 'employeeCode',
    default: 'employeeCode',
  })
  sortBy?: EmployeeSortFieldValue;

  @ApiPropertyOptional({ enum: SortDirection, default: SortDirection.ASC })
  sortDir?: SortDirection;

  @ApiPropertyOptional({ type: String })
  cursor?: string;

  @ApiPropertyOptional({ type: Number, default: 25, minimum: 1, maximum: 200 })
  limit?: number;

  @ApiPropertyOptional({ type: Boolean, default: false })
  includeFacets?: boolean;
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
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  managerId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  userId?: string | null;

  @ApiProperty({ example: 'EMP-0001' })
  employeeCode!: string;

  @ApiProperty({ example: 'Sok Dara' })
  fullNameEn!: string;

  @ApiProperty({ example: 'សុខ ដារ៉ា' })
  fullNameKh!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Plaintext national ID (encrypted server-side via AES-256-GCM with AAD)',
  })
  nationalId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Legacy alias for nationalId (encrypted server-side if plaintext)',
  })
  nationalIdEnc?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  nssfId?: string | null;

  @ApiPropertyOptional({ type: String, example: 'ABA', nullable: true })
  bankCode?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Plaintext bank account number (encrypted server-side via AES-256-GCM with AAD)',
  })
  bankAccount?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'Legacy alias for bankAccount (encrypted server-side if plaintext)',
  })
  bankAccountEnc?: string | null;

  @ApiPropertyOptional({ default: 0, minimum: 0, maximum: 20 })
  dependentsCount?: number;

  @ApiPropertyOptional({ enum: RESIDENCY_STATUSES, default: 'RESIDENT' })
  residencyStatus?: ResidencyStatusValue;

  @ApiPropertyOptional({ default: true })
  enableSalaryTax?: boolean;

  @ApiPropertyOptional({ default: true })
  enableSeniority?: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  payGroupId?: string | null;

  @ApiPropertyOptional({
    type: String,
    pattern: '^[0-9]{1,9}$',
    nullable: true,
  })
  devicePin?: string | null;

  @ApiProperty({ format: 'date', example: '2026-01-01' })
  hireDate!: string;

  @ApiPropertyOptional({ enum: EMPLOYEE_STATUSES, default: 'ACTIVE' })
  status?: EmployeeStatusValue;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  customFields?: Record<string, unknown> | null;

  @ApiPropertyOptional({
    type: () => InitialContractDto,
    nullable: true,
    description:
      'Optional initial RUNNING contract created atomically in the same transaction',
  })
  initialContract?: InitialContractDto | null;
}

export class UpdateEmployeeDto {
  @ApiPropertyOptional({ format: 'uuid' })
  branchId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  departmentId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  managerId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  userId?: string | null;

  @ApiPropertyOptional()
  fullNameEn?: string;

  @ApiPropertyOptional()
  fullNameKh?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  nationalId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  nationalIdEnc?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  nssfId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  bankCode?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  bankAccount?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  bankAccountEnc?: string | null;

  @ApiPropertyOptional({ minimum: 0, maximum: 20 })
  dependentsCount?: number;

  @ApiPropertyOptional({ enum: RESIDENCY_STATUSES })
  residencyStatus?: ResidencyStatusValue;

  @ApiPropertyOptional()
  enableSalaryTax?: boolean;

  @ApiPropertyOptional()
  enableSeniority?: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  payGroupId?: string | null;

  @ApiPropertyOptional({
    type: String,
    pattern: '^[0-9]{1,9}$',
    nullable: true,
  })
  devicePin?: string | null;

  @ApiPropertyOptional({ enum: EMPLOYEE_STATUSES })
  status?: EmployeeStatusValue;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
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
// CSV Bulk Import (PEO-05: POST /api/v1/employees/import-csv)
// ---------------------------------------------------------------------------

export const importEmployeesCsvSchema = z
  .object({
    csvText: z.string().min(1).max(2_000_000),
    dryRun: z.boolean().optional(),
  })
  .strict();

export class ImportEmployeesCsvDto {
  @ApiProperty({
    description:
      'UTF-8 CSV text with header: employeeCode,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency',
    example:
      'employeeCode,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency\nJL-101,សុខ ដារ៉ា,Sok Dara,M,2026-01-01,JL-PP-HQ,CC-PRODUCTION,FDC,2026-01-01,2026-12-31,450.00,USD',
  })
  csvText!: string;

  @ApiPropertyOptional({ default: false })
  dryRun?: boolean;
}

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

export const importOpeningBalancesSchema = z
  .object({
    items: z.array(importOpeningBalanceItemSchema).min(1).max(500),
  })
  .strict();

export class OpeningWageHistoryEntryDto {
  @ApiProperty({ example: '2025-12' })
  period!: string;

  @ApiProperty({ example: 500 })
  grossWage!: number;

  @ApiProperty({ example: 'USD' })
  currency!: string;

  @ApiProperty({ example: 26 })
  workedDays!: number;
}

export class OpeningLeaveBalanceEntryDto {
  @ApiProperty({ example: 'AL' })
  leaveTypeCode!: string;

  @ApiProperty({ example: 18 })
  balanceDays!: number;

  @ApiProperty({ format: 'date', example: '2026-01-01' })
  asOfDate!: string;
}

export class SaveOpeningBalancesDto {
  @ApiProperty({ type: [OpeningWageHistoryEntryDto] })
  opening6mWageHistory!: OpeningWageHistoryEntryDto[];

  @ApiProperty({ example: 156, minimum: 0, maximum: 156 })
  openingWorkedDaysInSemester!: number;

  @ApiProperty({ type: [OpeningLeaveBalanceEntryDto] })
  openingLeaveBalances!: OpeningLeaveBalanceEntryDto[];

  @ApiPropertyOptional({ example: 6 })
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2025-07-01',
    nullable: true,
  })
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({ example: 1800 })
  priorFdcGrossWagesTotal?: number;
}

export class ImportOpeningBalanceItemDto extends SaveOpeningBalancesDto {
  @ApiPropertyOptional({ format: 'uuid' })
  employeeId?: string;

  @ApiPropertyOptional({ example: 'JL-001' })
  employeeCode?: string;
}

export class ImportOpeningBalancesDto {
  @ApiProperty({ type: [ImportOpeningBalanceItemDto] })
  items!: ImportOpeningBalanceItemDto[];
}

export class ImportOpeningBalanceResultItemDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiPropertyOptional({ example: 'JL-001' })
  employeeCode?: string;

  @ApiProperty()
  ok!: boolean;

  @ApiPropertyOptional()
  error?: string;
}

export class ImportOpeningBalancesResponseDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  succeeded!: number;

  @ApiProperty()
  failed!: number;

  @ApiProperty({ format: 'uuid' })
  auditId!: string;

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
  @ApiProperty({ format: 'date', example: '2026-12-31' })
  terminationDate!: string;

  @ApiProperty({ enum: DEPARTURE_REASONS })
  departureReason!: DepartureReasonValue;

  @ApiPropertyOptional()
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
  contractType!: ContractTypeValue;

  @ApiProperty({ enum: PAY_BASES, default: 'MONTHLY_FIXED' })
  payBasis!: PayBasisValue;

  @ApiProperty({
    example: '450.00',
    description: 'Encrypted server-side with AES-256-GCM',
  })
  baseSalary!: string;

  @ApiPropertyOptional({ default: 'USD' })
  salaryCurrency?: string;

  @ApiProperty({ format: 'date', example: '2026-01-01' })
  validFrom!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    example: '2026-12-31',
    nullable: true,
  })
  validTo?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  supersedesContractId?: string | null;

  @ApiPropertyOptional({
    example: 12,
    description: 'Server-computed from validFrom..validTo for FDC contracts',
  })
  cumulativeFdcMonths?: number;

  @ApiPropertyOptional({ example: 0 })
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({ example: 0 })
  priorFdcGrossWagesTotal?: number;

  @ApiPropertyOptional({ default: 3, minimum: 0, maximum: 3 })
  probationMonths?: number;

  @ApiPropertyOptional({ enum: CONTRACT_STATUSES, default: 'RUNNING' })
  status?: ContractStatusValue;
}

export class UpdateContractDto {
  @ApiPropertyOptional({ enum: CONTRACT_TYPES })
  contractType?: ContractTypeValue;

  @ApiPropertyOptional({ enum: PAY_BASES })
  payBasis?: PayBasisValue;

  @ApiPropertyOptional({ example: '500.00' })
  baseSalary?: string;

  @ApiPropertyOptional()
  salaryCurrency?: string;

  @ApiPropertyOptional({ format: 'date' })
  validFrom?: string;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  validTo?: string | null;

  @ApiPropertyOptional()
  cumulativeFdcMonths?: number;

  @ApiPropertyOptional()
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional()
  priorFdcGrossWagesTotal?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 3 })
  probationMonths?: number;

  @ApiPropertyOptional()
  tacitUdcConversionPending?: boolean;

  @ApiPropertyOptional({ enum: CONTRACT_STATUSES })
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
