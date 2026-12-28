import { Inject, Injectable } from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type DeductLeaveBalanceInput,
  type IAttendanceRepository,
  type KnowledgeRuleSnapshotRecord,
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

export interface EffectiveLeavePolicy {
  annualLeaveDaysPerYear: number;
  monthlyAccrualDays: number;
  seniorityBonusIntervalYears: number;
  maternityDays: number;
  nursingBreakMinutesPerDay: number;
  appliedSnapshotId: string | null;
  statutoryOverrideApplied: boolean;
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
    policy?: Partial<EffectiveLeavePolicy>,
  ): LeaveEntitlementEstimate {
    const safeYears = Math.max(0, Math.floor(completedYearsOfService));
    const intervalYears =
      policy?.seniorityBonusIntervalYears ??
      STATUTORY_LEAVE_DEFAULTS.SENIORITY_BONUS_INTERVAL_YEARS;
    const baseAnnualDays =
      policy?.annualLeaveDaysPerYear ??
      STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_YEAR;
    const seniorityBonusDays = Math.floor(safeYears / Math.max(1, intervalYears));
    return {
      annualEntitlementDays: baseAnnualDays + seniorityBonusDays,
      seniorityBonusDays,
      monthlyAccrualDays:
        policy?.monthlyAccrualDays ??
        STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_MONTH,
      maternityDays:
        policy?.maternityDays ?? STATUTORY_LEAVE_DEFAULTS.MATERNITY_LEAVE_DAYS,
      nursingBreakMinutesPerDay:
        policy?.nursingBreakMinutesPerDay ??
        STATUTORY_LEAVE_DEFAULTS.NURSING_BREAK_MINUTES_PER_DAY,
    };
  }

  async resolveEffectiveLeavePolicy(
    tenantId: string,
    asOfDate: Date = new Date(),
  ): Promise<EffectiveLeavePolicy> {
    const snapshot: KnowledgeRuleSnapshotRecord | null =
      typeof this.attendanceRepo.findActiveKnowledgeRuleSnapshot === 'function'
        ? await this.attendanceRepo
            .findActiveKnowledgeRuleSnapshot(
              tenantId,
              'LEAVE_POLICY',
              asOfDate,
            )
            .catch(() => null)
        : null;

    const base: EffectiveLeavePolicy = {
      annualLeaveDaysPerYear:
        STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_YEAR,
      monthlyAccrualDays: STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_MONTH,
      seniorityBonusIntervalYears:
        STATUTORY_LEAVE_DEFAULTS.SENIORITY_BONUS_INTERVAL_YEARS,
      maternityDays: STATUTORY_LEAVE_DEFAULTS.MATERNITY_LEAVE_DAYS,
      nursingBreakMinutesPerDay:
        STATUTORY_LEAVE_DEFAULTS.NURSING_BREAK_MINUTES_PER_DAY,
      appliedSnapshotId: snapshot?.snapshotId ?? null,
      statutoryOverrideApplied: false,
    };

    if (!snapshot || !snapshot.isStatutoryOverride || !snapshot.rulePayload) {
      return base;
    }

    const p = snapshot.rulePayload;
    let applied = false;
    if (
      typeof p.annualLeaveDaysPerYear === 'number' &&
      Number.isFinite(p.annualLeaveDaysPerYear) &&
      p.annualLeaveDaysPerYear > 0
    ) {
      base.annualLeaveDaysPerYear = p.annualLeaveDaysPerYear;
      applied = true;
    }
    if (
      typeof p.monthlyAccrualDays === 'number' &&
      Number.isFinite(p.monthlyAccrualDays) &&
      p.monthlyAccrualDays > 0
    ) {
      base.monthlyAccrualDays = p.monthlyAccrualDays;
      applied = true;
    }
    if (
      typeof p.seniorityBonusIntervalYears === 'number' &&
      Number.isFinite(p.seniorityBonusIntervalYears) &&
      p.seniorityBonusIntervalYears >= 1
    ) {
      base.seniorityBonusIntervalYears = p.seniorityBonusIntervalYears;
      applied = true;
    }
    if (
      typeof p.maternityDays === 'number' &&
      Number.isFinite(p.maternityDays) &&
      p.maternityDays > 0
    ) {
      base.maternityDays = p.maternityDays;
      applied = true;
    }
    if (
      typeof p.nursingBreakMinutesPerDay === 'number' &&
      Number.isFinite(p.nursingBreakMinutesPerDay) &&
      p.nursingBreakMinutesPerDay >= 0
    ) {
      base.nursingBreakMinutesPerDay = p.nursingBreakMinutesPerDay;
      applied = true;
    }

    base.statutoryOverrideApplied = applied;
    return base;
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
