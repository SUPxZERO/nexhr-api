import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  type AuthenticatedUser,
} from '../../../common/decorators';
import type { LeaveStatusKey } from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  CreateLeaveRequestDto,
  LeaveDecisionDto,
  LeaveOverlapCheckDto,
} from './dto/attendance-leave.dto';

function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new ForbiddenException('Authenticated tenant context is required.');
  }
  return tenantId;
}

function requireActor(user: AuthenticatedUser | undefined): string {
  if (!user?.userId) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return user.userId;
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
  @ApiOperation({
    summary: 'Get tenant holiday calendar for a given year',
  })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiOkResponse({ description: 'Tenant holiday calendar entries' })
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

  @Get('leave/types')
  @ApiOperation({
    summary: 'List tenant leave types catalog',
  })
  @ApiOkResponse({ description: 'List of leave types' })
  listLeaveTypes(@CurrentTenant() tenantId: string | null) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listLeaveTypes(resolvedTenantId);
  }

  @Get('leave/balances')
  @ApiOperation({
    summary:
      'List leave balances with computed remainingDays (opening + accrued + carried - used)',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'leaveTypeId', required: false })
  @ApiQuery({ name: 'year', required: false, type: Number })
  @ApiOkResponse({ description: 'List of leave balance ledgers' })
  listLeaveBalances(
    @CurrentTenant() tenantId: string | null,
    @Query('employeeId') employeeId?: string,
    @Query('leaveTypeId') leaveTypeId?: string,
    @Query('year') year?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listLeaveBalances({
      tenantId: resolvedTenantId,
      employeeId,
      leaveTypeId,
      year: year ? Number(year) : undefined,
    });
  }

  @Get('leave/requests')
  @ApiOperation({
    summary: 'List leave requests for the active tenant',
  })
  @ApiQuery({ name: 'employeeId', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ description: 'List of leave requests' })
  listLeaveRequests(
    @CurrentTenant() tenantId: string | null,
    @Query('employeeId') employeeId?: string,
    @Query('status') status?: LeaveStatusKey,
    @Query('limit') limit?: string,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.listLeaveRequests({
      tenantId: resolvedTenantId,
      employeeId,
      status,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post('leave/requests')
  @ApiOperation({
    summary: 'Submit a new leave request with GiST overlap pre-check',
  })
  @ApiCreatedResponse({ description: 'Leave request submitted (PENDING)' })
  createLeaveRequest(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: CreateLeaveRequestDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.createLeaveRequest({
      tenantId: resolvedTenantId,
      employeeId: dto.employeeId,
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
  @ApiOperation({
    summary:
      'Approve a leave request (Four-Eyes SoD + GiST overlap + atomic balance deduction + WORM audit)',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID' })
  @ApiOkResponse({ description: 'Leave request approved atomically' })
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
  @ApiOperation({
    summary: 'Reject a PENDING leave request with WORM audit entry',
  })
  @ApiParam({ name: 'id', description: 'Leave request UUID' })
  @ApiOkResponse({ description: 'Leave request rejected' })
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
  @ApiOperation({
    summary:
      "Check overlapping leave requests using PostgreSQL GiST range ('[]' inclusive)",
  })
  @ApiOkResponse({ description: 'List of overlapping PENDING/APPROVED leave requests' })
  checkLeaveOverlap(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: LeaveOverlapCheckDto,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    return this.attendanceService.checkLeaveOverlaps({
      tenantId: resolvedTenantId,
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
  @ApiQuery({ name: 'yearsOfService', required: false, type: Number })
  @ApiOkResponse({ description: 'Annual leave entitlement estimate' })
  estimateLeaveEntitlement(@Query('yearsOfService') yearsOfService?: string) {
    return this.attendanceService.estimateAnnualLeaveEntitlement(
      Number(yearsOfService) || 0,
    );
  }
}
