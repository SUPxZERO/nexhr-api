import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { Action } from '../../../common/decorators/action.decorator';
import { BulkActionResponseDto } from '../../../common/dto/bulk-action.dto';
import {
  parseListQuery,
  SortDirection,
} from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import {
  StrictUuidPipe,
  assertUuid,
  parseOptionalUuid,
} from '../../../common/utils/uuid.util';
import type { LeaveStatusKey } from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  authorizeLeaveCancelScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  enforceLeaveDecisionScope,
  parseAttendanceDto,
  parseDateBound,
  requireActor,
  requireTenant,
  type AttendanceRequestLike,
} from './attendance-scope.util';
import {
  ApproveLeaveRequestResponseDto,
  BulkDecideLeaveRequestsDto,
  CancelLeaveRequestDto,
  CancelLeaveRequestResponseDto,
  CreateHolidayDto,
  CreateHolidayResponseDto,
  CreateLeaveRequestDto,
  HolidayCalendarResponseDto,
  ImportHolidaysCsvDto,
  ImportHolidaysCsvResponseDto,
  LeaveBalanceResponseDto,
  LeaveDecisionDto,
  LeaveEntitlementResponseDto,
  LeaveOverlapCheckDto,
  LeaveRequestListEnvelopeDto,
  LeaveRequestResponseDto,
  LeaveTypeResponseDto,
  OverlappingLeaveResponseDto,
  bulkDecideLeaveRequestsSchema,
  cancelLeaveRequestSchema,
  createHolidaySchema,
  createLeaveRequestSchema,
  importHolidaysCsvSchema,
  isValidStrictIsoDate,
  leaveDecisionSchema,
  leaveOverlapCheckSchema,
} from './dto/attendance-leave.dto';

const VALID_LEAVE_STATUSES = new Set<LeaveStatusKey>([
  'DRAFT',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
]);

const HOLIDAY_SORT_FIELDS = new Set([
  'observedDate',
  'officialKhDate',
  'holidayNameEn',
  'holidayNameKh',
]);

const LEAVE_TYPE_SORT_FIELDS = new Set([
  'code',
  'nameEn',
  'nameKh',
  'annualQuotaDays',
]);

const LEAVE_BALANCE_SORT_FIELDS = new Set([
  'year',
  'usedDays',
  'openingDays',
  'accruedDays',
]);

const LEAVE_REQUEST_SORT_FIELDS = new Set([
  'createdAt',
  'startDate',
  'endDate',
  'status',
  'leaveType',
  'totalDays',
]);

const MAX_LIST_LIMIT = 200;
const STRICT_YEAR_REGEX = /^\d{4}$/;
const STRICT_INT_REGEX = /^\d+$/;

const HOLIDAYS_EXPORT_FILENAME_BASE = 'nexhr-holidays';
const HOLIDAYS_IMPORT_TEMPLATE_FILENAME_BASE = 'nexhr-holidays-import-template';
const LEAVE_BALANCES_EXPORT_FILENAME_BASE = 'nexhr-leave-balances';
const LEAVE_REQUESTS_EXPORT_FILENAME_BASE = 'nexhr-leave-requests';

function parseOptionalYear(raw: unknown): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      'year must be an integer between 1970 and 2100.',
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!STRICT_YEAR_REGEX.test(trimmed)) {
    throw new BadRequestException(
      'year must be an integer between 1970 and 2100.',
    );
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1970 || num > 2100) {
    throw new BadRequestException(
      'year must be an integer between 1970 and 2100.',
    );
  }
  return num;
}

function parseOptionalLeaveStatus(raw: unknown): LeaveStatusKey | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      `status must be one of: ${Array.from(VALID_LEAVE_STATUSES).join(', ')}.`,
    );
  }
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return undefined;
  if (!VALID_LEAVE_STATUSES.has(trimmed as LeaveStatusKey)) {
    throw new BadRequestException(
      `status must be one of: ${Array.from(VALID_LEAVE_STATUSES).join(', ')}.`,
    );
  }
  return trimmed as LeaveStatusKey;
}

function parseOptionalBoundedString(
  raw: unknown,
  fieldName: string,
  maxLength: number,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(`${fieldName} must be a string.`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} must not exceed ${maxLength} characters.`,
    );
  }
  return trimmed;
}

function parseStrictSortBy(
  raw: unknown,
  allowlist: ReadonlySet<string>,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      `sortBy must be one of: ${Array.from(allowlist).join(', ')}.`,
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!allowlist.has(trimmed)) {
    throw new BadRequestException(
      `sortBy must be one of: ${Array.from(allowlist).join(', ')}.`,
    );
  }
  return trimmed;
}

function parseStrictSortDir(raw: unknown): SortDirection | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException('sortDir must be "asc" or "desc".');
  }
  const lower = raw.trim().toLowerCase();
  if (!lower) return undefined;
  if (lower === SortDirection.ASC) return SortDirection.ASC;
  if (lower === SortDirection.DESC) return SortDirection.DESC;
  throw new BadRequestException('sortDir must be "asc" or "desc".');
}

function parseStrictOptionalLimit(
  raw: unknown,
  max = MAX_LIST_LIMIT,
): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new BadRequestException(
      `limit must be an integer between 1 and ${max}.`,
    );
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return undefined;
  if (!STRICT_INT_REGEX.test(trimmed)) {
    throw new BadRequestException(
      `limit must be an integer between 1 and ${max}.`,
    );
  }
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > max) {
    throw new BadRequestException(
      `limit must be an integer between 1 and ${max}.`,
    );
  }
  return num;
}

function parseStrictQueryDateBound(
  raw: unknown,
  fieldName: string,
  isEnd: boolean,
): Date | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      `${fieldName} must be a valid ISO-8601 calendar date/time.`,
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!isValidStrictIsoDate(trimmed)) {
    throw new BadRequestException(
      `${fieldName} must be a valid ISO-8601 calendar date/time (no impossible dates such as 2026-02-31).`,
    );
  }
  return parseDateBound(trimmed, isEnd);
}

function parseStrictOptionalBoolean(
  raw: unknown,
  fieldName: string,
): boolean | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'boolean') return raw;
  if (typeof raw !== 'string') {
    throw new BadRequestException(`${fieldName} must be "true" or "false".`);
  }
  const lower = raw.trim().toLowerCase();
  if (!lower) return undefined;
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  throw new BadRequestException(`${fieldName} must be "true" or "false".`);
}

function parseYearsOfService(raw: unknown): number {
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    throw new BadRequestException(
      'yearsOfService must be a finite number between 0 and 100.',
    );
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new BadRequestException(
      'yearsOfService must be a finite number between 0 and 100.',
    );
  }
  return num;
}

function parseValidatedLeaveRequestFilters(rawQuery: Record<string, unknown>) {
  const employeeId = parseOptionalUuid(rawQuery.employeeId, 'employeeId');
  const branchId = parseOptionalUuid(rawQuery.branchId, 'branchId');
  const status = parseOptionalLeaveStatus(rawQuery.status);
  const leaveType = parseOptionalBoundedString(
    rawQuery.leaveType,
    'leaveType',
    64,
  );
  const rawDateFrom =
    rawQuery.dateFrom !== undefined ? rawQuery.dateFrom : rawQuery.fromDate;
  const rawDateTo =
    rawQuery.dateTo !== undefined ? rawQuery.dateTo : rawQuery.toDate;
  const dateFrom = parseStrictQueryDateBound(rawDateFrom, 'dateFrom', false);
  const dateTo = parseStrictQueryDateBound(rawDateTo, 'dateTo', true);
  if (dateFrom && dateTo && dateTo.getTime() < dateFrom.getTime()) {
    throw new BadRequestException('dateTo must be on or after dateFrom.');
  }
  const sortBy = parseStrictSortBy(rawQuery.sortBy, LEAVE_REQUEST_SORT_FIELDS);
  const sortDir = parseStrictSortDir(rawQuery.sortDir);
  const limit = parseStrictOptionalLimit(rawQuery.limit, MAX_LIST_LIMIT);
  const includeFacets = parseStrictOptionalBoolean(
    rawQuery.includeFacets,
    'includeFacets',
  );
  if (
    rawQuery.q !== undefined &&
    rawQuery.q !== null &&
    typeof rawQuery.q !== 'string'
  ) {
    throw new BadRequestException('q must be a string.');
  }
  if (typeof rawQuery.q === 'string' && rawQuery.q.trim().length > 200) {
    throw new BadRequestException('q must not exceed 200 characters.');
  }
  if (
    rawQuery.cursor !== undefined &&
    rawQuery.cursor !== null &&
    (typeof rawQuery.cursor !== 'string' || rawQuery.cursor.length > 512)
  ) {
    throw new BadRequestException(
      'cursor must be a valid string (max 512 chars).',
    );
  }
  const listQuery = parseListQuery(rawQuery);
  return {
    employeeId,
    branchId,
    status,
    leaveType,
    q: listQuery.q,
    dateFrom,
    dateTo,
    sortBy,
    sortDir: sortDir ?? listQuery.sortDir,
    cursor: listQuery.cursor,
    limit: limit ?? listQuery.limit,
    includeFacets: includeFacets ?? listQuery.includeFacets,
  };
}

/**
 * Layer 2 REST Controller for Holidays & Leave Management.
 * Tenant and actor contexts are strictly derived from @CurrentTenant() / @CurrentUser().
 */
@ApiTags('leave-holidays')
@Controller('')
export class LeaveController {
  constructor(private readonly attendanceService: AttendanceLeaveService) {}

  @Get('holidays')
  @RequirePermission('holidays:read', 'SELF')
  @ApiOperation({
    summary:
      'Get tenant holiday calendar for a given year (optionally merged with per-branch overrides via ?branchId=)',
  })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'Tenant holiday calendar entries',
    type: [HolidayCalendarResponseDto],
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  getHolidayCalendar(
    @CurrentTenant() tenantId: string | null,
    @Query('year') year?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
    @Query('branchId') branchId?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const resolvedYear = parseOptionalYear(year) ?? new Date().getUTCFullYear();
    const validatedBranchId = parseOptionalUuid(branchId, 'branchId');
    return this.attendanceService.getHolidayCalendar(
      resolvedTenantId,
      resolvedYear,
      {
        ...(validatedBranchId ? { branchId: validatedBranchId } : {}),
        q: parseOptionalBoundedString(q, 'q', 200),
        sortBy: parseStrictSortBy(sortBy, HOLIDAY_SORT_FIELDS),
        sortDir: parseStrictSortDir(sortDir),
        limit: parseStrictOptionalLimit(limit),
      },
    );
  }

  @Get('holidays/export')
  @RequirePermission('holidays:read', 'SELF')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export tenant holiday calendar entries for a given year as a styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    description: 'Export format: xlsx (default) or csv.',
  })
  @ApiOkResponse({
    description:
      'Styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) export of tenant holiday calendar entries',
    content: {
      [XLSX_MIME_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
      [CSV_MIME_TYPE]: {
        schema: { type: 'string' },
      },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async exportHolidays(
    @CurrentTenant() tenantId: string | null,
    @Query('year') year?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('format') format?: string,
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string> {
    const resolvedTenantId = requireTenant(tenantId);
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');
    const resolvedYear = parseOptionalYear(year) ?? new Date().getUTCFullYear();
    const options = {
      q: parseOptionalBoundedString(q, 'q', 200),
      sortBy: parseStrictSortBy(sortBy, HOLIDAY_SORT_FIELDS),
      sortDir: parseStrictSortDir(sortDir),
    };

    if (resolvedFormat === 'csv') {
      const csvText = await this.attendanceService.exportHolidaysCsv(
        resolvedTenantId,
        resolvedYear,
        options,
      );
      if (res) {
        sendSpreadsheetResponse(res, {
          format: 'csv',
          filenameBase: HOLIDAYS_EXPORT_FILENAME_BASE,
          csvText,
        });
      }
      return csvText;
    }

    const xlsxBuffer = await this.attendanceService.exportHolidaysExcel(
      resolvedTenantId,
      resolvedYear,
      options,
    );
    if (res) {
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: HOLIDAYS_EXPORT_FILENAME_BASE,
        xlsxBuffer,
      });
    }
    return xlsxBuffer;
  }

  @Get('holidays/import-template')
  @RequirePermission('holidays:read', 'SELF')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Download 2-sheet Excel (.xlsx, default: Template with dropdowns & Cambodian public holiday samples + bilingual EN/KH Instructions) or UTF-8 BOM CSV (?format=csv) import template',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    description: 'Template format: xlsx (default 2-sheet workbook) or csv.',
  })
  @ApiOkResponse({
    description:
      '2-sheet Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) template matching POST /holidays/import columns',
    content: {
      [XLSX_MIME_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
      [CSV_MIME_TYPE]: {
        schema: { type: 'string' },
      },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async downloadHolidayImportTemplate(
    @CurrentTenant() tenantId: string | null,
    @Query('format') format?: string,
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string> {
    requireTenant(tenantId);
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');

    if (resolvedFormat === 'csv') {
      const csvText = this.attendanceService.getHolidayImportTemplateCsv();
      if (res) {
        sendSpreadsheetResponse(res, {
          format: 'csv',
          filenameBase: HOLIDAYS_IMPORT_TEMPLATE_FILENAME_BASE,
          csvText,
        });
      }
      return csvText;
    }

    const xlsxBuffer =
      await this.attendanceService.getHolidayImportTemplateExcel();
    if (res) {
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: HOLIDAYS_IMPORT_TEMPLATE_FILENAME_BASE,
        xlsxBuffer,
      });
    }
    return xlsxBuffer;
  }

  @Post('holidays')
  @Action('holidays.calendar.write')
  @RequirePermission('holidays:write', 'TENANT')
  @ApiOperation({
    summary:
      'Create a tenant holiday calendar entry with 7-case weekend/leave clash resolution',
  })
  @ApiCreatedResponse({
    description: 'Holiday entry created with resolved clash rule',
    type: CreateHolidayResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  createHoliday(
    @CurrentTenant() tenantId: string | null,
    @Body() rawDto: CreateHolidayDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseAttendanceDto(createHolidaySchema, rawDto);
    return this.attendanceService.createHoliday({
      tenantId: resolvedTenantId,
      branchId: dto.branchId ?? null,
      officialKhDate: new Date(dto.officialKhDate),
      holidayNameKh: dto.holidayNameKh,
      holidayNameEn: dto.holidayNameEn,
      calendarMode: dto.calendarMode,
      year: dto.year,
      isAnnualLeaveOverlap: dto.isAnnualLeaveOverlap,
      isConsecutiveHoliday: dto.isConsecutiveHoliday,
      hasRestDaySwap: dto.hasRestDaySwap,
      isCustomTenantOverride: dto.isCustomTenantOverride,
      weekendRestDayIndexes: dto.weekendRestDayIndexes,
    });
  }

  @Post('holidays/import')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('holidays:write', 'TENANT')
  @ApiOperation({
    summary:
      'Import tenant holidays from Excel (.xlsx, zip-bomb & macro protected via fileBase64) or UTF-8 CSV (csvText/fileBase64) with dry-run preview, strict calendar date validation, idempotent date upsert, and WORM audit',
  })
  @ApiBody({ type: ImportHolidaysCsvDto })
  @ApiOkResponse({
    description: 'Holiday spreadsheet dry-run preview or committed import summary',
    type: ImportHolidaysCsvResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  importHolidaysCsv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: ImportHolidaysCsvDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(importHolidaysCsvSchema, rawDto);
    return this.attendanceService.importHolidaysCsv(
      resolvedTenantId,
      actorUserId,
      dto,
    );
  }

  @Get('leave/types')
  @RequirePermission('leave:types:read', 'SELF')
  @ApiOperation({
    summary: 'List tenant leave types catalog (accessible to SELF-scoped employees)',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of leave types',
    type: [LeaveTypeResponseDto],
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  listLeaveTypes(
    @CurrentTenant() tenantId: string | null,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listLeaveTypes(resolvedTenantId, {
      q: parseOptionalBoundedString(q, 'q', 200),
      sortBy: parseStrictSortBy(sortBy, LEAVE_TYPE_SORT_FIELDS),
      sortDir: parseStrictSortDir(sortDir),
      limit: parseStrictOptionalLimit(limit),
    });
  }

  @Get('leave/balances')
  @RequirePermission('leave:balances:read', 'SELF')
  @ApiOperation({
    summary:
      'List leave balances with computed remainingDays, leaveType metadata, and employee name/code',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'leaveTypeId', required: false, type: String })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of leave balance ledgers',
    type: [LeaveBalanceResponseDto],
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listLeaveBalances(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('leaveTypeId') leaveTypeId?: string,
    @Query('year') year?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = parseOptionalUuid(employeeId, 'employeeId');
    const validatedLeaveTypeId = parseOptionalUuid(leaveTypeId, 'leaveTypeId');
    const validatedYear = parseOptionalYear(year);
    const validatedQ = parseOptionalBoundedString(q, 'q', 200);
    const validatedSortBy = parseStrictSortBy(
      sortBy,
      LEAVE_BALANCE_SORT_FIELDS,
    );
    const validatedSortDir = parseStrictSortDir(sortDir);
    const validatedLimit = parseStrictOptionalLimit(limit);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedEmployeeId,
      undefined,
      req,
    );
    return this.attendanceService.listLeaveBalances({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
      departmentId: scoped.departmentId,
      ...(scoped.departmentIds ? { departmentIds: scoped.departmentIds } : {}),
      managerEmployeeId: scoped.managerEmployeeId,
      leaveTypeId: validatedLeaveTypeId,
      year: validatedYear,
      q: validatedQ,
      sortBy: validatedSortBy,
      sortDir: validatedSortDir,
      limit: validatedLimit,
    });
  }

  @Get('leave/balances/export')
  @RequirePermission('leave:balances:read', 'SELF')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and filtered leave balances as a styled Excel (.xlsx, default, with entitled/used/pending/available decimal columns & exact Decimal totals footer) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'leaveTypeId', required: false, type: String })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    description: 'Export format: xlsx (default) or csv.',
  })
  @ApiOkResponse({
    description:
      'Styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) export of RBAC-scoped leave balance ledgers',
    content: {
      [XLSX_MIME_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
      [CSV_MIME_TYPE]: {
        schema: { type: 'string' },
      },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async exportLeaveBalances(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('leaveTypeId') leaveTypeId?: string,
    @Query('year') year?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Req() req?: AttendanceRequestLike,
    @Query('format') format?: string,
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string> {
    const resolvedTenantId = requireTenant(tenantId);
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');
    const validatedEmployeeId = parseOptionalUuid(employeeId, 'employeeId');
    const validatedLeaveTypeId = parseOptionalUuid(leaveTypeId, 'leaveTypeId');
    const validatedYear = parseOptionalYear(year);
    const validatedQ = parseOptionalBoundedString(q, 'q', 200);
    const validatedSortBy = parseStrictSortBy(
      sortBy,
      LEAVE_BALANCE_SORT_FIELDS,
    );
    const validatedSortDir = parseStrictSortDir(sortDir);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedEmployeeId,
      undefined,
      req,
    );
    const exportQuery = {
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
      departmentId: scoped.departmentId,
      ...(scoped.departmentIds ? { departmentIds: scoped.departmentIds } : {}),
      managerEmployeeId: scoped.managerEmployeeId,
      leaveTypeId: validatedLeaveTypeId,
      year: validatedYear,
      q: validatedQ,
      sortBy: validatedSortBy,
      sortDir: validatedSortDir,
    };

    if (resolvedFormat === 'csv') {
      const csvText =
        await this.attendanceService.exportLeaveBalancesCsv(exportQuery);
      if (res) {
        sendSpreadsheetResponse(res, {
          format: 'csv',
          filenameBase: LEAVE_BALANCES_EXPORT_FILENAME_BASE,
          csvText,
        });
      }
      return csvText;
    }

    const xlsxBuffer =
      await this.attendanceService.exportLeaveBalancesExcel(exportQuery);
    if (res) {
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: LEAVE_BALANCES_EXPORT_FILENAME_BASE,
        xlsxBuffer,
      });
    }
    return xlsxBuffer;
  }

  @Get('leave/requests')
  @RequirePermission('leave:requests:read', 'SELF')
  @ApiOperation({
    summary:
      'List leave requests for the active tenant (SELF/GROUP/BRANCH/TENANT scoped) with ListEnvelope pagination, bilingual search, sorting, and optional facets',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'leaveType', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  @ApiQuery({ name: 'fromDate', required: false, type: String, deprecated: true })
  @ApiQuery({ name: 'toDate', required: false, type: String, deprecated: true })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'includeFacets', required: false, type: Boolean })
  @ApiOkResponse({
    description: 'Paginated list envelope of leave requests',
    type: LeaveRequestListEnvelopeDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listLeaveRequests(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const filters = parseValidatedLeaveRequestFilters(rawQuery);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      filters.employeeId,
      filters.branchId,
      req,
    );
    return this.attendanceService.listLeaveRequests({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
      departmentId: scoped.departmentId,
      ...(scoped.departmentIds ? { departmentIds: scoped.departmentIds } : {}),
      managerEmployeeId: scoped.managerEmployeeId,
      status: filters.status,
      leaveType: filters.leaveType,
      q: filters.q,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      sortBy: filters.sortBy,
      sortDir: filters.sortDir,
      cursor: filters.cursor,
      limit: filters.limit,
      includeFacets: filters.includeFacets,
    });
  }

  @Get('leave/requests/export')
  @RequirePermission('leave:requests:read', 'SELF')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and server-filtered leave requests as a styled Excel (.xlsx, default, with typed dates & decimal days) or UTF-8 BOM CWE-1236-safe CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'leaveType', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  @ApiQuery({ name: 'fromDate', required: false, type: String, deprecated: true })
  @ApiQuery({ name: 'toDate', required: false, type: String, deprecated: true })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({
    name: 'format',
    required: false,
    enum: [...SPREADSHEET_FORMATS],
    description: 'Export format: xlsx (default) or csv.',
  })
  @ApiOkResponse({
    description:
      'Styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) export of RBAC-scoped leave requests',
    content: {
      [XLSX_MIME_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
      [CSV_MIME_TYPE]: {
        schema: { type: 'string' },
      },
    },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async exportLeaveRequests(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string> {
    const resolvedTenantId = requireTenant(tenantId);
    const resolvedFormat = parseSpreadsheetFormat(rawQuery.format, 'xlsx');
    const filters = parseValidatedLeaveRequestFilters(rawQuery);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      filters.employeeId,
      filters.branchId,
      req,
    );
    const exportQuery = {
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
      departmentId: scoped.departmentId,
      ...(scoped.departmentIds ? { departmentIds: scoped.departmentIds } : {}),
      managerEmployeeId: scoped.managerEmployeeId,
      status: filters.status,
      leaveType: filters.leaveType,
      q: filters.q,
      dateFrom: filters.dateFrom,
      dateTo: filters.dateTo,
      sortBy: filters.sortBy,
      sortDir: filters.sortDir,
    };

    if (resolvedFormat === 'csv') {
      const csvText =
        await this.attendanceService.exportLeaveRequestsCsv(exportQuery);
      if (res) {
        sendSpreadsheetResponse(res, {
          format: 'csv',
          filenameBase: LEAVE_REQUESTS_EXPORT_FILENAME_BASE,
          csvText,
        });
      }
      return csvText;
    }

    const xlsxBuffer =
      await this.attendanceService.exportLeaveRequestsExcel(exportQuery);
    if (res) {
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: LEAVE_REQUESTS_EXPORT_FILENAME_BASE,
        xlsxBuffer,
      });
    }
    return xlsxBuffer;
  }

  @Post('leave/requests')
  @RequirePermission('leave:requests:write', 'SELF')
  @ApiOperation({
    summary:
      'Submit a new leave request with holiday exclusion, balance verification, GiST overlap check, and ApprovalWorkflowInstance creation',
  })
  @ApiCreatedResponse({
    description: 'Leave request submitted (PENDING)',
    type: LeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async createLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: CreateLeaveRequestDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(createLeaveRequestSchema, rawDto);
    await enforceEmployeeWriteScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
      undefined,
      req,
    );
    return this.attendanceService.createLeaveRequest({
      tenantId: resolvedTenantId,
      employeeId: dto.employeeId,
      actorUserId,
      leaveTypeId: dto.leaveTypeId ?? null,
      leaveType: dto.leaveType,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
      totalDays: dto.totalDays,
      sickMonthTier: dto.sickMonthTier ?? null,
      reason: dto.reason ?? null,
    });
  }

  @Post('leave/requests/bulk-decide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:approve', 'GROUP')
  @ApiOperation({
    summary:
      'Bulk approve or reject up to 200 unique PENDING leave requests with per-item RBAC scope, Four-Eyes SoD, FSM validation, and WORM audit',
  })
  @ApiBody({ type: BulkDecideLeaveRequestsDto })
  @ApiOkResponse({
    description: 'Canonical per-item bulk decision summary',
    type: BulkActionResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async bulkDecideLeaveRequests(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: BulkDecideLeaveRequestsDto,
    @Req() req?: AttendanceRequestLike,
  ): Promise<BulkActionResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(bulkDecideLeaveRequestsSchema, rawDto);
    return this.attendanceService.bulkDecideLeaveRequests({
      tenantId: resolvedTenantId,
      actorUserId,
      ids: dto.ids,
      decision: dto.decision,
      reason: dto.reason ?? dto.comment,
      authorizeItemScope: (leaveId) =>
        enforceLeaveDecisionScope(
          this.attendanceService,
          resolvedTenantId,
          user,
          leaveId,
          req,
        ),
    });
  }

  @Post('leave/requests/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:approve', 'GROUP')
  @ApiOperation({
    summary:
      'Approve a leave request (Four-Eyes SoD + GROUP/BRANCH scope + holiday exclusion + atomic balance deduction + ApprovalActionLog + WORM audit)',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID', format: 'uuid' })
  @ApiOkResponse({
    description: 'Leave request approved atomically',
    type: ApproveLeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async approveLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) leaveId: string,
    @Body() rawDto: LeaveDecisionDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const validatedLeaveId = assertUuid(leaveId, 'id');
    const dto = parseAttendanceDto(leaveDecisionSchema, rawDto ?? {});
    await enforceLeaveDecisionScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedLeaveId,
      req,
    );
    return this.attendanceService.approveLeaveRequest(
      resolvedTenantId,
      validatedLeaveId,
      actorUserId,
      dto.comment,
    );
  }

  @Post('leave/requests/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:approve', 'GROUP')
  @ApiOperation({
    summary:
      'Reject a PENDING leave request (Four-Eyes SoD + GROUP/BRANCH scope + ApprovalActionLog + WORM audit)',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID', format: 'uuid' })
  @ApiOkResponse({
    description: 'Leave request rejected',
    type: LeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async rejectLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) leaveId: string,
    @Body() rawDto: LeaveDecisionDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const validatedLeaveId = assertUuid(leaveId, 'id');
    const dto = parseAttendanceDto(leaveDecisionSchema, rawDto ?? {});
    await enforceLeaveDecisionScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedLeaveId,
      req,
    );
    return this.attendanceService.rejectLeaveRequest(
      resolvedTenantId,
      validatedLeaveId,
      actorUserId,
      dto.comment,
    );
  }

  @Post('leave/requests/:leaveId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:write', 'SELF')
  @ApiOperation({
    summary:
      'Cancel a leave request (self-cancel on PENDING, or atomic balance refund when HR/Manager cancels APPROVED leave)',
  })
  @ApiParam({
    name: 'leaveId',
    description: 'Leave request UUID',
    type: String,
    format: 'uuid',
  })
  @ApiOkResponse({
    description:
      'Leave request cancelled (with atomic balance refund if APPROVED)',
    type: CancelLeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async cancelLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('leaveId', new StrictUuidPipe('leaveId')) leaveId: string,
    @Body() rawDto?: CancelLeaveRequestDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const validatedLeaveId = assertUuid(leaveId, 'leaveId');
    const dto = parseAttendanceDto(cancelLeaveRequestSchema, rawDto ?? {});
    const { allowApprovedCancel } = await authorizeLeaveCancelScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedLeaveId,
      req,
    );
    return this.attendanceService.cancelLeaveRequest({
      tenantId: resolvedTenantId,
      leaveId: validatedLeaveId,
      actorUserId,
      allowApprovedCancel,
      reason: dto.reason ?? dto.comment,
    });
  }

  @Post('leave/check-overlap')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:read', 'SELF')
  @ApiOperation({
    summary:
      "Check overlapping leave requests using PostgreSQL GiST range ('[]' inclusive)",
  })
  @ApiOkResponse({
    description: 'List of overlapping PENDING/APPROVED leave requests',
    type: [OverlappingLeaveResponseDto],
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async checkLeaveOverlap(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: LeaveOverlapCheckDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseAttendanceDto(leaveOverlapCheckSchema, rawDto);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
      undefined,
      req,
    );
    return this.attendanceService.checkLeaveOverlaps({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId ?? dto.employeeId,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
      excludeLeaveId: dto.excludeLeaveId,
    });
  }

  @Get('leave/entitlement')
  @RequirePermission('leave:entitlement:read', 'SELF')
  @ApiOperation({
    summary: 'Estimate Cambodia statutory annual leave entitlement by tenure',
  })
  @ApiQuery({ name: 'yearsOfService', required: false, type: Number })
  @ApiOkResponse({
    description: 'Annual leave entitlement estimate',
    type: LeaveEntitlementResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  estimateLeaveEntitlement(@Query('yearsOfService') yearsOfService?: string) {
    return this.attendanceService.estimateAnnualLeaveEntitlement(
      parseYearsOfService(yearsOfService),
    );
  }
}
