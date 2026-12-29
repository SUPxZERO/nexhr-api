import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import type { IAttendanceRepository } from '../../data-access/interfaces/attendance.repository.interface';
import {
  ATTENDANCE_INGEST_DEFAULTS,
  STATUTORY_NIGHT_WORK_WINDOW,
  STATUTORY_OT_MULTIPLIERS,
} from '../constants/statutory-attendance.constants';
import { CrossMidnightSplitOtService } from './cross-midnight-split-ot.service';
import { PolicyInheritanceScheduleService } from './policy-inheritance-schedule.service';

describe('Wave 4: Statutory Night Window Constants (Art. 144)', () => {
  it('enforces 22:00-05:00 Asia/Phnom_Penh UTC+7 with no DST', () => {
    expect(STATUTORY_NIGHT_WORK_WINDOW.START_TIME).toBe('22:00');
    expect(STATUTORY_NIGHT_WORK_WINDOW.END_TIME).toBe('05:00');
    expect(STATUTORY_NIGHT_WORK_WINDOW.WINDOW_DURATION_MINUTES).toBe(420);
    expect(STATUTORY_NIGHT_WORK_WINDOW.TIMEZONE).toBe('Asia/Phnom_Penh');
    expect(STATUTORY_NIGHT_WORK_WINDOW.TIMEZONE_OFFSET_MINUTES).toBe(420);
    expect(STATUTORY_NIGHT_WORK_WINDOW.OBSERVES_DST).toBe(false);
    expect(ATTENDANCE_INGEST_DEFAULTS.TIMEZONE).toBe('Asia/Phnom_Penh');
    expect(ATTENDANCE_INGEST_DEFAULTS.OBSERVES_DST).toBe(false);
    expect(STATUTORY_OT_MULTIPLIERS.NORMAL_NIGHT_SHIFT).toBe(1.3);
    expect(STATUTORY_OT_MULTIPLIERS.WEEKDAY_DAY_OT).toBe(1.5);
    expect(STATUTORY_OT_MULTIPLIERS.NIGHT_OT).toBe(2.0);
    expect(STATUTORY_OT_MULTIPLIERS.PUBLIC_HOLIDAY_OT).toBe(2.0);
    expect(STATUTORY_OT_MULTIPLIERS.DEFAULT_DAILY_OT_CAP_MINUTES).toBe(120);
    expect(STATUTORY_OT_MULTIPLIERS.DEFAULT_WEEKLY_OT_CAP_MINUTES).toBe(600);
  });
});

describe('Wave 4: CrossMidnightSplitOtService', () => {
  const service = new CrossMidnightSplitOtService();

  it('splits 21:00-06:00 (UTC+7) into 1h day (21:00-22:00), 7h night (22:00-05:00), and 1h day (05:00-06:00)', () => {
    // 2026-12-23 21:00+07:00 = 2026-12-23T14:00:00Z
    // 2026-12-24 06:00+07:00 = 2026-12-23T23:00:00Z
    const result = service.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
      shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
      scheduledMinutes: 540,
      timezoneOffsetMinutes: 420,
    });

    expect(result.totalMinutes).toBe(540);
    expect(result.preMidnightMinutes).toBe(180); // 21:00-00:00
    expect(result.postMidnightMinutes).toBe(360); // 00:00-06:00
    expect(result.nightMinutes2205).toBe(420); // 22:00-05:00 (7h)
    expect(result.daytimeMinutes).toBe(120); // 21:00-22:00 (1h) + 05:00-06:00 (1h)
    expect(result.normalDayMinutes).toBe(120);
    expect(result.normalNightMinutes).toBe(420);
    expect(result.overtimeMinutes).toBe(0);
    expect(result.applicableNormalNightMultiplier).toBe(1.3);
    expect(result.totalOtHours).toBe('0');
    expect(result.weightedOtHours).toBe('0');
    expect(result.exceedsDailyOtCap).toBe(false);
    expect(result.exceedsWeeklyOtCap).toBe(false);
  });

  it('classifies 21:00-06:00 with 480m scheduled as 1h day OT (1.5x) after 05:00', () => {
    const result = service.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
      shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
      scheduledMinutes: 480,
      timezoneOffsetMinutes: 420,
    });

    expect(result.overtimeMinutes).toBe(60);
    expect(result.dayOvertimeMinutes).toBe(60);
    expect(result.nightOvertimeMinutes).toBe(0);
    expect(result.applicableOtMultiplier).toBe(1.5);
    expect(result.totalOtHours).toBe('1');
    expect(result.weightedOtHours).toBe('1.5');
    expect(result.exceedsDailyOtCap).toBe(false);
  });

  it('applies 2.0x public holiday OT to entire 21:00-06:00 shift and flags daily/weekly caps', () => {
    const result = service.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
      shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
      scheduledMinutes: 480,
      isPublicHoliday: true,
      timezoneOffsetMinutes: 420,
      weeklyOtMinutesAlreadyWorked: 120,
    });

    expect(result.overtimeMinutes).toBe(540);
    expect(result.dayOvertimeMinutes).toBe(120);
    expect(result.nightOvertimeMinutes).toBe(420);
    expect(result.applicableOtMultiplier).toBe(2.0);
    expect(result.totalOtHours).toBe('9');
    expect(result.weightedOtHours).toBe('18');
    expect(result.dailyOtCapMinutes).toBe(120);
    expect(result.weeklyOtCapMinutes).toBe(600);
    expect(result.exceedsDailyOtCap).toBe(true);
    expect(result.exceedsWeeklyOtCap).toBe(true);
  });

  it('computes mixed day/night OT weighted hours precisely with decimal.js', () => {
    // 20:00-23:00 local (180m), scheduled 100m -> 20m day OT (21:40-22:00 @1.5x) + 60m night OT (22:00-23:00 @2.0x)
    // Weighted = (20/60)*1.5 + (60/60)*2.0 = 0.5 + 2.0 = 2.5
    const result = service.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T13:00:00.000Z'),
      shiftEndAt: new Date('2026-12-23T16:00:00.000Z'),
      scheduledMinutes: 100,
      timezoneOffsetMinutes: 420,
    });

    expect(result.dayOvertimeMinutes).toBe(20);
    expect(result.nightOvertimeMinutes).toBe(60);
    expect(result.applicableOtMultiplier).toBe(2.0);
    expect(result.weightedOtHours).toBe('2.5');
  });

  it('rejects invalid, reversed, NaN, out-of-range timezone, and non-finite inputs', () => {
    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('invalid'),
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-24T00:00:00.000Z'),
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: null as unknown as Date,
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: Number.NaN,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: 480,
        timezoneOffsetMinutes: 9999,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: 480,
        weeklyOtMinutesAlreadyWorked: -1,
      }),
    ).toThrow(BadRequestException);

    expect(() => service.isWithinStatutoryNightWindow(Number.NaN)).toThrow(
      BadRequestException,
    );
  });

  it('strictly enforces Art. 144 22:00-05:00 (05:00-06:00 is daytime), rejects fractional minutes, and rejects >48h by milliseconds', () => {
    // 2026-12-24 05:00+07:00 = 2026-12-23T22:00:00Z -> 06:00+07:00 = 2026-12-23T23:00:00Z
    const morningHour = service.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T22:00:00.000Z'),
      shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
      scheduledMinutes: 0,
      timezoneOffsetMinutes: 420,
    });
    expect(morningHour.nightMinutes2205).toBe(0);
    expect(morningHour.daytimeMinutes).toBe(60);
    expect(morningHour.dayOvertimeMinutes).toBe(60);
    expect(morningHour.nightOvertimeMinutes).toBe(0);
    expect(morningHour.applicableOtMultiplier).toBe(1.5);

    // Reject fractional scheduledMinutes & fractional timezoneOffsetMinutes
    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: 480.5,
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T14:00:00.000Z'),
        shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
        scheduledMinutes: 480,
        timezoneOffsetMinutes: 420.5,
      }),
    ).toThrow(BadRequestException);

    // Reject 48h + 10s (sub-minute overflow beyond exact 48h cap)
    expect(() =>
      service.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T00:00:00.000Z'),
        shiftEndAt: new Date('2026-12-25T00:00:10.000Z'),
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);
  });
});

describe('Wave 4: PolicyInheritanceScheduleService governance', () => {
  const repo = {} as IAttendanceRepository;
  const service = new PolicyInheritanceScheduleService(repo);

  it('merges COMPANY -> BRANCH -> DEPT -> EMPLOYEE and blocks statutory overrides without reason + flag', () => {
    const policy = service.mergePolicyLayers(
      [
        {
          overrideId: 'ov-emp',
          tenantId: 't1',
          layerScope: 'EMPLOYEE',
          branchId: 'b1',
          departmentId: 'd1',
          employeeId: 'e1',
          overrideRulesJson: {
            graceMinutes: 5,
            nightWindowEnd: '06:00',
            weekdayDayOtMultiplier: 1.0,
          },
          effectivePolicy: null,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          status: 'PUBLISHED',
        },
        {
          overrideId: 'ov-co',
          tenantId: 't1',
          layerScope: 'COMPANY',
          branchId: null,
          departmentId: null,
          employeeId: null,
          overrideRulesJson: {
            graceMinutes: 20,
            roundingMinutes: 0, // invalid -> ignored
          },
          effectivePolicy: null,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          status: 'PUBLISHED',
        },
      ],
      {
        snapshotId: 'snap-1',
        tenantId: 't1',
        moduleKey: 'ATTENDANCE_LEAVE',
        versionTag: 'v1',
        rulePayload: { debounceSeconds: 60 },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      },
    );

    expect(policy.appliedLayers).toEqual(['COMPANY', 'EMPLOYEE']);
    expect(policy.graceMinutes).toBe(5);
    expect(policy.roundingMinutes).toBe(5); // invalid 0 rejected
    expect(policy.debounceSeconds).toBe(60);
    expect(policy.nightWindowStart).toBe('22:00');
    expect(policy.nightWindowEnd).toBe('05:00');
    expect(policy.weekdayDayOtMultiplier).toBe(1.5);
    expect(policy.statutoryOverrideApplied).toBe(false);
    expect(policy.overrideReason).toBeNull();
  });

  it('allows statutory layer override only when snapshot & layer set isStatutoryOverride=true and provide overrideReason', () => {
    const policy = service.mergePolicyLayers(
      [
        {
          overrideId: 'ov-br',
          tenantId: 't1',
          layerScope: 'BRANCH',
          branchId: 'b1',
          departmentId: null,
          employeeId: null,
          overrideRulesJson: {
            isStatutoryOverride: true,
            overrideReason: 'CBA approval #2026-09',
            nightWindowEnd: '05:30',
            nightOtMultiplier: 2.2,
          },
          effectivePolicy: null,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          status: 'PUBLISHED',
        },
      ],
      {
        snapshotId: 'snap-ovr',
        tenantId: 't1',
        moduleKey: 'ATTENDANCE_LEAVE',
        versionTag: 'v2',
        rulePayload: {},
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      },
    );

    expect(policy.nightWindowEnd).toBe('05:30');
    expect(policy.nightOtMultiplier).toBe(2.2);
    expect(policy.statutoryOverrideApplied).toBe(true);
    expect(policy.overrideReason).toBe('CBA approval #2026-09');
  });

  it('ignores malformed attendanceMode and invalid HH:MM nightWindow strings even when isStatutoryOverride is true, and validates materializeDailySchedule inputs', async () => {
    const policy = service.mergePolicyLayers(
      [
        {
          overrideId: 'ov-bad',
          tenantId: 't1',
          layerScope: 'BRANCH',
          branchId: 'b1',
          departmentId: null,
          employeeId: null,
          overrideRulesJson: {
            isStatutoryOverride: true,
            overrideReason: 'Bad time test',
            attendanceMode: 'BOGUS_MODE',
            nightWindowStart: '25:99',
            nightWindowEnd: 'not-a-time',
          },
          effectivePolicy: null,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          status: 'PUBLISHED',
        },
      ],
      {
        snapshotId: 'snap-bad',
        tenantId: 't1',
        moduleKey: 'ATTENDANCE_LEAVE',
        versionTag: 'v3',
        rulePayload: {
          attendanceMode: 'INJECTED_MODE',
          nightWindowEnd: '99:00',
        },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      },
    );

    expect(policy.attendanceMode).toBe('FIXED_SHIFT');
    expect(policy.nightWindowStart).toBe('22:00');
    expect(policy.nightWindowEnd).toBe('05:00');

    await expect(
      service.materializeDailySchedule({
        tenantId: 't1',
        employeeId: 'e1',
        workDate: new Date('invalid'),
        attendanceMode: 'FIXED_SHIFT',
        resolvedShiftSnap: {},
        isNight2205: false,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.materializeDailySchedule({
        tenantId: 't1',
        employeeId: 'e1',
        workDate: new Date('2026-12-28T00:00:00.000Z'),
        attendanceMode: 'INVALID_MODE' as never,
        resolvedShiftSnap: {},
        isNight2205: false,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
