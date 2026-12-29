import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { PAYROLL_VARIANCE_FLAG_RATIO } from '../constants/cambodian-statutory.constants';
import type { PreviousCycleTotals } from '../../data-access/interfaces/payroll.repository.interface';

export type PayrollLifecycleStatus =
  | 'DRAFT'
  | 'CALCULATED'
  | 'RECONCILED'
  | 'APPROVED'
  | 'LOCKED'
  | 'PAID'
  | 'VOIDED';

export type FourEyesSodAction = 'APPROVE' | 'MARK_PAID';

/**
 * Strict prototype-safe payroll lifecycle FSM transition matrix:
 * - DRAFT -> CALCULATED | VOIDED
 * - CALCULATED -> RECONCILED | APPROVED | LOCKED | DRAFT | VOIDED
 * - RECONCILED -> APPROVED | LOCKED | CALCULATED | VOIDED
 * - APPROVED -> LOCKED | VOIDED (immutable against recalculation / draft revert)
 * - LOCKED -> PAID (immutable against recalculation / re-approval / voiding)
 * - PAID -> [] (terminal immutable state)
 * - VOIDED -> [] (terminal immutable state)
 */
const ALLOWED_TRANSITIONS: ReadonlyMap<
  PayrollLifecycleStatus,
  ReadonlySet<PayrollLifecycleStatus>
> = new Map<PayrollLifecycleStatus, ReadonlySet<PayrollLifecycleStatus>>([
  ['DRAFT', new Set<PayrollLifecycleStatus>(['CALCULATED', 'VOIDED'])],
  [
    'CALCULATED',
    new Set<PayrollLifecycleStatus>(['RECONCILED', 'APPROVED', 'LOCKED', 'DRAFT', 'VOIDED']),
  ],
  [
    'RECONCILED',
    new Set<PayrollLifecycleStatus>(['APPROVED', 'LOCKED', 'CALCULATED', 'VOIDED']),
  ],
  ['APPROVED', new Set<PayrollLifecycleStatus>(['LOCKED', 'VOIDED'])],
  ['LOCKED', new Set<PayrollLifecycleStatus>(['PAID'])],
  ['PAID', new Set<PayrollLifecycleStatus>()],
  ['VOIDED', new Set<PayrollLifecycleStatus>()],
]);

const MUTABLE_FOR_CALCULATION_STATUSES: ReadonlySet<PayrollLifecycleStatus> = new Set<PayrollLifecycleStatus>([
  'DRAFT',
  'CALCULATED',
]);

const IMMUTABLE_LIFECYCLE_STATUSES: ReadonlySet<PayrollLifecycleStatus> = new Set<PayrollLifecycleStatus>([
  'APPROVED',
  'LOCKED',
  'PAID',
  'VOIDED',
]);

export interface CycleVarianceReport {
  hasPreviousCycle: boolean;
  previousPeriodMonth: string | null;
  previousTotalKhr: string;
  currentTotalKhr: string;
  varianceAmountKhr: string;
  varianceRatio: string;
  flaggedAnomaly: boolean;
}

function normalizeActorIdentifier(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

function assertFiniteNonNegativeDecimal(value: Decimal, label: string): Decimal {
  if (!(value instanceof Decimal) || !value.isFinite() || value.lt(0)) {
    throw new UnprocessableEntityException(
      `${label} must be a finite non-negative Decimal`,
    );
  }
  return value;
}

/**
 * Payroll Cycle Two-Phase Commit, Four-Eyes Segregation of Duties (SoD),
 * and microdiff-style variance ranking (>15% anomaly flagging).
 */
@Injectable()
export class PayrollCycleTwoPhaseCommitService {
  isImmutableStatus(status: PayrollLifecycleStatus): boolean {
    return IMMUTABLE_LIFECYCLE_STATUSES.has(status);
  }

  assertValidTransition(from: PayrollLifecycleStatus, to: PayrollLifecycleStatus): void {
    const allowed = ALLOWED_TRANSITIONS.get(from);
    if (!allowed || !allowed.has(to)) {
      const detail = `Invalid payroll cycle transition from ${String(from)} to ${String(to)}`;
      throw new ConflictException({
        type: 'https://docs.nexhr.io/problems/payroll-invalid-transition',
        title: 'Invalid Payroll Lifecycle Transition',
        message: detail,
        detail,
        code: 'PAYROLL_INVALID_LIFECYCLE_TRANSITION',
        from: String(from),
        to: String(to),
      });
    }
  }

  /**
   * Guards cycle recalculation and draft mutations: only `DRAFT` and `CALCULATED`
   * cycles may be mutated or recalculated. Rejects `RECONCILED`, `APPROVED`,
   * `LOCKED`, `PAID`, `VOIDED`, and unknown statuses with `409 Conflict`.
   */
  assertMutableForCalculation(status: PayrollLifecycleStatus): void {
    if (!MUTABLE_FOR_CALCULATION_STATUSES.has(status)) {
      const detail = `Payroll cycle in status ${String(status)} is immutable and cannot be mutated or recalculated (only DRAFT or CALCULATED allowed).`;
      throw new ConflictException({
        type: 'https://docs.nexhr.io/problems/payroll-cycle-immutable',
        title: 'Payroll Cycle Immutable',
        message: detail,
        detail,
        code: 'PAYROLL_CYCLE_IMMUTABLE',
        status: String(status),
      });
    }
  }

  /**
   * Enforces case-insensitive, whitespace-normalized UUID Four-Eyes Segregation of Duties (SoD)
   * on BOTH `APPROVE` (approver !== preparer) AND `MARK_PAID` (payer !== preparer, fixing `PAY-01`).
   */
  assertFourEyesSod(
    preparerId: string,
    actorId: string,
    action: FourEyesSodAction = 'APPROVE',
  ): void {
    const normPreparer = normalizeActorIdentifier(preparerId);
    const normActor = normalizeActorIdentifier(actorId);
    const actorLabel = action === 'MARK_PAID' ? 'payerId' : 'approverId';

    if (!normPreparer || !normActor) {
      const detail = `Both preparerId and ${actorLabel} are required for Four-Eyes Segregation of Duties verification.`;
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/four-eyes-sod-missing-actor',
        title: 'Missing Segregation of Duties Actor',
        message: detail,
        detail,
        code: 'PAYROLL_SOD_ACTOR_REQUIRED',
        action,
      });
    }

    if (normPreparer === normActor) {
      const detail =
        action === 'MARK_PAID'
          ? 'Four-Eyes Segregation of Duties violation: preparer cannot mark their own payroll cycle as PAID.'
          : 'Four-Eyes Segregation of Duties violation: preparer cannot approve their own payroll cycle.';
      throw new ForbiddenException({
        type: 'https://docs.nexhr.io/problems/four-eyes-sod-violation',
        title: 'Four-Eyes Segregation of Duties Violation',
        message: detail,
        detail,
        code: 'PAYROLL_FOUR_EYES_SOD_VIOLATION',
        action,
        preparerId: preparerId.trim(),
        actorId: actorId.trim(),
      });
    }
  }

  /**
   * Convenience wrapper enforcing case-insensitive UUID Four-Eyes SoD on `markPaid` (`PAY-01`).
   */
  assertMarkPaidFourEyesSod(preparerId: string, payerId: string): void {
    this.assertFourEyesSod(preparerId, payerId, 'MARK_PAID');
  }

  assertZeroBlockingErrors(blockingErrors: string[]): void {
    if (!Array.isArray(blockingErrors)) {
      throw new BadRequestException({
        message: 'blockingErrors must be an array',
        code: 'PAYROLL_BLOCKING_ERRORS_INVALID',
      });
    }
    if (blockingErrors.length > 0) {
      throw new BadRequestException({
        message: 'Payroll cycle has blocking validation errors and cannot be committed',
        errors: blockingErrors,
      });
    }
  }

  evaluateVariance(
    currentTotalKhr: Decimal,
    previousCycle: PreviousCycleTotals | null,
    varianceThreshold: Decimal = PAYROLL_VARIANCE_FLAG_RATIO,
  ): CycleVarianceReport {
    assertFiniteNonNegativeDecimal(currentTotalKhr, 'currentTotalKhr');
    assertFiniteNonNegativeDecimal(varianceThreshold, 'varianceThreshold');

    if (!previousCycle) {
      return {
        hasPreviousCycle: false,
        previousPeriodMonth: null,
        previousTotalKhr: '0',
        currentTotalKhr: currentTotalKhr.toFixed(0),
        varianceAmountKhr: '0',
        varianceRatio: '0',
        flaggedAnomaly: false,
      };
    }

    let prev: Decimal;
    try {
      prev = new Decimal(previousCycle.totalDisbursement || '0');
    } catch {
      throw new UnprocessableEntityException(
        'previousCycle.totalDisbursement must be a valid finite decimal string',
      );
    }
    assertFiniteNonNegativeDecimal(prev, 'previousCycle.totalDisbursement');

    const diff = currentTotalKhr.minus(prev);
    const ratio = prev.isZero() ? new Decimal('0') : diff.abs().div(prev);

    return {
      hasPreviousCycle: true,
      previousPeriodMonth: previousCycle.periodMonth,
      previousTotalKhr: prev.toFixed(0),
      currentTotalKhr: currentTotalKhr.toFixed(0),
      varianceAmountKhr: diff.toFixed(0),
      varianceRatio: ratio.toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN).toFixed(4),
      flaggedAnomaly: ratio.gt(varianceThreshold),
    };
  }
}
