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

export interface PdfPageTextSpan {
  page: number;
  x: number;
  top: number;
  width: number;
  height: number;
  text: string;
  fontSize: number;
}

export type PdfOperatorAnomalyType =
  | 'WHITE_TEXT'
  | 'MICRO_FONT'
  | 'OFF_PAGE_TEXT'
  | 'INVISIBLE_RENDER_MODE';

export interface PdfOperatorAnomaly {
  type: PdfOperatorAnomalyType;
  page: number;
  snippet: string;
  charCount: number;
  fontSize?: number;
  rgb?: [number, number, number];
  x?: number;
  top?: number;
  width?: number;
  height?: number;
}

export interface ParsedCvPageMeta {
  page: number;
  width: number;
  height: number;
  charCount: number;
  usedOcr: boolean;
  columnLayout: 'SINGLE' | 'MULTI_COLUMN';
}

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
  pageTextSpans?: PdfPageTextSpan[];
  pdfOperatorAnomalies?: PdfOperatorAnomaly[];
  pagesMeta?: ParsedCvPageMeta[];
  ocrPages?: number[];
  engine: 'LOCAL_ZERO_COST';
  marginalCostUsd: 0;
  processingMs: number;
}

interface PdfTextContentItemLike {
  str?: string;
  width?: number;
  height?: number;
  transform?: number[];
  hasEOL?: boolean;
  fontName?: string;
}

interface PdfPageViewportLike {
  width: number;
  height: number;
  viewBox?: number[];
}

interface PdfOperatorListLike {
  fnArray: number[];
  argsArray: unknown[];
}

interface PdfPageProxyLike {
  getViewport: (params: { scale: number }) => PdfPageViewportLike;
  getTextContent: () => Promise<{ items: PdfTextContentItemLike[] }>;
  getOperatorList?: () => Promise<PdfOperatorListLike>;
  cleanup?: () => void;
}

interface PdfDocumentProxyLike {
  numPages: number;
  getPage: (pageNumber: number) => Promise<PdfPageProxyLike>;
  destroy?: () => Promise<void>;
  cleanup?: () => Promise<void> | void;
}

interface PdfJsOpsMap {
  save?: number;
  restore?: number;
  transform?: number;
  beginText?: number;
  endText?: number;
  setFont?: number;
  setTextRenderingMode?: number;
  moveText?: number;
  setLeadingMoveText?: number;
  setTextMatrix?: number;
  showText?: number;
  showSpacedText?: number;
  nextLineShowText?: number;
  nextLineSetSpacingShowText?: number;
  setFillColor?: number;
  setFillColorN?: number;
  setFillGray?: number;
  setFillRGBColor?: number;
  setFillCMYKColor?: number;
}

interface UnpdfModule {
  extractText: (
    source: Uint8Array,
    options?: { mergePages?: boolean },
  ) => Promise<{ totalPages: number; text: string | string[] }>;
  getDocumentProxy?: (source: Uint8Array) => Promise<PdfDocumentProxyLike>;
  getResolvedPDFJS?: () => Promise<{ OPS?: PdfJsOpsMap }>;
}

interface SharpInstanceLike {
  metadata: () => Promise<{ width?: number; height?: number }>;
  rotate: () => SharpInstanceLike;
  resize: (opts: { width: number; withoutEnlargement?: boolean }) => SharpInstanceLike;
  grayscale: () => SharpInstanceLike;
  normalize: () => SharpInstanceLike;
  sharpen: (opts?: { sigma?: number }) => SharpInstanceLike;
  png: () => SharpInstanceLike;
  toBuffer: () => Promise<Buffer>;
}

type SharpFactoryFn = (input: Buffer) => SharpInstanceLike;

const DEFAULT_PDFJS_OPS: Required<PdfJsOpsMap> = {
  save: 10,
  restore: 11,
  transform: 12,
  beginText: 31,
  endText: 32,
  setFont: 37,
  setTextRenderingMode: 38,
  moveText: 40,
  setLeadingMoveText: 41,
  setTextMatrix: 42,
  showText: 44,
  showSpacedText: 45,
  nextLineShowText: 46,
  nextLineSetSpacingShowText: 47,
  setFillColor: 54,
  setFillColorN: 55,
  setFillGray: 57,
  setFillRGBColor: 59,
  setFillCMYKColor: 61,
};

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
 * Supports both standalone headers ("Skills", "ជំនាញ៖", "ការអប់រំ -") and inline
 * header+body lines ("Skills: TypeScript, NestJS", "ជំនាញ៖ គណនេយ្យ, ប.ស.ស") without
 * swallowing the inline content or false-triggering on narrative sentences.
 */
const SECTION_PATTERNS: ReadonlyArray<{ key: CvSectionKey; pattern: RegExp }> = [
  {
    key: 'SUMMARY',
    pattern:
      /^(?:(?:professional|executive|career)\s+)?(?:summary|profile|objective|about\s+me|résumé|profil|សង្ខេប(?:ប្រវត្តិ)?)(?:\s*([:：៖\-–—]+)\s*(.*)|\s*)$/i,
  },
  {
    key: 'EXPERIENCE',
    pattern:
      /^(?:(?:work|professional|employment)\s+)?(?:experience|work\s+history|employment(?:\s+history)?|expérience(?:\s+professionnelle)?|បទពិសោធន៍(?:ការងារ)?|ប្រវត្តិការងារ)(?:\s*([:：៖\-–—]+)\s*(.*)|\s*)$/i,
  },
  {
    key: 'EDUCATION',
    pattern:
      /^(?:education(?:al\s+background)?|academic(?:\s+background)?|qualifications|formation|ការអប់រំ|កម្រិតវប្បធម៌)(?:\s*([:：៖\-–—]+)\s*(.*)|\s*)$/i,
  },
  {
    key: 'SKILLS',
    pattern:
      /^(?:(?:technical|core|key|hard|soft)\s+)?(?:skills|competencies|compétences|ជំនាញ(?:វិជ្ជាជីវៈ|បច្ចេកទេស)?)(?:\s*([:：៖\-–—]+)\s*(.*)|\s*)$/i,
  },
  {
    key: 'LANGUAGES',
    pattern: /^(?:languages|langues|ភាសា)(?:\s*([:：៖\-–—]+)\s*(.*)|\s*)$/i,
  },
  {
    key: 'CONTACT',
    pattern:
      /^(?:contact(?:\s+info(?:rmation)?|\s+details)?|coordonnées|ទំនាក់ទំនង|ព័ត៌មានទំនាក់ទំនង)(?:\s*([:：៖\-–—]+)\s*(.*)|\s*)$/i,
  },
];

export const PDF_OCR_FALLBACK_MIN_CHARS = 50;
export const WHITE_TEXT_RGB_THRESHOLD = 250;
export const MICRO_FONT_PT_THRESHOLD = 3;
export const OFF_PAGE_TOLERANCE_PT = 10;

export const MAX_DOCX_ZIP_ENTRIES = 500;
export const MAX_DOCX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_DOCX_COMPRESSION_RATIO = 100;
export const MAX_PDF_PAGES = 100;
export const MAX_RASTER_PAGE_BYTES = 20 * 1024 * 1024; // 20 MB per rasterized page
export const MAX_EXTRACTED_TEXT_CHARS = 500_000;
export const MAX_ANOMALY_RECORDS_PER_DOC = 100;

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

// ESM-safe dynamic import so CommonJS TypeScript compiles cleanly without downgrading to require(),
// with a Vitest/VM sandbox fallback when `new Function('return import(...)')` lacks a dynamic-import callback.
const rawDynamicImport = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<unknown>;

async function importEsmModule(specifier: string): Promise<unknown> {
  try {
    return await rawDynamicImport(specifier);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('dynamic import callback')) {
      return import(specifier);
    }
    throw err;
  }
}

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

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Number(Math.max(0, Math.min(1, value)).toFixed(5));
}

function roundPt(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Number(value.toFixed(2));
}

function parseColorRgb255(args: unknown): [number, number, number] | null {
  if (!Array.isArray(args) || args.length === 0) {
    return null;
  }

  // PDF.js v4+ encodes setFillRGBColor as ['#rrggbb'] or ['rgb(r,g,b)']
  if (typeof args[0] === 'string') {
    const raw = args[0].trim();
    const hexMatch = /^#([0-9a-f]{6})$/i.exec(raw);
    if (hexMatch) {
      const hex = hexMatch[1];
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
      ];
    }
    const shortHex = /^#([0-9a-f]{3})$/i.exec(raw);
    if (shortHex) {
      const hex = shortHex[1];
      return [
        Number.parseInt(hex[0] + hex[0], 16),
        Number.parseInt(hex[1] + hex[1], 16),
        Number.parseInt(hex[2] + hex[2], 16),
      ];
    }
    const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(raw);
    if (rgbMatch) {
      return [
        Number.parseInt(rgbMatch[1], 10),
        Number.parseInt(rgbMatch[2], 10),
        Number.parseInt(rgbMatch[3], 10),
      ];
    }
    return null;
  }

  // Typed array (Uint8ClampedArray / Uint8Array) wrapped in args[0]
  const first = args[0];
  if (
    first &&
    typeof first === 'object' &&
    'length' in first &&
    Number((first as { length: number }).length) >= 3
  ) {
    const arr = first as ArrayLike<number>;
    return normalizeRgbTriple(Number(arr[0]), Number(arr[1]), Number(arr[2]));
  }

  if (args.length >= 3) {
    const r = Number(args[0]);
    const g = Number(args[1]);
    const b = Number(args[2]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return normalizeRgbTriple(r, g, b);
    }
  }

  return null;
}

function normalizeRgbTriple(
  r: number,
  g: number,
  b: number,
): [number, number, number] {
  if (
    r >= 0 &&
    r <= 1 &&
    g >= 0 &&
    g <= 1 &&
    b >= 0 &&
    b <= 1 &&
    (r === 1 || g === 1 || b === 1 || !Number.isInteger(r) || !Number.isInteger(g) || !Number.isInteger(b))
  ) {
    return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
  }
  return [
    Math.max(0, Math.min(255, Math.round(r))),
    Math.max(0, Math.min(255, Math.round(g))),
    Math.max(0, Math.min(255, Math.round(b))),
  ];
}

function extractTextFromShowOpArgs(args: unknown): string {
  if (!Array.isArray(args) || args.length === 0) {
    return '';
  }
  const tokens = Array.isArray(args[0]) ? args[0] : args;
  const parts: string[] = [];
  for (const item of tokens) {
    if (typeof item === 'string') {
      parts.push(item);
    } else if (typeof item === 'number') {
      // Negative kerning adjustment > 180 thousandths of em indicates word spacing
      if (item < -180) {
        parts.push(' ');
      }
    } else if (item && typeof item === 'object') {
      const glyph = item as { unicode?: string; fontChar?: string; isSpace?: boolean };
      if (typeof glyph.unicode === 'string' && glyph.unicode.length > 0) {
        parts.push(glyph.unicode);
      } else if (glyph.isSpace) {
        parts.push(' ');
      } else if (typeof glyph.fontChar === 'string' && glyph.fontChar.length > 0) {
        parts.push(glyph.fontChar);
      }
    }
  }
  return parts.join('');
}

function extractMatrix6(
  args: unknown,
): [number, number, number, number, number, number] | null {
  if (!args || typeof args !== 'object') {
    return null;
  }
  const arr = args as ArrayLike<unknown>;
  if (arr.length >= 6) {
    return [
      Number(arr[0]) || 0,
      Number(arr[1]) || 0,
      Number(arr[2]) || 0,
      Number(arr[3]) || 0,
      Number(arr[4]) || 0,
      Number(arr[5]) || 0,
    ];
  }
  if (arr.length >= 1 && arr[0] && typeof arr[0] === 'object') {
    const inner = arr[0] as ArrayLike<unknown>;
    if (inner.length >= 6) {
      return [
        Number(inner[0]) || 0,
        Number(inner[1]) || 0,
        Number(inner[2]) || 0,
        Number(inner[3]) || 0,
        Number(inner[4]) || 0,
        Number(inner[5]) || 0,
      ];
    }
  }
  return null;
}

function multiplyMatrices(
  m1: readonly [number, number, number, number, number, number],
  m2: readonly [number, number, number, number, number, number],
): [number, number, number, number, number, number] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function sortSpansSingleColumn(spans: PdfPageTextSpan[]): PdfPageTextSpan[] {
  const sorted = [...spans].sort((a, b) => {
    const lineTol = Math.max(0.006, Math.min(a.height, b.height) * 0.5);
    if (Math.abs(a.top - b.top) <= lineTol) {
      return a.x - b.x;
    }
    return a.top - b.top;
  });
  return sorted;
}

function orderSpansColumnAware(spans: PdfPageTextSpan[]): {
  ordered: PdfPageTextSpan[];
  columnLayout: 'SINGLE' | 'MULTI_COLUMN';
} {
  if (spans.length < 8) {
    return { ordered: sortSpansSingleColumn(spans), columnLayout: 'SINGLE' };
  }

  // Detect clear two-column layout separated around x = 0.45..0.55
  const gutterMin = 0.45;
  const gutterMax = 0.55;
  const leftCandidates: PdfPageTextSpan[] = [];
  const rightCandidates: PdfPageTextSpan[] = [];
  const wideCandidates: PdfPageTextSpan[] = [];

  for (const span of spans) {
    const rightEdge = span.x + span.width;
    if (span.x < gutterMin && rightEdge > gutterMax) {
      wideCandidates.push(span);
    } else if (span.x + span.width * 0.5 < 0.48 && rightEdge <= 0.56) {
      leftCandidates.push(span);
    } else if (span.x >= 0.46) {
      rightCandidates.push(span);
    } else {
      wideCandidates.push(span);
    }
  }

  const leftLineBuckets = new Set(leftCandidates.map((s) => Math.round(s.top * 50)));
  const rightLineBuckets = new Set(rightCandidates.map((s) => Math.round(s.top * 50)));
  let overlappingBands = 0;
  for (const b of leftLineBuckets) {
    if (rightLineBuckets.has(b) || rightLineBuckets.has(b - 1) || rightLineBuckets.has(b + 1)) {
      overlappingBands += 1;
    }
  }

  const isMultiColumn =
    leftLineBuckets.size >= 4 &&
    rightLineBuckets.size >= 4 &&
    overlappingBands >= 3 &&
    wideCandidates.length / spans.length < 0.3;

  if (!isMultiColumn) {
    return { ordered: sortSpansSingleColumn(spans), columnLayout: 'SINGLE' };
  }

  const colMinTop = Math.min(
    ...leftCandidates.map((s) => s.top),
    ...rightCandidates.map((s) => s.top),
  );
  const colMaxTop = Math.max(
    ...leftCandidates.map((s) => s.top),
    ...rightCandidates.map((s) => s.top),
  );

  const headerSpans = wideCandidates.filter((s) => s.top <= colMinTop + 0.02);
  const footerSpans = wideCandidates.filter((s) => s.top >= colMaxTop - 0.02 && !headerSpans.includes(s));
  const midWideSpans = wideCandidates.filter(
    (s) => !headerSpans.includes(s) && !footerSpans.includes(s),
  );

  const ordered = [
    ...sortSpansSingleColumn(headerSpans),
    ...sortSpansSingleColumn([...leftCandidates, ...midWideSpans]),
    ...sortSpansSingleColumn(rightCandidates),
    ...sortSpansSingleColumn(footerSpans),
  ];

  return { ordered, columnLayout: 'MULTI_COLUMN' };
}

function renderOrderedSpansToText(ordered: PdfPageTextSpan[]): string {
  if (ordered.length === 0) {
    return '';
  }

  const lines: string[] = [];
  let currentLine = ordered[0].text;
  let prev = ordered[0];

  for (let i = 1; i < ordered.length; i += 1) {
    const cur = ordered[i];
    const lineTol = Math.max(0.006, Math.min(prev.height, cur.height) * 0.55);
    const sameVisualLine =
      Math.abs(cur.top - prev.top) <= lineTol && cur.x >= prev.x - 0.02;

    if (sameVisualLine) {
      const gap = cur.x - (prev.x + prev.width);
      const needsSpace =
        gap > 0.003 &&
        !currentLine.endsWith(' ') &&
        !cur.text.startsWith(' ');
      currentLine += needsSpace ? ` ${cur.text}` : cur.text;
    } else {
      lines.push(currentLine.trim());
      currentLine = cur.text;
    }
    prev = cur;
  }

  if (currentLine.trim().length > 0) {
    lines.push(currentLine.trim());
  }
  return lines.join('\n');
}

/**
 * Inspects a PDF page's low-level PDF.js operator list for hidden-text evasion techniques:
 * - White-on-white text (`RGB >= 250`, gray `>= 0.98`, or near-zero CMYK)
 * - Micro-font keyword stuffing (`fontSize < 3pt`)
 * - Off-page text positioned outside the page cropBox/viewBox
 * - Invisible text rendering mode (`Tr = 3`)
 */
export function inspectPdfOperatorListAnomalies(
  opList: PdfOperatorListLike,
  pageNumber: number,
  viewport: PdfPageViewportLike,
  opsMap?: PdfJsOpsMap,
): PdfOperatorAnomaly[] {
  const OPS: Required<PdfJsOpsMap> = {
    ...DEFAULT_PDFJS_OPS,
    ...(opsMap ?? {}),
  };

  const viewBox =
    Array.isArray(viewport.viewBox) && viewport.viewBox.length >= 4
      ? viewport.viewBox
      : [0, 0, viewport.width || 612, viewport.height || 792];
  const [vx0, vy0, vx1, vy1] = viewBox;
  const pageWidth = Math.max(1, vx1 - vx0);
  const pageHeight = Math.max(1, vy1 - vy0);

  interface GraphicsState {
    fillRgb: [number, number, number];
    fontSize: number;
    textRenderingMode: number;
    ctm: [number, number, number, number, number, number];
  }

  const stack: GraphicsState[] = [];
  let state: GraphicsState = {
    fillRgb: [0, 0, 0],
    fontSize: 12,
    textRenderingMode: 0,
    ctm: [1, 0, 0, 1, 0, 0],
  };

  let textMatrix: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  let textLineMatrix: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];

  const anomalies: PdfOperatorAnomaly[] = [];
  const fnArray = opList.fnArray ?? [];
  const argsArray = opList.argsArray ?? [];

  for (let i = 0; i < fnArray.length; i += 1) {
    if (anomalies.length >= MAX_ANOMALY_RECORDS_PER_DOC) {
      break;
    }

    const fn = fnArray[i];
    const args = argsArray[i] as unknown[];

    if (fn === OPS.save) {
      stack.push({
        fillRgb: [...state.fillRgb] as [number, number, number],
        fontSize: state.fontSize,
        textRenderingMode: state.textRenderingMode,
        ctm: [...state.ctm] as [number, number, number, number, number, number],
      });
      continue;
    }

    if (fn === OPS.restore) {
      const prev = stack.pop();
      if (prev) {
        state = prev;
      }
      continue;
    }

    if (fn === OPS.transform) {
      const m = extractMatrix6(args);
      if (m) {
        state.ctm = multiplyMatrices(state.ctm, m);
      }
      continue;
    }

    if (fn === OPS.beginText) {
      textMatrix = [1, 0, 0, 1, 0, 0];
      textLineMatrix = [1, 0, 0, 1, 0, 0];
      continue;
    }

    if (fn === OPS.endText) {
      continue;
    }

    if (fn === OPS.setFont && Array.isArray(args) && args.length >= 2) {
      const size = Math.abs(Number(args[1]));
      if (Number.isFinite(size)) {
        state.fontSize = size;
      }
      continue;
    }

    if (fn === OPS.setTextRenderingMode && Array.isArray(args) && args.length >= 1) {
      const mode = Number(args[0]);
      if (Number.isFinite(mode)) {
        state.textRenderingMode = mode;
      }
      continue;
    }

    if (fn === OPS.setTextMatrix) {
      const tm = extractMatrix6(args);
      if (tm) {
        textMatrix = tm;
        textLineMatrix = [...tm];
      }
      continue;
    }

    if (
      (fn === OPS.moveText || fn === OPS.setLeadingMoveText) &&
      Array.isArray(args) &&
      args.length >= 2
    ) {
      const tx = Number(args[0]) || 0;
      const ty = Number(args[1]) || 0;
      textLineMatrix = multiplyMatrices(textLineMatrix, [1, 0, 0, 1, tx, ty]);
      textMatrix = [...textLineMatrix];
      continue;
    }

    if (fn === OPS.setFillRGBColor || fn === OPS.setFillColor || fn === OPS.setFillColorN) {
      const parsed = parseColorRgb255(args);
      if (parsed) {
        state.fillRgb = parsed;
      }
      continue;
    }

    if (fn === OPS.setFillGray && Array.isArray(args) && args.length >= 1) {
      const gray = Number(args[0]);
      if (Number.isFinite(gray)) {
        const val = gray <= 1 ? Math.round(gray * 255) : Math.round(gray);
        const clamped = Math.max(0, Math.min(255, val));
        state.fillRgb = [clamped, clamped, clamped];
      }
      continue;
    }

    if (fn === OPS.setFillCMYKColor && Array.isArray(args) && args.length >= 4) {
      const c = Math.max(0, Math.min(1, Number(args[0]) || 0));
      const m = Math.max(0, Math.min(1, Number(args[1]) || 0));
      const y = Math.max(0, Math.min(1, Number(args[2]) || 0));
      const k = Math.max(0, Math.min(1, Number(args[3]) || 0));
      state.fillRgb = [
        Math.round(255 * (1 - c) * (1 - k)),
        Math.round(255 * (1 - m) * (1 - k)),
        Math.round(255 * (1 - y) * (1 - k)),
      ];
      continue;
    }

    if (
      fn === OPS.showText ||
      fn === OPS.showSpacedText ||
      fn === OPS.nextLineShowText ||
      fn === OPS.nextLineSetSpacingShowText
    ) {
      const rawText = extractTextFromShowOpArgs(args).replace(/\s+/g, ' ').trim();
      if (!rawText) {
        continue;
      }

      const combined = multiplyMatrices(state.ctm, textMatrix);
      const scaleY = Math.hypot(combined[2], combined[3]) || 1;
      const scaleX = Math.hypot(combined[0], combined[1]) || 1;
      const effectiveFontSize = roundPt(state.fontSize * Math.max(scaleX, scaleY));
      const posX = combined[4];
      const posY = combined[5];

      const normX = clamp01((posX - vx0) / pageWidth);
      const normTop = clamp01((vy1 - (posY + effectiveFontSize)) / pageHeight);
      const snippet = rawText.slice(0, 240);

      const isWhiteText =
        state.fillRgb[0] >= WHITE_TEXT_RGB_THRESHOLD &&
        state.fillRgb[1] >= WHITE_TEXT_RGB_THRESHOLD &&
        state.fillRgb[2] >= WHITE_TEXT_RGB_THRESHOLD;

      const isMicroFont =
        effectiveFontSize > 0 && effectiveFontSize < MICRO_FONT_PT_THRESHOLD;

      const isOffPage =
        posX < vx0 - OFF_PAGE_TOLERANCE_PT ||
        posX > vx1 + OFF_PAGE_TOLERANCE_PT ||
        posY < vy0 - OFF_PAGE_TOLERANCE_PT ||
        posY > vy1 + OFF_PAGE_TOLERANCE_PT;

      const isInvisibleRenderMode = state.textRenderingMode === 3;

      if (isWhiteText) {
        anomalies.push({
          type: 'WHITE_TEXT',
          page: pageNumber,
          snippet,
          charCount: rawText.length,
          fontSize: effectiveFontSize,
          rgb: [...state.fillRgb] as [number, number, number],
          x: normX,
          top: normTop,
        });
      }
      if (isMicroFont) {
        anomalies.push({
          type: 'MICRO_FONT',
          page: pageNumber,
          snippet,
          charCount: rawText.length,
          fontSize: effectiveFontSize,
          x: normX,
          top: normTop,
        });
      }
      if (isOffPage) {
        anomalies.push({
          type: 'OFF_PAGE_TEXT',
          page: pageNumber,
          snippet,
          charCount: rawText.length,
          fontSize: effectiveFontSize,
          x: normX,
          top: normTop,
        });
      }
      if (isInvisibleRenderMode) {
        anomalies.push({
          type: 'INVISIBLE_RENDER_MODE',
          page: pageNumber,
          snippet,
          charCount: rawText.length,
          fontSize: effectiveFontSize,
          x: normX,
          top: normTop,
        });
      }
    }
  }

  return anomalies;
}

@Injectable()
export class ZeroCostParserOcrService implements OnModuleDestroy {
  private readonly logger = new Logger(ZeroCostParserOcrService.name);
  private unpdfPromise: Promise<UnpdfModule> | null = null;
  private tesseractPromise: Promise<TesseractModuleLike> | null = null;
  private sharpFactoryPromise: Promise<SharpFactoryFn | null> | null = null;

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

  private loadSharp(): Promise<SharpFactoryFn | null> {
    if (!this.sharpFactoryPromise) {
      this.sharpFactoryPromise = importEsmModule('sharp')
        .then((mod) => {
          const candidate =
            typeof mod === 'function'
              ? (mod as SharpFactoryFn)
              : mod &&
                  typeof mod === 'object' &&
                  'default' in mod &&
                  typeof (mod as { default?: unknown }).default === 'function'
                ? ((mod as { default: SharpFactoryFn }).default)
                : null;
          return candidate;
        })
        .catch(() => null);
    }
    return this.sharpFactoryPromise;
  }

  /**
   * Optional local image preprocessing (`sharp`: EXIF auto-rotate, upscale small scans,
   * grayscale, contrast normalize, gentle sharpen) to boost Khmer subscript (`coeng`)
   * OCR accuracy before `tesseract.js`. Fails open to the raw buffer when `sharp` is
   * unavailable or input is a minimal synthetic buffer.
   */
  async preprocessImageForOcr(imageBuffer: Buffer): Promise<Buffer> {
    if (!imageBuffer || imageBuffer.byteLength < 64) {
      return imageBuffer;
    }
    const sharpFactory = await this.loadSharp();
    if (!sharpFactory) {
      return imageBuffer;
    }
    try {
      const meta = await sharpFactory(imageBuffer).metadata();
      let pipeline = sharpFactory(imageBuffer).rotate();
      if (meta.width && meta.width > 0 && meta.width < 1200) {
        const targetWidth = Math.min(2400, Math.round(meta.width * 1.5));
        pipeline = pipeline.resize({ width: targetWidth, withoutEnlargement: false });
      }
      return await pipeline
        .grayscale()
        .normalize()
        .sharpen({ sigma: 1 })
        .png()
        .toBuffer();
    } catch {
      return imageBuffer;
    }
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
   * (PNG, JPEG, or WebP) using optional `sharp` grayscale/normalize preprocessing
   * and the bounded (max 2) reusable `tesseract.js` worker pool.
   */
  async runLocalOcr(imageBuffer: Buffer): Promise<string> {
    const prepared = await this.preprocessImageForOcr(imageBuffer);
    if (this.ocrRunner) {
      return this.ocrRunner(prepared, LOCAL_CV_PARSER_CONFIG.bakedLanguages);
    }

    const worker = await this.acquireOcrWorker();
    let failed = false;
    try {
      const result = await worker.recognize(prepared);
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

  /**
   * Rasterizes a targeted list of sparse 1-indexed PDF page numbers (capped at
   * `LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages`) so mixed digital + scanned PDFs
   * only OCR their scanned pages without losing born-digital pages.
   */
  async rasterizeSpecificPdfPages(
    pdfBuffer: Buffer,
    pageNumbers: readonly number[],
  ): Promise<Array<{ page: number; buffer: Buffer }>> {
    const validPages = Array.from(
      new Set(
        pageNumbers
          .filter((p) => Number.isFinite(p) && p >= 1 && p <= MAX_PDF_PAGES)
          .map((p) => Math.floor(p)),
      ),
    )
      .sort((a, b) => a - b)
      .slice(0, LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages);

    if (validPages.length === 0) {
      return [];
    }

    // Contiguous 1..N fast path uses single pdftoppm invocation
    const isContiguousFromOne = validPages.every((p, idx) => p === idx + 1);
    if (isContiguousFromOne) {
      const buffers = await this.rasterizePdfToPngPages(pdfBuffer, validPages.length);
      return buffers.map((buffer, idx) => ({ page: idx + 1, buffer }));
    }

    const tempDir = await mkdtemp(join(os.tmpdir(), 'nexhr-pdf-ocr-pages-'));
    const inputPdfPath = join(tempDir, 'input.pdf');
    const results: Array<{ page: number; buffer: Buffer }> = [];

    try {
      await writeFile(inputPdfPath, pdfBuffer);
      for (const pageNum of validPages) {
        const prefix = join(tempDir, `sparse-p${pageNum}`);
        await this.pdfExecFile(
          'pdftoppm',
          [
            '-png',
            '-r',
            String(LOCAL_CV_PARSER_CONFIG.pdfRasterDpi),
            '-f',
            String(pageNum),
            '-l',
            String(pageNum),
            inputPdfPath,
            prefix,
          ],
          {
            timeout: 30_000,
            maxBuffer: 4 * 1024 * 1024,
            shell: false,
            env: buildSanitizedExecEnv(),
          },
        );

        const matchingFiles = (await readdir(tempDir))
          .filter((f) => f.startsWith(`sparse-p${pageNum}`) && f.endsWith('.png'))
          .sort((a, b) => extractPageSortNumber(a) - extractPageSortNumber(b));
        const targetFile = matchingFiles[0];
        if (!targetFile) {
          continue;
        }
        const pagePath = join(tempDir, targetFile);
        const info = await stat(pagePath);
        if (info.size > MAX_RASTER_PAGE_BYTES) {
          this.logger.warn(
            `Skipped oversized rasterized PDF page ${pageNum} (${info.size} bytes > ${MAX_RASTER_PAGE_BYTES}).`,
          );
          continue;
        }
        results.push({ page: pageNum, buffer: await readFile(pagePath) });
      }
      return results;
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code)
          : '';
      const message = err instanceof Error ? err.message : String(err);
      if (code === 'ENOENT') {
        this.logger.warn(
          'pdftoppm binary is not installed on this host; skipping per-page PDF raster OCR fallback (usedOcr=false).',
        );
      } else {
        this.logger.warn(
          `pdftoppm per-page PDF rasterization skipped (${code || 'EXEC_ERROR'}): ${message}`,
        );
      }
      return [];
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async extractPdfWithLayoutAndOperators(
    unpdf: UnpdfModule,
    buffer: Buffer,
  ): Promise<{
    pageCount: number;
    pageTexts: string[];
    pageTextSpans: PdfPageTextSpan[];
    pdfOperatorAnomalies: PdfOperatorAnomaly[];
    pagesMeta: ParsedCvPageMeta[];
  }> {
    if (typeof unpdf.getDocumentProxy !== 'function') {
      const result = await unpdf.extractText(new Uint8Array(buffer), {
        mergePages: false,
      });
      const reportedPages = Math.max(1, result.totalPages || 1);
      if (reportedPages > MAX_PDF_PAGES) {
        throw new PayloadTooLargeException(
          `Uploaded PDF exceeds maximum allowed page count (${MAX_PDF_PAGES} pages).`,
        );
      }
      const pageTexts = Array.isArray(result.text)
        ? result.text
        : [result.text ?? ''];
      return {
        pageCount: reportedPages,
        pageTexts,
        pageTextSpans: [],
        pdfOperatorAnomalies: [],
        pagesMeta: pageTexts.map((txt, idx) => ({
          page: idx + 1,
          width: 612,
          height: 792,
          charCount: txt.trim().length,
          usedOcr: false,
          columnLayout: 'SINGLE' as const,
        })),
      };
    }

    const pdf = await unpdf.getDocumentProxy(new Uint8Array(buffer));
    try {
      const reportedPages = Math.max(1, pdf.numPages || 1);
      if (reportedPages > MAX_PDF_PAGES) {
        throw new PayloadTooLargeException(
          `Uploaded PDF exceeds maximum allowed page count (${MAX_PDF_PAGES} pages).`,
        );
      }

      let opsMap: PdfJsOpsMap | undefined;
      if (typeof unpdf.getResolvedPDFJS === 'function') {
        try {
          const pdfjs = await unpdf.getResolvedPDFJS();
          opsMap = pdfjs?.OPS;
        } catch {
          opsMap = undefined;
        }
      }

      const pageTexts: string[] = [];
      const allSpans: PdfPageTextSpan[] = [];
      const allAnomalies: PdfOperatorAnomaly[] = [];
      const pagesMeta: ParsedCvPageMeta[] = [];

      for (let pageNum = 1; pageNum <= reportedPages; pageNum += 1) {
        const page = await pdf.getPage(pageNum);
        try {
          const viewport = page.getViewport({ scale: 1 });
          const viewBox =
            Array.isArray(viewport.viewBox) && viewport.viewBox.length >= 4
              ? viewport.viewBox
              : [0, 0, viewport.width || 612, viewport.height || 792];
          const [vx0, vy0, vx1, vy1] = viewBox;
          const pageWidth = Math.max(1, vx1 - vx0);
          const pageHeight = Math.max(1, vy1 - vy0);

          const textContent = await page.getTextContent();
          const rawPageSpans: PdfPageTextSpan[] = [];

          for (const rawItem of textContent.items ?? []) {
            const text = typeof rawItem.str === 'string' ? rawItem.str : '';
            if (!text.trim()) {
              continue;
            }
            const transform =
              Array.isArray(rawItem.transform) && rawItem.transform.length >= 6
                ? rawItem.transform
                : [12, 0, 0, 12, 0, 0];
            const fontSize = roundPt(
              Math.hypot(transform[0], transform[1]) ||
                Math.hypot(transform[2], transform[3]) ||
                Math.abs(rawItem.height || 0) ||
                10,
            );
            const tx = Number(transform[4]) || 0;
            const ty = Number(transform[5]) || 0;
            const rawHeight = Math.max(Math.abs(rawItem.height || 0), fontSize, 1);
            const rawWidth = Math.max(Math.abs(rawItem.width || 0), 0);

            const isOffPage =
              tx < vx0 - OFF_PAGE_TOLERANCE_PT ||
              tx > vx1 + OFF_PAGE_TOLERANCE_PT ||
              ty < vy0 - OFF_PAGE_TOLERANCE_PT ||
              ty > vy1 + OFF_PAGE_TOLERANCE_PT;

            const normX = clamp01((tx - vx0) / pageWidth);
            const normTop = clamp01((vy1 - (ty + rawHeight)) / pageHeight);
            const normWidth = clamp01(rawWidth / pageWidth);
            const normHeight = clamp01(rawHeight / pageHeight);

            if (isOffPage && allAnomalies.length < MAX_ANOMALY_RECORDS_PER_DOC) {
              allAnomalies.push({
                type: 'OFF_PAGE_TEXT',
                page: pageNum,
                snippet: text.trim().slice(0, 240),
                charCount: text.trim().length,
                fontSize,
                x: normX,
                top: normTop,
                width: normWidth,
                height: normHeight,
              });
            }

            if (
              fontSize > 0 &&
              fontSize < MICRO_FONT_PT_THRESHOLD &&
              allAnomalies.length < MAX_ANOMALY_RECORDS_PER_DOC
            ) {
              allAnomalies.push({
                type: 'MICRO_FONT',
                page: pageNum,
                snippet: text.trim().slice(0, 240),
                charCount: text.trim().length,
                fontSize,
                x: normX,
                top: normTop,
                width: normWidth,
                height: normHeight,
              });
            }

            rawPageSpans.push({
              page: pageNum,
              x: normX,
              top: normTop,
              width: normWidth,
              height: normHeight,
              text: text.normalize('NFC'),
              fontSize,
            });
          }

          if (typeof page.getOperatorList === 'function') {
            try {
              const opList = await page.getOperatorList();
              const opAnomalies = inspectPdfOperatorListAnomalies(
                opList,
                pageNum,
                viewport,
                opsMap,
              );
              for (const anomaly of opAnomalies) {
                if (allAnomalies.length >= MAX_ANOMALY_RECORDS_PER_DOC) {
                  break;
                }
                const duplicate = allAnomalies.some(
                  (existing) =>
                    existing.type === anomaly.type &&
                    existing.page === anomaly.page &&
                    existing.snippet === anomaly.snippet,
                );
                if (!duplicate) {
                  allAnomalies.push(anomaly);
                }
              }
            } catch (opErr) {
              this.logger.warn(
                `PDF operator list inspection skipped on page ${pageNum}: ${opErr instanceof Error ? opErr.message : String(opErr)}`,
              );
            }
          }

          const { ordered, columnLayout } = orderSpansColumnAware(rawPageSpans);
          const renderedPageText = renderOrderedSpansToText(ordered);

          allSpans.push(...ordered);
          pageTexts.push(renderedPageText);
          pagesMeta.push({
            page: pageNum,
            width: roundPt(pageWidth),
            height: roundPt(pageHeight),
            charCount: renderedPageText.trim().length,
            usedOcr: false,
            columnLayout,
          });
        } finally {
          try {
            page.cleanup?.();
          } catch {
            // ignore page cleanup failure
          }
        }
      }

      return {
        pageCount: reportedPages,
        pageTexts,
        pageTextSpans: allSpans,
        pdfOperatorAnomalies: allAnomalies,
        pagesMeta,
      };
    } finally {
      if (typeof pdf.destroy === 'function') {
        await pdf.destroy().catch(() => undefined);
      } else if (typeof pdf.cleanup === 'function') {
        await Promise.resolve(pdf.cleanup()).catch(() => undefined);
      }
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
    let pageTextSpans: PdfPageTextSpan[] | undefined;
    let pdfOperatorAnomalies: PdfOperatorAnomaly[] | undefined;
    let pagesMeta: ParsedCvPageMeta[] | undefined;
    let ocrPages: number[] | undefined;

    if (mimeType === 'application/pdf') {
      let pageTexts: string[] = [];
      try {
        const unpdf = await this.loadUnpdf();
        const layoutResult = await this.extractPdfWithLayoutAndOperators(unpdf, buffer);
        pageCount = layoutResult.pageCount;
        pageTexts = layoutResult.pageTexts;
        pageTextSpans = layoutResult.pageTextSpans;
        pdfOperatorAnomalies = layoutResult.pdfOperatorAnomalies;
        pagesMeta = layoutResult.pagesMeta;
        extractedText = pageTexts.join('\n');
      } catch (err) {
        if (err instanceof PayloadTooLargeException) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : 'unreadable PDF stream';
        throw new BadRequestException(`Failed to extract text from PDF file: ${msg}`);
      }

      // Per-page text-density OCR detection: triggers OCR on individual sparse pages (< 30 chars/page)
      // as well as wholly scanned/low-text PDFs (< 50 total chars).
      let sparsePageNumbers: number[] = [];
      if (pageTexts.length === pageCount) {
        for (let i = 0; i < pageTexts.length; i += 1) {
          if (pageTexts[i].trim().length < LOCAL_CV_PARSER_CONFIG.ocrThresholdCharsPerPage) {
            sparsePageNumbers.push(i + 1);
          }
        }
      } else if (
        extractedText.trim().length < PDF_OCR_FALLBACK_MIN_CHARS ||
        extractedText.trim().length / Math.max(1, pageCount) <
          LOCAL_CV_PARSER_CONFIG.ocrThresholdCharsPerPage
      ) {
        const maxFallback = Math.min(LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages, pageCount);
        sparsePageNumbers = Array.from({ length: maxFallback }, (_, idx) => idx + 1);
      }

      sparsePageNumbers = sparsePageNumbers.slice(
        0,
        LOCAL_CV_PARSER_CONFIG.maxPdfRasterPages,
      );

      if (sparsePageNumbers.length > 0) {
        try {
          const rasterizedPages = await this.rasterizeSpecificPdfPages(
            buffer,
            sparsePageNumbers,
          );
          if (rasterizedPages.length > 0) {
            const ocredPageNumbers: number[] = [];
            const workingPageTexts =
              pageTexts.length === pageCount
                ? [...pageTexts]
                : Array.from({ length: pageCount }, (_, i) =>
                    i === 0 ? extractedText : '',
                  );

            for (const { page: pageNum, buffer: pngPage } of rasterizedPages) {
              const pageOcrText = (await this.runLocalOcr(pngPage)).trim();
              const existingLen = (workingPageTexts[pageNum - 1] ?? '').trim().length;
              if (pageOcrText.length > 0 && pageOcrText.length > existingLen) {
                workingPageTexts[pageNum - 1] = pageOcrText;
                ocredPageNumbers.push(pageNum);
                if (pagesMeta && pagesMeta[pageNum - 1]) {
                  pagesMeta[pageNum - 1] = {
                    ...pagesMeta[pageNum - 1],
                    charCount: pageOcrText.length,
                    usedOcr: true,
                  };
                }
              }
            }

            if (ocredPageNumbers.length > 0) {
              extractedText = workingPageTexts
                .filter((t) => t.trim().length > 0)
                .join('\n');
              usedOcr = true;
              ocrPages = ocredPageNumbers;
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
          ocrPages = [1];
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
      ...(pageTextSpans !== undefined ? { pageTextSpans } : {}),
      ...(pdfOperatorAnomalies !== undefined ? { pdfOperatorAnomalies } : {}),
      ...(pagesMeta !== undefined ? { pagesMeta } : {}),
      ...(ocrPages !== undefined ? { ocrPages } : {}),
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

      let matchedHeader = false;
      for (const entry of SECTION_PATTERNS) {
        const match = entry.pattern.exec(normalizedLine);
        if (match) {
          current = entry.key;
          const inlineBody = (match[2] ?? '').trim();
          if (inlineBody.length > 0) {
            buckets[current].push(inlineBody);
          }
          matchedHeader = true;
          break;
        }
      }

      if (matchedHeader) {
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
