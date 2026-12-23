import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  DepartureReasonValue,
  OpeningLeaveBalanceEntry,
  OpeningWageHistoryEntry,
} from '../../data-access/interfaces/core-hr.repository.interface';

export class UpsertBranchDto {
  @ApiPropertyOptional({ format: 'uuid' })
  branchId?: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ example: 'Phnom Penh HQ' })
  branchName!: string;

  @ApiPropertyOptional({ default: false })
  isPilot?: boolean;

  @ApiPropertyOptional({ default: 150 })
  radiusMeters?: number;

  @ApiPropertyOptional({ type: [String] })
  deviceIps?: string[];
}

export class UpsertEmployeeDto {
  @ApiPropertyOptional({ format: 'uuid' })
  employeeId?: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  managerId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  userId?: string | null;

  @ApiProperty({ example: 'EMP-0001' })
  employeeCode!: string;

  @ApiProperty({ example: 'Sok Dara' })
  fullNameEn!: string;

  @ApiProperty({ example: 'សុខ ដារ៉ា' })
  fullNameKh!: string;

  @ApiPropertyOptional()
  nationalIdEnc?: string | null;

  @ApiPropertyOptional()
  nssfId?: string | null;

  @ApiPropertyOptional()
  bankCode?: string | null;

  @ApiPropertyOptional()
  bankAccountEnc?: string | null;

  @ApiPropertyOptional({ default: 0 })
  dependentsCount?: number;

  @ApiPropertyOptional({ default: 'RESIDENT' })
  residencyStatus?: string;

  @ApiPropertyOptional({ default: true })
  enableSalaryTax?: boolean;

  @ApiPropertyOptional({ default: true })
  enableSeniority?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  payGroupId?: string | null;

  @ApiPropertyOptional()
  devicePin?: string | null;

  @ApiProperty({ example: '2026-01-01' })
  hireDate!: string;

  @ApiPropertyOptional({ default: 'ACTIVE' })
  status?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  customFields?: Record<string, unknown> | null;
}

export class SaveOpeningBalancesDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: [Object] })
  opening6mWageHistory!: OpeningWageHistoryEntry[];

  @ApiProperty({ example: 156, minimum: 0, maximum: 156 })
  openingWorkedDaysInSemester!: number;

  @ApiProperty({ type: [Object] })
  openingLeaveBalances!: OpeningLeaveBalanceEntry[];

  @ApiPropertyOptional({ example: 6 })
  priorCumulativeFdcMonths?: number;

  @ApiPropertyOptional({ example: '2025-07-01' })
  priorFdcStartDate?: string | null;

  @ApiPropertyOptional({ example: 1800 })
  priorFdcGrossWagesTotal?: number;
}

export class ExecuteOffboardingBundleDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ example: '2026-12-31' })
  terminationDate!: string;

  @ApiProperty({
    enum: [
      'RESIGNATION',
      'TERMINATION_CAUSE',
      'TERMINATION_NO_CAUSE',
      'FDC_EXPIRY',
      'RETIREMENT',
      'MUTUAL_AGREEMENT',
      'PROBATION_FAIL',
    ],
  })
  departureReason!: DepartureReasonValue;

  @ApiPropertyOptional({ format: 'uuid' })
  actorUserId?: string;

  @ApiPropertyOptional()
  reasonNote?: string;
}
