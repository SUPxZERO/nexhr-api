import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import type {
  DocumentPreviewPayload,
  DocumentTemplateRenderSpec,
  DocumentTemplateTypeKey,
  MergeTokenContext,
  TemplateBinaryAssets,
  TemplateCompileResult,
} from './document-template.types';
import {
  resolveTypstFontPaths,
  type TypstExecFileFn,
} from './typst-payslip.service';
import {
  buildDocumentPreviewPayload,
  buildFallbackPdfBuffer,
} from './typst-preview.util';

const execFileAsync = promisify(execFile);

export const DEFAULT_TEMPLATE_COMPILE_TIMEOUT_MS = 8000;
const MAX_RASTER_ASSET_BYTES = 2 * 1024 * 1024;
// eslint-disable-next-line no-control-regex
const ANY_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export interface TypstTemplateCompilerOptions {
  readonly typstBin?: string;
  readonly fontPaths?: readonly string[];
  readonly execFileFn?: TypstExecFileFn;
  readonly compileTimeoutMs?: number;
}

const TEMPLATE_FILES: Readonly<Record<DocumentTemplateTypeKey, string>> = {
  PAYSLIP: 'payslip-kh.typ',
  CONTRACT_FDC: 'contract-kh.typ',
  CONTRACT_UDC: 'contract-kh.typ',
  OFFER_LETTER: 'offer-letter-kh.typ',
  WARNING_LETTER: 'warning-letter-kh.typ',
  EMPLOYMENT_CERTIFICATE: 'certificate-kh.typ',
  LEAVE_OT_SLIP: 'leave-ot-slip-kh.typ',
};

function detectSafeRasterExtension(bytes: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.length > MAX_RASTER_ASSET_BYTES) {
    return null;
  }
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  if (
    bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
    bytes.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const keys = [
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'HOME', 'USERPROFILE',
    'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL',
    'FONTCONFIG_FILE', 'FONTCONFIG_PATH', 'XDG_CACHE_HOME',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const k of keys) {
    if (process.env[k] !== undefined) env[k] = process.env[k];
  }
  return env;
}

/**
 * Parameterized, sandboxed Typst template compiler & split-screen preview generator.
 * Security invariant: users NEVER edit raw `.typ` source; all user text passes through
 * sanitized JSON (`sys.inputs.data`) inside an isolated temp `--root workDir` with
 * an 8000ms kill timeout and guaranteed `finally` cleanup.
 */
@Injectable()
export class TypstTemplateCompilerService {
  private readonly logger = new Logger(TypstTemplateCompilerService.name);
  private readonly typstBin: string;
  private readonly fontPaths: readonly string[];
  private readonly templatesDir: string;
  private readonly execFileFn: TypstExecFileFn;
  private readonly compileTimeoutMs: number;
  private typstAvailableCache: boolean | null = null;

  constructor(
    @Optional()
    @Inject('TYPST_TEMPLATE_COMPILER_OPTIONS')
    options?: TypstTemplateCompilerOptions,
  ) {
    const rawBin = (
      options?.typstBin ??
      process.env.TYPST_BIN_PATH?.trim() ??
      process.env.TYPST_BIN?.trim() ??
      'typst'
    ).trim();
    if (!rawBin || ANY_CONTROL_CHAR_RE.test(rawBin) || rawBin.startsWith('-')) {
      throw new Error(`Invalid Typst binary path "${rawBin}".`);
    }
    this.typstBin = rawBin;
    this.fontPaths = options?.fontPaths
      ? [...options.fontPaths]
      : resolveTypstFontPaths(process.env);
    this.execFileFn =
      options?.execFileFn ??
      ((file, args, opts) => execFileAsync(file, [...args], opts));
    this.compileTimeoutMs =
      options?.compileTimeoutMs ?? DEFAULT_TEMPLATE_COMPILE_TIMEOUT_MS;
    this.templatesDir = path.resolve(__dirname, 'templates');
  }

  async isTypstAvailable(): Promise<boolean> {
    if (this.typstAvailableCache !== null) return this.typstAvailableCache;
    try {
      await this.execFileFn(this.typstBin, ['--version'], {
        shell: false,
        timeout: 4000,
        killSignal: 'SIGKILL',
        windowsHide: true,
        maxBuffer: 256 * 1024,
        env: buildSanitizedEnv(),
      });
      this.typstAvailableCache = true;
    } catch {
      this.typstAvailableCache = false;
    }
    return this.typstAvailableCache;
  }

  buildPreviewPayload(
    spec: DocumentTemplateRenderSpec,
    sampleOverride?: MergeTokenContext,
  ): DocumentPreviewPayload {
    return buildDocumentPreviewPayload(spec, sampleOverride);
  }

  async compileDocumentPdf(
    spec: DocumentTemplateRenderSpec,
    assets?: TemplateBinaryAssets,
  ): Promise<TemplateCompileResult> {
    const preview = this.buildPreviewPayload(spec);
    const hasTypst = await this.isTypstAvailable();

    if (!hasTypst) {
      if (process.env.NODE_ENV === 'production') {
        throw new Error(
          `FATAL TYPST ERROR: Typst binary "${this.typstBin}" is unavailable in production.`,
        );
      }
      const lines = [
        `NEXHR ${spec.docType} [${spec.layoutPreset}] (fallback-dev-pdf)`,
        `Company: ${preview.header.companyNameEn}${preview.header.branchSuffix ? ` - ${preview.header.branchSuffix}` : ''}`,
        `Ref: ${preview.header.referenceNo} | Date: ${preview.header.issueDate} | Paper: ${preview.config.paperSize}`,
        `Employee: ${preview.resolvedTokens['employee.fullNameEn']} (${preview.resolvedTokens['employee.code']})`,
        ...preview.blocks.map((b) => `${b.headingEn}: ${b.bodyEn.slice(0, 96)}`),
        preview.verificationQrPayload ? `Verify: ${preview.verificationQrPayload}` : '',
      ].filter(Boolean);
      const buffer = buildFallbackPdfBuffer(lines);
      return {
        buffer,
        renderer: 'fallback-dev-pdf',
        contentType: 'application/pdf',
        byteLength: buffer.byteLength,
        docType: spec.docType,
        layoutPreset: spec.layoutPreset,
      };
    }

    const workDir = await fs.mkdtemp(path.join(tmpdir(), 'nexhr-typst-doc-'));
    try {
      let logoFile: string | null = null;
      if (assets?.logoBytes) {
        const ext = detectSafeRasterExtension(assets.logoBytes);
        if (!ext) {
          throw new Error(
            'Invalid logo binary: only PNG, JPEG, or WebP raster images <= 2MB are allowed.',
          );
        }
        logoFile = `logo.${ext}`;
        await fs.writeFile(path.join(workDir, logoFile), assets.logoBytes);
      }

      let stampFile: string | null = null;
      if (preview.config.showCompanyStamp && assets?.stampBytes) {
        const ext = detectSafeRasterExtension(assets.stampBytes);
        if (!ext) {
          throw new Error(
            'Invalid stamp binary: only PNG, JPEG, or WebP raster images <= 2MB are allowed.',
          );
        }
        stampFile = `stamp.${ext}`;
        await fs.writeFile(path.join(workDir, stampFile), assets.stampBytes);
      }

      const templateFile = TEMPLATE_FILES[spec.docType];
      const letterheadSrc = await fs.readFile(path.join(this.templatesDir, '_letterhead.typ'), 'utf8');
      const templateSrc = await fs.readFile(path.join(this.templatesDir, templateFile), 'utf8');

      await fs.writeFile(path.join(workDir, '_letterhead.typ'), letterheadSrc, 'utf8');
      const localTemplate = path.join(workDir, templateFile);
      await fs.writeFile(localTemplate, templateSrc, 'utf8');

      const dataPayload = {
        ...(spec.payslipData ?? {}),
        docType: spec.docType,
        layoutPreset: spec.layoutPreset,
        accentHex: preview.accentHex,
        config: preview.config,
        header: { ...preview.header, logoFile, stampFile },
        tokens: preview.resolvedTokens,
        blocks: preview.blocks,
        signatures: preview.signatures,
        footerNoteEn: preview.footerNoteEn,
        footerNoteKh: preview.footerNoteKh,
        verificationQrPayload: preview.verificationQrPayload,
        maskedBankAccount: spec.maskedBankAccount ?? null,
        ytdLeaveBalanceDays: spec.ytdLeaveBalanceDays ?? null,
        itemizedEarnings: spec.itemizedEarnings ?? [],
        itemizedDeductions: spec.itemizedDeductions ?? [],
        leaveOtData: spec.leaveOtData ?? {},
        warningData: spec.warningData ?? {},
      };

      const dataFile = path.join(workDir, 'data.json');
      const outputPdf = path.join(workDir, 'output.pdf');
      await fs.writeFile(dataFile, JSON.stringify(dataPayload), 'utf8');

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
          timeout: this.compileTimeoutMs,
          killSignal: 'SIGKILL',
          windowsHide: true,
          maxBuffer: 1024 * 1024,
          env: buildSanitizedEnv(),
        },
      );

      const buffer = await fs.readFile(outputPdf);
      return {
        buffer,
        renderer: 'typst',
        contentType: 'application/pdf',
        byteLength: buffer.byteLength,
        docType: spec.docType,
        layoutPreset: spec.layoutPreset,
      };
    } finally {
      try {
        await fs.rm(workDir, { recursive: true, force: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(`Failed to clean up Typst temp dir "${workDir}": ${msg}`);
      }
    }
  }
}
