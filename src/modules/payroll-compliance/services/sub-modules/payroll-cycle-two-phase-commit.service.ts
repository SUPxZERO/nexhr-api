import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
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

const ALLOWED_TRANSITIONS: Record<PayrollLifecycleStatus, PayrollLifecycleStatus[]> = {
  DRAFT: ['CALCULATED', 'VOIDED'],
  CALCULATED: ['RECONCILED', 'APPROVED', 'LOCKED', 'DRAFT', 'VOIDED'],
  RECONCILED: ['APPROVED', 'LOCKED', 'CALCULATED', 'VOIDED'],
  APPROVED: ['LOCKED', 'VOIDED'],
  LOCKED: ['PAID'],
  PAID: [],
  VOIDED: [],
};

export interface CycleVarianceReport {
  hasPreviousCycle: boolean;
  previousPeriodMonth: string | null;
  previousTotalKhr: string;
  currentTotalKhr: string;
  varianceAmountKhr: string;
  varianceRatio: string;
  flaggedAnomaly: boolean;
}

/**
 * Payroll Cycle Two-Phase Commit, Four-Eyes Segregation of Duties (SoD),
 * and microdiff-style variance ranking (>15% anomaly flagging).
 */
@Injectable()
export class PayrollCycleTwoPhaseCommitService {
  assertValidTransition(from: PayrollLifecycleStatus, to: PayrollLifecycleStatus): void {
    const allowed = ALLOWED_TRANSITIONS[from] ?? [];
    if (!allowed.includes(to)) {
      throw new ConflictException(
        `Invalid payroll cycle transition from ${from} to ${to}`,
      );
    }
  }

  assertFourEyesSod(preparerId: string, approverId: string): void {
    if (!preparerId || !approverId) {
      throw new BadRequestException('Both preparerId and approverId are required for approval');
    }
    if (preparerId === approverId) {
      throw new ForbiddenException(
        'Four-Eyes Segregation of Duties violation: preparer cannot approve their own payroll cycle',
      );
    }
  }

  assertZeroBlockingErrors(blockingErrors: string[]): void {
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

    const prev = new Decimal(previousCycle.totalDisbursement || '0');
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
