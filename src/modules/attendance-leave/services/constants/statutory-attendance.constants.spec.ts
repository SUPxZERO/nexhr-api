import { describe, expect, it, vi } from 'vitest';
import {
  ATTENDANCE_INGEST_DEFAULTS,
  ATTENDANCE_MODES,
  STATUTORY_LEAVE_DEFAULTS,
  STATUTORY_NIGHT_WORK_WINDOW,
} from './statutory-attendance.constants';
import { AttendanceModeRegistry } from '../attendance-mode.registry';
import { AntiSpoofingGeofenceService } from '../sub-modules/anti-spoofing-geofence.service';
import { CrossMidnightSplitOtService } from '../sub-modules/cross-midnight-split-ot.service';
import { StatutoryLeaveGistService } from '../sub-modules/statutory-leave-gist.service';
import { MultiPunchFsmIngestService } from '../sub-modules/multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from '../sub-modules/policy-inheritance-schedule.service';
import { HolidayCalendarClashService } from '../sub-modules/holiday-calendar-clash.service';
import { AttendanceLeaveService } from '../attendance-leave.service';
import type { IAttendanceRepository } from '../../data-access/interfaces/attendance.repository.interface';

describe('Cambodian Labor Law Art. 144 statutory night-work window', () => {
  it('enforces the 22:00-05:00 statutory window', () => {
    expect(STATUTORY_NIGHT_WORK_WINDOW.START_HOUR).toBe(22);
    expect(STATUTORY_NIGHT_WORK_WINDOW.START_MINUTE).toBe(0);
    expect(STATUTORY_NIGHT_WORK_WINDOW.START_TIME).toBe('22:00');
    expect(STATUTORY_NIGHT_WORK_WINDOW.END_HOUR).toBe(5);
    expect(STATUTORY_NIGHT_WORK_WINDOW.END_MINUTE).toBe(0);
    expect(STATUTORY_NIGHT_WORK_WINDOW.END_TIME).toBe('05:00');
    expect(STATUTORY_NIGHT_WORK_WINDOW.WINDOW_DURATION_MINUTES).toBe(420);
  });

  it('classifies minute boundaries accurately for [22:00, 05:00)', () => {
    const splitOt = new CrossMidnightSplitOtService();
    expect(splitOt.isWithinStatutoryNightWindow(21 * 60 + 59)).toBe(false);
    expect(splitOt.isWithinStatutoryNightWindow(22 * 60)).toBe(true);
    expect(splitOt.isWithinStatutoryNightWindow(0)).toBe(true);
    expect(splitOt.isWithinStatutoryNightWindow(4 * 60 + 59)).toBe(true);
    expect(splitOt.isWithinStatutoryNightWindow(5 * 60)).toBe(false);
  });

  it('splits a 22:00-06:00 local shift (UTC+7) into 7h night (420m) + 1h day (60m)', () => {
    const splitOt = new CrossMidnightSplitOtService();
    // 2026-12-23 22:00+07:00 = 2026-12-23T15:00:00Z
    // 2026-12-24 06:00+07:00 = 2026-12-23T23:00:00Z
    const result = splitOt.calculateSplitAndNightOt({
      shiftStartAt: new Date('2026-12-23T15:00:00.000Z'),
      shiftEndAt: new Date('2026-12-23T23:00:00.000Z'),
      scheduledMinutes: 480,
      timezoneOffsetMinutes: 420,
    });

    expect(result.totalMinutes).toBe(480);
    expect(result.nightMinutes2205).toBe(420); // 7h (22:00-05:00)
    expect(result.daytimeMinutes).toBe(60); // 1h (05:00-06:00)
    expect(result.preMidnightMinutes).toBe(120); // 22:00-24:00
    expect(result.postMidnightMinutes).toBe(360); // 00:00-06:00
    expect(result.legalWindowRef).toContain('22:00-05:00');
  });
});

describe('3-Tier MLVT Sick Leave (100% / 60% / 0%)', () => {
  it('removes legacy MONTH_3: 40% constant and uses 3-tier scale', () => {
    const scale = STATUTORY_LEAVE_DEFAULTS.SICK_LEAVE_SLIDING_SCALE_PCT;
    expect(scale.MONTH_1).toBe(100);
    expect(scale.MONTH_2_TO_3).toBe(60);
    expect(scale.MONTH_4_PLUS).toBe(0);
    expect('MONTH_3' in scale).toBe(false);
  });

  it('evaluates month tiers 1->100%, 2->60%, 3->60%, 4+->0%', () => {
    const service = new StatutoryLeaveGistService({} as IAttendanceRepository);
    expect(service.getSickLeavePayPercentage(1)).toBe(100);
    expect(service.getSickLeavePayPercentage(2)).toBe(60);
    expect(service.getSickLeavePayPercentage(3)).toBe(60);
    expect(service.getSickLeavePayPercentage(4)).toBe(0);
    expect(service.getSickLeavePayPercentage(6)).toBe(0);
  });

  it('evaluates day boundaries 1-30d=100%, 31-90d=60%, 91+d=0%', () => {
    const service = new StatutoryLeaveGistService({} as IAttendanceRepository);
    expect(service.getSickLeavePayPercentageByDays(1)).toBe(100);
    expect(service.getSickLeavePayPercentageByDays(30)).toBe(100);
    expect(service.getSickLeavePayPercentageByDays(31)).toBe(60);
    expect(service.getSickLeavePayPercentageByDays(90)).toBe(60);
    expect(service.getSickLeavePayPercentageByDays(91)).toBe(0);
    expect(service.getSickLeavePayPercentageByDays(180)).toBe(0);

    expect(service.getSickLeaveTier(15)).toBe(1);
    expect(service.getSickLeaveTier(45)).toBe(2);
    expect(service.getSickLeaveTier(91)).toBe(3);
  });
});

describe('15s QR TOTP rotation & ATT-06 iBeacon deferral', () => {
  it('uses 15s rotation cadence', () => {
    expect(ATTENDANCE_INGEST_DEFAULTS.TOTP_QR_ROTATION_SECONDS).toBe(15);
    const antiSpoofing = new AntiSpoofingGeofenceService();
    expect(antiSpoofing.qrRotationSeconds).toBe(15);
    expect(antiSpoofing.ibeaconEnabledInR1).toBe(false);
  });

  it('generates stable 6-digit token inside a 15s window and rotates at boundary', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    const t0 = new Date('2026-12-24T01:00:00.000Z');
    const t14 = new Date('2026-12-24T01:00:14.000Z');
    const t15 = new Date('2026-12-24T01:00:15.000Z');

    const tok0 = antiSpoofing.generateQrToken('tenant-a', 'branch-1', t0);
    const tok14 = antiSpoofing.generateQrToken('tenant-a', 'branch-1', t14);
    const tok15 = antiSpoofing.generateQrToken('tenant-a', 'branch-1', t15);

    expect(tok0.rotationSeconds).toBe(15);
    expect(tok0.token).toMatch(/^\d{6}$/);
    expect(tok0.token).toBe(tok14.token);
    expect(tok0.remainingSeconds).toBe(15);
    expect(tok14.remainingSeconds).toBe(1);
    expect(tok15.periodStart).not.toBe(tok0.periodStart);
  });

  it('does not allow ATT-06 iBeacon match to bypass geofence in R1 unless explicitly enabled', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    const r1Check = antiSpoofing.assessCheckIn({
      latitude: 11.6,
      longitude: 104.9,
      branchCenterLat: 11.5564,
      branchCenterLng: 104.9282,
      radiusMeters: 150,
      beaconMatched: true,
    });
    expect(r1Check.geofenceValid).toBe(false);
    expect(r1Check.signals).toContain('OUTSIDE_GEOFENCE');
  });
});

describe('AttendanceModeRegistry', () => {
  it('registers all 8 attendance modes with aligned R1 flags', () => {
    const registry = new AttendanceModeRegistry();
    const modes = registry.listModes();
    const modeKeys = modes.map((entry) => entry.mode);

    expect(ATTENDANCE_MODES).toHaveLength(8);
    expect(modes).toHaveLength(8);
    expect(modeKeys).toEqual([
      'FIXED_SHIFT',
      'MULTI_SEGMENT_SPLIT',
      'CROSS_DAY_CONTINUOUS',
      'OPEN_FLEX_HOURS',
      'SINGLE_SCAN_PRESENCE',
      'N_SCAN_PRESENCE',
      'AUTO_MATCH_SHIFT_POOL',
      'EXEMPT_AUTO_PRESENT',
    ]);

    const byMode = new Map(modes.map((m) => [m.mode, m.enabledInR1]));
    expect(byMode.get('FIXED_SHIFT')).toBe(true);
    expect(byMode.get('MULTI_SEGMENT_SPLIT')).toBe(true);
    expect(byMode.get('OPEN_FLEX_HOURS')).toBe(true);
    expect(byMode.get('SINGLE_SCAN_PRESENCE')).toBe(true);
    expect(byMode.get('EXEMPT_AUTO_PRESENT')).toBe(true);
    expect(byMode.get('CROSS_DAY_CONTINUOUS')).toBe(false);
    expect(byMode.get('N_SCAN_PRESENCE')).toBe(false);
    expect(byMode.get('AUTO_MATCH_SHIFT_POOL')).toBe(false);
  });

  it('evaluates EXEMPT_AUTO_PRESENT with full-day credit without punches', () => {
    const registry = new AttendanceModeRegistry();
    const result = registry.evaluate({
      mode: 'EXEMPT_AUTO_PRESENT',
      workDate: new Date('2026-12-24T00:00:00.000Z'),
      punches: [],
    });

    expect(result.isComplete).toBe(true);
    expect(result.presenceCreditDays).toBe(1);
  });
});

describe('AttendanceLeaveService offline Dexie batch sync', () => {
  it('enforces 72h max offline age and clientRequestId idempotency', async () => {
    const seenKeys = new Set<string>();
    const repo = {
      appendPunchWithIdempotency: vi.fn(async (input) => {
        const dup = seenKeys.has(input.idempotencyKey);
        seenKeys.add(input.idempotencyKey);
        return {
          deduplicated: dup,
          punch: {
            punchId: dup ? 'existing-1' : 'new-1',
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            branchId: input.branchId,
            punchedAt: input.punchedAt,
            source: input.source,
            fsmState: null,
            geofenceValid: true,
            debounced: false,
            overtimeMinutes: 0,
            nightMinutes2205: 0,
            riskScore: 0,
            clientRequestId: input.clientRequestId ?? null,
            idempotencyKey: input.idempotencyKey,
          },
        };
      }),
      checkBranchGeofencePostgis: vi.fn().mockResolvedValue(null),
    } as unknown as IAttendanceRepository;

    const modeRegistry = new AttendanceModeRegistry();
    const service = new AttendanceLeaveService(
      repo,
      modeRegistry,
      new PolicyInheritanceScheduleService(repo),
      new MultiPunchFsmIngestService(repo, modeRegistry),
      new AntiSpoofingGeofenceService(),
      new CrossMidnightSplitOtService(),
      new HolidayCalendarClashService(repo),
      new StatutoryLeaveGistService(repo),
    );

    const now = new Date('2026-12-24T10:00:00.000Z');
    const result = await service.syncOfflinePunches(
      'tenant-1',
      [
        {
          employeeId: 'emp-1',
          branchId: 'br-1',
          punchedAt: new Date('2026-12-24T08:00:00.000Z'),
          source: 'PWA',
          clientRequestId: 'dexie-1',
        },
        {
          employeeId: 'emp-1',
          branchId: 'br-1',
          punchedAt: new Date('2026-12-24T08:00:00.000Z'),
          source: 'PWA',
          clientRequestId: 'dexie-1', // duplicate
        },
        {
          employeeId: 'emp-1',
          branchId: 'br-1',
          punchedAt: new Date('2026-12-20T00:00:00.000Z'), // > 72h old
          source: 'PWA',
          clientRequestId: 'dexie-old',
        },
      ],
      now,
    );

    expect(result.total).toBe(3);
    expect(result.acceptedCount).toBe(1);
    expect(result.deduplicatedCount).toBe(1);
    expect(result.rejectedCount).toBe(1);
    expect(result.results[1].deduplicated).toBe(true);
    expect(result.results[2].accepted).toBe(false);
  });
});
