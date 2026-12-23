import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  AppendPunchInput,
  AppendPunchResult,
  ApproveLeaveRequestInput,
  ApproveLeaveRequestResult,
  AttendanceExceptionRecord,
  AttendancePunchRecord,
  BranchGeofencePostgisQuery,
  BranchGeofencePostgisResult,
  CreateLeaveRequestInput,
  CreateShiftScheduleTemplateInput,
  DailyAttendanceSummaryRecord,
  DailyScheduleListQuery,
  DeductLeaveBalanceInput,
  ExceptionListQuery,
  HolidayCalendarRecord,
  IAttendanceRepository,
  LeaveBalanceDeductionResult,
  LeaveBalanceListQuery,
  LeaveBalanceRecord,
  LeaveOverlapQuery,
  LeaveRequestListQuery,
  LeaveRequestRecord,
  LeaveTypeRecord,
  OverlappingLeaveRecord,
  PolicyHierarchyQuery,
  PolicyOverrideRecord,
  PunchListQuery,
  RejectLeaveRequestInput,
  SavedDailyScheduleInput,
  SavedDailyScheduleRecord,
  ShiftScheduleTemplateRecord,
  SummaryListQuery,
} from '../interfaces/attendance.repository.interface';

interface TxLike {
  policyOverride: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  shiftSchedule: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  savedDailySchedule: {
    upsert(args: unknown): Promise<Record<string, unknown>>;
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  attendancePunch: {
    findUnique(args: unknown): Promise<Record<string, unknown> | null>;
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  dailyAttendanceSummary: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  attendanceException: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  leaveType: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    findUnique(args: unknown): Promise<Record<string, unknown> | null>;
  };
  leaveBalance: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  leaveRequest: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    findFirst(args: unknown): Promise<Record<string, unknown> | null>;
    create(args: unknown): Promise<Record<string, unknown>>;
    update(args: unknown): Promise<Record<string, unknown>>;
  };
  employee: {
    findFirst(args: unknown): Promise<Record<string, unknown> | null>;
  };
  wormAuditLog: {
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  holidayCalendar: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
}

/**
 * Layer 4 Prisma implementation of IAttendanceRepository.
 * Every query executes inside TenantPrismaService.runInTenantTransaction()
 * to enforce PostgreSQL FORCE ROW LEVEL SECURITY.
 */
@Injectable()
export class PrismaAttendanceRepository implements IAttendanceRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async resolvePolicyHierarchy(
    query: PolicyHierarchyQuery,
  ): Promise<PolicyOverrideRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const scopeConditions: Array<Record<string, unknown>> = [
        { layerScope: 'COMPANY' },
      ];
      if (query.branchId) {
        scopeConditions.push({ layerScope: 'BRANCH', branchId: query.branchId });
      }
      if (query.departmentId) {
        scopeConditions.push({
          layerScope: 'DEPT',
          departmentId: query.departmentId,
        });
      }
      if (query.employeeId) {
        scopeConditions.push({
          layerScope: 'EMPLOYEE',
          employeeId: query.employeeId,
        });
      }

      const rows = await tx.policyOverride.findMany({
        where: {
          tenantId: query.tenantId,
          status: 'PUBLISHED',
          validFrom: { lte: query.asOfDate },
          OR: [{ validTo: null }, { validTo: { gte: query.asOfDate } }],
          AND: [{ OR: scopeConditions }],
        },
        orderBy: [{ validFrom: 'asc' }, { createdAt: 'asc' }],
      });

      return rows.map((row) => ({
        overrideId: String(row.overrideId),
        tenantId: String(row.tenantId),
        layerScope: row.layerScope as PolicyOverrideRecord['layerScope'],
        branchId: (row.branchId as string | null) ?? null,
        departmentId: (row.departmentId as string | null) ?? null,
        employeeId: (row.employeeId as string | null) ?? null,
        overrideRulesJson:
          (row.overrideRulesJson as Record<string, unknown>) ?? {},
        effectivePolicy:
          (row.effectivePolicy as Record<string, unknown> | null) ?? null,
        validFrom: new Date(row.validFrom as string | Date),
        validTo: row.validTo
          ? new Date(row.validTo as string | Date)
          : null,
        status: String(row.status),
      }));
    }, query.tenantId);
  }

  async upsertSavedDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const row = await tx.savedDailySchedule.upsert({
        where: {
          tenantId_employeeId_workDate: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            workDate: input.workDate,
          },
        },
        create: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          workDate: input.workDate,
          shiftId: input.shiftId ?? null,
          holidayId: input.holidayId ?? null,
          dutyInstanceId: input.dutyInstanceId ?? null,
          attendanceMode: input.attendanceMode,
          resolvedShiftSnap: input.resolvedShiftSnap,
          isNight2205: input.isNight2205,
          isLocked: input.isLocked ?? false,
          lockedByUserId: input.lockedByUserId ?? null,
          lockedAt: input.isLocked ? new Date() : null,
        },
        update: {
          shiftId: input.shiftId ?? null,
          holidayId: input.holidayId ?? null,
          dutyInstanceId: input.dutyInstanceId ?? null,
          attendanceMode: input.attendanceMode,
          resolvedShiftSnap: input.resolvedShiftSnap,
          isNight2205: input.isNight2205,
        },
      });

      return this.mapDailyScheduleRow(row);
    }, input.tenantId);
  }

  async listDailySchedules(
    query: DailyScheduleListQuery,
  ): Promise<SavedDailyScheduleRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) where.employeeId = query.employeeId;
      if (query.fromDate || query.toDate) {
        where.workDate = {
          ...(query.fromDate ? { gte: query.fromDate } : {}),
          ...(query.toDate ? { lte: query.toDate } : {}),
        };
      }
      const rows = await tx.savedDailySchedule.findMany({
        where,
        orderBy: [{ workDate: 'desc' }],
        take: Math.min(query.limit ?? 100, 500),
      });
      return rows.map((row) => this.mapDailyScheduleRow(row));
    }, query.tenantId);
  }

  async listShiftTemplates(
    tenantId: string,
    branchId?: string,
  ): Promise<ShiftScheduleTemplateRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId };
      if (branchId) where.branchId = branchId;
      const rows = await tx.shiftSchedule.findMany({
        where,
        orderBy: [{ priority: 'asc' }, { shiftName: 'asc' }],
      });
      return rows.map((row) => this.mapShiftTemplateRow(row));
    }, tenantId);
  }

  async createShiftTemplate(
    input: CreateShiftScheduleTemplateInput,
  ): Promise<ShiftScheduleTemplateRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const row = await tx.shiftSchedule.create({
        data: {
          tenantId: input.tenantId,
          branchId: input.branchId ?? null,
          shiftName: input.shiftName,
          startTime: input.startTime ?? null,
          endTime: input.endTime ?? null,
          endDayOffset: input.endDayOffset ?? 0,
          durationMinutes: input.durationMinutes ?? null,
          crossesMidnight: input.crossesMidnight ?? false,
          breakMinutes: input.breakMinutes ?? 60,
          breakPaid: input.breakPaid ?? false,
          graceMinutes: input.graceMinutes ?? 15,
          roundingMinutes: input.roundingMinutes ?? 5,
          priority: input.priority ?? 100,
          weeklyPatternJson: input.weeklyPatternJson,
        },
      });
      return this.mapShiftTemplateRow(row);
    }, input.tenantId);
  }

  async appendPunchWithIdempotency(
    input: AppendPunchInput,
  ): Promise<AppendPunchResult> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const existing = await tx.attendancePunch.findUnique({
        where: {
          tenantId_idempotencyKey: {
            tenantId: input.tenantId,
            idempotencyKey: input.idempotencyKey,
          },
        },
      });

      if (existing) {
        return {
          punch: this.mapPunchRow(existing),
          deduplicated: true,
        };
      }

      const created = await tx.attendancePunch.create({
        data: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          branchId: input.branchId,
          shiftId: input.shiftId ?? null,
          dailySchedId: input.dailySchedId ?? null,
          deviceId: input.deviceId ?? null,
          rawLogId: input.rawLogId ?? null,
          punchedAt: input.punchedAt,
          clockSkewSeconds: input.clockSkewSeconds ?? 0,
          source: input.source,
          geofenceValid: input.geofenceValid ?? true,
          debounced: input.debounced ?? false,
          accuracyMeters: input.accuracyMeters ?? null,
          fsmState: input.fsmState ?? null,
          overtimeMinutes: input.overtimeMinutes ?? 0,
          nightMinutes2205: input.nightMinutes2205 ?? 0,
          riskScore: input.riskScore ?? 0,
          selfieObjectKey: input.selfieObjectKey ?? null,
          clientRequestId: input.clientRequestId ?? null,
          idempotencyKey: input.idempotencyKey,
        },
      });

      return {
        punch: this.mapPunchRow(created),
        deduplicated: false,
      };
    }, input.tenantId);
  }

  async listPunches(query: PunchListQuery): Promise<AttendancePunchRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) where.employeeId = query.employeeId;
      if (query.branchId) where.branchId = query.branchId;
      if (query.fromDate || query.toDate) {
        where.punchedAt = {
          ...(query.fromDate ? { gte: query.fromDate } : {}),
          ...(query.toDate ? { lte: query.toDate } : {}),
        };
      }
      const rows = await tx.attendancePunch.findMany({
        where,
        orderBy: [{ punchedAt: 'desc' }],
        take: Math.min(query.limit ?? 100, 500),
      });
      return rows.map((row) => this.mapPunchRow(row));
    }, query.tenantId);
  }

  /**
   * Real PostGIS ST_DWithin geofence check against branches.center_point (geography(Point, 4326)).
   */
  async checkBranchGeofencePostgis(
    query: BranchGeofencePostgisQuery,
  ): Promise<BranchGeofencePostgisResult | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT
          branch_id,
          radius_meters,
          COALESCE(
            ST_Distance(
              center_point,
              ST_SetSRID(ST_MakePoint(${query.longitude}::double precision, ${query.latitude}::double precision), 4326)::geography
            ),
            0
          ) AS distance_meters,
          CASE
            WHEN center_point IS NULL THEN true
            ELSE ST_DWithin(
              center_point,
              ST_SetSRID(ST_MakePoint(${query.longitude}::double precision, ${query.latitude}::double precision), 4326)::geography,
              COALESCE(${query.radiusOverrideMeters ?? null}::double precision, radius_meters::double precision)
            )
          END AS within_geofence
        FROM branches
        WHERE tenant_id = ${query.tenantId}::uuid
          AND branch_id = ${query.branchId}::uuid
        LIMIT 1
      `;

      if (rows.length === 0) {
        return null;
      }

      const row = rows[0];
      return {
        branchId: String(row.branch_id),
        withinGeofence: Boolean(row.within_geofence),
        distanceMeters: Math.round(Number(row.distance_meters ?? 0) * 100) / 100,
        radiusMeters: Number(query.radiusOverrideMeters ?? row.radius_meters ?? 150),
      };
    }, query.tenantId);
  }

  async listSummaries(
    query: SummaryListQuery,
  ): Promise<DailyAttendanceSummaryRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) where.employeeId = query.employeeId;
      if (query.status) where.status = query.status;
      if (query.fromDate || query.toDate) {
        where.workDate = {
          ...(query.fromDate ? { gte: query.fromDate } : {}),
          ...(query.toDate ? { lte: query.toDate } : {}),
        };
      }
      const rows = await tx.dailyAttendanceSummary.findMany({
        where,
        orderBy: [{ workDate: 'desc' }, { version: 'desc' }],
        take: Math.min(query.limit ?? 100, 500),
      });
      return rows.map((row) => ({
        summaryId: String(row.summaryId),
        tenantId: String(row.tenantId),
        employeeId: String(row.employeeId),
        workDate: new Date(row.workDate as string | Date),
        version: Number(row.version ?? 1),
        status: String(row.status),
        attendanceMode:
          row.attendanceMode as DailyAttendanceSummaryRecord['attendanceMode'],
        scanCount: Number(row.scanCount ?? 0),
        presentDayFraction: String(row.presentDayFraction ?? '0'),
        halfDayFlag: Boolean(row.halfDayFlag),
        absentDayFraction: String(row.absentDayFraction ?? '0'),
        leaveDayFraction: String(row.leaveDayFraction ?? '0'),
        workedMinutes:
          row.workedMinutes === null || row.workedMinutes === undefined
            ? null
            : Number(row.workedMinutes),
        dayNormalMinutes: Number(row.dayNormalMinutes ?? 0),
        night2205NormalMinutes: Number(row.night2205NormalMinutes ?? 0),
        dayOtMinutes: Number(row.dayOtMinutes ?? 0),
        nightOt2205Minutes: Number(row.nightOt2205Minutes ?? 0),
        lateMinutes: Number(row.lateMinutes ?? 0),
        earlyLeaveMinutes: Number(row.earlyLeaveMinutes ?? 0),
      }));
    }, query.tenantId);
  }

  async listExceptions(
    query: ExceptionListQuery,
  ): Promise<AttendanceExceptionRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) where.employeeId = query.employeeId;
      if (query.status) where.status = query.status;
      if (query.exceptionType) where.exceptionType = query.exceptionType;
      const rows = await tx.attendanceException.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        take: Math.min(query.limit ?? 100, 500),
      });
      return rows.map((row) => ({
        exceptionId: String(row.exceptionId),
        tenantId: String(row.tenantId),
        employeeId: (row.employeeId as string | null) ?? null,
        rawLogId: (row.rawLogId as string | null) ?? null,
        workDate: new Date(row.workDate as string | Date),
        exceptionType: String(row.exceptionType),
        detailsJson: (row.detailsJson as Record<string, unknown>) ?? {},
        status: String(row.status),
        createdAt: new Date(row.createdAt as string | Date),
      }));
    }, query.tenantId);
  }

  /**
   * Checks overlapping leave requests using PostgreSQL GiST exclusion range
   * with inclusive bounds '[]', matching 0001_rls_gist_worm/migration.sql.
   */
  async findOverlappingLeaveGiST(
    query: LeaveOverlapQuery,
  ): Promise<OverlappingLeaveRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT
          leave_id,
          leave_type,
          start_date,
          end_date,
          status
        FROM leave_requests
        WHERE tenant_id = ${query.tenantId}::uuid
          AND employee_id = ${query.employeeId}::uuid
          AND status IN ('PENDING', 'APPROVED')
          AND leave_range && tstzrange(${query.startDate}::timestamptz, ${query.endDate}::timestamptz, '[]')
          AND (${query.excludeLeaveId ?? null}::uuid IS NULL OR leave_id <> ${query.excludeLeaveId ?? null}::uuid)
        ORDER BY start_date ASC
      `;

      return rows.map((row) => ({
        leaveId: String(row.leave_id),
        leaveType: String(row.leave_type),
        startDate: new Date(row.start_date as string | Date),
        endDate: new Date(row.end_date as string | Date),
        status: row.status as OverlappingLeaveRecord['status'],
      }));
    }, query.tenantId);
  }

  /**
   * Atomically deducts leave days from leave_balances.
   * Computes remaining balance inline as (opening_days + accrued_days + carried_days - used_days)
   * because leave_balances has no physical remaining_days column.
   */
  async deductLeaveBalanceAtomic(
    input: DeductLeaveBalanceInput,
  ): Promise<LeaveBalanceDeductionResult> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
        UPDATE leave_balances
        SET
          used_days = used_days + ${input.daysToDeduct}::numeric,
          updated_at = NOW()
        WHERE tenant_id = ${input.tenantId}::uuid
          AND employee_id = ${input.employeeId}::uuid
          AND leave_type_id = ${input.leaveTypeId}::uuid
          AND year = ${input.year}::int
          AND (opening_days + accrued_days + carried_days - used_days) >= ${input.daysToDeduct}::numeric
        RETURNING
          balance_id,
          employee_id,
          leave_type_id,
          year,
          (opening_days + accrued_days + carried_days - used_days) AS remaining_days
      `;

      if (rows.length === 0) {
        throw new Error(
          `Insufficient leave balance or missing ledger row for employee ${input.employeeId} (${input.year}).`,
        );
      }

      const row = rows[0];
      return {
        balanceId: String(row.balance_id),
        employeeId: String(row.employee_id),
        leaveTypeId: String(row.leave_type_id),
        year: Number(row.year),
        remainingDays: String(row.remaining_days),
      };
    }, input.tenantId);
  }

  async listLeaveTypes(tenantId: string): Promise<LeaveTypeRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.leaveType.findMany({
        where: { tenantId },
        orderBy: [{ code: 'asc' }],
      });
      return rows.map((row) => ({
        leaveTypeId: String(row.leaveTypeId),
        tenantId: String(row.tenantId),
        code: String(row.code),
        nameEn: String(row.nameEn),
        nameKh: String(row.nameKh),
        isPaid: Boolean(row.isPaid),
        annualQuotaDays: String(row.annualQuotaDays ?? '0'),
        requiresDoc: Boolean(row.requiresDoc),
        isStatutory: Boolean(row.isStatutory),
      }));
    }, tenantId);
  }

  async listLeaveBalances(
    query: LeaveBalanceListQuery,
  ): Promise<LeaveBalanceRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) where.employeeId = query.employeeId;
      if (query.leaveTypeId) where.leaveTypeId = query.leaveTypeId;
      if (query.year) where.year = query.year;

      const rows = await tx.leaveBalance.findMany({
        where,
        orderBy: [{ year: 'desc' }],
      });

      return rows.map((row) => {
        const opening = Number(row.openingDays ?? 0);
        const accrued = Number(row.accruedDays ?? 0);
        const carried = Number(row.carriedDays ?? 0);
        const used = Number(row.usedDays ?? 0);
        const remaining = Math.round((opening + accrued + carried - used) * 100) / 100;
        return {
          balanceId: String(row.balanceId),
          tenantId: String(row.tenantId),
          employeeId: String(row.employeeId),
          leaveTypeId: String(row.leaveTypeId),
          year: Number(row.year),
          openingDays: String(row.openingDays ?? '0'),
          accruedDays: String(row.accruedDays ?? '0'),
          usedDays: String(row.usedDays ?? '0'),
          carriedDays: String(row.carriedDays ?? '0'),
          remainingDays: remaining.toFixed(2),
        };
      });
    }, query.tenantId);
  }

  async listLeaveRequests(
    query: LeaveRequestListQuery,
  ): Promise<LeaveRequestRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) where.employeeId = query.employeeId;
      if (query.status) where.status = query.status;

      const rows = await tx.leaveRequest.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        take: Math.min(query.limit ?? 100, 500),
      });
      return rows.map((row) => this.mapLeaveRequestRow(row));
    }, query.tenantId);
  }

  async createLeaveRequest(
    input: CreateLeaveRequestInput,
  ): Promise<LeaveRequestRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const created = await tx.leaveRequest.create({
        data: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          leaveTypeId: input.leaveTypeId ?? null,
          leaveType: input.leaveType,
          startDate: input.startDate,
          endDate: input.endDate,
          totalDays: input.totalDays,
          sickMonthTier: input.sickMonthTier ?? null,
          status: 'PENDING',
          reason: input.reason ?? null,
        },
      });
      return this.mapLeaveRequestRow(created);
    }, input.tenantId);
  }

  /**
   * Atomically approves a PENDING leave request with:
   * 1. Four-Eyes Segregation of Duties (approverUserId != requester's userId)
   * 2. PostgreSQL GiST overlap check with inclusive '[]' bounds
   * 3. Atomic leave_balances deduction using computed remaining days
   * 4. WORM audit log entry
   */
  async approveLeaveRequestAtomic(
    input: ApproveLeaveRequestInput,
  ): Promise<ApproveLeaveRequestResult> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const existing = await tx.leaveRequest.findFirst({
        where: { tenantId: input.tenantId, leaveId: input.leaveId },
      });
      if (!existing) {
        throw new Error(`LEAVE_NOT_FOUND:${input.leaveId}`);
      }
      if (String(existing.status) !== 'PENDING') {
        throw new Error(`LEAVE_INVALID_STATUS:${String(existing.status)}`);
      }

      const employeeId = String(existing.employeeId);
      const emp = await tx.employee.findFirst({
        where: { tenantId: input.tenantId, employeeId },
        select: { userId: true },
      });
      if (emp?.userId && String(emp.userId) === input.approverUserId) {
        throw new Error('FOUR_EYES_VIOLATION:Requester cannot approve their own leave request.');
      }

      const startDate = new Date(existing.startDate as string | Date);
      const endDate = new Date(existing.endDate as string | Date);
      const overlaps = await tx.$queryRaw<Array<Record<string, unknown>>>`
        SELECT leave_id
        FROM leave_requests
        WHERE tenant_id = ${input.tenantId}::uuid
          AND employee_id = ${employeeId}::uuid
          AND status IN ('PENDING', 'APPROVED')
          AND leave_range && tstzrange(${startDate}::timestamptz, ${endDate}::timestamptz, '[]')
          AND leave_id <> ${input.leaveId}::uuid
        LIMIT 1
      `;
      if (overlaps.length > 0) {
        throw new Error(`LEAVE_OVERLAP_CONFLICT:${String(overlaps[0].leave_id)}`);
      }

      let deductedRemainingDays: string | null = null;
      const leaveTypeId = (existing.leaveTypeId as string | null) ?? null;
      const totalDays = String(existing.totalDays ?? '0');

      if (leaveTypeId && Number(totalDays) > 0) {
        const leaveType = await tx.leaveType.findUnique({
          where: { leaveTypeId },
          select: { isPaid: true },
        });
        if (leaveType?.isPaid !== false) {
          const year = startDate.getUTCFullYear();
          const balanceRows = await tx.$queryRaw<Array<Record<string, unknown>>>`
            UPDATE leave_balances
            SET
              used_days = used_days + ${totalDays}::numeric,
              updated_at = NOW()
            WHERE tenant_id = ${input.tenantId}::uuid
              AND employee_id = ${employeeId}::uuid
              AND leave_type_id = ${leaveTypeId}::uuid
              AND year = ${year}::int
              AND (opening_days + accrued_days + carried_days - used_days) >= ${totalDays}::numeric
            RETURNING (opening_days + accrued_days + carried_days - used_days) AS remaining_days
          `;
          if (balanceRows.length === 0) {
            throw new Error(
              `INSUFFICIENT_LEAVE_BALANCE:${employeeId}:${leaveTypeId}:${year}`,
            );
          }
          deductedRemainingDays = String(balanceRows[0].remaining_days);
        }
      }

      const updated = await tx.leaveRequest.update({
        where: { leaveId: input.leaveId },
        data: { status: 'APPROVED' },
      });

      const auditAction = 'LEAVE_REQUEST_APPROVED';
      await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.approverUserId,
          actorKind: 'HUMAN',
          action: auditAction,
          entityType: 'LeaveRequest',
          entityId: input.leaveId,
          isStatutoryOverride: false,
          summaryEn: `Approved leave request ${input.leaveId} (${totalDays}d).`,
          summaryKh: `បានអនុម័តសំណើសុំច្បាប់ ${input.leaveId}។`,
          beforeAfterJson: {
            before: { status: 'PENDING' },
            after: {
              status: 'APPROVED',
              deductedDays: totalDays,
              remainingDays: deductedRemainingDays,
              comment: input.comment ?? null,
            },
          },
        },
      });

      return {
        leave: this.mapLeaveRequestRow(updated),
        deductedRemainingDays,
        auditAction,
      };
    }, input.tenantId);
  }

  async rejectLeaveRequestAtomic(
    input: RejectLeaveRequestInput,
  ): Promise<LeaveRequestRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const existing = await tx.leaveRequest.findFirst({
        where: { tenantId: input.tenantId, leaveId: input.leaveId },
      });
      if (!existing) {
        throw new Error(`LEAVE_NOT_FOUND:${input.leaveId}`);
      }
      if (String(existing.status) !== 'PENDING') {
        throw new Error(`LEAVE_INVALID_STATUS:${String(existing.status)}`);
      }

      const updated = await tx.leaveRequest.update({
        where: { leaveId: input.leaveId },
        data: { status: 'REJECTED' },
      });

      await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.approverUserId,
          actorKind: 'HUMAN',
          action: 'LEAVE_REQUEST_REJECTED',
          entityType: 'LeaveRequest',
          entityId: input.leaveId,
          isStatutoryOverride: false,
          summaryEn: `Rejected leave request ${input.leaveId}.`,
          summaryKh: `បានបដិសេធសំណើសុំច្បាប់ ${input.leaveId}។`,
          beforeAfterJson: {
            before: { status: 'PENDING' },
            after: { status: 'REJECTED', comment: input.comment ?? null },
          },
        },
      });

      return this.mapLeaveRequestRow(updated);
    }, input.tenantId);
  }

  async findHolidayCalendar(
    tenantId: string,
    year: number,
  ): Promise<HolidayCalendarRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.holidayCalendar.findMany({
        where: { tenantId, year },
        orderBy: [{ observedDate: 'asc' }],
      });

      return rows.map((row) => ({
        holidayId: String(row.holidayId),
        tenantId: String(row.tenantId),
        officialKhDate: new Date(row.officialKhDate as string | Date),
        observedDate: new Date(row.observedDate as string | Date),
        holidayNameKh: String(row.holidayNameKh),
        holidayNameEn: String(row.holidayNameEn),
        calendarMode: String(row.calendarMode),
        clashRules: (row.clashRules as Record<string, unknown>) ?? {},
        year: Number(row.year),
      }));
    }, tenantId);
  }

  private mapPunchRow(row: Record<string, unknown>): AttendancePunchRecord {
    return {
      punchId: String(row.punchId),
      tenantId: String(row.tenantId),
      employeeId: String(row.employeeId),
      branchId: String(row.branchId),
      punchedAt: new Date(row.punchedAt as string | Date),
      source: row.source as AttendancePunchRecord['source'],
      fsmState: (row.fsmState as AttendancePunchRecord['fsmState']) ?? null,
      geofenceValid: Boolean(row.geofenceValid),
      debounced: Boolean(row.debounced),
      overtimeMinutes: Number(row.overtimeMinutes ?? 0),
      nightMinutes2205: Number(row.nightMinutes2205 ?? 0),
      riskScore: Number(row.riskScore ?? 0),
      clientRequestId: (row.clientRequestId as string | null) ?? null,
      idempotencyKey: String(row.idempotencyKey),
    };
  }

  private mapDailyScheduleRow(
    row: Record<string, unknown>,
  ): SavedDailyScheduleRecord {
    return {
      dailySchedId: String(row.dailySchedId),
      tenantId: String(row.tenantId),
      employeeId: String(row.employeeId),
      shiftId: (row.shiftId as string | null) ?? null,
      workDate: new Date(row.workDate as string | Date),
      attendanceMode:
        row.attendanceMode as SavedDailyScheduleRecord['attendanceMode'],
      resolvedShiftSnap:
        (row.resolvedShiftSnap as Record<string, unknown>) ?? {},
      isNight2205: Boolean(row.isNight2205),
      isLocked: Boolean(row.isLocked),
    };
  }

  private mapShiftTemplateRow(
    row: Record<string, unknown>,
  ): ShiftScheduleTemplateRecord {
    return {
      shiftId: String(row.shiftId),
      tenantId: String(row.tenantId),
      branchId: (row.branchId as string | null) ?? null,
      shiftName: String(row.shiftName),
      startTime: (row.startTime as string | null) ?? null,
      endTime: (row.endTime as string | null) ?? null,
      endDayOffset: Number(row.endDayOffset ?? 0),
      durationMinutes:
        row.durationMinutes === null || row.durationMinutes === undefined
          ? null
          : Number(row.durationMinutes),
      crossesMidnight: Boolean(row.crossesMidnight),
      breakMinutes: Number(row.breakMinutes ?? 60),
      breakPaid: Boolean(row.breakPaid),
      graceMinutes: Number(row.graceMinutes ?? 15),
      roundingMinutes: Number(row.roundingMinutes ?? 5),
      priority: Number(row.priority ?? 100),
      weeklyPatternJson:
        (row.weeklyPatternJson as Record<string, unknown>) ?? {},
    };
  }

  private mapLeaveRequestRow(row: Record<string, unknown>): LeaveRequestRecord {
    return {
      leaveId: String(row.leaveId),
      tenantId: String(row.tenantId),
      employeeId: String(row.employeeId),
      leaveTypeId: (row.leaveTypeId as string | null) ?? null,
      leaveType: String(row.leaveType),
      startDate: new Date(row.startDate as string | Date),
      endDate: new Date(row.endDate as string | Date),
      totalDays: String(row.totalDays ?? '0'),
      sickMonthTier:
        row.sickMonthTier === null || row.sickMonthTier === undefined
          ? null
          : Number(row.sickMonthTier),
      status: row.status as LeaveRequestRecord['status'],
      reason: (row.reason as string | null) ?? null,
      createdAt: new Date(row.createdAt as string | Date),
    };
  }
}
