import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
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
  AttendanceExceptionResponseDto,
  AttendanceModeResponseDto,
  AttendancePunchResponseDto,
  DailyAttendanceSummaryResponseDto,
  IngestPunchDto,
  IngestPunchResponseDto,
  OfflinePunchSyncBatchDto,
  OfflinePunchSyncBatchResponseDto,
  ProblemDetailsDto,
  QrTokenResponseDto,
  SplitOtPreviewDto,
  SplitOtPreviewResponseDto,
} from './dto/attendance-leave.dto';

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
    summary: 'List attendance punches for the active tenant (SELF/BRANCH/TENANT scoped)',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'branchId', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of attendance punches',
    type: [AttendancePunchResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listPunches(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('branchId') branchId?: string,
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
      branchId,
    );
    return this.attendanceService.listPunches({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('punches')
  @RequirePermission('attendance:punches:write', 'SELF')
  @ApiOperation({
    summary:
      'Ingest attendance punch via RulePipelineRunner (120s debounce, QR ±1 step, PostGIS geofence, riskScore)',
  })
  @ApiCreatedResponse({
    description: 'Punch ingested or deduplicated',
    type: IngestPunchResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async ingestPunch(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: IngestPunchDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    await enforceEmployeeWriteScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
      dto.branchId,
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
      'Batch sync 72h offline Dexie punch queue with clientRequestId idempotency',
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
    @Body() dto: OfflinePunchSyncBatchDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const items = dto.punches ?? [];
    for (const item of items) {
      await enforceEmployeeWriteScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        item.employeeId,
        item.branchId,
      );
    }
    return this.attendanceService.syncOfflinePunches(
      resolvedTenantId,
      items.map((item) => ({
        employeeId: item.employeeId,
        branchId: item.branchId,
        punchedAt: new Date(item.punchedAt),
        source: item.source,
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
  @ApiQuery({ name: 'branchId', required: true })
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
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    if (!branchId) {
      throw new BadRequestException('branchId query parameter is required.');
    }
    await enforceBranchScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      branchId,
    );
    return this.attendanceService.generateBranchQrToken(
      resolvedTenantId,
      branchId,
    );
  }

  @Post('ot/split-preview')
  @RequirePermission('attendance:ot:preview', 'SELF')
  @ApiOperation({
    summary:
      'Preview cross-midnight split and Art. 144 (22:00-05:00) night OT minutes',
  })
  @ApiOkResponse({
    description: 'Split shift and Art. 144 night OT breakdown',
    type: SplitOtPreviewResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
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
  @RequirePermission('attendance:summaries:read', 'SELF')
  @ApiOperation({
    summary: 'List canonical daily attendance summaries (zero-multiplier bridge)',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'fromDate', required: false })
  @ApiQuery({ name: 'toDate', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of daily attendance summaries',
    type: [DailyAttendanceSummaryResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listSummaries(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('fromDate') fromDate?: string,
    @Query('toDate') toDate?: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
    );
    return this.attendanceService.listSummaries({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      status,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('exceptions')
  @RequirePermission('attendance:exceptions:read', 'BRANCH')
  @ApiOperation({
    summary: 'List unified attendance exception queue for the active tenant',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'exceptionType', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of attendance exceptions',
    type: [AttendanceExceptionResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listExceptions(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('status') status?: string,
    @Query('exceptionType') exceptionType?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
    );
    return this.attendanceService.listExceptions({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      status,
      exceptionType,
      limit: limit ? Number(limit) : undefined,
    });
  }
}
