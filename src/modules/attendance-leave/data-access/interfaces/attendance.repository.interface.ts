import type {
  ListEnvelope,
  SortDirection,
} from '../../../../common/dto/list-query.dto';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import type { AttendanceModeKey } from '../../services/constants/statutory-attendance.constants';

export const ATTENDANCE_REPOSITORY = Symbol('ATTENDANCE_REPOSITORY');

export type PolicyLayerScopeKey = 'COMPANY' | 'BRANCH' | 'DEPT' | 'EMPLOYEE';

export type PunchSourceKey =
  | 'DEVICE_WS'
  | 'ADMS'
  | 'TCP'
  | 'PWA'
  | 'QR'
  | 'TELEGRAM'
  | 'MANUAL_ADJUSTED';

export type PunchDirectionKey = 'IN' | 'OUT' | 'AUTO';

export type FsmStateKey =
  | 'CHECKED_IN'
  | 'MEAL_BREAK_OUT'
  | 'MEAL_BREAK_IN'
  | 'CHECKED_OUT'
  | 'OVERTIME_OUT';

export type LeaveStatusKey =
  | 'DRAFT'
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED';

export type ExceptionResolutionAction = 'APPROVE' | 'REJECT';

export interface PolicyOverrideRecord {
  overrideId: string;
  tenantId: string;
  layerScope: PolicyLayerScopeKey;
  branchId: string | null;
  departmentId: string | null;
  employeeId: string | null;
  overrideRulesJson: Record<string, unknown>;
  effectivePolicy: Record<string, unknown> | null;
  validFrom: Date;
  validTo: Date | null;
  status: string;
}

export type RuleModuleScopeKey = 'ATTENDANCE_LEAVE' | 'LEAVE_POLICY';

export interface KnowledgeRuleSnapshotRecord {
  snapshotId: string;
  tenantId: string;
  moduleKey: RuleModuleScopeKey;
  versionTag: string;
  rulePayload: Record<string, unknown>;
  validFrom: Date;
  validTo: Date | null;
  isStatutoryOverride: boolean;
  status: string;
}

export interface PolicyHierarchyQuery {
  tenantId: string;
  branchId?: string | null;
  departmentId?: string | null;
  employeeId?: string | null;
  asOfDate: Date;
}

export interface SavedDailyScheduleInput {
  tenantId: string;
  employeeId: string;
  workDate: Date;
  shiftId?: string | null;
  holidayId?: string | null;
  dutyInstanceId?: string | null;
  attendanceMode: AttendanceModeKey;
  resolvedShiftSnap: Record<string, unknown>;
  isNight2205: boolean;
  isLocked?: boolean;
  lockedByUserId?: string | null;
}

export interface SavedDailyScheduleRecord {
  dailySchedId: string;
  tenantId: string;
  employeeId: string;
  shiftId: string | null;
  workDate: Date;
  attendanceMode: AttendanceModeKey;
  resolvedShiftSnap: Record<string, unknown>;
  isNight2205: boolean;
  isLocked: boolean;
}

export interface DailyScheduleListQuery {
  tenantId: string;
  employeeId?: string;
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  managerEmployeeId?: string;
  fromDate?: Date;
  toDate?: Date;
  q?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  limit?: number;
  forExport?: boolean;
}

export interface ShiftTemplateListQuery {
  tenantId: string;
  branchId?: string;
  branchIds?: string[];
  includeTenantDefaults?: boolean;
  q?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  limit?: number;
  forExport?: boolean;
}

export interface HolidayCalendarListQuery {
  tenantId: string;
  year: number;
  branchId?: string | null;
  q?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  limit?: number;
  forExport?: boolean;
}

export interface LeaveTypeListQuery {
  tenantId: string;
  q?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  limit?: number;
}

export interface ShiftScheduleTemplateRecord {
  shiftId: string;
  tenantId: string;
  branchId: string | null;
  shiftName: string;
  startTime: string | null;
  endTime: string | null;
  endDayOffset: number;
  durationMinutes: number | null;
  crossesMidnight: boolean;
  breakMinutes: number;
  breakPaid: boolean;
  graceMinutes: number;
  roundingMinutes: number;
  priority: number;
  weeklyPatternJson: Record<string, unknown>;
}

export interface CreateShiftScheduleTemplateInput {
  tenantId: string;
  branchId?: string | null;
  shiftName: string;
  startTime?: string | null;
  endTime?: string | null;
  endDayOffset?: number;
  durationMinutes?: number | null;
  crossesMidnight?: boolean;
  breakMinutes?: number;
  breakPaid?: boolean;
  graceMinutes?: number;
  roundingMinutes?: number;
  priority?: number;
  weeklyPatternJson: Record<string, unknown>;
}

export interface AppendPunchInput {
  tenantId: string;
  employeeId: string;
  branchId: string;
  shiftId?: string | null;
  dailySchedId?: string | null;
  deviceId?: string | null;
  rawLogId?: string | null;
  punchedAt: Date;
  clockSkewSeconds?: number;
  source: PunchSourceKey;
  latitude?: number | null;
  longitude?: number | null;
  geofenceValid?: boolean;
  debounced?: boolean;
  accuracyMeters?: number | null;
  fsmState?: FsmStateKey | null;
  overtimeMinutes?: number;
  nightMinutes2205?: number;
  riskScore?: number;
  selfieObjectKey?: string | null;
  clientRequestId?: string | null;
  idempotencyKey: string;
}

export interface AttendancePunchRecord {
  punchId: string;
  tenantId: string;
  employeeId: string;
  branchId: string;
  punchedAt: Date;
  source: PunchSourceKey;
  fsmState: FsmStateKey | null;
  geofenceValid: boolean;
  debounced: boolean;
  overtimeMinutes: number;
  nightMinutes2205: number;
  riskScore: number;
  clientRequestId: string | null;
  idempotencyKey: string;
  latitude?: number | null;
  longitude?: number | null;
  accuracyMeters?: number | null;
}

export interface PunchListQuery {
  tenantId: string;
  employeeId?: string;
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  managerEmployeeId?: string;
  source?: PunchSourceKey;
  q?: string;
  dateFrom?: Date;
  dateTo?: Date;
  fromDate?: Date;
  toDate?: Date;
  sortBy?: string;
  sortDir?: SortDirection;
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface AppendPunchResult {
  punch: AttendancePunchRecord;
  deduplicated: boolean;
}

export interface BranchGeofencePostgisQuery {
  tenantId: string;
  branchId: string;
  latitude: number;
  longitude: number;
  radiusOverrideMeters?: number;
}

export interface BranchGeofencePostgisResult {
  branchId: string;
  withinGeofence: boolean;
  geofenceConfigured: boolean;
  distanceMeters: number;
  radiusMeters: number;
}

export interface UpsertDailyAttendanceSummaryInput {
  tenantId: string;
  employeeId: string;
  workDate: Date;
  status?: string;
  attendanceMode: AttendanceModeKey;
  scanCount: number;
  presentDayFraction: string;
  halfDayFlag: boolean;
  workedMinutes: number | null;
  dayNormalMinutes: number;
  night2205NormalMinutes: number;
  dayOtMinutes: number;
  nightOt2205Minutes: number;
  anomaliesJson?: Record<string, unknown> | null;
}

export interface CreateAttendanceExceptionInput {
  tenantId: string;
  employeeId?: string | null;
  rawLogId?: string | null;
  workDate: Date;
  exceptionType: string;
  detailsJson: Record<string, unknown>;
}

export interface UserEmployeeScopeRecord {
  employeeId: string;
  branchId: string;
  departmentId?: string | null;
}

export interface EmployeeScopeTargetRecord {
  employeeId: string;
  userId: string | null;
  branchId: string;
  departmentId: string;
  managerId: string | null;
}

export interface LeaveRequestScopeTargetRecord {
  leaveId: string;
  status: LeaveStatusKey;
  employeeId: string;
  userId: string | null;
  branchId: string | null;
  departmentId: string | null;
  managerId: string | null;
  requesterId: string | null;
}

export interface AttendanceExceptionScopeTargetRecord {
  exceptionId: string;
  status: string;
  employeeId: string | null;
  userId: string | null;
  branchId: string | null;
  departmentId: string | null;
  managerId: string | null;
}

export interface DailyAttendanceSummaryRecord {
  summaryId: string;
  tenantId: string;
  employeeId: string;
  employeeCode: string | null;
  fullNameEn: string | null;
  fullNameKh: string | null;
  workDate: Date;
  version: number;
  status: string;
  attendanceMode: AttendanceModeKey;
  scanCount: number;
  presentDayFraction: string;
  halfDayFlag: boolean;
  absentDayFraction: string;
  leaveDayFraction: string;
  workedMinutes: number | null;
  dayNormalMinutes: number;
  night2205NormalMinutes: number;
  dayOtMinutes: number;
  nightOt2205Minutes: number;
  lateMinutes: number;
  earlyLeaveMinutes: number;
}

export interface SummaryListQuery {
  tenantId: string;
  employeeId?: string;
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  managerEmployeeId?: string;
  q?: string;
  dateFrom?: Date;
  dateTo?: Date;
  fromDate?: Date;
  toDate?: Date;
  status?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface AttendanceExceptionRecord {
  exceptionId: string;
  tenantId: string;
  employeeId: string | null;
  employeeCode: string | null;
  fullNameEn: string | null;
  fullNameKh: string | null;
  rawLogId: string | null;
  workDate: Date;
  exceptionType: string;
  detailsJson: Record<string, unknown>;
  status: string;
  createdAt: Date;
}

export interface ExceptionListQuery {
  tenantId: string;
  employeeId?: string;
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  managerEmployeeId?: string;
  q?: string;
  dateFrom?: Date;
  dateTo?: Date;
  fromDate?: Date;
  toDate?: Date;
  status?: string;
  exceptionType?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface ResolveAttendanceExceptionInput {
  tenantId: string;
  exceptionId: string;
  actorUserId: string;
  action: ExceptionResolutionAction;
  resolutionNote: string;
}

export interface ResolveAttendanceExceptionResult {
  exception: AttendanceExceptionRecord;
  summary: DailyAttendanceSummaryRecord | null;
  auditAction: string;
}

export interface LeaveTypeRecord {
  leaveTypeId: string;
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  isPaid: boolean;
  annualQuotaDays: string;
  requiresDoc: boolean;
  isStatutory: boolean;
}

export interface LeaveBalanceRecord {
  balanceId: string;
  tenantId: string;
  employeeId: string;
  employeeCode: string | null;
  employeeNameEn: string | null;
  employeeNameKh: string | null;
  leaveTypeId: string;
  leaveTypeCode: string | null;
  leaveTypeNameEn: string | null;
  leaveTypeNameKh: string | null;
  year: number;
  openingDays: string;
  accruedDays: string;
  usedDays: string;
  carriedDays: string;
  remainingDays: string;
  pendingDays?: string;
}

export interface LeaveBalanceListQuery {
  tenantId: string;
  employeeId?: string;
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  managerEmployeeId?: string;
  leaveTypeId?: string;
  year?: number;
  q?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  limit?: number;
  forExport?: boolean;
}

export interface LeaveRequestRecord {
  leaveId: string;
  tenantId: string;
  employeeId: string;
  leaveTypeId: string | null;
  leaveType: string;
  startDate: Date;
  endDate: Date;
  totalDays: string;
  sickMonthTier: number | null;
  status: LeaveStatusKey;
  reason: string | null;
  createdAt: Date;
}

export interface LeaveRequestListQuery {
  tenantId: string;
  employeeId?: string;
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  managerEmployeeId?: string;
  status?: LeaveStatusKey;
  leaveType?: string;
  q?: string;
  dateFrom?: Date;
  dateTo?: Date;
  fromDate?: Date;
  toDate?: Date;
  sortBy?: string;
  sortDir?: SortDirection;
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface LeaveWorkflowSpawnMeta {
  leaveId: string;
  targetVersion: number;
  requesterUserId: string;
  subjectUserId: string | null;
  branchId: string | null;
  departmentId: string | null;
}

export interface CreateLeaveRequestInput {
  tenantId: string;
  employeeId: string;
  actorUserId?: string | null;
  leaveTypeId?: string | null;
  leaveType: string;
  startDate: Date;
  endDate: Date;
  totalDays: string;
  sickMonthTier?: number | null;
  reason?: string | null;
  startWorkflow?: (
    uow: UnitOfWork,
    meta: LeaveWorkflowSpawnMeta,
  ) => Promise<void>;
}

export interface LeaveReviewSnapshotRecord {
  leaveId: string;
  tenantId: string;
  employeeId: string;
  employeeCode: string | null;
  employeeNameEn: string | null;
  employeeNameKh: string | null;
  branchId: string | null;
  branchName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  requesterUserId: string | null;
  requesterName: string | null;
  subjectUserId: string | null;
  leaveTypeId: string | null;
  leaveTypeCode: string;
  leaveTypeNameEn: string | null;
  leaveTypeNameKh: string | null;
  isPaid: boolean;
  startDate: Date;
  endDate: Date;
  totalDays: string;
  sickMonthTier: number | null;
  status: LeaveStatusKey;
  reason: string | null;
  version: number;
  balanceRemainingBefore: string | null;
  balanceRemainingAfter: string | null;
  overlappingDeptLeaveCount: number;
  overlappingBranchLeaveCount: number;
  lockedCycleIds: string[];
  lockedWorkDates: string[];
}

export interface ApproveLeaveInUowInput {
  tenantId: string;
  leaveId: string;
  approverUserId: string;
  workflowId?: string | null;
  comment?: string;
  soloOwnerOverride?: boolean;
}

export interface ApproveLeaveInUowResult extends ApproveLeaveRequestResult {
  postCutoffAdjustmentCreated: boolean;
  adjustmentIds: string[];
  lockedCycleIds: string[];
}

export interface TransitionLeaveStatusInUowInput {
  tenantId: string;
  leaveId: string;
  nextStatus: 'DRAFT' | 'PENDING' | 'REJECTED' | 'CANCELLED';
  actorUserId: string;
  workflowId?: string | null;
  note?: string | null;
  auditAction: string;
  refundIfApproved?: boolean;
}

export interface AttendanceExceptionReviewSnapshotRecord {
  exceptionId: string;
  tenantId: string;
  employeeId: string | null;
  employeeCode: string | null;
  employeeNameEn: string | null;
  employeeNameKh: string | null;
  branchId: string | null;
  branchName: string | null;
  departmentId: string | null;
  departmentName: string | null;
  workDate: Date;
  exceptionType: string;
  status: string;
  detailsJson: Record<string, unknown>;
  scheduledShift: {
    shiftName: string | null;
    startTime: string | null;
    endTime: string | null;
    attendanceMode: string;
  } | null;
  actualPunch: {
    punchId: string;
    punchedAt: Date;
    source: string;
    geofenceValid: boolean;
    riskScore: number;
  } | null;
  lockedByCycleId: string | null;
}

export interface ResolveExceptionInUowInput extends ResolveAttendanceExceptionInput {
  workflowId?: string | null;
  soloOwnerOverride?: boolean;
}

export interface ResolveExceptionInUowResult
  extends ResolveAttendanceExceptionResult {
  postCutoffAdjustmentCreated: boolean;
  adjustmentId: string | null;
  lockedByCycleId: string | null;
}

export interface AttendanceWormAuditInput {
  tenantId: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string;
  workflowId?: string | null;
  summaryEn: string;
  summaryKh: string;
  beforeAfterJson: Record<string, unknown>;
}

export interface ApproveLeaveRequestInput {
  tenantId: string;
  leaveId: string;
  approverUserId: string;
  comment?: string;
}

export interface ApproveLeaveRequestResult {
  leave: LeaveRequestRecord;
  deductedRemainingDays: string | null;
  auditAction: string;
}

export interface RejectLeaveRequestInput {
  tenantId: string;
  leaveId: string;
  approverUserId: string;
  comment?: string;
}

export interface CancelLeaveRequestInput {
  tenantId: string;
  leaveId: string;
  actorUserId: string;
  allowApprovedCancel: boolean;
  reason?: string;
}

export interface CancelLeaveRequestResult {
  leave: LeaveRequestRecord;
  refundedRemainingDays: string | null;
  auditAction: string;
}

export interface LeaveOverlapQuery {
  tenantId: string;
  employeeId: string;
  startDate: Date;
  endDate: Date;
  excludeLeaveId?: string;
}

export interface OverlappingLeaveRecord {
  leaveId: string;
  leaveType: string;
  startDate: Date;
  endDate: Date;
  status: LeaveStatusKey;
}

export interface DeductLeaveBalanceInput {
  tenantId: string;
  employeeId: string;
  leaveTypeId: string;
  year: number;
  daysToDeduct: string;
}

export interface LeaveBalanceDeductionResult {
  balanceId: string;
  employeeId: string;
  leaveTypeId: string;
  year: number;
  remainingDays: string;
}

export interface HolidayCalendarRecord {
  holidayId: string;
  tenantId: string;
  branchId?: string | null;
  source?: 'COMPANY' | 'BRANCH';
  officialKhDate: Date;
  observedDate: Date;
  holidayNameKh: string;
  holidayNameEn: string;
  calendarMode: string;
  clashRules: Record<string, unknown>;
  year: number;
}

export interface CreateHolidayCalendarInput {
  tenantId: string;
  branchId?: string | null;
  officialKhDate: Date;
  observedDate: Date;
  holidayNameKh: string;
  holidayNameEn: string;
  calendarMode?: string;
  clashRules: Record<string, unknown>;
  year: number;
}

export interface ImportHolidaysAtomicInput {
  tenantId: string;
  actorUserId: string;
  items: CreateHolidayCalendarInput[];
}

export interface ImportHolidaysAtomicResult {
  createdCount: number;
  updatedCount: number;
  auditId: string | null;
}

export interface LeaveSodViolationAuditInput {
  tenantId: string;
  leaveId: string;
  actorUserId: string;
  workflowId?: string | null;
  attemptedAction: 'APPROVE' | 'REJECT' | 'CANCEL_APPROVED';
}

export interface LeaveBulkDecisionAuditInput {
  tenantId: string;
  actorUserId: string;
  decision: 'APPROVE' | 'REJECT';
  total: number;
  succeeded: number;
  failed: number;
  leaveIds: string[];
  reason?: string | null;
}

/**
 * Layer 3 -> Layer 4 Repository Contract for Attendance & Leave.
 * Implementations live exclusively in `data-access/prisma/`.
 */
export interface IAttendanceRepository {
  resolvePolicyHierarchy(
    query: PolicyHierarchyQuery,
  ): Promise<PolicyOverrideRecord[]>;

  findActiveKnowledgeRuleSnapshot?(
    tenantId: string,
    moduleKey: RuleModuleScopeKey,
    asOfDate: Date,
  ): Promise<KnowledgeRuleSnapshotRecord | null>;

  upsertSavedDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord>;

  listDailySchedules(
    query: DailyScheduleListQuery,
  ): Promise<SavedDailyScheduleRecord[]>;

  findDailyScheduleForDate?(
    tenantId: string,
    employeeId: string,
    workDate: Date,
  ): Promise<SavedDailyScheduleRecord | null>;

  listShiftTemplates(
    tenantId: string,
    branchId?: string,
    options?: Omit<ShiftTemplateListQuery, 'tenantId' | 'branchId'>,
  ): Promise<ShiftScheduleTemplateRecord[]>;

  findShiftTemplateById?(
    tenantId: string,
    shiftId: string,
    uow?: UnitOfWork,
  ): Promise<ShiftScheduleTemplateRecord | null>;

  createShiftTemplate(
    input: CreateShiftScheduleTemplateInput,
    uow?: UnitOfWork,
  ): Promise<ShiftScheduleTemplateRecord>;

  appendPunchWithIdempotency(
    input: AppendPunchInput,
  ): Promise<AppendPunchResult>;

  findPunchByIdempotencyKey?(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<AttendancePunchRecord | null>;

  consumeQrStepNonce?(
    tenantId: string,
    branchId: string,
    employeeId: string,
    stepCounter: number,
    ttlSeconds?: number,
  ): Promise<boolean>;

  listPunches(
    query: PunchListQuery,
  ): Promise<ListEnvelope<AttendancePunchRecord>>;

  findLatestPunch(
    tenantId: string,
    employeeId: string,
    beforeOrAt?: Date,
  ): Promise<AttendancePunchRecord | null>;

  findPunchesForDay(
    tenantId: string,
    employeeId: string,
    workDate: Date,
  ): Promise<AttendancePunchRecord[]>;

  resolveUserEmployeeScope(
    tenantId: string,
    userId: string,
  ): Promise<UserEmployeeScopeRecord | null>;

  findEmployeeScopeTarget?(
    tenantId: string,
    employeeId: string,
  ): Promise<EmployeeScopeTargetRecord | null>;

  findLeaveRequestScopeTarget?(
    tenantId: string,
    leaveId: string,
  ): Promise<LeaveRequestScopeTargetRecord | null>;

  findAttendanceExceptionScopeTarget?(
    tenantId: string,
    exceptionId: string,
  ): Promise<AttendanceExceptionScopeTargetRecord | null>;

  checkBranchGeofencePostgis(
    query: BranchGeofencePostgisQuery,
  ): Promise<BranchGeofencePostgisResult | null>;

  upsertDailyAttendanceSummary(
    input: UpsertDailyAttendanceSummaryInput,
  ): Promise<DailyAttendanceSummaryRecord>;

  createAttendanceException(
    input: CreateAttendanceExceptionInput,
  ): Promise<AttendanceExceptionRecord>;

  resolveAttendanceExceptionAtomic?(
    input: ResolveAttendanceExceptionInput,
  ): Promise<ResolveAttendanceExceptionResult>;

  listSummaries(
    query: SummaryListQuery,
  ): Promise<ListEnvelope<DailyAttendanceSummaryRecord>>;

  listExceptions(
    query: ExceptionListQuery,
  ): Promise<ListEnvelope<AttendanceExceptionRecord>>;

  findOverlappingLeaveGiST(
    query: LeaveOverlapQuery,
  ): Promise<OverlappingLeaveRecord[]>;

  deductLeaveBalanceAtomic(
    input: DeductLeaveBalanceInput,
  ): Promise<LeaveBalanceDeductionResult>;

  listLeaveTypes(
    tenantId: string,
    options?: Omit<LeaveTypeListQuery, 'tenantId'>,
  ): Promise<LeaveTypeRecord[]>;

  listLeaveBalances(
    query: LeaveBalanceListQuery,
  ): Promise<LeaveBalanceRecord[]>;

  listLeaveRequests(
    query: LeaveRequestListQuery,
  ): Promise<ListEnvelope<LeaveRequestRecord>>;

  createLeaveRequest(
    input: CreateLeaveRequestInput,
  ): Promise<LeaveRequestRecord>;

  getYtdSickLeaveDays(
    tenantId: string,
    employeeId: string,
    year: number,
  ): Promise<number>;

  approveLeaveRequestAtomic(
    input: ApproveLeaveRequestInput,
  ): Promise<ApproveLeaveRequestResult>;

  rejectLeaveRequestAtomic(
    input: RejectLeaveRequestInput,
  ): Promise<LeaveRequestRecord>;

  cancelLeaveRequestAtomic?(
    input: CancelLeaveRequestInput,
  ): Promise<CancelLeaveRequestResult>;

  findHolidayCalendar(
    tenantId: string,
    year: number,
    options?: Omit<HolidayCalendarListQuery, 'tenantId' | 'year'>,
  ): Promise<HolidayCalendarRecord[]>;

  findHolidayById?(
    tenantId: string,
    holidayId: string,
    uow?: UnitOfWork,
  ): Promise<HolidayCalendarRecord | null>;

  createHolidayCalendar(
    input: CreateHolidayCalendarInput,
    uow?: UnitOfWork,
  ): Promise<HolidayCalendarRecord>;

  branchExistsInTenant?(tenantId: string, branchId: string): Promise<boolean>;

  loadLeaveReviewSnapshotInUow?(
    uow: UnitOfWork,
    tenantId: string,
    leaveId: string,
  ): Promise<LeaveReviewSnapshotRecord | null>;

  approveLeaveRequestInUow?(
    uow: UnitOfWork,
    input: ApproveLeaveInUowInput,
  ): Promise<ApproveLeaveInUowResult>;

  transitionLeaveRequestStatusInUow?(
    uow: UnitOfWork,
    input: TransitionLeaveStatusInUowInput,
  ): Promise<{ leave: LeaveRequestRecord; refundedRemainingDays: string | null }>;

  loadAttendanceExceptionReviewSnapshotInUow?(
    uow: UnitOfWork,
    tenantId: string,
    exceptionId: string,
  ): Promise<AttendanceExceptionReviewSnapshotRecord | null>;

  resolveAttendanceExceptionInUow?(
    uow: UnitOfWork,
    input: ResolveExceptionInUowInput,
  ): Promise<ResolveExceptionInUowResult>;

  writeAuditLogInUow?(
    uow: UnitOfWork,
    input: AttendanceWormAuditInput,
  ): Promise<string | null>;

  importHolidaysAtomic?(
    input: ImportHolidaysAtomicInput,
  ): Promise<ImportHolidaysAtomicResult>;

  recordLeaveSodViolationAudit?(
    input: LeaveSodViolationAuditInput,
  ): Promise<string | null>;

  recordLeaveBulkDecisionAudit?(
    input: LeaveBulkDecisionAuditInput,
  ): Promise<string | null>;
}
