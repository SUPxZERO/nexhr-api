import { Injectable } from '@nestjs/common';

export type SupportedCvMimeType =
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'text/plain';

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

export const LOCAL_CV_PARSER_CONFIG: LocalParserPipelineConfig = {
  queueName: 'cv-eval-local',
  concurrency: 8,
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

@Injectable()
export class ZeroCostParserOcrService {
  verifyMagicBytes(headerBytes: Uint8Array): MagicByteCheckResult {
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
      return {
        valid: true,
        detectedMime: 'text/plain',
        reason: 'Plain text UTF-8 header detected.',
      };
    }

    return {
      valid: false,
      detectedMime: 'UNKNOWN',
      reason: 'Unsupported or malformed file signature.',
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
      ? this.verifyMagicBytes(input.headerBytes)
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
