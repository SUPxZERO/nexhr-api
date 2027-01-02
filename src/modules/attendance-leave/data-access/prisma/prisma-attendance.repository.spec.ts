import { describe, expect, it, vi } from 'vitest';
import { createUnitOfWork } from '../../../../common/types/unit-of-work';
import { HolidayCalendarClashService } from '../../services/sub-modules/holiday-calendar-clash.service';
import { StatutoryLeaveGistService } from '../../services/sub-modules/statutory-leave-gist.service';
import {
  PrismaAttendanceRepository,
  type RedisNxClientLike,
} from './prisma-attendance.repository';

describe('PrismaAttendanceRepository SQL invariants (GiST, leave_balances, PostGIS, Redis NX, Four-Eyes, Cancel, Exceptions)', () => {
  function createMockTenantPrisma(queryRawImpl: ReturnType<typeof vi.fn>) {
    const tx = {
      $queryRaw: queryRawImpl,
      leaveRequest: {
        findFirst: vi.fn(),
        findMany: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      employee: {
        findFirst: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
      },
      shiftSchedule: {
        findFirst: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(),
      },
      leaveType: {
        findUnique: vi.fn(),
        findFirst: vi.fn(),
      },
      leaveBalance: {
        findMany: vi.fn(),
      },
      savedDailySchedule: {
        findUnique: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        upsert: vi.fn(),
      },
      dailyAttendanceSummary: {
        findMany: vi.fn().mockResolvedValue([]),
        upsert: vi.fn(),
      },
      attendanceException: {
        findFirst: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      attendancePunch: {
        findFirst: vi.fn(),
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn(),
      },
      approvalWorkflowInstance: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      approvalActionLog: {
        create: vi.fn(),
      },
      holidayCalendar: {
        findFirst: vi.fn().mockResolvedValue(null),
        findMany: vi.fn().mockResolvedValue([]),
        create: vi.fn(),
        update: vi.fn(),
      },
      wormAuditLog: {
        create: vi.fn().mockResolvedValue({ auditId: 'worm-1' }),
      },
      payrollAdjustment: {
        create: vi.fn().mockResolvedValue({ adjustmentId: 'adj-1' }),
      },
      payrollCycle: {
        findFirst: vi.fn().mockResolvedValue({ cycleId: 'cycle-next-open' }),
      },
      branch: {
        findFirst: vi.fn().mockResolvedValue({ branchName: 'HQ' }),
      },
      department: {
        findFirst: vi.fn().mockResolvedValue({ deptName: 'Ops' }),
      },
    };
    return {
      tx,
      tenantPrisma: {
        runInTenantTransaction: vi.fn(
          async (cb: (t: unknown) => Promise<unknown>) => cb(tx),
        ),
      },
    };
  }

  it('uses inclusive [] tstzrange bound in GiST overlap query', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        leave_id: 'leave-1',
        leave_type: 'AL',
        start_date: '2026-12-25T00:00:00.000Z',
        end_date: '2026-12-26T00:00:00.000Z',
        status: 'APPROVED',
      },
    ]);
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const rows = await repo.findOverlappingLeaveGiST({
      tenantId: '00000000-0000-0000-0000-000000000001',
      employeeId: '00000000-0000-0000-0000-000000000002',
      startDate: new Date('2026-12-26T00:00:00.000Z'),
      endDate: new Date('2026-12-27T00:00:00.000Z'),
    });

    expect(rows).toHaveLength(1);
    const sqlText = (queryRaw.mock.calls[0][0] as TemplateStringsArray).join(
      ' ',
    );
    expect(sqlText).toContain("'[]'");
    expect(sqlText).not.toContain("'[)'");
  });

  it('computes remaining leave inline without referencing nonexistent remaining_days column in SET/WHERE', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        balance_id: 'bal-1',
        employee_id: 'emp-1',
        leave_type_id: 'lt-1',
        year: 2026,
        remaining_days: '16.00',
      },
    ]);
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const result = await repo.deductLeaveBalanceAtomic({
      tenantId: '00000000-0000-0000-0000-000000000001',
      employeeId: '00000000-0000-0000-0000-000000000002',
      leaveTypeId: '00000000-0000-0000-0000-000000000003',
      year: 2026,
      daysToDeduct: '2',
    });

    expect(result.remainingDays).toBe('16.00');
    const sqlText = (queryRaw.mock.calls[0][0] as TemplateStringsArray).join(
      ' ',
    );
    expect(sqlText).toContain(
      'opening_days + accrued_days + carried_days - used_days',
    );
    expect(sqlText).not.toContain('remaining_days =');
    expect(sqlText).not.toContain('remaining_days >=');
  });

  it('executes PostGIS ST_Covers(geofence_polygon::geography, ...::geography) and ST_DWithin with consistent SRID 4326 geography', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        branch_id: 'br-1',
        radius_meters: 150,
        distance_meters: 42.345,
        within_geofence: true,
      },
    ]);
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const res = await repo.checkBranchGeofencePostgis({
      tenantId: '00000000-0000-0000-0000-000000000001',
      branchId: '00000000-0000-0000-0000-000000000009',
      latitude: 11.5564,
      longitude: 104.9282,
    });

    expect(res?.withinGeofence).toBe(true);
    expect(res?.distanceMeters).toBe(42.35);
    const sqlText = (queryRaw.mock.calls[0][0] as TemplateStringsArray).join(
      ' ',
    );
    expect(sqlText).toContain('geofence_polygon::geography');
    expect(sqlText).toContain('ST_Covers');
    expect(sqlText).toContain('ST_DWithin');
    expect(sqlText).toContain('center_point');
  });

  it('atomically consumes 15s QR step nonce in Redis with SET ... EX 60 NX', async () => {
    const { tenantPrisma } = createMockTenantPrisma(vi.fn());
    const setMock = vi
      .fn()
      .mockResolvedValueOnce('OK')
      .mockResolvedValueOnce(null);
    const mockRedis: RedisNxClientLike = {
      status: 'ready',
      set: setMock,
    };

    const repo = new PrismaAttendanceRepository(
      tenantPrisma as never,
      mockRedis,
    );

    const first = await repo.consumeQrStepNonce('t-1', 'b-1', 'e-1', 123456, 60);
    const replay = await repo.consumeQrStepNonce(
      't-1',
      'b-1',
      'e-1',
      123456,
      60,
    );

    expect(first).toBe(true);
    expect(replay).toBe(false);
    expect(setMock).toHaveBeenCalledWith(
      'qr:nonce:t-1:b-1:e-1:123456',
      '1',
      'EX',
      60,
      'NX',
    );
  });

  it('rejects self-approval AND self-rejection under Four-Eyes SoD for both emp.userId and workflow.requesterId', async () => {
    const queryRaw = vi.fn();
    const { tenantPrisma, tx } = createMockTenantPrisma(queryRaw);
    tx.leaveRequest.findFirst.mockResolvedValue({
      leaveId: 'lv-1',
      tenantId: 't-1',
      employeeId: 'emp-unlinked',
      status: 'PENDING',
      startDate: '2026-12-25T00:00:00.000Z',
      endDate: '2026-12-26T00:00:00.000Z',
      totalDays: '2',
    });
    // Employee has userId=null, submitted by HR user 'hr-requester-1'
    tx.employee.findFirst.mockResolvedValue({ userId: null });
    tx.approvalWorkflowInstance.findFirst.mockResolvedValue({
      workflowId: 'wf-1',
      requesterId: 'hr-requester-1',
      currentStage: 1,
    });

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    // Same HR requester cannot approve
    await expect(
      repo.approveLeaveRequestAtomic({
        tenantId: 't-1',
        leaveId: 'lv-1',
        approverUserId: 'hr-requester-1',
      }),
    ).rejects.toThrow('FOUR_EYES_VIOLATION');

    // Same HR requester cannot reject (preventing raw Postgres 23514 500!)
    await expect(
      repo.rejectLeaveRequestAtomic({
        tenantId: 't-1',
        leaveId: 'lv-1',
        approverUserId: 'hr-requester-1',
      }),
    ).rejects.toThrow('FOUR_EYES_VIOLATION');
  });

  it('claims PENDING leave atomically, excludes observed holidays, logs ApprovalActionLog & WORM, and refunds balance on APPROVED cancel', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([]) // GiST overlap empty
      .mockResolvedValueOnce([{ remaining_days: '17.00' }]) // approve deduction (1 day after holiday excluded)
      .mockResolvedValueOnce([{ remaining_days: '18.00' }]); // cancel refund
    const { tenantPrisma, tx } = createMockTenantPrisma(queryRaw);

    tx.leaveRequest.findFirst
      .mockResolvedValueOnce({
        leaveId: 'lv-hol',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        status: 'PENDING',
        startDate: '2026-04-13T00:00:00.000Z',
        endDate: '2026-04-14T00:00:00.000Z', // Apr 14 is Khmer New Year Day 1!
        totalDays: '2',
        createdAt: '2026-04-01T00:00:00.000Z',
      })
      .mockResolvedValueOnce({
        leaveId: 'lv-hol',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        status: 'APPROVED',
        startDate: '2026-04-13T00:00:00.000Z',
        endDate: '2026-04-14T00:00:00.000Z',
        totalDays: '1',
        createdAt: '2026-04-01T00:00:00.000Z',
      });
    tx.employee.findFirst.mockResolvedValue({ userId: 'emp-user-1' });
    tx.approvalWorkflowInstance.findFirst.mockResolvedValue({
      workflowId: 'wf-10',
      requesterId: 'emp-user-1',
      currentStage: 1,
    });
    tx.holidayCalendar.findMany.mockResolvedValue([
      { observedDate: '2026-04-14T00:00:00.000Z' },
    ]);
    tx.leaveType.findUnique.mockResolvedValue({ isPaid: true });

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const approved = await repo.approveLeaveRequestAtomic({
      tenantId: 't-1',
      leaveId: 'lv-hol',
      approverUserId: 'mgr-user-2',
      comment: 'Approved',
    });

    expect(tx.leaveRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 't-1', leaveId: 'lv-hol', status: 'PENDING' },
        data: expect.objectContaining({ status: 'APPROVED', totalDays: '1' }),
      }),
    );
    expect(approved.deductedRemainingDays).toBe('17.00');
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          workflowId: 'wf-10',
          actorUserId: 'mgr-user-2',
          decision: 'APPROVED',
          wormAuditId: 'worm-1',
        }),
      }),
    );

    // Now HR cancels the APPROVED leave -> refunds 1 day back to 18.00
    tx.leaveRequest.findFirst
      .mockResolvedValueOnce({
        leaveId: 'lv-hol',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        status: 'APPROVED',
        startDate: '2026-04-13T00:00:00.000Z',
        endDate: '2026-04-14T00:00:00.000Z',
        totalDays: '1',
        createdAt: '2026-04-01T00:00:00.000Z',
      })
      .mockResolvedValueOnce({
        leaveId: 'lv-hol',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        status: 'CANCELLED',
        startDate: '2026-04-13T00:00:00.000Z',
        endDate: '2026-04-14T00:00:00.000Z',
        totalDays: '1',
        createdAt: '2026-04-01T00:00:00.000Z',
      });

    const cancelled = await repo.cancelLeaveRequestAtomic({
      tenantId: 't-1',
      leaveId: 'lv-hol',
      actorUserId: 'hr-user-3',
      allowApprovedCancel: true,
      reason: 'Work recall',
    });

    expect(cancelled.leave.status).toBe('CANCELLED');
    expect(cancelled.refundedRemainingDays).toBe('18.00');
    expect(cancelled.auditAction).toBe('LEAVE_REQUEST_CANCELLED_REFUNDED');
  });

  it('resolves quarantined AttendanceException (APPROVE updates DailyAttendanceSummary & logs WORM)', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.attendanceException.findFirst.mockResolvedValue({
      exceptionId: 'ex-1',
      tenantId: 't-1',
      employeeId: 'emp-1',
      rawLogId: null,
      workDate: '2026-12-24T00:00:00.000Z',
      exceptionType: 'MISSING_GPS',
      detailsJson: {
        punchId: 'p-1',
        quarantined: true,
        nextFsmState: 'CHECKED_IN',
      },
      status: 'OPEN',
      createdAt: '2026-12-24T01:00:00.000Z',
    });
    tx.employee.findFirst.mockResolvedValue({
      userId: 'emp-user-1',
      employeeCode: 'JL-001',
      fullNameEn: 'Sokha Chan',
      fullNameKh: 'ចាន់ សុខា',
    });
    tx.attendancePunch.findMany.mockResolvedValue([
      {
        punchId: 'p-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        branchId: 'br-1',
        punchedAt: '2026-12-24T01:00:00.000Z',
        source: 'PWA',
        fsmState: 'CHECKED_IN',
        geofenceValid: false,
        debounced: false,
        overtimeMinutes: 0,
        nightMinutes2205: 0,
        riskScore: 55,
        clientRequestId: null,
        idempotencyKey: 'k-1',
      },
    ]);
    tx.attendanceException.findMany.mockResolvedValue([
      {
        exceptionId: 'ex-1',
        exceptionType: 'MISSING_GPS',
        status: 'APPROVED',
        detailsJson: { punchId: 'p-1', quarantined: true },
      },
    ]);
    tx.dailyAttendanceSummary.upsert.mockImplementation(async (args: { create: Record<string, unknown> }) => ({
      summaryId: 'sum-1',
      ...args.create,
    }));

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const resolved = await repo.resolveAttendanceExceptionAtomic({
      tenantId: 't-1',
      exceptionId: 'ex-1',
      actorUserId: 'mgr-user-2',
      action: 'APPROVE',
      resolutionNote: 'Confirmed staff at warehouse gate',
    });

    expect(resolved.exception.status).toBe('APPROVED');
    expect(resolved.exception.employeeCode).toBe('JL-001');
    expect(resolved.exception.fullNameKh).toBe('ចាន់ សុខា');
    expect(resolved.summary?.presentDayFraction).toBe('0.50');
    expect(resolved.summary?.fullNameEn).toBe('Sokha Chan');
    expect(resolved.auditAction).toBe('ATTENDANCE_EXCEPTION_APPROVED');
    expect(tx.wormAuditLog.create).toHaveBeenCalledTimes(1);
  });

  it('enriches listSummaries and listExceptions with employeeCode, fullNameEn, and fullNameKh', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.dailyAttendanceSummary.findMany.mockResolvedValue([
      {
        summaryId: 'sum-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        workDate: '2026-12-24T00:00:00.000Z',
        version: 1,
        status: 'FINALIZED',
        attendanceMode: 'FIXED_SHIFT',
        scanCount: 2,
        presentDayFraction: '1.00',
        halfDayFlag: false,
        absentDayFraction: '0.00',
        leaveDayFraction: '0.00',
        workedMinutes: 480,
        dayNormalMinutes: 480,
        night2205NormalMinutes: 0,
        dayOtMinutes: 0,
        nightOt2205Minutes: 0,
        lateMinutes: 0,
        earlyLeaveMinutes: 0,
      },
    ]);
    tx.attendanceException.findMany.mockResolvedValue([
      {
        exceptionId: 'ex-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        rawLogId: null,
        workDate: '2026-12-24T00:00:00.000Z',
        exceptionType: 'MISSING_GPS',
        detailsJson: {},
        status: 'OPEN',
        createdAt: '2026-12-24T01:00:00.000Z',
      },
    ]);
    tx.employee.findMany.mockResolvedValue([
      {
        employeeId: 'emp-1',
        employeeCode: 'JL-007',
        fullNameEn: 'Dara Sok',
        fullNameKh: 'សុខ តារា',
      },
    ]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const summaries = await repo.listSummaries({ tenantId: 't-1' });
    const exceptions = await repo.listExceptions({ tenantId: 't-1' });

    expect(summaries.items[0].employeeCode).toBe('JL-007');
    expect(summaries.items[0].fullNameEn).toBe('Dara Sok');
    expect(summaries.items[0].fullNameKh).toBe('សុខ តារា');
    expect(summaries.pageInfo.hasNextPage).toBe(false);

    expect(exceptions.items[0].employeeCode).toBe('JL-007');
    expect(exceptions.items[0].fullNameEn).toBe('Dara Sok');
    expect(exceptions.items[0].fullNameKh).toBe('សុខ តារា');
    expect(exceptions.pageInfo.hasNextPage).toBe(false);
  });

  it('returns ListEnvelope with keyset cursor and facets on listPunches and listLeaveRequests', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    const p1 = {
      punchId: 'p-1',
      tenantId: 't-1',
      employeeId: 'emp-1',
      branchId: 'br-1',
      punchedAt: '2026-12-24T02:00:00.000Z',
      source: 'QR',
      fsmState: 'CHECKED_IN',
      geofenceValid: true,
      debounced: false,
      overtimeMinutes: 0,
      nightMinutes2205: 0,
      riskScore: 0,
      clientRequestId: 'cli-1',
      idempotencyKey: 'k-1',
    };
    const p2 = {
      ...p1,
      punchId: 'p-2',
      punchedAt: '2026-12-24T01:00:00.000Z',
      source: 'PWA',
    };
    tx.attendancePunch.findMany.mockResolvedValue([p1, p2]);
    tx.leaveRequest.findMany.mockResolvedValue([
      {
        leaveId: 'lv-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-1',
        leaveType: 'AL',
        startDate: '2026-12-25T00:00:00.000Z',
        endDate: '2026-12-26T00:00:00.000Z',
        totalDays: '2',
        sickMonthTier: null,
        status: 'PENDING',
        reason: 'Travel',
        createdAt: '2026-12-20T00:00:00.000Z',
      },
    ]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const punchesEnv = await repo.listPunches({
      tenantId: 't-1',
      source: 'QR',
      limit: 1,
      includeFacets: true,
    });
    expect(tx.attendancePunch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 't-1', source: 'QR' }),
      }),
    );
    expect(punchesEnv.items).toHaveLength(1);
    expect(punchesEnv.pageInfo.hasNextPage).toBe(true);
    expect(punchesEnv.pageInfo.nextCursor).toBeTruthy();
    expect(punchesEnv.pageInfo.limit).toBe(1);
    expect(punchesEnv.facets?.source).toEqual([{ value: 'QR', count: 1 }]);
    expect(punchesEnv.facets?.branchId).toEqual([{ value: 'br-1', count: 1 }]);

    const leavesEnv = await repo.listLeaveRequests({
      tenantId: 't-1',
      leaveType: 'AL',
      q: 'Travel',
      limit: 25,
      includeFacets: true,
    });
    expect(tx.leaveRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: 't-1', leaveType: 'AL' }),
      }),
    );
    expect(leavesEnv.items).toHaveLength(1);
    expect(leavesEnv.pageInfo.hasNextPage).toBe(false);
    expect(leavesEnv.facets?.status).toEqual([{ value: 'PENDING', count: 1 }]);
    expect(leavesEnv.facets?.leaveType).toEqual([{ value: 'AL', count: 1 }]);
  });

  it('supports additive q/sortBy/sortDir/limit on Tier-2 findHolidayCalendar while preserving array shape', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.holidayCalendar.findMany.mockResolvedValue([
      {
        holidayId: 'h-1',
        tenantId: 't-1',
        officialKhDate: '2026-04-14T00:00:00.000Z',
        observedDate: '2026-04-14T00:00:00.000Z',
        holidayNameKh: 'ចូលឆ្នាំថ្មី',
        holidayNameEn: 'Khmer New Year',
        calendarMode: 'FOLLOW',
        clashRules: {},
        year: 2026,
      },
    ]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const rows = await repo.findHolidayCalendar('t-1', 2026, {
      q: 'Khmer',
      sortBy: 'holidayNameEn',
      limit: 10,
    });
    expect(Array.isArray(rows)).toBe(true);
    expect(rows).toHaveLength(1);
    expect(tx.holidayCalendar.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 10,
        orderBy: [{ holidayNameEn: 'asc' }],
      }),
    );
  });

  it('safely returns null from findActiveKnowledgeRuleSnapshot when model is absent', async () => {
    const { tenantPrisma } = createMockTenantPrisma(vi.fn());
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const snap = await repo.findActiveKnowledgeRuleSnapshot(
      't-1',
      'ATTENDANCE_LEAVE',
      new Date('2026-12-24T00:00:00.000Z'),
    );
    expect(snap).toBeNull();
  });

  it('rejects updating a locked SavedDailySchedule', async () => {
    const queryRaw = vi.fn();
    const { tenantPrisma, tx } = createMockTenantPrisma(queryRaw);
    tx.savedDailySchedule.findUnique.mockResolvedValue({
      dailySchedId: 'sched-1',
      isLocked: true,
    });

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    await expect(
      repo.upsertSavedDailySchedule({
        tenantId: 't-1',
        employeeId: 'emp-1',
        workDate: new Date('2026-12-24T00:00:00.000Z'),
        attendanceMode: 'FIXED_SHIFT',
        resolvedShiftSnap: {},
        isNight2205: false,
      }),
    ).rejects.toThrow('SCHEDULE_LOCKED');
    expect(tx.savedDailySchedule.upsert).not.toHaveBeenCalled();
  });

  it('includes leaveType and employee metadata in listLeaveBalances', async () => {
    const queryRaw = vi.fn();
    const { tenantPrisma, tx } = createMockTenantPrisma(queryRaw);
    tx.leaveBalance.findMany.mockResolvedValue([
      {
        balanceId: 'bal-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-1',
        year: 2026,
        openingDays: '18',
        accruedDays: '0',
        carriedDays: '2',
        usedDays: '3',
        leaveType: {
          code: 'AL',
          nameEn: 'Annual Leave',
          nameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
        },
        employee: {
          employeeCode: 'EMP-001',
          fullNameEn: 'Sokha',
          fullNameKh: 'សុខា',
        },
      },
    ]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const rows = await repo.listLeaveBalances({ tenantId: 't-1', year: 2026 });

    expect(rows[0].leaveTypeCode).toBe('AL');
    expect(rows[0].employeeCode).toBe('EMP-001');
    expect(rows[0].remainingDays).toBe('17.00');
  });

  it('returns geofenceConfigured: false when PostGIS center_point and geofence_polygon are null', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        branch_id: 'br-1',
        radius_meters: 150,
        geofence_configured: false,
        distance_meters: 0,
        within_geofence: false,
      },
    ]);
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const res = await repo.checkBranchGeofencePostgis({
      tenantId: '00000000-0000-0000-0000-000000000001',
      branchId: '00000000-0000-0000-0000-000000000009',
      latitude: 11.5564,
      longitude: 104.9282,
    });

    expect(res?.geofenceConfigured).toBe(false);
    expect(res?.withinGeofence).toBe(false);
  });

  it('rejects negative/zero/NaN leave balance deductions and invalid holiday years', async () => {
    const queryRaw = vi.fn();
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    await expect(
      repo.deductLeaveBalanceAtomic({
        tenantId: '00000000-0000-0000-0000-000000000001',
        employeeId: '00000000-0000-0000-0000-000000000002',
        leaveTypeId: '00000000-0000-0000-0000-000000000003',
        year: 2026,
        daysToDeduct: '-2',
      }),
    ).rejects.toThrow('INVALID_LEAVE_DEDUCTION');
    expect(queryRaw).not.toHaveBeenCalled();

    await expect(repo.findHolidayCalendar('t-1', Number.NaN)).rejects.toThrow(
      'INVALID_HOLIDAY_YEAR',
    );
  });

  it('ignores malformed/non-UUID cursors safely without throwing', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.attendancePunch.findMany.mockResolvedValue([]);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const badCursor = Buffer.from(
      JSON.stringify({ id: "'; DROP TABLE attendance_punches;--" }),
    ).toString('base64url');
    await repo.listPunches({ tenantId: 't-1', cursor: badCursor });
    const callArg = tx.attendancePunch.findMany.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(callArg.where.AND).toBeUndefined();
  });

  it('rolls Saturday holiday past Sunday rest day to Monday when Sat+Sun are rest days', () => {
    const clashSvc = new HolidayCalendarClashService({} as never);
    // 2026-04-11 is Saturday (UTC day 6)
    const res = clashSvc.resolveClash(new Date('2026-04-11T00:00:00.000Z'), {
      weekendRestDayIndexes: [6, 0],
    });
    expect(res.clashCase).toBe('SUNDAY_FULL_REST');
    expect(res.observedDate.toISOString().slice(0, 10)).toBe('2026-04-13');
    expect(res.compensationAction).toBe('ROLL_TO_NEXT_WORKDAY');

    // Default [0]: Sunday 2026-04-12 rolls to Monday 2026-04-13
    const sunRes = clashSvc.resolveClash(new Date('2026-04-12T00:00:00.000Z'));
    expect(sunRes.observedDate.toISOString().slice(0, 10)).toBe('2026-04-13');
  });

  it('enforces Decimal.js precision and finite bounds in StatutoryLeaveGistService', async () => {
    const mockRepo = {
      findOverlappingLeaveGiST: vi.fn().mockResolvedValue([]),
      deductLeaveBalanceAtomic: vi.fn(),
    };
    const svc = new StatutoryLeaveGistService(mockRepo as never);

    expect(svc.computeAnnualLeaveEntitlement(6)).toEqual({
      annualEntitlementDays: 20,
      seniorityBonusDays: 2,
      monthlyAccrualDays: 1.5,
      maternityDays: 90,
      nursingBreakMinutesPerDay: 60,
    });
    expect(() => svc.computeAnnualLeaveEntitlement(Number.NaN)).toThrow();
    expect(() => svc.getSickLeavePayPercentageByDays(-1)).toThrow();
    expect(svc.getSickLeavePayPercentageByDays(30)).toBe(100);
    expect(svc.getSickLeavePayPercentageByDays(31)).toBe(60);
    expect(svc.getSickLeavePayPercentageByDays(91)).toBe(0);

    await expect(
      svc.checkOverlaps({
        tenantId: 't-1',
        employeeId: 'e-1',
        startDate: new Date('2026-12-27T00:00:00.000Z'),
        endDate: new Date('2026-12-25T00:00:00.000Z'),
      }),
    ).rejects.toThrow('endDate must be on or after startDate');

    await expect(
      svc.deductBalanceAtomic({
        tenantId: 't-1',
        employeeId: 'e-1',
        leaveTypeId: 'lt-1',
        year: 2026,
        daysToDeduct: '0',
      }),
    ).rejects.toThrow();
  });

  it('ATT-01: enforces branch/group scope on listDailySchedules and intersects bilingual q without widening scope', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.employee.findMany
      .mockResolvedValueOnce([{ employeeId: 'emp-br-a-1' }, { employeeId: 'emp-br-a-2' }])
      .mockResolvedValueOnce([{ employeeId: 'emp-br-a-2' }, { employeeId: 'emp-br-b-9' }]);
    tx.savedDailySchedule.findMany.mockResolvedValue([]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    await repo.listDailySchedules({
      tenantId: 't-1',
      branchId: 'br-a',
      q: 'Sok',
      limit: 10_001,
    });

    expect(tx.savedDailySchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: 't-1',
          employeeId: { in: ['emp-br-a-2'] },
        }),
        take: 10_001,
      }),
    );

    // When scoped employees are empty, returns [] immediately without querying schedules
    tx.savedDailySchedule.findMany.mockClear();
    tx.employee.findMany.mockResolvedValueOnce([]);
    const emptyRes = await repo.listDailySchedules({
      tenantId: 't-1',
      branchId: 'br-empty',
    });
    expect(emptyRes).toEqual([]);
    expect(tx.savedDailySchedule.findMany).not.toHaveBeenCalled();
  });

  it('ATT-02: enforces branch scoping on listShiftTemplates (strict vs includeTenantDefaults) and explicit tenantId on findShiftTemplateById', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.shiftSchedule.findMany.mockResolvedValue([]);
    tx.shiftSchedule.findFirst.mockResolvedValue({
      shiftId: 'sh-1',
      tenantId: 't-1',
      branchId: 'br-a',
      shiftName: 'Morning',
      startTime: '08:00',
      endTime: '17:00',
      endDayOffset: 0,
      durationMinutes: 480,
      crossesMidnight: false,
      breakMinutes: 60,
      breakPaid: false,
      graceMinutes: 15,
      roundingMinutes: 5,
      priority: 100,
      weeklyPatternJson: {},
    });

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    await repo.listShiftTemplates('t-1', 'br-a');
    expect(tx.shiftSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 't-1', branchId: 'br-a' },
      }),
    );

    await repo.listShiftTemplates('t-1', 'br-a', {
      includeTenantDefaults: true,
      forExport: true,
    });
    expect(tx.shiftSchedule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId: 't-1',
          OR: [{ branchId: 'br-a' }, { branchId: null }],
        },
        take: 10_001,
      }),
    );

    const found = await repo.findShiftTemplateById('t-1', 'sh-1');
    expect(found?.shiftId).toBe('sh-1');
    expect(tx.shiftSchedule.findFirst).toHaveBeenCalledWith({
      where: { tenantId: 't-1', shiftId: 'sh-1' },
    });
  });

  it('W1-DB-04 & GiST 23P01: never writes employeeId into approvalWorkflowInstance.requesterId, maps 23P01 to LEAVE_OVERLAP_CONFLICT, and scopes leaveType lookup with tenantId', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.leaveRequest.create.mockResolvedValueOnce({
      leaveId: 'lv-no-user',
      tenantId: 't-1',
      employeeId: 'emp-unlinked',
      leaveTypeId: 'lt-1',
      leaveType: 'AL',
      startDate: '2026-06-01T00:00:00.000Z',
      endDate: '2026-06-02T00:00:00.000Z',
      totalDays: '2',
      sickMonthTier: null,
      status: 'PENDING',
      reason: null,
      createdAt: '2026-05-01T00:00:00.000Z',
    });
    tx.employee.findFirst.mockResolvedValueOnce({ userId: null });

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    await repo.createLeaveRequest({
      tenantId: 't-1',
      employeeId: 'emp-unlinked',
      leaveTypeId: 'lt-1',
      leaveType: 'AL',
      startDate: new Date('2026-06-01T00:00:00.000Z'),
      endDate: new Date('2026-06-02T00:00:00.000Z'),
      totalDays: '2',
    });
    // W1-DB-04: Must NOT write employeeId as requesterId!
    expect(tx.approvalWorkflowInstance.create).not.toHaveBeenCalled();

    // Concurrent PostgreSQL 23P01 exclusion violation maps cleanly to LEAVE_OVERLAP_CONFLICT
    tx.leaveRequest.create.mockRejectedValueOnce({
      code: '23P01',
      message: 'exclusion constraint violation',
    });
    await expect(
      repo.createLeaveRequest({
        tenantId: 't-1',
        employeeId: 'emp-1',
        actorUserId: 'user-1',
        leaveType: 'AL',
        startDate: new Date('2026-06-01T00:00:00.000Z'),
        endDate: new Date('2026-06-02T00:00:00.000Z'),
        totalDays: '2',
      }),
    ).rejects.toThrow('LEAVE_OVERLAP_CONFLICT:GIST_EXCLUSION_23P01');
  });

  it('enforces case-insensitive UUID Four-Eyes SoD and commits WORM audit log on SoD violation for approve/reject/approved-cancel', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    const userUuidLower = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const userUuidUpper = userUuidLower.toUpperCase();

    tx.leaveRequest.findFirst.mockResolvedValue({
      leaveId: 'lv-sod',
      tenantId: 't-1',
      employeeId: 'emp-1',
      status: 'PENDING',
      startDate: '2026-06-01T00:00:00.000Z',
      endDate: '2026-06-02T00:00:00.000Z',
      totalDays: '2',
    });
    tx.employee.findFirst.mockResolvedValue({ userId: userUuidLower });
    tx.approvalWorkflowInstance.findFirst.mockResolvedValue({
      workflowId: 'wf-sod',
      requesterId: userUuidLower,
      currentStage: 1,
    });

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    await expect(
      repo.approveLeaveRequestAtomic({
        tenantId: 't-1',
        leaveId: 'lv-sod',
        approverUserId: userUuidUpper,
      }),
    ).rejects.toThrow('FOUR_EYES_VIOLATION');

    expect(tx.leaveRequest.updateMany).not.toHaveBeenCalled();
    expect(tx.wormAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 't-1',
          actorUserId: userUuidUpper,
          action: 'LEAVE_FOUR_EYES_SOD_VIOLATION',
          entityType: 'LeaveRequest',
          entityId: 'lv-sod',
        }),
      }),
    );

    await expect(
      repo.rejectLeaveRequestAtomic({
        tenantId: 't-1',
        leaveId: 'lv-sod',
        approverUserId: userUuidUpper,
      }),
    ).rejects.toThrow('FOUR_EYES_VIOLATION');
    expect(tx.wormAuditLog.create).toHaveBeenCalledTimes(2);

    // Rejects FSM transition from already-CANCELLED leave
    tx.leaveRequest.findFirst.mockResolvedValueOnce({
      leaveId: 'lv-cancelled',
      tenantId: 't-1',
      employeeId: 'emp-1',
      status: 'CANCELLED',
      startDate: '2026-06-01T00:00:00.000Z',
      endDate: '2026-06-02T00:00:00.000Z',
      totalDays: '2',
    });
    await expect(
      repo.approveLeaveRequestAtomic({
        tenantId: 't-1',
        leaveId: 'lv-cancelled',
        approverUserId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      }),
    ).rejects.toThrow('LEAVE_INVALID_STATUS:CANCELLED');
  });

  it('importHolidaysAtomic upserts idempotently by (tenantId, officialKhDate) and writes WORM audit log', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.holidayCalendar.findFirst
      .mockResolvedValueOnce({ holidayId: 'hol-existing-1' })
      .mockResolvedValueOnce(null);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const res = await repo.importHolidaysAtomic({
      tenantId: 't-1',
      actorUserId: 'admin-1',
      items: [
        {
          tenantId: 't-1',
          officialKhDate: new Date('2026-04-14T00:00:00.000Z'),
          observedDate: new Date('2026-04-14T00:00:00.000Z'),
          holidayNameKh: 'ចូលឆ្នាំ',
          holidayNameEn: 'Khmer New Year Day 1',
          calendarMode: 'FOLLOW',
          clashRules: { clashCase: 'WEEKDAY_NORMAL' },
          year: 2026,
        },
        {
          tenantId: 't-1',
          officialKhDate: new Date('2026-04-15T00:00:00.000Z'),
          observedDate: new Date('2026-04-15T00:00:00.000Z'),
          holidayNameKh: 'ចូលឆ្នាំថ្ងៃ២',
          holidayNameEn: 'Khmer New Year Day 2',
          calendarMode: 'FOLLOW',
          clashRules: { clashCase: 'WEEKDAY_NORMAL' },
          year: 2026,
        },
      ],
    });

    expect(res).toEqual({
      createdCount: 1,
      updatedCount: 1,
      auditId: 'worm-1',
    });
    expect(tx.holidayCalendar.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: 't-1', holidayId: 'hol-existing-1' },
      }),
    );
    expect(tx.holidayCalendar.create).toHaveBeenCalledTimes(1);
    expect(tx.wormAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 't-1',
          actorUserId: 'admin-1',
          action: 'HOLIDAY_CALENDAR_CSV_IMPORTED',
        }),
      }),
    );
  });

  it('approveLeaveRequestInUow emits forward-only LATE_LEAVE_POST_CUTOFF PayrollAdjustment without mutating locked DailyAttendanceSummary', async () => {
    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([]) // GiST overlap check
      .mockResolvedValueOnce([{ remaining_days: '12.00' }]); // balance deduction
    const { tenantPrisma, tx } = createMockTenantPrisma(queryRaw);

    tx.leaveRequest.findFirst
      .mockResolvedValueOnce({
        leaveId: 'lv-cutoff-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        startDate: '2026-04-20T00:00:00.000Z',
        endDate: '2026-04-21T00:00:00.000Z',
        totalDays: '2',
        status: 'PENDING',
        createdAt: '2026-04-19T00:00:00.000Z',
      })
      .mockResolvedValueOnce({
        leaveId: 'lv-cutoff-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        startDate: '2026-04-20T00:00:00.000Z',
        endDate: '2026-04-21T00:00:00.000Z',
        totalDays: '2',
        status: 'APPROVED',
        createdAt: '2026-04-19T00:00:00.000Z',
      });
    tx.employee.findFirst.mockResolvedValueOnce({
      userId: '11111111-1111-4111-8111-111111111111',
    });
    tx.leaveType.findFirst.mockResolvedValueOnce({ isPaid: true });
    tx.dailyAttendanceSummary.findMany.mockResolvedValueOnce([
      {
        summaryId: 'sum-locked-1',
        workDate: new Date('2026-04-20T00:00:00.000Z'),
        lockedByCycleId: 'cycle-locked-apr',
      },
    ]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const uow = createUnitOfWork('t-1', tx);
    const res = await repo.approveLeaveRequestInUow(uow, {
      tenantId: 't-1',
      leaveId: 'lv-cutoff-1',
      approverUserId: '22222222-2222-4222-8222-222222222222',
      workflowId: 'wf-1',
    });

    expect(res.postCutoffAdjustmentCreated).toBe(true);
    expect(res.adjustmentIds).toEqual(['adj-1']);
    expect(res.lockedCycleIds).toEqual(['cycle-locked-apr']);
    expect(tx.dailyAttendanceSummary.upsert).not.toHaveBeenCalled();
    expect(tx.payrollAdjustment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: 't-1',
          employeeId: 'emp-1',
          originCycleId: 'cycle-locked-apr',
          targetCycleId: 'cycle-next-open',
          sourceType: 'LATE_LEAVE_POST_CUTOFF',
          componentCode: 'LATE_LEAVE_POST_CUTOFF',
          status: 'PENDING',
          approvalWorkflowId: 'wf-1',
        }),
      }),
    );
  });

  it('resolveAttendanceExceptionInUow NEVER calls dailyAttendanceSummary.upsert when lockedByCycleId !== null and inserts LATE_ATTENDANCE_POST_CUTOFF adjustment', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.attendanceException.findFirst.mockResolvedValueOnce({
      exceptionId: 'exc-locked-1',
      tenantId: 't-1',
      employeeId: 'emp-1',
      workDate: new Date('2026-04-18T00:00:00.000Z'),
      exceptionType: 'OUTSIDE_GEOFENCE',
      status: 'OPEN',
      detailsJson: { punchId: 'p-1', nextFsmState: 'CHECKED_IN' },
      createdAt: new Date('2026-04-18T01:00:00.000Z'),
    });
    tx.employee.findFirst.mockResolvedValueOnce({
      userId: '11111111-1111-4111-8111-111111111111',
      employeeCode: 'JL-01',
      fullNameEn: 'Sok Dara',
      fullNameKh: 'សុខ តារា',
    });
    tx.attendancePunch.findMany.mockResolvedValueOnce([
      {
        punchId: 'p-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        branchId: 'br-1',
        punchedAt: new Date('2026-04-18T01:00:00.000Z'),
        source: 'PWA',
        fsmState: 'CHECKED_IN',
        geofenceValid: false,
        debounced: false,
        overtimeMinutes: 0,
        nightMinutes2205: 0,
        riskScore: 55,
        clientRequestId: null,
        idempotencyKey: 'k-1',
      },
    ]);
    tx.attendanceException.findMany.mockResolvedValueOnce([
      {
        exceptionId: 'exc-locked-1',
        status: 'OPEN',
        exceptionType: 'OUTSIDE_GEOFENCE',
        detailsJson: { punchId: 'p-1' },
      },
    ]);
    tx.dailyAttendanceSummary.findMany.mockResolvedValueOnce([
      {
        summaryId: 'sum-locked-2',
        workDate: new Date('2026-04-18T00:00:00.000Z'),
        lockedByCycleId: 'cycle-locked-apr',
      },
    ]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const uow = createUnitOfWork('t-1', tx);
    const res = await repo.resolveAttendanceExceptionInUow(uow, {
      tenantId: 't-1',
      exceptionId: 'exc-locked-1',
      actorUserId: '22222222-2222-4222-8222-222222222222',
      action: 'APPROVE',
      resolutionNote: 'Verified field visit',
      workflowId: 'wf-exc-1',
    });

    expect(res.postCutoffAdjustmentCreated).toBe(true);
    expect(res.adjustmentId).toBe('adj-1');
    expect(res.lockedByCycleId).toBe('cycle-locked-apr');
    expect(res.summary).toBeNull();
    expect(tx.dailyAttendanceSummary.upsert).not.toHaveBeenCalled();
    expect(tx.attendancePunch.update).toHaveBeenCalled();
    expect(tx.payrollAdjustment.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          originCycleId: 'cycle-locked-apr',
          targetCycleId: 'cycle-next-open',
          sourceType: 'LATE_ATTENDANCE_POST_CUTOFF',
          componentCode: 'LATE_ATTENDANCE_POST_CUTOFF',
          approvalWorkflowId: 'wf-exc-1',
        }),
      }),
    );
  });

  it('createLeaveRequest passes subjectUserId, branchId, departmentId to startWorkflow callback for proxy submissions', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    tx.leaveRequest.create.mockResolvedValueOnce({
      leaveId: 'lv-proxy-1',
      tenantId: 't-1',
      employeeId: 'emp-sub',
      leaveTypeId: 'lt-al',
      leaveType: 'AL',
      startDate: new Date('2026-06-08T00:00:00.000Z'),
      endDate: new Date('2026-06-10T00:00:00.000Z'),
      totalDays: '3',
      sickMonthTier: null,
      status: 'PENDING',
      reason: 'Proxy',
      version: 1,
      createdAt: new Date(),
    });
    tx.employee.findFirst.mockResolvedValueOnce({
      userId: 'user-subordinate',
      branchId: 'br-1',
      departmentId: 'dept-1',
    });

    const startWorkflow = vi.fn().mockResolvedValue(undefined);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    await repo.createLeaveRequest({
      tenantId: 't-1',
      employeeId: 'emp-sub',
      actorUserId: 'user-supervisor',
      leaveTypeId: 'lt-al',
      leaveType: 'AL',
      startDate: new Date('2026-06-08T00:00:00.000Z'),
      endDate: new Date('2026-06-10T00:00:00.000Z'),
      totalDays: '3',
      reason: 'Proxy',
      startWorkflow,
    });

    expect(startWorkflow).toHaveBeenCalledTimes(1);
    expect(startWorkflow.mock.calls[0][1]).toEqual({
      leaveId: 'lv-proxy-1',
      targetVersion: 1,
      requesterUserId: 'user-supervisor',
      subjectUserId: 'user-subordinate',
      branchId: 'br-1',
      departmentId: 'dept-1',
    });
    expect(tx.approvalWorkflowInstance.create).not.toHaveBeenCalled();
  });

  it('DEF-M08-001: loadLeaveReviewSnapshotInUow never selects UserAccount.fullName for proxy submissions', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    const userAccountFindFirst = vi.fn().mockResolvedValue({
      email: 'proxy.owner@jl.test',
    });
    (tx as Record<string, unknown>).userAccount = {
      findFirst: userAccountFindFirst,
    };
    (tx.approvalWorkflowInstance as Record<string, unknown>).findFirst = vi
      .fn()
      .mockResolvedValueOnce({
        workflowId: 'wf-proxy-1',
        requesterId: '22222222-2222-4222-8222-222222222222',
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
      });
    tx.leaveRequest.findFirst.mockResolvedValueOnce({
      leaveId: 'lv-proxy-snap-1',
      tenantId: 't-1',
      employeeId: 'emp-sub',
      leaveTypeId: 'lt-al',
      leaveType: 'AL',
      startDate: new Date('2026-06-08T00:00:00.000Z'),
      endDate: new Date('2026-06-09T00:00:00.000Z'),
      totalDays: '2',
      sickMonthTier: null,
      status: 'PENDING',
      reason: 'Proxy snapshot test',
      version: 1,
    });
    tx.employee.findFirst
      .mockResolvedValueOnce({
        employeeId: 'emp-sub',
        userId: '11111111-1111-4111-8111-111111111111',
        employeeCode: 'JL-010',
        fullNameEn: 'Subordinate Worker',
        fullNameKh: 'កម្មករ',
        branchId: 'br-1',
        departmentId: 'dept-1',
      })
      .mockResolvedValueOnce(null); // requester has no Employee row -> falls back to UserAccount
    tx.leaveType.findFirst.mockResolvedValueOnce({
      leaveTypeId: 'lt-al',
      code: 'AL',
      nameEn: 'Annual Leave',
      nameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
      isPaid: true,
    });
    tx.leaveBalance.findMany.mockResolvedValueOnce([]);
    tx.leaveRequest.findMany.mockResolvedValueOnce([]);
    tx.dailyAttendanceSummary.findMany.mockResolvedValueOnce([]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const uow = createUnitOfWork('t-1', tx);
    const snap = await repo.loadLeaveReviewSnapshotInUow(
      uow,
      't-1',
      'lv-proxy-snap-1',
    );

    expect(userAccountFindFirst).toHaveBeenCalledWith({
      where: { userId: '22222222-2222-4222-8222-222222222222' },
      select: { email: true },
    });
    const selectArg = userAccountFindFirst.mock.calls[0][0].select;
    expect(selectArg).not.toHaveProperty('fullName');
    expect(snap?.requesterName).toBe('proxy.owner@jl.test');
  });

  it('DEF-M05-002: listLeaveRequests hydrates approvalSteps[] from ApprovalWorkflowInstance and ApprovalActionLog', async () => {
    const { tenantPrisma, tx } = createMockTenantPrisma(vi.fn());
    const decidedAt = new Date('2026-06-02T03:15:00.000Z');
    tx.leaveRequest.findMany.mockResolvedValueOnce([
      {
        leaveId: 'lv-dag-1',
        tenantId: 't-1',
        employeeId: 'emp-1',
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        startDate: new Date('2026-06-08T00:00:00.000Z'),
        endDate: new Date('2026-06-09T00:00:00.000Z'),
        totalDays: '2',
        sickMonthTier: null,
        status: 'PENDING',
        reason: 'DAG test',
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
      },
    ]);
    (tx.approvalWorkflowInstance as Record<string, unknown>).findMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          workflowId: 'wf-dag-1',
          targetEntityId: 'lv-dag-1',
          decision: 'PENDING',
          currentStage: 2,
          stepsSnapshot: {
            stages: [
              {
                stageOrder: 1,
                labelEn: 'Direct Manager',
                approverRef: 'DIRECT_MANAGER',
                resolvedApproverUserIds: ['u-mgr'],
              },
              {
                stageOrder: 2,
                labelEn: 'HR Admin',
                approverRef: 'HR_ADMIN',
                resolvedApproverUserIds: ['u-hr'],
              },
            ],
          },
        },
      ]);
    (tx.approvalActionLog as Record<string, unknown>).findMany = vi
      .fn()
      .mockResolvedValueOnce([
        {
          workflowId: 'wf-dag-1',
          stageOrder: 1,
          actorUserId: 'u-mgr',
          decision: 'APPROVED',
          decidedAt,
          comment: 'Looks good',
        },
      ]);
    (tx.employee as Record<string, unknown>).findMany = vi
      .fn()
      .mockResolvedValueOnce([
        { userId: 'u-mgr', fullNameEn: 'Sokha Manager' },
        { userId: 'u-hr', fullNameEn: 'Dara HR' },
      ]);

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    const result = await repo.listLeaveRequests({
      tenantId: 't-1',
      limit: 10,
    });

    const item = result.items[0] as unknown as {
      approvalSteps?: Array<Record<string, unknown>>;
    };
    expect(item.approvalSteps).toHaveLength(2);
    expect(item.approvalSteps?.[0]).toMatchObject({
      stepOrder: 1,
      role: 'Direct Manager',
      status: 'APPROVED',
      actorName: 'Sokha Manager',
      decidedAt: decidedAt.toISOString(),
      comment: 'Looks good',
    });
    expect(item.approvalSteps?.[1]).toMatchObject({
      stepOrder: 2,
      role: 'HR Admin',
      status: 'PENDING',
      actorName: 'Dara HR',
      decidedAt: null,
    });
  });
});
