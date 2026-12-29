import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type IAttendanceRepository,
  type KnowledgeRuleSnapshotRecord,
  type PolicyHierarchyQuery,
  type PolicyLayerScopeKey,
  type PolicyOverrideRecord,
  type SavedDailyScheduleInput,
  type SavedDailyScheduleRecord,
} from '../../data-access/interfaces/attendance.repository.interface';
import {
  ATTENDANCE_INGEST_DEFAULTS,
  ATTENDANCE_MODES,
  STATUTORY_NIGHT_WORK_WINDOW,
  STATUTORY_OT_MULTIPLIERS,
  type AttendanceModeKey,
} from '../constants/statutory-attendance.constants';

const ALLOWED_ATTENDANCE_MODES: ReadonlySet<string> = new Set(ATTENDANCE_MODES);
const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

const LAYER_PRECEDENCE: Record<PolicyLayerScopeKey, number> = {
  COMPANY: 1,
  BRANCH: 2,
  DEPT: 3,
  EMPLOYEE: 4,
};

const FORBIDDEN_PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const STATUTORY_OVERRIDE_KEYS = new Set([
  'nightWindowStart',
  'nightWindowEnd',
  'normalNightMultiplier',
  'weekdayDayOtMultiplier',
  'nightOtMultiplier',
  'restDayOtMultiplier',
  'publicHolidayOtMultiplier',
  'dailyOtCapMinutes',
  'weeklyOtCapMinutes',
]);

const NUMERIC_NON_NEGATIVE_KEYS = [
  'graceMinutes',
  'debounceSeconds',
  'dailyOtCapMinutes',
  'weeklyOtCapMinutes',
] as const;

const NUMERIC_POSITIVE_KEYS = [
  'roundingMinutes',
  'normalNightMultiplier',
  'weekdayDayOtMultiplier',
  'nightOtMultiplier',
  'restDayOtMultiplier',
  'publicHolidayOtMultiplier',
] as const;

function sanitizeOverrideObject(
  source: Record<string, unknown>,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      clean[key] = value;
    }
  }
  return clean;
}

function isNonEmptyReason(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

export interface EffectiveAttendancePolicy {
  attendanceMode: AttendanceModeKey;
  graceMinutes: number;
  roundingMinutes: number;
  debounceSeconds: number;
  nightWindowStart: string;
  nightWindowEnd: string;
  normalNightMultiplier: number;
  weekdayDayOtMultiplier: number;
  nightOtMultiplier: number;
  restDayOtMultiplier: number;
  publicHolidayOtMultiplier: number;
  dailyOtCapMinutes: number;
  weeklyOtCapMinutes: number;
  appliedLayers: PolicyLayerScopeKey[];
  appliedSnapshotId: string | null;
  statutoryOverrideApplied: boolean;
  overrideReason: string | null;
  raw: Record<string, unknown>;
}

/**
 * Resolves 4-Layer Policy Inheritance (Company -> Branch -> Dept -> Employee)
 * and materializes immutable SavedDailySchedule snapshots per (employee, workDate).
 */
@Injectable()
export class PolicyInheritanceScheduleService {
  private readonly logger = new Logger(PolicyInheritanceScheduleService.name);

  constructor(
    @Inject(ATTENDANCE_REPOSITORY)
    private readonly attendanceRepo: IAttendanceRepository,
  ) {}

  async resolveEffectivePolicy(
    query: PolicyHierarchyQuery,
  ): Promise<EffectiveAttendancePolicy> {
    const [records, snapshot] = await Promise.all([
      this.attendanceRepo.resolvePolicyHierarchy(query),
      typeof this.attendanceRepo.findActiveKnowledgeRuleSnapshot === 'function'
        ? this.attendanceRepo
            .findActiveKnowledgeRuleSnapshot(
              query.tenantId,
              'ATTENDANCE_LEAVE',
              query.asOfDate,
            )
            .catch((err: unknown) => {
              this.logger.warn(
                `Failed to load active ATTENDANCE_LEAVE KnowledgeRuleSnapshot for tenant=${query.tenantId}: ${err instanceof Error ? err.message : String(err)}`,
              );
              return null;
            })
        : Promise.resolve(null),
    ]);
    return this.mergePolicyLayers(records, snapshot);
  }

  mergePolicyLayers(
    records: PolicyOverrideRecord[],
    snapshot: KnowledgeRuleSnapshotRecord | null = null,
  ): EffectiveAttendancePolicy {
    const sorted = [...records].sort(
      (a, b) =>
        (LAYER_PRECEDENCE[a.layerScope] ?? 0) -
        (LAYER_PRECEDENCE[b.layerScope] ?? 0),
    );

    const merged: Record<string, unknown> = {
      attendanceMode: 'FIXED_SHIFT',
      graceMinutes: ATTENDANCE_INGEST_DEFAULTS.DEFAULT_GRACE_MINUTES,
      roundingMinutes: 5,
      debounceSeconds: ATTENDANCE_INGEST_DEFAULTS.DEBOUNCE_WINDOW_SECONDS,
      nightWindowStart: STATUTORY_NIGHT_WORK_WINDOW.START_TIME,
      nightWindowEnd: STATUTORY_NIGHT_WORK_WINDOW.END_TIME,
      normalNightMultiplier: STATUTORY_OT_MULTIPLIERS.NORMAL_NIGHT_SHIFT,
      weekdayDayOtMultiplier: STATUTORY_OT_MULTIPLIERS.WEEKDAY_DAY_OT,
      nightOtMultiplier: STATUTORY_OT_MULTIPLIERS.NIGHT_OT,
      restDayOtMultiplier: STATUTORY_OT_MULTIPLIERS.REST_DAY_OT,
      publicHolidayOtMultiplier: STATUTORY_OT_MULTIPLIERS.PUBLIC_HOLIDAY_OT,
      dailyOtCapMinutes: STATUTORY_OT_MULTIPLIERS.DEFAULT_DAILY_OT_CAP_MINUTES,
      weeklyOtCapMinutes:
        STATUTORY_OT_MULTIPLIERS.DEFAULT_WEEKLY_OT_CAP_MINUTES,
    };

    let statutoryOverrideApplied = false;
    let appliedSnapshotId: string | null = null;
    let overrideReason: string | null = null;

    if (snapshot && snapshot.rulePayload) {
      appliedSnapshotId = snapshot.snapshotId;
      const payload = sanitizeOverrideObject(snapshot.rulePayload);
      if (
        typeof payload.attendanceMode === 'string' &&
        ALLOWED_ATTENDANCE_MODES.has(payload.attendanceMode)
      ) {
        merged.attendanceMode = payload.attendanceMode;
      }
      if (
        typeof payload.graceMinutes === 'number' &&
        Number.isFinite(payload.graceMinutes) &&
        payload.graceMinutes >= 0
      ) {
        merged.graceMinutes = payload.graceMinutes;
      }
      if (
        typeof payload.roundingMinutes === 'number' &&
        Number.isFinite(payload.roundingMinutes) &&
        payload.roundingMinutes > 0
      ) {
        merged.roundingMinutes = payload.roundingMinutes;
      }
      if (
        typeof payload.debounceSeconds === 'number' &&
        Number.isFinite(payload.debounceSeconds) &&
        payload.debounceSeconds >= 0
      ) {
        merged.debounceSeconds = payload.debounceSeconds;
      }

      // Art. 144 statutory night window (22:00-05:00) and statutory OT multipliers/caps
      // can ONLY be overridden when KnowledgeRuleSnapshot.isStatutoryOverride === true.
      if (snapshot.isStatutoryOverride) {
        const snapshotReason = isNonEmptyReason(payload.overrideReason)
          ? payload.overrideReason.trim()
          : null;

        let deviated = false;
        if (
          typeof payload.nightWindowStart === 'string' &&
          TIME_HH_MM_REGEX.test(payload.nightWindowStart.trim())
        ) {
          const normalizedStart = payload.nightWindowStart.trim();
          merged.nightWindowStart = normalizedStart;
          statutoryOverrideApplied = true;
          if (normalizedStart !== STATUTORY_NIGHT_WORK_WINDOW.START_TIME) {
            deviated = true;
          }
        }
        if (
          typeof payload.nightWindowEnd === 'string' &&
          TIME_HH_MM_REGEX.test(payload.nightWindowEnd.trim())
        ) {
          const normalizedEnd = payload.nightWindowEnd.trim();
          merged.nightWindowEnd = normalizedEnd;
          statutoryOverrideApplied = true;
          if (normalizedEnd !== STATUTORY_NIGHT_WORK_WINDOW.END_TIME) {
            deviated = true;
          }
        }
        for (const key of NUMERIC_POSITIVE_KEYS) {
          if (
            STATUTORY_OVERRIDE_KEYS.has(key) &&
            typeof payload[key] === 'number' &&
            Number.isFinite(payload[key]) &&
            payload[key] > 0
          ) {
            merged[key] = payload[key];
            statutoryOverrideApplied = true;
            deviated = true;
          }
        }
        for (const key of NUMERIC_NON_NEGATIVE_KEYS) {
          if (
            STATUTORY_OVERRIDE_KEYS.has(key) &&
            typeof payload[key] === 'number' &&
            Number.isFinite(payload[key]) &&
            payload[key] >= 0
          ) {
            merged[key] = payload[key];
            statutoryOverrideApplied = true;
            deviated = true;
          }
        }

        if (snapshotReason) {
          overrideReason = snapshotReason;
        } else if (deviated) {
          this.logger.warn(
            `Statutory override applied by snapshot=${snapshot.snapshotId} without overrideReason.`,
          );
        }
      }
    }

    const appliedLayers: PolicyLayerScopeKey[] = [];
    for (const rec of sorted) {
      appliedLayers.push(rec.layerScope);
      const safeOverride = sanitizeOverrideObject(rec.overrideRulesJson ?? {});

      // Layer overrides may ONLY deviate from statutory night window (22:00-05:00)
      // or statutory OT multipliers/caps when:
      // 1. Active snapshot explicitly enables isStatutoryOverride === true, AND
      // 2. The layer override itself sets isStatutoryOverride === true, AND
      // 3. The layer override supplies a non-empty overrideReason.
      const layerAllowsStatutoryOverride =
        Boolean(snapshot?.isStatutoryOverride) &&
        safeOverride.isStatutoryOverride === true &&
        isNonEmptyReason(safeOverride.overrideReason);

      if (!layerAllowsStatutoryOverride) {
        for (const statutoryKey of STATUTORY_OVERRIDE_KEYS) {
          delete safeOverride[statutoryKey];
        }
      } else {
        if ('nightWindowStart' in safeOverride) {
          const rawStart = safeOverride.nightWindowStart;
          if (
            typeof rawStart !== 'string' ||
            !TIME_HH_MM_REGEX.test(rawStart.trim())
          ) {
            delete safeOverride.nightWindowStart;
          } else {
            safeOverride.nightWindowStart = rawStart.trim();
          }
        }
        if ('nightWindowEnd' in safeOverride) {
          const rawEnd = safeOverride.nightWindowEnd;
          if (
            typeof rawEnd !== 'string' ||
            !TIME_HH_MM_REGEX.test(rawEnd.trim())
          ) {
            delete safeOverride.nightWindowEnd;
          } else {
            safeOverride.nightWindowEnd = rawEnd.trim();
          }
        }
        statutoryOverrideApplied = true;
        overrideReason = (safeOverride.overrideReason as string).trim();
      }

      if ('attendanceMode' in safeOverride) {
        const rawMode = safeOverride.attendanceMode;
        if (
          typeof rawMode !== 'string' ||
          !ALLOWED_ATTENDANCE_MODES.has(rawMode)
        ) {
          delete safeOverride.attendanceMode;
        }
      }

      // Drop invalid numeric values so overrides can never produce NaN/negative settings
      for (const key of NUMERIC_NON_NEGATIVE_KEYS) {
        if (key in safeOverride) {
          const val = safeOverride[key];
          if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) {
            delete safeOverride[key];
          }
        }
      }
      for (const key of NUMERIC_POSITIVE_KEYS) {
        if (key in safeOverride) {
          const val = safeOverride[key];
          if (typeof val !== 'number' || !Number.isFinite(val) || val <= 0) {
            delete safeOverride[key];
          }
        }
      }

      delete safeOverride.isStatutoryOverride;
      delete safeOverride.overrideReason;
      Object.assign(merged, safeOverride);
    }

    return {
      attendanceMode: merged.attendanceMode as AttendanceModeKey,
      graceMinutes: Number(merged.graceMinutes),
      roundingMinutes: Number(merged.roundingMinutes),
      debounceSeconds: Number(merged.debounceSeconds),
      nightWindowStart: String(merged.nightWindowStart),
      nightWindowEnd: String(merged.nightWindowEnd),
      normalNightMultiplier: Number(merged.normalNightMultiplier),
      weekdayDayOtMultiplier: Number(merged.weekdayDayOtMultiplier),
      nightOtMultiplier: Number(merged.nightOtMultiplier),
      restDayOtMultiplier: Number(merged.restDayOtMultiplier),
      publicHolidayOtMultiplier: Number(merged.publicHolidayOtMultiplier),
      dailyOtCapMinutes: Number(merged.dailyOtCapMinutes),
      weeklyOtCapMinutes: Number(merged.weeklyOtCapMinutes),
      appliedLayers,
      appliedSnapshotId,
      statutoryOverrideApplied,
      overrideReason,
      raw: merged,
    };
  }

  async materializeDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord> {
    if (
      !(input.workDate instanceof Date) ||
      !Number.isFinite(input.workDate.getTime())
    ) {
      throw new BadRequestException('workDate must be a valid calendar date.');
    }
    if (!ALLOWED_ATTENDANCE_MODES.has(input.attendanceMode)) {
      throw new BadRequestException(
        `Unsupported attendanceMode: ${String(input.attendanceMode)}.`,
      );
    }
    return this.attendanceRepo.upsertSavedDailySchedule(input);
  }
}
