import { BadRequestException, Injectable } from '@nestjs/common';
import {
  CandidateRankTier,
  DEFAULT_BILINGUAL_SKILL_ALIASES,
  EducationTier,
  normalizeBilingualText,
} from './hybrid-scoring-taxonomy.service';

export type CriterionCategory = 'SKILL' | 'EDUCATION' | 'EXPERIENCE' | 'LANGUAGE';
export type CriterionImportance = 'KNOCKOUT' | 'MUST_HAVE' | 'SHOULD_HAVE';
export type CriterionVerdictStatus = 'MEETS' | 'DOES_NOT_MEET' | 'UNDECIDED';
export type CriterionConfidence = 'HIGH' | 'MEDIUM' | 'LOW';
export type CriterionMatchSource =
  | 'DIRECT'
  | 'ALIAS'
  | 'ADJACENT'
  | 'INFERRED'
  | 'NONE';

export interface CriterionOverride {
  verdict: CriterionVerdictStatus;
  reason: string;
  actorUserId: string;
  overriddenAt: string;
}

export interface CriterionVerdict {
  criterionKey: string;
  category: CriterionCategory;
  labelEn: string;
  labelKm: string;
  importance: CriterionImportance;
  verdict: CriterionVerdictStatus;
  /** Original deterministic engine verdict prior to any recruiter override. */
  engineVerdict: CriterionVerdictStatus;
  confidence: CriterionConfidence;
  matchSource: CriterionMatchSource;
  evidenceSnippet: string | null;
  evidenceSpanId?: string;
  override?: CriterionOverride;
}

export interface CriteriaMatrixSummary {
  totalCriteria: number;
  meetsCount: number;
  doesNotMeetCount: number;
  undecidedCount: number;
  knockoutTotal: number;
  knockoutPassedCount: number;
  knockoutFailedCount: number;
  overriddenCount: number;
  criteriaMetRatio: number;
  criteriaMetPct: number;
}

export interface CriteriaEvaluationMatrixResult {
  verdicts: CriterionVerdict[];
  summary: CriteriaMatrixSummary;
  criteriaMetRatio: number;
  externalApiCalls: 0;
  marginalCostUsd: 0;
}

export interface AdjacentSkillInferenceInput {
  requiredSkill: string;
  matchedEvidenceSkill: string;
  matchedVia?: string;
  relationType?: string;
  creditWeight?: number;
  section?: string;
  evidenceSnippet?: string;
}

export interface AliasSkillMatchInput {
  requiredSkill: string;
  matchedVia?: string;
  evidenceSnippet?: string;
  section?: string;
}

export interface EvidenceSpanReference {
  id: string;
  criterionKey?: string;
  label?: string;
  matchType?: string;
  snippet?: string;
  section?: string;
  page?: number;
}

export interface EvaluateCriteriaMatrixInput {
  cvText: string;
  jobTitle?: string;
  jobDescriptionText?: string;
  requiredSkills: string[];
  shouldHaveSkills?: string[];
  knockoutSkills?: string[];
  preferredEducationTier?: EducationTier | null;
  minYearsExperience?: number | null;
  requiredLanguages?: string[];
  directMatchedSkills?: string[];
  aliasMatchedSkills?: Array<string | AliasSkillMatchInput>;
  adjacentInferences?: AdjacentSkillInferenceInput[];
  inferredEducationTier?: EducationTier | 'UNKNOWN' | null;
  inferredYearsExperience?: number | null;
  inferredLanguages?: string[];
  evidenceSpans?: EvidenceSpanReference[];
  skillAliases?: Record<string, string[]>;
  existingOverrides?: Record<string, CriterionOverride>;
}

export type InterviewQuestionCategory =
  | 'GAP_PROBE'
  | 'ADJACENCY_TRANSFER'
  | 'AUTHENTICITY_CHECK'
  | 'ROLE_SCENARIO'
  | 'BEHAVIORAL';

export type InterviewQuestionPriority = 'HIGH' | 'MEDIUM';

export type RoleDomain =
  | 'WORKSHOP_MANUFACTURING'
  | 'HR_PAYROLL_COMPLIANCE'
  | 'SOFTWARE_ENGINEERING'
  | 'FINANCE_ACCOUNTING'
  | 'OPERATIONS_ADMIN';

export interface AuthenticityFlagInput {
  code: string;
  severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' | string;
  message?: string;
  evidence?: string;
  skill?: string;
}

export interface InterviewQuestionCard {
  id: string;
  category: InterviewQuestionCategory;
  priority: InterviewQuestionPriority;
  targetCriterion: string;
  rationaleEn: string;
  rationaleKm: string;
  questionEn: string;
  questionKm: string;
  strongSignalEn: string;
  strongSignalKm: string;
  redFlagEn: string;
  redFlagKm: string;
  estimatedMinutes: number;
}

export interface GenerateInterviewGuideInput {
  jobTitle: string;
  jobDescriptionText?: string;
  requiredSkills?: string[];
  verdicts: CriterionVerdict[];
  adjacentInferences?: AdjacentSkillInferenceInput[];
  authenticityFlags?: AuthenticityFlagInput[];
  maxQuestions?: number;
}

export interface TailoredInterviewGuideResult {
  detectedDomain: RoleDomain;
  totalEstimatedMinutes: number;
  questions: InterviewQuestionCard[];
  externalApiCalls: 0;
  marginalCostUsd: 0;
}

export type CandidateFitBand =
  | 'EXCEPTIONAL'
  | 'STRONG'
  | 'PROMISING'
  | 'BORDERLINE'
  | 'KNOCKED_OUT';

export interface BuildExecutiveDigestInput {
  jobTitle: string;
  compositeScore: number;
  detScore: number;
  bm25Score: number;
  semanticScore: number;
  knockoutPassed: boolean;
  missingKnockoutSkills?: string[];
  matchedSkills: string[];
  adjacentSkills?: Array<string | AdjacentSkillInferenceInput>;
  missingSkills?: string[];
  verdicts?: CriterionVerdict[];
  inferredYearsExperience?: number | null;
  inferredEducationTier?: EducationTier | 'UNKNOWN' | null;
  preferredEducationTier?: EducationTier | null;
  inferredLanguages?: string[];
  authenticityTrustScore?: number | null;
  authenticityRiskLevel?: 'CLEAN' | 'REVIEW' | 'FLAGGED' | string;
  authenticityFlags?: AuthenticityFlagInput[];
}

export interface ExecutiveCandidateDigest {
  fitBand: CandidateFitBand;
  headlineEn: string;
  headlineKm: string;
  topStrengthsEn: string[];
  topStrengthsKm: string[];
  keyGapsOrRisksEn: string[];
  keyGapsOrRisksKm: string[];
  recommendedActionEn: string;
  recommendedActionKm: string;
  groundedMetrics: {
    compositeScore: number;
    detScore: number;
    bm25Score: number;
    semanticScore: number;
    criteriaMetPct: number | null;
    trustScore: number | null;
    knockoutPassed: boolean;
    matchedSkillCount: number;
    adjacentSkillCount: number;
    missingSkillCount: number;
  };
  externalApiCalls: 0;
  marginalCostUsd: 0;
}

export type QueryPillKey =
  | 'minYears'
  | 'educationTier'
  | 'language'
  | 'rankTier'
  | 'stage'
  | 'skill';

export interface ParsedQueryPill {
  key: QueryPillKey;
  label: string;
  labelKm: string;
  value: string;
  displayValue: string;
  rawMatch: string;
}

export interface ParsedNaturalLanguageQuery {
  originalQuery: string;
  minYears?: number;
  educationTier?: EducationTier;
  languages: string[];
  rankTier?: CandidateRankTier;
  stage?: string;
  extractedSkillHints: string[];
  residualSemanticQuery: string;
  parsedPills: ParsedQueryPill[];
}

export type ScorecardRecommendation =
  | 'STRONG_HIRE'
  | 'HIRE'
  | 'NEUTRAL'
  | 'NO_HIRE'
  | 'STRONG_NO_HIRE';

export type NumericLike = number | string | { toNumber(): number } | null | undefined;

export interface InterviewScorecardInput {
  scorecardId: string;
  applicationId: string;
  interviewerUserId: string;
  interviewerName?: string | null;
  criteriaRatingsJson?: unknown;
  overallRating?: NumericLike;
  recommendation?: ScorecardRecommendation | string | null;
  strengthsNote?: string | null;
  concernsNote?: string | null;
  blindModeUsed?: boolean;
  submittedAt?: Date | string | null;
}

export interface CalibratedScorecardView {
  scorecardId: string;
  applicationId: string;
  interviewerUserId: string;
  interviewerName: string | null;
  isViewerOwn: boolean;
  isSubmitted: boolean;
  masked: boolean;
  blindModeUsed: boolean;
  submittedAt: string | null;
  overallRating: number | null;
  recommendation: ScorecardRecommendation | null;
  criteriaRatings: Record<string, number> | null;
  strengthsNote: string | null;
  concernsNote: string | null;
}

export interface CriterionRatingConsensus {
  avgRating: number;
  minRating: number;
  maxRating: number;
  spread: number;
  count: number;
}

export type RecommendationBreakdown = Record<ScorecardRecommendation, number>;

export interface AggregatedScorecardsResult {
  viewerUserId: string;
  viewerHasSubmitted: boolean;
  peerFeedbackMasked: boolean;
  overrideUsed: boolean;
  totalScorecards: number;
  submittedCount: number;
  pendingCount: number;
  avgOverallRating: number | null;
  minOverallRating: number | null;
  maxOverallRating: number | null;
  ratingSpread: number | null;
  calibrationAlert: boolean;
  calibrationAlertReasonEn: string | null;
  calibrationAlertReasonKm: string | null;
  recommendationBreakdown: RecommendationBreakdown | null;
  perCriterionAverages: Record<string, CriterionRatingConsensus> | null;
  scorecards: CalibratedScorecardView[];
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const KHMER_CHAR_RE = /[\u1780-\u17ff]/;
const ASCII_WORD_RE = /[a-z0-9_]/i;
const MAX_SNIPPET_LENGTH = 180;
const CALIBRATION_SPREAD_THRESHOLD = 2.0;

const EDUCATION_RANK: Record<EducationTier, number> = {
  HIGH_SCHOOL: 1,
  ASSOCIATE: 2,
  BACHELOR: 3,
  MASTER: 4,
  PHD: 5,
};

const EDUCATION_LABELS: Record<EducationTier, { en: string; km: string }> = {
  HIGH_SCHOOL: {
    en: 'High School Diploma',
    km: 'មធ្យមសិក្សាទុតិយភូមិ (បាក់ឌុប)',
  },
  ASSOCIATE: {
    en: 'Associate Degree / Diploma',
    km: 'បរិញ្ញាបត្ររង / សញ្ញាបត្រជំនាញ',
  },
  BACHELOR: {
    en: "Bachelor's Degree",
    km: 'បរិញ្ញាបត្រ',
  },
  MASTER: {
    en: "Master's Degree",
    km: 'អនុបណ្ឌិត',
  },
  PHD: {
    en: 'Doctorate (PhD)',
    km: 'បណ្ឌិត (PhD)',
  },
};

const LANGUAGE_LABELS: Record<string, { en: string; km: string }> = {
  KM: { en: 'Khmer', km: 'ភាសាខ្មែរ' },
  EN: { en: 'English', km: 'ភាសាអង់គ្លេស' },
  ZH: { en: 'Chinese', km: 'ភាសាចិន' },
  FR: { en: 'French', km: 'ភាសាបារាំង' },
};

const SKILL_KHMER_LABELS: Record<string, string> = {
  'cambodia labor law': 'ច្បាប់ការងារកម្ពុជា',
  nssf: 'បេឡាជាតិសន្តិសុខសង្គម (ប.ស.ស)',
  'gdt tax on salary': 'ពន្ធលើប្រាក់បៀវត្ស (អគ្គនាយកដ្ឋានពន្ធដារ)',
  'prakas 443': 'ប្រកាស ៤៤៣ (ប្រាក់បំណាច់អតីតភាពការងារ)',
  payroll: 'ការគណនាប្រាក់បៀវត្ស',
  hris: 'ប្រព័ន្ធគ្រប់គ្រងធនធានមនុស្ស (HRIS)',
  recruitment: 'ការជ្រើសរើសបុគ្គលិក',
  excel: 'Microsoft Excel',
  'khmer unicode': 'យូនីកូដខ្មែរ',
  'workshop supervision': 'ការគ្រប់គ្រងរោងជាង',
  'safety compliance': 'សុវត្ថិភាព និងអនាម័យការងារ (OHS/PPE)',
  'shift scheduling': 'ការរៀបចំវេនការងារ',
  'preventive maintenance': 'ការថែទាំបង្ការគ្រឿងម៉ាស៊ីន',
  'quality control': 'ការត្រួតពិនិត្យគុណភាព (QA/QC)',
  inventory: 'ការគ្រប់គ្រងស្តុក និងឃ្លាំង',
  cnc: 'ប្រតិបត្តិការម៉ាស៊ីន CNC',
  accounting: 'គណនេយ្យ និងហិរញ្ញវត្ថុ',
  quickbooks: 'កម្មវិធីគណនេយ្យ QuickBooks',
  audit: 'សវនកម្មផ្ទៃក្នុង',
  procurement: 'លទ្ធកម្ម និងការផ្គត់ផ្គង់',
  logistics: 'ដឹកជញ្ជូន និងសង្វាក់ផ្គត់ផ្គង់',
  welding: 'បច្ចេកទេសផ្សារដែក',
  electrical: 'បច្ចេកទេសអគ្គិសនី',
  typescript: 'TypeScript',
  nestjs: 'NestJS',
  postgresql: 'PostgreSQL',
  'next.js': 'Next.js',
  prisma: 'Prisma ORM',
  redis: 'Redis / BullMQ',
  docker: 'Docker',
  playwright: 'Playwright E2E Testing',
  'row-level security': 'PostgreSQL Row-Level Security (RLS)',
  react: 'React',
  'node.js': 'Node.js',
  python: 'Python',
  sql: 'SQL',
};

const EXTENDED_QUERY_SKILL_LEXICON: Record<string, string[]> = {
  ...DEFAULT_BILINGUAL_SKILL_ALIASES,
  'cambodia labor law': [
    ...(DEFAULT_BILINGUAL_SKILL_ALIASES['cambodia labor law'] ?? []),
    'cambodian labor law',
    'labor law',
    'labour law',
  ],
  accounting: ['accountant', 'bookkeeping', 'គណនេយ្យ', 'គណនេយ្យករ'],
  quickbooks: ['xero', 'sage'],
  audit: ['internal audit', 'សវនកម្ម'],
  recruitment: ['talent acquisition', 'hiring', 'ជ្រើសរើសបុគ្គលិក'],
  procurement: ['purchasing', 'លទ្ធកម្ម', 'បញ្ជាទិញ'],
  logistics: ['supply chain', 'warehouse', 'ដឹកជញ្ជូន', 'ឃ្លាំង'],
  welding: ['welder', 'ផ្សារដែក'],
  electrical: ['electrician', 'អគ្គិសនី'],
  react: ['reactjs', 'react.js'],
  'node.js': ['nodejs'],
  python: ['py'],
  sql: ['mysql', 'mariadb'],
};

const VALID_RECOMMENDATIONS: ReadonlySet<ScorecardRecommendation> = new Set([
  'STRONG_HIRE',
  'HIRE',
  'NEUTRAL',
  'NO_HIRE',
  'STRONG_NO_HIRE',
]);

const VALID_VERDICTS: ReadonlySet<CriterionVerdictStatus> = new Set([
  'MEETS',
  'DOES_NOT_MEET',
  'UNDECIDED',
]);

function isSafeOwnKey(obj: object, key: string): boolean {
  return !DANGEROUS_KEYS.has(key) && Object.prototype.hasOwnProperty.call(obj, key);
}

function convertKhmerDigitsToAscii(input: string): string {
  return input.replace(/[\u17e0-\u17e9]/g, (ch) =>
    String(ch.charCodeAt(0) - 0x17e0),
  );
}

function slugifyCriterionKey(raw: string): string {
  const normalized = normalizeBilingualText(raw).trim().toLowerCase();
  const slug = normalized
    .replace(/[^a-z0-9\u1780-\u17ff]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'unnamed';
}

function toDisplaySkillTitle(skill: string): string {
  const trimmed = skill.trim();
  if (!trimmed) return '';
  if (KHMER_CHAR_RE.test(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const specialCasing: Record<string, string> = {
    nssf: 'NSSF',
    hris: 'HRIS',
    cnc: 'CNC',
    sql: 'SQL',
    'next.js': 'Next.js',
    'node.js': 'Node.js',
    nestjs: 'NestJS',
    typescript: 'TypeScript',
    postgresql: 'PostgreSQL',
    quickbooks: 'QuickBooks',
    'gdt tax on salary': 'GDT Tax on Salary',
    'cambodia labor law': 'Cambodia Labor Law',
    'prakas 443': 'Prakas 443',
    'row-level security': 'Row-Level Security (RLS)',
  };
  if (isSafeOwnKey(specialCasing, lower)) {
    return specialCasing[lower];
  }
  return trimmed.replace(/\b[a-z]/g, (m) => m.toUpperCase());
}

function getSkillLabelKm(canonicalLower: string, displayEn: string): string {
  if (isSafeOwnKey(SKILL_KHMER_LABELS, canonicalLower)) {
    return SKILL_KHMER_LABELS[canonicalLower];
  }
  if (KHMER_CHAR_RE.test(displayEn)) {
    return displayEn;
  }
  return `ជំនាញ ${displayEn}`;
}

function isPureAscii(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) return false;
  }
  return value.length > 0;
}

function findPatternMatchIndex(haystackLower: string, patternLower: string): number {
  if (!patternLower || !haystackLower) return -1;
  const pureAscii = isPureAscii(patternLower);
  let searchFrom = 0;
  while (searchFrom <= haystackLower.length - patternLower.length) {
    const idx = haystackLower.indexOf(patternLower, searchFrom);
    if (idx === -1) return -1;
    if (!pureAscii) {
      return idx;
    }
    const endIdx = idx + patternLower.length - 1;
    const prevOk =
      idx === 0 ||
      !ASCII_WORD_RE.test(patternLower[0]) ||
      !ASCII_WORD_RE.test(haystackLower[idx - 1]);
    const nextOk =
      endIdx + 1 >= haystackLower.length ||
      !ASCII_WORD_RE.test(patternLower[patternLower.length - 1]) ||
      !ASCII_WORD_RE.test(haystackLower[endIdx + 1]);
    if (prevOk && nextOk) {
      return idx;
    }
    searchFrom = idx + 1;
  }
  return -1;
}

function extractContextSnippet(
  originalText: string,
  matchIdx: number,
  matchLength: number,
): string {
  if (matchIdx < 0 || !originalText) return '';
  const windowBefore = 55;
  const windowAfter = 95;
  const start = Math.max(0, matchIdx - windowBefore);
  const end = Math.min(originalText.length, matchIdx + matchLength + windowAfter);
  const raw = originalText.slice(start, end).replace(/\s+/g, ' ').trim();
  const prefix = start > 0 ? '...' : '';
  const suffix = end < originalText.length ? '...' : '';
  const combined = `${prefix}${raw}${suffix}`;
  return combined.length > MAX_SNIPPET_LENGTH
    ? `${combined.slice(0, MAX_SNIPPET_LENGTH - 3)}...`
    : combined;
}

function parseNumericLike(val: NumericLike): number | null {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (val && typeof val === 'object' && typeof val.toNumber === 'function') {
    const parsed = val.toNumber();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function roundTo(val: number, decimals: number): number {
  if (!Number.isFinite(val)) return 0;
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function detectEducationFromText(
  text: string,
): { tier: EducationTier | 'UNKNOWN'; snippet: string | null } {
  const normalized = normalizeBilingualText(text);
  const checks: Array<{ tier: EducationTier; re: RegExp }> = [
    {
      tier: 'PHD',
      re: /(?:\bph\.?d\.?\b|\bdoctorate\b|\bdoctoral\b|(?<!អនុ)បណ្ឌិត)/i,
    },
    {
      tier: 'MASTER',
      re: /(?:\bmaster(?:'s)?\b|\bmba\b|\bm\.?sc\.?\b|\bm\.?a\.?\b|អនុបណ្ឌិត)/i,
    },
    {
      tier: 'BACHELOR',
      re: /(?:\bbachelor(?:'s)?\b|\bb\.?sc\.?\b|\bb\.?a\.?\b|\bb\.?eng\.?\b|\bbba\b|បរិញ្ញាបត្រ(?!រង))/i,
    },
    {
      tier: 'ASSOCIATE',
      re: /(?:\bassociate(?:'s)?\s+degree\b|\bhigher\s+diploma\b|\bdiploma\b|បរិញ្ញាបត្ររង)/i,
    },
    {
      tier: 'HIGH_SCHOOL',
      re: /(?:\bhigh\s*school\b|\bbac\s*(?:ii|2)\b|មធ្យមសិក្សាទុតិយភូមិ|បាក់ឌុប)/i,
    },
  ];

  for (const check of checks) {
    const match = check.re.exec(normalized);
    if (match && match.index >= 0) {
      return {
        tier: check.tier,
        snippet: extractContextSnippet(normalized, match.index, match[0].length),
      };
    }
  }
  return { tier: 'UNKNOWN', snippet: null };
}

function detectYearsExperienceFromText(
  text: string,
): { years: number | null; snippet: string | null } {
  const normalized = convertKhmerDigitsToAscii(normalizeBilingualText(text));
  const explicitPatterns = [
    /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:relevant\s+|work\s+|professional\s+)?(?:experience|exp\b)/i,
    /(?:experience|exp\.?)\s*[:|-]?\s*(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)/i,
    /បទពិសោធន៍[^\n\r\d]{0,25}(\d{1,2})\s*\+?\s*ឆ្នាំ/i,
    /(\d{1,2})\s*\+?\s*ឆ្នាំ\s*(?:នៃ)?បទពិសោធន៍/i,
  ];

  let bestYears: number | null = null;
  let bestSnippet: string | null = null;
  for (const re of explicitPatterns) {
    const match = re.exec(normalized);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 50) {
        if (bestYears === null || parsed > bestYears) {
          bestYears = parsed;
          bestSnippet = extractContextSnippet(normalized, match.index, match[0].length);
        }
      }
    }
  }
  if (bestYears !== null) {
    return { years: bestYears, snippet: bestSnippet };
  }

  // Fallback: infer from explicit work date spans like "2019 - 2024" or "2020 - Present"
  const rangeRe = /\b(20[0-2]\d|199\d)\s*[-–—to]+\s*(20[0-2]\d|present|current|now|បច្ចុប្បន្ន)/gi;
  const currentYear = new Date().getUTCFullYear();
  let minStart = Number.POSITIVE_INFINITY;
  let maxEnd = 0;
  let firstMatchIdx = -1;
  let firstMatchLen = 0;
  let m: RegExpExecArray | null = rangeRe.exec(normalized);
  while (m !== null) {
    const startYear = Number(m[1]);
    const endRaw = m[2].toLowerCase();
    const endYear = /^\d{4}$/.test(endRaw) ? Number(endRaw) : currentYear;
    if (startYear <= endYear && endYear - startYear <= 45) {
      if (firstMatchIdx === -1) {
        firstMatchIdx = m.index;
        firstMatchLen = m[0].length;
      }
      if (startYear < minStart) minStart = startYear;
      if (endYear > maxEnd) maxEnd = endYear;
    }
    m = rangeRe.exec(normalized);
  }
  if (minStart < Number.POSITIVE_INFINITY && maxEnd >= minStart) {
    const span = Math.max(0, maxEnd - minStart);
    return {
      years: span,
      snippet: extractContextSnippet(normalized, firstMatchIdx, firstMatchLen),
    };
  }
  return { years: null, snippet: null };
}

function extractMinYearsFromJd(jdText?: string): number | null {
  if (!jdText) return null;
  const normalized = convertKhmerDigitsToAscii(normalizeBilingualText(jdText));
  const patterns = [
    /(?:minimum|min\.?|at\s+least|>=)?\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\s+(?:of\s+)?(?:relevant\s+|related\s+|work\s+)?experience/i,
    /បទពិសោធន៍[^\n\r\d]{0,20}(?:យ៉ាងតិច\s*)?(\d{1,2})\s*\+?\s*ឆ្នាំ/i,
  ];
  for (const re of patterns) {
    const match = re.exec(normalized);
    if (match) {
      const parsed = Number(match[1]);
      if (Number.isFinite(parsed) && parsed > 0 && parsed <= 30) {
        return parsed;
      }
    }
  }
  return null;
}

function detectLanguagesInText(text: string): string[] {
  const normalized = normalizeBilingualText(text);
  const found: string[] = [];

  const khmerChars = (normalized.match(/[\u1780-\u17ff]/g) ?? []).length;
  if (
    khmerChars >= 12 ||
    /\bkhmer\b|ភាសាខ្មែរ/i.test(normalized)
  ) {
    found.push('KM');
  }

  const englishWords = (normalized.match(/\b[a-zA-Z]{3,}\b/g) ?? []).length;
  if (
    englishWords >= 12 ||
    /\benglish\b|ភាសាអង់គ្លេស/i.test(normalized)
  ) {
    found.push('EN');
  }

  if (/\b(?:chinese|mandarin)\b|ភាសាចិន|[\u4e00-\u9fff]{4,}/i.test(normalized)) {
    found.push('ZH');
  }
  if (/\bfrench\b|ភាសាបារាំង/i.test(normalized)) {
    found.push('FR');
  }
  return found;
}

function detectRequiredLanguagesFromJob(
  explicit?: string[],
  jdText?: string,
  requiredSkills?: string[],
): string[] {
  const langs = new Set<string>();
  if (Array.isArray(explicit)) {
    for (const raw of explicit) {
      const norm = normalizeBilingualText(raw).trim().toUpperCase();
      if (norm === 'KHMER' || norm === 'KM') langs.add('KM');
      else if (norm === 'ENGLISH' || norm === 'EN') langs.add('EN');
      else if (norm === 'CHINESE' || norm === 'MANDARIN' || norm === 'ZH') langs.add('ZH');
      else if (norm === 'FRENCH' || norm === 'FR') langs.add('FR');
      else if (norm === 'BILINGUAL') {
        langs.add('KM');
        langs.add('EN');
      }
    }
  }
  const combined = normalizeBilingualText(
    `${jdText ?? ''} ${(requiredSkills ?? []).join(' ')}`,
  );
  if (/\bbilingual\b|ពីរភាសា/i.test(combined)) {
    langs.add('KM');
    langs.add('EN');
  }
  if (/\bkhmer\b|ភាសាខ្មែរ/i.test(combined)) {
    langs.add('KM');
  }
  if (/\benglish\b|ភាសាអង់គ្លេស/i.test(combined)) {
    langs.add('EN');
  }
  if (/\b(?:chinese|mandarin)\b|ភាសាចិន/i.test(combined)) {
    langs.add('ZH');
  }
  return Array.from(langs);
}

function computeCriteriaSummary(verdicts: CriterionVerdict[]): CriteriaMatrixSummary {
  let meetsCount = 0;
  let doesNotMeetCount = 0;
  let undecidedCount = 0;
  let knockoutTotal = 0;
  let knockoutPassedCount = 0;
  let knockoutFailedCount = 0;
  let overriddenCount = 0;

  for (const item of verdicts) {
    const effective = item.override?.verdict ?? item.verdict;
    if (item.override) {
      overriddenCount += 1;
    }
    if (effective === 'MEETS') meetsCount += 1;
    else if (effective === 'DOES_NOT_MEET') doesNotMeetCount += 1;
    else undecidedCount += 1;

    if (item.importance === 'KNOCKOUT') {
      knockoutTotal += 1;
      if (effective === 'MEETS') knockoutPassedCount += 1;
      else if (effective === 'DOES_NOT_MEET') knockoutFailedCount += 1;
    }
  }

  const totalCriteria = verdicts.length;
  const criteriaMetRatio =
    totalCriteria === 0 ? 1 : roundTo(meetsCount / totalCriteria, 4);
  const criteriaMetPct = roundTo(criteriaMetRatio * 100, 1);

  return {
    totalCriteria,
    meetsCount,
    doesNotMeetCount,
    undecidedCount,
    knockoutTotal,
    knockoutPassedCount,
    knockoutFailedCount,
    overriddenCount,
    criteriaMetRatio,
    criteriaMetPct,
  };
}

function findMatchingEvidenceSpan(
  spans: EvidenceSpanReference[] | undefined,
  criterionKey: string,
  candidateNames: string[],
): EvidenceSpanReference | undefined {
  if (!Array.isArray(spans) || spans.length === 0) return undefined;
  const targetKeyLower = criterionKey.toLowerCase();
  const byKey = spans.find(
    (s) => s.criterionKey && s.criterionKey.toLowerCase() === targetKeyLower,
  );
  if (byKey) return byKey;

  // Never steal an evidence span explicitly bound to a different criterionKey
  const unboundSpans = spans.filter(
    (s) => !s.criterionKey || s.criterionKey.toLowerCase() === targetKeyLower,
  );
  const lowerNames = candidateNames.map((n) => n.toLowerCase()).filter(Boolean);
  return unboundSpans.find((s) => {
    const labelLower = (s.label ?? '').toLowerCase();
    const snippetLower = (s.snippet ?? '').toLowerCase();
    return lowerNames.some(
      (name) =>
        labelLower === name ||
        labelLower.includes(name) ||
        snippetLower.includes(name),
    );
  });
}

function normalizeCriteriaRatingsMap(raw: unknown): Record<string, number> {
  const result: Record<string, number> = {};
  if (!raw) return result;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as Record<string, unknown>;
      const key =
        typeof obj.criterionKey === 'string'
          ? obj.criterionKey.trim()
          : typeof obj.key === 'string'
            ? obj.key.trim()
            : '';
      if (!key || DANGEROUS_KEYS.has(key)) continue;
      const num = parseNumericLike(obj.rating as NumericLike);
      if (num !== null) {
        result[key] = roundTo(num, 2);
      }
    }
    return result;
  }
  if (typeof raw === 'object') {
    for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
      if (!key || DANGEROUS_KEYS.has(key)) continue;
      const num = parseNumericLike(val as NumericLike);
      if (num !== null) {
        result[key] = roundTo(num, 2);
      }
    }
  }
  return result;
}

@Injectable()
export class CriteriaInterviewIntelService {
  /**
   * 1. Per-Criterion Evaluation Matrix (Ashby / Gem / Greenhouse style, 100% local $0.00).
   */
  evaluateCriteriaMatrix(
    input: EvaluateCriteriaMatrixInput,
  ): CriteriaEvaluationMatrixResult {
    const cvText = normalizeBilingualText(input.cvText ?? '');
    const cvLower = cvText.toLowerCase();
    const isSparseCv = cvText.trim().length < 60;

    const verdicts: CriterionVerdict[] = [];

    // Prepare lookup maps for precomputed sibling service signals
    const directSet = new Set(
      (input.directMatchedSkills ?? [])
        .map((s) => normalizeBilingualText(s).trim().toLowerCase())
        .filter(Boolean),
    );

    const aliasMap = new Map<string, AliasSkillMatchInput>();
    for (const item of input.aliasMatchedSkills ?? []) {
      if (typeof item === 'string') {
        const key = normalizeBilingualText(item).trim().toLowerCase();
        if (key) aliasMap.set(key, { requiredSkill: key });
      } else if (item && typeof item.requiredSkill === 'string') {
        const key = normalizeBilingualText(item.requiredSkill).trim().toLowerCase();
        if (key) aliasMap.set(key, item);
      }
    }

    const adjacentMap = new Map<string, AdjacentSkillInferenceInput>();
    for (const adj of input.adjacentInferences ?? []) {
      if (!adj || typeof adj.requiredSkill !== 'string') continue;
      const key = normalizeBilingualText(adj.requiredSkill).trim().toLowerCase();
      if (!key) continue;
      const existing = adjacentMap.get(key);
      if (!existing || (adj.creditWeight ?? 0) > (existing.creditWeight ?? 0)) {
        adjacentMap.set(key, adj);
      }
    }

    const customAliasLookup = new Map<string, string[]>();
    if (input.skillAliases && typeof input.skillAliases === 'object') {
      for (const [rawKey, rawAliases] of Object.entries(input.skillAliases)) {
        if (DANGEROUS_KEYS.has(rawKey) || !Array.isArray(rawAliases)) continue;
        const k = normalizeBilingualText(rawKey).trim().toLowerCase();
        if (k) {
          customAliasLookup.set(
            k,
            rawAliases
              .filter((a): a is string => typeof a === 'string')
              .map((a) => normalizeBilingualText(a).trim().toLowerCase())
              .filter(Boolean),
          );
        }
      }
    }

    // Deduplicate skills preserving priority: KNOCKOUT > MUST_HAVE > SHOULD_HAVE
    const orderedSkills: Array<{
      raw: string;
      canonical: string;
      importance: CriterionImportance;
    }> = [];
    const seenSkills = new Set<string>();

    const registerSkills = (
      list: string[] | undefined,
      importance: CriterionImportance,
    ) => {
      for (const rawSkill of list ?? []) {
        if (typeof rawSkill !== 'string') continue;
        const canonical = normalizeBilingualText(rawSkill).trim().toLowerCase();
        if (!canonical || seenSkills.has(canonical)) continue;
        seenSkills.add(canonical);
        orderedSkills.push({ raw: rawSkill.trim(), canonical, importance });
      }
    };

    registerSkills(input.knockoutSkills, 'KNOCKOUT');
    registerSkills(input.requiredSkills, 'MUST_HAVE');
    registerSkills(input.shouldHaveSkills, 'SHOULD_HAVE');

    // Evaluate each skill criterion
    for (const skillItem of orderedSkills) {
      const displayEn = toDisplaySkillTitle(skillItem.raw);
      const labelKm = getSkillLabelKm(skillItem.canonical, displayEn);
      const criterionKey = `${
        skillItem.importance === 'KNOCKOUT' ? 'knockout' : 'skill'
      }:${slugifyCriterionKey(skillItem.canonical)}`;

      const defaultAliases = isSafeOwnKey(
        EXTENDED_QUERY_SKILL_LEXICON,
        skillItem.canonical,
      )
        ? EXTENDED_QUERY_SKILL_LEXICON[skillItem.canonical]
        : [];
      const extraAliases = customAliasLookup.get(skillItem.canonical) ?? [];
      const allAliases = Array.from(
        new Set(
          [...defaultAliases, ...extraAliases]
            .map((a) => normalizeBilingualText(a).trim().toLowerCase())
            .filter(Boolean),
        ),
      );

      const directIdx = findPatternMatchIndex(cvLower, skillItem.canonical);
      let matchedAlias: string | null = null;
      let aliasIdx = -1;
      if (directIdx === -1) {
        for (const alias of allAliases) {
          const idx = findPatternMatchIndex(cvLower, alias);
          if (idx !== -1) {
            matchedAlias = alias;
            aliasIdx = idx;
            break;
          }
        }
      }

      const preAlias = aliasMap.get(skillItem.canonical);
      const preAdjacent = adjacentMap.get(skillItem.canonical);
      const span = findMatchingEvidenceSpan(input.evidenceSpans, criterionKey, [
        skillItem.canonical,
        displayEn,
        ...(matchedAlias ? [matchedAlias] : []),
        ...(preAdjacent ? [preAdjacent.matchedEvidenceSkill] : []),
      ]);

      let verdict: CriterionVerdictStatus = 'DOES_NOT_MEET';
      let confidence: CriterionConfidence = 'HIGH';
      let matchSource: CriterionMatchSource = 'NONE';
      let evidenceSnippet: string | null = null;

      if (directSet.has(skillItem.canonical) || directIdx !== -1) {
        verdict = 'MEETS';
        confidence = 'HIGH';
        matchSource = 'DIRECT';
        evidenceSnippet =
          span?.snippet ??
          (directIdx !== -1
            ? extractContextSnippet(cvText, directIdx, skillItem.canonical.length)
            : `Direct match confirmed for ${displayEn}.`);
      } else if (preAlias || aliasIdx !== -1) {
        verdict = 'MEETS';
        confidence = 'HIGH';
        matchSource = 'ALIAS';
        const via = preAlias?.matchedVia ?? matchedAlias ?? skillItem.canonical;
        evidenceSnippet =
          preAlias?.evidenceSnippet ??
          span?.snippet ??
          (aliasIdx !== -1
            ? extractContextSnippet(cvText, aliasIdx, via.length)
            : `Matched via bilingual alias "${via}".`);
      } else if (preAdjacent) {
        const credit =
          typeof preAdjacent.creditWeight === 'number' &&
          Number.isFinite(preAdjacent.creditWeight)
            ? preAdjacent.creditWeight
            : 0.55;
        // Never silently auto-pass a KNOCKOUT criterion on indirect adjacency alone
        verdict =
          skillItem.importance !== 'KNOCKOUT' && credit >= 0.7
            ? 'MEETS'
            : 'UNDECIDED';
        confidence = credit >= 0.7 ? 'MEDIUM' : 'LOW';
        matchSource = 'ADJACENT';
        const rel = preAdjacent.relationType ?? 'ADJACENT_TO';
        evidenceSnippet =
          preAdjacent.evidenceSnippet ??
          span?.snippet ??
          `Adjacent skill "${preAdjacent.matchedEvidenceSkill}" (${rel}, transfer ${Math.round(
            credit * 100,
          )}%).`;
      } else if (isSparseCv) {
        verdict = 'UNDECIDED';
        confidence = 'LOW';
        matchSource = 'NONE';
        evidenceSnippet = null;
      }

      verdicts.push({
        criterionKey,
        category: 'SKILL',
        labelEn:
          skillItem.importance === 'KNOCKOUT'
            ? `${displayEn} (Mandatory Knockout)`
            : displayEn,
        labelKm:
          skillItem.importance === 'KNOCKOUT'
            ? `${labelKm} (លក្ខខណ្ឌចាំបាច់)`
            : labelKm,
        importance: skillItem.importance,
        verdict,
        engineVerdict: verdict,
        confidence,
        matchSource,
        evidenceSnippet,
        ...(span?.id ? { evidenceSpanId: span.id } : {}),
      });
    }

    // Preferred Education Tier criterion
    if (
      input.preferredEducationTier &&
      isSafeOwnKey(EDUCATION_RANK, input.preferredEducationTier)
    ) {
      const preferred = input.preferredEducationTier;
      const detectedFromText = detectEducationFromText(cvText);
      const candidateTier: EducationTier | 'UNKNOWN' =
        input.inferredEducationTier &&
        input.inferredEducationTier !== 'UNKNOWN' &&
        isSafeOwnKey(EDUCATION_RANK, input.inferredEducationTier)
          ? input.inferredEducationTier
          : detectedFromText.tier;

      const criterionKey = `education:${preferred.toLowerCase()}`;
      const span = findMatchingEvidenceSpan(input.evidenceSpans, criterionKey, [
        'education',
        preferred.toLowerCase(),
        EDUCATION_LABELS[preferred].en,
      ]);

      let verdict: CriterionVerdictStatus;
      let confidence: CriterionConfidence;
      let matchSource: CriterionMatchSource;
      let evidenceSnippet: string | null;

      if (candidateTier === 'UNKNOWN') {
        verdict = 'UNDECIDED';
        confidence = 'LOW';
        matchSource = 'NONE';
        evidenceSnippet = null;
      } else if (EDUCATION_RANK[candidateTier] >= EDUCATION_RANK[preferred]) {
        verdict = 'MEETS';
        confidence = 'HIGH';
        matchSource =
          input.inferredEducationTier && input.inferredEducationTier !== 'UNKNOWN'
            ? 'INFERRED'
            : 'DIRECT';
        evidenceSnippet =
          span?.snippet ??
          detectedFromText.snippet ??
          `Detected ${EDUCATION_LABELS[candidateTier].en} (meets ${EDUCATION_LABELS[preferred].en}).`;
      } else {
        verdict = 'DOES_NOT_MEET';
        confidence = 'HIGH';
        matchSource =
          input.inferredEducationTier && input.inferredEducationTier !== 'UNKNOWN'
            ? 'INFERRED'
            : 'DIRECT';
        evidenceSnippet =
          span?.snippet ??
          detectedFromText.snippet ??
          `Detected ${EDUCATION_LABELS[candidateTier].en} (below ${EDUCATION_LABELS[preferred].en}).`;
      }

      verdicts.push({
        criterionKey,
        category: 'EDUCATION',
        labelEn: `Education: ${EDUCATION_LABELS[preferred].en}+`,
        labelKm: `កម្រិតវប្បធម៌៖ ${EDUCATION_LABELS[preferred].km} ឡើងទៅ`,
        importance: 'SHOULD_HAVE',
        verdict,
        engineVerdict: verdict,
        confidence,
        matchSource,
        evidenceSnippet,
        ...(span?.id ? { evidenceSpanId: span.id } : {}),
      });
    }

    // Minimum Experience criterion
    const targetMinYears =
      typeof input.minYearsExperience === 'number' &&
      Number.isFinite(input.minYearsExperience) &&
      input.minYearsExperience > 0
        ? input.minYearsExperience
        : extractMinYearsFromJd(input.jobDescriptionText);

    if (targetMinYears !== null && targetMinYears > 0) {
      const textExp = detectYearsExperienceFromText(cvText);
      const candidateYears =
        typeof input.inferredYearsExperience === 'number' &&
        Number.isFinite(input.inferredYearsExperience) &&
        input.inferredYearsExperience >= 0
          ? input.inferredYearsExperience
          : textExp.years;

      const criterionKey = `experience:min-${targetMinYears}-years`;
      const span = findMatchingEvidenceSpan(input.evidenceSpans, criterionKey, [
        'experience',
        'years',
      ]);

      let verdict: CriterionVerdictStatus;
      let confidence: CriterionConfidence;
      let matchSource: CriterionMatchSource;
      let evidenceSnippet: string | null;

      if (candidateYears === null) {
        verdict = 'UNDECIDED';
        confidence = 'LOW';
        matchSource = 'NONE';
        evidenceSnippet = null;
      } else if (candidateYears >= targetMinYears) {
        verdict = 'MEETS';
        confidence = 'HIGH';
        matchSource = 'INFERRED';
        evidenceSnippet =
          span?.snippet ??
          (textExp.snippet
            ? `${candidateYears} yrs inferred (${textExp.snippet})`
            : `${candidateYears} years of relevant experience (meets ${targetMinYears}+ years).`);
      } else if (candidateYears >= targetMinYears * 0.75) {
        verdict = 'UNDECIDED';
        confidence = 'MEDIUM';
        matchSource = 'INFERRED';
        evidenceSnippet =
          span?.snippet ??
          `${candidateYears} years inferred vs ${targetMinYears}+ years target — verify depth.`;
      } else {
        verdict = 'DOES_NOT_MEET';
        confidence = 'HIGH';
        matchSource = 'INFERRED';
        evidenceSnippet =
          span?.snippet ??
          `${candidateYears} years inferred (below ${targetMinYears}+ years requirement).`;
      }

      verdicts.push({
        criterionKey,
        category: 'EXPERIENCE',
        labelEn: `Experience: ${targetMinYears}+ Years`,
        labelKm: `បទពិសោធន៍ការងារ៖ យ៉ាងតិច ${targetMinYears} ឆ្នាំ`,
        importance: 'MUST_HAVE',
        verdict,
        engineVerdict: verdict,
        confidence,
        matchSource,
        evidenceSnippet,
        ...(span?.id ? { evidenceSpanId: span.id } : {}),
      });
    }

    // Bilingual Fluency / Language criterion (if required by job OR bilingual detected in CV)
    const requiredLangs = detectRequiredLanguagesFromJob(
      input.requiredLanguages,
      input.jobDescriptionText,
      [...(input.requiredSkills ?? []), ...(input.knockoutSkills ?? [])],
    );
    const detectedLangs = Array.from(
      new Set([
        ...(input.inferredLanguages ?? []).map((l) => l.trim().toUpperCase()),
        ...detectLanguagesInText(cvText),
      ]),
    ).filter((l) => isSafeOwnKey(LANGUAGE_LABELS, l));

    const evaluateLanguages =
      requiredLangs.length > 0
        ? requiredLangs
        : detectedLangs.includes('KM') && detectedLangs.includes('EN')
          ? ['KM', 'EN']
          : [];

    if (evaluateLanguages.length > 0) {
      const matchedLangs = evaluateLanguages.filter((l) => detectedLangs.includes(l));
      const missingLangs = evaluateLanguages.filter((l) => !detectedLangs.includes(l));
      const isBilingualPair =
        evaluateLanguages.includes('KM') && evaluateLanguages.includes('EN');

      const langNamesEn = evaluateLanguages
        .map((l) => LANGUAGE_LABELS[l]?.en ?? l)
        .join(' + ');
      const langNamesKm = evaluateLanguages
        .map((l) => LANGUAGE_LABELS[l]?.km ?? l)
        .join(' និង ');

      const criterionKey = isBilingualPair
        ? 'language:bilingual-km-en'
        : `language:${evaluateLanguages.join('-').toLowerCase()}`;
      const span = findMatchingEvidenceSpan(input.evidenceSpans, criterionKey, [
        'language',
        'khmer',
        'english',
      ]);

      let verdict: CriterionVerdictStatus;
      let confidence: CriterionConfidence;
      let matchSource: CriterionMatchSource;
      let evidenceSnippet: string | null;

      if (missingLangs.length === 0) {
        verdict = 'MEETS';
        confidence = 'HIGH';
        matchSource = 'INFERRED';
        evidenceSnippet =
          span?.snippet ??
          `Detected proficiency/script evidence for ${matchedLangs
            .map((l) => LANGUAGE_LABELS[l]?.en ?? l)
            .join(' & ')}.`;
      } else if (matchedLangs.length > 0) {
        verdict = 'UNDECIDED';
        confidence = 'MEDIUM';
        matchSource = 'INFERRED';
        evidenceSnippet = `Detected ${matchedLangs
          .map((l) => LANGUAGE_LABELS[l]?.en ?? l)
          .join(', ')}; missing explicit evidence for ${missingLangs
          .map((l) => LANGUAGE_LABELS[l]?.en ?? l)
          .join(', ')}.`;
      } else {
        verdict = isSparseCv ? 'UNDECIDED' : 'DOES_NOT_MEET';
        confidence = isSparseCv ? 'LOW' : 'MEDIUM';
        matchSource = 'NONE';
        evidenceSnippet = null;
      }

      verdicts.push({
        criterionKey,
        category: 'LANGUAGE',
        labelEn: isBilingualPair
          ? 'Bilingual Fluency (Khmer + English)'
          : `Language: ${langNamesEn}`,
        labelKm: isBilingualPair
          ? 'ជំនាញភាសាទាំងពីរ (ភាសាខ្មែរ និងភាសាអង់គ្លេស)'
          : `ជំនាញភាសា៖ ${langNamesKm}`,
        importance: requiredLangs.length > 0 ? 'MUST_HAVE' : 'SHOULD_HAVE',
        verdict,
        engineVerdict: verdict,
        confidence,
        matchSource,
        evidenceSnippet,
        ...(span?.id ? { evidenceSpanId: span.id } : {}),
      });
    }

    // Apply any persisted recruiter overrides cleanly
    let finalVerdicts = verdicts;
    if (input.existingOverrides && typeof input.existingOverrides === 'object') {
      for (const [key, override] of Object.entries(input.existingOverrides)) {
        if (DANGEROUS_KEYS.has(key) || !override) continue;
        if (finalVerdicts.some((v) => v.criterionKey === key)) {
          finalVerdicts = this.applyCriterionOverride(
            finalVerdicts,
            key,
            override,
          ).verdicts;
        }
      }
    }

    const summary = computeCriteriaSummary(finalVerdicts);
    return {
      verdicts: finalVerdicts,
      summary,
      criteriaMetRatio: summary.criteriaMetRatio,
      externalApiCalls: 0,
      marginalCostUsd: 0,
    };
  }

  /**
   * Pure immutable helper to apply a human recruiter override to a criterion verdict
   * and recompute the `CriteriaMatrixSummary` + `criteriaMetRatio`.
   */
  applyCriterionOverride(
    existingVerdicts: CriterionVerdict[],
    criterionKey: string,
    override: Omit<CriterionOverride, 'overriddenAt'> & { overriddenAt?: string },
  ): CriteriaEvaluationMatrixResult {
    const cleanKey = (criterionKey ?? '').trim();
    if (!cleanKey) {
      throw new BadRequestException('criterionKey is required for override.');
    }
    if (!VALID_VERDICTS.has(override.verdict)) {
      throw new BadRequestException(
        `Invalid override verdict "${String(override.verdict)}".`,
      );
    }
    const cleanReason = normalizeBilingualText(override.reason ?? '').trim();
    if (cleanReason.length < 3) {
      throw new BadRequestException(
        'Override reason must be at least 3 characters for auditability.',
      );
    }
    const cleanActor = (override.actorUserId ?? '').trim();
    if (!cleanActor) {
      throw new BadRequestException('actorUserId is required for criterion override.');
    }

    const targetIdx = existingVerdicts.findIndex(
      (v) => v.criterionKey === cleanKey,
    );
    if (targetIdx === -1) {
      throw new BadRequestException(
        `Criterion "${cleanKey}" was not found in candidate criteria matrix.`,
      );
    }

    const normalizedOverride: CriterionOverride = {
      verdict: override.verdict,
      reason: cleanReason,
      actorUserId: cleanActor,
      overriddenAt: override.overriddenAt ?? new Date().toISOString(),
    };

    const nextVerdicts = existingVerdicts.map((item, idx) =>
      idx === targetIdx
        ? {
            ...item,
            verdict: normalizedOverride.verdict,
            override: normalizedOverride,
          }
        : { ...item },
    );

    const summary = computeCriteriaSummary(nextVerdicts);
    return {
      verdicts: nextVerdicts,
      summary,
      criteriaMetRatio: summary.criteriaMetRatio,
      externalApiCalls: 0,
      marginalCostUsd: 0,
    };
  }

  /**
   * 2. 100% Local Gap-Driven Bilingual (EN + KM) Interview Question Generator.
   * Always returns 6–10 prioritized, grounded interview cards with natural Khmer Unicode.
   */
  generateTailoredInterviewGuide(
    input: GenerateInterviewGuideInput,
  ): TailoredInterviewGuideResult {
    const detectedDomain = this.detectRoleDomain(
      input.jobTitle,
      input.jobDescriptionText,
      input.requiredSkills,
    );

    const maxQuestions = Math.max(
      6,
      Math.min(10, Math.floor(input.maxQuestions ?? 8)),
    );
    const cards: InterviewQuestionCard[] = [];
    const usedTargets = new Set<string>();

    const pushCard = (card: InterviewQuestionCard) => {
      if (cards.length >= maxQuestions) return;
      if (usedTargets.has(card.id)) return;
      usedTargets.add(card.id);
      cards.push(card);
    };

    // Phase A: Authenticity & Timeline Verification Probes (respectful, non-accusatory)
    const flags = (input.authenticityFlags ?? []).slice(0, 2);
    for (let i = 0; i < flags.length; i += 1) {
      pushCard(this.buildAuthenticityProbeCard(flags[i], i + 1));
    }

    // Phase B: Gap Probes from DOES_NOT_MEET / UNDECIDED criteria (KNOCKOUT -> MUST_HAVE -> SHOULD_HAVE)
    const importanceOrder: Record<CriterionImportance, number> = {
      KNOCKOUT: 0,
      MUST_HAVE: 1,
      SHOULD_HAVE: 2,
    };
    const gapVerdicts = [...(input.verdicts ?? [])]
      .filter((v) => {
        const eff = v.override?.verdict ?? v.verdict;
        return (
          (eff === 'DOES_NOT_MEET' || eff === 'UNDECIDED') &&
          v.matchSource !== 'ADJACENT'
        );
      })
      .sort(
        (a, b) =>
          importanceOrder[a.importance] - importanceOrder[b.importance],
      );

    for (const gap of gapVerdicts.slice(0, 3)) {
      pushCard(this.buildGapProbeCard(gap));
    }

    // Phase C: Adjacency Transferability Probes
    const adjVerdicts = (input.verdicts ?? []).filter(
      (v) => v.matchSource === 'ADJACENT',
    );
    const adjInputs = input.adjacentInferences ?? [];
    let adjCount = 0;

    for (const adjVerdict of adjVerdicts) {
      if (adjCount >= 2) break;
      const matchingInf = adjInputs.find(
        (inf) =>
          slugifyCriterionKey(inf.requiredSkill) ===
          adjVerdict.criterionKey.replace(/^(?:knockout|skill):/, ''),
      );
      pushCard(this.buildAdjacencyTransferCard(adjVerdict, matchingInf));
      adjCount += 1;
    }

    if (adjCount === 0 && adjInputs.length > 0) {
      for (const inf of adjInputs.slice(0, 2)) {
        const displayTarget = toDisplaySkillTitle(inf.requiredSkill);
        const syntheticVerdict: CriterionVerdict = {
          criterionKey: `skill:${slugifyCriterionKey(inf.requiredSkill)}`,
          category: 'SKILL',
          labelEn: displayTarget,
          labelKm: getSkillLabelKm(
            inf.requiredSkill.trim().toLowerCase(),
            displayTarget,
          ),
          importance: 'MUST_HAVE',
          verdict: 'UNDECIDED',
          engineVerdict: 'UNDECIDED',
          confidence: 'MEDIUM',
          matchSource: 'ADJACENT',
          evidenceSnippet: inf.evidenceSnippet ?? null,
        };
        pushCard(this.buildAdjacencyTransferCard(syntheticVerdict, inf));
        adjCount += 1;
      }
    }

    // Phase D: Role-Domain Scenarios (2–3 tailored cards for detected domain)
    const domainScenarios = this.getDomainScenarioCards(detectedDomain);
    for (const scenario of domainScenarios) {
      if (cards.length >= maxQuestions) break;
      pushCard(scenario);
    }

    // Phase E: Structured Behavioral Cards to guarantee 6–10 rich cards
    const behavioralCards = this.getBehavioralCards(detectedDomain);
    for (const behavioral of behavioralCards) {
      if (cards.length >= Math.max(6, maxQuestions)) break;
      pushCard(behavioral);
    }

    const totalEstimatedMinutes = cards.reduce(
      (sum, c) => sum + c.estimatedMinutes,
      0,
    );

    return {
      detectedDomain,
      totalEstimatedMinutes,
      questions: cards,
      externalApiCalls: 0,
      marginalCostUsd: 0,
    };
  }

  /**
   * 3. Deterministic Executive Candidate Digest (4-part bilingual EN + KM brief).
   * Strictly grounded in actual scores, matches, criteria, and authenticity telemetry.
   */
  buildExecutiveDigest(
    input: BuildExecutiveDigestInput,
  ): ExecutiveCandidateDigest {
    const compositeScore = roundTo(
      Number.isFinite(input.compositeScore) ? input.compositeScore : 0,
      1,
    );
    const detScore = roundTo(
      Number.isFinite(input.detScore) ? input.detScore : 0,
      1,
    );
    const bm25Score = roundTo(
      Number.isFinite(input.bm25Score) ? input.bm25Score : 0,
      1,
    );
    const semanticScore = roundTo(
      Number.isFinite(input.semanticScore) ? input.semanticScore : 0,
      1,
    );

    const verdicts = input.verdicts ?? [];
    const criteriaSummary =
      verdicts.length > 0 ? computeCriteriaSummary(verdicts) : null;
    const criteriaMetPct = criteriaSummary ? criteriaSummary.criteriaMetPct : null;

    const trustScore =
      typeof input.authenticityTrustScore === 'number' &&
      Number.isFinite(input.authenticityTrustScore)
        ? roundTo(input.authenticityTrustScore, 0)
        : null;
    const isFlagged =
      input.authenticityRiskLevel === 'FLAGGED' ||
      (trustScore !== null && trustScore < 55);

    const matchedSkills = Array.from(
      new Set((input.matchedSkills ?? []).map((s) => s.trim()).filter(Boolean)),
    );
    const adjacentNames = Array.from(
      new Set(
        (input.adjacentSkills ?? [])
          .map((a) =>
            typeof a === 'string'
              ? a.trim()
              : `${a.requiredSkill} (via ${a.matchedEvidenceSkill})`,
          )
          .filter(Boolean),
      ),
    );
    const missingSkills = Array.from(
      new Set((input.missingSkills ?? []).map((s) => s.trim()).filter(Boolean)),
    );
    const missingKnockouts = Array.from(
      new Set(
        (input.missingKnockoutSkills ?? []).map((s) => s.trim()).filter(Boolean),
      ),
    );

    // Determine Fit Band
    let fitBand: CandidateFitBand;
    if (!input.knockoutPassed) {
      fitBand = 'KNOCKED_OUT';
    } else if (
      compositeScore >= 85 &&
      !isFlagged &&
      (criteriaSummary === null || criteriaSummary.criteriaMetRatio >= 0.75)
    ) {
      fitBand = 'EXCEPTIONAL';
    } else if (compositeScore >= 72) {
      fitBand = isFlagged ? 'PROMISING' : 'STRONG';
    } else if (compositeScore >= 55) {
      fitBand = 'PROMISING';
    } else {
      fitBand = 'BORDERLINE';
    }

    const jobTitleSafe = normalizeBilingualText(input.jobTitle || 'Role').trim();
    const fitBandLabel: Record<CandidateFitBand, { en: string; km: string }> = {
      EXCEPTIONAL: { en: 'Exceptional Fit', km: 'ភាពស័ក្តិសមល្អប្រសើរខ្លាំង' },
      STRONG: { en: 'Strong Fit', km: 'ភាពស័ក្តិសមខ្លាំង' },
      PROMISING: { en: 'Promising Fit', km: 'មានសក្តានុពលស័ក្តិសម' },
      BORDERLINE: { en: 'Borderline Fit', km: 'ភាពស័ក្តិសមកម្រិតមធ្យមទាប' },
      KNOCKED_OUT: {
        en: 'Knockout Requirement Unmet',
        km: 'មិនទាន់ឆ្លើយតបលក្ខខណ្ឌចាំបាច់ (Knockout)',
      },
    };

    const criteriaClauseEn =
      criteriaMetPct !== null
        ? `, meeting ${criteriaMetPct}% of structured job criteria`
        : '';
    const criteriaClauseKm =
      criteriaMetPct !== null
        ? ` និងបំពេញបាន ${criteriaMetPct}% នៃលក្ខខណ្ឌវាយតម្លៃការងារ`
        : '';

    const headlineEn = `${fitBandLabel[fitBand].en} for ${jobTitleSafe} — composite score ${compositeScore}/100${criteriaClauseEn}.`;
    const headlineKm = `${fitBandLabel[fitBand].km} សម្រាប់តួនាទី ${jobTitleSafe} — ពិន្ទុសរុប ${compositeScore}/100${criteriaClauseKm}។`;

    // Top Strengths (max 3 grounded bullets)
    const topStrengthsEn: string[] = [];
    const topStrengthsKm: string[] = [];

    if (matchedSkills.length > 0) {
      const topList = matchedSkills
        .slice(0, 4)
        .map((s) => toDisplaySkillTitle(s))
        .join(', ');
      topStrengthsEn.push(
        `Verified ${matchedSkills.length} required skill(s) directly in CV: ${topList} (Deterministic score ${detScore}/100).`,
      );
      topStrengthsKm.push(
        `រកឃើញជំនាញតម្រូវផ្ទាល់ចំនួន ${matchedSkills.length} ក្នុងប្រវត្តិរូប៖ ${topList} (ពិន្ទុជំនាញ ${detScore}/100)។`,
      );
    }

    if (adjacentNames.length > 0 && topStrengthsEn.length < 3) {
      const adjList = adjacentNames.slice(0, 3).join(', ');
      topStrengthsEn.push(
        `Transferable adjacent capability detected for ${adjacentNames.length} skill(s): ${adjList}.`,
      );
      topStrengthsKm.push(
        `មានជំនាញពាក់ព័ន្ធដែលអាចផ្ទេរយកមកអនុវត្តបានចំនួន ${adjacentNames.length}៖ ${adjList}។`,
      );
    }

    if (
      typeof input.inferredYearsExperience === 'number' &&
      Number.isFinite(input.inferredYearsExperience) &&
      input.inferredYearsExperience > 0 &&
      topStrengthsEn.length < 3
    ) {
      const eduPartEn =
        input.inferredEducationTier &&
        input.inferredEducationTier !== 'UNKNOWN' &&
        isSafeOwnKey(EDUCATION_LABELS, input.inferredEducationTier)
          ? ` and ${EDUCATION_LABELS[input.inferredEducationTier].en}`
          : '';
      const eduPartKm =
        input.inferredEducationTier &&
        input.inferredEducationTier !== 'UNKNOWN' &&
        isSafeOwnKey(EDUCATION_LABELS, input.inferredEducationTier)
          ? ` និងកម្រិតវប្បធម៌${EDUCATION_LABELS[input.inferredEducationTier].km}`
          : '';
      topStrengthsEn.push(
        `Inferred ${input.inferredYearsExperience} year(s) of experience${eduPartEn}.`,
      );
      topStrengthsKm.push(
        `មានបទពិសោធន៍ការងារប៉ាន់ស្មាន ${input.inferredYearsExperience} ឆ្នាំ${eduPartKm}។`,
      );
    }

    if (
      (semanticScore >= 70 || bm25Score >= 70) &&
      topStrengthsEn.length < 3
    ) {
      topStrengthsEn.push(
        `Strong contextual role alignment (Semantic ${semanticScore}/100, BM25+ lexical ${bm25Score}/100).`,
      );
      topStrengthsKm.push(
        `ខ្លឹមសារប្រវត្តិរូបមានភាពស៊ីសង្វាក់ខ្ពស់នឹងការពិពណ៌នាការងារ (Semantic ${semanticScore}/100, BM25+ ${bm25Score}/100)។`,
      );
    }

    if (
      input.inferredLanguages &&
      input.inferredLanguages.includes('KM') &&
      input.inferredLanguages.includes('EN') &&
      topStrengthsEn.length < 3
    ) {
      topStrengthsEn.push(
        'Bilingual Khmer and English readiness detected in CV.',
      );
      topStrengthsKm.push(
        'មានសមត្ថភាពប្រើប្រាស់ទាំងភាសាខ្មែរ និងភាសាអង់គ្លេសនៅក្នុងប្រវត្តិរូប។',
      );
    }

    if (
      trustScore !== null &&
      trustScore >= 85 &&
      topStrengthsEn.length < 3
    ) {
      topStrengthsEn.push(
        `Clean CV integrity check with ${trustScore}/100 authenticity trust score.`,
      );
      topStrengthsKm.push(
        `ការត្រួតពិនិត្យភាពត្រឹមត្រូវនៃប្រវត្តិរូបមានកម្រិតជឿជាក់ខ្ពស់ (${trustScore}/100)។`,
      );
    }

    if (topStrengthsEn.length === 0) {
      topStrengthsEn.push(
        `Composite evaluation score of ${compositeScore}/100 across deterministic, lexical, and semantic signals.`,
      );
      topStrengthsKm.push(
        `ទទួលបានពិន្ទុវាយតម្លៃសរុប ${compositeScore}/100 ពីការគណនាជំនាញ និងខ្លឹមសារប្រវត្តិរូប។`,
      );
    }

    // Key Gaps or Risks (max 3 grounded bullets)
    const keyGapsOrRisksEn: string[] = [];
    const keyGapsOrRisksKm: string[] = [];

    if (!input.knockoutPassed && missingKnockouts.length > 0) {
      const koList = missingKnockouts
        .slice(0, 4)
        .map((s) => toDisplaySkillTitle(s))
        .join(', ');
      keyGapsOrRisksEn.push(
        `Missing mandatory knockout skill(s): ${koList}.`,
      );
      keyGapsOrRisksKm.push(
        `ខ្វះជំនាញលក្ខខណ្ឌចាំបាច់ (Knockout)៖ ${koList}។`,
      );
    }

    const authFlags = input.authenticityFlags ?? [];
    if ((isFlagged || authFlags.length > 0) && keyGapsOrRisksEn.length < 3) {
      const flagCodes = authFlags
        .slice(0, 3)
        .map((f) => f.code)
        .join(', ');
      const trustClauseEn =
        trustScore !== null ? ` (Trust Score ${trustScore}/100)` : '';
      const trustClauseKm =
        trustScore !== null ? ` (ពិន្ទុជឿជាក់ ${trustScore}/100)` : '';
      keyGapsOrRisksEn.push(
        `Authenticity review recommended${trustClauseEn}: ${
          flagCodes || input.authenticityRiskLevel || 'Anomaly flagged'
        }.`,
      );
      keyGapsOrRisksKm.push(
        `គួរផ្ទៀងផ្ទាត់ភាពត្រឹមត្រូវនៃប្រវត្តិរូបបន្ថែម${trustClauseKm}៖ ${
          flagCodes || input.authenticityRiskLevel || 'មានចំណុចគួរពិនិត្យ'
        }។`,
      );
    }

    const nonKnockoutMissing = missingSkills.filter(
      (s) =>
        !missingKnockouts.some(
          (ko) => ko.toLowerCase() === s.toLowerCase(),
        ),
    );
    if (nonKnockoutMissing.length > 0 && keyGapsOrRisksEn.length < 3) {
      const missList = nonKnockoutMissing
        .slice(0, 4)
        .map((s) => toDisplaySkillTitle(s))
        .join(', ');
      keyGapsOrRisksEn.push(
        `Unverified or missing required skill(s) in CV: ${missList}.`,
      );
      keyGapsOrRisksKm.push(
        `មិនទាន់រកឃើញជំនាញតម្រូវនៅក្នុងប្រវត្តិរូប៖ ${missList}។`,
      );
    }

    const undecidedCount = criteriaSummary?.undecidedCount ?? 0;
    if (undecidedCount > 0 && keyGapsOrRisksEn.length < 3) {
      keyGapsOrRisksEn.push(
        `${undecidedCount} structured criterion/criteria marked Undecided — probe during structured interview.`,
      );
      keyGapsOrRisksKm.push(
        `មានលក្ខខណ្ឌវាយតម្លៃចំនួន ${undecidedCount} នៅមិនទាន់ច្បាស់លាស់ — គួរសួរបញ្ជាក់ពេលសម្ភាសន៍។`,
      );
    }

    if (keyGapsOrRisksEn.length === 0) {
      keyGapsOrRisksEn.push(
        'No critical CV gaps or authenticity anomalies detected; verify practical execution depth in interview.',
      );
      keyGapsOrRisksKm.push(
        'មិនមានកង្វះខាតសំខាន់ ឬភាពមិនប្រក្រតីក្នុងប្រវត្តិរូបទេ — សូមផ្ទៀងផ្ទាត់ជម្រៅការងារជាក់ស្តែងក្នុងការសម្ភាសន៍។',
      );
    }

    // Human-in-the-loop Recommended Action (never auto-rejects)
    const actionMap: Record<CandidateFitBand, { en: string; km: string }> = {
      EXCEPTIONAL: {
        en: 'Fast-track to structured panel interview with blind scorecard calibration.',
        km: 'ណែនាំឱ្យអញ្ជើញចូលសម្ភាសន៍ផ្ទាល់ជាអាទិភាព ដោយប្រើតារាងវាយតម្លៃសម្ភាសន៍តាមស្តង់ដារ។',
      },
      STRONG: {
        en: 'Advance to shortlist and run gap-targeted structured interview questions.',
        km: 'ណែនាំឱ្យដាក់ចូលបញ្ជីសម្រាំង និងសួរសំណួរផ្ទៀងផ្ទាត់ផ្តោតលើចំណុចខ្វះខាតក្នុងការសម្ភាសន៍។',
      },
      PROMISING: {
        en: isFlagged
          ? 'Conduct a 15-minute recruiter verification screen to clarify flagged CV anomalies before advancing.'
          : 'Schedule a focused recruiter screen to validate transferable skills and undecided criteria.',
        km: isFlagged
          ? 'ណែនាំឱ្យធ្វើការសម្ភាសន៍បឋមរយៈពេល ១៥ នាទី ដើម្បីផ្ទៀងផ្ទាត់ចំណុចគួរពិនិត្យក្នុងប្រវត្តិរូប មុនពេលបន្តដំណាក់កាល។'
          : 'ណែនាំឱ្យធ្វើការសម្ភាសន៍បឋម ដើម្បីផ្ទៀងផ្ទាត់ជំនាញដែលអាចផ្ទេរបាន និងលក្ខខណ្ឌមិនទាន់ច្បាស់លាស់។',
      },
      BORDERLINE: {
        en: 'Hold in talent pool for recruiter review or rediscovery against adjacent junior/related openings.',
        km: 'ណែនាំឱ្យរក្សាទុកក្នុងឃ្លាំងបេក្ខជនសម្រាប់អ្នកជ្រើសរើសពិនិត្យ ឬផ្គូផ្គងនឹងតួនាទីពាក់ព័ន្ធផ្សេងទៀត។',
      },
      KNOCKED_OUT: {
        en: 'Hold for recruiter confirmation — verify whether missing knockout skill(s) exist off-CV before disposition or waiver.',
        km: 'សូមអ្នកជ្រើសរើសផ្ទៀងផ្ទាត់បញ្ជាក់មុនសម្រេចចិត្ត ថាបេក្ខជនមានជំនាញលក្ខខណ្ឌចាំបាច់ដែលមិនបានសរសេរក្នុងប្រវត្តិរូបឬអត់។',
      },
    };

    return {
      fitBand,
      headlineEn,
      headlineKm,
      topStrengthsEn: topStrengthsEn.slice(0, 3),
      topStrengthsKm: topStrengthsKm.slice(0, 3),
      keyGapsOrRisksEn: keyGapsOrRisksEn.slice(0, 3),
      keyGapsOrRisksKm: keyGapsOrRisksKm.slice(0, 3),
      recommendedActionEn: actionMap[fitBand].en,
      recommendedActionKm: actionMap[fitBand].km,
      groundedMetrics: {
        compositeScore,
        detScore,
        bm25Score,
        semanticScore,
        criteriaMetPct,
        trustScore,
        knockoutPassed: input.knockoutPassed,
        matchedSkillCount: matchedSkills.length,
        adjacentSkillCount: adjacentNames.length,
        missingSkillCount: missingSkills.length,
      },
      externalApiCalls: 0,
      marginalCostUsd: 0,
    };
  }

  /**
   * 4. Natural-Language Bilingual (EN + KM) Search Query Parser (Juicebox PeopleGPT style).
   * Converts plain-language recruiter prompts into removable structured filter pills + residual query.
   */
  parseNaturalLanguageQuery(rawQuery: string): ParsedNaturalLanguageQuery {
    const originalQuery = normalizeBilingualText(rawQuery ?? '').trim();
    if (!originalQuery) {
      return {
        originalQuery: '',
        languages: [],
        extractedSkillHints: [],
        residualSemanticQuery: '',
        parsedPills: [],
      };
    }

    let residual = convertKhmerDigitsToAscii(originalQuery);
    const parsedPills: ParsedQueryPill[] = [];

    // 4a. Extract minYears (English & Khmer including converted Khmer numerals ០-៩)
    let minYears: number | undefined;
    const yearsPatterns: RegExp[] = [
      /(?:>=|at\s+least\s+|min(?:imum)?\s+)?(\d{1,2})\s*(?:\+|plus)?\s*(?:years?|yrs?)(?:\s+(?:of\s+)?(?:exp(?:erience)?))?/i,
      /(?:យ៉ាងតិច\s*)?(\d{1,2})\s*\+?\s*ឆ្នាំ(?:\s*ឡើងទៅ)?(?:\s*(?:នៃ)?បទពិសោធន៍)?/i,
    ];
    for (const re of yearsPatterns) {
      const m = re.exec(residual);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 50) {
          minYears = parsed;
          parsedPills.push({
            key: 'minYears',
            label: 'Experience',
            labelKm: 'បទពិសោធន៍',
            value: String(parsed),
            displayValue: `${parsed}+ yrs`,
            rawMatch: m[0].trim(),
          });
          residual = `${residual.slice(0, m.index)} ${residual.slice(
            m.index + m[0].length,
          )}`;
          break;
        }
      }
    }

    // 4b. Extract educationTier (ordered carefully to avoid Khmer substring collisions!)
    let educationTier: EducationTier | undefined;
    const educationChecks: Array<{ tier: EducationTier; re: RegExp }> = [
      {
        tier: 'MASTER',
        re: /(?:\bmaster(?:'s)?(?:\s+degree)?\b|\bmba\b|\bm\.?sc\.?\b|\bm\.?a\.?\b|អនុបណ្ឌិត)/i,
      },
      {
        tier: 'PHD',
        re: /(?:\bph\.?d\.?\b|\bdoctorate\b|\bdoctoral\b|(?<!អនុ)បណ្ឌិត)/i,
      },
      {
        tier: 'ASSOCIATE',
        re: /(?:\bassociate(?:'s)?(?:\s+degree)?\b|\bdiploma\b|បរិញ្ញាបត្ររង)/i,
      },
      {
        tier: 'BACHELOR',
        re: /(?:\bbachelor(?:'s)?(?:\s+degree)?\b|\bb\.?sc\.?\b|\bb\.?a\.?\b|\bundergrad(?:uate)?\b|បរិញ្ញាបត្រ(?!រង))/i,
      },
      {
        tier: 'HIGH_SCHOOL',
        re: /(?:\bhigh\s*school\b|\bbac\s*(?:ii|2)\b|មធ្យមសិក្សាទុតិយភូមិ|បាក់ឌុប)/i,
      },
    ];
    for (const check of educationChecks) {
      const m = check.re.exec(residual);
      if (m) {
        educationTier = check.tier;
        parsedPills.push({
          key: 'educationTier',
          label: 'Education',
          labelKm: 'កម្រិតវប្បធម៌',
          value: check.tier,
          displayValue: EDUCATION_LABELS[check.tier].en,
          rawMatch: m[0].trim(),
        });
        residual = `${residual.slice(0, m.index)} ${residual.slice(
          m.index + m[0].length,
        )}`;
        break;
      }
    }

    // 4c. Extract rankTier (e.g., "tier A", "rank B", "ថ្នាក់ A")
    let rankTier: CandidateRankTier | undefined;
    const tierRe =
      /(?:\b(?:rank\s*)?tier\s*[:=-]?\s*([A-D])\b|\brank\s*[:=-]?\s*([A-D])\b|(?:ថ្នាក់|កម្រិត)\s*[:៖-]?\s*([A-D]))/i;
    const tierMatch = tierRe.exec(residual);
    if (tierMatch) {
      const letter = (
        tierMatch[1] ??
        tierMatch[2] ??
        tierMatch[3] ??
        ''
      ).toUpperCase() as CandidateRankTier;
      if (letter === 'A' || letter === 'B' || letter === 'C' || letter === 'D') {
        rankTier = letter;
        parsedPills.push({
          key: 'rankTier',
          label: 'Rank Tier',
          labelKm: 'ចំណាត់ថ្នាក់',
          value: letter,
          displayValue: `Tier ${letter}`,
          rawMatch: tierMatch[0].trim(),
        });
        residual = `${residual.slice(0, tierMatch.index)} ${residual.slice(
          tierMatch.index + tierMatch[0].length,
        )}`;
      }
    }

    // 4d. Extract pipeline stage
    let stage: string | undefined;
    const stageChecks: Array<{ stage: string; display: string; re: RegExp }> = [
      {
        stage: 'SHORTLISTED',
        display: 'Shortlisted',
        re: /(?:\b(?:stage\s*[:=]?\s*)?shortlist(?:ed)?\b|បញ្ជីសម្រាំង)/i,
      },
      {
        stage: 'INTERVIEW',
        display: 'Interview',
        re: /(?:\b(?:stage\s*[:=]?\s*)?interview(?:ed|ing)?\b|សម្ភាសន៍)/i,
      },
      {
        stage: 'SCREENING',
        display: 'Screening',
        re: /(?:\b(?:stage\s*[:=]?\s*)?screening\b|កំពុងត្រួតពិនិត្យ)/i,
      },
      {
        stage: 'SCREENED',
        display: 'Screened',
        re: /(?:\b(?:stage\s*[:=]?\s*)?screened\b|បានត្រួតពិនិត្យ)/i,
      },
      {
        stage: 'OFFER',
        display: 'Offer',
        re: /(?:\b(?:stage\s*[:=]?\s*)?offer(?:ed)?\b|លិខិតផ្តល់ការងារ)/i,
      },
      {
        stage: 'HIRED',
        display: 'Hired',
        re: /(?:\b(?:stage\s*[:=]?\s*)?hired\b|បានជ្រើសរើស)/i,
      },
      {
        stage: 'APPLIED',
        display: 'Applied',
        re: /(?:\b(?:stage\s*[:=]?\s*)?applied\b|បានដាក់ពាក្យ)/i,
      },
      {
        stage: 'REJECTED',
        display: 'Rejected',
        re: /(?:\b(?:stage\s*[:=]?\s*)?rejected\b|បដិសេធ)/i,
      },
      {
        stage: 'WITHDRAWN',
        display: 'Withdrawn',
        re: /(?:\b(?:stage\s*[:=]?\s*)?withdrawn\b|ដកពាក្យ)/i,
      },
    ];
    for (const check of stageChecks) {
      const m = check.re.exec(residual);
      if (m) {
        stage = check.stage;
        parsedPills.push({
          key: 'stage',
          label: 'Stage',
          labelKm: 'ដំណាក់កាល',
          value: check.stage,
          displayValue: check.display,
          rawMatch: m[0].trim(),
        });
        residual = `${residual.slice(0, m.index)} ${residual.slice(
          m.index + m[0].length,
        )}`;
        break;
      }
    }

    // 4e. Extract languages (avoid stripping "Khmer Unicode" as language-only)
    const languages: string[] = [];
    const addLanguage = (code: string, rawMatch: string) => {
      if (languages.includes(code)) return;
      languages.push(code);
      const meta = LANGUAGE_LABELS[code] ?? { en: code, km: code };
      parsedPills.push({
        key: 'language',
        label: 'Language',
        labelKm: 'ភាសា',
        value: code,
        displayValue: `${meta.en} (${code})`,
        rawMatch,
      });
    };

    const bilingualRe = /(?:\bbilingual\b|ពីរភាសា)/i;
    const bilingualMatch = bilingualRe.exec(residual);
    if (bilingualMatch) {
      addLanguage('KM', bilingualMatch[0].trim());
      addLanguage('EN', bilingualMatch[0].trim());
      residual = `${residual.slice(0, bilingualMatch.index)} ${residual.slice(
        bilingualMatch.index + bilingualMatch[0].length,
      )}`;
    }

    const langPatterns: Array<{ code: string; re: RegExp }> = [
      {
        code: 'KM',
        re: /(?:ភាសាខ្មែរ|\bkhmer\b(?!\s+unicode)|\bcambodian\b(?!\s+labou?r))/i,
      },
      { code: 'EN', re: /(?:ភាសាអង់គ្លេស|អង់គ្លេស|\benglish\b)/i },
      { code: 'ZH', re: /(?:ភាសាចិន|\bchinese\b|\bmandarin\b)/i },
      { code: 'FR', re: /(?:ភាសាបារាំង|\bfrench\b)/i },
    ];
    for (const lp of langPatterns) {
      const m = lp.re.exec(residual);
      if (m) {
        addLanguage(lp.code, m[0].trim());
        residual = `${residual.slice(0, m.index)} ${residual.slice(
          m.index + m[0].length,
        )}`;
      }
    }

    // 4f. Extract canonical skill hints from full query (keep skills in residualSemanticQuery for dense/BM25 retrieval)
    const fullLower = originalQuery.toLowerCase();
    const extractedSkillHints: string[] = [];
    const seenHints = new Set<string>();

    for (const [canonical, aliases] of Object.entries(EXTENDED_QUERY_SKILL_LEXICON)) {
      if (canonical === 'khmer') continue; // handled as language pill
      const patterns = [canonical, ...aliases];
      for (const pat of patterns) {
        const normPat = normalizeBilingualText(pat).trim().toLowerCase();
        if (!normPat) continue;
        if (findPatternMatchIndex(fullLower, normPat) !== -1) {
          if (!seenHints.has(canonical)) {
            seenHints.add(canonical);
            extractedSkillHints.push(canonical);
            parsedPills.push({
              key: 'skill',
              label: 'Skill',
              labelKm: 'ជំនាញ',
              value: canonical,
              displayValue: toDisplaySkillTitle(canonical),
              rawMatch: pat,
            });
          }
          break;
        }
      }
    }

    const residualSemanticQuery = residual
      .replace(/[|,;/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    return {
      originalQuery,
      ...(minYears !== undefined ? { minYears } : {}),
      ...(educationTier !== undefined ? { educationTier } : {}),
      languages,
      ...(rankTier !== undefined ? { rankTier } : {}),
      ...(stage !== undefined ? { stage } : {}),
      extractedSkillHints,
      residualSemanticQuery,
      parsedPills,
    };
  }

  /**
   * 5. Blind-Calibrated Scorecard Aggregator (Ashby / SeekOut Peer Calibration Blindness).
   * Masks peer ratings, notes, recommendations, and consensus metrics until the current viewer
   * submits their own scorecard (or holds explicit `canOverrideBlindCalibration === true`).
   */
  aggregateInterviewScorecards(
    scorecards: InterviewScorecardInput[],
    viewerUserId: string,
    canOverrideBlindCalibration = false,
  ): AggregatedScorecardsResult {
    const cleanViewer = (viewerUserId ?? '').trim();
    const safeRows = Array.isArray(scorecards) ? scorecards : [];

    const isRowSubmitted = (row: InterviewScorecardInput): boolean =>
      row.submittedAt !== null &&
      row.submittedAt !== undefined &&
      String(row.submittedAt).trim().length > 0;

    const viewerRow = safeRows.find(
      (r) => r.interviewerUserId === cleanViewer,
    );
    const viewerHasSubmitted = Boolean(viewerRow && isRowSubmitted(viewerRow));
    const overrideUsed = !viewerHasSubmitted && canOverrideBlindCalibration === true;
    const peerFeedbackMasked = !viewerHasSubmitted && !overrideUsed;

    const submittedRows = safeRows.filter(isRowSubmitted);

    const projectedScorecards: CalibratedScorecardView[] = safeRows.map((row) => {
      const isViewerOwn = row.interviewerUserId === cleanViewer;
      const isSubmitted = isRowSubmitted(row);
      const masked = peerFeedbackMasked && !isViewerOwn;
      const submittedAtIso =
        row.submittedAt instanceof Date
          ? row.submittedAt.toISOString()
          : typeof row.submittedAt === 'string' && row.submittedAt.trim()
            ? row.submittedAt
            : null;

      const rawRec =
        typeof row.recommendation === 'string'
          ? (row.recommendation.trim().toUpperCase() as ScorecardRecommendation)
          : null;
      const normalizedRec: ScorecardRecommendation | null =
        rawRec && VALID_RECOMMENDATIONS.has(rawRec) ? rawRec : null;

      if (masked) {
        return {
          scorecardId: row.scorecardId,
          applicationId: row.applicationId,
          interviewerUserId: row.interviewerUserId,
          interviewerName: row.interviewerName ?? null,
          isViewerOwn: false,
          isSubmitted,
          masked: true,
          blindModeUsed: row.blindModeUsed ?? true,
          submittedAt: submittedAtIso,
          overallRating: null,
          recommendation: null,
          criteriaRatings: null,
          strengthsNote: null,
          concernsNote: null,
        };
      }

      const overallRating = parseNumericLike(row.overallRating);
      return {
        scorecardId: row.scorecardId,
        applicationId: row.applicationId,
        interviewerUserId: row.interviewerUserId,
        interviewerName: row.interviewerName ?? null,
        isViewerOwn,
        isSubmitted,
        masked: false,
        blindModeUsed: row.blindModeUsed ?? true,
        submittedAt: submittedAtIso,
        overallRating: overallRating !== null ? roundTo(overallRating, 2) : null,
        recommendation: normalizedRec,
        criteriaRatings: normalizeCriteriaRatingsMap(row.criteriaRatingsJson),
        strengthsNote: row.strengthsNote ?? null,
        concernsNote: row.concernsNote ?? null,
      };
    });

    // Strict anti-anchoring: hide aggregate consensus numbers while peer feedback is masked
    if (peerFeedbackMasked) {
      return {
        viewerUserId: cleanViewer,
        viewerHasSubmitted: false,
        peerFeedbackMasked: true,
        overrideUsed: false,
        totalScorecards: safeRows.length,
        submittedCount: submittedRows.length,
        pendingCount: safeRows.length - submittedRows.length,
        avgOverallRating: null,
        minOverallRating: null,
        maxOverallRating: null,
        ratingSpread: null,
        calibrationAlert: false,
        calibrationAlertReasonEn: null,
        calibrationAlertReasonKm: null,
        recommendationBreakdown: null,
        perCriterionAverages: null,
        scorecards: projectedScorecards,
      };
    }

    const ratings: number[] = [];
    const recommendationBreakdown: RecommendationBreakdown = {
      STRONG_HIRE: 0,
      HIRE: 0,
      NEUTRAL: 0,
      NO_HIRE: 0,
      STRONG_NO_HIRE: 0,
    };
    const criterionBuckets = new Map<string, number[]>();

    for (const row of submittedRows) {
      const rating = parseNumericLike(row.overallRating);
      if (rating !== null) {
        ratings.push(rating);
      }
      const rawRec =
        typeof row.recommendation === 'string'
          ? (row.recommendation.trim().toUpperCase() as ScorecardRecommendation)
          : null;
      if (rawRec && VALID_RECOMMENDATIONS.has(rawRec)) {
        recommendationBreakdown[rawRec] += 1;
      }
      const criteriaMap = normalizeCriteriaRatingsMap(row.criteriaRatingsJson);
      for (const [k, val] of Object.entries(criteriaMap)) {
        const list = criterionBuckets.get(k) ?? [];
        list.push(val);
        criterionBuckets.set(k, list);
      }
    }

    const avgOverallRating =
      ratings.length > 0
        ? roundTo(ratings.reduce((a, b) => a + b, 0) / ratings.length, 2)
        : null;
    const minOverallRating =
      ratings.length > 0 ? roundTo(Math.min(...ratings), 2) : null;
    const maxOverallRating =
      ratings.length > 0 ? roundTo(Math.max(...ratings), 2) : null;
    const ratingSpread =
      ratings.length >= 2 &&
      minOverallRating !== null &&
      maxOverallRating !== null
        ? roundTo(maxOverallRating - minOverallRating, 2)
        : ratings.length === 1
          ? 0
          : null;

    const calibrationAlert =
      ratings.length >= 2 &&
      ratingSpread !== null &&
      ratingSpread >= CALIBRATION_SPREAD_THRESHOLD;

    const perCriterionAverages: Record<string, CriterionRatingConsensus> = {};
    for (const [k, vals] of criterionBuckets.entries()) {
      const minV = roundTo(Math.min(...vals), 2);
      const maxV = roundTo(Math.max(...vals), 2);
      perCriterionAverages[k] = {
        avgRating: roundTo(vals.reduce((a, b) => a + b, 0) / vals.length, 2),
        minRating: minV,
        maxRating: maxV,
        spread: roundTo(maxV - minV, 2),
        count: vals.length,
      };
    }

    return {
      viewerUserId: cleanViewer,
      viewerHasSubmitted,
      peerFeedbackMasked: false,
      overrideUsed,
      totalScorecards: safeRows.length,
      submittedCount: submittedRows.length,
      pendingCount: safeRows.length - submittedRows.length,
      avgOverallRating,
      minOverallRating,
      maxOverallRating,
      ratingSpread,
      calibrationAlert,
      calibrationAlertReasonEn: calibrationAlert
        ? `Interviewer rating spread of ${ratingSpread} (>= ${CALIBRATION_SPREAD_THRESHOLD.toFixed(
            1,
          )}) detected — schedule a calibration debrief before offer decision.`
        : null,
      calibrationAlertReasonKm: calibrationAlert
        ? `រកឃើញគម្លាតពិន្ទុរវាងអ្នកសម្ភាសន៍ចំនួន ${ratingSpread} (>= ${CALIBRATION_SPREAD_THRESHOLD.toFixed(
            1,
          )}) — សូមរៀបចំកិច្ចប្រជុំផ្ទៀងផ្ទាត់មតិរួមមុនសម្រេចចិត្តផ្តល់ការងារ។`
        : null,
      recommendationBreakdown,
      perCriterionAverages,
      scorecards: projectedScorecards,
    };
  }

  private detectRoleDomain(
    jobTitle: string,
    jobDescriptionText?: string,
    requiredSkills?: string[],
  ): RoleDomain {
    const combined = normalizeBilingualText(
      `${jobTitle} ${jobDescriptionText ?? ''} ${(requiredSkills ?? []).join(' ')}`,
    ).toLowerCase();

    const domainScores: Array<{ domain: RoleDomain; patterns: RegExp[] }> = [
      {
        domain: 'WORKSHOP_MANUFACTURING',
        patterns: [
          /\b(?:workshop|manufacturing|factory|cnc|machin|welding|ppe|ohs|safety|preventive\s+maintenance|quality\s+control|production|technician|garment|artisan|craft)\b/i,
          /(?:រោងជាង|សិប្បកម្ម|គ្រឿងម៉ាស៊ីន|សុវត្ថិភាពការងារ|ត្រួតពិនិត្យគុណភាព|ថែទាំបង្ការ|ផ្សារដែក)/i,
        ],
      },
      {
        domain: 'HR_PAYROLL_COMPLIANCE',
        patterns: [
          /\b(?:hr|human\s+resources|payroll|nssf|labor\s+law|labour\s+law|prakas|recruitment|hris|talent\s+acquisition|compensation|benefits|people\s+ops)\b/i,
          /(?:ធនធានមនុស្ស|ប្រាក់បៀវត្ស|បេឡាជាតិសន្តិសុខសង្គម|ប\.ស\.ស|ច្បាប់ការងារ|ប្រកាស\s*៤៤៣|ជ្រើសរើសបុគ្គលិក)/i,
        ],
      },
      {
        domain: 'SOFTWARE_ENGINEERING',
        patterns: [
          /\b(?:software|full[- ]?stack|backend|frontend|engineer|developer|typescript|nestjs|next\.?js|react|postgres|prisma|docker|devops|api|qa\s+automation|playwright)\b/i,
          /(?:វិស្វករសូហ្វវែរ|អភិវឌ្ឍន៍កម្មវិធី|ប្រព័ន្ធព័ត៌មានវិទ្យា)/i,
        ],
      },
      {
        domain: 'FINANCE_ACCOUNTING',
        patterns: [
          /\b(?:finance|accounting|accountant|audit|tax|gdt|quickbooks|reconciliation|bookkeeping|treasury|controller|cpa|acca|financial)\b/i,
          /(?:គណនេយ្យ|ហិរញ្ញវត្ថុ|ពន្ធដារ|សវនកម្ម)/i,
        ],
      },
      {
        domain: 'OPERATIONS_ADMIN',
        patterns: [
          /\b(?:operations|admin|administrator|procurement|logistics|inventory|warehouse|supply\s+chain|coordinator|office\s+manager|facilities)\b/i,
          /(?:ប្រតិបត្តិការ|រដ្ឋបាល|លទ្ធកម្ម|គ្រប់គ្រងស្តុក|ឃ្លាំង|ដឹកជញ្ជូន)/i,
        ],
      },
    ];

    let bestDomain: RoleDomain = 'OPERATIONS_ADMIN';
    let bestScore = 0;

    for (const candidate of domainScores) {
      let score = 0;
      for (const re of candidate.patterns) {
        const matches = combined.match(new RegExp(re.source, 'gi'));
        if (matches) {
          score += matches.length;
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestDomain = candidate.domain;
      }
    }

    return bestDomain;
  }

  private buildGapProbeCard(gap: CriterionVerdict): InterviewQuestionCard {
    const cleanTarget = gap.labelEn.replace(/\s*\(Mandatory Knockout\)$/i, '');
    const cleanTargetKm = gap.labelKm.replace(/\s*\(លក្ខខណ្ឌចាំបាច់\)$/i, '');
    const isKnockout = gap.importance === 'KNOCKOUT';

    if (gap.category === 'EXPERIENCE') {
      return {
        id: `gap-${gap.criterionKey}`,
        category: 'GAP_PROBE',
        priority: 'HIGH',
        targetCriterion: gap.criterionKey,
        rationaleEn: `CV experience depth did not clearly satisfy "${cleanTarget}". Verify hands-on ownership scope.`,
        rationaleKm: `ប្រវត្តិរូបមិនទាន់បង្ហាញច្បាស់អំពីលក្ខខណ្ឌ "${cleanTargetKm}" ទេ។ គួរផ្ទៀងផ្ទាត់ទំហំការទទួលខុសត្រូវជាក់ស្តែង។`,
        questionEn: `To help us calibrate seniority for ${cleanTarget}, walk me through the most complex end-to-end responsibility you personally owned without direct supervision, including metrics you were accountable for.`,
        questionKm: `ដើម្បីវាយតម្លៃកម្រិតបទពិសោធន៍សម្រាប់លក្ខខណ្ឌ "${cleanTargetKm}" សូមជួយរៀបរាប់អំពីការងារ ឬគម្រោងស្មុគស្មាញបំផុតដែលអ្នកបានទទួលខុសត្រូវដោយផ្ទាល់តាំងពីដើមដល់ចប់ រួមទាំងសូចនាករលទ្ធផលដែលអ្នកត្រូវសម្រេចឱ្យបាន។`,
        strongSignalEn:
          'Describes concrete ownership scope, measurable outcomes, trade-offs made independently, and realistic ramp-up plan.',
        strongSignalKm:
          'បង្ហាញច្បាស់អំពីទំហំការងារ លទ្ធផលដែលអាចវាស់វែងបាន ការសម្រេចចិត្តដោយឯករាជ្យ និងផែនការសម្របខ្លួនជាក់ស្តែង។',
        redFlagEn:
          'Speaks only in vague team generalities ("we did") without being able to isolate personal deliverables or metrics.',
        redFlagKm:
          'និយាយតែជារួមអំពីក្រុមការងារ ដោយមិនអាចបញ្ជាក់ច្បាស់អំពីតួនាទី និងលទ្ធផលផ្ទាល់ខ្លួន។',
        estimatedMinutes: 6,
      };
    }

    if (gap.category === 'LANGUAGE') {
      return {
        id: `gap-${gap.criterionKey}`,
        category: 'GAP_PROBE',
        priority: gap.importance === 'MUST_HAVE' ? 'HIGH' : 'MEDIUM',
        targetCriterion: gap.criterionKey,
        rationaleEn: `Bilingual requirement (${cleanTarget}) was only partially confirmed in CV text.`,
        rationaleKm: `លក្ខខណ្ឌភាសា (${cleanTargetKm}) មិនទាន់ត្រូវបានបញ្ជាក់ពេញលេញនៅក្នុងប្រវត្តិរូបនៅឡើយទេ។`,
        questionEn: `This role requires clear communication across Khmer and English stakeholders. Could you summarize a recent operational challenge in English, and then explain the corrective action plan in Khmer as if briefing a local supervisor?`,
        questionKm: `តួនាទីនេះតម្រូវឱ្យមានការទំនាក់ទំនងច្បាស់លាស់ទាំងភាសាខ្មែរ និងភាសាអង់គ្លេស។ សូមសង្ខេបបញ្ហាការងារមួយដែលអ្នកធ្លាប់ជួបជាភាសាអង់គ្លេស រួចបកស្រាយផែនការដោះស្រាយជាភាសាខ្មែរដូចជាកំពុងរាយការណ៍ជូនប្រធានផ្នែក។`,
        strongSignalEn:
          'Switches smoothly between professional English and natural Khmer terminology without losing operational accuracy.',
        strongSignalKm:
          'អាចប្តូរការពន្យល់រវាងភាសាអង់គ្លេស និងភាសាខ្មែរបានយ៉ាងរលូន ប្រកបដោយភាពត្រឹមត្រូវតាមបច្ចេកទេសការងារ។',
        redFlagEn:
          'Struggles to convey basic operational terms or instructions accurately in either required working language.',
        redFlagKm:
          'ពិបាកក្នុងការពន្យល់ពាក្យបច្ចេកទេស ឬការណែនាំការងារមូលដ្ឋានជាភាសាណាមួយក្នុងចំណោមភាសាដែលតម្រូវ។',
        estimatedMinutes: 5,
      };
    }

    return {
      id: `gap-${gap.criterionKey}`,
      category: 'GAP_PROBE',
      priority: isKnockout || gap.importance === 'MUST_HAVE' ? 'HIGH' : 'MEDIUM',
      targetCriterion: gap.criterionKey,
      rationaleEn: isKnockout
        ? `Mandatory knockout skill "${cleanTarget}" was not verified in CV — confirm whether candidate has off-CV proficiency.`
        : `Required criterion "${cleanTarget}" was ${gap.verdict.toLowerCase().replace(/_/g, ' ')} in CV screening.`,
      rationaleKm: isKnockout
        ? `ជំនាញលក្ខខណ្ឌចាំបាច់ "${cleanTargetKm}" មិនទាន់រកឃើញក្នុងប្រវត្តិរូបទេ — សូមផ្ទៀងផ្ទាត់បទពិសោធន៍ជាក់ស្តែង។`
        : `លក្ខខណ្ឌតម្រូវ "${cleanTargetKm}" មិនទាន់មានភស្តុតាងច្បាស់លាស់ក្នុងប្រវត្តិរូបនៅឡើយទេ។`,
      questionEn: `Your CV does not explicitly highlight hands-on work with ${cleanTarget}. Have you applied it in prior roles or training? If you had to deliver an operational task requiring ${cleanTarget} within your first 30 days, how would you approach it step by step?`,
      questionKm: `នៅក្នុងប្រវត្តិរូបរបស់អ្នក យើងមិនទាន់ឃើញបទពិសោធន៍ជាក់ស្តែងលើ "${cleanTargetKm}" នៅឡើយទេ។ តើអ្នកធ្លាប់អនុវត្ត ឬសិក្សាជំនាញនេះនៅក្នុងការងារ ឬវគ្គបណ្តុះបណ្តាលណាមួយដែរឬទេ? ប្រសិនបើត្រូវអនុវត្តការងារពាក់ព័ន្ធនឹងជំនាញនេះក្នុងរយៈពេល ៣០ ថ្ងៃដំបូង តើអ្នកនឹងរៀបចំផែនការដោះស្រាយយ៉ាងដូចម្តេច?`,
      strongSignalEn:
        'Honestly distinguishes existing exposure from gaps, cites concrete adjacent examples, and outlines a structured 30-day execution & verification plan.',
      strongSignalKm:
        'មានភាពស្មោះត្រង់អំពីកម្រិតបទពិសោធន៍បច្ចុប្បន្ន លើកឧទាហរណ៍ពាក់ព័ន្ធជាក់ស្តែង និងបង្ហាញផែនការរៀនសូត្រ និងអនុវត្ត ៣០ ថ្ងៃដ៏ច្បាស់លាស់។',
      redFlagEn:
        'Bluffs mastery without being able to answer concrete workflow questions or dismisses the importance of the requirement.',
      redFlagKm:
        'អះអាងថាស្ទាត់ជំនាញដោយគ្មានឧទាហរណ៍ជាក់ស្តែង ឬមិនអាចឆ្លើយសំណួរអំពីដំណើរការការងារមូលដ្ឋានបាន។',
      estimatedMinutes: 6,
    };
  }

  private buildAdjacencyTransferCard(
    verdict: CriterionVerdict,
    inference?: AdjacentSkillInferenceInput,
  ): InterviewQuestionCard {
    const targetEn = verdict.labelEn.replace(/\s*\(Mandatory Knockout\)$/i, '');
    const targetKm = verdict.labelKm.replace(/\s*\(លក្ខខណ្ឌចាំបាច់\)$/i, '');
    const sourceSkill = inference?.matchedEvidenceSkill
      ? toDisplaySkillTitle(inference.matchedEvidenceSkill)
      : 'an adjacent tool/methodology';
    const sourceSkillKm = inference?.matchedEvidenceSkill
      ? getSkillLabelKm(
          inference.matchedEvidenceSkill.toLowerCase(),
          sourceSkill,
        )
      : 'ជំនាញពាក់ព័ន្ធដែលមានស្រាប់';

    return {
      id: `adj-${verdict.criterionKey}`,
      category: 'ADJACENCY_TRANSFER',
      priority: verdict.importance === 'MUST_HAVE' ? 'HIGH' : 'MEDIUM',
      targetCriterion: verdict.criterionKey,
      rationaleEn: `Skill graph linked candidate's "${sourceSkill}" to required "${targetEn}" — assess real transferability.`,
      rationaleKm: `ប្រព័ន្ធវិភាគជំនាញបានភ្ជាប់ជំនាញ "${sourceSkillKm}" របស់បេក្ខជនទៅនឹងជំនាញតម្រូវ "${targetKm}" — សូមវាយតម្លៃសមត្ថភាពផ្ទេរជំនាញជាក់ស្តែង។`,
      questionEn: `You bring strong experience in ${sourceSkill}, which is closely related to ${targetEn}. Which principles or workflows transfer directly on day one, and what specific differences or edge cases would you verify carefully first?`,
      questionKm: `អ្នកមានបទពិសោធន៍ផ្នែក "${sourceSkillKm}" ដែលមានទំនាក់ទំនងជិតស្និទ្ធនឹង "${targetKm}"។ តើគោលការណ៍ ឬដំណើរការការងារណាខ្លះដែលអ្នកអាចផ្ទេរយកមកប្រើប្រាស់ភ្លាមៗបាន ហើយតើចំណុចខុសគ្នា ឬហានិភ័យណាខ្លះដែលអ្នកត្រូវផ្ទៀងផ្ទាត់ជាមុន?`,
      strongSignalEn:
        'Articulates exact conceptual overlaps AND accurately identifies subtle differences/gotchas between the two skills.',
      strongSignalKm:
        'ពន្យល់បានច្បាស់លាស់ទាំងចំណុចរួមដែលអាចផ្ទេរបាន និងចំណុចខុសគ្នាឬហានិភ័យបច្ចេកទេសដែលត្រូវប្រុងប្រយ័ត្ន។',
      redFlagEn:
        'Assumes the tools/domains are identical without recognizing compliance, technical, or operational differences.',
      redFlagKm:
        'យល់ច្រឡំថាជំនាញទាំងពីរដូចគ្នាទាំងស្រុង ដោយមិនបានគិតគូរពីភាពខុសគ្នាផ្នែកបច្ចេកទេស ឬបទប្បញ្ញត្តិ។',
      estimatedMinutes: 5,
    };
  }

  private buildAuthenticityProbeCard(
    flag: AuthenticityFlagInput,
    index: number,
  ): InterviewQuestionCard {
    const code = (flag.code ?? 'ANOMALY').toUpperCase();
    const id = `auth-${slugifyCriterionKey(code)}-${index}`;

    if (code.includes('OVERLAP')) {
      return {
        id,
        category: 'AUTHENTICITY_CHECK',
        priority: 'HIGH',
        targetCriterion: `authenticity:${code}`,
        rationaleEn: `Timeline verification needed: ${flag.message ?? 'overlapping employment dates detected in CV'}.`,
        rationaleKm:
          'សូមផ្ទៀងផ្ទាត់កាលប្បវត្តិការងារ៖ រកឃើញកាលបរិច្ឆេទការងារត្រួតគ្នានៅក្នុងប្រវត្តិរូប។',
        questionEn:
          'I noticed two roles on your timeline appear to overlap in dates. Could you briefly clarify the arrangement during that period (e.g., part-time consulting, transition handover, or date typo) and your primary day-to-day deliverables?',
        questionKm:
          'យើងសង្កេតឃើញថា កាលបរិច្ឆេទការងារនៅស្ថាប័នពីរមានការត្រួតគ្នា។ តើអ្នកអាចជួយបញ្ជាក់ដោយសង្ខេបអំពីទម្រង់ការងារក្នុងអំឡុងពេលនោះ (ឧ. ការងារក្រៅម៉ោង ការផ្ទេរការងារ ឬកំហុសវាយកាលបរិច្ឆេទ) និងការទទួលខុសត្រូវសំខាន់ៗប្រចាំថ្ងៃបានទេ?',
        strongSignalEn:
          'Gives a straightforward, consistent explanation with verifiable reporting structure and clear timelines.',
        strongSignalKm:
          'ផ្តល់ការបកស្រាយត្រង់ទៅត្រង់មក ស៊ីសង្វាក់គ្នា និងអាចបញ្ជាក់ច្បាស់អំពីរចនាសម្ព័ន្ធការងារ និងកាលបរិច្ឆេទ។',
        redFlagEn:
          'Contradicts own CV dates, becomes evasive about basic day-to-day tools/stakeholders, or cannot explain concurrent commitments.',
        redFlagKm:
          'ការបកស្រាយផ្ទុយពីកាលបរិច្ឆេទក្នុងប្រវត្តិរូប ឬមិនអាចរៀបរាប់ព័ត៌មានជាក់ស្តែងអំពីអ្នកពាក់ព័ន្ធ និងការងារប្រចាំថ្ងៃបាន។',
        estimatedMinutes: 5,
      };
    }

    if (code.includes('GAP') || code.includes('SHORT_TENURE')) {
      return {
        id,
        category: 'AUTHENTICITY_CHECK',
        priority: 'HIGH',
        targetCriterion: `authenticity:${code}`,
        rationaleEn: `Career continuity check: ${flag.message ?? 'notable timeline gap or brief tenure detected'}.`,
        rationaleKm:
          'សូមផ្ទៀងផ្ទាត់និរន្តរភាពការងារ៖ មានចន្លោះពេល ឬរយៈពេលបម្រើការងារខ្លីគួរកត់សម្គាល់ក្នុងប្រវត្តិរូប។',
        questionEn:
          'Your timeline shows a transition period between recent roles. How did you stay current with your core skills during that chapter, and what kind of long-term team environment are you looking to commit to next?',
        questionKm:
          'តាមកាលប្បវត្តិការងាររបស់អ្នក មានចន្លោះពេលផ្លាស់ប្តូរការងារមួយរយៈ។ តើអ្នកបានរក្សា និងអភិវឌ្ឍជំនាញស្នូលរបស់អ្នកតាមរបៀបណាក្នុងអំឡុងពេលនោះ ហើយតើបរិយាកាសការងាររយៈពេលវែងបែបណាដែលអ្នកកំពុងស្វែងរក?',
        strongSignalEn:
          'Explains the transition calmly and professionally, highlights upskilling or independent work, and states clear long-term goals.',
        strongSignalKm:
          'បកស្រាយប្រកបដោយវិជ្ជាជីវៈ បង្ហាញពីការរៀនសូត្របន្ថែម ឬការងារឯករាជ្យ និងបញ្ជាក់គោលដៅការងាររយៈពេលវែងច្បាស់លាស់។',
        redFlagEn:
          'Shows recurring unresolved conflict patterns across brief tenures or no evidence of maintaining skill currency.',
        redFlagKm:
          'បង្ហាញពីបញ្ហាដដែលៗដោយគ្មានការរៀនសូត្រកែលម្អ ឬបាត់បង់ការយល់ដឹងអំពីការអនុវត្តការងារបច្ចុប្បន្ន។',
        estimatedMinutes: 5,
      };
    }

    if (code.includes('SKILL_EXPERIENCE') || code.includes('UNCONTEXTUALIZED')) {
      const skillRef = flag.skill ? toDisplaySkillTitle(flag.skill) : 'a listed skill';
      return {
        id,
        category: 'AUTHENTICITY_CHECK',
        priority: 'HIGH',
        targetCriterion: `authenticity:${code}`,
        rationaleEn: `Skills-vs-experience verification: ${flag.message ?? 'skills listed without supporting work-history context'}.`,
        rationaleKm:
          'ការផ្ទៀងផ្ទាត់ជំនាញ និងបទពិសោធន៍៖ មានជំនាញរាយក្នុងបញ្ជី ប៉ុន្តែមិនទាន់មានការបញ្ជាក់ក្នុងប្រវត្តិការងារ។',
        questionEn: `Your skills section lists ${skillRef}, though it does not appear under a specific job entry. Walk me through one concrete production task where you used it personally—what broke or went wrong first, and how did you fix it?`,
        questionKm: `អ្នកបានរាយជំនាញ "${skillRef}" នៅក្នុងផ្នែកជំនាញ ប៉ុន្តែមិនទាន់មានការបញ្ជាក់លម្អិតក្នុងបទពិសោធន៍ការងារទេ។ សូមលើកឧទាហរណ៍ការងារជាក់ស្តែងមួយដែលអ្នកបានប្រើប្រាស់ជំនាញនេះផ្ទាល់ ដោយរៀបរាប់អំពីបញ្ហាដែលកើតឡើងដំបូង និងវិធីដែលអ្នកបានដោះស្រាយ។`,
        strongSignalEn:
          'Recalls specific operational details, messy edge cases, first-attempt iterations, and exact stakeholders.',
        strongSignalKm:
          'រៀបរាប់បានលម្អិតអំពីឧបសគ្គជាក់ស្តែង ជំហានសាកល្បងកែតម្រូវ និងអ្នកពាក់ព័ន្ធក្នុងការងារ។',
        redFlagEn:
          'Recites only textbook definitions and cannot recall a concrete project, tool output, or troubleshooting step.',
        redFlagKm:
          'អាចឆ្លើយបានតែនិយមន័យទ្រឹស្តីទូទៅ ដោយមិនអាចរៀបរាប់គម្រោង ឬជំហានដោះស្រាយបញ្ហាជាក់ស្តែងបាន។',
        estimatedMinutes: 6,
      };
    }

    // Hidden text / prompt injection / JD mirroring / general authenticity check
    return {
      id,
      category: 'AUTHENTICITY_CHECK',
      priority: 'HIGH',
      targetCriterion: `authenticity:${code}`,
      rationaleEn: `Granular context verification triggered by CV integrity signal (${code}). Validate authentic hands-on depth.`,
      rationaleKm: `សញ្ញាត្រួតពិនិត្យភាពត្រឹមត្រូវនៃប្រវត្តិរូប (${code}) ណែនាំឱ្យផ្ទៀងផ្ទាត់បទពិសោធន៍ជាក់ស្តែងតាមរយៈសំណួរលម្អិត។`,
      questionEn:
        'Pick one flagship achievement from your most recent role. Walk me through your typical Tuesday on that project—what exact internal tool or record did you check first, who did you escalate blockers to, and what was your initial imperfect fix before the final solution?',
      questionKm:
        'សូមជ្រើសរើសសមិទ្ធផលសំខាន់មួយពីតួនាទីចុងក្រោយរបស់អ្នក ហើយរៀបរាប់អំពីដំណើរការការងារជាក់ស្តែងប្រចាំថ្ងៃ—តើឧបករណ៍ ឬឯកសារណាដែលអ្នកពិនិត្យមុនគេ នរណាជាអ្នកពាក់ព័ន្ធពេលមានបញ្ហា និងដំណោះស្រាយដំបូងមុនពេលសម្រេចលទ្ធផលចុងក្រោយមានលក្ខណៈដូចម្តេច?',
      strongSignalEn:
        'Demonstrates authentic practitioner memory: specific bottlenecks, imperfect first fixes, and verifiable operational workflow.',
      strongSignalKm:
        'បង្ហាញការចងចាំពិតប្រាកដរបស់អ្នកអនុវត្តផ្ទាល់ រួមទាំងឧបសគ្គជាក់ស្តែង ការកែតម្រូវតាមដំណាក់កាល និងលំហូរការងារច្បាស់លាស់។',
      redFlagEn:
        'Gives overly polished, generic textbook answers that collapse under follow-up questions about real operational friction.',
      redFlagKm:
        'ឆ្លើយតែទ្រឹស្តីរលូនពេកដូចសរសេរទុក ប៉ុន្តែមិនអាចឆ្លើយសំណួរបន្តអំពីបញ្ហាជាក់ស្តែងក្នុងការអនុវត្តបាន។',
      estimatedMinutes: 6,
    };
  }

  private getDomainScenarioCards(domain: RoleDomain): InterviewQuestionCard[] {
    switch (domain) {
      case 'WORKSHOP_MANUFACTURING':
        return [
          {
            id: 'scenario-workshop-safety-qc',
            category: 'ROLE_SCENARIO',
            priority: 'HIGH',
            targetCriterion: 'domain:workshop-safety-qc',
            rationaleEn:
              'Tests real-world workshop supervision trade-offs between urgent customer delivery deadlines, PPE safety, and QC standards.',
            rationaleKm:
              'វាយតម្លៃការសម្រេចចិត្តរបស់អ្នកគ្រប់គ្រងរោងជាង រវាងកាលកំណត់ដឹកជញ្ជូនបន្ទាន់ សុវត្ថិភាពការងារ (PPE) និងស្តង់ដារគុណភាព។',
            questionEn:
              'Imagine a rush production order is due tomorrow morning, a key machine begins showing minor alignment vibration, and a senior technician skips PPE to work faster. What exact sequence of actions do you take on the workshop floor?',
            questionKm:
              'ឧបមាថាមានការបញ្ជាទិញបន្ទាន់ត្រូវប្រគល់នៅព្រឹកស្អែក ហើយគ្រឿងម៉ាស៊ីនសំខាន់ចាប់ផ្តើមមានសំឡេងរំញ័រមិនប្រក្រតី ខណៈជាងជំនាញម្នាក់មិនពាក់ឧបករណ៍ការពារសុវត្ថិភាព (PPE) ដើម្បីធ្វើការឱ្យលឿន។ តើអ្នកនឹងចាត់វិធានការតាមលំដាប់លំដោយយ៉ាងដូចម្តេចនៅក្នុងរោងជាង?',
            strongSignalEn:
              'Immediately enforces PPE stop-work, inspects/isolates machine before defect batch spreads, rebalances shift capacity, and communicates revised ETA transparently.',
            strongSignalKm:
              'អនុវត្តវិធានការសុវត្ថិភាព PPE ជាបន្ទាន់ ផ្អាកពិនិត្យគ្រឿងម៉ាស៊ីនមុនពេលខូចគុណភាពផលិតផលច្រើន រៀបចំវេនការងារឡើងវិញ និងជូនដំណឹងពេលវេលាដឹកជញ្ជូនដោយតម្លាភាព។',
            redFlagEn:
              'Ignores PPE violation or ships unchecked units just to hit the rush deadline.',
            redFlagKm:
              'មើលរំលងការមិនពាក់ PPE ឬបណ្តោយឱ្យបន្តផលិតផលិតផលដែលគ្មានការត្រួតពិនិត្យគុណភាព ដើម្បីតែឱ្យទាន់ពេលកំណត់។',
            estimatedMinutes: 7,
          },
          {
            id: 'scenario-workshop-shift-maintenance',
            category: 'ROLE_SCENARIO',
            priority: 'MEDIUM',
            targetCriterion: 'domain:workshop-shift-maintenance',
            rationaleEn:
              'Evaluates shift scheduling discipline, preventive maintenance planning, and raw-material stock control.',
            rationaleKm:
              'វាយតម្លៃសមត្ថភាពរៀបចំវេនការងារ ការថែទាំបង្ការគ្រឿងម៉ាស៊ីន និងការគ្រប់គ្រងស្តុកវត្ថុធាតុដើម។',
            questionEn:
              'How do you structure a weekly preventive maintenance checklist and shift handover log so that unplanned downtime and material waste drop measurably over a quarter?',
            questionKm:
              'តើអ្នករៀបចំតារាងត្រួតពិនិត្យការថែទាំបង្ការប្រចាំសប្តាហ៍ និងកំណត់ត្រាផ្ទេរវេនការងារយ៉ាងដូចម្តេច ដើម្បីកាត់បន្ថយការខូចម៉ាស៊ីនដោយមិនបានព្រាងទុក និងការខ្ជះខ្ជាយវត្ថុធាតុដើមក្នុងមួយត្រីមាស?',
            strongSignalEn:
              'Defines clear pre-shift inspection points, owner sign-off, spare-part reorder thresholds, and weekly scrap/downtime KPI tracking.',
            strongSignalKm:
              'កំណត់ចំណុចត្រួតពិនិត្យមុនចាប់ផ្តើមវេន អ្នកទទួលខុសត្រូវចុះហត្ថលេខា កម្រិតបញ្ជាទិញគ្រឿងបន្លាស់បម្រុង និងតាមដានសូចនាករពេលវេលាខូចម៉ាស៊ីនប្រចាំសប្តាហ៍។',
            redFlagEn:
              'Relies purely on reactive repairs ("fix only when broken") with no written handover discipline.',
            redFlagKm:
              'រង់ចាំដល់ម៉ាស៊ីនខូចទើបជួសជុល ដោយគ្មានផែនការថែទាំបង្ការ ឬកំណត់ត្រាផ្ទេរវេនជាលាយលក្ខណ៍អក្សរ។',
            estimatedMinutes: 6,
          },
        ];

      case 'HR_PAYROLL_COMPLIANCE':
        return [
          {
            id: 'scenario-hr-cambodia-payroll-nssf',
            category: 'ROLE_SCENARIO',
            priority: 'HIGH',
            targetCriterion: 'domain:cambodia-labor-payroll',
            rationaleEn:
              'Verifies practical mastery of Cambodia Labor Law, NSSF declarations, GDT Tax on Salary, and Prakas 443 seniority indemnity.',
            rationaleKm:
              'ផ្ទៀងផ្ទាត់ជំនាញជាក់ស្តែងលើច្បាប់ការងារកម្ពុជា ការប្រកាស ប.ស.ស ពន្ធលើប្រាក់បៀវត្ស (GDT) និងប្រាក់បំណាច់អតីតភាពការងារតាមប្រកាស ៤៤៣។',
            questionEn:
              'Walk me through your month-end Cambodia payroll close: how do you reconcile overtime/attendance exceptions, calculate GDT Tax on Salary with dependents, prepare NSSF pension/healthcare contributions, and verify Prakas 443 seniority indemnity eligibility for UDC vs. FDC staff?',
            questionKm:
              'សូមរៀបរាប់ពីដំណើរការបិទបញ្ជីប្រាក់បៀវត្សប្រចាំខែនៅកម្ពុជា៖ តើអ្នកផ្ទៀងផ្ទាត់ម៉ោងបន្ថែម និងវត្តមាន គណនាពន្ធលើប្រាក់បៀវត្សដោយគិតអ្នកក្នុងបន្ទុក រៀបចំភាគទាន ប.ស.ស និងផ្ទៀងផ្ទាត់សិទ្ធិទទួលប្រាក់បំណាច់អតីតភាពការងារ (ប្រកាស ៤៤៣) រវាងកិច្ចសន្យា UDC និង FDC យ៉ាងដូចម្តេច?',
            strongSignalEn:
              'Accurately distinguishes UDC seniority indemnity vs. FDC 5% severance, cites NBC exchange rate for KHR tax brackets, NSSF ceilings, and dual-approval reconciliation before bank disbursement.',
            strongSignalKm:
              'បែងចែកត្រឹមត្រូវរវាងប្រាក់បំណាច់អតីតភាព UDC និងប្រាក់បំណាច់ ៥% របស់ FDC ប្រើអត្រាប្តូរប្រាក់ធនាគារជាតិសម្រាប់គណនាពន្ធ ស្គាល់ពិដាន ប.ស.ស និងមានការផ្ទៀងផ្ទាត់ពីរជាន់មុនបើកប្រាក់។',
            redFlagEn:
              'Confuses FDC/UDC statutory entitlements, ignores KHR conversion rules for GDT filings, or skips pre-payout variance checks.',
            redFlagKm:
              'ច្រឡំសិទ្ធិប្រាក់បំណាច់រវាង FDC និង UDC មិនយល់ពីការបំប្លែងប្រាក់រៀលសម្រាប់ពន្ធដារ ឬមិនផ្ទៀងផ្ទាត់ភាពខុសគ្នាមុនបើកប្រាក់បៀវត្ស។',
            estimatedMinutes: 8,
          },
          {
            id: 'scenario-hr-blind-compliance',
            category: 'ROLE_SCENARIO',
            priority: 'MEDIUM',
            targetCriterion: 'domain:hr-governance-ethics',
            rationaleEn:
              'Evaluates structured hiring fairness, confidential employee data handling, and labor dispute de-escalation.',
            rationaleKm:
              'វាយតម្លៃសុចរិតភាពក្នុងការជ្រើសរើសបុគ្គលិក ការរក្សាការសម្ងាត់ទិន្នន័យបុគ្គលិក និងការដោះស្រាយវិវាទការងារ។',
            questionEn:
              'A department manager pushes to fast-track a referral while skipping structured scorecards, or requests salary records of peers outside their department. How do you uphold HR governance while maintaining a collaborative relationship?',
            questionKm:
              'ប្រសិនបើប្រធានផ្នែកម្នាក់ចង់ជ្រើសរើសបេក្ខជនដែលគាត់ណែនាំដោយរំលងតារាងវាយតម្លៃស្តង់ដារ ឬស្នើសុំមើលប្រាក់បៀវត្សបុគ្គលិកផ្នែកផ្សេង តើអ្នកនឹងការពារគោលការណ៍អភិបាលកិច្ចធនធានមនុស្សដោយរក្សាទំនាក់ទំនងការងារល្អយ៉ាងដូចម្តេច?',
            strongSignalEn:
              'Applies consistent policy and least-privilege confidentiality firmly, offers rapid structured turnaround as a constructive alternative, and documents audit trail.',
            strongSignalKm:
              'ប្រកាន់ខ្ជាប់គោលការណ៍ស្មើភាព និងការសម្ងាត់ទិន្នន័យយ៉ាងម៉ឺងម៉ាត់ ផ្តល់ជម្រើសដំណើរការសម្ភាសន៍រហ័សតាមស្តង់ដារ និងរក្សាកំណត់ត្រាសវនកម្មត្រឹមត្រូវ។',
            redFlagEn:
              'Makes informal exceptions for senior managers or shares restricted payroll PII without authorization.',
            redFlagKm:
              'យល់ព្រមលើកលែងគោលការណ៍ដោយគ្មានការអនុម័ត ឬចែករំលែកទិន្នន័យប្រាក់បៀវត្សសម្ងាត់ដោយគ្មានសិទ្ធិ។',
            estimatedMinutes: 6,
          },
        ];

      case 'SOFTWARE_ENGINEERING':
        return [
          {
            id: 'scenario-eng-multitenant-perf',
            category: 'ROLE_SCENARIO',
            priority: 'HIGH',
            targetCriterion: 'domain:engineering-architecture',
            rationaleEn:
              'Tests real-world backend/database rigor: tenant data isolation, latency debugging, and safe schema evolution.',
            rationaleKm:
              'វាយតម្លៃសមត្ថភាពវិស្វកម្មប្រព័ន្ធជាក់ស្តែង៖ ការការពារទិន្នន័យតាមស្ថាប័ន (Multi-Tenant) ការដោះស្រាយបញ្ហាប្រព័ន្ធយឺត និងការកែប្រែមូលដ្ឋានទិន្នន័យដោយសុវត្ថិភាព។',
            questionEn:
              'Production p95 latency on a multi-tenant search endpoint suddenly jumps 4x after a release while strict tenant isolation must never leak a single row. Walk through your diagnostic sequence, indexing/query fix, and regression test strategy.',
            questionKm:
              'ឧបមាថាល្បឿនឆ្លើយតប (p95 latency) នៃមុខងារស្វែងរកក្នុងប្រព័ន្ធ Multi-Tenant កើនឡើងយឺតជាងមុន ៤ ដងភ្លាមៗក្រោយការដាក់ឱ្យប្រើប្រាស់ ខណៈដែលត្រូវធានាដាច់ខាតមិនឱ្យលេចធ្លាយទិន្នន័យរវាងអតិថិជនឡើយ។ សូមរៀបរាប់ពីជំហានវិភាគបញ្ហា ការកែលម្អ Query/Index និងយុទ្ធសាស្ត្រធ្វើតេស្តការពារកំហុសឡើងវិញ។',
            strongSignalEn:
              'Checks EXPLAIN ANALYZE + lock/pool metrics first, verifies RLS/tenant composite index selectivity, avoids N+1/in-memory scans, and adds automated cross-tenant isolation tests.',
            strongSignalKm:
              'ចាប់ផ្តើមពីការពិនិត្យ EXPLAIN ANALYZE និងស្ថានភាព Connection Pool ផ្ទៀងផ្ទាត់ RLS និង Composite Index កែបញ្ហា N+1 និងបន្ថែមតេស្តស្វ័យប្រវត្តិការពារការលេចធ្លាយទិន្នន័យ។',
            redFlagEn:
              'Jumps to disabling security policies or adding blind caching without proving tenant-key partitioning or root cause.',
            redFlagKm:
              'ស្នើបិទគោលការណ៍សុវត្ថិភាព ឬបន្ថែម Cache ដោយមិនបានគិតពីការបែងចែកទិន្នន័យតាម Tenant និងមិនរកមូលហេតុឫសគល់។',
            estimatedMinutes: 8,
          },
          {
            id: 'scenario-eng-reliability-delivery',
            category: 'ROLE_SCENARIO',
            priority: 'MEDIUM',
            targetCriterion: 'domain:engineering-quality',
            rationaleEn:
              'Probes pragmatic engineering judgment on observability, rollback safety, and code review discipline.',
            rationaleKm:
              'វាយតម្លៃស្តង់ដារគុណភាពកូដ ការតាមដានប្រព័ន្ធ (Observability) និងការរៀបចំផែនការសង្គ្រោះពេលមានកំហុស។',
            questionEn:
              'Describe a production bug or bad migration you personally shipped or caught. What guardrails (CI checks, idempotent jobs, or type contracts) did you introduce afterward so that class of failure could not recur?',
            questionKm:
              'សូមរៀបរាប់អំពីកំហុសប្រព័ន្ធ ឬការកែប្រែមូលដ្ឋានទិន្នន័យដែលអ្នកធ្លាប់ជួបប្រទះក្នុងប្រព័ន្ធពិត។ តើវិធានការការពារអ្វីខ្លះ (ដូចជា CI checks, idempotency ឬ automated tests) ដែលអ្នកបានដាក់បន្ថែមបន្ទាប់ពីនោះ ដើម្បីកុំឱ្យកំហុសប្រភេទនេះកើតឡើងម្តងទៀត?',
            strongSignalEn:
              'Takes blameless ownership, traces systemic root cause, and cites concrete automated guardrails implemented afterward.',
            strongSignalKm:
              'ទទួលខុសត្រូវដោយស្មោះត្រង់ វិភាគរកមូលហេតុឫសគល់នៃប្រព័ន្ធ និងបង្ហាញវិធានការការពារស្វ័យប្រវត្តិជាក់ស្តែងដែលបានដាក់ឱ្យប្រើ។',
            redFlagEn:
              'Blames teammates/QA exclusively or claims to have never encountered a production incident.',
            redFlagKm:
              'ទម្លាក់កំហុសទៅអ្នកដទៃទាំងស្រុង ឬអះអាងថាមិនដែលជួបកំហុសប្រព័ន្ធណាមួយឡើយ។',
            estimatedMinutes: 6,
          },
        ];

      case 'FINANCE_ACCOUNTING':
        return [
          {
            id: 'scenario-finance-reconciliation-tax',
            category: 'ROLE_SCENARIO',
            priority: 'HIGH',
            targetCriterion: 'domain:finance-reconciliation',
            rationaleEn:
              'Tests monthly reconciliation accuracy, Cambodia GDT tax filing discipline, and internal audit controls.',
            rationaleKm:
              'វាយតម្លៃភាពត្រឹមត្រូវក្នុងការផ្ទៀងផ្ទាត់បញ្ជីប្រចាំខែ ការប្រកាសពន្ធដារ (GDT) និងការត្រួតពិនិត្យផ្ទៃក្នុង។',
            questionEn:
              'Two days before the monthly GDT tax filing deadline, you discover a recurring discrepancy between payroll disbursements, bank statements, and the general ledger. Walk through how you isolate the variance, document the adjusting entry, and prevent recurrence.',
            questionKm:
              'ពីរថ្ងៃមុនកាលបរិច្ឆេទផុតកំណត់ប្រកាសពន្ធដារ (GDT) ប្រចាំខែ អ្នករកឃើញភាពខុសគ្នារវាងបញ្ជីបើកប្រាក់បៀវត្ស របាយការណ៍ធនាគារ និងសៀវភៅធំគណនេយ្យ។ តើអ្នកនឹងស្វែងរកមូលហេតុ កត់ត្រាការកែតម្រូវ និងបង្ការកុំឱ្យកើតមានម្តងទៀតយ៉ាងដូចម្តេច?',
            strongSignalEn:
              'Reconciles source vouchers to bank lines systematically, preserves audit trail with approved journal entry (never silent overwrites), and tightens cut-off controls.',
            strongSignalKm:
              'ផ្ទៀងផ្ទាត់ឯកសារដើមនឹងរបាយការណ៍ធនាគារជាប្រព័ន្ធ រក្សាកំណត់ត្រាសវនកម្មតាមរយៈ Journal Entry ដែលមានការអនុម័ត និងពង្រឹងនីតិវិធីបិទបញ្ជី។',
            redFlagEn:
              'Suggests plugging the difference into miscellaneous expense without root-cause verification or missing statutory filing deadlines silently.',
            redFlagKm:
              'ស្នើបញ្ចូលភាពខុសគ្នាទៅក្នុងចំណាយផ្សេងៗដោយមិនរកមូលហេតុ ឬបណ្តោយឱ្យហួសកាលកំណត់ប្រកាសពន្ធដោយមិនរាយការណ៍។',
            estimatedMinutes: 7,
          },
          {
            id: 'scenario-finance-cashflow-controls',
            category: 'ROLE_SCENARIO',
            priority: 'MEDIUM',
            targetCriterion: 'domain:finance-controls',
            rationaleEn:
              'Assesses segregation of duties, vendor invoice verification, and executive financial reporting clarity.',
            rationaleKm:
              'វាយតម្លៃការបែងចែកភារកិច្ច ការផ្ទៀងផ្ទាត់វិក្កយបត្រអ្នកផ្គត់ផ្គង់ និងភាពច្បាស់លាស់នៃរបាយការណ៍ហិរញ្ញវត្ថុ។',
            questionEn:
              'What three-way matching and approval controls do you enforce before releasing supplier payments, and how do you communicate budget variances to non-finance department heads?',
            questionKm:
              'តើអ្នកអនុវត្តការផ្ទៀងផ្ទាត់ឯកសារបីផ្លូវ (PO, ឯកសារទទួលទំនិញ និងវិក្កយបត្រ) និងការអនុម័តមុនទូទាត់ប្រាក់យ៉ាងដូចម្តេច ហើយតើអ្នកពន្យល់ភាពខុសគ្នានៃថវិកាជូនប្រធានផ្នែកដទៃតាមរបៀបណា?',
            strongSignalEn:
              'Verifies PO + goods receipt + tax invoice compliance before payment and presents clear variance drivers in plain operational language.',
            strongSignalKm:
              'ផ្ទៀងផ្ទាត់ PO ឯកសារទទួលទំនិញ និងវិក្កយបត្រពន្ធត្រឹមត្រូវមុនទូទាត់ និងបង្ហាញមូលហេតុភាពខុសគ្នានៃថវិកាជាភាសាសាមញ្ញងាយយល់។',
            redFlagEn:
              'Approves invoices solely on email requests without supporting receipts or cannot explain variance root causes.',
            redFlagKm:
              'អនុម័តទូទាត់ប្រាក់តាមសំណើផ្ទាល់មាត់ដោយគ្មានឯកសារគាំទ្រ ឬមិនអាចពន្យល់មូលហេតុលើសថវិកាបាន។',
            estimatedMinutes: 6,
          },
        ];

      case 'OPERATIONS_ADMIN':
      default:
        return [
          {
            id: 'scenario-ops-bottleneck',
            category: 'ROLE_SCENARIO',
            priority: 'HIGH',
            targetCriterion: 'domain:operations-execution',
            rationaleEn:
              'Evaluates structured operational troubleshooting, SOP discipline, and vendor/inventory coordination.',
            rationaleKm:
              'វាយតម្លៃសមត្ថភាពដោះស្រាយការកកស្ទះប្រតិបត្តិការ ការអនុវត្តតាម SOP និងការសម្របសម្រួលជាមួយអ្នកផ្គត់ផ្គង់។',
            questionEn:
              'A key supplier delays delivery by 5 days right before a peak operational week while internal requests keep piling up. Walk me through how you triage priorities, secure backup options, and keep leadership informed.',
            questionKm:
              'អ្នកផ្គត់ផ្គង់សំខាន់មួយបានពន្យារពេលដឹកជញ្ជូន ៥ ថ្ងៃនៅមុនសប្តាហ៍ការងារមមាញឹក ខណៈសំណើផ្ទៃក្នុងកំពុងកើនឡើង។ តើអ្នកនឹងរៀបចំអាទិភាព ស្វែងរកជម្រើសជំនួស និងរាយការណ៍ជូនថ្នាក់ដឹកនាំយ៉ាងដូចម្តេច?',
            strongSignalEn:
              'Quantifies operational impact immediately, activates backup vendor or phased allocation, documents SOP changes, and sends proactive status updates.',
            strongSignalKm:
              'វាយតម្លៃផលប៉ះពាល់ជាបន្ទាន់ ទាក់ទងអ្នកផ្គត់ផ្គង់បម្រុង ឬបែងចែកធនធានតាមអាទិភាព និងរាយការណ៍ស្ថានភាពជាប្រចាំដោយម្ចាស់ការ។',
            redFlagEn:
              'Waits passively for the vendor to respond or fails to alert impacted teams until work halts.',
            redFlagKm:
              'រង់ចាំដំណឹងពីអ្នកផ្គត់ផ្គង់ដោយគ្មានផែនការបម្រុង ឬមិនជូនដំណឹងក្រុមពាក់ព័ន្ធទាល់តែការងារត្រូវផ្អាក។',
            estimatedMinutes: 7,
          },
          {
            id: 'scenario-ops-sop-improvement',
            category: 'ROLE_SCENARIO',
            priority: 'MEDIUM',
            targetCriterion: 'domain:operations-process',
            rationaleEn:
              'Checks ability to turn chaotic manual workflows into repeatable, auditable checklists and dashboards.',
            rationaleKm:
              'ផ្ទៀងផ្ទាត់សមត្ថភាពរៀបចំលំហូរការងារដែលរញ៉េរញ៉ៃ ឱ្យក្លាយជាដំណើរការស្តង់ដារច្បាស់លាស់ និងអាចតាមដានបាន។',
            questionEn:
              'Give an example of a repetitive manual workflow you standardized or simplified in a previous role. What measurable time or error reduction did your team achieve?',
            questionKm:
              'សូមលើកឧទាហរណ៍អំពីលំហូរការងារដដែលៗដែលអ្នកធ្លាប់កែលម្អឱ្យកាន់តែសាមញ្ញ និងមានស្តង់ដារក្នុងតួនាទីមុន។ តើក្រុមការងាររបស់អ្នកបានកាត់បន្ថយពេលវេលា ឬកំហុសបានប៉ុន្មានភាគរយ?',
            strongSignalEn:
              'Shows before/after metrics, adoption buy-in from teammates, and sustained process compliance.',
            strongSignalKm:
              'បង្ហាញតួលេខប្រៀបធៀបមុន និងក្រោយកែលម្អ ការចូលរួមអនុវត្តពីក្រុមការងារ និងលទ្ធផលជាប់លាប់។',
            redFlagEn:
              'Describes writing a document nobody used or cannot quantify any tangible operational gain.',
            redFlagKm:
              'គ្រាន់តែបង្កើតឯកសារដែលគ្មានអ្នកអនុវត្ត ឬមិនអាចបញ្ជាក់ផលប្រយោជន៍ជាក់ស្តែងណាមួយបាន។',
            estimatedMinutes: 6,
          },
        ];
    }
  }

  private getBehavioralCards(domain: RoleDomain): InterviewQuestionCard[] {
    const domainContextEn: Record<RoleDomain, string> = {
      WORKSHOP_MANUFACTURING: 'workshop floor or cross-shift',
      HR_PAYROLL_COMPLIANCE: 'HR, payroll, or compliance',
      SOFTWARE_ENGINEERING: 'engineering or product delivery',
      FINANCE_ACCOUNTING: 'finance or audit close',
      OPERATIONS_ADMIN: 'cross-department operations',
    };
    const domainContextKm: Record<RoleDomain, string> = {
      WORKSHOP_MANUFACTURING: 'រោងជាង ឬការផ្ទេរវេនការងារ',
      HR_PAYROLL_COMPLIANCE: 'ធនធានមនុស្ស ប្រាក់បៀវត្ស ឬការអនុលោមតាមច្បាប់',
      SOFTWARE_ENGINEERING: 'វិស្វកម្ម ឬការផ្តល់ប្រព័ន្ធការងារ',
      FINANCE_ACCOUNTING: 'គណនេយ្យ ឬការបិទបញ្ជីហិរញ្ញវត្ថុ',
      OPERATIONS_ADMIN: 'ប្រតិបត្តិការរវាងផ្នែកនានា',
    };

    return [
      {
        id: 'behavioral-accountability-mistake',
        category: 'BEHAVIORAL',
        priority: 'MEDIUM',
        targetCriterion: 'behavioral:accountability',
        rationaleEn:
          'Assesses personal accountability, transparency under pressure, and continuous improvement.',
        rationaleKm:
          'វាយតម្លៃស្មារតីទទួលខុសត្រូវ ភាពស្មោះត្រង់ក្រោមសម្ពាធ និងការរៀនសូត្រកែលម្អខ្លួនឯង។',
        questionEn: `Tell me about a time a mistake or missed detail happened under your watch in ${domainContextEn[domain]} work. How early did you escalate it, how did you fix it, and what habit changed afterward?`,
        questionKm: `សូមរៀបរាប់អំពីពេលវេលាមួយដែលមានកំហុស ឬការធ្វេសប្រហែសកើតឡើងនៅក្នុងការងារ${domainContextKm[domain]}ក្រោមការទទួលខុសត្រូវរបស់អ្នក។ តើអ្នកបានរាយការណ៍លឿនប៉ុណ្ណា ដោះស្រាយយ៉ាងដូចម្តេច និងបានកែប្រែទម្លាប់ការងារអ្វីខ្លះបន្ទាប់ពីនោះ?`,
        strongSignalEn:
          'Owns the error promptly without excuse, protects stakeholders with a fast fix, and institutes a lasting checklist or check.',
        strongSignalKm:
          'ទទួលស្គាល់កំហុសភ្លាមៗដោយគ្មានលេស រកដំណោះស្រាយការពារផលប៉ះពាល់បានរហ័ស និងបង្កើតទម្លាប់ផ្ទៀងផ្ទាត់ជាប់លាប់។',
        redFlagEn:
          'Hides mistakes until discovered by others or shifts blame onto colleagues/management.',
        redFlagKm:
          'លាក់បាំងកំហុសទាល់តែអ្នកដទៃរកឃើញ ឬទម្លាក់កំហុសទៅមិត្តរួមការងារ និងថ្នាក់ដឹកនាំ។',
        estimatedMinutes: 5,
      },
      {
        id: 'behavioral-cross-team-conflict',
        category: 'BEHAVIORAL',
        priority: 'MEDIUM',
        targetCriterion: 'behavioral:collaboration',
        rationaleEn:
          'Measures respectful conflict resolution and stakeholder alignment in Cambodian enterprise teams.',
        rationaleKm:
          'វាយតម្លៃសមត្ថភាពដោះស្រាយការខ្វែងគំនិតដោយការគោរព និងការសម្របសម្រួលក្រុមការងារ។',
        questionEn:
          'Describe a situation where another team or colleague strongly disagreed with your priority or procedure. How did you listen to their constraints and reach a practical agreement?',
        questionKm:
          'សូមលើកឧទាហរណ៍អំពីស្ថានភាពដែលមិត្តរួមការងារ ឬផ្នែកផ្សេងមានគំនិតផ្ទុយគ្នាខ្លាំងជាមួយអាទិភាព ឬនីតិវិធីការងាររបស់អ្នក។ តើអ្នកបានស្តាប់បញ្ហាប្រឈមរបស់ពួកគាត់ និងឈានដល់ដំណោះស្រាយរួមយ៉ាងដូចម្តេច?',
        strongSignalEn:
          'Uses facts/data rather than ego, listens actively to the other party’s constraints, and documents a clear shared outcome.',
        strongSignalKm:
          'ប្រើប្រាស់ទិន្នន័យ និងហេតុផលដោយមិនប្រើអារម្មណ៍ ស្តាប់ឧបសគ្គរបស់ភាគីម្ខាងទៀត និងកំណត់កិច្ចព្រមព្រៀងរួមច្បាស់លាស់។',
        redFlagEn:
          'Becomes confrontational, bypasses colleagues via passive escalation, or caves without protecting quality.',
        redFlagKm:
          'ប្រើអាកប្បកិរិយាប្រឆាំងគ្នា មិនសម្របសម្រួលផ្ទាល់ ឬព្រមតាមទាំងអស់ដោយមិនការពារគុណភាពការងារ។',
        estimatedMinutes: 5,
      },
      {
        id: 'behavioral-deadline-pressure',
        category: 'BEHAVIORAL',
        priority: 'MEDIUM',
        targetCriterion: 'behavioral:prioritization',
        rationaleEn:
          'Evaluates structured prioritization when multiple urgent requests compete simultaneously.',
        rationaleKm:
          'វាយតម្លៃសមត្ថភាពរៀបចំអាទិភាពការងារ នៅពេលមានភារកិច្ចបន្ទាន់ច្រើនកើតឡើងដំណាលគ្នា។',
        questionEn:
          'When three urgent tasks land on your desk at the same time with conflicting deadlines, what exact framework do you use to decide what goes first, what gets delegated, and what gets renegotiated?',
        questionKm:
          'នៅពេលមានការងារបន្ទាន់បីកើតឡើងដំណាលគ្នាជាមួយកាលកំណត់ប៉ះទង្គិចគ្នា តើអ្នកប្រើគោលការណ៍ណាដើម្បីសម្រេចថាការងារណាត្រូវធ្វើមុន ការងារណាត្រូវចែករំលែក និងការងារណាត្រូវសុំពន្យារពេល?',
        strongSignalEn:
          'Prioritizes by business/safety/compliance impact, communicates trade-offs early, and tracks execution transparently.',
        strongSignalKm:
          'រៀបចំអាទិភាពតាមផលប៉ះពាល់អាជីវកម្ម សុវត្ថិភាព និងច្បាប់ ជូនដំណឹងការផ្លាស់ប្តូរជាមុន និងតាមដានលទ្ធផលយ៉ាងច្បាស់លាស់។',
        redFlagEn:
          'Tries to do everything silently until deadlines slip without warning.',
        redFlagKm:
          'ព្យាយាមធ្វើគ្រប់យ៉ាងដោយស្ងាត់ៗរហូតហួសកាលកំណត់ដោយមិនបានជូនដំណឹងជាមុន។',
        estimatedMinutes: 5,
      },
      {
        id: 'behavioral-coaching-standards',
        category: 'BEHAVIORAL',
        priority: 'MEDIUM',
        targetCriterion: 'behavioral:coaching-growth',
        rationaleEn:
          'Checks knowledge-sharing mindset, mentoring discipline, and onboarding adaptability.',
        rationaleKm:
          'ផ្ទៀងផ្ទាត់ស្មារតីចែករំលែកចំណេះដឹង ការណែនាំបុគ្គលិកថ្មី និងសមត្ថភាពសម្របខ្លួន។',
        questionEn:
          'Share a time you helped a newer teammate get up to speed on a tricky process or tool. How did you verify they could run it independently without errors?',
        questionKm:
          'សូមចែករំលែកបទពិសោធន៍ដែលអ្នកធ្លាប់ណែនាំបុគ្គលិកថ្មីឱ្យចេះដំណើរការការងារ ឬឧបករណ៍ពិបាកមួយ។ តើអ្នកផ្ទៀងផ្ទាត់យ៉ាងដូចម្តេចថាគាត់អាចអនុវត្តដោយឯករាជ្យ និងគ្មានកំហុស?',
        strongSignalEn:
          'Uses step-by-step demonstration, lets the learner practice under observation, and leaves a written quick-reference guide.',
        strongSignalKm:
          'បង្ហាញជាជំហានៗ អនុញ្ញាតឱ្យអនុវត្តផ្ទាល់ក្រោមការពិនិត្យ និងរៀបចំឯកសារណែនាំសង្ខេបសម្រាប់ប្រើប្រាស់។',
        redFlagEn:
          'Hoards knowledge or simply hands off tasks without checking comprehension.',
        redFlagKm:
          'មិនចូលចិត្តចែករំលែកចំណេះដឹង ឬប្រគល់ការងារឱ្យធ្វើដោយមិនផ្ទៀងផ្ទាត់ការយល់ដឹង។',
        estimatedMinutes: 5,
      },
    ];
  }
}
