import { Body, Controller, Get, Post, Query } from '@nestjs/common';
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
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  enforceBranchScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  requireTenant,
} from './attendance-scope.util';
import {
  CreateShiftTemplateDto,
  ProblemDetailsDto,
  SavedDailyScheduleResponseDto,
  ShiftScheduleTemplateResponseDto,
  UpsertDailyScheduleDto,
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
  @ApiQuery({ name: 'branchId', required: false })
  @ApiOkResponse({
    description: 'List of shift schedule templates',
    type: [ShiftScheduleTemplateResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listTemplates(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('branchId') branchId?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    if (branchId) {
      await enforceBranchScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        branchId,
      );
    }
    return this.attendanceService.listShiftTemplates(resolvedTenantId, branchId);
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
    @Body() dto: CreateShiftTemplateDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    if (dto.branchId) {
      await enforceBranchScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        dto.branchId,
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
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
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
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
    );
    return this.attendanceService.listDailySchedules({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      limit: limit ? Number(limit) : undefined,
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
    @Body() dto: UpsertDailyScheduleDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    await enforceEmployeeWriteScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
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
