import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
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
  requireTenant,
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
    if (branchId) {
      await enforceBranchScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        branchId,
        req,
      );
    }
    return this.attendanceService.listShiftTemplates(
      resolvedTenantId,
      branchId,
      {
        q,
        sortBy,
        sortDir: parseOptionalSortDir(sortDir),
        limit: parseOptionalLimit(limit),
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
    const dto = parseAttendanceDto(createShiftTemplateSchema, rawDto);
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
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      undefined,
      req,
    );
    return this.attendanceService.listDailySchedules({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      fromDate: parseDateBound(fromDate, false),
      toDate: parseDateBound(toDate, true),
      q,
      sortBy,
      sortDir: parseOptionalSortDir(sortDir),
      limit: parseOptionalLimit(limit),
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
