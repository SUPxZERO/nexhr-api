import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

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

  @ApiPropertyOptional({ type: [String], example: ['1200000', '1200000', '1200000', '1200000', '1200000', '1200000'] })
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
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000010' })
  cycleId!: string;

  @ApiProperty({ example: '2026-12' })
  periodMonth!: string;

  @ApiProperty({ example: 'MAIN' })
  cycleCode!: string;

  @ApiProperty({ example: '4100.00' })
  nbcUsdKhrRate!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000099' })
  preparerId!: string;

  @ApiPropertyOptional({ default: false })
  isSeniorityPayoutMonth?: boolean;

  @ApiPropertyOptional({ default: false })
  isFdcFinalSettlement?: boolean;
}

export class ApprovePayrollCycleDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000099' })
  preparerId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000100' })
  approverId!: string;

  @ApiPropertyOptional({ type: [String], default: [] })
  blockingErrors?: string[];
}

export class ExportBankFileDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000010' })
  cycleId!: string;

  @ApiProperty({ example: '2026-12' })
  periodMonth!: string;

  @ApiProperty({ enum: ['ABA', 'ACLEDA', 'CANADIA', 'WING', 'SATHAPANA'] })
  bankCode!: 'ABA' | 'ACLEDA' | 'CANADIA' | 'WING' | 'SATHAPANA';

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000099' })
  actorUserId!: string;
}

export class ExportGlJournalDto {
  @ApiProperty({ example: '00000000-0000-0000-0000-000000000001' })
  tenantId!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000010' })
  cycleId!: string;

  @ApiProperty({ example: '2026-12' })
  periodMonth!: string;

  @ApiProperty({ example: '00000000-0000-0000-0000-000000000099' })
  actorUserId!: string;
}
