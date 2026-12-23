import type { AttendanceModeKey } from '../../services/constants/statutory-attendance.constants';

export const ATTENDANCE_REPOSITORY = Symbol('ATTENDANCE_REPOSITORY');

export type PolicyLayerScopeKey = 'COMPANY' | 'BRANCH' | 'DEPT' | 'EMPLOYEE';

export type PunchSourceKey =
  | 'DEVICE_WS'
  | 'ADMS'
  | 'TCP'
  | 'PWA'
  | 'QR'
  | 'TELEGRAM'
  | 'MANUAL_ADJUSTED';

export type FsmStateKey =
  | 'CHECKED_IN'
  | 'MEAL_BREAK_OUT'
  | 'MEAL_BREAK_IN'
  | 'CHECKED_OUT'
  | 'OVERTIME_OUT';

export type LeaveStatusKey =
  | 'DRAFT'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED';

export interface PolicyOverrideRecord {
  overrideId: string;
  tenantId: string;
  layerScope: PolicyLayerScopeKey;
  branchId: string | null;
  departmentId: string | null;
  employeeId: string | null;
  overrideRulesJson: Record<string, unknown>;
  effectivePolicy: Record<string, unknown> | null;
  validFrom: Date;
  validTo: Date | null;
  status: string;
}

export interface PolicyHierarchyQuery {
  tenantId: string;
  branchId?: string | null;
  departmentId?: string | null;
  employeeId?: string | null;
  asOfDate: Date;
}

export interface SavedDailyScheduleInput {
  tenantId: string;
  employeeId: string;
  workDate: Date;
  shiftId?: string | null;
  holidayId?: string | null;
  dutyInstanceId?: string | null;
  attendanceMode: AttendanceModeKey;
  resolvedShiftSnap: Record<string, unknown>;
  isNight2205: boolean;
  isLocked?: boolean;
  lockedByUserId?: string | null;
}

export interface SavedDailyScheduleRecord {
  dailySchedId: string;
  tenantId: string;
  employeeId: string;
  workDate: Date;
  attendanceMode: AttendanceModeKey;
  resolvedShiftSnap: Record<string, unknown>;
  isNight2205: boolean;
  isLocked: boolean;
}

export interface AppendPunchInput {
  tenantId: string;
  employeeId: string;
  branchId: string;
  shiftId?: string | null;
  dailySchedId?: string | null;
  deviceId?: string | null;
  rawLogId?: string | null;
  punchedAt: Date;
  clockSkewSeconds?: number;
  source: PunchSourceKey;
  geofenceValid?: boolean;
  debounced?: boolean;
  accuracyMeters?: number | null;
  fsmState?: FsmStateKey | null;
  overtimeMinutes?: number;
  nightMinutes2205?: number;
  riskScore?: number;
  selfieObjectKey?: string | null;
  clientRequestId?: string | null;
  idempotencyKey: string;
}

export interface AttendancePunchRecord {
  punchId: string;
  tenantId: string;
  employeeId: string;
  branchId: string;
  punchedAt: Date;
  source: PunchSourceKey;
  fsmState: FsmStateKey | null;
  geofenceValid: boolean;
  debounced: boolean;
  overtimeMinutes: number;
  nightMinutes2205: number;
  riskScore: number;
  idempotencyKey: string;
}

export interface AppendPunchResult {
  punch: AttendancePunchRecord;
  deduplicated: boolean;
}

export interface LeaveOverlapQuery {
  tenantId: string;
  employeeId: string;
  startDate: Date;
  endDate: Date;
  excludeLeaveId?: string;
}

export interface OverlappingLeaveRecord {
  leaveId: string;
  leaveType: string;
  startDate: Date;
  endDate: Date;
  status: LeaveStatusKey;
}

export interface DeductLeaveBalanceInput {
  tenantId: string;
  employeeId: string;
  leaveTypeId: string;
  year: number;
  daysToDeduct: string;
}

export interface LeaveBalanceDeductionResult {
  balanceId: string;
  employeeId: string;
  leaveTypeId: string;
  year: number;
  remainingDays: string;
}

export interface HolidayCalendarRecord {
  holidayId: string;
  tenantId: string;
  officialKhDate: Date;
  observedDate: Date;
  holidayNameKh: string;
  holidayNameEn: string;
  calendarMode: string;
  clashRules: Record<string, unknown>;
  year: number;
}

/**
 * Layer 3 -> Layer 4 Repository Contract for Attendance & Leave.
 * Implementations live exclusively in `data-access/prisma/`.
 */
export interface IAttendanceRepository {
  resolvePolicyHierarchy(
    query: PolicyHierarchyQuery,
  ): Promise<PolicyOverrideRecord[]>;

  upsertSavedDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord>;

  appendPunchWithIdempotency(
    input: AppendPunchInput,
  ): Promise<AppendPunchResult>;

  findOverlappingLeaveGiST(
    query: LeaveOverlapQuery,
  ): Promise<OverlappingLeaveRecord[]>;

  deductLeaveBalanceAtomic(
    input: DeductLeaveBalanceInput,
  ): Promise<LeaveBalanceDeductionResult>;

  findHolidayCalendar(
    tenantId: string,
    year: number,
  ): Promise<HolidayCalendarRecord[]>;
}
