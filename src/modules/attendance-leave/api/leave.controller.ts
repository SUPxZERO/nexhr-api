import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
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
import type { LeaveStatusKey } from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  requireActor,
  requireTenant,
} from './attendance-scope.util';
import {
  ApproveLeaveRequestResponseDto,
  CreateHolidayDto,
  CreateHolidayResponseDto,
  CreateLeaveRequestDto,
  HolidayCalendarResponseDto,
  LeaveBalanceResponseDto,
  LeaveDecisionDto,
  LeaveEntitlementResponseDto,
  LeaveOverlapCheckDto,
  LeaveRequestResponseDto,
  LeaveTypeResponseDto,
  OverlappingLeaveResponseDto,
  ProblemDetailsDto,
} from './dto/attendance-leave.dto';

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
  @ApiOkResponse({
    description: 'Tenant holiday calendar entries',
    type: [HolidayCalendarResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  getHolidayCalendar(
    @CurrentTenant() tenantId: string | null,
    @Query('year') year?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.getHolidayCalendar(
      resolvedTenantId,
      Number(year) || new Date().getUTCFullYear(),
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
    @Body() dto: CreateHolidayDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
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
  @ApiOkResponse({
    description: 'List of leave types',
    type: [LeaveTypeResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  listLeaveTypes(@CurrentTenant() tenantId: string | null) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listLeaveTypes(resolvedTenantId);
  }

  @Get('leave/balances')
  @RequirePermission('leave:balances:read', 'SELF')
  @ApiOperation({
    summary:
      'List leave balances with computed remainingDays, leaveType metadata, and employee name/code',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'leaveTypeId', required: false })
  @ApiQuery({ name: 'year', required: false, type: Number })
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
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
    );
    return this.attendanceService.listLeaveBalances({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      leaveTypeId,
      year: year ? Number(year) : undefined,
    });
  }

  @Get('leave/requests')
  @RequirePermission('leave:requests:read', 'SELF')
  @ApiOperation({
    summary: 'List leave requests for the active tenant (SELF/BRANCH/TENANT scoped)',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    description: 'List of leave requests',
    type: [LeaveRequestResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async listLeaveRequests(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('employeeId') employeeId?: string,
    @Query('status') status?: LeaveStatusKey,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      employeeId,
    );
    return this.attendanceService.listLeaveRequests({
      tenantId: resolvedTenantId,
      employeeId: scoped.employeeId,
      status,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('leave/requests')
  @RequirePermission('leave:requests:write', 'SELF')
  @ApiOperation({
    summary:
      'Submit a new leave request with GiST overlap pre-check, YTD sickMonthTier, and ApprovalWorkflowInstance creation',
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
    @Body() dto: CreateLeaveRequestDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    await enforceEmployeeWriteScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
    );
    return this.attendanceService.createLeaveRequest({
      tenantId: resolvedTenantId,
      employeeId: dto.employeeId,
      actorUserId: user?.userId ?? null,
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
  @RequirePermission('leave:requests:approve', 'BRANCH')
  @ApiOperation({
    summary:
      'Approve a leave request (Four-Eyes SoD + GiST overlap + atomic balance deduction + WORM audit)',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID' })
  @ApiOkResponse({
    description: 'Leave request approved atomically',
    type: ApproveLeaveRequestResponseDto,
  })
  @ApiBadRequestResponse({ type: ProblemDetailsDto })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  approveLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') leaveId: string,
    @Body() dto: LeaveDecisionDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    return this.attendanceService.approveLeaveRequest(
      resolvedTenantId,
      leaveId,
      actorUserId,
      dto?.comment,
    );
  }

  @Post('leave/requests/:id/reject')
  @RequirePermission('leave:requests:approve', 'BRANCH')
  @ApiOperation({
    summary: 'Reject a PENDING leave request with WORM audit entry',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID' })
  @ApiOkResponse({
    description: 'Leave request rejected',
    type: LeaveRequestResponseDto,
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  rejectLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id') leaveId: string,
    @Body() dto: LeaveDecisionDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const actorUserId = requireActor(user);
    return this.attendanceService.rejectLeaveRequest(
      resolvedTenantId,
      leaveId,
      actorUserId,
      dto?.comment,
    );
  }

  @Post('leave/check-overlap')
  @RequirePermission('leave:requests:read', 'SELF')
  @ApiOperation({
    summary:
      "Check overlapping leave requests using PostgreSQL GiST range ('[]' inclusive)",
  })
  @ApiOkResponse({
    description: 'List of overlapping PENDING/APPROVED leave requests',
    type: [OverlappingLeaveResponseDto],
  })
  @ApiForbiddenResponse({ type: ProblemDetailsDto })
  async checkLeaveOverlap(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: LeaveOverlapCheckDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const scoped = await enforceEmployeeReadScope(
      this.attendanceService,
      resolvedTenantId,
      user,
      dto.employeeId,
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
      Number(yearsOfService) || 0,
    );
  }
}
