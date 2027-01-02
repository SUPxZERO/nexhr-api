import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { isValidUuid } from '../../../../common/utils/uuid.util';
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
    if (!Number.isInteger(year) || year < 1970 || year > 2100) {
      throw new BadRequestException(
        'year must be an integer between 1970 and 2100.',
      );
    }
    const branchId = options?.branchId ?? null;
    if (branchId !== null) {
      if (!isValidUuid(branchId)) {
        throw new BadRequestException('branchId must be a valid UUID.');
      }
      if (typeof this.attendanceRepo.branchExistsInTenant === 'function') {
        const exists = await this.attendanceRepo.branchExistsInTenant(
          tenantId,
          branchId,
        );
        if (!exists) {
          throw new BadRequestException(
            `Branch ${branchId} not found in active tenant.`,
          );
        }
      }
    }
    const rows = await this.attendanceRepo.findHolidayCalendar(
      tenantId,
      year,
      options,
    );
    return rows.map((row) => {
      const normalizedBranchId = row.branchId ?? null;
      return {
        ...row,
        branchId: normalizedBranchId,
        source: normalizedBranchId ? 'BRANCH' : 'COMPANY',
      };
    });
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
    if (
      !(originalDate instanceof Date) ||
      !Number.isFinite(originalDate.getTime())
    ) {
      throw new BadRequestException('originalDate must be a valid Date.');
    }
    const rawRestDays = options.weekendRestDayIndexes ?? [0]; // Sunday = 0
    const restDaySet = new Set(
      rawRestDays.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
    );
    if (restDaySet.size >= 7) {
      throw new BadRequestException(
        'weekendRestDayIndexes cannot mark all 7 days of the week as rest days.',
      );
    }
    if (restDaySet.size === 0) {
      restDaySet.add(0);
    }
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

    if (restDaySet.has(dayOfWeek)) {
      const next = new Date(originalDate.getTime());
      for (let i = 0; i < 7; i += 1) {
        next.setUTCDate(next.getUTCDate() + 1);
        if (!restDaySet.has(next.getUTCDay())) {
          break;
        }
      }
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
