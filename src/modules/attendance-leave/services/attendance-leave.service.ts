import { Injectable } from '@nestjs/common';
import type {
  AppendPunchInput,
  AppendPunchResult,
  DeductLeaveBalanceInput,
  HolidayCalendarRecord,
  LeaveBalanceDeductionResult,
  LeaveOverlapQuery,
  OverlappingLeaveRecord,
  PolicyHierarchyQuery,
  SavedDailyScheduleInput,
  SavedDailyScheduleRecord,
} from '../data-access/interfaces/attendance.repository.interface';
import {
  AttendanceModeRegistry,
  type AttendanceModeEvalInput,
  type AttendanceModeEvalResult,
} from './attendance-mode.registry';
import { STATUTORY_NIGHT_WORK_WINDOW } from './constants/statutory-attendance.constants';
import {
  AntiSpoofingGeofenceService,
  type AntiSpoofingAssessment,
  type GeofenceCheckInput,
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

/**
 * Layer 3 Facade Service for AttendanceLeaveModule.
 * Orchestrates all 6 bounded sub-modules and the 8-mode AttendanceModeRegistry
 * without any direct Prisma, HTTP, or file-export dependencies.
 */
@Injectable()
export class AttendanceLeaveService {
  constructor(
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

  upsertDailySchedule(
    input: SavedDailyScheduleInput,
  ): Promise<SavedDailyScheduleRecord> {
    return this.policySchedule.materializeDailySchedule(input);
  }

  ingestPunch(input: AppendPunchInput): Promise<AppendPunchResult> {
    return this.fsmIngest.ingestPunch(input);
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
}
