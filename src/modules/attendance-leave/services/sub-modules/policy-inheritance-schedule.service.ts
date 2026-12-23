import { Inject, Injectable } from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type IAttendanceRepository,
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
    const records = await this.attendanceRepo.resolvePolicyHierarchy(query);
    return this.mergePolicyLayers(records);
  }

  mergePolicyLayers(
    records: PolicyOverrideRecord[],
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

    const appliedLayers: PolicyLayerScopeKey[] = [];
    for (const rec of sorted) {
      appliedLayers.push(rec.layerScope);
      Object.assign(merged, rec.overrideRulesJson);
    }

    return {
      attendanceMode: merged.attendanceMode as AttendanceModeKey,
      graceMinutes: Number(merged.graceMinutes),
      roundingMinutes: Number(merged.roundingMinutes),
      debounceSeconds: Number(merged.debounceSeconds),
      nightWindowStart: String(merged.nightWindowStart),
      nightWindowEnd: String(merged.nightWindowEnd),
      appliedLayers,
      raw: merged,
    };
  }

  async materializeDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord> {
    return this.attendanceRepo.upsertSavedDailySchedule(input);
  }
}
