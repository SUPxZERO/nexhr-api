import { ConflictException, ForbiddenException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttendanceModeRegistry } from './attendance-mode.registry';
import { AttendanceLeaveService } from './attendance-leave.service';
import { AntiSpoofingGeofenceService } from './sub-modules/anti-spoofing-geofence.service';
import { CrossMidnightSplitOtService } from './sub-modules/cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from './sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from './sub-modules/multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from './sub-modules/policy-inheritance-schedule.service';
import { StatutoryLeaveGistService } from './sub-modules/statutory-leave-gist.service';
import type { IAttendanceRepository } from '../data-access/interfaces/attendance.repository.interface';

function buildService(repoOverrides: Partial<IAttendanceRepository> = {}) {
  const repo = {
    appendPunchWithIdempotency: vi.fn(async (input) => ({
      deduplicated: false,
      punch: {
        punchId: 'punch-1',
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        branchId: input.branchId,
        punchedAt: input.punchedAt,
        source: input.source,
        fsmState: input.fsmState ?? null,
        geofenceValid: input.geofenceValid ?? true,
        debounced: input.debounced ?? false,
        overtimeMinutes: input.overtimeMinutes ?? 0,
        nightMinutes2205: input.nightMinutes2205 ?? 0,
        riskScore: input.riskScore ?? 0,
        clientRequestId: input.clientRequestId ?? null,
        idempotencyKey: input.idempotencyKey,
      },
    })),
    findLatestPunch: vi.fn().mockResolvedValue(null),
    findPunchesForDay: vi.fn().mockResolvedValue([]),
    checkBranchGeofencePostgis: vi.fn().mockResolvedValue(null),
    upsertDailyAttendanceSummary: vi.fn().mockResolvedValue({}),
    createAttendanceException: vi.fn().mockResolvedValue({}),
    upsertSavedDailySchedule: vi.fn(),
    findOverlappingLeaveGiST: vi.fn().mockResolvedValue([]),
    getYtdSickLeaveDays: vi.fn().mockResolvedValue(0),
    createLeaveRequest: vi.fn(async (input) => ({
      leaveId: 'leave-1',
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      leaveTypeId: input.leaveTypeId ?? null,
      leaveType: input.leaveType,
      startDate: input.startDate,
      endDate: input.endDate,
      totalDays: input.totalDays,
      sickMonthTier: input.sickMonthTier ?? null,
      status: 'PENDING',
      reason: input.reason ?? null,
      createdAt: new Date(),
    })),
    createHolidayCalendar: vi.fn(async (input) => ({
      holidayId: 'hol-1',
      ...input,
      calendarMode: input.calendarMode ?? 'FOLLOW',
    })),
    ...repoOverrides,
  } as unknown as IAttendanceRepository;

  const modeRegistry = new AttendanceModeRegistry();
  const antiSpoofing = new AntiSpoofingGeofenceService();
  const service = new AttendanceLeaveService(
    repo,
    modeRegistry,
    new PolicyInheritanceScheduleService(repo),
    new MultiPunchFsmIngestService(repo, modeRegistry),
    antiSpoofing,
    new CrossMidnightSplitOtService(),
    new HolidayCalendarClashService(repo),
    new StatutoryLeaveGistService(repo),
  );
  return { service, repo, antiSpoofing };
}

describe('H5: Cross-Midnight Split-OT Regression', () => {
  it('classifies 22:00-06:00 (480m) + 06:00-07:00 OT (60m) as 150% Day OT, NOT 200% Night OT', () => {
    const splitOt = new CrossMidnightSplitOtService();
    // Local UTC+7: 2026-12-23 22:00 -> 2026-12-24 07:00
    const result = splitOt.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T15:00:00.000Z'),
      shiftEndAt: new Date('2026-12-24T00:00:00.000Z'),
      scheduledMinutes: 480,
      timezoneOffsetMinutes: 420,
    });

    expect(result.totalMinutes).toBe(540);
    expect(result.nightMinutes2205).toBe(420); // 22:00-05:00
    expect(result.overtimeMinutes).toBe(60);
    expect(result.dayOvertimeMinutes).toBe(60); // 06:00-07:00
    expect(result.nightOvertimeMinutes).toBe(0);
    expect(result.applicableOtMultiplier).toBe(1.5);
  });

  it('classifies OT inside 22:00-05:00 as 200% Night OT', () => {
    const splitOt = new CrossMidnightSplitOtService();
    // Local UTC+7: 2026-12-23 22:00 -> 2026-12-24 03:00 (300m, 240m scheduled -> 60m night OT)
    const result = splitOt.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T15:00:00.000Z'),
      shiftEndAt: new Date('2026-12-23T20:00:00.000Z'),
      scheduledMinutes: 240,
      timezoneOffsetMinutes: 420,
    });

    expect(result.overtimeMinutes).toBe(60);
    expect(result.nightOvertimeMinutes).toBe(60);
    expect(result.dayOvertimeMinutes).toBe(0);
    expect(result.applicableOtMultiplier).toBe(2.0);
  });
});

describe('SEC-14: QR_TOTP_SECRET fail-fast & ±1 step verification', () => {
  const origEnv = process.env.NODE_ENV;
  const origSecret = process.env.QR_TOTP_SECRET;

  afterEach(() => {
    process.env.NODE_ENV = origEnv;
    if (origSecret === undefined) {
      delete process.env.QR_TOTP_SECRET;
    } else {
      process.env.QR_TOTP_SECRET = origSecret;
    }
  });

  it('fails fast in production when QR_TOTP_SECRET is missing or <32 bytes', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    process.env.NODE_ENV = 'production';
    delete process.env.QR_TOTP_SECRET;
    expect(() => antiSpoofing.onModuleInit()).toThrow(/32 bytes/);

    process.env.QR_TOTP_SECRET = 'short-secret';
    expect(() => antiSpoofing.onModuleInit()).toThrow(/32 bytes/);

    process.env.QR_TOTP_SECRET = 'a'.repeat(32);
    expect(() => antiSpoofing.onModuleInit()).not.toThrow();
  });

  it('validates QR token within ±1 step tolerance', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    const now = new Date('2026-12-24T01:00:15.000Z');
    const tok = antiSpoofing.generateQrToken('t1', 'b1', now);
    // +15s (next step) still valid under ±1 step
    expect(
      antiSpoofing.verifyQrToken(
        't1',
        'b1',
        tok.token,
        new Date(now.getTime() + 15000),
      ),
    ).toBe(true);
    // +45s (3 steps away) rejected
    expect(
      antiSpoofing.verifyQrToken(
        't1',
        'b1',
        tok.token,
        new Date(now.getTime() + 45000),
      ),
    ).toBe(false);
    expect(antiSpoofing.verifyQrToken('t1', 'b1', '000000', now)).toBe(false);
  });
});

describe('C5/C6: RulePipelineRunner & hardened ingestPunch', () => {
  it('rejects QR punch when qrToken is missing or invalid', async () => {
    const { service } = buildService();
    await expect(
      service.ingestPunch({
        tenantId: 't1',
        employeeId: 'e1',
        branchId: 'b1',
        punchedAt: new Date('2026-12-24T01:00:00.000Z'),
        source: 'QR',
        qrToken: '999999',
        idempotencyKey: 'k1',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('accepts valid QR punch, flags UNCONFIGURED_GEOFENCE, upserts summary & exception', async () => {
    const { service, repo, antiSpoofing } = buildService({
      checkBranchGeofencePostgis: vi.fn().mockResolvedValue({
        branchId: 'b1',
        withinGeofence: false,
        geofenceConfigured: false,
        distanceMeters: 0,
        radiusMeters: 150,
      }),
    });

    const punchedAt = new Date('2026-12-24T01:00:00.000Z');
    const qr = antiSpoofing.generateQrToken('t1', 'b1', punchedAt);

    const res = await service.ingestPunch({
      tenantId: 't1',
      employeeId: 'e1',
      branchId: 'b1',
      punchedAt,
      source: 'QR',
      qrToken: qr.token,
      latitude: 11.5564,
      longitude: 104.9282,
      idempotencyKey: 'k2',
      serverReceivedAt: punchedAt,
    });

    expect(res.deduplicated).toBe(false);
    expect(res.punch.geofenceValid).toBe(false);
    expect(res.punch.riskScore).toBeGreaterThan(0);
    expect(repo.upsertDailyAttendanceSummary).toHaveBeenCalledTimes(1);
    expect(repo.createAttendanceException).toHaveBeenCalledWith(
      expect.objectContaining({ exceptionType: 'UNCONFIGURED_GEOFENCE' }),
    );
  });
});

describe('H3/M1/H6/L1: Sick tier, Locked schedule, Holidays, ADMS exclusion', () => {
  it('auto-computes sickMonthTier from YTD sick leave days', async () => {
    const { service, repo } = buildService({
      getYtdSickLeaveDays: vi.fn().mockResolvedValue(28),
    });

    const created = await service.createLeaveRequest({
      tenantId: 't1',
      employeeId: 'e1',
      leaveType: 'SL',
      startDate: new Date('2026-12-01T00:00:00.000Z'),
      endDate: new Date('2026-12-05T00:00:00.000Z'),
      totalDays: '5',
      sickMonthTier: 1, // caller tries to spoof Tier 1
    });

    expect(repo.getYtdSickLeaveDays).toHaveBeenCalledWith('t1', 'e1', 2026);
    expect(created.sickMonthTier).toBe(2); // 28 + 5 = 33 -> Tier 2 (60%)
  });

  it('rejects updates to locked SavedDailySchedule with 409 ConflictException', async () => {
    const { service } = buildService({
      upsertSavedDailySchedule: vi
        .fn()
        .mockRejectedValue(new Error('SCHEDULE_LOCKED:sched-1:e1')),
    });

    await expect(
      service.upsertDailySchedule({
        tenantId: 't1',
        employeeId: 'e1',
        workDate: new Date('2026-12-24T00:00:00.000Z'),
        attendanceMode: 'FIXED_SHIFT',
        resolvedShiftSnap: {},
        isNight2205: false,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('creates holiday with 7-case Sunday clash resolution', async () => {
    const { service } = buildService();
    // 2026-03-08 is a Sunday
    const result = await service.createHoliday({
      tenantId: 't1',
      officialKhDate: new Date('2026-03-08T00:00:00.000Z'),
      holidayNameKh: 'ទិវានារីអន្តរជាតិ',
      holidayNameEn: 'International Womens Day',
    });

    expect(result.clashResolution.clashCase).toBe('SUNDAY_FULL_REST');
    expect(result.clashResolution.compensationAction).toBe(
      'ROLL_TO_NEXT_WORKDAY',
    );
    expect(result.observedDate.toISOString().slice(0, 10)).toBe('2026-03-09');
  });
});
