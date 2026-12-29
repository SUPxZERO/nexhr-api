import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  DEFAULT_MAX_XLSX_UPLOAD_BYTES,
  parseSpreadsheetUpload,
} from '../../../../common/utils/excel-workbook.util';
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
const MAX_OPENING_IMPORT_BATCH_SIZE = 500;
const MAX_WAGE_HISTORY_ENTRIES = 60;
const MAX_LEAVE_BALANCE_ENTRIES = 50;
const MAX_PRIOR_FDC_MONTHS = new Decimal(600);
const MAX_MONETARY_AMOUNT = new Decimal('100000000');
const MAX_LEAVE_BALANCE_DAYS = new Decimal('3650');
const ZERO = new Decimal(0);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const CURRENCY_CODE_RE = /^[A-Za-z]{3,8}$/;
const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;
const STRICT_NON_NEGATIVE_DECIMAL_RE = /^\d{1,12}(?:\.\d{1,4})?$/;

const REQUIRED_OPENING_SPREADSHEET_HEADERS = [
  'employeeCode',
  'openingWorkedDaysInSemester',
] as const;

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

/**
 * Neutralizes spreadsheet formula injection prefixes (=, +, -, @, \t, \r)
 * for safe CSV export of user-supplied strings.
 */
export function neutralizeCsvFormula(value: string): string {
  return CSV_FORMULA_PREFIX_RE.test(value) ? `'${value}` : value;
}

function assertNoFormulaPrefix(value: string, fieldName: string): void {
  if (CSV_FORMULA_PREFIX_RE.test(value)) {
    throw new BadRequestException(
      `${fieldName} cannot start with a formula-injection character (=, +, -, @, tab, CR).`,
    );
  }
}

function normalizeDecimalField(
  value: number,
  fieldName: string,
  opts: { min: Decimal; max: Decimal; decimalPlaces: number },
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new BadRequestException(
      `${fieldName} must be a finite number (NaN and Infinity are not allowed).`,
    );
  }
  let dec: Decimal;
  try {
    dec = new Decimal(value);
  } catch {
    throw new BadRequestException(`${fieldName} is not a valid decimal value.`);
  }
  if (!dec.isFinite()) {
    throw new BadRequestException(
      `${fieldName} must be a finite decimal number.`,
    );
  }
  if (dec.lt(opts.min)) {
    throw new BadRequestException(
      `${fieldName} cannot be less than ${opts.min.toString()}.`,
    );
  }
  if (dec.gt(opts.max)) {
    throw new BadRequestException(
      `${fieldName} must be between ${opts.min.toString()} and ${opts.max.toString()}.`,
    );
  }
  return dec
    .toDecimalPlaces(opts.decimalPlaces, Decimal.ROUND_HALF_UP)
    .toNumber();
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

export interface ImportOpeningBalancesSpreadsheetCommand {
  fileBase64?: string;
  fileName?: string;
  csvText?: string;
  dryRun?: boolean;
}

export interface ImportOpeningBalancesResultItem {
  employeeId: string;
  employeeCode?: string;
  rowNumber?: number;
  ok: boolean;
  error?: string;
}

export interface ImportOpeningBalancesResult
  extends Omit<ImportOpeningBalancesAtomicResult, 'auditId' | 'results'> {
  dryRun?: boolean;
  auditId: string | null;
  results: ImportOpeningBalancesResultItem[];
}

function parseSpreadsheetNonNegativeDecimal(
  raw: string,
  fieldName: string,
  max: Decimal,
): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!STRICT_NON_NEGATIVE_DECIMAL_RE.test(trimmed)) {
    return {
      error: `Invalid ${fieldName} "${raw}"; expected non-negative decimal (up to 4 decimals).`,
    };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { error: `${fieldName} must be a finite decimal number.` };
  }
  const dec = new Decimal(trimmed);
  if (dec.lt(ZERO) || dec.gt(max)) {
    return {
      error: `${fieldName} must be between 0 and ${max.toString()}.`,
    };
  }
  return {
    value: dec.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
  };
}

type OpeningBalanceFields = Pick<
  SaveOpeningBalancesInput,
  | 'opening6mWageHistory'
  | 'openingWorkedDaysInSemester'
  | 'openingLeaveBalances'
  | 'priorCumulativeFdcMonths'
  | 'priorFdcStartDate'
  | 'priorFdcGrossWagesTotal'
>;

function validateAndNormalizeOpeningBalanceItem(
  item: OpeningBalanceFields,
): OpeningBalanceFields {
  const openingWorkedDaysInSemester = normalizeDecimalField(
    item.openingWorkedDaysInSemester,
    'openingWorkedDaysInSemester',
    {
      min: ZERO,
      max: new Decimal(MAX_SEMESTER_WORKING_DAYS),
      decimalPlaces: 2,
    },
  );

  const priorCumulativeFdcMonths =
    item.priorCumulativeFdcMonths !== undefined
      ? normalizeDecimalField(
          item.priorCumulativeFdcMonths,
          'priorCumulativeFdcMonths',
          { min: ZERO, max: MAX_PRIOR_FDC_MONTHS, decimalPlaces: 2 },
        )
      : undefined;

  const priorFdcGrossWagesTotal =
    item.priorFdcGrossWagesTotal !== undefined
      ? normalizeDecimalField(
          item.priorFdcGrossWagesTotal,
          'priorFdcGrossWagesTotal',
          { min: ZERO, max: MAX_MONETARY_AMOUNT, decimalPlaces: 2 },
        )
      : undefined;

  if (
    item.priorFdcStartDate !== undefined &&
    item.priorFdcStartDate !== null
  ) {
    if (
      !(item.priorFdcStartDate instanceof Date) ||
      Number.isNaN(item.priorFdcStartDate.getTime())
    ) {
      throw new BadRequestException(
        'priorFdcStartDate must be a valid ISO calendar date (YYYY-MM-DD)',
      );
    }
  }

  if (item.opening6mWageHistory.length > MAX_WAGE_HISTORY_ENTRIES) {
    throw new BadRequestException(
      `opening6mWageHistory cannot exceed ${MAX_WAGE_HISTORY_ENTRIES} entries.`,
    );
  }

  const opening6mWageHistory: OpeningWageHistoryEntry[] =
    item.opening6mWageHistory.map((wage, idx) => {
      if (
        typeof wage.period !== 'string' ||
        (!ISO_MONTH_RE.test(wage.period) && !isValidCalendarIsoDate(wage.period))
      ) {
        throw new BadRequestException(
          `Invalid non-ISO wage period "${wage.period}"; expected YYYY-MM or YYYY-MM-DD.`,
        );
      }
      const currency =
        typeof wage.currency === 'string' ? wage.currency.trim().toUpperCase() : '';
      if (!CURRENCY_CODE_RE.test(currency)) {
        throw new BadRequestException(
          `Invalid currency "${wage.currency}" at opening6mWageHistory[${idx}].`,
        );
      }
      assertNoFormulaPrefix(currency, `opening6mWageHistory[${idx}].currency`);

      return {
        period: wage.period,
        currency,
        grossWage: normalizeDecimalField(
          wage.grossWage,
          `opening6mWageHistory[${idx}].grossWage`,
          { min: ZERO, max: MAX_MONETARY_AMOUNT, decimalPlaces: 2 },
        ),
        workedDays: normalizeDecimalField(
          wage.workedDays,
          `opening6mWageHistory[${idx}].workedDays`,
          {
            min: ZERO,
            max: new Decimal(MAX_SEMESTER_WORKING_DAYS),
            decimalPlaces: 2,
          },
        ),
      };
    });

  if (item.openingLeaveBalances.length > MAX_LEAVE_BALANCE_ENTRIES) {
    throw new BadRequestException(
      `openingLeaveBalances cannot exceed ${MAX_LEAVE_BALANCE_ENTRIES} entries.`,
    );
  }

  const seenLeaveKeys = new Set<string>();
  const openingLeaveBalances: OpeningLeaveBalanceEntry[] =
    item.openingLeaveBalances.map((leave, idx) => {
      const leaveTypeCode =
        typeof leave.leaveTypeCode === 'string'
          ? leave.leaveTypeCode.trim()
          : '';
      if (!leaveTypeCode) {
        throw new BadRequestException('leaveTypeCode is required.');
      }
      if (leaveTypeCode.length > 32) {
        throw new BadRequestException(
          `leaveTypeCode at openingLeaveBalances[${idx}] exceeds 32 characters.`,
        );
      }
      assertNoFormulaPrefix(
        leaveTypeCode,
        `openingLeaveBalances[${idx}].leaveTypeCode`,
      );
      if (
        typeof leave.asOfDate !== 'string' ||
        !isValidCalendarIsoDate(leave.asOfDate)
      ) {
        throw new BadRequestException(
          `Invalid non-ISO asOfDate "${leave.asOfDate}"; expected YYYY-MM-DD.`,
        );
      }
      const leaveKey = `${leaveTypeCode.toUpperCase()}:${leave.asOfDate.slice(0, 4)}`;
      if (seenLeaveKeys.has(leaveKey)) {
        throw new BadRequestException(
          `Duplicate opening leave balance entry for "${leaveTypeCode}" in year ${leave.asOfDate.slice(0, 4)}.`,
        );
      }
      seenLeaveKeys.add(leaveKey);
      return {
        leaveTypeCode,
        balanceDays: normalizeDecimalField(
          leave.balanceDays,
          `openingLeaveBalances[${idx}].balanceDays`,
          { min: ZERO, max: MAX_LEAVE_BALANCE_DAYS, decimalPlaces: 2 },
        ),
        asOfDate: leave.asOfDate,
      };
    });

  return {
    opening6mWageHistory,
    openingWorkedDaysInSemester,
    openingLeaveBalances,
    priorCumulativeFdcMonths,
    priorFdcStartDate: item.priorFdcStartDate ?? null,
    priorFdcGrossWagesTotal,
  };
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
    const { actorUserId, ...saveFields } = input;
    const validated = validateAndNormalizeOpeningBalanceItem(saveFields);
    const saved = await this.repository.saveOpeningBalances({
      ...saveFields,
      ...validated,
    });

    if (actorUserId && actorUserId.trim().length > 0) {
      await this.repository.writeAuditLog?.({
        tenantId: input.tenantId,
        actorUserId: actorUserId.trim(),
        actorKind: 'HUMAN',
        action: 'OPENING_BALANCES_UPDATED',
        entityType: 'Employee',
        entityId: saved.employeeId,
        summaryEn: `Saved Day-1 opening balances for employee ${saved.employeeCode}`,
        summaryKh: `បានរក្សាទុកសមតុល្យបើកសម្រាប់បុគ្គលិក ${saved.employeeCode}`,
        beforeAfterJson: {
          after: {
            employeeId: saved.employeeId,
            employeeCode: saved.employeeCode,
            openingWorkedDaysInSemester: validated.openingWorkedDaysInSemester,
            wageHistoryCount: validated.opening6mWageHistory.length,
            leaveBalancesCount: validated.openingLeaveBalances.length,
            priorCumulativeFdcMonths: validated.priorCumulativeFdcMonths ?? null,
            priorFdcStartDate: validated.priorFdcStartDate
              ? validated.priorFdcStartDate.toISOString()
              : null,
          },
        },
      });
    }

    return saved;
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
    options?: { dryRun?: boolean },
  ): Promise<ImportOpeningBalancesResult> {
    if (items.length === 0) {
      throw new BadRequestException(
        'Opening balances batch import requires at least 1 item.',
      );
    }
    if (items.length > MAX_OPENING_IMPORT_BATCH_SIZE) {
      throw new BadRequestException(
        `Opening balances batch import cannot exceed ${MAX_OPENING_IMPORT_BATCH_SIZE} items per request.`,
      );
    }

    if (options?.dryRun) {
      const results: ImportOpeningBalancesResultItem[] = [];
      const seenEmployeeIds = new Set<string>();

      for (let i = 0; i < items.length; i += 1) {
        const item = items[i];
        const trimmedCode = item.employeeCode?.trim();
        let resolvedEmployeeId = item.employeeId ?? '';
        try {
          if (!item.employeeId && !trimmedCode) {
            throw new BadRequestException(
              'Each opening balance item must specify either employeeId or employeeCode.',
            );
          }
          validateAndNormalizeOpeningBalanceItem(item);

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

          const key = resolvedEmployeeId.toLowerCase();
          if (seenEmployeeIds.has(key)) {
            throw new BadRequestException(
              `Duplicate opening balance entry for employee "${trimmedCode ?? resolvedEmployeeId}" in the same batch.`,
            );
          }
          seenEmployeeIds.add(key);

          results.push({
            employeeId: resolvedEmployeeId,
            ...(trimmedCode ? { employeeCode: trimmedCode } : {}),
            rowNumber: i + 1,
            ok: true,
          });
        } catch (err) {
          results.push({
            employeeId: resolvedEmployeeId,
            ...(trimmedCode ? { employeeCode: trimmedCode } : {}),
            rowNumber: i + 1,
            ok: false,
            error:
              err instanceof Error ? err.message : 'Invalid opening balance item.',
          });
        }
      }

      const succeeded = results.filter((r) => r.ok).length;
      return {
        dryRun: true,
        total: results.length,
        succeeded,
        failed: results.length - succeeded,
        auditId: null,
        results,
      };
    }

    const validatedItems: OpeningBalanceFields[] = [];
    for (const item of items) {
      if (
        !item.employeeId &&
        (!item.employeeCode || !item.employeeCode.trim())
      ) {
        throw new BadRequestException(
          'Each opening balance item must specify either employeeId or employeeCode.',
        );
      }
      validatedItems.push(validateAndNormalizeOpeningBalanceItem(item));
    }

    const normalized: SaveOpeningBalancesInput[] = [];
    const seenEmployeeIds = new Set<string>();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const validated = validatedItems[i];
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

      const normalizedEmpKey = resolvedEmployeeId!.toLowerCase();
      if (seenEmployeeIds.has(normalizedEmpKey)) {
        throw new BadRequestException(
          `Duplicate opening balance entry for employee "${trimmedCode ?? resolvedEmployeeId}" in the same batch.`,
        );
      }
      seenEmployeeIds.add(normalizedEmpKey);

      normalized.push({
        tenantId,
        employeeId: resolvedEmployeeId!,
        employeeCode: trimmedCode,
        ...validated,
      });
    }

    const committed = await this.repository.importOpeningBalancesAtomic(
      tenantId,
      normalized,
      actorUserId,
    );
    return {
      ...committed,
      dryRun: false,
    };
  }

  /**
   * Parses and imports Day-1 opening balances from either an `.xlsx` workbook (`fileBase64`)
   * or a UTF-8 CSV (`csvText` / `fileBase64`), supporting `dryRun` validation preview and
   * all-or-nothing atomic commit with WORM audit.
   */
  async importOpeningBalancesSpreadsheet(
    tenantId: string,
    command: ImportOpeningBalancesSpreadsheetCommand,
    actorUserId: string,
  ): Promise<ImportOpeningBalancesResult> {
    const dryRun = Boolean(command.dryRun);
    const parsed = await parseSpreadsheetUpload(
      {
        base64: command.fileBase64,
        fileName: command.fileName,
        csvText: command.csvText,
      },
      {
        maxBytes: DEFAULT_MAX_XLSX_UPLOAD_BYTES,
        maxRows: MAX_OPENING_IMPORT_BATCH_SIZE,
        normalizeHeaders: true,
        requiredHeaders: REQUIRED_OPENING_SPREADSHEET_HEADERS,
      },
    );

    if (parsed.rows.length === 0) {
      throw new BadRequestException(
        'Opening balances spreadsheet must contain a header row and at least one data row.',
      );
    }

    const getCell = (
      values: Record<string, string>,
      headerName: string,
    ): string => (values[headerName.toLowerCase()] ?? '').trim();

    const parsedItems: ImportOpeningBalanceItem[] = [];
    const results: ImportOpeningBalancesResultItem[] = [];
    const seenCodesUpper = new Set<string>();
    const seenEmployeeIds = new Set<string>();

    for (const row of parsed.rows) {
      const rowErrors: string[] = [];
      const rowNumber = row.lineNumber;
      const employeeCode = getCell(row.values, 'employeeCode');
      const workedDaysStr = getCell(row.values, 'openingWorkedDaysInSemester');
      const priorFdcMonthsStr = getCell(row.values, 'priorCumulativeFdcMonths');
      const priorFdcStartStr = getCell(row.values, 'priorFdcStartDate');
      const priorFdcWagesStr = getCell(row.values, 'priorFdcGrossWagesTotal');
      const annualLeaveStr = getCell(row.values, 'annualLeaveDays');
      const leaveAsOfStr = getCell(row.values, 'leaveAsOfDate');
      const rawLeaveTypeCode = getCell(row.values, 'leaveTypeCode') || 'AL';

      if (!employeeCode || employeeCode.length > 64) {
        rowErrors.push('employeeCode is required (1-64 chars).');
      } else if (CSV_FORMULA_PREFIX_RE.test(employeeCode)) {
        rowErrors.push(
          'employeeCode cannot start with a formula-injection character (=, +, -, @, tab, CR).',
        );
      } else {
        const upperCode = employeeCode.toUpperCase();
        if (seenCodesUpper.has(upperCode)) {
          rowErrors.push(
            `Duplicate employeeCode "${employeeCode}" in spreadsheet batch.`,
          );
        } else {
          seenCodesUpper.add(upperCode);
        }
      }

      const workedDaysParsed = parseSpreadsheetNonNegativeDecimal(
        workedDaysStr,
        'openingWorkedDaysInSemester',
        new Decimal(MAX_SEMESTER_WORKING_DAYS),
      );
      if (workedDaysParsed.error) {
        rowErrors.push(workedDaysParsed.error);
      }

      let priorCumulativeFdcMonths: number | undefined;
      if (priorFdcMonthsStr !== '') {
        const p = parseSpreadsheetNonNegativeDecimal(
          priorFdcMonthsStr,
          'priorCumulativeFdcMonths',
          MAX_PRIOR_FDC_MONTHS,
        );
        if (p.error) rowErrors.push(p.error);
        else priorCumulativeFdcMonths = p.value;
      }

      let priorFdcStartDate: Date | null = null;
      if (priorFdcStartStr !== '') {
        if (!isValidCalendarIsoDate(priorFdcStartStr)) {
          rowErrors.push(
            `Invalid priorFdcStartDate "${priorFdcStartStr}"; expected ISO YYYY-MM-DD.`,
          );
        } else {
          priorFdcStartDate = new Date(`${priorFdcStartStr}T00:00:00.000Z`);
        }
      }

      let priorFdcGrossWagesTotal: number | undefined;
      if (priorFdcWagesStr !== '') {
        const p = parseSpreadsheetNonNegativeDecimal(
          priorFdcWagesStr,
          'priorFdcGrossWagesTotal',
          MAX_MONETARY_AMOUNT,
        );
        if (p.error) rowErrors.push(p.error);
        else priorFdcGrossWagesTotal = p.value;
      }

      const openingLeaveBalances: OpeningLeaveBalanceEntry[] = [];
      if (annualLeaveStr !== '') {
        const leaveParsed = parseSpreadsheetNonNegativeDecimal(
          annualLeaveStr,
          'annualLeaveDays',
          MAX_LEAVE_BALANCE_DAYS,
        );
        if (leaveParsed.error) {
          rowErrors.push(leaveParsed.error);
        }
        if (rawLeaveTypeCode.length > 32) {
          rowErrors.push('leaveTypeCode cannot exceed 32 characters.');
        } else if (CSV_FORMULA_PREFIX_RE.test(rawLeaveTypeCode)) {
          rowErrors.push(
            'leaveTypeCode cannot start with a formula-injection character.',
          );
        }
        if (!leaveAsOfStr) {
          rowErrors.push(
            'leaveAsOfDate (YYYY-MM-DD) is required when annualLeaveDays is provided.',
          );
        } else if (!isValidCalendarIsoDate(leaveAsOfStr)) {
          rowErrors.push(
            `Invalid leaveAsOfDate "${leaveAsOfStr}"; expected ISO YYYY-MM-DD.`,
          );
        } else if (leaveParsed.value !== undefined) {
          openingLeaveBalances.push({
            leaveTypeCode: rawLeaveTypeCode,
            balanceDays: leaveParsed.value,
            asOfDate: leaveAsOfStr,
          });
        }
      } else if (leaveAsOfStr !== '' && !isValidCalendarIsoDate(leaveAsOfStr)) {
        rowErrors.push(
          `Invalid leaveAsOfDate "${leaveAsOfStr}"; expected ISO YYYY-MM-DD.`,
        );
      }

      let resolvedEmployeeId = '';
      if (employeeCode && !CSV_FORMULA_PREFIX_RE.test(employeeCode)) {
        const found = await this.repository.findEmployeeByCode(
          tenantId,
          employeeCode,
        );
        if (!found) {
          rowErrors.push(
            `Employee with code "${employeeCode}" not found in active tenant.`,
          );
        } else {
          resolvedEmployeeId = found.employeeId;
          const empKey = resolvedEmployeeId.toLowerCase();
          if (seenEmployeeIds.has(empKey)) {
            rowErrors.push(
              `Duplicate resolved employee "${employeeCode}" (${resolvedEmployeeId}) in spreadsheet batch.`,
            );
          } else {
            seenEmployeeIds.add(empKey);
          }
        }
      }

      if (rowErrors.length > 0) {
        results.push({
          employeeId: resolvedEmployeeId,
          employeeCode,
          rowNumber,
          ok: false,
          error: rowErrors.join(' '),
        });
      } else {
        results.push({
          employeeId: resolvedEmployeeId,
          employeeCode,
          rowNumber,
          ok: true,
        });
        parsedItems.push({
          employeeId: resolvedEmployeeId,
          employeeCode,
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: workedDaysParsed.value!,
          openingLeaveBalances,
          priorCumulativeFdcMonths,
          priorFdcStartDate,
          priorFdcGrossWagesTotal,
        });
      }
    }

    const succeeded = results.filter((r) => r.ok).length;
    const failed = results.length - succeeded;

    if (dryRun) {
      return {
        dryRun: true,
        total: results.length,
        succeeded,
        failed,
        auditId: null,
        results,
      };
    }

    if (failed > 0) {
      throw new BadRequestException({
        message: `Opening balances spreadsheet validation failed on ${failed} of ${results.length} row(s).`,
        errors: results
          .filter((r) => !r.ok)
          .map((r) => ({
            field: `row[${r.rowNumber ?? 0}]`,
            code: 'opening_balance_row_invalid',
            message: `Row ${r.rowNumber ?? 0} (${r.employeeCode || 'missing-code'}): ${r.error ?? 'Invalid row'}`,
          })),
        results,
      });
    }

    return this.importOpeningBalances(tenantId, parsedItems, actorUserId, {
      dryRun: false,
    });
  }
}
