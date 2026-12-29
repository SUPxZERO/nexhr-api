import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  TypstPayslipService,
  normalizePayslipRenderInput,
  resolveTypstFontPaths,
  type PayslipRenderInput,
  type TypstExecFileFn,
} from './typst-payslip.service';

const samplePayslip: PayslipRenderInput = {
  companyNameKh: 'សិប្បកម្ម ជេអិល',
  companyNameEn: 'JL Enterprise',
  employeeNameKh: 'សុខ ចាន់ថា',
  employeeNameEn: 'Sok Chantha',
  employeeCode: 'EMP-0042',
  department: 'Production',
  position: 'Line Supervisor',
  contractType: 'UDC',
  payPeriod: '2026-12',
  payDate: '2026-12-30',
  payslipSeq: 42,
  nbcFxRate: 4050,
  baseSalaryUsd: 400,
  baseSalaryKhr: 1620000,
  dayOtHours: 8,
  dayOtPayUsd: 24,
  dayOtPayKhr: 97200,
  nightOtHours: 4,
  nightOtPayUsd: 16,
  nightOtPayKhr: 64800,
  allowancesUsd: 35,
  allowancesKhr: 141750,
  bonusUsd: 0,
  bonusKhr: 0,
  prakas443SeniorityUsd: 0,
  prakas443SeniorityKhr: 0,
  fdcSeveranceUsd: 0,
  fdcSeveranceKhr: 0,
  grossPayUsd: 475,
  grossPayKhr: 1923750,
  nssfHealthCareUsd: 10.4,
  nssfHealthCareKhr: 31200,
  nssfEmploymentInjuryUsd: 3.2,
  nssfEmploymentInjuryKhr: 9600,
  nssfPensionEmployerUsd: 8,
  nssfPensionEmployerKhr: 24000,
  fbtEmployerUsd: 10,
  fbtEmployerKhr: 40500,
  nssfPensionEmployeeUsd: 8,
  nssfPensionEmployeeKhr: 24000,
  gdtTosUsd: 12.5,
  gdtTosKhr: 50625,
  loanDeductionUsd: 0,
  loanDeductionKhr: 0,
  advanceDeductionUsd: 2.07,
  advanceDeductionKhr: 8400,
  prakas443FdcUsd: 0,
  totalDeductionsUsd: 22.57,
  totalDeductionsKhr: 83025,
  netPayUsd: 454.5,
  netPayKhr: 1840700,
};

describe('TypstPayslipService', () => {
  it('renders a valid PDF buffer with renderer flag', async () => {
    const service = new TypstPayslipService();
    const result = await service.renderPayslip(samplePayslip);

    expect(['typst', 'fallback-dev-pdf']).toContain(result.renderer);
    expect(result.contentType).toBe('application/pdf');
    expect(result.byteLength).toBe(result.buffer.byteLength);
    expect(result.byteLength).toBeGreaterThan(100);

    const text = result.buffer.toString('utf8');
    expect(text.startsWith('%PDF-')).toBe(true);
    expect(text.trimEnd().endsWith('%%EOF')).toBe(true);

    if (result.renderer === 'fallback-dev-pdf') {
      expect(text).toContain('fallback-dev-pdf');
      expect(text).toContain('22:00-05:00');
      expect(text).toContain('NET PAY: $454.50 | 1840700 KHR');
      expect(text).toContain('FBT \\(ER 20%\\): 40500 KHR');
    }
  });

  it('preserves exact integer KHR values without back-multiplying rounded USD', () => {
    // $333.33 * 4050 = 1,349,986.50 -> 1,349,987 if back-multiplied, whereas exact KHR is 1,350,000
    const normalized = normalizePayslipRenderInput({
      ...samplePayslip,
      baseSalaryUsd: 333.33,
      baseSalaryKhr: 1350000,
      dayOtPayUsd: 17.31,
      dayOtPayKhr: 70096,
      prakas443SeniorityUsd: 227.92,
      prakas443SeniorityKhr: 923077,
      fdcSeveranceUsd: 207.41,
      fdcSeveranceKhr: 840000,
      advanceDeductionUsd: 49.38,
      advanceDeductionKhr: 200000,
      fbtEmployerUsd: 19.75,
      fbtEmployerKhr: 80000,
    });

    expect(normalized.baseSalaryKhr).toBe(1350000);
    expect(normalized.dayOtPayKhr).toBe(70096);
    expect(normalized.prakas443SeniorityKhr).toBe(923077);
    expect(normalized.fdcSeveranceKhr).toBe(840000);
    expect(normalized.advanceDeductionKhr).toBe(200000);
    expect(normalized.fbtEmployerKhr).toBe(80000);
  });

  it('sanitizes control chars, caps text length, and guards against NaN/Infinity values', () => {
    const normalized = normalizePayslipRenderInput({
      ...samplePayslip,
      employeeNameEn: `Sok\x00\x07\x1f${'A'.repeat(400)}`,
      dayOtHours: Number.NaN,
      bonusUsd: Number.POSITIVE_INFINITY,
      nbcFxRate: Number.NaN,
    });

    // eslint-disable-next-line no-control-regex
    expect(normalized.employeeNameEn).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/);
    expect(normalized.employeeNameEn.length).toBeLessThanOrEqual(240);
    expect(normalized.dayOtHours).toBe(0);
    expect(normalized.bonusUsd).toBe(0);
    expect(normalized.nbcFxRate).toBe(1);
  });

  it('parses and validates TYPST_FONT_PATHS / TYPST_FONT_PATH across delimiter and comma separators', () => {
    const dirA = path.join('usr', 'share', 'fonts');
    const dirB = path.join('opt', 'khmer-fonts');
    const dirC = path.join('app', 'fonts');

    const paths = resolveTypstFontPaths({
      TYPST_FONT_PATHS: `${dirA}${path.delimiter}${dirB},${dirA}`,
      TYPST_FONT_PATH: dirC,
    });
    expect(paths).toEqual([
      path.normalize(dirA),
      path.normalize(dirB),
      path.normalize(dirC),
    ]);

    // POSIX colon-delimited absolute lists also work cross-platform
    expect(
      resolveTypstFontPaths({
        TYPST_FONT_PATHS: '/usr/share/fonts:/app/fonts',
      }),
    ).toEqual([
      path.normalize('/usr/share/fonts'),
      path.normalize('/app/fonts'),
    ]);

    // Rejects path traversal, control chars, and CLI flag injection
    expect(() =>
      resolveTypstFontPaths({ TYPST_FONT_PATHS: '/usr/share/fonts,../etc' }),
    ).toThrow(/path traversal/i);
    expect(() =>
      resolveTypstFontPaths({ TYPST_FONT_PATH: '/usr/share/%2e%2e/etc' }),
    ).toThrow(/path traversal/i);
    expect(() =>
      resolveTypstFontPaths({ TYPST_FONT_PATH: '/usr/share/fonts\x00bad' }),
    ).toThrow(/control character/i);
    expect(() =>
      resolveTypstFontPaths({ TYPST_FONT_PATH: '--ignore-system-fonts' }),
    ).toThrow(/flag injection/i);
  });

  it('wires --font-path flags, shell: false, sanitized env, timeout, and temp dir cleanup into typst compile', async () => {
    const prevSecret = process.env.PII_ENCRYPTION_KEY;
    const prevDbUrl = process.env.DATABASE_URL;
    process.env.PII_ENCRYPTION_KEY = 'super-secret-pii-key-should-not-leak';
    process.env.DATABASE_URL = 'postgresql://nexhr_app:secret@localhost:5432/db';

    let capturedWorkDir = '';
    const execFileSpy = vi.fn<TypstExecFileFn>(async (_bin, args, opts) => {
      if (args[0] === '--version') {
        expect(opts.shell).toBe(false);
        expect(opts.timeout).toBe(5000);
        expect(opts.env?.PII_ENCRYPTION_KEY).toBeUndefined();
        expect(opts.env?.DATABASE_URL).toBeUndefined();
        return { stdout: 'typst 0.13.1', stderr: '' };
      }

      expect(opts.shell).toBe(false);
      expect(opts.timeout).toBe(15000);
      expect(opts.killSignal).toBe('SIGKILL');
      expect(opts.env?.PII_ENCRYPTION_KEY).toBeUndefined();
      expect(opts.env?.DATABASE_URL).toBeUndefined();

      const rootIdx = args.indexOf('--root');
      capturedWorkDir = args[rootIdx + 1];
      const outputPdf = args[args.length - 1];
      await writeFile(outputPdf, Buffer.from('%PDF-1.4\nMOCK-TYPST\n%%EOF'));
      return { stdout: '', stderr: '' };
    });

    try {
      const service = new TypstPayslipService({
        typstBin: 'typst',
        fontPaths: ['/usr/share/fonts', '/app/fonts'],
        execFileFn: execFileSpy,
      });

      const rendered = await service.renderPayslip(samplePayslip);
      expect(rendered.renderer).toBe('typst');
      expect(rendered.buffer.toString('utf8')).toContain('MOCK-TYPST');

      const compileCall = execFileSpy.mock.calls.find(
        (call) => call[1][0] === 'compile',
      );
      expect(compileCall).toBeDefined();
      const compileArgs = compileCall![1];
      const fontFlagPairs: string[] = [];
      for (let i = 0; i < compileArgs.length; i += 1) {
        if (compileArgs[i] === '--font-path') {
          fontFlagPairs.push(compileArgs[i + 1]);
        }
      }
      expect(fontFlagPairs).toEqual([
        path.normalize('/usr/share/fonts'),
        path.normalize('/app/fonts'),
      ]);

      // Temp workDir MUST be cleaned up in finally
      expect(capturedWorkDir).not.toBe('');
      expect(existsSync(capturedWorkDir)).toBe(false);

      // Temp workDir MUST ALSO be cleaned up when typst compile fails
      let failedWorkDir = '';
      const failingExec = vi.fn<TypstExecFileFn>(async (_bin, args) => {
        if (args[0] === '--version') {
          return { stdout: 'typst 0.13.1', stderr: '' };
        }
        failedWorkDir = args[args.indexOf('--root') + 1];
        throw new Error('typst compile crashed');
      });
      const failingService = new TypstPayslipService({
        typstBin: 'typst',
        fontPaths: ['/usr/share/fonts'],
        execFileFn: failingExec,
      });
      await expect(failingService.renderPayslip(samplePayslip)).rejects.toThrow(
        /typst compile crashed/,
      );
      expect(failedWorkDir).not.toBe('');
      expect(existsSync(failedWorkDir)).toBe(false);
    } finally {
      if (prevSecret === undefined) delete process.env.PII_ENCRYPTION_KEY;
      else process.env.PII_ENCRYPTION_KEY = prevSecret;
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
    }
  });
});
