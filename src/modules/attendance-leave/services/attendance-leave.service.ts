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
import Decimal from 'decimal.js';
import {
  buildBulkActionResponse,
  BulkItemStatus,
  MAX_BULK_ITEMS,
  type BulkActionResponseDto,
  type BulkItemResultDto,
} from '../../../common/dto/bulk-action.dto';
import type { ListEnvelope } from '../../../common/dto/list-query.dto';
import {
  buildUtf8BomCsv,
  DEFAULT_MAX_EXPORT_ROWS,
} from '../../../common/utils/csv-export.util';
import {
  buildStyledExcelWorkbook,
  buildTwoSheetTemplateWorkbook,
  DEFAULT_MAX_XLSX_UPLOAD_BYTES,
  parseSpreadsheetUpload,
  type ExcelColumnDef,
  type TemplateColumnSpec,
} from '../../../common/utils/excel-workbook.util';
import type { FrozenRuleContext } from '../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import {
  ATTENDANCE_REPOSITORY,
  type AppendPunchInput,
  type AppendPunchResult,
  type ApproveLeaveRequestResult,
  type AttendanceExceptionRecord,
  type AttendanceExceptionScopeTargetRecord,
  type AttendancePunchRecord,
  type BranchGeofencePostgisQuery,
  type BranchGeofencePostgisResult,
  type CancelLeaveRequestInput,
  type CancelLeaveRequestResult,
  type CreateHolidayCalendarInput,
  type CreateLeaveRequestInput,
  type CreateShiftScheduleTemplateInput,
  type DailyAttendanceSummaryRecord,
  type DailyScheduleListQuery,
  type DeductLeaveBalanceInput,
  type EmployeeScopeTargetRecord,
  type ExceptionListQuery,
  type FsmStateKey,
  type HolidayCalendarListQuery,
  type HolidayCalendarRecord,
  type IAttendanceRepository,
  type LeaveBalanceDeductionResult,
  type LeaveBalanceListQuery,
  type LeaveBalanceRecord,
  type LeaveOverlapQuery,
  type LeaveRequestListQuery,
  type LeaveRequestRecord,
  type LeaveRequestScopeTargetRecord,
  type LeaveTypeListQuery,
  type LeaveTypeRecord,
  type OverlappingLeaveRecord,
  type PolicyHierarchyQuery,
  type PunchDirectionKey,
  type PunchListQuery,
  type PunchSourceKey,
  type ResolveAttendanceExceptionInput,
  type ResolveAttendanceExceptionResult,
  type SavedDailyScheduleInput,
  type SavedDailyScheduleRecord,
  type ShiftScheduleTemplateRecord,
  type ShiftTemplateListQuery,
  type SummaryListQuery,
  type UserEmployeeScopeRecord,
} from '../data-access/interfaces/attendance.repository.interface';
import {
  AttendanceModeRegistry,
  type AttendanceModeEvalInput,
  type AttendanceModeEvalResult,
} from './attendance-mode.registry';
import { ApprovalEngineService } from '../../approvals/services/approval-engine.service';
import {
  ATTENDANCE_INGEST_DEFAULTS,
  STATUTORY_NIGHT_WORK_WINDOW,
} from './constants/statutory-attendance.constants';
import {
  AntiSpoofingGeofenceService,
  isValidCoordinatePair,
  type AntiSpoofingAssessment,
  type GeofenceCheckInput,
  type QrTotpTokenResult,
} from './sub-modules/anti-spoofing-geofence.service';
import {
  CrossMidnightSplitOtService,
  MAX_SPLIT_OT_SHIFT_MINUTES,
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

export const MAX_OFFLINE_SYNC_BATCH_SIZE = 200;
const MAX_HOLIDAY_IMPORT_BYTES = 500_000;
const MAX_HOLIDAY_IMPORT_ROWS = 500;
const STRICT_YMD_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const VALID_HOLIDAY_CALENDAR_MODES = new Set(['FOLLOW', 'MIX', 'OWN']);
export const HOLIDAY_TYPES = [
  'PUBLIC_STATUTORY',
  'ROYAL_OBSERVANCE',
  'COMPANY_CUSTOM',
] as const;
const VALID_HOLIDAY_TYPES = new Set<string>(HOLIDAY_TYPES);

export const LEAVE_REQUESTS_EXPORT_CSV_HEADERS = [
  'leaveId',
  'employeeId',
  'leaveTypeId',
  'leaveType',
  'startDate',
  'endDate',
  'totalDays',
  'sickMonthTier',
  'status',
  'reason',
  'createdAt',
] as const;

export const LEAVE_BALANCES_EXPORT_CSV_HEADERS = [
  'balanceId',
  'employeeId',
  'employeeCode',
  'employeeNameEn',
  'employeeNameKh',
  'leaveTypeId',
  'leaveTypeCode',
  'leaveTypeNameEn',
  'leaveTypeNameKh',
  'year',
  'openingDays',
  'accruedDays',
  'carriedDays',
  'usedDays',
  'remainingDays',
] as const;

export const HOLIDAYS_EXPORT_CSV_HEADERS = [
  'holidayId',
  'year',
  'officialKhDate',
  'observedDate',
  'holidayNameKh',
  'holidayNameEn',
  'calendarMode',
  'clashCase',
  'compensationAction',
] as const;

export const HOLIDAY_IMPORT_TEMPLATE_CSV_HEADERS = [
  'officialKhDate',
  'holidayNameKh',
  'holidayNameEn',
  'calendarMode',
  'isAnnualLeaveOverlap',
  'isConsecutiveHoliday',
  'hasRestDaySwap',
  'isCustomTenantOverride',
] as const;

function parseStrictYmdCalendarDate(raw: string): {
  ymd: string;
  year: number;
  date: Date;
} | null {
  const trimmed = raw.trim();
  const match = STRICT_YMD_REGEX.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (
    !Number.isInteger(year) ||
    year < 1970 ||
    year > 2100 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return { ymd: trimmed, year, date };
}

function parseOptionalCsvBoolean(
  raw: string | undefined,
  fieldName: string,
  errors: string[],
): boolean {
  if (raw === undefined || raw.trim() === '') return false;
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  if (lower === 'false' || lower === '0' || lower === 'no') return false;
  errors.push(`${fieldName} must be a boolean (true/false).`);
  return false;
}

export interface ImportHolidaysCsvCommand {
  fileBase64?: string;
  fileName?: string;
  csvText?: string;
  dryRun?: boolean;
}

export interface HolidayImportRowPreview {
  rowNumber: number;
  lineNumber: number;
  officialKhDate: string;
  observedDate: string | null;
  year: number | null;
  holidayNameKh: string;
  holidayNameEn: string;
  calendarMode: string;
  clashCase: HolidayClashResolution['clashCase'] | null;
  action: 'CREATE' | 'UPDATE' | 'INVALID';
  valid: boolean;
  errors: string[];
}

export interface ImportHolidaysCsvResult {
  dryRun: boolean;
  valid: boolean;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  createdCount: number;
  updatedCount: number;
  auditId: string | null;
  rows: HolidayImportRowPreview[];
}

export interface BulkDecideLeaveRequestsCommand {
  tenantId: string;
  actorUserId: string;
  ids: string[];
  decision: 'APPROVE' | 'REJECT';
  reason?: string;
  authorizeItemScope?: (leaveId: string) => Promise<void>;
}

const LEAVE_CODE_ALIASES: Readonly<Record<string, string>> = {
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

export function normalizeLeaveTypeCode(rawCode: string): string {
  const upper = rawCode.trim().toUpperCase();
  return LEAVE_CODE_ALIASES[upper] ?? upper;
}

function toUtcDateString(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function formatLeaveDays(days: Decimal.Value): string {
  const rounded = new Decimal(days).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return rounded.isInteger() ? rounded.toFixed(0) : rounded.toFixed(2);
}

export interface IngestPunchCommand extends AppendPunchInput {
  qrToken?: string | null;
  direction?: PunchDirectionKey | null;
  mockLocationDetected?: boolean;
  hasSelfie?: boolean;
  serverReceivedAt?: Date;
  isOfflineSync?: boolean;
}

export interface CreateHolidayCommand {
  tenantId: string;
  branchId?: string | null;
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
  direction?: PunchDirectionKey | null;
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
    @Optional()
    private readonly approvalEngine?: ApprovalEngineService,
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
    options?: Omit<ShiftTemplateListQuery, 'tenantId' | 'branchId'>,
  ): Promise<ShiftScheduleTemplateRecord[]> {
    return this.attendanceRepo.listShiftTemplates(tenantId, branchId, options);
  }

  async findShiftTemplateById(
    tenantId: string,
    shiftId: string,
  ): Promise<ShiftScheduleTemplateRecord | null> {
    if (typeof this.attendanceRepo.findShiftTemplateById === 'function') {
      return this.attendanceRepo.findShiftTemplateById(tenantId, shiftId);
    }
    const all = await this.attendanceRepo.listShiftTemplates(tenantId);
    return all.find((t) => t.shiftId === shiftId) ?? null;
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

  async findEmployeeScopeTarget(
    tenantId: string,
    employeeId: string,
  ): Promise<EmployeeScopeTargetRecord | null> {
    if (typeof this.attendanceRepo.findEmployeeScopeTarget === 'function') {
      return this.attendanceRepo.findEmployeeScopeTarget(tenantId, employeeId);
    }
    return null;
  }

  async findLeaveRequestScopeTarget(
    tenantId: string,
    leaveId: string,
  ): Promise<LeaveRequestScopeTargetRecord | null> {
    if (typeof this.attendanceRepo.findLeaveRequestScopeTarget === 'function') {
      return this.attendanceRepo.findLeaveRequestScopeTarget(tenantId, leaveId);
    }
    return null;
  }

  async findAttendanceExceptionScopeTarget(
    tenantId: string,
    exceptionId: string,
  ): Promise<AttendanceExceptionScopeTargetRecord | null> {
    if (
      typeof this.attendanceRepo.findAttendanceExceptionScopeTarget ===
      'function'
    ) {
      return this.attendanceRepo.findAttendanceExceptionScopeTarget(
        tenantId,
        exceptionId,
      );
    }
    return null;
  }

  listPunches(
    query: PunchListQuery,
  ): Promise<ListEnvelope<AttendancePunchRecord>> {
    return this.attendanceRepo.listPunches(query);
  }

  private evaluatePunchAntiSpoofing(
    input: IngestPunchCommand,
    geoResult: BranchGeofencePostgisResult | null,
    latestPunch: AttendancePunchRecord | null = null,
  ): {
    hasCoords: boolean;
    geofenceConfigured: boolean;
    antiSpoof: AntiSpoofingAssessment;
  } {
    const hasAnyCoord =
      (input.latitude !== undefined && input.latitude !== null) ||
      (input.longitude !== undefined && input.longitude !== null);
    const hasCoords = isValidCoordinatePair(input.latitude, input.longitude);

    if (hasAnyCoord && !hasCoords) {
      const signals: string[] = ['INVALID_GPS_COORDINATES'];
      let riskScore = 60;
      if (input.mockLocationDetected) {
        riskScore += 50;
        signals.push('MOCK_LOCATION_FLAG');
      }
      const skew = input.clockSkewSeconds ?? 0;
      if (
        !input.isOfflineSync &&
        (!Number.isFinite(skew) ||
          Math.abs(skew) > ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS)
      ) {
        riskScore += 20;
        signals.push('EXCESSIVE_CLOCK_SKEW');
      }
      if (!input.hasSelfie) {
        riskScore += 10;
        signals.push('MISSING_SELFIE_ON_ELEVATED_RISK');
      }
      return {
        hasCoords: false,
        geofenceConfigured: true,
        antiSpoof: {
          distanceMeters: 0,
          geofenceValid: false,
          riskScore: Math.min(100, riskScore),
          requiresHumanReview: true,
          signals,
        },
      };
    }

    if (hasCoords) {
      const geofenceConfigured = geoResult
        ? geoResult.geofenceConfigured
        : false;
      const prevCoords = latestPunch as
        | (AttendancePunchRecord & {
            latitude?: number | null;
            longitude?: number | null;
          })
        | null;
      const antiSpoof = this.antiSpoofing.assessCheckIn({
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
        previousLatitude: prevCoords?.latitude ?? null,
        previousLongitude: prevCoords?.longitude ?? null,
        previousPunchedAt: latestPunch?.punchedAt ?? null,
        punchedAt: input.punchedAt,
      });
      return { hasCoords, geofenceConfigured, antiSpoof };
    }

    // S5-01: PWA punches without device GPS coordinates MUST be marked MISSING_GPS & quarantined
    if (input.source === 'PWA') {
      const antiSpoof = this.antiSpoofing.assessMissingGpsPwa({
        mockLocationDetected: input.mockLocationDetected,
        clockSkewSeconds: input.clockSkewSeconds ?? 0,
        hasSelfie: input.hasSelfie,
        skipClockSkewCheck: Boolean(input.isOfflineSync),
      });
      return {
        hasCoords: false,
        geofenceConfigured: true,
        antiSpoof,
      };
    }

    // Non-PWA sources (biometric hardware, branch QR kiosk without client GPS, etc.)
    const signals: string[] = [];
    let riskScore = 0;
    let geofenceValid = input.geofenceValid ?? true;

    if (input.mockLocationDetected) {
      riskScore += 50;
      geofenceValid = false;
      signals.push('MOCK_LOCATION_FLAG');
    }
    const skew = input.clockSkewSeconds ?? 0;
    if (
      !input.isOfflineSync &&
      (!Number.isFinite(skew) ||
        Math.abs(skew) > ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS)
    ) {
      riskScore += 20;
      signals.push('EXCESSIVE_CLOCK_SKEW');
    }

    const capped = Math.min(100, riskScore);
    return {
      hasCoords: false,
      geofenceConfigured: true,
      antiSpoof: {
        distanceMeters: 0,
        geofenceValid,
        riskScore: capped,
        requiresHumanReview: capped >= 40,
        signals,
      },
    };
  }

  async ingestPunch(input: IngestPunchCommand): Promise<AppendPunchResult> {
    const serverReceivedAt = input.serverReceivedAt ?? new Date();

    if (Number.isNaN(input.punchedAt.getTime())) {
      throw new BadRequestException(
        'punchedAt must be a valid ISO-8601 timestamp.',
      );
    }
    if (!input.idempotencyKey?.trim()) {
      throw new BadRequestException('idempotencyKey is required.');
    }

    // Pre-check idempotency before consuming one-time QR nonces so legitimate HTTP retries succeed
    if (typeof this.attendanceRepo.findPunchByIdempotencyKey === 'function') {
      const existing = await this.attendanceRepo.findPunchByIdempotencyKey(
        input.tenantId,
        input.idempotencyKey,
      );
      if (existing) {
        return {
          punch: existing,
          deduplicated: true,
        };
      }
    }

    // S5-02: Enforce 15-second TOTP QR validation strictly against serverReceivedAt (±1 step = ±15s)
    // and atomically consume (tenantId, branchId, employeeId, stepCounter) in Redis (SET ... NX EX 60)
    if (input.source === 'QR') {
      const matchedCounter = input.qrToken
        ? this.antiSpoofing.matchQrTokenCounter(
            input.tenantId,
            input.branchId,
            input.qrToken,
            serverReceivedAt,
          )
        : null;
      if (matchedCounter === null) {
        throw new ForbiddenException('Invalid or expired QR check-in token.');
      }

      const nonceConsumed =
        typeof this.attendanceRepo.consumeQrStepNonce === 'function'
          ? await this.attendanceRepo.consumeQrStepNonce(
              input.tenantId,
              input.branchId,
              input.employeeId,
              matchedCounter,
              60,
            )
          : this.antiSpoofing.consumeLocalStepNonce(
              input.tenantId,
              input.branchId,
              input.employeeId,
              matchedCounter,
              60,
              serverReceivedAt.getTime(),
            );

      if (!nonceConsumed) {
        throw new ConflictException(
          'QR check-in token has already been used in this 15-second window.',
        );
      }
    }

    const latestPunch =
      typeof this.attendanceRepo.findLatestPunch === 'function'
        ? await this.attendanceRepo.findLatestPunch(
            input.tenantId,
            input.employeeId,
            input.punchedAt,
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
      isValidCoordinatePair(input.latitude, input.longitude) &&
      typeof this.attendanceRepo.checkBranchGeofencePostgis === 'function'
    ) {
      geoResult = await this.attendanceRepo.checkBranchGeofencePostgis({
        tenantId: input.tenantId,
        branchId: input.branchId,
        latitude: input.latitude!,
        longitude: input.longitude!,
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

    const transitionOptions = {
      direction: input.direction ?? null,
      isOfflineSync: Boolean(input.isOfflineSync),
      reportedClockSkewSeconds: input.clockSkewSeconds ?? 0,
    };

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
              transitionOptions,
            );

            const { antiSpoof } = this.evaluatePunchAntiSpoofing(
              facts.input,
              facts.geoResult,
              facts.latestPunch,
            );

            const anomalies: PunchRuleOutcome[] = [];
            for (const sig of antiSpoof.signals) {
              anomalies.push({
                code: sig,
                severity:
                  sig === 'MOCK_LOCATION_FLAG' ||
                  sig === 'OUTSIDE_GEOFENCE' ||
                  sig === 'MISSING_GPS' ||
                  sig === 'INVALID_GPS_COORDINATES' ||
                  sig === 'IMPOSSIBLE_TRAVEL'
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
            return [...filtered].sort((a, b) => b.severity - a.severity);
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

    const transition = this.fsmIngest.evaluateTransition(
      latestPunch?.fsmState ?? null,
      latestPunch?.punchedAt ?? null,
      input.punchedAt,
      serverReceivedAt,
      transitionOptions,
    );

    const { geofenceConfigured, antiSpoof } = this.evaluatePunchAntiSpoofing(
      input,
      geoResult,
      latestPunch,
    );

    // S5-14: High-risk punches requiring human review are quarantined (fsmState=null)
    // so they cannot corrupt FSM state or credit presentDayFraction until exception approval.
    const isQuarantined = antiSpoof.requiresHumanReview;

    const result = await this.fsmIngest.ingestPunch({
      ...input,
      fsmState: isQuarantined ? null : (transition.nextState as FsmStateKey),
      debounced: transition.debounced,
      geofenceValid: isQuarantined
        ? false
        : geofenceConfigured
          ? antiSpoof.geofenceValid
          : false,
      riskScore: antiSpoof.riskScore,
    });

    if (!result.deduplicated) {
      const priorEligiblePunches = dayPunches.filter(
        (p) => !(p.riskScore >= 40 && p.fsmState === null),
      );
      const eligiblePunches = isQuarantined
        ? priorEligiblePunches.map((p) => ({ punchedAt: p.punchedAt }))
        : [
            ...priorEligiblePunches.map((p) => ({ punchedAt: p.punchedAt })),
            {
              punchedAt: input.punchedAt,
              ...(input.direction ? { direction: input.direction } : {}),
            },
          ];

      const dailySchedule =
        typeof this.attendanceRepo.findDailyScheduleForDate === 'function'
          ? await this.attendanceRepo.findDailyScheduleForDate(
              input.tenantId,
              input.employeeId,
              input.punchedAt,
            )
          : null;

      const resolvedMode = dailySchedule?.attendanceMode ?? 'FIXED_SHIFT';
      const modeEval = this.modeRegistry.evaluate({
        mode: resolvedMode,
        workDate: input.punchedAt,
        punches: eligiblePunches,
      });

      let dayNormalMinutes = modeEval.workedMinutes;
      let night2205NormalMinutes = isQuarantined
        ? 0
        : (input.nightMinutes2205 ?? 0);
      let dayOtMinutes = isQuarantined ? 0 : (input.overtimeMinutes ?? 0);
      let nightOt2205Minutes = 0;

      if (eligiblePunches.length >= 2) {
        const sortedEligible = [...eligiblePunches].sort(
          (a, b) => a.punchedAt.getTime() - b.punchedAt.getTime(),
        );
        const firstPunchAt = sortedEligible[0].punchedAt;
        const lastPunchAt =
          sortedEligible[sortedEligible.length - 1].punchedAt;
        const spanMinutes = Math.round(
          (lastPunchAt.getTime() - firstPunchAt.getTime()) / 60000,
        );
        if (spanMinutes > 0 && spanMinutes <= MAX_SPLIT_OT_SHIFT_MINUTES) {
          const splitBreakdown = this.splitOt.calculateSplitAndNightOt({
            shiftStartAt: firstPunchAt,
            shiftEndAt: lastPunchAt,
            scheduledMinutes: 480,
          });
          dayNormalMinutes = Math.max(
            0,
            splitBreakdown.daytimeMinutes - splitBreakdown.dayOvertimeMinutes,
          );
          night2205NormalMinutes = Math.max(
            0,
            splitBreakdown.nightMinutes2205 -
              splitBreakdown.nightOvertimeMinutes,
          );
          dayOtMinutes = splitBreakdown.dayOvertimeMinutes;
          nightOt2205Minutes = splitBreakdown.nightOvertimeMinutes;
        }
      }

      const anomalyCodes = Array.from(
        new Set(pipelineResult.ranked.map((r) => r.code)),
      );

      if (typeof this.attendanceRepo.upsertDailyAttendanceSummary === 'function') {
        const presentDayFraction =
          eligiblePunches.length === 0 && isQuarantined
            ? '0.00'
            : modeEval.presenceCreditDays.toFixed(2);
        const halfDayFlag =
          !(eligiblePunches.length === 0 && isQuarantined) &&
          modeEval.presenceCreditDays === 0.5;
        const summaryStatus =
          isQuarantined && eligiblePunches.length === 0
            ? 'QUARANTINED'
            : 'DRAFT';

        await this.attendanceRepo.upsertDailyAttendanceSummary({
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          workDate: input.punchedAt,
          status: summaryStatus,
          attendanceMode: modeEval.mode,
          scanCount: eligiblePunches.length,
          presentDayFraction,
          halfDayFlag,
          workedMinutes:
            eligiblePunches.length === 0 && isQuarantined
              ? 0
              : modeEval.workedMinutes,
          dayNormalMinutes:
            eligiblePunches.length === 0 && isQuarantined
              ? 0
              : dayNormalMinutes,
          night2205NormalMinutes,
          dayOtMinutes,
          nightOt2205Minutes,
          anomaliesJson:
            anomalyCodes.length > 0
              ? {
                  codes: anomalyCodes,
                  quarantined: isQuarantined,
                  ...(isQuarantined
                    ? { quarantinedPunchIds: [result.punch.punchId] }
                    : {}),
                  traceId: pipelineResult.trace.traceId,
                }
              : null,
        });
      }

      if (typeof this.attendanceRepo.createAttendanceException === 'function') {
        const hasPrimaryQuarantineSignal = anomalyCodes.some(
          (code) =>
            code === 'MISSING_GPS' ||
            code === 'OUTSIDE_GEOFENCE' ||
            code === 'MOCK_LOCATION_FLAG' ||
            code === 'INVALID_GPS_COORDINATES' ||
            code === 'IMPOSSIBLE_TRAVEL',
        );
        const exceptionCodes = anomalyCodes.filter((code) => {
          if (code === 'DEBOUNCED_DUPLICATE') return false;
          if (
            hasPrimaryQuarantineSignal &&
            (code === 'MISSING_SELFIE_ON_ELEVATED_RISK' ||
              code === 'ELEVATED_SPOOF_RISK')
          ) {
            return false;
          }
          return true;
        });

        for (const code of exceptionCodes) {
          await this.attendanceRepo.createAttendanceException({
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            rawLogId: input.rawLogId ?? null,
            workDate: input.punchedAt,
            exceptionType: code,
            detailsJson: {
              punchId: result.punch.punchId,
              branchId: input.branchId,
              quarantined: isQuarantined,
              nextFsmState: transition.nextState,
              riskScore: antiSpoof.riskScore,
              signals: antiSpoof.signals,
              traceId: pipelineResult.trace.traceId,
            },
          });
        }
      }
    }

    return result;
  }

  /**
   * Resolves an OPEN attendance exception (APPROVE un-quarantines punch & updates DailyAttendanceSummary;
   * REJECT keeps punch quarantined and appends WORM audit entry).
   */
  async resolveAttendanceException(
    input: ResolveAttendanceExceptionInput,
  ): Promise<ResolveAttendanceExceptionResult> {
    if (
      typeof this.attendanceRepo.resolveAttendanceExceptionAtomic !== 'function'
    ) {
      throw new NotFoundException('Attendance exception resolution unavailable.');
    }
    try {
      return await this.attendanceRepo.resolveAttendanceExceptionAtomic(input);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (message.startsWith('EXCEPTION_NOT_FOUND:')) {
        throw new NotFoundException('Attendance exception not found.');
      }
      if (message.startsWith('EXCEPTION_INVALID_STATUS:')) {
        throw new ConflictException(
          'Only OPEN attendance exceptions can be resolved.',
        );
      }
      if (message.startsWith('FOUR_EYES_VIOLATION:')) {
        throw new ForbiddenException(
          'Four-Eyes Segregation of Duties violation: employees cannot resolve their own attendance exceptions.',
        );
      }
      throw err;
    }
  }

  /**
   * Batch offline Dexie punch queue sync (max 72h age, max 200 items, max +5m future skew)
   * anchored chronologically with explicit IN/OUT direction support and without offline queue delay penalty.
   */
  async syncOfflinePunches(
    tenantId: string,
    items: OfflinePunchSyncItem[],
    now: Date = new Date(),
  ): Promise<OfflinePunchSyncBatchResult> {
    if (items.length > MAX_OFFLINE_SYNC_BATCH_SIZE) {
      throw new BadRequestException(
        `Offline punch sync batch cannot exceed ${MAX_OFFLINE_SYNC_BATCH_SIZE} items.`,
      );
    }

    const maxAgeMs =
      ATTENDANCE_INGEST_DEFAULTS.OFFLINE_SYNC_MAX_AGE_HOURS * 3600 * 1000;
    const maxFutureSkewMs =
      ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS * 1000;

    const results: Array<OfflinePunchSyncItemResult | undefined> = new Array(
      items.length,
    );
    let acceptedCount = 0;
    let deduplicatedCount = 0;
    let rejectedCount = 0;

    const validIndexedItems: Array<{
      index: number;
      item: OfflinePunchSyncItem;
    }> = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const punchedMs = item.punchedAt.getTime();
      if (!Number.isFinite(punchedMs)) {
        rejectedCount += 1;
        results[index] = {
          clientRequestId: item.clientRequestId,
          accepted: false,
          deduplicated: false,
          error: 'Invalid punchedAt timestamp.',
        };
        continue;
      }

      const ageMs = now.getTime() - punchedMs;
      if (ageMs > maxAgeMs) {
        rejectedCount += 1;
        results[index] = {
          clientRequestId: item.clientRequestId,
          accepted: false,
          deduplicated: false,
          error: `Offline punch exceeds ${ATTENDANCE_INGEST_DEFAULTS.OFFLINE_SYNC_MAX_AGE_HOURS}h sync window.`,
        };
        continue;
      }

      if (ageMs < -maxFutureSkewMs) {
        rejectedCount += 1;
        results[index] = {
          clientRequestId: item.clientRequestId,
          accepted: false,
          deduplicated: false,
          error: `Offline punch timestamp exceeds ${ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS}s future clock-skew tolerance.`,
        };
        continue;
      }

      validIndexedItems.push({ index, item });
    }

    // S5-13: Process valid offline batch punches in chronological order while preserving original result index
    validIndexedItems.sort((left, right) => {
      const diff =
        left.item.punchedAt.getTime() - right.item.punchedAt.getTime();
      return diff !== 0 ? diff : left.index - right.index;
    });

    for (const { index, item } of validIndexedItems) {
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
          direction: item.direction ?? null,
          qrToken: item.qrToken ?? null,
          latitude: item.latitude ?? null,
          longitude: item.longitude ?? null,
          accuracyMeters: item.accuracyMeters ?? null,
          clockSkewSeconds: item.clockSkewSeconds ?? 0,
          clientRequestId: item.clientRequestId,
          idempotencyKey: item.clientRequestId,
          serverReceivedAt: now,
          isOfflineSync: true,
        });

        if (ingested.deduplicated) {
          deduplicatedCount += 1;
        } else {
          acceptedCount += 1;
        }

        results[index] = {
          clientRequestId: item.clientRequestId,
          accepted: true,
          deduplicated: ingested.deduplicated,
          punch: ingested.punch,
        };
      } catch (err) {
        rejectedCount += 1;
        results[index] = {
          clientRequestId: item.clientRequestId,
          accepted: false,
          deduplicated: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return {
      total: items.length,
      acceptedCount,
      deduplicatedCount,
      rejectedCount,
      results: results as OfflinePunchSyncItemResult[],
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
    if (!isValidCoordinatePair(query.latitude, query.longitude)) {
      throw new BadRequestException(
        'latitude must be in [-90, 90] and longitude must be in [-180, 180].',
      );
    }
    return this.attendanceRepo.checkBranchGeofencePostgis(query);
  }

  listSummaries(
    query: SummaryListQuery,
  ): Promise<ListEnvelope<DailyAttendanceSummaryRecord>> {
    return this.attendanceRepo.listSummaries(query);
  }

  listExceptions(
    query: ExceptionListQuery,
  ): Promise<ListEnvelope<AttendanceExceptionRecord>> {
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
    options?: Omit<HolidayCalendarListQuery, 'tenantId' | 'year'>,
  ): Promise<HolidayCalendarRecord[]> {
    return this.holidayClash.getTenantHolidayCalendar(tenantId, year, options);
  }

  async exportHolidaysCsv(
    tenantId: string,
    year: number,
    options?: Omit<HolidayCalendarListQuery, 'tenantId' | 'year'>,
  ): Promise<string> {
    const holidays = await this.holidayClash.getTenantHolidayCalendar(
      tenantId,
      year,
      {
        ...options,
        limit: DEFAULT_MAX_EXPORT_ROWS + 1,
        forExport: true,
      },
    );
    const rows = holidays.map((h) => {
      const rules = (h.clashRules ?? {}) as Record<string, unknown>;
      return [
        h.holidayId,
        h.year,
        toUtcDateString(new Date(h.officialKhDate)),
        toUtcDateString(new Date(h.observedDate)),
        h.holidayNameKh,
        h.holidayNameEn,
        h.calendarMode,
        typeof rules.clashCase === 'string' ? rules.clashCase : '',
        typeof rules.compensationAction === 'string'
          ? rules.compensationAction
          : '',
      ];
    });
    return buildUtf8BomCsv(HOLIDAYS_EXPORT_CSV_HEADERS, rows, {
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async exportHolidaysExcel(
    tenantId: string,
    year: number,
    options?: Omit<HolidayCalendarListQuery, 'tenantId' | 'year'>,
  ): Promise<Buffer> {
    const holidays = (
      await this.holidayClash.getTenantHolidayCalendar(tenantId, year, {
        ...options,
        limit: DEFAULT_MAX_EXPORT_ROWS + 1,
        forExport: true,
      })
    ).filter((h) => h.tenantId === tenantId);

    const columns: readonly ExcelColumnDef[] = [
      { key: 'holidayId', header: 'Holiday ID', type: 'text' },
      { key: 'year', header: 'Year', type: 'integer', align: 'center' },
      { key: 'officialKhDate', header: 'Official KH Date', type: 'date' },
      { key: 'observedDate', header: 'Observed Date', type: 'date' },
      {
        key: 'holidayNameKh',
        header: 'ឈ្មោះថ្ងៃឈប់សម្រាក (ខ្មែរ)',
        type: 'text',
      },
      { key: 'holidayNameEn', header: 'Holiday Name (EN)', type: 'text' },
      {
        key: 'calendarMode',
        header: 'Calendar Mode',
        type: 'text',
        align: 'center',
      },
      { key: 'clashCase', header: 'Clash Case', type: 'text' },
      {
        key: 'compensationAction',
        header: 'Compensation Action',
        type: 'text',
      },
    ];

    const rows = holidays.map((h) => {
      const rules = (h.clashRules ?? {}) as Record<string, unknown>;
      return {
        holidayId: h.holidayId,
        year: h.year,
        officialKhDate: toUtcDateString(new Date(h.officialKhDate)),
        observedDate: toUtcDateString(new Date(h.observedDate)),
        holidayNameKh: h.holidayNameKh,
        holidayNameEn: h.holidayNameEn,
        calendarMode: h.calendarMode,
        clashCase: typeof rules.clashCase === 'string' ? rules.clashCase : '',
        compensationAction:
          typeof rules.compensationAction === 'string'
            ? rules.compensationAction
            : '',
      };
    });

    return buildStyledExcelWorkbook({
      sheetName: 'Public Holidays',
      title: 'NEXHR Public Holiday Calendar — ប្រតិទិនថ្ងៃឈប់សម្រាក',
      subtitle: 'Tenant Statutory & Observed Holiday Calendar',
      periodLabel: `Year ${year}`,
      columns,
      rows,
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  getHolidayImportTemplateCsv(): string {
    return buildUtf8BomCsv(HOLIDAY_IMPORT_TEMPLATE_CSV_HEADERS, [
      [
        '2026-04-14',
        'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ',
        'Khmer New Year Day 1',
        'FOLLOW',
        'false',
        'false',
        'false',
        'false',
      ],
    ]);
  }

  async getHolidayImportTemplateExcel(): Promise<Buffer> {
    const columns: readonly TemplateColumnSpec[] = [
      {
        key: 'officialKhDate',
        header: 'officialKhDate',
        type: 'date',
        required: true,
        formatHint: 'YYYY-MM-DD (1970–2100)',
        descriptionEn:
          'Official Cambodia calendar date in YYYY-MM-DD format (no duplicate dates in batch).',
        descriptionKh:
          'កាលបរិច្ឆេទថ្ងៃឈប់សម្រាកផ្លូវការជាទម្រង់ YYYY-MM-DD (ហាមស្ទួនកាលបរិច្ឆេទក្នុងឯកសារតែមួយ)។',
      },
      {
        key: 'holidayNameKh',
        header: 'holidayNameKh',
        type: 'text',
        required: true,
        formatHint: 'Khmer text (1–200 chars)',
        descriptionEn: 'Official holiday name in Khmer Unicode.',
        descriptionKh: 'ឈ្មោះថ្ងៃឈប់សម្រាកផ្លូវការជាភាសាខ្មែរ។',
      },
      {
        key: 'holidayNameEn',
        header: 'holidayNameEn',
        type: 'text',
        required: true,
        formatHint: 'English text (1–200 chars)',
        descriptionEn: 'Official holiday name in English.',
        descriptionKh: 'ឈ្មោះថ្ងៃឈប់សម្រាកផ្លូវការជាភាសាអង់គ្លេស។',
      },
      {
        key: 'calendarMode',
        header: 'calendarMode',
        type: 'text',
        required: false,
        allowedValues: ['FOLLOW', 'MIX', 'OWN'],
        formatHint: 'Default: FOLLOW',
        descriptionEn:
          'Tenant holiday calendar inheritance mode (FOLLOW national, MIX, or OWN custom).',
        descriptionKh:
          'របៀបអនុវត្តប្រតិទិនថ្ងៃឈប់សម្រាក (FOLLOW តាមជាតិ, MIX លាយ, ឬ OWN ផ្ទាល់ខ្លួន)។',
      },
      {
        key: 'holidayType',
        header: 'holidayType',
        type: 'text',
        required: false,
        allowedValues: [...HOLIDAY_TYPES],
        formatHint: 'Optional holiday classification',
        descriptionEn:
          'Classification of holiday (PUBLIC_STATUTORY, ROYAL_OBSERVANCE, or COMPANY_CUSTOM).',
        descriptionKh:
          'ប្រភេទថ្ងៃឈប់សម្រាក (PUBLIC_STATUTORY ផ្លូវការ, ROYAL_OBSERVANCE ព្រះរាជពិធី, ឬ COMPANY_CUSTOM ក្រុមហ៊ុន)។',
      },
      {
        key: 'isRecurring',
        header: 'isRecurring',
        type: 'text',
        required: false,
        allowedValues: ['true', 'false'],
        formatHint: 'Boolean (true / false)',
        descriptionEn:
          'Indicates whether this holiday recurs annually on the statutory calendar.',
        descriptionKh:
          'បញ្ជាក់ថាតើថ្ងៃឈប់សម្រាកនេះកើតឡើងដដែលៗរៀងរាល់ឆ្នាំឬអត់ (true / false)។',
      },
      {
        key: 'isAnnualLeaveOverlap',
        header: 'isAnnualLeaveOverlap',
        type: 'text',
        required: false,
        allowedValues: ['true', 'false'],
        formatHint: 'Default: false',
        descriptionEn:
          'Set true if holiday overlaps scheduled annual leave and triggers restoration rule.',
        descriptionKh:
          'ដាក់ true ប្រសិនបើថ្ងៃឈប់សម្រាកប៉ះចំច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំ។',
      },
      {
        key: 'isConsecutiveHoliday',
        header: 'isConsecutiveHoliday',
        type: 'text',
        required: false,
        allowedValues: ['true', 'false'],
        formatHint: 'Default: false',
        descriptionEn:
          'Set true when part of a multi-day consecutive holiday block (e.g. Khmer New Year / Pchum Ben).',
        descriptionKh:
          'ដាក់ true ប្រសិនបើជាថ្ងៃឈប់សម្រាកជាប់គ្នាច្រើនថ្ងៃ (ឧ. ចូលឆ្នាំខ្មែរ / ភ្ជុំបិណ្ឌ)។',
      },
      {
        key: 'hasRestDaySwap',
        header: 'hasRestDaySwap',
        type: 'text',
        required: false,
        allowedValues: ['true', 'false'],
        formatHint: 'Default: false',
        descriptionEn:
          'Set true if tenant approved a rest-day swap for this holiday.',
        descriptionKh:
          'ដាក់ true ប្រសិនបើក្រុមហ៊ុនមានការប្តូរថ្ងៃឈប់សម្រាកប្រចាំសប្តាហ៍។',
      },
      {
        key: 'isCustomTenantOverride',
        header: 'isCustomTenantOverride',
        type: 'text',
        required: false,
        allowedValues: ['true', 'false'],
        formatHint: 'Default: false',
        descriptionEn:
          'Set true for a tenant-specific override bypassing standard weekend rollover rules.',
        descriptionKh:
          'ដាក់ true សម្រាប់ការកំណត់ពិសេសផ្ទាល់របស់ស្ថាប័ន។',
      },
    ];

    return buildTwoSheetTemplateWorkbook({
      title: 'NEXHR Cambodia Public Holiday Import Template',
      titleKh: 'ទម្រង់នាំចូលប្រតិទិនថ្ងៃឈប់សម្រាក NEXHR',
      subtitle:
        'Fill holidays starting on Row 2 of "Template" without renaming Row 1 headers. Upload this .xlsx directly to POST /holidays/import.',
      columns,
      sampleRows: [
        {
          officialKhDate: '2026-04-14',
          holidayNameKh: 'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ',
          holidayNameEn: 'Khmer New Year Day 1',
          calendarMode: 'FOLLOW',
          holidayType: 'PUBLIC_STATUTORY',
          isRecurring: 'true',
          isAnnualLeaveOverlap: 'false',
          isConsecutiveHoliday: 'false',
          hasRestDaySwap: 'false',
          isCustomTenantOverride: 'false',
        },
        {
          officialKhDate: '2026-10-10',
          holidayNameKh: 'ពិធីបុណ្យភ្ជុំបិណ្ឌ',
          holidayNameEn: 'Pchum Ben Day 1',
          calendarMode: 'FOLLOW',
          holidayType: 'PUBLIC_STATUTORY',
          isRecurring: 'true',
          isAnnualLeaveOverlap: 'false',
          isConsecutiveHoliday: 'true',
          hasRestDaySwap: 'false',
          isCustomTenantOverride: 'false',
        },
      ],
    });
  }

  async importHolidaysCsv(
    tenantId: string,
    actorUserId: string,
    command: ImportHolidaysCsvCommand,
  ): Promise<ImportHolidaysCsvResult> {
    const dryRun = Boolean(command.dryRun);
    const hasBase64 =
      typeof command.fileBase64 === 'string' &&
      command.fileBase64.trim().length > 0;
    const parsed = await parseSpreadsheetUpload(
      {
        base64: hasBase64 ? command.fileBase64 : undefined,
        fileName: command.fileName,
        csvText: !hasBase64 ? command.csvText : undefined,
      },
      {
        maxBytes: hasBase64
          ? DEFAULT_MAX_XLSX_UPLOAD_BYTES
          : MAX_HOLIDAY_IMPORT_BYTES,
        maxRows: MAX_HOLIDAY_IMPORT_ROWS,
        requiredHeaders: ['officialKhDate', 'holidayNameKh', 'holidayNameEn'],
      },
    );

    if (!dryRun && parsed.rows.length === 0) {
      throw new BadRequestException(
        'Spreadsheet payload contains no holiday rows to import.',
      );
    }

    const seenDates = new Set<string>();
    const referencedYears = new Set<number>();
    const prelimRows = parsed.rows.map((row) => {
      const errors: string[] = [];
      const rawDate = (row.values.officialKhDate ?? '').trim();
      const holidayNameKh = (row.values.holidayNameKh ?? '').trim();
      const holidayNameEn = (row.values.holidayNameEn ?? '').trim();
      const rawMode = (row.values.calendarMode ?? '').trim().toUpperCase();
      const calendarMode = rawMode || 'FOLLOW';
      const rawHolidayType = (row.values.holidayType ?? '')
        .trim()
        .toUpperCase();
      const hasIsRecurring =
        row.values.isRecurring !== undefined &&
        row.values.isRecurring.trim() !== '';

      const parsedDate = parseStrictYmdCalendarDate(rawDate);
      if (!parsedDate) {
        errors.push(
          `officialKhDate "${rawDate}" must be a valid YYYY-MM-DD calendar date between 1970 and 2100.`,
        );
      } else {
        if (seenDates.has(parsedDate.ymd)) {
          errors.push(
            `Duplicate officialKhDate "${parsedDate.ymd}" in spreadsheet batch.`,
          );
        } else {
          seenDates.add(parsedDate.ymd);
        }
        referencedYears.add(parsedDate.year);
      }

      if (!holidayNameKh || holidayNameKh.length > 200) {
        errors.push('holidayNameKh is required (1-200 characters).');
      }
      if (!holidayNameEn || holidayNameEn.length > 200) {
        errors.push('holidayNameEn is required (1-200 characters).');
      }
      if (!VALID_HOLIDAY_CALENDAR_MODES.has(calendarMode)) {
        errors.push(
          `calendarMode "${calendarMode}" must be one of FOLLOW, MIX, OWN.`,
        );
      }
      if (rawHolidayType && !VALID_HOLIDAY_TYPES.has(rawHolidayType)) {
        errors.push(
          `holidayType "${rawHolidayType}" must be one of ${HOLIDAY_TYPES.join(', ')}.`,
        );
      }

      const isRecurring = hasIsRecurring
        ? parseOptionalCsvBoolean(
            row.values.isRecurring,
            'isRecurring',
            errors,
          )
        : undefined;
      const isAnnualLeaveOverlap = parseOptionalCsvBoolean(
        row.values.isAnnualLeaveOverlap,
        'isAnnualLeaveOverlap',
        errors,
      );
      const isConsecutiveHoliday = parseOptionalCsvBoolean(
        row.values.isConsecutiveHoliday,
        'isConsecutiveHoliday',
        errors,
      );
      const hasRestDaySwap = parseOptionalCsvBoolean(
        row.values.hasRestDaySwap,
        'hasRestDaySwap',
        errors,
      );
      const isCustomTenantOverride = parseOptionalCsvBoolean(
        row.values.isCustomTenantOverride,
        'isCustomTenantOverride',
        errors,
      );

      let clashResolution: HolidayClashResolution | null = null;
      if (parsedDate && errors.length === 0) {
        clashResolution = this.holidayClash.resolveClash(parsedDate.date, {
          isAnnualLeaveOverlap,
          isConsecutiveHoliday,
          hasRestDaySwap,
          isCustomTenantOverride,
        });
      }

      return {
        rowNumber: row.rowNumber,
        lineNumber: row.lineNumber,
        rawDate,
        parsedDate,
        holidayNameKh,
        holidayNameEn,
        calendarMode,
        holidayType: rawHolidayType || undefined,
        isRecurring,
        clashResolution,
        errors,
      };
    });

    const existingOfficialDates = new Set<string>();
    if (typeof this.attendanceRepo.findHolidayCalendar === 'function') {
      for (const yr of referencedYears) {
        const existing =
          (await this.attendanceRepo.findHolidayCalendar(tenantId, yr, {
            limit: DEFAULT_MAX_EXPORT_ROWS + 1,
            forExport: true,
          })) ?? [];
        for (const h of existing) {
          existingOfficialDates.add(toUtcDateString(new Date(h.officialKhDate)));
        }
      }
    }

    const previews: HolidayImportRowPreview[] = [];
    const itemsToCommit: CreateHolidayCalendarInput[] = [];

    for (const row of prelimRows) {
      const isValid = row.errors.length === 0 && row.parsedDate !== null && row.clashResolution !== null;
      const action: HolidayImportRowPreview['action'] = !isValid
        ? 'INVALID'
        : existingOfficialDates.has(row.parsedDate!.ymd)
          ? 'UPDATE'
          : 'CREATE';

      previews.push({
        rowNumber: row.rowNumber,
        lineNumber: row.lineNumber,
        officialKhDate: row.parsedDate ? row.parsedDate.ymd : row.rawDate,
        observedDate: row.clashResolution
          ? toUtcDateString(row.clashResolution.observedDate)
          : null,
        year: row.parsedDate ? row.parsedDate.year : null,
        holidayNameKh: row.holidayNameKh,
        holidayNameEn: row.holidayNameEn,
        calendarMode: row.calendarMode,
        clashCase: row.clashResolution?.clashCase ?? null,
        action,
        valid: isValid,
        errors: row.errors,
      });

      if (isValid && row.parsedDate && row.clashResolution) {
        itemsToCommit.push({
          tenantId,
          officialKhDate: row.parsedDate.date,
          observedDate: row.clashResolution.observedDate,
          holidayNameKh: row.holidayNameKh,
          holidayNameEn: row.holidayNameEn,
          calendarMode: row.calendarMode,
          clashRules: {
            clashCase: row.clashResolution.clashCase,
            compensationAction: row.clashResolution.compensationAction,
            weekendRestDayIndexes: [0],
            ...(row.holidayType ? { holidayType: row.holidayType } : {}),
            ...(row.isRecurring !== undefined
              ? { isRecurring: row.isRecurring }
              : {}),
          },
          year: row.parsedDate.year,
        });
      }
    }

    const validRows = previews.filter((p) => p.valid).length;
    const invalidRows = previews.length - validRows;

    if (dryRun) {
      return {
        dryRun: true,
        valid: invalidRows === 0,
        totalRows: previews.length,
        validRows,
        invalidRows,
        createdCount: 0,
        updatedCount: 0,
        auditId: null,
        rows: previews,
      };
    }

    if (invalidRows > 0) {
      throw new BadRequestException({
        message: `Holiday CSV validation failed on ${invalidRows} of ${previews.length} row(s).`,
        errors: previews
          .filter((p) => !p.valid)
          .flatMap((p) =>
            p.errors.map((msg) => ({
              field: `row[${p.rowNumber}]`,
              code: 'CSV_ROW_INVALID',
              message: `Line ${p.lineNumber}: ${msg}`,
            })),
          ),
        rows: previews,
      });
    }

    if (typeof this.attendanceRepo.importHolidaysAtomic === 'function') {
      const committed = await this.attendanceRepo.importHolidaysAtomic({
        tenantId,
        actorUserId,
        items: itemsToCommit,
      });
      return {
        dryRun: false,
        valid: true,
        totalRows: previews.length,
        validRows,
        invalidRows: 0,
        createdCount: committed.createdCount,
        updatedCount: committed.updatedCount,
        auditId: committed.auditId,
        rows: previews,
      };
    }

    for (const item of itemsToCommit) {
      await this.attendanceRepo.createHolidayCalendar(item);
    }
    return {
      dryRun: false,
      valid: true,
      totalRows: previews.length,
      validRows,
      invalidRows: 0,
      createdCount: itemsToCommit.length,
      updatedCount: 0,
      auditId: null,
      rows: previews,
    };
  }

  async createHoliday(
    command: CreateHolidayCommand,
  ): Promise<CreateHolidayResult> {
    if (
      !(command.officialKhDate instanceof Date) ||
      Number.isNaN(command.officialKhDate.getTime())
    ) {
      throw new BadRequestException(
        'officialKhDate must be a valid ISO-8601 calendar date.',
      );
    }
    const resolvedYear =
      command.year ?? command.officialKhDate.getUTCFullYear();
    if (
      !Number.isInteger(resolvedYear) ||
      resolvedYear < 1970 ||
      resolvedYear > 2100
    ) {
      throw new BadRequestException(
        'year must be an integer between 1970 and 2100.',
      );
    }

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

    const resolvedBranchId = command.branchId ?? null;
    if (resolvedBranchId !== null) {
      if (
        typeof resolvedBranchId !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          resolvedBranchId,
        )
      ) {
        throw new BadRequestException('branchId must be a valid UUID.');
      }
      if (typeof this.attendanceRepo.branchExistsInTenant === 'function') {
        const exists = await this.attendanceRepo.branchExistsInTenant(
          command.tenantId,
          resolvedBranchId,
        );
        if (!exists) {
          throw new BadRequestException(
            `Branch ${resolvedBranchId} not found in active tenant.`,
          );
        }
      }
    }

    const payload: CreateHolidayCalendarInput = {
      tenantId: command.tenantId,
      ...(resolvedBranchId !== null ? { branchId: resolvedBranchId } : {}),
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
      year: resolvedYear,
    };

    const created = await this.attendanceRepo.createHolidayCalendar(payload);
    const finalBranchId = created.branchId ?? resolvedBranchId;
    return {
      ...created,
      branchId: finalBranchId,
      source: finalBranchId ? 'BRANCH' : 'COMPANY',
      clashResolution,
    };
  }

  listLeaveTypes(
    tenantId: string,
    options?: Omit<LeaveTypeListQuery, 'tenantId'>,
  ): Promise<LeaveTypeRecord[]> {
    return this.attendanceRepo.listLeaveTypes(tenantId, options);
  }

  listLeaveBalances(
    query: LeaveBalanceListQuery,
  ): Promise<LeaveBalanceRecord[]> {
    return this.attendanceRepo.listLeaveBalances(query);
  }

  async exportLeaveBalancesCsv(
    query: LeaveBalanceListQuery,
  ): Promise<string> {
    const balances = await this.attendanceRepo.listLeaveBalances({
      ...query,
      limit: DEFAULT_MAX_EXPORT_ROWS + 1,
      forExport: true,
    });
    const rows = balances.map((b) => [
      b.balanceId,
      b.employeeId,
      b.employeeCode ?? '',
      b.employeeNameEn ?? '',
      b.employeeNameKh ?? '',
      b.leaveTypeId,
      b.leaveTypeCode ?? '',
      b.leaveTypeNameEn ?? '',
      b.leaveTypeNameKh ?? '',
      b.year,
      b.openingDays,
      b.accruedDays,
      b.carriedDays,
      b.usedDays,
      b.remainingDays,
    ]);
    return buildUtf8BomCsv(LEAVE_BALANCES_EXPORT_CSV_HEADERS, rows, {
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async exportLeaveBalancesExcel(
    query: LeaveBalanceListQuery,
  ): Promise<Buffer> {
    const balances = (
      await this.attendanceRepo.listLeaveBalances({
        ...query,
        limit: DEFAULT_MAX_EXPORT_ROWS + 1,
        forExport: true,
      })
    ).filter((b) => b.tenantId === query.tenantId);

    const pendingByTypeId = new Map<string, Decimal>();
    const pendingByCode = new Map<string, Decimal>();
    if (
      balances.length > 0 &&
      typeof this.attendanceRepo.listLeaveRequests === 'function'
    ) {
      const pendingRequests = await this.collectLeaveRequestsForExport({
        tenantId: query.tenantId,
        employeeId: query.employeeId,
        branchId: query.branchId,
        departmentId: query.departmentId,
        managerEmployeeId: query.managerEmployeeId,
        status: 'PENDING',
        ...(query.year !== undefined
          ? {
              dateFrom: new Date(Date.UTC(query.year, 0, 1)),
              dateTo: new Date(Date.UTC(query.year, 11, 31, 23, 59, 59, 999)),
            }
          : {}),
      });

      for (const req of pendingRequests) {
        if (req.tenantId !== query.tenantId || req.status !== 'PENDING') {
          continue;
        }
        const reqYear = new Date(req.startDate).getUTCFullYear();
        let reqDays: Decimal;
        try {
          reqDays = new Decimal(req.totalDays || '0');
          if (!reqDays.isFinite() || reqDays.lte(0)) continue;
        } catch {
          continue;
        }
        if (req.leaveTypeId) {
          const typeKey = `${req.employeeId.toLowerCase()}:${req.leaveTypeId.toLowerCase()}:${reqYear}`;
          pendingByTypeId.set(
            typeKey,
            (pendingByTypeId.get(typeKey) ?? new Decimal(0)).plus(reqDays),
          );
        } else {
          const codeKey = `${req.employeeId.toLowerCase()}:${normalizeLeaveTypeCode(req.leaveType)}:${reqYear}`;
          pendingByCode.set(
            codeKey,
            (pendingByCode.get(codeKey) ?? new Decimal(0)).plus(reqDays),
          );
        }
      }
    }

    const toSafeDecimal = (raw: string | undefined): Decimal => {
      if (!raw) return new Decimal(0);
      try {
        const d = new Decimal(raw);
        return d.isFinite() ? d : new Decimal(0);
      } catch {
        return new Decimal(0);
      }
    };

    const columns: readonly ExcelColumnDef[] = [
      { key: 'balanceId', header: 'Balance ID', type: 'text' },
      { key: 'employeeCode', header: 'Employee Code', type: 'text' },
      { key: 'employeeNameEn', header: 'Full Name (EN)', type: 'text' },
      { key: 'employeeNameKh', header: 'ឈ្មោះ (ខ្មែរ)', type: 'text' },
      { key: 'leaveTypeCode', header: 'Leave Code', type: 'text' },
      { key: 'leaveTypeNameEn', header: 'Leave Type (EN)', type: 'text' },
      { key: 'leaveTypeNameKh', header: 'ប្រភេទច្បាប់ (ខ្មែរ)', type: 'text' },
      { key: 'year', header: 'Year', type: 'integer', align: 'center' },
      { key: 'openingDays', header: 'Opening Days', type: 'decimal' },
      { key: 'accruedDays', header: 'Accrued Days', type: 'decimal' },
      { key: 'carriedDays', header: 'Carried Days', type: 'decimal' },
      { key: 'entitled', header: 'Entitled Days', type: 'decimal' },
      { key: 'used', header: 'Used Days', type: 'decimal' },
      { key: 'pending', header: 'Pending Days', type: 'decimal' },
      { key: 'available', header: 'Available Days', type: 'decimal' },
    ];

    let sumOpening = new Decimal(0);
    let sumAccrued = new Decimal(0);
    let sumCarried = new Decimal(0);
    let sumEntitled = new Decimal(0);
    let sumUsed = new Decimal(0);
    let sumPending = new Decimal(0);
    let sumAvailable = new Decimal(0);

    const rows = balances.map((b) => {
      const opening = toSafeDecimal(b.openingDays);
      const accrued = toSafeDecimal(b.accruedDays);
      const carried = toSafeDecimal(b.carriedDays);
      const entitled = opening.plus(accrued).plus(carried);
      const used = toSafeDecimal(b.usedDays);
      const ledgerRemaining =
        b.remainingDays !== undefined && b.remainingDays !== ''
          ? toSafeDecimal(b.remainingDays)
          : entitled.minus(used);

      let pending: Decimal;
      if (b.pendingDays !== undefined) {
        pending = toSafeDecimal(b.pendingDays);
      } else {
        const byId =
          pendingByTypeId.get(
            `${b.employeeId.toLowerCase()}:${b.leaveTypeId.toLowerCase()}:${b.year}`,
          ) ?? new Decimal(0);
        const byCode = b.leaveTypeCode
          ? (pendingByCode.get(
              `${b.employeeId.toLowerCase()}:${normalizeLeaveTypeCode(b.leaveTypeCode)}:${b.year}`,
            ) ?? new Decimal(0))
          : new Decimal(0);
        pending = byId.plus(byCode);
      }

      const available = ledgerRemaining.minus(pending);

      sumOpening = sumOpening.plus(opening);
      sumAccrued = sumAccrued.plus(accrued);
      sumCarried = sumCarried.plus(carried);
      sumEntitled = sumEntitled.plus(entitled);
      sumUsed = sumUsed.plus(used);
      sumPending = sumPending.plus(pending);
      sumAvailable = sumAvailable.plus(available);

      return {
        balanceId: b.balanceId,
        employeeCode: b.employeeCode ?? '',
        employeeNameEn: b.employeeNameEn ?? '',
        employeeNameKh: b.employeeNameKh ?? '',
        leaveTypeCode: b.leaveTypeCode ?? '',
        leaveTypeNameEn: b.leaveTypeNameEn ?? '',
        leaveTypeNameKh: b.leaveTypeNameKh ?? '',
        year: b.year,
        openingDays: opening
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
        accruedDays: accrued
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
        carriedDays: carried
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
        entitled: entitled
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
        used: used.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
        pending: pending.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
        available: available
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
      };
    });

    const totalsRow: Record<string, string | number> = {
      balanceId: 'TOTAL / សរុប',
      employeeCode: `${balances.length} record(s)`,
      openingDays: sumOpening
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      accruedDays: sumAccrued
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      carriedDays: sumCarried
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      entitled: sumEntitled
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      used: sumUsed.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toNumber(),
      pending: sumPending
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
      available: sumAvailable
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toNumber(),
    };

    return buildStyledExcelWorkbook({
      sheetName: 'Leave Balances',
      title: 'NEXHR Leave Balance Ledger — សមតុល្យច្បាប់ឈប់សម្រាក',
      subtitle:
        'RBAC-Scoped Leave Entitlement, Usage, Pending Requests & Available Balances',
      periodLabel: query.year ? `Year ${query.year}` : undefined,
      columns,
      rows,
      totalsRow,
      footerNote:
        'Entitled = Opening + Accrued + Carried. Available = Entitled − Used − Pending. All balances computed via exact Decimal arithmetic (ROUND_HALF_EVEN).',
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  listLeaveRequests(
    query: LeaveRequestListQuery,
  ): Promise<ListEnvelope<LeaveRequestRecord>> {
    return this.attendanceRepo.listLeaveRequests(query);
  }

  private async collectLeaveRequestsForExport(
    query: LeaveRequestListQuery,
  ): Promise<LeaveRequestRecord[]> {
    const collected: LeaveRequestRecord[] = [];
    let cursor: string | undefined = undefined;
    const seenCursors = new Set<string>();
    const pageLimit = 200;

    while (collected.length <= DEFAULT_MAX_EXPORT_ROWS) {
      const page = await this.attendanceRepo.listLeaveRequests({
        ...query,
        cursor,
        limit: pageLimit,
        includeFacets: false,
      });
      if (!page || !Array.isArray(page.items)) {
        break;
      }
      collected.push(...page.items);
      if (
        !page.pageInfo?.hasNextPage ||
        !page.pageInfo?.nextCursor ||
        seenCursors.has(page.pageInfo.nextCursor)
      ) {
        break;
      }
      seenCursors.add(page.pageInfo.nextCursor);
      cursor = page.pageInfo.nextCursor;
    }

    return collected;
  }

  async exportLeaveRequestsCsv(
    query: LeaveRequestListQuery,
  ): Promise<string> {
    const collected = await this.collectLeaveRequestsForExport(query);

    const rows = collected.map((r) => [
      r.leaveId,
      r.employeeId,
      r.leaveTypeId ?? '',
      r.leaveType,
      toUtcDateString(new Date(r.startDate)),
      toUtcDateString(new Date(r.endDate)),
      r.totalDays,
      r.sickMonthTier ?? '',
      r.status,
      r.reason ?? '',
      new Date(r.createdAt).toISOString(),
    ]);

    return buildUtf8BomCsv(LEAVE_REQUESTS_EXPORT_CSV_HEADERS, rows, {
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async exportLeaveRequestsExcel(
    query: LeaveRequestListQuery,
  ): Promise<Buffer> {
    const collected = (
      await this.collectLeaveRequestsForExport(query)
    ).filter((r) => r.tenantId === query.tenantId);

    const columns: readonly ExcelColumnDef[] = [
      { key: 'leaveId', header: 'Leave Request ID', type: 'text' },
      { key: 'employeeId', header: 'Employee ID', type: 'text' },
      { key: 'leaveTypeId', header: 'Leave Type ID', type: 'text' },
      { key: 'leaveType', header: 'Leave Type', type: 'text' },
      { key: 'startDate', header: 'Start Date', type: 'date' },
      { key: 'endDate', header: 'End Date', type: 'date' },
      { key: 'totalDays', header: 'Total Days', type: 'decimal' },
      { key: 'sickMonthTier', header: 'Sick Tier', type: 'integer' },
      { key: 'status', header: 'Status', type: 'text' },
      { key: 'reason', header: 'Reason / មូលហេតុ', type: 'text' },
      { key: 'createdAt', header: 'Submitted At (UTC)', type: 'datetime' },
    ];

    let totalDaysSum = new Decimal(0);
    const rows = collected.map((r) => {
      let daysDec = new Decimal(0);
      try {
        const parsed = new Decimal(r.totalDays || '0');
        if (parsed.isFinite()) daysDec = parsed;
      } catch {
        daysDec = new Decimal(0);
      }
      totalDaysSum = totalDaysSum.plus(daysDec);

      return {
        leaveId: r.leaveId,
        employeeId: r.employeeId,
        leaveTypeId: r.leaveTypeId ?? '',
        leaveType: r.leaveType,
        startDate: toUtcDateString(new Date(r.startDate)),
        endDate: toUtcDateString(new Date(r.endDate)),
        totalDays: daysDec
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
        sickMonthTier: r.sickMonthTier ?? '',
        status: r.status,
        reason: r.reason ?? '',
        createdAt: new Date(r.createdAt),
      };
    });

    const fromStr = query.dateFrom
      ? toUtcDateString(new Date(query.dateFrom))
      : '';
    const toStr = query.dateTo ? toUtcDateString(new Date(query.dateTo)) : '';
    const periodLabel =
      fromStr && toStr
        ? `${fromStr} to ${toStr}`
        : fromStr
          ? `From ${fromStr}`
          : toStr
            ? `Up to ${toStr}`
            : undefined;

    return buildStyledExcelWorkbook({
      sheetName: 'Leave Requests',
      title: 'NEXHR Leave Requests — សំណើច្បាប់ឈប់សម្រាក',
      subtitle: 'RBAC-Scoped Leave Request Register',
      periodLabel,
      columns,
      rows,
      totalsRow: {
        leaveId: 'TOTAL / សរុប',
        leaveType: `${collected.length} request(s)`,
        totalDays: totalDaysSum
          .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
          .toNumber(),
      },
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async bulkDecideLeaveRequests(
    command: BulkDecideLeaveRequestsCommand,
  ): Promise<BulkActionResponseDto> {
    if (!Array.isArray(command.ids) || command.ids.length === 0) {
      throw new BadRequestException(
        'At least one leave request id is required.',
      );
    }
    if (command.ids.length > MAX_BULK_ITEMS) {
      throw new BadRequestException(
        `Bulk leave decision cannot exceed ${MAX_BULK_ITEMS} items.`,
      );
    }
    const lowerSet = new Set(command.ids.map((id) => id.toLowerCase()));
    if (lowerSet.size !== command.ids.length) {
      throw new BadRequestException(
        'ids must not contain duplicate UUIDs (case-insensitive).',
      );
    }

    const results: BulkItemResultDto[] = [];
    for (const leaveId of command.ids) {
      try {
        if (command.authorizeItemScope) {
          await command.authorizeItemScope(leaveId);
        }
        if (command.decision === 'APPROVE') {
          await this.approveLeaveRequest(
            command.tenantId,
            leaveId,
            command.actorUserId,
            command.reason,
          );
        } else {
          await this.rejectLeaveRequest(
            command.tenantId,
            leaveId,
            command.actorUserId,
            command.reason,
          );
        }
        results.push({
          id: leaveId,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Bulk leave decision failed.';
        let errorCode = 'INTERNAL_ERROR';
        if (err instanceof NotFoundException) {
          errorCode = 'NOT_FOUND';
        } else if (err instanceof ForbiddenException) {
          errorCode = /four-eyes/i.test(message)
            ? 'FOUR_EYES_SOD_VIOLATION'
            : 'FORBIDDEN_SCOPE';
        } else if (err instanceof ConflictException) {
          errorCode = /overlap/i.test(message)
            ? 'OVERLAP_CONFLICT'
            : 'INVALID_STATUS';
        } else if (err instanceof BadRequestException) {
          errorCode = /balance/i.test(message)
            ? 'INSUFFICIENT_BALANCE'
            : 'BAD_REQUEST';
        }
        results.push({
          id: leaveId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode,
          message,
        });
      }
    }

    const response = buildBulkActionResponse(results);

    if (
      typeof this.attendanceRepo.recordLeaveBulkDecisionAudit === 'function'
    ) {
      await this.attendanceRepo.recordLeaveBulkDecisionAudit({
        tenantId: command.tenantId,
        actorUserId: command.actorUserId,
        decision: command.decision,
        total: response.total,
        succeeded: response.succeeded,
        failed: response.failed,
        leaveIds: command.ids,
        reason: command.reason ?? null,
      });
    }

    return response;
  }

  /**
   * Computes deductible leave days after excluding observed tenant public holidays (S5-18)
   * using exact Decimal.js arithmetic.
   */
  private async computeHolidayAdjustedLeaveDays(
    tenantId: string,
    startDate: Date,
    endDate: Date,
    rawTotalDays: string,
  ): Promise<{ deductibleDays: Decimal; deductibleDaysStr: string }> {
    let requestedDays: Decimal;
    try {
      requestedDays = new Decimal(rawTotalDays.trim());
    } catch {
      throw new BadRequestException('totalDays must be a valid decimal > 0.');
    }
    if (
      !requestedDays.isFinite() ||
      requestedDays.lte(0) ||
      requestedDays.gt(366)
    ) {
      throw new BadRequestException(
        'totalDays must be a positive number > 0 and <= 366.',
      );
    }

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
    const calendarSpanDays = new Decimal(
      Math.floor((endDayMs - startDayMs) / 86400000) + 1,
    );

    if (requestedDays.gt(calendarSpanDays)) {
      throw new BadRequestException(
        `totalDays (${requestedDays.toString()}) cannot exceed the requested date span (${calendarSpanDays.toString()} day(s)).`,
      );
    }

    const observedHolidaySet = new Set<string>();
    if (typeof this.attendanceRepo.findHolidayCalendar === 'function') {
      const startYear = startDate.getUTCFullYear();
      const endYear = endDate.getUTCFullYear();
      for (let yr = startYear; yr <= endYear; yr += 1) {
        const holidays =
          (await this.attendanceRepo.findHolidayCalendar(tenantId, yr)) ?? [];
        for (const h of holidays) {
          observedHolidaySet.add(toUtcDateString(new Date(h.observedDate)));
        }
      }
    }

    if (observedHolidaySet.size === 0) {
      return {
        deductibleDays: requestedDays,
        deductibleDaysStr: rawTotalDays.trim(),
      };
    }

    let holidayCount = 0;
    let nonSundaySpanDays = 0;
    let nonSundayHolidayCount = 0;
    let monFriSpanDays = 0;
    let monFriHolidayCount = 0;

    for (let ms = startDayMs; ms <= endDayMs; ms += 86400000) {
      const d = new Date(ms);
      const ymd = toUtcDateString(d);
      const dow = d.getUTCDay();
      const isHoliday = observedHolidaySet.has(ymd);

      if (isHoliday) {
        holidayCount += 1;
      }
      if (dow !== 0) {
        nonSundaySpanDays += 1;
        if (isHoliday) nonSundayHolidayCount += 1;
      }
      if (dow >= 1 && dow <= 5) {
        monFriSpanDays += 1;
        if (isHoliday) monFriHolidayCount += 1;
      }
    }

    if (holidayCount === 0) {
      return {
        deductibleDays: requestedDays,
        deductibleDaysStr: rawTotalDays.trim(),
      };
    }

    const nonHolidayCalendarDays = calendarSpanDays.minus(holidayCount);
    if (nonHolidayCalendarDays.lte(0)) {
      throw new BadRequestException(
        'Requested leave range falls entirely on observed public holidays (0 deductible days).',
      );
    }

    let adjustedDays = requestedDays;
    if (requestedDays.eq(calendarSpanDays)) {
      adjustedDays = nonHolidayCalendarDays;
    } else if (
      nonSundayHolidayCount > 0 &&
      requestedDays.eq(nonSundaySpanDays)
    ) {
      adjustedDays = new Decimal(nonSundaySpanDays - nonSundayHolidayCount);
    } else if (monFriHolidayCount > 0 && requestedDays.eq(monFriSpanDays)) {
      adjustedDays = new Decimal(monFriSpanDays - monFriHolidayCount);
    } else if (requestedDays.gt(nonHolidayCalendarDays)) {
      adjustedDays = nonHolidayCalendarDays;
    }

    if (adjustedDays.lte(0)) {
      throw new BadRequestException(
        'Requested leave range falls entirely on observed public holidays (0 deductible days).',
      );
    }

    return {
      deductibleDays: adjustedDays,
      deductibleDaysStr: adjustedDays.eq(requestedDays)
        ? rawTotalDays.trim()
        : formatLeaveDays(adjustedDays),
    };
  }

  async createLeaveRequest(
    input: CreateLeaveRequestInput,
  ): Promise<LeaveRequestRecord> {
    if (
      Number.isNaN(input.startDate.getTime()) ||
      Number.isNaN(input.endDate.getTime())
    ) {
      throw new BadRequestException(
        'startDate and endDate must be valid ISO-8601 dates.',
      );
    }
    if (input.endDate.getTime() < input.startDate.getTime()) {
      throw new BadRequestException('endDate must be on or after startDate.');
    }

    const { deductibleDays, deductibleDaysStr } =
      await this.computeHolidayAdjustedLeaveDays(
        input.tenantId,
        input.startDate,
        input.endDate,
        input.totalDays,
      );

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

    const normalizedCode = normalizeLeaveTypeCode(input.leaveType);
    let resolvedLeaveTypeId = input.leaveTypeId ?? null;
    let matchedLeaveType: LeaveTypeRecord | undefined;

    if (typeof this.attendanceRepo.listLeaveTypes === 'function') {
      const catalog =
        (await this.attendanceRepo.listLeaveTypes(input.tenantId)) ?? [];
      if (input.leaveTypeId && catalog.length > 0) {
        matchedLeaveType = catalog.find(
          (lt) =>
            lt.leaveTypeId.toLowerCase() === input.leaveTypeId!.toLowerCase(),
        );
        if (!matchedLeaveType) {
          throw new BadRequestException(
            `Unknown leaveTypeId "${input.leaveTypeId}" for active tenant.`,
          );
        }
      } else {
        matchedLeaveType = catalog.find(
          (lt) =>
            lt.code.trim().toUpperCase() === normalizedCode ||
            lt.code.trim().toUpperCase() ===
              input.leaveType.trim().toUpperCase(),
        );
      }
      if (matchedLeaveType && !resolvedLeaveTypeId) {
        resolvedLeaveTypeId = matchedLeaveType.leaveTypeId;
      }
    }

    // Verify available LeaveBalance on submission for capped paid leave types (S5-04 / LVH-03)
    const year = input.startDate.getUTCFullYear();
    if (matchedLeaveType && matchedLeaveType.isPaid) {
      const annualQuota = new Decimal(matchedLeaveType.annualQuotaDays ?? '0');
      if (annualQuota.gt(0) && deductibleDays.gt(annualQuota)) {
        throw new BadRequestException(
          `Requested leave (${deductibleDays.toString()}d) exceeds annual quota (${annualQuota.toString()}d) for ${matchedLeaveType.code}.`,
        );
      }

      if (
        resolvedLeaveTypeId &&
        typeof this.attendanceRepo.listLeaveBalances === 'function'
      ) {
        const balances =
          (await this.attendanceRepo.listLeaveBalances({
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            leaveTypeId: resolvedLeaveTypeId,
            year,
          })) ?? [];
        if (balances.length > 0) {
          const remaining = new Decimal(balances[0].remainingDays ?? '0');
          if (remaining.lt(deductibleDays)) {
            throw new BadRequestException(
              `Insufficient leave balance: ${balances[0].remainingDays} day(s) remaining, ${deductibleDays.toString()} requested.`,
            );
          }
        }
      }
    } else if (
      resolvedLeaveTypeId &&
      typeof this.attendanceRepo.listLeaveBalances === 'function'
    ) {
      const balances =
        (await this.attendanceRepo.listLeaveBalances({
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          leaveTypeId: resolvedLeaveTypeId,
          year,
        })) ?? [];
      if (balances.length > 0) {
        const remaining = new Decimal(balances[0].remainingDays ?? '0');
        if (remaining.lt(deductibleDays)) {
          throw new BadRequestException(
            `Insufficient leave balance: ${balances[0].remainingDays} day(s) remaining, ${deductibleDays.toString()} requested.`,
          );
        }
      }
    }

    let resolvedSickMonthTier = input.sickMonthTier ?? null;
    const isSickLeave = normalizedCode === 'SL';
    if (isSickLeave) {
      const ytdSickDays =
        typeof this.attendanceRepo.getYtdSickLeaveDays === 'function'
          ? await this.attendanceRepo.getYtdSickLeaveDays(
              input.tenantId,
              input.employeeId,
              year,
            )
          : 0;
      const cumulative = new Decimal(ytdSickDays).plus(deductibleDays).toNumber();
      resolvedSickMonthTier = this.leaveGist.getSickLeaveTier(cumulative);
    }

    try {
      return await this.attendanceRepo.createLeaveRequest({
        ...input,
        leaveTypeId: resolvedLeaveTypeId,
        totalDays: deductibleDaysStr,
        sickMonthTier: resolvedSickMonthTier,
        ...(this.approvalEngine
          ? {
              startWorkflow: async (uow, meta) => {
                await this.approvalEngine!.startNativeWorkflow(uow, {
                  tenantId: input.tenantId,
                  actionKey: 'leave.requests.create',
                  targetEntityType: 'LeaveRequest',
                  targetEntityId: meta.leaveId,
                  targetVersion: meta.targetVersion,
                  requesterUserId: meta.requesterUserId,
                  subjectUserId: meta.subjectUserId,
                  branchId: meta.branchId,
                  departmentId: meta.departmentId,
                  conditionContext: {
                    leaveType: normalizedCode,
                    totalDays: deductibleDays.toNumber(),
                    branchId: meta.branchId,
                    departmentId: meta.departmentId,
                    isProxySubmission: Boolean(
                      meta.subjectUserId &&
                        meta.requesterUserId.toLowerCase() !==
                          meta.subjectUserId.toLowerCase(),
                    ),
                  },
                });
              },
            }
          : {}),
      });
    } catch (err) {
      this.rethrowLeaveDomainError(err);
    }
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

  async cancelLeaveRequest(
    input: CancelLeaveRequestInput,
  ): Promise<CancelLeaveRequestResult> {
    if (typeof this.attendanceRepo.cancelLeaveRequestAtomic !== 'function') {
      throw new NotFoundException('Leave cancellation unavailable.');
    }
    try {
      return await this.attendanceRepo.cancelLeaveRequestAtomic(input);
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

  resolveEffectiveLeavePolicy(tenantId: string, asOfDate?: Date) {
    return this.leaveGist.resolveEffectiveLeavePolicy(tenantId, asOfDate);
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
    const pgCode =
      err && typeof err === 'object'
        ? ((err as { code?: unknown; meta?: { code?: unknown }; cause?: { code?: unknown } })
            .code ??
          (err as { meta?: { code?: unknown } }).meta?.code ??
          (err as { cause?: { code?: unknown } }).cause?.code)
        : undefined;
    if (
      pgCode === '23P01' ||
      message.includes('23P01') ||
      message.startsWith('LEAVE_OVERLAP_CONFLICT:')
    ) {
      throw new ConflictException(
        'Leave request overlaps with an existing PENDING or APPROVED leave.',
      );
    }
    if (message.startsWith('LEAVE_NOT_FOUND:')) {
      throw new NotFoundException('Leave request not found.');
    }
    if (message.startsWith('FOUR_EYES_VIOLATION:')) {
      throw new ForbiddenException(
        'Four-Eyes Segregation of Duties violation: requester cannot approve, reject, or self-refund their own leave request.',
      );
    }
    if (message.startsWith('LEAVE_FORBIDDEN_CANCEL:')) {
      throw new ForbiddenException(
        'Insufficient permission or scope to cancel this leave request.',
      );
    }
    if (message.startsWith('LEAVE_INVALID_STATUS:')) {
      throw new ConflictException(
        'Leave request cannot transition from its current status.',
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
