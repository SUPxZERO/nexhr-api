import { Inject, Injectable } from '@nestjs/common';
import {
  ATTENDANCE_REPOSITORY,
  type AppendPunchInput,
  type AppendPunchResult,
  type FsmStateKey,
  type IAttendanceRepository,
} from '../../data-access/interfaces/attendance.repository.interface';
import { ATTENDANCE_INGEST_DEFAULTS } from '../constants/statutory-attendance.constants';
import {
  AttendanceModeRegistry,
  type AttendanceModeEvalInput,
  type AttendanceModeEvalResult,
} from '../attendance-mode.registry';

export interface PunchTransitionResult {
  nextState: FsmStateKey;
  debounced: boolean;
  clockSkewFlagged: boolean;
  requiresCheckoutAutoReg: boolean;
}

/**
 * Multi-Punch FSM Ingest sub-module (Rule Engine Module #2: Facts/Rule/Filter).
 * Handles 120s duplicate debounce, UUIDv7 idempotency, grace/rounding rules,
 * clock-skew checks, and 14-hour missing check-out auto-regularization flags.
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
  ): PunchTransitionResult {
    const deltaSeconds = previousPunchedAt
      ? Math.abs(
          Math.round(
            (currentPunchedAt.getTime() - previousPunchedAt.getTime()) / 1000,
          ),
        )
      : Number.POSITIVE_INFINITY;

    const debounced =
      deltaSeconds < ATTENDANCE_INGEST_DEFAULTS.DEBOUNCE_WINDOW_SECONDS;

    const skewSeconds = Math.abs(
      Math.round(
        (serverReceivedAt.getTime() - currentPunchedAt.getTime()) / 1000,
      ),
    );
    const clockSkewFlagged =
      skewSeconds > ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS;

    const hoursSincePrev = previousPunchedAt
      ? (currentPunchedAt.getTime() - previousPunchedAt.getTime()) / 3600000
      : 0;
    const requiresCheckoutAutoReg =
      previousState === 'CHECKED_IN' &&
      hoursSincePrev >=
        ATTENDANCE_INGEST_DEFAULTS.MISSING_CHECKOUT_AUTO_REG_HOURS;

    const nextState = this.resolveNextFsmState(previousState, debounced);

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
    }
  }

  roundTimestampMinutes(minutesFromMidnight: number, increment: number): number {
    if (increment <= 1) {
      return minutesFromMidnight;
    }
    return Math.round(minutesFromMidnight / increment) * increment;
  }

  evaluateByMode(input: AttendanceModeEvalInput): AttendanceModeEvalResult {
    return this.modeRegistry.evaluate(input);
  }

  async ingestPunch(input: AppendPunchInput): Promise<AppendPunchResult> {
    return this.attendanceRepo.appendPunchWithIdempotency(input);
  }
}
