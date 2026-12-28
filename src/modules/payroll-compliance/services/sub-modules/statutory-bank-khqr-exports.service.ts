import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import type { GlAccountMappingRecord } from '../../data-access/interfaces/payroll.repository.interface';

export type SupportedBankCode = 'ABA' | 'ACLEDA' | 'CANADIA' | 'WING' | 'SATHAPANA';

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

const BANK_KHQR_DOMAINS: Record<string, string> = {
  ABA: 'aba',
  ACLEDA: 'aclb',
  CANADIA: 'cana',
  WING: 'wing',
  SATHAPANA: 'spnb',
};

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
 * and balanced GL accounting journal batches.
 */
@Injectable()
export class StatutoryBankKhqrExportsService {
  private computeSha256(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
  }

  /**
   * Neutralizes CWE-1236 spreadsheet formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`)
   * and applies RFC 4180 CSV quoting.
   */
  public csvEscape(value: string | null | undefined): string {
    let raw = value ?? '';
    if (/^[\s]*[=+\-@\t\r]/.test(raw)) {
      raw = `'${raw}`;
    }
    if (raw.includes(',') || raw.includes('"') || raw.includes('\n') || raw.includes('\r')) {
      return `"${raw.replace(/"/g, '""')}"`;
    }
    return raw;
  }

  buildBankCsvExport(
    cycleId: string,
    periodMonth: string,
    bankCode: SupportedBankCode,
    items: ExportLineItem[],
  ): GeneratedExportArtifact {
    const header =
      'employee_code,full_name_en,bank_code,account_number,amount_khr,currency,payment_reference';
    let totalKhr = new Decimal('0');
    const payableItems = items.filter((item) =>
      new Decimal(item.netPayRoundedKhr || '0').gt(0),
    );

    const lines = payableItems.map((item) => {
      const amt = new Decimal(item.netPayRoundedKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      if (!amt.isFinite() || amt.lte(0)) {
        throw new UnprocessableEntityException({
          title: 'Invalid Disbursement Amount',
          detail: `Employee ${item.employeeCode} has an invalid disbursement amount for ${bankCode} export.`,
          code: 'PAYROLL_EXPORT_AMOUNT_INVALID',
        });
      }
      const accountPlain = (item.bankAccountNumber ?? '').trim();
      if (!accountPlain || accountPlain.includes('*')) {
        throw new UnprocessableEntityException({
          title: 'Missing Beneficiary Bank Account',
          detail: `Employee ${item.employeeCode} is missing a valid decrypted bank account number for ${bankCode} disbursement export.`,
          code: 'PAYROLL_EXPORT_BANK_ACCOUNT_MISSING',
        });
      }
      totalKhr = totalKhr.plus(amt);
      const paymentRef = `PAY-${periodMonth}-${item.employeeCode}`;
      return [
        this.csvEscape(item.employeeCode),
        this.csvEscape(item.fullNameEn),
        this.csvEscape(item.bankCode ?? bankCode),
        this.csvEscape(accountPlain),
        amt.toFixed(0),
        'KHR',
        this.csvEscape(paymentRef),
      ].join(',');
    });

    const content = `\uFEFF${[header, ...lines].join('\n')}`;
    const batchId = `BANK-${bankCode}-${periodMonth}-${cycleId.slice(0, 8)}`;

    return {
      exportType: 'BANK_CSV',
      batchId,
      filename: `${batchId}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      recordCount: lines.length,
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
    const header =
      'nssf_id,employee_code,full_name_kh,full_name_en,gross_wage_khr,employee_khr,employer_khr';
    let totalKhr = new Decimal('0');
    const lines = items.map((item) => {
      const gross = new Decimal(item.grossPayKhr || '0');
      const emp = new Decimal(item.nssfEmployeeKhr || '0');
      const er = new Decimal(item.nssfEmployerKhr || '0');
      totalKhr = totalKhr.plus(emp).plus(er);
      return [
        this.csvEscape(item.nssfId ?? ''),
        this.csvEscape(item.employeeCode),
        this.csvEscape(item.fullNameKh),
        this.csvEscape(item.fullNameEn),
        gross.toFixed(0),
        emp.toFixed(0),
        er.toFixed(0),
      ].join(',');
    });

    const content = `\uFEFF${[header, ...lines].join('\n')}`;
    const batchId = `NSSF-${periodMonth}-${cycleId.slice(0, 8)}`;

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
    const header =
      'employee_code,full_name_kh,full_name_en,gross_salary_khr,nssf_employee_khr,gdt_tos_tax_khr,fbt_employer_tax_khr';
    let totalKhr = new Decimal('0');
    const lines = items.map((item) => {
      const gross = new Decimal(item.grossPayKhr || '0');
      const nssfEe = new Decimal(item.nssfEmployeeKhr || '0');
      const tos = new Decimal(item.gdtTosTaxKhr || '0');
      const fbt = new Decimal(item.fbtEmployerTaxKhr || '0');
      totalKhr = totalKhr.plus(tos).plus(fbt);
      return [
        this.csvEscape(item.employeeCode),
        this.csvEscape(item.fullNameKh),
        this.csvEscape(item.fullNameEn),
        gross.toFixed(0),
        nssfEe.toFixed(0),
        tos.toFixed(0),
        fbt.toFixed(0),
      ].join(',');
    });

    const content = `\uFEFF${[header, ...lines].join('\n')}`;
    const batchId = `GDT-${periodMonth}-${cycleId.slice(0, 8)}`;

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

  buildGlJournalSummary(
    cycleId: string,
    periodMonth: string,
    items: ExportLineItem[],
    mappings: GlAccountMappingRecord[] = [],
  ): GeneratedExportArtifact {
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
      const netRounded = new Decimal(item.netPayRoundedKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const tos = new Decimal(item.gdtTosTaxKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const fbt = new Decimal(item.fbtEmployerTaxKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const nssfEe = new Decimal(item.nssfEmployeeKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const nssfEr = new Decimal(item.nssfEmployerKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const seniority = new Decimal(item.seniorityIndemnityKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const fdc = new Decimal(item.fdcSeveranceKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const loan = new Decimal(item.loanDeductionKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );
      const advance = new Decimal(item.advanceDeductionKhr || '0').toDecimalPlaces(
        0,
        Decimal.ROUND_HALF_EVEN,
      );

      // Derive true gross salary when provided; fall back to exact employee-side reconstruction
      const hasExplicitGross =
        item.grossPayKhr !== undefined && String(item.grossPayKhr).trim() !== '';
      const gross = hasExplicitGross
        ? new Decimal(item.grossPayKhr!).toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN)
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
        detail: `GL journal debits (${totalDebit.toFixed(0)} KHR) do not equal credits (${totalCredit.toFixed(0)} KHR).`,
        code: 'PAYROLL_GL_UNBALANCED',
      });
    }

    const batchId = `GL-${periodMonth}-${cycleId.slice(0, 8)}`;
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
    const byteLength = Buffer.byteLength(value, 'utf8');
    if (byteLength > 99) {
      throw new Error(`EMVCo TLV tag ${tag} exceeds 99 UTF-8 bytes (${byteLength})`);
    }
    return `${tag}${String(byteLength).padStart(2, '0')}${value}`;
  }

  buildBakongKhqrBatch(
    cycleId: string,
    periodMonth: string,
    items: ExportLineItem[],
    nowEpochMs: number = Date.now(),
  ): GeneratedExportArtifact {
    let totalKhr = new Decimal('0');
    const entries = items.map((item) => {
      const amountDecimal = Decimal.max(
        new Decimal('0'),
        new Decimal(item.netPayRoundedKhr || '0').toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN),
      );
      const isDynamic = amountDecimal.gt(0);
      const amountStr = amountDecimal.toFixed(0);
      totalKhr = totalKhr.plus(amountDecimal);

      const bakongAccountId = resolveBakongAccountId(item);
      const merchantName = sanitizeAsciiMerchantName(item.fullNameEn);
      const ref = `${item.employeeCode}-${periodMonth}`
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

    const batchId = `KHQR-${periodMonth}-${cycleId.slice(0, 8)}`;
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
