import { BadRequestException, Injectable, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  buildUtf8BomCsv,
  sanitizeCsvCell,
} from '../../../../common/utils/csv-export.util';
import type {
  GlAccountMappingRecord,
  PayrollCycleSummary,
  PayslipDetailRecord,
} from '../../data-access/interfaces/payroll.repository.interface';

export type SupportedBankCode = 'ABA' | 'ACLEDA' | 'CANADIA' | 'WING' | 'SATHAPANA';

const SUPPORTED_BANK_CODES: ReadonlySet<SupportedBankCode> = new Set<SupportedBankCode>([
  'ABA',
  'ACLEDA',
  'CANADIA',
  'WING',
  'SATHAPANA',
]);

export interface ExportLineItem {
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  nssfId: string | null;
  bankCode: string | null;
  bankAccountMasked: string | null;
  bankAccountNumber?: string | null;
  bakongAccountId?: string | null;
  grossPayKhr?: string;
  seniorityIndemnityKhr?: string;
  fdcSeveranceKhr?: string;
  loanDeductionKhr?: string;
  advanceDeductionKhr?: string;
  netPayExactKhr?: string;
  netPayRoundedKhr: string;
  gdtTosTaxKhr: string;
  fbtEmployerTaxKhr: string;
  nssfEmployeeKhr: string;
  nssfEmployerKhr: string;
}

export interface GeneratedExportArtifact {
  exportType: 'NSSF_PORTAL' | 'GDT_ETAX' | 'BAKONG_KHQR' | 'BANK_CSV' | 'GL_JOURNAL';
  batchId: string;
  filename: string;
  mimeType: string;
  recordCount: number;
  totalAmountKhr: string;
  sha256Checksum: string;
  content: string;
}

export interface CycleCsvExportRow {
  cycleId: string;
  periodLabel?: string | null;
  periodMonth?: string;
  cycleCode?: string;
  payGroupName?: string | null;
  status?: string;
  cycleStatus?: string;
  employeeCount?: number | null;
  payslipCount?: number | null;
  totalGrossUsd?: string | null;
  totalGrossKhr?: string | null;
  totalNetUsd?: string | null;
  totalNetKhr?: string | null;
  totalDisbursement?: string | null;
  totalTaxKhr?: string | null;
  totalNssfKhr?: string | null;
  fxRate?: string | null;
  nbcUsdKhrRate?: string | null;
  createdAt?: Date | string | null;
  approvedAt?: Date | string | null;
  lockedAt?: Date | string | null;
  paidAt?: Date | string | null;
}

export type PayrollCycleCsvRow = CycleCsvExportRow;

export interface CsvExportArtifact {
  filename: string;
  mimeType: 'text/csv; charset=utf-8';
  recordCount: number;
  sha256Checksum: string;
  content: string;
}

export interface PayslipRegisterTotals {
  grossPayKhr: string;
  seniorityIndemnityKhr: string;
  fdcSeveranceKhr: string;
  nssfEmployeeKhr: string;
  nssfEmployerKhr: string;
  gdtTosTaxKhr: string;
  fbtEmployerTaxKhr: string;
  loanDeductionKhr: string;
  advanceDeductionKhr: string;
  netPayExactKhr: string;
  netPayRoundedKhr: string;
  netPayUsd: string;
}

export interface PayslipRegisterCsvArtifact extends CsvExportArtifact {
  cycleId: string;
  periodMonth: string;
  totals: PayslipRegisterTotals;
}

const BANK_CSV_HEADERS = [
  'employee_code',
  'full_name_en',
  'bank_code',
  'account_number',
  'amount_khr',
  'currency',
  'payment_reference',
] as const;

const NSSF_PORTAL_CSV_HEADERS = [
  'nssf_id',
  'employee_code',
  'full_name_kh',
  'full_name_en',
  'gross_wage_khr',
  'employee_khr',
  'employer_khr',
] as const;

const GDT_ETAX_CSV_HEADERS = [
  'employee_code',
  'full_name_kh',
  'full_name_en',
  'gross_salary_khr',
  'nssf_employee_khr',
  'gdt_tos_tax_khr',
  'fbt_employer_tax_khr',
] as const;

const CYCLES_CSV_HEADERS = [
  'cycleId',
  'periodLabel',
  'payGroupName',
  'status',
  'employeeCount',
  'totalGrossUsd',
  'totalNetUsd',
  'totalTaxKhr',
  'totalNssfKhr',
  'fxRate',
  'createdAt',
  'approvedAt',
  'paidAt',
] as const;

const PAYSLIP_REGISTER_CSV_HEADERS = [
  'payslipSeq',
  'employeeCode',
  'fullNameKh',
  'fullNameEn',
  'departmentName',
  'contractType',
  'periodMonth',
  'status',
  'currency',
  'fxRate',
  'grossPayKhr',
  'seniorityIndemnityKhr',
  'fdcSeveranceKhr',
  'nssfEmployeeKhr',
  'nssfEmployerKhr',
  'gdtTosTaxKhr',
  'fbtEmployerTaxKhr',
  'loanDeductionKhr',
  'advanceDeductionKhr',
  'netPayExactKhr',
  'netPayRoundedKhr',
  'netPayUsd',
] as const;

const BANK_KHQR_DOMAINS: Record<string, string> = {
  ABA: 'aba',
  ACLEDA: 'aclb',
  CANADIA: 'cana',
  WING: 'wing',
  SATHAPANA: 'spnb',
};

function sanitizeFilenameSegment(raw: string | null | undefined, fallback: string, maxLen = 32): string {
  const cleaned = String(raw ?? '')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, maxLen);
  return cleaned || fallback;
}

function parseNonNegativeDecimal(raw: string | number | null | undefined, label: string): Decimal {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return new Decimal('0');
  }
  let parsed: Decimal;
  try {
    parsed = new Decimal(String(raw).trim());
  } catch {
    throw new UnprocessableEntityException({
      title: 'Invalid Payroll Export Amount',
      message: `${label} must be a valid finite non-negative decimal`,
      detail: `${label} must be a valid finite non-negative decimal`,
      code: 'PAYROLL_EXPORT_AMOUNT_INVALID',
    });
  }
  if (!parsed.isFinite() || parsed.lt(0)) {
    throw new UnprocessableEntityException({
      title: 'Invalid Payroll Export Amount',
      message: `${label} must be finite and non-negative`,
      detail: `${label} must be finite and non-negative`,
      code: 'PAYROLL_EXPORT_AMOUNT_INVALID',
    });
  }
  return parsed;
}

function parsePositiveDecimal(raw: string | number | null | undefined, label: string): Decimal {
  const trimmed = raw === undefined || raw === null ? '' : String(raw).trim();
  if (!trimmed) {
    throw new UnprocessableEntityException({
      title: 'Missing Required Positive Rate',
      message: `${label} is required and must be strictly greater than zero`,
      detail: `${label} is required and must be strictly greater than zero`,
      code: 'PAYROLL_FX_RATE_MISSING',
    });
  }
  let parsed: Decimal;
  try {
    parsed = new Decimal(trimmed);
  } catch {
    throw new UnprocessableEntityException({
      title: 'Invalid Required Positive Rate',
      message: `${label} must be a valid finite decimal greater than zero`,
      detail: `${label} must be a valid finite decimal greater than zero`,
      code: 'PAYROLL_FX_RATE_INVALID',
    });
  }
  if (!parsed.isFinite() || parsed.lte(0)) {
    throw new UnprocessableEntityException({
      title: 'Non-Positive Rate Rejected',
      message: `${label} must be strictly greater than zero`,
      detail: `${label} must be strictly greater than zero`,
      code: 'PAYROLL_FX_RATE_NON_POSITIVE',
    });
  }
  return parsed;
}

function formatOptionalIsoTimestamp(value: Date | string | null | undefined): string {
  if (value === null || value === undefined || value === '') {
    return '';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  const str = String(value).trim();
  return str;
}

function roundKhr0(d: Decimal): Decimal {
  return d.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
}

function roundUsd2(d: Decimal): Decimal {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
}

function sanitizeAsciiMerchantName(raw: string): string {
  const cleaned = raw
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/[^A-Za-z0-9 ._-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const base = cleaned || 'NEXHR EMPLOYEE';
  // Enforce <= 25 UTF-8 bytes per EMVCo Tag 59 spec
  let out = base.slice(0, 25);
  while (Buffer.byteLength(out, 'utf8') > 25) {
    out = out.slice(0, -1);
  }
  return out || 'NEXHR EMPLOYEE';
}

function resolveBakongAccountId(item: ExportLineItem): string {
  const explicit = item.bakongAccountId?.trim();
  if (explicit && /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$/.test(explicit) && Buffer.byteLength(explicit, 'utf8') <= 32) {
    return explicit.toLowerCase();
  }
  const domain = BANK_KHQR_DOMAINS[(item.bankCode ?? 'ABA').toUpperCase()] ?? 'bakong';
  const rawHandle = (item.employeeCode || 'emp')
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20) || 'emp';
  return `${rawHandle}@${domain}`;
}

/**
 * Generates statutory compliance exports (NSSF Monthly Portal, GDT E-Tax),
 * EMVCo-compliant Bakong KHQR batch payloads, decrypted corporate bank transfers,
 * balanced GL accounting journal batches, and Perspective 2 Cycles & Payslip Register CSVs.
 */
@Injectable()
export class StatutoryBankKhqrExportsService {
  private computeSha256(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
  }

  /**
   * Neutralizes CWE-1236 spreadsheet formula injection (including leading whitespace,
   * `=`, `+`, `-`, `@`, `\t`, `\r`, `\n`) and applies RFC 4180 CSV quoting via the
   * canonical Wave 1 `sanitizeCsvCell` utility.
   */
  public csvEscape(value: string | null | undefined): string {
    return sanitizeCsvCell(value ?? '');
  }

  buildBankCsvExport(
    cycleId: string,
    periodMonth: string,
    bankCode: SupportedBankCode,
    items: ExportLineItem[],
  ): GeneratedExportArtifact {
    if (!SUPPORTED_BANK_CODES.has(bankCode)) {
      throw new UnprocessableEntityException({
        title: 'Unsupported Bank Code',
        message: `Bank code "${String(bankCode)}" is not supported for disbursement CSV export.`,
        detail: `Bank code "${String(bankCode)}" is not supported for disbursement CSV export.`,
        code: 'PAYROLL_EXPORT_BANK_UNSUPPORTED',
      });
    }

    const safePeriod = sanitizeFilenameSegment(periodMonth, 'period', 16);
    const safeCyclePrefix = sanitizeFilenameSegment(cycleId.slice(0, 8), 'cycle', 16);

    let totalKhr = new Decimal('0');
    const rows: string[][] = [];

    for (const item of items) {
      const amt = roundKhr0(
        parseNonNegativeDecimal(item.netPayRoundedKhr, `netPayRoundedKhr(${item.employeeCode})`),
      );
      if (amt.isZero()) {
        continue;
      }
      const accountPlain = (item.bankAccountNumber ?? '').trim();
      if (!accountPlain || accountPlain.includes('*')) {
        throw new UnprocessableEntityException({
          title: 'Missing Beneficiary Bank Account',
          message: `Employee ${item.employeeCode} is missing a valid decrypted bank account number for ${bankCode} disbursement export.`,
          detail: `Employee ${item.employeeCode} is missing a valid decrypted bank account number for ${bankCode} disbursement export.`,
          code: 'PAYROLL_EXPORT_BANK_ACCOUNT_MISSING',
        });
      }
      totalKhr = totalKhr.plus(amt);
      const paymentRef = `PAY-${safePeriod}-${item.employeeCode}`;
      rows.push([
        item.employeeCode,
        item.fullNameEn,
        item.bankCode ?? bankCode,
        accountPlain,
        amt.toFixed(0),
        'KHR',
        paymentRef,
      ]);
    }

    const content = buildUtf8BomCsv(BANK_CSV_HEADERS, rows);
    const batchId = `BANK-${bankCode}-${safePeriod}-${safeCyclePrefix}`;

    return {
      exportType: 'BANK_CSV',
      batchId,
      filename: `${batchId}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      recordCount: rows.length,
      totalAmountKhr: totalKhr.toFixed(0),
      sha256Checksum: this.computeSha256(content),
      content,
    };
  }

  buildNssfPortalCsv(
    cycleId: string,
    periodMonth: string,
    items: ExportLineItem[],
  ): GeneratedExportArtifact {
    const safePeriod = sanitizeFilenameSegment(periodMonth, 'period', 16);
    const safeCyclePrefix = sanitizeFilenameSegment(cycleId.slice(0, 8), 'cycle', 16);

    let totalKhr = new Decimal('0');
    const rows = items.map((item) => {
      const gross = roundKhr0(
        parseNonNegativeDecimal(item.grossPayKhr, `grossPayKhr(${item.employeeCode})`),
      );
      const emp = roundKhr0(
        parseNonNegativeDecimal(item.nssfEmployeeKhr, `nssfEmployeeKhr(${item.employeeCode})`),
      );
      const er = roundKhr0(
        parseNonNegativeDecimal(item.nssfEmployerKhr, `nssfEmployerKhr(${item.employeeCode})`),
      );
      totalKhr = totalKhr.plus(emp).plus(er);
      return [
        item.nssfId ?? '',
        item.employeeCode,
        item.fullNameKh,
        item.fullNameEn,
        gross.toFixed(0),
        emp.toFixed(0),
        er.toFixed(0),
      ];
    });

    const content = buildUtf8BomCsv(NSSF_PORTAL_CSV_HEADERS, rows);
    const batchId = `NSSF-${safePeriod}-${safeCyclePrefix}`;

    return {
      exportType: 'NSSF_PORTAL',
      batchId,
      filename: `${batchId}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      recordCount: items.length,
      totalAmountKhr: totalKhr.toFixed(0),
      sha256Checksum: this.computeSha256(content),
      content,
    };
  }

  buildGdtEtaxCsv(
    cycleId: string,
    periodMonth: string,
    items: ExportLineItem[],
  ): GeneratedExportArtifact {
    const safePeriod = sanitizeFilenameSegment(periodMonth, 'period', 16);
    const safeCyclePrefix = sanitizeFilenameSegment(cycleId.slice(0, 8), 'cycle', 16);

    let totalKhr = new Decimal('0');
    const rows = items.map((item) => {
      const gross = roundKhr0(
        parseNonNegativeDecimal(item.grossPayKhr, `grossPayKhr(${item.employeeCode})`),
      );
      const nssfEe = roundKhr0(
        parseNonNegativeDecimal(item.nssfEmployeeKhr, `nssfEmployeeKhr(${item.employeeCode})`),
      );
      const tos = roundKhr0(
        parseNonNegativeDecimal(item.gdtTosTaxKhr, `gdtTosTaxKhr(${item.employeeCode})`),
      );
      const fbt = roundKhr0(
        parseNonNegativeDecimal(item.fbtEmployerTaxKhr, `fbtEmployerTaxKhr(${item.employeeCode})`),
      );
      totalKhr = totalKhr.plus(tos).plus(fbt);
      return [
        item.employeeCode,
        item.fullNameKh,
        item.fullNameEn,
        gross.toFixed(0),
        nssfEe.toFixed(0),
        tos.toFixed(0),
        fbt.toFixed(0),
      ];
    });

    const content = buildUtf8BomCsv(GDT_ETAX_CSV_HEADERS, rows);
    const batchId = `GDT-${safePeriod}-${safeCyclePrefix}`;

    return {
      exportType: 'GDT_ETAX',
      batchId,
      filename: `${batchId}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      recordCount: items.length,
      totalAmountKhr: totalKhr.toFixed(0),
      sha256Checksum: this.computeSha256(content),
      content,
    };
  }

  /**
   * Builds a Perspective 2 UTF-8 BOM CWE-1236-safe CSV export of payroll cycles.
   * Uses `decimal.js` (`ROUND_HALF_EVEN`) for all USD/KHR conversions with ZERO hardcoded FX fallback.
   */
  buildCyclesCsvExport(
    cycles: ReadonlyArray<CycleCsvExportRow>,
    opts?: { maxRows?: number },
  ): CsvExportArtifact {
    if (!Array.isArray(cycles)) {
      throw new BadRequestException('cycles must be an array');
    }

    const rows = cycles.map((c, idx) => {
      const label = `cycles[${idx}]`;
      const periodLabel =
        c.periodLabel ??
        (c.periodMonth && c.cycleCode
          ? `${c.periodMonth} (${c.cycleCode})`
          : c.periodMonth ?? '');
      const status = c.status ?? c.cycleStatus ?? '';
      const rawCount = c.employeeCount ?? c.payslipCount ?? 0;
      if (typeof rawCount !== 'number' || !Number.isSafeInteger(rawCount) || rawCount < 0) {
        throw new UnprocessableEntityException(
          `${label}.employeeCount must be a non-negative integer`,
        );
      }

      const rawFx = c.fxRate ?? c.nbcUsdKhrRate;
      const fxDec =
        rawFx !== undefined && rawFx !== null && String(rawFx).trim() !== ''
          ? parsePositiveDecimal(rawFx, `${label}.fxRate`)
          : null;

      let totalGrossUsdStr: string;
      if (c.totalGrossUsd !== undefined && c.totalGrossUsd !== null && String(c.totalGrossUsd).trim() !== '') {
        totalGrossUsdStr = roundUsd2(
          parseNonNegativeDecimal(c.totalGrossUsd, `${label}.totalGrossUsd`),
        ).toFixed(2);
      } else if (c.totalGrossKhr !== undefined && c.totalGrossKhr !== null && String(c.totalGrossKhr).trim() !== '') {
        const grossKhr = parseNonNegativeDecimal(c.totalGrossKhr, `${label}.totalGrossKhr`);
        if (grossKhr.isZero()) {
          totalGrossUsdStr = '0.00';
        } else {
          if (!fxDec) {
            throw new UnprocessableEntityException(
              `${label}.fxRate is required to convert totalGrossKhr to USD`,
            );
          }
          totalGrossUsdStr = roundUsd2(grossKhr.div(fxDec)).toFixed(2);
        }
      } else {
        totalGrossUsdStr = '0.00';
      }

      let totalNetUsdStr: string;
      if (c.totalNetUsd !== undefined && c.totalNetUsd !== null && String(c.totalNetUsd).trim() !== '') {
        totalNetUsdStr = roundUsd2(
          parseNonNegativeDecimal(c.totalNetUsd, `${label}.totalNetUsd`),
        ).toFixed(2);
      } else {
        const netKhrRaw = c.totalNetKhr ?? c.totalDisbursement;
        if (netKhrRaw !== undefined && netKhrRaw !== null && String(netKhrRaw).trim() !== '') {
          const netKhr = parseNonNegativeDecimal(netKhrRaw, `${label}.totalNetKhr`);
          if (netKhr.isZero()) {
            totalNetUsdStr = '0.00';
          } else {
            if (!fxDec) {
              throw new UnprocessableEntityException(
                `${label}.fxRate is required to convert totalNetKhr to USD`,
              );
            }
            totalNetUsdStr = roundUsd2(netKhr.div(fxDec)).toFixed(2);
          }
        } else {
          totalNetUsdStr = '0.00';
        }
      }

      const totalTaxKhr = roundKhr0(
        parseNonNegativeDecimal(c.totalTaxKhr, `${label}.totalTaxKhr`),
      );
      const totalNssfKhr = roundKhr0(
        parseNonNegativeDecimal(c.totalNssfKhr, `${label}.totalNssfKhr`),
      );

      return [
        c.cycleId,
        periodLabel,
        c.payGroupName ?? '',
        status,
        String(rawCount),
        totalGrossUsdStr,
        totalNetUsdStr,
        totalTaxKhr.toFixed(0),
        totalNssfKhr.toFixed(0),
        fxDec ? fxDec.toFixed(2) : '',
        formatOptionalIsoTimestamp(c.createdAt),
        formatOptionalIsoTimestamp(c.approvedAt ?? c.lockedAt),
        formatOptionalIsoTimestamp(c.paidAt),
      ];
    });

    const content = buildUtf8BomCsv(CYCLES_CSV_HEADERS, rows, opts);
    return {
      filename: 'nexhr-payroll-cycles.csv',
      mimeType: 'text/csv; charset=utf-8',
      recordCount: cycles.length,
      sha256Checksum: this.computeSha256(content),
      content,
    };
  }

  /**
   * Builds a Perspective 2 UTF-8 BOM CWE-1236-safe Payslip Register CSV for a payroll cycle
   * with exact `decimal.js` (`ROUND_HALF_EVEN`) totals reconciling to DB/on-screen sums.
   * Rejects missing or non-positive cycle NBC FX rates (ZERO hardcoded `'4050'` fallback!).
   */
  buildPayslipRegisterCsvExport(
    cycle: Pick<
      PayrollCycleSummary,
      'cycleId' | 'periodMonth' | 'cycleCode' | 'nbcUsdKhrRate' | 'cycleStatus'
    >,
    payslips: ReadonlyArray<PayslipDetailRecord>,
    opts?: { maxRows?: number; includeTotalRow?: boolean },
  ): PayslipRegisterCsvArtifact {
    if (!Array.isArray(payslips)) {
      throw new BadRequestException('payslips must be an array');
    }
    const maxRows = opts?.maxRows ?? DEFAULT_MAX_EXPORT_ROWS;
    if (payslips.length > maxRows) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/export-limit-exceeded',
        title: 'Export Limit Exceeded',
        message: `Export exceeds maximum allowed limit of ${maxRows} rows. Narrow your filters and retry.`,
        detail: `Export exceeds maximum allowed limit of ${maxRows} rows. Narrow your filters and retry.`,
      });
    }

    const fxRate = parsePositiveDecimal(cycle.nbcUsdKhrRate, 'cycle.nbcUsdKhrRate');
    const fxRateStr = fxRate.toFixed(2);

    let sumGross = new Decimal('0');
    let sumSeniority = new Decimal('0');
    let sumFdc = new Decimal('0');
    let sumNssfEe = new Decimal('0');
    let sumNssfEr = new Decimal('0');
    let sumTos = new Decimal('0');
    let sumFbt = new Decimal('0');
    let sumLoan = new Decimal('0');
    let sumAdvance = new Decimal('0');
    let sumNetExact = new Decimal('0');
    let sumNetRounded = new Decimal('0');

    const rows: string[][] = payslips.map((p) => {
      const nssf = p.nssfContributions ?? {};
      const gross = roundKhr0(parseNonNegativeDecimal(p.grossPayKhr, `grossPayKhr(${p.employeeCode})`));
      const seniority = roundKhr0(
        parseNonNegativeDecimal(p.seniorityIndemnity, `seniorityIndemnity(${p.employeeCode})`),
      );
      const fdc = roundKhr0(parseNonNegativeDecimal(p.fdcSeverance, `fdcSeverance(${p.employeeCode})`));
      const healthEe = parseNonNegativeDecimal(
        nssf.healthEmployeeKhr as string | number | undefined,
        `nssf.healthEmployeeKhr(${p.employeeCode})`,
      );
      const pensionEe = parseNonNegativeDecimal(
        nssf.pensionEmployeeKhr as string | number | undefined,
        `nssf.pensionEmployeeKhr(${p.employeeCode})`,
      );
      const riskEr = parseNonNegativeDecimal(
        nssf.riskEmployerKhr as string | number | undefined,
        `nssf.riskEmployerKhr(${p.employeeCode})`,
      );
      const healthEr = parseNonNegativeDecimal(
        nssf.healthEmployerKhr as string | number | undefined,
        `nssf.healthEmployerKhr(${p.employeeCode})`,
      );
      const pensionEr = parseNonNegativeDecimal(
        nssf.pensionEmployerKhr as string | number | undefined,
        `nssf.pensionEmployerKhr(${p.employeeCode})`,
      );
      const nssfEe = roundKhr0(healthEe.plus(pensionEe));
      const nssfEr = roundKhr0(riskEr.plus(healthEr).plus(pensionEr));
      const tos = roundKhr0(parseNonNegativeDecimal(p.gdtTosTax, `gdtTosTax(${p.employeeCode})`));
      const fbt = roundKhr0(
        parseNonNegativeDecimal(p.fbtEmployerTax, `fbtEmployerTax(${p.employeeCode})`),
      );
      const loan = roundKhr0(
        parseNonNegativeDecimal(p.loanDeduction, `loanDeduction(${p.employeeCode})`),
      );
      const advance = roundKhr0(
        parseNonNegativeDecimal(p.advanceDeduction, `advanceDeduction(${p.employeeCode})`),
      );
      const netExact = parseNonNegativeDecimal(p.netPay, `netPay(${p.employeeCode})`).toDecimalPlaces(
        2,
        Decimal.ROUND_HALF_EVEN,
      );
      const netRounded = roundKhr0(
        parseNonNegativeDecimal(p.netPayRoundedKhr, `netPayRoundedKhr(${p.employeeCode})`),
      );
      const netUsd = roundUsd2(netRounded.div(fxRate));

      sumGross = sumGross.plus(gross);
      sumSeniority = sumSeniority.plus(seniority);
      sumFdc = sumFdc.plus(fdc);
      sumNssfEe = sumNssfEe.plus(nssfEe);
      sumNssfEr = sumNssfEr.plus(nssfEr);
      sumTos = sumTos.plus(tos);
      sumFbt = sumFbt.plus(fbt);
      sumLoan = sumLoan.plus(loan);
      sumAdvance = sumAdvance.plus(advance);
      sumNetExact = sumNetExact.plus(netExact);
      sumNetRounded = sumNetRounded.plus(netRounded);

      return [
        String(p.payslipSeq),
        p.employeeCode,
        p.fullNameKh,
        p.fullNameEn,
        p.departmentName ?? '',
        p.contractType ?? '',
        p.periodMonth || cycle.periodMonth,
        p.status,
        p.currency,
        fxRateStr,
        gross.toFixed(0),
        seniority.toFixed(0),
        fdc.toFixed(0),
        nssfEe.toFixed(0),
        nssfEr.toFixed(0),
        tos.toFixed(0),
        fbt.toFixed(0),
        loan.toFixed(0),
        advance.toFixed(0),
        netExact.toFixed(2),
        netRounded.toFixed(0),
        netUsd.toFixed(2),
      ];
    });

    const totalNetUsd = roundUsd2(sumNetRounded.div(fxRate));
    const totals: PayslipRegisterTotals = {
      grossPayKhr: sumGross.toFixed(0),
      seniorityIndemnityKhr: sumSeniority.toFixed(0),
      fdcSeveranceKhr: sumFdc.toFixed(0),
      nssfEmployeeKhr: sumNssfEe.toFixed(0),
      nssfEmployerKhr: sumNssfEr.toFixed(0),
      gdtTosTaxKhr: sumTos.toFixed(0),
      fbtEmployerTaxKhr: sumFbt.toFixed(0),
      loanDeductionKhr: sumLoan.toFixed(0),
      advanceDeductionKhr: sumAdvance.toFixed(0),
      netPayExactKhr: sumNetExact.toFixed(2),
      netPayRoundedKhr: sumNetRounded.toFixed(0),
      netPayUsd: totalNetUsd.toFixed(2),
    };

    const includeTotalRow = opts?.includeTotalRow !== false && payslips.length > 0;
    if (includeTotalRow) {
      rows.push([
        'TOTAL',
        '',
        '',
        '',
        '',
        '',
        cycle.periodMonth,
        cycle.cycleStatus,
        'KHR',
        fxRateStr,
        totals.grossPayKhr,
        totals.seniorityIndemnityKhr,
        totals.fdcSeveranceKhr,
        totals.nssfEmployeeKhr,
        totals.nssfEmployerKhr,
        totals.gdtTosTaxKhr,
        totals.fbtEmployerTaxKhr,
        totals.loanDeductionKhr,
        totals.advanceDeductionKhr,
        totals.netPayExactKhr,
        totals.netPayRoundedKhr,
        totals.netPayUsd,
      ]);
    }

    const content = buildUtf8BomCsv(PAYSLIP_REGISTER_CSV_HEADERS, rows, {
      maxRows: Math.min(50_000, maxRows + (includeTotalRow ? 1 : 0)),
    });

    const safePeriod = sanitizeFilenameSegment(cycle.periodMonth, 'period', 16);
    const safeCode = sanitizeFilenameSegment(cycle.cycleCode, 'MAIN', 24);
    const safeCyclePrefix = sanitizeFilenameSegment(cycle.cycleId.slice(0, 8), 'cycle', 16);

    return {
      cycleId: cycle.cycleId,
      periodMonth: cycle.periodMonth,
      filename: `payslip-register-${safePeriod}-${safeCode}-${safeCyclePrefix}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      recordCount: payslips.length,
      sha256Checksum: this.computeSha256(content),
      content,
      totals,
    };
  }

  buildGlJournalSummary(
    cycleId: string,
    periodMonth: string,
    items: ExportLineItem[],
    mappings: GlAccountMappingRecord[] = [],
  ): GeneratedExportArtifact {
    const safePeriod = sanitizeFilenameSegment(periodMonth, 'period', 16);
    const safeCyclePrefix = sanitizeFilenameSegment(cycleId.slice(0, 8), 'cycle', 16);

    const mappingByCode = new Map<string, GlAccountMappingRecord>();
    for (const m of mappings) {
      mappingByCode.set(m.componentCode.toUpperCase(), m);
    }

    const resolveDebit = (code: string, fallback: string) =>
      mappingByCode.get(code)?.debitAccount || fallback;
    const resolveCredit = (code: string, fallback: string) =>
      mappingByCode.get(code)?.creditAccount || fallback;

    let totalGross = new Decimal('0');
    let totalSeniorityFdc = new Decimal('0');
    let totalNetRounded = new Decimal('0');
    let totalTos = new Decimal('0');
    let totalFbt = new Decimal('0');
    let totalNssfEmp = new Decimal('0');
    let totalNssfEr = new Decimal('0');
    let totalLoanDed = new Decimal('0');
    let totalAdvanceDed = new Decimal('0');

    for (const item of items) {
      const netRounded = roundKhr0(
        parseNonNegativeDecimal(item.netPayRoundedKhr, `netPayRoundedKhr(${item.employeeCode})`),
      );
      const tos = roundKhr0(
        parseNonNegativeDecimal(item.gdtTosTaxKhr, `gdtTosTaxKhr(${item.employeeCode})`),
      );
      const fbt = roundKhr0(
        parseNonNegativeDecimal(item.fbtEmployerTaxKhr, `fbtEmployerTaxKhr(${item.employeeCode})`),
      );
      const nssfEe = roundKhr0(
        parseNonNegativeDecimal(item.nssfEmployeeKhr, `nssfEmployeeKhr(${item.employeeCode})`),
      );
      const nssfEr = roundKhr0(
        parseNonNegativeDecimal(item.nssfEmployerKhr, `nssfEmployerKhr(${item.employeeCode})`),
      );
      const seniority = roundKhr0(
        parseNonNegativeDecimal(
          item.seniorityIndemnityKhr,
          `seniorityIndemnityKhr(${item.employeeCode})`,
        ),
      );
      const fdc = roundKhr0(
        parseNonNegativeDecimal(item.fdcSeveranceKhr, `fdcSeveranceKhr(${item.employeeCode})`),
      );
      const loan = roundKhr0(
        parseNonNegativeDecimal(item.loanDeductionKhr, `loanDeductionKhr(${item.employeeCode})`),
      );
      const advance = roundKhr0(
        parseNonNegativeDecimal(
          item.advanceDeductionKhr,
          `advanceDeductionKhr(${item.employeeCode})`,
        ),
      );

      // Derive true gross salary when provided; fall back to exact employee-side reconstruction
      const hasExplicitGross =
        item.grossPayKhr !== undefined && String(item.grossPayKhr).trim() !== '';
      const gross = hasExplicitGross
        ? roundKhr0(parseNonNegativeDecimal(item.grossPayKhr, `grossPayKhr(${item.employeeCode})`))
        : netRounded.plus(tos).plus(nssfEe).plus(loan).plus(advance).minus(seniority).minus(fdc);

      totalGross = totalGross.plus(gross);
      totalSeniorityFdc = totalSeniorityFdc.plus(seniority).plus(fdc);
      totalNetRounded = totalNetRounded.plus(netRounded);
      totalTos = totalTos.plus(tos);
      totalFbt = totalFbt.plus(fbt);
      totalNssfEmp = totalNssfEmp.plus(nssfEe);
      totalNssfEr = totalNssfEr.plus(nssfEr);
      totalLoanDed = totalLoanDed.plus(loan);
      totalAdvanceDed = totalAdvanceDed.plus(advance);
    }

    // Exact 100 KHR cash rounding variance:
    // Positive when netPayRoundedKhr rounded UP (extra debit expense); negative when rounded DOWN (credit gain).
    const employeeCredits = totalNetRounded
      .plus(totalTos)
      .plus(totalNssfEmp)
      .plus(totalLoanDed)
      .plus(totalAdvanceDed);
    const employeeDebits = totalGross.plus(totalSeniorityFdc);
    const roundingVarianceKhr = employeeCredits.minus(employeeDebits);

    const lines: Array<{ account: string; side: 'DEBIT' | 'CREDIT'; amountKhr: string }> = [
      {
        account: resolveDebit('BASIC_SALARY', '6410-SALARIES-EXPENSE'),
        side: 'DEBIT',
        amountKhr: totalGross.toFixed(0),
      },
    ];

    if (!totalSeniorityFdc.isZero()) {
      lines.push({
        account: resolveDebit('PRAKAS_443_SENIORITY', '6420-SENIORITY-SEVERANCE-EXPENSE'),
        side: 'DEBIT',
        amountKhr: totalSeniorityFdc.toFixed(0),
      });
    }

    lines.push(
      {
        account: resolveDebit('NSSF_EMPLOYER', '6450-NSSF-EMPLOYER-EXPENSE'),
        side: 'DEBIT',
        amountKhr: totalNssfEr.toFixed(0),
      },
      {
        account: resolveDebit('GDT_FBT_ER', '6460-FBT-EMPLOYER-EXPENSE'),
        side: 'DEBIT',
        amountKhr: totalFbt.toFixed(0),
      },
    );

    if (roundingVarianceKhr.gt(0)) {
      lines.push({
        account: resolveDebit('ROUNDING_VARIANCE', '6490-PAYROLL-ROUNDING-VARIANCE'),
        side: 'DEBIT',
        amountKhr: roundingVarianceKhr.toFixed(0),
      });
    }

    lines.push(
      {
        account: resolveCredit('NET_PAY', '4210-SALARIES-PAYABLE'),
        side: 'CREDIT',
        amountKhr: totalNetRounded.toFixed(0),
      },
      {
        account: resolveCredit('GDT_TOS', '4421-GDT-TOS-PAYABLE'),
        side: 'CREDIT',
        amountKhr: totalTos.toFixed(0),
      },
      {
        account: resolveCredit('GDT_FBT_ER', '4422-GDT-FBT-PAYABLE'),
        side: 'CREDIT',
        amountKhr: totalFbt.toFixed(0),
      },
      {
        account: resolveCredit('NSSF_PAYABLE', '4310-NSSF-PAYABLE'),
        side: 'CREDIT',
        amountKhr: totalNssfEmp.plus(totalNssfEr).toFixed(0),
      },
    );

    if (!totalLoanDed.isZero()) {
      lines.push({
        account: resolveCredit('LOAN_DEDUCTION', '1410-STAFF-LOAN-RECEIVABLE'),
        side: 'CREDIT',
        amountKhr: totalLoanDed.toFixed(0),
      });
    }

    if (!totalAdvanceDed.isZero()) {
      lines.push({
        account: resolveCredit('ADVANCE_DEDUCTION', '1420-STAFF-ADVANCE-RECEIVABLE'),
        side: 'CREDIT',
        amountKhr: totalAdvanceDed.toFixed(0),
      });
    }

    if (roundingVarianceKhr.lt(0)) {
      lines.push({
        account: resolveCredit('ROUNDING_VARIANCE', '6490-PAYROLL-ROUNDING-VARIANCE'),
        side: 'CREDIT',
        amountKhr: roundingVarianceKhr.abs().toFixed(0),
      });
    }

    const totalDebit = lines
      .filter((l) => l.side === 'DEBIT')
      .reduce((acc, l) => acc.plus(l.amountKhr), new Decimal('0'));
    const totalCredit = lines
      .filter((l) => l.side === 'CREDIT')
      .reduce((acc, l) => acc.plus(l.amountKhr), new Decimal('0'));

    if (!totalDebit.eq(totalCredit)) {
      throw new UnprocessableEntityException({
        title: 'Unbalanced GL Journal Batch',
        message: `GL journal debits (${totalDebit.toFixed(0)} KHR) do not equal credits (${totalCredit.toFixed(0)} KHR).`,
        detail: `GL journal debits (${totalDebit.toFixed(0)} KHR) do not equal credits (${totalCredit.toFixed(0)} KHR).`,
        code: 'PAYROLL_GL_UNBALANCED',
      });
    }

    const batchId = `GL-${safePeriod}-${safeCyclePrefix}`;
    const payload = {
      batchId,
      cycleId,
      periodMonth,
      currency: 'KHR',
      totalDebitKhr: totalDebit.toFixed(0),
      totalCreditKhr: totalCredit.toFixed(0),
      roundingVarianceKhr: roundingVarianceKhr.toFixed(0),
      lines,
    };
    const content = JSON.stringify(payload, null, 2);

    return {
      exportType: 'GL_JOURNAL',
      batchId,
      filename: `${batchId}.json`,
      mimeType: 'application/json; charset=utf-8',
      recordCount: payload.lines.length,
      totalAmountKhr: totalDebit.toFixed(0),
      sha256Checksum: this.computeSha256(content),
      content,
    };
  }

  /**
   * Byte-accurate 16-bit CRC-16/CCITT-FALSE (poly=0x1021, init=0xFFFF, xorOut=0x0000)
   * computed strictly over UTF-8 bytes (`Buffer.from(input, 'utf8')`).
   */
  public computeCrc16CcittFalse(input: string): string {
    const bytes = Buffer.from(input, 'utf8');
    let crc = 0xffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = (crc ^ (bytes[i] << 8)) & 0xffff;
      for (let j = 0; j < 8; j += 1) {
        if ((crc & 0x8000) !== 0) {
          crc = ((crc << 1) ^ 0x1021) & 0xffff;
        } else {
          crc = (crc << 1) & 0xffff;
        }
      }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
  }

  /**
   * Encodes an EMVCo TLV field using UTF-8 byte length (`00`..`99`).
   */
  public encodeEmvTlv(tag: string, value: string): string {
    if (!/^\d{2}$/.test(tag)) {
      throw new UnprocessableEntityException(`EMVCo TLV tag "${tag}" must be a 2-digit numeric code`);
    }
    const byteLength = Buffer.byteLength(value, 'utf8');
    if (byteLength > 99) {
      throw new UnprocessableEntityException(
        `EMVCo TLV tag ${tag} exceeds 99 UTF-8 bytes (${byteLength})`,
      );
    }
    return `${tag}${String(byteLength).padStart(2, '0')}${value}`;
  }

  buildBakongKhqrBatch(
    cycleId: string,
    periodMonth: string,
    items: ExportLineItem[],
    nowEpochMs: number = Date.now(),
  ): GeneratedExportArtifact {
    if (typeof nowEpochMs !== 'number' || !Number.isSafeInteger(nowEpochMs) || nowEpochMs <= 0) {
      throw new UnprocessableEntityException('nowEpochMs must be a positive finite integer timestamp');
    }

    const safePeriod = sanitizeFilenameSegment(periodMonth, 'period', 16);
    const safeCyclePrefix = sanitizeFilenameSegment(cycleId.slice(0, 8), 'cycle', 16);

    let totalKhr = new Decimal('0');
    const entries = items.map((item) => {
      const amountDecimal = roundKhr0(
        parseNonNegativeDecimal(item.netPayRoundedKhr, `netPayRoundedKhr(${item.employeeCode})`),
      );
      const isDynamic = amountDecimal.gt(0);
      const amountStr = amountDecimal.toFixed(0);
      totalKhr = totalKhr.plus(amountDecimal);

      const bakongAccountId = resolveBakongAccountId(item);
      const merchantName = sanitizeAsciiMerchantName(item.fullNameEn);
      const ref = `${item.employeeCode}-${safePeriod}`
        .replace(/[^\x20-\x7E]/g, '')
        .slice(0, 25);

      const tag29MerchantAccount =
        this.encodeEmvTlv('00', 'bakong') +
        this.encodeEmvTlv('01', bakongAccountId);

      const tag99Timestamp =
        this.encodeEmvTlv('00', String(nowEpochMs)) +
        (isDynamic ? this.encodeEmvTlv('01', String(nowEpochMs + 86_400_000)) : '');

      const body =
        this.encodeEmvTlv('00', '01') +
        this.encodeEmvTlv('01', isDynamic ? '12' : '11') +
        this.encodeEmvTlv('29', tag29MerchantAccount) +
        this.encodeEmvTlv('52', '5999') +
        this.encodeEmvTlv('53', '116') +
        (isDynamic ? this.encodeEmvTlv('54', amountStr) : '') +
        this.encodeEmvTlv('58', 'KH') +
        this.encodeEmvTlv('59', merchantName) +
        this.encodeEmvTlv('60', 'Phnom Penh') +
        this.encodeEmvTlv('62', this.encodeEmvTlv('01', ref)) +
        this.encodeEmvTlv('99', tag99Timestamp) +
        '6304';

      const crc = this.computeCrc16CcittFalse(body);
      return {
        employeeCode: item.employeeCode,
        fullNameEn: item.fullNameEn,
        bakongAccountId,
        qrType: isDynamic ? 'DYNAMIC' : 'STATIC',
        amountKhr: amountStr,
        currency: 'KHR',
        crc16: crc,
        khqrPayload: `${body}${crc}`,
      };
    });

    const batchId = `KHQR-${safePeriod}-${safeCyclePrefix}`;
    const content = JSON.stringify(
      {
        batchId,
        cycleId,
        periodMonth,
        currency: 'KHR',
        totalAmountKhr: totalKhr.toFixed(0),
        entries,
      },
      null,
      2,
    );

    return {
      exportType: 'BAKONG_KHQR',
      batchId,
      filename: `${batchId}.json`,
      mimeType: 'application/json; charset=utf-8',
      recordCount: entries.length,
      totalAmountKhr: totalKhr.toFixed(0),
      sha256Checksum: this.computeSha256(content),
      content,
    };
  }
}
