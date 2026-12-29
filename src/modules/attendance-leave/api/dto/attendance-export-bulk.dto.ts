import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Validate,
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import { MAX_BULK_ITEMS } from '../../../../common/dto/bulk-action.dto';
import {
  buildContentDispositionHeader,
  buildUtf8BomCsv,
} from '../../../../common/utils/csv-export.util';
import { UUID_REGEX } from '../../../../common/utils/uuid.util';
import type {
  AttendanceExceptionRecord,
  AttendancePunchRecord,
  DailyAttendanceSummaryRecord,
  SavedDailyScheduleRecord,
  ShiftScheduleTemplateRecord,
} from '../../data-access/interfaces/attendance.repository.interface';
import {
  ATTENDANCE_MODES,
  STATUTORY_NIGHT_WORK_WINDOW,
  type AttendanceModeKey,
} from '../../services/constants/statutory-attendance.constants';
import {
  StrictIsoDateConstraint,
  isValidStrictIsoDate,
} from './attendance-leave.dto';

export enum BulkExceptionResolutionStatus {
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export const BULK_EXCEPTION_RESOLUTION_STATUSES = [
  BulkExceptionResolutionStatus.APPROVED,
  BulkExceptionResolutionStatus.REJECTED,
] as const;

export const PUNCHES_EXPORT_FILENAME = 'nexhr-attendance-punches.csv';
export const PUNCHES_EXPORT_CONTENT_DISPOSITION = buildContentDispositionHeader(
  PUNCHES_EXPORT_FILENAME,
);

export const SUMMARIES_EXPORT_FILENAME = 'nexhr-attendance-summaries.csv';
export const SUMMARIES_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(SUMMARIES_EXPORT_FILENAME);

export const EXCEPTIONS_EXPORT_FILENAME = 'nexhr-attendance-exceptions.csv';
export const EXCEPTIONS_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(EXCEPTIONS_EXPORT_FILENAME);

export const SHIFT_TEMPLATES_EXPORT_FILENAME = 'nexhr-shift-templates.csv';
export const SHIFT_TEMPLATES_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(SHIFT_TEMPLATES_EXPORT_FILENAME);

export const DAILY_SCHEDULES_EXPORT_FILENAME = 'nexhr-daily-schedules.csv';
export const DAILY_SCHEDULES_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(DAILY_SCHEDULES_EXPORT_FILENAME);

export const DAILY_SCHEDULE_IMPORT_TEMPLATE_FILENAME =
  'nexhr-daily-schedules-import-template.csv';
export const DAILY_SCHEDULE_IMPORT_TEMPLATE_CONTENT_DISPOSITION =
  buildContentDispositionHeader(DAILY_SCHEDULE_IMPORT_TEMPLATE_FILENAME);

export const PUNCHES_EXPORT_CSV_HEADERS = [
  'punchId',
  'employeeId',
  'branchId',
  'punchedAt',
  'source',
  'fsmState',
  'geofenceValid',
  'debounced',
  'overtimeMinutes',
  'nightMinutes2205',
  'riskScore',
  'clientRequestId',
  'idempotencyKey',
] as const;

export const SUMMARIES_EXPORT_CSV_HEADERS = [
  'summaryId',
  'employeeId',
  'employeeCode',
  'fullNameEn',
  'fullNameKh',
  'workDate',
  'version',
  'status',
  'attendanceMode',
  'scanCount',
  'presentDayFraction',
  'halfDayFlag',
  'absentDayFraction',
  'leaveDayFraction',
  'workedMinutes',
  'dayNormalMinutes',
  'night2205NormalMinutes',
  'dayOtMinutes',
  'nightOt2205Minutes',
  'lateMinutes',
  'earlyLeaveMinutes',
] as const;

export const EXCEPTIONS_EXPORT_CSV_HEADERS = [
  'exceptionId',
  'employeeId',
  'employeeCode',
  'fullNameEn',
  'fullNameKh',
  'rawLogId',
  'workDate',
  'exceptionType',
  'status',
  'createdAt',
  'detailsJson',
] as const;

export const SHIFT_TEMPLATES_EXPORT_CSV_HEADERS = [
  'shiftId',
  'branchId',
  'shiftName',
  'startTime',
  'endTime',
  'endDayOffset',
  'durationMinutes',
  'crossesMidnight',
  'breakMinutes',
  'breakPaid',
  'graceMinutes',
  'roundingMinutes',
  'priority',
  'weeklyPatternJson',
] as const;

export const DAILY_SCHEDULES_EXPORT_CSV_HEADERS = [
  'dailySchedId',
  'employeeId',
  'shiftId',
  'workDate',
  'attendanceMode',
  'isNight2205',
  'isLocked',
  'resolvedShiftSnap',
] as const;

export const DAILY_SCHEDULE_IMPORT_TEMPLATE_HEADERS = [
  'employeeId',
  'shiftTemplateId',
  'workDate',
  'branchId',
] as const;

const strictWorkDateSchema = z
  .string()
  .trim()
  .min(1)
  .refine((val) => isValidStrictIsoDate(val), {
    message:
      'workDate must be a valid ISO-8601 calendar date (e.g. 2026-12-28; impossible dates like 2026-02-31 are rejected).',
  });

export const bulkResolveAttendanceExceptionsSchema = z
  .object({
    ids: z
      .array(z.string().regex(UUID_REGEX, 'Each id must be a valid UUID.'))
      .min(1, 'At least one exception id is required.')
      .max(
        MAX_BULK_ITEMS,
        `At most ${MAX_BULK_ITEMS} exceptions can be resolved per bulk request.`,
      )
      .refine(
        (items) =>
          new Set(items.map((id) => id.toLowerCase())).size === items.length,
        { message: 'ids must not contain duplicate UUIDs (case-insensitive).' },
      ),
    resolutionStatus: z.nativeEnum(BulkExceptionResolutionStatus),
    note: z
      .string()
      .trim()
      .max(1000, 'Resolution note cannot exceed 1000 characters.')
      .optional(),
  })
  .strict();

export type BulkResolveAttendanceExceptionsInput = z.output<
  typeof bulkResolveAttendanceExceptionsSchema
>;

export const bulkDailyScheduleAssignmentSchema = z
  .object({
    employeeId: z.string().regex(UUID_REGEX, 'employeeId must be a valid UUID.'),
    shiftTemplateId: z
      .string()
      .regex(UUID_REGEX, 'shiftTemplateId must be a valid UUID.'),
    workDate: strictWorkDateSchema,
    branchId: z
      .string()
      .regex(UUID_REGEX, 'branchId must be a valid UUID.')
      .optional(),
    attendanceMode: z.enum(ATTENDANCE_MODES).optional(),
    isNight2205: z.boolean().optional(),
  })
  .strict();

export const bulkUpsertDailySchedulesSchema = z
  .object({
    assignments: z
      .array(bulkDailyScheduleAssignmentSchema)
      .min(1, 'At least one daily schedule assignment is required.')
      .max(
        MAX_BULK_ITEMS,
        `At most ${MAX_BULK_ITEMS} daily schedule assignments are allowed per bulk request.`,
      )
      .refine(
        (items) => {
          const seen = new Set<string>();
          for (const item of items) {
            const key = `${item.employeeId.toLowerCase()}:${item.workDate.slice(0, 10)}`;
            if (seen.has(key)) return false;
            seen.add(key);
          }
          return true;
        },
        {
          message:
            'assignments must not contain duplicate (employeeId, workDate) entries.',
        },
      ),
  })
  .strict();

export type BulkUpsertDailySchedulesInput = z.output<
  typeof bulkUpsertDailySchedulesSchema
>;

/**
 * Request DTO for `POST /attendance/exceptions/bulk-resolve`.
 * Explicit OpenAPI 3.1 property metadata (zero bare `Object` types).
 */
export class BulkResolveAttendanceExceptionsDto {
  @ApiProperty({
    type: [String],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
    uniqueItems: true,
    description: `Target attendance exception UUIDs (1 to ${MAX_BULK_ITEMS} case-insensitive unique identifiers).`,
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
    enum: BulkExceptionResolutionStatus,
    enumName: 'BulkExceptionResolutionStatus',
    example: BulkExceptionResolutionStatus.APPROVED,
    description: 'Target resolution status applied to each eligible OPEN exception.',
  })
  @IsEnum(BulkExceptionResolutionStatus)
  resolutionStatus!: BulkExceptionResolutionStatus;

  @ApiPropertyOptional({
    type: String,
    maxLength: 1000,
    example: 'Verified shift attendance with branch supervisor.',
    description:
      'Optional resolution audit note recorded in WORM audit log (defaults to a standardized bulk-resolution note when omitted).',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

/**
 * Single daily schedule assignment entry for `POST /schedules/daily/bulk-upsert`.
 */
export class BulkDailyScheduleAssignmentDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  employeeId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  shiftTemplateId!: string;

  @ApiProperty({
    type: String,
    example: '2026-12-28',
    description: 'Strict ISO-8601 calendar date (YYYY-MM-DD).',
  })
  @IsISO8601({ strict: true })
  @Validate(StrictIsoDateConstraint)
  workDate!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ATTENDANCE_MODES,
    default: 'FIXED_SHIFT',
  })
  @IsOptional()
  @IsIn(ATTENDANCE_MODES)
  attendanceMode?: AttendanceModeKey;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'Optional override; when omitted, computed automatically from the shift template against Cambodia Labor Law Art. 144 (22:00-05:00).',
  })
  @IsOptional()
  @IsBoolean()
  isNight2205?: boolean;
}

/**
 * Request DTO for `POST /schedules/daily/bulk-upsert`.
 */
export class BulkUpsertDailySchedulesDto {
  @ApiProperty({
    type: [BulkDailyScheduleAssignmentDto],
    minItems: 1,
    maxItems: MAX_BULK_ITEMS,
    description: `Daily roster assignments to materialize (1 to ${MAX_BULK_ITEMS} unique employee/date pairs).`,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BULK_ITEMS)
  @ValidateNested({ each: true })
  @Type(() => BulkDailyScheduleAssignmentDto)
  assignments!: BulkDailyScheduleAssignmentDto[];
}

function formatExportTimestamp(value: Date | string | null | undefined): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '';
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
  }
  return '';
}

function formatExportDate(value: Date | string | null | undefined): string {
  const iso = formatExportTimestamp(value);
  return iso ? iso.slice(0, 10) : '';
}

function parseHhMmToMinutes(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(raw.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Determines whether a shift schedule template overlaps the Cambodia Labor Law
 * Article 144 statutory night-work window strictly [22:00, 05:00) local time.
 */
export function doesShiftTemplateOverlapStatutoryNightWindow(
  template: Pick<
    ShiftScheduleTemplateRecord,
    'startTime' | 'endTime' | 'crossesMidnight' | 'durationMinutes' | 'endDayOffset'
  >,
): boolean {
  const startMin = parseHhMmToMinutes(template.startTime);
  if (startMin === null) {
    return false;
  }

  const endMin = parseHhMmToMinutes(template.endTime);
  let spanMinutes: number;
  if (endMin !== null) {
    let delta = endMin - startMin;
    const dayOffset = Math.max(0, Math.trunc(template.endDayOffset ?? 0));
    if (dayOffset > 0) {
      delta += dayOffset * 1440;
    } else if (template.crossesMidnight || delta <= 0) {
      delta += 1440;
    }
    spanMinutes = delta;
  } else if (
    typeof template.durationMinutes === 'number' &&
    Number.isFinite(template.durationMinutes) &&
    template.durationMinutes > 0
  ) {
    spanMinutes = Math.trunc(template.durationMinutes);
  } else {
    return false;
  }

  const cappedSpan = Math.min(spanMinutes, 1440);
  for (let offset = 0; offset < cappedSpan; offset += 1) {
    const minuteOfDay = (startMin + offset) % 1440;
    if (
      minuteOfDay >= STATUTORY_NIGHT_WORK_WINDOW.START_MINUTE_OF_DAY ||
      minuteOfDay < STATUTORY_NIGHT_WORK_WINDOW.END_MINUTE_OF_DAY
    ) {
      return true;
    }
  }
  return false;
}

export function buildPunchesExportCsv(
  tenantId: string,
  punches: readonly AttendancePunchRecord[],
): string {
  const rows = punches
    .filter((p) => p.tenantId === tenantId)
    .map((p) => [
      p.punchId,
      p.employeeId,
      p.branchId,
      formatExportTimestamp(p.punchedAt),
      p.source,
      p.fsmState ?? '',
      p.geofenceValid ? 'true' : 'false',
      p.debounced ? 'true' : 'false',
      p.overtimeMinutes,
      p.nightMinutes2205,
      p.riskScore,
      p.clientRequestId ?? '',
      p.idempotencyKey,
    ]);
  return buildUtf8BomCsv(PUNCHES_EXPORT_CSV_HEADERS, rows);
}

export function buildSummariesExportCsv(
  tenantId: string,
  summaries: readonly DailyAttendanceSummaryRecord[],
): string {
  const rows = summaries
    .filter((s) => s.tenantId === tenantId)
    .map((s) => [
      s.summaryId,
      s.employeeId,
      s.employeeCode ?? '',
      s.fullNameEn ?? '',
      s.fullNameKh ?? '',
      formatExportDate(s.workDate),
      s.version,
      s.status,
      s.attendanceMode,
      s.scanCount,
      s.presentDayFraction,
      s.halfDayFlag ? 'true' : 'false',
      s.absentDayFraction,
      s.leaveDayFraction,
      s.workedMinutes ?? '',
      s.dayNormalMinutes,
      s.night2205NormalMinutes,
      s.dayOtMinutes,
      s.nightOt2205Minutes,
      s.lateMinutes,
      s.earlyLeaveMinutes,
    ]);
  return buildUtf8BomCsv(SUMMARIES_EXPORT_CSV_HEADERS, rows);
}

export function buildExceptionsExportCsv(
  tenantId: string,
  exceptions: readonly AttendanceExceptionRecord[],
): string {
  const rows = exceptions
    .filter((e) => e.tenantId === tenantId)
    .map((e) => [
      e.exceptionId,
      e.employeeId ?? '',
      e.employeeCode ?? '',
      e.fullNameEn ?? '',
      e.fullNameKh ?? '',
      e.rawLogId ?? '',
      formatExportDate(e.workDate),
      e.exceptionType,
      e.status,
      formatExportTimestamp(e.createdAt),
      e.detailsJson ?? {},
    ]);
  return buildUtf8BomCsv(EXCEPTIONS_EXPORT_CSV_HEADERS, rows);
}

export function buildShiftTemplatesExportCsv(
  tenantId: string,
  templates: readonly ShiftScheduleTemplateRecord[],
): string {
  const rows = templates
    .filter((t) => t.tenantId === tenantId)
    .map((t) => [
      t.shiftId,
      t.branchId ?? '',
      t.shiftName,
      t.startTime ?? '',
      t.endTime ?? '',
      t.endDayOffset,
      t.durationMinutes ?? '',
      t.crossesMidnight ? 'true' : 'false',
      t.breakMinutes,
      t.breakPaid ? 'true' : 'false',
      t.graceMinutes,
      t.roundingMinutes,
      t.priority,
      t.weeklyPatternJson ?? {},
    ]);
  return buildUtf8BomCsv(SHIFT_TEMPLATES_EXPORT_CSV_HEADERS, rows);
}

export function buildDailySchedulesExportCsv(
  tenantId: string,
  schedules: readonly SavedDailyScheduleRecord[],
): string {
  const rows = schedules
    .filter((s) => s.tenantId === tenantId)
    .map((s) => [
      s.dailySchedId,
      s.employeeId,
      s.shiftId ?? '',
      formatExportDate(s.workDate),
      s.attendanceMode,
      s.isNight2205 ? 'true' : 'false',
      s.isLocked ? 'true' : 'false',
      s.resolvedShiftSnap ?? {},
    ]);
  return buildUtf8BomCsv(DAILY_SCHEDULES_EXPORT_CSV_HEADERS, rows);
}

export function buildDailyScheduleImportTemplateCsv(): string {
  const sampleRows = [
    [
      '00000000-0000-4000-8000-000000000001',
      '00000000-0000-4000-8000-000000000010',
      '2026-12-28',
      '00000000-0000-4000-8000-000000000002',
    ],
  ];
  return buildUtf8BomCsv(DAILY_SCHEDULE_IMPORT_TEMPLATE_HEADERS, sampleRows);
}
