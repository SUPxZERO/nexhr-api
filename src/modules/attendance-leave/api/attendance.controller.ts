import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  enforceBranchScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  enforceExceptionResolutionScope,
  parseAttendanceDto,
  requireActor,
  requireTenant,
  type AttendanceRequestLike,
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
  QrTokenResponseDto,
  ResolveAttendanceExceptionDto,
  ResolveAttendanceExceptionResponseDto,
  SplitOtPreviewDto,
  SplitOtPreviewResponseDto,
  ingestPunchSchema,
  offlinePunchSyncBatchSchema,
  resolveAttendanceExceptionSchema,
  splitOtPreviewSchema,
} from './dto/attendance-leave.dto';

void ConflictException;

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
      'List attendance punches for the active tenant (SELF/GROUP/BRANCH/TENANT scoped)',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'fromDate', required: false, type: String })
  @ApiQuery({ name: 'toDate', required: false, type: String })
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
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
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
      departmentId: scoped.departmentId,
      managerEmployeeId: scoped.managerEmployeeId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      limit: limit ? Number(limit) : undefined,
    });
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
    for (const item of items) {
      await enforceEmployeeWriteScope(
        this.attendanceService,
        resolvedTenantId,
        user,
        item.employeeId,
        item.branchId,
        req,
      );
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
  @ApiQuery({ name: 'branchId', required: true, type: String })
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
    if (!branchId) {
      throw new BadRequestException('branchId query parameter is required.');
    }
    await enforceBranchScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      branchId,
      req,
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
      'Preview cross-midnight split and Art. 144 (22:00-05:00) night OT minutes (capped at 48h)',
  })
  @ApiOkResponse({
    description: 'Split shift and Art. 144 night OT breakdown',
    type: SplitOtPreviewResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  previewSplitOt(@Body() rawDto: SplitOtPreviewDto) {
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
      'List canonical daily attendance summaries enriched with employee names',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'fromDate', required: false, type: String })
  @ApiQuery({ name: 'toDate', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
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
    return this.attendanceService.listSummaries({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      departmentId: scoped.departmentId,
      managerEmployeeId: scoped.managerEmployeeId,
      fromDate: fromDate ? new Date(fromDate) : undefined,
      toDate: toDate ? new Date(toDate) : undefined,
      status,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Get('exceptions')
  @RequirePermission('attendance:exceptions:read', 'BRANCH')
  @ApiOperation({
    summary:
      'List unified attendance exception queue enriched with employee names',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'exceptionType', required: false, type: String })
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
    return this.attendanceService.listExceptions({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      departmentId: scoped.departmentId,
      managerEmployeeId: scoped.managerEmployeeId,
      status,
      exceptionType,
      limit: limit ? Number(limit) : undefined,
    });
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
    @Param('exceptionId') exceptionId: string,
    @Body() rawDto: ResolveAttendanceExceptionDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(resolveAttendanceExceptionSchema, rawDto);

    await enforceExceptionResolutionScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      exceptionId,
      req,
    );

    return this.attendanceService.resolveAttendanceException({
      tenantId: resolvedTenantId,
      exceptionId,
      actorUserId,
      action: dto.action,
      resolutionNote: dto.resolutionNote,
    });
  }
}
