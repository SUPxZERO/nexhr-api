import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AttendancePunchRecord,
  IAttendanceRepository,
} from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from './attendance-leave.service';
import { AttendanceModeRegistry } from './attendance-mode.registry';
import { AntiSpoofingGeofenceService } from './sub-modules/anti-spoofing-geofence.service';
import { CrossMidnightSplitOtService } from './sub-modules/cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from './sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from './sub-modules/multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from './sub-modules/policy-inheritance-schedule.service';
import { StatutoryLeaveGistService } from './sub-modules/statutory-leave-gist.service';

function buildService(repoOverrides: Partial<IAttendanceRepository> = {}) {
  const consumedNonces = new Set<string>();
  const punchesByKey = new Map<string, AttendancePunchRecord>();

  const repo = {
    findPunchByIdempotencyKey: vi.fn(
      async (_tenantId: string, key: string) => punchesByKey.get(key) ?? null,
    ),
    consumeQrStepNonce: vi.fn(
      async (
        tenantId: string,
        branchId: string,
        employeeId: string,
        stepCounter: number,
      ) => {
        const k = `${tenantId}:${branchId}:${employeeId}:${stepCounter}`;
        if (consumedNonces.has(k)) return false;
        consumedNonces.add(k);
        return true;
      },
    ),
    appendPunchWithIdempotency: vi.fn(async (input) => {
      const existing = punchesByKey.get(input.idempotencyKey);
      if (existing) {
        return { deduplicated: true, punch: existing };
      }
      const punch: AttendancePunchRecord = {
        punchId: `punch-${punchesByKey.size + 1}`,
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
      };
      punchesByKey.set(input.idempotencyKey, punch);
      return { deduplicated: false, punch };
    }),
    findLatestPunch: vi.fn().mockResolvedValue(null),
    findPunchesForDay: vi.fn().mockResolvedValue([]),
    checkBranchGeofencePostgis: vi.fn().mockResolvedValue(null),
    upsertDailyAttendanceSummary: vi.fn().mockResolvedValue({}),
    createAttendanceException: vi.fn().mockResolvedValue({}),
    resolveAttendanceExceptionAtomic: vi.fn(),
    upsertSavedDailySchedule: vi.fn(),
    findOverlappingLeaveGiST: vi.fn().mockResolvedValue([]),
    findHolidayCalendar: vi.fn().mockResolvedValue([]),
    listLeaveTypes: vi.fn().mockResolvedValue([]),
    listLeaveBalances: vi.fn().mockResolvedValue([]),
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

describe('H5 & S5-03: Cross-Midnight Split-OT & 48h Event-Loop DoS Cap', () => {
  it('classifies 22:00-06:00 (480m) + 06:00-07:00 OT (60m) as 150% Day OT, NOT 200% Night OT', () => {
    const splitOt = new CrossMidnightSplitOtService();
    const result = splitOt.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T15:00:00.000Z'),
      shiftEndAt: new Date('2026-12-24T00:00:00.000Z'),
      scheduledMinutes: 480,
      timezoneOffsetMinutes: 420,
    });

    expect(result.totalMinutes).toBe(540);
    expect(result.nightMinutes2205).toBe(420);
    expect(result.overtimeMinutes).toBe(60);
    expect(result.dayOvertimeMinutes).toBe(60);
    expect(result.nightOvertimeMinutes).toBe(0);
    expect(result.applicableOtMultiplier).toBe(1.5);
  });

  it('classifies OT inside 22:00-05:00 as 200% Night OT', () => {
    const splitOt = new CrossMidnightSplitOtService();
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

  it('rejects shifts exceeding 48h (2880m) or negative spans immediately without event-loop DoS', () => {
    const splitOt = new CrossMidnightSplitOtService();

    // 48h exact succeeds
    const maxAllowed = splitOt.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T00:00:00.000Z'),
      shiftEndAt: new Date('2026-12-25T00:00:00.000Z'),
      scheduledMinutes: 480,
    });
    expect(maxAllowed.totalMinutes).toBe(2880);

    // 2881m throws BadRequestException
    expect(() =>
      splitOt.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T00:00:00.000Z'),
        shiftEndAt: new Date('2026-12-25T00:01:00.000Z'),
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);

    // Multi-century shiftEndAt throws BadRequestException instantaneously
    expect(() =>
      splitOt.calculateSplitAndNightOt({
        shiftStartAt: new Date('2026-12-23T00:00:00.000Z'),
        shiftEndAt: new Date('2526-12-23T00:00:00.000Z'),
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);
  });
});

describe('SEC-14 & S5-02: QR_TOTP_SECRET fail-fast & 15s server-time anti-replay', () => {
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

  it('validates QR token strictly against serverReceivedAt (never client punchedAt) and rejects replays with 409', async () => {
    const { service, repo, antiSpoofing } = buildService();
    const historicalTime = new Date('2026-12-24T01:00:00.000Z');
    const capturedHistoricalQr = antiSpoofing.generateQrToken(
      't1',
      'b1',
      historicalTime,
    );
    const liveServerNow = new Date('2026-12-24T03:00:00.000Z'); // 2h later

    // Attacker replays captured historical QR + matching historical punchedAt -> MUST fail 403!
    await expect(
      service.ingestPunch({
        tenantId: 't1',
        employeeId: 'e1',
        branchId: 'b1',
        punchedAt: historicalTime,
        serverReceivedAt: liveServerNow,
        source: 'QR',
        qrToken: capturedHistoricalQr.token,
        idempotencyKey: 'replay-historical',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Valid live QR token at serverReceivedAt succeeds once
    const liveQr = antiSpoofing.generateQrToken('t1', 'b1', liveServerNow);
    const first = await service.ingestPunch({
      tenantId: 't1',
      employeeId: 'e1',
      branchId: 'b1',
      punchedAt: liveServerNow,
      serverReceivedAt: liveServerNow,
      source: 'QR',
      qrToken: liveQr.token,
      idempotencyKey: 'live-qr-1',
    });
    expect(first.deduplicated).toBe(false);
    expect(repo.consumeQrStepNonce).toHaveBeenCalledTimes(1);

    // Legitimate idempotent retry with SAME idempotencyKey returns deduplicated: true
    const retry = await service.ingestPunch({
      tenantId: 't1',
      employeeId: 'e1',
      branchId: 'b1',
      punchedAt: liveServerNow,
      serverReceivedAt: liveServerNow,
      source: 'QR',
      qrToken: liveQr.token,
      idempotencyKey: 'live-qr-1',
    });
    expect(retry.deduplicated).toBe(true);

    // Second punch attempt with DIFFERENT idempotencyKey in same 15s window -> 409 ConflictException!
    await expect(
      service.ingestPunch({
        tenantId: 't1',
        employeeId: 'e1',
        branchId: 'b1',
        punchedAt: new Date(liveServerNow.getTime() + 3000),
        serverReceivedAt: new Date(liveServerNow.getTime() + 3000),
        source: 'QR',
        qrToken: liveQr.token,
        idempotencyKey: 'live-qr-replay-2',
      }),
    ).rejects.toThrow(ConflictException);
  });
});

describe('S5-01 & S5-14: PostGIS Missing-GPS Anti-Spoofing, High-Risk Quarantine & Exception Resolution', () => {
  it('quarantines PWA punches without GPS (geofenceValid=false, riskScore>=45, MISSING_GPS exception, 0.00 presence)', async () => {
    const { service, repo } = buildService();
    const now = new Date('2026-12-24T01:00:00.000Z');

    const res = await service.ingestPunch({
      tenantId: 't1',
      employeeId: 'e1',
      branchId: 'b1',
      punchedAt: now,
      serverReceivedAt: now,
      source: 'PWA',
      idempotencyKey: 'pwa-no-gps-1',
    });

    expect(res.punch.geofenceValid).toBe(false);
    expect(res.punch.riskScore).toBeGreaterThanOrEqual(45);
    expect(res.punch.fsmState).toBeNull(); // Quarantined from advancing FSM

    expect(repo.upsertDailyAttendanceSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'QUARANTINED',
        presentDayFraction: '0.00',
        scanCount: 0,
      }),
    );
    expect(repo.createAttendanceException).toHaveBeenCalledWith(
      expect.objectContaining({
        exceptionType: 'MISSING_GPS',
        detailsJson: expect.objectContaining({
          punchId: res.punch.punchId,
          quarantined: true,
        }),
      }),
    );
  });

  it('quarantines OUTSIDE_GEOFENCE and MOCK_LOCATION_FLAG punches and resolves exception cleanly', async () => {
    const { service, repo } = buildService({
      checkBranchGeofencePostgis: vi.fn().mockResolvedValue({
        branchId: 'b1',
        withinGeofence: false,
        geofenceConfigured: true,
        distanceMeters: 920,
        radiusMeters: 150,
      }),
      resolveAttendanceExceptionAtomic: vi.fn().mockResolvedValue({
        exception: {
          exceptionId: 'ex-geo-1',
          tenantId: 't1',
          employeeId: 'e1',
          employeeCode: 'JL-001',
          fullNameEn: 'Sokha Chan',
          fullNameKh: 'ចាន់ សុខា',
          rawLogId: null,
          workDate: new Date('2026-12-24T00:00:00.000Z'),
          exceptionType: 'OUTSIDE_GEOFENCE',
          detailsJson: { quarantined: true },
          status: 'APPROVED',
          createdAt: new Date('2026-12-24T01:00:00.000Z'),
        },
        summary: {
          summaryId: 'sum-1',
          tenantId: 't1',
          employeeId: 'e1',
          employeeCode: 'JL-001',
          fullNameEn: 'Sokha Chan',
          fullNameKh: 'ចាន់ សុខា',
          workDate: new Date('2026-12-24T00:00:00.000Z'),
          version: 1,
          status: 'DRAFT',
          attendanceMode: 'FIXED_SHIFT',
          scanCount: 1,
          presentDayFraction: '0.50',
          halfDayFlag: true,
          absentDayFraction: '0.00',
          leaveDayFraction: '0.00',
          workedMinutes: 0,
          dayNormalMinutes: 0,
          night2205NormalMinutes: 0,
          dayOtMinutes: 0,
          nightOt2205Minutes: 0,
          lateMinutes: 0,
          earlyLeaveMinutes: 0,
        },
        auditAction: 'ATTENDANCE_EXCEPTION_APPROVED',
      }),
    });

    const now = new Date('2026-12-24T01:00:00.000Z');
    const outsideRes = await service.ingestPunch({
      tenantId: 't1',
      employeeId: 'e1',
      branchId: 'b1',
      punchedAt: now,
      serverReceivedAt: now,
      source: 'PWA',
      latitude: 11.65,
      longitude: 104.99,
      mockLocationDetected: true,
      idempotencyKey: 'pwa-outside-mock',
    });

    expect(outsideRes.punch.geofenceValid).toBe(false);
    expect(outsideRes.punch.riskScore).toBeGreaterThanOrEqual(95);
    expect(repo.upsertDailyAttendanceSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        presentDayFraction: '0.00',
        status: 'QUARANTINED',
      }),
    );

    const resolved = await service.resolveAttendanceException({
      tenantId: 't1',
      exceptionId: 'ex-geo-1',
      actorUserId: 'mgr-1',
      action: 'APPROVE',
      resolutionNote: 'Client site installation verified',
    });

    expect(resolved.exception.status).toBe('APPROVED');
    expect(resolved.summary?.presentDayFraction).toBe('0.50');
    expect(resolved.auditAction).toBe('ATTENDANCE_EXCEPTION_APPROVED');
  });

  it('accepts valid QR punch, flags UNCONFIGURED_GEOFENCE (riskScore < 40), upserts summary & exception', async () => {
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
    expect(res.punch.riskScore).toBe(25);
    expect(repo.upsertDailyAttendanceSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        presentDayFraction: '0.50',
        status: 'DRAFT',
      }),
    );
    expect(repo.createAttendanceException).toHaveBeenCalledWith(
      expect.objectContaining({ exceptionType: 'UNCONFIGURED_GEOFENCE' }),
    );
  });
});

describe('S5-13: Offline 72h Sync Chronological Direction & No False Clock-Skew Penalty', () => {
  it('processes out-of-order offline IN/OUT punches chronologically without false >5m clock-skew exceptions and rejects >5m future timestamps', async () => {
    const storedPunches: AttendancePunchRecord[] = [];
    const { service, repo } = buildService({
      checkBranchGeofencePostgis: vi.fn().mockResolvedValue({
        branchId: 'b1',
        withinGeofence: true,
        geofenceConfigured: true,
        distanceMeters: 12,
        radiusMeters: 150,
      }),
      findLatestPunch: vi.fn(
        async (_t: string, _e: string, beforeOrAt?: Date) => {
          const candidates = storedPunches
            .filter(
              (p) =>
                p.fsmState !== null &&
                (!beforeOrAt || p.punchedAt.getTime() <= beforeOrAt.getTime()),
            )
            .sort((a, b) => b.punchedAt.getTime() - a.punchedAt.getTime());
          return candidates[0] ?? null;
        },
      ),
      findPunchesForDay: vi.fn(async () => [...storedPunches]),
      appendPunchWithIdempotency: vi.fn(async (input) => {
        const punch: AttendancePunchRecord = {
          punchId: `p-${storedPunches.length + 1}`,
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          branchId: input.branchId,
          punchedAt: input.punchedAt,
          source: input.source,
          fsmState: input.fsmState ?? null,
          geofenceValid: input.geofenceValid ?? true,
          debounced: input.debounced ?? false,
          overtimeMinutes: 0,
          nightMinutes2205: 0,
          riskScore: input.riskScore ?? 0,
          clientRequestId: input.clientRequestId ?? null,
          idempotencyKey: input.idempotencyKey,
        };
        storedPunches.push(punch);
        return { deduplicated: false, punch };
      }),
    });

    const serverNow = new Date('2026-12-24T12:00:00.000Z');
    // Sent out-of-order: OUT (10:00) before IN (01:00), plus a >5m future punch (12:10)
    const batch = await service.syncOfflinePunches(
      't1',
      [
        {
          employeeId: 'e1',
          branchId: 'b1',
          punchedAt: new Date('2026-12-24T10:00:00.000Z'), // 2h ago, explicit OUT
          source: 'PWA',
          direction: 'OUT',
          latitude: 11.5564,
          longitude: 104.9282,
          clientRequestId: 'sync-out',
        },
        {
          employeeId: 'e1',
          branchId: 'b1',
          punchedAt: new Date('2026-12-24T01:00:00.000Z'), // 11h ago, explicit IN
          source: 'PWA',
          direction: 'IN',
          latitude: 11.5564,
          longitude: 104.9282,
          clientRequestId: 'sync-in',
        },
        {
          employeeId: 'e1',
          branchId: 'b1',
          punchedAt: new Date('2026-12-24T12:10:00.000Z'), // 10m in the future -> reject!
          source: 'PWA',
          direction: 'IN',
          latitude: 11.5564,
          longitude: 104.9282,
          clientRequestId: 'sync-future',
        },
      ],
      serverNow,
    );

    expect(batch.acceptedCount).toBe(2);
    expect(batch.rejectedCount).toBe(1);
    // Original result indices preserved while chronological states honored!
    expect(batch.results[0].clientRequestId).toBe('sync-out');
    expect(batch.results[0].punch?.fsmState).toBe('CHECKED_OUT');
    expect(batch.results[1].clientRequestId).toBe('sync-in');
    expect(batch.results[1].punch?.fsmState).toBe('CHECKED_IN');
    expect(batch.results[2].accepted).toBe(false);

    // Zero false EXCESSIVE_CLOCK_SKEW exceptions created for valid <=72h offline punches!
    expect(repo.createAttendanceException).not.toHaveBeenCalled();
  });
});

describe('H3/M1/H6/S5-18/LVH-03: Holiday-Aware Leave Deduction, Balance Check & Sick Tier', () => {
  it('excludes observed HolidayCalendar public holidays from deductible totalDays and rejects all-holiday leave ranges', async () => {
    const { service } = buildService({
      findHolidayCalendar: vi.fn().mockResolvedValue([
        {
          holidayId: 'h1',
          tenantId: 't1',
          officialKhDate: new Date('2026-04-14T00:00:00.000Z'),
          observedDate: new Date('2026-04-14T00:00:00.000Z'),
          holidayNameKh: 'ចូលឆ្នាំថ្ងៃទី១',
          holidayNameEn: 'KNY Day 1',
          calendarMode: 'FOLLOW',
          clashRules: {},
          year: 2026,
        },
        {
          holidayId: 'h2',
          tenantId: 't1',
          officialKhDate: new Date('2026-04-15T00:00:00.000Z'),
          observedDate: new Date('2026-04-15T00:00:00.000Z'),
          holidayNameKh: 'ចូលឆ្នាំថ្ងៃទី២',
          holidayNameEn: 'KNY Day 2',
          calendarMode: 'FOLLOW',
          clashRules: {},
          year: 2026,
        },
      ]),
      listLeaveTypes: vi.fn().mockResolvedValue([
        {
          leaveTypeId: 'lt-al',
          tenantId: 't1',
          code: 'AL',
          nameEn: 'Annual Leave',
          nameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
          isPaid: true,
          annualQuotaDays: '18',
          requiresDoc: false,
          isStatutory: true,
        },
      ]),
      listLeaveBalances: vi.fn().mockResolvedValue([
        {
          balanceId: 'bal-1',
          tenantId: 't1',
          employeeId: 'e1',
          employeeCode: 'JL-001',
          employeeNameEn: 'Sokha',
          employeeNameKh: 'សុខា',
          leaveTypeId: 'lt-al',
          leaveTypeCode: 'AL',
          leaveTypeNameEn: 'Annual Leave',
          leaveTypeNameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
          year: 2026,
          openingDays: '18',
          accruedDays: '0',
          usedDays: '16',
          carriedDays: '0',
          remainingDays: '2.00',
        },
      ]),
    });

    // Apr 13..16 (4 calendar days) includes 2 observed holidays (Apr 14 & 15) -> 2 deductible days (fits 2.00 remaining balance!)
    const created = await service.createLeaveRequest({
      tenantId: 't1',
      employeeId: 'e1',
      leaveType: 'AL', // leaveTypeId omitted -> auto-resolved to 'lt-al'
      startDate: new Date('2026-04-13T00:00:00.000Z'),
      endDate: new Date('2026-04-16T00:00:00.000Z'),
      totalDays: '4',
    });

    expect(created.leaveTypeId).toBe('lt-al');
    expect(created.totalDays).toBe('2');

    // Requesting Apr 13..17 (3 non-holiday days > 2.00 remaining balance) -> rejected on submission!
    await expect(
      service.createLeaveRequest({
        tenantId: 't1',
        employeeId: 'e1',
        leaveType: 'AL',
        startDate: new Date('2026-04-13T00:00:00.000Z'),
        endDate: new Date('2026-04-17T00:00:00.000Z'),
        totalDays: '5',
      }),
    ).rejects.toThrow(BadRequestException);

    // Requesting ONLY Apr 14..15 (100% observed holidays -> 0 deductible days) -> rejected!
    await expect(
      service.createLeaveRequest({
        tenantId: 't1',
        employeeId: 'e1',
        leaveType: 'AL',
        startDate: new Date('2026-04-14T00:00:00.000Z'),
        endDate: new Date('2026-04-15T00:00:00.000Z'),
        totalDays: '2',
      }),
    ).rejects.toThrow(BadRequestException);
  });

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
      sickMonthTier: 1,
    });

    expect(repo.getYtdSickLeaveDays).toHaveBeenCalledWith('t1', 'e1', 2026);
    expect(created.sickMonthTier).toBe(2);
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

describe('KnowledgeRuleSnapshot statutory override gating (Art. 144 & leave defaults)', () => {
  it('preserves 22:00-05:00 when ATTENDANCE_LEAVE snapshot lacks isStatutoryOverride', async () => {
    const { service } = buildService({
      resolvePolicyHierarchy: vi.fn().mockResolvedValue([
        {
          overrideId: 'ov-1',
          tenantId: 't1',
          layerScope: 'COMPANY',
          branchId: null,
          departmentId: null,
          employeeId: null,
          overrideRulesJson: {
            graceMinutes: 10,
            nightWindowStart: '21:00',
            nightWindowEnd: '06:00',
          },
          effectivePolicy: null,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          status: 'PUBLISHED',
        },
      ]),
      findActiveKnowledgeRuleSnapshot: vi.fn().mockResolvedValue({
        snapshotId: 'snap-att-1',
        tenantId: 't1',
        moduleKey: 'ATTENDANCE_LEAVE',
        versionTag: 'v1',
        rulePayload: {
          debounceSeconds: 90,
          nightWindowStart: '22:00',
          nightWindowEnd: '06:00',
        },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: false,
        status: 'PUBLISHED',
      }),
    });

    const policy = await service.resolveEffectivePolicy({
      tenantId: 't1',
      asOfDate: new Date('2026-12-24T00:00:00.000Z'),
    });

    expect(policy.nightWindowStart).toBe('22:00');
    expect(policy.nightWindowEnd).toBe('05:00');
    expect(policy.graceMinutes).toBe(10);
    expect(policy.debounceSeconds).toBe(90);
    expect(policy.statutoryOverrideApplied).toBe(false);
    expect(policy.appliedSnapshotId).toBe('snap-att-1');
  });

  it('applies ATTENDANCE_LEAVE night window override only when isStatutoryOverride is true', async () => {
    const { service } = buildService({
      resolvePolicyHierarchy: vi.fn().mockResolvedValue([]),
      findActiveKnowledgeRuleSnapshot: vi.fn().mockResolvedValue({
        snapshotId: 'snap-att-ovr',
        tenantId: 't1',
        moduleKey: 'ATTENDANCE_LEAVE',
        versionTag: 'v2-override',
        rulePayload: {
          nightWindowStart: '21:30',
          nightWindowEnd: '05:30',
        },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      }),
    });

    const policy = await service.resolveEffectivePolicy({
      tenantId: 't1',
      asOfDate: new Date('2026-12-24T00:00:00.000Z'),
    });

    expect(policy.nightWindowStart).toBe('21:30');
    expect(policy.nightWindowEnd).toBe('05:30');
    expect(policy.statutoryOverrideApplied).toBe(true);
    expect(policy.appliedSnapshotId).toBe('snap-att-ovr');
  });

  it('gates LEAVE_POLICY statutory overrides behind isStatutoryOverride flag', async () => {
    const { service: defaultSvc } = buildService({
      findActiveKnowledgeRuleSnapshot: vi.fn().mockResolvedValue({
        snapshotId: 'snap-lv-1',
        tenantId: 't1',
        moduleKey: 'LEAVE_POLICY',
        versionTag: 'v1',
        rulePayload: { annualLeaveDaysPerYear: 25, maternityDays: 120 },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: false,
        status: 'PUBLISHED',
      }),
    });
    const fallbackPolicy = await defaultSvc.resolveEffectiveLeavePolicy('t1');
    expect(fallbackPolicy.annualLeaveDaysPerYear).toBe(18);
    expect(fallbackPolicy.maternityDays).toBe(90);
    expect(fallbackPolicy.statutoryOverrideApplied).toBe(false);

    const { service: ovrSvc } = buildService({
      findActiveKnowledgeRuleSnapshot: vi.fn().mockResolvedValue({
        snapshotId: 'snap-lv-ovr',
        tenantId: 't1',
        moduleKey: 'LEAVE_POLICY',
        versionTag: 'v2-ovr',
        rulePayload: { annualLeaveDaysPerYear: 22, maternityDays: 120 },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      }),
    });
    const ovrPolicy = await ovrSvc.resolveEffectiveLeavePolicy('t1');
    expect(ovrPolicy.annualLeaveDaysPerYear).toBe(22);
    expect(ovrPolicy.maternityDays).toBe(120);
    expect(ovrPolicy.statutoryOverrideApplied).toBe(true);
  });

  it('enforces Cambodia Labor Law hard floors even when isStatutoryOverride is true unless dual waiver metadata is supplied', async () => {
    const belowFloorPayloads: Array<{ label: string; rulePayload: Record<string, unknown> }> = [
      { label: 'annualLeave < 18', rulePayload: { annualLeaveDaysPerYear: 15 } },
      { label: 'maternity < 90', rulePayload: { maternityDays: 60 } },
      { label: 'nightWindowStart != 22:00', rulePayload: { nightWindowStart: '23:00' } },
      { label: 'nightWindowEnd != 05:00', rulePayload: { nightWindowEnd: '04:00' } },
      { label: 'dayOt < 1.5', rulePayload: { dayOtMultiplier: 1.25 } },
      { label: 'nightOt < 2.0', rulePayload: { nightOtMultiplier: 1.5 } },
      { label: 'holidayOt < 2.0', rulePayload: { publicHolidayOtMultiplier: 1.75 } },
      { label: 'restDayOt < 2.0', rulePayload: { restDayOtMultiplier: 1.5 } },
      {
        label: 'sickLeave Month 1 < 100%',
        rulePayload: { sickLeaveSlidingScalePct: { MONTH_1: 80, MONTH_2_TO_3: 60, MONTH_4_PLUS: 0 } },
      },
      {
        label: 'sickLeave Month 2-3 < 60%',
        rulePayload: { sickLeaveSlidingScalePct: { MONTH_1: 100, MONTH_2_TO_3: 50, MONTH_4_PLUS: 0 } },
      },
    ];

    for (const testCase of belowFloorPayloads) {
      const { service } = buildService({
        findActiveKnowledgeRuleSnapshot: vi.fn().mockResolvedValue({
          snapshotId: `snap-floor-${testCase.label}`,
          tenantId: 't1',
          moduleKey: 'LEAVE_POLICY',
          versionTag: 'v-below',
          rulePayload: testCase.rulePayload,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          isStatutoryOverride: true,
          status: 'PUBLISHED',
        }),
      });

      await expect(
        service.resolveEffectiveLeavePolicy('t1'),
      ).rejects.toThrow(/STATUTORY_FLOOR_VIOLATION/);
    }

    // Partial waiver (missing statutoryWaiverApprovedBy) MUST still fail closed with BadRequestException
    const { service: partialWaiverSvc } = buildService({
      findActiveKnowledgeRuleSnapshot: vi.fn().mockResolvedValue({
        snapshotId: 'snap-partial-waiver',
        tenantId: 't1',
        moduleKey: 'LEAVE_POLICY',
        versionTag: 'v-partial',
        rulePayload: {
          annualLeaveDaysPerYear: 12,
          statutoryWaiverReason: 'MLVT Prakas special exemption',
          statutoryWaiverApprovedBy: '   ',
        },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      }),
    });
    await expect(
      partialWaiverSvc.resolveEffectiveLeavePolicy('t1'),
    ).rejects.toThrow(BadRequestException);

    // Explicit dual audit waiver (non-empty statutoryWaiverReason AND statutoryWaiverApprovedBy) permits override
    const { service: dualWaiverSvc } = buildService({
      findActiveKnowledgeRuleSnapshot: vi.fn().mockResolvedValue({
        snapshotId: 'snap-waived',
        tenantId: 't1',
        moduleKey: 'LEAVE_POLICY',
        versionTag: 'v-waived',
        rulePayload: {
          annualLeaveDaysPerYear: 15,
          maternityDays: 80,
          statutoryWaiverReason: 'MLVT Decree #2026-09 pilot waiver',
          statutoryWaiverApprovedBy: '55555555-5555-4555-8555-555555555501',
        },
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        isStatutoryOverride: true,
        status: 'PUBLISHED',
      }),
    });
    const waived = await dualWaiverSvc.resolveEffectiveLeavePolicy('t1');
    expect(waived.annualLeaveDaysPerYear).toBe(15);
    expect(waived.maternityDays).toBe(80);
    expect(waived.statutoryWaiverApplied).toBe(true);
    expect(waived.statutoryWaiverReason).toBe('MLVT Decree #2026-09 pilot waiver');
    expect(waived.statutoryWaiverApprovedBy).toBe(
      '55555555-5555-4555-8555-555555555501',
    );
  });
});

describe('Wave 4 Leave & Holiday Hardening (Art. 166, GiST 23P01, CSV export/import, bulk-decide)', () => {
  it('enforces Art. 166 annual leave seniority accrual (18 + 1 per 3 years) and rejects negative/overflow tenure', () => {
    const { service } = buildService();
    expect(service.estimateAnnualLeaveEntitlement(0).annualEntitlementDays).toBe(18);
    expect(service.estimateAnnualLeaveEntitlement(2.9).annualEntitlementDays).toBe(18);
    expect(service.estimateAnnualLeaveEntitlement(3).annualEntitlementDays).toBe(19);
    expect(service.estimateAnnualLeaveEntitlement(6).annualEntitlementDays).toBe(20);
    expect(service.estimateAnnualLeaveEntitlement(9).annualEntitlementDays).toBe(21);
    expect(() => service.estimateAnnualLeaveEntitlement(-1)).toThrow(
      BadRequestException,
    );
    expect(() => service.estimateAnnualLeaveEntitlement(101)).toThrow(
      BadRequestException,
    );
  });

  it('rejects 7-day all-rest-day holiday clash configuration and maps PostgreSQL 23P01 GiST errors to 409 Conflict', async () => {
    const { service } = buildService({
      createLeaveRequest: vi.fn().mockRejectedValue({
        code: '23P01',
        message: 'conflicting key value violates exclusion constraint "excl_leave_no_overlap"',
      }),
    });

    await expect(
      service.createHoliday({
        tenantId: 't1',
        officialKhDate: new Date('2026-04-14T00:00:00.000Z'),
        holidayNameKh: 'តេស្ត',
        holidayNameEn: 'Test',
        weekendRestDayIndexes: [0, 1, 2, 3, 4, 5, 6],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createLeaveRequest({
        tenantId: 't1',
        employeeId: 'e1',
        leaveType: 'AL',
        startDate: new Date('2026-05-01T00:00:00.000Z'),
        endDate: new Date('2026-05-02T00:00:00.000Z'),
        totalDays: '2',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('rejects unknown leaveTypeId when tenant catalog is populated', async () => {
    const { service } = buildService({
      listLeaveTypes: vi.fn().mockResolvedValue([
        {
          leaveTypeId: '55555555-5555-4555-8555-555555555551',
          tenantId: 't1',
          code: 'AL',
          nameEn: 'Annual Leave',
          nameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
          isPaid: true,
          annualQuotaDays: '18',
          requiresDoc: false,
          isStatutory: true,
        },
      ]),
    });

    await expect(
      service.createLeaveRequest({
        tenantId: 't1',
        employeeId: 'e1',
        leaveTypeId: '55555555-5555-4555-8555-999999999999',
        leaveType: 'AL',
        startDate: new Date('2026-05-01T00:00:00.000Z'),
        endDate: new Date('2026-05-01T00:00:00.000Z'),
        totalDays: '1',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('supports dry-run preview, strict calendar date rejection (2026-02-31), duplicate-date detection, and atomic idempotent holiday CSV import', async () => {
    const importHolidaysAtomic = vi.fn().mockResolvedValue({
      createdCount: 1,
      updatedCount: 1,
      auditId: 'worm-hol-1',
    });
    const { service } = buildService({
      findHolidayCalendar: vi.fn().mockResolvedValue([
        {
          holidayId: 'h-existing',
          tenantId: 't1',
          officialKhDate: new Date('2026-04-14T00:00:00.000Z'),
          observedDate: new Date('2026-04-14T00:00:00.000Z'),
          holidayNameKh: 'ចូលឆ្នាំ',
          holidayNameEn: 'KNY Day 1',
          calendarMode: 'FOLLOW',
          clashRules: {},
          year: 2026,
        },
      ]),
      importHolidaysAtomic,
    });

    // Invalid calendar date 2026-02-31 + duplicate date flagged in dryRun, and commit fails closed with 400
    const badCsv = [
      'officialKhDate,holidayNameKh,holidayNameEn,calendarMode',
      '2026-02-31,ខុស,Invalid Feb Date,FOLLOW',
      '2026-04-14,ចូលឆ្នាំ,KNY Day 1,FOLLOW',
      '2026-04-14,ស្ទួន,Duplicate KNY,FOLLOW',
    ].join('\n');

    const badDryRun = await service.importHolidaysCsv('t1', 'admin-1', {
      csvText: badCsv,
      dryRun: true,
    });
    expect(badDryRun.valid).toBe(false);
    expect(badDryRun.invalidRows).toBe(2);
    expect(badDryRun.validRows).toBe(1);
    expect(importHolidaysAtomic).not.toHaveBeenCalled();

    await expect(
      service.importHolidaysCsv('t1', 'admin-1', {
        csvText: badCsv,
        dryRun: false,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(importHolidaysAtomic).not.toHaveBeenCalled();

    // Valid CSV (1 update + 1 Sunday rollover create) commits atomically
    const goodCsv = [
      'officialKhDate,holidayNameKh,holidayNameEn,calendarMode',
      '2026-04-14,ពិធីបុណ្យចូលឆ្នាំ,Khmer New Year Day 1,FOLLOW',
      '2026-03-08,ទិវានារីអន្តរជាតិ,International Womens Day,FOLLOW',
    ].join('\n');

    const preview = await service.importHolidaysCsv('t1', 'admin-1', {
      csvText: goodCsv,
      dryRun: true,
    });
    expect(preview.valid).toBe(true);
    expect(preview.rows[0].action).toBe('UPDATE');
    expect(preview.rows[1].action).toBe('CREATE');
    expect(preview.rows[1].observedDate).toBe('2026-03-09');
    expect(preview.rows[1].clashCase).toBe('SUNDAY_FULL_REST');

    const committed = await service.importHolidaysCsv('t1', 'admin-1', {
      csvText: goodCsv,
      dryRun: false,
    });
    expect(committed.dryRun).toBe(false);
    expect(committed.createdCount).toBe(1);
    expect(committed.updatedCount).toBe(1);
    expect(committed.auditId).toBe('worm-hol-1');
    expect(importHolidaysAtomic).toHaveBeenCalledTimes(1);
  });

  it('paginates exportLeaveRequestsCsv across cursors and neutralizes CWE-1236 cells', async () => {
    const listLeaveRequests = vi
      .fn()
      .mockResolvedValueOnce({
        items: [
          {
            leaveId: 'lv-1',
            tenantId: 't1',
            employeeId: 'e1',
            leaveTypeId: 'lt-1',
            leaveType: 'AL',
            startDate: new Date('2026-05-01T00:00:00.000Z'),
            endDate: new Date('2026-05-01T00:00:00.000Z'),
            totalDays: '1.00',
            sickMonthTier: null,
            status: 'PENDING',
            reason: '+CMD|"/C calc"',
            createdAt: new Date('2026-04-20T00:00:00.000Z'),
          },
        ],
        pageInfo: { nextCursor: 'cur-2', hasNextPage: true, limit: 200 },
      })
      .mockResolvedValueOnce({
        items: [
          {
            leaveId: 'lv-2',
            tenantId: 't1',
            employeeId: 'e2',
            leaveTypeId: 'lt-1',
            leaveType: 'SL',
            startDate: new Date('2026-05-03T00:00:00.000Z'),
            endDate: new Date('2026-05-03T00:00:00.000Z'),
            totalDays: '1.00',
            sickMonthTier: 1,
            status: 'APPROVED',
            reason: '@SUM(A1:A2)',
            createdAt: new Date('2026-04-21T00:00:00.000Z'),
          },
        ],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
      });

    const { service } = buildService({ listLeaveRequests });
    const csv = await service.exportLeaveRequestsCsv({ tenantId: 't1' });
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(listLeaveRequests).toHaveBeenCalledTimes(2);
    expect(csv).toContain("'+CMD|");
    expect(csv).toContain("'@SUM(A1:A2)");
  });
});
