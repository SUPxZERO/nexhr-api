import { Inject, Injectable } from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type HolidayCalendarListQuery,
  type HolidayCalendarRecord,
  type IAttendanceRepository,
} from '../../data-access/interfaces/attendance.repository.interface';

export type HolidayClashCase =
  | 'WEEKDAY_NORMAL'
  | 'SATURDAY_HALF_REST'
  | 'SUNDAY_FULL_REST'
  | 'CONSECUTIVE_HOLIDAY_BRIDGE'
  | 'OVERLAPPING_ANNUAL_LEAVE'
  | 'REST_DAY_SWAP'
  | 'TENANT_CUSTOM_OVERRIDE';

export interface HolidayClashResolution {
  clashCase: HolidayClashCase;
  originalDate: Date;
  observedDate: Date;
  compensationAction:
    | 'NONE'
    | 'ROLL_TO_NEXT_WORKDAY'
    | 'RESTORE_LEAVE_DAY'
    | 'GRANT_COMP_OFF'
    | 'MANUAL_REVIEW';
}

/**
 * Holiday Calendar & 7-Case Clash Resolution sub-module.
 * Supports Cambodia official decree calendars in FOLLOW / MIX / OWN modes.
 */
@Injectable()
export class HolidayCalendarClashService {
  constructor(
    @Inject(ATTENDANCE_REPOSITORY)
    private readonly attendanceRepo: IAttendanceRepository,
  ) {}

  async getTenantHolidayCalendar(
    tenantId: string,
    year: number,
    options?: Omit<HolidayCalendarListQuery, 'tenantId' | 'year'>,
  ): Promise<HolidayCalendarRecord[]> {
    return this.attendanceRepo.findHolidayCalendar(tenantId, year, options);
  }

  resolveClash(
    originalDate: Date,
    options: {
      isAnnualLeaveOverlap?: boolean;
      isConsecutiveHoliday?: boolean;
      hasRestDaySwap?: boolean;
      isCustomTenantOverride?: boolean;
      weekendRestDayIndexes?: number[];
    } = {},
  ): HolidayClashResolution {
    const restDays = options.weekendRestDayIndexes ?? [0]; // Sunday = 0
    const dayOfWeek = originalDate.getUTCDay();

    if (options.isCustomTenantOverride) {
      return {
        clashCase: 'TENANT_CUSTOM_OVERRIDE',
        originalDate,
        observedDate: new Date(originalDate.getTime()),
        compensationAction: 'MANUAL_REVIEW',
      };
    }

    if (options.isAnnualLeaveOverlap) {
      return {
        clashCase: 'OVERLAPPING_ANNUAL_LEAVE',
        originalDate,
        observedDate: new Date(originalDate.getTime()),
        compensationAction: 'RESTORE_LEAVE_DAY',
      };
    }

    if (options.hasRestDaySwap) {
      return {
        clashCase: 'REST_DAY_SWAP',
        originalDate,
        observedDate: new Date(originalDate.getTime()),
        compensationAction: 'GRANT_COMP_OFF',
      };
    }

    if (options.isConsecutiveHoliday) {
      return {
        clashCase: 'CONSECUTIVE_HOLIDAY_BRIDGE',
        originalDate,
        observedDate: new Date(originalDate.getTime()),
        compensationAction: 'ROLL_TO_NEXT_WORKDAY',
      };
    }

    if (restDays.includes(dayOfWeek)) {
      const next = new Date(originalDate.getTime());
      next.setUTCDate(next.getUTCDate() + 1);
      return {
        clashCase: 'SUNDAY_FULL_REST',
        originalDate,
        observedDate: next,
        compensationAction: 'ROLL_TO_NEXT_WORKDAY',
      };
    }

    if (dayOfWeek === 6) {
      return {
        clashCase: 'SATURDAY_HALF_REST',
        originalDate,
        observedDate: new Date(originalDate.getTime()),
        compensationAction: 'GRANT_COMP_OFF',
      };
    }

    return {
      clashCase: 'WEEKDAY_NORMAL',
      originalDate,
      observedDate: new Date(originalDate.getTime()),
      compensationAction: 'NONE',
    };
  }
}
