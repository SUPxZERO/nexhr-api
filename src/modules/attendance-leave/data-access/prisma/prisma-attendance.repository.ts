import { createHash } from 'node:crypto';
import { Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import Decimal from 'decimal.js';
import Redis from 'ioredis';
import {
  decodeCursor,
  encodeCursor,
  SortDirection,
  type ListEnvelope,
} from '../../../../common/dto/list-query.dto';
import {
  createUnitOfWork,
  unwrapUnitOfWork,
  type UnitOfWork,
} from '../../../../common/types/unit-of-work';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../../common/utils/bilingual-search.util';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  AppendPunchInput,
  AppendPunchResult,
  ApproveLeaveInUowInput,
  ApproveLeaveInUowResult,
  ApproveLeaveRequestInput,
  ApproveLeaveRequestResult,
  AttendanceExceptionRecord,
  AttendanceExceptionReviewSnapshotRecord,
  AttendanceExceptionScopeTargetRecord,
  AttendancePunchRecord,
  AttendanceWormAuditInput,
  BranchGeofencePostgisQuery,
  BranchGeofencePostgisResult,
  CancelLeaveRequestInput,
  CancelLeaveRequestResult,
  CreateAttendanceExceptionInput,
  CreateHolidayCalendarInput,
  CreateLeaveRequestInput,
  CreateShiftScheduleTemplateInput,
  DailyAttendanceSummaryRecord,
  DailyScheduleListQuery,
  DeductLeaveBalanceInput,
  EmployeeScopeTargetRecord,
  ExceptionListQuery,
  FsmStateKey,
  HolidayCalendarListQuery,
  HolidayCalendarRecord,
  IAttendanceRepository,
  ImportHolidaysAtomicInput,
  ImportHolidaysAtomicResult,
  KnowledgeRuleSnapshotRecord,
  LeaveBalanceDeductionResult,
  LeaveBalanceListQuery,
  LeaveBalanceRecord,
  LeaveBulkDecisionAuditInput,
  LeaveOverlapQuery,
  LeaveRequestListQuery,
  LeaveRequestRecord,
  LeaveRequestScopeTargetRecord,
  LeaveReviewSnapshotRecord,
  LeaveSodViolationAuditInput,
  LeaveTypeListQuery,
  LeaveTypeRecord,
  OverlappingLeaveRecord,
  PolicyHierarchyQuery,
  PolicyOverrideRecord,
  PunchListQuery,
  RejectLeaveRequestInput,
  ResolveAttendanceExceptionInput,
  ResolveAttendanceExceptionResult,
  ResolveExceptionInUowInput,
  ResolveExceptionInUowResult,
  RuleModuleScopeKey,
  SavedDailyScheduleInput,
  SavedDailyScheduleRecord,
  ShiftScheduleTemplateRecord,
  ShiftTemplateListQuery,
  SummaryListQuery,
  TransitionLeaveStatusInUowInput,
  UpsertDailyAttendanceSummaryInput,
  UserEmployeeScopeRecord,
} from '../interfaces/attendance.repository.interface';

export interface RedisNxClientLike {
  status?: string;
  connect?(): Promise<unknown>;
  set(
    key: string,
    value: string,
    expiryMode: 'EX',
    time: number,
    setMode: 'NX',
  ): Promise<'OK' | null>;
  quit?(): Promise<unknown>;
  disconnect?(): void;
}

interface EmployeeNameFields {
  employeeCode: string | null;
  fullNameEn: string | null;
  fullNameKh: string | null;
}

interface TxLike {
  policyOverride: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  knowledgeRuleSnapshot?: {
    findFirst(args: unknown): Promise<Record<string, unknown> | null>;
  };
  shiftSchedule: {
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  savedDailySchedule: {
    findUnique(args: unknown): Promise<Record<string, unknown> | null>;
    upsert(args: unknown): Promise<Record<string, unknown>>;
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  attendancePunch: {
    findUnique(args: unknown): Promise<Record<string, unknown> | null>;
    findFirst(args: unknown): Promise<Record<string, unknown> | null>;
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
    update?(args: unknown): Promise<Record<string, unknown>>;
    groupBy?(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  dailyAttendanceSummary: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    upsert(args: unknown): Promise<Record<string, unknown>>;
    groupBy?(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  attendanceException: {
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
    update?(args: unknown): Promise<Record<string, unknown>>;
    updateMany?(args: unknown): Promise<{ count: number }>;
    groupBy?(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  leaveType: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    findUnique(args: unknown): Promise<Record<string, unknown> | null>;
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
  };
  leaveBalance: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  leaveRequest: {
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    findFirst(args: unknown): Promise<Record<string, unknown> | null>;
    create(args: unknown): Promise<Record<string, unknown>>;
    update(args: unknown): Promise<Record<string, unknown>>;
    updateMany?(args: unknown): Promise<{ count: number }>;
    groupBy?(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  approvalWorkflowInstance?: {
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
    findMany?(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
    updateMany(args: unknown): Promise<unknown>;
  };
  approvalActionLog?: {
    findMany?(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  employee: {
    findFirst(args: unknown): Promise<Record<string, unknown> | null>;
    findMany?(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  branch?: {
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
  };
  department?: {
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
  };
  userAccount?: {
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
    findMany?(args: unknown): Promise<Array<Record<string, unknown>>>;
  };
  payrollAdjustment?: {
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  payrollCycle?: {
    findFirst(args: unknown): Promise<Record<string, unknown> | null>;
  };
  wormAuditLog: {
    create(args: unknown): Promise<Record<string, unknown>>;
  };
  holidayCalendar?: {
    findFirst?(args: unknown): Promise<Record<string, unknown> | null>;
    findMany(args: unknown): Promise<Array<Record<string, unknown>>>;
    create(args: unknown): Promise<Record<string, unknown>>;
    update?(args: unknown): Promise<Record<string, unknown>>;
  };
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
  $executeRaw?(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<number>;
}

const LEAVE_ALIAS_MAP: Readonly<Record<string, string>> = {
  ANNUAL: 'AL',
  ANNUAL_LEAVE: 'AL',
  SICK: 'SL',
  SICK_LEAVE: 'SL',
  SPECIAL: 'SP',
  SPECIAL_LEAVE: 'SP',
  MATERNITY: 'ML',
  MATERNITY_LEAVE: 'ML',
  PATERNITY: 'PL',
  PATERNITY_LEAVE: 'PL',
  COMPENSATORY: 'HL',
  COMP_OFF: 'HL',
  UNPAID: 'UL',
  UNPAID_LEAVE: 'UL',
  TRAVEL: 'TL',
  BUSINESS: 'TL',
};

const QUARANTINE_EXCEPTION_TYPES = new Set([
  'MISSING_GPS',
  'OUTSIDE_GEOFENCE',
  'MOCK_LOCATION_FLAG',
  'ELEVATED_SPOOF_RISK',
]);

const MAX_CURSOR_LENGTH = 512;
const MAX_EXPORT_QUERY_LIMIT = 10_001;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuidsEqualCaseInsensitive(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  return left.length > 0 && left === right;
}

function isPostgresGistExclusionError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && err.includes('23P01');
  }
  const e = err as {
    code?: unknown;
    message?: unknown;
    meta?: { code?: unknown; message?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } };
    cause?: { code?: unknown; originalCode?: unknown; message?: unknown };
  };
  if (
    e.code === '23P01' ||
    e.meta?.code === '23P01' ||
    e.meta?.driverAdapterError?.cause?.originalCode === '23P01' ||
    e.cause?.code === '23P01' ||
    e.cause?.originalCode === '23P01'
  ) {
    return true;
  }
  const combinedMsg = [e.message, e.meta?.message, e.cause?.message]
    .filter((v): v is string => typeof v === 'string')
    .join(' ');
  return (
    combinedMsg.includes('23P01') ||
    /excl(?:_|\w)*leave|exclusion constraint|conflicting key value violates exclusion/i.test(
      combinedMsg,
    )
  );
}

function normalizeLeaveCode(raw: string): string {
  const upper = raw.trim().toUpperCase();
  return LEAVE_ALIAS_MAP[upper] ?? upper;
}

function toUtcDayDate(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

/**
 * Layer 4 Prisma implementation of IAttendanceRepository.
 * Every query executes inside TenantPrismaService.runInTenantTransaction()
 * to enforce PostgreSQL FORCE ROW LEVEL SECURITY.
 */
@Injectable()
export class PrismaAttendanceRepository
  implements IAttendanceRepository, OnModuleDestroy
{
  private redisClient: RedisNxClientLike | null = null;
  private redisInitUrl: string | null = null;
  private readonly injectedRedis: RedisNxClientLike | null;
  private readonly localQrNonces = new Map<string, number>();

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    @Optional() redisOverride?: RedisNxClientLike,
  ) {
    this.injectedRedis = redisOverride ?? null;
  }

  private runWithTx<T>(
    tenantId: string,
    uow: UnitOfWork | undefined,
    work: (tx: TxLike) => Promise<T>,
  ): Promise<T> {
    if (uow) {
      return work(unwrapUnitOfWork<TxLike>(uow, tenantId));
    }
    return this.tenantPrisma.runInTenantTransaction(
      (rawTx) => work(rawTx as TxLike),
      tenantId,
    );
  }

  private async findNextOpenPayrollCycleId(
    tx: TxLike,
    tenantId: string,
    excludeCycleId?: string | null,
  ): Promise<string | null> {
    if (typeof tx.payrollCycle?.findFirst !== 'function') return null;
    const row = await tx.payrollCycle.findFirst({
      where: {
        tenantId,
        cycleStatus: { in: ['DRAFT', 'CALCULATED'] },
        ...(excludeCycleId ? { cycleId: { not: excludeCycleId } } : {}),
      },
      orderBy: [{ serviceStartDate: 'asc' }],
      select: { cycleId: true },
    });
    return row?.cycleId ? String(row.cycleId) : null;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redisClient && typeof this.redisClient.quit === 'function') {
      await this.redisClient.quit().catch(() => {});
      this.redisClient = null;
      this.redisInitUrl = null;
    }
  }

  private getRedisClient(): RedisNxClientLike | null {
    if (this.injectedRedis) {
      return this.injectedRedis;
    }
    const redisUrl = process.env.REDIS_URL?.trim();
    if (!redisUrl) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          'REDIS_URL is required in production for atomic 15s QR anti-replay protection.',
        );
      }
      return null;
    }
    if (this.redisClient && this.redisInitUrl === redisUrl) {
      return this.redisClient;
    }
    if (this.redisClient && typeof this.redisClient.disconnect === 'function') {
      this.redisClient.disconnect();
    }
    const client = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      enableOfflineQueue: false,
    });
    client.on('error', () => {
      // Handled per-call without crashing EventEmitter
    });
    this.redisClient = client as unknown as RedisNxClientLike;
    this.redisInitUrl = redisUrl;
    return this.redisClient;
  }

  /**
   * Atomically consumes `(tenantId, branchId, employeeId, stepCounter)` in Redis
   * via `SET qr:nonce:... 1 EX 60 NX` (S5-02).
   */
  async consumeQrStepNonce(
    tenantId: string,
    branchId: string,
    employeeId: string,
    stepCounter: number,
    ttlSeconds = 60,
  ): Promise<boolean> {
    const key = `qr:nonce:${tenantId}:${branchId}:${employeeId}:${stepCounter}`;
    const client = this.getRedisClient();
    if (client) {
      try {
        if (
          client.status === 'wait' &&
          typeof client.connect === 'function'
        ) {
          await client.connect();
        }
        const setResult = await client.set(key, '1', 'EX', ttlSeconds, 'NX');
        return setResult === 'OK';
      } catch (err) {
        if (process.env.NODE_ENV === 'production') {
          throw err;
        }
        // Non-production offline Redis fallback to local atomic NX map
      }
    }

    const nowMs = Date.now();
    if (this.localQrNonces.size >= 10_000) {
      for (const [k, exp] of this.localQrNonces) {
        if (exp <= nowMs) this.localQrNonces.delete(k);
      }
    }
    const existingExpiry = this.localQrNonces.get(key);
    if (existingExpiry !== undefined && existingExpiry > nowMs) {
      return false;
    }
    this.localQrNonces.set(key, nowMs + ttlSeconds * 1000);
    return true;
  }

  async findActiveKnowledgeRuleSnapshot(
    tenantId: string,
    moduleKey: RuleModuleScopeKey,
    asOfDate: Date,
  ): Promise<KnowledgeRuleSnapshotRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      if (
        !tx.knowledgeRuleSnapshot ||
        typeof tx.knowledgeRuleSnapshot.findFirst !== 'function'
      ) {
        return null;
      }
      const row = await tx.knowledgeRuleSnapshot.findFirst({
        where: {
          tenantId,
          moduleKey,
          status: 'PUBLISHED',
          validFrom: { lte: asOfDate },
          OR: [{ validTo: null }, { validTo: { gte: asOfDate } }],
        },
        orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
      });
      if (!row) {
        return null;
      }
      return {
        snapshotId: String(row.snapshotId),
        tenantId: String(row.tenantId),
        moduleKey: row.moduleKey as RuleModuleScopeKey,
        versionTag: String(row.versionTag),
        rulePayload: (row.rulePayload as Record<string, unknown>) ?? {},
        validFrom: new Date(row.validFrom as string | Date),
        validTo: row.validTo ? new Date(row.validTo as string | Date) : null,
        isStatutoryOverride: Boolean(row.isStatutoryOverride),
        status: String(row.status),
      };
    }, tenantId);
  }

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
      const workDate = toUtcDayDate(input.workDate);
      const existing = await tx.savedDailySchedule.findUnique({
        where: {
          tenantId_employeeId_workDate: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            workDate,
          },
        },
        select: { dailySchedId: true, isLocked: true },
      });

      if (existing?.isLocked === true) {
        throw new Error(
          `SCHEDULE_LOCKED:${String(existing.dailySchedId)}:${input.employeeId}`,
        );
      }

      const row = await tx.savedDailySchedule.upsert({
        where: {
          tenantId_employeeId_workDate: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            workDate,
          },
        },
        create: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          workDate,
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

  async findDailyScheduleForDate(
    tenantId: string,
    employeeId: string,
    workDate: Date,
  ): Promise<SavedDailyScheduleRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const day = toUtcDayDate(workDate);
      const row = await tx.savedDailySchedule.findUnique({
        where: {
          tenantId_employeeId_workDate: {
            tenantId,
            employeeId,
            workDate: day,
          },
        },
      });
      return row ? this.mapDailyScheduleRow(row) : null;
    }, tenantId);
  }

  async listDailySchedules(
    query: DailyScheduleListQuery,
  ): Promise<SavedDailyScheduleRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId: query.tenantId };
      let scopedIds: string[] | null = null;
      if (query.employeeId) {
        where.employeeId = query.employeeId;
      } else if (
        query.branchId ||
        (query.branchIds && query.branchIds.length > 0) ||
        query.departmentId ||
        (query.departmentIds && query.departmentIds.length > 0) ||
        query.managerEmployeeId
      ) {
        scopedIds = await this.resolveScopedEmployeeIds(tx, query);
        if (scopedIds !== null) {
          if (scopedIds.length === 0) {
            return [];
          }
          where.employeeId = { in: scopedIds };
        } else {
          where.employee = this.buildEmployeeScopeRelationFilter(query);
        }
      }
      const q = normalizeBilingualQuery(query.q);
      if (q && !query.employeeId) {
        const matchedIds = await this.findMatchingEmployeeIds(
          tx,
          query.tenantId,
          q,
        );
        const effectiveIds =
          scopedIds !== null
            ? matchedIds.filter((id) => scopedIds!.includes(id))
            : matchedIds;
        if (effectiveIds.length === 0) {
          return [];
        }
        where.employeeId = { in: effectiveIds };
      }
      if (query.fromDate || query.toDate) {
        where.workDate = {
          ...(query.fromDate ? { gte: query.fromDate } : {}),
          ...(query.toDate ? { lte: query.toDate } : {}),
        };
      }
      const sortField = resolveSortField(
        query.sortBy,
        {
          workDate: 'workDate',
          attendanceMode: 'attendanceMode',
          isLocked: 'isLocked',
        },
        'workDate',
      );
      const sortDir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;
      const rows = await tx.savedDailySchedule.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }],
        take: this.computeSafeLimit(
          query.limit,
          query.forExport ? MAX_EXPORT_QUERY_LIMIT : 100,
          MAX_EXPORT_QUERY_LIMIT,
        ),
      });
      return rows.map((row) => this.mapDailyScheduleRow(row));
    }, query.tenantId);
  }

  async listShiftTemplates(
    tenantId: string,
    branchId?: string,
    options?: Omit<ShiftTemplateListQuery, 'tenantId' | 'branchId'>,
  ): Promise<ShiftScheduleTemplateRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId };
      if (branchId) {
        if (options?.includeTenantDefaults) {
          where.OR = [{ branchId }, { branchId: null }];
        } else {
          where.branchId = branchId;
        }
      } else if (options?.branchIds && options.branchIds.length > 0) {
        if (options?.includeTenantDefaults) {
          where.OR = [
            { branchId: { in: options.branchIds } },
            { branchId: null },
          ];
        } else {
          where.branchId = { in: options.branchIds };
        }
      }
      const q = normalizeBilingualQuery(options?.q);
      if (q) {
        where.shiftName = { contains: q, mode: 'insensitive' };
      }
      const sortField = resolveSortField(
        options?.sortBy,
        {
          priority: 'priority',
          shiftName: 'shiftName',
          startTime: 'startTime',
          graceMinutes: 'graceMinutes',
        },
        'priority',
      );
      const sortDir =
        options?.sortDir === SortDirection.DESC
          ? SortDirection.DESC
          : SortDirection.ASC;
      const rows = await tx.shiftSchedule.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { shiftName: 'asc' }],
        ...(options?.limit !== undefined || options?.forExport
          ? {
              take: this.computeSafeLimit(
                options?.limit,
                options?.forExport ? MAX_EXPORT_QUERY_LIMIT : 100,
                MAX_EXPORT_QUERY_LIMIT,
              ),
            }
          : {}),
      });
      return rows.map((row) => this.mapShiftTemplateRow(row));
    }, tenantId);
  }

  async findShiftTemplateById(
    tenantId: string,
    shiftId: string,
    uow?: UnitOfWork,
  ): Promise<ShiftScheduleTemplateRecord | null> {
    return this.runWithTx(tenantId, uow, async (tx) => {
      const row =
        typeof tx.shiftSchedule.findFirst === 'function'
          ? await tx.shiftSchedule.findFirst({
              where: { tenantId, shiftId },
            })
          : (
              await tx.shiftSchedule.findMany({
                where: { tenantId, shiftId },
                take: 1,
              })
            )[0] ?? null;
      return row ? this.mapShiftTemplateRow(row) : null;
    });
  }

  async createShiftTemplate(
    input: CreateShiftScheduleTemplateInput,
    uow?: UnitOfWork,
  ): Promise<ShiftScheduleTemplateRecord> {
    return this.runWithTx(input.tenantId, uow, async (tx) => {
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
    });
  }

  async findPunchByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<AttendancePunchRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const existing = await tx.attendancePunch.findUnique({
        where: {
          tenantId_idempotencyKey: {
            tenantId,
            idempotencyKey,
          },
        },
      });
      return existing ? this.mapPunchRow(existing) : null;
    }, tenantId);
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

      if (
        typeof input.latitude === 'number' &&
        Number.isFinite(input.latitude) &&
        typeof input.longitude === 'number' &&
        Number.isFinite(input.longitude)
      ) {
        const punchId = String(created.punchId);
        if (typeof tx.$executeRaw === 'function') {
          await tx.$executeRaw`
            UPDATE attendance_punches
            SET geo_point = ST_SetSRID(ST_MakePoint(${input.longitude}::double precision, ${input.latitude}::double precision), 4326)::geography
            WHERE tenant_id = ${input.tenantId}::uuid
              AND punch_id = ${punchId}::uuid
          `;
        } else {
          await tx.$queryRaw`
            UPDATE attendance_punches
            SET geo_point = ST_SetSRID(ST_MakePoint(${input.longitude}::double precision, ${input.latitude}::double precision), 4326)::geography
            WHERE tenant_id = ${input.tenantId}::uuid
              AND punch_id = ${punchId}::uuid
          `;
        }
      }

      return {
        punch: this.mapPunchRow(created),
        deduplicated: false,
      };
    }, input.tenantId);
  }

  /**
   * Finds the latest non-quarantined punch anchored chronologically `<= beforeOrAt` (when provided).
   */
  async findLatestPunch(
    tenantId: string,
    employeeId: string,
    beforeOrAt?: Date,
  ): Promise<AttendancePunchRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = {
        tenantId,
        employeeId,
        fsmState: { not: null },
        ...(beforeOrAt ? { punchedAt: { lte: beforeOrAt } } : {}),
      };
      const row = await tx.attendancePunch.findFirst({
        where,
        orderBy: [{ punchedAt: 'desc' }],
      });
      return row ? this.mapPunchRow(row) : null;
    }, tenantId);
  }

  async findPunchesForDay(
    tenantId: string,
    employeeId: string,
    workDate: Date,
  ): Promise<AttendancePunchRecord[]> {
    const startOfDay = toUtcDayDate(workDate);
    const endOfDay = new Date(startOfDay.getTime() + 86400000 - 1);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.attendancePunch.findMany({
        where: {
          tenantId,
          employeeId,
          punchedAt: { gte: startOfDay, lte: endOfDay },
        },
        orderBy: [{ punchedAt: 'asc' }],
      });
      return rows.map((row) => this.mapPunchRow(row));
    }, tenantId);
  }

  async resolveUserEmployeeScope(
    tenantId: string,
    userId: string,
  ): Promise<UserEmployeeScopeRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const emp = await tx.employee.findFirst({
        where: { tenantId, userId },
        select: { employeeId: true, branchId: true, departmentId: true },
      });
      if (!emp) return null;
      return {
        employeeId: String(emp.employeeId),
        branchId: String(emp.branchId),
        departmentId: emp.departmentId ? String(emp.departmentId) : null,
      };
    }, tenantId);
  }

  async findEmployeeScopeTarget(
    tenantId: string,
    employeeId: string,
  ): Promise<EmployeeScopeTargetRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const emp = await tx.employee.findFirst({
        where: { tenantId, employeeId },
        select: {
          employeeId: true,
          userId: true,
          branchId: true,
          departmentId: true,
          managerId: true,
        },
      });
      if (!emp) return null;
      return {
        employeeId: String(emp.employeeId),
        userId: emp.userId ? String(emp.userId) : null,
        branchId: String(emp.branchId),
        departmentId: String(emp.departmentId),
        managerId: emp.managerId ? String(emp.managerId) : null,
      };
    }, tenantId);
  }

  async findLeaveRequestScopeTarget(
    tenantId: string,
    leaveId: string,
  ): Promise<LeaveRequestScopeTargetRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const leave = await tx.leaveRequest.findFirst({
        where: { tenantId, leaveId },
      });
      if (!leave) return null;

      const employeeId = String(leave.employeeId);
      const emp = await tx.employee.findFirst({
        where: { tenantId, employeeId },
        select: {
          userId: true,
          branchId: true,
          departmentId: true,
          managerId: true,
        },
      });

      const workflow =
        typeof tx.approvalWorkflowInstance?.findFirst === 'function'
          ? await tx.approvalWorkflowInstance.findFirst({
              where: {
                tenantId,
                targetEntityType: 'LeaveRequest',
                targetEntityId: leaveId,
              },
              orderBy: [{ createdAt: 'desc' }],
            })
          : null;

      return {
        leaveId: String(leave.leaveId),
        status: leave.status as LeaveRequestScopeTargetRecord['status'],
        employeeId,
        userId: emp?.userId ? String(emp.userId) : null,
        branchId: emp?.branchId ? String(emp.branchId) : null,
        departmentId: emp?.departmentId ? String(emp.departmentId) : null,
        managerId: emp?.managerId ? String(emp.managerId) : null,
        requesterId: workflow?.requesterId
          ? String(workflow.requesterId)
          : null,
      };
    }, tenantId);
  }

  async findAttendanceExceptionScopeTarget(
    tenantId: string,
    exceptionId: string,
  ): Promise<AttendanceExceptionScopeTargetRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const row =
        typeof tx.attendanceException.findFirst === 'function'
          ? await tx.attendanceException.findFirst({
              where: { tenantId, exceptionId },
            })
          : (
              await tx.attendanceException.findMany({
                where: { tenantId, exceptionId },
                take: 1,
              })
            )[0] ?? null;

      if (!row) return null;

      const employeeId = (row.employeeId as string | null) ?? null;
      const emp = employeeId
        ? await tx.employee.findFirst({
            where: { tenantId, employeeId },
            select: {
              userId: true,
              branchId: true,
              departmentId: true,
              managerId: true,
            },
          })
        : null;

      const details = (row.detailsJson as Record<string, unknown>) ?? {};
      const detailBranchId =
        typeof details.branchId === 'string' ? details.branchId : null;

      return {
        exceptionId: String(row.exceptionId),
        status: String(row.status),
        employeeId,
        userId: emp?.userId ? String(emp.userId) : null,
        branchId: emp?.branchId ? String(emp.branchId) : detailBranchId,
        departmentId: emp?.departmentId ? String(emp.departmentId) : null,
        managerId: emp?.managerId ? String(emp.managerId) : null,
      };
    }, tenantId);
  }

  async listPunches(
    query: PunchListQuery,
  ): Promise<ListEnvelope<AttendancePunchRecord>> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const baseWhere: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) {
        baseWhere.employeeId = query.employeeId;
      } else if (
        query.departmentId ||
        (query.departmentIds && query.departmentIds.length > 0) ||
        query.managerEmployeeId
      ) {
        const scopedIds = await this.resolveScopedEmployeeIds(tx, query);
        if (scopedIds) baseWhere.employeeId = { in: scopedIds };
      }
      if (query.branchId) {
        baseWhere.branchId = query.branchId;
      } else if (query.branchIds && query.branchIds.length > 0) {
        baseWhere.branchId = { in: query.branchIds };
      }
      if (query.source) baseWhere.source = query.source;
      const fromBound = query.dateFrom ?? query.fromDate;
      const toBound = query.dateTo ?? query.toDate;
      if (fromBound || toBound) {
        baseWhere.punchedAt = {
          ...(fromBound ? { gte: fromBound } : {}),
          ...(toBound ? { lte: toBound } : {}),
        };
      }

      const q = normalizeBilingualQuery(query.q);
      if (q) {
        const orClauses: Array<Record<string, unknown>> = [
          { clientRequestId: { contains: q, mode: 'insensitive' } },
        ];
        if (!query.employeeId) {
          const matchedIds = await this.findMatchingEmployeeIds(
            tx,
            query.tenantId,
            q,
          );
          if (matchedIds.length > 0) {
            orClauses.push({ employeeId: { in: matchedIds } });
          }
        }
        baseWhere.AND = [
          ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : []),
          { OR: orClauses },
        ];
      }

      const sortField = resolveSortField(
        query.sortBy,
        {
          punchedAt: 'punchedAt',
          riskScore: 'riskScore',
          source: 'source',
          fsmState: 'fsmState',
        },
        'punchedAt',
      );
      const sortDir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;
      const limit = this.computeSafeLimit(query.limit, 25, 200);
      const where = this.applyCursorWhere(
        baseWhere,
        query.cursor,
        sortField,
        'punchId',
        sortDir,
        sortField === 'punchedAt'
          ? 'date'
          : sortField === 'riskScore'
            ? 'number'
            : 'string',
      );

      const rows = await tx.attendancePunch.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { punchId: sortDir }],
        take: limit + 1,
      });

      const hasNextPage = rows.length > limit;
      const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
      const items = pageRows.map((row) => this.mapPunchRow(row));
      const lastItem = items[items.length - 1];
      const nextCursor =
        hasNextPage && lastItem
          ? encodeCursor({
              id: lastItem.punchId,
              sortVal: this.serializeCursorSortVal(
                lastItem as unknown as Record<string, unknown>,
                sortField,
              ),
            })
          : null;

      let facets: ListEnvelope<AttendancePunchRecord>['facets'];
      if (query.includeFacets) {
        if (typeof tx.attendancePunch.groupBy === 'function') {
          const [sourceGroups, fsmGroups, geoGroups, branchGroups] =
            await Promise.all([
              tx.attendancePunch.groupBy({
                by: ['source'],
                where: baseWhere,
                _count: { _all: true },
              }),
              tx.attendancePunch.groupBy({
                by: ['fsmState'],
                where: baseWhere,
                _count: { _all: true },
              }),
              tx.attendancePunch.groupBy({
                by: ['geofenceValid'],
                where: baseWhere,
                _count: { _all: true },
              }),
              tx.attendancePunch.groupBy({
                by: ['branchId'],
                where: baseWhere,
                _count: { _all: true },
              }),
            ]);
          facets = {
            source: buildFacetBuckets(
              sourceGroups.map((g) => ({
                value: g.source as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
            fsmState: buildFacetBuckets(
              fsmGroups.map((g) => ({
                value: (g.fsmState as string | null) ?? null,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
            geofenceValid: buildFacetBuckets(
              geoGroups.map((g) => ({
                value: String(g.geofenceValid),
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
            branchId: buildFacetBuckets(
              branchGroups.map((g) => ({
                value: g.branchId as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
          };
        } else {
          facets = {
            source: this.bucketInMemory(items.map((i) => i.source)),
            fsmState: this.bucketInMemory(items.map((i) => i.fsmState)),
            geofenceValid: this.bucketInMemory(
              items.map((i) => String(i.geofenceValid)),
            ),
            branchId: this.bucketInMemory(items.map((i) => i.branchId)),
          };
        }
      }

      return {
        items,
        pageInfo: { nextCursor, hasNextPage, limit },
        ...(facets !== undefined ? { facets } : {}),
      };
    }, query.tenantId);
  }

  /**
   * Real PostGIS ST_DWithin + spheroidal SRID 4326 geography ST_Covers geofence check against branches (S5-14).
   * When both center_point and geofence_polygon are null, returns geofenceConfigured: false.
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
          (center_point IS NOT NULL OR geofence_polygon IS NOT NULL) AS geofence_configured,
          COALESCE(
            ST_Distance(
              center_point,
              ST_SetSRID(ST_MakePoint(${query.longitude}::double precision, ${query.latitude}::double precision), 4326)::geography
            ),
            0
          ) AS distance_meters,
          CASE
            WHEN geofence_polygon IS NOT NULL THEN ST_Covers(
              geofence_polygon::geography,
              ST_SetSRID(ST_MakePoint(${query.longitude}::double precision, ${query.latitude}::double precision), 4326)::geography
            )
            WHEN center_point IS NOT NULL THEN ST_DWithin(
              center_point,
              ST_SetSRID(ST_MakePoint(${query.longitude}::double precision, ${query.latitude}::double precision), 4326)::geography,
              COALESCE(${query.radiusOverrideMeters ?? null}::double precision, radius_meters::double precision)
            )
            ELSE false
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
      const geofenceConfigured =
        row.geofence_configured === undefined
          ? true
          : Boolean(row.geofence_configured);
      return {
        branchId: String(row.branch_id),
        withinGeofence: Boolean(row.within_geofence),
        geofenceConfigured,
        distanceMeters:
          Math.round(Number(row.distance_meters ?? 0) * 100) / 100,
        radiusMeters: Number(
          query.radiusOverrideMeters ?? row.radius_meters ?? 150,
        ),
      };
    }, query.tenantId);
  }

  async upsertDailyAttendanceSummary(
    input: UpsertDailyAttendanceSummaryInput,
  ): Promise<DailyAttendanceSummaryRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const workDate = toUtcDayDate(input.workDate);
      const status = input.status ?? 'DRAFT';
      const row = await tx.dailyAttendanceSummary.upsert({
        where: {
          tenantId_employeeId_workDate_version: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            workDate,
            version: 1,
          },
        },
        create: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          workDate,
          version: 1,
          status,
          attendanceMode: input.attendanceMode,
          scanCount: input.scanCount,
          presentDayFraction: input.presentDayFraction,
          halfDayFlag: input.halfDayFlag,
          workedMinutes: input.workedMinutes,
          dayNormalMinutes: input.dayNormalMinutes,
          night2205NormalMinutes: input.night2205NormalMinutes,
          dayOtMinutes: input.dayOtMinutes,
          nightOt2205Minutes: input.nightOt2205Minutes,
          anomaliesJson: input.anomaliesJson ?? null,
        },
        update: {
          status,
          attendanceMode: input.attendanceMode,
          scanCount: input.scanCount,
          presentDayFraction: input.presentDayFraction,
          halfDayFlag: input.halfDayFlag,
          workedMinutes: input.workedMinutes,
          dayNormalMinutes: input.dayNormalMinutes,
          night2205NormalMinutes: input.night2205NormalMinutes,
          dayOtMinutes: input.dayOtMinutes,
          nightOt2205Minutes: input.nightOt2205Minutes,
          anomaliesJson: input.anomaliesJson ?? null,
        },
      });
      const empMap = await this.loadEmployeeNamesMap(tx, input.tenantId, [
        input.employeeId,
      ]);
      return this.mapSummaryRow(row, empMap.get(input.employeeId));
    }, input.tenantId);
  }

  async createAttendanceException(
    input: CreateAttendanceExceptionInput,
  ): Promise<AttendanceExceptionRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const workDate = toUtcDayDate(input.workDate);
      const row = await tx.attendanceException.create({
        data: {
          tenantId: input.tenantId,
          employeeId: input.employeeId ?? null,
          rawLogId: input.rawLogId ?? null,
          workDate,
          exceptionType: input.exceptionType,
          detailsJson: input.detailsJson,
          status: 'OPEN',
        },
      });
      const empMap = input.employeeId
        ? await this.loadEmployeeNamesMap(tx, input.tenantId, [
            input.employeeId,
          ])
        : new Map<string, EmployeeNameFields>();
      return this.mapExceptionRow(
        row,
        input.employeeId ? empMap.get(input.employeeId) : undefined,
      );
    }, input.tenantId);
  }

  /**
   * Atomically resolves an OPEN attendance exception (`APPROVE` | `REJECT`),
   * un-quarantining or excluding the associated punch, recomputing `DailyAttendanceSummary`
   * ONLY if `lockedByCycleId === null` (else creating a forward-only `PayrollAdjustment`
   * tagged `LATE_ATTENDANCE_POST_CUTOFF` per D6/D19), and appending an immutable `WormAuditLog` entry.
   */
  async resolveAttendanceExceptionAtomic(
    input: ResolveAttendanceExceptionInput,
  ): Promise<ResolveAttendanceExceptionResult> {
    const res = await this.tenantPrisma.runInTenantTransaction(
      (rawTx) => this.resolveAttendanceExceptionWithTx(rawTx as TxLike, input),
      input.tenantId,
    );
    return {
      exception: res.exception,
      summary: res.summary,
      auditAction: res.auditAction,
    };
  }

  async resolveAttendanceExceptionInUow(
    uow: UnitOfWork,
    input: ResolveExceptionInUowInput,
  ): Promise<ResolveExceptionInUowResult> {
    const tx = unwrapUnitOfWork<TxLike>(uow, input.tenantId);
    return this.resolveAttendanceExceptionWithTx(tx, input);
  }

  private async resolveAttendanceExceptionWithTx(
    tx: TxLike,
    input: ResolveExceptionInUowInput,
  ): Promise<ResolveExceptionInUowResult> {
    const existing =
      typeof tx.attendanceException.findFirst === 'function'
        ? await tx.attendanceException.findFirst({
            where: {
              tenantId: input.tenantId,
              exceptionId: input.exceptionId,
            },
          })
        : (
            await tx.attendanceException.findMany({
              where: {
                tenantId: input.tenantId,
                exceptionId: input.exceptionId,
              },
              take: 1,
            })
          )[0] ?? null;

    if (!existing) {
      throw new Error(`EXCEPTION_NOT_FOUND:${input.exceptionId}`);
    }
    if (String(existing.status) !== 'OPEN') {
      throw new Error(`EXCEPTION_INVALID_STATUS:${String(existing.status)}`);
    }

    const employeeId = (existing.employeeId as string | null) ?? null;
    const emp = employeeId
      ? await tx.employee.findFirst({
          where: { tenantId: input.tenantId, employeeId },
          select: {
            userId: true,
            employeeCode: true,
            fullNameEn: true,
            fullNameKh: true,
          },
        })
      : null;

    if (
      !input.soloOwnerOverride &&
      uuidsEqualCaseInsensitive(emp?.userId, input.actorUserId)
    ) {
      throw new Error(
        'FOUR_EYES_VIOLATION:Employees cannot resolve their own attendance exceptions.',
      );
    }

    const nextStatus = input.action === 'APPROVE' ? 'APPROVED' : 'REJECTED';
    const resolvedAtIso = new Date().toISOString();
    const prevDetails =
      (existing.detailsJson as Record<string, unknown>) ?? {};
    const updatedDetails: Record<string, unknown> = {
      ...prevDetails,
      resolution: {
        action: input.action,
        resolutionNote: input.resolutionNote,
        resolvedByUserId: input.actorUserId,
        resolvedAt: resolvedAtIso,
        ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      },
    };

    if (typeof tx.attendanceException.updateMany === 'function') {
      const claimed = await tx.attendanceException.updateMany({
        where: {
          tenantId: input.tenantId,
          exceptionId: input.exceptionId,
          status: 'OPEN',
        },
        data: {
          status: nextStatus,
          detailsJson: updatedDetails,
          ...(input.workflowId ? { approvalWorkflowId: input.workflowId } : {}),
        },
      });
      if (claimed.count === 0) {
        throw new Error('EXCEPTION_INVALID_STATUS:CONCURRENT_CLAIM_FAILED');
      }
    } else if (typeof tx.attendanceException.update === 'function') {
      await tx.attendanceException.update({
        where: {
          tenantId: input.tenantId,
          exceptionId: input.exceptionId,
        },
        data: {
          status: nextStatus,
          detailsJson: updatedDetails,
          ...(input.workflowId ? { approvalWorkflowId: input.workflowId } : {}),
        },
      });
    }

    const punchId =
      typeof prevDetails.punchId === 'string' ? prevDetails.punchId : null;
    const suggestedFsmState =
      typeof prevDetails.nextFsmState === 'string'
        ? (prevDetails.nextFsmState as FsmStateKey)
        : 'CHECKED_IN';

    if (
      punchId &&
      input.action === 'APPROVE' &&
      typeof tx.attendancePunch.update === 'function'
    ) {
      await tx.attendancePunch.update({
        where: { tenantId: input.tenantId, punchId },
        data: {
          fsmState: suggestedFsmState,
        },
      });
    }

    let updatedSummary: DailyAttendanceSummaryRecord | null = null;
    let postCutoffAdjustmentCreated = false;
    let adjustmentId: string | null = null;
    let lockedByCycleId: string | null = null;
    const workDate = toUtcDayDate(new Date(existing.workDate as string | Date));

    if (employeeId) {
      const startOfDay = workDate;
      const endOfDay = new Date(startOfDay.getTime() + 86400000 - 1);

      const dayPunchRows = await tx.attendancePunch.findMany({
        where: {
          tenantId: input.tenantId,
          employeeId,
          punchedAt: { gte: startOfDay, lte: endOfDay },
        },
        orderBy: [{ punchedAt: 'asc' }],
      });

      const dayExceptionRows = await tx.attendanceException.findMany({
        where: {
          tenantId: input.tenantId,
          employeeId,
          workDate,
        },
      });

      const blockedPunchIds = new Set<string>();
      const approvedPunchIds = new Set<string>();
      for (const exRow of dayExceptionRows) {
        const exId = String(exRow.exceptionId);
        const exStatus =
          exId === input.exceptionId ? nextStatus : String(exRow.status);
        const exType = String(exRow.exceptionType);
        const exDetails =
          (exRow.detailsJson as Record<string, unknown>) ?? {};
        const exPunchId =
          typeof exDetails.punchId === 'string' ? exDetails.punchId : null;
        if (!exPunchId) continue;

        if (exStatus === 'REJECTED') {
          blockedPunchIds.add(exPunchId);
        } else if (
          exStatus === 'OPEN' &&
          (Boolean(exDetails.quarantined) ||
            QUARANTINE_EXCEPTION_TYPES.has(exType))
        ) {
          blockedPunchIds.add(exPunchId);
        } else if (exStatus === 'APPROVED') {
          approvedPunchIds.add(exPunchId);
        }
      }

      const eligiblePunches = dayPunchRows
        .map((r) => this.mapPunchRow(r))
        .filter((p) => {
          if (blockedPunchIds.has(p.punchId)) return false;
          if (approvedPunchIds.has(p.punchId)) return true;
          return !(p.riskScore >= 40 && p.fsmState === null);
        });

      const schedRow = await tx.savedDailySchedule.findUnique({
        where: {
          tenantId_employeeId_workDate: {
            tenantId: input.tenantId,
            employeeId,
            workDate,
          },
        },
      });
      const attendanceMode =
        (schedRow?.attendanceMode as DailyAttendanceSummaryRecord['attendanceMode']) ??
        'FIXED_SHIFT';

      const scanCount = eligiblePunches.length;
      let presentFractionNum = 0;
      let workedMinutes = 0;
      if (attendanceMode === 'SINGLE_SCAN_PRESENCE') {
        presentFractionNum = scanCount >= 1 ? 1 : 0;
        workedMinutes = scanCount >= 1 ? 480 : 0;
      } else if (attendanceMode === 'EXEMPT_AUTO_PRESENT') {
        presentFractionNum = 1;
        workedMinutes = 480;
      } else {
        if (scanCount === 1) {
          presentFractionNum = 0.5;
          workedMinutes = 0;
        } else if (scanCount >= 2) {
          presentFractionNum = 1;
          workedMinutes = Math.max(
            0,
            Math.round(
              (eligiblePunches[scanCount - 1].punchedAt.getTime() -
                eligiblePunches[0].punchedAt.getTime()) /
                60000,
            ),
          );
        }
      }

      // D6/D19 Payroll Cutoff Guard: NEVER mutate a locked DailyAttendanceSummary!
      const existingSummaries =
        typeof tx.dailyAttendanceSummary.findMany === 'function'
          ? await tx.dailyAttendanceSummary.findMany({
              where: {
                tenantId: input.tenantId,
                employeeId,
                workDate,
              },
            })
          : [];
      const lockedSummary = existingSummaries.find(
        (s) =>
          s.lockedByCycleId !== null &&
          s.lockedByCycleId !== undefined &&
          String(s.lockedByCycleId).trim().length > 0,
      );

      if (lockedSummary) {
        lockedByCycleId = String(lockedSummary.lockedByCycleId);
        if (input.action === 'APPROVE') {
          const targetCycleId = await this.findNextOpenPayrollCycleId(
            tx,
            input.tenantId,
            lockedByCycleId,
          );
          if (tx.payrollAdjustment) {
            const adj = await tx.payrollAdjustment.create({
              data: {
                tenantId: input.tenantId,
                employeeId,
                originCycleId: lockedByCycleId,
                targetCycleId,
                componentCode: 'LATE_ATTENDANCE_POST_CUTOFF',
                deltaAmountKhr: '0',
                sourceType: 'LATE_ATTENDANCE_POST_CUTOFF',
                status: 'PENDING',
                approvalWorkflowId: input.workflowId ?? null,
                diffJson: {
                  exceptionId: input.exceptionId,
                  exceptionType: String(existing.exceptionType),
                  workDate: workDate.toISOString().slice(0, 10),
                  punchId,
                  computedScanCount: scanCount,
                  computedPresentDayFraction: presentFractionNum.toFixed(2),
                  computedWorkedMinutes: workedMinutes,
                  resolvedByUserId: input.actorUserId,
                  note: 'Attendance exception approved after payroll cutoff — forward-only adjustment (D6/D19).',
                },
              },
            });
            adjustmentId = adj?.adjustmentId ? String(adj.adjustmentId) : null;
          }
          postCutoffAdjustmentCreated = true;

          await tx.wormAuditLog.create({
            data: {
              tenantId: input.tenantId,
              actorUserId: input.actorUserId,
              actorKind: 'HUMAN',
              workflowId: input.workflowId ?? null,
              action: 'ATTENDANCE_POST_CUTOFF_ADJUSTMENT_CREATED',
              entityType: 'PayrollAdjustment',
              entityId: adjustmentId ?? input.exceptionId,
              isStatutoryOverride: false,
              summaryEn: `Created forward-only LATE_ATTENDANCE_POST_CUTOFF payroll adjustment for locked cycle ${lockedByCycleId}.`,
              summaryKh: `បានបង្កើតការកែតម្រូវប្រាក់ខែក្រោយកាលកំណត់ LATE_ATTENDANCE_POST_CUTOFF សម្រាប់វដ្តប្រាក់ខែដែលបានចាក់សោ។`,
              beforeAfterJson: {
                exceptionId: input.exceptionId,
                originCycleId: lockedByCycleId,
                targetCycleId,
                adjustmentId,
                workDate: workDate.toISOString().slice(0, 10),
              },
            },
          });
        }
      } else {
        const summaryStatus =
          scanCount > 0
            ? 'DRAFT'
            : blockedPunchIds.size > 0
              ? 'QUARANTINED'
              : 'DRAFT';

        const summaryRow = await tx.dailyAttendanceSummary.upsert({
          where: {
            tenantId_employeeId_workDate_version: {
              tenantId: input.tenantId,
              employeeId,
              workDate,
              version: 1,
            },
          },
          create: {
            tenantId: input.tenantId,
            employeeId,
            workDate,
            version: 1,
            status: summaryStatus,
            attendanceMode,
            scanCount,
            presentDayFraction: presentFractionNum.toFixed(2),
            halfDayFlag: presentFractionNum === 0.5,
            workedMinutes,
            dayNormalMinutes: Math.min(workedMinutes, 480),
            night2205NormalMinutes: 0,
            dayOtMinutes: Math.max(0, workedMinutes - 480),
            nightOt2205Minutes: 0,
            anomaliesJson: {
              resolvedExceptionId: input.exceptionId,
              resolutionAction: input.action,
            },
          },
          update: {
            status: summaryStatus,
            attendanceMode,
            scanCount,
            presentDayFraction: presentFractionNum.toFixed(2),
            halfDayFlag: presentFractionNum === 0.5,
            workedMinutes,
            dayNormalMinutes: Math.min(workedMinutes, 480),
            dayOtMinutes: Math.max(0, workedMinutes - 480),
            anomaliesJson: {
              resolvedExceptionId: input.exceptionId,
              resolutionAction: input.action,
            },
          },
        });

        const empNames: EmployeeNameFields | undefined = emp
          ? {
              employeeCode: emp.employeeCode ? String(emp.employeeCode) : null,
              fullNameEn: emp.fullNameEn ? String(emp.fullNameEn) : null,
              fullNameKh: emp.fullNameKh ? String(emp.fullNameKh) : null,
            }
          : undefined;
        updatedSummary = this.mapSummaryRow(summaryRow, empNames);
      }
    }

    const auditAction =
      input.action === 'APPROVE'
        ? 'ATTENDANCE_EXCEPTION_APPROVED'
        : 'ATTENDANCE_EXCEPTION_REJECTED';

    await tx.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        workflowId: input.workflowId ?? null,
        action: auditAction,
        entityType: 'AttendanceException',
        entityId: input.exceptionId,
        isStatutoryOverride: false,
        summaryEn: `${input.action === 'APPROVE' ? 'Approved' : 'Rejected'} attendance exception ${input.exceptionId} (${String(existing.exceptionType)}).`,
        summaryKh: `បានដោះស្រាយករណីលើកលែងវត្តមាន ${input.exceptionId} (${nextStatus})។`,
        beforeAfterJson: {
          before: { status: 'OPEN' },
          after: {
            status: nextStatus,
            action: input.action,
            resolutionNote: input.resolutionNote,
            punchId,
            presentDayFraction: updatedSummary?.presentDayFraction ?? null,
            postCutoffAdjustmentCreated,
            adjustmentId,
            lockedByCycleId,
          },
        },
      },
    });

    const empNames: EmployeeNameFields | undefined = emp
      ? {
          employeeCode: emp.employeeCode ? String(emp.employeeCode) : null,
          fullNameEn: emp.fullNameEn ? String(emp.fullNameEn) : null,
          fullNameKh: emp.fullNameKh ? String(emp.fullNameKh) : null,
        }
      : undefined;

    return {
      exception: this.mapExceptionRow(
        {
          ...existing,
          status: nextStatus,
          detailsJson: updatedDetails,
        },
        empNames,
      ),
      summary: updatedSummary,
      auditAction,
      postCutoffAdjustmentCreated,
      adjustmentId,
      lockedByCycleId,
    };
  }

  async listSummaries(
    query: SummaryListQuery,
  ): Promise<ListEnvelope<DailyAttendanceSummaryRecord>> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const baseWhere: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) {
        baseWhere.employeeId = query.employeeId;
      } else if (
        query.branchId ||
        (query.branchIds && query.branchIds.length > 0) ||
        query.departmentId ||
        (query.departmentIds && query.departmentIds.length > 0) ||
        query.managerEmployeeId
      ) {
        const scopedIds = await this.resolveScopedEmployeeIds(tx, query);
        if (scopedIds) baseWhere.employeeId = { in: scopedIds };
      }
      if (query.status) baseWhere.status = query.status;
      const fromBound = query.dateFrom ?? query.fromDate;
      const toBound = query.dateTo ?? query.toDate;
      if (fromBound || toBound) {
        baseWhere.workDate = {
          ...(fromBound ? { gte: fromBound } : {}),
          ...(toBound ? { lte: toBound } : {}),
        };
      }

      const q = normalizeBilingualQuery(query.q);
      if (q) {
        const orClauses: Array<Record<string, unknown>> = [
          { status: { contains: q, mode: 'insensitive' } },
        ];
        if (!query.employeeId) {
          const matchedIds = await this.findMatchingEmployeeIds(
            tx,
            query.tenantId,
            q,
          );
          if (matchedIds.length > 0) {
            orClauses.push({ employeeId: { in: matchedIds } });
          }
        }
        baseWhere.AND = [
          ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : []),
          { OR: orClauses },
        ];
      }

      const sortField = resolveSortField(
        query.sortBy,
        {
          workDate: 'workDate',
          status: 'status',
          attendanceMode: 'attendanceMode',
          workedMinutes: 'workedMinutes',
          lateMinutes: 'lateMinutes',
        },
        'workDate',
      );
      const sortDir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;
      const limit = this.computeSafeLimit(query.limit, 25, 200);
      const where = this.applyCursorWhere(
        baseWhere,
        query.cursor,
        sortField,
        'summaryId',
        sortDir,
        sortField === 'workDate'
          ? 'date'
          : sortField === 'workedMinutes' || sortField === 'lateMinutes'
            ? 'number'
            : 'string',
      );

      const rows = await tx.dailyAttendanceSummary.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { summaryId: sortDir }],
        take: limit + 1,
      });

      const hasNextPage = rows.length > limit;
      const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
      const employeeIds = pageRows
        .map((r) => (r.employeeId ? String(r.employeeId) : ''))
        .filter(Boolean);
      const empMap = await this.loadEmployeeNamesMap(
        tx,
        query.tenantId,
        employeeIds,
      );
      const items = pageRows.map((row) =>
        this.mapSummaryRow(row, empMap.get(String(row.employeeId))),
      );
      const lastItem = items[items.length - 1];
      const nextCursor =
        hasNextPage && lastItem
          ? encodeCursor({
              id: lastItem.summaryId,
              sortVal: this.serializeCursorSortVal(
                lastItem as unknown as Record<string, unknown>,
                sortField,
              ),
            })
          : null;

      let facets: ListEnvelope<DailyAttendanceSummaryRecord>['facets'];
      if (query.includeFacets) {
        if (typeof tx.dailyAttendanceSummary.groupBy === 'function') {
          const [statusGroups, modeGroups] = await Promise.all([
            tx.dailyAttendanceSummary.groupBy({
              by: ['status'],
              where: baseWhere,
              _count: { _all: true },
            }),
            tx.dailyAttendanceSummary.groupBy({
              by: ['attendanceMode'],
              where: baseWhere,
              _count: { _all: true },
            }),
          ]);
          facets = {
            status: buildFacetBuckets(
              statusGroups.map((g) => ({
                value: g.status as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
            attendanceMode: buildFacetBuckets(
              modeGroups.map((g) => ({
                value: g.attendanceMode as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
          };
        } else {
          facets = {
            status: this.bucketInMemory(items.map((i) => i.status)),
            attendanceMode: this.bucketInMemory(
              items.map((i) => i.attendanceMode),
            ),
          };
        }
      }

      return {
        items,
        pageInfo: { nextCursor, hasNextPage, limit },
        ...(facets !== undefined ? { facets } : {}),
      };
    }, query.tenantId);
  }

  async listExceptions(
    query: ExceptionListQuery,
  ): Promise<ListEnvelope<AttendanceExceptionRecord>> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const baseWhere: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) {
        baseWhere.employeeId = query.employeeId;
      } else if (
        query.branchId ||
        (query.branchIds && query.branchIds.length > 0) ||
        query.departmentId ||
        (query.departmentIds && query.departmentIds.length > 0) ||
        query.managerEmployeeId
      ) {
        const scopedIds = await this.resolveScopedEmployeeIds(tx, query);
        if (scopedIds) baseWhere.employeeId = { in: scopedIds };
      }
      if (query.status) baseWhere.status = query.status;
      if (query.exceptionType) baseWhere.exceptionType = query.exceptionType;
      const fromBound = query.dateFrom ?? query.fromDate;
      const toBound = query.dateTo ?? query.toDate;
      if (fromBound || toBound) {
        baseWhere.workDate = {
          ...(fromBound ? { gte: fromBound } : {}),
          ...(toBound ? { lte: toBound } : {}),
        };
      }

      const q = normalizeBilingualQuery(query.q);
      if (q) {
        const orClauses: Array<Record<string, unknown>> = [
          { exceptionType: { contains: q, mode: 'insensitive' } },
          { status: { contains: q, mode: 'insensitive' } },
        ];
        if (!query.employeeId) {
          const matchedIds = await this.findMatchingEmployeeIds(
            tx,
            query.tenantId,
            q,
          );
          if (matchedIds.length > 0) {
            orClauses.push({ employeeId: { in: matchedIds } });
          }
        }
        baseWhere.AND = [
          ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : []),
          { OR: orClauses },
        ];
      }

      const sortField = resolveSortField(
        query.sortBy,
        {
          createdAt: 'createdAt',
          workDate: 'workDate',
          status: 'status',
          exceptionType: 'exceptionType',
        },
        'createdAt',
      );
      const sortDir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;
      const limit = this.computeSafeLimit(query.limit, 25, 200);
      const where = this.applyCursorWhere(
        baseWhere,
        query.cursor,
        sortField,
        'exceptionId',
        sortDir,
        sortField === 'createdAt' || sortField === 'workDate'
          ? 'date'
          : 'string',
      );

      const rows = await tx.attendanceException.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { exceptionId: sortDir }],
        take: limit + 1,
      });

      const hasNextPage = rows.length > limit;
      const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
      const employeeIds = pageRows
        .map((r) => (r.employeeId ? String(r.employeeId) : ''))
        .filter(Boolean);
      const empMap = await this.loadEmployeeNamesMap(
        tx,
        query.tenantId,
        employeeIds,
      );
      const items = pageRows.map((row) =>
        this.mapExceptionRow(
          row,
          row.employeeId ? empMap.get(String(row.employeeId)) : undefined,
        ),
      );
      const lastItem = items[items.length - 1];
      const nextCursor =
        hasNextPage && lastItem
          ? encodeCursor({
              id: lastItem.exceptionId,
              sortVal: this.serializeCursorSortVal(
                lastItem as unknown as Record<string, unknown>,
                sortField,
              ),
            })
          : null;

      let facets: ListEnvelope<AttendanceExceptionRecord>['facets'];
      if (query.includeFacets) {
        if (typeof tx.attendanceException.groupBy === 'function') {
          const [statusGroups, typeGroups] = await Promise.all([
            tx.attendanceException.groupBy({
              by: ['status'],
              where: baseWhere,
              _count: { _all: true },
            }),
            tx.attendanceException.groupBy({
              by: ['exceptionType'],
              where: baseWhere,
              _count: { _all: true },
            }),
          ]);
          facets = {
            status: buildFacetBuckets(
              statusGroups.map((g) => ({
                value: g.status as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
            exceptionType: buildFacetBuckets(
              typeGroups.map((g) => ({
                value: g.exceptionType as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
          };
        } else {
          facets = {
            status: this.bucketInMemory(items.map((i) => i.status)),
            exceptionType: this.bucketInMemory(
              items.map((i) => i.exceptionType),
            ),
          };
        }
      }

      return {
        items,
        pageInfo: { nextCursor, hasNextPage, limit },
        ...(facets !== undefined ? { facets } : {}),
      };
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
    let parsedDays: Decimal;
    try {
      parsedDays = new Decimal(input.daysToDeduct);
    } catch {
      throw new Error(`INVALID_LEAVE_DEDUCTION:${input.daysToDeduct}`);
    }
    if (!parsedDays.isFinite() || parsedDays.lte(0) || parsedDays.gt(366)) {
      throw new Error(`INVALID_LEAVE_DEDUCTION:${input.daysToDeduct}`);
    }
    const normalizedDays = parsedDays.toFixed(2);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
        UPDATE leave_balances
        SET
          used_days = used_days + ${normalizedDays}::numeric,
          updated_at = NOW()
        WHERE tenant_id = ${input.tenantId}::uuid
          AND employee_id = ${input.employeeId}::uuid
          AND leave_type_id = ${input.leaveTypeId}::uuid
          AND year = ${input.year}::int
          AND (opening_days + accrued_days + carried_days - used_days) >= ${normalizedDays}::numeric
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

  async listLeaveTypes(
    tenantId: string,
    options?: Omit<LeaveTypeListQuery, 'tenantId'>,
  ): Promise<LeaveTypeRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const where: Record<string, unknown> = { tenantId };
      const q = normalizeBilingualQuery(options?.q);
      if (q) {
        where.OR = [
          { code: { contains: q, mode: 'insensitive' } },
          { nameEn: { contains: q, mode: 'insensitive' } },
          { nameKh: { contains: q, mode: 'insensitive' } },
        ];
      }
      const sortField = resolveSortField(
        options?.sortBy,
        {
          code: 'code',
          nameEn: 'nameEn',
          nameKh: 'nameKh',
          annualQuotaDays: 'annualQuotaDays',
        },
        'code',
      );
      const sortDir =
        options?.sortDir === SortDirection.DESC
          ? SortDirection.DESC
          : SortDirection.ASC;
      const rows = await tx.leaveType.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }],
        ...(options?.limit !== undefined
          ? { take: this.computeSafeLimit(options.limit, 100, 500) }
          : {}),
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
      if (query.employeeId) {
        where.employeeId = query.employeeId;
      } else if (
        query.branchId ||
        (query.branchIds && query.branchIds.length > 0) ||
        query.departmentId ||
        (query.departmentIds && query.departmentIds.length > 0) ||
        query.managerEmployeeId
      ) {
        where.employee = this.buildEmployeeScopeRelationFilter(query);
      }
      if (query.leaveTypeId) where.leaveTypeId = query.leaveTypeId;
      if (query.year) where.year = query.year;
      const q = normalizeBilingualQuery(query.q);
      if (q) {
        where.OR = [
          {
            employee: {
              tenantId: query.tenantId,
              OR: [
                { fullNameEn: { contains: q, mode: 'insensitive' } },
                { fullNameKh: { contains: q, mode: 'insensitive' } },
                { employeeCode: { contains: q, mode: 'insensitive' } },
              ],
            },
          },
          {
            leaveType: {
              tenantId: query.tenantId,
              OR: [
                { code: { contains: q, mode: 'insensitive' } },
                { nameEn: { contains: q, mode: 'insensitive' } },
                { nameKh: { contains: q, mode: 'insensitive' } },
              ],
            },
          },
        ];
      }

      const sortField = resolveSortField(
        query.sortBy,
        {
          year: 'year',
          usedDays: 'usedDays',
          openingDays: 'openingDays',
          accruedDays: 'accruedDays',
        },
        'year',
      );
      const sortDir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;

      const rows = await tx.leaveBalance.findMany({
        where,
        include: {
          leaveType: {
            select: { code: true, nameEn: true, nameKh: true },
          },
          employee: {
            select: { employeeCode: true, fullNameEn: true, fullNameKh: true },
          },
        },
        orderBy: [{ [sortField]: sortDir }],
        ...(query.limit !== undefined || query.forExport
          ? {
              take: this.computeSafeLimit(
                query.limit,
                query.forExport ? MAX_EXPORT_QUERY_LIMIT : 100,
                MAX_EXPORT_QUERY_LIMIT,
              ),
            }
          : {}),
      });

      return rows.map((row) => {
        const opening = new Decimal(String(row.openingDays ?? '0'));
        const accrued = new Decimal(String(row.accruedDays ?? '0'));
        const carried = new Decimal(String(row.carriedDays ?? '0'));
        const used = new Decimal(String(row.usedDays ?? '0'));
        const remaining = opening.plus(accrued).plus(carried).minus(used);
        const leaveType = row.leaveType as Record<string, unknown> | undefined;
        const employee = row.employee as Record<string, unknown> | undefined;
        return {
          balanceId: String(row.balanceId),
          tenantId: String(row.tenantId),
          employeeId: String(row.employeeId),
          employeeCode: employee?.employeeCode
            ? String(employee.employeeCode)
            : null,
          employeeNameEn: employee?.fullNameEn
            ? String(employee.fullNameEn)
            : null,
          employeeNameKh: employee?.fullNameKh
            ? String(employee.fullNameKh)
            : null,
          leaveTypeId: String(row.leaveTypeId),
          leaveTypeCode: leaveType?.code ? String(leaveType.code) : null,
          leaveTypeNameEn: leaveType?.nameEn ? String(leaveType.nameEn) : null,
          leaveTypeNameKh: leaveType?.nameKh ? String(leaveType.nameKh) : null,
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
  ): Promise<ListEnvelope<LeaveRequestRecord>> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const baseWhere: Record<string, unknown> = { tenantId: query.tenantId };
      if (query.employeeId) {
        baseWhere.employeeId = query.employeeId;
      } else if (
        query.branchId ||
        (query.branchIds && query.branchIds.length > 0) ||
        query.departmentId ||
        (query.departmentIds && query.departmentIds.length > 0) ||
        query.managerEmployeeId
      ) {
        baseWhere.employee = this.buildEmployeeScopeRelationFilter(query);
      }
      if (query.status) baseWhere.status = query.status;
      if (query.leaveType) baseWhere.leaveType = query.leaveType;
      const fromBound = query.dateFrom ?? query.fromDate;
      const toBound = query.dateTo ?? query.toDate;
      if (fromBound || toBound) {
        baseWhere.startDate = {
          ...(fromBound ? { gte: fromBound } : {}),
          ...(toBound ? { lte: toBound } : {}),
        };
      }

      const q = normalizeBilingualQuery(query.q);
      if (q) {
        const orClauses: Array<Record<string, unknown>> = [
          { leaveType: { contains: q, mode: 'insensitive' } },
          { reason: { contains: q, mode: 'insensitive' } },
        ];
        if (!query.employeeId) {
          const matchedIds = await this.findMatchingEmployeeIds(
            tx,
            query.tenantId,
            q,
          );
          if (matchedIds.length > 0) {
            orClauses.push({ employeeId: { in: matchedIds } });
          }
        }
        baseWhere.AND = [
          ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : []),
          { OR: orClauses },
        ];
      }

      const sortField = resolveSortField(
        query.sortBy,
        {
          createdAt: 'createdAt',
          startDate: 'startDate',
          endDate: 'endDate',
          status: 'status',
          leaveType: 'leaveType',
          totalDays: 'totalDays',
        },
        'createdAt',
      );
      const sortDir =
        query.sortDir === SortDirection.ASC
          ? SortDirection.ASC
          : SortDirection.DESC;
      const limit = this.computeSafeLimit(query.limit, 25, 200);
      const where = this.applyCursorWhere(
        baseWhere,
        query.cursor,
        sortField,
        'leaveId',
        sortDir,
        sortField === 'createdAt' ||
          sortField === 'startDate' ||
          sortField === 'endDate'
          ? 'date'
          : 'string',
      );

      const rows = await tx.leaveRequest.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { leaveId: sortDir }],
        take: limit + 1,
      });

      const hasNextPage = rows.length > limit;
      const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
      const approvalStepsByLeaveId = await this.hydrateLeaveApprovalSteps(
        tx,
        query.tenantId,
        pageRows.map((row) => String(row.leaveId)),
      );
      const items = pageRows.map((row) => {
        const mapped = this.mapLeaveRequestRow(row);
        const steps = approvalStepsByLeaveId.get(mapped.leaveId);
        return steps && steps.length > 0
          ? ({ ...mapped, approvalSteps: steps } as LeaveRequestRecord)
          : mapped;
      });
      const lastItem = items[items.length - 1];
      const nextCursor =
        hasNextPage && lastItem
          ? encodeCursor({
              id: lastItem.leaveId,
              sortVal: this.serializeCursorSortVal(
                lastItem as unknown as Record<string, unknown>,
                sortField,
              ),
            })
          : null;

      let facets: ListEnvelope<LeaveRequestRecord>['facets'];
      if (query.includeFacets) {
        if (typeof tx.leaveRequest.groupBy === 'function') {
          const [statusGroups, typeGroups] = await Promise.all([
            tx.leaveRequest.groupBy({
              by: ['status'],
              where: baseWhere,
              _count: { _all: true },
            }),
            tx.leaveRequest.groupBy({
              by: ['leaveType'],
              where: baseWhere,
              _count: { _all: true },
            }),
          ]);
          facets = {
            status: buildFacetBuckets(
              statusGroups.map((g) => ({
                value: g.status as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
            leaveType: buildFacetBuckets(
              typeGroups.map((g) => ({
                value: g.leaveType as string,
                count: Number((g._count as { _all?: number })?._all ?? 0),
              })),
            ),
          };
        } else {
          facets = {
            status: this.bucketInMemory(items.map((i) => i.status)),
            leaveType: this.bucketInMemory(items.map((i) => i.leaveType)),
          };
        }
      }

      return {
        items,
        pageInfo: { nextCursor, hasNextPage, limit },
        ...(facets !== undefined ? { facets } : {}),
      };
    }, query.tenantId);
  }

  async createLeaveRequest(
    input: CreateLeaveRequestInput,
  ): Promise<LeaveRequestRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      let resolvedLeaveTypeId = input.leaveTypeId ?? null;
      if (!resolvedLeaveTypeId && typeof tx.leaveType?.findFirst === 'function') {
        const code = normalizeLeaveCode(input.leaveType);
        const lt = await tx.leaveType.findFirst({
          where: {
            tenantId: input.tenantId,
            code: { in: [code, input.leaveType.trim().toUpperCase()] },
          },
          select: { leaveTypeId: true },
        });
        if (lt?.leaveTypeId) {
          resolvedLeaveTypeId = String(lt.leaveTypeId);
        }
      }

      let created: Record<string, unknown>;
      try {
        created = await tx.leaveRequest.create({
          data: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            leaveTypeId: resolvedLeaveTypeId,
            leaveType: input.leaveType,
            startDate: input.startDate,
            endDate: input.endDate,
            totalDays: input.totalDays,
            sickMonthTier: input.sickMonthTier ?? null,
            status: 'PENDING',
            reason: input.reason ?? null,
          },
        });
      } catch (err) {
        if (isPostgresGistExclusionError(err)) {
          throw new Error('LEAVE_OVERLAP_CONFLICT:GIST_EXCLUSION_23P01');
        }
        throw err;
      }

      if (tx.approvalWorkflowInstance || typeof input.startWorkflow === 'function') {
        const leaveId = String(created.leaveId);
        const emp = await tx.employee.findFirst({
          where: { tenantId: input.tenantId, employeeId: input.employeeId },
          select: { userId: true, branchId: true, departmentId: true },
        });
        const subjectUserId =
          emp?.userId && String(emp.userId).trim().length > 0
            ? String(emp.userId).trim()
            : null;
        const branchId = emp?.branchId ? String(emp.branchId) : null;
        const departmentId = emp?.departmentId ? String(emp.departmentId) : null;
        // W1-DB-04: Never write employeeId into approval_workflow_instances.requester_id;
        // only persist a verified UserAccount.userId.
        const resolvedRequesterUserId =
          (typeof input.actorUserId === 'string' &&
          input.actorUserId.trim().length > 0
            ? input.actorUserId.trim()
            : null) ?? subjectUserId;

        if (resolvedRequesterUserId) {
          if (typeof input.startWorkflow === 'function') {
            await input.startWorkflow(createUnitOfWork(input.tenantId, tx), {
              leaveId,
              targetVersion: Number(created.version ?? 1),
              requesterUserId: resolvedRequesterUserId,
              subjectUserId,
              branchId,
              departmentId,
            });
          } else if (tx.approvalWorkflowInstance) {
            const payloadHash = createHash('sha256')
              .update(
                JSON.stringify({
                  leaveId,
                  employeeId: input.employeeId,
                  leaveType: input.leaveType,
                  startDate: input.startDate.toISOString(),
                  endDate: input.endDate.toISOString(),
                  totalDays: input.totalDays,
                  sickMonthTier: input.sickMonthTier ?? null,
                }),
              )
              .digest('hex');

            await tx.approvalWorkflowInstance.create({
              data: {
                tenantId: input.tenantId,
                actionKey: 'leave.requests.create',
                requesterId: resolvedRequesterUserId,
                subjectUserId,
                branchId,
                departmentId,
                targetEntityType: 'LeaveRequest',
                targetEntityId: leaveId,
                targetVersion: Number(created.version ?? 1),
                payloadHash,
                currentStage: 1,
                totalStages: 1,
                decision: 'PENDING',
              },
            });
          }
        }
      }

      return this.mapLeaveRequestRow(created);
    }, input.tenantId);
  }

  async getYtdSickLeaveDays(
    tenantId: string,
    employeeId: string,
    year: number,
  ): Promise<number> {
    const startOfYear = new Date(Date.UTC(year, 0, 1));
    const endOfYear = new Date(Date.UTC(year, 11, 31, 23, 59, 59, 999));
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      const rows = await tx.leaveRequest.findMany({
        where: {
          tenantId,
          employeeId,
          status: { in: ['PENDING', 'APPROVED'] },
          leaveType: { in: ['SL', 'SICK', 'SICK_LEAVE'] },
          startDate: { gte: startOfYear, lte: endOfYear },
        },
        select: { totalDays: true },
      });
      return rows
        .reduce(
          (sum, row) => sum.plus(new Decimal(String(row.totalDays ?? '0'))),
          new Decimal(0),
        )
        .toNumber();
    }, tenantId);
  }

  /**
   * Computes holiday-excluded deductible totalDays inside an active DB transaction (S5-18).
   */
  private async resolveTxHolidayAdjustedDays(
    tx: TxLike,
    tenantId: string,
    startDate: Date,
    endDate: Date,
    rawTotalDays: string,
  ): Promise<string> {
    if (!tx.holidayCalendar) {
      return rawTotalDays;
    }

    const startYear = startDate.getUTCFullYear();
    const endYear = endDate.getUTCFullYear();
    const years =
      startYear === endYear ? [startYear] : [startYear, endYear];
    const holidayRows = await tx.holidayCalendar.findMany({
      where: { tenantId, year: { in: years } },
    });
    if (!holidayRows || holidayRows.length === 0) {
      return rawTotalDays;
    }

    const observedSet = new Set(
      holidayRows.map((h) =>
        new Date(h.observedDate as string | Date).toISOString().slice(0, 10),
      ),
    );
    const startDayMs = Date.UTC(
      startDate.getUTCFullYear(),
      startDate.getUTCMonth(),
      startDate.getUTCDate(),
    );
    const endDayMs = Date.UTC(
      endDate.getUTCFullYear(),
      endDate.getUTCMonth(),
      endDate.getUTCDate(),
    );
    const calendarSpanDays = Math.floor((endDayMs - startDayMs) / 86400000) + 1;
    let holidayCount = 0;
    for (let ms = startDayMs; ms <= endDayMs; ms += 86400000) {
      if (observedSet.has(new Date(ms).toISOString().slice(0, 10))) {
        holidayCount += 1;
      }
    }
    if (holidayCount === 0) {
      return rawTotalDays;
    }

    const requested = new Decimal(rawTotalDays);
    const nonHolidayDays = Decimal.max(0, calendarSpanDays - holidayCount);
    const adjusted = Decimal.min(requested, nonHolidayDays);
    if (adjusted.lte(0)) {
      return '0';
    }
    if (adjusted.eq(requested)) {
      return rawTotalDays;
    }
    const rounded = adjusted.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return rounded.isInteger() ? rounded.toFixed(0) : rounded.toFixed(2);
  }

  /**
   * Atomically approves a PENDING leave request with:
   * 1. Four-Eyes Segregation of Duties (both emp.userId !== approverUserId AND requesterId !== approverUserId)
   * 2. PostgreSQL GiST overlap check with inclusive '[]' bounds
   * 3. Observed HolidayCalendar exclusion + atomic WHERE status = 'PENDING' claim
   * 4. Atomic leave_balances deduction using computed remaining days
   * 5. ApprovalWorkflowInstance + ApprovalActionLog + WORM audit log entry
   */
  async approveLeaveRequestAtomic(
    input: ApproveLeaveRequestInput,
  ): Promise<ApproveLeaveRequestResult> {
    let sodViolationWorkflowId: string | null | undefined;
    const txResult = await this.tenantPrisma.runInTenantTransaction(
      async (rawTx): Promise<ApproveLeaveRequestResult | null> => {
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

        const workflow =
          typeof tx.approvalWorkflowInstance?.findFirst === 'function'
            ? await tx.approvalWorkflowInstance.findFirst({
                where: {
                  tenantId: input.tenantId,
                  targetEntityType: 'LeaveRequest',
                  targetEntityId: input.leaveId,
                },
                orderBy: [{ createdAt: 'desc' }],
              })
            : null;

        if (
          uuidsEqualCaseInsensitive(emp?.userId, input.approverUserId) ||
          uuidsEqualCaseInsensitive(workflow?.requesterId, input.approverUserId)
        ) {
          sodViolationWorkflowId = workflow?.workflowId
            ? String(workflow.workflowId)
            : null;
          return null;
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
          throw new Error(
            `LEAVE_OVERLAP_CONFLICT:${String(overlaps[0].leave_id)}`,
          );
        }

        const rawTotalDays = String(existing.totalDays ?? '0');
        const deductibleDaysStr = await this.resolveTxHolidayAdjustedDays(
          tx,
          input.tenantId,
          startDate,
          endDate,
          rawTotalDays,
        );

        let leaveTypeId = (existing.leaveTypeId as string | null) ?? null;
        if (!leaveTypeId && typeof tx.leaveType?.findFirst === 'function') {
          const normalizedCode = normalizeLeaveCode(
            String(existing.leaveType ?? ''),
          );
          const foundLt = await tx.leaveType.findFirst({
            where: {
              tenantId: input.tenantId,
              code: {
                in: [
                  normalizedCode,
                  String(existing.leaveType ?? '')
                    .trim()
                    .toUpperCase(),
                ],
              },
            },
            select: { leaveTypeId: true },
          });
          if (foundLt?.leaveTypeId) {
            leaveTypeId = String(foundLt.leaveTypeId);
          }
        }

        // Atomic claim: WHERE tenant_id = $1 AND leave_id = $2 AND status = 'PENDING'
        const nextStoredTotalDays =
          Number(deductibleDaysStr) > 0 ? deductibleDaysStr : rawTotalDays;
        if (typeof tx.leaveRequest.updateMany === 'function') {
          let claimed: { count: number };
          try {
            claimed = await tx.leaveRequest.updateMany({
              where: {
                tenantId: input.tenantId,
                leaveId: input.leaveId,
                status: 'PENDING',
              },
              data: {
                status: 'APPROVED',
                ...(leaveTypeId ? { leaveTypeId } : {}),
                totalDays: nextStoredTotalDays,
              },
            });
          } catch (err) {
            if (isPostgresGistExclusionError(err)) {
              throw new Error('LEAVE_OVERLAP_CONFLICT:GIST_EXCLUSION_23P01');
            }
            throw err;
          }
          if (claimed.count === 0) {
            throw new Error('LEAVE_INVALID_STATUS:CONCURRENT_CLAIM_FAILED');
          }
        }

        let deductedRemainingDays: string | null = null;
        if (leaveTypeId && Number(deductibleDaysStr) > 0) {
          const leaveType =
            typeof tx.leaveType?.findFirst === 'function'
              ? ((await tx.leaveType.findFirst({
                  where: { tenantId: input.tenantId, leaveTypeId },
                  select: { isPaid: true },
                })) ??
                (await tx.leaveType.findUnique({
                  where: {
                    tenantId_leaveTypeId: {
                      tenantId: input.tenantId,
                      leaveTypeId,
                    },
                  },
                  select: { isPaid: true },
                })))
              : await tx.leaveType.findUnique({
                  where: {
                    tenantId_leaveTypeId: {
                      tenantId: input.tenantId,
                      leaveTypeId,
                    },
                  },
                  select: { isPaid: true },
                });
          if (leaveType?.isPaid !== false) {
            const year = startDate.getUTCFullYear();
            const balanceRows = await tx.$queryRaw<
              Array<Record<string, unknown>>
            >`
              UPDATE leave_balances
              SET
                used_days = used_days + ${deductibleDaysStr}::numeric,
                updated_at = NOW()
              WHERE tenant_id = ${input.tenantId}::uuid
                AND employee_id = ${employeeId}::uuid
                AND leave_type_id = ${leaveTypeId}::uuid
                AND year = ${year}::int
                AND (opening_days + accrued_days + carried_days - used_days) >= ${deductibleDaysStr}::numeric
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

        let updated: Record<string, unknown>;
        if (typeof tx.leaveRequest.updateMany === 'function') {
          updated =
            (await tx.leaveRequest.findFirst({
              where: { tenantId: input.tenantId, leaveId: input.leaveId },
            })) ?? {
              ...existing,
              status: 'APPROVED',
              leaveTypeId,
              totalDays: nextStoredTotalDays,
            };
        } else {
          try {
            updated = await tx.leaveRequest.update({
              where: { tenantId: input.tenantId, leaveId: input.leaveId },
              data: {
                status: 'APPROVED',
                ...(leaveTypeId ? { leaveTypeId } : {}),
                totalDays: nextStoredTotalDays,
              },
            });
          } catch (err) {
            if (isPostgresGistExclusionError(err)) {
              throw new Error('LEAVE_OVERLAP_CONFLICT:GIST_EXCLUSION_23P01');
            }
            throw err;
          }
        }

        const decidedAt = new Date();
        if (tx.approvalWorkflowInstance) {
          await tx.approvalWorkflowInstance.updateMany({
            where: {
              tenantId: input.tenantId,
              targetEntityType: 'LeaveRequest',
              targetEntityId: input.leaveId,
              decision: 'PENDING',
            },
            data: {
              decision: 'APPROVED',
              approverId: input.approverUserId,
              decidedAt,
              comment: input.comment ?? null,
            },
          });
        }

        const auditAction = 'LEAVE_REQUEST_APPROVED';
        const wormRow = await tx.wormAuditLog.create({
          data: {
            tenantId: input.tenantId,
            actorUserId: input.approverUserId,
            actorKind: 'HUMAN',
            workflowId: workflow?.workflowId
              ? String(workflow.workflowId)
              : null,
            action: auditAction,
            entityType: 'LeaveRequest',
            entityId: input.leaveId,
            isStatutoryOverride: false,
            summaryEn: `Approved leave request ${input.leaveId} (${deductibleDaysStr}d).`,
            summaryKh: `បានអនុម័តសំណើសុំច្បាប់ ${input.leaveId}។`,
            beforeAfterJson: {
              before: { status: 'PENDING', totalDays: rawTotalDays },
              after: {
                status: 'APPROVED',
                deductedDays: deductibleDaysStr,
                remainingDays: deductedRemainingDays,
                comment: input.comment ?? null,
              },
            },
          },
        });

        if (tx.approvalActionLog && workflow?.workflowId) {
          await tx.approvalActionLog.create({
            data: {
              tenantId: input.tenantId,
              workflowId: String(workflow.workflowId),
              stageOrder: Number(workflow.currentStage ?? 1),
              actorUserId: input.approverUserId,
              decision: 'APPROVED',
              channel: 'WEB',
              comment: input.comment ?? null,
              wormAuditId: wormRow?.auditId ? String(wormRow.auditId) : null,
              decidedAt,
            },
          });
        }

        return {
          leave: this.mapLeaveRequestRow(updated),
          deductedRemainingDays,
          auditAction,
        };
      },
      input.tenantId,
    );

    if (txResult === null || sodViolationWorkflowId !== undefined) {
      await this.recordLeaveSodViolationAudit({
        tenantId: input.tenantId,
        leaveId: input.leaveId,
        actorUserId: input.approverUserId,
        workflowId: sodViolationWorkflowId ?? null,
        attemptedAction: 'APPROVE',
      });
      throw new Error(
        'FOUR_EYES_VIOLATION:Requester cannot approve their own leave request.',
      );
    }

    return txResult;
  }

  async rejectLeaveRequestAtomic(
    input: RejectLeaveRequestInput,
  ): Promise<LeaveRequestRecord> {
    let sodViolationWorkflowId: string | null | undefined;
    const txResult = await this.tenantPrisma.runInTenantTransaction(
      async (rawTx): Promise<LeaveRequestRecord | null> => {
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

        const workflow =
          typeof tx.approvalWorkflowInstance?.findFirst === 'function'
            ? await tx.approvalWorkflowInstance.findFirst({
                where: {
                  tenantId: input.tenantId,
                  targetEntityType: 'LeaveRequest',
                  targetEntityId: input.leaveId,
                },
                orderBy: [{ createdAt: 'desc' }],
              })
            : null;

        // S5-04: Enforce Four-Eyes SoD on rejection too (case-insensitive UUID + WORM audit)
        if (
          uuidsEqualCaseInsensitive(emp?.userId, input.approverUserId) ||
          uuidsEqualCaseInsensitive(workflow?.requesterId, input.approverUserId)
        ) {
          sodViolationWorkflowId = workflow?.workflowId
            ? String(workflow.workflowId)
            : null;
          return null;
        }

        if (typeof tx.leaveRequest.updateMany === 'function') {
          const claimed = await tx.leaveRequest.updateMany({
            where: {
              tenantId: input.tenantId,
              leaveId: input.leaveId,
              status: 'PENDING',
            },
            data: { status: 'REJECTED' },
          });
          if (claimed.count === 0) {
            throw new Error('LEAVE_INVALID_STATUS:CONCURRENT_CLAIM_FAILED');
          }
        }

        const updated =
          typeof tx.leaveRequest.updateMany === 'function'
            ? ((await tx.leaveRequest.findFirst({
                where: { tenantId: input.tenantId, leaveId: input.leaveId },
              })) ?? { ...existing, status: 'REJECTED' })
            : await tx.leaveRequest.update({
                where: { tenantId: input.tenantId, leaveId: input.leaveId },
                data: { status: 'REJECTED' },
              });

        const decidedAt = new Date();
        if (tx.approvalWorkflowInstance) {
          await tx.approvalWorkflowInstance.updateMany({
            where: {
              tenantId: input.tenantId,
              targetEntityType: 'LeaveRequest',
              targetEntityId: input.leaveId,
              decision: 'PENDING',
            },
            data: {
              decision: 'REJECTED',
              approverId: input.approverUserId,
              decidedAt,
              comment: input.comment ?? null,
            },
          });
        }

        const wormRow = await tx.wormAuditLog.create({
          data: {
            tenantId: input.tenantId,
            actorUserId: input.approverUserId,
            actorKind: 'HUMAN',
            workflowId: workflow?.workflowId
              ? String(workflow.workflowId)
              : null,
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

        if (tx.approvalActionLog && workflow?.workflowId) {
          await tx.approvalActionLog.create({
            data: {
              tenantId: input.tenantId,
              workflowId: String(workflow.workflowId),
              stageOrder: Number(workflow.currentStage ?? 1),
              actorUserId: input.approverUserId,
              decision: 'REJECTED',
              channel: 'WEB',
              comment: input.comment ?? null,
              wormAuditId: wormRow?.auditId ? String(wormRow.auditId) : null,
              decidedAt,
            },
          });
        }

        return this.mapLeaveRequestRow(updated);
      },
      input.tenantId,
    );

    if (txResult === null || sodViolationWorkflowId !== undefined) {
      await this.recordLeaveSodViolationAudit({
        tenantId: input.tenantId,
        leaveId: input.leaveId,
        actorUserId: input.approverUserId,
        workflowId: sodViolationWorkflowId ?? null,
        attemptedAction: 'REJECT',
      });
      throw new Error(
        'FOUR_EYES_VIOLATION:Requester cannot reject their own leave request (use cancel instead).',
      );
    }

    return txResult;
  }

  /**
   * Cancels a leave request:
   * - PENDING / DRAFT: self-cancel by requester/employee OR scoped HR/Manager cancel
   * - APPROVED: requires HR/Manager (`allowApprovedCancel === true`) + Four-Eyes SoD + atomic balance refund
   */
  async cancelLeaveRequestAtomic(
    input: CancelLeaveRequestInput,
  ): Promise<CancelLeaveRequestResult> {
    let sodViolationWorkflowId: string | null | undefined;
    const txResult = await this.tenantPrisma.runInTenantTransaction(
      async (rawTx): Promise<CancelLeaveRequestResult | null> => {
        const tx = rawTx as TxLike;
        const existing = await tx.leaveRequest.findFirst({
          where: { tenantId: input.tenantId, leaveId: input.leaveId },
        });
        if (!existing) {
          throw new Error(`LEAVE_NOT_FOUND:${input.leaveId}`);
        }

        const currentStatus = String(existing.status);
        if (
          currentStatus !== 'PENDING' &&
          currentStatus !== 'DRAFT' &&
          currentStatus !== 'APPROVED'
        ) {
          throw new Error(`LEAVE_INVALID_STATUS:${currentStatus}`);
        }

        const employeeId = String(existing.employeeId);
        const emp = await tx.employee.findFirst({
          where: { tenantId: input.tenantId, employeeId },
          select: { userId: true },
        });

        const workflow =
          typeof tx.approvalWorkflowInstance?.findFirst === 'function'
            ? await tx.approvalWorkflowInstance.findFirst({
                where: {
                  tenantId: input.tenantId,
                  targetEntityType: 'LeaveRequest',
                  targetEntityId: input.leaveId,
                },
                orderBy: [{ createdAt: 'desc' }],
              })
            : null;

        const isSelf =
          uuidsEqualCaseInsensitive(emp?.userId, input.actorUserId) ||
          uuidsEqualCaseInsensitive(workflow?.requesterId, input.actorUserId);

        if (currentStatus === 'APPROVED') {
          if (isSelf) {
            sodViolationWorkflowId = workflow?.workflowId
              ? String(workflow.workflowId)
              : null;
            return null;
          }
          if (!input.allowApprovedCancel) {
            throw new Error(
              'LEAVE_FORBIDDEN_CANCEL:Only HR or Manager can cancel an APPROVED leave request.',
            );
          }
        } else if (!isSelf && !input.allowApprovedCancel) {
          throw new Error(
            'LEAVE_FORBIDDEN_CANCEL:Cannot cancel another employee leave request without manager/HR scope.',
          );
        }

        if (typeof tx.leaveRequest.updateMany === 'function') {
          const claimed = await tx.leaveRequest.updateMany({
            where: {
              tenantId: input.tenantId,
              leaveId: input.leaveId,
              status: currentStatus,
            },
            data: { status: 'CANCELLED' },
          });
          if (claimed.count === 0) {
            throw new Error('LEAVE_INVALID_STATUS:CONCURRENT_CLAIM_FAILED');
          }
        }

        let refundedRemainingDays: string | null = null;
        const totalDays = String(existing.totalDays ?? '0');

        if (currentStatus === 'APPROVED' && Number(totalDays) > 0) {
          let leaveTypeId = (existing.leaveTypeId as string | null) ?? null;
          if (!leaveTypeId && typeof tx.leaveType?.findFirst === 'function') {
            const normalizedCode = normalizeLeaveCode(
              String(existing.leaveType ?? ''),
            );
            const foundLt = await tx.leaveType.findFirst({
              where: {
                tenantId: input.tenantId,
                code: {
                  in: [
                    normalizedCode,
                    String(existing.leaveType ?? '')
                      .trim()
                      .toUpperCase(),
                  ],
                },
              },
              select: { leaveTypeId: true },
            });
            if (foundLt?.leaveTypeId) {
              leaveTypeId = String(foundLt.leaveTypeId);
            }
          }

          if (leaveTypeId) {
            const leaveType =
              typeof tx.leaveType?.findFirst === 'function'
                ? ((await tx.leaveType.findFirst({
                    where: { tenantId: input.tenantId, leaveTypeId },
                    select: { isPaid: true },
                  })) ??
                  (await tx.leaveType.findUnique({
                    where: {
                      tenantId_leaveTypeId: {
                        tenantId: input.tenantId,
                        leaveTypeId,
                      },
                    },
                    select: { isPaid: true },
                  })))
                : await tx.leaveType.findUnique({
                    where: {
                      tenantId_leaveTypeId: {
                        tenantId: input.tenantId,
                        leaveTypeId,
                      },
                    },
                    select: { isPaid: true },
                  });
            if (leaveType?.isPaid !== false) {
              const startDate = new Date(existing.startDate as string | Date);
              const year = startDate.getUTCFullYear();
              const refundRows = await tx.$queryRaw<
                Array<Record<string, unknown>>
              >`
                UPDATE leave_balances
                SET
                  used_days = GREATEST(0, used_days - ${totalDays}::numeric),
                  updated_at = NOW()
                WHERE tenant_id = ${input.tenantId}::uuid
                  AND employee_id = ${employeeId}::uuid
                  AND leave_type_id = ${leaveTypeId}::uuid
                  AND year = ${year}::int
                RETURNING (opening_days + accrued_days + carried_days - used_days) AS remaining_days
              `;
              if (refundRows.length > 0) {
                refundedRemainingDays = String(refundRows[0].remaining_days);
              }
            }
          }
        }

        const updated =
          typeof tx.leaveRequest.updateMany === 'function'
            ? ((await tx.leaveRequest.findFirst({
                where: { tenantId: input.tenantId, leaveId: input.leaveId },
              })) ?? { ...existing, status: 'CANCELLED' })
            : await tx.leaveRequest.update({
                where: { tenantId: input.tenantId, leaveId: input.leaveId },
                data: { status: 'CANCELLED' },
              });

        const decidedAt = new Date();
        if (tx.approvalWorkflowInstance) {
          const isRequesterSameAsActor = uuidsEqualCaseInsensitive(
            workflow?.requesterId,
            input.actorUserId,
          );
          await tx.approvalWorkflowInstance.updateMany({
            where: {
              tenantId: input.tenantId,
              targetEntityType: 'LeaveRequest',
              targetEntityId: input.leaveId,
            },
            data: {
              decision: 'CANCELLED',
              // Respect chk_approval_four_eyes (approver_id IS NULL OR requester_id <> approver_id)
              ...(isRequesterSameAsActor
                ? {}
                : { approverId: input.actorUserId }),
              decidedAt,
              comment: input.reason ?? null,
            },
          });
        }

        const auditAction =
          currentStatus === 'APPROVED'
            ? 'LEAVE_REQUEST_CANCELLED_REFUNDED'
            : 'LEAVE_REQUEST_CANCELLED';

        const wormRow = await tx.wormAuditLog.create({
          data: {
            tenantId: input.tenantId,
            actorUserId: input.actorUserId,
            actorKind: 'HUMAN',
            workflowId: workflow?.workflowId
              ? String(workflow.workflowId)
              : null,
            action: auditAction,
            entityType: 'LeaveRequest',
            entityId: input.leaveId,
            isStatutoryOverride: false,
            summaryEn:
              currentStatus === 'APPROVED'
                ? `Cancelled APPROVED leave request ${input.leaveId} and refunded ${totalDays}d.`
                : `Cancelled ${currentStatus} leave request ${input.leaveId}.`,
            summaryKh: `បានបោះបង់សំណើសុំច្បាប់ ${input.leaveId}។`,
            beforeAfterJson: {
              before: { status: currentStatus },
              after: {
                status: 'CANCELLED',
                refundedDays: currentStatus === 'APPROVED' ? totalDays : '0',
                remainingDays: refundedRemainingDays,
                reason: input.reason ?? null,
              },
            },
          },
        });

        if (tx.approvalActionLog && workflow?.workflowId) {
          await tx.approvalActionLog.create({
            data: {
              tenantId: input.tenantId,
              workflowId: String(workflow.workflowId),
              stageOrder: Number(workflow.currentStage ?? 1),
              actorUserId: input.actorUserId,
              decision: 'CANCELLED',
              channel: 'WEB',
              comment: input.reason ?? null,
              wormAuditId: wormRow?.auditId ? String(wormRow.auditId) : null,
              decidedAt,
            },
          });
        }

        return {
          leave: this.mapLeaveRequestRow(updated),
          refundedRemainingDays,
          auditAction,
        };
      },
      input.tenantId,
    );

    if (txResult === null || sodViolationWorkflowId !== undefined) {
      await this.recordLeaveSodViolationAudit({
        tenantId: input.tenantId,
        leaveId: input.leaveId,
        actorUserId: input.actorUserId,
        workflowId: sodViolationWorkflowId ?? null,
        attemptedAction: 'CANCEL_APPROVED',
      });
      throw new Error(
        'FOUR_EYES_VIOLATION:Employees cannot self-cancel an already APPROVED leave request.',
      );
    }

    return txResult;
  }

  async recordLeaveSodViolationAudit(
    input: LeaveSodViolationAuditInput,
  ): Promise<string | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      if (!tx.wormAuditLog || typeof tx.wormAuditLog.create !== 'function') {
        return null;
      }
      const row = await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          workflowId: input.workflowId ?? null,
          action: 'LEAVE_FOUR_EYES_SOD_VIOLATION',
          entityType: 'LeaveRequest',
          entityId: input.leaveId,
          isStatutoryOverride: false,
          summaryEn: `Blocked Four-Eyes SoD violation on leave request ${input.leaveId} (${input.attemptedAction}).`,
          summaryKh: `បានរារាំងការបំពានគោលការណ៍ Four-Eyes SoD លើសំណើសុំច្បាប់ ${input.leaveId}។`,
          beforeAfterJson: {
            attemptedAction: input.attemptedAction,
            decision: 'BLOCKED_FOUR_EYES_SOD',
            actorUserId: input.actorUserId,
          },
        },
      });
      return row?.auditId ? String(row.auditId) : null;
    }, input.tenantId);
  }

  async recordLeaveBulkDecisionAudit(
    input: LeaveBulkDecisionAuditInput,
  ): Promise<string | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      if (!tx.wormAuditLog || typeof tx.wormAuditLog.create !== 'function') {
        return null;
      }
      const row = await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          action: 'LEAVE_REQUESTS_BULK_DECIDED',
          entityType: 'LeaveRequest',
          entityId: null,
          isStatutoryOverride: false,
          summaryEn: `Bulk ${input.decision} executed on ${input.total} leave request(s): ${input.succeeded} succeeded, ${input.failed} failed.`,
          summaryKh: `បានសម្រេចជាក្រុម (${input.decision}) លើសំណើសុំច្បាប់ ${input.total} ករណី (ជោគជ័យ ${input.succeeded}, បរាជ័យ ${input.failed})។`,
          beforeAfterJson: {
            decision: input.decision,
            total: input.total,
            succeeded: input.succeeded,
            failed: input.failed,
            leaveIds: input.leaveIds,
            reason: input.reason ?? null,
          },
        },
      });
      return row?.auditId ? String(row.auditId) : null;
    }, input.tenantId);
  }

  async findHolidayCalendar(
    tenantId: string,
    year: number,
    options?: Omit<HolidayCalendarListQuery, 'tenantId' | 'year'>,
  ): Promise<HolidayCalendarRecord[]> {
    if (!Number.isInteger(year) || year < 1970 || year > 2100) {
      throw new Error(`INVALID_HOLIDAY_YEAR:${year}`);
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      if (!tx.holidayCalendar) return [];
      const where: Record<string, unknown> = { tenantId, year };
      const andClauses: Array<Record<string, unknown>> = [];
      if (options?.branchId) {
        andClauses.push({
          OR: [{ branchId: null }, { branchId: options.branchId }],
        });
      }
      const q = normalizeBilingualQuery(options?.q);
      if (q) {
        andClauses.push({
          OR: [
            { holidayNameEn: { contains: q, mode: 'insensitive' } },
            { holidayNameKh: { contains: q, mode: 'insensitive' } },
          ],
        });
      }
      if (andClauses.length > 0) {
        where.AND = andClauses;
      }
      const sortField = resolveSortField(
        options?.sortBy,
        {
          observedDate: 'observedDate',
          officialKhDate: 'officialKhDate',
          holidayNameEn: 'holidayNameEn',
          holidayNameKh: 'holidayNameKh',
        },
        'observedDate',
      );
      const sortDir =
        options?.sortDir === SortDirection.DESC
          ? SortDirection.DESC
          : SortDirection.ASC;
      const rows = await tx.holidayCalendar.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }],
        ...(options?.limit !== undefined || options?.forExport
          ? {
              take: this.computeSafeLimit(
                options?.limit,
                options?.forExport ? MAX_EXPORT_QUERY_LIMIT : 100,
                MAX_EXPORT_QUERY_LIMIT,
              ),
            }
          : {}),
      });

      return rows.map((row) => this.mapHolidayRow(row));
    }, tenantId);
  }

  async findHolidayById(
    tenantId: string,
    holidayId: string,
    uow?: UnitOfWork,
  ): Promise<HolidayCalendarRecord | null> {
    return this.runWithTx(tenantId, uow, async (tx) => {
      if (!tx.holidayCalendar) return null;
      const row =
        typeof tx.holidayCalendar.findFirst === 'function'
          ? await tx.holidayCalendar.findFirst({
              where: { tenantId, holidayId },
            })
          : (
              await tx.holidayCalendar.findMany({
                where: { tenantId, holidayId },
                take: 1,
              })
            )[0] ?? null;
      return row ? this.mapHolidayRow(row) : null;
    });
  }

  async createHolidayCalendar(
    input: CreateHolidayCalendarInput,
    uow?: UnitOfWork,
  ): Promise<HolidayCalendarRecord> {
    return this.runWithTx(input.tenantId, uow, async (tx) => {
      const row = await tx.holidayCalendar!.create({
        data: {
          tenantId: input.tenantId,
          ...(input.branchId !== undefined
            ? { branchId: input.branchId }
            : {}),
          officialKhDate: toUtcDayDate(input.officialKhDate),
          observedDate: toUtcDayDate(input.observedDate),
          holidayNameKh: input.holidayNameKh,
          holidayNameEn: input.holidayNameEn,
          calendarMode: input.calendarMode ?? 'FOLLOW',
          clashRules: input.clashRules,
          year: input.year,
        },
      });
      return this.mapHolidayRow(row);
    });
  }

  async branchExistsInTenant(
    tenantId: string,
    branchId: string,
  ): Promise<boolean> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      if (typeof tx.branch?.findFirst !== 'function') {
        return false;
      }
      const found = await tx.branch.findFirst({
        where: { tenantId, branchId },
        select: { branchId: true },
      });
      return Boolean(found?.branchId);
    }, tenantId);
  }

  /**
   * Atomically imports tenant public holidays idempotently keyed by (tenantId, officialKhDate),
   * updating existing entries or creating new ones and writing an immutable WORM audit entry.
   */
  async importHolidaysAtomic(
    input: ImportHolidaysAtomicInput,
  ): Promise<ImportHolidaysAtomicResult> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as TxLike;
      if (!tx.holidayCalendar) {
        throw new Error('HOLIDAY_CALENDAR_UNAVAILABLE');
      }

      let createdCount = 0;
      let updatedCount = 0;
      const touchedYears = new Set<number>();

      for (const item of input.items) {
        const officialKhDate = toUtcDayDate(item.officialKhDate);
        const observedDate = toUtcDayDate(item.observedDate);
        touchedYears.add(item.year);

        const existing =
          typeof tx.holidayCalendar.findFirst === 'function'
            ? await tx.holidayCalendar.findFirst({
                where: {
                  tenantId: input.tenantId,
                  officialKhDate,
                },
              })
            : (
                await tx.holidayCalendar.findMany({
                  where: {
                    tenantId: input.tenantId,
                    officialKhDate,
                  },
                  take: 1,
                })
              )[0] ?? null;

        if (existing && typeof tx.holidayCalendar.update === 'function') {
          await tx.holidayCalendar.update({
            where: {
              tenantId: input.tenantId,
              holidayId: String(existing.holidayId),
            },
            data: {
              observedDate,
              holidayNameKh: item.holidayNameKh,
              holidayNameEn: item.holidayNameEn,
              calendarMode: item.calendarMode ?? 'FOLLOW',
              clashRules: item.clashRules,
              year: item.year,
            },
          });
          updatedCount += 1;
        } else {
          await tx.holidayCalendar.create({
            data: {
              tenantId: input.tenantId,
              officialKhDate,
              observedDate,
              holidayNameKh: item.holidayNameKh,
              holidayNameEn: item.holidayNameEn,
              calendarMode: item.calendarMode ?? 'FOLLOW',
              clashRules: item.clashRules,
              year: item.year,
            },
          });
          createdCount += 1;
        }
      }

      const yearsSorted = Array.from(touchedYears).sort((a, b) => a - b);
      let auditId: string | null = null;
      if (tx.wormAuditLog && typeof tx.wormAuditLog.create === 'function') {
        const wormRow = await tx.wormAuditLog.create({
          data: {
            tenantId: input.tenantId,
            actorUserId: input.actorUserId,
            actorKind: 'HUMAN',
            action: 'HOLIDAY_CALENDAR_CSV_IMPORTED',
            entityType: 'HolidayCalendar',
            entityId: null,
            isStatutoryOverride: false,
            summaryEn: `Imported ${input.items.length} holiday calendar entry(ies) (${createdCount} created, ${updatedCount} updated) for year(s) ${yearsSorted.join(', ')}.`,
            summaryKh: `បាននាំចូលថ្ងៃឈប់សម្រាកបុណ្យជាតិ ${input.items.length} កំណត់ត្រា (បង្កើតថ្មី ${createdCount}, កែប្រែ ${updatedCount})។`,
            beforeAfterJson: {
              totalRows: input.items.length,
              createdCount,
              updatedCount,
              years: yearsSorted,
            },
          },
        });
        auditId = wormRow?.auditId ? String(wormRow.auditId) : null;
      }

      return {
        createdCount,
        updatedCount,
        auditId,
      };
    }, input.tenantId);
  }

  private computeSafeLimit(
    raw: number | undefined,
    fallback: number,
    max: number,
  ): number {
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      return fallback;
    }
    return Math.min(Math.max(Math.trunc(raw), 1), max);
  }

  private serializeCursorSortVal(
    item: Record<string, unknown>,
    sortField: string,
  ): string | number {
    const val = item[sortField];
    if (val instanceof Date) {
      return val.toISOString();
    }
    if (typeof val === 'number') {
      return val;
    }
    return String(val ?? '');
  }

  private applyCursorWhere(
    baseWhere: Record<string, unknown>,
    rawCursor: string | undefined,
    sortField: string,
    idField: string,
    sortDir: SortDirection,
    valueKind: 'date' | 'number' | 'string',
  ): Record<string, unknown> {
    if (
      !rawCursor ||
      typeof rawCursor !== 'string' ||
      rawCursor.length > MAX_CURSOR_LENGTH
    ) {
      return baseWhere;
    }
    const decoded = decodeCursor<{ id?: unknown; sortVal?: unknown }>(rawCursor);
    if (
      !decoded ||
      typeof decoded.id !== 'string' ||
      !UUID_REGEX.test(decoded.id)
    ) {
      return baseWhere;
    }

    let sortVal: Date | number | string | null = null;
    if (valueKind === 'date' && decoded.sortVal !== undefined) {
      const d = new Date(String(decoded.sortVal));
      if (!Number.isNaN(d.getTime())) sortVal = d;
    } else if (valueKind === 'number' && decoded.sortVal !== undefined) {
      const n = Number(decoded.sortVal);
      if (Number.isFinite(n)) sortVal = n;
    } else if (decoded.sortVal !== undefined) {
      const s = String(decoded.sortVal);
      if (s.length <= 128) sortVal = s;
    }

    const op = sortDir === SortDirection.ASC ? 'gt' : 'lt';
    const cursorClause =
      sortVal !== null
        ? {
            OR: [
              { [sortField]: { [op]: sortVal } },
              { [sortField]: sortVal, [idField]: { [op]: decoded.id } },
            ],
          }
        : { [idField]: { [op]: decoded.id } };

    return {
      ...baseWhere,
      AND: [
        ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : []),
        cursorClause,
      ],
    };
  }

  private bucketInMemory(values: Array<string | null | undefined>) {
    const counts = new Map<string, number>();
    for (const v of values) {
      if (typeof v !== 'string') continue;
      counts.set(v, (counts.get(v) ?? 0) + 1);
    }
    return buildFacetBuckets(
      Array.from(counts.entries()).map(([value, count]) => ({ value, count })),
    );
  }

  private async findMatchingEmployeeIds(
    tx: TxLike,
    tenantId: string,
    q: string,
  ): Promise<string[]> {
    if (typeof tx.employee.findMany !== 'function') {
      return [];
    }
    const rows = await tx.employee.findMany({
      where: {
        tenantId,
        OR: [
          { fullNameEn: { contains: q, mode: 'insensitive' } },
          { fullNameKh: { contains: q, mode: 'insensitive' } },
          { employeeCode: { contains: q, mode: 'insensitive' } },
        ],
      },
      select: { employeeId: true },
    });
    return rows.map((r) => String(r.employeeId));
  }

  private buildEmployeeScopeRelationFilter(query: {
    tenantId?: string;
    branchId?: string;
    branchIds?: string[];
    departmentId?: string;
    departmentIds?: string[];
    managerEmployeeId?: string;
  }): Record<string, unknown> {
    const filter: Record<string, unknown> = {};
    if (query.tenantId) {
      filter.tenantId = query.tenantId;
    }
    if (query.branchId) {
      filter.branchId = query.branchId;
    } else if (query.branchIds && query.branchIds.length > 0) {
      filter.branchId = { in: query.branchIds };
    }
    const departmentFilter = query.departmentId
      ? { departmentId: query.departmentId }
      : query.departmentIds && query.departmentIds.length > 0
        ? { departmentId: { in: query.departmentIds } }
        : null;
    if (departmentFilter && query.managerEmployeeId) {
      filter.OR = [
        departmentFilter,
        { managerId: query.managerEmployeeId },
        { employeeId: query.managerEmployeeId },
      ];
    } else if (departmentFilter) {
      Object.assign(filter, departmentFilter);
    } else if (query.managerEmployeeId) {
      filter.OR = [
        { managerId: query.managerEmployeeId },
        { employeeId: query.managerEmployeeId },
      ];
    }
    return filter;
  }

  private async resolveScopedEmployeeIds(
    tx: TxLike,
    query: {
      tenantId: string;
      branchId?: string;
      branchIds?: string[];
      departmentId?: string;
      departmentIds?: string[];
      managerEmployeeId?: string;
    },
  ): Promise<string[] | null> {
    if (typeof tx.employee.findMany !== 'function') {
      return null;
    }
    const where: Record<string, unknown> = {
      tenantId: query.tenantId,
      ...this.buildEmployeeScopeRelationFilter(query),
    };
    const empRows = await tx.employee.findMany({
      where,
      select: { employeeId: true },
    });
    return empRows.map((e) => String(e.employeeId));
  }

  private async loadEmployeeNamesMap(
    tx: TxLike,
    tenantId: string,
    employeeIds: string[],
  ): Promise<Map<string, EmployeeNameFields>> {
    const map = new Map<string, EmployeeNameFields>();
    const uniqueIds = Array.from(new Set(employeeIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
      return map;
    }

    if (typeof tx.employee.findMany === 'function') {
      const empRows = await tx.employee.findMany({
        where: {
          tenantId,
          employeeId: { in: uniqueIds },
        },
        select: {
          employeeId: true,
          employeeCode: true,
          fullNameEn: true,
          fullNameKh: true,
        },
      });
      for (const e of empRows) {
        map.set(String(e.employeeId), {
          employeeCode: e.employeeCode ? String(e.employeeCode) : null,
          fullNameEn: e.fullNameEn ? String(e.fullNameEn) : null,
          fullNameKh: e.fullNameKh ? String(e.fullNameKh) : null,
        });
      }
      return map;
    }

    if (uniqueIds.length === 1 && typeof tx.employee.findFirst === 'function') {
      const e = await tx.employee.findFirst({
        where: { tenantId, employeeId: uniqueIds[0] },
        select: {
          employeeId: true,
          employeeCode: true,
          fullNameEn: true,
          fullNameKh: true,
        },
      });
      if (e && (e.employeeCode || e.fullNameEn || e.fullNameKh)) {
        map.set(uniqueIds[0], {
          employeeCode: e.employeeCode ? String(e.employeeCode) : null,
          fullNameEn: e.fullNameEn ? String(e.fullNameEn) : null,
          fullNameKh: e.fullNameKh ? String(e.fullNameKh) : null,
        });
      }
    }

    return map;
  }

  private mapHolidayRow(row: Record<string, unknown>): HolidayCalendarRecord {
    const branchId =
      typeof row.branchId === 'string' && row.branchId.trim().length > 0
        ? row.branchId
        : null;
    return {
      holidayId: String(row.holidayId),
      tenantId: String(row.tenantId),
      branchId,
      source: branchId ? 'BRANCH' : 'COMPANY',
      officialKhDate: new Date(row.officialKhDate as string | Date),
      observedDate: new Date(row.observedDate as string | Date),
      holidayNameKh: String(row.holidayNameKh),
      holidayNameEn: String(row.holidayNameEn),
      calendarMode: String(row.calendarMode),
      clashRules: (row.clashRules as Record<string, unknown>) ?? {},
      year: Number(row.year),
    };
  }

  private mapSummaryRow(
    row: Record<string, unknown>,
    emp?: EmployeeNameFields,
  ): DailyAttendanceSummaryRecord {
    const inlineEmp = row.employee as Record<string, unknown> | undefined;
    return {
      summaryId: String(row.summaryId),
      tenantId: String(row.tenantId),
      employeeId: String(row.employeeId),
      employeeCode:
        emp?.employeeCode ??
        (inlineEmp?.employeeCode ? String(inlineEmp.employeeCode) : null),
      fullNameEn:
        emp?.fullNameEn ??
        (inlineEmp?.fullNameEn ? String(inlineEmp.fullNameEn) : null),
      fullNameKh:
        emp?.fullNameKh ??
        (inlineEmp?.fullNameKh ? String(inlineEmp.fullNameKh) : null),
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
    };
  }

  private mapExceptionRow(
    row: Record<string, unknown>,
    emp?: EmployeeNameFields,
  ): AttendanceExceptionRecord {
    const inlineEmp = row.employee as Record<string, unknown> | undefined;
    return {
      exceptionId: String(row.exceptionId),
      tenantId: String(row.tenantId),
      employeeId: (row.employeeId as string | null) ?? null,
      employeeCode:
        emp?.employeeCode ??
        (inlineEmp?.employeeCode ? String(inlineEmp.employeeCode) : null),
      fullNameEn:
        emp?.fullNameEn ??
        (inlineEmp?.fullNameEn ? String(inlineEmp.fullNameEn) : null),
      fullNameKh:
        emp?.fullNameKh ??
        (inlineEmp?.fullNameKh ? String(inlineEmp.fullNameKh) : null),
      rawLogId: (row.rawLogId as string | null) ?? null,
      workDate: new Date(row.workDate as string | Date),
      exceptionType: String(row.exceptionType),
      detailsJson: (row.detailsJson as Record<string, unknown>) ?? {},
      status: String(row.status),
      createdAt: new Date(row.createdAt as string | Date),
    };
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

  async loadLeaveReviewSnapshotInUow(
    uow: UnitOfWork,
    tenantId: string,
    leaveId: string,
  ): Promise<LeaveReviewSnapshotRecord | null> {
    const tx = unwrapUnitOfWork<TxLike>(uow, tenantId);
    const leave = await tx.leaveRequest.findFirst({
      where: { tenantId, leaveId },
    });
    if (!leave) return null;

    const employeeId = String(leave.employeeId);
    const startDate = new Date(leave.startDate as string | Date);
    const endDate = new Date(leave.endDate as string | Date);
    const totalDaysStr = String(leave.totalDays ?? '0');

    const emp = await tx.employee.findFirst({
      where: { tenantId, employeeId },
      select: {
        employeeCode: true,
        fullNameEn: true,
        fullNameKh: true,
        branchId: true,
        departmentId: true,
        userId: true,
      },
    });
    const branchId = emp?.branchId ? String(emp.branchId) : null;
    const departmentId = emp?.departmentId ? String(emp.departmentId) : null;
    const subjectUserId = emp?.userId ? String(emp.userId) : null;

    const branchRow =
      branchId && typeof tx.branch?.findFirst === 'function'
        ? await tx.branch.findFirst({
            where: { tenantId, branchId },
            select: { branchName: true },
          })
        : null;
    const deptRow =
      departmentId && typeof tx.department?.findFirst === 'function'
        ? await tx.department.findFirst({
            where: { tenantId, departmentId },
            select: { deptName: true },
          })
        : null;

    const wfRow =
      typeof tx.approvalWorkflowInstance?.findFirst === 'function'
        ? await tx.approvalWorkflowInstance.findFirst({
            where: {
              tenantId,
              targetEntityType: 'LeaveRequest',
              targetEntityId: leaveId,
            },
            orderBy: [{ createdAt: 'desc' }],
          })
        : null;
    const requesterUserId = wfRow?.requesterId
      ? String(wfRow.requesterId)
      : subjectUserId;
    let requesterName: string | null = emp?.fullNameEn
      ? String(emp.fullNameEn)
      : null;
    if (
      requesterUserId &&
      !uuidsEqualCaseInsensitive(requesterUserId, subjectUserId)
    ) {
      const reqEmp = await tx.employee.findFirst({
        where: { tenantId, userId: requesterUserId },
        select: { fullNameEn: true },
      });
      if (reqEmp?.fullNameEn) {
        requesterName = String(reqEmp.fullNameEn);
      } else if (typeof tx.userAccount?.findFirst === 'function') {
        const ua = await tx.userAccount.findFirst({
          where: { userId: requesterUserId },
          select: { email: true },
        });
        requesterName = ua?.email ? String(ua.email) : requesterName;
      }
    }

    let leaveTypeId = (leave.leaveTypeId as string | null) ?? null;
    let leaveTypeRow: Record<string, unknown> | null = null;
    if (leaveTypeId && typeof tx.leaveType?.findFirst === 'function') {
      leaveTypeRow = await tx.leaveType.findFirst({
        where: { tenantId, leaveTypeId },
      });
    } else if (typeof tx.leaveType?.findFirst === 'function') {
      const code = normalizeLeaveCode(String(leave.leaveType ?? ''));
      leaveTypeRow = await tx.leaveType.findFirst({
        where: {
          tenantId,
          code: { in: [code, String(leave.leaveType ?? '').trim().toUpperCase()] },
        },
      });
      if (leaveTypeRow?.leaveTypeId) {
        leaveTypeId = String(leaveTypeRow.leaveTypeId);
      }
    }

    let balanceRemainingBefore: string | null = null;
    let balanceRemainingAfter: string | null = null;
    if (leaveTypeId) {
      const balRows = await tx.leaveBalance.findMany({
        where: {
          tenantId,
          employeeId,
          leaveTypeId,
          year: startDate.getUTCFullYear(),
        },
        take: 1,
      });
      if (balRows.length > 0) {
        const b = balRows[0];
        const before = new Decimal(String(b.openingDays ?? '0'))
          .plus(String(b.accruedDays ?? '0'))
          .plus(String(b.carriedDays ?? '0'))
          .minus(String(b.usedDays ?? '0'));
        const after = before.minus(new Decimal(totalDaysStr || '0'));
        balanceRemainingBefore = before.toFixed(2);
        balanceRemainingAfter = after.toFixed(2);
      }
    }

    let overlappingDeptLeaveCount = 0;
    let overlappingBranchLeaveCount = 0;
    if (branchId || departmentId) {
      const peers = await tx.leaveRequest.findMany({
        where: {
          tenantId,
          status: { in: ['PENDING', 'APPROVED'] },
          leaveId: { not: leaveId },
          employeeId: { not: employeeId },
          startDate: { lte: endDate },
          endDate: { gte: startDate },
        },
        select: { employeeId: true },
      });
      if (peers.length > 0 && typeof tx.employee.findMany === 'function') {
        const peerEmpIds = Array.from(
          new Set(peers.map((p) => String(p.employeeId))),
        );
        const peerEmps = await tx.employee.findMany({
          where: { tenantId, employeeId: { in: peerEmpIds } },
          select: { employeeId: true, branchId: true, departmentId: true },
        });
        const peerMeta = new Map(
          peerEmps.map((pe) => [
            String(pe.employeeId),
            {
              branchId: pe.branchId ? String(pe.branchId) : null,
              departmentId: pe.departmentId ? String(pe.departmentId) : null,
            },
          ]),
        );
        for (const p of peers) {
          const m = peerMeta.get(String(p.employeeId));
          if (!m) continue;
          if (branchId && m.branchId === branchId) {
            overlappingBranchLeaveCount += 1;
          }
          if (departmentId && m.departmentId === departmentId) {
            overlappingDeptLeaveCount += 1;
          }
        }
      }
    }

    const lockedSummaries =
      typeof tx.dailyAttendanceSummary.findMany === 'function'
        ? await tx.dailyAttendanceSummary.findMany({
            where: {
              tenantId,
              employeeId,
              workDate: {
                gte: toUtcDayDate(startDate),
                lte: toUtcDayDate(endDate),
              },
              lockedByCycleId: { not: null },
            },
          })
        : [];
    const lockedCycleIds = Array.from(
      new Set(
        lockedSummaries
          .map((s) => (s.lockedByCycleId ? String(s.lockedByCycleId) : null))
          .filter((v): v is string => Boolean(v)),
      ),
    );
    const lockedWorkDates = lockedSummaries
      .filter((s) => Boolean(s.lockedByCycleId))
      .map((s) =>
        new Date(s.workDate as string | Date).toISOString().slice(0, 10),
      );

    return {
      leaveId: String(leave.leaveId),
      tenantId,
      employeeId,
      employeeCode: emp?.employeeCode ? String(emp.employeeCode) : null,
      employeeNameEn: emp?.fullNameEn ? String(emp.fullNameEn) : null,
      employeeNameKh: emp?.fullNameKh ? String(emp.fullNameKh) : null,
      branchId,
      branchName: branchRow?.branchName ? String(branchRow.branchName) : null,
      departmentId,
      departmentName: deptRow?.deptName ? String(deptRow.deptName) : null,
      requesterUserId,
      requesterName,
      subjectUserId,
      leaveTypeId,
      leaveTypeCode: leaveTypeRow?.code
        ? String(leaveTypeRow.code)
        : String(leave.leaveType),
      leaveTypeNameEn: leaveTypeRow?.nameEn
        ? String(leaveTypeRow.nameEn)
        : null,
      leaveTypeNameKh: leaveTypeRow?.nameKh
        ? String(leaveTypeRow.nameKh)
        : null,
      isPaid: leaveTypeRow?.isPaid !== false,
      startDate,
      endDate,
      totalDays: totalDaysStr,
      sickMonthTier:
        leave.sickMonthTier === null || leave.sickMonthTier === undefined
          ? null
          : Number(leave.sickMonthTier),
      status: leave.status as LeaveReviewSnapshotRecord['status'],
      reason: (leave.reason as string | null) ?? null,
      version: Number(leave.version ?? 1),
      balanceRemainingBefore,
      balanceRemainingAfter,
      overlappingDeptLeaveCount,
      overlappingBranchLeaveCount,
      lockedCycleIds,
      lockedWorkDates,
    };
  }

  async approveLeaveRequestInUow(
    uow: UnitOfWork,
    input: ApproveLeaveInUowInput,
  ): Promise<ApproveLeaveInUowResult> {
    const tx = unwrapUnitOfWork<TxLike>(uow, input.tenantId);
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

    if (
      !input.soloOwnerOverride &&
      uuidsEqualCaseInsensitive(emp?.userId, input.approverUserId)
    ) {
      throw new Error(
        'FOUR_EYES_VIOLATION:Subject employee cannot approve their own leave request.',
      );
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
      throw new Error(
        `LEAVE_OVERLAP_CONFLICT:${String(overlaps[0].leave_id)}`,
      );
    }

    const rawTotalDays = String(existing.totalDays ?? '0');
    const deductibleDaysStr = await this.resolveTxHolidayAdjustedDays(
      tx,
      input.tenantId,
      startDate,
      endDate,
      rawTotalDays,
    );

    let leaveTypeId = (existing.leaveTypeId as string | null) ?? null;
    if (!leaveTypeId && typeof tx.leaveType?.findFirst === 'function') {
      const normalizedCode = normalizeLeaveCode(
        String(existing.leaveType ?? ''),
      );
      const foundLt = await tx.leaveType.findFirst({
        where: {
          tenantId: input.tenantId,
          code: {
            in: [
              normalizedCode,
              String(existing.leaveType ?? '').trim().toUpperCase(),
            ],
          },
        },
        select: { leaveTypeId: true },
      });
      if (foundLt?.leaveTypeId) {
        leaveTypeId = String(foundLt.leaveTypeId);
      }
    }

    const nextStoredTotalDays =
      Number(deductibleDaysStr) > 0 ? deductibleDaysStr : rawTotalDays;
    if (typeof tx.leaveRequest.updateMany === 'function') {
      const claimed = await tx.leaveRequest.updateMany({
        where: {
          tenantId: input.tenantId,
          leaveId: input.leaveId,
          status: 'PENDING',
        },
        data: {
          status: 'APPROVED',
          ...(leaveTypeId ? { leaveTypeId } : {}),
          totalDays: nextStoredTotalDays,
        },
      });
      if (claimed.count === 0) {
        throw new Error('LEAVE_INVALID_STATUS:CONCURRENT_CLAIM_FAILED');
      }
    } else {
      await tx.leaveRequest.update({
        where: { tenantId: input.tenantId, leaveId: input.leaveId },
        data: {
          status: 'APPROVED',
          ...(leaveTypeId ? { leaveTypeId } : {}),
          totalDays: nextStoredTotalDays,
        },
      });
    }

    let deductedRemainingDays: string | null = null;
    if (leaveTypeId && Number(deductibleDaysStr) > 0) {
      const leaveType =
        typeof tx.leaveType?.findFirst === 'function'
          ? await tx.leaveType.findFirst({
              where: { tenantId: input.tenantId, leaveTypeId },
              select: { isPaid: true },
            })
          : await tx.leaveType.findUnique({
              where: {
                tenantId_leaveTypeId: {
                  tenantId: input.tenantId,
                  leaveTypeId,
                },
              },
              select: { isPaid: true },
            });
      if (leaveType?.isPaid !== false) {
        const year = startDate.getUTCFullYear();
        const balanceRows = await tx.$queryRaw<Array<Record<string, unknown>>>`
          UPDATE leave_balances
          SET
            used_days = used_days + ${deductibleDaysStr}::numeric,
            updated_at = NOW()
          WHERE tenant_id = ${input.tenantId}::uuid
            AND employee_id = ${employeeId}::uuid
            AND leave_type_id = ${leaveTypeId}::uuid
            AND year = ${year}::int
            AND (opening_days + accrued_days + carried_days - used_days) >= ${deductibleDaysStr}::numeric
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

    // D6/D19 Payroll Cutoff Check: NEVER mutate locked DailyAttendanceSummary rows;
    // emit forward-only PayrollAdjustment rows tagged LATE_LEAVE_POST_CUTOFF instead!
    const lockedSummaries =
      typeof tx.dailyAttendanceSummary.findMany === 'function'
        ? await tx.dailyAttendanceSummary.findMany({
            where: {
              tenantId: input.tenantId,
              employeeId,
              workDate: {
                gte: toUtcDayDate(startDate),
                lte: toUtcDayDate(endDate),
              },
              lockedByCycleId: { not: null },
            },
          })
        : [];
    const datesByCycle = new Map<string, string[]>();
    for (const s of lockedSummaries) {
      if (!s.lockedByCycleId) continue;
      const cid = String(s.lockedByCycleId);
      const dayStr = new Date(s.workDate as string | Date)
        .toISOString()
        .slice(0, 10);
      const list = datesByCycle.get(cid) ?? [];
      list.push(dayStr);
      datesByCycle.set(cid, list);
    }

    const lockedCycleIds = Array.from(datesByCycle.keys());
    const adjustmentIds: string[] = [];
    let postCutoffAdjustmentCreated = false;

    for (const originCycleId of lockedCycleIds) {
      const targetCycleId = await this.findNextOpenPayrollCycleId(
        tx,
        input.tenantId,
        originCycleId,
      );
      const lockedDates = datesByCycle.get(originCycleId) ?? [];
      let adjId: string | null = null;
      if (tx.payrollAdjustment) {
        const adj = await tx.payrollAdjustment.create({
          data: {
            tenantId: input.tenantId,
            employeeId,
            originCycleId,
            targetCycleId,
            componentCode: 'LATE_LEAVE_POST_CUTOFF',
            deltaAmountKhr: '0',
            sourceType: 'LATE_LEAVE_POST_CUTOFF',
            status: 'PENDING',
            approvalWorkflowId: input.workflowId ?? null,
            diffJson: {
              leaveId: input.leaveId,
              leaveType: String(existing.leaveType),
              startDate: startDate.toISOString().slice(0, 10),
              endDate: endDate.toISOString().slice(0, 10),
              deductedDays: deductibleDaysStr,
              lockedWorkDates: lockedDates,
              approvedByUserId: input.approverUserId,
              note: 'Leave approved after payroll attendance cutoff — forward-only adjustment (D6/D19).',
            },
          },
        });
        adjId = adj?.adjustmentId ? String(adj.adjustmentId) : null;
        if (adjId) adjustmentIds.push(adjId);
      }
      postCutoffAdjustmentCreated = true;

      await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.approverUserId,
          actorKind: 'HUMAN',
          workflowId: input.workflowId ?? null,
          action: 'LEAVE_POST_CUTOFF_ADJUSTMENT_CREATED',
          entityType: 'PayrollAdjustment',
          entityId: adjId ?? input.leaveId,
          isStatutoryOverride: false,
          summaryEn: `Created forward-only LATE_LEAVE_POST_CUTOFF adjustment for locked cycle ${originCycleId}.`,
          summaryKh: `បានបង្កើតការកែតម្រូវប្រាក់ខែក្រោយកាលកំណត់ LATE_LEAVE_POST_CUTOFF សម្រាប់វដ្តប្រាក់ខែដែលបានចាក់សោ។`,
          beforeAfterJson: {
            leaveId: input.leaveId,
            originCycleId,
            targetCycleId,
            adjustmentId: adjId,
            lockedWorkDates: lockedDates,
          },
        },
      });
    }

    const updated =
      (await tx.leaveRequest.findFirst({
        where: { tenantId: input.tenantId, leaveId: input.leaveId },
      })) ?? {
        ...existing,
        status: 'APPROVED',
        leaveTypeId,
        totalDays: nextStoredTotalDays,
      };

    const auditAction = 'LEAVE_REQUEST_APPROVED';
    await tx.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.approverUserId,
        actorKind: 'HUMAN',
        workflowId: input.workflowId ?? null,
        action: auditAction,
        entityType: 'LeaveRequest',
        entityId: input.leaveId,
        isStatutoryOverride: false,
        summaryEn: `Approved leave request ${input.leaveId} (${deductibleDaysStr}d).`,
        summaryKh: `បានអនុម័តសំណើសុំច្បាប់ ${input.leaveId}។`,
        beforeAfterJson: {
          before: { status: 'PENDING', totalDays: rawTotalDays },
          after: {
            status: 'APPROVED',
            deductedDays: deductibleDaysStr,
            remainingDays: deductedRemainingDays,
            postCutoffAdjustmentCreated,
            adjustmentIds,
            lockedCycleIds,
            comment: input.comment ?? null,
          },
        },
      },
    });

    return {
      leave: this.mapLeaveRequestRow(updated),
      deductedRemainingDays,
      auditAction,
      postCutoffAdjustmentCreated,
      adjustmentIds,
      lockedCycleIds,
    };
  }

  async transitionLeaveRequestStatusInUow(
    uow: UnitOfWork,
    input: TransitionLeaveStatusInUowInput,
  ): Promise<{ leave: LeaveRequestRecord; refundedRemainingDays: string | null }> {
    const tx = unwrapUnitOfWork<TxLike>(uow, input.tenantId);
    const existing = await tx.leaveRequest.findFirst({
      where: { tenantId: input.tenantId, leaveId: input.leaveId },
    });
    if (!existing) {
      throw new Error(`LEAVE_NOT_FOUND:${input.leaveId}`);
    }
    const prevStatus = String(existing.status);
    let refundedRemainingDays: string | null = null;

    if (prevStatus !== input.nextStatus) {
      await tx.leaveRequest.update({
        where: { tenantId: input.tenantId, leaveId: input.leaveId },
        data: { status: input.nextStatus },
      });
    }

    if (
      prevStatus === 'APPROVED' &&
      input.nextStatus === 'CANCELLED' &&
      input.refundIfApproved &&
      existing.leaveTypeId &&
      Number(existing.totalDays ?? '0') > 0
    ) {
      const startDate = new Date(existing.startDate as string | Date);
      const rows = await tx.$queryRaw<Array<Record<string, unknown>>>`
        UPDATE leave_balances
        SET
          used_days = GREATEST(0, used_days - ${String(existing.totalDays)}::numeric),
          updated_at = NOW()
        WHERE tenant_id = ${input.tenantId}::uuid
          AND employee_id = ${String(existing.employeeId)}::uuid
          AND leave_type_id = ${String(existing.leaveTypeId)}::uuid
          AND year = ${startDate.getUTCFullYear()}::int
        RETURNING (opening_days + accrued_days + carried_days - used_days) AS remaining_days
      `;
      if (rows.length > 0) {
        refundedRemainingDays = String(rows[0].remaining_days);
      }
    }

    await tx.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        workflowId: input.workflowId ?? null,
        action: input.auditAction,
        entityType: 'LeaveRequest',
        entityId: input.leaveId,
        isStatutoryOverride: false,
        summaryEn: `Leave request ${input.leaveId}: ${prevStatus} -> ${input.nextStatus}.`,
        summaryKh: `សំណើសុំច្បាប់ ${input.leaveId}: ${prevStatus} -> ${input.nextStatus}។`,
        beforeAfterJson: {
          before: { status: prevStatus },
          after: {
            status: input.nextStatus,
            note: input.note ?? null,
            refundedRemainingDays,
          },
        },
      },
    });

    return {
      leave: this.mapLeaveRequestRow({ ...existing, status: input.nextStatus }),
      refundedRemainingDays,
    };
  }

  async loadAttendanceExceptionReviewSnapshotInUow(
    uow: UnitOfWork,
    tenantId: string,
    exceptionId: string,
  ): Promise<AttendanceExceptionReviewSnapshotRecord | null> {
    const tx = unwrapUnitOfWork<TxLike>(uow, tenantId);
    const existing =
      typeof tx.attendanceException.findFirst === 'function'
        ? await tx.attendanceException.findFirst({
            where: { tenantId, exceptionId },
          })
        : (
            await tx.attendanceException.findMany({
              where: { tenantId, exceptionId },
              take: 1,
            })
          )[0] ?? null;
    if (!existing) return null;

    const employeeId = (existing.employeeId as string | null) ?? null;
    const workDate = toUtcDayDate(new Date(existing.workDate as string | Date));
    const detailsJson = (existing.detailsJson as Record<string, unknown>) ?? {};

    const emp = employeeId
      ? await tx.employee.findFirst({
          where: { tenantId, employeeId },
          select: {
            employeeCode: true,
            fullNameEn: true,
            fullNameKh: true,
            branchId: true,
            departmentId: true,
          },
        })
      : null;
    const branchId = emp?.branchId ? String(emp.branchId) : null;
    const departmentId = emp?.departmentId ? String(emp.departmentId) : null;

    const branchRow =
      branchId && typeof tx.branch?.findFirst === 'function'
        ? await tx.branch.findFirst({
            where: { tenantId, branchId },
            select: { branchName: true },
          })
        : null;
    const deptRow =
      departmentId && typeof tx.department?.findFirst === 'function'
        ? await tx.department.findFirst({
            where: { tenantId, departmentId },
            select: { deptName: true },
          })
        : null;

    let scheduledShift: AttendanceExceptionReviewSnapshotRecord['scheduledShift'] =
      null;
    let actualPunch: AttendanceExceptionReviewSnapshotRecord['actualPunch'] =
      null;
    let lockedByCycleId: string | null = null;

    if (employeeId) {
      const sched = await tx.savedDailySchedule.findUnique({
        where: {
          tenantId_employeeId_workDate: { tenantId, employeeId, workDate },
        },
      });
      if (sched) {
        const snap = (sched.resolvedShiftSnap as Record<string, unknown>) ?? {};
        scheduledShift = {
          shiftName: typeof snap.shiftName === 'string' ? snap.shiftName : null,
          startTime: typeof snap.startTime === 'string' ? snap.startTime : null,
          endTime: typeof snap.endTime === 'string' ? snap.endTime : null,
          attendanceMode: String(sched.attendanceMode ?? 'FIXED_SHIFT'),
        };
      }

      const punchId =
        typeof detailsJson.punchId === 'string' ? detailsJson.punchId : null;
      const punchRow = punchId
        ? await tx.attendancePunch.findFirst({
            where: { tenantId, punchId },
          })
        : await tx.attendancePunch.findFirst({
            where: {
              tenantId,
              employeeId,
              punchedAt: {
                gte: workDate,
                lte: new Date(workDate.getTime() + 86400000 - 1),
              },
            },
            orderBy: [{ punchedAt: 'asc' }],
          });
      if (punchRow) {
        actualPunch = {
          punchId: String(punchRow.punchId),
          punchedAt: new Date(punchRow.punchedAt as string | Date),
          source: String(punchRow.source),
          geofenceValid: Boolean(punchRow.geofenceValid),
          riskScore: Number(punchRow.riskScore ?? 0),
        };
      }

      const summaries = await tx.dailyAttendanceSummary.findMany({
        where: { tenantId, employeeId, workDate },
      });
      const locked = summaries.find((s) => Boolean(s.lockedByCycleId));
      if (locked?.lockedByCycleId) {
        lockedByCycleId = String(locked.lockedByCycleId);
      }
    }

    return {
      exceptionId: String(existing.exceptionId),
      tenantId,
      employeeId,
      employeeCode: emp?.employeeCode ? String(emp.employeeCode) : null,
      employeeNameEn: emp?.fullNameEn ? String(emp.fullNameEn) : null,
      employeeNameKh: emp?.fullNameKh ? String(emp.fullNameKh) : null,
      branchId,
      branchName: branchRow?.branchName ? String(branchRow.branchName) : null,
      departmentId,
      departmentName: deptRow?.deptName ? String(deptRow.deptName) : null,
      workDate,
      exceptionType: String(existing.exceptionType),
      status: String(existing.status),
      detailsJson,
      scheduledShift,
      actualPunch,
      lockedByCycleId,
    };
  }

  async writeAuditLogInUow(
    uow: UnitOfWork,
    input: AttendanceWormAuditInput,
  ): Promise<string | null> {
    const tx = unwrapUnitOfWork<TxLike>(uow, input.tenantId);
    const row = await tx.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        workflowId: input.workflowId ?? null,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        isStatutoryOverride: false,
        summaryEn: input.summaryEn,
        summaryKh: input.summaryKh,
        beforeAfterJson: input.beforeAfterJson,
      },
    });
    return row?.auditId ? String(row.auditId) : null;
  }

  private async hydrateLeaveApprovalSteps(
    tx: TxLike,
    tenantId: string,
    leaveIds: string[],
  ): Promise<Map<string, Array<Record<string, unknown>>>> {
    const result = new Map<string, Array<Record<string, unknown>>>();
    if (
      leaveIds.length === 0 ||
      typeof tx.approvalWorkflowInstance?.findMany !== 'function'
    ) {
      return result;
    }

    const wfRows = await tx.approvalWorkflowInstance.findMany({
      where: {
        tenantId,
        targetEntityType: 'LeaveRequest',
        targetEntityId: { in: leaveIds },
      },
      orderBy: [{ createdAt: 'desc' }],
    });
    if (wfRows.length === 0) {
      return result;
    }

    // Keep the most recent workflow per leave request
    const latestWfByLeaveId = new Map<string, Record<string, unknown>>();
    for (const wf of wfRows) {
      const targetId = String(wf.targetEntityId ?? '');
      if (targetId && !latestWfByLeaveId.has(targetId)) {
        latestWfByLeaveId.set(targetId, wf);
      }
    }

    const workflowIds = Array.from(latestWfByLeaveId.values())
      .map((wf) => String(wf.workflowId ?? ''))
      .filter(Boolean);

    const logsByWorkflowId = new Map<string, Array<Record<string, unknown>>>();
    const actorIds = new Set<string>();
    if (
      workflowIds.length > 0 &&
      typeof tx.approvalActionLog?.findMany === 'function'
    ) {
      const logRows = await tx.approvalActionLog.findMany({
        where: { tenantId, workflowId: { in: workflowIds } },
        orderBy: [{ stageOrder: 'asc' }, { decidedAt: 'asc' }],
      });
      for (const log of logRows) {
        const wfId = String(log.workflowId ?? '');
        if (!wfId) continue;
        const list = logsByWorkflowId.get(wfId) ?? [];
        list.push(log);
        logsByWorkflowId.set(wfId, list);
        if (typeof log.actorUserId === 'string' && log.actorUserId) {
          actorIds.add(log.actorUserId);
        }
      }
    }

    for (const wf of latestWfByLeaveId.values()) {
      const snap = wf.stepsSnapshot as { stages?: unknown[] } | null | undefined;
      if (Array.isArray(snap?.stages)) {
        for (const st of snap.stages) {
          const rec = st as Record<string, unknown>;
          if (Array.isArray(rec.resolvedApproverUserIds)) {
            for (const uid of rec.resolvedApproverUserIds) {
              if (typeof uid === 'string' && uid) actorIds.add(uid);
            }
          }
        }
      }
    }

    const actorNames = new Map<string, string>();
    const actorIdList = Array.from(actorIds);
    if (actorIdList.length > 0 && typeof tx.employee?.findMany === 'function') {
      const empRows = await tx.employee.findMany({
        where: { tenantId, userId: { in: actorIdList } },
        select: { userId: true, fullNameEn: true },
      });
      for (const e of empRows) {
        const uid = e.userId ? String(e.userId) : '';
        const name = e.fullNameEn ? String(e.fullNameEn).trim() : '';
        if (uid && name) {
          actorNames.set(uid.toLowerCase(), name);
        }
      }
    }
    const missingActorIds = actorIdList.filter(
      (uid) => !actorNames.has(uid.toLowerCase()),
    );
    if (
      missingActorIds.length > 0 &&
      typeof tx.userAccount?.findMany === 'function'
    ) {
      const uaRows = await tx.userAccount.findMany({
        where: { userId: { in: missingActorIds } },
        select: { userId: true, email: true },
      });
      for (const ua of uaRows) {
        const uid = ua.userId ? String(ua.userId) : '';
        const email = ua.email ? String(ua.email).trim() : '';
        if (uid && email) {
          actorNames.set(uid.toLowerCase(), email);
        }
      }
    }

    for (const [leaveId, wf] of latestWfByLeaveId.entries()) {
      const wfId = String(wf.workflowId ?? '');
      const logs = logsByWorkflowId.get(wfId) ?? [];
      const snap = wf.stepsSnapshot as { stages?: unknown[] } | null | undefined;
      const stages = Array.isArray(snap?.stages)
        ? (snap.stages as Array<Record<string, unknown>>)
        : [];
      const steps: Array<Record<string, unknown>> = [];

      if (stages.length > 0) {
        for (const st of stages) {
          const stageOrder = Number(st.stageOrder ?? steps.length + 1);
          const stageLogs = logs.filter(
            (l) => Number(l.stageOrder ?? 0) === stageOrder,
          );
          const latestLog =
            stageLogs.length > 0 ? stageLogs[stageLogs.length - 1] : null;
          const resolvedIds = Array.isArray(st.resolvedApproverUserIds)
            ? st.resolvedApproverUserIds.map(String)
            : [];
          const actorUid = latestLog?.actorUserId
            ? String(latestLog.actorUserId)
            : resolvedIds[0] ?? null;
          const actorName = actorUid
            ? actorNames.get(actorUid.toLowerCase()) ?? actorUid
            : null;
          const decidedAtIso =
            latestLog?.decidedAt instanceof Date
              ? latestLog.decidedAt.toISOString()
              : latestLog?.decidedAt
                ? new Date(String(latestLog.decidedAt)).toISOString()
                : null;
          const role =
            String(st.labelEn ?? st.approverRef ?? `Stage ${stageOrder}`).trim() ||
            `Stage ${stageOrder}`;
          const status = latestLog?.decision
            ? String(latestLog.decision)
            : wf.decision === 'APPROVED'
              ? 'APPROVED'
              : wf.decision === 'REJECTED' &&
                  Number(wf.currentStage ?? 1) === stageOrder
                ? 'REJECTED'
                : wf.decision === 'ESCALATED' &&
                    Number(wf.currentStage ?? 1) === stageOrder
                  ? 'ESCALATED'
                  : wf.decision === 'CANCELLED'
                    ? 'CANCELLED'
                    : 'PENDING';

          steps.push({
            stepOrder: stageOrder,
            role,
            stage: `Stage ${stageOrder}`,
            status,
            actorName,
            approverName: actorName,
            decidedBy: latestLog?.actorUserId ? actorName : null,
            decidedAt: decidedAtIso,
            timestamp: decidedAtIso,
            comment: latestLog?.comment ? String(latestLog.comment) : null,
          });
        }
      } else {
        for (const [idx, log] of logs.entries()) {
          const stageOrder = Number(log.stageOrder ?? idx + 1);
          const actorUid = log.actorUserId ? String(log.actorUserId) : null;
          const actorName = actorUid
            ? actorNames.get(actorUid.toLowerCase()) ?? actorUid
            : null;
          const decidedAtIso =
            log.decidedAt instanceof Date
              ? log.decidedAt.toISOString()
              : log.decidedAt
                ? new Date(String(log.decidedAt)).toISOString()
                : null;
          steps.push({
            stepOrder: stageOrder,
            role: `Stage ${stageOrder}`,
            stage: `Stage ${stageOrder}`,
            status: String(log.decision ?? wf.decision ?? 'PENDING'),
            actorName,
            approverName: actorName,
            decidedBy: actorName,
            decidedAt: decidedAtIso,
            timestamp: decidedAtIso,
            comment: log.comment ? String(log.comment) : null,
          });
        }
      }

      if (steps.length > 0) {
        result.set(leaveId, steps);
      }
    }

    return result;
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
