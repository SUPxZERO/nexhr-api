import { BadRequestException, Injectable } from '@nestjs/common';
import {
  ATTENDANCE_MODES,
  N_SCAN_PRESENCE_DEFAULTS,
  type AttendanceModeKey,
} from './constants/statutory-attendance.constants';

export interface PunchTimestampSample {
  punchedAt: Date;
  direction?: 'IN' | 'OUT' | 'AUTO';
}

export interface ShiftWindowDescriptor {
  shiftId: string;
  startMinutes: number;
  endMinutes: number;
  endDayOffset?: number;
  segments?: Array<{ startMinutes: number; endMinutes: number }>;
  requiredDailyMinutes?: number;
}

export interface AttendanceModeEvalInput {
  mode: AttendanceModeKey;
  workDate: Date;
  punches: PunchTimestampSample[];
  shift?: ShiftWindowDescriptor | null;
  shiftPool?: ShiftWindowDescriptor[];
  expectedMinutes?: number;
  minGapMinutes?: number;
}

export interface AttendanceModeEvalResult {
  mode: AttendanceModeKey;
  presenceCreditDays: number;
  workedMinutes: number;
  matchedShiftId: string | null;
  pairedSegments: number;
  isComplete: boolean;
  notes: string[];
}

export interface IAttendanceModeHandler {
  readonly mode: AttendanceModeKey;
  readonly enabledInR1: boolean;
  readonly description: string;
  evaluate(input: AttendanceModeEvalInput): AttendanceModeEvalResult;
}

function diffMinutes(a: Date, b: Date): number {
  const deltaMs = b.getTime() - a.getTime();
  if (!Number.isFinite(deltaMs)) return 0;
  return Math.max(0, Math.round(deltaMs / 60000));
}

function sortPunches(punches: PunchTimestampSample[]): PunchTimestampSample[] {
  return [...punches].sort(
    (left, right) => left.punchedAt.getTime() - right.punchedAt.getTime(),
  );
}

const ALLOWED_ATTENDANCE_MODE_SET: ReadonlySet<string> = new Set(
  ATTENDANCE_MODES,
);

function resolvePositiveMinutes(
  value: number | undefined,
  fallback: number,
): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

/**
 * Registry of all 8 NEXHR flexible attendance evaluation modes (D14-D15).
 * Produces zero-multiplier daily attendance metrics; statutory multipliers
 * remain downstream in payroll & overtime engines.
 */
@Injectable()
export class AttendanceModeRegistry {
  private readonly handlers = new Map<AttendanceModeKey, IAttendanceModeHandler>();
  private readonly locked: boolean;

  constructor() {
    this.registerDefaults();
    this.locked = true;
  }

  private registerDefaults(): void {
    this.register({
      mode: 'FIXED_SHIFT',
      enabledInR1: true,
      description: 'Standard single-window shift (FILO check-in/check-out pairing).',
      evaluate: (input) => {
        const sorted = sortPunches(input.punches);
        if (sorted.length < 2) {
          return {
            mode: 'FIXED_SHIFT',
            presenceCreditDays: sorted.length === 1 ? 0.5 : 0,
            workedMinutes: 0,
            matchedShiftId: input.shift?.shiftId ?? null,
            pairedSegments: 0,
            isComplete: false,
            notes: sorted.length === 1 ? ['MISSING_CHECKOUT'] : ['NO_PUNCHES'],
          };
        }
        const worked = diffMinutes(
          sorted[0].punchedAt,
          sorted[sorted.length - 1].punchedAt,
        );
        return {
          mode: 'FIXED_SHIFT',
          presenceCreditDays: 1,
          workedMinutes: worked,
          matchedShiftId: input.shift?.shiftId ?? null,
          pairedSegments: 1,
          isComplete: true,
          notes: [],
        };
      },
    });

    this.register({
      mode: 'MULTI_SEGMENT_SPLIT',
      enabledInR1: true,
      description: 'Split shifts with multiple chronological IN/OUT segments per day.',
      evaluate: (input) => {
        const sorted = sortPunches(input.punches);
        let worked = 0;
        let pairs = 0;
        for (let i = 0; i + 1 < sorted.length; i += 2) {
          worked += diffMinutes(sorted[i].punchedAt, sorted[i + 1].punchedAt);
          pairs += 1;
        }
        const isOdd = sorted.length % 2 === 1;
        return {
          mode: 'MULTI_SEGMENT_SPLIT',
          presenceCreditDays: pairs > 0 ? 1 : 0,
          workedMinutes: worked,
          matchedShiftId: input.shift?.shiftId ?? null,
          pairedSegments: pairs,
          isComplete: pairs > 0 && !isOdd,
          notes: isOdd ? ['UNPAIRED_SEGMENT_PUNCH'] : [],
        };
      },
    });

    this.register({
      mode: 'CROSS_DAY_CONTINUOUS',
      enabledInR1: false,
      description: 'Overnight or >24h continuous duty anchored to start workDate.',
      evaluate: (input) => {
        const sorted = sortPunches(input.punches);
        if (sorted.length < 2) {
          return {
            mode: 'CROSS_DAY_CONTINUOUS',
            presenceCreditDays: 0,
            workedMinutes: 0,
            matchedShiftId: input.shift?.shiftId ?? null,
            pairedSegments: 0,
            isComplete: false,
            notes: ['OPEN_CONTINUOUS_DUTY'],
          };
        }
        const worked = diffMinutes(
          sorted[0].punchedAt,
          sorted[sorted.length - 1].punchedAt,
        );
        return {
          mode: 'CROSS_DAY_CONTINUOUS',
          presenceCreditDays: 1,
          workedMinutes: worked,
          matchedShiftId: input.shift?.shiftId ?? null,
          pairedSegments: 1,
          isComplete: true,
          notes: worked > 24 * 60 ? ['EXCEEDS_24H_CONTINUOUS'] : [],
        };
      },
    });

    this.register({
      mode: 'OPEN_FLEX_HOURS',
      enabledInR1: true,
      description: 'Flexible start/end schedule evaluated against required daily minutes.',
      evaluate: (input) => {
        const sorted = sortPunches(input.punches);
        const expected = resolvePositiveMinutes(
          input.expectedMinutes ?? input.shift?.requiredDailyMinutes,
          480,
        );
        let worked = 0;
        let pairs = 0;
        for (let i = 0; i + 1 < sorted.length; i += 2) {
          worked += diffMinutes(sorted[i].punchedAt, sorted[i + 1].punchedAt);
          pairs += 1;
        }
        const credit =
          worked >= expected ? 1 : worked >= expected / 2 ? 0.5 : 0;
        return {
          mode: 'OPEN_FLEX_HOURS',
          presenceCreditDays: credit,
          workedMinutes: worked,
          matchedShiftId: input.shift?.shiftId ?? null,
          pairedSegments: pairs,
          isComplete: sorted.length >= 2 && sorted.length % 2 === 0,
          notes: worked < expected ? ['BELOW_FLEX_TARGET'] : [],
        };
      },
    });

    this.register({
      mode: 'SINGLE_SCAN_PRESENCE',
      enabledInR1: true,
      description: 'Single verified punch awards full-day presence credit.',
      evaluate: (input) => {
        const hasPunch = input.punches.length > 0;
        return {
          mode: 'SINGLE_SCAN_PRESENCE',
          presenceCreditDays: hasPunch ? 1 : 0,
          workedMinutes: hasPunch
            ? resolvePositiveMinutes(input.expectedMinutes, 480)
            : 0,
          matchedShiftId: input.shift?.shiftId ?? null,
          pairedSegments: hasPunch ? 1 : 0,
          isComplete: hasPunch,
          notes: hasPunch ? [] : ['NO_PRESENCE_SCAN'],
        };
      },
    });

    this.register({
      mode: 'N_SCAN_PRESENCE',
      enabledInR1: false,
      description:
        'Multi-scan presence (min_gap=30m; >=4h span = 1.0d, 30m-4h = 0.5d).',
      evaluate: (input) => {
        const sorted = sortPunches(input.punches);
        const minGap = resolvePositiveMinutes(
          input.minGapMinutes,
          N_SCAN_PRESENCE_DEFAULTS.MIN_GAP_MINUTES,
        );
        if (sorted.length === 0) {
          return {
            mode: 'N_SCAN_PRESENCE',
            presenceCreditDays: 0,
            workedMinutes: 0,
            matchedShiftId: null,
            pairedSegments: 0,
            isComplete: false,
            notes: ['NO_PUNCHES'],
          };
        }
        const distinct: PunchTimestampSample[] = [sorted[0]];
        for (let i = 1; i < sorted.length; i += 1) {
          const prev = distinct[distinct.length - 1];
          if (diffMinutes(prev.punchedAt, sorted[i].punchedAt) >= minGap) {
            distinct.push(sorted[i]);
          }
        }
        if (distinct.length < 2) {
          return {
            mode: 'N_SCAN_PRESENCE',
            presenceCreditDays: 0,
            workedMinutes: 0,
            matchedShiftId: null,
            pairedSegments: 0,
            isComplete: false,
            notes: ['INSUFFICIENT_DISTINCT_SCANS'],
          };
        }
        const span = diffMinutes(
          distinct[0].punchedAt,
          distinct[distinct.length - 1].punchedAt,
        );
        const credit =
          span >= N_SCAN_PRESENCE_DEFAULTS.FULL_DAY_THRESHOLD_MINUTES
            ? 1
            : span >= N_SCAN_PRESENCE_DEFAULTS.HALF_DAY_THRESHOLD_MINUTES
              ? 0.5
              : 0;
        return {
          mode: 'N_SCAN_PRESENCE',
          presenceCreditDays: credit,
          workedMinutes: span,
          matchedShiftId: null,
          pairedSegments: distinct.length - 1,
          isComplete: credit > 0,
          notes: [],
        };
      },
    });

    this.register({
      mode: 'AUTO_MATCH_SHIFT_POOL',
      enabledInR1: false,
      description: 'Matches first punch to closest shift template in pool.',
      evaluate: (input) => {
        const sorted = sortPunches(input.punches);
        const pool = input.shiftPool ?? [];
        if (sorted.length === 0 || pool.length === 0) {
          return {
            mode: 'AUTO_MATCH_SHIFT_POOL',
            presenceCreditDays: 0,
            workedMinutes: 0,
            matchedShiftId: null,
            pairedSegments: 0,
            isComplete: false,
            notes: [sorted.length === 0 ? 'NO_PUNCHES' : 'EMPTY_SHIFT_POOL'],
          };
        }
        const firstPunch = sorted[0].punchedAt;
        const punchMinutes =
          firstPunch.getUTCHours() * 60 + firstPunch.getUTCMinutes();
        const circularDelta = (a: number, b: number) => {
          const raw = Math.abs(a - b);
          return Math.min(raw, 1440 - raw);
        };
        let best = pool[0];
        let bestDelta = circularDelta(punchMinutes, best.startMinutes);
        for (let i = 1; i < pool.length; i += 1) {
          const delta = circularDelta(punchMinutes, pool[i].startMinutes);
          if (delta < bestDelta) {
            best = pool[i];
            bestDelta = delta;
          }
        }
        const worked =
          sorted.length >= 2
            ? diffMinutes(
                sorted[0].punchedAt,
                sorted[sorted.length - 1].punchedAt,
              )
            : 0;
        return {
          mode: 'AUTO_MATCH_SHIFT_POOL',
          presenceCreditDays: sorted.length >= 2 ? 1 : 0.5,
          workedMinutes: worked,
          matchedShiftId: best.shiftId,
          pairedSegments: sorted.length >= 2 ? 1 : 0,
          isComplete: sorted.length >= 2,
          notes: [`MATCHED_DELTA_MIN:${bestDelta}`],
        };
      },
    });

    this.register({
      mode: 'EXEMPT_AUTO_PRESENT',
      enabledInR1: true,
      description: 'Exempt executives/field staff automatically marked present.',
      evaluate: (input) => ({
        mode: 'EXEMPT_AUTO_PRESENT',
        presenceCreditDays: 1,
        workedMinutes: resolvePositiveMinutes(input.expectedMinutes, 480),
        matchedShiftId: input.shift?.shiftId ?? null,
        pairedSegments: 0,
        isComplete: true,
        notes: ['AUTO_PRESENT_EXEMPT'],
      }),
    });
  }

  private register(handler: IAttendanceModeHandler): void {
    if (this.locked) {
      throw new Error(
        'AttendanceModeRegistry is immutable after initialization.',
      );
    }
    if (!ALLOWED_ATTENDANCE_MODE_SET.has(handler.mode)) {
      throw new Error(`Unsupported attendance mode: ${String(handler.mode)}`);
    }
    this.handlers.set(handler.mode, Object.freeze({ ...handler }));
  }

  getHandler(mode: AttendanceModeKey): IAttendanceModeHandler {
    if (!ALLOWED_ATTENDANCE_MODE_SET.has(mode)) {
      throw new Error(`Unsupported attendance mode: ${String(mode)}`);
    }
    const handler = this.handlers.get(mode);
    if (!handler) {
      throw new Error(`Unsupported attendance mode: ${mode}`);
    }
    return handler;
  }

  listModes(): ReadonlyArray<{
    readonly mode: AttendanceModeKey;
    readonly enabledInR1: boolean;
    readonly description: string;
  }> {
    return Object.freeze(
      ATTENDANCE_MODES.map((mode) => {
        const h = this.getHandler(mode);
        return Object.freeze({
          mode: h.mode,
          enabledInR1: h.enabledInR1,
          description: h.description,
        });
      }),
    );
  }

  evaluate(input: AttendanceModeEvalInput): AttendanceModeEvalResult {
    if (
      !(input.workDate instanceof Date) ||
      !Number.isFinite(input.workDate.getTime())
    ) {
      throw new BadRequestException('workDate must be a valid Date.');
    }
    for (const sample of input.punches) {
      if (
        !(sample.punchedAt instanceof Date) ||
        !Number.isFinite(sample.punchedAt.getTime())
      ) {
        throw new BadRequestException(
          'Every punch sample must have a valid punchedAt Date.',
        );
      }
    }
    return this.getHandler(input.mode).evaluate(input);
  }
}
