import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';

export type SupportedBankCode = 'ABA' | 'ACLEDA' | 'CANADIA' | 'WING' | 'SATHAPANA';

export interface ExportLineItem {
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  nssfId: string | null;
  bankCode: string | null;
  bankAccountMasked: string | null;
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

/**
 * Generates statutory compliance exports (NSSF Monthly Portal, GDT E-Tax),
 * Bakong KHQR payload descriptors, plain-text/CSV bank transfers (no heavy XLSX lib),
 * and GL accounting journal batches.
 */
@Injectable()
export class StatutoryBankKhqrExportsService {
  private computeSha256(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex');
  }

  private csvEscape(value: string | null | undefined): string {
    const raw = value ?? '';
    if (raw.includes(',') || raw.includes('"') || raw.includes('\n')) {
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
    const header = 'employee_code,full_name_en,bank_code,account_masked,amount_khr,currency';
    let totalKhr = new Decimal('0');
    const lines = items.map((item) => {
      const amt = new Decimal(item.netPayRoundedKhr || '0');
      totalKhr = totalKhr.plus(amt);
      return [
        this.csvEscape(item.employeeCode),
        this.csvEscape(item.fullNameEn),
        this.csvEscape(item.bankCode ?? bankCode),
        this.csvEscape(item.bankAccountMasked ?? ''),
        amt.toFixed(0),
        'KHR',
      ].join(',');
    });

    const content = [header, ...lines].join('\n');
    const batchId = `BANK-${bankCode}-${periodMonth}-${cycleId.slice(0, 8)}`;

    return {
      exportType: 'BANK_CSV',
      batchId,
      filename: `${batchId}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      recordCount: items.length,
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
    const header = 'nssf_id,employee_code,full_name_kh,full_name_en,employee_khr,employer_khr';
    let totalKhr = new Decimal('0');
    const lines = items.map((item) => {
      const emp = new Decimal(item.nssfEmployeeKhr || '0');
      const er = new Decimal(item.nssfEmployerKhr || '0');
      totalKhr = totalKhr.plus(emp).plus(er);
      return [
        this.csvEscape(item.nssfId ?? ''),
        this.csvEscape(item.employeeCode),
        this.csvEscape(item.fullNameKh),
        this.csvEscape(item.fullNameEn),
        emp.toFixed(0),
        er.toFixed(0),
      ].join(',');
    });

    const content = [header, ...lines].join('\n');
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
    const header = 'employee_code,full_name_kh,full_name_en,gdt_tos_tax_khr,fbt_employer_tax_khr';
    let totalKhr = new Decimal('0');
    const lines = items.map((item) => {
      const tos = new Decimal(item.gdtTosTaxKhr || '0');
      const fbt = new Decimal(item.fbtEmployerTaxKhr || '0');
      totalKhr = totalKhr.plus(tos).plus(fbt);
      return [
        this.csvEscape(item.employeeCode),
        this.csvEscape(item.fullNameKh),
        this.csvEscape(item.fullNameEn),
        tos.toFixed(0),
        fbt.toFixed(0),
      ].join(',');
    });

    const content = [header, ...lines].join('\n');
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
  ): GeneratedExportArtifact {
    let totalNet = new Decimal('0');
    let totalTos = new Decimal('0');
    let totalFbt = new Decimal('0');
    let totalNssfEmp = new Decimal('0');
    let totalNssfEr = new Decimal('0');

    for (const item of items) {
      totalNet = totalNet.plus(item.netPayRoundedKhr || '0');
      totalTos = totalTos.plus(item.gdtTosTaxKhr || '0');
      totalFbt = totalFbt.plus(item.fbtEmployerTaxKhr || '0');
      totalNssfEmp = totalNssfEmp.plus(item.nssfEmployeeKhr || '0');
      totalNssfEr = totalNssfEr.plus(item.nssfEmployerKhr || '0');
    }

    const totalDebit = totalNet.plus(totalTos).plus(totalFbt).plus(totalNssfEmp).plus(totalNssfEr);
    const batchId = `GL-${periodMonth}-${cycleId.slice(0, 8)}`;
    const payload = {
      batchId,
      cycleId,
      periodMonth,
      currency: 'KHR',
      lines: [
        { account: '6410-SALARIES-EXPENSE', side: 'DEBIT', amountKhr: totalNet.plus(totalTos).plus(totalNssfEmp).toFixed(0) },
        { account: '6450-NSSF-EMPLOYER-EXPENSE', side: 'DEBIT', amountKhr: totalNssfEr.toFixed(0) },
        { account: '6460-FBT-EMPLOYER-EXPENSE', side: 'DEBIT', amountKhr: totalFbt.toFixed(0) },
        { account: '4210-SALARIES-PAYABLE', side: 'CREDIT', amountKhr: totalNet.toFixed(0) },
        { account: '4421-GDT-TOS-PAYABLE', side: 'CREDIT', amountKhr: totalTos.toFixed(0) },
        { account: '4422-GDT-FBT-PAYABLE', side: 'CREDIT', amountKhr: totalFbt.toFixed(0) },
        { account: '4310-NSSF-PAYABLE', side: 'CREDIT', amountKhr: totalNssfEmp.plus(totalNssfEr).toFixed(0) },
      ],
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

  private crc16CcittFalse(input: string): string {
    let crc = 0xffff;
    for (let i = 0; i < input.length; i += 1) {
      crc ^= input.charCodeAt(i) << 8;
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

  private emvTlv(tag: string, value: string): string {
    return `${tag}${String(value.length).padStart(2, '0')}${value}`;
  }

  buildBakongKhqrBatch(
    cycleId: string,
    periodMonth: string,
    items: ExportLineItem[],
  ): GeneratedExportArtifact {
    let totalKhr = new Decimal('0');
    const entries = items.map((item) => {
      const amount = new Decimal(item.netPayRoundedKhr || '0').toFixed(0);
      totalKhr = totalKhr.plus(amount);
      const ref = `${item.employeeCode}-${periodMonth}`;
      const body =
        this.emvTlv('00', '01') +
        this.emvTlv('01', '12') +
        this.emvTlv('52', '5999') +
        this.emvTlv('53', '116') +
        this.emvTlv('54', amount) +
        this.emvTlv('58', 'KH') +
        this.emvTlv('59', item.fullNameEn.slice(0, 25)) +
        this.emvTlv('62', this.emvTlv('01', ref.slice(0, 25))) +
        '6304';
      const crc = this.crc16CcittFalse(body);
      return {
        employeeCode: item.employeeCode,
        fullNameEn: item.fullNameEn,
        amountKhr: amount,
        currency: 'KHR',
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
