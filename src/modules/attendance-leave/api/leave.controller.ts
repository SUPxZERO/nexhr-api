import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
import {
  parseListQuery,
  SortDirection,
} from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import type { LeaveStatusKey } from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  authorizeLeaveCancelScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  enforceLeaveDecisionScope,
  parseAttendanceDto,
  parseDateBound,
  parseOptionalLimit,
  parseOptionalSortDir,
  requireActor,
  requireTenant,
  type AttendanceRequestLike,
} from './attendance-scope.util';
import {
  ApproveLeaveRequestResponseDto,
  CancelLeaveRequestDto,
  CancelLeaveRequestResponseDto,
  CreateHolidayDto,
  CreateHolidayResponseDto,
  CreateLeaveRequestDto,
  HolidayCalendarResponseDto,
  LeaveBalanceResponseDto,
  LeaveDecisionDto,
  LeaveEntitlementResponseDto,
  LeaveOverlapCheckDto,
  LeaveRequestListEnvelopeDto,
  LeaveRequestResponseDto,
  LeaveTypeResponseDto,
  OverlappingLeaveResponseDto,
  cancelLeaveRequestSchema,
  createHolidaySchema,
  createLeaveRequestSchema,
  leaveDecisionSchema,
  leaveOverlapCheckSchema,
} from './dto/attendance-leave.dto';

const VALID_LEAVE_STATUSES = new Set<LeaveStatusKey>([
  'DRAFT',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'CANCELLED',
]);

const QUERY_UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseOptionalYear(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1970 || num > 2100) {
    throw new BadRequestException(
      'year must be an integer between 1970 and 2100.',
    );
  }
  return num;
}

function parseOptionalUuid(
  raw: string | undefined,
  fieldName: string,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!QUERY_UUID_REGEX.test(trimmed)) {
    throw new BadRequestException(`${fieldName} must be a valid UUID.`);
  }
  return trimmed;
}

function parseOptionalLeaveStatus(
  raw: unknown,
): LeaveStatusKey | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return undefined;
  if (!VALID_LEAVE_STATUSES.has(trimmed as LeaveStatusKey)) {
    throw new BadRequestException(
      `status must be one of: ${Array.from(VALID_LEAVE_STATUSES).join(', ')}.`,
    );
  }
  return trimmed as LeaveStatusKey;
}

function parseYearsOfService(raw: string | undefined): number {
  if (raw === undefined || raw === null) return 0;
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new BadRequestException(
      'yearsOfService must be a finite number between 0 and 100.',
    );
  }
  return num;
}

/**
 * Layer 2 REST Controller for Holidays & Leave Management.
 * Tenant and actor contexts are strictly derived from @CurrentTenant() / @CurrentUser().
 */
@ApiTags('leave-holidays')
@Controller('')
export class LeaveController {
  constructor(private readonly attendanceService: AttendanceLeaveService) {}

  @Get('holidays')
  @RequirePermission('holidays:read', 'SELF')
  @ApiOperation({
    summary: 'Get tenant holiday calendar for a given year',
  })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'Tenant holiday calendar entries',
    type: [HolidayCalendarResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  getHolidayCalendar(
    @CurrentTenant() tenantId: string | null,
    @Query('year') year?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const resolvedYear = parseOptionalYear(year) ?? new Date().getUTCFullYear();
    return this.attendanceService.getHolidayCalendar(
      resolvedTenantId,
      resolvedYear,
      {
        q,
        sortBy,
        sortDir: parseOptionalSortDir(sortDir),
        limit: parseOptionalLimit(limit),
      },
    );
  }

  @Post('holidays')
  @RequirePermission('holidays:write', 'TENANT')
  @ApiOperation({
    summary:
      'Create a tenant holiday calendar entry with 7-case weekend/leave clash resolution',
  })
  @ApiCreatedResponse({
    description: 'Holiday entry created with resolved clash rule',
    type: CreateHolidayResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  createHoliday(
    @CurrentTenant() tenantId: string | null,
    @Body() rawDto: CreateHolidayDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseAttendanceDto(createHolidaySchema, rawDto);
    return this.attendanceService.createHoliday({
      tenantId: resolvedTenantId,
      officialKhDate: new Date(dto.officialKhDate),
      holidayNameKh: dto.holidayNameKh,
      holidayNameEn: dto.holidayNameEn,
      calendarMode: dto.calendarMode,
      year: dto.year,
      isAnnualLeaveOverlap: dto.isAnnualLeaveOverlap,
      isConsecutiveHoliday: dto.isConsecutiveHoliday,
      hasRestDaySwap: dto.hasRestDaySwap,
      isCustomTenantOverride: dto.isCustomTenantOverride,
      weekendRestDayIndexes: dto.weekendRestDayIndexes,
    });
  }

  @Get('leave/types')
  @RequirePermission('leave:types:read', 'SELF')
  @ApiOperation({
    summary: 'List tenant leave types catalog',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of leave types',
    type: [LeaveTypeResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  listLeaveTypes(
    @CurrentTenant() tenantId: string | null,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listLeaveTypes(resolvedTenantId, {
      q,
      sortBy,
      sortDir: parseOptionalSortDir(sortDir),
      limit: parseOptionalLimit(limit),
    });
  }

  @Get('leave/balances')
  @RequirePermission('leave:balances:read', 'SELF')
  @ApiOperation({
    summary:
      'List leave balances with computed remainingDays, leaveType metadata, and employee name/code',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'leaveTypeId', required: false, type: String })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: SortDirection })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of leave balance ledgers',
    type: [LeaveBalanceResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listLeaveBalances(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('leaveTypeId') leaveTypeId?: string,
    @Query('year') year?: string,
    @Query('q') q?: string,
    @Query('sortBy') sortBy?: string,
    @Query('sortDir') sortDir?: string,
    @Query('limit') limit?: string,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const validatedEmployeeId = parseOptionalUuid(employeeId, 'employeeId');
    const validatedLeaveTypeId = parseOptionalUuid(leaveTypeId, 'leaveTypeId');
    const validatedYear = parseOptionalYear(year);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      validatedEmployeeId,
      undefined,
      req,
    );
    return this.attendanceService.listLeaveBalances({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      departmentId: scoped.departmentId,
      managerEmployeeId: scoped.managerEmployeeId,
      leaveTypeId: validatedLeaveTypeId,
      year: validatedYear,
      q,
      sortBy,
      sortDir: parseOptionalSortDir(sortDir),
      limit: parseOptionalLimit(limit),
    });
  }

  @Get('leave/requests')
  @RequirePermission('leave:requests:read', 'SELF')
  @ApiOperation({
    summary:
      'List leave requests for the active tenant (SELF/GROUP/BRANCH/TENANT scoped) with ListEnvelope pagination, bilingual search, sorting, and optional facets',
  })
  @ApiQuery({ name: 'employeeId', required: false, type: String })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'leaveType', required: false, type: String })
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
    description: 'Paginated list envelope of leave requests',
    type: LeaveRequestListEnvelopeDto,
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listLeaveRequests(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query() rawQuery: Record<string, unknown> = {},
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const listQuery = parseListQuery(rawQuery);
    const employeeId =
      typeof rawQuery.employeeId === 'string'
        ? parseOptionalUuid(rawQuery.employeeId, 'employeeId')
        : undefined;
    const branchId =
      typeof rawQuery.branchId === 'string'
        ? parseOptionalUuid(rawQuery.branchId, 'branchId')
        : undefined;
    const status = parseOptionalLeaveStatus(rawQuery.status);
    const leaveType =
      typeof rawQuery.leaveType === 'string' && rawQuery.leaveType.trim()
        ? rawQuery.leaveType.trim()
        : undefined;
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
      branchId,
      req,
    );
    return this.attendanceService.listLeaveRequests({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      branchId: scoped.branchId,
      departmentId: scoped.departmentId,
      managerEmployeeId: scoped.managerEmployeeId,
      status,
      leaveType,
      q: listQuery.q,
      dateFrom: parseDateBound(listQuery.dateFrom, false),
      dateTo: parseDateBound(listQuery.dateTo, true),
      sortBy: listQuery.sortBy,
      sortDir: listQuery.sortDir,
      cursor: listQuery.cursor,
      limit: listQuery.limit,
      includeFacets: listQuery.includeFacets,
    });
  }

  @Post('leave/requests')
  @RequirePermission('leave:requests:write', 'SELF')
  @ApiOperation({
    summary:
      'Submit a new leave request with holiday exclusion, balance verification, GiST overlap check, and ApprovalWorkflowInstance creation',
  })
  @ApiCreatedResponse({
    description: 'Leave request submitted (PENDING)',
    type: LeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async createLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: CreateLeaveRequestDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(createLeaveRequestSchema, rawDto);
    await enforceEmployeeWriteScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
      undefined,
      req,
    );
    return this.attendanceService.createLeaveRequest({
      tenantId: resolvedTenantId,
      employeeId: dto.employeeId,
      actorUserId,
      leaveTypeId: dto.leaveTypeId ?? null,
      leaveType: dto.leaveType,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
      totalDays: dto.totalDays,
      sickMonthTier: dto.sickMonthTier ?? null,
      reason: dto.reason ?? null,
    });
  }

  @Post('leave/requests/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:approve', 'GROUP')
  @ApiOperation({
    summary:
      'Approve a leave request (Four-Eyes SoD + GROUP/BRANCH scope + holiday exclusion + atomic balance deduction + ApprovalActionLog + WORM audit)',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID', format: 'uuid' })
  @ApiOkResponse({
    description: 'Leave request approved atomically',
    type: ApproveLeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async approveLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', ParseUUIDPipe) leaveId: string,
    @Body() rawDto: LeaveDecisionDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(leaveDecisionSchema, rawDto ?? {});
    await enforceLeaveDecisionScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      leaveId,
      req,
    );
    return this.attendanceService.approveLeaveRequest(
      resolvedTenantId,
      leaveId,
      actorUserId,
      dto.comment,
    );
  }

  @Post('leave/requests/:id/reject')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:approve', 'GROUP')
  @ApiOperation({
    summary:
      'Reject a PENDING leave request (Four-Eyes SoD + GROUP/BRANCH scope + ApprovalActionLog + WORM audit)',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID', format: 'uuid' })
  @ApiOkResponse({
    description: 'Leave request rejected',
    type: LeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async rejectLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', ParseUUIDPipe) leaveId: string,
    @Body() rawDto: LeaveDecisionDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(leaveDecisionSchema, rawDto ?? {});
    await enforceLeaveDecisionScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      leaveId,
      req,
    );
    return this.attendanceService.rejectLeaveRequest(
      resolvedTenantId,
      leaveId,
      actorUserId,
      dto.comment,
    );
  }

  @Post('leave/requests/:leaveId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:write', 'SELF')
  @ApiOperation({
    summary:
      'Cancel a leave request (self-cancel on PENDING, or atomic balance refund when HR/Manager cancels APPROVED leave)',
  })
  @ApiParam({
    name: 'leaveId',
    description: 'Leave request UUID',
    type: String,
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Leave request cancelled (with atomic balance refund if APPROVED)',
    type: CancelLeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  async cancelLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('leaveId', ParseUUIDPipe) leaveId: string,
    @Body() rawDto?: CancelLeaveRequestDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    const dto = parseAttendanceDto(cancelLeaveRequestSchema, rawDto ?? {});
    const { allowApprovedCancel } = await authorizeLeaveCancelScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      leaveId,
      req,
    );
    return this.attendanceService.cancelLeaveRequest({
      tenantId: resolvedTenantId,
      leaveId,
      actorUserId,
      allowApprovedCancel,
      reason: dto.reason ?? dto.comment,
    });
  }

  @Post('leave/check-overlap')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('leave:requests:read', 'SELF')
  @ApiOperation({
    summary:
      "Check overlapping leave requests using PostgreSQL GiST range ('[]' inclusive)",
  })
  @ApiOkResponse({
    description: 'List of overlapping PENDING/APPROVED leave requests',
    type: [OverlappingLeaveResponseDto],
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async checkLeaveOverlap(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() rawDto: LeaveOverlapCheckDto,
    @Req() req?: AttendanceRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const dto = parseAttendanceDto(leaveOverlapCheckSchema, rawDto);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
      undefined,
      req,
    );
    return this.attendanceService.checkLeaveOverlaps({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId ?? dto.employeeId,
      startDate: new Date(dto.startDate),
      endDate: new Date(dto.endDate),
      excludeLeaveId: dto.excludeLeaveId,
    });
  }

  @Get('leave/entitlement')
  @RequirePermission('leave:entitlement:read', 'SELF')
  @ApiOperation({
    summary: 'Estimate Cambodia statutory annual leave entitlement by tenure',
  })
  @ApiQuery({ name: 'yearsOfService', required: false, type: Number })
  @ApiOkResponse({
    description: 'Annual leave entitlement estimate',
    type: LeaveEntitlementResponseDto,
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  estimateLeaveEntitlement(@Query('yearsOfService') yearsOfService?: string) {
    return this.attendanceService.estimateAnnualLeaveEntitlement(
      parseYearsOfService(yearsOfService),
    );
  }
}
