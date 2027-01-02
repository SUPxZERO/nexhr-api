import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { execFile, type ExecFileOptions } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import {
  buildMinimalPayslipFallbackPdf,
  normalizePayslipRenderInput,
  type NormalizedPayslipRenderInput,
  type PayslipRenderInput,
} from './payslip-normalize.util';

export {
  normalizePayslipRenderInput,
  type NormalizedPayslipRenderInput,
  type PayslipRenderInput,
};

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

export interface PayslipRenderResult {
  readonly buffer: Buffer;
  readonly renderer: 'typst' | 'fallback-dev-pdf';
  readonly contentType: 'application/pdf';
  readonly byteLength: number;
}

// eslint-disable-next-line no-control-regex
const ANY_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function validateFontPathEntry(rawEntry: string): string {
  if (ANY_CONTROL_CHAR_RE.test(rawEntry)) {
    throw new Error('Invalid Typst font path: control character or null byte detected.');
  }
  const trimmed = rawEntry.trim();
  if (!trimmed) throw new Error('Invalid Typst font path: empty path entry.');
  if (trimmed.startsWith('-')) {
    throw new Error(
      `Invalid Typst font path "${trimmed}": leading "-" is forbidden to prevent CLI flag injection.`,
    );
  }
  for (const segment of trimmed.split(/[\\/]/)) {
    const lower = segment.toLowerCase();
    if (segment === '..' || lower === '%2e%2e' || lower === '.%2e' || lower === '%2e.') {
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
      throw new Error('Invalid TYPST_FONT_PATH(S): control character or null byte detected.');
    }
    const primaryParts = source
      .split(path.delimiter)
      .flatMap((part) => part.split(','));

    for (const part of primaryParts) {
      const trimmed = part.trim();
      if (!trimmed) continue;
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

function buildSanitizedTypstEnv(): NodeJS.ProcessEnv {
  const allowedKeys = [
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'HOME', 'USERPROFILE',
    'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL',
    'FONTCONFIG_FILE', 'FONTCONFIG_PATH', 'XDG_CACHE_HOME',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowedKeys) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

/**
 * Khmer-ready Typst payslip PDF renderer.
 * Invokes `typst compile` via `child_process.execFile` (zero shell interpolation)
 * when the `typst` binary is installed; falls back to a valid minimal PDF marked
 * with `renderer: 'fallback-dev-pdf'` on hosts without Typst.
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
    this.templatePath = path.resolve(__dirname, 'templates', 'payslip-kh.typ');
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
    if (this.typstAvailableCache !== null) return this.typstAvailableCache;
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
      const buffer = buildMinimalPayslipFallbackPdf(normalized);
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
        const msg = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
        this.logger.warn(`Failed to clean up Typst temp dir "${workDir}": ${msg}`);
      }
    }
  }
}
