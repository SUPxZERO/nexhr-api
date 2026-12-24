import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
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
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function isValidCalendarIsoDate(value: string): boolean {
  if (!ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export interface ImportOpeningBalanceItem {
  employeeId?: string;
  employeeCode?: string;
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
    | 'opening6mWageHistory'
    | 'openingWorkedDaysInSemester'
    | 'openingLeaveBalances'
    | 'priorCumulativeFdcMonths'
    | 'priorFdcStartDate'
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

  if (
    item.priorFdcStartDate instanceof Date &&
    Number.isNaN(item.priorFdcStartDate.getTime())
  ) {
    throw new BadRequestException(
      'priorFdcStartDate must be a valid ISO calendar date (YYYY-MM-DD)',
    );
  }

  for (const wage of item.opening6mWageHistory) {
    if (
      !ISO_MONTH_RE.test(wage.period) &&
      !isValidCalendarIsoDate(wage.period)
    ) {
      throw new BadRequestException(
        `Invalid non-ISO wage period "${wage.period}"; expected YYYY-MM or YYYY-MM-DD.`,
      );
    }
  }

  for (const leave of item.openingLeaveBalances) {
    if (!leave.leaveTypeCode || leave.leaveTypeCode.trim().length === 0) {
      throw new BadRequestException('leaveTypeCode is required.');
    }
    if (!isValidCalendarIsoDate(leave.asOfDate)) {
      throw new BadRequestException(
        `Invalid non-ISO asOfDate "${leave.asOfDate}"; expected YYYY-MM-DD.`,
      );
    }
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
   * Supports lookup by `employeeId` (UUID) or `employeeCode` (e.g. `JL-001`),
   * validates ISO dates & unknown `leaveTypeCode`, upserts `leave_balances`,
   * and records a WORM audit entry.
   */
  async importOpeningBalances(
    tenantId: string,
    items: ImportOpeningBalanceItem[],
    actorUserId: string,
  ): Promise<ImportOpeningBalancesResult> {
    if (items.length === 0) {
      throw new BadRequestException(
        'Opening balances batch import requires at least 1 item.',
      );
    }

    for (const item of items) {
      if (!item.employeeId && (!item.employeeCode || !item.employeeCode.trim())) {
        throw new BadRequestException(
          'Each opening balance item must specify either employeeId or employeeCode.',
        );
      }
      validateOpeningBalanceItem(item);
    }

    const normalized: SaveOpeningBalancesInput[] = [];
    for (const item of items) {
      let resolvedEmployeeId = item.employeeId;
      const trimmedCode = item.employeeCode?.trim();

      if (trimmedCode) {
        const found = await this.repository.findEmployeeByCode(
          tenantId,
          trimmedCode,
        );
        if (!found) {
          throw new NotFoundException(
            `Employee with code "${trimmedCode}" not found in active tenant.`,
          );
        }
        if (resolvedEmployeeId && resolvedEmployeeId !== found.employeeId) {
          throw new BadRequestException(
            `employeeId "${resolvedEmployeeId}" does not match employeeCode "${trimmedCode}" (${found.employeeId}).`,
          );
        }
        resolvedEmployeeId = found.employeeId;
      }

      normalized.push({
        tenantId,
        employeeId: resolvedEmployeeId!,
        employeeCode: trimmedCode,
        opening6mWageHistory: item.opening6mWageHistory,
        openingWorkedDaysInSemester: item.openingWorkedDaysInSemester,
        openingLeaveBalances: item.openingLeaveBalances,
        priorCumulativeFdcMonths: item.priorCumulativeFdcMonths,
        priorFdcStartDate: item.priorFdcStartDate ?? null,
        priorFdcGrossWagesTotal: item.priorFdcGrossWagesTotal,
      });
    }

    return this.repository.importOpeningBalancesAtomic(
      tenantId,
      normalized,
      actorUserId,
    );
  }
}
