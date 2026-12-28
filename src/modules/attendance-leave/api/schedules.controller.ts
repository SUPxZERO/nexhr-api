import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { SortDirection } from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  enforceBranchScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  parseAttendanceDto,
  parseDateBound,
  parseOptionalLimit,
  parseOptionalSortDir,
  requireActor,
  requireTenant,
  resolveEffectiveScope,
  type AttendanceRequestLike,
} from './attendance-scope.util';
import {
  CreateShiftTemplateDto,
  SavedDailyScheduleResponseDto,
  ShiftScheduleTemplateResponseDto,
  UpsertDailyScheduleDto,
  createShiftTemplateSchema,
  upsertDailyScheduleSchema,
} from './dto/attendance-leave.dto';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SCHEDULE_LIST_LIMIT = 200;

function parseOptionalUuid(
  raw: string | undefined,
  fieldName: string,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!UUID_REGEX.test(trimmed)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
  return trimmed;
}

function parseBoundedLimit(raw: string | undefined): number | undefined {
  const parsed = parseOptionalLimit(raw);
  if (parsed === undefined) return undefined;
  return Math.min(parsed, MAX_SCHEDULE_LIST_LIMIT);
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
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of shift schedule templates',
    type: [ShiftScheduleTemplateResponseDto],
  })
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
    if (validatedBranchId) {
      await enforceBranchScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        validatedBranchId,
        req,
      );
    }
    return this.attendanceService.listShiftTemplates(
      resolvedTenantId,
      validatedBranchId,
      {
        q,
        sortBy,
        sortDir: parseOptionalSortDir(sortDir),
        limit: parseBoundedLimit(limit),
      },
    );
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
  @ApiQuery({ name: 'employeeId', required: false, type: String })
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
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = parseOptionalUuid(employeeId, 'employeeId');
    const parsedFromDate = parseDateBound(fromDate, false);
    const parsedToDate = parseDateBound(toDate, true);
    if (
      parsedFromDate &&
      parsedToDate &&
      parsedToDate.getTime() < parsedFromDate.getTime()
    ) {
      throw new BadRequestException('toDate must be on or after fromDate.');
    }
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedEmployeeId,
      undefined,
      req,
    );
    return this.attendanceService.listDailySchedules({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      fromDate: parsedFromDate,
      toDate: parsedToDate,
      q,
      sortBy,
      sortDir: parseOptionalSortDir(sortDir),
      limit: parseBoundedLimit(limit),
    });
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
