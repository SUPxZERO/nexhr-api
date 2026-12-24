import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface PayslipRenderInput {
  readonly companyNameKh: string;
  readonly companyNameEn: string;
  readonly employeeNameKh: string;
  readonly employeeNameEn: string;
  readonly employeeCode: string;
  readonly department: string;
  readonly position: string;
  readonly contractType: string;
  readonly payPeriod: string;
  readonly payDate: string;
  readonly payslipSeq: number;
  readonly nbcFxRate: number;
  readonly baseSalaryUsd: number;
  readonly dayOtHours: number;
  readonly dayOtPayUsd: number;
  readonly nightOtHours: number;
  readonly nightOtPayUsd: number;
  readonly allowancesUsd: number;
  readonly grossPayUsd: number;
  readonly grossPayKhr: number;
  readonly nssfHealthCareUsd: number;
  readonly nssfEmploymentInjuryUsd: number;
  readonly nssfPensionEmployeeUsd: number;
  readonly gdtTosUsd: number;
  readonly gdtTosKhr: number;
  readonly prakas443FdcUsd: number;
  readonly totalDeductionsUsd: number;
  readonly totalDeductionsKhr: number;
  readonly netPayUsd: number;
  readonly netPayKhr: number;
}

export interface PayslipRenderResult {
  readonly buffer: Buffer;
  readonly renderer: 'typst' | 'fallback-dev-pdf';
  readonly contentType: 'application/pdf';
  readonly byteLength: number;
}

function escapePdfText(input: string): string {
  // Keep PDF fallback strictly ASCII-safe for Type1 Helvetica encoding
  return input
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildMinimalFallbackPdf(input: PayslipRenderInput): Buffer {
  const lines = [
    `NEXHR PAYSLIP (fallback-dev-pdf - Typst binary absent)`,
    `Company: ${input.companyNameEn}`,
    `Period: ${input.payPeriod} | Seq: #${input.payslipSeq} | Pay Date: ${input.payDate}`,
    `Employee: ${input.employeeNameEn} (${input.employeeCode})`,
    `Dept/Pos: ${input.department} / ${input.position} [${input.contractType}]`,
    `NBC FX Rate: 1 USD = ${input.nbcFxRate} KHR`,
    `Base Salary: $${input.baseSalaryUsd.toFixed(2)}`,
    `Day OT (05:00-22:00): ${input.dayOtHours}h = $${input.dayOtPayUsd.toFixed(2)}`,
    `Night OT (22:00-05:00): ${input.nightOtHours}h = $${input.nightOtPayUsd.toFixed(2)}`,
    `Allowances: $${input.allowancesUsd.toFixed(2)} | Gross: $${input.grossPayUsd.toFixed(2)} (${Math.round(input.grossPayKhr)} KHR)`,
    `NSSF Health: $${input.nssfHealthCareUsd.toFixed(2)} | Injury: $${input.nssfEmploymentInjuryUsd.toFixed(2)} | Pension(EE): $${input.nssfPensionEmployeeUsd.toFixed(2)}`,
    `GDT ToS: $${input.gdtTosUsd.toFixed(2)} (${Math.round(input.gdtTosKhr)} KHR) | Prakas 443/FDC: $${input.prakas443FdcUsd.toFixed(2)}`,
    `Total Deductions: $${input.totalDeductionsUsd.toFixed(2)} (${Math.round(input.totalDeductionsKhr)} KHR)`,
    `NET PAY: $${input.netPayUsd.toFixed(2)} | ${Math.round(input.netPayKhr)} KHR`,
  ];

  const textOps = lines
    .map((line, idx) => {
      const y = 780 - idx * 18;
      return `BT /F1 10 Tf 40 ${y} Td (${escapePdfText(line)}) Tj ET`;
    })
    .join('\n');

  const contentStream = `${textOps}\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'utf8')} >>\nstream\n${contentStream}endstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n';
  const offsets: number[] = [0];
  let cursor = Buffer.byteLength(header, 'utf8');

  for (const obj of objects) {
    offsets.push(cursor);
    cursor += Buffer.byteLength(obj, 'utf8');
  }

  const xrefLines = [
    `xref`,
    `0 ${objects.length + 1}`,
    `0000000000 65535 f `,
    ...offsets.slice(1).map((off) => `${String(off).padStart(10, '0')} 00000 n `),
  ];
  const trailer = [
    `trailer`,
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    `startxref`,
    `${cursor}`,
    `%%EOF`,
    ``,
  ].join('\n');

  return Buffer.from(
    header + objects.join('') + xrefLines.join('\n') + '\n' + trailer,
    'utf8',
  );
}

/**
 * Khmer-ready Typst payslip PDF renderer.
 * Invokes `typst compile` via `child_process.execFile` (zero shell interpolation)
 * when the `typst` binary is installed; falls back to a valid minimal PDF marked
 * with `renderer: 'fallback-dev-pdf'` on hosts without Typst (e.g. local Windows dev).
 */
@Injectable()
export class TypstPayslipService implements OnModuleInit {
  private readonly logger = new Logger(TypstPayslipService.name);
  private readonly typstBin: string;
  private readonly templatePath: string;
  private typstAvailableCache: boolean | null = null;

  constructor() {
    this.typstBin =
      process.env.TYPST_BIN_PATH?.trim() ||
      process.env.TYPST_BIN?.trim() ||
      'typst';
    this.templatePath = path.resolve(
      __dirname,
      'templates',
      'payslip-kh.typ',
    );
  }

  async onModuleInit(): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      const available = await this.isTypstAvailable();
      if (!available) {
        throw new Error(
          `FATAL TYPST CONFIG: In NODE_ENV=production, Typst binary "${this.typstBin}" (TYPST_BIN_PATH / TYPST_BIN) must be installed and executable.`,
        );
      }
    }
  }

  async isTypstAvailable(): Promise<boolean> {
    if (this.typstAvailableCache !== null) {
      return this.typstAvailableCache;
    }
    try {
      await execFileAsync(this.typstBin, ['--version'], { timeout: 5000 });
      this.typstAvailableCache = true;
    } catch {
      this.typstAvailableCache = false;
      this.logger.warn(
        `Typst binary "${this.typstBin}" not found; payslip rendering will use fallback-dev-pdf.`,
      );
    }
    return this.typstAvailableCache;
  }

  async renderPayslip(input: PayslipRenderInput): Promise<PayslipRenderResult> {
    const hasTypst = await this.isTypstAvailable();
    if (!hasTypst) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          `FATAL TYPST ERROR: Typst binary "${this.typstBin}" is unavailable in production; refusing to emit fallback-dev-pdf.`,
        );
      }
      const buffer = buildMinimalFallbackPdf(input);
      return {
        buffer,
        renderer: 'fallback-dev-pdf',
        contentType: 'application/pdf',
        byteLength: buffer.byteLength,
      };
    }

    const workDir = await fs.mkdtemp(path.join(tmpdir(), 'nexhr-typst-'));
    try {
      const dataFile = path.join(workDir, 'data.json');
      const localTemplate = path.join(workDir, 'payslip-kh.typ');
      const outputPdf = path.join(workDir, 'payslip.pdf');

      const templateContent = await fs.readFile(this.templatePath, 'utf8');
      await fs.writeFile(localTemplate, templateContent, 'utf8');
      await fs.writeFile(dataFile, JSON.stringify(input), 'utf8');

      await execFileAsync(
        this.typstBin,
        [
          'compile',
          '--root',
          workDir,
          '--input',
          'data=data.json',
          localTemplate,
          outputPdf,
        ],
        { timeout: 15000 },
      );

      const buffer = await fs.readFile(outputPdf);
      return {
        buffer,
        renderer: 'typst',
        contentType: 'application/pdf',
        byteLength: buffer.byteLength,
      };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true });
    }
  }
}
