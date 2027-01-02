import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  ATTENDANCE_REPOSITORY,
  type DeductLeaveBalanceInput,
  type IAttendanceRepository,
  type KnowledgeRuleSnapshotRecord,
  type LeaveBalanceDeductionResult,
  type LeaveOverlapQuery,
  type OverlappingLeaveRecord,
} from '../../data-access/interfaces/attendance.repository.interface';
import {
  STATUTORY_LEAVE_DEFAULTS,
  STATUTORY_NIGHT_WORK_WINDOW,
  STATUTORY_OT_MULTIPLIERS,
} from '../constants/statutory-attendance.constants';

export interface StatutoryFloorViolation {
  field: string;
  floor: string;
  actual: string;
  legalReference: string;
}

export interface StatutoryFloorValidationResult {
  compliant: boolean;
  waiverApplied: boolean;
  waiverReason: string | null;
  waiverApprovedBy: string | null;
  violations: StatutoryFloorViolation[];
}

function readOptionalFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Evaluates a candidate policy override payload against Cambodia Labor Law hard floors:
 * - Annual leave >= 18 days/year (Art. 166)
 * - Maternity leave >= 90 days (Art. 182)
 * - Canonical night window strictly 22:00–05:00 (Art. 144)
 * - Day OT multiplier >= 1.5x (Art. 139)
 * - Night / Rest-Day / Public-Holiday OT multiplier >= 2.0x (Art. 139 / Art. 144)
 * - 3-tier MLVT sick leave pay percentages >= 100% / 60% / 0%
 *
 * Below-floor overrides are rejected with `BadRequestException('STATUTORY_FLOOR_VIOLATION')`
 * unless BOTH explicit non-empty `statutoryWaiverReason` AND `statutoryWaiverApprovedBy`
 * audit metadata are supplied.
 */
export function evaluateCambodiaStatutoryFloors(
  payload: Record<string, unknown>,
): StatutoryFloorValidationResult {
  const violations: StatutoryFloorViolation[] = [];

  const annualLeaveDays = readOptionalFiniteNumber(
    payload.annualLeaveDaysPerYear,
  );
  if (
    annualLeaveDays !== null &&
    annualLeaveDays < STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_YEAR
  ) {
    violations.push({
      field: 'annualLeaveDaysPerYear',
      floor: `>= ${STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_YEAR}`,
      actual: String(annualLeaveDays),
      legalReference: 'Cambodia Labor Law Art. 166 (>= 18 days/year)',
    });
  }

  const maternityDays = readOptionalFiniteNumber(payload.maternityDays);
  if (
    maternityDays !== null &&
    maternityDays < STATUTORY_LEAVE_DEFAULTS.MATERNITY_LEAVE_DAYS
  ) {
    violations.push({
      field: 'maternityDays',
      floor: `>= ${STATUTORY_LEAVE_DEFAULTS.MATERNITY_LEAVE_DAYS}`,
      actual: String(maternityDays),
      legalReference: 'Cambodia Labor Law Art. 182 (>= 90 days)',
    });
  }

  if (payload.nightWindowStart !== undefined && payload.nightWindowStart !== null) {
    const start = String(payload.nightWindowStart).trim();
    if (start !== STATUTORY_NIGHT_WORK_WINDOW.START_TIME) {
      violations.push({
        field: 'nightWindowStart',
        floor: STATUTORY_NIGHT_WORK_WINDOW.START_TIME,
        actual: start,
        legalReference: STATUTORY_NIGHT_WORK_WINDOW.LEGAL_REFERENCE,
      });
    }
  }

  if (payload.nightWindowEnd !== undefined && payload.nightWindowEnd !== null) {
    const end = String(payload.nightWindowEnd).trim();
    if (end !== STATUTORY_NIGHT_WORK_WINDOW.END_TIME) {
      violations.push({
        field: 'nightWindowEnd',
        floor: STATUTORY_NIGHT_WORK_WINDOW.END_TIME,
        actual: end,
        legalReference: STATUTORY_NIGHT_WORK_WINDOW.LEGAL_REFERENCE,
      });
    }
  }

  const dayOt =
    readOptionalFiniteNumber(payload.weekdayDayOtMultiplier) ??
    readOptionalFiniteNumber(payload.dayOtMultiplier);
  if (dayOt !== null && dayOt < STATUTORY_OT_MULTIPLIERS.WEEKDAY_DAY_OT) {
    violations.push({
      field:
        payload.weekdayDayOtMultiplier !== undefined
          ? 'weekdayDayOtMultiplier'
          : 'dayOtMultiplier',
      floor: `>= ${STATUTORY_OT_MULTIPLIERS.WEEKDAY_DAY_OT}`,
      actual: String(dayOt),
      legalReference: 'Cambodia Labor Law Art. 139 (Day OT >= 1.5x)',
    });
  }

  const nightOt = readOptionalFiniteNumber(payload.nightOtMultiplier);
  if (nightOt !== null && nightOt < STATUTORY_OT_MULTIPLIERS.NIGHT_OT) {
    violations.push({
      field: 'nightOtMultiplier',
      floor: `>= ${STATUTORY_OT_MULTIPLIERS.NIGHT_OT}`,
      actual: String(nightOt),
      legalReference: 'Cambodia Labor Law Art. 139/144 (Night OT >= 2.0x)',
    });
  }

  const holidayOt =
    readOptionalFiniteNumber(payload.publicHolidayOtMultiplier) ??
    readOptionalFiniteNumber(payload.holidayOtMultiplier);
  if (
    holidayOt !== null &&
    holidayOt < STATUTORY_OT_MULTIPLIERS.PUBLIC_HOLIDAY_OT
  ) {
    violations.push({
      field:
        payload.publicHolidayOtMultiplier !== undefined
          ? 'publicHolidayOtMultiplier'
          : 'holidayOtMultiplier',
      floor: `>= ${STATUTORY_OT_MULTIPLIERS.PUBLIC_HOLIDAY_OT}`,
      actual: String(holidayOt),
      legalReference: 'Cambodia Labor Law Art. 139 (Holiday OT >= 2.0x)',
    });
  }

  const restDayOt = readOptionalFiniteNumber(payload.restDayOtMultiplier);
  if (restDayOt !== null && restDayOt < STATUTORY_OT_MULTIPLIERS.REST_DAY_OT) {
    violations.push({
      field: 'restDayOtMultiplier',
      floor: `>= ${STATUTORY_OT_MULTIPLIERS.REST_DAY_OT}`,
      actual: String(restDayOt),
      legalReference: 'Cambodia Labor Law Art. 139 (Rest-Day OT >= 2.0x)',
    });
  }

  // 3-tier MLVT sick leave pay scale (100% / 60% / 0%)
  const sickScale = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_SLIDING_SCALE_PCT;
  let tier1Pct = readOptionalFiniteNumber(payload.sickLeaveMonth1Pct);
  let tier2Pct = readOptionalFiniteNumber(payload.sickLeaveMonth2To3Pct);
  let tier3Pct = readOptionalFiniteNumber(payload.sickLeaveMonth4PlusPct);

  const rawSickScaleObj = payload.sickLeaveSlidingScalePct;
  if (
    rawSickScaleObj &&
    typeof rawSickScaleObj === 'object' &&
    !Array.isArray(rawSickScaleObj)
  ) {
    const rec = rawSickScaleObj as Record<string, unknown>;
    tier1Pct ??=
      readOptionalFiniteNumber(rec.MONTH_1) ??
      readOptionalFiniteNumber(rec.month1) ??
      readOptionalFiniteNumber(rec.tier1);
    tier2Pct ??=
      readOptionalFiniteNumber(rec.MONTH_2_TO_3) ??
      readOptionalFiniteNumber(rec.month2To3) ??
      readOptionalFiniteNumber(rec.tier2);
    tier3Pct ??=
      readOptionalFiniteNumber(rec.MONTH_4_PLUS) ??
      readOptionalFiniteNumber(rec.month4Plus) ??
      readOptionalFiniteNumber(rec.tier3);
  }

  if (Array.isArray(payload.sickLeaveTiers)) {
    const tiers = payload.sickLeaveTiers as unknown[];
    tier1Pct ??= readOptionalFiniteNumber(tiers[0]);
    tier2Pct ??= readOptionalFiniteNumber(tiers[1]);
    tier3Pct ??= readOptionalFiniteNumber(tiers[2]);
  }

  if (tier1Pct !== null && tier1Pct < sickScale.MONTH_1) {
    violations.push({
      field: 'sickLeaveSlidingScalePct.MONTH_1',
      floor: `>= ${sickScale.MONTH_1}%`,
      actual: `${tier1Pct}%`,
      legalReference: 'Cambodia MLVT 3-Tier Sick Leave (Month 1 = 100%)',
    });
  }
  if (tier2Pct !== null && tier2Pct < sickScale.MONTH_2_TO_3) {
    violations.push({
      field: 'sickLeaveSlidingScalePct.MONTH_2_TO_3',
      floor: `>= ${sickScale.MONTH_2_TO_3}%`,
      actual: `${tier2Pct}%`,
      legalReference: 'Cambodia MLVT 3-Tier Sick Leave (Month 2-3 = 60%)',
    });
  }
  if (tier3Pct !== null && tier3Pct < sickScale.MONTH_4_PLUS) {
    violations.push({
      field: 'sickLeaveSlidingScalePct.MONTH_4_PLUS',
      floor: `>= ${sickScale.MONTH_4_PLUS}%`,
      actual: `${tier3Pct}%`,
      legalReference: 'Cambodia MLVT 3-Tier Sick Leave (Month 4+ >= 0%)',
    });
  }

  const waiverReason = readNonEmptyString(payload.statutoryWaiverReason);
  const waiverApprovedBy = readNonEmptyString(
    payload.statutoryWaiverApprovedBy,
  );
  const hasExplicitWaiver = Boolean(waiverReason && waiverApprovedBy);

  return {
    compliant: violations.length === 0,
    waiverApplied: violations.length > 0 && hasExplicitWaiver,
    waiverReason,
    waiverApprovedBy,
    violations,
  };
}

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
  statutoryWaiverApplied?: boolean;
  statutoryWaiverReason?: string | null;
  statutoryWaiverApprovedBy?: string | null;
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
    if (
      typeof completedYearsOfService !== 'number' ||
      !Number.isFinite(completedYearsOfService) ||
      completedYearsOfService < 0 ||
      completedYearsOfService > 100
    ) {
      throw new BadRequestException(
        'completedYearsOfService must be a finite number between 0 and 100.',
      );
    }
    const safeYears = new Decimal(completedYearsOfService).floor();
    const intervalYears = Decimal.max(
      1,
      new Decimal(
        policy?.seniorityBonusIntervalYears ??
          STATUTORY_LEAVE_DEFAULTS.SENIORITY_BONUS_INTERVAL_YEARS,
      ),
    );
    const baseAnnualDays = new Decimal(
      policy?.annualLeaveDaysPerYear ??
        STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_YEAR,
    );
    const seniorityBonusDays = safeYears.div(intervalYears).floor();
    const monthlyAccrualDays = new Decimal(
      policy?.monthlyAccrualDays ??
        STATUTORY_LEAVE_DEFAULTS.ANNUAL_LEAVE_DAYS_PER_MONTH,
    );
    return {
      annualEntitlementDays: baseAnnualDays.plus(seniorityBonusDays).toNumber(),
      seniorityBonusDays: seniorityBonusDays.toNumber(),
      monthlyAccrualDays: monthlyAccrualDays.toNumber(),
      maternityDays:
        policy?.maternityDays ?? STATUTORY_LEAVE_DEFAULTS.MATERNITY_LEAVE_DAYS,
      nursingBreakMinutesPerDay:
        policy?.nursingBreakMinutesPerDay ??
        STATUTORY_LEAVE_DEFAULTS.NURSING_BREAK_MINUTES_PER_DAY,
    };
  }

  /**
   * Server-side Cambodia Labor Law hard-floor guard.
   * Rejects any below-floor statutory override with `BadRequestException('STATUTORY_FLOOR_VIOLATION')`
   * unless BOTH explicit non-empty `statutoryWaiverReason` AND `statutoryWaiverApprovedBy`
   * audit metadata are present.
   */
  assertCambodiaStatutoryFloors(
    payload: Record<string, unknown>,
  ): StatutoryFloorValidationResult {
    const evaluation = evaluateCambodiaStatutoryFloors(payload);
    if (!evaluation.compliant && !evaluation.waiverApplied) {
      const summary = evaluation.violations
        .map((v) => `${v.field}=${v.actual} (required ${v.floor})`)
        .join('; ');
      throw new BadRequestException({
        code: 'STATUTORY_FLOOR_VIOLATION',
        message: `STATUTORY_FLOOR_VIOLATION: Below-floor Cambodia statutory override rejected (${summary}). Explicit statutoryWaiverReason and statutoryWaiverApprovedBy are required.`,
        violations: evaluation.violations,
      });
    }
    return evaluation;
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
    const floorCheck = this.assertCambodiaStatutoryFloors(p);
    let applied = false;
    if (
      typeof p.annualLeaveDaysPerYear === 'number' &&
      Number.isFinite(p.annualLeaveDaysPerYear) &&
      p.annualLeaveDaysPerYear > 0 &&
      p.annualLeaveDaysPerYear <= 366
    ) {
      base.annualLeaveDaysPerYear = new Decimal(p.annualLeaveDaysPerYear).toNumber();
      applied = true;
    }
    if (
      typeof p.monthlyAccrualDays === 'number' &&
      Number.isFinite(p.monthlyAccrualDays) &&
      p.monthlyAccrualDays > 0 &&
      p.monthlyAccrualDays <= 31
    ) {
      base.monthlyAccrualDays = new Decimal(p.monthlyAccrualDays).toNumber();
      applied = true;
    }
    if (
      typeof p.seniorityBonusIntervalYears === 'number' &&
      Number.isFinite(p.seniorityBonusIntervalYears) &&
      p.seniorityBonusIntervalYears >= 1 &&
      p.seniorityBonusIntervalYears <= 50
    ) {
      base.seniorityBonusIntervalYears = Math.floor(p.seniorityBonusIntervalYears);
      applied = true;
    }
    if (
      typeof p.maternityDays === 'number' &&
      Number.isFinite(p.maternityDays) &&
      p.maternityDays > 0 &&
      p.maternityDays <= 366
    ) {
      base.maternityDays = new Decimal(p.maternityDays).toNumber();
      applied = true;
    }
    if (
      typeof p.nursingBreakMinutesPerDay === 'number' &&
      Number.isFinite(p.nursingBreakMinutesPerDay) &&
      p.nursingBreakMinutesPerDay >= 0 &&
      p.nursingBreakMinutesPerDay <= 480
    ) {
      base.nursingBreakMinutesPerDay = Math.floor(p.nursingBreakMinutesPerDay);
      applied = true;
    }

    base.statutoryOverrideApplied = applied;
    if (floorCheck.waiverApplied) {
      base.statutoryWaiverApplied = true;
      base.statutoryWaiverReason = floorCheck.waiverReason;
      base.statutoryWaiverApprovedBy = floorCheck.waiverApprovedBy;
    }
    return base;
  }

  /**
   * 3-tier MLVT sick leave pay percentage by month tier:
   * - Tier 1 (Month 1, 1-30d): 100%
   * - Tier 2 (Month 2-3, 31-90d): 60%
   * - Tier 3 (Month 4+, 91+d): 0%
   */
  getSickLeavePayPercentage(monthTier: number): number {
    if (typeof monthTier !== 'number' || !Number.isFinite(monthTier)) {
      throw new BadRequestException('monthTier must be a finite number.');
    }
    const scale = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_SLIDING_SCALE_PCT;
    if (monthTier <= 1) return scale.MONTH_1;
    if (monthTier === 2 || monthTier === 3) return scale.MONTH_2_TO_3;
    return scale.MONTH_4_PLUS;
  }

  /**
   * 3-tier MLVT sick leave pay percentage by cumulative sick days.
   */
  getSickLeavePayPercentageByDays(cumulativeDays: number): number {
    if (
      typeof cumulativeDays !== 'number' ||
      !Number.isFinite(cumulativeDays) ||
      cumulativeDays < 0
    ) {
      throw new BadRequestException(
        'cumulativeDays must be a non-negative finite number.',
      );
    }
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
    if (
      typeof cumulativeDays !== 'number' ||
      !Number.isFinite(cumulativeDays) ||
      cumulativeDays < 0
    ) {
      throw new BadRequestException(
        'cumulativeDays must be a non-negative finite number.',
      );
    }
    const limits = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_TIER_MAX_DAYS;
    if (cumulativeDays <= limits.TIER_1_MAX) return 1;
    if (cumulativeDays <= limits.TIER_2_MAX) return 2;
    return 3;
  }

  async checkOverlaps(
    query: LeaveOverlapQuery,
  ): Promise<OverlappingLeaveRecord[]> {
    const startMs =
      query.startDate instanceof Date ? query.startDate.getTime() : NaN;
    const endMs = query.endDate instanceof Date ? query.endDate.getTime() : NaN;
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      throw new BadRequestException(
        'startDate and endDate must be valid calendar dates.',
      );
    }
    if (endMs < startMs) {
      throw new BadRequestException('endDate must be on or after startDate.');
    }
    return this.attendanceRepo.findOverlappingLeaveGiST(query);
  }

  async deductBalanceAtomic(
    input: DeductLeaveBalanceInput,
  ): Promise<LeaveBalanceDeductionResult> {
    let parsedDays: Decimal;
    try {
      parsedDays = new Decimal(input.daysToDeduct);
    } catch {
      throw new BadRequestException('daysToDeduct must be a valid decimal.');
    }
    if (!parsedDays.isFinite() || parsedDays.lte(0) || parsedDays.gt(366)) {
      throw new BadRequestException(
        'daysToDeduct must be a finite decimal > 0 and <= 366.',
      );
    }
    return this.attendanceRepo.deductLeaveBalanceAtomic({
      ...input,
      daysToDeduct: parsedDays.toFixed(2),
    });
  }
}
