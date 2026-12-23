import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  AppendPunchInput,
  AppendPunchResult,
  AttendancePunchRecord,
  DeductLeaveBalanceInput,
  HolidayCalendarRecord,
  IAttendanceRepository,
  LeaveBalanceDeductionResult,
  LeaveOverlapQuery,
  OverlappingLeaveRecord,
  PolicyHierarchyQuery,
  PolicyOverrideRecord,
  SavedDailyScheduleInput,
  SavedDailyScheduleRecord,
} from '../interfaces/attendance.repository.interface';

interface TxLike {
  policyOverride: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  savedDailySchedule: {
    upsert(args: unknown): Promise<Record<string, unknown>>;
  };
  attendancePunch: {
    findUnique(args: unknown): Promise<Record<string, unknown> | null>;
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

      return {
        dailySchedId: String(row.dailySchedId),
        tenantId: String(row.tenantId),
        employeeId: String(row.employeeId),
        workDate: new Date(row.workDate as string | Date),
        attendanceMode:
          row.attendanceMode as SavedDailyScheduleRecord['attendanceMode'],
        resolvedShiftSnap:
          (row.resolvedShiftSnap as Record<string, unknown>) ?? {},
        isNight2205: Boolean(row.isNight2205),
        isLocked: Boolean(row.isLocked),
      };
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
          AND leave_range && tstzrange(${query.startDate}::timestamptz, ${query.endDate}::timestamptz, '[)')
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

  async deductLeaveBalanceAtomic(
    input: DeductLeaveBalanceInput,
  ): Promise<LeaveBalanceDeductionResult> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
        UPDATE leave_balances
        SET
          used_days = used_days + ${input.daysToDeduct}::numeric,
          remaining_days = remaining_days - ${input.daysToDeduct}::numeric,
          updated_at = NOW()
        WHERE tenant_id = ${input.tenantId}::uuid
          AND employee_id = ${input.employeeId}::uuid
          AND leave_type_id = ${input.leaveTypeId}::uuid
          AND year = ${input.year}::int
          AND remaining_days >= ${input.daysToDeduct}::numeric
        RETURNING balance_id, employee_id, leave_type_id, year, remaining_days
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
      idempotencyKey: String(row.idempotencyKey),
    };
  }
}
