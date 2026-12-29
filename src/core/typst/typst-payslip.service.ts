import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type TypstExecFileFn = (
  file: string,
  args: readonly string[],
  options: ExecFileOptions,
) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

export interface TypstPayslipOptions {
  readonly typstBin?: string;
  readonly fontPaths?: readonly string[];
  readonly execFileFn?: TypstExecFileFn;
}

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

  // Section 1: Earnings & Statutory Additions (exact KHR authoritative)
  readonly baseSalaryUsd: number;
  readonly baseSalaryKhr?: number;
  readonly dayOtHours: number;
  readonly dayOtPayUsd: number;
  readonly dayOtPayKhr?: number;
  readonly nightOtHours: number;
  readonly nightOtPayUsd: number;
  readonly nightOtPayKhr?: number;
  readonly allowancesUsd: number;
  readonly allowancesKhr?: number;
  readonly bonusUsd?: number;
  readonly bonusKhr?: number;
  readonly prakas443SeniorityUsd?: number;
  readonly prakas443SeniorityKhr?: number;
  readonly fdcSeveranceUsd?: number;
  readonly fdcSeveranceKhr?: number;
  readonly prakas443FdcUsd: number;
  readonly grossPayUsd: number;
  readonly grossPayKhr: number;
  readonly totalEarningsUsd?: number;
  readonly totalEarningsKhr?: number;

  // Section 2: Employee Deductions (exact KHR authoritative)
  readonly nssfPensionEmployeeUsd: number;
  readonly nssfPensionEmployeeKhr?: number;
  readonly gdtTosUsd: number;
  readonly gdtTosKhr: number;
  readonly loanDeductionUsd?: number;
  readonly loanDeductionKhr?: number;
  readonly advanceDeductionUsd?: number;
  readonly advanceDeductionKhr?: number;
  readonly totalDeductionsUsd: number;
  readonly totalDeductionsKhr: number;

  // Section 3: Employer Statutory Contributions (non-deducted from employee net pay)
  readonly nssfEmploymentInjuryUsd: number;
  readonly nssfEmploymentInjuryKhr?: number;
  readonly nssfHealthCareUsd: number;
  readonly nssfHealthCareKhr?: number;
  readonly nssfPensionEmployerUsd?: number;
  readonly nssfPensionEmployerKhr?: number;
  readonly fbtEmployerUsd?: number;
  readonly fbtEmployerKhr?: number;
  readonly totalEmployerContribUsd?: number;
  readonly totalEmployerContribKhr?: number;

  // Net Pay
  readonly netPayUsd: number;
  readonly netPayKhr: number;
}

export interface NormalizedPayslipRenderInput {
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
  readonly baseSalaryKhr: number;
  readonly dayOtHours: number;
  readonly dayOtPayUsd: number;
  readonly dayOtPayKhr: number;
  readonly nightOtHours: number;
  readonly nightOtPayUsd: number;
  readonly nightOtPayKhr: number;
  readonly allowancesUsd: number;
  readonly allowancesKhr: number;
  readonly bonusUsd: number;
  readonly bonusKhr: number;
  readonly prakas443SeniorityUsd: number;
  readonly prakas443SeniorityKhr: number;
  readonly fdcSeveranceUsd: number;
  readonly fdcSeveranceKhr: number;
  readonly grossPayUsd: number;
  readonly grossPayKhr: number;
  readonly totalEarningsUsd: number;
  readonly totalEarningsKhr: number;

  readonly nssfPensionEmployeeUsd: number;
  readonly nssfPensionEmployeeKhr: number;
  readonly gdtTosUsd: number;
  readonly gdtTosKhr: number;
  readonly loanDeductionUsd: number;
  readonly loanDeductionKhr: number;
  readonly advanceDeductionUsd: number;
  readonly advanceDeductionKhr: number;
  readonly totalDeductionsUsd: number;
  readonly totalDeductionsKhr: number;

  readonly nssfEmploymentInjuryUsd: number;
  readonly nssfEmploymentInjuryKhr: number;
  readonly nssfHealthCareUsd: number;
  readonly nssfHealthCareKhr: number;
  readonly nssfPensionEmployerUsd: number;
  readonly nssfPensionEmployerKhr: number;
  readonly fbtEmployerUsd: number;
  readonly fbtEmployerKhr: number;
  readonly totalEmployerContribUsd: number;
  readonly totalEmployerContribKhr: number;

  readonly netPayUsd: number;
  readonly netPayKhr: number;
}

export interface PayslipRenderResult {
  readonly buffer: Buffer;
  readonly renderer: 'typst' | 'fallback-dev-pdf';
  readonly contentType: 'application/pdf';
  readonly byteLength: number;
}

const MAX_TEXT_FIELD_LEN = 240;
// eslint-disable-next-line no-control-regex
const UNSAFE_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;
// eslint-disable-next-line no-control-regex
const ANY_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function validateFontPathEntry(rawEntry: string): string {
  if (ANY_CONTROL_CHAR_RE.test(rawEntry)) {
    throw new Error(
      'Invalid Typst font path: control character or null byte detected.',
    );
  }
  const trimmed = rawEntry.trim();
  if (!trimmed) {
    throw new Error('Invalid Typst font path: empty path entry.');
  }
  if (trimmed.startsWith('-')) {
    throw new Error(
      `Invalid Typst font path "${trimmed}": leading "-" is forbidden to prevent CLI flag injection.`,
    );
  }
  const segments = trimmed.split(/[\\/]/);
  for (const segment of segments) {
    const lower = segment.toLowerCase();
    if (
      segment === '..' ||
      lower === '%2e%2e' ||
      lower === '.%2e' ||
      lower === '%2e.'
    ) {
      throw new Error(
        `Invalid Typst font path "${trimmed}": path traversal segment ("..") is forbidden.`,
      );
    }
  }
  return path.normalize(trimmed);
}

/**
 * Parses and validates `TYPST_FONT_PATHS` / `TYPST_FONT_PATH` into deduplicated
 * safe directory paths for `typst compile --font-path <dir>`.
 * Supports multiple directories separated by `path.delimiter` (`;` on Windows,
 * `:` on POSIX) or `,`, and rejects control chars, flag injection, and `..`.
 */
export function resolveTypstFontPaths(
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const rawSources = [env.TYPST_FONT_PATHS, env.TYPST_FONT_PATH].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0,
  );
  const resolved = new Set<string>();

  for (const source of rawSources) {
    if (ANY_CONTROL_CHAR_RE.test(source)) {
      throw new Error(
        'Invalid TYPST_FONT_PATH(S): control character or null byte detected.',
      );
    }
    const primaryParts = source
      .split(path.delimiter)
      .flatMap((part) => part.split(','));

    for (const part of primaryParts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      // On Windows, also split POSIX-style colon-delimited absolute lists (e.g. /usr/share/fonts:/app/fonts)
      // without breaking Windows drive letters (e.g. C:\Windows\Fonts).
      const subParts =
        trimmed.startsWith('/') && trimmed.includes(':')
          ? trimmed.split(':')
          : [trimmed];
      for (const candidate of subParts) {
        const clean = candidate.trim();
        if (!clean) continue;
        resolved.add(validateFontPathEntry(clean));
      }
    }
  }

  return [...resolved];
}

function validateTypstBinaryPath(rawBin: string): string {
  const trimmed = rawBin.trim();
  if (!trimmed || ANY_CONTROL_CHAR_RE.test(trimmed) || trimmed.startsWith('-')) {
    throw new Error(
      `Invalid TYPST_BIN_PATH "${rawBin}": must be a non-empty binary name/path without control characters or leading "-".`,
    );
  }
  return trimmed;
}

function cleanTextField(value: unknown, maxLen = MAX_TEXT_FIELD_LEN): string {
  if (typeof value !== 'string') {
    return value == null ? '' : String(value).replace(UNSAFE_CONTROL_RE, '').slice(0, maxLen);
  }
  return value.replace(UNSAFE_CONTROL_RE, '').slice(0, maxLen);
}

function finiteNum(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function buildSanitizedTypstEnv(): NodeJS.ProcessEnv {
  const allowedKeys = [
    'PATH',
    'PATHEXT',
    'SYSTEMROOT',
    'WINDIR',
    'HOME',
    'USERPROFILE',
    'TMPDIR',
    'TEMP',
    'TMP',
    'LANG',
    'LC_ALL',
    'FONTCONFIG_FILE',
    'FONTCONFIG_PATH',
    'XDG_CACHE_HOME',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowedKeys) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return env;
}

/**
 * Normalizes a `PayslipRenderInput` so exact integer KHR values are NEVER
 * overwritten or back-multiplied from rounded USD values.
 */
export function normalizePayslipRenderInput(
  input: PayslipRenderInput,
): NormalizedPayslipRenderInput {
  const fx = Number.isFinite(input.nbcFxRate) && input.nbcFxRate > 0 ? input.nbcFxRate : 1;
  const exactKhr = (khr: number | undefined, usdFallback: number): number =>
    typeof khr === 'number' && Number.isFinite(khr)
      ? Math.round(khr)
      : Math.round(finiteNum(usdFallback) * fx);
  const exactUsd = (usd: number | undefined, khrVal: number): number =>
    typeof usd === 'number' && Number.isFinite(usd)
      ? Number(usd.toFixed(2))
      : Number((khrVal / fx).toFixed(2));

  const baseSalaryUsd = finiteNum(input.baseSalaryUsd);
  const baseSalaryKhr = exactKhr(input.baseSalaryKhr, baseSalaryUsd);
  const dayOtHours = finiteNum(input.dayOtHours);
  const dayOtPayUsd = finiteNum(input.dayOtPayUsd);
  const dayOtPayKhr = exactKhr(input.dayOtPayKhr, dayOtPayUsd);
  const nightOtHours = finiteNum(input.nightOtHours);
  const nightOtPayUsd = finiteNum(input.nightOtPayUsd);
  const nightOtPayKhr = exactKhr(input.nightOtPayKhr, nightOtPayUsd);
  const allowancesUsd = finiteNum(input.allowancesUsd);
  const allowancesKhr = exactKhr(input.allowancesKhr, allowancesUsd);
  const bonusKhr = exactKhr(input.bonusKhr, finiteNum(input.bonusUsd));
  const bonusUsd = exactUsd(input.bonusUsd, bonusKhr);

  const hasSplitSeniorityFdc =
    input.prakas443SeniorityKhr !== undefined ||
    input.fdcSeveranceKhr !== undefined ||
    input.prakas443SeniorityUsd !== undefined ||
    input.fdcSeveranceUsd !== undefined;

  const prakas443SeniorityUsd = hasSplitSeniorityFdc
    ? finiteNum(input.prakas443SeniorityUsd)
    : finiteNum(input.prakas443FdcUsd);
  const prakas443SeniorityKhr = exactKhr(input.prakas443SeniorityKhr, prakas443SeniorityUsd);
  const fdcSeveranceUsd = finiteNum(input.fdcSeveranceUsd);
  const fdcSeveranceKhr = exactKhr(input.fdcSeveranceKhr, fdcSeveranceUsd);

  const grossPayUsd = finiteNum(input.grossPayUsd);
  const grossPayKhr = Math.round(finiteNum(input.grossPayKhr));
  const totalEarningsKhr =
    typeof input.totalEarningsKhr === 'number' && Number.isFinite(input.totalEarningsKhr)
      ? Math.round(input.totalEarningsKhr)
      : grossPayKhr + prakas443SeniorityKhr + fdcSeveranceKhr;
  const totalEarningsUsd = exactUsd(
    input.totalEarningsUsd,
    totalEarningsKhr,
  );

  const nssfPensionEmployeeUsd = finiteNum(input.nssfPensionEmployeeUsd);
  const nssfPensionEmployeeKhr = exactKhr(
    input.nssfPensionEmployeeKhr,
    nssfPensionEmployeeUsd,
  );
  const gdtTosUsd = finiteNum(input.gdtTosUsd);
  const gdtTosKhr = Math.round(finiteNum(input.gdtTosKhr));
  const loanDeductionKhr = exactKhr(input.loanDeductionKhr, finiteNum(input.loanDeductionUsd));
  const loanDeductionUsd = exactUsd(input.loanDeductionUsd, loanDeductionKhr);
  const advanceDeductionKhr = exactKhr(
    input.advanceDeductionKhr,
    finiteNum(input.advanceDeductionUsd),
  );
  const advanceDeductionUsd = exactUsd(input.advanceDeductionUsd, advanceDeductionKhr);
  const totalDeductionsUsd = finiteNum(input.totalDeductionsUsd);
  const totalDeductionsKhr = Math.round(finiteNum(input.totalDeductionsKhr));

  const nssfEmploymentInjuryUsd = finiteNum(input.nssfEmploymentInjuryUsd);
  const nssfEmploymentInjuryKhr = exactKhr(
    input.nssfEmploymentInjuryKhr,
    nssfEmploymentInjuryUsd,
  );
  const nssfHealthCareUsd = finiteNum(input.nssfHealthCareUsd);
  const nssfHealthCareKhr = exactKhr(input.nssfHealthCareKhr, nssfHealthCareUsd);
  const nssfPensionEmployerKhr =
    typeof input.nssfPensionEmployerKhr === 'number' &&
    Number.isFinite(input.nssfPensionEmployerKhr)
      ? Math.round(input.nssfPensionEmployerKhr)
      : input.nssfPensionEmployerUsd !== undefined &&
          Number.isFinite(input.nssfPensionEmployerUsd)
        ? Math.round(input.nssfPensionEmployerUsd * fx)
        : nssfPensionEmployeeKhr;
  const nssfPensionEmployerUsd = exactUsd(
    input.nssfPensionEmployerUsd,
    nssfPensionEmployerKhr,
  );
  const fbtEmployerKhr = exactKhr(input.fbtEmployerKhr, finiteNum(input.fbtEmployerUsd));
  const fbtEmployerUsd = exactUsd(input.fbtEmployerUsd, fbtEmployerKhr);

  const totalEmployerContribKhr =
    typeof input.totalEmployerContribKhr === 'number' &&
    Number.isFinite(input.totalEmployerContribKhr)
      ? Math.round(input.totalEmployerContribKhr)
      : nssfEmploymentInjuryKhr +
        nssfHealthCareKhr +
        nssfPensionEmployerKhr +
        fbtEmployerKhr;
  const totalEmployerContribUsd = exactUsd(
    input.totalEmployerContribUsd,
    totalEmployerContribKhr,
  );

  return {
    companyNameKh: cleanTextField(input.companyNameKh),
    companyNameEn: cleanTextField(input.companyNameEn),
    employeeNameKh: cleanTextField(input.employeeNameKh),
    employeeNameEn: cleanTextField(input.employeeNameEn),
    employeeCode: cleanTextField(input.employeeCode, 64),
    department: cleanTextField(input.department, 128),
    position: cleanTextField(input.position, 128),
    contractType: cleanTextField(input.contractType, 64),
    payPeriod: cleanTextField(input.payPeriod, 32),
    payDate: cleanTextField(input.payDate, 32),
    payslipSeq: Math.max(0, Math.round(finiteNum(input.payslipSeq))),
    nbcFxRate: fx,
    baseSalaryUsd,
    baseSalaryKhr,
    dayOtHours,
    dayOtPayUsd,
    dayOtPayKhr,
    nightOtHours,
    nightOtPayUsd,
    nightOtPayKhr,
    allowancesUsd,
    allowancesKhr,
    bonusUsd,
    bonusKhr,
    prakas443SeniorityUsd: exactUsd(prakas443SeniorityUsd, prakas443SeniorityKhr),
    prakas443SeniorityKhr,
    fdcSeveranceUsd: exactUsd(fdcSeveranceUsd, fdcSeveranceKhr),
    fdcSeveranceKhr,
    grossPayUsd,
    grossPayKhr,
    totalEarningsUsd,
    totalEarningsKhr,
    nssfPensionEmployeeUsd,
    nssfPensionEmployeeKhr,
    gdtTosUsd,
    gdtTosKhr,
    loanDeductionUsd,
    loanDeductionKhr,
    advanceDeductionUsd,
    advanceDeductionKhr,
    totalDeductionsUsd,
    totalDeductionsKhr,
    nssfEmploymentInjuryUsd,
    nssfEmploymentInjuryKhr,
    nssfHealthCareUsd,
    nssfHealthCareKhr,
    nssfPensionEmployerUsd,
    nssfPensionEmployerKhr,
    fbtEmployerUsd,
    fbtEmployerKhr,
    totalEmployerContribUsd,
    totalEmployerContribKhr,
    netPayUsd: finiteNum(input.netPayUsd),
    netPayKhr: Math.round(finiteNum(input.netPayKhr)),
  };
}

function escapePdfText(input: string): string {
  // Keep PDF fallback strictly ASCII-safe for Type1 Helvetica encoding
  return input
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildMinimalFallbackPdf(data: NormalizedPayslipRenderInput): Buffer {
  const lines = [
    `NEXHR PAYSLIP (fallback-dev-pdf - Typst binary absent)`,
    `Company: ${data.companyNameEn}`,
    `Period: ${data.payPeriod} | Seq: #${data.payslipSeq} | Pay Date: ${data.payDate}`,
    `Employee: ${data.employeeNameEn} (${data.employeeCode})`,
    `Dept/Pos: ${data.department} / ${data.position} [${data.contractType}]`,
    `NBC FX Rate: 1 USD = ${data.nbcFxRate} KHR`,
    `--- 1. Earnings & Statutory Additions ---`,
    `Base Salary: $${data.baseSalaryUsd.toFixed(2)} (${data.baseSalaryKhr} KHR)`,
    `Day OT (05:00-22:00): ${data.dayOtHours}h = $${data.dayOtPayUsd.toFixed(2)} (${data.dayOtPayKhr} KHR)`,
    `Night OT (22:00-05:00): ${data.nightOtHours}h = $${data.nightOtPayUsd.toFixed(2)} (${data.nightOtPayKhr} KHR)`,
    `Bonus & Allowances: $${(data.allowancesUsd + data.bonusUsd).toFixed(2)} (${data.allowancesKhr + data.bonusKhr} KHR)`,
    `Prakas 443 Seniority: $${data.prakas443SeniorityUsd.toFixed(2)} (${data.prakas443SeniorityKhr} KHR) | FDC 5%: $${data.fdcSeveranceUsd.toFixed(2)} (${data.fdcSeveranceKhr} KHR)`,
    `Gross Pay: $${data.grossPayUsd.toFixed(2)} (${data.grossPayKhr} KHR) | Total Additions: $${data.totalEarningsUsd.toFixed(2)} (${data.totalEarningsKhr} KHR)`,
    `--- 2. Employee Deductions ---`,
    `NSSF Pension (EE 2.0%): $${data.nssfPensionEmployeeUsd.toFixed(2)} (${data.nssfPensionEmployeeKhr} KHR) | GDT ToS: $${data.gdtTosUsd.toFixed(2)} (${data.gdtTosKhr} KHR)`,
    `Loans: $${data.loanDeductionUsd.toFixed(2)} (${data.loanDeductionKhr} KHR) | Advances: $${data.advanceDeductionUsd.toFixed(2)} (${data.advanceDeductionKhr} KHR)`,
    `Total Employee Deductions: $${data.totalDeductionsUsd.toFixed(2)} (${data.totalDeductionsKhr} KHR)`,
    `--- 3. Employer Statutory Contributions ---`,
    `NSSF Injury (ER 0.8%): ${data.nssfEmploymentInjuryKhr} KHR | Health (ER 2.6%): ${data.nssfHealthCareKhr} KHR | Pension (ER 2.0%): ${data.nssfPensionEmployerKhr} KHR | FBT (ER 20%): ${data.fbtEmployerKhr} KHR`,
    `NET PAY: $${data.netPayUsd.toFixed(2)} | ${data.netPayKhr} KHR`,
  ];

  const textOps = lines
    .map((line, idx) => {
      const y = 790 - idx * 16;
      return `BT /F1 9 Tf 36 ${y} Td (${escapePdfText(line)}) Tj ET`;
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
  private readonly fontPaths: readonly string[];
  private readonly templatePath: string;
  private readonly execFileFn: TypstExecFileFn;
  private typstAvailableCache: boolean | null = null;

  constructor(
    @Optional()
    @Inject('TYPST_PAYSLIP_OPTIONS')
    options?: TypstPayslipOptions,
  ) {
    this.typstBin = validateTypstBinaryPath(
      options?.typstBin ??
        process.env.TYPST_BIN_PATH?.trim() ??
        process.env.TYPST_BIN?.trim() ??
        'typst',
    );
    this.fontPaths = options?.fontPaths
      ? options.fontPaths.map((entry) => validateFontPathEntry(entry))
      : resolveTypstFontPaths(process.env);
    this.execFileFn =
      options?.execFileFn ??
      ((file, args, opts) => execFileAsync(file, [...args], opts));
    this.templatePath = path.resolve(
      __dirname,
      'templates',
      'payslip-kh.typ',
    );
  }

  getConfiguredFontPaths(): readonly string[] {
    return this.fontPaths;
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
      await this.execFileFn(this.typstBin, ['--version'], {
        shell: false,
        timeout: 5000,
        killSignal: 'SIGKILL',
        windowsHide: true,
        maxBuffer: 256 * 1024,
        env: buildSanitizedTypstEnv(),
      });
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
    const normalized = normalizePayslipRenderInput(input);
    const hasTypst = await this.isTypstAvailable();
    if (!hasTypst) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          `FATAL TYPST ERROR: Typst binary "${this.typstBin}" is unavailable in production; refusing to emit fallback-dev-pdf.`,
        );
      }
      const buffer = buildMinimalFallbackPdf(normalized);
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
      await fs.writeFile(dataFile, JSON.stringify(normalized), 'utf8');

      const fontArgs = this.fontPaths.flatMap((dir) => ['--font-path', dir]);

      await this.execFileFn(
        this.typstBin,
        [
          'compile',
          '--root',
          workDir,
          ...fontArgs,
          '--input',
          'data=data.json',
          localTemplate,
          outputPdf,
        ],
        {
          shell: false,
          timeout: 15000,
          killSignal: 'SIGKILL',
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          env: buildSanitizedTypstEnv(),
        },
      );

      const buffer = await fs.readFile(outputPdf);
      return {
        buffer,
        renderer: 'typst',
        contentType: 'application/pdf',
        byteLength: buffer.byteLength,
      };
    } finally {
      try {
        await fs.rm(workDir, { recursive: true, force: true });
      } catch (cleanupErr) {
        const msg =
          cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        this.logger.warn(
          `Failed to clean up Typst temp dir "${workDir}": ${msg}`,
        );
      }
    }
  }
}
