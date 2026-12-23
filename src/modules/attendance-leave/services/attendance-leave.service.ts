import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type AppendPunchInput,
  type AppendPunchResult,
  type ApproveLeaveRequestResult,
  type AttendanceExceptionRecord,
  type AttendancePunchRecord,
  type BranchGeofencePostgisQuery,
  type BranchGeofencePostgisResult,
  type CreateLeaveRequestInput,
  type CreateShiftScheduleTemplateInput,
  type DailyAttendanceSummaryRecord,
  type DailyScheduleListQuery,
  type DeductLeaveBalanceInput,
  type ExceptionListQuery,
  type HolidayCalendarRecord,
  type IAttendanceRepository,
  type LeaveBalanceDeductionResult,
  type LeaveBalanceListQuery,
  type LeaveBalanceRecord,
  type LeaveOverlapQuery,
  type LeaveRequestListQuery,
  type LeaveRequestRecord,
  type LeaveTypeRecord,
  type OverlappingLeaveRecord,
  type PolicyHierarchyQuery,
  type PunchListQuery,
  type PunchSourceKey,
  type SavedDailyScheduleInput,
  type SavedDailyScheduleRecord,
  type ShiftScheduleTemplateRecord,
  type SummaryListQuery,
} from '../data-access/interfaces/attendance.repository.interface';
import {
  AttendanceModeRegistry,
  type AttendanceModeEvalInput,
  type AttendanceModeEvalResult,
} from './attendance-mode.registry';
import {
  ATTENDANCE_INGEST_DEFAULTS,
  STATUTORY_NIGHT_WORK_WINDOW,
} from './constants/statutory-attendance.constants';
import {
  AntiSpoofingGeofenceService,
  type AntiSpoofingAssessment,
  type GeofenceCheckInput,
  type QrTotpTokenResult,
} from './sub-modules/anti-spoofing-geofence.service';
import {
  CrossMidnightSplitOtService,
  type SplitShiftOtInput,
  type SplitShiftOtResult,
} from './sub-modules/cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from './sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from './sub-modules/multi-punch-fsm-ingest.service';
import {
  PolicyInheritanceScheduleService,
  type EffectiveAttendancePolicy,
} from './sub-modules/policy-inheritance-schedule.service';
import {
  StatutoryLeaveGistService,
  type LeaveEntitlementEstimate,
} from './sub-modules/statutory-leave-gist.service';

export interface OfflinePunchSyncItem {
  employeeId: string;
  branchId: string;
  punchedAt: Date;
  source: PunchSourceKey;
  clientRequestId: string;
  shiftId?: string | null;
  dailySchedId?: string | null;
  deviceId?: string | null;
  latitude?: number;
  longitude?: number;
  accuracyMeters?: number | null;
  clockSkewSeconds?: number;
}

export interface OfflinePunchSyncItemResult {
  clientRequestId: string;
  accepted: boolean;
  deduplicated: boolean;
  punch?: AttendancePunchRecord;
  error?: string;
}

export interface OfflinePunchSyncBatchResult {
  total: number;
  acceptedCount: number;
  deduplicatedCount: number;
  rejectedCount: number;
  results: OfflinePunchSyncItemResult[];
}

/**
 * Layer 3 Facade Service for AttendanceLeaveModule.
 * Orchestrates all 6 bounded sub-modules and the 8-mode AttendanceModeRegistry
 * without any direct Prisma, HTTP, or file-export dependencies.
 */
@Injectable()
export class AttendanceLeaveService {
  constructor(
    @Inject(ATTENDANCE_REPOSITORY)
    private readonly attendanceRepo: IAttendanceRepository,
    private readonly modeRegistry: AttendanceModeRegistry,
    private readonly policySchedule: PolicyInheritanceScheduleService,
    private readonly fsmIngest: MultiPunchFsmIngestService,
    private readonly antiSpoofing: AntiSpoofingGeofenceService,
    private readonly splitOt: CrossMidnightSplitOtService,
    private readonly holidayClash: HolidayCalendarClashService,
    private readonly leaveGist: StatutoryLeaveGistService,
  ) {}

  getModuleStatus() {
    return {
      module: 'attendance-leave',
      status: 'ready',
      qrRotationSeconds: this.antiSpoofing.qrRotationSeconds,
      ibeaconAtt06EnabledInR1: this.antiSpoofing.ibeaconEnabledInR1,
      statutoryNightWindow: {
        start: STATUTORY_NIGHT_WORK_WINDOW.START_TIME,
        end: STATUTORY_NIGHT_WORK_WINDOW.END_TIME,
        reference: STATUTORY_NIGHT_WORK_WINDOW.LEGAL_REFERENCE,
      },
      supportedModes: this.modeRegistry.listModes(),
    };
  }

  listAttendanceModes() {
    return this.modeRegistry.listModes();
  }

  evaluateAttendanceMode(
    input: AttendanceModeEvalInput,
  ): AttendanceModeEvalResult {
    return this.modeRegistry.evaluate(input);
  }

  resolveEffectivePolicy(
    query: PolicyHierarchyQuery,
  ): Promise<EffectiveAttendancePolicy> {
    return this.policySchedule.resolveEffectivePolicy(query);
  }

  listShiftTemplates(
    tenantId: string,
    branchId?: string,
  ): Promise<ShiftScheduleTemplateRecord[]> {
    return this.attendanceRepo.listShiftTemplates(tenantId, branchId);
  }

  createShiftTemplate(
    input: CreateShiftScheduleTemplateInput,
  ): Promise<ShiftScheduleTemplateRecord> {
    return this.attendanceRepo.createShiftTemplate(input);
  }

  listDailySchedules(
    query: DailyScheduleListQuery,
  ): Promise<SavedDailyScheduleRecord[]> {
    return this.attendanceRepo.listDailySchedules(query);
  }

  upsertDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord> {
    return this.policySchedule.materializeDailySchedule(input);
  }

  listPunches(query: PunchListQuery): Promise<AttendancePunchRecord[]> {
    return this.attendanceRepo.listPunches(query);
  }

  ingestPunch(input: AppendPunchInput): Promise<AppendPunchResult> {
    return this.fsmIngest.ingestPunch(input);
  }

  /**
   * Batch offline Dexie punch queue sync (max 72h age) with clientRequestId idempotency.
   */
  async syncOfflinePunches(
    tenantId: string,
    items: OfflinePunchSyncItem[],
    now: Date = new Date(),
  ): Promise<OfflinePunchSyncBatchResult> {
    const maxAgeMs =
      ATTENDANCE_INGEST_DEFAULTS.OFFLINE_SYNC_MAX_AGE_HOURS * 3600 * 1000;
    const results: OfflinePunchSyncItemResult[] = [];
    let acceptedCount = 0;
    let deduplicatedCount = 0;
    let rejectedCount = 0;

    for (const item of items) {
      const ageMs = now.getTime() - item.punchedAt.getTime();
      if (ageMs > maxAgeMs) {
        rejectedCount += 1;
        results.push({
          clientRequestId: item.clientRequestId,
          accepted: false,
          deduplicated: false,
          error: `Offline punch exceeds ${ATTENDANCE_INGEST_DEFAULTS.OFFLINE_SYNC_MAX_AGE_HOURS}h sync window.`,
        });
        continue;
      }

      let geofenceValid = true;
      if (
        typeof item.latitude === 'number' &&
        typeof item.longitude === 'number'
      ) {
        const geo = await this.attendanceRepo.checkBranchGeofencePostgis({
          tenantId,
          branchId: item.branchId,
          latitude: item.latitude,
          longitude: item.longitude,
        });
        geofenceValid = geo ? geo.withinGeofence : true;
      }

      const ingested = await this.fsmIngest.ingestPunch({
        tenantId,
        employeeId: item.employeeId,
        branchId: item.branchId,
        shiftId: item.shiftId ?? null,
        dailySchedId: item.dailySchedId ?? null,
        deviceId: item.deviceId ?? null,
        punchedAt: item.punchedAt,
        source: item.source,
        geofenceValid,
        accuracyMeters: item.accuracyMeters ?? null,
        clockSkewSeconds: item.clockSkewSeconds ?? 0,
        clientRequestId: item.clientRequestId,
        idempotencyKey: item.clientRequestId,
      });

      if (ingested.deduplicated) {
        deduplicatedCount += 1;
      } else {
        acceptedCount += 1;
      }

      results.push({
        clientRequestId: item.clientRequestId,
        accepted: true,
        deduplicated: ingested.deduplicated,
        punch: ingested.punch,
      });
    }

    return {
      total: items.length,
      acceptedCount,
      deduplicatedCount,
      rejectedCount,
      results,
    };
  }

  generateBranchQrToken(
    tenantId: string,
    branchId: string,
    now: Date = new Date(),
  ): QrTotpTokenResult {
    return this.antiSpoofing.generateQrToken(tenantId, branchId, now);
  }

  checkBranchGeofencePostgis(
    query: BranchGeofencePostgisQuery,
  ): Promise<BranchGeofencePostgisResult | null> {
    return this.attendanceRepo.checkBranchGeofencePostgis(query);
  }

  listSummaries(
    query: SummaryListQuery,
  ): Promise<DailyAttendanceSummaryRecord[]> {
    return this.attendanceRepo.listSummaries(query);
  }

  listExceptions(
    query: ExceptionListQuery,
  ): Promise<AttendanceExceptionRecord[]> {
    return this.attendanceRepo.listExceptions(query);
  }

  assessGeofenceAndRisk(input: GeofenceCheckInput): AntiSpoofingAssessment {
    return this.antiSpoofing.assessCheckIn(input);
  }

  calculateNightAndSplitOt(input: SplitShiftOtInput): SplitShiftOtResult {
    return this.splitOt.calculateSplitAndNightOt(input);
  }

  getHolidayCalendar(
    tenantId: string,
    year: number,
  ): Promise<HolidayCalendarRecord[]> {
    return this.holidayClash.getTenantHolidayCalendar(tenantId, year);
  }

  listLeaveTypes(tenantId: string): Promise<LeaveTypeRecord[]> {
    return this.attendanceRepo.listLeaveTypes(tenantId);
  }

  listLeaveBalances(
    query: LeaveBalanceListQuery,
  ): Promise<LeaveBalanceRecord[]> {
    return this.attendanceRepo.listLeaveBalances(query);
  }

  listLeaveRequests(
    query: LeaveRequestListQuery,
  ): Promise<LeaveRequestRecord[]> {
    return this.attendanceRepo.listLeaveRequests(query);
  }

  async createLeaveRequest(
    input: CreateLeaveRequestInput,
  ): Promise<LeaveRequestRecord> {
    if (input.endDate.getTime() < input.startDate.getTime()) {
      throw new BadRequestException('endDate must be on or after startDate.');
    }
    const overlaps = await this.leaveGist.checkOverlaps({
      tenantId: input.tenantId,
      employeeId: input.employeeId,
      startDate: input.startDate,
      endDate: input.endDate,
    });
    if (overlaps.length > 0) {
      throw new ConflictException(
        `Leave request overlaps with existing leave (${overlaps[0].leaveId}).`,
      );
    }
    return this.attendanceRepo.createLeaveRequest(input);
  }

  async approveLeaveRequest(
    tenantId: string,
    leaveId: string,
    approverUserId: string,
    comment?: string,
  ): Promise<ApproveLeaveRequestResult> {
    try {
      return await this.attendanceRepo.approveLeaveRequestAtomic({
        tenantId,
        leaveId,
        approverUserId,
        comment,
      });
    } catch (err) {
      this.rethrowLeaveDomainError(err);
    }
  }

  async rejectLeaveRequest(
    tenantId: string,
    leaveId: string,
    approverUserId: string,
    comment?: string,
  ): Promise<LeaveRequestRecord> {
    try {
      return await this.attendanceRepo.rejectLeaveRequestAtomic({
        tenantId,
        leaveId,
        approverUserId,
        comment,
      });
    } catch (err) {
      this.rethrowLeaveDomainError(err);
    }
  }

  checkLeaveOverlaps(
    query: LeaveOverlapQuery,
  ): Promise<OverlappingLeaveRecord[]> {
    return this.leaveGist.checkOverlaps(query);
  }

  deductLeaveBalanceAtomic(
    input: DeductLeaveBalanceInput,
  ): Promise<LeaveBalanceDeductionResult> {
    return this.leaveGist.deductBalanceAtomic(input);
  }

  estimateAnnualLeaveEntitlement(
    completedYearsOfService: number,
  ): LeaveEntitlementEstimate {
    return this.leaveGist.computeAnnualLeaveEntitlement(
      completedYearsOfService,
    );
  }

  getSickLeavePayPercentage(monthTier: number): number {
    return this.leaveGist.getSickLeavePayPercentage(monthTier);
  }

  getSickLeavePayPercentageByDays(cumulativeDays: number): number {
    return this.leaveGist.getSickLeavePayPercentageByDays(cumulativeDays);
  }

  getSickLeaveTier(cumulativeDays: number): 1 | 2 | 3 {
    return this.leaveGist.getSickLeaveTier(cumulativeDays);
  }

  private rethrowLeaveDomainError(err: unknown): never {
    const message = err instanceof Error ? err.message : String(err);
    if (message.startsWith('LEAVE_NOT_FOUND:')) {
      throw new NotFoundException('Leave request not found.');
    }
    if (message.startsWith('FOUR_EYES_VIOLATION:')) {
      throw new ForbiddenException(
        'Four-Eyes Segregation of Duties violation: requester cannot approve their own leave request.',
      );
    }
    if (message.startsWith('LEAVE_OVERLAP_CONFLICT:')) {
      throw new ConflictException(
        'Leave request overlaps with an existing PENDING or APPROVED leave.',
      );
    }
    if (message.startsWith('LEAVE_INVALID_STATUS:')) {
      throw new ConflictException(
        'Only PENDING leave requests can be approved or rejected.',
      );
    }
    if (message.startsWith('INSUFFICIENT_LEAVE_BALANCE:')) {
      throw new BadRequestException(
        'Insufficient leave balance or missing balance ledger row.',
      );
    }
    throw err;
  }
}
