import { describe, expect, it, vi } from 'vitest';
import { createUnitOfWork } from '../../../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  type ApprovalWorkflowRef,
} from '../../../../core/approvals';
import { RulePipelineRunner } from '../../../../core/rule-engine/rule-pipeline.runner';
import type { ApprovalEngineService } from '../../../approvals/services/approval-engine.service';
import type {
  IAttendanceRepository,
  LeaveReviewSnapshotRecord,
} from '../../data-access/interfaces/attendance.repository.interface';
import { AttendanceModeRegistry } from '../attendance-mode.registry';
import { AttendanceLeaveService } from '../attendance-leave.service';
import { AntiSpoofingGeofenceService } from './anti-spoofing-geofence.service';
import { AttendanceLeaveApprovalAdaptersService } from './attendance-leave-approval-adapters.service';
import { CrossMidnightSplitOtService } from './cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from './holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from './multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from './policy-inheritance-schedule.service';
import { StatutoryLeaveGistService } from './statutory-leave-gist.service';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const LEAVE_ID = '00000000-0000-4000-8000-000000000011';
const EXC_ID = '00000000-0000-4000-8000-000000000022';
const EMP_ID = '00000000-0000-4000-8000-000000000033';
const EMP_USER_ID = '00000000-0000-4000-8000-000000000044';
const SUPERVISOR_USER_ID = '00000000-0000-4000-8000-000000000055';
const APPROVER_USER_ID = '00000000-0000-4000-8000-000000000066';
const CYCLE_ID = '00000000-0000-4000-8000-000000000077';
const BRANCH_ID = '00000000-0000-4000-8000-000000000088';
const DEPT_ID = '00000000-0000-4000-8000-000000000099';

function createMockAttendanceRepo(): IAttendanceRepository {
  return {
    resolvePolicyHierarchy: vi.fn().mockResolvedValue([]),
    upsertSavedDailySchedule: vi.fn(),
    listDailySchedules: vi.fn().mockResolvedValue([]),
    listShiftTemplates: vi.fn().mockResolvedValue([]),
    findShiftTemplateById: vi.fn().mockResolvedValue(null),
    createShiftTemplate: vi.fn(),
    appendPunchWithIdempotency: vi.fn(),
    listPunches: vi.fn(),
    findLatestPunch: vi.fn(),
    findPunchesForDay: vi.fn(),
    resolveUserEmployeeScope: vi.fn(),
    checkBranchGeofencePostgis: vi.fn(),
    upsertDailyAttendanceSummary: vi.fn(),
    createAttendanceException: vi.fn(),
    listSummaries: vi.fn(),
    listExceptions: vi.fn(),
    findOverlappingLeaveGiST: vi.fn().mockResolvedValue([]),
    deductLeaveBalanceAtomic: vi.fn(),
    listLeaveTypes: vi.fn().mockResolvedValue([
      {
        leaveTypeId: 'lt-al',
        tenantId: TENANT_ID,
        code: 'AL',
        nameEn: 'Annual Leave',
        nameKh: 'ច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំ',
        isPaid: true,
        annualQuotaDays: '18',
        requiresDoc: false,
        isStatutory: true,
      },
    ]),
    listLeaveBalances: vi.fn().mockResolvedValue([
      {
        balanceId: 'bal-1',
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        employeeCode: 'JL-001',
        employeeNameEn: 'Sok Dara',
        employeeNameKh: 'សុខ តារា',
        leaveTypeId: 'lt-al',
        leaveTypeCode: 'AL',
        leaveTypeNameEn: 'Annual Leave',
        leaveTypeNameKh: 'ច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំ',
        year: 2026,
        openingDays: '18',
        accruedDays: '0',
        usedDays: '3',
        carriedDays: '0',
        remainingDays: '15.00',
      },
    ]),
    listLeaveRequests: vi.fn(),
    createLeaveRequest: vi.fn(),
    getYtdSickLeaveDays: vi.fn().mockResolvedValue(0),
    approveLeaveRequestAtomic: vi.fn(),
    rejectLeaveRequestAtomic: vi.fn(),
    findHolidayCalendar: vi.fn().mockResolvedValue([]),
    findHolidayById: vi.fn().mockResolvedValue(null),
    createHolidayCalendar: vi.fn(),
    loadLeaveReviewSnapshotInUow: vi.fn(),
    approveLeaveRequestInUow: vi.fn(),
    transitionLeaveRequestStatusInUow: vi.fn(),
    loadAttendanceExceptionReviewSnapshotInUow: vi.fn(),
    resolveAttendanceExceptionInUow: vi.fn(),
    writeAuditLogInUow: vi.fn().mockResolvedValue('worm-1'),
  };
}

describe('AttendanceLeaveApprovalAdaptersService & Proxy Submit', () => {
  it('registers Pattern A adapters and Pattern B executors on ApprovalRegistryService in OnModuleInit', () => {
    const repo = createMockAttendanceRepo();
    const holidayClash = new HolidayCalendarClashService(repo);
    const registry = new ApprovalRegistryService();
    const adapters = new AttendanceLeaveApprovalAdaptersService(
      repo,
      holidayClash,
      registry,
    );

    adapters.onModuleInit();

    expect(registry.listRegisteredEntityTypes()).toEqual([
      'AttendanceException',
      'LeaveRequest',
    ]);
    expect(registry.listRegisteredAdapterActionIds()).toEqual([
      'attendance.exceptions.resolve',
      'leave.requests.create',
    ]);
    expect(registry.listRegisteredExecutorActionIds()).toEqual([
      'holidays.calendar.write',
      'schedules.templates.write',
    ]);
  });

  it('builds rich LeaveRequest review context (balance before->after, team overlap, reason, proxy & post-cutoff warnings)', async () => {
    const repo = createMockAttendanceRepo();
    const holidayClash = new HolidayCalendarClashService(repo);
    const registry = new ApprovalRegistryService();
    const adapters = new AttendanceLeaveApprovalAdaptersService(
      repo,
      holidayClash,
      registry,
    );
    adapters.onModuleInit();

    const snap: LeaveReviewSnapshotRecord = {
      leaveId: LEAVE_ID,
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      employeeCode: 'JL-015',
      employeeNameEn: 'Chan Sophal',
      employeeNameKh: 'ចាន់ សុផល',
      branchId: BRANCH_ID,
      branchName: 'Phnom Penh HQ',
      departmentId: DEPT_ID,
      departmentName: 'Production',
      requesterUserId: SUPERVISOR_USER_ID,
      requesterName: 'Supervisor Vanna',
      subjectUserId: EMP_USER_ID,
      leaveTypeId: 'lt-al',
      leaveTypeCode: 'AL',
      leaveTypeNameEn: 'Annual Leave',
      leaveTypeNameKh: 'ច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំ',
      isPaid: true,
      startDate: new Date('2026-04-20T00:00:00.000Z'),
      endDate: new Date('2026-04-22T00:00:00.000Z'),
      totalDays: '3',
      sickMonthTier: null,
      status: 'PENDING',
      reason: 'Family ceremony in Kampong Cham',
      version: 1,
      balanceRemainingBefore: '12.00',
      balanceRemainingAfter: '9.00',
      overlappingDeptLeaveCount: 2,
      overlappingBranchLeaveCount: 3,
      lockedCycleIds: [CYCLE_ID],
      lockedWorkDates: ['2026-04-20'],
    };
    vi.mocked(repo.loadLeaveReviewSnapshotInUow!).mockResolvedValue(snap);

    const adapter = registry.getEntityAdapterByEntityType('LeaveRequest')!;
    const uow = createUnitOfWork(TENANT_ID, {});
    const ctx = await adapter.loadReviewContext(uow, TENANT_ID, LEAVE_ID, {
      hasIdentityBankingPii: false,
      hasCompensationPayrollPii: false,
    });

    expect(ctx.deepLinkPath).toBe('/leave');
    expect(ctx.requesterName).toBe('Supervisor Vanna');
    expect(ctx.subjectName).toBe('Chan Sophal');
    expect(ctx.subjectEmployeeCode).toBe('JL-015');
    expect(ctx.metrics?.find((m) => m.labelEn.includes('Balance'))?.value).toBe(
      '12.00d → 9.00d',
    );
    expect(ctx.metrics?.find((m) => m.labelEn.includes('Overlap'))?.value).toBe(
      'Dept: 2 · Branch: 3',
    );
    expect(ctx.metrics?.find((m) => m.labelEn === 'Reason')?.value).toBe(
      'Family ceremony in Kampong Cham',
    );
    expect(ctx.warnings?.some((w) => w.includes('2 teammate(s)'))).toBe(true);
    expect(ctx.warnings?.some((w) => w.includes('Proxy submission'))).toBe(true);
    expect(ctx.warnings?.some((w) => w.includes('LATE_LEAVE_POST_CUTOFF'))).toBe(
      true,
    );
  });

  it('executes LeaveRequest onFinalApproved (including post-cutoff forward adjustment flag), onRevisionRequested, onRejected', async () => {
    const repo = createMockAttendanceRepo();
    const holidayClash = new HolidayCalendarClashService(repo);
    const registry = new ApprovalRegistryService();
    const adapters = new AttendanceLeaveApprovalAdaptersService(
      repo,
      holidayClash,
      registry,
    );
    adapters.onModuleInit();

    vi.mocked(repo.approveLeaveRequestInUow!).mockResolvedValue({
      leave: {
        leaveId: LEAVE_ID,
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        leaveTypeId: 'lt-al',
        leaveType: 'AL',
        startDate: new Date('2026-04-20T00:00:00.000Z'),
        endDate: new Date('2026-04-22T00:00:00.000Z'),
        totalDays: '3',
        sickMonthTier: null,
        status: 'APPROVED',
        reason: 'Family ceremony',
        createdAt: new Date(),
      },
      deductedRemainingDays: '9.00',
      auditAction: 'LEAVE_REQUEST_APPROVED',
      postCutoffAdjustmentCreated: true,
      adjustmentIds: ['adj-leave-1'],
      lockedCycleIds: [CYCLE_ID],
    });
    vi.mocked(repo.transitionLeaveRequestStatusInUow!).mockResolvedValue({
      leave: { leaveId: LEAVE_ID, status: 'REJECTED' } as never,
      refundedRemainingDays: null,
    });

    const adapter = registry.getEntityAdapterByActionId('leave.requests.create')!;
    const uow = createUnitOfWork(TENANT_ID, {});
    const wf: ApprovalWorkflowRef = {
      workflowId: 'wf-leave-1',
      tenantId: TENANT_ID,
      actionKey: 'leave.requests.create',
      targetEntityType: 'LeaveRequest',
      targetEntityId: LEAVE_ID,
      targetVersion: 1,
      requesterId: SUPERVISOR_USER_ID,
      subjectUserId: EMP_USER_ID,
      currentStage: 1,
      totalStages: 1,
      decision: 'APPROVED',
    };

    const approvedOut = await adapter.onFinalApproved(uow, wf, {
      actorUserId: APPROVER_USER_ID,
      channel: 'WEB',
      comment: 'Approved post-cutoff',
      decidedAt: new Date(),
    });
    expect(approvedOut).toMatchObject({
      leaveId: LEAVE_ID,
      status: 'APPROVED',
      deductedRemainingDays: '9.00',
      postCutoffAdjustmentCreated: true,
      adjustmentIds: ['adj-leave-1'],
    });

    await adapter.onRevisionRequested!(uow, wf, {
      actorUserId: APPROVER_USER_ID,
      channel: 'WEB',
      comment: 'Attach medical certificate',
      revisionTargetStage: 1,
      decidedAt: new Date(),
    });
    expect(repo.transitionLeaveRequestStatusInUow).toHaveBeenCalledWith(
      uow,
      expect.objectContaining({
        nextStatus: 'PENDING',
        auditAction: 'LEAVE_REQUEST_REVISION_REQUESTED',
      }),
    );

    await adapter.onRejected!(uow, wf, {
      actorUserId: APPROVER_USER_ID,
      channel: 'WEB',
      comment: 'Team blackout',
      decidedAt: new Date(),
    });
    expect(repo.transitionLeaveRequestStatusInUow).toHaveBeenCalledWith(
      uow,
      expect.objectContaining({
        nextStatus: 'REJECTED',
        auditAction: 'LEAVE_REQUEST_REJECTED',
      }),
    );
  });

  it('builds rich AttendanceException review context & handles post-cutoff approval without mutating locked summary', async () => {
    const repo = createMockAttendanceRepo();
    const holidayClash = new HolidayCalendarClashService(repo);
    const registry = new ApprovalRegistryService();
    const adapters = new AttendanceLeaveApprovalAdaptersService(
      repo,
      holidayClash,
      registry,
    );
    adapters.onModuleInit();

    vi.mocked(repo.loadAttendanceExceptionReviewSnapshotInUow!).mockResolvedValue({
      exceptionId: EXC_ID,
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      employeeCode: 'JL-020',
      employeeNameEn: 'Keo Pich',
      employeeNameKh: 'កែវ ពេជ្រ',
      branchId: BRANCH_ID,
      branchName: 'Phnom Penh HQ',
      departmentId: DEPT_ID,
      departmentName: 'Delivery',
      workDate: new Date('2026-04-18T00:00:00.000Z'),
      exceptionType: 'OUTSIDE_GEOFENCE',
      status: 'OPEN',
      detailsJson: {
        punchId: 'punch-1',
        distanceMeters: 420.4,
        signals: ['OUTSIDE_GEOFENCE'],
      },
      scheduledShift: {
        shiftName: 'Morning Shift',
        startTime: '08:00',
        endTime: '17:00',
        attendanceMode: 'FIXED_SHIFT',
      },
      actualPunch: {
        punchId: 'punch-1',
        punchedAt: new Date('2026-04-18T01:05:00.000Z'),
        source: 'PWA',
        geofenceValid: false,
        riskScore: 65,
      },
      lockedByCycleId: CYCLE_ID,
    });
    vi.mocked(repo.resolveAttendanceExceptionInUow!).mockResolvedValue({
      exception: { exceptionId: EXC_ID, status: 'APPROVED' } as never,
      summary: null,
      auditAction: 'ATTENDANCE_EXCEPTION_APPROVED',
      postCutoffAdjustmentCreated: true,
      adjustmentId: 'adj-att-1',
      lockedByCycleId: CYCLE_ID,
    });

    const adapter = registry.getEntityAdapterByEntityType('AttendanceException')!;
    const uow = createUnitOfWork(TENANT_ID, {});
    const ctx = await adapter.loadReviewContext(uow, TENANT_ID, EXC_ID, {
      hasIdentityBankingPii: false,
      hasCompensationPayrollPii: false,
    });

    expect(ctx.deepLinkPath).toBe('/attendance?tab=split-ot');
    expect(
      ctx.metrics?.find((m) => m.labelEn === 'Scheduled Shift')?.value,
    ).toContain('Morning Shift (08:00–17:00');
    expect(
      ctx.metrics?.find((m) => m.labelEn.includes('Geofence'))?.value,
    ).toContain('Distance: 420m');
    expect(
      ctx.warnings?.some((w) => w.includes('LATE_ATTENDANCE_POST_CUTOFF')),
    ).toBe(true);

    const res = await adapter.onFinalApproved(
      uow,
      {
        workflowId: 'wf-exc-1',
        tenantId: TENANT_ID,
        actionKey: 'attendance.exceptions.resolve',
        targetEntityType: 'AttendanceException',
        targetEntityId: EXC_ID,
        targetVersion: 1,
        requesterId: EMP_USER_ID,
        currentStage: 1,
        totalStages: 1,
        decision: 'APPROVED',
      },
      {
        actorUserId: APPROVER_USER_ID,
        channel: 'WEB',
        comment: 'Confirmed field delivery',
        decidedAt: new Date(),
      },
    );
    expect(res).toMatchObject({
      exceptionId: EXC_ID,
      status: 'APPROVED',
      postCutoffAdjustmentCreated: true,
      adjustmentId: 'adj-att-1',
      presentDayFraction: null,
    });
  });

  it('propagates proxy requesterUserId & subjectUserId to ApprovalEngineService.startNativeWorkflow when Supervisor submits leave on behalf of employee', async () => {
    const repo = createMockAttendanceRepo();
    const startNativeWorkflow = vi.fn().mockResolvedValue({
      workflowId: 'wf-proxy-1',
      decision: 'PENDING',
      currentStage: 1,
      totalStages: 2,
    });
    const mockApprovalEngine = {
      startNativeWorkflow,
    } as unknown as ApprovalEngineService;

    const uow = createUnitOfWork(TENANT_ID, {});
    vi.mocked(repo.createLeaveRequest).mockImplementation(async (input) => {
      if (input.startWorkflow) {
        await input.startWorkflow(uow, {
          leaveId: LEAVE_ID,
          targetVersion: 1,
          requesterUserId: input.actorUserId!,
          subjectUserId: EMP_USER_ID,
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
        });
      }
      return {
        leaveId: LEAVE_ID,
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        leaveTypeId: input.leaveTypeId ?? 'lt-al',
        leaveType: input.leaveType,
        startDate: input.startDate,
        endDate: input.endDate,
        totalDays: input.totalDays,
        sickMonthTier: null,
        status: 'PENDING',
        reason: input.reason ?? null,
        createdAt: new Date(),
      };
    });

    const modeRegistry = new AttendanceModeRegistry();
    const service = new AttendanceLeaveService(
      repo,
      modeRegistry,
      new PolicyInheritanceScheduleService(repo),
      new MultiPunchFsmIngestService(repo, modeRegistry),
      new AntiSpoofingGeofenceService(),
      new CrossMidnightSplitOtService(),
      new HolidayCalendarClashService(repo),
      new StatutoryLeaveGistService(repo),
      new RulePipelineRunner(),
      mockApprovalEngine,
    );

    await service.createLeaveRequest({
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      actorUserId: SUPERVISOR_USER_ID,
      leaveType: 'AL',
      startDate: new Date('2026-06-08T00:00:00.000Z'),
      endDate: new Date('2026-06-10T00:00:00.000Z'),
      totalDays: '3',
      reason: 'Proxy submitted by supervisor while employee offline',
    });

    expect(startNativeWorkflow).toHaveBeenCalledTimes(1);
    expect(startNativeWorkflow).toHaveBeenCalledWith(
      uow,
      expect.objectContaining({
        tenantId: TENANT_ID,
        actionKey: 'leave.requests.create',
        targetEntityType: 'LeaveRequest',
        targetEntityId: LEAVE_ID,
        requesterUserId: SUPERVISOR_USER_ID,
        subjectUserId: EMP_USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        conditionContext: expect.objectContaining({
          leaveType: 'AL',
          totalDays: 3,
          isProxySubmission: true,
        }),
      }),
    );
  });
});
