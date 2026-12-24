import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type {
  FsmStateKey,
  LeaveStatusKey,
  PunchSourceKey,
} from '../../data-access/interfaces/attendance.repository.interface';
import type { AttendanceModeKey } from '../../services/constants/statutory-attendance.constants';
import type { HolidayClashCase } from '../../services/sub-modules/holiday-calendar-clash.service';

/**
 * Legacy push-polling protocol is intentionally excluded from REST DTOs (L1).
 * Devices connect via 'DEVICE_WS' or 'TCP'.
 */
export const PUNCH_SOURCES = [
  'DEVICE_WS',
  'TCP',
  'PWA',
  'QR',
  'TELEGRAM',
  'MANUAL_ADJUSTED',
] as const;

export type RestPunchSourceKey = (typeof PUNCH_SOURCES)[number];

const ATTENDANCE_MODE_LIST = [
  'FIXED_SHIFT',
  'MULTI_SEGMENT_SPLIT',
  'CROSS_DAY_CONTINUOUS',
  'OPEN_FLEX_HOURS',
  'SINGLE_SCAN_PRESENCE',
  'N_SCAN_PRESENCE',
  'AUTO_MATCH_SHIFT_POOL',
  'EXEMPT_AUTO_PRESENT',
] as const;

const FSM_STATES = [
  'CHECKED_IN',
  'MEAL_BREAK_OUT',
  'MEAL_BREAK_IN',
  'CHECKED_OUT',
  'OVERTIME_OUT',
] as const;

const LEAVE_STATUSES = [
  'DRAFT',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
] as const;

const HOLIDAY_CLASH_CASES = [
  'WEEKDAY_NORMAL',
  'SATURDAY_HALF_REST',
  'SUNDAY_FULL_REST',
  'CONSECUTIVE_HOLIDAY_BRIDGE',
  'OVERLAPPING_ANNUAL_LEAVE',
  'REST_DAY_SWAP',
  'TENANT_CUSTOM_OVERRIDE',
] as const;

const HOLIDAY_COMPENSATION_ACTIONS = [
  'NONE',
  'ROLL_TO_NEXT_WORKDAY',
  'RESTORE_LEAVE_DAY',
  'GRANT_COMP_OFF',
  'MANUAL_REVIEW',
] as const;

/**
 * RFC 9457 Problem Details error DTOs for Swagger/OpenAPI.
 */
export class ProblemDetailsErrorDto {
  @ApiPropertyOptional({ nullable: true })
  field?: string;

  @ApiPropertyOptional({ nullable: true })
  code?: string;

  @ApiProperty()
  message!: string;
}

export class ProblemDetailsDto {
  @ApiProperty({ example: 'https://docs.nexhr.io/problems/http-403' })
  type!: string;

  @ApiProperty({ example: 'FORBIDDEN' })
  title!: string;

  @ApiProperty({ example: 403 })
  status!: number;

  @ApiProperty({ example: 'Access denied.' })
  detail!: string;

  @ApiProperty({ example: '/api/v1/attendance/punches' })
  instance!: string;

  @ApiPropertyOptional({ type: [ProblemDetailsErrorDto], nullable: true })
  errors?: ProblemDetailsErrorDto[];
}

/**
 * Request DTOs strictly omit caller-supplied tenantId / actorUserId.
 * Always bound server-side via @CurrentTenant() / @CurrentUser().
 */

export class IngestPunchDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: '2026-12-24T01:00:00.000Z' })
  punchedAt!: string;

  @ApiProperty({ enum: PUNCH_SOURCES })
  source!: RestPunchSourceKey;

  @ApiProperty({ example: '01941234-abcd-7000-8000-000000000001' })
  idempotencyKey!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  shiftId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  dailySchedId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  deviceId?: string;

  @ApiPropertyOptional({ example: 'cli-req-001' })
  clientRequestId?: string;

  @ApiPropertyOptional({ example: '482913', description: 'Required when source is QR (±1 step 15s TOTP)' })
  qrToken?: string;

  @ApiPropertyOptional({ example: 11.5564 })
  latitude?: number;

  @ApiPropertyOptional({ example: 104.9282 })
  longitude?: number;

  @ApiPropertyOptional()
  accuracyMeters?: number;

  @ApiPropertyOptional()
  clockSkewSeconds?: number;

  @ApiPropertyOptional()
  mockLocationDetected?: boolean;

  @ApiPropertyOptional()
  hasSelfie?: boolean;
}

export class OfflinePunchSyncItemDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: '2026-12-24T01:00:00.000Z' })
  punchedAt!: string;

  @ApiProperty({ enum: PUNCH_SOURCES })
  source!: RestPunchSourceKey;

  @ApiProperty({ example: 'dexie-01941234-abcd-7000-8000-000000000001' })
  clientRequestId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  shiftId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  dailySchedId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  deviceId?: string;

  @ApiPropertyOptional({ example: '482913' })
  qrToken?: string;

  @ApiPropertyOptional({ example: 11.5564 })
  latitude?: number;

  @ApiPropertyOptional({ example: 104.9282 })
  longitude?: number;

  @ApiPropertyOptional()
  accuracyMeters?: number;

  @ApiPropertyOptional()
  clockSkewSeconds?: number;
}

export class OfflinePunchSyncBatchDto {
  @ApiProperty({ type: [OfflinePunchSyncItemDto] })
  punches!: OfflinePunchSyncItemDto[];
}

export class SplitOtPreviewDto {
  @ApiProperty({ example: '2026-12-23T15:00:00.000Z' })
  shiftStartAt!: string;

  @ApiProperty({ example: '2026-12-23T23:00:00.000Z' })
  shiftEndAt!: string;

  @ApiProperty({ example: 480 })
  scheduledMinutes!: number;

  @ApiPropertyOptional({ default: false })
  isRestDay?: boolean;

  @ApiPropertyOptional({ default: false })
  isPublicHoliday?: boolean;

  @ApiPropertyOptional({ example: 420 })
  timezoneOffsetMinutes?: number;
}

export class CreateShiftTemplateDto {
  @ApiPropertyOptional({ format: 'uuid' })
  branchId?: string;

  @ApiProperty({ example: 'Morning Shift' })
  shiftName!: string;

  @ApiPropertyOptional({ example: '08:00' })
  startTime?: string;

  @ApiPropertyOptional({ example: '17:00' })
  endTime?: string;

  @ApiPropertyOptional({ default: 0 })
  endDayOffset?: number;

  @ApiPropertyOptional({ example: 480 })
  durationMinutes?: number;

  @ApiPropertyOptional({ default: false })
  crossesMidnight?: boolean;

  @ApiPropertyOptional({ default: 60 })
  breakMinutes?: number;

  @ApiPropertyOptional({ default: false })
  breakPaid?: boolean;

  @ApiPropertyOptional({ default: 15 })
  graceMinutes?: number;

  @ApiPropertyOptional({ default: 5 })
  roundingMinutes?: number;

  @ApiPropertyOptional({ default: 100 })
  priority?: number;

  @ApiProperty({
    example: {
      mon: true,
      tue: true,
      wed: true,
      thu: true,
      fri: true,
      sat: true,
      sun: false,
    },
  })
  weeklyPatternJson!: Record<string, unknown>;
}

export class UpsertDailyScheduleDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ example: '2026-12-24' })
  workDate!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  shiftId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  holidayId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  dutyInstanceId?: string;

  @ApiProperty({ enum: ATTENDANCE_MODE_LIST })
  attendanceMode!: AttendanceModeKey;

  @ApiProperty({ example: { startTime: '08:00', endTime: '17:00' } })
  resolvedShiftSnap!: Record<string, unknown>;

  @ApiProperty({ default: false })
  isNight2205!: boolean;
}

export class CreateHolidayDto {
  @ApiProperty({ example: '2026-04-14' })
  officialKhDate!: string;

  @ApiProperty({ example: 'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ' })
  holidayNameKh!: string;

  @ApiProperty({ example: 'Khmer New Year' })
  holidayNameEn!: string;

  @ApiPropertyOptional({ example: 'FOLLOW', default: 'FOLLOW' })
  calendarMode?: string;

  @ApiPropertyOptional({ example: 2026 })
  year?: number;

  @ApiPropertyOptional({ default: false })
  isAnnualLeaveOverlap?: boolean;

  @ApiPropertyOptional({ default: false })
  isConsecutiveHoliday?: boolean;

  @ApiPropertyOptional({ default: false })
  hasRestDaySwap?: boolean;

  @ApiPropertyOptional({ default: false })
  isCustomTenantOverride?: boolean;

  @ApiPropertyOptional({ type: [Number], example: [0] })
  weekendRestDayIndexes?: number[];
}

export class CreateLeaveRequestDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  leaveTypeId?: string;

  @ApiProperty({ example: 'AL' })
  leaveType!: string;

  @ApiProperty({ example: '2026-12-25T00:00:00.000Z' })
  startDate!: string;

  @ApiProperty({ example: '2026-12-26T23:59:59.000Z' })
  endDate!: string;

  @ApiProperty({ example: '2.00' })
  totalDays!: string;

  @ApiPropertyOptional({
    example: 1,
    description:
      '3-tier sick leave month tier (1=100%, 2-3=60%, 4+=0%); auto-computed server-side for sick leave.',
  })
  sickMonthTier?: number;

  @ApiPropertyOptional({ example: 'Family visit' })
  reason?: string;
}

export class LeaveDecisionDto {
  @ApiPropertyOptional({ example: 'Approved per team coverage plan' })
  comment?: string;
}

export class LeaveOverlapCheckDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ example: '2026-12-25T00:00:00.000Z' })
  startDate!: string;

  @ApiProperty({ example: '2026-12-27T00:00:00.000Z' })
  endDate!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  excludeLeaveId?: string;
}

// ---------------------------------------------------------------------------
// Typed Response DTOs (Zero untyped 2xx, explicit nullable @ApiProperty)
// ---------------------------------------------------------------------------

export class AttendanceModeResponseDto {
  @ApiProperty({ enum: ATTENDANCE_MODE_LIST })
  mode!: AttendanceModeKey;

  @ApiProperty()
  enabledInR1!: boolean;

  @ApiProperty()
  description!: string;
}

export class AttendancePunchResponseDto {
  @ApiProperty({ format: 'uuid' })
  punchId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  punchedAt!: Date;

  @ApiProperty({ enum: PUNCH_SOURCES })
  source!: PunchSourceKey;

  @ApiProperty({ enum: FSM_STATES, nullable: true })
  fsmState!: FsmStateKey | null;

  @ApiProperty()
  geofenceValid!: boolean;

  @ApiProperty()
  debounced!: boolean;

  @ApiProperty()
  overtimeMinutes!: number;

  @ApiProperty()
  nightMinutes2205!: number;

  @ApiProperty()
  riskScore!: number;

  @ApiProperty({ type: String, nullable: true })
  clientRequestId!: string | null;

  @ApiProperty()
  idempotencyKey!: string;
}

export class IngestPunchResponseDto {
  @ApiProperty({ type: AttendancePunchResponseDto })
  punch!: AttendancePunchResponseDto;

  @ApiProperty()
  deduplicated!: boolean;
}

export class OfflinePunchSyncItemResultDto {
  @ApiProperty()
  clientRequestId!: string;

  @ApiProperty()
  accepted!: boolean;

  @ApiProperty()
  deduplicated!: boolean;

  @ApiPropertyOptional({ type: AttendancePunchResponseDto, nullable: true })
  punch?: AttendancePunchResponseDto;

  @ApiPropertyOptional({ type: String, nullable: true })
  error?: string;
}

export class OfflinePunchSyncBatchResponseDto {
  @ApiProperty()
  total!: number;

  @ApiProperty()
  acceptedCount!: number;

  @ApiProperty()
  deduplicatedCount!: number;

  @ApiProperty()
  rejectedCount!: number;

  @ApiProperty({ type: [OfflinePunchSyncItemResultDto] })
  results!: OfflinePunchSyncItemResultDto[];
}

export class QrTokenResponseDto {
  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: '482913' })
  token!: string;

  @ApiProperty({ example: 15 })
  rotationSeconds!: number;

  @ApiProperty()
  periodStart!: string;

  @ApiProperty()
  expiresAt!: string;

  @ApiProperty({ example: 11 })
  remainingSeconds!: number;
}

export class SplitOtPreviewResponseDto {
  @ApiProperty()
  totalMinutes!: number;

  @ApiProperty()
  preMidnightMinutes!: number;

  @ApiProperty()
  postMidnightMinutes!: number;

  @ApiProperty()
  nightMinutes2205!: number;

  @ApiProperty()
  daytimeMinutes!: number;

  @ApiProperty()
  overtimeMinutes!: number;

  @ApiProperty()
  nightOvertimeMinutes!: number;

  @ApiProperty()
  dayOvertimeMinutes!: number;

  @ApiProperty({ example: 1.3 })
  applicableNormalNightMultiplier!: number;

  @ApiProperty({ example: 1.5 })
  applicableOtMultiplier!: number;

  @ApiProperty({ example: 'Cambodia Labor Law Art. 144 (22:00-05:00)' })
  legalWindowRef!: string;
}

export class DailyAttendanceSummaryResponseDto {
  @ApiProperty({ format: 'uuid' })
  summaryId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  workDate!: Date;

  @ApiProperty()
  version!: number;

  @ApiProperty()
  status!: string;

  @ApiProperty({ enum: ATTENDANCE_MODE_LIST })
  attendanceMode!: AttendanceModeKey;

  @ApiProperty()
  scanCount!: number;

  @ApiProperty({ example: '1.00' })
  presentDayFraction!: string;

  @ApiProperty()
  halfDayFlag!: boolean;

  @ApiProperty({ example: '0.00' })
  absentDayFraction!: string;

  @ApiProperty({ example: '0.00' })
  leaveDayFraction!: string;

  @ApiProperty({ type: Number, nullable: true })
  workedMinutes!: number | null;

  @ApiProperty()
  dayNormalMinutes!: number;

  @ApiProperty()
  night2205NormalMinutes!: number;

  @ApiProperty()
  dayOtMinutes!: number;

  @ApiProperty()
  nightOt2205Minutes!: number;

  @ApiProperty()
  lateMinutes!: number;

  @ApiProperty()
  earlyLeaveMinutes!: number;
}

export class AttendanceExceptionResponseDto {
  @ApiProperty({ format: 'uuid' })
  exceptionId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  employeeId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  rawLogId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  workDate!: Date;

  @ApiProperty()
  exceptionType!: string;

  @ApiProperty({ type: Object })
  detailsJson!: Record<string, unknown>;

  @ApiProperty()
  status!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class ShiftScheduleTemplateResponseDto {
  @ApiProperty({ format: 'uuid' })
  shiftId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;

  @ApiProperty()
  shiftName!: string;

  @ApiProperty({ type: String, nullable: true })
  startTime!: string | null;

  @ApiProperty({ type: String, nullable: true })
  endTime!: string | null;

  @ApiProperty()
  endDayOffset!: number;

  @ApiProperty({ type: Number, nullable: true })
  durationMinutes!: number | null;

  @ApiProperty()
  crossesMidnight!: boolean;

  @ApiProperty()
  breakMinutes!: number;

  @ApiProperty()
  breakPaid!: boolean;

  @ApiProperty()
  graceMinutes!: number;

  @ApiProperty()
  roundingMinutes!: number;

  @ApiProperty()
  priority!: number;

  @ApiProperty({ type: Object })
  weeklyPatternJson!: Record<string, unknown>;
}

export class SavedDailyScheduleResponseDto {
  @ApiProperty({ format: 'uuid' })
  dailySchedId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  shiftId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  workDate!: Date;

  @ApiProperty({ enum: ATTENDANCE_MODE_LIST })
  attendanceMode!: AttendanceModeKey;

  @ApiProperty({ type: Object })
  resolvedShiftSnap!: Record<string, unknown>;

  @ApiProperty()
  isNight2205!: boolean;

  @ApiProperty()
  isLocked!: boolean;
}

export class HolidayClashResolutionDto {
  @ApiProperty({ enum: HOLIDAY_CLASH_CASES })
  clashCase!: HolidayClashCase;

  @ApiProperty({ type: String, format: 'date-time' })
  originalDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  observedDate!: Date;

  @ApiProperty({ enum: HOLIDAY_COMPENSATION_ACTIONS })
  compensationAction!: string;
}

export class HolidayCalendarResponseDto {
  @ApiProperty({ format: 'uuid' })
  holidayId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  officialKhDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  observedDate!: Date;

  @ApiProperty()
  holidayNameKh!: string;

  @ApiProperty()
  holidayNameEn!: string;

  @ApiProperty()
  calendarMode!: string;

  @ApiProperty({ type: Object })
  clashRules!: Record<string, unknown>;

  @ApiProperty()
  year!: number;
}

export class CreateHolidayResponseDto extends HolidayCalendarResponseDto {
  @ApiProperty({ type: HolidayClashResolutionDto })
  clashResolution!: HolidayClashResolutionDto;
}

export class LeaveTypeResponseDto {
  @ApiProperty({ format: 'uuid' })
  leaveTypeId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  nameEn!: string;

  @ApiProperty()
  nameKh!: string;

  @ApiProperty()
  isPaid!: boolean;

  @ApiProperty()
  annualQuotaDays!: string;

  @ApiProperty()
  requiresDoc!: boolean;

  @ApiProperty()
  isStatutory!: boolean;
}

export class LeaveBalanceResponseDto {
  @ApiProperty({ format: 'uuid' })
  balanceId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, nullable: true })
  employeeCode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  employeeNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  employeeNameKh!: string | null;

  @ApiProperty({ format: 'uuid' })
  leaveTypeId!: string;

  @ApiProperty({ type: String, nullable: true })
  leaveTypeCode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  leaveTypeNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  leaveTypeNameKh!: string | null;

  @ApiProperty()
  year!: number;

  @ApiProperty()
  openingDays!: string;

  @ApiProperty()
  accruedDays!: string;

  @ApiProperty()
  usedDays!: string;

  @ApiProperty()
  carriedDays!: string;

  @ApiProperty()
  remainingDays!: string;
}

export class LeaveRequestResponseDto {
  @ApiProperty({ format: 'uuid' })
  leaveId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  leaveTypeId!: string | null;

  @ApiProperty()
  leaveType!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  startDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  endDate!: Date;

  @ApiProperty()
  totalDays!: string;

  @ApiProperty({ type: Number, nullable: true })
  sickMonthTier!: number | null;

  @ApiProperty({ enum: LEAVE_STATUSES })
  status!: LeaveStatusKey;

  @ApiProperty({ type: String, nullable: true })
  reason!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class ApproveLeaveRequestResponseDto {
  @ApiProperty({ type: LeaveRequestResponseDto })
  leave!: LeaveRequestResponseDto;

  @ApiProperty({ type: String, nullable: true })
  deductedRemainingDays!: string | null;

  @ApiProperty()
  auditAction!: string;
}

export class OverlappingLeaveResponseDto {
  @ApiProperty({ format: 'uuid' })
  leaveId!: string;

  @ApiProperty()
  leaveType!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  startDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  endDate!: Date;

  @ApiProperty({ enum: LEAVE_STATUSES })
  status!: LeaveStatusKey;
}

export class LeaveEntitlementResponseDto {
  @ApiProperty()
  annualEntitlementDays!: number;

  @ApiProperty()
  seniorityBonusDays!: number;

  @ApiProperty()
  monthlyAccrualDays!: number;

  @ApiProperty()
  maternityDays!: number;

  @ApiProperty()
  nursingBreakMinutesPerDay!: number;
}
