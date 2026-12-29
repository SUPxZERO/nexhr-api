import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type {
  AttendancePunchRecord,
  IAttendanceRepository,
} from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from './attendance-leave.service';
import { AttendanceModeRegistry } from './attendance-mode.registry';
import {
  AntiSpoofingGeofenceService,
  isValidCoordinatePair,
} from './sub-modules/anti-spoofing-geofence.service';
import { CrossMidnightSplitOtService } from './sub-modules/cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from './sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from './sub-modules/multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from './sub-modules/policy-inheritance-schedule.service';
import { StatutoryLeaveGistService } from './sub-modules/statutory-leave-gist.service';

function buildFixture(repoOverrides: Partial<IAttendanceRepository> = {}) {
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
    checkBranchGeofencePostgis: vi.fn().mockResolvedValue({
      branchId: 'b1',
      withinGeofence: true,
      geofenceConfigured: true,
      distanceMeters: 10,
      radiusMeters: 150,
    }),
    upsertDailyAttendanceSummary: vi.fn().mockResolvedValue({}),
    createAttendanceException: vi.fn().mockResolvedValue({}),
    resolveUserEmployeeScope: vi.fn().mockResolvedValue({
      employeeId: 'emp-mgr',
      branchId: 'branch-a',
      departmentId: 'dept-1',
    }),
    findEmployeeScopeTarget: vi.fn().mockResolvedValue(null),
    findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue(null),
    findLeaveRequestScopeTarget: vi.fn().mockResolvedValue(null),
    ...repoOverrides,
  } as unknown as IAttendanceRepository;

  const modeRegistry = new AttendanceModeRegistry();
  const antiSpoofing = new AntiSpoofingGeofenceService();
  const fsmIngest = new MultiPunchFsmIngestService(repo, modeRegistry);
  const service = new AttendanceLeaveService(
    repo,
    modeRegistry,
    new PolicyInheritanceScheduleService(repo),
    fsmIngest,
    antiSpoofing,
    new CrossMidnightSplitOtService(),
    new HolidayCalendarClashService(repo),
    new StatutoryLeaveGistService(repo),
  );
  return { service, repo, modeRegistry, antiSpoofing, fsmIngest };
}

describe('W4 AntiSpoofingGeofenceService: coords, velocity, accuracy, QR isolation', () => {
  it('validates coordinate ranges and rejects NaN, Infinity, and out-of-range lat/lng', () => {
    expect(isValidCoordinatePair(11.5564, 104.9282)).toBe(true);
    expect(isValidCoordinatePair(-90, -180)).toBe(true);
    expect(isValidCoordinatePair(90, 180)).toBe(true);
    expect(isValidCoordinatePair(Number.NaN, 104.9)).toBe(false);
    expect(isValidCoordinatePair(11.5, Number.POSITIVE_INFINITY)).toBe(false);
    expect(isValidCoordinatePair(91, 104.9)).toBe(false);
    expect(isValidCoordinatePair(11.5, -181)).toBe(false);

    const antiSpoofing = new AntiSpoofingGeofenceService();
    const res = antiSpoofing.assessCheckIn({
      latitude: Number.NaN,
      longitude: 104.9282,
      branchCenterLat: 11.5564,
      branchCenterLng: 104.9282,
    });
    expect(res.geofenceValid).toBe(false);
    expect(res.requiresHumanReview).toBe(true);
    expect(res.distanceMeters).toBe(0);
    expect(res.signals).toContain('INVALID_GPS_COORDINATES');
  });

  it('quarantines non-PWA punch in service when NaN/out-of-range coords are supplied', async () => {
    const { service, repo } = buildFixture();
    const now = new Date('2026-12-28T08:00:00.000Z');

    const res = await service.ingestPunch({
      tenantId: 't1',
      employeeId: 'e1',
      branchId: 'b1',
      punchedAt: now,
      serverReceivedAt: now,
      source: 'MANUAL_ADJUSTED',
      latitude: 999,
      longitude: 104.9282,
      idempotencyKey: 'bad-coord-1',
    });

    expect(res.punch.geofenceValid).toBe(false);
    expect(res.punch.riskScore).toBeGreaterThanOrEqual(60);
    expect(res.punch.fsmState).toBeNull();
    expect(repo.checkBranchGeofencePostgis).not.toHaveBeenCalled();
    expect(repo.createAttendanceException).toHaveBeenCalledWith(
      expect.objectContaining({ exceptionType: 'INVALID_GPS_COORDINATES' }),
    );
  });

  it('flags IMPOSSIBLE_TRAVEL velocity (Phnom Penh -> Siem Reap in 10 minutes)', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    const res = antiSpoofing.assessCheckIn({
      latitude: 13.3633, // Siem Reap
      longitude: 103.8564,
      branchCenterLat: 13.3633,
      branchCenterLng: 103.8564,
      previousLatitude: 11.5564, // Phnom Penh (~232km away)
      previousLongitude: 104.9282,
      previousPunchedAt: new Date('2026-12-28T01:00:00.000Z'),
      punchedAt: new Date('2026-12-28T01:10:00.000Z'),
      hasSelfie: true,
    });
    expect(res.signals).toContain('IMPOSSIBLE_TRAVEL');
    expect(res.requiresHumanReview).toBe(true);
    expect(res.geofenceValid).toBe(false);
    expect(res.riskScore).toBeGreaterThanOrEqual(50);

    // Out-of-order offline punch 5h earlier at Phnom Penh (~46 km/h) must NOT false-positive IMPOSSIBLE_TRAVEL
    const validOffline = antiSpoofing.assessCheckIn({
      latitude: 11.5564,
      longitude: 104.9282,
      branchCenterLat: 11.5564,
      branchCenterLng: 104.9282,
      previousLatitude: 13.3633,
      previousLongitude: 103.8564,
      previousPunchedAt: new Date('2026-12-28T06:00:00.000Z'),
      punchedAt: new Date('2026-12-28T01:00:00.000Z'),
      hasSelfie: true,
    });
    expect(validOffline.signals).not.toContain('IMPOSSIBLE_TRAVEL');
    expect(validOffline.geofenceValid).toBe(true);
  });

  it('caps excessive radiusMeters at 10km, forces geofenceValid=false on mockLocationDetected, and hardens pre-epoch/colon QR nonces', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();

    // Passing huge radiusMeters (e.g. 500km) cannot bypass geofence for a 232km-away punch
    const hugeRadius = antiSpoofing.assessCheckIn({
      latitude: 13.3633,
      longitude: 103.8564,
      branchCenterLat: 11.5564,
      branchCenterLng: 104.9282,
      radiusMeters: 500_000,
      hasSelfie: true,
    });
    expect(hugeRadius.geofenceValid).toBe(false);
    expect(hugeRadius.signals).toContain('OUTSIDE_GEOFENCE');

    // Mock location invalidates geofence even when coordinates match branch center
    const mocked = antiSpoofing.assessCheckIn({
      latitude: 11.5564,
      longitude: 104.9282,
      branchCenterLat: 11.5564,
      branchCenterLng: 104.9282,
      mockLocationDetected: true,
      hasSelfie: true,
    });
    expect(mocked.geofenceValid).toBe(false);
    expect(mocked.requiresHumanReview).toBe(true);
    expect(mocked.signals).toContain('MOCK_LOCATION_FLAG');

    // Pre-epoch negative timestamps rejected cleanly
    expect(() =>
      antiSpoofing.generateQrToken('t1', 'b1', new Date(-1000)),
    ).toThrow();
    expect(
      antiSpoofing.matchQrTokenCounter('t1', 'b1', '123456', new Date(-1000)),
    ).toBeNull();

    // Local step nonce cache isolates colon-containing IDs and rejects invalid TTL/counter
    expect(
      antiSpoofing.consumeLocalStepNonce('tenant:a', 'branch-1', 'emp-1', 100),
    ).toBe(true);
    expect(
      antiSpoofing.consumeLocalStepNonce('tenant', 'a:branch-1', 'emp-1', 100),
    ).toBe(true);
    expect(
      antiSpoofing.consumeLocalStepNonce('tenant:a', 'branch-1', 'emp-1', -1),
    ).toBe(false);
    expect(
      antiSpoofing.consumeLocalStepNonce('tenant:a', 'branch-1', 'emp-1', 101, 0),
    ).toBe(false);
  });

  it('flags negative or NaN GPS accuracyMeters and NaN clockSkewSeconds', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    const res = antiSpoofing.assessCheckIn({
      latitude: 11.5564,
      longitude: 104.9282,
      branchCenterLat: 11.5564,
      branchCenterLng: 104.9282,
      accuracyMeters: -5,
      clockSkewSeconds: Number.NaN,
      hasSelfie: true,
    });
    expect(res.signals).toContain('LOW_GPS_ACCURACY');
    expect(res.signals).toContain('EXCESSIVE_CLOCK_SKEW');
  });

  it('prevents QR token collision across tenant/branch pairs containing colons', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    const now = new Date('2026-12-28T08:00:00.000Z');
    const tokA = antiSpoofing.generateQrToken('tenant:a', 'branch-1', now);
    expect(
      antiSpoofing.verifyQrToken('tenant', 'a:branch-1', tokA.token, now),
    ).toBe(false);
    expect(
      antiSpoofing.verifyQrToken('tenant:a', 'branch-2', tokA.token, now),
    ).toBe(false);
    expect(
      antiSpoofing.verifyQrToken('tenant:a', 'branch-1', tokA.token, now),
    ).toBe(true);
  });

  it('returns null from matchQrTokenCounter on invalid Date or empty ids', () => {
    const antiSpoofing = new AntiSpoofingGeofenceService();
    expect(
      antiSpoofing.matchQrTokenCounter('t1', 'b1', '123456', new Date('bad')),
    ).toBeNull();
    expect(
      antiSpoofing.matchQrTokenCounter('', 'b1', '123456', new Date()),
    ).toBeNull();
  });

  it('rejects Branch A QR token when replayed at Branch B', async () => {
    const { service, antiSpoofing } = buildFixture();
    const now = new Date('2026-12-28T08:00:00.000Z');
    const qrBranchA = antiSpoofing.generateQrToken('t1', 'branch-a', now);

    await expect(
      service.ingestPunch({
        tenantId: 't1',
        employeeId: 'e1',
        branchId: 'branch-b',
        punchedAt: now,
        serverReceivedAt: now,
        source: 'QR',
        qrToken: qrBranchA.token,
        idempotencyKey: 'qr-cross-branch',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Valid on branch-a once, rejected on replay with different idempotencyKey
    const ok = await service.ingestPunch({
      tenantId: 't1',
      employeeId: 'e1',
      branchId: 'branch-a',
      punchedAt: now,
      serverReceivedAt: now,
      source: 'QR',
      qrToken: qrBranchA.token,
      idempotencyKey: 'qr-branch-a-1',
    });
    expect(ok.deduplicated).toBe(false);

    await expect(
      service.ingestPunch({
        tenantId: 't1',
        employeeId: 'e1',
        branchId: 'branch-a',
        punchedAt: now,
        serverReceivedAt: now,
        source: 'QR',
        qrToken: qrBranchA.token,
        idempotencyKey: 'qr-branch-a-replay',
      }),
    ).rejects.toThrow(ConflictException);
  });
});

describe('W4 AttendanceModeRegistry: immutability & safe bounds', () => {
  it('freezes handlers and listed modes and rejects arbitrary mode keys', () => {
    const { modeRegistry } = buildFixture();
    const modes = modeRegistry.listModes();
    expect(modes).toHaveLength(8);
    expect(Object.isFrozen(modes)).toBe(true);
    expect(Object.isFrozen(modes[0])).toBe(true);

    expect(() =>
      modeRegistry.getHandler('__proto__' as never),
    ).toThrow(/Unsupported attendance mode/);
    expect(() =>
      modeRegistry.getHandler('CUSTOM_BYPASS' as never),
    ).toThrow(/Unsupported attendance mode/);

    // Attempt to overwrite via runtime reflection must fail because locked=true
    const reg = modeRegistry as unknown as {
      register: (h: unknown) => void;
    };
    expect(() =>
      reg.register({
        mode: 'FIXED_SHIFT',
        enabledInR1: true,
        description: 'malicious',
        evaluate: () => ({}),
      }),
    ).toThrow(/immutable/);
  });

  it('guards OPEN_FLEX_HOURS against expectedMinutes=0 awarding free full day', () => {
    const { modeRegistry } = buildFixture();
    const result = modeRegistry.evaluate({
      mode: 'OPEN_FLEX_HOURS',
      workDate: new Date('2026-12-28T00:00:00.000Z'),
      punches: [],
      expectedMinutes: 0,
    });
    expect(result.presenceCreditDays).toBe(0);
    expect(result.notes).toContain('BELOW_FLEX_TARGET');

    // Reject invalid Date workDate or punch timestamps
    expect(() =>
      modeRegistry.evaluate({
        mode: 'FIXED_SHIFT',
        workDate: new Date('invalid'),
        punches: [],
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      modeRegistry.evaluate({
        mode: 'FIXED_SHIFT',
        workDate: new Date('2026-12-28T00:00:00.000Z'),
        punches: [{ punchedAt: new Date('invalid') }],
      }),
    ).toThrow(BadRequestException);

    // Circular midnight distance in AUTO_MATCH_SHIFT_POOL (23:55 matches 00:00 over 12:00)
    const matched = modeRegistry.evaluate({
      mode: 'AUTO_MATCH_SHIFT_POOL',
      workDate: new Date('2026-12-28T00:00:00.000Z'),
      punches: [{ punchedAt: new Date('2026-12-28T23:55:00.000Z') }],
      shiftPool: [
        { shiftId: 'noon', startMinutes: 12 * 60, endMinutes: 20 * 60 },
        { shiftId: 'midnight', startMinutes: 0, endMinutes: 8 * 60 },
      ],
    });
    expect(matched.matchedShiftId).toBe('midnight');
  });
});

describe('W4 MultiPunchFsmIngestService: strict transitions & clock-skew guards', () => {
  it('rejects invalid timestamps, unknown FSM state, and NaN offline reported skew', () => {
    const { fsmIngest } = buildFixture();
    const now = new Date('2026-12-28T08:00:00.000Z');

    expect(() =>
      fsmIngest.evaluateTransition(null, null, new Date('invalid'), now),
    ).toThrow(BadRequestException);

    expect(() =>
      fsmIngest.evaluateTransition('BOGUS_STATE' as never, null, now, now),
    ).toThrow(BadRequestException);

    const nanSkew = fsmIngest.evaluateTransition(null, null, now, now, {
      isOfflineSync: true,
      reportedClockSkewSeconds: Number.NaN,
    });
    expect(nanSkew.clockSkewFlagged).toBe(true);
  });

  it('enforces 120s debounce and 14h auto-regularization flag', () => {
    const { fsmIngest } = buildFixture();
    const t0 = new Date('2026-12-28T01:00:00.000Z');

    const deb = fsmIngest.evaluateTransition(
      'CHECKED_IN',
      t0,
      new Date(t0.getTime() + 60_000),
      new Date(t0.getTime() + 60_000),
    );
    expect(deb.debounced).toBe(true);
    expect(deb.nextState).toBe('CHECKED_IN');

    const autoReg = fsmIngest.evaluateTransition(
      'CHECKED_IN',
      t0,
      new Date(t0.getTime() + 14 * 3600_000),
      new Date(t0.getTime() + 14 * 3600_000),
    );
    expect(autoReg.requiresCheckoutAutoReg).toBe(true);
    expect(autoReg.nextState).toBe('CHECKED_OUT');

    // Live punch also flags reportedClockSkewSeconds > 300s
    const liveReportedSkew = fsmIngest.evaluateTransition(null, null, t0, t0, {
      isOfflineSync: false,
      reportedClockSkewSeconds: 450,
    });
    expect(liveReportedSkew.clockSkewFlagged).toBe(true);

    // Non-positive rounding increment rejected
    expect(() => fsmIngest.roundTimestampMinutes(480, 0)).toThrow(
      BadRequestException,
    );
    expect(() => fsmIngest.roundTimestampMinutes(480, -5)).toThrow(
      BadRequestException,
    );
  });
});
