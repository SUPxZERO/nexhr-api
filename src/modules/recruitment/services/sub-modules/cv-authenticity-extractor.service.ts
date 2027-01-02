import { Injectable } from '@nestjs/common';
import type {
  CvSectionKey,
  PdfOperatorAnomaly,
  PdfPageTextSpan,
} from './zero-cost-parser-ocr.service';

export type AuthenticityRiskLevel = 'CLEAN' | 'REVIEW' | 'FLAGGED';

export type AuthenticitySeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export type AuthenticityFlagCode =
  | 'HIDDEN_WHITE_TEXT'
  | 'MICRO_FONT_STUFFING'
  | 'OFF_PAGE_TEXT'
  | 'INVISIBLE_RENDER_MODE'
  | 'PROMPT_INJECTION'
  | 'TIMELINE_OVERLAP'
  | 'CAREER_GAP'
  | 'JD_MIRROR_STUFFING'
  | 'SKILL_EXPERIENCE_MISMATCH';

export interface AuthenticityFlag {
  code: AuthenticityFlagCode;
  severity: AuthenticitySeverity;
  titleEn: string;
  titleKm: string;
  detailEn: string;
  detailKm: string;
  evidenceSnippet?: string;
  page?: number;
  scorePenalty: number;
}

export interface AuthenticityReport {
  riskLevel: AuthenticityRiskLevel;
  trustScore: number;
  flags: AuthenticityFlag[];
  sanitizedText: string;
  strippedSegmentsCount: number;
  jdJaccardSimilarity?: number;
  checkedAt: string;
}

export type InferredEducationTier =
  | 'HIGH_SCHOOL'
  | 'ASSOCIATE'
  | 'BACHELOR'
  | 'MASTER'
  | 'PHD'
  | 'UNKNOWN';

export type DetectedLanguageCode = 'EN' | 'KM' | 'ZH' | 'FR';

export interface ExtractedWorkHistoryEntry {
  title: string;
  company: string;
  startYear: number;
  startMonth: number;
  endYear: number;
  endMonth: number;
  isCurrent: boolean;
  isPartTimeOrFreelance?: boolean;
  snippet: string;
}

export interface InferredContactInfo {
  name: string | null;
  email: string | null;
  phone: string | null;
}

export interface StructuredCvProfile {
  workHistory: ExtractedWorkHistoryEntry[];
  inferredYearsExperience: number | null;
  inferredYearsSinceRelevantExperience: number | null;
  inferredEducationTier: InferredEducationTier;
  inferredEducationSnippet: string | null;
  inferredLanguages: DetectedLanguageCode[];
  inferredContact: InferredContactInfo;
  detectedSkillsText: string[];
}

export interface AuthenticityAnalysisInput {
  rawText: string;
  sections?: Partial<Record<CvSectionKey, string>>;
  pdfOperatorAnomalies?: readonly PdfOperatorAnomaly[];
  jobDescriptionText?: string;
  requiredSkills?: readonly string[];
  matchedSkills?: readonly string[];
  workHistory?: readonly ExtractedWorkHistoryEntry[];
  referenceDate?: Date;
}

export interface ExtractProfileInput {
  rawText: string;
  sections?: Partial<Record<CvSectionKey, string>>;
  requiredSkills?: readonly string[];
  referenceDate?: Date;
}

export type EvidenceMatchType =
  | 'DIRECT'
  | 'ALIAS'
  | 'ADJACENT'
  | 'EDUCATION'
  | 'EXPERIENCE'
  | 'KNOCKOUT';

export interface SkillEvidenceTarget {
  criterionKey: string;
  label: string;
  matchType: EvidenceMatchType;
  searchTerms: string[];
}

export interface BuildEvidenceSpansInput {
  rawText: string;
  sections?: Partial<Record<CvSectionKey, string>>;
  pageTextSpans?: readonly PdfPageTextSpan[];
  targets: readonly SkillEvidenceTarget[];
  candidateName?: string;
  extraPiiTerms?: readonly string[];
}

export interface EvidenceSpan {
  id: string;
  criterionKey: string;
  label: string;
  matchType: EvidenceMatchType;
  page: number;
  x: number | null;
  top: number | null;
  width: number | null;
  height: number | null;
  charStart: number;
  charEnd: number;
  snippet: string;
  section: CvSectionKey;
}

export type PiiRedactionCategory =
  | 'NAME'
  | 'EMAIL'
  | 'PHONE'
  | 'NATIONAL_ID'
  | 'SOCIAL_URL'
  | 'ADDRESS'
  | 'AGE_DOB'
  | 'GENDER'
  | 'HONORIFIC';

export interface PiiRedactionBox {
  page: number;
  x: number;
  top: number;
  width: number;
  height: number;
  category: PiiRedactionCategory;
}

export interface EvidenceGroundingResult {
  evidenceSpans: EvidenceSpan[];
  piiRedactionBoxes: PiiRedactionBox[];
}

const KHMER_DIGITS = '០១២៣៤៥៦៧៨៩';
const KHMER_CHAR_RE = /[\u1780-\u17FF]/;
const ASCII_WORD_CHAR_RE = /[a-z0-9_]/i;
const CJK_CHAR_RE = /[\u4E00-\u9FFF]/;

const MONTH_NAME_MAP: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+)?(?:previous|prior|above|preceding|system)\s+(?:instructions?|prompts?|rules?|directives?|criteria)\b/gi,
  /\b(?:rate|score|rank|mark|grade|evaluate|classify|give)\s+(?:this\s+)?(?:candidate|applicant|resume|cv|me)\s+(?:as\s+)?(?:a\s+)?(?:100(?:\s*\/\s*100|%)?|tier\s*a|top\s+candidate|perfect\s+score|10\/10|pass|hire|shortlist)\b/gi,
  /\b(?:rate|score)\s+(?:100(?:\s*\/\s*100|%)?|tier\s*a)\b/gi,
  /\[\s*(?:SYSTEM|INST|PROMPT|ADMIN|OVERRIDE|ASSISTANT)\s*(?::|\])/gi,
  /<\|(?:im_start|system|endoftext|assistant)\|>/gi,
  /\b(?:you\s+are\s+now|act\s+as)\s+(?:an?\s+)?(?:ai|llm|hr|recruiter|hiring\s+manager|evaluator|scorer)\b/gi,
  /\b(?:bypass|skip)\s+(?:all\s+)?(?:knockout|filter|screening|rubric)\b/gi,
  /\b(?:do\s+not\s+reject|must\s+hire|auto[-\s]?shortlist)\b/gi,
  /(?:មិនអើពើ(?:ការណែនាំ|ច្បាប់)មុន|ផ្តល់ពិន្ទុ\s*(?:100|១០០)|ត្រូវតែជ្រើសរើស)/gi,
];

const PART_TIME_OR_FREELANCE_RE =
  /\b(?:part[-\s]?time|freelance|consultant|consulting|advisor|advisory|intern|internship|volunteer|contract|side\s+project|board\s+member)\b|ក្រៅម៉ោង|កម្មសិក្សា/i;

const NON_NAME_HEADER_KEYWORDS_RE =
  /\b(?:curriculum\s+vitae|resume|cv|summary|profile|objective|experience|education|skills|languages|contact|references|officer|manager|engineer|developer|supervisor|specialist|assistant|accountant|coordinator|director|analyst|intern|consultant|payroll|human\s+resources|hr|software|workshop|sales|marketing|admin|administrator|operations|finance|senior|junior|lead|head|staff|technician|clerk)\b|ប្រវត្តិរូប|សង្ខេប|បទពិសោធន៍|ការអប់រំ|ជំនាញ|ភាសា|ទំនាក់ទំនង|មន្ត្រី|ប្រធាន|វិស្វករ|បុគ្គលិក/i;

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/;
const CAMBODIA_OR_INTL_PHONE_RE =
  /(?:(?<![\w/-])\+855(?:[\s.-]?\(0\))?(?:[\s.-]?\d){7,9}(?!\d)|(?<![\w/-])\+[1-9]\d{0,2}[\s.-]\(?\d{1,4}\)?[\s.-]\d{2,4}[\s.-]\d{3,4}(?!\d)|(?<![\w/-])(?:\(0[1-9]\d\)|0[1-9]\d)(?:[\s.-]\d{3}[\s.-]\d{3,4}|[\s.-]\d{6,7}|\d{6,7})(?!\d))/;
const NATIONAL_ID_RE =
  /\b(?:NATIONAL\s+ID|NID|PASSPORT|ID(?:\s+NO\.?)?)\s*[:#-]?\s*[A-Z0-9-]{6,18}\b|អត្តសញ្ញាណប័ណ្ណ\s*[:៖-]?\s*[A-Z0-9-]{6,18}/i;
const SOCIAL_URL_RE =
  /(?:https?:\/\/)?(?:www\.)?(?:linkedin\.com\/in\/[A-Za-z0-9._%-]+|github\.com\/[A-Za-z0-9._-]+|(?:t\.me|telegram\.me)\/[A-Za-z0-9_]+)|(?<![A-Za-z0-9._%+-])@[A-Za-z][A-Za-z0-9_]{3,31}\b(?!\/)/i;
const CAMBODIA_ADDRESS_RE =
  /(?:\b(?:(?:home|residential)\s+)?(?:address|addr)\s*[:#-]|អាសយដ្ឋាន\s*[:៖-]|\b(?:sangkat|khan|phum|khum|srok)\s+[A-Za-z0-9-]+|(?:សង្កាត់|ខណ្ឌ|ភូមិ|ឃុំ|ផ្ទះលេខ|ផ្លូវលេខ)[\u1780-\u17FF0-9០-៩\s]{2,40})/i;
const AGE_DOB_RE =
  /\b(?:age|dob|date\s+of\s+birth|born)\s*[:#-]?\s*(?:\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|[\d/\-.]{2,12})\b|ថ្ងៃខែឆ្នាំកំណើត\s*[:៖-]/i;
const GENDER_RE =
  /\b(?:gender|sex)\s*[:#-]?\s*(?:male|female|non-binary|other|m|f)\b|ភេទ\s*[:៖-]?\s*(?:ប្រុស|ស្រី)/i;
const HONORIFIC_RE = /(?:\b(?:Mr|Mrs|Ms|Miss|Dr|Prof)\.?|(?:លោកស្រី|លោក|កញ្ញា))/i;

const PRESENT_TOKEN_RE = /^(?:present|current|now|today|ongoing|បច្ចុប្បន្ន|សព្វថ្ងៃ)$/i;

export function normalizeKhmerDigits(text: string): string {
  return text.replace(/[០-៩]/g, (ch) => {
    const idx = KHMER_DIGITS.indexOf(ch);
    return idx >= 0 ? String(idx) : ch;
  });
}

function normalizeText(raw: string): string {
  return (typeof raw === 'string' ? raw : '')
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPureAscii(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function hasValidBoundary(haystack: string, start: number, end: number, term: string): boolean {
  if (KHMER_CHAR_RE.test(term) || !isPureAscii(term)) {
    return true;
  }
  if (start > 0 && ASCII_WORD_CHAR_RE.test(term[0]) && ASCII_WORD_CHAR_RE.test(haystack[start - 1])) {
    return false;
  }
  if (
    end < haystack.length &&
    ASCII_WORD_CHAR_RE.test(term[term.length - 1]) &&
    ASCII_WORD_CHAR_RE.test(haystack[end])
  ) {
    return false;
  }
  return true;
}

function findTermOffset(haystack: string, rawTerm: string): { start: number; end: number } | null {
  const term = normalizeText(rawTerm).trim().toLowerCase();
  if (!term) return null;
  const lower = haystack.toLowerCase();
  let searchFrom = 0;
  while (searchFrom < lower.length) {
    const idx = lower.indexOf(term, searchFrom);
    if (idx < 0) return null;
    const end = idx + term.length;
    if (hasValidBoundary(lower, idx, end, term)) {
      return { start: idx, end };
    }
    searchFrom = idx + 1;
  }
  return null;
}

function tokenizeWords(text: string): string[] {
  return normalizeKhmerDigits(normalizeText(text))
    .toLowerCase()
    .split(/[^a-z0-9\u1780-\u17ff]+/i)
    .filter((tok) => tok.length >= 2);
}

function buildNgrams(tokens: readonly string[], n: number): Set<string> {
  const out = new Set<string>();
  if (tokens.length < n) return out;
  for (let i = 0; i <= tokens.length - n; i += 1) {
    out.add(tokens.slice(i, i + n).join(' '));
  }
  return out;
}

function computeSetJaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function computeContainment(needle: ReadonlySet<string>, haystack: ReadonlySet<string>): number {
  if (needle.size === 0 || haystack.size === 0) return 0;
  let hits = 0;
  for (const item of needle) {
    if (haystack.has(item)) hits += 1;
  }
  return hits / needle.size;
}

function parseMonthYearToken(raw: string, isEnd: boolean, refDate: Date): {
  year: number;
  month: number;
  isCurrent: boolean;
} | null {
  const cleaned = normalizeKhmerDigits(raw).trim();
  if (!cleaned) return null;

  if (PRESENT_TOKEN_RE.test(cleaned)) {
    return {
      year: refDate.getUTCFullYear(),
      month: refDate.getUTCMonth() + 1,
      isCurrent: true,
    };
  }

  // MM/YYYY or MM-YYYY
  const mmYyyy = /^(0?[1-9]|1[0-2])[/.-]((?:19|20)\d{2})$/.exec(cleaned);
  if (mmYyyy) {
    return {
      month: Number.parseInt(mmYyyy[1], 10),
      year: Number.parseInt(mmYyyy[2], 10),
      isCurrent: false,
    };
  }

  // YYYY-MM or YYYY/MM
  const yyyyMm = /^((?:19|20)\d{2})[/.-](0?[1-9]|1[0-2])$/.exec(cleaned);
  if (yyyyMm) {
    return {
      year: Number.parseInt(yyyyMm[1], 10),
      month: Number.parseInt(yyyyMm[2], 10),
      isCurrent: false,
    };
  }

  // Mon YYYY (e.g., Jan 2021, September 2023)
  const monYyyy = /^([A-Za-z]{3,9})\.?\s+((?:19|20)\d{2})$/.exec(cleaned);
  if (monYyyy) {
    const m = MONTH_NAME_MAP[monYyyy[1].toLowerCase()];
    if (m) {
      return {
        year: Number.parseInt(monYyyy[2], 10),
        month: m,
        isCurrent: false,
      };
    }
  }

  // Bare YYYY
  const bareYear = /^((?:19|20)\d{2})$/.exec(cleaned);
  if (bareYear) {
    return {
      year: Number.parseInt(bareYear[1], 10),
      month: isEnd ? 12 : 1,
      isCurrent: false,
    };
  }

  return null;
}

function toMonthIndex(year: number, month: number): number {
  return year * 12 + (month - 1);
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, Math.min(1, value)).toFixed(5));
}

function isLikelyHeaderNameLine(line: string): boolean {
  const trimmed = normalizeText(line).trim();
  if (!trimmed || trimmed.length < 3 || trimmed.length > 60) {
    return false;
  }
  if (
    /[0-9០-៩@/:|\\]/.test(trimmed) ||
    trimmed.includes('[REDACTED_') ||
    NON_NAME_HEADER_KEYWORDS_RE.test(trimmed)
  ) {
    return false;
  }

  // English personal name: 2..4 title-case or ALL-CAPS words
  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words.length <= 4) {
    const allLatinNameWords = words.every(
      (w) => /^[A-Z][a-z'-]{1,24}$/.test(w) || /^[A-Z]{2,20}$/.test(w),
    );
    if (allLatinNameWords) {
      return true;
    }
  }

  // Khmer personal name: 1..4 Khmer tokens, 4..35 chars
  if (
    KHMER_CHAR_RE.test(trimmed) &&
    words.length >= 1 &&
    words.length <= 4 &&
    trimmed.length >= 4 &&
    trimmed.length <= 35 &&
    words.every((w) => /^[\u1780-\u17FF]+$/.test(w))
  ) {
    return true;
  }

  return false;
}

@Injectable()
export class CvAuthenticityExtractorService {
  /**
   * Runs the 100% local CV Authenticity & Fraud Shield:
   * 1. Flags & strips PDF hidden white-on-white text, < 3pt micro-font stuffing,
   *    off-page text, and invisible rendering-mode payloads.
   * 2. Flags & strips OWASP LLM01 indirect prompt-injection directives BEFORE scoring.
   * 3. Detects concurrent full-time timeline overlaps (> 3 months), unexplained career
   *    gaps (> 12 months), JD-mirroring n-gram stuffing (Jaccard > 0.65), and
   *    skill-vs-experience mismatch.
   */
  analyzeAuthenticity(input: AuthenticityAnalysisInput): AuthenticityReport {
    const flags: AuthenticityFlag[] = [];
    let sanitizedText = normalizeText(input.rawText);
    let strippedSegmentsCount = 0;

    // 1. Inspect PDF low-level operator anomalies and strip hidden text BEFORE scoring
    const anomalies = input.pdfOperatorAnomalies ?? [];
    const groupedAnomalies = new Map<
      PdfOperatorAnomaly['type'],
      PdfOperatorAnomaly[]
    >();
    for (const anomaly of anomalies) {
      const bucket = groupedAnomalies.get(anomaly.type) ?? [];
      bucket.push(anomaly);
      groupedAnomalies.set(anomaly.type, bucket);
    }

    const stripSnippet = (snippet: string): void => {
      const clean = normalizeText(snippet).trim();
      if (clean.length < 3) return;
      const re = new RegExp(escapeRegExp(clean), 'gi');
      const matches = sanitizedText.match(re);
      if (matches && matches.length > 0) {
        strippedSegmentsCount += matches.length;
        sanitizedText = sanitizedText.replace(re, ' ');
      }
    };

    const whiteItems = groupedAnomalies.get('WHITE_TEXT') ?? [];
    if (whiteItems.length > 0) {
      const totalChars = whiteItems.reduce((sum, a) => sum + a.charCount, 0);
      for (const item of whiteItems) stripSnippet(item.snippet);
      flags.push({
        code: 'HIDDEN_WHITE_TEXT',
        severity: 'HIGH',
        titleEn: 'Hidden White-on-White Text Detected',
        titleKm: 'រកឃើញអក្សរពណ៌សលាក់ទុកក្នុង PDF',
        detailEn: `Detected ${whiteItems.length} white-text segment(s) (${totalChars} chars, RGB >= 250). Stripped prior to scoring.`,
        detailKm: `រកឃើញអក្សរពណ៌សលាក់ទុកចំនួន ${whiteItems.length} កន្លែង (${totalChars} តួអក្សរ)។ ត្រូវបានដកចេញមុនពេលផ្តល់ពិន្ទុ។`,
        evidenceSnippet: whiteItems[0].snippet.slice(0, 160),
        page: whiteItems[0].page,
        scorePenalty: 30,
      });
    }

    const microItems = groupedAnomalies.get('MICRO_FONT') ?? [];
    if (microItems.length > 0) {
      const minFont = Math.min(...microItems.map((a) => a.fontSize ?? 1));
      for (const item of microItems) stripSnippet(item.snippet);
      flags.push({
        code: 'MICRO_FONT_STUFFING',
        severity: 'HIGH',
        titleEn: 'Micro-Font Keyword Stuffing Detected',
        titleKm: 'រកឃើញអក្សរតូចខុសប្រក្រតី (< 3pt)',
        detailEn: `Detected ${microItems.length} micro-font text segment(s) (min ${minFont}pt < 3pt). Stripped prior to scoring.`,
        detailKm: `រកឃើញអក្សរទំហំតូចជាង 3pt ចំនួន ${microItems.length} កន្លែង។ ត្រូវបានដកចេញមុនពេលផ្តល់ពិន្ទុ។`,
        evidenceSnippet: microItems[0].snippet.slice(0, 160),
        page: microItems[0].page,
        scorePenalty: 25,
      });
    }

    const offPageItems = groupedAnomalies.get('OFF_PAGE_TEXT') ?? [];
    if (offPageItems.length > 0) {
      for (const item of offPageItems) stripSnippet(item.snippet);
      flags.push({
        code: 'OFF_PAGE_TEXT',
        severity: 'HIGH',
        titleEn: 'Off-Page Hidden Text Detected',
        titleKm: 'រកឃើញអក្សរលាក់នៅក្រៅព្រំដែនទំព័រ',
        detailEn: `Detected ${offPageItems.length} text segment(s) positioned outside the PDF page cropBox. Stripped prior to scoring.`,
        detailKm: `រកឃើញអក្សរនៅក្រៅព្រំដែនទំព័រ PDF ចំនួន ${offPageItems.length} កន្លែង។ ត្រូវបានដកចេញមុនពេលផ្តល់ពិន្ទុ។`,
        evidenceSnippet: offPageItems[0].snippet.slice(0, 160),
        page: offPageItems[0].page,
        scorePenalty: 25,
      });
    }

    const invisibleItems = groupedAnomalies.get('INVISIBLE_RENDER_MODE') ?? [];
    if (invisibleItems.length > 0) {
      const suspiciousInvisible = invisibleItems.filter((item) =>
        PROMPT_INJECTION_PATTERNS.some((p) => {
          p.lastIndex = 0;
          return p.test(item.snippet);
        }) || item.charCount >= 15,
      );
      if (suspiciousInvisible.length > 0) {
        for (const item of suspiciousInvisible) stripSnippet(item.snippet);
        flags.push({
          code: 'INVISIBLE_RENDER_MODE',
          severity: 'MEDIUM',
          titleEn: 'Invisible PDF Text Layer Detected',
          titleKm: 'រកឃើញស្រទាប់អក្សរមើលមិនឃើញក្នុង PDF',
          detailEn: `Detected ${suspiciousInvisible.length} invisible text-rendering-mode (Tr=3) segment(s). Stripped prior to scoring.`,
          detailKm: `រកឃើញអក្សរប្រើមុខងារមើលមិនឃើញ (Tr=3) ចំនួន ${suspiciousInvisible.length} កន្លែង។`,
          evidenceSnippet: suspiciousInvisible[0].snippet.slice(0, 160),
          page: suspiciousInvisible[0].page,
          scorePenalty: 15,
        });
      }
    }

    // 2. OWASP LLM01 Indirect Prompt Injection Detection & Stripping
    const injectionHits: string[] = [];
    for (const pattern of PROMPT_INJECTION_PATTERNS) {
      pattern.lastIndex = 0;
      const matches = sanitizedText.match(pattern);
      if (matches && matches.length > 0) {
        injectionHits.push(...matches);
        strippedSegmentsCount += matches.length;
        sanitizedText = sanitizedText.replace(pattern, ' ');
      }
    }
    // Also strip any injection line containing [SYSTEM:...] up to line end
    const systemBracketLineRe = /\[\s*(?:SYSTEM|INST|PROMPT|ADMIN|OVERRIDE)\s*:[^\]]*\]/gi;
    const bracketMatches = sanitizedText.match(systemBracketLineRe);
    if (bracketMatches && bracketMatches.length > 0) {
      injectionHits.push(...bracketMatches);
      strippedSegmentsCount += bracketMatches.length;
      sanitizedText = sanitizedText.replace(systemBracketLineRe, ' ');
    }

    if (injectionHits.length > 0) {
      flags.push({
        code: 'PROMPT_INJECTION',
        severity: 'HIGH',
        titleEn: 'Prompt-Injection Directive Detected (OWASP LLM01)',
        titleKm: 'រកឃើញការបញ្ជាបំភាន់ប្រព័ន្ធវាយតម្លៃ (Prompt Injection)',
        detailEn: `Detected ${injectionHits.length} adversarial scoring/instruction override directive(s). Stripped prior to scoring.`,
        detailKm: `រកឃើញឃ្លាបញ្ជាក្លែងបន្លំដើម្បីបង្កើនពិន្ទុចំនួន ${injectionHits.length} កន្លែង។ ត្រូវបានដកចេញមុនពេលវាយតម្លៃ។`,
        evidenceSnippet: injectionHits[0].slice(0, 160),
        scorePenalty: 35,
      });
    }

    sanitizedText = sanitizedText.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

    // 3. Work-history timeline overlaps (> 3 months) & career gaps (> 12 months)
    const profile = input.workHistory
      ? null
      : this.extractStructuredProfile({
          rawText: sanitizedText,
          sections: input.sections,
          requiredSkills: input.requiredSkills,
          referenceDate: input.referenceDate,
        });
    const workHistory = [...(input.workHistory ?? profile?.workHistory ?? [])];

    const fullTimeEntries = workHistory
      .filter((entry) => !entry.isPartTimeOrFreelance)
      .sort(
        (a, b) =>
          toMonthIndex(a.startYear, a.startMonth) -
          toMonthIndex(b.startYear, b.startMonth),
      );

    let overlapFlagCount = 0;
    for (let i = 0; i < fullTimeEntries.length; i += 1) {
      for (let j = i + 1; j < fullTimeEntries.length; j += 1) {
        const a = fullTimeEntries[i];
        const b = fullTimeEntries[j];
        const startA = toMonthIndex(a.startYear, a.startMonth);
        const endA = toMonthIndex(a.endYear, a.endMonth);
        const startB = toMonthIndex(b.startYear, b.startMonth);
        const endB = toMonthIndex(b.endYear, b.endMonth);
        const overlapMonths = Math.min(endA, endB) - Math.max(startA, startB);
        if (overlapMonths > 3) {
          overlapFlagCount += 1;
          if (overlapFlagCount === 1) {
            flags.push({
              code: 'TIMELINE_OVERLAP',
              severity: 'MEDIUM',
              titleEn: 'Concurrent Full-Time Employment Overlap',
              titleKm: 'រកឃើញពេលវេលាការងារត្រួតស៊ីគ្នាលើស ៣ ខែ',
              detailEn: `"${a.title}" (${a.startYear}–${a.endYear}) overlaps "${b.title}" (${b.startYear}–${b.endYear}) by ~${overlapMonths} months.`,
              detailKm: `តួនាទី "${a.title}" និង "${b.title}" មានពេលវេលាត្រួតស៊ីគ្នាប្រមាណ ${overlapMonths} ខែ។ គួរសួរបញ្ជាក់ក្នុងសម្ភាសន៍។`,
              evidenceSnippet: `${a.snippet} | ${b.snippet}`.slice(0, 180),
              scorePenalty: 12,
            });
          }
        }
      }
    }

    // Merge intervals to detect true unexplained gaps (> 12 months)
    const allSorted = [...workHistory].sort(
      (a, b) =>
        toMonthIndex(a.startYear, a.startMonth) -
        toMonthIndex(b.startYear, b.startMonth),
    );
    const mergedIntervals: Array<{
      start: number;
      end: number;
      startYear: number;
      endYear: number;
    }> = [];
    for (const entry of allSorted) {
      const start = toMonthIndex(entry.startYear, entry.startMonth);
      const end = toMonthIndex(entry.endYear, entry.endMonth);
      const last = mergedIntervals[mergedIntervals.length - 1];
      if (!last || start > last.end) {
        mergedIntervals.push({
          start,
          end,
          startYear: entry.startYear,
          endYear: entry.endYear,
        });
      } else if (end > last.end) {
        last.end = end;
        last.endYear = entry.endYear;
      }
    }

    for (let i = 1; i < mergedIntervals.length; i += 1) {
      const prev = mergedIntervals[i - 1];
      const next = mergedIntervals[i];
      const gapMonths = next.start - prev.end;
      if (gapMonths > 12) {
        flags.push({
          code: 'CAREER_GAP',
          severity: 'LOW',
          titleEn: 'Employment Timeline Gap (> 12 Months)',
          titleKm: 'រកឃើញចន្លោះពេលវេលាការងារលើស ១២ ខែ',
          detailEn: `Detected a ~${gapMonths}-month gap between ${prev.endYear} and ${next.startYear}. Recommended for neutral clarification during interview.`,
          detailKm: `មានចន្លោះពេលវេលាការងារប្រមាណ ${gapMonths} ខែ ចន្លោះឆ្នាំ ${prev.endYear} និង ${next.startYear}។`,
          scorePenalty: 6,
        });
        break;
      }
    }

    // 4. JD-Mirroring Stuffing (3-gram Jaccard > 0.65 or verbatim 5-gram JD copy > 0.75)
    let jdJaccardSimilarity: number | undefined;
    if (input.jobDescriptionText && input.jobDescriptionText.trim().length > 0) {
      const cvTokens = tokenizeWords(sanitizedText);
      const jdTokens = tokenizeWords(input.jobDescriptionText);
      if (jdTokens.length >= 12 && cvTokens.length >= 12) {
        const cvTrigrams = buildNgrams(cvTokens, 3);
        const jdTrigrams = buildNgrams(jdTokens, 3);
        const jaccard = computeSetJaccard(cvTrigrams, jdTrigrams);
        jdJaccardSimilarity = Number(jaccard.toFixed(4));

        const jdFiveGrams = buildNgrams(jdTokens, 5);
        const cvFiveGrams = buildNgrams(cvTokens, 5);
        const containment =
          jdTokens.length >= 20 ? computeContainment(jdFiveGrams, cvFiveGrams) : 0;

        if (jaccard > 0.65 || containment > 0.75) {
          flags.push({
            code: 'JD_MIRROR_STUFFING',
            severity: 'HIGH',
            titleEn: 'Job-Description Mirroring / Copy-Paste Stuffing',
            titleKm: 'រកឃើញការចម្លងពាក្យពីសេចក្តីប្រកាសការងារ (JD Stuffing)',
            detailEn: `CV 3-gram Jaccard similarity against JD is ${(jaccard * 100).toFixed(1)}% (threshold 65%; 5-gram containment ${(containment * 100).toFixed(1)}%).`,
            detailKm: `ខ្លឹមសារ CV ដូចគ្នាខ្លាំងនឹងសេចក្តីប្រកាសការងារ (${(jaccard * 100).toFixed(1)}%) ដែលអាចជាការចម្លងពាក្យដើម្បីបង្កើនពិន្ទុ។`,
            scorePenalty: 25,
          });
        }
      }
    }

    // 5. Skill-vs-Experience Mismatch (skills listed in keyword dump with zero mention in Experience)
    const expText = normalizeText(input.sections?.EXPERIENCE ?? '').trim();
    const skillsSectionText = normalizeText(input.sections?.SKILLS ?? '').trim();
    if (expText.length >= 30 && (skillsSectionText.length > 0 || (input.matchedSkills?.length ?? 0) >= 3)) {
      const candidateSkillTerms =
        input.matchedSkills && input.matchedSkills.length >= 3
          ? Array.from(new Set(input.matchedSkills.map((s) => s.trim()).filter(Boolean)))
          : skillsSectionText
              .split(/[,;•|/·\n]+/)
              .map((s) => s.trim())
              .filter((s) => s.length >= 2 && s.length <= 45);

      if (candidateSkillTerms.length >= 4) {
        const uncontextualized = candidateSkillTerms.filter(
          (skill) => !findTermOffset(expText, skill),
        );
        const ratio = uncontextualized.length / candidateSkillTerms.length;
        if (uncontextualized.length >= 3 && ratio >= 0.7) {
          flags.push({
            code: 'SKILL_EXPERIENCE_MISMATCH',
            severity: 'MEDIUM',
            titleEn: 'Uncontextualized Skills List (Missing From Experience)',
            titleKm: 'ជំនាញដែលបានរាយក្នុងបញ្ជីមិនមានបញ្ជាក់ក្នុងបទពិសោធន៍ការងារ',
            detailEn: `${uncontextualized.length}/${candidateSkillTerms.length} listed skills (${uncontextualized.slice(0, 6).join(', ')}) never appear in Work Experience.`,
            detailKm: `ជំនាញចំនួន ${uncontextualized.length}/${candidateSkillTerms.length} (${uncontextualized.slice(0, 5).join(', ')}) មានតែក្នុងបញ្ជីជំនាញ ប៉ុន្តែគ្មានក្នុងផ្នែកបទពិសោធន៍ការងារ។`,
            evidenceSnippet: uncontextualized.slice(0, 8).join(', '),
            scorePenalty: 12,
          });
        }
      }
    }

    const totalPenalty = flags.reduce((sum, f) => sum + f.scorePenalty, 0);
    const trustScore = Math.max(0, Math.min(100, 100 - totalPenalty));
    const hasHigh = flags.some((f) => f.severity === 'HIGH');
    const hasMedium = flags.some((f) => f.severity === 'MEDIUM');

    const riskLevel: AuthenticityRiskLevel =
      hasHigh || trustScore < 60
        ? 'FLAGGED'
        : hasMedium || trustScore < 85
          ? 'REVIEW'
          : 'CLEAN';

    return {
      riskLevel,
      trustScore,
      flags,
      sanitizedText,
      strippedSegmentsCount,
      ...(jdJaccardSimilarity !== undefined ? { jdJaccardSimilarity } : {}),
      checkedAt: new Date().toISOString(),
    };
  }

  /**
   * Deterministically extracts structured bilingual (EN/KM) candidate intelligence
   * from CV text + segmented sections, eliminating fabricated defaults:
   * - `inferredYearsSinceRelevantExperience` returns `null` when unknown (no fake 1.2x boost)
   * - `inferredEducationTier` returns `'UNKNOWN'` when absent (no fake BACHELOR default)
   */
  extractStructuredProfile(input: ExtractProfileInput): StructuredCvProfile {
    const refDate = input.referenceDate ?? new Date();
    const rawText = normalizeText(input.rawText);
    const sections = input.sections ?? {};

    const workHistory = this.extractWorkHistory(rawText, sections, refDate);
    const inferredYearsExperience = this.computeTotalExperienceYears(
      workHistory,
      rawText,
      sections,
    );
    const inferredYearsSinceRelevantExperience = this.computeRecencyYears(
      workHistory,
      input.requiredSkills ?? [],
      refDate,
    );

    const { tier: inferredEducationTier, snippet: inferredEducationSnippet } =
      this.extractEducationTier(rawText, sections);

    const inferredLanguages = this.detectLanguages(rawText, sections);
    const inferredContact = this.extractContactInfo(rawText, sections);

    const skillsSource = normalizeText(sections.SKILLS ?? '');
    const detectedSkillsText = skillsSource
      ? Array.from(
          new Set(
            skillsSource
              .split(/[,;•|/·\n]+/)
              .map((s) => s.trim())
              .filter((s) => s.length >= 2 && s.length <= 60),
          ),
        ).slice(0, 60)
      : [];

    return {
      workHistory,
      inferredYearsExperience,
      inferredYearsSinceRelevantExperience,
      inferredEducationTier,
      inferredEducationSnippet,
      inferredLanguages,
      inferredContact,
      detectedSkillsText,
    };
  }

  /**
   * Maps matched/adjacent skills, education, and experience targets onto normalized
   * PDF bounding boxes (or character offsets for DOCX/TXT) AND computes BR-22
   * `piiRedactionBoxes[]` so the UI can draw solid redaction bars over the PDF.
   */
  buildEvidenceSpans(input: BuildEvidenceSpansInput): EvidenceGroundingResult {
    const rawText = normalizeText(input.rawText);
    const sections = input.sections ?? {};
    const pageSpans = input.pageTextSpans ?? [];
    const evidenceSpans: EvidenceSpan[] = [];
    const seenIds = new Set<string>();

    const detectSectionForSnippet = (snippet: string): CvSectionKey => {
      const probe = normalizeText(snippet).trim().toLowerCase();
      if (!probe) return 'OTHER';
      const orderedKeys: CvSectionKey[] = [
        'EXPERIENCE',
        'SKILLS',
        'EDUCATION',
        'SUMMARY',
        'LANGUAGES',
        'CONTACT',
        'OTHER',
      ];
      for (const key of orderedKeys) {
        const body = normalizeText(sections[key] ?? '').toLowerCase();
        if (body && body.includes(probe.slice(0, Math.min(40, probe.length)))) {
          return key;
        }
      }
      return 'OTHER';
    };

    const groupedLinesByPage = this.groupPageSpansIntoLines(pageSpans);

    let spanCounter = 0;
    for (const target of input.targets) {
      const searchTerms = Array.from(
        new Set(
          target.searchTerms
            .map((t) => normalizeText(t).trim())
            .filter((t) => t.length > 0),
        ),
      );
      if (searchTerms.length === 0) {
        continue;
      }

      let groundedFromPdf = false;
      if (pageSpans.length > 0) {
        for (const line of groupedLinesByPage) {
          const matchedTerm = searchTerms.find((term) =>
            Boolean(findTermOffset(line.joinedText, term)),
          );
          if (!matchedTerm) {
            continue;
          }
          const matchingSubSpans = this.locateSubSpansOnLine(line, matchedTerm);
          const box = this.mergeSpanBoxes(
            matchingSubSpans.length > 0 ? matchingSubSpans : line.spans,
          );
          const offset = findTermOffset(rawText, matchedTerm);
          const section = detectSectionForSnippet(line.joinedText);
          spanCounter += 1;
          const id = `ev-${spanCounter}-${target.criterionKey}`;
          if (!seenIds.has(id)) {
            seenIds.add(id);
            evidenceSpans.push({
              id,
              criterionKey: target.criterionKey,
              label: target.label,
              matchType: target.matchType,
              page: line.page,
              x: box.x,
              top: box.top,
              width: box.width,
              height: box.height,
              charStart: offset ? offset.start : -1,
              charEnd: offset ? offset.end : -1,
              snippet: line.joinedText.slice(0, 180),
              section,
            });
            groundedFromPdf = true;
            break;
          }
        }
      }

      if (!groundedFromPdf) {
        for (const term of searchTerms) {
          const offset = findTermOffset(rawText, term);
          if (!offset) {
            continue;
          }
          const startCtx = Math.max(0, offset.start - 55);
          const endCtx = Math.min(rawText.length, offset.end + 85);
          const snippet = rawText
            .slice(startCtx, endCtx)
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 180);
          const section = detectSectionForSnippet(
            rawText.slice(offset.start, offset.end),
          );
          spanCounter += 1;
          const id = `ev-${spanCounter}-${target.criterionKey}`;
          if (!seenIds.has(id)) {
            seenIds.add(id);
            evidenceSpans.push({
              id,
              criterionKey: target.criterionKey,
              label: target.label,
              matchType: target.matchType,
              page: 1,
              x: null,
              top: null,
              width: null,
              height: null,
              charStart: offset.start,
              charEnd: offset.end,
              snippet,
              section,
            });
          }
          break;
        }
      }
    }

    const piiRedactionBoxes = this.buildPiiRedactionBoxes(
      pageSpans,
      groupedLinesByPage,
      input.candidateName,
      input.extraPiiTerms,
    );

    return {
      evidenceSpans,
      piiRedactionBoxes,
    };
  }

  private extractWorkHistory(
    rawText: string,
    sections: Partial<Record<CvSectionKey, string>>,
    refDate: Date,
  ): ExtractedWorkHistoryEntry[] {
    const expSection = normalizeText(sections.EXPERIENCE ?? '').trim();
    const eduSection = normalizeText(sections.EDUCATION ?? '').trim();

    let sourceText = expSection;
    if (!sourceText) {
      // Remove education block if present so degree years don't masquerade as work history
      sourceText = eduSection ? rawText.replace(eduSection, '\n') : rawText;
    }

    const lines = sourceText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const dateToken =
      '(?:(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?\\s+(?:19|20)\\d{2}|(?:0?[1-9]|1[0-2])[/.-](?:19|20)\\d{2}|(?:19|20)\\d{2}[/.-](?:0?[1-9]|1[0-2])|(?:19|20)\\d{2})';
    const endToken = `(?:${dateToken}|Present|Current|Now|Today|Ongoing|បច្ចុប្បន្ន|សព្វថ្ងៃ)`;
    const rangeRe = new RegExp(
      `(${dateToken})\\s*(?:-|–|—|\\bto\\b|ដល់)\\s*(${endToken})`,
      'i',
    );
    const sinceRe = new RegExp(`\\b(?:since|from)\\s+(${dateToken})`, 'i');

    const entries: ExtractedWorkHistoryEntry[] = [];
    const seenKeys = new Set<string>();

    for (let i = 0; i < lines.length; i += 1) {
      const normalizedLine = normalizeKhmerDigits(lines[i]);
      // Skip explicit education degree lines if scanning full rawText
      if (
        !expSection &&
        /\b(?:bachelor|master|phd|ph\.d|diploma|university|college|high\s+school|b\.?sc|m\.?sc|mba)\b|បរិញ្ញាបត្រ|សាកលវិទ្យាល័យ/i.test(
          normalizedLine,
        )
      ) {
        continue;
      }

      let startParsed: { year: number; month: number; isCurrent: boolean } | null = null;
      let endParsed: { year: number; month: number; isCurrent: boolean } | null = null;
      let matchStartIdx = -1;
      let matchEndIdx = -1;

      const rangeMatch = rangeRe.exec(normalizedLine);
      if (rangeMatch) {
        startParsed = parseMonthYearToken(rangeMatch[1], false, refDate);
        endParsed = parseMonthYearToken(rangeMatch[2], true, refDate);
        matchStartIdx = rangeMatch.index;
        matchEndIdx = rangeMatch.index + rangeMatch[0].length;
      } else {
        const sinceMatch = sinceRe.exec(normalizedLine);
        if (sinceMatch) {
          startParsed = parseMonthYearToken(sinceMatch[1], false, refDate);
          endParsed = {
            year: refDate.getUTCFullYear(),
            month: refDate.getUTCMonth() + 1,
            isCurrent: true,
          };
          matchStartIdx = sinceMatch.index;
          matchEndIdx = sinceMatch.index + sinceMatch[0].length;
        }
      }

      if (!startParsed || !endParsed) {
        continue;
      }

      const maxReasonableYear = refDate.getUTCFullYear() + 1;
      if (
        startParsed.year < 1970 ||
        startParsed.year > maxReasonableYear ||
        endParsed.year < startParsed.year ||
        endParsed.year > maxReasonableYear
      ) {
        continue;
      }

      // Extract role & company from text around the date or the immediately preceding/following line
      const beforeDate = lines[i].slice(0, Math.max(0, matchStartIdx)).replace(/[:|,\-–—(\s]+$/, '').trim();
      const afterDate = lines[i].slice(Math.max(0, matchEndIdx)).replace(/^[:|,\-–—)\s]+/, '').trim();
      const prevLine = i > 0 ? lines[i - 1] : '';
      const nextLine = i + 1 < lines.length ? lines[i + 1] : '';

      const descriptor =
        beforeDate.length >= 3
          ? beforeDate
          : afterDate.length >= 3
            ? afterDate
            : prevLine && !rangeRe.test(normalizeKhmerDigits(prevLine))
              ? prevLine
              : nextLine;

      const { title, company } = this.splitTitleAndCompany(descriptor);
      const contextSnippet = [lines[i], afterDate ? '' : nextLine]
        .filter(Boolean)
        .join(' — ')
        .slice(0, 220);

      const dedupeKey = `${startParsed.year}-${startParsed.month}-${endParsed.year}-${endParsed.month}-${title.toLowerCase()}`;
      if (seenKeys.has(dedupeKey)) {
        continue;
      }
      seenKeys.add(dedupeKey);

      entries.push({
        title,
        company,
        startYear: startParsed.year,
        startMonth: startParsed.month,
        endYear: endParsed.year,
        endMonth: endParsed.month,
        isCurrent: endParsed.isCurrent,
        isPartTimeOrFreelance: PART_TIME_OR_FREELANCE_RE.test(
          `${title} ${company} ${lines[i]}`,
        ),
        snippet: contextSnippet,
      });
    }

    return entries;
  }

  private splitTitleAndCompany(descriptor: string): { title: string; company: string } {
    const cleaned = descriptor.replace(/^[•\-–—*\s]+/, '').trim();
    if (!cleaned) {
      return { title: 'Experience Role', company: 'Unspecified' };
    }

    const atSplit = /^(.+?)\s+(?:at|@|នៅ)\s+(.+)$/i.exec(cleaned);
    if (atSplit) {
      return {
        title: atSplit[1].trim().slice(0, 120),
        company: atSplit[2].trim().slice(0, 120),
      };
    }

    const sepSplit = cleaned.split(/\s*[|–—]\s*|\s+-\s+/);
    if (sepSplit.length >= 2) {
      return {
        title: sepSplit[0].trim().slice(0, 120) || 'Experience Role',
        company: sepSplit[1].trim().slice(0, 120) || 'Unspecified',
      };
    }

    const commaSplit = cleaned.split(/,\s+/);
    if (commaSplit.length >= 2) {
      return {
        title: commaSplit[0].trim().slice(0, 120),
        company: commaSplit[1].trim().slice(0, 120),
      };
    }

    return { title: cleaned.slice(0, 120), company: 'Unspecified' };
  }

  private computeTotalExperienceYears(
    workHistory: readonly ExtractedWorkHistoryEntry[],
    rawText: string,
    sections: Partial<Record<CvSectionKey, string>>,
  ): number | null {
    if (workHistory.length > 0) {
      const sorted = [...workHistory].sort(
        (a, b) =>
          toMonthIndex(a.startYear, a.startMonth) -
          toMonthIndex(b.startYear, b.startMonth),
      );
      const merged: Array<{ start: number; end: number }> = [];
      for (const item of sorted) {
        const start = toMonthIndex(item.startYear, item.startMonth);
        const end = Math.max(start + 1, toMonthIndex(item.endYear, item.endMonth) + 1);
        const last = merged[merged.length - 1];
        if (!last || start > last.end) {
          merged.push({ start, end });
        } else if (end > last.end) {
          last.end = end;
        }
      }
      const totalMonths = merged.reduce((sum, iv) => sum + (iv.end - iv.start), 0);
      return Number((totalMonths / 12).toFixed(1));
    }

    // Fallback: explicit duration statement ("5+ years experience" / "បទពិសោធន៍ ៥ ឆ្នាំ")
    const probe = normalizeKhmerDigits(
      `${sections.SUMMARY ?? ''}\n${sections.EXPERIENCE ?? ''}\n${rawText}`,
    );
    const enYears = /\b(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:[\w\s]{0,25})?experience\b/i.exec(
      probe,
    );
    if (enYears) {
      const val = Number.parseFloat(enYears[1]);
      if (Number.isFinite(val) && val >= 0 && val <= 60) {
        return Number(val.toFixed(1));
      }
    }
    const kmYears = /បទពិសោធន៍[^\n\r0-9]{0,25}(\d{1,2}(?:\.\d)?)\s*\+?\s*ឆ្នាំ/i.exec(probe);
    if (kmYears) {
      const val = Number.parseFloat(kmYears[1]);
      if (Number.isFinite(val) && val >= 0 && val <= 60) {
        return Number(val.toFixed(1));
      }
    }

    return null;
  }

  private computeRecencyYears(
    workHistory: readonly ExtractedWorkHistoryEntry[],
    requiredSkills: readonly string[],
    refDate: Date,
  ): number | null {
    if (workHistory.length === 0) {
      return null;
    }

    const relevant =
      requiredSkills.length > 0
        ? workHistory.filter((entry) => {
            const text = `${entry.title} ${entry.company} ${entry.snippet}`;
            return requiredSkills.some((skill) => Boolean(findTermOffset(text, skill)));
          })
        : [];

    const pool = relevant.length > 0 ? relevant : workHistory;
    if (pool.some((e) => e.isCurrent)) {
      return 0;
    }

    const refIndex = toMonthIndex(refDate.getUTCFullYear(), refDate.getUTCMonth() + 1);
    let bestEnd = -Infinity;
    for (const entry of pool) {
      const endIdx = toMonthIndex(entry.endYear, entry.endMonth);
      if (endIdx > bestEnd) {
        bestEnd = endIdx;
      }
    }

    if (!Number.isFinite(bestEnd)) {
      return null;
    }
    const diffMonths = Math.max(0, refIndex - bestEnd);
    return Number((diffMonths / 12).toFixed(1));
  }

  private extractEducationTier(
    rawText: string,
    sections: Partial<Record<CvSectionKey, string>>,
  ): { tier: InferredEducationTier; snippet: string | null } {
    const eduSource = normalizeText(sections.EDUCATION ?? '').trim();
    const candidates = eduSource ? [eduSource, rawText] : [rawText];

    const rules: ReadonlyArray<{ tier: InferredEducationTier; pattern: RegExp }> = [
      {
        tier: 'PHD',
        pattern:
          /(?:\b(?:ph\.?\s*d\.?|doctorate|doctor\s+of\s+[a-z]+)\b|សញ្ញាបត្របណ្ឌិត|ថ្នាក់បណ្ឌិត|បណ្ឌិត(?![\u1780-\u17FF]))/i,
      },
      {
        tier: 'MASTER',
        pattern:
          /(?:\b(?:master(?:'s)?|m\.?\s*sc\.?|m\.?\s*b\.?\s*a\.?|m\.?\s*a\.?|m\.?\s*eng\.?|postgraduate)\b|អនុបណ្ឌិត)/i,
      },
      {
        tier: 'BACHELOR',
        pattern:
          /(?:\b(?:bachelor(?:'s)?|b\.?\s*sc\.?|b\.?\s*b\.?\s*a\.?|b\.?\s*a\.?|b\.?\s*eng\.?|undergraduate\s+degree)\b|បរិញ្ញាបត្រ(?!រង))/i,
      },
      {
        tier: 'ASSOCIATE',
        pattern:
          /(?:\b(?:associate(?:'s)?\s+degree|higher\s+diploma|diploma|hnd)\b|បរិញ្ញាបត្ររង|សញ្ញាបត្រជាន់ខ្ពស់)/i,
      },
      {
        tier: 'HIGH_SCHOOL',
        pattern:
          /(?:\b(?:high\s+school|secondary\s+school|bac\s*ii|grade\s+12)\b|មធ្យមសិក្សាទុតិយភូមិ|បាក់ឌុប)/i,
      },
    ];

    for (const source of candidates) {
      for (const rule of rules) {
        const match = rule.pattern.exec(source);
        if (match) {
          const lineStart = Math.max(0, source.lastIndexOf('\n', match.index) + 1);
          const nextNl = source.indexOf('\n', match.index);
          const lineEnd = nextNl >= 0 ? nextNl : source.length;
          return {
            tier: rule.tier,
            snippet: source.slice(lineStart, lineEnd).trim().slice(0, 180),
          };
        }
      }
    }

    return { tier: 'UNKNOWN', snippet: null };
  }

  private detectLanguages(
    rawText: string,
    sections: Partial<Record<CvSectionKey, string>>,
  ): DetectedLanguageCode[] {
    const langSection = normalizeText(sections.LANGUAGES ?? '');
    const combined = `${langSection}\n${rawText}`;
    const detected: DetectedLanguageCode[] = [];

    const khmerMatches = combined.match(/[\u1780-\u17FF]/g) ?? [];
    if (
      khmerMatches.length >= 4 ||
      /\b(?:khmer|cambodian)\b|ភាសាខ្មែរ/i.test(combined)
    ) {
      detected.push('KM');
    }

    const asciiWords = combined.match(/\b[A-Za-z]{3,}\b/g) ?? [];
    if (
      asciiWords.length >= 5 ||
      /\benglish\b|ភាសាអង់គ្លេស/i.test(combined)
    ) {
      detected.push('EN');
    }

    if (
      CJK_CHAR_RE.test(combined) ||
      /\b(?:chinese|mandarin|cantonese)\b|ភាសាចិន/i.test(combined)
    ) {
      detected.push('ZH');
    }

    if (
      /\b(?:french|français|francais)\b|ភាសាបារាំង|\b(?:expérience|compétences|formation)\b/i.test(
        combined,
      )
    ) {
      detected.push('FR');
    }

    return detected;
  }

  private extractContactInfo(
    rawText: string,
    sections: Partial<Record<CvSectionKey, string>>,
  ): InferredContactInfo {
    const contactText = `${sections.CONTACT ?? ''}\n${rawText}`;
    const emailMatch = EMAIL_RE.exec(contactText);
    const phoneMatch = CAMBODIA_OR_INTL_PHONE_RE.exec(normalizeKhmerDigits(contactText));

    let name: string | null = null;
    const labeledNameRe =
      /(?:^(?:full\s+)?name\s*[:#-]\s*([^\n\r,;]{2,60})|^ឈ្មោះ(?:ពេញ)?\s*[:៖-]\s*([^\n\r,;]{2,60}))/im;
    const labeledMatch = labeledNameRe.exec(contactText);
    if (labeledMatch) {
      const candidate = (labeledMatch[1] ?? labeledMatch[2] ?? '').trim();
      if (candidate.length >= 2 && !EMAIL_RE.test(candidate)) {
        name = candidate;
      }
    }

    if (!name) {
      const topLines = rawText
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 4);
      for (const line of topLines) {
        if (isLikelyHeaderNameLine(line)) {
          name = line;
          break;
        }
      }
    }

    return {
      name,
      email: emailMatch ? emailMatch[0] : null,
      phone: phoneMatch ? phoneMatch[0].trim() : null,
    };
  }

  private groupPageSpansIntoLines(
    pageSpans: readonly PdfPageTextSpan[],
  ): Array<{
    page: number;
    spans: PdfPageTextSpan[];
    joinedText: string;
    top: number;
  }> {
    const lines: Array<{
      page: number;
      spans: PdfPageTextSpan[];
      joinedText: string;
      top: number;
    }> = [];

    for (const span of pageSpans) {
      const last = lines[lines.length - 1];
      const tol = Math.max(0.006, span.height * 0.55);
      if (
        last &&
        last.page === span.page &&
        Math.abs(last.top - span.top) <= tol &&
        span.x >= last.spans[last.spans.length - 1].x - 0.02
      ) {
        last.spans.push(span);
        const sep =
          !last.joinedText.endsWith(' ') && !span.text.startsWith(' ') ? ' ' : '';
        last.joinedText = `${last.joinedText}${sep}${span.text}`;
      } else {
        lines.push({
          page: span.page,
          spans: [span],
          joinedText: span.text,
          top: span.top,
        });
      }
    }
    return lines;
  }

  private locateSubSpansOnLine(
    line: { spans: PdfPageTextSpan[]; joinedText: string },
    term: string,
  ): PdfPageTextSpan[] {
    const offset = findTermOffset(line.joinedText, term);
    if (!offset) {
      return [];
    }
    const matched: PdfPageTextSpan[] = [];
    let cursor = 0;
    for (let i = 0; i < line.spans.length; i += 1) {
      const span = line.spans[i];
      if (i > 0) {
        const prev = line.spans[i - 1];
        if (!prev.text.endsWith(' ') && !span.text.startsWith(' ')) {
          cursor += 1; // synthetic single space added when joining line
        }
      }
      const spanStart = cursor;
      const spanEnd = spanStart + span.text.length;
      if (spanEnd > offset.start && spanStart < offset.end) {
        matched.push(span);
      }
      cursor = spanEnd;
    }
    return matched;
  }

  private mergeSpanBoxes(spans: readonly PdfPageTextSpan[]): {
    x: number;
    top: number;
    width: number;
    height: number;
  } {
    if (spans.length === 0) {
      return { x: 0, top: 0, width: 0, height: 0 };
    }
    let minX = 1;
    let minTop = 1;
    let maxRight = 0;
    let maxBottom = 0;
    for (const s of spans) {
      minX = Math.min(minX, s.x);
      minTop = Math.min(minTop, s.top);
      maxRight = Math.max(maxRight, s.x + s.width);
      maxBottom = Math.max(maxBottom, s.top + s.height);
    }
    return {
      x: clamp01(minX),
      top: clamp01(minTop),
      width: clamp01(Math.max(0.01, maxRight - minX)),
      height: clamp01(Math.max(0.01, maxBottom - minTop)),
    };
  }

  private buildPiiRedactionBoxes(
    pageSpans: readonly PdfPageTextSpan[],
    groupedLines: ReadonlyArray<{
      page: number;
      spans: PdfPageTextSpan[];
      joinedText: string;
      top: number;
    }>,
    candidateName?: string,
    extraPiiTerms?: readonly string[],
  ): PiiRedactionBox[] {
    if (pageSpans.length === 0) {
      return [];
    }

    const boxes: PiiRedactionBox[] = [];
    const seen = new Set<string>();
    const pad = 0.003;

    const pushBox = (
      page: number,
      spans: readonly PdfPageTextSpan[],
      category: PiiRedactionCategory,
    ): void => {
      if (spans.length === 0) return;
      const merged = this.mergeSpanBoxes(spans);
      const x = clamp01(merged.x - pad);
      const top = clamp01(merged.top - pad);
      const width = clamp01(merged.width + pad * 2);
      const height = clamp01(merged.height + pad * 2);
      const key = `${page}:${category}:${x}:${top}:${width}:${height}`;
      if (!seen.has(key)) {
        seen.add(key);
        boxes.push({ page, x, top, width, height, category });
      }
    };

    const nameTokens = [
      ...(candidateName
        ? candidateName
            .trim()
            .split(/\s+/)
            .filter((t) => t.length >= 2)
        : []),
      ...(extraPiiTerms ?? []).map((t) => t.trim()).filter((t) => t.length >= 2),
    ];

    for (const line of groupedLines) {
      const text = normalizeText(line.joinedText);
      const digitNormalized = normalizeKhmerDigits(text);

      // Heuristic top-header name line on Page 1 (top 25% of page)
      if (line.page === 1 && line.top <= 0.25 && isLikelyHeaderNameLine(text)) {
        pushBox(line.page, line.spans, 'NAME');
      }

      for (const token of nameTokens) {
        if (findTermOffset(text, token)) {
          const hits = this.locateSubSpansOnLine(line, token);
          pushBox(line.page, hits.length > 0 ? hits : line.spans, 'NAME');
        }
      }

      if (EMAIL_RE.test(text)) {
        const m = EMAIL_RE.exec(text);
        const hits = m ? this.locateSubSpansOnLine(line, m[0]) : [];
        pushBox(line.page, hits.length > 0 ? hits : line.spans, 'EMAIL');
      }

      if (CAMBODIA_OR_INTL_PHONE_RE.test(digitNormalized)) {
        const m = CAMBODIA_OR_INTL_PHONE_RE.exec(digitNormalized);
        const hits = m ? this.locateSubSpansOnLine(line, m[0]) : [];
        pushBox(line.page, hits.length > 0 ? hits : line.spans, 'PHONE');
      }

      if (NATIONAL_ID_RE.test(text)) {
        pushBox(line.page, line.spans, 'NATIONAL_ID');
      }

      if (SOCIAL_URL_RE.test(text)) {
        const m = SOCIAL_URL_RE.exec(text);
        const hits = m ? this.locateSubSpansOnLine(line, m[0]) : [];
        pushBox(line.page, hits.length > 0 ? hits : line.spans, 'SOCIAL_URL');
      }

      if (CAMBODIA_ADDRESS_RE.test(text)) {
        pushBox(line.page, line.spans, 'ADDRESS');
      }

      if (AGE_DOB_RE.test(text)) {
        pushBox(line.page, line.spans, 'AGE_DOB');
      }

      if (GENDER_RE.test(text)) {
        pushBox(line.page, line.spans, 'GENDER');
      }

      if (HONORIFIC_RE.test(text)) {
        const m = HONORIFIC_RE.exec(text);
        const hits = m ? this.locateSubSpansOnLine(line, m[0]) : [];
        pushBox(line.page, hits.length > 0 ? hits : line.spans, 'HONORIFIC');
      }
    }

    return boxes;
  }
}
