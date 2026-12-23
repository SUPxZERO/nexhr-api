import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  IngestPunchDto,
  LeaveOverlapCheckDto,
  SplitOtPreviewDto,
} from './dto/attendance-leave.dto';

/**
 * Layer 2 REST Controller for Attendance & Leave.
 * Delegates all domain logic to AttendanceLeaveService (Layer 3).
 * Never imports PrismaService, TenantPrismaService, or @prisma/client.
 */
@ApiTags('attendance-leave')
@Controller('attendance')
export class AttendanceLeaveController {
  constructor(private readonly attendanceService: AttendanceLeaveService) {}

  @Get('status')
  @ApiOperation({
    summary: 'Attendance & Leave module status and Art. 144 night window',
  })
  getStatus() {
    return this.attendanceService.getModuleStatus();
  }

  @Get('modes')
  @ApiOperation({
    summary: 'List all 8 registered flexible attendance modes',
  })
  listModes() {
    return this.attendanceService.listAttendanceModes();
  }

  @Post('punches')
  @ApiOperation({
    summary: 'Ingest attendance punch with tenant-scoped idempotency',
  })
  ingestPunch(@Body() dto: IngestPunchDto) {
    return this.attendanceService.ingestPunch({
      tenantId: dto.tenantId,
      employeeId: dto.employeeId,
      branchId: dto.branchId,
      shiftId: dto.shiftId ?? null,
      dailySchedId: dto.dailySchedId ?? null,
      deviceId: dto.deviceId ?? null,
      punchedAt: new Date(dto.punchedAt),
      source: dto.source,
      idempotencyKey: dto.idempotencyKey,
      accuracyMeters: dto.accuracyMeters ?? null,
      clockSkewSeconds: dto.clockSkewSeconds ?? 0,
    });
  }

  @Post('ot/split-preview')
  @ApiOperation({
    summary:
      'Preview cross-midnight split and Art. 144 (22:00-05:00) night OT minutes',
  })
  previewSplitOt(@Body() dto: SplitOtPreviewDto) {
    return this.attendanceService.calculateNightAndSplitOt({
      shiftStartAt: new Date(dto.shiftStartAt),
      shiftEndAt: new Date(dto.shiftEndAt),
      scheduledMinutes: dto.scheduledMinutes,
      isRestDay: dto.isRestDay,
      isPublicHoliday: dto.isPublicHoliday,
    });
  }

  @Get('holidays')
  @ApiOperation({
    summary: 'Get tenant holiday calendar for a given year',
  })
  getHolidayCalendar(
    @Query('tenantId') tenantId: string,
    @Query('year') year: string,
  ) {
    return this.attendanceService.getHolidayCalendar(
      tenantId,
      Number(year) || new Date().getUTCFullYear(),
    );
  }

  @Post('leave/check-overlap')
  @ApiOperation({
    summary: 'Check overlapping leave requests using PostgreSQL GiST range',
  })
  checkLeaveOverlap(@Body() dto: LeaveOverlapCheckDto) {
    return this.attendanceService.checkLeaveOverlaps({
      tenantId: dto.tenantId,
      employeeId: dto.employeeId,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
      excludeLeaveId: dto.excludeLeaveId,
    });
  }

  @Get('leave/entitlement')
  @ApiOperation({
    summary: 'Estimate Cambodia statutory annual leave entitlement by tenure',
  })
  estimateLeaveEntitlement(@Query('yearsOfService') yearsOfService: string) {
    return this.attendanceService.estimateAnnualLeaveEntitlement(
      Number(yearsOfService) || 0,
    );
  }
}
