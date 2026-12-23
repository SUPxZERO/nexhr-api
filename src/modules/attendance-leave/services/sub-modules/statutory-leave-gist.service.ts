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
 * 3-tier sick-leave sliding scale (Month 1 1-30d: 100%, Month 2-3 31-90d: 60%,
 * Month 4+ 91+d: 0%), maternity leave (90d: 50% employer + 70% NSSF),
 * PostgreSQL GiST overlap detection ('[]'), and atomic balance deduction.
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

  /**
   * 3-tier MLVT sick leave pay percentage by month tier:
   * - Tier 1 (Month 1, 1-30d): 100%
   * - Tier 2 (Month 2-3, 31-90d): 60%
   * - Tier 3 (Month 4+, 91+d): 0%
   */
  getSickLeavePayPercentage(monthTier: number): number {
    const scale = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_SLIDING_SCALE_PCT;
    if (monthTier <= 1) return scale.MONTH_1;
    if (monthTier === 2 || monthTier === 3) return scale.MONTH_2_TO_3;
    return scale.MONTH_4_PLUS;
  }

  /**
   * 3-tier MLVT sick leave pay percentage by cumulative sick days.
   */
  getSickLeavePayPercentageByDays(cumulativeDays: number): number {
    const scale = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_SLIDING_SCALE_PCT;
    const limits = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_TIER_MAX_DAYS;
    if (cumulativeDays <= limits.TIER_1_MAX) return scale.MONTH_1;
    if (cumulativeDays <= limits.TIER_2_MAX) return scale.MONTH_2_TO_3;
    return scale.MONTH_4_PLUS;
  }

  /**
   * Resolves 3-tier sick leave tier index (1, 2, or 3) from cumulative days.
   */
  getSickLeaveTier(cumulativeDays: number): 1 | 2 | 3 {
    const limits = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_TIER_MAX_DAYS;
    if (cumulativeDays <= limits.TIER_1_MAX) return 1;
    if (cumulativeDays <= limits.TIER_2_MAX) return 2;
    return 3;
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
