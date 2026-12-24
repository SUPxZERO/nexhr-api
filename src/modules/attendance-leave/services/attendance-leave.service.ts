import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { FrozenRuleContext } from '../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import {
  ATTENDANCE_REPOSITORY,
  type AppendPunchInput,
  type AppendPunchResult,
  type ApproveLeaveRequestResult,
  type AttendanceExceptionRecord,
  type AttendancePunchRecord,
  type BranchGeofencePostgisQuery,
  type BranchGeofencePostgisResult,
  type CreateHolidayCalendarInput,
  type CreateLeaveRequestInput,
  type CreateShiftScheduleTemplateInput,
  type DailyAttendanceSummaryRecord,
  type DailyScheduleListQuery,
  type DeductLeaveBalanceInput,
  type ExceptionListQuery,
  type FsmStateKey,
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
  type UserEmployeeScopeRecord,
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
import {
  HolidayCalendarClashService,
  type HolidayClashResolution,
} from './sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from './sub-modules/multi-punch-fsm-ingest.service';
import {
  PolicyInheritanceScheduleService,
  type EffectiveAttendancePolicy,
} from './sub-modules/policy-inheritance-schedule.service';
import {
  StatutoryLeaveGistService,
  type LeaveEntitlementEstimate,
} from './sub-modules/statutory-leave-gist.service';

export interface IngestPunchCommand extends AppendPunchInput {
  qrToken?: string | null;
  mockLocationDetected?: boolean;
  hasSelfie?: boolean;
  serverReceivedAt?: Date;
}

export interface CreateHolidayCommand {
  tenantId: string;
  officialKhDate: Date;
  holidayNameKh: string;
  holidayNameEn: string;
  calendarMode?: string;
  year?: number;
  isAnnualLeaveOverlap?: boolean;
  isConsecutiveHoliday?: boolean;
  hasRestDaySwap?: boolean;
  isCustomTenantOverride?: boolean;
  weekendRestDayIndexes?: number[];
}

export interface CreateHolidayResult extends HolidayCalendarRecord {
  clashResolution: HolidayClashResolution;
}

export interface OfflinePunchSyncItem {
  employeeId: string;
  branchId: string;
  punchedAt: Date;
  source: PunchSourceKey;
  clientRequestId: string;
  shiftId?: string | null;
  dailySchedId?: string | null;
  deviceId?: string | null;
  qrToken?: string | null;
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
    @Optional()
    private readonly rulePipeline: RulePipelineRunner = new RulePipelineRunner(),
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

  async upsertDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord> {
    try {
      return await this.policySchedule.materializeDailySchedule(input);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('SCHEDULE_LOCKED:')) {
        throw new ConflictException(
          'Cannot modify a locked SavedDailySchedule snapshot.',
        );
      }
      throw err;
    }
  }

  resolveUserEmployeeScope(
    tenantId: string,
    userId: string,
  ): Promise<UserEmployeeScopeRecord | null> {
    return this.attendanceRepo.resolveUserEmployeeScope(tenantId, userId);
  }

  listPunches(query: PunchListQuery): Promise<AttendancePunchRecord[]> {
    return this.attendanceRepo.listPunches(query);
  }

  async ingestPunch(input: IngestPunchCommand): Promise<AppendPunchResult> {
    const serverReceivedAt = input.serverReceivedAt ?? new Date();

    // SEC-14 / C6: Enforce ±1 step TOTP QR validation on QR check-ins
    if (input.source === 'QR') {
      if (
        !input.qrToken ||
        !this.antiSpoofing.verifyQrToken(
          input.tenantId,
          input.branchId,
          input.qrToken,
          input.punchedAt,
        )
      ) {
        throw new ForbiddenException('Invalid or expired QR check-in token.');
      }
    }

    const latestPunch =
      typeof this.attendanceRepo.findLatestPunch === 'function'
        ? await this.attendanceRepo.findLatestPunch(
            input.tenantId,
            input.employeeId,
          )
        : null;

    const dayPunches =
      typeof this.attendanceRepo.findPunchesForDay === 'function'
        ? await this.attendanceRepo.findPunchesForDay(
            input.tenantId,
            input.employeeId,
            input.punchedAt,
          )
        : [];

    let geoResult: BranchGeofencePostgisResult | null = null;
    if (
      typeof input.latitude === 'number' &&
      typeof input.longitude === 'number' &&
      typeof this.attendanceRepo.checkBranchGeofencePostgis === 'function'
    ) {
      geoResult = await this.attendanceRepo.checkBranchGeofencePostgis({
        tenantId: input.tenantId,
        branchId: input.branchId,
        latitude: input.latitude,
        longitude: input.longitude,
      });
    }

    const frozenCtx: FrozenRuleContext = {
      snapshotId: `att-${input.tenantId}`,
      tenantId: input.tenantId,
      moduleKey: 'attendance-leave',
      frozenHash: createHash('sha256')
        .update(`${input.tenantId}:${input.branchId}:${input.source}`)
        .digest('hex'),
      validFrom: serverReceivedAt,
      validTo: null,
      rulesPayload: {
        source: input.source,
        geofenceConfigured: geoResult ? geoResult.geofenceConfigured : true,
      },
    };

    interface PunchPipelineFacts {
      input: IngestPunchCommand;
      latestPunch: AttendancePunchRecord | null;
      dayPunches: AttendancePunchRecord[];
      geoResult: BranchGeofencePostgisResult | null;
      serverReceivedAt: Date;
    }

    interface PunchRuleOutcome {
      code: string;
      severity: number;
      detail: string;
    }

    interface PunchPipelineExplain {
      traceId: string;
      anomalyCount: number;
      topAnomaly: string | null;
    }

    const typedPipeline = this.rulePipeline as unknown as RulePipelineRunner<
      PunchPipelineFacts,
      PunchPipelineFacts,
      PunchRuleOutcome,
      PunchRuleOutcome[],
      PunchPipelineExplain
    >;

    const pipelineResult = await typedPipeline.execute(
      { input, latestPunch, dayPunches, geoResult, serverReceivedAt },
      frozenCtx,
      {
        factNormalizer: {
          normalize: (raw) => raw,
        },
        ruleEvaluator: {
          evaluate: (facts) => {
            const transition = this.fsmIngest.evaluateTransition(
              facts.latestPunch?.fsmState ?? null,
              facts.latestPunch?.punchedAt ?? null,
              facts.input.punchedAt,
              facts.serverReceivedAt,
            );

            const hasCoords =
              typeof facts.input.latitude === 'number' &&
              typeof facts.input.longitude === 'number';
            const geofenceConfigured = facts.geoResult
              ? facts.geoResult.geofenceConfigured
              : !hasCoords
                ? true
                : false;

            const antiSpoof = hasCoords
              ? this.antiSpoofing.assessCheckIn({
                  latitude: facts.input.latitude!,
                  longitude: facts.input.longitude!,
                  branchCenterLat: facts.input.latitude!,
                  branchCenterLng: facts.input.longitude!,
                  accuracyMeters: facts.input.accuracyMeters ?? null,
                  mockLocationDetected: facts.input.mockLocationDetected,
                  clockSkewSeconds: facts.input.clockSkewSeconds ?? 0,
                  hasSelfie: facts.input.hasSelfie,
                  geofenceConfigured,
                  precomputedGeofenceValid: facts.geoResult
                    ? facts.geoResult.withinGeofence
                    : false,
                  precomputedDistanceMeters: facts.geoResult?.distanceMeters ?? 0,
                })
              : {
                  distanceMeters: 0,
                  geofenceValid: facts.input.geofenceValid ?? true,
                  riskScore:
                    Math.abs(facts.input.clockSkewSeconds ?? 0) >
                    ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS
                      ? 20
                      : 0,
                  requiresHumanReview: false,
                  signals:
                    Math.abs(facts.input.clockSkewSeconds ?? 0) >
                    ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS
                      ? ['EXCESSIVE_CLOCK_SKEW']
                      : [],
                };

            const anomalies: PunchRuleOutcome[] = [];
            for (const sig of antiSpoof.signals) {
              anomalies.push({
                code: sig,
                severity:
                  sig === 'MOCK_LOCATION_FLAG' || sig === 'OUTSIDE_GEOFENCE'
                    ? 90
                    : sig === 'UNCONFIGURED_GEOFENCE'
                      ? 60
                      : 40,
                detail: `Signal ${sig} detected during punch ingest.`,
              });
            }
            if (transition.debounced) {
              anomalies.push({
                code: 'DEBOUNCED_DUPLICATE',
                severity: 20,
                detail: `Punch within ${ATTENDANCE_INGEST_DEFAULTS.DEBOUNCE_WINDOW_SECONDS}s debounce window.`,
              });
            }
            if (transition.clockSkewFlagged) {
              anomalies.push({
                code: 'EXCESSIVE_CLOCK_SKEW',
                severity: 55,
                detail: `Clock skew exceeded ${ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS}s.`,
              });
            }
            if (transition.requiresCheckoutAutoReg) {
              anomalies.push({
                code: 'MISSING_CHECKOUT_AUTO_REG',
                severity: 70,
                detail: `Previous check-in exceeded ${ATTENDANCE_INGEST_DEFAULTS.MISSING_CHECKOUT_AUTO_REG_HOURS}h.`,
              });
            }
            if (antiSpoof.requiresHumanReview) {
              anomalies.push({
                code: 'ELEVATED_SPOOF_RISK',
                severity: 85,
                detail: `Composite anti-spoofing riskScore=${antiSpoof.riskScore}.`,
              });
            }

            return anomalies;
          },
        },
        filterStrategy: {
          filter: (evaluated) => evaluated,
        },
        rankStrategy: {
          rank: (filtered) => {
            const sorted = [...filtered].sort((a, b) => b.severity - a.severity);
            return sorted;
          },
        },
        explainBuilder: {
          build: (_facts, ranked, _ctx, trace) => ({
            traceId: trace.traceId,
            anomalyCount: ranked.length,
            topAnomaly: ranked[0]?.code ?? null,
          }),
        },
      },
    );

    // Compute canonical FSM/anti-spoof/mode values deterministically
    const transition = this.fsmIngest.evaluateTransition(
      latestPunch?.fsmState ?? null,
      latestPunch?.punchedAt ?? null,
      input.punchedAt,
      serverReceivedAt,
    );

    const hasCoords =
      typeof input.latitude === 'number' && typeof input.longitude === 'number';
    const geofenceConfigured = geoResult
      ? geoResult.geofenceConfigured
      : !hasCoords
        ? true
        : false;
    const antiSpoof = hasCoords
      ? this.antiSpoofing.assessCheckIn({
          latitude: input.latitude!,
          longitude: input.longitude!,
          branchCenterLat: input.latitude!,
          branchCenterLng: input.longitude!,
          accuracyMeters: input.accuracyMeters ?? null,
          mockLocationDetected: input.mockLocationDetected,
          clockSkewSeconds: input.clockSkewSeconds ?? 0,
          hasSelfie: input.hasSelfie,
          geofenceConfigured,
          precomputedGeofenceValid: geoResult ? geoResult.withinGeofence : false,
          precomputedDistanceMeters: geoResult?.distanceMeters ?? 0,
        })
      : {
          distanceMeters: 0,
          geofenceValid: input.geofenceValid ?? true,
          riskScore:
            Math.abs(input.clockSkewSeconds ?? 0) >
            ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS
              ? 20
              : 0,
          requiresHumanReview: false,
          signals: [] as string[],
        };

    const result = await this.fsmIngest.ingestPunch({
      ...input,
      fsmState: transition.nextState as FsmStateKey,
      debounced: transition.debounced,
      geofenceValid: geofenceConfigured ? antiSpoof.geofenceValid : false,
      riskScore: antiSpoof.riskScore,
    });

    if (!result.deduplicated) {
      const modeEval = this.modeRegistry.evaluate({
        mode: 'FIXED_SHIFT',
        workDate: input.punchedAt,
        punches: [
          ...dayPunches.map((p) => ({ punchedAt: p.punchedAt })),
          { punchedAt: input.punchedAt },
        ],
      });

      const anomalyCodes = Array.from(
        new Set(pipelineResult.ranked.map((r) => r.code)),
      );

      if (typeof this.attendanceRepo.upsertDailyAttendanceSummary === 'function') {
        await this.attendanceRepo.upsertDailyAttendanceSummary({
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          workDate: input.punchedAt,
          attendanceMode: modeEval.mode,
          scanCount: dayPunches.length + 1,
          presentDayFraction: modeEval.presenceCreditDays.toFixed(2),
          halfDayFlag: modeEval.presenceCreditDays === 0.5,
          workedMinutes: modeEval.workedMinutes,
          dayNormalMinutes: modeEval.workedMinutes,
          night2205NormalMinutes: input.nightMinutes2205 ?? 0,
          dayOtMinutes: input.overtimeMinutes ?? 0,
          nightOt2205Minutes: 0,
          anomaliesJson:
            anomalyCodes.length > 0
              ? { codes: anomalyCodes, traceId: pipelineResult.trace.traceId }
              : null,
        });
      }

      if (typeof this.attendanceRepo.createAttendanceException === 'function') {
        const exceptionCodes = anomalyCodes.filter(
          (code) => code !== 'DEBOUNCED_DUPLICATE',
        );
        for (const code of exceptionCodes) {
          await this.attendanceRepo.createAttendanceException({
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            rawLogId: input.rawLogId ?? null,
            workDate: input.punchedAt,
            exceptionType: code,
            detailsJson: {
              punchId: result.punch.punchId,
              riskScore: antiSpoof.riskScore,
              traceId: pipelineResult.trace.traceId,
            },
          });
        }
      }
    }

    return result;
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

      try {
        const ingested = await this.ingestPunch({
          tenantId,
          employeeId: item.employeeId,
          branchId: item.branchId,
          shiftId: item.shiftId ?? null,
          dailySchedId: item.dailySchedId ?? null,
          deviceId: item.deviceId ?? null,
          punchedAt: item.punchedAt,
          source: item.source,
          qrToken: item.qrToken ?? null,
          latitude: item.latitude ?? null,
          longitude: item.longitude ?? null,
          accuracyMeters: item.accuracyMeters ?? null,
          clockSkewSeconds: item.clockSkewSeconds ?? 0,
          clientRequestId: item.clientRequestId,
          idempotencyKey: item.clientRequestId,
          serverReceivedAt: now,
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
      } catch (err) {
        rejectedCount += 1;
        results.push({
          clientRequestId: item.clientRequestId,
          accepted: false,
          deduplicated: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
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

  async createHoliday(
    command: CreateHolidayCommand,
  ): Promise<CreateHolidayResult> {
    const clashResolution = this.holidayClash.resolveClash(
      command.officialKhDate,
      {
        isAnnualLeaveOverlap: command.isAnnualLeaveOverlap,
        isConsecutiveHoliday: command.isConsecutiveHoliday,
        hasRestDaySwap: command.hasRestDaySwap,
        isCustomTenantOverride: command.isCustomTenantOverride,
        weekendRestDayIndexes: command.weekendRestDayIndexes,
      },
    );

    const payload: CreateHolidayCalendarInput = {
      tenantId: command.tenantId,
      officialKhDate: command.officialKhDate,
      observedDate: clashResolution.observedDate,
      holidayNameKh: command.holidayNameKh,
      holidayNameEn: command.holidayNameEn,
      calendarMode: command.calendarMode ?? 'FOLLOW',
      clashRules: {
        clashCase: clashResolution.clashCase,
        compensationAction: clashResolution.compensationAction,
        weekendRestDayIndexes: command.weekendRestDayIndexes ?? [0],
      },
      year: command.year ?? command.officialKhDate.getUTCFullYear(),
    };

    const created = await this.attendanceRepo.createHolidayCalendar(payload);
    return {
      ...created,
      clashResolution,
    };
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

    let resolvedSickMonthTier = input.sickMonthTier ?? null;
    const normalizedType = input.leaveType.trim().toUpperCase();
    const isSickLeave =
      normalizedType === 'SL' ||
      normalizedType === 'SICK' ||
      normalizedType === 'SICK_LEAVE';
    if (isSickLeave) {
      const year = input.startDate.getUTCFullYear();
      const ytdSickDays =
        typeof this.attendanceRepo.getYtdSickLeaveDays === 'function'
          ? await this.attendanceRepo.getYtdSickLeaveDays(
              input.tenantId,
              input.employeeId,
              year,
            )
          : 0;
      const cumulative = ytdSickDays + Number(input.totalDays || 0);
      resolvedSickMonthTier = this.leaveGist.getSickLeaveTier(cumulative);
    }

    return this.attendanceRepo.createLeaveRequest({
      ...input,
      sickMonthTier: resolvedSickMonthTier,
    });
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
