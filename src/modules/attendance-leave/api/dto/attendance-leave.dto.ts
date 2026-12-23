import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { PunchSourceKey } from '../../data-access/interfaces/attendance.repository.interface';
import type { AttendanceModeKey } from '../../services/constants/statutory-attendance.constants';

const PUNCH_SOURCES = [
  'DEVICE_WS',
  'ADMS',
  'TCP',
  'PWA',
  'QR',
  'TELEGRAM',
  'MANUAL_ADJUSTED',
] as const;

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
  source!: PunchSourceKey;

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

  @ApiPropertyOptional({ example: 11.5564 })
  latitude?: number;

  @ApiPropertyOptional({ example: 104.9282 })
  longitude?: number;

  @ApiPropertyOptional()
  accuracyMeters?: number;

  @ApiPropertyOptional()
  clockSkewSeconds?: number;
}

export class OfflinePunchSyncItemDto {
  @ApiProperty({ format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ format: 'uuid' })
  branchId!: string;

  @ApiProperty({ example: '2026-12-24T01:00:00.000Z' })
  punchedAt!: string;

  @ApiProperty({ enum: PUNCH_SOURCES })
  source!: PunchSourceKey;

  @ApiProperty({ example: 'dexie-01941234-abcd-7000-8000-000000000001' })
  clientRequestId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  shiftId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  dailySchedId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  deviceId?: string;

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

  @ApiProperty({ example: { mon: true, tue: true, wed: true, thu: true, fri: true, sat: true, sun: false } })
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

  @ApiPropertyOptional({ example: 1, description: '3-tier sick leave month tier (1=100%, 2-3=60%, 4+=0%)' })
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

export class AttendanceModeResponseDto {
  @ApiProperty({ enum: ATTENDANCE_MODE_LIST })
  mode!: AttendanceModeKey;

  @ApiProperty()
  enabledInR1!: boolean;

  @ApiProperty()
  description!: string;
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
