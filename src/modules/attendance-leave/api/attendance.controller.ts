import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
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
import {
  BulkActionResponseDto,
  BulkItemStatus,
  buildBulkActionResponse,
  type BulkItemResultDto,
} from '../../../common/dto/bulk-action.dto';
import {
  type ListEnvelope,
  parseListQuery,
  SortDirection,
} from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import { DEFAULT_MAX_EXPORT_ROWS } from '../../../common/utils/csv-export.util';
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
import type { ExceptionResolutionAction } from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  assertDateRangeOrder,
  enforceBranchScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  enforceExceptionResolutionScope,
  parseAttendanceDto,
  parseBoundedQueryString,
  parseDateBound,
  requireActor,
  requireTenant,
  type AttendanceRequestLike,
} from './attendance-scope.util';
import {
  BulkExceptionResolutionStatus,
  BulkResolveAttendanceExceptionsDto,
  EXCEPTIONS_EXPORT_FILENAME_BASE,
  PUNCHES_EXPORT_FILENAME_BASE,
  SUMMARIES_EXPORT_FILENAME_BASE,
  buildExceptionsExportCsv,
  buildExceptionsExportExcel,
  buildPunchesExportCsv,
  buildPunchesExportExcel,
  buildSummariesExportCsv,
  buildSummariesExportExcel,
  bulkResolveAttendanceExceptionsSchema,
  formatExportDateRangeLabel,
} from './dto/attendance-export-bulk.dto';
import {
  AttendanceExceptionListEnvelopeDto,
  AttendanceModeResponseDto,
  AttendancePunchListEnvelopeDto,
  DailyAttendanceSummaryListEnvelopeDto,
  IngestPunchDto,
  IngestPunchResponseDto,
  OfflinePunchSyncBatchDto,
  OfflinePunchSyncBatchResponseDto,
  PUNCH_SOURCES,
  QrTokenResponseDto,
  ResolveAttendanceExceptionDto,
  ResolveAttendanceExceptionResponseDto,
  SplitOtPreviewDto,
  SplitOtPreviewResponseDto,
  type RestPunchSourceKey,
  ingestPunchSchema,
  offlinePunchSyncBatchSchema,
  resolveAttendanceExceptionSchema,
  splitOtPreviewSchema,
} from './dto/attendance-leave.dto';

const EXPORT_PAGE_SIZE = 200;
const MAX_EXPORT_PAGES = Math.ceil((DEFAULT_MAX_EXPORT_ROWS + 1) / EXPORT_PAGE_SIZE) + 2;

function parseOptionalPunchSource(
  raw: unknown,
): RestPunchSourceKey | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new BadRequestException(
      `Invalid source filter. Allowed: ${PUNCH_SOURCES.join(', ')}.`,
    );
  }
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return undefined;
  if (!(PUNCH_SOURCES as readonly string[]).includes(trimmed)) {
    throw new BadRequestException(
      `Invalid source filter "${trimmed}". Allowed: ${PUNCH_SOURCES.join(', ')}.`,
    );
  }
  return trimmed as RestPunchSourceKey;
}

async function collectPaginatedExportRows<T>(
  fetchPage: (cursor: string | undefined, limit: number) => Promise<ListEnvelope<T>>,
): Promise<T[]> {
  const rows: T[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let page = 0; page < MAX_EXPORT_PAGES; page += 1) {
    const remainingBudget = DEFAULT_MAX_EXPORT_ROWS + 1 - rows.length;
    if (remainingBudget <= 0) {
      break;
    }
    const pageLimit = Math.min(EXPORT_PAGE_SIZE, remainingBudget);
    const envelope = await fetchPage(cursor, pageLimit);
    if (Array.isArray(envelope?.items) && envelope.items.length > 0) {
      rows.push(...envelope.items);
    }
    if (rows.length > DEFAULT_MAX_EXPORT_ROWS) {
      break;
    }
    const nextCursor = envelope?.pageInfo?.nextCursor ?? null;
    if (!envelope?.pageInfo?.hasNextPage || !nextCursor) {
      break;
    }
    if (seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return rows;
}

function classifyBulkExceptionError(err: unknown): {
  errorCode: string;
  message: string;
} {
  if (err instanceof ForbiddenException) {
    const msg = err.message || 'Access denied.';
    return {
      errorCode: msg.includes('Four-Eyes')
        ? 'FOUR_EYES_VIOLATION'
        : 'FORBIDDEN',
      message: msg,
    };
  }
  if (err instanceof NotFoundException) {
    return {
      errorCode: 'NOT_FOUND',
      message: err.message || 'Attendance exception not found.',
    };
  }
  if (err instanceof ConflictException) {
    return {
      errorCode: 'CONFLICT',
      message: err.message || 'Only OPEN attendance exceptions can be resolved.',
    };
  }
  if (err instanceof BadRequestException) {
    return {
      errorCode: 'BAD_REQUEST',
      message: err.message || 'Invalid attendance exception request.',
    };
  }
  return {
    errorCode: 'INTERNAL_ERROR',
    message: 'Failed to resolve attendance exception.',
  };
}

/**
 * Layer 2 REST Controller for Attendance operations.
 * Tenant and actor contexts are strictly derived from @CurrentTenant() / @CurrentUser().
 * Never imports PrismaService, TenantPrismaService, or @prisma/client.
 */
@ApiTags('attendance')
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceLeaveService) {}

  @Get('modes')
  @RequirePermission('attendance:modes:read', 'SELF')
  @ApiOperation({
    summary: 'List all 8 registered flexible attendance modes and R1 flags',
  })
  @ApiOkResponse({
    description: 'Registered flexible attendance modes',
    type: [AttendanceModeResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  listModes() {
    return this.attendanceService.listAttendanceModes();
  }

  @Get('punches')
  @RequirePermission('attendance:punches:read', 'SELF')
  @ApiOperation({
    summary:
      'List attendance punches for the active tenant (SELF/GROUP/BRANCH/TENANT scoped) with ListEnvelope pagination, bilingual search, sorting, and optional facets',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'source', required: false, enum: PUNCH_SOURCES })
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
    description: 'Paginated list envelope of attendance punches',
    type: AttendancePunchListEnvelopeDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listPunches(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const listQuery = parseListQuery(rawQuery);
    const employeeId = parseOptionalUuid(rawQuery.employeeId, 'employeeId');
    const branchId = parseOptionalUuid(rawQuery.branchId, 'branchId');
    const source = parseOptionalPunchSource(rawQuery.source);
    const dateFrom = parseDateBound(listQuery.dateFrom, false, 'dateFrom');
    const dateTo = parseDateBound(listQuery.dateTo, true, 'dateTo');
    assertDateRangeOrder(dateFrom, dateTo, 'dateFrom', 'dateTo');

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      branchId,
      req,
    );
    return this.attendanceService.listPunches({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
      departmentId: scoped.departmentId,
      ...(scoped.departmentIds ? { departmentIds: scoped.departmentIds } : {}),
      managerEmployeeId: scoped.managerEmployeeId,
      source,
      q: listQuery.q,
      dateFrom,
      dateTo,
      sortBy: listQuery.sortBy,
      sortDir: listQuery.sortDir,
      cursor: listQuery.cursor,
      limit: listQuery.limit,
      includeFacets: listQuery.includeFacets,
    });
  }

  @Get('punches/export')
  @RequirePermission('attendance:punches:read', 'SELF')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and server-filtered attendance punches as a styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'source', required: false, enum: PUNCH_SOURCES })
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
      'Styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) export of filtered attendance punches',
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
  async exportPunches(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string> {
    const resolvedTenantId = requireTenant(tenantId);
    const format = parseSpreadsheetFormat(rawQuery.format, 'xlsx');
    const listQuery = parseListQuery(rawQuery);
    const employeeId = parseOptionalUuid(rawQuery.employeeId, 'employeeId');
    const branchId = parseOptionalUuid(rawQuery.branchId, 'branchId');
    const source = parseOptionalPunchSource(rawQuery.source);
    const dateFrom = parseDateBound(listQuery.dateFrom, false, 'dateFrom');
    const dateTo = parseDateBound(listQuery.dateTo, true, 'dateTo');
    assertDateRangeOrder(dateFrom, dateTo, 'dateFrom', 'dateTo');

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      branchId,
      req,
    );

    const rows = await collectPaginatedExportRows((cursor, limit) =>
      this.attendanceService.listPunches({
        tenantId: resolvedTenantId,
        employeeId: scoped.employeeId,
        branchId: scoped.branchId,
        ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
        departmentId: scoped.departmentId,
        ...(scoped.departmentIds
          ? { departmentIds: scoped.departmentIds }
          : {}),
        managerEmployeeId: scoped.managerEmployeeId,
        source,
        q: listQuery.q,
        dateFrom,
        dateTo,
        sortBy: listQuery.sortBy,
        sortDir: listQuery.sortDir,
        cursor,
        limit,
        includeFacets: false,
      }),
    );

    if (format === 'csv') {
      const csvText = buildPunchesExportCsv(resolvedTenantId, rows);
      if (res) {
        sendSpreadsheetResponse(res, {
          format: 'csv',
          filenameBase: PUNCHES_EXPORT_FILENAME_BASE,
          csvText,
        });
      }
      return csvText;
    }

    const xlsxBuffer = await buildPunchesExportExcel(resolvedTenantId, rows, {
      periodLabel: formatExportDateRangeLabel(dateFrom, dateTo),
    });
    if (res) {
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: PUNCHES_EXPORT_FILENAME_BASE,
        xlsxBuffer,
      });
    }
    return xlsxBuffer;
  }

  @Post('punches')
  @RequirePermission('attendance:punches:write', 'SELF')
  @ApiOperation({
    summary:
      'Ingest attendance punch via RulePipelineRunner (120s debounce, server-time QR anti-replay, PostGIS geofence, quarantine)',
  })
  @ApiCreatedResponse({
    description: 'Punch ingested or deduplicated',
    type: IngestPunchResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async ingestPunch(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: IngestPunchDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseAttendanceDto(ingestPunchSchema, rawDto);
    await enforceEmployeeWriteScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
      dto.branchId,
      req,
    );

    return this.attendanceService.ingestPunch({
      tenantId: resolvedTenantId,
      employeeId: dto.employeeId,
      branchId: dto.branchId,
      shiftId: dto.shiftId ?? null,
      dailySchedId: dto.dailySchedId ?? null,
      deviceId: dto.deviceId ?? null,
      punchedAt: new Date(dto.punchedAt),
      source: dto.source,
      direction: dto.direction ?? null,
      qrToken: dto.qrToken ?? null,
      latitude: dto.latitude ?? null,
      longitude: dto.longitude ?? null,
      clientRequestId: dto.clientRequestId ?? null,
      idempotencyKey: dto.idempotencyKey,
      accuracyMeters: dto.accuracyMeters ?? null,
      clockSkewSeconds: dto.clockSkewSeconds ?? 0,
      mockLocationDetected: dto.mockLocationDetected,
      hasSelfie: dto.hasSelfie,
    });
  }

  @Post('punches/sync')
  @RequirePermission('attendance:punches:write', 'SELF')
  @ApiOperation({
    summary:
      'Batch sync 72h offline Dexie punch queue (max 200 items, chronological IN/OUT, clientRequestId idempotency)',
  })
  @ApiCreatedResponse({
    description: 'Batch sync results per clientRequestId',
    type: OfflinePunchSyncBatchResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async syncOfflinePunches(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: OfflinePunchSyncBatchDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseAttendanceDto(offlinePunchSyncBatchSchema, rawDto);
    const items = dto.punches ?? [];
    const checkedScopes = new Set<string>();
    for (const item of items) {
      const scopeKey = `${item.employeeId.toLowerCase()}:${item.branchId.toLowerCase()}`;
      if (checkedScopes.has(scopeKey)) {
        continue;
      }
      await enforceEmployeeWriteScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        item.employeeId,
        item.branchId,
        req,
      );
      checkedScopes.add(scopeKey);
    }
    return this.attendanceService.syncOfflinePunches(
      resolvedTenantId,
      items.map((item) => ({
        employeeId: item.employeeId,
        branchId: item.branchId,
        punchedAt: new Date(item.punchedAt),
        source: item.source,
        direction: item.direction ?? null,
        clientRequestId: item.clientRequestId,
        shiftId: item.shiftId ?? null,
        dailySchedId: item.dailySchedId ?? null,
        deviceId: item.deviceId ?? null,
        qrToken: item.qrToken ?? null,
        latitude: item.latitude,
        longitude: item.longitude,
        accuracyMeters: item.accuracyMeters ?? null,
        clockSkewSeconds: item.clockSkewSeconds ?? 0,
      })),
    );
  }

  @Get('qr-token')
  @RequirePermission('attendance:qr:issue', 'BRANCH')
  @ApiOperation({
    summary: 'Generate 15-second rotating TOTP QR check-in token for a branch',
  })
  @ApiQuery({ name: 'branchId', required: true, type: String, format: 'uuid' })
  @ApiOkResponse({
    description: '15s rotating TOTP QR token',
    type: QrTokenResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async getQrToken(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('branchId') branchId: string,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const trimmedBranchId = typeof branchId === 'string' ? branchId.trim() : '';
    const validatedBranchId = assertUuid(trimmedBranchId, 'branchId');
    await enforceBranchScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedBranchId,
      req,
    );
    return this.attendanceService.generateBranchQrToken(
      resolvedTenantId,
      validatedBranchId,
    );
  }

  @Post('ot/split-preview')
  @RequirePermission('attendance:ot:preview', 'SELF')
  @ApiOperation({
    summary:
      'Preview cross-midnight split and Art. 144 (22:00-05:00) night OT minutes (capped at 48h)',
  })
  @ApiOkResponse({
    description: 'Split shift and Art. 144 night OT breakdown',
    type: SplitOtPreviewResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  previewSplitOt(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: SplitOtPreviewDto,
  ) {
    requireTenant(tenantId);
    requireActor(user);
    const dto = parseAttendanceDto(splitOtPreviewSchema, rawDto);
    return this.attendanceService.calculateNightAndSplitOt({
      shiftStartAt: new Date(dto.shiftStartAt),
      shiftEndAt: new Date(dto.shiftEndAt),
      scheduledMinutes: dto.scheduledMinutes,
      isRestDay: dto.isRestDay,
      isPublicHoliday: dto.isPublicHoliday,
      timezoneOffsetMinutes: dto.timezoneOffsetMinutes,
    });
  }

  @Get('summaries')
  @RequirePermission('attendance:summaries:read', 'SELF')
  @ApiOperation({
    summary:
      'List canonical daily attendance summaries enriched with employee names (ListEnvelope pagination, bilingual search, sorting, optional facets)',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, type: String })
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
    description: 'Paginated list envelope of daily attendance summaries',
    type: DailyAttendanceSummaryListEnvelopeDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listSummaries(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const listQuery = parseListQuery(rawQuery);
    const employeeId = parseOptionalUuid(rawQuery.employeeId, 'employeeId');
    const branchId = parseOptionalUuid(rawQuery.branchId, 'branchId');
    const status = parseBoundedQueryString(rawQuery.status, 'status', 64);
    const dateFrom = parseDateBound(listQuery.dateFrom, false, 'dateFrom');
    const dateTo = parseDateBound(listQuery.dateTo, true, 'dateTo');
    assertDateRangeOrder(dateFrom, dateTo, 'dateFrom', 'dateTo');

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      branchId,
      req,
    );
    return this.attendanceService.listSummaries({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
      departmentId: scoped.departmentId,
      ...(scoped.departmentIds ? { departmentIds: scoped.departmentIds } : {}),
      managerEmployeeId: scoped.managerEmployeeId,
      q: listQuery.q,
      dateFrom,
      dateTo,
      status,
      sortBy: listQuery.sortBy,
      sortDir: listQuery.sortDir,
      cursor: listQuery.cursor,
      limit: listQuery.limit,
      includeFacets: listQuery.includeFacets,
    });
  }

  @Get('summaries/export')
  @RequirePermission('attendance:summaries:read', 'SELF')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and server-filtered daily attendance summaries as a styled Excel (.xlsx, default, with exact Decimal totals footer & Art. 144 22:00–05:00 hours) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, type: String })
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
      'Styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) export of filtered daily attendance summaries',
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
  async exportSummaries(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string> {
    const resolvedTenantId = requireTenant(tenantId);
    const format = parseSpreadsheetFormat(rawQuery.format, 'xlsx');
    const listQuery = parseListQuery(rawQuery);
    const employeeId = parseOptionalUuid(rawQuery.employeeId, 'employeeId');
    const branchId = parseOptionalUuid(rawQuery.branchId, 'branchId');
    const status = parseBoundedQueryString(rawQuery.status, 'status', 64);
    const dateFrom = parseDateBound(listQuery.dateFrom, false, 'dateFrom');
    const dateTo = parseDateBound(listQuery.dateTo, true, 'dateTo');
    assertDateRangeOrder(dateFrom, dateTo, 'dateFrom', 'dateTo');

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      branchId,
      req,
    );

    const rows = await collectPaginatedExportRows((cursor, limit) =>
      this.attendanceService.listSummaries({
        tenantId: resolvedTenantId,
        employeeId: scoped.employeeId,
        branchId: scoped.branchId,
        ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
        departmentId: scoped.departmentId,
        ...(scoped.departmentIds
          ? { departmentIds: scoped.departmentIds }
          : {}),
        managerEmployeeId: scoped.managerEmployeeId,
        q: listQuery.q,
        dateFrom,
        dateTo,
        status,
        sortBy: listQuery.sortBy,
        sortDir: listQuery.sortDir,
        cursor,
        limit,
        includeFacets: false,
      }),
    );

    if (format === 'csv') {
      const csvText = buildSummariesExportCsv(resolvedTenantId, rows);
      if (res) {
        sendSpreadsheetResponse(res, {
          format: 'csv',
          filenameBase: SUMMARIES_EXPORT_FILENAME_BASE,
          csvText,
        });
      }
      return csvText;
    }

    const xlsxBuffer = await buildSummariesExportExcel(resolvedTenantId, rows, {
      periodLabel: formatExportDateRangeLabel(dateFrom, dateTo),
    });
    if (res) {
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: SUMMARIES_EXPORT_FILENAME_BASE,
        xlsxBuffer,
      });
    }
    return xlsxBuffer;
  }

  @Get('exceptions')
  @RequirePermission('attendance:exceptions:read', 'BRANCH')
  @ApiOperation({
    summary:
      'List unified attendance exception queue enriched with employee names (ListEnvelope pagination, bilingual search, sorting, optional facets)',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'exceptionType', required: false, type: String })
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
    description: 'Paginated list envelope of attendance exceptions',
    type: AttendanceExceptionListEnvelopeDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listExceptions(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const listQuery = parseListQuery(rawQuery);
    const employeeId = parseOptionalUuid(rawQuery.employeeId, 'employeeId');
    const branchId = parseOptionalUuid(rawQuery.branchId, 'branchId');
    const status = parseBoundedQueryString(rawQuery.status, 'status', 64);
    const exceptionType = parseBoundedQueryString(
      rawQuery.exceptionType,
      'exceptionType',
      64,
    );
    const dateFrom = parseDateBound(listQuery.dateFrom, false, 'dateFrom');
    const dateTo = parseDateBound(listQuery.dateTo, true, 'dateTo');
    assertDateRangeOrder(dateFrom, dateTo, 'dateFrom', 'dateTo');

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      branchId,
      req,
    );
    return this.attendanceService.listExceptions({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
      departmentId: scoped.departmentId,
      ...(scoped.departmentIds ? { departmentIds: scoped.departmentIds } : {}),
      managerEmployeeId: scoped.managerEmployeeId,
      q: listQuery.q,
      dateFrom,
      dateTo,
      status,
      exceptionType,
      sortBy: listQuery.sortBy,
      sortDir: listQuery.sortDir,
      cursor: listQuery.cursor,
      limit: listQuery.limit,
      includeFacets: listQuery.includeFacets,
    });
  }

  @Get('exceptions/export')
  @RequirePermission('attendance:exceptions:read', 'BRANCH')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and server-filtered attendance exceptions as a styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'exceptionType', required: false, type: String })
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
      'Styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) export of filtered attendance exceptions',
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
  async exportExceptions(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string> {
    const resolvedTenantId = requireTenant(tenantId);
    const format = parseSpreadsheetFormat(rawQuery.format, 'xlsx');
    const listQuery = parseListQuery(rawQuery);
    const employeeId = parseOptionalUuid(rawQuery.employeeId, 'employeeId');
    const branchId = parseOptionalUuid(rawQuery.branchId, 'branchId');
    const status = parseBoundedQueryString(rawQuery.status, 'status', 64);
    const exceptionType = parseBoundedQueryString(
      rawQuery.exceptionType,
      'exceptionType',
      64,
    );
    const dateFrom = parseDateBound(listQuery.dateFrom, false, 'dateFrom');
    const dateTo = parseDateBound(listQuery.dateTo, true, 'dateTo');
    assertDateRangeOrder(dateFrom, dateTo, 'dateFrom', 'dateTo');

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      branchId,
      req,
    );

    const rows = await collectPaginatedExportRows((cursor, limit) =>
      this.attendanceService.listExceptions({
        tenantId: resolvedTenantId,
        employeeId: scoped.employeeId,
        branchId: scoped.branchId,
        ...(scoped.branchIds ? { branchIds: scoped.branchIds } : {}),
        departmentId: scoped.departmentId,
        ...(scoped.departmentIds
          ? { departmentIds: scoped.departmentIds }
          : {}),
        managerEmployeeId: scoped.managerEmployeeId,
        q: listQuery.q,
        dateFrom,
        dateTo,
        status,
        exceptionType,
        sortBy: listQuery.sortBy,
        sortDir: listQuery.sortDir,
        cursor,
        limit,
        includeFacets: false,
      }),
    );

    if (format === 'csv') {
      const csvText = buildExceptionsExportCsv(resolvedTenantId, rows);
      if (res) {
        sendSpreadsheetResponse(res, {
          format: 'csv',
          filenameBase: EXCEPTIONS_EXPORT_FILENAME_BASE,
          csvText,
        });
      }
      return csvText;
    }

    const xlsxBuffer = await buildExceptionsExportExcel(
      resolvedTenantId,
      rows,
      {
        periodLabel: formatExportDateRangeLabel(dateFrom, dateTo),
      },
    );
    if (res) {
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: EXCEPTIONS_EXPORT_FILENAME_BASE,
        xlsxBuffer,
      });
    }
    return xlsxBuffer;
  }

  @Post('exceptions/bulk-resolve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('attendance:exceptions:write', 'BRANCH')
  @ApiOperation({
    summary:
      'Bulk approve or reject up to 200 quarantined attendance exceptions with per-item RBAC scope checks and partial-failure isolation',
  })
  @ApiBody({ type: BulkResolveAttendanceExceptionsDto })
  @ApiOkResponse({
    description: 'Per-item bulk exception resolution results',
    type: BulkActionResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async bulkResolveExceptions(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: BulkResolveAttendanceExceptionsDto,
    @Req() req?: AttendanceRequestLike,
  ): Promise<BulkActionResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(
      bulkResolveAttendanceExceptionsSchema,
      rawDto,
    );

    const action: ExceptionResolutionAction =
      dto.resolutionStatus === BulkExceptionResolutionStatus.APPROVED
        ? 'APPROVE'
        : 'REJECT';
    const resolutionNote =
      dto.note && dto.note.length > 0
        ? dto.note
        : `Bulk ${dto.resolutionStatus.toLowerCase()} via attendance exception queue.`;

    const results: BulkItemResultDto[] = [];
    for (const exceptionId of dto.ids) {
      try {
        await enforceExceptionResolutionScope(
          this.attendanceService,
          resolvedTenantId,
          user,
          exceptionId,
          req,
        );
        await this.attendanceService.resolveAttendanceException({
          tenantId: resolvedTenantId,
          exceptionId,
          actorUserId,
          action,
          resolutionNote,
        });
        results.push({
          id: exceptionId,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        });
      } catch (err) {
        const mapped = classifyBulkExceptionError(err);
        results.push({
          id: exceptionId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: mapped.errorCode,
          message: mapped.message,
        });
      }
    }

    return buildBulkActionResponse(results);
  }

  @Patch('exceptions/:exceptionId/resolve')
  @RequirePermission('attendance:exceptions:write', 'BRANCH')
  @ApiOperation({
    summary:
      'Approve or reject a quarantined attendance exception, updating DailyAttendanceSummary and logging WORM audit',
  })
  @ApiParam({
    name: 'exceptionId',
    description: 'Attendance exception UUID',
    type: String,
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Attendance exception resolved and daily summary updated',
    type: ResolveAttendanceExceptionResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async resolveException(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('exceptionId', new StrictUuidPipe('exceptionId'))
    exceptionId: string,
    @Body() rawDto: ResolveAttendanceExceptionDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const validatedExceptionId = assertUuid(exceptionId, 'exceptionId');
    const dto = parseAttendanceDto(resolveAttendanceExceptionSchema, rawDto);

    await enforceExceptionResolutionScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedExceptionId,
      req,
    );

    return this.attendanceService.resolveAttendanceException({
      tenantId: resolvedTenantId,
      exceptionId: validatedExceptionId,
      actorUserId,
      action: dto.action,
      resolutionNote: dto.resolutionNote,
    });
  }
}
