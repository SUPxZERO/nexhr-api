import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  CORE_HR_REPOSITORY,
  type EmployeeRecord,
  type ICoreHrRepository,
  type ImportOpeningBalancesAtomicResult,
  type OpeningLeaveBalanceEntry,
  type OpeningWageHistoryEntry,
  type SaveOpeningBalancesInput,
} from '../../data-access/interfaces/core-hr.repository.interface';

const MAX_SEMESTER_WORKING_DAYS = 156;

export interface ImportOpeningBalanceItem {
  employeeId: string;
  opening6mWageHistory: OpeningWageHistoryEntry[];
  openingWorkedDaysInSemester: number;
  openingLeaveBalances: OpeningLeaveBalanceEntry[];
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
}

export type ImportOpeningBalancesResult = ImportOpeningBalancesAtomicResult;

function validateOpeningBalanceItem(
  item: Pick<
    SaveOpeningBalancesInput,
    | 'openingWorkedDaysInSemester'
    | 'priorCumulativeFdcMonths'
    | 'priorFdcGrossWagesTotal'
  >,
): void {
  if (
    item.openingWorkedDaysInSemester < 0 ||
    item.openingWorkedDaysInSemester > MAX_SEMESTER_WORKING_DAYS
  ) {
    throw new BadRequestException(
      `openingWorkedDaysInSemester must be between 0 and ${MAX_SEMESTER_WORKING_DAYS}`,
    );
  }

  if (
    item.priorCumulativeFdcMonths !== undefined &&
    item.priorCumulativeFdcMonths < 0
  ) {
    throw new BadRequestException(
      'priorCumulativeFdcMonths cannot be negative',
    );
  }

  if (
    item.priorFdcGrossWagesTotal !== undefined &&
    item.priorFdcGrossWagesTotal < 0
  ) {
    throw new BadRequestException(
      'priorFdcGrossWagesTotal cannot be negative',
    );
  }
}

@Injectable()
export class MigrationOpeningBalancesService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
  ) {}

  async saveOpeningBalances(
    input: SaveOpeningBalancesInput,
  ): Promise<EmployeeRecord> {
    validateOpeningBalanceItem(input);
    return this.repository.saveOpeningBalances(input);
  }

  /**
   * Single-transaction all-or-nothing batch import of opening balances (H8).
   * Validates every item up front, upserts `leave_balances`, and records a WORM audit entry.
   */
  async importOpeningBalances(
    tenantId: string,
    items: ImportOpeningBalanceItem[],
    actorUserId: string,
  ): Promise<ImportOpeningBalancesResult> {
    for (const item of items) {
      validateOpeningBalanceItem(item);
    }

    const normalized: SaveOpeningBalancesInput[] = items.map((item) => ({
      tenantId,
      employeeId: item.employeeId,
      opening6mWageHistory: item.opening6mWageHistory,
      openingWorkedDaysInSemester: item.openingWorkedDaysInSemester,
      openingLeaveBalances: item.openingLeaveBalances,
      priorCumulativeFdcMonths: item.priorCumulativeFdcMonths,
      priorFdcStartDate: item.priorFdcStartDate ?? null,
      priorFdcGrossWagesTotal: item.priorFdcGrossWagesTotal,
    }));

    return this.repository.importOpeningBalancesAtomic(
      tenantId,
      normalized,
      actorUserId,
    );
  }
}
