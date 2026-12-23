import { Inject, Injectable } from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type DeductLeaveBalanceInput,
  type IAttendanceRepository,
  type LeaveBalanceDeductionResult,
  type LeaveOverlapQuery,
  type OverlappingLeaveRecord,
} from '../../data-access/interfaces/attendance.repository.interface';
import { STATUTORY_LEAVE_DEFAULTS } from '../constants/statutory-attendance.constants';

export interface LeaveEntitlementEstimate {
  annualEntitlementDays: number;
  seniorityBonusDays: number;
  monthlyAccrualDays: number;
  maternityDays: number;
  nursingBreakMinutesPerDay: number;
}

/**
 * Statutory Leave & GiST Overlap Guard sub-module.
 * Enforces Cambodian Labor Law annual leave accrual (18d/yr + 1d per 3y),
 * sick-leave sliding scale (M1 100%, M2 60%, M3 40%, M4-6 0%), maternity
 * leave (90d: 50% employer + 70% NSSF), PostgreSQL GiST overlap detection,
 * and atomic row-locked balance deduction.
 */
@Injectable()
export class StatutoryLeaveGistService {
  constructor(
    @Inject(ATTENDANCE_REPOSITORY)
    private readonly attendanceRepo: IAttendanceRepository,
  ) {}

  computeAnnualLeaveEntitlement(
    completedYearsOfService: number,
  ): LeaveEntitlementEstimate {
    const safeYears = Math.max(0, Math.floor(completedYearsOfService));
    const seniorityBonusDays = Math.floor(
      safeYears / STATUTORY_LEAVE_DEFAULTS.SENIORITY_BONUS_INTERVAL_YEARS,
    );
    return {
      annualEntitlementDays:
        STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_YEAR +
        seniorityBonusDays,
      seniorityBonusDays,
      monthlyAccrualDays: STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_MONTH,
      maternityDays: STATUTORY_LEAVE_DEFAULTS.MATERNITY_LEAVE_DAYS,
      nursingBreakMinutesPerDay:
        STATUTORY_LEAVE_DEFAULTS.NURSING_BREAK_MINUTES_PER_DAY,
    };
  }

  getSickLeavePayPercentage(monthTier: number): number {
    const scale = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_SLIDING_SCALE_PCT;
    if (monthTier <= 1) return scale.MONTH_1;
    if (monthTier === 2) return scale.MONTH_2;
    if (monthTier === 3) return scale.MONTH_3;
    return scale.MONTH_4_TO_6;
  }

  async checkOverlaps(
    query: LeaveOverlapQuery,
  ): Promise<OverlappingLeaveRecord[]> {
    return this.attendanceRepo.findOverlappingLeaveGiST(query);
  }

  async deductBalanceAtomic(
    input: DeductLeaveBalanceInput,
  ): Promise<LeaveBalanceDeductionResult> {
    return this.attendanceRepo.deductLeaveBalanceAtomic(input);
  }
}
