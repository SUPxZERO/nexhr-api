import { createHash } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import { AttendanceModeRegistry } from '../../modules/attendance-leave/services/attendance-mode.registry';
import type { AttendanceModeKey } from '../../modules/attendance-leave/services/constants/statutory-attendance.constants';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
  assertNonEmptyString,
} from '../worker-queues';

export type WorkerFsmState =
  | 'CHECKED_IN'
  | 'MEAL_BREAK_OUT'
  | 'MEAL_BREAK_IN'
  | 'CHECKED_OUT'
  | 'OVERTIME_OUT';

export interface AttendanceIngestJobData {
  tenantId: string;
  rawLogId: string;
  deviceId: string;
  deviceSn: string;
  enrollId: number;
  deviceTime: string;
  verifyMode?: number | null;
  inoutFlag?: number | null;
  source?: 'DEVICE_WS' | 'ADMS' | 'TCP';
}

export interface PriorPunchSnapshot {
  punchId: string;
  punchedAt: Date;
  fsmState: WorkerFsmState | null;
  debounced: boolean;
}

export interface DailyScheduleSnapshot {
  dailySchedId: string;
  shiftId: string | null;
  attendanceMode: AttendanceModeKey;
  resolvedShiftSnap?: Record<string, unknown> | null;
  isNight2205?: boolean;
  dutyInstanceId?: string | null;
}

export interface UpsertWorkerDailySummaryInput {
  tenantId: string;
  employeeId: string;
  workDate: Date;
  attendanceMode: AttendanceModeKey;
  dutyInstanceId?: string | null;
  scanCount: number;
  presentDayFraction: string;
  halfDayFlag: boolean;
  workedMinutes: number;
  dayNormalMinutes: number;
  night2205NormalMinutes: number;
  dayOtMinutes: number;
  nightOt2205Minutes: number;
  anomaliesJson?: Record<string, unknown> | null;
}

export interface CreateWorkerAttendanceExceptionInput {
  tenantId: string;
  employeeId: string | null;
  rawLogId: string | null;
  workDate: Date;
  exceptionType: string;
  detailsJson: Record<string, unknown>;
}

export interface AttendanceIngestPort {
  resolveEnrollment(
    tenantId: string,
    deviceId: string,
    enrollId: number,
  ): Promise<{ employeeId: string; branchId: string; enrollmentId: string } | null>;
  findDailySchedule?(
    tenantId: string,
    employeeId: string,
    workDate: Date,
  ): Promise<DailyScheduleSnapshot | null>;
  listEmployeePunchesForContext?(
    tenantId: string,
    employeeId: string,
    workDate: Date,
    currentPunchedAt: Date,
  ): Promise<{
    latestPunch: PriorPunchSnapshot | null;
    dayPunches: PriorPunchSnapshot[];
  }>;
  createIdempotentPunch(input: {
    tenantId: string;
    employeeId: string;
    branchId: string;
    deviceId: string;
    rawLogId: string;
    punchedAt: Date;
    source: 'DEVICE_WS' | 'ADMS' | 'TCP';
    idempotencyKey: string;
    shiftId?: string | null;
    dailySchedId?: string | null;
    fsmState?: WorkerFsmState;
    debounced?: boolean;
    clockSkewSeconds?: number;
    overtimeMinutes?: number;
    nightMinutes2205?: number;
  }): Promise<{ punchId: string; duplicate: boolean }>;
  upsertDailyAttendanceSummary?(
    input: UpsertWorkerDailySummaryInput,
  ): Promise<void>;
  createAttendanceException?(
    input: CreateWorkerAttendanceExceptionInput,
  ): Promise<void>;
  markRawLogStatus(
    tenantId: string,
    rawLogId: string,
    status: 'MAPPED' | 'UNMAPPED_ENROLL_ID' | 'DUPLICATE',
    mappedEmployeeId?: string | null,
    mappedEnrollmentId?: string | null,
  ): Promise<void>;
}

export interface AttendanceIngestResult {
  ok: true;
  queue: 'attendance-ingest';
  jobId: string | undefined;
  rawLogId: string;
  status: 'MAPPED' | 'UNMAPPED_ENROLL_ID' | 'DUPLICATE';
  punchId?: string;
  employeeId?: string;
  fsmState?: WorkerFsmState;
  debounced?: boolean;
}

export const BIOMETRIC_DEBOUNCE_WINDOW_SECONDS = 120;
export const MISSING_CHECKOUT_AUTO_REG_HOURS = 14;
export const OVERNIGHT_DUTY_LOOKBACK_HOURS = 16;
const CAMBODIA_UTC_OFFSET_MS = 7 * 60 * 60 * 1000;
const DEFAULT_SHIFT_REQUIRED_MINUTES = 480;

const sharedModeRegistry = new AttendanceModeRegistry();

export function buildAttendanceIdempotencyKey(
  tenantId: string,
  rawLogId: string,
): string {
  return createHash('sha256')
    .update(`${tenantId}:rawlog:${rawLogId}`)
    .digest('hex');
}

/**
 * Normalizes a timestamp into Cambodia (`Asia/Phnom_Penh`, UTC+07:00) calendar date at 00:00:00.000Z.
 */
export function toCambodiaWorkDate(timestamp: Date): Date {
  const shifted = new Date(timestamp.getTime() + CAMBODIA_UTC_OFFSET_MS);
  return new Date(
    Date.UTC(
      shifted.getUTCFullYear(),
      shifted.getUTCMonth(),
      shifted.getUTCDate(),
    ),
  );
}

/**
 * Returns the UTC `[start, end)` bounds corresponding to a Cambodia (`UTC+07:00`) workDate.
 */
export function getCambodiaWorkDayUtcBounds(workDate: Date): {
  startUtc: Date;
  endUtc: Date;
} {
  const dayStartUtcMs =
    Date.UTC(
      workDate.getUTCFullYear(),
      workDate.getUTCMonth(),
      workDate.getUTCDate(),
    ) - CAMBODIA_UTC_OFFSET_MS;
  return {
    startUtc: new Date(dayStartUtcMs),
    endUtc: new Date(dayStartUtcMs + 24 * 60 * 60 * 1000),
  };
}

/**
 * Computes 120s debounce and next FSM state (`CHECKED_IN` / `MEAL_BREAK_OUT` / `MEAL_BREAK_IN` / `CHECKED_OUT`).
 */
export function evaluateBiometricFsmTransition(input: {
  previousState: WorkerFsmState | null;
  previousPunchedAt: Date | null;
  currentPunchedAt: Date;
  inoutFlag?: number | null;
  allowOvernightCheckout?: boolean;
}): {
  fsmState: WorkerFsmState;
  debounced: boolean;
  requiresCheckoutAutoReg: boolean;
} {
  const {
    previousState,
    previousPunchedAt,
    currentPunchedAt,
    inoutFlag,
    allowOvernightCheckout,
  } = input;
  const deltaSeconds = previousPunchedAt
    ? Math.abs(
        Math.round(
          (currentPunchedAt.getTime() - previousPunchedAt.getTime()) / 1000,
        ),
      )
    : Number.POSITIVE_INFINITY;

  const debounced = deltaSeconds < BIOMETRIC_DEBOUNCE_WINDOW_SECONDS;
  if (debounced && previousState) {
    return {
      fsmState: previousState,
      debounced: true,
      requiresCheckoutAutoReg: false,
    };
  }

  const hoursSincePrev = previousPunchedAt
    ? (currentPunchedAt.getTime() - previousPunchedAt.getTime()) / 3_600_000
    : 0;
  const maxOpenHours = allowOvernightCheckout
    ? OVERNIGHT_DUTY_LOOKBACK_HOURS + 0.001
    : MISSING_CHECKOUT_AUTO_REG_HOURS;
  const requiresCheckoutAutoReg =
    previousState === 'CHECKED_IN' && hoursSincePrev >= maxOpenHours;

  if (requiresCheckoutAutoReg) {
    return {
      fsmState: 'CHECKED_IN',
      debounced: false,
      requiresCheckoutAutoReg: true,
    };
  }

  switch (previousState) {
    case null:
    case 'CHECKED_OUT':
    case 'OVERTIME_OUT':
      return {
        fsmState: 'CHECKED_IN',
        debounced: false,
        requiresCheckoutAutoReg: false,
      };
    case 'CHECKED_IN':
      return {
        fsmState: inoutFlag === 2 ? 'MEAL_BREAK_OUT' : 'CHECKED_OUT',
        debounced: false,
        requiresCheckoutAutoReg: false,
      };
    case 'MEAL_BREAK_OUT':
      return {
        fsmState: 'MEAL_BREAK_IN',
        debounced: false,
        requiresCheckoutAutoReg: false,
      };
    case 'MEAL_BREAK_IN':
      return {
        fsmState: inoutFlag === 5 ? 'OVERTIME_OUT' : 'CHECKED_OUT',
        debounced: false,
        requiresCheckoutAutoReg: false,
      };
  }
}

/**
 * Computes minutes falling inside Cambodia statutory night window `22:00–05:00` (`Asia/Phnom_Penh`, UTC+7).
 */
export function computeCambodiaNightMinutes2205(start: Date, end: Date): number {
  const totalMinutes = Math.max(
    0,
    Math.min(2880, Math.round((end.getTime() - start.getTime()) / 60_000)),
  );
  let nightMinutes = 0;
  const startMs = start.getTime();
  for (let m = 0; m < totalMinutes; m += 1) {
    const samplePhnomPenh = new Date(
      startMs + m * 60_000 + CAMBODIA_UTC_OFFSET_MS,
    );
    const hour = samplePhnomPenh.getUTCHours();
    if (hour >= 22 || hour < 5) {
      nightMinutes += 1;
    }
  }
  return nightMinutes;
}

function resolveRequiredShiftMinutes(
  resolvedShiftSnap?: Record<string, unknown> | null,
): number {
  const raw = resolvedShiftSnap?.durationMinutes;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  return DEFAULT_SHIFT_REQUIRED_MINUTES;
}

export async function processAttendanceIngestJob(
  job: { id?: string; data: AttendanceIngestJobData },
  port: AttendanceIngestPort,
): Promise<AttendanceIngestResult> {
  const raw = assertJobPayloadObject(job?.data, 'attendance-ingest');
  const tenantId = assertCanonicalTenantId(raw.tenantId, 'attendance-ingest');
  const rawLogId = assertNonEmptyString(raw.rawLogId, 'rawLogId', 'attendance-ingest');
  const deviceId = assertNonEmptyString(raw.deviceId, 'deviceId', 'attendance-ingest');
  const deviceSn = assertNonEmptyString(raw.deviceSn, 'deviceSn', 'attendance-ingest');
  const deviceTime = assertNonEmptyString(raw.deviceTime, 'deviceTime', 'attendance-ingest');
  const enrollId = raw.enrollId;
  if (
    typeof enrollId !== 'number' ||
    !Number.isSafeInteger(enrollId) ||
    enrollId < 0
  ) {
    throw new UnrecoverableError(
      '[attendance-ingest] Invalid job payload: "enrollId" must be a non-negative integer.',
    );
  }
  const inoutFlag =
    typeof raw.inoutFlag === 'number' || raw.inoutFlag === null
      ? raw.inoutFlag
      : undefined;
  const source: 'DEVICE_WS' | 'ADMS' | 'TCP' =
    raw.source === 'ADMS' || raw.source === 'TCP' ? raw.source : 'DEVICE_WS';
  const parsedTime = new Date(deviceTime);
  const enrollment = await port.resolveEnrollment(tenantId, deviceId, enrollId);

  if (!enrollment) {
    const fallbackDate = Number.isNaN(parsedTime.getTime())
      ? toCambodiaWorkDate(new Date())
      : toCambodiaWorkDate(parsedTime);

    await port.markRawLogStatus(
      tenantId,
      rawLogId,
      'UNMAPPED_ENROLL_ID',
      null,
      null,
    );

    if (port.createAttendanceException) {
      await port.createAttendanceException({
        tenantId,
        employeeId: null,
        rawLogId,
        workDate: fallbackDate,
        exceptionType: 'UNMAPPED_ENROLL_ID',
        detailsJson: {
          deviceId,
          deviceSn,
          enrollId,
          deviceTime: deviceTime.slice(0, 64),
          source,
        },
      });
    }

    return {
      ok: true,
      queue: 'attendance-ingest',
      jobId: job.id,
      rawLogId,
      status: 'UNMAPPED_ENROLL_ID',
    };
  }

  if (Number.isNaN(parsedTime.getTime())) {
    throw new UnrecoverableError(
      `[attendance-ingest] Invalid deviceTime for rawLogId=${rawLogId}.`,
    );
  }

  const punchedAt = parsedTime;
  const punchedWorkDate = toCambodiaWorkDate(punchedAt);
  const serverNow = new Date();
  const clockSkewSeconds = Math.round(
    (serverNow.getTime() - punchedAt.getTime()) / 1000,
  );

  const punchContext = port.listEmployeePunchesForContext
    ? await port.listEmployeePunchesForContext(
        tenantId,
        enrollment.employeeId,
        punchedWorkDate,
        punchedAt,
      )
    : { latestPunch: null, dayPunches: [] };

  const latestPunch = punchContext.latestPunch;
  const latestPunchElapsedMs = latestPunch
    ? punchedAt.getTime() - latestPunch.punchedAt.getTime()
    : -1;
  const isOpenOvernightAnchor =
    latestPunch !== null &&
    !latestPunch.debounced &&
    (latestPunch.fsmState === 'CHECKED_IN' ||
      latestPunch.fsmState === 'MEAL_BREAK_OUT' ||
      latestPunch.fsmState === 'MEAL_BREAK_IN') &&
    toCambodiaWorkDate(latestPunch.punchedAt).getTime() <
      punchedWorkDate.getTime() &&
    latestPunchElapsedMs >= 0 &&
    latestPunchElapsedMs <= OVERNIGHT_DUTY_LOOKBACK_HOURS * 3_600_000;

  // Anchor overnight OUT punches to the open duty's Cambodia workDate
  const workDate = isOpenOvernightAnchor
    ? toCambodiaWorkDate(latestPunch.punchedAt)
    : punchedWorkDate;

  const schedule = port.findDailySchedule
    ? await port.findDailySchedule(tenantId, enrollment.employeeId, workDate)
    : null;

  const transition = evaluateBiometricFsmTransition({
    previousState: latestPunch?.fsmState ?? null,
    previousPunchedAt: latestPunch?.punchedAt ?? null,
    currentPunchedAt: punchedAt,
    inoutFlag,
    allowOvernightCheckout: isOpenOvernightAnchor,
  });

  const nonDebouncedPrior = punchContext.dayPunches.filter((p) => !p.debounced);
  if (
    isOpenOvernightAnchor &&
    latestPunch &&
    !nonDebouncedPrior.some((p) => p.punchId === latestPunch.punchId)
  ) {
    nonDebouncedPrior.push(latestPunch);
  }
  const effectiveDayPunches = transition.debounced
    ? nonDebouncedPrior
    : [
        ...nonDebouncedPrior,
        {
          punchId: 'pending',
          punchedAt,
          fsmState: transition.fsmState,
          debounced: false,
        },
      ].sort((a, b) => a.punchedAt.getTime() - b.punchedAt.getTime());

  const attendanceMode: AttendanceModeKey =
    schedule?.attendanceMode ?? 'FIXED_SHIFT';
  const requiredMinutes = resolveRequiredShiftMinutes(
    schedule?.resolvedShiftSnap,
  );

  const modeEval = sharedModeRegistry.evaluate({
    mode: attendanceMode,
    workDate,
    punches: effectiveDayPunches.map((p) => ({ punchedAt: p.punchedAt })),
    expectedMinutes: requiredMinutes,
  });

  const totalNightMinutes =
    effectiveDayPunches.length >= 2
      ? computeCambodiaNightMinutes2205(
          effectiveDayPunches[0].punchedAt,
          effectiveDayPunches[effectiveDayPunches.length - 1].punchedAt,
        )
      : 0;

  const overtimeMinutes = Math.max(0, modeEval.workedMinutes - requiredMinutes);
  const nightOt2205Minutes = Math.min(overtimeMinutes, totalNightMinutes);
  const dayOtMinutes = Math.max(0, overtimeMinutes - nightOt2205Minutes);
  const normalMinutes = Math.max(0, modeEval.workedMinutes - overtimeMinutes);
  const night2205NormalMinutes = Math.min(
    normalMinutes,
    Math.max(0, totalNightMinutes - nightOt2205Minutes),
  );
  const dayNormalMinutes = Math.max(0, normalMinutes - night2205NormalMinutes);

  const idempotencyKey = buildAttendanceIdempotencyKey(tenantId, rawLogId);
  const punch = await port.createIdempotentPunch({
    tenantId,
    employeeId: enrollment.employeeId,
    branchId: enrollment.branchId,
    deviceId,
    rawLogId,
    punchedAt,
    source,
    idempotencyKey,
    shiftId: schedule?.shiftId ?? null,
    dailySchedId: schedule?.dailySchedId ?? null,
    fsmState: transition.fsmState,
    debounced: transition.debounced,
    clockSkewSeconds,
    overtimeMinutes: transition.debounced ? 0 : overtimeMinutes,
    nightMinutes2205: transition.debounced ? 0 : totalNightMinutes,
  });

  const finalStatus = punch.duplicate ? 'DUPLICATE' : 'MAPPED';

  if (!punch.duplicate) {
    const anomalyCodes: string[] = [];
    if (transition.debounced) {
      anomalyCodes.push('DEBOUNCED_DUPLICATE');
    }
    if (transition.requiresCheckoutAutoReg) {
      anomalyCodes.push('MISSING_CHECKOUT_AUTO_REG');
    }

    if (
      port.upsertDailyAttendanceSummary &&
      (!transition.debounced || effectiveDayPunches.length === 0)
    ) {
      await port.upsertDailyAttendanceSummary({
        tenantId,
        employeeId: enrollment.employeeId,
        workDate,
        attendanceMode: modeEval.mode,
        dutyInstanceId: schedule?.dutyInstanceId ?? null,
        scanCount: effectiveDayPunches.length,
        presentDayFraction: modeEval.presenceCreditDays.toFixed(2),
        halfDayFlag: modeEval.presenceCreditDays === 0.5,
        workedMinutes: modeEval.workedMinutes,
        dayNormalMinutes,
        night2205NormalMinutes,
        dayOtMinutes,
        nightOt2205Minutes,
        anomaliesJson:
          anomalyCodes.length > 0 ? { codes: anomalyCodes } : null,
      });
    }

    if (transition.requiresCheckoutAutoReg && port.createAttendanceException) {
      await port.createAttendanceException({
        tenantId,
        employeeId: enrollment.employeeId,
        rawLogId,
        workDate,
        exceptionType: 'MISSING_CHECKOUT_AUTO_REG',
        detailsJson: {
          punchId: punch.punchId,
          previousPunchId: punchContext.latestPunch?.punchId ?? null,
          previousPunchedAt:
            punchContext.latestPunch?.punchedAt.toISOString() ?? null,
          currentPunchedAt: punchedAt.toISOString(),
        },
      });
    }
  }

  await port.markRawLogStatus(
    tenantId,
    rawLogId,
    finalStatus,
    enrollment.employeeId,
    enrollment.enrollmentId,
  );

  return {
    ok: true,
    queue: 'attendance-ingest',
    jobId: job.id,
    rawLogId,
    status: finalStatus,
    punchId: punch.punchId,
    employeeId: enrollment.employeeId,
    fsmState: transition.fsmState,
    debounced: transition.debounced,
  };
}
