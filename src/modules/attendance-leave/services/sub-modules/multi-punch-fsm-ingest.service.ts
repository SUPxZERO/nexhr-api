import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type AppendPunchInput,
  type AppendPunchResult,
  type FsmStateKey,
  type IAttendanceRepository,
  type PunchDirectionKey,
} from '../../data-access/interfaces/attendance.repository.interface';
import { ATTENDANCE_INGEST_DEFAULTS } from '../constants/statutory-attendance.constants';
import {
  AttendanceModeRegistry,
  type AttendanceModeEvalInput,
  type AttendanceModeEvalResult,
} from '../attendance-mode.registry';

export interface EvaluateTransitionOptions {
  direction?: PunchDirectionKey | null;
  isOfflineSync?: boolean;
  reportedClockSkewSeconds?: number;
}

export interface PunchTransitionResult {
  nextState: FsmStateKey;
  debounced: boolean;
  clockSkewFlagged: boolean;
  requiresCheckoutAutoReg: boolean;
}

/**
 * Multi-Punch FSM Ingest sub-module (Rule Engine Module #2: Facts/Rule/Filter).
 * Handles 120s duplicate debounce, UUIDv7 idempotency, explicit IN/OUT direction,
 * grace/rounding rules, clock-skew checks (skipping offline queue delay on <=72h syncs),
 * and 14-hour missing check-out auto-regularization flags.
 */
@Injectable()
export class MultiPunchFsmIngestService {
  constructor(
    @Inject(ATTENDANCE_REPOSITORY)
    private readonly attendanceRepo: IAttendanceRepository,
    private readonly modeRegistry: AttendanceModeRegistry,
  ) {}

  evaluateTransition(
    previousState: FsmStateKey | null,
    previousPunchedAt: Date | null,
    currentPunchedAt: Date,
    serverReceivedAt: Date = new Date(),
    options: EvaluateTransitionOptions = {},
  ): PunchTransitionResult {
    if (
      !(currentPunchedAt instanceof Date) ||
      !(serverReceivedAt instanceof Date) ||
      !Number.isFinite(currentPunchedAt.getTime()) ||
      !Number.isFinite(serverReceivedAt.getTime())
    ) {
      throw new BadRequestException(
        'currentPunchedAt and serverReceivedAt must be valid timestamps.',
      );
    }
    if (
      previousPunchedAt !== null &&
      (!(previousPunchedAt instanceof Date) ||
        !Number.isFinite(previousPunchedAt.getTime()))
    ) {
      throw new BadRequestException('previousPunchedAt must be a valid timestamp.');
    }

    const deltaSeconds = previousPunchedAt
      ? Math.abs(
          Math.round(
            (currentPunchedAt.getTime() - previousPunchedAt.getTime()) / 1000,
          ),
        )
      : Number.POSITIVE_INFINITY;

    const explicitDirection =
      options.direction === 'IN' || options.direction === 'OUT'
        ? options.direction
        : null;
    const explicitTargetState: FsmStateKey | null =
      explicitDirection === 'IN'
        ? 'CHECKED_IN'
        : explicitDirection === 'OUT'
          ? 'CHECKED_OUT'
          : null;

    const isWithinDebounceWindow =
      deltaSeconds < ATTENDANCE_INGEST_DEFAULTS.DEBOUNCE_WINDOW_SECONDS;
    const debounced =
      isWithinDebounceWindow &&
      (!explicitTargetState ||
        previousState === null ||
        previousState === explicitTargetState);

    let clockSkewFlagged: boolean;
    if (options.isOfflineSync) {
      // On valid <=72h offline batch syncs, serverReceivedAt - currentPunchedAt is offline queue delay,
      // not device clock skew. Only flag future timestamps >5m ahead of server or reported skew >5m.
      const futureSkewSeconds = Math.round(
        (currentPunchedAt.getTime() - serverReceivedAt.getTime()) / 1000,
      );
      const rawReportedSkew = options.reportedClockSkewSeconds ?? 0;
      const reportedSkewSeconds = Math.abs(rawReportedSkew);
      clockSkewFlagged =
        futureSkewSeconds > ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS ||
        !Number.isFinite(reportedSkewSeconds) ||
        reportedSkewSeconds > ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS;
    } else {
      const skewSeconds = Math.abs(
        Math.round(
          (serverReceivedAt.getTime() - currentPunchedAt.getTime()) / 1000,
        ),
      );
      const rawReportedSkew = options.reportedClockSkewSeconds ?? 0;
      const reportedSkewSeconds = Math.abs(rawReportedSkew);
      clockSkewFlagged =
        skewSeconds > ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS ||
        !Number.isFinite(reportedSkewSeconds) ||
        reportedSkewSeconds > ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS;
    }

    const hoursSincePrev = previousPunchedAt
      ? (currentPunchedAt.getTime() - previousPunchedAt.getTime()) / 3600000
      : 0;
    const requiresCheckoutAutoReg =
      previousState === 'CHECKED_IN' &&
      hoursSincePrev >=
        ATTENDANCE_INGEST_DEFAULTS.MISSING_CHECKOUT_AUTO_REG_HOURS;

    const nextState =
      explicitTargetState && !debounced
        ? explicitTargetState
        : this.resolveNextFsmState(previousState, debounced);

    return {
      nextState,
      debounced,
      clockSkewFlagged,
      requiresCheckoutAutoReg,
    };
  }

  private resolveNextFsmState(
    previousState: FsmStateKey | null,
    debounced: boolean,
  ): FsmStateKey {
    if (debounced && previousState) {
      return previousState;
    }
    switch (previousState) {
      case null:
      case 'CHECKED_OUT':
      case 'OVERTIME_OUT':
        return 'CHECKED_IN';
      case 'CHECKED_IN':
        return 'CHECKED_OUT';
      case 'MEAL_BREAK_OUT':
        return 'MEAL_BREAK_IN';
      case 'MEAL_BREAK_IN':
        return 'CHECKED_OUT';
      default:
        throw new BadRequestException(
          `Unsupported previous FSM state: ${String(previousState)}`,
        );
    }
  }

  roundTimestampMinutes(minutesFromMidnight: number, increment: number): number {
    if (!Number.isFinite(minutesFromMidnight)) {
      throw new BadRequestException('minutesFromMidnight must be finite.');
    }
    if (!Number.isFinite(increment) || increment <= 0) {
      throw new BadRequestException('increment must be a positive finite number.');
    }
    if (increment <= 1) {
      return Math.round(minutesFromMidnight);
    }
    return Math.round(minutesFromMidnight / increment) * increment;
  }

  evaluateByMode(input: AttendanceModeEvalInput): AttendanceModeEvalResult {
    return this.modeRegistry.evaluate(input);
  }

  async ingestPunch(input: AppendPunchInput): Promise<AppendPunchResult> {
    if (!input.idempotencyKey?.trim()) {
      throw new BadRequestException('idempotencyKey is required.');
    }
    if (
      !(input.punchedAt instanceof Date) ||
      !Number.isFinite(input.punchedAt.getTime())
    ) {
      throw new BadRequestException('punchedAt must be a valid timestamp.');
    }
    return this.attendanceRepo.appendPunchWithIdempotency(input);
  }
}
