import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { FormulaNode } from '../../services/sub-modules/statutory-inheritance-formula.service';

export class StatutoryPreviewDto {
  @ApiProperty({ example: '1200000', description: 'Base salary in KHR (decimal string)' })
  baseSalaryKhr!: string;

  @ApiPropertyOptional({ example: '200000' })
  allowancesKhr?: string;

  @ApiPropertyOptional({ example: '0' })
  overtimePayKhr?: string;

  @ApiPropertyOptional({ example: '0' })
  bonusKhr?: string;

  @ApiPropertyOptional({ example: '0' })
  fringeBenefitAmountKhr?: string;

  @ApiPropertyOptional({ example: 1 })
  dependentsCount?: number;

  @ApiPropertyOptional({ enum: ['RESIDENT', 'NON_RESIDENT'], default: 'RESIDENT' })
  residencyStatus?: 'RESIDENT' | 'NON_RESIDENT';

  @ApiPropertyOptional({ enum: ['UDC', 'FDC'], default: 'UDC' })
  contractType?: 'UDC' | 'FDC';

  @ApiPropertyOptional({ default: true })
  enableSalaryTax?: boolean;

  @ApiPropertyOptional({ default: true })
  enableSeniority?: boolean;

  @ApiPropertyOptional({ example: 156 })
  workedDaysInSemester?: number;

  @ApiPropertyOptional({ example: 12 })
  tenureMonths?: number;

  @ApiPropertyOptional({
    type: [String],
    example: ['1200000', '1200000', '1200000', '1200000', '1200000', '1200000'],
  })
  opening6mWageHistoryKhr?: string[];

  @ApiPropertyOptional({ default: false })
  isSeniorityPayoutMonth?: boolean;

  @ApiPropertyOptional({ example: '0' })
  priorFdcGrossWagesTotalKhr?: string;

  @ApiPropertyOptional({ example: '0' })
  currentFdcGrossWagesTotalKhr?: string;

  @ApiPropertyOptional({ default: false })
  isFdcFinalSettlement?: boolean;

  @ApiPropertyOptional({ example: '0' })
  loanDeductionKhr?: string;

  @ApiPropertyOptional({ example: '0' })
  advanceDeductionKhr?: string;
}

export class CalculatePayrollCycleDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000010' })
  cycleId!: string;

  @ApiProperty({ example: '2026-12' })
  periodMonth!: string;

  @ApiProperty({ example: 'MAIN' })
  cycleCode!: string;

  @ApiProperty({
    example: '4050.00',
    description: 'Official NBC USD/KHR exchange rate (must be strictly > 0; missing/invalid returns 422)',
  })
  nbcUsdKhrRate!: string;

  @ApiPropertyOptional({ default: false })
  isSeniorityPayoutMonth?: boolean;

  @ApiPropertyOptional({ default: false })
  isFdcFinalSettlement?: boolean;
}

export class ApprovePayrollCycleDto {
  @ApiPropertyOptional({
    type: [String],
    default: [],
    description: 'Any blocking reconciliation errors (must be empty to lock cycle)',
  })
  blockingErrors?: string[];
}

export class ExportBankFileDto {
  @ApiPropertyOptional({ example: '2026-12' })
  periodMonth?: string;

  @ApiProperty({ enum: ['ABA', 'ACLEDA', 'CANADIA', 'WING', 'SATHAPANA'] })
  bankCode!: 'ABA' | 'ACLEDA' | 'CANADIA' | 'WING' | 'SATHAPANA';
}

export class ExportGlJournalDto {
  @ApiPropertyOptional({ example: '2026-12' })
  periodMonth?: string;
}

export class ExportStatutoryDto {
  @ApiPropertyOptional({ example: '2026-12' })
  periodMonth?: string;
}

export class CreatePayrollCycleDto {
  @ApiProperty({ example: '2026-12', description: 'Payroll period month (YYYY-MM)' })
  periodMonth!: string;

  @ApiProperty({ example: 'MAIN', description: 'Unique cycle code within the period' })
  cycleCode!: string;

  @ApiPropertyOptional({
    enum: ['MONTHLY', 'BIMONTHLY_15D', 'WEEKLY', 'TEN_DAY', 'OFF_CYCLE', 'CUSTOM'],
    default: 'MONTHLY',
  })
  cycleType?: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  branchId?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  payGroupId?: string | null;

  @ApiPropertyOptional({ example: 30, default: 30 })
  payCycleDays?: number;

  @ApiPropertyOptional({ example: '2026-12-01' })
  serviceStartDate?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  serviceEndDate?: string;

  @ApiProperty({
    example: '4050.00',
    description: 'Official NBC USD/KHR exchange rate (must be strictly > 0)',
  })
  nbcUsdKhrRate!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  snapshotId?: string | null;
}

// ---------------------------------------------------------------------------
// OpenAPI ProblemDetails & Typed Response DTOs (Zero Untyped 2xx)
// ---------------------------------------------------------------------------

export class PayrollProblemDetailsErrorDto {
  @ApiPropertyOptional({ example: 'nbcUsdKhrRate' })
  field?: string;

  @ApiPropertyOptional({ example: 'PAYROLL_FX_RATE_MISSING' })
  code?: string;

  @ApiProperty({ example: 'NBC USD/KHR exchange rate must be strictly greater than 0.' })
  message!: string;
}

export class PayrollProblemDetailsDto {
  @ApiProperty({ example: 'https://docs.nexhr.io/problems/http-409' })
  type!: string;

  @ApiProperty({ example: 'CONFLICT' })
  title!: string;

  @ApiProperty({ example: 409 })
  status!: number;

  @ApiProperty({ example: 'Payroll cycle cannot be recalculated in LOCKED status.' })
  detail!: string;

  @ApiProperty({ example: '/api/v1/payroll/cycles/calculate' })
  instance!: string;

  @ApiPropertyOptional({ type: [PayrollProblemDetailsErrorDto] })
  errors?: PayrollProblemDetailsErrorDto[];
}

export class StatutoryParametersResponseDto {
  @ApiProperty({ example: 'KH-MLVT-GDT-2026.1' })
  rulesetVersion!: string;

  @ApiProperty({ example: 'decimal.js (ROUND_HALF_EVEN)' })
  precisionEngine!: string;

  @ApiProperty({ type: Object })
  nssf!: Record<string, unknown>;

  @ApiProperty({ type: Object })
  prakas443!: Record<string, unknown>;

  @ApiProperty({ type: Object })
  fdc!: Record<string, unknown>;

  @ApiProperty({ type: Object })
  gdtTos!: Record<string, unknown>;

  @ApiProperty({ example: '100' })
  netRoundingKhr!: string;
}

export class PayGroupResponseDto {
  @ApiProperty()
  payGroupId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ example: 'HQ-MONTHLY' })
  code!: string;

  @ApiProperty()
  nameEn!: string;

  @ApiProperty()
  nameKh!: string;

  @ApiProperty()
  cycleType!: string;

  @ApiProperty()
  divisorMode!: string;

  @ApiProperty()
  defaultCurrency!: string;

  @ApiProperty()
  mtdTaxTrueUp!: boolean;

  @ApiProperty()
  minNetPayKhr!: string;

  @ApiProperty()
  version!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class PayrollComponentResponseDto {
  @ApiProperty()
  componentId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  nameEn!: string;

  @ApiProperty()
  nameKh!: string;

  @ApiProperty()
  phase!: string;

  @ApiProperty()
  calcMode!: string;

  @ApiProperty({ type: String, nullable: true })
  formulaAst!: string | null;

  @ApiProperty({ type: [String] })
  dependsOnCodes!: string[];

  @ApiProperty()
  currency!: string;

  @ApiProperty()
  taxTreatment!: string;

  @ApiProperty()
  nssfIncludable!: boolean;

  @ApiProperty()
  seniorityBaseIncludable!: boolean;

  @ApiProperty()
  shortfallPolicy!: string;

  @ApiProperty()
  priorityOrder!: number;

  @ApiProperty()
  isSystemLocked!: boolean;

  @ApiProperty()
  isEnabled!: boolean;

  @ApiProperty()
  visibleOnPayslip!: boolean;

  @ApiProperty()
  version!: number;

  @ApiProperty()
  status!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class FormulaValidationResponseDto {
  @ApiProperty()
  valid!: boolean;

  @ApiProperty()
  depth!: number;

  @ApiProperty()
  nodeCount!: number;

  @ApiProperty({ type: [String] })
  variables!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  error?: string | null;
}

export class PayrollCycleResponseDto {
  @ApiProperty()
  cycleId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ type: String, nullable: true })
  branchId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  payGroupId!: string | null;

  @ApiProperty()
  snapshotId!: string;

  @ApiProperty({ example: '2026-12' })
  periodMonth!: string;

  @ApiProperty({ example: 'MAIN' })
  cycleCode!: string;

  @ApiProperty()
  cycleType!: string;

  @ApiProperty()
  payCycleDays!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  serviceStartDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  serviceEndDate!: Date;

  @ApiProperty({ example: '4050.00' })
  nbcUsdKhrRate!: string;

  @ApiProperty({ example: 'DRAFT' })
  cycleStatus!: string;

  @ApiProperty({ example: '0' })
  totalDisbursement!: string;

  @ApiProperty()
  preparerId!: string;

  @ApiProperty({ type: String, nullable: true })
  approverId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  glExportBatchId!: string | null;

  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lockedAt!: Date | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;

  @ApiPropertyOptional({ example: 30 })
  payslipCount?: number;
}

export class StatutoryPreviewResponseDto {
  @ApiProperty({ example: 'KH-MLVT-GDT-2026.1' })
  snapshotVersion!: string;

  @ApiProperty()
  isStatutoryOverride!: boolean;

  @ApiProperty({ example: 'UDC' })
  contractType!: string;

  @ApiProperty()
  grossSalaryKhr!: string;

  @ApiProperty()
  nssfRiskHealthBaseKhr!: string;

  @ApiProperty()
  nssfPensionBaseKhr!: string;

  @ApiProperty()
  nssfEmployeeKhr!: string;

  @ApiProperty()
  gdtBracketRate!: string;

  @ApiProperty()
  gdtDependentReliefKhr!: string;

  @ApiProperty()
  gdtTosTaxKhr!: string;

  @ApiProperty()
  fbtEmployerTaxKhr!: string;

  @ApiProperty()
  prakas443EntitledDays!: string;

  @ApiProperty()
  prakas443GrossKhr!: string;

  @ApiProperty()
  prakas443TaxExemptKhr!: string;

  @ApiProperty()
  fdcSeveranceKhr!: string;

  @ApiProperty()
  netPayExactKhr!: string;

  @ApiProperty()
  netPayRoundedKhr!: string;
}

export class CycleVarianceResponseDto {
  @ApiProperty()
  hasPreviousCycle!: boolean;

  @ApiProperty({ type: String, nullable: true })
  previousPeriodMonth!: string | null;

  @ApiProperty()
  previousTotalKhr!: string;

  @ApiProperty()
  currentTotalKhr!: string;

  @ApiProperty()
  varianceAmountKhr!: string;

  @ApiProperty()
  varianceRatio!: string;

  @ApiProperty()
  flaggedAnomaly!: boolean;
}

export class PipelineTraceSummaryDto {
  @ApiProperty()
  traceId!: string;

  @ApiProperty()
  snapshotId!: string;

  @ApiProperty()
  frozenHash!: string;

  @ApiProperty()
  ruleMatchesCount!: number;

  @ApiProperty()
  filteredCount!: number;

  @ApiProperty()
  rankedCount!: number;

  @ApiProperty({ type: Object })
  stageTimingsMs!: Record<string, number>;
}

export class CalculateCycleSampleDto {
  @ApiProperty()
  employeeId!: string;

  @ApiProperty({ type: Object })
  explain!: Record<string, unknown>;
}

export class CalculatePayrollCycleResponseDto {
  @ApiProperty()
  cycleId!: string;

  @ApiProperty()
  periodMonth!: string;

  @ApiProperty()
  snapshotVersionTag!: string;

  @ApiProperty()
  processedEmployees!: number;

  @ApiProperty()
  savedLineItems!: number;

  @ApiProperty()
  totalDisbursementKhr!: string;

  @ApiProperty({ type: CycleVarianceResponseDto })
  variance!: CycleVarianceResponseDto;

  @ApiProperty({ type: PipelineTraceSummaryDto })
  pipelineTrace!: PipelineTraceSummaryDto;

  @ApiProperty({ type: [CalculateCycleSampleDto] })
  sampleCalculations!: CalculateCycleSampleDto[];
}

export class PdfQueueSummaryDto {
  @ApiProperty({ example: 'payroll-pdf-generate' })
  queue!: string;

  @ApiProperty({ example: 4 })
  concurrency!: number;

  @ApiProperty()
  enqueuedCount!: number;

  @ApiProperty()
  dispatched!: boolean;
}

export class ApprovePayrollCycleResponseDto {
  @ApiProperty()
  cycleId!: string;

  @ApiProperty({ example: 'LOCKED' })
  status!: string;

  @ApiProperty()
  approverId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  lockedAt!: Date;

  @ApiProperty()
  auditId!: string;

  @ApiProperty({ type: PdfQueueSummaryDto })
  pdfQueue!: PdfQueueSummaryDto;
}

export class PayslipLineItemResponseDto {
  @ApiProperty()
  payslipSeq!: number;

  @ApiProperty()
  lineSeq!: number;

  @ApiProperty()
  componentCode!: string;

  @ApiProperty()
  componentVer!: number;

  @ApiProperty({ enum: ['EARNING', 'STATUTORY', 'DEDUCTION', 'EMPLOYER_CONTRIB'] })
  phase!: string;

  @ApiProperty()
  qty!: string;

  @ApiProperty()
  rate!: string;

  @ApiProperty()
  currency!: string;

  @ApiProperty()
  amountNative!: string;

  @ApiProperty()
  amountKhr!: string;

  @ApiProperty()
  fxRate!: string;

  @ApiProperty({ type: String, nullable: true })
  explainText!: string | null;
}

export class PayslipDetailResponseDto {
  @ApiProperty()
  payslipId!: string;

  @ApiProperty()
  cycleId!: string;

  @ApiProperty()
  payslipSeq!: number;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ type: String, nullable: true })
  companyNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  companyNameKh!: string | null;

  @ApiProperty()
  employeeId!: string;

  @ApiProperty({ type: String, nullable: true })
  employeeUserId!: string | null;

  @ApiProperty()
  employeeCode!: string;

  @ApiProperty()
  fullNameEn!: string;

  @ApiProperty()
  fullNameKh!: string;

  @ApiProperty({ type: String, nullable: true })
  departmentName!: string | null;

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

  @ApiProperty()
  periodMonth!: string;

  @ApiProperty()
  nbcUsdKhrRate!: string;

  @ApiProperty()
  currency!: string;

  @ApiProperty()
  grossPayKhr!: string;

  @ApiProperty({ type: Object })
  nssfContributions!: Record<string, unknown>;

  @ApiProperty()
  gdtTosTax!: string;

  @ApiProperty()
  fbtEmployerTax!: string;

  @ApiProperty()
  seniorityIndemnity!: string;

  @ApiProperty()
  fdcSeverance!: string;

  @ApiProperty()
  loanDeduction!: string;

  @ApiProperty()
  advanceDeduction!: string;

  @ApiProperty()
  netPay!: string;

  @ApiProperty()
  netPayRoundedKhr!: string;

  @ApiProperty({ type: String, nullable: true })
  snapshotSetHash!: string | null;

  @ApiProperty()
  status!: string;

  @ApiProperty({ type: String, nullable: true })
  pdfObjectKey!: string | null;

  @ApiProperty()
  isReversed!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: [PayslipLineItemResponseDto] })
  lineItems!: PayslipLineItemResponseDto[];
}

export class RuleTraceResponseDto {
  @ApiProperty()
  snapshotId!: string;

  @ApiProperty()
  traceSeq!: number;

  @ApiProperty()
  targetRecordId!: string;

  @ApiProperty({ type: Object })
  factsSummary!: Record<string, unknown>;

  @ApiProperty()
  filterVerdict!: string;

  @ApiProperty({ type: Number, nullable: true })
  rankPosition!: number | null;

  @ApiProperty({ type: Object })
  explainJson!: Record<string, unknown>;

  @ApiProperty({ type: String, format: 'date-time' })
  executedAt!: Date;
}

export class PayslipExplainResponseDto {
  @ApiProperty()
  payslipId!: string;

  @ApiProperty()
  cycleId!: string;

  @ApiProperty()
  employeeId!: string;

  @ApiProperty()
  employeeCode!: string;

  @ApiProperty()
  periodMonth!: string;

  @ApiProperty()
  netPayRoundedKhr!: string;

  @ApiProperty({ type: [PayslipLineItemResponseDto] })
  lineItems!: PayslipLineItemResponseDto[];

  @ApiProperty({ type: RuleTraceResponseDto, nullable: true })
  trace!: RuleTraceResponseDto | null;
}

export class ExportArtifactResponseDto {
  @ApiProperty({ enum: ['NSSF_PORTAL', 'GDT_ETAX', 'BAKONG_KHQR', 'BANK_CSV', 'GL_JOURNAL'] })
  exportType!: string;

  @ApiProperty()
  batchId!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  recordCount!: number;

  @ApiProperty()
  totalAmountKhr!: string;

  @ApiProperty()
  sha256Checksum!: string;

  @ApiProperty()
  content!: string;
}

export class CreatePayGroupDto {
  @ApiProperty({ example: 'HQ-MONTHLY' })
  code!: string;

  @ApiProperty({ example: 'Headquarters Monthly Staff' })
  nameEn!: string;

  @ApiProperty({ example: 'បុគ្គលិកប្រចាំខែទីស្នាក់ការកណ្តាល' })
  nameKh!: string;

  @ApiPropertyOptional({
    enum: ['MONTHLY', 'BIMONTHLY_15D', 'WEEKLY', 'TEN_DAY', 'OFF_CYCLE', 'CUSTOM'],
    default: 'MONTHLY',
  })
  cycleType?: string;

  @ApiPropertyOptional({
    enum: ['FIXED_26', 'CALENDAR_DAYS', 'SCHEDULED_WORKING_DAYS'],
    default: 'FIXED_26',
  })
  divisorMode?: string;

  @ApiPropertyOptional({ example: 'USD', default: 'USD' })
  defaultCurrency?: string;

  @ApiPropertyOptional({ default: true })
  mtdTaxTrueUp?: boolean;

  @ApiPropertyOptional({ example: '0', default: '0' })
  minNetPayKhr?: string;
}

export class CreatePayrollComponentDto {
  @ApiProperty({ example: 'ATTENDANCE_BONUS' })
  code!: string;

  @ApiProperty({ example: 'Attendance Bonus' })
  nameEn!: string;

  @ApiProperty({ example: 'ប្រាក់រង្វាន់វត្តមាន' })
  nameKh!: string;

  @ApiProperty({ enum: ['EARNING', 'STATUTORY', 'DEDUCTION', 'EMPLOYER_CONTRIB'] })
  phase!: 'EARNING' | 'STATUTORY' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';

  @ApiProperty({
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
    description: 'Safe decimal.js AST DAG node (max depth 8, max nodes 64; zero eval)',
    example: { op: 'MUL', args: [{ op: 'VAR', name: 'BASE_SALARY' }, { op: 'CONST', value: '0.05' }] },
  })
  formulaAst?: FormulaNode | null;

  @ApiPropertyOptional({ type: [String], default: [] })
  dependsOnCodes?: string[];

  @ApiPropertyOptional({ example: 'KHR', default: 'KHR' })
  currency?: string;

  @ApiPropertyOptional({
    enum: ['TAXABLE_TOS', 'FRINGE_BENEFIT_20PCT', 'TAX_EXEMPT'],
    default: 'TAXABLE_TOS',
  })
  taxTreatment?: 'TAXABLE_TOS' | 'FRINGE_BENEFIT_20PCT' | 'TAX_EXEMPT';

  @ApiPropertyOptional({ default: false })
  nssfIncludable?: boolean;

  @ApiPropertyOptional({ default: false })
  seniorityBaseIncludable?: boolean;

  @ApiPropertyOptional({
    enum: ['CARRY_FORWARD', 'PARTIAL', 'WRITE_OFF_APPROVAL', 'BLOCK'],
    default: 'CARRY_FORWARD',
  })
  shortfallPolicy?: 'CARRY_FORWARD' | 'PARTIAL' | 'WRITE_OFF_APPROVAL' | 'BLOCK';

  @ApiPropertyOptional({ example: 100, default: 100 })
  priorityOrder?: number;

  @ApiPropertyOptional({ default: true })
  visibleOnPayslip?: boolean;
}

export class ValidateFormulaAstDto {
  @ApiProperty({
    description: 'Pure decimal.js AST DAG root node (depth <= 8, nodes <= 64)',
    example: {
      op: 'MIN',
      args: [
        { op: 'MAX', args: [{ op: 'VAR', name: 'GROSS' }, { op: 'CONST', value: '400000' }] },
        { op: 'CONST', value: '1200000' },
      ],
    },
  })
  ast!: FormulaNode;
}
