import { Inject, Injectable } from '@nestjs/common';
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
  STATUTORY_NIGHT_WORK_WINDOW,
  type AttendanceModeKey,
} from '../constants/statutory-attendance.constants';

const LAYER_PRECEDENCE: Record<PolicyLayerScopeKey, number> = {
  COMPANY: 1,
  BRANCH: 2,
  DEPT: 3,
  EMPLOYEE: 4,
};

export interface EffectiveAttendancePolicy {
  attendanceMode: AttendanceModeKey;
  graceMinutes: number;
  roundingMinutes: number;
  debounceSeconds: number;
  nightWindowStart: string;
  nightWindowEnd: string;
  appliedLayers: PolicyLayerScopeKey[];
  appliedSnapshotId: string | null;
  statutoryOverrideApplied: boolean;
  raw: Record<string, unknown>;
}

/**
 * Resolves 4-Layer Policy Inheritance (Company -> Branch -> Dept -> Employee)
 * and materializes immutable SavedDailySchedule snapshots per (employee, workDate).
 */
@Injectable()
export class PolicyInheritanceScheduleService {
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
            .catch(() => null)
        : Promise.resolve(null),
    ]);
    return this.mergePolicyLayers(records, snapshot);
  }

  mergePolicyLayers(
    records: PolicyOverrideRecord[],
    snapshot: KnowledgeRuleSnapshotRecord | null = null,
  ): EffectiveAttendancePolicy {
    const sorted = [...records].sort(
      (a, b) => LAYER_PRECEDENCE[a.layerScope] - LAYER_PRECEDENCE[b.layerScope],
    );

    const merged: Record<string, unknown> = {
      attendanceMode: 'FIXED_SHIFT',
      graceMinutes: ATTENDANCE_INGEST_DEFAULTS.DEFAULT_GRACE_MINUTES,
      roundingMinutes: 5,
      debounceSeconds: ATTENDANCE_INGEST_DEFAULTS.DEBOUNCE_WINDOW_SECONDS,
      nightWindowStart: STATUTORY_NIGHT_WORK_WINDOW.START_TIME,
      nightWindowEnd: STATUTORY_NIGHT_WORK_WINDOW.END_TIME,
    };

    let statutoryOverrideApplied = false;
    let appliedSnapshotId: string | null = null;

    if (snapshot && snapshot.rulePayload) {
      appliedSnapshotId = snapshot.snapshotId;
      const payload = snapshot.rulePayload;
      if (typeof payload.attendanceMode === 'string') {
        merged.attendanceMode = payload.attendanceMode;
      }
      if (
        typeof payload.graceMinutes === 'number' &&
        Number.isFinite(payload.graceMinutes)
      ) {
        merged.graceMinutes = payload.graceMinutes;
      }
      if (
        typeof payload.roundingMinutes === 'number' &&
        Number.isFinite(payload.roundingMinutes)
      ) {
        merged.roundingMinutes = payload.roundingMinutes;
      }
      if (
        typeof payload.debounceSeconds === 'number' &&
        Number.isFinite(payload.debounceSeconds)
      ) {
        merged.debounceSeconds = payload.debounceSeconds;
      }

      // Art. 144 statutory night window (22:00-05:00) can ONLY be overridden
      // when KnowledgeRuleSnapshot.isStatutoryOverride === true.
      if (snapshot.isStatutoryOverride) {
        if (typeof payload.nightWindowStart === 'string') {
          merged.nightWindowStart = payload.nightWindowStart;
          statutoryOverrideApplied = true;
        }
        if (typeof payload.nightWindowEnd === 'string') {
          merged.nightWindowEnd = payload.nightWindowEnd;
          statutoryOverrideApplied = true;
        }
      }
    }

    const appliedLayers: PolicyLayerScopeKey[] = [];
    for (const rec of sorted) {
      appliedLayers.push(rec.layerScope);
      const safeOverride = { ...rec.overrideRulesJson };
      // Preserve statutory 22:00-05:00 night window unless snapshot explicitly flagged statutory override
      if (!statutoryOverrideApplied) {
        delete safeOverride.nightWindowStart;
        delete safeOverride.nightWindowEnd;
      }
      Object.assign(merged, safeOverride);
    }

    return {
      attendanceMode: merged.attendanceMode as AttendanceModeKey,
      graceMinutes: Number(merged.graceMinutes),
      roundingMinutes: Number(merged.roundingMinutes),
      debounceSeconds: Number(merged.debounceSeconds),
      nightWindowStart: String(merged.nightWindowStart),
      nightWindowEnd: String(merged.nightWindowEnd),
      appliedLayers,
      appliedSnapshotId,
      statutoryOverrideApplied,
      raw: merged,
    };
  }

  async materializeDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord> {
    return this.attendanceRepo.upsertSavedDailySchedule(input);
  }
}
