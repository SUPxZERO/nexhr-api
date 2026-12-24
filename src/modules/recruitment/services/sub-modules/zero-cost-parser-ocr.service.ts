import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import * as mammoth from 'mammoth';

export const CV_OCR_RUNNER = Symbol('CV_OCR_RUNNER');

export type CvOcrRunner = (
  buffer: Buffer,
  languages: readonly string[],
) => Promise<string>;

export type SupportedCvMimeType =
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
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
  'text/plain',
  'text/markdown',
]);

const EXTENSION_MIME_MAP: Record<string, SupportedCvMimeType> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
};

export const LOCAL_CV_PARSER_CONFIG: LocalParserPipelineConfig = {
  queueName: 'cv-eval-local',
  concurrency: 8,
  maxFileSizeBytes: 10 * 1024 * 1024, // 10 MB cap
  ocrThresholdCharsPerPage: 30,
  bakedLanguages: ['eng', 'khm'],
  externalApiCallsAllowed: false,
  marginalCostUsd: 0,
};

const SECTION_PATTERNS: ReadonlyArray<{ key: CvSectionKey; pattern: RegExp }> = [
  { key: 'SUMMARY', pattern: /^(?:summary|profile|objective|résumé|profil|សង្ខេប)\b/i },
  {
    key: 'EXPERIENCE',
    pattern: /^(?:experience|work history|employment|expérience|បទពិសោធន៍)\b/i,
  },
  {
    key: 'EDUCATION',
    pattern: /^(?:education|academic|qualifications|formation|ការអប់រំ)\b/i,
  },
  { key: 'SKILLS', pattern: /^(?:skills|competencies|technical skills|compétences|ជំនាញ)\b/i },
  { key: 'LANGUAGES', pattern: /^(?:languages|langues|ភាសា)\b/i },
  { key: 'CONTACT', pattern: /^(?:contact|coordonnées|ទំនាក់ទំនង)\b/i },
];

export const PDF_OCR_FALLBACK_MIN_CHARS = 50;

interface TesseractWorkerLike {
  recognize: (image: Buffer) => Promise<{ data?: { text?: string } }>;
  terminate: () => Promise<unknown>;
}

interface TesseractModuleLike {
  createWorker: (langs?: string | string[]) => Promise<TesseractWorkerLike>;
}

// ESM-safe dynamic import so CommonJS TypeScript compiles cleanly without downgrading to require().
const importEsmModule = new Function(
  'specifier',
  'return import(specifier)',
) as (specifier: string) => Promise<unknown>;

function getFileExtension(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  return lastDot >= 0 ? lower.slice(lastDot) : '';
}

@Injectable()
export class ZeroCostParserOcrService {
  private readonly logger = new Logger(ZeroCostParserOcrService.name);
  private unpdfPromise: Promise<UnpdfModule> | null = null;

  constructor(
    @Optional()
    @Inject(CV_OCR_RUNNER)
    private readonly ocrRunner?: CvOcrRunner,
  ) {}

  private loadUnpdf(): Promise<UnpdfModule> {
    if (!this.unpdfPromise) {
      this.unpdfPromise = importEsmModule('unpdf') as Promise<UnpdfModule>;
    }
    return this.unpdfPromise;
  }

  /**
   * Conditional local OCR fallback using tesseract.js (eng+khm).
   * Guarded cleanly so offline/missing traineddata errors never crash uploads.
   */
  async runLocalOcr(buffer: Buffer): Promise<string> {
    if (this.ocrRunner) {
      return this.ocrRunner(buffer, LOCAL_CV_PARSER_CONFIG.bakedLanguages);
    }

    const tesseract = (await importEsmModule('tesseract.js')) as TesseractModuleLike;
    const worker = await tesseract.createWorker([...LOCAL_CV_PARSER_CONFIG.bakedLanguages]);
    try {
      const result = await worker.recognize(buffer);
      return result?.data?.text ?? '';
    } finally {
      await worker.terminate().catch(() => undefined);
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
      return { valid: true, detectedMime: 'application/pdf', reason: 'PDF magic bytes matched.' };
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
        detectedMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        reason: 'DOCX ZIP magic bytes matched.',
      };
    }

    // Plain ASCII/UTF-8 check (no NUL bytes in sample)
    const hasNull = headerBytes.slice(0, 64).some((b) => b === 0x00);
    if (!hasNull && headerBytes.length > 0) {
      const ext = fileName ? getFileExtension(fileName) : '';
      return {
        valid: true,
        detectedMime: ext === '.md' ? 'text/markdown' : 'text/plain',
        reason: ext === '.md' ? 'Markdown UTF-8 text detected.' : 'Plain text UTF-8 header detected.',
      };
    }

    return {
      valid: false,
      detectedMime: 'UNKNOWN',
      reason: 'Unsupported or malformed file signature.',
    };
  }

  resolveAllowedMimeType(
    fileName: string,
    headerBytes: Uint8Array,
    declaredMime?: string,
  ): SupportedCvMimeType {
    const normalizedDeclared = declaredMime?.split(';')[0]?.trim().toLowerCase();
    if (normalizedDeclared && !ALLOWED_MIME_TYPES.has(normalizedDeclared)) {
      throw new UnsupportedMediaTypeException(
        `Unsupported CV MIME type "${normalizedDeclared}". Allowed: PDF, DOCX, TXT, MD.`,
      );
    }

    const ext = getFileExtension(fileName);
    const extMime = ext ? EXTENSION_MIME_MAP[ext] : undefined;
    if (ext && !extMime) {
      throw new UnsupportedMediaTypeException(
        `Unsupported CV file extension "${ext}". Allowed: .pdf, .docx, .txt, .md.`,
      );
    }

    const magic = this.verifyMagicBytes(headerBytes, fileName);
    if (!magic.valid || magic.detectedMime === 'UNKNOWN') {
      throw new UnsupportedMediaTypeException(
        `Invalid or unsupported CV file signature (${magic.reason}).`,
      );
    }

    if (extMime === 'application/pdf' && magic.detectedMime !== 'application/pdf') {
      throw new BadRequestException('Corrupt or spoofed PDF file: missing %PDF- signature.');
    }
    if (
      extMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' &&
      magic.detectedMime !== 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      throw new BadRequestException('Corrupt or spoofed DOCX file: missing ZIP/OOXML signature.');
    }

    if (extMime) {
      return extMime;
    }
    if (normalizedDeclared && ALLOWED_MIME_TYPES.has(normalizedDeclared)) {
      return normalizedDeclared as SupportedCvMimeType;
    }
    return magic.detectedMime;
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
      new Uint8Array(buffer.subarray(0, 64)),
      declaredMime,
    );

    let extractedText = '';
    let pageCount = 1;
    let usedOcr = false;

    if (mimeType === 'application/pdf') {
      try {
        const unpdf = await this.loadUnpdf();
        const result = await unpdf.extractText(new Uint8Array(buffer), { mergePages: true });
        extractedText = Array.isArray(result.text) ? result.text.join('\n') : result.text;
        pageCount = Math.max(1, result.totalPages || 1);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unreadable PDF stream';
        throw new BadRequestException(`Failed to extract text from PDF file: ${msg}`);
      }

      if (extractedText.trim().length < PDF_OCR_FALLBACK_MIN_CHARS) {
        try {
          const ocrText = await this.runLocalOcr(buffer);
          if (ocrText.trim().length > extractedText.trim().length) {
            extractedText = ocrText;
            usedOcr = true;
          }
        } catch (err) {
          this.logger.warn(
            `tesseract.js OCR fallback skipped for "${fileName}": ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } else if (
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ) {
      try {
        const result = await mammoth.extractRawText({ buffer });
        extractedText = result.value ?? '';
        pageCount = Math.max(1, Math.ceil(extractedText.length / 3000));
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'unreadable DOCX archive';
        throw new BadRequestException(`Failed to extract text from DOCX file: ${msg}`);
      }
    } else {
      extractedText = buffer.toString('utf8');
      pageCount = Math.max(1, Math.ceil(extractedText.length / 3000));
    }

    const ocrDecision = this.shouldTriggerLocalOcr(extractedText.trim().length, pageCount);
    const sections = this.segmentSections(extractedText);

    return {
      fileName,
      mimeType,
      magicByteValid: true,
      pageCount,
      charsPerPage: ocrDecision.charsPerPage,
      usedOcr: usedOcr || ocrDecision.trigger,
      ocrLanguages: usedOcr || ocrDecision.trigger ? LOCAL_CV_PARSER_CONFIG.bakedLanguages : [],
      rawText: extractedText,
      sections,
      engine: 'LOCAL_ZERO_COST',
      marginalCostUsd: 0,
      processingMs: Date.now() - startedAt,
    };
  }

  shouldTriggerLocalOcr(extractedCharCount: number, pageCount: number): OcrFallbackDecision {
    const safePages = Math.max(1, Math.floor(pageCount));
    const charsPerPage = Number((Math.max(0, extractedCharCount) / safePages).toFixed(2));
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
      const trimmed = rawLine.trim();
      if (!trimmed) {
        continue;
      }

      const matched = SECTION_PATTERNS.find((entry) => entry.pattern.test(trimmed));
      if (matched) {
        current = matched.key;
        continue;
      }
      buckets[current].push(trimmed);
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

    const pageCount = Math.max(1, input.pageCount ?? 1);
    const ocrDecision = this.shouldTriggerLocalOcr(input.extractedText.trim().length, pageCount);
    const sections = this.segmentSections(input.extractedText);

    return {
      fileName: input.fileName,
      mimeType: magic.detectedMime,
      magicByteValid: magic.valid,
      pageCount,
      charsPerPage: ocrDecision.charsPerPage,
      usedOcr: ocrDecision.trigger,
      ocrLanguages: ocrDecision.trigger ? LOCAL_CV_PARSER_CONFIG.bakedLanguages : [],
      rawText: input.extractedText,
      sections,
      engine: 'LOCAL_ZERO_COST',
      marginalCostUsd: 0,
      processingMs: Date.now() - startedAt,
    };
  }
}
