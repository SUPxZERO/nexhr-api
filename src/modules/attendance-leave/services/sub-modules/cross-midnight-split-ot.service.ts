import { BadRequestException, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  ATTENDANCE_INGEST_DEFAULTS,
  STATUTORY_NIGHT_WORK_WINDOW,
  STATUTORY_OT_MULTIPLIERS,
} from '../constants/statutory-attendance.constants';

/** Hard cap of 48 hours (2,880 minutes) to prevent synchronous event-loop DoS (S5-03). */
export const MAX_SPLIT_OT_SHIFT_MINUTES = 2880;
const MIN_TZ_OFFSET_MINUTES = -720;
const MAX_TZ_OFFSET_MINUTES = 840;
const MAX_WEEKLY_OT_ALREADY_WORKED_MINUTES = 7 * 24 * 60;

export interface SplitShiftOtInput {
  shiftStartAt: Date;
  shiftEndAt: Date;
  scheduledMinutes: number;
  isRestDay?: boolean;
  isPublicHoliday?: boolean;
  timezoneOffsetMinutes?: number;
  /** Optional OT minutes already accumulated earlier in the same week for cap checks. */
  weeklyOtMinutesAlreadyWorked?: number;
}

export interface SplitShiftOtResult {
  totalMinutes: number;
  preMidnightMinutes: number;
  postMidnightMinutes: number;
  /** Minutes worked within Cambodia Labor Law Art. 144 window (22:00-05:00). */
  nightMinutes2205: number;
  daytimeMinutes: number;
  normalDayMinutes: number;
  normalNightMinutes: number;
  overtimeMinutes: number;
  nightOvertimeMinutes: number;
  dayOvertimeMinutes: number;
  totalOtHours: string;
  /** Multiplier-weighted OT equivalent hours computed with decimal.js. */
  weightedOtHours: string;
  dailyOtCapMinutes: number;
  weeklyOtCapMinutes: number;
  exceedsDailyOtCap: boolean;
  exceedsWeeklyOtCap: boolean;
  applicableNormalNightMultiplier: number;
  applicableOtMultiplier: number;
  legalWindowRef: string;
}

/**
 * Cross-Midnight & Split Overtime sub-module.
 * Splits work spans at local midnight (00:00:00) and strictly applies
 * Cambodian Labor Law Art. 144 statutory night-work window (22:00-05:00).
 */
@Injectable()
export class CrossMidnightSplitOtService {
  calculateSplitAndNightOt(input: SplitShiftOtInput): SplitShiftOtResult {
    const tzOffsetMin =
      input.timezoneOffsetMinutes ??
      ATTENDANCE_INGEST_DEFAULTS.TIMEZONE_OFFSET_MINUTES;

    if (
      !Number.isInteger(tzOffsetMin) ||
      tzOffsetMin < MIN_TZ_OFFSET_MINUTES ||
      tzOffsetMin > MAX_TZ_OFFSET_MINUTES
    ) {
      throw new BadRequestException(
        `timezoneOffsetMinutes must be an integer between ${MIN_TZ_OFFSET_MINUTES} and ${MAX_TZ_OFFSET_MINUTES}.`,
      );
    }

    if (
      !(input.shiftStartAt instanceof Date) ||
      !(input.shiftEndAt instanceof Date)
    ) {
      throw new BadRequestException(
        'shiftStartAt and shiftEndAt must be valid ISO-8601 timestamps.',
      );
    }

    const startMs = input.shiftStartAt.getTime();
    const endMs = input.shiftEndAt.getTime();

    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      throw new BadRequestException(
        'shiftStartAt and shiftEndAt must be valid ISO-8601 timestamps.',
      );
    }
    if (endMs < startMs) {
      throw new BadRequestException(
        'shiftEndAt must be on or after shiftStartAt.',
      );
    }

    const durationMs = endMs - startMs;
    const rawDurationMinutes = Math.round(durationMs / 60000);
    if (
      durationMs > MAX_SPLIT_OT_SHIFT_MINUTES * 60000 ||
      rawDurationMinutes > MAX_SPLIT_OT_SHIFT_MINUTES
    ) {
      throw new BadRequestException(
        `Shift duration (${rawDurationMinutes}m) exceeds maximum allowed ${MAX_SPLIT_OT_SHIFT_MINUTES} minutes (48h).`,
      );
    }
    if (
      !Number.isInteger(input.scheduledMinutes) ||
      input.scheduledMinutes < 0 ||
      input.scheduledMinutes > MAX_SPLIT_OT_SHIFT_MINUTES
    ) {
      throw new BadRequestException(
        `scheduledMinutes must be an integer between 0 and ${MAX_SPLIT_OT_SHIFT_MINUTES}.`,
      );
    }

    const weeklyOtAlreadyWorked = input.weeklyOtMinutesAlreadyWorked ?? 0;
    if (
      !Number.isInteger(weeklyOtAlreadyWorked) ||
      weeklyOtAlreadyWorked < 0 ||
      weeklyOtAlreadyWorked > MAX_WEEKLY_OT_ALREADY_WORKED_MINUTES
    ) {
      throw new BadRequestException(
        `weeklyOtMinutesAlreadyWorked must be an integer between 0 and ${MAX_WEEKLY_OT_ALREADY_WORKED_MINUTES}.`,
      );
    }

    const totalMinutes = Math.max(0, rawDurationMinutes);
    const effectiveScheduledMinutes =
      input.isRestDay || input.isPublicHoliday ? 0 : input.scheduledMinutes;

    let preMidnightMinutes = 0;
    let postMidnightMinutes = 0;
    let normalDayMinutes = 0;
    let normalNightMinutes = 0;
    let dayOvertimeMinutes = 0;
    let nightOvertimeMinutes = 0;

    const startLocalMs = startMs + tzOffsetMin * 60000;
    const startDayIndex = Math.floor(startLocalMs / 86400000);

    for (let offsetMin = 0; offsetMin < totalMinutes; offsetMin += 1) {
      const currentLocalMs = startLocalMs + offsetMin * 60000;
      const currentDayIndex = Math.floor(currentLocalMs / 86400000);
      if (currentDayIndex === startDayIndex) {
        preMidnightMinutes += 1;
      } else {
        postMidnightMinutes += 1;
      }

      const d = new Date(currentLocalMs);
      const minuteOfDay = d.getUTCHours() * 60 + d.getUTCMinutes();
      const isNight = this.isWithinStatutoryNightWindow(minuteOfDay);

      if (offsetMin < effectiveScheduledMinutes) {
        if (isNight) {
          normalNightMinutes += 1;
        } else {
          normalDayMinutes += 1;
        }
      } else {
        if (isNight) {
          nightOvertimeMinutes += 1;
        } else {
          dayOvertimeMinutes += 1;
        }
      }
    }

    const nightMinutes2205 = normalNightMinutes + nightOvertimeMinutes;
    const daytimeMinutes = normalDayMinutes + dayOvertimeMinutes;
    const overtimeMinutes = dayOvertimeMinutes + nightOvertimeMinutes;

    const applicableOtMultiplier = input.isPublicHoliday
      ? STATUTORY_OT_MULTIPLIERS.PUBLIC_HOLIDAY_OT
      : input.isRestDay
        ? STATUTORY_OT_MULTIPLIERS.REST_DAY_OT
        : nightOvertimeMinutes > 0
          ? STATUTORY_OT_MULTIPLIERS.NIGHT_OT
          : STATUTORY_OT_MULTIPLIERS.WEEKDAY_DAY_OT;

    const totalOtHoursDecimal = new Decimal(overtimeMinutes).div(60);
    const weightedOtHoursDecimal = input.isPublicHoliday
      ? totalOtHoursDecimal.mul(STATUTORY_OT_MULTIPLIERS.PUBLIC_HOLIDAY_OT)
      : input.isRestDay
        ? totalOtHoursDecimal.mul(STATUTORY_OT_MULTIPLIERS.REST_DAY_OT)
        : new Decimal(dayOvertimeMinutes)
            .div(60)
            .mul(STATUTORY_OT_MULTIPLIERS.WEEKDAY_DAY_OT)
            .plus(
              new Decimal(nightOvertimeMinutes)
                .div(60)
                .mul(STATUTORY_OT_MULTIPLIERS.NIGHT_OT),
            );

    const dailyOtCapMinutes =
      STATUTORY_OT_MULTIPLIERS.DEFAULT_DAILY_OT_CAP_MINUTES;
    const weeklyOtCapMinutes =
      STATUTORY_OT_MULTIPLIERS.DEFAULT_WEEKLY_OT_CAP_MINUTES;

    return {
      totalMinutes,
      preMidnightMinutes,
      postMidnightMinutes,
      nightMinutes2205,
      daytimeMinutes,
      normalDayMinutes,
      normalNightMinutes,
      overtimeMinutes,
      nightOvertimeMinutes,
      dayOvertimeMinutes,
      totalOtHours: totalOtHoursDecimal
        .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
        .toString(),
      weightedOtHours: weightedOtHoursDecimal
        .toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
        .toString(),
      dailyOtCapMinutes,
      weeklyOtCapMinutes,
      exceedsDailyOtCap: overtimeMinutes > dailyOtCapMinutes,
      exceedsWeeklyOtCap:
        weeklyOtAlreadyWorked + overtimeMinutes > weeklyOtCapMinutes,
      applicableNormalNightMultiplier:
        STATUTORY_OT_MULTIPLIERS.NORMAL_NIGHT_SHIFT,
      applicableOtMultiplier,
      legalWindowRef: STATUTORY_NIGHT_WORK_WINDOW.LEGAL_REFERENCE,
    };
  }

  /**
   * Returns true if minuteOfDay is within [22:00, 05:00) local time
   * per Cambodian Labor Law Article 144.
   */
  isWithinStatutoryNightWindow(minuteOfDay: number): boolean {
    if (!Number.isFinite(minuteOfDay)) {
      throw new BadRequestException(
        'minuteOfDay must be a finite number.',
      );
    }
    const normalized = ((minuteOfDay % 1440) + 1440) % 1440;
    return (
      normalized >= STATUTORY_NIGHT_WORK_WINDOW.START_MINUTE_OF_DAY ||
      normalized < STATUTORY_NIGHT_WORK_WINDOW.END_MINUTE_OF_DAY
    );
  }
}
