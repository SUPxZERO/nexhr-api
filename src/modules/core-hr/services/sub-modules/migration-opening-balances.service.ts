import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  CORE_HR_REPOSITORY,
  type EmployeeRecord,
  type ICoreHrRepository,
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

export interface ImportOpeningBalancesResult {
  total: number;
  succeeded: number;
  failed: number;
  results: Array<{
    employeeId: string;
    ok: boolean;
    error?: string;
  }>;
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
    if (
      input.openingWorkedDaysInSemester < 0 ||
      input.openingWorkedDaysInSemester > MAX_SEMESTER_WORKING_DAYS
    ) {
      throw new BadRequestException(
        `openingWorkedDaysInSemester must be between 0 and ${MAX_SEMESTER_WORKING_DAYS}`,
      );
    }

    if (
      input.priorCumulativeFdcMonths !== undefined &&
      input.priorCumulativeFdcMonths < 0
    ) {
      throw new BadRequestException(
        'priorCumulativeFdcMonths cannot be negative',
      );
    }

    if (
      input.priorFdcGrossWagesTotal !== undefined &&
      input.priorFdcGrossWagesTotal < 0
    ) {
      throw new BadRequestException(
        'priorFdcGrossWagesTotal cannot be negative',
      );
    }

    return this.repository.saveOpeningBalances(input);
  }

  async importOpeningBalances(
    tenantId: string,
    items: ImportOpeningBalanceItem[],
  ): Promise<ImportOpeningBalancesResult> {
    const results: ImportOpeningBalancesResult['results'] = [];
    let succeeded = 0;

    for (const item of items) {
      try {
        await this.saveOpeningBalances({
          tenantId,
          employeeId: item.employeeId,
          opening6mWageHistory: item.opening6mWageHistory,
          openingWorkedDaysInSemester: item.openingWorkedDaysInSemester,
          openingLeaveBalances: item.openingLeaveBalances,
          priorCumulativeFdcMonths: item.priorCumulativeFdcMonths,
          priorFdcStartDate: item.priorFdcStartDate ?? null,
          priorFdcGrossWagesTotal: item.priorFdcGrossWagesTotal,
        });
        succeeded += 1;
        results.push({ employeeId: item.employeeId, ok: true });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Failed to import opening balance';
        results.push({
          employeeId: item.employeeId,
          ok: false,
          error: message,
        });
      }
    }

    return {
      total: items.length,
      succeeded,
      failed: items.length - succeeded,
      results,
    };
  }
}
