import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as mammoth from 'mammoth';

const execFileAsync = promisify(execFile);

export const CV_OCR_RUNNER = Symbol('CV_OCR_RUNNER');

export type CvOcrRunner = (
  buffer: Buffer,
  languages: readonly string[],
) => Promise<string>;

export type SupportedCvMimeType =
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'text/plain'
  | 'text/markdown';

export type CvSectionKey =
  | 'SUMMARY'
  | 'EXPERIENCE'
  | 'EDUCATION'
  | 'SKILLS'
  | 'LANGUAGES'
  | 'CONTACT'
  | 'OTHER';

export interface MagicByteCheckResult {
  valid: boolean;
  detectedMime: SupportedCvMimeType | 'UNKNOWN';
  reason: string;
}

export interface OcrFallbackDecision {
  trigger: boolean;
  charsPerPage: number;
  thresholdCharsPerPage: number;
  engine: 'tesseract-wasm-local';
  ocrLanguages: readonly ['eng', 'khm'];
  marginalCostUsd: 0;
}

export interface LocalParserPipelineConfig {
  queueName: 'cv-eval-local';
  concurrency: 8;
  maxFileSizeBytes: number;
  ocrThresholdCharsPerPage: number;
  maxOcrWorkers: 2;
  maxPdfRasterPages: 3;
  pdfRasterDpi: 200;
  bakedLanguages: readonly ['eng', 'khm'];
  externalApiCallsAllowed: false;
  marginalCostUsd: 0;
}

export interface ParseCvInput {
  fileName: string;
  headerBytes?: Uint8Array;
  extractedText: string;
  pageCount?: number;
}

export interface ParsedCvDocument {
  fileName: string;
  mimeType: SupportedCvMimeType | 'UNKNOWN';
  magicByteValid: boolean;
  pageCount: number;
  charsPerPage: number;
  usedOcr: boolean;
  ocrLanguages: readonly ['eng', 'khm'] | readonly [];
  rawText: string;
  sections: Record<CvSectionKey, string>;
  engine: 'LOCAL_ZERO_COST';
  marginalCostUsd: 0;
  processingMs: number;
}

interface UnpdfModule {
  extractText: (
    source: Uint8Array,
    options?: { mergePages?: boolean },
  ) => Promise<{ totalPages: number; text: string | string[] }>;
}

const ALLOWED_MIME_TYPES = new Set<string>([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'text/markdown',
]);

const IMAGE_MIME_TYPES = new Set<SupportedCvMimeType>([
  'image/png',
  'image/jpeg',
  'image/webp',
]);

const EXTENSION_MIME_MAP: Record<string, SupportedCvMimeType> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
};

export const LOCAL_CV_PARSER_CONFIG: LocalParserPipelineConfig = {
  queueName: 'cv-eval-local',
  concurrency: 8,
  maxFileSizeBytes: 10 * 1024 * 1024, // 10 MB cap
  ocrThresholdCharsPerPage: 30,
  maxOcrWorkers: 2,
  maxPdfRasterPages: 3,
  pdfRasterDpi: 200,
  bakedLanguages: ['eng', 'khm'],
  externalApiCallsAllowed: false,
  marginalCostUsd: 0,
};

/**
 * Bilingual EN/FR/KM section header patterns.
 * Uses explicit end-of-header lookahead `(?=$|[\s:：៖\-–—])` instead of `\b`
 * because JS RegExp `\b` treats Khmer Unicode `[\u1780-\u17FF]` as `\W` and never matches at end-of-line.
 */
const SECTION_PATTERNS: ReadonlyArray<{ key: CvSectionKey; pattern: RegExp }> = [
  {
    key: 'SUMMARY',
    pattern: /^(?:summary|profile|objective|résumé|profil|សង្ខេប)(?=$|[\s:：៖\-–—])/i,
  },
  {
    key: 'EXPERIENCE',
    pattern:
      /^(?:experience|work history|employment|expérience|បទពិសោធន៍(?:ការងារ)?)(?=$|[\s:：៖\-–—])/i,
  },
  {
    key: 'EDUCATION',
    pattern:
      /^(?:education|academic|qualifications|formation|ការអប់រំ)(?=$|[\s:：៖\-–—])/i,
  },
  {
    key: 'SKILLS',
    pattern:
      /^(?:skills|competencies|technical skills|compétences|ជំនាញ)(?=$|[\s:：៖\-–—])/i,
  },
  {
    key: 'LANGUAGES',
    pattern: /^(?:languages|langues|ភាសា)(?=$|[\s:：៖\-–—])/i,
  },
  {
    key: 'CONTACT',
    pattern: /^(?:contact|coordonnées|ទំនាក់ទំនង)(?=$|[\s:：៖\-–—])/i,
  },
];

export const PDF_OCR_FALLBACK_MIN_CHARS = 50;

export const MAX_DOCX_ZIP_ENTRIES = 500;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_DOCX_COMPRESSION_RATIO = 100;
export const MAX_PDF_PAGES = 100;
export const MAX_RASTER_PAGE_BYTES = 20 * 1024 * 1024; // 20 MB per rasterized page
export const MAX_EXTRACTED_TEXT_CHARS = 500_000;

const SAFE_EXEC_ENV_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LD_LIBRARY_PATH',
  'FONTCONFIG_PATH',
] as const;

export function buildSanitizedExecEnv(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const sanitized: NodeJS.ProcessEnv = {};
  for (const key of SAFE_EXEC_ENV_KEYS) {
    const val = source[key];
    if (typeof val === 'string' && val.length > 0) {
      sanitized[key] = val;
    }
  }
  return sanitized;
}

/**
 * Pure stdlib ZIP End-of-Central-Directory + Central Directory validator for DOCX uploads.
 * Protects `mammoth` / `jszip` against zip bombs, excessive entry counts, encrypted entries,
 * path traversal entry names, and arbitrary non-OOXML `.zip` archives renamed to `.docx`.
 */
export function inspectDocxZipSafety(buffer: Buffer): void {
  const minEocdSize = 22;
  if (buffer.length < minEocdSize) {
    throw new BadRequestException('Invalid DOCX archive: file is truncated.');
  }

  // Locate EOCD signature (0x06054b50) searching backwards within max comment length (65535 + 22)
  const searchStart = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - minEocdSize; i >= searchStart; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }

  if (eocdOffset < 0) {
    throw new BadRequestException(
      'Invalid DOCX archive: missing ZIP end-of-central-directory record.',
    );
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdDiskNumber = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (diskNumber !== 0 || cdDiskNumber !== 0 || diskEntries !== totalEntries) {
    throw new BadRequestException(
      'Unsupported DOCX archive: multi-disk or inconsistent ZIP archives are rejected.',
    );
  }
  if (totalEntries === 0 || totalEntries === 0xffff) {
    throw new BadRequestException(
      'Unsupported or empty DOCX archive (ZIP64 or zero entries).',
    );
  }
  if (totalEntries > MAX_DOCX_ZIP_ENTRIES) {
    throw new PayloadTooLargeException(
      `DOCX archive exceeds maximum allowed entry count (${MAX_DOCX_ZIP_ENTRIES}).`,
    );
  }
  if (cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new BadRequestException(
      'Unsupported DOCX archive: ZIP64 central directory is rejected.',
    );
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new BadRequestException(
      'Invalid DOCX archive: central directory extends beyond archive bounds.',
    );
  }

  let offset = cdOffset;
  let totalUncompressed = 0;
  let totalCompressed = 0;
  let hasContentTypes = false;
  let hasWordDocument = false;

  for (let i = 0; i < totalEntries; i += 1) {
    if (offset + 46 > eocdOffset) {
      throw new BadRequestException(
        'Invalid DOCX archive: truncated central directory entry.',
      );
    }
    const sig = buffer.readUInt32LE(offset);
    if (sig !== 0x02014b50) {
      throw new BadRequestException(
        'Invalid DOCX archive: malformed central directory header.',
      );
    }

    const flags = buffer.readUInt16LE(offset + 8);
    if ((flags & 0x01) !== 0) {
      throw new BadRequestException(
        'Unsupported DOCX archive: encrypted entries are rejected.',
      );
    }

    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const fileNameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);

    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw new BadRequestException(
        'Unsupported DOCX archive: ZIP64 entry sizes are rejected.',
      );
    }

    const nameStart = offset + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > eocdOffset) {
      throw new BadRequestException(
        'Invalid DOCX archive: entry filename exceeds archive bounds.',
      );
    }

    const entryName = buffer.toString('utf8', nameStart, nameEnd);
    if (
      entryName.includes('\0') ||
      entryName.startsWith('/') ||
      entryName.startsWith('\\') ||
      entryName.includes('\\') ||
      entryName.split('/').includes('..')
    ) {
      throw new BadRequestException(
        'Invalid DOCX archive: unsafe entry path detected.',
      );
    }

    if (entryName === '[Content_Types].xml') {
      hasContentTypes = true;
    } else if (entryName === 'word/document.xml') {
      hasWordDocument = true;
    }

    if (uncompressedSize > 0 && compressedSize === 0) {
      throw new PayloadTooLargeException(
        'Rejected suspicious DOCX archive: invalid zero compressed size.',
      );
    }
    if (
      uncompressedSize > 1024 * 1024 &&
      uncompressedSize / Math.max(1, compressedSize) > MAX_DOCX_COMPRESSION_RATIO
    ) {
      throw new PayloadTooLargeException(
        `Rejected DOCX archive: entry exceeds ${MAX_DOCX_COMPRESSION_RATIO}:1 decompression ratio limit.`,
      );
    }

    totalCompressed += compressedSize;
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw new PayloadTooLargeException(
        `DOCX archive exceeds maximum allowed uncompressed size (${MAX_DOCX_UNCOMPRESSED_BYTES} bytes).`,
      );
    }

    offset = nameEnd + extraLen + commentLen;
  }

  if (
    totalUncompressed > 1024 * 1024 &&
    totalUncompressed / Math.max(1, totalCompressed) > MAX_DOCX_COMPRESSION_RATIO
  ) {
    throw new PayloadTooLargeException(
      `Rejected DOCX archive: total archive exceeds ${MAX_DOCX_COMPRESSION_RATIO}:1 decompression ratio limit.`,
    );
  }

  if (!hasContentTypes || !hasWordDocument) {
    throw new BadRequestException(
      'Invalid DOCX archive: missing required OOXML document entries ([Content_Types].xml and word/document.xml).',
    );
  }
}

export interface TesseractWorkerOptionsLike {
  langPath?: string;
  cachePath?: string;
  cacheMethod?: string;
  gzip?: boolean;
}

export interface TesseractWorkerLike {
  recognize: (image: Buffer) => Promise<{ data?: { text?: string } }>;
  terminate: () => Promise<unknown>;
}

export interface TesseractModuleLike {
  createWorker: (
    langs?: string | string[],
    oem?: number,
    options?: TesseractWorkerOptionsLike,
  ) => Promise<TesseractWorkerLike>;
}

export type PdfExecFileFn = (
  file: string,
  args: readonly string[],
  options?: {
    timeout?: number;
    maxBuffer?: number;
    shell?: boolean;
    env?: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;

// ESM-safe dynamic import so CommonJS TypeScript compiles cleanly without downgrading to require().
const importEsmModule = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<unknown>;

const STRICT_UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

function getFileExtension(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  return lastDot >= 0 ? lower.slice(lastDot) : '';
}

function normalizeHeaderLine(raw: string): string {
  return raw.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

function isStrictPlainUtf8Text(bytes: Uint8Array): boolean {
  if (bytes.length === 0) {
    return false;
  }
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0x00) {
      return false;
    }
    // Reject binary control characters other than TAB (0x09), LF (0x0A), CR (0x0D)
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
      return false;
    }
  }
  try {
    STRICT_UTF8_DECODER.decode(bytes);
    return true;
  } catch {
    return false;
  }
}

function extractPageSortNumber(fileName: string): number {
  const match = fileName.match(/(\d+)\.png$/i);
  return match ? Number.parseInt(match[1], 10) : Number.MAX_SAFE_INTEGER;
}

@Injectable()
export class ZeroCostParserOcrService implements OnModuleDestroy {
  private readonly logger = new Logger(ZeroCostParserOcrService.name);
  private unpdfPromise: Promise<UnpdfModule> | null = null;
  private tesseractPromise: Promise<TesseractModuleLike> | null = null;

  private readonly idleWorkers: TesseractWorkerLike[] = [];
  private totalWorkers = 0;
  private readonly workerWaitQueue: Array<{
    resolve: (worker: TesseractWorkerLike) => void;
    reject: (err: unknown) => void;
  }> = [];

  private pdfExecFile: PdfExecFileFn = (file, args, options) =>
    execFileAsync(file, [...args], options);

  constructor(
    @Optional()
    @Inject(CV_OCR_RUNNER)
    private readonly ocrRunner?: CvOcrRunner,
  ) {}

  async onModuleDestroy(): Promise<void> {
    while (this.workerWaitQueue.length > 0) {
      const waiter = this.workerWaitQueue.shift();
      waiter?.reject(new Error('ZeroCostParserOcrService shutting down.'));
    }
    const workers = this.idleWorkers.splice(0, this.idleWorkers.length);
    this.totalWorkers = Math.max(0, this.totalWorkers - workers.length);
    await Promise.allSettled(workers.map((w) => w.terminate()));
  }

  private loadUnpdf(): Promise<UnpdfModule> {
    if (!this.unpdfPromise) {
      this.unpdfPromise = importEsmModule('unpdf') as Promise<UnpdfModule>;
    }
    return this.unpdfPromise;
  }

  private loadTesseract(): Promise<TesseractModuleLike> {
    if (!this.tesseractPromise) {
      this.tesseractPromise = importEsmModule(
        'tesseract.js',
      ) as Promise<TesseractModuleLike>;
    }
    return this.tesseractPromise;
  }

  private resolveWorkerOptions(): TesseractWorkerOptionsLike {
    const envLangPath = process.env.TESSERACT_LANG_PATH?.trim();
    const candidatePath = envLangPath || '/app/tessdata';
    if (candidatePath && existsSync(candidatePath)) {
      return {
        langPath: candidatePath,
        gzip: true,
        cachePath: os.tmpdir(),
        cacheMethod: 'readOnly',
      };
    }
    return {
      gzip: true,
      cachePath: os.tmpdir(),
    };
  }

  private async acquireOcrWorker(): Promise<TesseractWorkerLike> {
    const idle = this.idleWorkers.pop();
    if (idle) {
      return idle;
    }

    if (this.totalWorkers < LOCAL_CV_PARSER_CONFIG.maxOcrWorkers) {
      this.totalWorkers += 1;
      try {
        const tesseract = await this.loadTesseract();
        const options = this.resolveWorkerOptions();
        return await tesseract.createWorker(
          [...LOCAL_CV_PARSER_CONFIG.bakedLanguages],
          1, // OEM.LSTM_ONLY
          options,
        );
      } catch (err) {
        this.totalWorkers = Math.max(0, this.totalWorkers - 1);
        throw err;
      }
    }

    return new Promise<TesseractWorkerLike>((resolve, reject) => {
      this.workerWaitQueue.push({ resolve, reject });
    });
  }

  private async releaseOcrWorker(
    worker: TesseractWorkerLike,
    discard = false,
  ): Promise<void> {
    if (discard) {
      this.totalWorkers = Math.max(0, this.totalWorkers - 1);
      await worker.terminate().catch(() => undefined);
      if (
        this.workerWaitQueue.length > 0 &&
        this.totalWorkers < LOCAL_CV_PARSER_CONFIG.maxOcrWorkers
      ) {
        const nextWaiter = this.workerWaitQueue.shift();
        if (nextWaiter) {
          this.acquireOcrWorker().then(nextWaiter.resolve, nextWaiter.reject);
        }
      }
      return;
    }

    const waiter = this.workerWaitQueue.shift();
    if (waiter) {
      waiter.resolve(worker);
      return;
    }

    this.idleWorkers.push(worker);
  }

  /**
   * Executes bilingual local OCR (`eng+khm`) on a single raster image buffer
   * (PNG, JPEG, or WebP) using the bounded (max 2) reusable `tesseract.js` worker pool.
   */
  async runLocalOcr(imageBuffer: Buffer): Promise<string> {
    if (this.ocrRunner) {
      return this.ocrRunner(imageBuffer, LOCAL_CV_PARSER_CONFIG.bakedLanguages);
    }

    const worker = await this.acquireOcrWorker();
    let failed = false;
    try {
      const result = await worker.recognize(imageBuffer);
      return result?.data?.text ?? '';
    } catch (err) {
      failed = true;
      throw err;
    } finally {
      await this.releaseOcrWorker(worker, failed);
    }
  }

  /**
   * Rasterizes up to the first `maxPages` (default 3) of a low-text/scanned PDF to 200-DPI PNG
   * buffers using `pdftoppm -png -r 200`. Always cleans up its temporary directory in `finally`.
   * If `pdftoppm` is unavailable on a non-Docker dev host (`ENOENT`), logs a warning and returns `[]`.
   */
  async rasterizePdfToPngPages(
    pdfBuffer: Buffer,
    maxPages: number = LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages,
  ): Promise<Buffer[]> {
    const safeMaxPages = Number.isFinite(maxPages)
      ? maxPages
      : LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages;
    const boundedPages = Math.max(
      1,
      Math.min(LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages, Math.floor(safeMaxPages)),
    );
    const tempDir = await mkdtemp(join(os.tmpdir(), 'nexhr-pdf-ocr-'));
    const inputPdfPath = join(tempDir, 'input.pdf');
    const outputPrefix = join(tempDir, 'page');

    try {
      await writeFile(inputPdfPath, pdfBuffer);
      await this.pdfExecFile(
        'pdftoppm',
        [
          '-png',
          '-r',
          String(LOCAL_CV_PARSER_CONFIG.pdfRasterDpi),
          '-f',
          '1',
          '-l',
          String(boundedPages),
          inputPdfPath,
          outputPrefix,
        ],
        {
          timeout: 30_000,
          maxBuffer: 4 * 1024 * 1024,
          shell: false,
          env: buildSanitizedExecEnv(),
        },
      );

      const files = (await readdir(tempDir))
        .filter((f) => /^page.*\.png$/i.test(f))
        .sort((a, b) => extractPageSortNumber(a) - extractPageSortNumber(b))
        .slice(0, boundedPages);

      const pageBuffers: Buffer[] = [];
      for (const file of files) {
        const pagePath = join(tempDir, file);
        const info = await stat(pagePath);
        if (info.size > MAX_RASTER_PAGE_BYTES) {
          this.logger.warn(
            `Skipped oversized rasterized PDF page "${file}" (${info.size} bytes > ${MAX_RASTER_PAGE_BYTES}).`,
          );
          continue;
        }
        pageBuffers.push(await readFile(pagePath));
      }
      return pageBuffers;
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      const message = err instanceof Error ? err.message : String(err);
      if (code === 'ENOENT') {
        this.logger.warn(
          'pdftoppm binary is not installed on this host; skipping scanned PDF raster OCR fallback (usedOcr=false).',
        );
      } else {
        this.logger.warn(
          `pdftoppm PDF rasterization skipped (${code || 'EXEC_ERROR'}): ${message}`,
        );
      }
      return [];
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  verifyMagicBytes(headerBytes: Uint8Array, fileName?: string): MagicByteCheckResult {
    // PDF: %PDF- (0x25 0x50 0x44 0x46 0x2D)
    if (
      headerBytes.length >= 5 &&
      headerBytes[0] === 0x25 &&
      headerBytes[1] === 0x50 &&
      headerBytes[2] === 0x44 &&
      headerBytes[3] === 0x46 &&
      headerBytes[4] === 0x2d
    ) {
      return {
        valid: true,
        detectedMime: 'application/pdf',
        reason: 'PDF magic bytes matched.',
      };
    }

    // DOCX / ZIP: PK\x03\x04
    if (
      headerBytes.length >= 4 &&
      headerBytes[0] === 0x50 &&
      headerBytes[1] === 0x4b &&
      headerBytes[2] === 0x03 &&
      headerBytes[3] === 0x04
    ) {
      return {
        valid: true,
        detectedMime:
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        reason: 'DOCX ZIP magic bytes matched.',
      };
    }

    // PNG: \x89PNG (0x89 0x50 0x4E 0x47)
    if (
      headerBytes.length >= 4 &&
      headerBytes[0] === 0x89 &&
      headerBytes[1] === 0x50 &&
      headerBytes[2] === 0x4e &&
      headerBytes[3] === 0x47
    ) {
      return {
        valid: true,
        detectedMime: 'image/png',
        reason: 'PNG magic bytes matched.',
      };
    }

    // JPEG: \xFF\xD8\xFF
    if (
      headerBytes.length >= 3 &&
      headerBytes[0] === 0xff &&
      headerBytes[1] === 0xd8 &&
      headerBytes[2] === 0xff
    ) {
      return {
        valid: true,
        detectedMime: 'image/jpeg',
        reason: 'JPEG magic bytes matched.',
      };
    }

    // WebP: RIFF....WEBP
    if (
      headerBytes.length >= 12 &&
      headerBytes[0] === 0x52 &&
      headerBytes[1] === 0x49 &&
      headerBytes[2] === 0x46 &&
      headerBytes[3] === 0x46 &&
      headerBytes[8] === 0x57 &&
      headerBytes[9] === 0x45 &&
      headerBytes[10] === 0x42 &&
      headerBytes[11] === 0x50
    ) {
      return {
        valid: true,
        detectedMime: 'image/webp',
        reason: 'WebP RIFF/WEBP magic bytes matched.',
      };
    }

    // Strict UTF-8 + explicit .txt / .md extension check for plain text CVs
    const ext = fileName ? getFileExtension(fileName) : '';
    if ((ext === '.txt' || ext === '.md') && isStrictPlainUtf8Text(headerBytes)) {
      return {
        valid: true,
        detectedMime: ext === '.md' ? 'text/markdown' : 'text/plain',
        reason:
          ext === '.md'
            ? 'Strict UTF-8 Markdown text verified.'
            : 'Strict UTF-8 plain text verified.',
      };
    }

    return {
      valid: false,
      detectedMime: 'UNKNOWN',
      reason:
        ext === '.txt' || ext === '.md'
          ? 'Invalid UTF-8 or binary control bytes in text CV.'
          : 'Unsupported or malformed file signature.',
    };
  }

  resolveAllowedMimeType(
    fileName: string,
    fileBytes: Uint8Array,
    declaredMime?: string,
  ): SupportedCvMimeType {
    if (fileName.includes('\0')) {
      throw new BadRequestException('Invalid CV fileName: null byte detected.');
    }
    const normalizedDeclared = declaredMime?.split(';')[0]?.trim().toLowerCase();
    if (
      normalizedDeclared &&
      normalizedDeclared !== 'application/octet-stream' &&
      !ALLOWED_MIME_TYPES.has(normalizedDeclared)
    ) {
      throw new UnsupportedMediaTypeException(
        `Unsupported CV MIME type "${normalizedDeclared}". Allowed: PDF, DOCX, PNG, JPEG, WEBP, TXT, MD.`,
      );
    }

    const ext = getFileExtension(fileName);
    const extMime = ext ? EXTENSION_MIME_MAP[ext] : undefined;
    if (ext && !extMime) {
      throw new UnsupportedMediaTypeException(
        `Unsupported CV file extension "${ext}". Allowed: .pdf, .docx, .png, .jpg, .jpeg, .webp, .txt, .md.`,
      );
    }

    // Check binary signatures first so spoofed extensions (e.g., plain text renamed to .docx/.pdf/.png)
    // raise 400 BadRequestException rather than 415 UnsupportedMediaTypeException.
    const magic = this.verifyMagicBytes(fileBytes, fileName);

    if (extMime && magic.detectedMime !== extMime) {
      // Allow .txt / .md cross-declaration only when valid UTF-8 text
      const bothPlainText =
        (extMime === 'text/plain' || extMime === 'text/markdown') &&
        (magic.detectedMime === 'text/plain' || magic.detectedMime === 'text/markdown');
      if (!bothPlainText) {
        if (!magic.valid && (extMime === 'text/plain' || extMime === 'text/markdown')) {
          throw new BadRequestException(
            `Corrupt or invalid UTF-8 content in "${ext}" file (${magic.reason}).`,
          );
        }
        throw new BadRequestException(
          `Corrupt or spoofed ${ext} file: file signature does not match expected ${extMime}.`,
        );
      }
    }

    if (!magic.valid || magic.detectedMime === 'UNKNOWN') {
      throw new UnsupportedMediaTypeException(
        `Invalid or unsupported CV file signature (${magic.reason}).`,
      );
    }

    if (
      normalizedDeclared &&
      normalizedDeclared !== 'application/octet-stream' &&
      ALLOWED_MIME_TYPES.has(normalizedDeclared) &&
      normalizedDeclared !== magic.detectedMime
    ) {
      const bothPlainText =
        (normalizedDeclared === 'text/plain' || normalizedDeclared === 'text/markdown') &&
        (magic.detectedMime === 'text/plain' || magic.detectedMime === 'text/markdown');
      if (!bothPlainText) {
        throw new BadRequestException(
          `Declared MIME "${normalizedDeclared}" does not match detected file signature "${magic.detectedMime}".`,
        );
      }
    }

    return extMime ?? magic.detectedMime;
  }

  async extractTextFromBuffer(
    buffer: Buffer,
    fileName: string,
    declaredMime?: string,
  ): Promise<ParsedCvDocument> {
    const startedAt = Date.now();

    if (!buffer || buffer.byteLength === 0) {
      throw new BadRequestException('Uploaded CV file is empty.');
    }
    if (buffer.byteLength > LOCAL_CV_PARSER_CONFIG.maxFileSizeBytes) {
      throw new PayloadTooLargeException(
        `Uploaded CV exceeds maximum allowed size of ${LOCAL_CV_PARSER_CONFIG.maxFileSizeBytes} bytes (10 MB).`,
      );
    }

    const mimeType = this.resolveAllowedMimeType(
      fileName,
      new Uint8Array(buffer),
      declaredMime,
    );

    let extractedText = '';
    let pageCount = 1;
    let usedOcr = false;

    if (mimeType === 'application/pdf') {
      try {
        const unpdf = await this.loadUnpdf();
        const result = await unpdf.extractText(new Uint8Array(buffer), {
          mergePages: true,
        });
        const reportedPages = Math.max(1, result.totalPages || 1);
        if (reportedPages > MAX_PDF_PAGES) {
          throw new PayloadTooLargeException(
            `Uploaded PDF exceeds maximum allowed page count (${MAX_PDF_PAGES} pages).`,
          );
        }
        extractedText = Array.isArray(result.text)
          ? result.text.join('\n')
          : result.text;
        pageCount = reportedPages;
      } catch (err) {
        if (err instanceof PayloadTooLargeException) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : 'unreadable PDF stream';
        throw new BadRequestException(`Failed to extract text from PDF file: ${msg}`);
      }

      if (extractedText.trim().length < PDF_OCR_FALLBACK_MIN_CHARS) {
        try {
          const maxRasterPages = Math.min(
            LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages,
            pageCount,
          );
          const pngPages = await this.rasterizePdfToPngPages(
            buffer,
            maxRasterPages,
          );
          if (pngPages.length > 0) {
            const pageTexts: string[] = [];
            for (const pngPage of pngPages) {
              const pageOcrText = await this.runLocalOcr(pngPage);
              if (pageOcrText.trim().length > 0) {
                pageTexts.push(pageOcrText.trim());
              }
            }
            const combinedOcrText = pageTexts.join('\n');
            if (
              combinedOcrText.length > 0 &&
              combinedOcrText.length > extractedText.trim().length
            ) {
              extractedText = combinedOcrText;
              usedOcr = true;
            }
          }
        } catch (err) {
          this.logger.warn(
            `tesseract.js PDF OCR fallback skipped for "${fileName}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } else if (IMAGE_MIME_TYPES.has(mimeType)) {
      pageCount = 1;
      try {
        const ocrText = await this.runLocalOcr(buffer);
        if (ocrText.trim().length > 0) {
          extractedText = ocrText;
          usedOcr = true;
        }
      } catch (err) {
        this.logger.warn(
          `tesseract.js image OCR skipped for "${fileName}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } else if (
      mimeType ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      inspectDocxZipSafety(buffer);
      try {
        const result = await mammoth.extractRawText({ buffer });
        extractedText = result.value ?? '';
        pageCount = Math.max(1, Math.ceil(extractedText.length / 3000));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unreadable DOCX archive';
        throw new BadRequestException(`Failed to extract text from DOCX file: ${msg}`);
      }
    } else {
      extractedText = STRICT_UTF8_DECODER.decode(buffer);
      pageCount = Math.max(1, Math.ceil(extractedText.length / 3000));
    }

    if (extractedText.length > MAX_EXTRACTED_TEXT_CHARS) {
      extractedText = extractedText.slice(0, MAX_EXTRACTED_TEXT_CHARS);
    }

    const ocrDecision = this.shouldTriggerLocalOcr(
      extractedText.trim().length,
      pageCount,
    );
    const sections = this.segmentSections(extractedText);

    return {
      fileName,
      mimeType,
      magicByteValid: true,
      pageCount,
      charsPerPage: ocrDecision.charsPerPage,
      usedOcr,
      ocrLanguages: usedOcr ? LOCAL_CV_PARSER_CONFIG.bakedLanguages : [],
      rawText: extractedText,
      sections,
      engine: 'LOCAL_ZERO_COST',
      marginalCostUsd: 0,
      processingMs: Date.now() - startedAt,
    };
  }

  shouldTriggerLocalOcr(
    extractedCharCount: number,
    pageCount: number,
  ): OcrFallbackDecision {
    const safePages =
      Number.isFinite(pageCount) && pageCount > 0
        ? Math.max(1, Math.floor(pageCount))
        : 1;
    const safeChars =
      Number.isFinite(extractedCharCount) && extractedCharCount > 0
        ? extractedCharCount
        : 0;
    const charsPerPage = Number((safeChars / safePages).toFixed(2));
    const trigger = charsPerPage < LOCAL_CV_PARSER_CONFIG.ocrThresholdCharsPerPage;

    return {
      trigger,
      charsPerPage,
      thresholdCharsPerPage: LOCAL_CV_PARSER_CONFIG.ocrThresholdCharsPerPage,
      engine: 'tesseract-wasm-local',
      ocrLanguages: LOCAL_CV_PARSER_CONFIG.bakedLanguages,
      marginalCostUsd: 0,
    };
  }

  segmentSections(rawText: string): Record<CvSectionKey, string> {
    const buckets: Record<CvSectionKey, string[]> = {
      SUMMARY: [],
      EXPERIENCE: [],
      EDUCATION: [],
      SKILLS: [],
      LANGUAGES: [],
      CONTACT: [],
      OTHER: [],
    };

    let current: CvSectionKey = 'OTHER';
    const lines = rawText.split(/\r?\n/);

    for (const rawLine of lines) {
      const normalizedLine = normalizeHeaderLine(rawLine);
      if (!normalizedLine) {
        continue;
      }

      const matched = SECTION_PATTERNS.find((entry) =>
        entry.pattern.test(normalizedLine),
      );
      if (matched) {
        current = matched.key;
        continue;
      }
      buckets[current].push(normalizedLine);
    }

    return {
      SUMMARY: buckets.SUMMARY.join('\n'),
      EXPERIENCE: buckets.EXPERIENCE.join('\n'),
      EDUCATION: buckets.EDUCATION.join('\n'),
      SKILLS: buckets.SKILLS.join('\n'),
      LANGUAGES: buckets.LANGUAGES.join('\n'),
      CONTACT: buckets.CONTACT.join('\n'),
      OTHER: buckets.OTHER.join('\n'),
    };
  }

  parseCv(input: ParseCvInput): ParsedCvDocument {
    const startedAt = Date.now();
    const magic = input.headerBytes
      ? this.verifyMagicBytes(input.headerBytes, input.fileName)
      : {
          valid: true,
          detectedMime: 'text/plain' as const,
          reason: 'No binary header supplied; treated as extracted UTF-8 text.',
        };

    const pageCount =
      typeof input.pageCount === 'number' && Number.isFinite(input.pageCount)
        ? Math.max(1, Math.floor(input.pageCount))
        : 1;
    const ocrDecision = this.shouldTriggerLocalOcr(
      input.extractedText.trim().length,
      pageCount,
    );
    const sections = this.segmentSections(input.extractedText);

    return {
      fileName: input.fileName,
      mimeType: magic.detectedMime,
      magicByteValid: magic.valid,
      pageCount,
      charsPerPage: ocrDecision.charsPerPage,
      usedOcr: false,
      ocrLanguages: [],
      rawText: input.extractedText,
      sections,
      engine: 'LOCAL_ZERO_COST',
      marginalCostUsd: 0,
      processingMs: Date.now() - startedAt,
    };
  }
}
