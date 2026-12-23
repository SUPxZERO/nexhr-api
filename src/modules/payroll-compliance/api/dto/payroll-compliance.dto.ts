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
