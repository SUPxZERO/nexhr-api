import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateNested,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { MAX_BULK_ITEMS } from '../../../../common/dto/bulk-action.dto';
import {
  ProblemDetailsDto,
  ProblemDetailsErrorDto,
} from '../../../../common/dto/problem-details.dto';
import {
  ListQueryDto,
  SortDirection,
  createListEnvelopeDto,
} from '../../../../common/dto/list-query.dto';
import {
  SPREADSHEET_FORMATS,
  type SpreadsheetFormat,
} from '../../../../common/dto/spreadsheet-io.dto';
import { UUID_REGEX } from '../../../../common/utils/uuid.util';
import type { FormulaNode } from '../../services/sub-modules/statutory-inheritance-formula.service';

export {
  ProblemDetailsDto,
  ProblemDetailsDto as PayrollProblemDetailsDto,
  ProblemDetailsErrorDto,
  ProblemDetailsErrorDto as PayrollProblemDetailsErrorDto,
};

const NON_NEGATIVE_DECIMAL_RE = /^\d+(\.\d{1,6})?$/;
const STRICT_POSITIVE_DECIMAL_RE = /^(?:0\.\d*[1-9]\d*|[1-9]\d*(?:\.\d{1,6})?)$/;
const SIGNED_DECIMAL_RE = /^-?\d+(\.\d{1,6})?$/;
const PERIOD_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const ISO_DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const SAFE_VAR_NAME_RE =
  /^(?!__(?:proto|defineGetter|defineSetter|lookupGetter|lookupSetter)__$)(?!constructor$)(?!prototype$)[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_COMPONENT_CODE_RE =
  /^(?!__(?:proto|defineGetter|defineSetter|lookupGetter|lookupSetter)__$)(?!constructor$)(?!prototype$)[A-Za-z][A-Za-z0-9_]*$/;
const SAFE_STATUS_FILTER_RE = /^[A-Za-z_]{1,32}$/;

const STATUTORY_EXPORT_FORMATS = ['csv', 'xlsx'] as const;
export type StatutoryExportFormat = (typeof STATUTORY_EXPORT_FORMATS)[number];

const GL_JOURNAL_EXPORT_FORMATS = ['json', 'csv', 'xlsx'] as const;
export type GlJournalExportFormat = (typeof GL_JOURNAL_EXPORT_FORMATS)[number];

function normalizeOptionalLowerFormat(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed.length === 0 ? undefined : trimmed;
  }
  return value;
}

/**
 * Matches either a canonical composite payslip identifier `<cycleUuid>:<positiveInt>`
 * (matching `PayslipDetailResponseDto.payslipId`) or an employee UUID within the cycle.
 */
export const PAYSLIP_BULK_ID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?::[1-9]\d{0,9})?$/i;

export function isValidStrictCalendarDate(value: unknown): boolean {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) {
    return false;
  }
  const [y, m, d] = value.split('-').map((n) => Number.parseInt(n, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

@ValidatorConstraint({ name: 'strictPayrollCalendarDate', async: false })
export class StrictPayrollCalendarDateConstraint
  implements ValidatorConstraintInterface
{
  validate(value: unknown): boolean {
    if (value === undefined || value === null) return true;
    return isValidStrictCalendarDate(value);
  }

  defaultMessage(): string {
    return 'Date must be a valid calendar date in YYYY-MM-DD format (no impossible dates such as 2026-02-31).';
  }
}

// ---------------------------------------------------------------------------
// Formula AST Recursive Sub-DTO (replaces bare `Object` on formulaAst & ast)
// ---------------------------------------------------------------------------

export class FormulaAstNodeDto implements FormulaNode {
  @ApiProperty({
    type: String,
    enum: ['CONST', 'VAR', 'ADD', 'SUB', 'MUL', 'DIV', 'MIN', 'MAX'],
    example: 'MUL',
  })
  @IsIn(['CONST', 'VAR', 'ADD', 'SUB', 'MUL', 'DIV', 'MIN', 'MAX'])
  op!: 'CONST' | 'VAR' | 'ADD' | 'SUB' | 'MUL' | 'DIV' | 'MIN' | 'MAX';

  @ApiPropertyOptional({ type: String, example: '0.05' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(SIGNED_DECIMAL_RE, {
    message: 'Formula CONST value must be a finite decimal string',
  })
  value?: string;

  @ApiPropertyOptional({ type: String, example: 'BASE_SALARY' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(SAFE_VAR_NAME_RE, {
    message: 'Formula VAR name must be a safe identifier (no prototype keys)',
  })
  name?: string;

  @ApiPropertyOptional({ type: () => [FormulaAstNodeDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @ValidateNested({ each: true })
  @Type(() => FormulaAstNodeDto)
  args?: FormulaAstNodeDto[];
}

// ---------------------------------------------------------------------------
// Request DTOs (with strict class-validator decorators)
// ---------------------------------------------------------------------------

export class StatutoryPreviewDto {
  @ApiProperty({
    type: String,
    example: '1200000',
    description: 'Base salary in KHR (non-negative decimal string)',
  })
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE, {
    message: 'baseSalaryKhr must be a non-negative decimal string',
  })
  baseSalaryKhr!: string;

  @ApiPropertyOptional({ type: String, example: '200000' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE, {
    message: 'allowancesKhr must be a non-negative decimal string',
  })
  allowancesKhr?: string;

  @ApiPropertyOptional({ type: String, example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(SIGNED_DECIMAL_RE)
  overtimePayKhr?: string;

  @ApiPropertyOptional({ type: String, example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE, {
    message: 'bonusKhr must be a non-negative decimal string',
  })
  bonusKhr?: string;

  @ApiPropertyOptional({ type: String, example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE, {
    message: 'fringeBenefitAmountKhr must be a non-negative decimal string',
  })
  fringeBenefitAmountKhr?: string;

  @ApiPropertyOptional({ type: Number, example: 1 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(30)
  dependentsCount?: number;

  @ApiPropertyOptional({
    type: String,
    enum: ['RESIDENT', 'NON_RESIDENT'],
    default: 'RESIDENT',
  })
  @IsOptional()
  @IsIn(['RESIDENT', 'NON_RESIDENT'])
  residencyStatus?: 'RESIDENT' | 'NON_RESIDENT';

  @ApiPropertyOptional({
    type: String,
    enum: ['UDC', 'FDC'],
    default: 'UDC',
  })
  @IsOptional()
  @IsIn(['UDC', 'FDC'])
  contractType?: 'UDC' | 'FDC';

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  enableSalaryTax?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  enableSeniority?: boolean;

  @ApiPropertyOptional({ type: Number, example: 156 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(366)
  workedDaysInSemester?: number;

  @ApiPropertyOptional({ type: Number, example: 12 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1200)
  tenureMonths?: number;

  @ApiPropertyOptional({
    type: [String],
    example: ['1200000', '1200000', '1200000', '1200000', '1200000', '1200000'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsString({ each: true })
  @MaxLength(24, { each: true })
  @Matches(NON_NEGATIVE_DECIMAL_RE, { each: true })
  opening6mWageHistoryKhr?: string[];

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isSeniorityPayoutMonth?: boolean;

  @ApiPropertyOptional({ type: String, example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE)
  priorFdcGrossWagesTotalKhr?: string;

  @ApiPropertyOptional({ type: String, example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE)
  currentFdcGrossWagesTotalKhr?: string;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isFdcFinalSettlement?: boolean;

  @ApiPropertyOptional({ type: String, example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE, {
    message: 'loanDeductionKhr must be non-negative',
  })
  loanDeductionKhr?: string;

  @ApiPropertyOptional({ type: String, example: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE, {
    message: 'advanceDeductionKhr must be non-negative',
  })
  advanceDeductionKhr?: string;
}

export class CalculatePayrollCycleDto {
  @ApiProperty({ type: String, format: 'uuid', example: '00000000-0000-0000-0000-000000000010' })
  @IsString()
  @IsNotEmpty()
  @Matches(UUID_REGEX, { message: 'cycleId must be a valid UUID.' })
  cycleId!: string;

  @ApiProperty({ type: String, example: '2026-12' })
  @IsString()
  @Matches(PERIOD_MONTH_RE, { message: 'periodMonth must be YYYY-MM' })
  periodMonth!: string;

  @ApiProperty({ type: String, example: 'MAIN' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  cycleCode!: string;

  @ApiProperty({
    type: String,
    example: '4050.00',
    description: 'Official NBC USD/KHR exchange rate (must be strictly > 0; missing/invalid returns 422)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(24)
  nbcUsdKhrRate!: string;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isSeniorityPayoutMonth?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isFdcFinalSettlement?: boolean;
}

export class CalculateFinalSettlementDto {
  @ApiProperty({
    type: String,
    format: 'uuid',
    description: 'Target terminating/offboarded employee UUID',
  })
  @IsString()
  @Matches(UUID_REGEX, { message: 'employeeId must be a valid UUID.' })
  employeeId!: string;

  @ApiProperty({
    type: String,
    format: 'date',
    example: '2026-12-18',
    description: 'Employee effective termination / contract expiry date (YYYY-MM-DD)',
  })
  @IsString()
  @Matches(ISO_DATE_RE, { message: 'terminationDate must be YYYY-MM-DD' })
  @Validate(StrictPayrollCalendarDateConstraint)
  terminationDate!: string;

  @ApiPropertyOptional({
    type: String,
    example: '4050.00',
    description: 'Optional NBC USD/KHR exchange rate override (defaults to cycle rate)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(STRICT_POSITIVE_DECIMAL_RE)
  nbcUsdKhrRate?: string;

  @ApiPropertyOptional({
    type: String,
    example: '5.50',
    description: 'Optional unused Annual Leave days override (defaults to live LeaveBalance AL ledger)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE)
  unusedAnnualLeaveDays?: string;

  @ApiPropertyOptional({
    type: String,
    example: '405000',
    description: 'Optional unpaid StaffAdvance balance override in KHR (defaults to sum of active StaffAdvances)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE)
  unpaidAdvanceOverrideKhr?: string;

  @ApiPropertyOptional({
    type: String,
    example: '0',
    description: 'Optional accelerated pre-2019 seniority back-pay days on non-fault UDC exit',
  })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE)
  includePre2019BackPayDays?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description: 'Persist final settlement Payslip, LineItems, FIFO StaffAdvance deduction, and RuleExecutionTrace into the cycle',
  })
  @IsOptional()
  @IsBoolean()
  persistToCycle?: boolean;
}

export class ApprovePayrollCycleDto {
  @ApiPropertyOptional({
    type: [String],
    default: [],
    description: 'Optional additional client reconciliation flags (server-side reconciliation always executes unconditionally)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  blockingErrors?: string[];

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Solo-Owner Four-Eyes override flag — ONLY permitted when caller is the sole active system-default OWNER in the tenant, Step-Up MFA is verified, and overrideReason is non-empty.',
  })
  @IsOptional()
  @IsBoolean()
  soloOwnerOverride?: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    example: 'Single-owner SME payroll sign-off with Step-Up MFA verification',
    description: 'Mandatory audit justification when soloOwnerOverride is true.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  overrideReason?: string | null;

  @ApiPropertyOptional({
    type: String,
    example: '123456',
    description: '6-digit TOTP Step-Up MFA code required when soloOwnerOverride is true.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'stepUpMfaCode must be a 6-digit TOTP code',
  })
  stepUpMfaCode?: string;
}

export class MarkPayrollCyclePaidDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'ABA-BATCH-202612-001',
    description: 'Optional bank disbursement / Bakong batch reference',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  paymentReference?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Disbursed via ABA Corporate IBanking',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  paidNote?: string | null;
}

export class ExportBankFileDto {
  @ApiPropertyOptional({ type: String, example: '2026-12' })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE)
  periodMonth?: string;

  @ApiProperty({
    type: String,
    enum: ['ABA', 'ACLEDA', 'CANADIA', 'WING', 'SATHAPANA'],
  })
  @IsIn(['ABA', 'ACLEDA', 'CANADIA', 'WING', 'SATHAPANA'])
  bankCode!: 'ABA' | 'ACLEDA' | 'CANADIA' | 'WING' | 'SATHAPANA';

  @ApiPropertyOptional({
    type: String,
    enum: [...STATUTORY_EXPORT_FORMATS],
    default: 'csv',
    description:
      'Export format: canonical bank portal CSV ("csv", default) or executive styled Excel workbook ("xlsx", base64-encoded).',
    example: 'csv',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    normalizeOptionalLowerFormat(value),
  )
  @IsIn(STATUTORY_EXPORT_FORMATS)
  format?: StatutoryExportFormat;
}

export class ExportGlJournalDto {
  @ApiPropertyOptional({ type: String, example: '2026-12' })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE)
  periodMonth?: string;

  @ApiPropertyOptional({
    type: String,
    enum: [...GL_JOURNAL_EXPORT_FORMATS],
    default: 'json',
    description:
      'Export format: canonical balanced GL journal JSON ("json", default), UTF-8 BOM CSV ("csv"), or executive styled Excel workbook ("xlsx", base64-encoded).',
    example: 'json',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    normalizeOptionalLowerFormat(value),
  )
  @IsIn(GL_JOURNAL_EXPORT_FORMATS)
  format?: GlJournalExportFormat;
}

export class ExportStatutoryDto {
  @ApiPropertyOptional({ type: String, example: '2026-12' })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE)
  periodMonth?: string;

  @ApiPropertyOptional({
    type: String,
    enum: [...STATUTORY_EXPORT_FORMATS],
    default: 'csv',
    description:
      'Export format: canonical statutory portal CSV ("csv", default) or executive styled Excel workbook ("xlsx", base64-encoded).',
    example: 'csv',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    normalizeOptionalLowerFormat(value),
  )
  @IsIn(STATUTORY_EXPORT_FORMATS)
  format?: StatutoryExportFormat;
}

export class ExportBakongKhqrDto {
  @ApiPropertyOptional({ type: String, example: '2026-12' })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE)
  periodMonth?: string;
}

export class CreatePayrollCycleDto {
  @ApiProperty({ type: String, example: '2026-12', description: 'Payroll period month (YYYY-MM)' })
  @IsString()
  @Matches(PERIOD_MONTH_RE, { message: 'periodMonth must be YYYY-MM' })
  periodMonth!: string;

  @ApiProperty({ type: String, example: 'MAIN', description: 'Unique cycle code within the period' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  cycleCode!: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['MONTHLY', 'BIMONTHLY_15D', 'WEEKLY', 'TEN_DAY', 'OFF_CYCLE', 'CUSTOM'],
    default: 'MONTHLY',
  })
  @IsOptional()
  @IsIn(['MONTHLY', 'BIMONTHLY_15D', 'WEEKLY', 'TEN_DAY', 'OFF_CYCLE', 'CUSTOM'])
  cycleType?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'branchId must be a valid UUID.' })
  branchId?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'payGroupId must be a valid UUID.' })
  payGroupId?: string | null;

  @ApiPropertyOptional({ type: Number, example: 30, default: 30 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(366)
  payCycleDays?: number;

  @ApiPropertyOptional({ type: String, format: 'date', example: '2026-12-01' })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_RE)
  @Validate(StrictPayrollCalendarDateConstraint)
  serviceStartDate?: string;

  @ApiPropertyOptional({ type: String, format: 'date', example: '2026-12-31' })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_RE)
  @Validate(StrictPayrollCalendarDateConstraint)
  serviceEndDate?: string;

  @ApiProperty({
    type: String,
    example: '4050.00',
    description: 'Official NBC USD/KHR exchange rate (must be strictly > 0)',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(24)
  nbcUsdKhrRate!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'snapshotId must be a valid UUID.' })
  snapshotId?: string | null;
}

export class CreatePayGroupDto {
  @ApiProperty({ type: String, example: 'HQ-MONTHLY' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  code!: string;

  @ApiProperty({ type: String, example: 'Headquarters Monthly Staff' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  nameEn!: string;

  @ApiProperty({ type: String, example: 'បុគ្គលិកប្រចាំខែទីស្នាក់ការកណ្តាល' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  nameKh!: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['MONTHLY', 'BIMONTHLY_15D', 'WEEKLY', 'TEN_DAY', 'OFF_CYCLE', 'CUSTOM'],
    default: 'MONTHLY',
  })
  @IsOptional()
  @IsIn(['MONTHLY', 'BIMONTHLY_15D', 'WEEKLY', 'TEN_DAY', 'OFF_CYCLE', 'CUSTOM'])
  cycleType?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['FIXED_26', 'CALENDAR_DAYS', 'SCHEDULED_WORKING_DAYS'],
    default: 'FIXED_26',
  })
  @IsOptional()
  @IsIn(['FIXED_26', 'CALENDAR_DAYS', 'SCHEDULED_WORKING_DAYS'])
  divisorMode?: string;

  @ApiPropertyOptional({ type: String, example: 'USD', default: 'USD' })
  @IsOptional()
  @IsIn(['USD', 'KHR'])
  defaultCurrency?: string;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  mtdTaxTrueUp?: boolean;

  @ApiPropertyOptional({ type: String, example: '0', default: '0' })
  @IsOptional()
  @IsString()
  @MaxLength(24)
  @Matches(NON_NEGATIVE_DECIMAL_RE)
  minNetPayKhr?: string;
}

export class CreatePayrollComponentDto {
  @ApiProperty({ type: String, example: 'ATTENDANCE_BONUS' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(SAFE_COMPONENT_CODE_RE, {
    message: 'Component code must be a safe identifier (no prototype keys)',
  })
  code!: string;

  @ApiProperty({ type: String, example: 'Attendance Bonus' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  nameEn!: string;

  @ApiProperty({ type: String, example: 'ប្រាក់រង្វាន់វត្តមាន' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  nameKh!: string;

  @ApiProperty({
    type: String,
    enum: ['EARNING', 'STATUTORY', 'DEDUCTION', 'EMPLOYER_CONTRIB'],
  })
  @IsIn(['EARNING', 'STATUTORY', 'DEDUCTION', 'EMPLOYER_CONTRIB'])
  phase!: 'EARNING' | 'STATUTORY' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';

  @ApiProperty({
    type: String,
    enum: [
      'FIXED',
      'RATE_X_METRIC',
      'PERCENT_OF',
      'TIERED_BRACKET',
      'FORMULA_AST',
      'STATUTORY_NSSF',
      'STATUTORY_TOS',
      'STATUTORY_PRAKAS443',
      'STATUTORY_FDC',
    ],
  })
  @IsIn([
    'FIXED',
    'RATE_X_METRIC',
    'PERCENT_OF',
    'TIERED_BRACKET',
    'FORMULA_AST',
    'STATUTORY_NSSF',
    'STATUTORY_TOS',
    'STATUTORY_PRAKAS443',
    'STATUTORY_FDC',
  ])
  calcMode!:
    | 'FIXED'
    | 'RATE_X_METRIC'
    | 'PERCENT_OF'
    | 'TIERED_BRACKET'
    | 'FORMULA_AST'
    | 'STATUTORY_NSSF'
    | 'STATUTORY_TOS'
    | 'STATUTORY_PRAKAS443'
    | 'STATUTORY_FDC';

  @ApiPropertyOptional({
    type: () => FormulaAstNodeDto,
    nullable: true,
    description: 'Safe decimal.js AST DAG node (max depth 8, max nodes 64; zero eval)',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => FormulaAstNodeDto)
  formulaAst?: FormulaAstNodeDto | null;

  @ApiPropertyOptional({ type: [String], default: [] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  @Matches(SAFE_COMPONENT_CODE_RE, {
    each: true,
    message: 'dependsOnCodes entries must be safe identifiers (no prototype keys)',
  })
  dependsOnCodes?: string[];

  @ApiPropertyOptional({ type: String, example: 'KHR', default: 'KHR' })
  @IsOptional()
  @IsIn(['USD', 'KHR'])
  currency?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['TAXABLE_TOS', 'FRINGE_BENEFIT_20PCT', 'TAX_EXEMPT'],
    default: 'TAXABLE_TOS',
  })
  @IsOptional()
  @IsIn(['TAXABLE_TOS', 'FRINGE_BENEFIT_20PCT', 'TAX_EXEMPT'])
  taxTreatment?: 'TAXABLE_TOS' | 'FRINGE_BENEFIT_20PCT' | 'TAX_EXEMPT';

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  nssfIncludable?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  seniorityBaseIncludable?: boolean;

  @ApiPropertyOptional({
    type: String,
    enum: ['CARRY_FORWARD', 'PARTIAL', 'WRITE_OFF_APPROVAL', 'BLOCK'],
    default: 'CARRY_FORWARD',
  })
  @IsOptional()
  @IsIn(['CARRY_FORWARD', 'PARTIAL', 'WRITE_OFF_APPROVAL', 'BLOCK'])
  shortfallPolicy?: 'CARRY_FORWARD' | 'PARTIAL' | 'WRITE_OFF_APPROVAL' | 'BLOCK';

  @ApiPropertyOptional({ type: Number, example: 100, default: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  priorityOrder?: number;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  visibleOnPayslip?: boolean;
}

export class ValidateFormulaAstDto {
  @ApiProperty({
    type: () => FormulaAstNodeDto,
    description: 'Pure decimal.js AST DAG root node (depth <= 8, nodes <= 64)',
  })
  @ValidateNested()
  @Type(() => FormulaAstNodeDto)
  ast!: FormulaAstNodeDto;
}

// ---------------------------------------------------------------------------
// Strict OpenAPI 3.1 Nested Response DTOs (ZERO bare `type: Object` fields!)
// ---------------------------------------------------------------------------

export class StatutoryNssfParametersDto {
  @ApiProperty({ type: [String], example: ['200000', '1200000'] })
  riskHealthClampKhr!: string[];

  @ApiProperty({ type: String, example: '0.008' })
  riskEmployerRate!: string;

  @ApiProperty({ type: String, example: '0.026' })
  healthEmployerRate!: string;

  @ApiProperty({ type: String, example: '31200' })
  healthEmployerCapKhr!: string;

  @ApiProperty({ type: [String], example: ['400000', '1200000'] })
  pensionClampKhr!: string[];

  @ApiProperty({ type: String, example: '0.020' })
  pensionEmployeeRate!: string;

  @ApiProperty({ type: String, example: '0.020' })
  pensionEmployerRate!: string;
}

export class StatutoryPrakas443ParametersDto {
  @ApiProperty({ type: String, example: '156' })
  workingDaysDivisor!: string;

  @ApiProperty({ type: Number, example: 156 })
  semesterDaysBase!: number;

  @ApiProperty({ type: Number, example: 78 })
  midSemesterMinDays!: number;

  @ApiProperty({ type: Number, example: 6 })
  minTenureMonths!: number;

  @ApiProperty({ type: String, example: '4000000' })
  annualExemptionCapKhr!: string;
}

export class StatutoryFdcParametersDto {
  @ApiProperty({ type: String, example: '0.05' })
  severanceRate!: string;
}

export class StatutoryGdtTosBracketDto {
  @ApiProperty({ type: String, example: '0' })
  minInclusiveKhr!: string;

  @ApiProperty({ type: String, nullable: true, example: '1500000' })
  maxInclusiveKhr!: string | null;

  @ApiProperty({ type: String, example: '0.00' })
  rate!: string;

  @ApiProperty({ type: String, example: '0' })
  deductionKhr!: string;
}

export class StatutoryGdtTosParametersDto {
  @ApiProperty({ type: String, example: '150000' })
  dependentReliefKhr!: string;

  @ApiProperty({ type: String, example: '0.20' })
  nonResidentRate!: string;

  @ApiProperty({ type: String, example: '0.20' })
  fbtEmployerRate!: string;

  @ApiProperty({ type: () => [StatutoryGdtTosBracketDto] })
  bracketsKhr!: StatutoryGdtTosBracketDto[];
}

export class StatutoryParametersResponseDto {
  @ApiProperty({ type: String, example: 'KH-MLVT-GDT-2026.1' })
  rulesetVersion!: string;

  @ApiProperty({ type: String, example: 'decimal.js (ROUND_HALF_EVEN)' })
  precisionEngine!: string;

  @ApiProperty({ type: () => StatutoryNssfParametersDto })
  nssf!: StatutoryNssfParametersDto;

  @ApiProperty({ type: () => StatutoryPrakas443ParametersDto })
  prakas443!: StatutoryPrakas443ParametersDto;

  @ApiProperty({ type: () => StatutoryFdcParametersDto })
  fdc!: StatutoryFdcParametersDto;

  @ApiProperty({ type: () => StatutoryGdtTosParametersDto })
  gdtTos!: StatutoryGdtTosParametersDto;

  @ApiProperty({ type: String, example: '100' })
  netRoundingKhr!: string;
}

export class PayGroupResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  payGroupId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, example: 'HQ-MONTHLY' })
  code!: string;

  @ApiProperty({ type: String })
  nameEn!: string;

  @ApiProperty({ type: String })
  nameKh!: string;

  @ApiProperty({ type: String })
  cycleType!: string;

  @ApiProperty({ type: String })
  divisorMode!: string;

  @ApiProperty({ type: String })
  defaultCurrency!: string;

  @ApiProperty({ type: Boolean })
  mtdTaxTrueUp!: boolean;

  @ApiProperty({ type: String })
  minNetPayKhr!: string;

  @ApiProperty({ type: Number })
  version!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class PayrollComponentResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  componentId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String })
  code!: string;

  @ApiProperty({ type: String })
  nameEn!: string;

  @ApiProperty({ type: String })
  nameKh!: string;

  @ApiProperty({ type: String })
  phase!: string;

  @ApiProperty({ type: String })
  calcMode!: string;

  @ApiProperty({ type: String, nullable: true })
  formulaAst!: string | null;

  @ApiProperty({ type: [String] })
  dependsOnCodes!: string[];

  @ApiProperty({ type: String })
  currency!: string;

  @ApiProperty({ type: String })
  taxTreatment!: string;

  @ApiProperty({ type: Boolean })
  nssfIncludable!: boolean;

  @ApiProperty({ type: Boolean })
  seniorityBaseIncludable!: boolean;

  @ApiProperty({ type: String })
  shortfallPolicy!: string;

  @ApiProperty({ type: Number })
  priorityOrder!: number;

  @ApiProperty({ type: Boolean })
  isSystemLocked!: boolean;

  @ApiProperty({ type: Boolean })
  isEnabled!: boolean;

  @ApiProperty({ type: Boolean })
  visibleOnPayslip!: boolean;

  @ApiProperty({ type: Number })
  version!: number;

  @ApiProperty({ type: String })
  status!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class FormulaValidationResponseDto {
  @ApiProperty({ type: Boolean })
  valid!: boolean;

  @ApiProperty({ type: Number })
  depth!: number;

  @ApiProperty({ type: Number })
  nodeCount!: number;

  @ApiProperty({ type: [String] })
  variables!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  error?: string | null;
}

export class PayrollCycleResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  cycleId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  payGroupId!: string | null;

  @ApiProperty({ type: String, format: 'uuid' })
  snapshotId!: string;

  @ApiProperty({ type: String, example: '2026-12' })
  periodMonth!: string;

  @ApiProperty({ type: String, example: 'MAIN' })
  cycleCode!: string;

  @ApiProperty({ type: String })
  cycleType!: string;

  @ApiProperty({ type: Number })
  payCycleDays!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  serviceStartDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  serviceEndDate!: Date;

  @ApiProperty({ type: String, example: '4050.00' })
  nbcUsdKhrRate!: string;

  @ApiProperty({ type: String, example: 'DRAFT' })
  cycleStatus!: string;

  @ApiProperty({ type: String, example: '0' })
  totalDisbursement!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  preparerId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  approverId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  glExportBatchId!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lockedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;

  @ApiPropertyOptional({ type: Number, example: 30 })
  payslipCount?: number;
}

export class StatutoryPreviewResponseDto {
  @ApiProperty({ type: String, example: 'KH-MLVT-GDT-2026.1' })
  snapshotVersion!: string;

  @ApiProperty({ type: Boolean })
  isStatutoryOverride!: boolean;

  @ApiProperty({ type: String, example: 'UDC' })
  contractType!: string;

  @ApiProperty({ type: String })
  grossSalaryKhr!: string;

  @ApiProperty({ type: String })
  nssfRiskHealthBaseKhr!: string;

  @ApiProperty({ type: String })
  nssfPensionBaseKhr!: string;

  @ApiProperty({ type: String })
  nssfEmployeeKhr!: string;

  @ApiProperty({ type: String })
  gdtBracketRate!: string;

  @ApiProperty({ type: String })
  gdtDependentReliefKhr!: string;

  @ApiProperty({ type: String })
  gdtTosTaxKhr!: string;

  @ApiProperty({ type: String })
  fbtEmployerTaxKhr!: string;

  @ApiProperty({ type: String })
  prakas443EntitledDays!: string;

  @ApiProperty({ type: String })
  prakas443GrossKhr!: string;

  @ApiProperty({ type: String })
  prakas443TaxExemptKhr!: string;

  @ApiProperty({ type: String })
  fdcSeveranceKhr!: string;

  @ApiProperty({ type: String })
  netPayExactKhr!: string;

  @ApiProperty({ type: String })
  netPayRoundedKhr!: string;
}

export class CycleVarianceResponseDto {
  @ApiProperty({ type: Boolean })
  hasPreviousCycle!: boolean;

  @ApiProperty({ type: String, nullable: true })
  previousPeriodMonth!: string | null;

  @ApiProperty({ type: String })
  previousTotalKhr!: string;

  @ApiProperty({ type: String })
  currentTotalKhr!: string;

  @ApiProperty({ type: String })
  varianceAmountKhr!: string;

  @ApiProperty({ type: String })
  varianceRatio!: string;

  @ApiProperty({ type: Boolean })
  flaggedAnomaly!: boolean;
}

export class PipelineStageTimingsDto {
  @ApiProperty({ type: Number, example: 0.42 })
  facts!: number;

  @ApiProperty({ type: Number, example: 1.85 })
  rule!: number;

  @ApiProperty({ type: Number, example: 0.05 })
  filter!: number;

  @ApiProperty({ type: Number, example: 0.12 })
  rank!: number;

  @ApiProperty({ type: Number, example: 0.08 })
  explain!: number;

  @ApiProperty({ type: Number, example: 2.52 })
  total!: number;
}

export class PipelineTraceSummaryDto {
  @ApiProperty({ type: String, format: 'uuid' })
  traceId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  snapshotId!: string;

  @ApiProperty({ type: String })
  frozenHash!: string;

  @ApiProperty({ type: Number })
  ruleMatchesCount!: number;

  @ApiProperty({ type: Number })
  filteredCount!: number;

  @ApiProperty({ type: Number })
  rankedCount!: number;

  @ApiProperty({ type: () => PipelineStageTimingsDto })
  stageTimingsMs!: PipelineStageTimingsDto;
}

export class CalculateCycleSampleDto {
  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: () => StatutoryPreviewResponseDto })
  explain!: StatutoryPreviewResponseDto;
}

export class CalculatePayrollCycleResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  cycleId!: string;

  @ApiProperty({ type: String })
  periodMonth!: string;

  @ApiProperty({ type: String })
  snapshotVersionTag!: string;

  @ApiProperty({ type: Number })
  processedEmployees!: number;

  @ApiProperty({ type: Number })
  savedLineItems!: number;

  @ApiProperty({ type: String })
  totalDisbursementKhr!: string;

  @ApiProperty({ type: () => CycleVarianceResponseDto })
  variance!: CycleVarianceResponseDto;

  @ApiProperty({ type: () => PipelineTraceSummaryDto })
  pipelineTrace!: PipelineTraceSummaryDto;

  @ApiProperty({ type: () => [CalculateCycleSampleDto] })
  sampleCalculations!: CalculateCycleSampleDto[];
}

export class FinalSettlementResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  cycleId!: string;

  @ApiProperty({ type: Number, nullable: true })
  payslipSeq!: number | null;

  @ApiProperty({ type: Boolean })
  persisted!: boolean;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, example: 'JL-009' })
  employeeCode!: string;

  @ApiProperty({ type: String, enum: ['UDC', 'FDC'] })
  contractType!: 'UDC' | 'FDC';

  @ApiProperty({ type: String, format: 'date', example: '2026-12-18' })
  terminationDate!: string;

  @ApiProperty({ type: String, example: 'KH-MLVT-GDT-2026.1' })
  snapshotVersionTag!: string;

  @ApiProperty({ type: String, example: '4050.00' })
  nbcUsdKhrRate!: string;

  @ApiProperty({ type: Number, example: 16 })
  activeServiceDays!: number;

  @ApiProperty({ type: Number, example: 26 })
  divisorDays!: number;

  @ApiProperty({ type: String, example: '0.615385' })
  prorationFactor!: string;

  @ApiProperty({ type: String })
  proRataBaseSalaryKhr!: string;

  @ApiProperty({ type: String })
  overtimeAndAllowancesKhr!: string;

  @ApiProperty({ type: String })
  unusedAnnualLeaveDays!: string;

  @ApiProperty({ type: String })
  unusedLeaveEncashmentKhr!: string;

  @ApiProperty({ type: String })
  fdcSeveranceKhr!: string;

  @ApiProperty({ type: String })
  udcTerminationSeniorityDays!: string;

  @ApiProperty({ type: String })
  udcTerminationSeniorityKhr!: string;

  @ApiProperty({ type: String })
  udcTerminationSeniorityTaxExemptKhr!: string;

  @ApiProperty({ type: String })
  grossTaxableSettlementKhr!: string;

  @ApiProperty({ type: String })
  nssfEmployeeKhr!: string;

  @ApiProperty({ type: String })
  nssfEmployerKhr!: string;

  @ApiProperty({ type: String })
  gdtTosTaxKhr!: string;

  @ApiProperty({ type: String })
  totalUnpaidAdvanceKhr!: string;

  @ApiProperty({ type: String })
  appliedAdvanceDeductionKhr!: string;

  @ApiProperty({ type: String })
  unrecoveredAdvanceShortfallKhr!: string;

  @ApiProperty({ type: String })
  loanDeductionKhr!: string;

  @ApiProperty({ type: String })
  netSettlementExactKhr!: string;

  @ApiProperty({ type: String })
  netSettlementRoundedKhr!: string;
}

export class PdfQueueSummaryDto {
  @ApiProperty({ type: String, example: 'payroll-pdf-generate' })
  queue!: string;

  @ApiProperty({ type: Number, example: 4 })
  concurrency!: number;

  @ApiProperty({ type: Number })
  enqueuedCount!: number;

  @ApiProperty({ type: Boolean })
  dispatched!: boolean;
}

export class ApprovePayrollCycleResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  cycleId!: string;

  @ApiProperty({ type: String, example: 'LOCKED' })
  status!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  approverId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  lockedAt!: Date;

  @ApiProperty({ type: String, format: 'uuid' })
  auditId!: string;

  @ApiPropertyOptional({ type: Boolean, default: false })
  soloOwnerOverride?: boolean;

  @ApiProperty({ type: () => PdfQueueSummaryDto })
  pdfQueue!: PdfQueueSummaryDto;
}

export class MarkPayrollCyclePaidResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  cycleId!: string;

  @ApiProperty({ type: String, example: 'PAID' })
  status!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  paidByUserId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  paidAt!: Date;

  @ApiProperty({ type: String })
  totalDisbursementKhr!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  auditId!: string;
}

export class PayslipLineItemResponseDto {
  @ApiProperty({ type: Number })
  payslipSeq!: number;

  @ApiProperty({ type: Number })
  lineSeq!: number;

  @ApiProperty({ type: String })
  componentCode!: string;

  @ApiProperty({ type: Number })
  componentVer!: number;

  @ApiProperty({
    type: String,
    enum: ['EARNING', 'STATUTORY', 'DEDUCTION', 'EMPLOYER_CONTRIB'],
  })
  phase!: string;

  @ApiProperty({ type: String })
  qty!: string;

  @ApiProperty({ type: String })
  rate!: string;

  @ApiProperty({ type: String })
  currency!: string;

  @ApiProperty({ type: String })
  amountNative!: string;

  @ApiProperty({ type: String })
  amountKhr!: string;

  @ApiProperty({ type: String })
  fxRate!: string;

  @ApiProperty({ type: String, nullable: true })
  explainText!: string | null;
}

export class PayslipNssfContributionsDto {
  @ApiPropertyOptional({ type: String })
  clampedWageKhr?: string;

  @ApiPropertyOptional({ type: String })
  riskHealthBaseKhr?: string;

  @ApiPropertyOptional({ type: String })
  pensionBaseKhr?: string;

  @ApiProperty({ type: String, example: '9600' })
  riskEmployerKhr!: string;

  @ApiProperty({ type: String, example: '31200' })
  healthEmployerKhr!: string;

  @ApiPropertyOptional({ type: String, example: '0' })
  healthEmployeeKhr?: string;

  @ApiProperty({ type: String, example: '24000' })
  pensionEmployeeKhr!: string;

  @ApiProperty({ type: String, example: '24000' })
  pensionEmployerKhr!: string;
}

export class PayslipDetailResponseDto {
  @ApiProperty({ type: String })
  payslipId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  cycleId!: string;

  @ApiProperty({ type: Number })
  payslipSeq!: number;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, nullable: true })
  companyNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  companyNameKh!: string | null;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  employeeUserId!: string | null;

  @ApiProperty({ type: String })
  employeeCode!: string;

  @ApiProperty({ type: String })
  fullNameEn!: string;

  @ApiProperty({ type: String })
  fullNameKh!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  branchName?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  departmentId?: string | null;

  @ApiProperty({ type: String, nullable: true })
  departmentName!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  employeeManagerId?: string | null;

  @ApiProperty({ type: String, nullable: true })
  positionTitle!: string | null;

  @ApiProperty({ type: String, nullable: true })
  contractType!: string | null;

  @ApiProperty({ type: String, nullable: true })
  nssfId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  bankCode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  bankAccountMasked!: string | null;

  @ApiProperty({ type: String })
  periodMonth!: string;

  @ApiProperty({ type: String })
  nbcUsdKhrRate!: string;

  @ApiProperty({ type: String })
  currency!: string;

  @ApiProperty({ type: String })
  grossPayKhr!: string;

  @ApiProperty({ type: () => PayslipNssfContributionsDto })
  nssfContributions!: PayslipNssfContributionsDto;

  @ApiProperty({ type: String })
  gdtTosTax!: string;

  @ApiProperty({ type: String })
  fbtEmployerTax!: string;

  @ApiProperty({ type: String })
  seniorityIndemnity!: string;

  @ApiProperty({ type: String })
  fdcSeverance!: string;

  @ApiProperty({ type: String })
  loanDeduction!: string;

  @ApiProperty({ type: String })
  advanceDeduction!: string;

  @ApiProperty({ type: String })
  netPay!: string;

  @ApiProperty({ type: String })
  netPayRoundedKhr!: string;

  @ApiProperty({ type: String, nullable: true })
  snapshotSetHash!: string | null;

  @ApiProperty({ type: String })
  status!: string;

  @ApiProperty({ type: String, nullable: true })
  pdfObjectKey!: string | null;

  @ApiProperty({ type: Boolean })
  isReversed!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: () => [PayslipLineItemResponseDto] })
  lineItems!: PayslipLineItemResponseDto[];
}

export class PayrollTraceFactsSummaryDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  cycleId?: string;

  @ApiProperty({ type: String, example: 'UDC' })
  contractType!: string;

  @ApiPropertyOptional({ type: String, example: 'RESIDENT' })
  residencyStatus?: string;

  @ApiPropertyOptional({ type: String, example: 'USD' })
  salaryCurrency?: string;

  @ApiPropertyOptional({ type: String, example: '[REDACTED]' })
  baseSalaryRedacted?: string;

  @ApiPropertyOptional({ type: String, example: '1.000000' })
  prorationFactor?: string;

  @ApiPropertyOptional({ type: Number, example: 26 })
  activeServiceDays?: number;

  @ApiPropertyOptional({ type: Number, example: 26 })
  divisorDays?: number;

  @ApiProperty({ type: Number, example: 1 })
  dependentsCount!: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  tenureMonths?: number | null;

  @ApiPropertyOptional({ type: Number })
  workedDaysInSemester?: number;
}

export class PayrollTraceExplainDto extends StatutoryPreviewResponseDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  pipelineTraceId?: string;

  @ApiPropertyOptional({ type: String })
  unusedLeaveEncashmentKhr?: string;

  @ApiPropertyOptional({ type: String })
  appliedAdvanceDeductionKhr?: string;

  @ApiPropertyOptional({ type: String })
  unrecoveredAdvanceShortfallKhr?: string;
}

export class RuleTraceResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  snapshotId!: string;

  @ApiProperty({ type: Number })
  traceSeq!: number;

  @ApiProperty({ type: String, format: 'uuid' })
  targetRecordId!: string;

  @ApiProperty({ type: () => PayrollTraceFactsSummaryDto })
  factsSummary!: PayrollTraceFactsSummaryDto;

  @ApiProperty({ type: String })
  filterVerdict!: string;

  @ApiProperty({ type: Number, nullable: true })
  rankPosition!: number | null;

  @ApiProperty({ type: () => PayrollTraceExplainDto })
  explainJson!: PayrollTraceExplainDto;

  @ApiProperty({ type: String, format: 'date-time' })
  executedAt!: Date;
}

export class PayslipExplainResponseDto {
  @ApiProperty({ type: String })
  payslipId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  cycleId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String })
  employeeCode!: string;

  @ApiProperty({ type: String })
  periodMonth!: string;

  @ApiProperty({ type: String })
  netPayRoundedKhr!: string;

  @ApiProperty({ type: () => [PayslipLineItemResponseDto] })
  lineItems!: PayslipLineItemResponseDto[];

  @ApiProperty({ type: () => RuleTraceResponseDto, nullable: true })
  trace!: RuleTraceResponseDto | null;
}

export class ExportArtifactResponseDto {
  @ApiProperty({
    type: String,
    enum: ['NSSF_PORTAL', 'GDT_ETAX', 'BAKONG_KHQR', 'BANK_CSV', 'GL_JOURNAL'],
  })
  exportType!: string;

  @ApiProperty({ type: String })
  batchId!: string;

  @ApiProperty({ type: String })
  filename!: string;

  @ApiProperty({ type: String })
  mimeType!: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['utf8', 'base64'],
    default: 'utf8',
    description:
      'Encoding of content: "utf8" for canonical CSV/JSON text artifacts (default), "base64" for binary .xlsx Excel workbooks (SHA-256 checksum is computed over raw decoded .xlsx bytes).',
    example: 'utf8',
  })
  contentEncoding?: 'utf8' | 'base64';

  @ApiProperty({ type: Number })
  recordCount!: number;

  @ApiProperty({ type: String })
  totalAmountKhr!: string;

  @ApiProperty({ type: String })
  sha256Checksum!: string;

  @ApiProperty({ type: String })
  content!: string;
}

// ---------------------------------------------------------------------------
// List Query & Envelope DTOs
// ---------------------------------------------------------------------------

export class PayslipListQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payslips by payroll cycle UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'cycleId must be a valid UUID.' })
  cycleId?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payslips by employee branch UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'branchId must be a valid UUID.' })
  branchId?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payslips by employee department UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'departmentId must be a valid UUID.' })
  departmentId?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payslips by status (e.g. CALCULATED, LOCKED, PAID).',
    example: 'LOCKED',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(SAFE_STATUS_FILTER_RE, {
    message: 'status must contain only letters and underscores.',
  })
  status?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payslips by payroll period month (YYYY-MM).',
    example: '2026-12',
  })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE, { message: 'period must be YYYY-MM' })
  period?: string;
}

export class PayrollAdditiveListQueryDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query (Khmer / English).',
    example: 'MAIN',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Allowlisted sort field key.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sortBy?: string;

  @ApiPropertyOptional({
    enum: SortDirection,
    description: 'Sort direction (asc or desc).',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 200,
    description: 'Optional maximum number of records to return.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class PayrollCycleListQueryDto extends PayrollAdditiveListQueryDto {
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payroll cycles by cycle UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'cycleId must be a valid UUID.' })
  cycleId?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payroll cycles by branch UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'branchId must be a valid UUID.' })
  branchId?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payroll cycles by cycle status (e.g. DRAFT, CALCULATED, LOCKED, PAID).',
    example: 'LOCKED',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(SAFE_STATUS_FILTER_RE, {
    message: 'status must contain only letters and underscores.',
  })
  status?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payroll cycles by period month (YYYY-MM).',
    example: '2026-12',
  })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE, { message: 'period must be YYYY-MM' })
  period?: string;
}

export class PayrollCyclesExportQueryDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query (Khmer / English).',
    example: 'MAIN',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payroll cycles by cycle UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'cycleId must be a valid UUID.' })
  cycleId?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payroll cycles by branch UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'branchId must be a valid UUID.' })
  branchId?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payroll cycles by cycle status (e.g. DRAFT, CALCULATED, LOCKED, PAID).',
    example: 'LOCKED',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(SAFE_STATUS_FILTER_RE, {
    message: 'status must contain only letters and underscores.',
  })
  status?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payroll cycles by period month (YYYY-MM).',
    example: '2026-12',
  })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE, { message: 'period must be YYYY-MM' })
  period?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Allowlisted sort field key.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sortBy?: string;

  @ApiPropertyOptional({
    enum: SortDirection,
    description: 'Sort direction (asc or desc).',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;

  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    normalizeOptionalLowerFormat(value),
  )
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;
}

export class PayslipsExportQueryDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query (Khmer / English employee name or code).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payslips by employee branch UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'branchId must be a valid UUID.' })
  branchId?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Filter payslips by employee department UUID.',
  })
  @IsOptional()
  @IsString()
  @Matches(UUID_REGEX, { message: 'departmentId must be a valid UUID.' })
  departmentId?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payslips by status (e.g. CALCULATED, LOCKED, PAID).',
    example: 'LOCKED',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(SAFE_STATUS_FILTER_RE, {
    message: 'status must contain only letters and underscores.',
  })
  status?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Filter payslips by payroll period month (YYYY-MM).',
    example: '2026-12',
  })
  @IsOptional()
  @IsString()
  @Matches(PERIOD_MONTH_RE, { message: 'period must be YYYY-MM' })
  period?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Allowlisted sort field key.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sortBy?: string;

  @ApiPropertyOptional({
    enum: SortDirection,
    description: 'Sort direction (asc or desc).',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;

  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    normalizeOptionalLowerFormat(value),
  )
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;
}

/**
 * Request DTO for `POST /payroll/cycles/:id/payslips/bulk-pdf`.
 * Matches `BulkIdsRequestDto` bounds (1..200 case-insensitive unique identifiers).
 * Accepts canonical composite payslip IDs (`<cycleUuid>:<payslipSeq>`) as returned by
 * `PayslipDetailResponseDto.payslipId` as well as employee UUIDs within the target cycle.
 */
export class BulkPayslipPdfRequestDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
    uniqueItems: true,
    description: `Target payslip identifiers within the cycle (1 to ${MAX_BULK_ITEMS} case-insensitive unique "<cycleUuid>:<payslipSeq>" composite IDs or employee UUIDs).`,
    example: ['44444444-4444-4444-8444-444444444441:1'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ArrayUnique((id: unknown) =>
    typeof id === 'string' ? id.trim().toLowerCase() : id,
  )
  @IsString({ each: true })
  @Matches(PAYSLIP_BULK_ID_REGEX, {
    each: true,
    message:
      'Each id must be a valid composite payslip identifier "<cycleUuid>:<positiveInt>" or employee UUID.',
  })
  ids!: string[];
}

export const PayslipListEnvelopeDto = createListEnvelopeDto(
  PayslipDetailResponseDto,
  'PayslipListEnvelopeDto',
);
