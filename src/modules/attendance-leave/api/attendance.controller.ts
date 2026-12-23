import {
  BadRequestException,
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
  AttendanceModeResponseDto,
  IngestPunchDto,
  OfflinePunchSyncBatchDto,
  QrTokenResponseDto,
  SplitOtPreviewDto,
} from './dto/attendance-leave.dto';

function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new ForbiddenException('Authenticated tenant context is required.');
  }
  return tenantId;
}

/**
 * Layer 2 REST Controller for Attendance operations.
 * Tenant context is strictly derived from @CurrentTenant().
 * Never imports PrismaService, TenantPrismaService, or @prisma/client.
 */
@ApiTags('attendance')
@Controller('attendance')
export class AttendanceController {
  constructor(private readonly attendanceService: AttendanceLeaveService) {}

  @Get('modes')
  @ApiOperation({
    summary: 'List all 8 registered flexible attendance modes and R1 flags',
  })
  @ApiOkResponse({
    description: 'Registered flexible attendance modes',
    type: [AttendanceModeResponseDto],
  })
  listModes() {
    return this.attendanceService.listAttendanceModes();
  }

  @Get('punches')
  @ApiOperation({
    summary: 'List attendance punches for the active tenant',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ description: 'List of attendance punches' })
  listPunches(
    @CurrentTenant() tenantId: string | null,
    @Query('employeeId') employeeId?: string,
    @Query('branchId') branchId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listPunches({
      tenantId: resolvedTenantId,
      employeeId,
      branchId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('punches')
  @ApiOperation({
    summary: 'Ingest attendance punch with tenant-scoped idempotency and optional PostGIS geofence check',
  })
  @ApiCreatedResponse({ description: 'Punch ingested or deduplicated' })
  async ingestPunch(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: IngestPunchDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    let geofenceValid = true;
    if (
      typeof dto.latitude === 'number' &&
      typeof dto.longitude === 'number'
    ) {
      const geo = await this.attendanceService.checkBranchGeofencePostgis({
        tenantId: resolvedTenantId,
        branchId: dto.branchId,
        latitude: dto.latitude,
        longitude: dto.longitude,
      });
      geofenceValid = geo ? geo.withinGeofence : true;
    }

    return this.attendanceService.ingestPunch({
      tenantId: resolvedTenantId,
      employeeId: dto.employeeId,
      branchId: dto.branchId,
      shiftId: dto.shiftId ?? null,
      dailySchedId: dto.dailySchedId ?? null,
      deviceId: dto.deviceId ?? null,
      punchedAt: new Date(dto.punchedAt),
      source: dto.source,
      geofenceValid,
      clientRequestId: dto.clientRequestId ?? null,
      idempotencyKey: dto.idempotencyKey,
      accuracyMeters: dto.accuracyMeters ?? null,
      clockSkewSeconds: dto.clockSkewSeconds ?? 0,
    });
  }

  @Post('punches/sync')
  @ApiOperation({
    summary:
      'Batch sync 72h offline Dexie punch queue with clientRequestId idempotency',
  })
  @ApiCreatedResponse({ description: 'Batch sync results per clientRequestId' })
  syncOfflinePunches(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: OfflinePunchSyncBatchDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.syncOfflinePunches(
      resolvedTenantId,
      (dto.punches ?? []).map((item) => ({
        employeeId: item.employeeId,
        branchId: item.branchId,
        punchedAt: new Date(item.punchedAt),
        source: item.source,
        clientRequestId: item.clientRequestId,
        shiftId: item.shiftId ?? null,
        dailySchedId: item.dailySchedId ?? null,
        deviceId: item.deviceId ?? null,
        latitude: item.latitude,
        longitude: item.longitude,
        accuracyMeters: item.accuracyMeters ?? null,
        clockSkewSeconds: item.clockSkewSeconds ?? 0,
      })),
    );
  }

  @Get('qr-token')
  @ApiOperation({
    summary: 'Generate 15-second rotating TOTP QR check-in token for a branch',
  })
  @ApiQuery({ name: 'branchId', required: true })
  @ApiOkResponse({
    description: '15s rotating TOTP QR token',
    type: QrTokenResponseDto,
  })
  getQrToken(
    @CurrentTenant() tenantId: string | null,
    @Query('branchId') branchId: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    if (!branchId) {
      throw new BadRequestException('branchId query parameter is required.');
    }
    return this.attendanceService.generateBranchQrToken(
      resolvedTenantId,
      branchId,
    );
  }

  @Post('ot/split-preview')
  @ApiOperation({
    summary:
      'Preview cross-midnight split and Art. 144 (22:00-05:00) night OT minutes',
  })
  @ApiOkResponse({ description: 'Split shift and Art. 144 night OT breakdown' })
  previewSplitOt(@Body() dto: SplitOtPreviewDto) {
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
  @ApiOperation({
    summary: 'List canonical daily attendance summaries (zero-multiplier bridge)',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ description: 'List of daily attendance summaries' })
  listSummaries(
    @CurrentTenant() tenantId: string | null,
    @Query('employeeId') employeeId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listSummaries({
      tenantId: resolvedTenantId,
      employeeId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      status,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('exceptions')
  @ApiOperation({
    summary: 'List unified attendance exception queue for the active tenant',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'exceptionType', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ description: 'List of attendance exceptions' })
  listExceptions(
    @CurrentTenant() tenantId: string | null,
    @Query('employeeId') employeeId?: string,
    @Query('status') status?: string,
    @Query('exceptionType') exceptionType?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listExceptions({
      tenantId: resolvedTenantId,
      employeeId,
      status,
      exceptionType,
      limit: limit ? Number(limit) : undefined,
    });
  }
}
