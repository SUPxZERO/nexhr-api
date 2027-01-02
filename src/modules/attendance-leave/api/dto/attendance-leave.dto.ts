import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateIf,
  ValidateNested,
  type ValidationArguments,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { z } from 'zod';
import { MAX_BULK_ITEMS } from '../../../../common/dto/bulk-action.dto';
import { createListEnvelopeDto } from '../../../../common/dto/list-query.dto';
import {
  ProblemDetailsDto,
  ProblemDetailsErrorDto,
} from '../../../../common/dto/problem-details.dto';
import {
  MAX_SPREADSHEET_BASE64_LENGTH,
  MAX_SPREADSHEET_FILENAME_LENGTH,
} from '../../../../common/dto/spreadsheet-io.dto';
import { UUID_REGEX } from '../../../../common/utils/uuid.util';
import type {
  ExceptionResolutionAction,
  FsmStateKey,
  LeaveStatusKey,
  PunchDirectionKey,
  PunchSourceKey,
} from '../../data-access/interfaces/attendance.repository.interface';
import type { AttendanceModeKey } from '../../services/constants/statutory-attendance.constants';
import { MAX_SPLIT_OT_SHIFT_MINUTES } from '../../services/sub-modules/cross-midnight-split-ot.service';
import type { HolidayClashCase } from '../../services/sub-modules/holiday-calendar-clash.service';

export { ProblemDetailsDto, ProblemDetailsErrorDto };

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

export const PUNCH_DIRECTIONS = ['IN', 'OUT', 'AUTO'] as const;

export const EXCEPTION_RESOLUTION_ACTIONS = ['APPROVE', 'REJECT'] as const;

export const LEAVE_BULK_DECISIONS = ['APPROVE', 'REJECT'] as const;
export type LeaveBulkDecisionKey = (typeof LEAVE_BULK_DECISIONS)[number];

export const HOLIDAY_IMPORT_ROW_ACTIONS = [
  'CREATE',
  'UPDATE',
  'INVALID',
] as const;
export type HolidayImportRowAction =
  (typeof HOLIDAY_IMPORT_ROW_ACTIONS)[number];

export const MAX_HOLIDAY_IMPORT_CSV_BYTES = 500_000;
export const MAX_HOLIDAY_IMPORT_ROWS = 500;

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

const HOLIDAY_CALENDAR_MODES = ['FOLLOW', 'MIX', 'OWN'] as const;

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

const POSITIVE_LEAVE_DAYS_REGEX = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/;

const STRICT_ISO_DATE_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})?)?$/;

const DANGEROUS_PROTOTYPE_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

/**
 * Strictly validates ISO-8601 calendar dates/timestamps and rejects silent
 * JS Date rollovers such as `2026-02-31`, `2026-02-29`, or `2026-04-31`.
 */
export function isValidStrictIsoDate(val: string): boolean {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  const match = STRICT_ISO_DATE_REGEX.exec(trimmed);
  if (!match) return false;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }

  const calCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calCheck.getUTCFullYear() !== year ||
    calCheck.getUTCMonth() !== month - 1 ||
    calCheck.getUTCDate() !== day
  ) {
    return false;
  }

  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = match[6] !== undefined ? Number(match[6]) : 0;
    if (
      hour < 0 ||
      hour > 23 ||
      minute < 0 ||
      minute > 59 ||
      second < 0 ||
      second > 59
    ) {
      return false;
    }
  }

  if (match[8] && match[8] !== 'Z') {
    const tzHour = Number(match[8].slice(1, 3));
    const tzMin = Number(match[8].slice(4, 6));
    if (tzHour > 23 || tzMin > 59) return false;
  }

  return Number.isFinite(Date.parse(trimmed));
}

export function hasPrototypePollutionKey(value: unknown, depth = 0): boolean {
  if (depth > 10 || value === null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasPrototypePollutionKey(item, depth + 1));
  }
  for (const key of Object.getOwnPropertyNames(
    value as Record<string, unknown>,
  )) {
    if (DANGEROUS_PROTOTYPE_KEYS.has(key)) {
      return true;
    }
    if (
      hasPrototypePollutionKey(
        (value as Record<string, unknown>)[key],
        depth + 1,
      )
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Custom class-validator constraints (S5-03 DoS & Leave Invariants)
// ---------------------------------------------------------------------------

@ValidatorConstraint({ name: 'StrictIsoDateConstraint', async: false })
export class StrictIsoDateConstraint implements ValidatorConstraintInterface {
  validate(val: unknown): boolean {
    return typeof val === 'string' && isValidStrictIsoDate(val);
  }

  defaultMessage(): string {
    return 'Date must be a valid ISO-8601 calendar date/time (no invalid days such as 2026-02-31).';
  }
}

@ValidatorConstraint({ name: 'NoPrototypeKeysConstraint', async: false })
export class NoPrototypeKeysConstraint implements ValidatorConstraintInterface {
  validate(val: unknown): boolean {
    return (
      val !== null &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      !hasPrototypePollutionKey(val)
    );
  }

  defaultMessage(): string {
    return 'JSON object must not contain prototype-pollution keys (__proto__, constructor, prototype).';
  }
}

@ValidatorConstraint({ name: 'MaxShiftDurationConstraint', async: false })
export class MaxShiftDurationConstraint implements ValidatorConstraintInterface {
  validate(shiftEndAt: unknown, args: ValidationArguments): boolean {
    if (typeof shiftEndAt !== 'string' || !isValidStrictIsoDate(shiftEndAt)) {
      return false;
    }
    const obj = args.object as { shiftStartAt?: unknown };
    if (
      typeof obj.shiftStartAt !== 'string' ||
      !isValidStrictIsoDate(obj.shiftStartAt)
    ) {
      return false;
    }
    const startMs = Date.parse(obj.shiftStartAt);
    const endMs = Date.parse(shiftEndAt);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return false;
    if (endMs < startMs) return false;
    const durationMin = Math.round((endMs - startMs) / 60000);
    return durationMin <= MAX_SPLIT_OT_SHIFT_MINUTES;
  }

  defaultMessage(): string {
    return `shiftEndAt must be >= shiftStartAt and shift duration must not exceed ${MAX_SPLIT_OT_SHIFT_MINUTES} minutes (48h).`;
  }
}

@ValidatorConstraint({ name: 'EndDateAfterStartDateConstraint', async: false })
export class EndDateAfterStartDateConstraint
  implements ValidatorConstraintInterface
{
  validate(endDate: unknown, args: ValidationArguments): boolean {
    if (typeof endDate !== 'string' || !isValidStrictIsoDate(endDate)) {
      return false;
    }
    const obj = args.object as { startDate?: unknown };
    if (
      typeof obj.startDate !== 'string' ||
      !isValidStrictIsoDate(obj.startDate)
    ) {
      return false;
    }
    const startMs = Date.parse(obj.startDate);
    const endMs = Date.parse(endDate);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return false;
    return endMs >= startMs;
  }

  defaultMessage(): string {
    return 'endDate must be on or after startDate.';
  }
}

@ValidatorConstraint({ name: 'PositiveLeaveDaysConstraint', async: false })
export class PositiveLeaveDaysConstraint
  implements ValidatorConstraintInterface
{
  validate(totalDays: unknown): boolean {
    if (typeof totalDays !== 'string') return false;
    const trimmed = totalDays.trim();
    if (!POSITIVE_LEAVE_DAYS_REGEX.test(trimmed)) return false;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && parsed > 0 && parsed <= 366;
  }

  defaultMessage(): string {
    return 'totalDays must be a positive decimal string > 0 and <= 366.';
  }
}

// ---------------------------------------------------------------------------
// Strict Zod Schemas (Defense-in-Depth Runtime Bounds)
// ---------------------------------------------------------------------------

const isoTimestampSchema = z
  .string()
  .min(1)
  .refine((val) => isValidStrictIsoDate(val), {
    message:
      'Invalid ISO-8601 calendar date/time string (e.g. 2026-02-31 is rejected).',
  });

const safeJsonObjectSchema = z
  .custom<Record<string, unknown>>(
    (val) =>
      val !== null &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      !hasPrototypePollutionKey(val),
    {
      message:
        'JSON object must be a plain object and must not contain prototype-pollution keys (__proto__, constructor, prototype).',
    },
  );

export const ingestPunchSchema = z
  .object({
    employeeId: z.string().uuid(),
    branchId: z.string().uuid(),
    punchedAt: isoTimestampSchema,
    source: z.enum(PUNCH_SOURCES),
    idempotencyKey: z.string().trim().min(1).max(128),
    direction: z.enum(PUNCH_DIRECTIONS).optional(),
    shiftId: z.string().uuid().optional(),
    dailySchedId: z.string().uuid().optional(),
    deviceId: z.string().uuid().optional(),
    clientRequestId: z.string().trim().min(1).max(128).optional(),
    qrToken: z.string().trim().max(64).optional(),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
    accuracyMeters: z.number().finite().min(0).max(100_000).optional(),
    clockSkewSeconds: z.number().finite().min(-604_800).max(604_800).optional(),
    mockLocationDetected: z.boolean().optional(),
    hasSelfie: z.boolean().optional(),
  })
  .strict();

export const offlinePunchSyncItemSchema = z
  .object({
    employeeId: z.string().uuid(),
    branchId: z.string().uuid(),
    punchedAt: isoTimestampSchema,
    source: z.enum(PUNCH_SOURCES),
    clientRequestId: z.string().trim().min(1).max(128),
    direction: z.enum(PUNCH_DIRECTIONS).optional(),
    shiftId: z.string().uuid().optional(),
    dailySchedId: z.string().uuid().optional(),
    deviceId: z.string().uuid().optional(),
    qrToken: z.string().trim().max(64).optional(),
    latitude: z.number().finite().min(-90).max(90).optional(),
    longitude: z.number().finite().min(-180).max(180).optional(),
    accuracyMeters: z.number().finite().min(0).max(100_000).optional(),
    clockSkewSeconds: z.number().finite().min(-604_800).max(604_800).optional(),
  })
  .strict();

export const offlinePunchSyncBatchSchema = z
  .object({
    punches: z.array(offlinePunchSyncItemSchema).max(200),
  })
  .strict();

export const splitOtPreviewSchema = z
  .object({
    shiftStartAt: isoTimestampSchema,
    shiftEndAt: isoTimestampSchema,
    scheduledMinutes: z.number().int().min(0).max(MAX_SPLIT_OT_SHIFT_MINUTES),
    isRestDay: z.boolean().optional(),
    isPublicHoliday: z.boolean().optional(),
    timezoneOffsetMinutes: z.number().int().min(-720).max(840).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    const startMs = Date.parse(data.shiftStartAt);
    const endMs = Date.parse(data.shiftEndAt);
    if (endMs < startMs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['shiftEndAt'],
        message: 'shiftEndAt must be on or after shiftStartAt.',
      });
      return;
    }
    const durationMin = Math.round((endMs - startMs) / 60000);
    if (durationMin > MAX_SPLIT_OT_SHIFT_MINUTES) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['shiftEndAt'],
        message: `Shift duration (${durationMin}m) cannot exceed ${MAX_SPLIT_OT_SHIFT_MINUTES} minutes (48h).`,
      });
    }
  });

export const createShiftTemplateSchema = z
  .object({
    branchId: z.string().uuid().optional(),
    shiftName: z.string().trim().min(1).max(128),
    startTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
      .optional(),
    endTime: z
      .string()
      .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
      .optional(),
    endDayOffset: z.number().int().min(0).max(2).optional(),
    durationMinutes: z
      .number()
      .int()
      .min(1)
      .max(MAX_SPLIT_OT_SHIFT_MINUTES)
      .optional(),
    crossesMidnight: z.boolean().optional(),
    breakMinutes: z.number().int().min(0).max(480).optional(),
    breakPaid: z.boolean().optional(),
    graceMinutes: z.number().int().min(0).max(120).optional(),
    roundingMinutes: z.number().int().min(1).max(60).optional(),
    priority: z.number().int().min(0).max(10_000).optional(),
    weeklyPatternJson: safeJsonObjectSchema,
  })
  .strict();

export const upsertDailyScheduleSchema = z
  .object({
    employeeId: z.string().uuid(),
    workDate: isoTimestampSchema,
    shiftId: z.string().uuid().optional(),
    holidayId: z.string().uuid().optional(),
    dutyInstanceId: z.string().uuid().optional(),
    attendanceMode: z.enum(ATTENDANCE_MODE_LIST),
    resolvedShiftSnap: safeJsonObjectSchema,
    isNight2205: z.boolean(),
  })
  .strict();

export const createHolidaySchema = z
  .object({
    branchId: z.string().uuid().nullable().optional(),
    officialKhDate: isoTimestampSchema,
    holidayNameKh: z.string().trim().min(1).max(200),
    holidayNameEn: z.string().trim().min(1).max(200),
    calendarMode: z.enum(HOLIDAY_CALENDAR_MODES).optional(),
    year: z.number().int().min(1970).max(2100).optional(),
    isAnnualLeaveOverlap: z.boolean().optional(),
    isConsecutiveHoliday: z.boolean().optional(),
    hasRestDaySwap: z.boolean().optional(),
    isCustomTenantOverride: z.boolean().optional(),
    weekendRestDayIndexes: z
      .array(z.number().int().min(0).max(6))
      .max(6)
      .refine((days) => new Set(days).size === days.length, {
        message: 'weekendRestDayIndexes must not contain duplicate weekday indexes.',
      })
      .optional(),
  })
  .strict();

export const importHolidaysCsvSchema = z
  .object({
    fileBase64: z
      .string()
      .max(
        MAX_SPREADSHEET_BASE64_LENGTH,
        `Base64 payload cannot exceed ${MAX_SPREADSHEET_BASE64_LENGTH} characters.`,
      )
      .optional(),
    fileName: z
      .string()
      .max(
        MAX_SPREADSHEET_FILENAME_LENGTH,
        `fileName cannot exceed ${MAX_SPREADSHEET_FILENAME_LENGTH} characters.`,
      )
      .optional(),
    csvText: z
      .string()
      .max(
        MAX_HOLIDAY_IMPORT_CSV_BYTES,
        `CSV payload cannot exceed ${MAX_HOLIDAY_IMPORT_CSV_BYTES} characters.`,
      )
      .refine(
        (val) => Buffer.byteLength(val, 'utf8') <= MAX_HOLIDAY_IMPORT_CSV_BYTES,
        `CSV payload cannot exceed ${MAX_HOLIDAY_IMPORT_CSV_BYTES} UTF-8 bytes.`,
      )
      .optional(),
    dryRun: z.boolean().optional(),
  })
  .strict()
  .refine(
    (input) =>
      (typeof input.fileBase64 === 'string' &&
        input.fileBase64.trim().length > 0) ||
      (typeof input.csvText === 'string' && input.csvText.trim().length > 0),
    {
      message:
        'Either fileBase64 (.xlsx/.csv) or csvText must be provided.',
    },
  );

export const bulkDecideLeaveRequestsSchema = z
  .object({
    ids: z
      .array(z.string().regex(UUID_REGEX, 'Each id must be a valid UUID.'))
      .min(1, 'At least one leave request id is required.')
      .max(
        MAX_BULK_ITEMS,
        `At most ${MAX_BULK_ITEMS} leave requests are allowed per bulk request.`,
      )
      .refine(
        (items) =>
          new Set(items.map((id) => id.toLowerCase())).size === items.length,
        { message: 'ids must not contain duplicate UUIDs.' },
      ),
    decision: z.enum(LEAVE_BULK_DECISIONS),
    reason: z.string().max(1000).optional(),
    comment: z.string().max(1000).optional(),
  })
  .strict();

export const createLeaveRequestSchema = z
  .object({
    employeeId: z.string().uuid(),
    leaveTypeId: z.string().uuid().optional(),
    leaveType: z.string().trim().min(1).max(64),
    startDate: isoTimestampSchema,
    endDate: isoTimestampSchema,
    totalDays: z
      .string()
      .trim()
      .regex(POSITIVE_LEAVE_DAYS_REGEX, 'totalDays must be a valid decimal.')
      .refine((v) => {
        const n = Number(v);
        return Number.isFinite(n) && n > 0 && n <= 366;
      }, 'totalDays must be > 0 and <= 366.'),
    sickMonthTier: z.number().int().min(1).max(3).optional(),
    reason: z.string().max(2000).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (Date.parse(data.endDate) < Date.parse(data.startDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'endDate must be on or after startDate.',
      });
    }
  });

export const leaveDecisionSchema = z
  .object({
    comment: z.string().max(1000).optional(),
  })
  .strict();

export const cancelLeaveRequestSchema = z
  .object({
    reason: z.string().max(1000).optional(),
    comment: z.string().max(1000).optional(),
  })
  .strict();

export const leaveOverlapCheckSchema = z
  .object({
    employeeId: z.string().uuid(),
    startDate: isoTimestampSchema,
    endDate: isoTimestampSchema,
    excludeLeaveId: z.string().uuid().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (Date.parse(data.endDate) < Date.parse(data.startDate)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['endDate'],
        message: 'endDate must be on or after startDate.',
      });
    }
  });

export const resolveAttendanceExceptionSchema = z
  .object({
    action: z.enum(EXCEPTION_RESOLUTION_ACTIONS),
    resolutionNote: z.string().trim().min(1).max(1000),
  })
  .strict();

// ---------------------------------------------------------------------------
// Request DTOs (Strictly omit caller-supplied tenantId / actorUserId)
// ---------------------------------------------------------------------------

export class IngestPunchDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ type: String, example: '2026-12-24T01:00:00.000Z' })
  @IsISO8601()
  punchedAt!: string;

  @ApiProperty({ type: String, enum: PUNCH_SOURCES })
  @IsIn(PUNCH_SOURCES)
  source!: RestPunchSourceKey;

  @ApiProperty({
    type: String,
    example: '01941234-abcd-7000-8000-000000000001',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  idempotencyKey!: string;

  @ApiPropertyOptional({ type: String, enum: PUNCH_DIRECTIONS })
  @IsOptional()
  @IsIn(PUNCH_DIRECTIONS)
  direction?: PunchDirectionKey;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  dailySchedId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  deviceId?: string;

  @ApiPropertyOptional({ type: String, example: 'cli-req-001' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  clientRequestId?: string;

  @ApiPropertyOptional({
    type: String,
    example: '482913',
    description: 'Required when source is QR (±1 step 15s TOTP)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  qrToken?: string;

  @ApiPropertyOptional({ type: Number, example: 11.5564 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({ type: Number, example: 104.9282 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100_000)
  accuracyMeters?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-604_800)
  @Max(604_800)
  clockSkewSeconds?: number;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  mockLocationDetected?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  @IsOptional()
  @IsBoolean()
  hasSelfie?: boolean;
}

export class OfflinePunchSyncItemDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  branchId!: string;

  @ApiProperty({ type: String, example: '2026-12-24T01:00:00.000Z' })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  punchedAt!: string;

  @ApiProperty({ type: String, enum: PUNCH_SOURCES })
  @IsIn(PUNCH_SOURCES)
  source!: RestPunchSourceKey;

  @ApiProperty({
    type: String,
    example: 'dexie-01941234-abcd-7000-8000-000000000001',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  clientRequestId!: string;

  @ApiPropertyOptional({ type: String, enum: PUNCH_DIRECTIONS })
  @IsOptional()
  @IsIn(PUNCH_DIRECTIONS)
  direction?: PunchDirectionKey;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  dailySchedId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  deviceId?: string;

  @ApiPropertyOptional({ type: String, example: '482913' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  qrToken?: string;

  @ApiPropertyOptional({ type: Number, example: 11.5564 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-90)
  @Max(90)
  latitude?: number;

  @ApiPropertyOptional({ type: Number, example: 104.9282 })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-180)
  @Max(180)
  longitude?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100_000)
  accuracyMeters?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(-604_800)
  @Max(604_800)
  clockSkewSeconds?: number;
}

export class OfflinePunchSyncBatchDto {
  @ApiProperty({ type: [OfflinePunchSyncItemDto], maxItems: 200 })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => OfflinePunchSyncItemDto)
  punches!: OfflinePunchSyncItemDto[];
}

export class SplitOtPreviewDto {
  @ApiProperty({ type: String, example: '2026-12-23T15:00:00.000Z' })
  @IsISO8601()
  shiftStartAt!: string;

  @ApiProperty({
    type: String,
    example: '2026-12-23T23:00:00.000Z',
    description:
      'Must be >= shiftStartAt and within 2,880 minutes (48h) of shiftStartAt.',
  })
  @IsISO8601()
  @Validate(MaxShiftDurationConstraint)
  shiftEndAt!: string;

  @ApiProperty({ type: Number, example: 480, minimum: 0, maximum: 2880 })
  @IsInt()
  @Min(0)
  @Max(MAX_SPLIT_OT_SHIFT_MINUTES)
  scheduledMinutes!: number;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isRestDay?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isPublicHoliday?: boolean;

  @ApiPropertyOptional({
    type: Number,
    example: 420,
    minimum: -720,
    maximum: 840,
  })
  @IsOptional()
  @IsInt()
  @Min(-720)
  @Max(840)
  timezoneOffsetMinutes?: number;
}

export class CreateShiftTemplateDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiProperty({ type: String, example: 'Morning Shift' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  shiftName!: string;

  @ApiPropertyOptional({ type: String, example: '08:00' })
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
  startTime?: string;

  @ApiPropertyOptional({ type: String, example: '17:00' })
  @IsOptional()
  @IsString()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
  endTime?: string;

  @ApiPropertyOptional({ type: Number, default: 0, minimum: 0, maximum: 2 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2)
  endDayOffset?: number;

  @ApiPropertyOptional({
    type: Number,
    example: 480,
    minimum: 1,
    maximum: 2880,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MAX_SPLIT_OT_SHIFT_MINUTES)
  durationMinutes?: number;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  crossesMidnight?: boolean;

  @ApiPropertyOptional({ type: Number, default: 60, minimum: 0, maximum: 480 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(480)
  breakMinutes?: number;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  breakPaid?: boolean;

  @ApiPropertyOptional({ type: Number, default: 15, minimum: 0, maximum: 120 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  graceMinutes?: number;

  @ApiPropertyOptional({ type: Number, default: 5, minimum: 1, maximum: 60 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(60)
  roundingMinutes?: number;

  @ApiPropertyOptional({
    type: Number,
    default: 100,
    minimum: 0,
    maximum: 10000,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  priority?: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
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
  @IsObject()
  @Validate(NoPrototypeKeysConstraint)
  weeklyPatternJson!: Record<string, unknown>;
}

export class UpsertDailyScheduleDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  employeeId!: string;

  @ApiProperty({ type: String, example: '2026-12-24' })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  workDate!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  shiftId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  holidayId?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  dutyInstanceId?: string;

  @ApiProperty({ type: String, enum: ATTENDANCE_MODE_LIST })
  @IsIn(ATTENDANCE_MODE_LIST)
  attendanceMode!: AttendanceModeKey;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { startTime: '08:00', endTime: '17:00' },
  })
  @IsObject()
  @Validate(NoPrototypeKeysConstraint)
  resolvedShiftSnap!: Record<string, unknown>;

  @ApiProperty({ type: Boolean, default: false })
  @IsBoolean()
  isNight2205!: boolean;
}

export class CreateHolidayDto {
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Optional branch UUID for a per-branch observed holiday override (null/omitted means company-wide).',
  })
  @IsOptional()
  @IsUUID()
  branchId?: string | null;

  @ApiProperty({ type: String, example: '2026-04-14' })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  officialKhDate!: string;

  @ApiProperty({
    type: String,
    example: 'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  holidayNameKh!: string;

  @ApiProperty({ type: String, example: 'Khmer New Year' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  holidayNameEn!: string;

  @ApiPropertyOptional({
    type: String,
    enum: HOLIDAY_CALENDAR_MODES,
    example: 'FOLLOW',
    default: 'FOLLOW',
  })
  @IsOptional()
  @IsIn(HOLIDAY_CALENDAR_MODES)
  calendarMode?: string;

  @ApiPropertyOptional({ type: Number, example: 2026 })
  @IsOptional()
  @IsInt()
  @Min(1970)
  @Max(2100)
  year?: number;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isAnnualLeaveOverlap?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isConsecutiveHoliday?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  hasRestDaySwap?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  isCustomTenantOverride?: boolean;

  @ApiPropertyOptional({ type: [Number], example: [0], maxItems: 6 })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekendRestDayIndexes?: number[];
}

export class ImportHolidaysCsvDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_BASE64_LENGTH,
    description:
      'Base64-encoded .xlsx (recommended, zip-bomb & macro protected) or .csv holiday file payload. Required when csvText is omitted.',
  })
  @ValidateIf(
    (o: ImportHolidaysCsvDto) =>
      o.fileBase64 !== undefined ||
      typeof o.csvText !== 'string' ||
      o.csvText.trim().length === 0,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_SPREADSHEET_BASE64_LENGTH)
  fileBase64?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_FILENAME_LENGTH,
    example: 'nexhr-holidays-import-template.xlsx',
    description:
      'Original uploaded filename (.xlsx or .csv) used for extension validation and format detection.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SPREADSHEET_FILENAME_LENGTH)
  fileName?: string;

  @ApiPropertyOptional({
    type: String,
    minLength: 1,
    maxLength: MAX_HOLIDAY_IMPORT_CSV_BYTES,
    description:
      'UTF-8 CSV text fallback payload with required headers: officialKhDate,holidayNameKh,holidayNameEn (optional: calendarMode,holidayType,isRecurring,isAnnualLeaveOverlap,isConsecutiveHoliday,hasRestDaySwap,isCustomTenantOverride). Required when fileBase64 is omitted.',
    example:
      'officialKhDate,holidayNameKh,holidayNameEn,calendarMode,isAnnualLeaveOverlap,isConsecutiveHoliday,hasRestDaySwap,isCustomTenantOverride\n2026-04-14,ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ,Khmer New Year Day 1,FOLLOW,false,false,false,false',
  })
  @ValidateIf(
    (o: ImportHolidaysCsvDto) =>
      o.csvText !== undefined ||
      typeof o.fileBase64 !== 'string' ||
      o.fileBase64.trim().length === 0,
  )
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_HOLIDAY_IMPORT_CSV_BYTES)
  csvText?: string;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class BulkDecideLeaveRequestsDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
    uniqueItems: true,
    description: `Leave request UUIDs to approve or reject (1 to ${MAX_BULK_ITEMS} case-insensitive unique UUIDs).`,
    example: ['44444444-4444-4444-8444-444444444441'],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ArrayUnique((id: unknown) =>
    typeof id === 'string' ? id.toLowerCase() : id,
  )
  @IsUUID('all', { each: true })
  ids!: string[];

  @ApiProperty({
    type: String,
    enum: LEAVE_BULK_DECISIONS,
    example: 'APPROVE',
  })
  @IsIn(LEAVE_BULK_DECISIONS)
  decision!: LeaveBulkDecisionKey;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1000,
    example: 'Approved per team coverage schedule',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1000,
    description: 'Optional alias for reason.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class CreateLeaveRequestDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  employeeId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  leaveTypeId?: string;

  @ApiProperty({ type: String, example: 'AL' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  leaveType!: string;

  @ApiProperty({ type: String, example: '2026-12-25T00:00:00.000Z' })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  startDate!: string;

  @ApiProperty({ type: String, example: '2026-12-26T23:59:59.000Z' })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  @Validate(EndDateAfterStartDateConstraint)
  endDate!: string;

  @ApiProperty({ type: String, example: '2.00' })
  @IsString()
  @Validate(PositiveLeaveDaysConstraint)
  totalDays!: string;

  @ApiPropertyOptional({
    type: Number,
    example: 1,
    minimum: 1,
    maximum: 3,
    description:
      '3-tier sick leave month tier (1=100%, 2-3=60%, 4+=0%); auto-computed server-side for sick leave.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3)
  sickMonthTier?: number;

  @ApiPropertyOptional({ type: String, example: 'Family visit' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  reason?: string;
}

export class LeaveDecisionDto {
  @ApiPropertyOptional({
    type: String,
    example: 'Approved per team coverage plan',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class CancelLeaveRequestDto {
  @ApiPropertyOptional({
    type: String,
    example: 'Trip postponed',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({
    type: String,
    example: 'Cancelled by HR per employee request',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class LeaveOverlapCheckDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  employeeId!: string;

  @ApiProperty({ type: String, example: '2026-12-25T00:00:00.000Z' })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  startDate!: string;

  @ApiProperty({ type: String, example: '2026-12-27T00:00:00.000Z' })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  @Validate(EndDateAfterStartDateConstraint)
  endDate!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  excludeLeaveId?: string;
}

export class ResolveAttendanceExceptionDto {
  @ApiProperty({
    type: String,
    enum: EXCEPTION_RESOLUTION_ACTIONS,
    example: 'APPROVE',
  })
  @IsIn(EXCEPTION_RESOLUTION_ACTIONS)
  action!: ExceptionResolutionAction;

  @ApiProperty({
    type: String,
    example: 'Verified on-site presence with branch supervisor.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  resolutionNote!: string;
}

// ---------------------------------------------------------------------------
// Typed Response DTOs (Zero untyped 2xx, zero bare `type: object` properties)
// ---------------------------------------------------------------------------

export class AttendanceModeResponseDto {
  @ApiProperty({ type: String, enum: ATTENDANCE_MODE_LIST })
  mode!: AttendanceModeKey;

  @ApiProperty({ type: Boolean })
  enabledInR1!: boolean;

  @ApiProperty({ type: String })
  description!: string;
}

export class AttendancePunchResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  punchId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  branchId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  punchedAt!: Date;

  @ApiProperty({ type: String, enum: PUNCH_SOURCES })
  source!: PunchSourceKey;

  @ApiProperty({ type: String, enum: FSM_STATES, nullable: true })
  fsmState!: FsmStateKey | null;

  @ApiProperty({ type: Boolean })
  geofenceValid!: boolean;

  @ApiProperty({ type: Boolean })
  debounced!: boolean;

  @ApiProperty({ type: Number })
  overtimeMinutes!: number;

  @ApiProperty({ type: Number })
  nightMinutes2205!: number;

  @ApiProperty({ type: Number })
  riskScore!: number;

  @ApiProperty({ type: String, nullable: true })
  clientRequestId!: string | null;

  @ApiProperty({ type: String })
  idempotencyKey!: string;
}

export class IngestPunchResponseDto {
  @ApiProperty({ type: AttendancePunchResponseDto })
  punch!: AttendancePunchResponseDto;

  @ApiProperty({ type: Boolean })
  deduplicated!: boolean;
}

export class OfflinePunchSyncItemResultDto {
  @ApiProperty({ type: String })
  clientRequestId!: string;

  @ApiProperty({ type: Boolean })
  accepted!: boolean;

  @ApiProperty({ type: Boolean })
  deduplicated!: boolean;

  @ApiPropertyOptional({ type: AttendancePunchResponseDto, nullable: true })
  punch?: AttendancePunchResponseDto;

  @ApiPropertyOptional({ type: String, nullable: true })
  error?: string;
}

export class OfflinePunchSyncBatchResponseDto {
  @ApiProperty({ type: Number })
  total!: number;

  @ApiProperty({ type: Number })
  acceptedCount!: number;

  @ApiProperty({ type: Number })
  deduplicatedCount!: number;

  @ApiProperty({ type: Number })
  rejectedCount!: number;

  @ApiProperty({ type: [OfflinePunchSyncItemResultDto] })
  results!: OfflinePunchSyncItemResultDto[];
}

export class QrTokenResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  branchId!: string;

  @ApiProperty({ type: String, example: '482913' })
  token!: string;

  @ApiProperty({ type: Number, example: 15 })
  rotationSeconds!: number;

  @ApiProperty({ type: String })
  periodStart!: string;

  @ApiProperty({ type: String })
  expiresAt!: string;

  @ApiProperty({ type: Number, example: 11 })
  remainingSeconds!: number;
}

export class SplitOtPreviewResponseDto {
  @ApiProperty({ type: Number })
  totalMinutes!: number;

  @ApiProperty({ type: Number })
  preMidnightMinutes!: number;

  @ApiProperty({ type: Number })
  postMidnightMinutes!: number;

  @ApiProperty({ type: Number })
  nightMinutes2205!: number;

  @ApiProperty({ type: Number })
  daytimeMinutes!: number;

  @ApiProperty({ type: Number })
  overtimeMinutes!: number;

  @ApiProperty({ type: Number })
  nightOvertimeMinutes!: number;

  @ApiProperty({ type: Number })
  dayOvertimeMinutes!: number;

  @ApiProperty({ type: Number, example: 1.3 })
  applicableNormalNightMultiplier!: number;

  @ApiProperty({ type: Number, example: 1.5 })
  applicableOtMultiplier!: number;

  @ApiProperty({
    type: String,
    example: 'Cambodia Labor Law Art. 144 (22:00-05:00)',
  })
  legalWindowRef!: string;
}

export class DailyAttendanceSummaryResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  summaryId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, nullable: true, example: 'JL-001' })
  employeeCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Sokha Chan' })
  fullNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'ចាន់ សុខា' })
  fullNameKh!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  workDate!: Date;

  @ApiProperty({ type: Number })
  version!: number;

  @ApiProperty({ type: String })
  status!: string;

  @ApiProperty({ type: String, enum: ATTENDANCE_MODE_LIST })
  attendanceMode!: AttendanceModeKey;

  @ApiProperty({ type: Number })
  scanCount!: number;

  @ApiProperty({ type: String, example: '1.00' })
  presentDayFraction!: string;

  @ApiProperty({ type: Boolean })
  halfDayFlag!: boolean;

  @ApiProperty({ type: String, example: '0.00' })
  absentDayFraction!: string;

  @ApiProperty({ type: String, example: '0.00' })
  leaveDayFraction!: string;

  @ApiProperty({ type: Number, nullable: true })
  workedMinutes!: number | null;

  @ApiProperty({ type: Number })
  dayNormalMinutes!: number;

  @ApiProperty({ type: Number })
  night2205NormalMinutes!: number;

  @ApiProperty({ type: Number })
  dayOtMinutes!: number;

  @ApiProperty({ type: Number })
  nightOt2205Minutes!: number;

  @ApiProperty({ type: Number })
  lateMinutes!: number;

  @ApiProperty({ type: Number })
  earlyLeaveMinutes!: number;
}

export class AttendanceExceptionResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  exceptionId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  employeeId!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'JL-001' })
  employeeCode!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'Sokha Chan' })
  fullNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true, example: 'ចាន់ សុខា' })
  fullNameKh!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  rawLogId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  workDate!: Date;

  @ApiProperty({ type: String })
  exceptionType!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  detailsJson!: Record<string, unknown>;

  @ApiProperty({ type: String })
  status!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;
}

export class ResolveAttendanceExceptionResponseDto {
  @ApiProperty({ type: AttendanceExceptionResponseDto })
  exception!: AttendanceExceptionResponseDto;

  @ApiProperty({
    type: DailyAttendanceSummaryResponseDto,
    nullable: true,
  })
  summary!: DailyAttendanceSummaryResponseDto | null;

  @ApiProperty({ type: String, example: 'ATTENDANCE_EXCEPTION_APPROVED' })
  auditAction!: string;
}

export class ShiftScheduleTemplateResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  shiftId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;

  @ApiProperty({ type: String })
  shiftName!: string;

  @ApiProperty({ type: String, nullable: true })
  startTime!: string | null;

  @ApiProperty({ type: String, nullable: true })
  endTime!: string | null;

  @ApiProperty({ type: Number })
  endDayOffset!: number;

  @ApiProperty({ type: Number, nullable: true })
  durationMinutes!: number | null;

  @ApiProperty({ type: Boolean })
  crossesMidnight!: boolean;

  @ApiProperty({ type: Number })
  breakMinutes!: number;

  @ApiProperty({ type: Boolean })
  breakPaid!: boolean;

  @ApiProperty({ type: Number })
  graceMinutes!: number;

  @ApiProperty({ type: Number })
  roundingMinutes!: number;

  @ApiProperty({ type: Number })
  priority!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  weeklyPatternJson!: Record<string, unknown>;
}

export class SavedDailyScheduleResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  dailySchedId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  shiftId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  workDate!: Date;

  @ApiProperty({ type: String, enum: ATTENDANCE_MODE_LIST })
  attendanceMode!: AttendanceModeKey;

  @ApiProperty({ type: 'object', additionalProperties: true })
  resolvedShiftSnap!: Record<string, unknown>;

  @ApiProperty({ type: Boolean })
  isNight2205!: boolean;

  @ApiProperty({ type: Boolean })
  isLocked!: boolean;
}

export class HolidayClashResolutionDto {
  @ApiProperty({ type: String, enum: HOLIDAY_CLASH_CASES })
  clashCase!: HolidayClashCase;

  @ApiProperty({ type: String, format: 'date-time' })
  originalDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  observedDate!: Date;

  @ApiProperty({ type: String, enum: HOLIDAY_COMPENSATION_ACTIONS })
  compensationAction!: string;
}

export class HolidayCalendarResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  holidayId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Null for company-wide holidays; populated with branch UUID for L2 per-branch observed overrides.',
  })
  branchId?: string | null;

  @ApiProperty({
    type: String,
    enum: ['COMPANY', 'BRANCH'],
    example: 'COMPANY',
  })
  source!: 'COMPANY' | 'BRANCH';

  @ApiProperty({ type: String, format: 'date-time' })
  officialKhDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  observedDate!: Date;

  @ApiProperty({ type: String })
  holidayNameKh!: string;

  @ApiProperty({ type: String })
  holidayNameEn!: string;

  @ApiProperty({ type: String })
  calendarMode!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  clashRules!: Record<string, unknown>;

  @ApiProperty({ type: Number })
  year!: number;
}

export class CreateHolidayResponseDto extends HolidayCalendarResponseDto {
  @ApiProperty({ type: HolidayClashResolutionDto })
  clashResolution!: HolidayClashResolutionDto;
}

export class HolidayImportRowPreviewDto {
  @ApiProperty({ type: Number, example: 1 })
  rowNumber!: number;

  @ApiProperty({ type: Number, example: 2 })
  lineNumber!: number;

  @ApiProperty({ type: String, example: '2026-04-14' })
  officialKhDate!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: '2026-04-14' })
  observedDate!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 2026 })
  year!: number | null;

  @ApiProperty({
    type: String,
    example: 'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ',
  })
  holidayNameKh!: string;

  @ApiProperty({ type: String, example: 'Khmer New Year Day 1' })
  holidayNameEn!: string;

  @ApiProperty({ type: String, example: 'FOLLOW' })
  calendarMode!: string;

  @ApiPropertyOptional({
    type: String,
    enum: HOLIDAY_CLASH_CASES,
    nullable: true,
  })
  clashCase!: HolidayClashCase | null;

  @ApiProperty({
    type: String,
    enum: HOLIDAY_IMPORT_ROW_ACTIONS,
    example: 'CREATE',
  })
  action!: HolidayImportRowAction;

  @ApiProperty({ type: Boolean, example: true })
  valid!: boolean;

  @ApiProperty({ type: [String], example: [] })
  errors!: string[];
}

export class ImportHolidaysCsvResponseDto {
  @ApiProperty({ type: Boolean, example: false })
  dryRun!: boolean;

  @ApiProperty({ type: Boolean, example: true })
  valid!: boolean;

  @ApiProperty({ type: Number, example: 12 })
  totalRows!: number;

  @ApiProperty({ type: Number, example: 12 })
  validRows!: number;

  @ApiProperty({ type: Number, example: 0 })
  invalidRows!: number;

  @ApiProperty({ type: Number, example: 10 })
  createdCount!: number;

  @ApiProperty({ type: Number, example: 2 })
  updatedCount!: number;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  auditId!: string | null;

  @ApiProperty({ type: [HolidayImportRowPreviewDto] })
  rows!: HolidayImportRowPreviewDto[];
}

export class LeaveTypeResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  leaveTypeId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String })
  code!: string;

  @ApiProperty({ type: String })
  nameEn!: string;

  @ApiProperty({ type: String })
  nameKh!: string;

  @ApiProperty({ type: Boolean })
  isPaid!: boolean;

  @ApiProperty({ type: String })
  annualQuotaDays!: string;

  @ApiProperty({ type: Boolean })
  requiresDoc!: boolean;

  @ApiProperty({ type: Boolean })
  isStatutory!: boolean;
}

export class LeaveBalanceResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  balanceId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, nullable: true })
  employeeCode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  employeeNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  employeeNameKh!: string | null;

  @ApiProperty({ type: String, format: 'uuid' })
  leaveTypeId!: string;

  @ApiProperty({ type: String, nullable: true })
  leaveTypeCode!: string | null;

  @ApiProperty({ type: String, nullable: true })
  leaveTypeNameEn!: string | null;

  @ApiProperty({ type: String, nullable: true })
  leaveTypeNameKh!: string | null;

  @ApiProperty({ type: Number })
  year!: number;

  @ApiProperty({ type: String })
  openingDays!: string;

  @ApiProperty({ type: String })
  accruedDays!: string;

  @ApiProperty({ type: String })
  usedDays!: string;

  @ApiProperty({ type: String })
  carriedDays!: string;

  @ApiProperty({ type: String })
  remainingDays!: string;
}

export class LeaveRequestResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  leaveId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  leaveTypeId!: string | null;

  @ApiProperty({ type: String })
  leaveType!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  startDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  endDate!: Date;

  @ApiProperty({ type: String })
  totalDays!: string;

  @ApiProperty({ type: Number, nullable: true })
  sickMonthTier!: number | null;

  @ApiProperty({ type: String, enum: LEAVE_STATUSES })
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

  @ApiProperty({ type: String })
  auditAction!: string;
}

export class CancelLeaveRequestResponseDto {
  @ApiProperty({ type: LeaveRequestResponseDto })
  leave!: LeaveRequestResponseDto;

  @ApiProperty({ type: String, nullable: true })
  refundedRemainingDays!: string | null;

  @ApiProperty({ type: String })
  auditAction!: string;
}

export class OverlappingLeaveResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  leaveId!: string;

  @ApiProperty({ type: String })
  leaveType!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  startDate!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  endDate!: Date;

  @ApiProperty({ type: String, enum: LEAVE_STATUSES })
  status!: LeaveStatusKey;
}

export class LeaveEntitlementResponseDto {
  @ApiProperty({ type: Number })
  annualEntitlementDays!: number;

  @ApiProperty({ type: Number })
  seniorityBonusDays!: number;

  @ApiProperty({ type: Number })
  monthlyAccrualDays!: number;

  @ApiProperty({ type: Number })
  maternityDays!: number;

  @ApiProperty({ type: Number })
  nursingBreakMinutesPerDay!: number;
}

export const AttendancePunchListEnvelopeDto = createListEnvelopeDto(
  AttendancePunchResponseDto,
  'AttendancePunchListEnvelopeDto',
);

export const DailyAttendanceSummaryListEnvelopeDto = createListEnvelopeDto(
  DailyAttendanceSummaryResponseDto,
  'DailyAttendanceSummaryListEnvelopeDto',
);

export const AttendanceExceptionListEnvelopeDto = createListEnvelopeDto(
  AttendanceExceptionResponseDto,
  'AttendanceExceptionListEnvelopeDto',
);

export const LeaveRequestListEnvelopeDto = createListEnvelopeDto(
  LeaveRequestResponseDto,
  'LeaveRequestListEnvelopeDto',
);
