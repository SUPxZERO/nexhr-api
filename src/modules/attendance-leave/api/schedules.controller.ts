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
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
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
import { SortDirection } from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { DEFAULT_MAX_EXPORT_ROWS } from '../../../common/utils/csv-export.util';
import { parseOptionalUuid } from '../../../common/utils/uuid.util';
import type { ShiftScheduleTemplateRecord } from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  assertDateRangeOrder,
  enforceBranchReadScope,
  enforceBranchScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  parseAttendanceDto,
  parseBoundedQueryString,
  parseDateBound,
  parseOptionalLimit,
  parseOptionalSortDir,
  requireActor,
  requireTenant,
  resolveEffectiveScope,
  type AttendanceRequestLike,
} from './attendance-scope.util';
import {
  BulkUpsertDailySchedulesDto,
  DAILY_SCHEDULES_EXPORT_CONTENT_DISPOSITION,
  DAILY_SCHEDULE_IMPORT_TEMPLATE_CONTENT_DISPOSITION,
  SHIFT_TEMPLATES_EXPORT_CONTENT_DISPOSITION,
  buildDailyScheduleImportTemplateCsv,
  buildDailySchedulesExportCsv,
  buildShiftTemplatesExportCsv,
  bulkUpsertDailySchedulesSchema,
  doesShiftTemplateOverlapStatutoryNightWindow,
} from './dto/attendance-export-bulk.dto';
import {
  CreateShiftTemplateDto,
  SavedDailyScheduleResponseDto,
  ShiftScheduleTemplateResponseDto,
  UpsertDailyScheduleDto,
  createShiftTemplateSchema,
  upsertDailyScheduleSchema,
} from './dto/attendance-leave.dto';

const MAX_SCHEDULE_LIST_LIMIT = 200;

type ShiftTemplateLookupService = AttendanceLeaveService & {
  findShiftTemplateById?: (
    tenantId: string,
    shiftId: string,
  ) => Promise<ShiftScheduleTemplateRecord | null>;
};

async function lookupShiftTemplateById(
  service: AttendanceLeaveService,
  tenantId: string,
  shiftTemplateId: string,
  cache: Map<string, ShiftScheduleTemplateRecord | null>,
  fallbackLoaded: { loaded: boolean },
): Promise<ShiftScheduleTemplateRecord | null> {
  if (cache.has(shiftTemplateId)) {
    return cache.get(shiftTemplateId) ?? null;
  }

  const lookupService = service as ShiftTemplateLookupService;
  if (typeof lookupService.findShiftTemplateById === 'function') {
    const found = await lookupService.findShiftTemplateById(
      tenantId,
      shiftTemplateId,
    );
    cache.set(shiftTemplateId, found ?? null);
    return found ?? null;
  }

  if (!fallbackLoaded.loaded) {
    const all = await service.listShiftTemplates(tenantId, undefined, {
      forExport: true,
    });
    for (const template of all) {
      cache.set(template.shiftId, template);
    }
    fallbackLoaded.loaded = true;
  }

  return cache.get(shiftTemplateId) ?? null;
}

function buildResolvedShiftSnapshot(
  template: ShiftScheduleTemplateRecord,
): Record<string, unknown> {
  return {
    shiftId: template.shiftId,
    shiftName: template.shiftName,
    startTime: template.startTime,
    endTime: template.endTime,
    endDayOffset: template.endDayOffset,
    durationMinutes: template.durationMinutes,
    crossesMidnight: template.crossesMidnight,
    breakMinutes: template.breakMinutes,
    breakPaid: template.breakPaid,
    graceMinutes: template.graceMinutes,
    roundingMinutes: template.roundingMinutes,
  };
}

function classifyBulkScheduleError(err: unknown): {
  errorCode: string;
  message: string;
} {
  if (err instanceof ForbiddenException) {
    return {
      errorCode: 'FORBIDDEN',
      message: err.message || 'Access denied for daily schedule assignment.',
    };
  }
  if (err instanceof ConflictException) {
    return {
      errorCode: 'SCHEDULE_LOCKED',
      message:
        err.message || 'Cannot modify a locked SavedDailySchedule snapshot.',
    };
  }
  if (err instanceof NotFoundException) {
    return {
      errorCode: 'SHIFT_TEMPLATE_NOT_FOUND',
      message: err.message || 'Shift schedule template not found.',
    };
  }
  if (err instanceof BadRequestException) {
    return {
      errorCode: 'BAD_REQUEST',
      message: err.message || 'Invalid daily schedule assignment.',
    };
  }
  return {
    errorCode: 'INTERNAL_ERROR',
    message: 'Failed to upsert daily schedule assignment.',
  };
}

/**
 * Layer 2 REST Controller for Shift Templates & SavedDailySchedules.
 * Tenant and actor contexts are strictly derived from @CurrentTenant() / @CurrentUser().
 */
@ApiTags('schedules')
@Controller('schedules')
export class SchedulesController {
  constructor(private readonly attendanceService: AttendanceLeaveService) {}

  @Get('templates')
  @RequirePermission('schedules:templates:read', 'SELF')
  @ApiOperation({
    summary: 'List shift schedule templates for the active tenant',
  })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of shift schedule templates',
    type: [ShiftScheduleTemplateResponseDto],
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listTemplates(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('branchId') branchId?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedBranchId = parseOptionalUuid(branchId, 'branchId');
    const boundedQ = parseBoundedQueryString(q, 'q', 200);
    const boundedSortBy = parseBoundedQueryString(sortBy, 'sortBy', 64);
    const parsedSortDir = parseOptionalSortDir(sortDir);
    const parsedLimit = parseOptionalLimit(limit, MAX_SCHEDULE_LIST_LIMIT);

    // ATT-02: Always enforce actor branch scope even when branchId query param is omitted.
    const { branchId: scopedBranchId, effectiveScope } =
      await enforceBranchReadScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        validatedBranchId,
        req,
      );

    return this.attendanceService.listShiftTemplates(
      resolvedTenantId,
      scopedBranchId,
      {
        q: boundedQ,
        sortBy: boundedSortBy,
        sortDir: parsedSortDir,
        limit: parsedLimit,
        ...(effectiveScope !== 'TENANT' && !validatedBranchId
          ? { includeTenantDefaults: true }
          : {}),
      },
    );
  }

  @Get('templates/export')
  @RequirePermission('schedules:templates:read', 'SELF')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', SHIFT_TEMPLATES_EXPORT_CONTENT_DISPOSITION)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and filtered shift schedule templates as a UTF-8 BOM CWE-1236-safe CSV',
  })
  @ApiProduces('text/csv')
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiOkResponse({
    description: 'UTF-8 BOM CSV export of shift schedule templates',
    schema: { type: 'string' },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async exportTemplates(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('branchId') branchId?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Req() req?: AttendanceRequestLike,
  ): Promise<string> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedBranchId = parseOptionalUuid(branchId, 'branchId');
    const boundedQ = parseBoundedQueryString(q, 'q', 200);
    const boundedSortBy = parseBoundedQueryString(sortBy, 'sortBy', 64);
    const parsedSortDir = parseOptionalSortDir(sortDir);

    const { branchId: scopedBranchId, effectiveScope } =
      await enforceBranchReadScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        validatedBranchId,
        req,
      );

    const templates = await this.attendanceService.listShiftTemplates(
      resolvedTenantId,
      scopedBranchId,
      {
        q: boundedQ,
        sortBy: boundedSortBy,
        sortDir: parsedSortDir,
        limit: DEFAULT_MAX_EXPORT_ROWS + 1,
        forExport: true,
        ...(effectiveScope !== 'TENANT' && !validatedBranchId
          ? { includeTenantDefaults: true }
          : {}),
      },
    );

    return buildShiftTemplatesExportCsv(resolvedTenantId, templates);
  }

  @Post('templates')
  @RequirePermission('schedules:templates:write', 'BRANCH')
  @ApiOperation({
    summary: 'Create a shift schedule template for the active tenant',
  })
  @ApiCreatedResponse({
    description: 'Shift schedule template created',
    type: ShiftScheduleTemplateResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async createTemplate(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: CreateShiftTemplateDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    requireActor(user);
    const dto = parseAttendanceDto(createShiftTemplateSchema, rawDto);
    const effectiveScope = resolveEffectiveScope(user, req);
    if (!dto.branchId && effectiveScope !== 'TENANT') {
      throw new ForbiddenException(
        'BRANCH scope violation: non-tenant actors must specify branchId when creating a shift template.',
      );
    }
    if (dto.branchId) {
      await enforceBranchScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        dto.branchId,
        req,
      );
    }
    return this.attendanceService.createShiftTemplate({
      tenantId: resolvedTenantId,
      branchId: dto.branchId ?? null,
      shiftName: dto.shiftName,
      startTime: dto.startTime ?? null,
      endTime: dto.endTime ?? null,
      endDayOffset: dto.endDayOffset ?? 0,
      durationMinutes: dto.durationMinutes ?? null,
      crossesMidnight: dto.crossesMidnight ?? false,
      breakMinutes: dto.breakMinutes ?? 60,
      breakPaid: dto.breakPaid ?? false,
      graceMinutes: dto.graceMinutes ?? 15,
      roundingMinutes: dto.roundingMinutes ?? 5,
      priority: dto.priority ?? 100,
      weeklyPatternJson: dto.weeklyPatternJson,
    });
  }

  @Get('daily')
  @RequirePermission('schedules:daily:read', 'SELF')
  @ApiOperation({
    summary: 'List materialized daily schedule snapshots',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'fromDate', required: false, type: String })
  @ApiQuery({ name: 'toDate', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of daily schedule snapshots',
    type: [SavedDailyScheduleResponseDto],
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listDailySchedules(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
    @Req() req?: AttendanceRequestLike,
    @Query('branchId') branchId?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = parseOptionalUuid(employeeId, 'employeeId');
    const validatedBranchId = parseOptionalUuid(branchId, 'branchId');
    const parsedFromDate = parseDateBound(fromDate, false, 'fromDate');
    const parsedToDate = parseDateBound(toDate, true, 'toDate');
    assertDateRangeOrder(parsedFromDate, parsedToDate, 'fromDate', 'toDate');
    const boundedQ = parseBoundedQueryString(q, 'q', 200);
    const boundedSortBy = parseBoundedQueryString(sortBy, 'sortBy', 64);
    const parsedSortDir = parseOptionalSortDir(sortDir);
    const parsedLimit = parseOptionalLimit(limit, MAX_SCHEDULE_LIST_LIMIT);

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedEmployeeId,
      validatedBranchId,
      req,
    );

    // ATT-01: Forward enforced branchId / departmentId / managerEmployeeId scope filters.
    return this.attendanceService.listDailySchedules({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      departmentId: scoped.departmentId,
      managerEmployeeId: scoped.managerEmployeeId,
      fromDate: parsedFromDate,
      toDate: parsedToDate,
      q: boundedQ,
      sortBy: boundedSortBy,
      sortDir: parsedSortDir,
      limit: parsedLimit,
    });
  }

  @Get('daily/export')
  @RequirePermission('schedules:daily:read', 'SELF')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', DAILY_SCHEDULES_EXPORT_CONTENT_DISPOSITION)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Export RBAC-scoped and server-filtered materialized daily schedule snapshots as a UTF-8 BOM CWE-1236-safe CSV',
  })
  @ApiProduces('text/csv')
  @ApiQuery({ name: 'employeeId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, type: String, format: 'uuid' })
  @ApiQuery({ name: 'fromDate', required: false, type: String })
  @ApiQuery({ name: 'toDate', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiOkResponse({
    description: 'UTF-8 BOM CSV export of daily schedule snapshots',
    schema: { type: 'string' },
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async exportDailySchedules(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Req() req?: AttendanceRequestLike,
    @Query('branchId') branchId?: string,
  ): Promise<string> {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = parseOptionalUuid(employeeId, 'employeeId');
    const validatedBranchId = parseOptionalUuid(branchId, 'branchId');
    const parsedFromDate = parseDateBound(fromDate, false, 'fromDate');
    const parsedToDate = parseDateBound(toDate, true, 'toDate');
    assertDateRangeOrder(parsedFromDate, parsedToDate, 'fromDate', 'toDate');
    const boundedQ = parseBoundedQueryString(q, 'q', 200);
    const boundedSortBy = parseBoundedQueryString(sortBy, 'sortBy', 64);
    const parsedSortDir = parseOptionalSortDir(sortDir);

    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedEmployeeId,
      validatedBranchId,
      req,
    );

    const rows = await this.attendanceService.listDailySchedules({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      departmentId: scoped.departmentId,
      managerEmployeeId: scoped.managerEmployeeId,
      fromDate: parsedFromDate,
      toDate: parsedToDate,
      q: boundedQ,
      sortBy: boundedSortBy,
      sortDir: parsedSortDir,
      limit: DEFAULT_MAX_EXPORT_ROWS + 1,
      forExport: true,
    });

    return buildDailySchedulesExportCsv(resolvedTenantId, rows);
  }

  @Get('daily/import-template')
  @RequirePermission('schedules:daily:read', 'SELF')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header(
    'Content-Disposition',
    DAILY_SCHEDULE_IMPORT_TEMPLATE_CONTENT_DISPOSITION,
  )
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary:
      'Download UTF-8 BOM CSV template with exact daily roster columns and 1 sample row for bulk daily schedule assignment',
  })
  @ApiProduces('text/csv')
  @ApiOkResponse({
    description:
      'UTF-8 BOM CSV template matching POST /schedules/daily/bulk-upsert roster columns',
    schema: { type: 'string' },
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  downloadDailyImportTemplate(
    @CurrentTenant() tenantId: string | null,
  ): string {
    requireTenant(tenantId);
    return buildDailyScheduleImportTemplateCsv();
  }

  @Post('daily/bulk-upsert')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('schedules:daily:write', 'BRANCH')
  @ApiOperation({
    summary:
      'Bulk upsert up to 200 daily schedule assignments with per-item RBAC scope checks, Art. 144 (22:00-05:00) night detection, and partial-failure isolation',
  })
  @ApiBody({ type: BulkUpsertDailySchedulesDto })
  @ApiOkResponse({
    description: 'Per-item bulk daily schedule upsert results',
    type: BulkActionResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async bulkUpsertDailySchedules(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: BulkUpsertDailySchedulesDto,
    @Req() req?: AttendanceRequestLike,
  ): Promise<BulkActionResponseDto> {
    const resolvedTenantId = requireTenant(tenantId);
    requireActor(user);
    const dto = parseAttendanceDto(bulkUpsertDailySchedulesSchema, rawDto);

    const templateCache = new Map<string, ShiftScheduleTemplateRecord | null>();
    const fallbackLoaded = { loaded: false };
    const results: BulkItemResultDto[] = [];

    for (const item of dto.assignments) {
      const itemId = `${item.employeeId}:${item.workDate.slice(0, 10)}`;
      try {
        await enforceEmployeeWriteScope(
          this.attendanceService,
          resolvedTenantId,
          user,
          item.employeeId,
          item.branchId,
          req,
        );

        const template = await lookupShiftTemplateById(
          this.attendanceService,
          resolvedTenantId,
          item.shiftTemplateId,
          templateCache,
          fallbackLoaded,
        );
        if (!template) {
          results.push({
            id: itemId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'SHIFT_TEMPLATE_NOT_FOUND',
            message: `Shift template "${item.shiftTemplateId}" not found.`,
          });
          continue;
        }

        if (template.branchId !== null) {
          await enforceBranchScope(
            this.attendanceService,
            resolvedTenantId,
            user,
            template.branchId,
            req,
          );
          if (item.branchId && template.branchId !== item.branchId) {
            results.push({
              id: itemId,
              status: BulkItemStatus.FAILED,
              ok: false,
              errorCode: 'BRANCH_MISMATCH',
              message:
                'Shift template belongs to a different branch than the specified branchId.',
            });
            continue;
          }
        }

        const isNight2205 =
          item.isNight2205 ??
          doesShiftTemplateOverlapStatutoryNightWindow(template);

        await this.attendanceService.upsertDailySchedule({
          tenantId: resolvedTenantId,
          employeeId: item.employeeId,
          workDate: new Date(item.workDate),
          shiftId: template.shiftId,
          attendanceMode: item.attendanceMode ?? 'FIXED_SHIFT',
          resolvedShiftSnap: buildResolvedShiftSnapshot(template),
          isNight2205,
        });

        results.push({
          id: itemId,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        });
      } catch (err) {
        const mapped = classifyBulkScheduleError(err);
        results.push({
          id: itemId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: mapped.errorCode,
          message: mapped.message,
        });
      }
    }

    return buildBulkActionResponse(results);
  }

  @Post('daily')
  @RequirePermission('schedules:daily:write', 'BRANCH')
  @ApiOperation({
    summary:
      'Upsert a materialized SavedDailySchedule snapshot (rejects locked rows with 409)',
  })
  @ApiCreatedResponse({
    description: 'Daily schedule snapshot upserted',
    type: SavedDailyScheduleResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async upsertDailySchedule(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: UpsertDailyScheduleDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    requireActor(user);
    const dto = parseAttendanceDto(upsertDailyScheduleSchema, rawDto);
    await enforceEmployeeWriteScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
      undefined,
      req,
    );
    if (dto.shiftId) {
      const lookupService = this.attendanceService as ShiftTemplateLookupService;
      if (typeof lookupService.findShiftTemplateById === 'function') {
        const template = await lookupService.findShiftTemplateById(
          resolvedTenantId,
          dto.shiftId,
        );
        if (template?.branchId) {
          await enforceBranchScope(
            this.attendanceService,
            resolvedTenantId,
            user,
            template.branchId,
            req,
          );
        }
      }
    }
    return this.attendanceService.upsertDailySchedule({
      tenantId: resolvedTenantId,
      employeeId: dto.employeeId,
      workDate: new Date(dto.workDate),
      shiftId: dto.shiftId ?? null,
      holidayId: dto.holidayId ?? null,
      dutyInstanceId: dto.dutyInstanceId ?? null,
      attendanceMode: dto.attendanceMode,
      resolvedShiftSnap: dto.resolvedShiftSnap,
      isNight2205: dto.isNight2205,
    });
  }
}
