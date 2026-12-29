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
import Decimal from 'decimal.js';
import { z } from 'zod';
import { MAX_BULK_ITEMS } from '../../../../common/dto/bulk-action.dto';
import {
  buildContentDispositionHeader,
  buildUtf8BomCsv,
  DEFAULT_MAX_EXPORT_ROWS,
} from '../../../../common/utils/csv-export.util';
import {
  buildStyledExcelWorkbook,
  buildTwoSheetTemplateWorkbook,
  type ExcelColumnDef,
  type TemplateColumnSpec,
} from '../../../../common/utils/excel-workbook.util';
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

export const PUNCHES_EXPORT_FILENAME_BASE = 'nexhr-attendance-punches';
export const PUNCHES_EXPORT_FILENAME = `${PUNCHES_EXPORT_FILENAME_BASE}.csv`;
export const PUNCHES_EXPORT_CONTENT_DISPOSITION = buildContentDispositionHeader(
  PUNCHES_EXPORT_FILENAME,
);

export const SUMMARIES_EXPORT_FILENAME_BASE = 'nexhr-attendance-summaries';
export const SUMMARIES_EXPORT_FILENAME = `${SUMMARIES_EXPORT_FILENAME_BASE}.csv`;
export const SUMMARIES_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(SUMMARIES_EXPORT_FILENAME);

export const EXCEPTIONS_EXPORT_FILENAME_BASE = 'nexhr-attendance-exceptions';
export const EXCEPTIONS_EXPORT_FILENAME = `${EXCEPTIONS_EXPORT_FILENAME_BASE}.csv`;
export const EXCEPTIONS_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(EXCEPTIONS_EXPORT_FILENAME);

export const SHIFT_TEMPLATES_EXPORT_FILENAME_BASE = 'nexhr-shift-templates';
export const SHIFT_TEMPLATES_EXPORT_FILENAME = `${SHIFT_TEMPLATES_EXPORT_FILENAME_BASE}.csv`;
export const SHIFT_TEMPLATES_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(SHIFT_TEMPLATES_EXPORT_FILENAME);

export const DAILY_SCHEDULES_EXPORT_FILENAME_BASE = 'nexhr-daily-schedules';
export const DAILY_SCHEDULES_EXPORT_FILENAME = `${DAILY_SCHEDULES_EXPORT_FILENAME_BASE}.csv`;
export const DAILY_SCHEDULES_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(DAILY_SCHEDULES_EXPORT_FILENAME);

export const DAILY_SCHEDULE_IMPORT_TEMPLATE_FILENAME_BASE =
  'nexhr-daily-schedules-import-template';
export const DAILY_SCHEDULE_IMPORT_TEMPLATE_FILENAME = `${DAILY_SCHEDULE_IMPORT_TEMPLATE_FILENAME_BASE}.csv`;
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

export interface AttendanceExportExcelMeta {
  periodLabel?: string;
}

export function formatExportDateRangeLabel(
  from?: Date,
  to?: Date,
): string | undefined {
  const fromStr = formatExportDate(from);
  const toStr = formatExportDate(to);
  if (fromStr && toStr) {
    return `${fromStr} to ${toStr}`;
  }
  if (fromStr) {
    return `From ${fromStr}`;
  }
  if (toStr) {
    return `Up to ${toStr}`;
  }
  return undefined;
}

function toSafeDecimal(value: Decimal.Value | null | undefined): Decimal {
  if (value === null || value === undefined || value === '') {
    return new Decimal(0);
  }
  try {
    const parsed = new Decimal(value);
    return parsed.isFinite() ? parsed : new Decimal(0);
  } catch {
    return new Decimal(0);
  }
}

function minutesToRoundedHours(minutes: Decimal.Value): number {
  return toSafeDecimal(minutes)
    .div(60)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
    .toNumber();
}

function toSafeDateObject(value: Date | string | null | undefined): Date | '' {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? '' : parsed;
  }
  return '';
}

function serializeJsonColumn(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

export async function buildPunchesExportExcel(
  tenantId: string,
  punches: readonly AttendancePunchRecord[],
  meta?: AttendanceExportExcelMeta,
): Promise<Buffer> {
  const filtered = punches.filter((p) => p.tenantId === tenantId);
  const columns: readonly ExcelColumnDef[] = [
    { key: 'punchId', header: 'Punch ID', type: 'text' },
    { key: 'employeeId', header: 'Employee ID', type: 'text' },
    { key: 'branchId', header: 'Branch ID', type: 'text' },
    { key: 'punchedAt', header: 'Punched At (UTC)', type: 'datetime' },
    { key: 'source', header: 'Verification Mode', type: 'text' },
    { key: 'fsmState', header: 'FSM State', type: 'text' },
    { key: 'latitude', header: 'GPS Latitude', align: 'right' },
    { key: 'longitude', header: 'GPS Longitude', align: 'right' },
    { key: 'geofenceValid', header: 'Geofence Valid', align: 'center' },
    { key: 'debounced', header: 'Debounced', align: 'center' },
    { key: 'overtimeMinutes', header: 'Overtime (min)', type: 'integer' },
    {
      key: 'nightMinutes2205',
      header: 'Night 22:00–05:00 (min)',
      type: 'integer',
    },
    { key: 'riskScore', header: 'Risk Score', type: 'integer' },
    { key: 'clientRequestId', header: 'Client Request ID', type: 'text' },
    { key: 'idempotencyKey', header: 'Idempotency Key', type: 'text' },
  ];

  const rows = filtered.map((p) => ({
    punchId: p.punchId,
    employeeId: p.employeeId,
    branchId: p.branchId,
    punchedAt: toSafeDateObject(p.punchedAt),
    source: p.source,
    fsmState: p.fsmState ?? '',
    latitude:
      typeof p.latitude === 'number' && Number.isFinite(p.latitude)
        ? p.latitude
        : '',
    longitude:
      typeof p.longitude === 'number' && Number.isFinite(p.longitude)
        ? p.longitude
        : '',
    geofenceValid: Boolean(p.geofenceValid),
    debounced: Boolean(p.debounced),
    overtimeMinutes: p.overtimeMinutes,
    nightMinutes2205: p.nightMinutes2205,
    riskScore: p.riskScore,
    clientRequestId: p.clientRequestId ?? '',
    idempotencyKey: p.idempotencyKey,
  }));

  return buildStyledExcelWorkbook({
    sheetName: 'Attendance Punches',
    title: 'NEXHR Attendance Punches — កំណត់ត្រាចុះវត្តមាន',
    subtitle:
      'RBAC-Scoped Verified Punch Ledger (Cambodia Labor Law Art. 144: 22:00–05:00)',
    periodLabel: meta?.periodLabel,
    columns,
    rows,
    maxRows: DEFAULT_MAX_EXPORT_ROWS,
  });
}

export async function buildSummariesExportExcel(
  tenantId: string,
  summaries: readonly DailyAttendanceSummaryRecord[],
  meta?: AttendanceExportExcelMeta,
): Promise<Buffer> {
  const filtered = summaries.filter((s) => s.tenantId === tenantId);
  const columns: readonly ExcelColumnDef[] = [
    { key: 'summaryId', header: 'Summary ID', type: 'text' },
    { key: 'employeeCode', header: 'Employee Code', type: 'text' },
    { key: 'fullNameEn', header: 'Full Name (EN)', type: 'text' },
    { key: 'fullNameKh', header: 'ឈ្មោះ (ខ្មែរ)', type: 'text' },
    { key: 'workDate', header: 'Work Date', type: 'date' },
    { key: 'status', header: 'Status', type: 'text' },
    { key: 'attendanceMode', header: 'Attendance Mode', type: 'text' },
    { key: 'scanCount', header: 'Scans', type: 'integer' },
    { key: 'presentDayFraction', header: 'Present Days', type: 'decimal' },
    { key: 'absentDayFraction', header: 'Absent Days', type: 'decimal' },
    { key: 'leaveDayFraction', header: 'Leave Days', type: 'decimal' },
    { key: 'regularHours', header: 'Regular Hours', type: 'decimal' },
    {
      key: 'night2205Hours',
      header: 'Night 22:00–05:00 Hours',
      type: 'decimal',
    },
    { key: 'dayOtHours', header: 'Day OT Hours', type: 'decimal' },
    {
      key: 'nightOt2205Hours',
      header: 'Night OT 22:00–05:00 Hours',
      type: 'decimal',
    },
    { key: 'workedHours', header: 'Total Worked Hours', type: 'decimal' },
    { key: 'lateMinutes', header: 'Late (min)', type: 'integer' },
    { key: 'earlyLeaveMinutes', header: 'Early Leave (min)', type: 'integer' },
  ];

  let totalScans = new Decimal(0);
  let totalPresentDays = new Decimal(0);
  let totalAbsentDays = new Decimal(0);
  let totalLeaveDays = new Decimal(0);
  let totalDayNormalMinutes = new Decimal(0);
  let totalNight2205NormalMinutes = new Decimal(0);
  let totalDayOtMinutes = new Decimal(0);
  let totalNightOt2205Minutes = new Decimal(0);
  let totalWorkedMinutes = new Decimal(0);
  let totalLateMinutes = new Decimal(0);
  let totalEarlyLeaveMinutes = new Decimal(0);

  const rows = filtered.map((s) => {
    const presentDec = toSafeDecimal(s.presentDayFraction);
    const absentDec = toSafeDecimal(s.absentDayFraction);
    const leaveDec = toSafeDecimal(s.leaveDayFraction);
    const dayNormalDec = toSafeDecimal(s.dayNormalMinutes);
    const nightNormalDec = toSafeDecimal(s.night2205NormalMinutes);
    const dayOtDec = toSafeDecimal(s.dayOtMinutes);
    const nightOtDec = toSafeDecimal(s.nightOt2205Minutes);
    const workedDec =
      s.workedMinutes !== null && s.workedMinutes !== undefined
        ? toSafeDecimal(s.workedMinutes)
        : null;
    const lateDec = toSafeDecimal(s.lateMinutes);
    const earlyDec = toSafeDecimal(s.earlyLeaveMinutes);

    totalScans = totalScans.plus(toSafeDecimal(s.scanCount));
    totalPresentDays = totalPresentDays.plus(presentDec);
    totalAbsentDays = totalAbsentDays.plus(absentDec);
    totalLeaveDays = totalLeaveDays.plus(leaveDec);
    totalDayNormalMinutes = totalDayNormalMinutes.plus(dayNormalDec);
    totalNight2205NormalMinutes =
      totalNight2205NormalMinutes.plus(nightNormalDec);
    totalDayOtMinutes = totalDayOtMinutes.plus(dayOtDec);
    totalNightOt2205Minutes = totalNightOt2205Minutes.plus(nightOtDec);
    if (workedDec !== null) {
      totalWorkedMinutes = totalWorkedMinutes.plus(workedDec);
    }
    totalLateMinutes = totalLateMinutes.plus(lateDec);
    totalEarlyLeaveMinutes = totalEarlyLeaveMinutes.plus(earlyDec);

    return {
      summaryId: s.summaryId,
      employeeCode: s.employeeCode ?? '',
      fullNameEn: s.fullNameEn ?? '',
      fullNameKh: s.fullNameKh ?? '',
      workDate: formatExportDate(s.workDate),
      status: s.status,
      attendanceMode: s.attendanceMode,
      scanCount: s.scanCount,
      presentDayFraction: presentDec
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      absentDayFraction: absentDec
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      leaveDayFraction: leaveDec
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      regularHours: minutesToRoundedHours(dayNormalDec),
      night2205Hours: minutesToRoundedHours(nightNormalDec),
      dayOtHours: minutesToRoundedHours(dayOtDec),
      nightOt2205Hours: minutesToRoundedHours(nightOtDec),
      workedHours:
        workedDec !== null ? minutesToRoundedHours(workedDec) : '',
      lateMinutes: s.lateMinutes,
      earlyLeaveMinutes: s.earlyLeaveMinutes,
    };
  });

  const totalsRow: Record<string, string | number> = {
    summaryId: 'TOTAL / សរុប',
    employeeCode: `${filtered.length} record(s)`,
    scanCount: totalScans.toNumber(),
    presentDayFraction: totalPresentDays
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    absentDayFraction: totalAbsentDays
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    leaveDayFraction: totalLeaveDays
      .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
      .toNumber(),
    regularHours: minutesToRoundedHours(totalDayNormalMinutes),
    night2205Hours: minutesToRoundedHours(totalNight2205NormalMinutes),
    dayOtHours: minutesToRoundedHours(totalDayOtMinutes),
    nightOt2205Hours: minutesToRoundedHours(totalNightOt2205Minutes),
    workedHours: minutesToRoundedHours(totalWorkedMinutes),
    lateMinutes: totalLateMinutes.toNumber(),
    earlyLeaveMinutes: totalEarlyLeaveMinutes.toNumber(),
  };

  return buildStyledExcelWorkbook({
    sheetName: 'Attendance Summaries',
    title: 'NEXHR Daily Attendance Summaries — សង្ខេបវត្តមានប្រចាំថ្ងៃ',
    subtitle:
      'Regular, Day OT & Cambodia Labor Law Art. 144 Night OT (22:00–05:00) Ledger',
    periodLabel: meta?.periodLabel,
    columns,
    rows,
    totalsRow,
    footerNote:
      'Cambodia Labor Law Art. 144 statutory night-work window: 22:00–05:00. All hour totals computed using exact Decimal arithmetic (ROUND_HALF_EVEN).',
    maxRows: DEFAULT_MAX_EXPORT_ROWS,
  });
}

export async function buildExceptionsExportExcel(
  tenantId: string,
  exceptions: readonly AttendanceExceptionRecord[],
  meta?: AttendanceExportExcelMeta,
): Promise<Buffer> {
  const filtered = exceptions.filter((e) => e.tenantId === tenantId);
  const columns: readonly ExcelColumnDef[] = [
    { key: 'exceptionId', header: 'Exception ID', type: 'text' },
    { key: 'employeeId', header: 'Employee ID', type: 'text' },
    { key: 'employeeCode', header: 'Employee Code', type: 'text' },
    { key: 'fullNameEn', header: 'Full Name (EN)', type: 'text' },
    { key: 'fullNameKh', header: 'ឈ្មោះ (ខ្មែរ)', type: 'text' },
    { key: 'rawLogId', header: 'Raw Log ID', type: 'text' },
    { key: 'workDate', header: 'Work Date', type: 'date' },
    { key: 'exceptionType', header: 'Exception Type', type: 'text' },
    { key: 'status', header: 'Status', type: 'text' },
    { key: 'createdAt', header: 'Created At (UTC)', type: 'datetime' },
    { key: 'detailsJson', header: 'Details JSON', type: 'text' },
  ];

  const rows = filtered.map((e) => ({
    exceptionId: e.exceptionId,
    employeeId: e.employeeId ?? '',
    employeeCode: e.employeeCode ?? '',
    fullNameEn: e.fullNameEn ?? '',
    fullNameKh: e.fullNameKh ?? '',
    rawLogId: e.rawLogId ?? '',
    workDate: formatExportDate(e.workDate),
    exceptionType: e.exceptionType,
    status: e.status,
    createdAt: toSafeDateObject(e.createdAt),
    detailsJson: serializeJsonColumn(e.detailsJson ?? {}),
  }));

  return buildStyledExcelWorkbook({
    sheetName: 'Attendance Exceptions',
    title: 'NEXHR Attendance Exceptions — ករណីលើកលែងវត្តមាន',
    subtitle: 'Quarantined & Resolved Attendance Anomaly Queue',
    periodLabel: meta?.periodLabel,
    columns,
    rows,
    maxRows: DEFAULT_MAX_EXPORT_ROWS,
  });
}

export async function buildShiftTemplatesExportExcel(
  tenantId: string,
  templates: readonly ShiftScheduleTemplateRecord[],
): Promise<Buffer> {
  const filtered = templates.filter((t) => t.tenantId === tenantId);
  const columns: readonly ExcelColumnDef[] = [
    { key: 'shiftId', header: 'Shift ID', type: 'text' },
    { key: 'branchId', header: 'Branch ID', type: 'text' },
    { key: 'shiftName', header: 'Shift Name', type: 'text' },
    { key: 'startTime', header: 'Start Time', type: 'text', align: 'center' },
    { key: 'endTime', header: 'End Time', type: 'text', align: 'center' },
    { key: 'endDayOffset', header: 'End Day Offset', type: 'integer' },
    { key: 'durationMinutes', header: 'Duration (min)', type: 'integer' },
    { key: 'crossesMidnight', header: 'Crosses Midnight', align: 'center' },
    {
      key: 'isNight2205',
      header: 'Art. 144 Night (22:00–05:00)',
      align: 'center',
    },
    { key: 'breakMinutes', header: 'Break (min)', type: 'integer' },
    { key: 'breakPaid', header: 'Break Paid', align: 'center' },
    { key: 'graceMinutes', header: 'Grace (min)', type: 'integer' },
    { key: 'roundingMinutes', header: 'Rounding (min)', type: 'integer' },
    { key: 'priority', header: 'Priority', type: 'integer' },
    { key: 'weeklyPatternJson', header: 'Weekly Pattern', type: 'text' },
  ];

  const rows = filtered.map((t) => ({
    shiftId: t.shiftId,
    branchId: t.branchId ?? '',
    shiftName: t.shiftName,
    startTime: t.startTime ?? '',
    endTime: t.endTime ?? '',
    endDayOffset: t.endDayOffset,
    durationMinutes: t.durationMinutes ?? '',
    crossesMidnight: Boolean(t.crossesMidnight),
    isNight2205: doesShiftTemplateOverlapStatutoryNightWindow(t),
    breakMinutes: t.breakMinutes,
    breakPaid: Boolean(t.breakPaid),
    graceMinutes: t.graceMinutes,
    roundingMinutes: t.roundingMinutes,
    priority: t.priority,
    weeklyPatternJson: serializeJsonColumn(t.weeklyPatternJson ?? {}),
  }));

  return buildStyledExcelWorkbook({
    sheetName: 'Shift Templates',
    title: 'NEXHR Shift Schedule Templates — គំរូវេនការងារ',
    subtitle:
      'Branch-Scoped Work Shift Templates (Cambodia Labor Law Art. 144: 22:00–05:00)',
    columns,
    rows,
    footerNote:
      'Art. 144 Night indicator marks shift templates overlapping 22:00–05:00 local time.',
    maxRows: DEFAULT_MAX_EXPORT_ROWS,
  });
}

export async function buildDailySchedulesExportExcel(
  tenantId: string,
  schedules: readonly SavedDailyScheduleRecord[],
  meta?: AttendanceExportExcelMeta,
): Promise<Buffer> {
  const filtered = schedules.filter((s) => s.tenantId === tenantId);
  const columns: readonly ExcelColumnDef[] = [
    { key: 'dailySchedId', header: 'Daily Schedule ID', type: 'text' },
    { key: 'employeeId', header: 'Employee ID', type: 'text' },
    { key: 'shiftId', header: 'Shift Template ID', type: 'text' },
    { key: 'workDate', header: 'Work Date', type: 'date' },
    { key: 'attendanceMode', header: 'Attendance Mode', type: 'text' },
    { key: 'isNight2205', header: 'Night 22:00–05:00', align: 'center' },
    { key: 'isLocked', header: 'Locked', align: 'center' },
    {
      key: 'resolvedShiftSnap',
      header: 'Resolved Shift Snapshot',
      type: 'text',
    },
  ];

  const rows = filtered.map((s) => ({
    dailySchedId: s.dailySchedId,
    employeeId: s.employeeId,
    shiftId: s.shiftId ?? '',
    workDate: formatExportDate(s.workDate),
    attendanceMode: s.attendanceMode,
    isNight2205: Boolean(s.isNight2205),
    isLocked: Boolean(s.isLocked),
    resolvedShiftSnap: serializeJsonColumn(s.resolvedShiftSnap ?? {}),
  }));

  return buildStyledExcelWorkbook({
    sheetName: 'Daily Schedules',
    title: 'NEXHR Materialized Daily Schedules — កាលវិភាគការងារប្រចាំថ្ងៃ',
    subtitle:
      'RBAC-Scoped Daily Roster Snapshots (Cambodia Labor Law Art. 144: 22:00–05:00)',
    periodLabel: meta?.periodLabel,
    columns,
    rows,
    maxRows: DEFAULT_MAX_EXPORT_ROWS,
  });
}

export async function buildDailyScheduleImportTemplateExcel(): Promise<Buffer> {
  const columns: readonly TemplateColumnSpec[] = [
    {
      key: 'employeeId',
      header: 'employeeId',
      type: 'text',
      required: true,
      formatHint: 'UUID (e.g. 00000000-0000-4000-8000-000000000001)',
      descriptionEn:
        'Employee UUID within your authorized branch or group scope.',
      descriptionKh:
        'លេខសម្គាល់ UUID របស់បុគ្គលិកនៅក្នុងវិសាលភាពសាខា ឬក្រុមដែលអ្នកមានសិទ្ធិ។',
    },
    {
      key: 'shiftTemplateId',
      header: 'shiftTemplateId',
      type: 'text',
      required: true,
      formatHint: 'UUID of shift schedule template',
      descriptionEn:
        'Shift template UUID (tenant default or branch-matched shift). Night shifts overlapping 22:00–05:00 are auto-flagged per Art. 144.',
      descriptionKh:
        'លេខសម្គាល់ UUID នៃគំរូវេនការងារ។ វេនដែលប៉ះម៉ោងយប់ 22:00–05:00 (មាត្រា ១៤៤) នឹងត្រូវកំណត់ដោយស្វ័យប្រវត្តិ។',
    },
    {
      key: 'workDate',
      header: 'workDate',
      type: 'date',
      required: true,
      formatHint: 'YYYY-MM-DD (ISO-8601 calendar date)',
      descriptionEn:
        'Valid calendar date in YYYY-MM-DD format. Duplicate (employeeId, workDate) rows are rejected.',
      descriptionKh:
        'កាលបរិច្ឆេទការងារជាទម្រង់ YYYY-MM-DD។ ជួរដែលស្ទួន (employeeId, workDate) នឹងត្រូវបដិសេធ។',
    },
    {
      key: 'branchId',
      header: 'branchId',
      type: 'text',
      required: false,
      formatHint: 'Optional Branch UUID',
      descriptionEn:
        'Optional Branch UUID; when supplied, must match both employee branch and branch-scoped shift template.',
      descriptionKh:
        'លេខសម្គាល់ UUID របស់សាខា (ជាជម្រើស)។ បើបញ្ចូល ត្រូវតែត្រឹមត្រូវតាមសាខាបុគ្គលិក និងគំរូវេន។',
    },
  ];

  return buildTwoSheetTemplateWorkbook({
    title: 'NEXHR Daily Schedule Roster Import Template',
    titleKh: 'ទម្រង់នាំចូលកាលវិភាគការងារប្រចាំថ្ងៃ NEXHR',
    subtitle:
      'Enter daily schedule rows starting at Row 2 of "Template" matching POST /schedules/daily/bulk-upsert. Do not rename Row 1 headers.',
    columns,
    sampleRows: [
      {
        employeeId: '00000000-0000-4000-8000-000000000001',
        shiftTemplateId: '00000000-0000-4000-8000-000000000010',
        workDate: '2026-12-28',
        branchId: '00000000-0000-4000-8000-000000000002',
      },
    ],
  });
}
