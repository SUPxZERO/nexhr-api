import { Injectable } from '@nestjs/common';
import {
  ATTENDANCE_INGEST_DEFAULTS,
  STATUTORY_NIGHT_WORK_WINDOW,
  STATUTORY_OT_MULTIPLIERS,
} from '../constants/statutory-attendance.constants';

export interface SplitShiftOtInput {
  shiftStartAt: Date;
  shiftEndAt: Date;
  scheduledMinutes: number;
  isRestDay?: boolean;
  isPublicHoliday?: boolean;
  timezoneOffsetMinutes?: number;
}

export interface SplitShiftOtResult {
  totalMinutes: number;
  preMidnightMinutes: number;
  postMidnightMinutes: number;
  /** Minutes worked within Cambodia Labor Law Art. 144 window (22:00-05:00). */
  nightMinutes2205: number;
  daytimeMinutes: number;
  overtimeMinutes: number;
  nightOvertimeMinutes: number;
  dayOvertimeMinutes: number;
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

    const startMs = input.shiftStartAt.getTime();
    const endMs = input.shiftEndAt.getTime();
    const totalMinutes = Math.max(0, Math.round((endMs - startMs) / 60000));

    let preMidnightMinutes = 0;
    let postMidnightMinutes = 0;
    let normalDayMinutes = 0;
    let normalNightMinutes = 0;
    let dayOvertimeMinutes = 0;
    let nightOvertimeMinutes = 0;

    const startLocalMs = startMs + tzOffsetMin * 60000;
    const startLocalDate = new Date(startLocalMs);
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

      if (offsetMin < input.scheduledMinutes) {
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

    // Keep reference to startLocalDate unused check clean by exporting date anchor
    void startLocalDate;

    return {
      totalMinutes,
      preMidnightMinutes,
      postMidnightMinutes,
      nightMinutes2205,
      daytimeMinutes,
      overtimeMinutes,
      nightOvertimeMinutes,
      dayOvertimeMinutes,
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
    const normalized = ((minuteOfDay % 1440) + 1440) % 1440;
    return (
      normalized >= STATUTORY_NIGHT_WORK_WINDOW.START_MINUTE_OF_DAY ||
      normalized < STATUTORY_NIGHT_WORK_WINDOW.END_MINUTE_OF_DAY
    );
  }
}
