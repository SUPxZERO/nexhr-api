import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentTenant } from '../../../common/decorators';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  CreateShiftTemplateDto,
  UpsertDailyScheduleDto,
} from './dto/attendance-leave.dto';

function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new ForbiddenException('Authenticated tenant context is required.');
  }
  return tenantId;
}

/**
 * Layer 2 REST Controller for Shift Templates & SavedDailySchedules.
 * Tenant context is strictly derived from @CurrentTenant().
 */
@ApiTags('schedules')
@Controller('schedules')
export class SchedulesController {
  constructor(private readonly attendanceService: AttendanceLeaveService) {}

  @Get('templates')
  @ApiOperation({
    summary: 'List shift schedule templates for the active tenant',
  })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiOkResponse({ description: 'List of shift schedule templates' })
  listTemplates(
    @CurrentTenant() tenantId: string | null,
    @Query('branchId') branchId?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listShiftTemplates(resolvedTenantId, branchId);
  }

  @Post('templates')
  @ApiOperation({
    summary: 'Create a shift schedule template for the active tenant',
  })
  @ApiCreatedResponse({ description: 'Shift schedule template created' })
  createTemplate(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: CreateShiftTemplateDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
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
  @ApiOperation({
    summary: 'List materialized daily schedule snapshots',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ description: 'List of daily schedule snapshots' })
  listDailySchedules(
    @CurrentTenant() tenantId: string | null,
    @Query('employeeId') employeeId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listDailySchedules({
      tenantId: resolvedTenantId,
      employeeId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('daily')
  @ApiOperation({
    summary: 'Upsert a materialized SavedDailySchedule snapshot',
  })
  @ApiCreatedResponse({ description: 'Daily schedule snapshot upserted' })
  upsertDailySchedule(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: UpsertDailyScheduleDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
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
