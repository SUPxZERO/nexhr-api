import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';

export type EducationTier = 'HIGH_SCHOOL' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'PHD';
export type CandidateRankTier = 'A' | 'B' | 'C' | 'D';
export type EmbeddingEngineTag =
  | 'ONNX_E5_SMALL_INT8'
  | 'ONNX_MINILM_INT8'
  | 'HASH_FALLBACK_384';

export interface TierCutoffs {
  A: number;
  B: number;
  C: number;
}

export interface SectionWeightsConfig {
  EXPERIENCE: number;
  SKILLS: number;
  SUMMARY: number;
  EDUCATION: number;
  LANGUAGES: number;
  OTHER: number;
}

export type CvSectionTexts = Partial<
  Record<
    'SUMMARY' | 'EXPERIENCE' | 'EDUCATION' | 'SKILLS' | 'LANGUAGES' | 'CONTACT' | 'OTHER',
    string
  >
>;

export interface AdjacentSkillMatch {
  skill: string;
  creditWeight: number;
  matchedVia: string;
  relationType?: 'SYNONYM_OF' | 'IMPLIES' | 'PARENT_OF' | 'ADJACENT_TO' | string;
  section?: string;
}

export interface Bm25CorpusStats {
  totalDocs: number;
  docFreqs: Record<string, number>;
  avgDocLength: number;
}

export interface Bm25PlusParams {
  k1: number;
  b: number;
  delta: number;
  avgDocLength: number;
}

export interface RecruitmentScoringSnapshotOverrides {
  bm25Plus?: Partial<Bm25PlusParams>;
  defaultRubricWeights?: Partial<
    Pick<RubricConfig, 'detWeight' | 'bm25Weight' | 'semanticWeight'>
  >;
  tierCutoffs?: Partial<TierCutoffs>;
  skillAliases?: Record<string, string[]>;
}

export interface OfflineMiniLmConfig {
  modelId: 'paraphrase-multilingual-MiniLM-L12-v2';
  quantization: 'INT8';
  dimensions: 384;
  allowRemoteModels: false;
  modelPath: '/app/models/';
  marginalCostUsd: 0;
}

export interface LocalOnnxEmbeddingConfig {
  modelId: 'Xenova/multilingual-e5-small';
  quantization: 'INT8';
  dimensions: 384;
  allowRemoteModels: false;
  modelPath: '/app/models/multilingual-e5-small';
  marginalCostUsd: 0;
}

export interface AhoCorasickTrieNode {
  children: Map<string, AhoCorasickTrieNode>;
  fail: AhoCorasickTrieNode | null;
  outputs: string[];
}

export interface SkillMatchResult {
  matchedSkills: string[];
  matchCount: number;
  coverageRatio: number;
}

export interface RecencyMultipliers {
  current: number;
  recent: number;
  older: number;
}

export interface RubricConfig {
  detWeight: number;
  bm25Weight: number;
  semanticWeight: number;
  knockoutSkills?: string[];
  preferredEducationTier?: EducationTier;
  recencyMultipliers?: RecencyMultipliers;
  tierCutoffs?: TierCutoffs;
  minYearsExperience?: number;
  sectionWeights?: Partial<SectionWeightsConfig>;
}

export interface HybridEvaluationInput {
  cvText: string;
  requiredSkills: string[];
  jobDescriptionText: string;
  rubric: RubricConfig;
  yearsSinceRelevantExperience?: number | null;
  educationTier?: EducationTier | 'UNKNOWN' | null;
  cvEmbedding?: number[];
  jobEmbedding?: number[];
  embeddingEngine?: EmbeddingEngineTag;
  skillAliases?: Record<string, string[]>;
  bm25PlusParams?: Partial<Bm25PlusParams>;
  defaultRubricWeights?: Partial<
    Pick<RubricConfig, 'detWeight' | 'bm25Weight' | 'semanticWeight'>
  >;
  tierCutoffs?: Partial<TierCutoffs>;
  corpusStats?: Bm25CorpusStats;
  expandedQueryTerms?: string[];
  sections?: CvSectionTexts;
  adjacentSkillMatches?: readonly AdjacentSkillMatch[];
  sectionWeights?: Partial<SectionWeightsConfig>;
  minYearsExperience?: number;
  inferredYearsExperience?: number | null;
}

export interface HybridScoreBreakdown {
  detScore: number;
  bm25Score: number;
  semanticScore: number;
  compositeScore: number;
  recencyMultiplier: number;
  educationScore: number;
}

export interface HybridEvaluationResult {
  scores: HybridScoreBreakdown;
  rankTier: CandidateRankTier;
  knockoutPassed: boolean;
  missingKnockoutSkills: string[];
  knockoutReasons: string[];
  minYearsExperiencePassed: boolean | null;
  skillMatch: SkillMatchResult;
  adjacentSkillsCredited: AdjacentSkillMatch[];
  weightedSkillCoverage: number;
  sectionSkillMatches: Record<string, string>;
  cvEmbedding: number[];
  embeddingEngine: EmbeddingEngineTag;
  tierCutoffsUsed: TierCutoffs;
  usedCorpusIdf: boolean;
  explainLines: string[];
  externalApiCalls: 0;
  marginalCostUsd: 0;
  processingMs: number;
}

export const BM25_PLUS_DEFAULTS: Bm25PlusParams = {
  k1: 1.5,
  b: 0.75,
  delta: 1.0,
  avgDocLength: 350,
};

/**
 * Canonical Tier Cutoffs unified with `KnowledgeRuleSnapshot` (`RECRUITMENT` default)
 * and `prisma/seed-jl-v1.ts` (`tier_cutoffs: { A: 85, B: 70, C: 50 }`).
 */
export const DEFAULT_TIER_CUTOFFS: Readonly<TierCutoffs> = Object.freeze({
  A: 85,
  B: 70,
  C: 50,
});

export const DEFAULT_SECTION_WEIGHTS: Readonly<SectionWeightsConfig> = Object.freeze({
  EXPERIENCE: 1.0,
  SKILLS: 0.85,
  SUMMARY: 0.75,
  EDUCATION: 0.7,
  LANGUAGES: 0.7,
  OTHER: 0.65,
});

const DEFAULT_RECENCY: RecencyMultipliers = {
  current: 1.2,
  recent: 1.0,
  older: 0.8,
};

export const DEFAULT_RUBRIC_WEIGHTS: RubricConfig = {
  detWeight: 0.45,
  bm25Weight: 0.3,
  semanticWeight: 0.25,
  knockoutSkills: [],
  preferredEducationTier: 'BACHELOR',
  recencyMultipliers: { ...DEFAULT_RECENCY },
  tierCutoffs: { ...DEFAULT_TIER_CUTOFFS },
};

export const DETERMINISTIC_EMBEDDING_LABEL =
  'Deterministic 384d bilingual hash embedding (pluggable ONNX_MODEL_PATH hook)';

export const MAX_SCORING_TEXT_LENGTH = 200_000;
export const MAX_REQUIRED_SKILLS = 200;
export const MAX_SKILL_LENGTH = 128;
export const MAX_ALIAS_COUNT_PER_SKILL = 30;
export const MAX_RUBRIC_WEIGHT = 100;
export const MAX_RECENCY_MULTIPLIER = 10;
export const MAX_MIN_YEARS_EXPERIENCE = 60;
const MAX_KHMER_TRIGRAMS_PER_DOC = 2000;
const KHMER_TRIGRAM_QUERY_WEIGHT = 0.35;
const EXPANDED_TERM_QUERY_WEIGHT = 0.85;
const EXPANDED_TRIGRAM_QUERY_WEIGHT = 0.3;
const NEUTRAL_UNKNOWN_EDUCATION_SCORE = 50;

const DANGEROUS_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * English + Khmer functional stopwords excluded from BM25+ lexical scoring
 * so high-frequency glue words never dilute domain-term IDF.
 * Preserves short technical tokens (`ts`, `js`, `go`, `qa`, `qc`, `hr`, `ai`, `ml`, `rls`, `ppe`).
 */
const EN_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'by',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'her',
  'his',
  'in',
  'into',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'our',
  'she',
  'that',
  'the',
  'their',
  'them',
  'they',
  'this',
  'to',
  'was',
  'we',
  'were',
  'will',
  'with',
  'you',
  'your',
]);

const KM_STOPWORDS = new Set([
  'និង',
  'នៃ',
  'ក្នុង',
  'សម្រាប់',
  'ដែល',
  'បាន',
  'គឺ',
  'ទៅ',
  'មក',
  'លើ',
  'ដោយ',
  'ជា',
  'មាន',
  'ពី',
  'នេះ',
  'នោះ',
  'របស់',
  'ឬ',
  'ជាមួយ',
  'ទាំង',
  'តាម',
  'ដល់',
  'អាច',
  'ត្រូវ',
]);

function isSafeOwnKey(obj: object, key: string): boolean {
  return (
    !DANGEROUS_PROTOTYPE_KEYS.has(key) &&
    Object.prototype.hasOwnProperty.call(obj, key)
  );
}

/**
 * Normalizes bilingual EN/KM text to NFC and strips zero-width characters
 * (`U+200B` ZWSP, `U+200C` ZWNJ, `U+200D` ZWJ, `U+FEFF` BOM) so Khmer word-segmented
 * text matches canonical skill aliases and headers reliably.
 * Bounds length to `MAX_SCORING_TEXT_LENGTH` to prevent CPU/memory DoS on giant CVs.
 */
export function normalizeBilingualText(raw: string): string {
  const safe = typeof raw === 'string' ? raw : '';
  const bounded =
    safe.length > MAX_SCORING_TEXT_LENGTH
      ? safe.slice(0, MAX_SCORING_TEXT_LENGTH)
      : safe;
  return bounded.normalize('NFC').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

export function resolveBm25PlusParams(
  overrides?: Partial<Bm25PlusParams>,
): Bm25PlusParams {
  if (!overrides || typeof overrides !== 'object') {
    return { ...BM25_PLUS_DEFAULTS };
  }
  const pickNonNegative = (val: unknown, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val) ? Math.max(0, val) : fallback;

  return {
    k1: pickNonNegative(overrides.k1, BM25_PLUS_DEFAULTS.k1),
    b: Math.min(1, pickNonNegative(overrides.b, BM25_PLUS_DEFAULTS.b)),
    delta: pickNonNegative(overrides.delta, BM25_PLUS_DEFAULTS.delta),
    avgDocLength: Math.max(
      1,
      pickNonNegative(overrides.avgDocLength, BM25_PLUS_DEFAULTS.avgDocLength),
    ),
  };
}

/**
 * Resolves and monotonically clamps tier cutoffs (`A >= B >= C` in `[0, 100]`),
 * defaulting to unified `{ A: 85, B: 70, C: 50 }` from `KnowledgeRuleSnapshot`.
 */
export function resolveTierCutoffs(
  raw?: unknown,
  fallback: TierCutoffs = DEFAULT_TIER_CUTOFFS,
): TierCutoffs {
  const baseA =
    typeof fallback.A === 'number' && Number.isFinite(fallback.A)
      ? Math.min(100, Math.max(0, fallback.A))
      : DEFAULT_TIER_CUTOFFS.A;
  const baseB =
    typeof fallback.B === 'number' && Number.isFinite(fallback.B)
      ? Math.min(baseA, Math.max(0, fallback.B))
      : DEFAULT_TIER_CUTOFFS.B;
  const baseC =
    typeof fallback.C === 'number' && Number.isFinite(fallback.C)
      ? Math.min(baseB, Math.max(0, fallback.C))
      : DEFAULT_TIER_CUTOFFS.C;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { A: baseA, B: baseB, C: baseC };
  }

  const obj = raw as Record<string, unknown>;
  const pickCutoff = (key: 'A' | 'B' | 'C', fb: number): number => {
    const candidate = isSafeOwnKey(obj, key)
      ? obj[key]
      : isSafeOwnKey(obj, key.toLowerCase())
        ? obj[key.toLowerCase()]
        : undefined;
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      return Math.min(100, Math.max(0, candidate));
    }
    return fb;
  };

  const a = pickCutoff('A', baseA);
  const b = Math.min(a, pickCutoff('B', baseB));
  const c = Math.min(b, pickCutoff('C', baseC));
  return { A: a, B: b, C: c };
}

export function resolveSectionWeights(
  overrides?: Partial<SectionWeightsConfig>,
): SectionWeightsConfig {
  if (!overrides || typeof overrides !== 'object') {
    return { ...DEFAULT_SECTION_WEIGHTS };
  }
  const pick = (key: keyof SectionWeightsConfig): number => {
    const val = isSafeOwnKey(overrides, key) ? overrides[key] : undefined;
    if (typeof val === 'number' && Number.isFinite(val)) {
      return Math.min(2, Math.max(0, val));
    }
    return DEFAULT_SECTION_WEIGHTS[key];
  };
  return {
    EXPERIENCE: pick('EXPERIENCE'),
    SKILLS: pick('SKILLS'),
    SUMMARY: pick('SUMMARY'),
    EDUCATION: pick('EDUCATION'),
    LANGUAGES: pick('LANGUAGES'),
    OTHER: pick('OTHER'),
  };
}

/**
 * Extracts `RecruitmentScoringSnapshotOverrides` from a persisted `KnowledgeRuleSnapshot.rulePayload`
 * (supporting both snake_case snapshot conventions `w_det/w_bm25/w_sem/tier_cutoffs` and camelCase keys).
 */
export function extractSnapshotScoringOverrides(
  rulePayload: unknown,
): RecruitmentScoringSnapshotOverrides {
  if (!rulePayload || typeof rulePayload !== 'object' || Array.isArray(rulePayload)) {
    return {};
  }
  const obj = rulePayload as Record<string, unknown>;
  const overrides: RecruitmentScoringSnapshotOverrides = {};

  const det = isSafeOwnKey(obj, 'detWeight')
    ? obj.detWeight
    : isSafeOwnKey(obj, 'w_det')
      ? obj.w_det
      : undefined;
  const bm25 = isSafeOwnKey(obj, 'bm25Weight')
    ? obj.bm25Weight
    : isSafeOwnKey(obj, 'w_bm25')
      ? obj.w_bm25
      : undefined;
  const sem = isSafeOwnKey(obj, 'semanticWeight')
    ? obj.semanticWeight
    : isSafeOwnKey(obj, 'w_sem')
      ? obj.w_sem
      : undefined;

  if (
    typeof det === 'number' ||
    typeof bm25 === 'number' ||
    typeof sem === 'number'
  ) {
    overrides.defaultRubricWeights = {
      ...(typeof det === 'number' && Number.isFinite(det) ? { detWeight: det } : {}),
      ...(typeof bm25 === 'number' && Number.isFinite(bm25) ? { bm25Weight: bm25 } : {}),
      ...(typeof sem === 'number' && Number.isFinite(sem) ? { semanticWeight: sem } : {}),
    };
  }

  const rawCutoffs = isSafeOwnKey(obj, 'tierCutoffs')
    ? obj.tierCutoffs
    : isSafeOwnKey(obj, 'tier_cutoffs')
      ? obj.tier_cutoffs
      : undefined;
  if (rawCutoffs && typeof rawCutoffs === 'object' && !Array.isArray(rawCutoffs)) {
    overrides.tierCutoffs = resolveTierCutoffs(rawCutoffs);
  }

  const rawBm25 = isSafeOwnKey(obj, 'bm25Plus')
    ? obj.bm25Plus
    : isSafeOwnKey(obj, 'bm25_plus')
      ? obj.bm25_plus
      : undefined;
  if (rawBm25 && typeof rawBm25 === 'object' && !Array.isArray(rawBm25)) {
    overrides.bm25Plus = resolveBm25PlusParams(rawBm25 as Partial<Bm25PlusParams>);
  }

  const rawAliases = isSafeOwnKey(obj, 'skillAliases')
    ? obj.skillAliases
    : isSafeOwnKey(obj, 'skill_aliases')
      ? obj.skill_aliases
      : undefined;
  if (rawAliases && typeof rawAliases === 'object' && !Array.isArray(rawAliases)) {
    const cleanAliases: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(rawAliases as Record<string, unknown>)) {
      if (DANGEROUS_PROTOTYPE_KEYS.has(k) || !Array.isArray(v)) continue;
      cleanAliases[k] = v
        .filter((item): item is string => typeof item === 'string')
        .slice(0, MAX_ALIAS_COUNT_PER_SKILL);
    }
    overrides.skillAliases = cleanAliases;
  }

  return overrides;
}

/**
 * Normalizes rubric weights from flat keys (`detWeight`/`bm25Weight`/`semanticWeight`),
 * nested keys (`weights.{det,bm25,sem}`), or snapshot snake_case keys (`w_det`/`w_bm25`/`w_sem`),
 * defaulting to 0.45 / 0.30 / 0.25 (or optional RECRUITMENT snapshot override defaults)
 * and clamping all weights, recency multipliers, minYearsExperience, and tierCutoffs safely.
 */
export function normalizeRubricConfig(
  raw: unknown,
  defaultOverrides?: Partial<
    Pick<RubricConfig, 'detWeight' | 'bm25Weight' | 'semanticWeight'>
  >,
  defaultTierCutoffs?: Partial<TierCutoffs>,
): RubricConfig {
  const clampWeight = (val: unknown, fallback: number): number =>
    typeof val === 'number' && Number.isFinite(val)
      ? Math.min(MAX_RUBRIC_WEIGHT, Math.max(0, val))
      : Math.min(MAX_RUBRIC_WEIGHT, Math.max(0, fallback));

  const defaultDet = clampWeight(
    defaultOverrides?.detWeight,
    DEFAULT_RUBRIC_WEIGHTS.detWeight,
  );
  const defaultBm25 = clampWeight(
    defaultOverrides?.bm25Weight,
    DEFAULT_RUBRIC_WEIGHTS.bm25Weight,
  );
  const defaultSem = clampWeight(
    defaultOverrides?.semanticWeight,
    DEFAULT_RUBRIC_WEIGHTS.semanticWeight,
  );
  const resolvedDefaultCutoffs = resolveTierCutoffs(
    defaultTierCutoffs,
    DEFAULT_TIER_CUTOFFS,
  );

  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_RUBRIC_WEIGHTS,
      detWeight: defaultDet,
      bm25Weight: defaultBm25,
      semanticWeight: defaultSem,
      recencyMultipliers: { ...DEFAULT_RECENCY },
      tierCutoffs: resolvedDefaultCutoffs,
    };
  }

  const obj = raw as Record<string, unknown>;
  const nested =
    isSafeOwnKey(obj, 'weights') &&
    obj.weights &&
    typeof obj.weights === 'object'
      ? (obj.weights as Record<string, unknown>)
      : undefined;

  const pickWeight = (
    flatKey: 'detWeight' | 'bm25Weight' | 'semanticWeight',
    nestedKey: 'det' | 'bm25' | 'sem',
    snakeKey: 'w_det' | 'w_bm25' | 'w_sem',
    fallback: number,
  ): number => {
    if (isSafeOwnKey(obj, flatKey)) {
      const flatVal = obj[flatKey];
      if (typeof flatVal === 'number' && Number.isFinite(flatVal)) {
        return Math.min(MAX_RUBRIC_WEIGHT, Math.max(0, flatVal));
      }
    }
    if (isSafeOwnKey(obj, snakeKey)) {
      const snakeVal = obj[snakeKey];
      if (typeof snakeVal === 'number' && Number.isFinite(snakeVal)) {
        return Math.min(MAX_RUBRIC_WEIGHT, Math.max(0, snakeVal));
      }
    }
    if (nested && isSafeOwnKey(nested, nestedKey)) {
      const nestedVal = nested[nestedKey];
      if (typeof nestedVal === 'number' && Number.isFinite(nestedVal)) {
        return Math.min(MAX_RUBRIC_WEIGHT, Math.max(0, nestedVal));
      }
    }
    return Math.min(MAX_RUBRIC_WEIGHT, Math.max(0, fallback));
  };

  const preferredRaw = isSafeOwnKey(obj, 'preferredEducationTier')
    ? obj.preferredEducationTier
    : isSafeOwnKey(obj, 'preferred_education_tier')
      ? obj.preferred_education_tier
      : undefined;
  const preferredEducationTier: EducationTier =
    preferredRaw === 'HIGH_SCHOOL' ||
    preferredRaw === 'ASSOCIATE' ||
    preferredRaw === 'BACHELOR' ||
    preferredRaw === 'MASTER' ||
    preferredRaw === 'PHD'
      ? preferredRaw
      : 'BACHELOR';

  const recencyRaw =
    isSafeOwnKey(obj, 'recencyMultipliers') &&
    obj.recencyMultipliers &&
    typeof obj.recencyMultipliers === 'object'
      ? (obj.recencyMultipliers as Partial<RecencyMultipliers>)
      : undefined;

  const pickRecency = (key: keyof RecencyMultipliers): number => {
    const val =
      recencyRaw && isSafeOwnKey(recencyRaw, key) ? recencyRaw[key] : undefined;
    return typeof val === 'number' && Number.isFinite(val)
      ? Math.min(MAX_RECENCY_MULTIPLIER, Math.max(0, val))
      : DEFAULT_RECENCY[key];
  };

  const rawKnockouts = isSafeOwnKey(obj, 'knockoutSkills')
    ? obj.knockoutSkills
    : isSafeOwnKey(obj, 'knockout_skills')
      ? obj.knockout_skills
      : undefined;

  const rawCutoffs = isSafeOwnKey(obj, 'tierCutoffs')
    ? obj.tierCutoffs
    : isSafeOwnKey(obj, 'tier_cutoffs')
      ? obj.tier_cutoffs
      : undefined;
  const tierCutoffs = resolveTierCutoffs(rawCutoffs, resolvedDefaultCutoffs);

  const rawMinYears = isSafeOwnKey(obj, 'minYearsExperience')
    ? obj.minYearsExperience
    : isSafeOwnKey(obj, 'min_years_experience')
      ? obj.min_years_experience
      : undefined;
  const minYearsExperience =
    typeof rawMinYears === 'number' && Number.isFinite(rawMinYears) && rawMinYears > 0
      ? Math.min(MAX_MIN_YEARS_EXPERIENCE, rawMinYears)
      : undefined;

  const rawSectionWeights =
    isSafeOwnKey(obj, 'sectionWeights') &&
    obj.sectionWeights &&
    typeof obj.sectionWeights === 'object' &&
    !Array.isArray(obj.sectionWeights)
      ? resolveSectionWeights(obj.sectionWeights as Partial<SectionWeightsConfig>)
      : undefined;

  return {
    detWeight: pickWeight('detWeight', 'det', 'w_det', defaultDet),
    bm25Weight: pickWeight('bm25Weight', 'bm25', 'w_bm25', defaultBm25),
    semanticWeight: pickWeight('semanticWeight', 'sem', 'w_sem', defaultSem),
    knockoutSkills: Array.isArray(rawKnockouts)
      ? rawKnockouts
          .filter((s): s is string => typeof s === 'string')
          .slice(0, MAX_REQUIRED_SKILLS)
          .map((s) => s.slice(0, MAX_SKILL_LENGTH))
      : [],
    preferredEducationTier,
    recencyMultipliers: {
      current: pickRecency('current'),
      recent: pickRecency('recent'),
      older: pickRecency('older'),
    },
    tierCutoffs,
    ...(minYearsExperience !== undefined ? { minYearsExperience } : {}),
    ...(rawSectionWeights !== undefined ? { sectionWeights: rawSectionWeights } : {}),
  };
}

export const OFFLINE_MINILM_CONFIG: OfflineMiniLmConfig = {
  modelId: 'paraphrase-multilingual-MiniLM-L12-v2',
  quantization: 'INT8',
  dimensions: 384,
  allowRemoteModels: false,
  modelPath: '/app/models/',
  marginalCostUsd: 0,
};

export const LOCAL_ONNX_EMBEDDING_CONFIG: LocalOnnxEmbeddingConfig = {
  modelId: 'Xenova/multilingual-e5-small',
  quantization: 'INT8',
  dimensions: 384,
  allowRemoteModels: false,
  modelPath: '/app/models/multilingual-e5-small',
  marginalCostUsd: 0,
};

export const DEFAULT_BILINGUAL_SKILL_ALIASES: Record<string, string[]> = {
  'cambodia labor law': ['cambodian labour law', 'ច្បាប់ការងារកម្ពុជា', 'ច្បាប់ការងារ'],
  nssf: ['បេឡាជាតិសន្តិសុខសង្គម', 'ប.ស.ស'],
  'gdt tax on salary': ['tax on salary', 'ពន្ធលើប្រាក់បៀវត្ស', 'អគ្គនាយកដ្ឋានពន្ធដារ'],
  'prakas 443': ['seniority indemnity', 'ប្រាក់បំណាច់អតីតភាពការងារ', 'ប្រកាស ៤៤៣'],
  excel: ['microsoft excel', 'xlsx', 'តារាង excel'],
  'khmer unicode': ['យូនីកូដខ្មែរ'],
  payroll: ['payroll processing', 'គណនាប្រាក់បៀវត្ស'],
  hris: ['hrms', 'ប្រព័ន្ធគ្រប់គ្រងធនធានមនុស្ស'],
  'workshop supervision': ['workshop supervisor', 'គ្រប់គ្រងរោងជាង', 'ប្រធានរោងជាង'],
  'safety compliance': ['ppe', 'ohs', 'សុវត្ថិភាពការងារ'],
  'shift scheduling': ['roster', 'រៀបចំវេនការងារ'],
  'preventive maintenance': ['ការថែទាំបង្ការ'],
  'quality control': ['qa/qc', 'ត្រួតពិនិត្យគុណភាព'],
  inventory: ['stock control', 'គ្រប់គ្រងស្តុក'],
  cnc: ['machining', 'ម៉ាស៊ីន cnc'],
  khmer: ['ភាសាខ្មែរ'],
  typescript: ['ts'],
  nestjs: ['nest.js'],
  postgresql: ['postgres', 'pgvector', 'postgis'],
  'next.js': ['nextjs', 'app router'],
  prisma: ['prisma orm'],
  redis: ['bullmq'],
  docker: ['docker compose'],
  playwright: ['e2e testing'],
  'row-level security': ['rls', 'multi-tenant'],
};

const EDUCATION_RANK: Record<EducationTier, number> = {
  HIGH_SCHOOL: 1,
  ASSOCIATE: 2,
  BACHELOR: 3,
  MASTER: 4,
  PHD: 5,
};

const VALID_TOKEN_PATTERN = /[a-z0-9\u1780-\u17ff+#]+/i;
const KHMER_CHAR_PATTERN = /[\u1780-\u17ff]/;
const KHMER_RUN_PATTERN = /[\u1780-\u17ff]{3,}/g;
const ASCII_WORD_CHAR_PATTERN = /[a-z0-9_]/i;

const MAX_NEGATION_SCOPE_CHARS = 160;
const SENTENCE_SPLIT_PATTERN = /(?:\r?\n|[!?;。\u17D4\u17D5]|\.(?=\s|$))/;
const CONTRAST_SPLIT_PATTERN =
  /(?:,\s*)?(?:\b(?:but|however|although|though|whereas|instead|yet)\b|ប៉ុន្តែ|ផ្ទុយទៅវិញ|ទោះបីជា)/i;

/**
 * EN + KM negation-scope trigger pattern (linear-time, ReDoS-safe).
 * Protects positive achievement phrases ("no safety incidents", "without errors",
 * "not only ...", "No. 12", "គ្មានគ្រោះថ្នាក់", "គ្មានកំហុស").
 */
const NEGATION_TRIGGER_PATTERN =
  /(?:\bno\b(?!\s*\.\s*\d)(?!\s+(?:safety\s+incidents?|accidents?|incidents?|downtime|defects?|errors?|issues?|complaints?|delays?|penalties|violations?|findings?|problems?)\b)|\bwithout\b(?!\s+(?:\bany\s+)?(?:errors?|issues?|defects?|downtime|accidents?|incidents?|delays?|complaints?)\b)|\blacks?\b|\blacking\b|\black\s+of\b|\bnever\s+(?:used|worked\s+with|handled|managed|filed|done)\b|\bzero\s+(?:experience|knowledge|exposure|skills?)\b|\bnot\s+(?!only\b)(?:experienced|proficient|familiar|skilled|certified|versed)\b|\b(?:do|does|did|have|has)\s+not\s+(?:have|use|know|handle|manage|work\s+with)\b|\b(?:don't|doesn't|didn't|haven't|hasn't)\s+(?:have|use|know|handle|manage|work\s+with)\b|(?:មិនមាន|គ្មាន|ពុំមាន|មិនធ្លាប់|ពុំធ្លាប់|មិនចេះ|មិនស្គាល់|មិនទាន់មាន|ដោយគ្មាន)(?!\s*(?:គ្រោះថ្នាក់|កំហុស|បញ្ហា|ការយឺតយ៉ាវ)))/i;

/**
 * Strips negated EN + KM clauses (e.g. "No NSSF or GDT Tax on Salary...",
 * "without Workshop Supervision...", "lack of NestJS", "មិនមាន ប.ស.ស", "គ្មាន គ្រប់គ្រងរោងជាង")
 * bounded strictly to the current sub-clause (max 160 chars) before sentence terminators
 * or contrastive pivots ("but", "however", "ប៉ុន្តែ"), preserving positive mentions elsewhere.
 */
export function stripNegatedClauses(rawText: string): string {
  const normalized = normalizeBilingualText(rawText);
  if (!normalized) {
    return '';
  }

  const sentences = normalized.split(SENTENCE_SPLIT_PATTERN);
  const cleanedSentences: string[] = [];

  for (const sentence of sentences) {
    if (!sentence) {
      continue;
    }
    const subClauses = sentence.split(CONTRAST_SPLIT_PATTERN);
    const cleanedClauses: string[] = [];

    for (const clause of subClauses) {
      if (!clause) {
        continue;
      }
      const match = NEGATION_TRIGGER_PATTERN.exec(clause);
      if (!match || match.index === undefined) {
        cleanedClauses.push(clause);
      } else {
        const before = clause.slice(0, match.index);
        const after = clause.slice(match.index + MAX_NEGATION_SCOPE_CHARS);
        cleanedClauses.push(after ? `${before} ${after}` : before);
      }
    }

    if (cleanedClauses.length > 0) {
      cleanedSentences.push(cleanedClauses.join(' '));
    }
  }

  return cleanedSentences.join(' ');
}

function isPureAscii(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    if (value.charCodeAt(i) > 0x7f) {
      return false;
    }
  }
  return true;
}

const KM_WORD_SEGMENTER: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('km', { granularity: 'word' })
    : null;

function clampScore(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Number(Math.max(0, Math.min(100, value)).toFixed(4));
}

function tokenizeRaw(text: string): string[] {
  const normalized = normalizeBilingualText(text).toLowerCase();
  if (KM_WORD_SEGMENTER) {
    const tokens: string[] = [];
    for (const part of KM_WORD_SEGMENTER.segment(normalized)) {
      if (part.isWordLike || VALID_TOKEN_PATTERN.test(part.segment)) {
        const trimmed = part.segment.trim();
        if (trimmed.length > 0 && VALID_TOKEN_PATTERN.test(trimmed)) {
          tokens.push(trimmed);
        }
      }
    }
    return tokens;
  }

  return normalized
    .split(/[^a-z0-9\u1780-\u17ff+#]+/i)
    .filter((token) => token.length > 0);
}

function isStopword(token: string): boolean {
  return EN_STOPWORDS.has(token) || KM_STOPWORDS.has(token);
}

/**
 * Extracts overlapping Khmer character trigrams (`km3:<3 chars>`) across Khmer Unicode
 * runs so ICU `Intl.Segmenter('km')` under-segmentation on proper nouns or loanwords
 * still achieves strong lexical recall.
 */
export function extractKhmerCharTrigrams(
  text: string,
  maxTrigrams = MAX_KHMER_TRIGRAMS_PER_DOC,
): string[] {
  const normalized = normalizeBilingualText(text).toLowerCase();
  if (!KHMER_CHAR_PATTERN.test(normalized)) {
    return [];
  }
  const trigrams: string[] = [];
  const runs = normalized.match(KHMER_RUN_PATTERN);
  if (!runs) {
    return [];
  }
  for (const run of runs) {
    const chars = Array.from(run);
    for (let i = 0; i <= chars.length - 3; i += 1) {
      if (trigrams.length >= maxTrigrams) {
        return trigrams;
      }
      trigrams.push(`km3:${chars[i]}${chars[i + 1]}${chars[i + 2]}`);
    }
  }
  return trigrams;
}

/**
 * Bilingual BM25+ tokenizer combining `Intl.Segmenter('km')` word tokens (with EN+KM
 * stopword filtering) and overlapping Khmer character trigrams.
 */
export function tokenizeBilingualForBm25(text: string): {
  wordTokens: string[];
  khmerTrigrams: string[];
} {
  const raw = tokenizeRaw(text);
  const filtered = raw.filter((tok) => !isStopword(tok));
  const wordTokens = filtered.length > 0 ? filtered : raw;
  const khmerTrigrams = extractKhmerCharTrigrams(text);
  return { wordTokens, khmerTrigrams };
}

/**
 * Computes corpus-wide document frequencies and average document length over a set of
 * candidate CV documents for real Robertson-Sparck Jones IDF in `computeBm25PlusScore`.
 */
export function computeBm25CorpusStats(documents: readonly string[]): Bm25CorpusStats {
  const docFreqs: Record<string, number> = Object.create(null) as Record<
    string,
    number
  >;
  let totalLength = 0;
  let validDocs = 0;

  for (const doc of documents) {
    if (typeof doc !== 'string') continue;
    validDocs += 1;
    const { wordTokens, khmerTrigrams } = tokenizeBilingualForBm25(doc);
    totalLength += wordTokens.length;
    const uniqueInDoc = new Set<string>([...wordTokens, ...khmerTrigrams]);
    for (const term of uniqueInDoc) {
      if (DANGEROUS_PROTOTYPE_KEYS.has(term)) continue;
      docFreqs[term] = (docFreqs[term] ?? 0) + 1;
    }
  }

  return {
    totalDocs: validDocs,
    docFreqs,
    avgDocLength: validDocs > 0 ? Math.max(1, totalLength / validDocs) : BM25_PLUS_DEFAULTS.avgDocLength,
  };
}

/**
 * Enforces ASCII word boundaries for pure-ASCII skill patterns (so `'ts'`, `'rls'`, `'ppe'`
 * never false-match inside `"results"`, `"urls"`, `"stopped"`), while preserving substring
 * matching for patterns containing Khmer script `[\u1780-\u17FF]`.
 */
function hasValidSkillBoundary(
  haystack: string,
  pattern: string,
  endIndex: number,
): boolean {
  if (KHMER_CHAR_PATTERN.test(pattern) || !isPureAscii(pattern)) {
    return true;
  }

  const startIndex = endIndex - pattern.length + 1;
  if (startIndex < 0) {
    return false;
  }

  const firstChar = pattern[0];
  if (ASCII_WORD_CHAR_PATTERN.test(firstChar) && startIndex > 0) {
    const prevChar = haystack[startIndex - 1];
    if (ASCII_WORD_CHAR_PATTERN.test(prevChar)) {
      return false;
    }
  }

  const lastChar = pattern[pattern.length - 1];
  if (ASCII_WORD_CHAR_PATTERN.test(lastChar) && endIndex + 1 < haystack.length) {
    const nextChar = haystack[endIndex + 1];
    if (ASCII_WORD_CHAR_PATTERN.test(nextChar)) {
      return false;
    }
  }

  return true;
}

function projectSha256Token384(
  vec: Float64Array,
  token: string,
  weight = 1,
): void {
  const dim = OFFLINE_MINILM_CONFIG.dimensions;
  const h = createHash('sha256').update(token).digest();
  for (let k = 0; k < 4; k += 1) {
    const idx = ((h[k * 2] << 8) | h[k * 2 + 1]) % dim;
    const sign = (h[8 + k] & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  }
}

function lookupSectionWeight(
  sectionKey: string | undefined,
  weights: SectionWeightsConfig,
): number {
  if (!sectionKey) {
    return 1.0;
  }
  const normalized = sectionKey.trim().toUpperCase();
  if (normalized === 'EXPERIENCE') return weights.EXPERIENCE;
  if (normalized === 'SKILLS') return weights.SKILLS;
  if (normalized === 'SUMMARY') return weights.SUMMARY;
  if (normalized === 'EDUCATION') return weights.EDUCATION;
  if (normalized === 'LANGUAGES') return weights.LANGUAGES;
  return weights.OTHER;
}

@Injectable()
export class HybridScoringTaxonomyService {
  buildAhoCorasickTrie(skills: string[]): AhoCorasickTrieNode {
    const root: AhoCorasickTrieNode = {
      children: new Map(),
      fail: null,
      outputs: [],
    };

    const maxTriePatterns = MAX_REQUIRED_SKILLS * (1 + MAX_ALIAS_COUNT_PER_SKILL);
    const boundedSkills = skills.slice(0, maxTriePatterns);
    for (const rawSkill of boundedSkills) {
      if (typeof rawSkill !== 'string') {
        continue;
      }
      const normalized = normalizeBilingualText(rawSkill)
        .trim()
        .toLowerCase()
        .slice(0, MAX_SKILL_LENGTH);
      if (!normalized) {
        continue;
      }
      let node = root;
      for (let i = 0; i < normalized.length; i += 1) {
        const ch = normalized[i];
        let next = node.children.get(ch);
        if (!next) {
          next = { children: new Map(), fail: null, outputs: [] };
          node.children.set(ch, next);
        }
        node = next;
      }
      if (!node.outputs.includes(normalized)) {
        node.outputs.push(normalized);
      }
    }

    const queue: AhoCorasickTrieNode[] = [];
    for (const child of root.children.values()) {
      child.fail = root;
      queue.push(child);
    }

    while (queue.length > 0) {
      const current = queue.shift() as AhoCorasickTrieNode;
      for (const [ch, child] of current.children.entries()) {
        let failNode = current.fail;
        while (failNode && !failNode.children.has(ch)) {
          failNode = failNode.fail;
        }
        child.fail = failNode ? (failNode.children.get(ch) ?? root) : root;
        child.outputs = [...child.outputs, ...child.fail.outputs];
        queue.push(child);
      }
    }

    return root;
  }

  matchSkillsWithTrie(
    text: string,
    requiredSkills: string[],
    customAliases?: Record<string, string[]>,
  ): SkillMatchResult {
    const uniqueRequired = Array.from(
      new Set(
        requiredSkills
          .filter((s): s is string => typeof s === 'string')
          .map((s) =>
            normalizeBilingualText(s).trim().toLowerCase().slice(0, MAX_SKILL_LENGTH),
          )
          .filter(Boolean),
      ),
    ).slice(0, MAX_REQUIRED_SKILLS);
    if (uniqueRequired.length === 0) {
      return { matchedSkills: [], matchCount: 0, coverageRatio: 1 };
    }

    const normalizedCustomMap = new Map<string, string[]>();
    if (customAliases && typeof customAliases === 'object') {
      for (const [rawKey, rawAliases] of Object.entries(customAliases)) {
        if (DANGEROUS_PROTOTYPE_KEYS.has(rawKey)) {
          continue;
        }
        const normKey = normalizeBilingualText(rawKey)
          .trim()
          .toLowerCase()
          .slice(0, MAX_SKILL_LENGTH);
        if (normKey && Array.isArray(rawAliases)) {
          normalizedCustomMap.set(
            normKey,
            rawAliases
              .filter((a): a is string => typeof a === 'string')
              .slice(0, MAX_ALIAS_COUNT_PER_SKILL),
          );
        }
      }
    }

    const aliasToCanonical = new Map<string, string>();
    const triePatterns: string[] = [];

    for (const canonical of uniqueRequired) {
      aliasToCanonical.set(canonical, canonical);
      triePatterns.push(canonical);

      const defaultAliases = isSafeOwnKey(DEFAULT_BILINGUAL_SKILL_ALIASES, canonical)
        ? DEFAULT_BILINGUAL_SKILL_ALIASES[canonical]
        : [];
      const extraAliases = normalizedCustomMap.get(canonical) ?? [];

      for (const alias of [...defaultAliases, ...extraAliases]) {
        const normalizedAlias = normalizeBilingualText(alias)
          .trim()
          .toLowerCase()
          .slice(0, MAX_SKILL_LENGTH);
        if (!normalizedAlias) continue;
        aliasToCanonical.set(normalizedAlias, canonical);
        triePatterns.push(normalizedAlias);
      }
    }

    const root = this.buildAhoCorasickTrie(triePatterns);
    const haystack = stripNegatedClauses(text).toLowerCase();
    const matched = new Set<string>();

    let node: AhoCorasickTrieNode = root;
    for (let i = 0; i < haystack.length; i += 1) {
      const ch = haystack[i];
      while (node !== root && !node.children.has(ch)) {
        node = node.fail ?? root;
      }
      node = node.children.get(ch) ?? root;
      for (const out of node.outputs) {
        if (!hasValidSkillBoundary(haystack, out, i)) {
          continue;
        }
        const canonical = aliasToCanonical.get(out);
        if (canonical) {
          matched.add(canonical);
        }
      }
    }

    const matchedSkills = Array.from(matched).sort();
    return {
      matchedSkills,
      matchCount: matchedSkills.length,
      coverageRatio: matchedSkills.length / uniqueRequired.length,
    };
  }

  /**
   * Corpus-aware bilingual Lv & Zhai (2011) BM25+ lexical scoring:
   * - Uses `Intl.Segmenter('km')` word segmentation + overlapping Khmer character trigrams
   *   so under-segmented Khmer proper nouns / loanwords retain recall.
   * - Strips EN + KM stopwords so glue words never dilute IDF.
   * - Computes real Robertson-Sparck Jones IDF when `corpusStats` is supplied (falling back to
   *   `ln(2)` in single-document mode).
   * - Expands bilingual EN↔KM synonyms via `expandedQueryTerms` as additive recall without
   *   penalizing monolingual CVs.
   * - Applies `+ delta` strictly when `tf > 0` so zero-match CVs score strictly `0`.
   */
  computeBm25PlusScore(
    queryText: string,
    documentText: string,
    params: Bm25PlusParams = BM25_PLUS_DEFAULTS,
    options?: {
      corpusStats?: Bm25CorpusStats;
      expandedQueryTerms?: readonly string[];
    },
  ): number {
    const safeParams = resolveBm25PlusParams(params);
    const { wordTokens: queryWords, khmerTrigrams: queryTrigrams } =
      tokenizeBilingualForBm25(queryText);
    const { wordTokens: docWords, khmerTrigrams: docTrigrams } =
      tokenizeBilingualForBm25(documentText);

    const baseTerms = new Map<string, number>();
    for (const term of queryWords) {
      baseTerms.set(term, 1.0);
    }
    for (const tri of queryTrigrams) {
      if (!baseTerms.has(tri)) {
        baseTerms.set(tri, KHMER_TRIGRAM_QUERY_WEIGHT);
      }
    }

    const expandedOnlyTerms = new Map<string, number>();
    if (options?.expandedQueryTerms && options.expandedQueryTerms.length > 0) {
      const joinedExpanded = options.expandedQueryTerms
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .join(' ');
      if (joinedExpanded.length > 0) {
        const { wordTokens: expWords, khmerTrigrams: expTrigrams } =
          tokenizeBilingualForBm25(joinedExpanded);
        for (const term of expWords) {
          if (!baseTerms.has(term)) {
            expandedOnlyTerms.set(term, EXPANDED_TERM_QUERY_WEIGHT);
          }
        }
        for (const tri of expTrigrams) {
          if (!baseTerms.has(tri) && !expandedOnlyTerms.has(tri)) {
            expandedOnlyTerms.set(tri, EXPANDED_TRIGRAM_QUERY_WEIGHT);
          }
        }
      }
    }

    if ((baseTerms.size === 0 && expandedOnlyTerms.size === 0) || docWords.length === 0) {
      return 0;
    }

    const tfMap = new Map<string, number>();
    for (const token of docWords) {
      tfMap.set(token, (tfMap.get(token) ?? 0) + 1);
    }
    for (const tri of docTrigrams) {
      tfMap.set(tri, (tfMap.get(tri) ?? 0) + 1);
    }

    const corpus =
      options?.corpusStats &&
      Number.isFinite(options.corpusStats.totalDocs) &&
      options.corpusStats.totalDocs >= 1
        ? options.corpusStats
        : undefined;

    const docLen = docWords.length;
    const avgDl = Math.max(
      1,
      corpus && Number.isFinite(corpus.avgDocLength) && corpus.avgDocLength > 0
        ? corpus.avgDocLength
        : safeParams.avgDocLength,
    );
    const normFactor = Math.max(
      0.0001,
      1 - safeParams.b + safeParams.b * (docLen / avgDl),
    );

    const resolveIdf = (term: string): number => {
      if (!corpus) {
        return Math.log(2);
      }
      const n = corpus.totalDocs;
      const rawDf =
        corpus.docFreqs && isSafeOwnKey(corpus.docFreqs, term)
          ? corpus.docFreqs[term]
          : 0;
      const df =
        typeof rawDf === 'number' && Number.isFinite(rawDf)
          ? Math.max(0, Math.min(n, rawDf))
          : 0;
      return Math.log(1 + (n - df + 0.5) / (df + 0.5));
    };

    const scoreTerm = (term: string, termWeight: number): number => {
      const tf = tfMap.get(term) ?? 0;
      if (tf <= 0) {
        return 0;
      }
      const idf = resolveIdf(term);
      const numerator = tf * (safeParams.k1 + 1);
      const denominator = tf + safeParams.k1 * normFactor;
      return (
        termWeight *
        idf *
        (numerator / Math.max(0.0001, denominator) + safeParams.delta)
      );
    };

    let rawSum = 0;
    let maxPossible = 0;

    // Normalize against base query terms (or expanded terms when base query is empty)
    const denomTerms = baseTerms.size > 0 ? baseTerms : expandedOnlyTerms;
    for (const [term, weight] of denomTerms.entries()) {
      const idf = resolveIdf(term);
      maxPossible += weight * idf * (safeParams.k1 + 1 + safeParams.delta);
      rawSum += scoreTerm(term, weight);
    }

    // Add bilingual synonym/alias recall credit without inflating denominator
    if (baseTerms.size > 0 && expandedOnlyTerms.size > 0) {
      for (const [term, weight] of expandedOnlyTerms.entries()) {
        rawSum += scoreTerm(term, weight);
      }
    }

    if (rawSum <= 0 || maxPossible <= 0) {
      return 0;
    }

    return clampScore((rawSum / Math.max(0.0001, maxPossible)) * 100);
  }

  /**
   * Canonical 384-dimensional L2-normalized bilingual feature-hashed fallback embedding.
   * Uses identical SHA-256 4-projection signed hashing as `prisma/seed-jl-v1.ts`
   * (`buildDeterministicEmbedding384`) for 1:1 cosine similarity with seeded CVs,
   * while also indexing `Intl.Segmenter('km')` Khmer sub-words for unspaced Khmer queries.
   */
  computeLocalHashEmbedding384(text: string): number[] {
    const dims = OFFLINE_MINILM_CONFIG.dimensions;
    const vec = new Float64Array(dims);
    const normalized = normalizeBilingualText(text).toLowerCase();
    const rawTokens = normalized
      .split(/[^a-z0-9\u1780-\u17ff]+/)
      .filter((t) => t.length >= 2);

    if (rawTokens.length === 0) {
      return new Array<number>(dims).fill(0);
    }

    for (const tok of rawTokens) {
      projectSha256Token384(vec, tok, 1);
      if (KM_WORD_SEGMENTER && KHMER_CHAR_PATTERN.test(tok)) {
        for (const part of KM_WORD_SEGMENTER.segment(tok)) {
          const seg = part.segment.trim();
          if (seg.length >= 2 && seg !== tok && KHMER_CHAR_PATTERN.test(seg)) {
            projectSha256Token384(vec, seg, 0.5);
          }
        }
      }
    }

    let normSq = 0;
    for (let i = 0; i < dims; i += 1) {
      normSq += vec[i] * vec[i];
    }
    const norm = Math.sqrt(normSq);
    if (norm === 0) {
      return new Array<number>(dims).fill(0);
    }
    return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
  }

  computeCosineSimilarity(a: number[], b: number[]): number {
    const len = Math.min(a.length, b.length);
    if (len === 0) {
      return 0;
    }
    let dot = 0;
    let magA = 0;
    let magB = 0;
    for (let i = 0; i < len; i += 1) {
      const av = a[i];
      const bv = b[i];
      if (!Number.isFinite(av) || !Number.isFinite(bv)) {
        return 0;
      }
      dot += av * bv;
      magA += av * av;
      magB += bv * bv;
    }
    const denom = Math.sqrt(magA) * Math.sqrt(magB);
    if (!Number.isFinite(denom) || denom === 0) {
      return 0;
    }
    const sim = dot / denom;
    if (!Number.isFinite(sim)) {
      return 0;
    }
    return Math.max(0, Math.min(1, sim));
  }

  /**
   * Resolves experience recency multiplier.
   * When `yearsSinceRelevant` is omitted/null/non-finite (unknown), returns neutral `config.recent`
   * (1.0x default) rather than silently awarding the 1.2x `current` boost.
   */
  resolveRecencyMultiplier(
    yearsSinceRelevant?: number | null,
    config: RecencyMultipliers = DEFAULT_RECENCY,
  ): number {
    if (
      yearsSinceRelevant === undefined ||
      yearsSinceRelevant === null ||
      !Number.isFinite(yearsSinceRelevant)
    ) {
      return config.recent;
    }
    if (yearsSinceRelevant <= 1) {
      return config.current;
    }
    if (yearsSinceRelevant <= 3) {
      return config.recent;
    }
    return config.older;
  }

  /**
   * Assigns canonical `A | B | C | D` rank tier using unified `{ A: 85, B: 70, C: 50 }`
   * defaults (or snapshot-provided `tierCutoffs`). Failed knockouts are always Tier `D`.
   */
  assignRankTier(
    compositeScore: number,
    knockoutPassed: boolean,
    tierCutoffs?: Partial<TierCutoffs>,
  ): CandidateRankTier {
    if (!knockoutPassed || !Number.isFinite(compositeScore)) {
      return 'D';
    }
    const cutoffs = resolveTierCutoffs(tierCutoffs, DEFAULT_TIER_CUTOFFS);
    if (compositeScore >= cutoffs.A) {
      return 'A';
    }
    if (compositeScore >= cutoffs.B) {
      return 'B';
    }
    if (compositeScore >= cutoffs.C) {
      return 'C';
    }
    return 'D';
  }

  evaluateCandidate(input: HybridEvaluationInput): HybridEvaluationResult {
    const startedAt = Date.now();
    const rubric = normalizeRubricConfig(
      input.rubric,
      input.defaultRubricWeights,
      input.tierCutoffs,
    );
    const tierCutoffsUsed = resolveTierCutoffs(
      input.tierCutoffs ?? rubric.tierCutoffs,
      DEFAULT_TIER_CUTOFFS,
    );
    const bm25Params = resolveBm25PlusParams(input.bm25PlusParams);
    const sectionWeights = resolveSectionWeights(
      input.sectionWeights ?? rubric.sectionWeights,
    );

    const normalizedRequired = Array.from(
      new Set(
        input.requiredSkills
          .map((s) => normalizeBilingualText(s).trim().toLowerCase())
          .filter(Boolean),
      ),
    );
    const requiredSet = new Set(normalizedRequired);

    const knockoutList = Array.from(
      new Set(
        (rubric.knockoutSkills ?? [])
          .map((s) => normalizeBilingualText(s).trim().toLowerCase())
          .filter(Boolean),
      ),
    );

    const combinedTrieTargets = Array.from(
      new Set([...normalizedRequired, ...knockoutList]),
    );
    const combinedMatch = this.matchSkillsWithTrie(
      input.cvText,
      combinedTrieTargets,
      input.skillAliases,
    );

    const matchedRequiredSkills = combinedMatch.matchedSkills.filter((s) =>
      requiredSet.has(s),
    );
    const skillMatch: SkillMatchResult = {
      matchedSkills: matchedRequiredSkills,
      matchCount: matchedRequiredSkills.length,
      coverageRatio:
        normalizedRequired.length === 0
          ? 1
          : matchedRequiredSkills.length / normalizedRequired.length,
    };

    // Section-weighted deterministic credit when structured CV sections are provided
    const sectionSkillMatches: Record<string, string> = {};
    const skillCreditMap = new Map<string, number>();

    const nonEmptySections = input.sections
      ? Object.entries(input.sections).filter(
          ([, text]) => typeof text === 'string' && text.trim().length > 0,
        )
      : [];

    if (nonEmptySections.length > 0 && normalizedRequired.length > 0) {
      for (const [secKey, secText] of nonEmptySections) {
        const secWeight = lookupSectionWeight(secKey, sectionWeights);
        const secMatch = this.matchSkillsWithTrie(
          secText as string,
          normalizedRequired,
          input.skillAliases,
        );
        for (const matchedSkill of secMatch.matchedSkills) {
          const prev = skillCreditMap.get(matchedSkill) ?? 0;
          if (secWeight > prev) {
            skillCreditMap.set(matchedSkill, Math.min(1, secWeight));
            sectionSkillMatches[matchedSkill] = secKey.toUpperCase();
          }
        }
      }
      // Any skill matched in full cvText outside named buckets gets OTHER weight
      for (const skill of matchedRequiredSkills) {
        if (!skillCreditMap.has(skill)) {
          skillCreditMap.set(skill, Math.min(1, sectionWeights.OTHER));
          sectionSkillMatches[skill] = 'OTHER';
        }
      }
    } else {
      // Backwards-compatible raw-text mode: direct matches receive full 1.0 credit
      for (const skill of matchedRequiredSkills) {
        skillCreditMap.set(skill, 1.0);
      }
    }

    // Apply adjacent / skill-graph partial credit (never double-counting above 1.0)
    const adjacentSkillsCredited: AdjacentSkillMatch[] = [];
    const synonymKnockoutMatches = new Set<string>();
    if (input.adjacentSkillMatches && input.adjacentSkillMatches.length > 0) {
      const bestAdjBySkill = new Map<
        string,
        { match: AdjacentSkillMatch; credit: number }
      >();

      for (const rawAdj of input.adjacentSkillMatches) {
        if (!rawAdj || typeof rawAdj.skill !== 'string') continue;
        const normSkill = normalizeBilingualText(rawAdj.skill).trim().toLowerCase();
        if (!normSkill) continue;

        const baseWeight =
          typeof rawAdj.creditWeight === 'number' && Number.isFinite(rawAdj.creditWeight)
            ? Math.max(0, Math.min(1, rawAdj.creditWeight))
            : 0;
        if (baseWeight <= 0) continue;

        if (rawAdj.relationType === 'SYNONYM_OF' && baseWeight >= 1) {
          synonymKnockoutMatches.add(normSkill);
        }

        if (!requiredSet.has(normSkill)) continue;

        const secMult = rawAdj.section
          ? Math.min(1, lookupSectionWeight(rawAdj.section, sectionWeights))
          : 1.0;
        const effectiveCredit = Math.min(1, Number((baseWeight * secMult).toFixed(4)));
        const existingDirect = skillCreditMap.get(normSkill) ?? 0;

        if (effectiveCredit > existingDirect) {
          const prevBest = bestAdjBySkill.get(normSkill);
          if (!prevBest || effectiveCredit > prevBest.credit) {
            bestAdjBySkill.set(normSkill, {
              match: { ...rawAdj, skill: normSkill, creditWeight: effectiveCredit },
              credit: effectiveCredit,
            });
          }
        }
      }

      for (const [skill, entry] of bestAdjBySkill.entries()) {
        skillCreditMap.set(skill, entry.credit);
        if (entry.match.section && !sectionSkillMatches[skill]) {
          sectionSkillMatches[skill] = entry.match.section.toUpperCase();
        }
        adjacentSkillsCredited.push(entry.match);
      }
    }

    let weightedCreditSum = 0;
    for (const reqSkill of normalizedRequired) {
      weightedCreditSum += skillCreditMap.get(reqSkill) ?? 0;
    }
    const weightedSkillCoverage =
      normalizedRequired.length === 0
        ? 1
        : Number(
            Math.max(0, Math.min(1, weightedCreditSum / normalizedRequired.length)).toFixed(
              4,
            ),
          );

    // Knockout checks: (1) required knockout skills + (2) minYearsExperience when configured
    const directAndSynonymSet = new Set([
      ...combinedMatch.matchedSkills,
      ...synonymKnockoutMatches,
    ]);
    const missingKnockoutSkills = knockoutList.filter(
      (req) => !directAndSynonymSet.has(req),
    );
    const knockoutReasons: string[] = missingKnockoutSkills.map(
      (s) => `MISSING_KNOCKOUT_SKILL:${s}`,
    );

    const effectiveMinYears =
      typeof input.minYearsExperience === 'number' &&
      Number.isFinite(input.minYearsExperience) &&
      input.minYearsExperience > 0
        ? Math.min(MAX_MIN_YEARS_EXPERIENCE, input.minYearsExperience)
        : rubric.minYearsExperience;

    let minYearsExperiencePassed: boolean | null = null;
    if (
      effectiveMinYears !== undefined &&
      effectiveMinYears > 0 &&
      input.inferredYearsExperience !== undefined &&
      input.inferredYearsExperience !== null &&
      Number.isFinite(input.inferredYearsExperience)
    ) {
      minYearsExperiencePassed = input.inferredYearsExperience >= effectiveMinYears;
      if (!minYearsExperiencePassed) {
        knockoutReasons.push(
          `BELOW_MIN_YEARS_EXPERIENCE:${input.inferredYearsExperience}<${effectiveMinYears}`,
        );
      }
    }

    const knockoutPassed =
      missingKnockoutSkills.length === 0 && minYearsExperiencePassed !== false;

    const recencyMultiplier = this.resolveRecencyMultiplier(
      input.yearsSinceRelevantExperience,
      rubric.recencyMultipliers ?? DEFAULT_RECENCY,
    );

    const preferredEduRaw = rubric.preferredEducationTier ?? 'BACHELOR';
    const preferredEdu: EducationTier = isSafeOwnKey(EDUCATION_RANK, preferredEduRaw)
      ? preferredEduRaw
      : 'BACHELOR';

    const hasKnownCandidateEdu =
      typeof input.educationTier === 'string' &&
      isSafeOwnKey(EDUCATION_RANK, input.educationTier);

    const educationScore = hasKnownCandidateEdu
      ? EDUCATION_RANK[input.educationTier as EducationTier] >=
        EDUCATION_RANK[preferredEdu]
        ? 100
        : (EDUCATION_RANK[input.educationTier as EducationTier] /
            EDUCATION_RANK[preferredEdu]) *
          100
      : NEUTRAL_UNKNOWN_EDUCATION_SCORE;

    const rawDet =
      (weightedSkillCoverage * 80 + (educationScore / 100) * 20) * recencyMultiplier;
    const detScore = clampScore(rawDet);

    const queryText = [input.jobDescriptionText, ...input.requiredSkills].join(' ');
    const usedCorpusIdf = Boolean(
      input.corpusStats &&
        Number.isFinite(input.corpusStats.totalDocs) &&
        input.corpusStats.totalDocs >= 1,
    );
    const bm25Score = this.computeBm25PlusScore(queryText, input.cvText, bm25Params, {
      corpusStats: input.corpusStats,
      expandedQueryTerms: input.expandedQueryTerms,
    });

    const hasCallerVectors = Boolean(
      input.cvEmbedding &&
        input.cvEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions &&
        input.jobEmbedding &&
        input.jobEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions,
    );

    const cvEmbedding =
      input.cvEmbedding && input.cvEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions
        ? input.cvEmbedding
        : this.computeLocalHashEmbedding384(input.cvText);
    const jobEmbedding =
      input.jobEmbedding && input.jobEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions
        ? input.jobEmbedding
        : this.computeLocalHashEmbedding384(queryText);

    const embeddingEngine: EmbeddingEngineTag =
      input.embeddingEngine ??
      (hasCallerVectors ? 'ONNX_E5_SMALL_INT8' : 'HASH_FALLBACK_384');

    const semanticScore = clampScore(
      this.computeCosineSimilarity(cvEmbedding, jobEmbedding) * 100,
    );

    const detWeight = Math.max(0, rubric.detWeight);
    const bm25Weight = Math.max(0, rubric.bm25Weight);
    const semanticWeight = Math.max(0, rubric.semanticWeight);
    const totalWeight = detWeight + bm25Weight + semanticWeight;
    const safeWeight = totalWeight > 0 ? totalWeight : 1;

    const compositeScore = clampScore(
      (detScore * detWeight +
        bm25Score * bm25Weight +
        semanticScore * semanticWeight) /
        safeWeight,
    );

    const rankTier = this.assignRankTier(
      compositeScore,
      knockoutPassed,
      tierCutoffsUsed,
    );

    const embeddingLabel =
      embeddingEngine === 'ONNX_E5_SMALL_INT8'
        ? `ONNX_E5_SMALL_INT8 (${LOCAL_ONNX_EMBEDDING_CONFIG.modelId})`
        : embeddingEngine === 'ONNX_MINILM_INT8'
          ? `ONNX_MINILM_INT8 (${process.env.ONNX_MODEL_PATH || OFFLINE_MINILM_CONFIG.modelId})`
          : `HASH_FALLBACK_384 (${DETERMINISTIC_EMBEDDING_LABEL})`;

    const eduLabel = hasKnownCandidateEdu
      ? String(input.educationTier)
      : 'UNKNOWN (neutral 50)';

    const explainLines = [
      `Aho-Corasick (EN/KM) matched ${skillMatch.matchCount}/${normalizedRequired.length} required skills${adjacentSkillsCredited.length > 0 ? ` (+${adjacentSkillsCredited.length} adjacent graph inferences, weightedCoverage=${(weightedSkillCoverage * 100).toFixed(1)}%)` : ''}.`,
      `Deterministic S_det=${detScore} (recency=${recencyMultiplier}x, education=${eduLabel}).`,
      `BM25+ (k1=${bm25Params.k1}, b=${bm25Params.b}, delta=${bm25Params.delta}, Intl.Segmenter('km')+km3, idf=${usedCorpusIdf ? `corpus(N=${input.corpusStats!.totalDocs})` : 'single-doc'})=${bm25Score}.`,
      `${embeddingLabel} semantic=${semanticScore}.`,
      knockoutPassed
        ? `Knockout filter passed -> Composite=${compositeScore} (cutoffs A>=${tierCutoffsUsed.A}/B>=${tierCutoffsUsed.B}/C>=${tierCutoffsUsed.C}) -> Tier ${rankTier}.`
        : `Knockout filter failed (${knockoutReasons.join(', ')}) -> Forced Tier D.`,
      `Cost: $0.00 marginal API cost (0 external API calls).`,
    ];

    return {
      scores: {
        detScore,
        bm25Score,
        semanticScore,
        compositeScore,
        recencyMultiplier,
        educationScore: Number(educationScore.toFixed(2)),
      },
      rankTier,
      knockoutPassed,
      missingKnockoutSkills,
      knockoutReasons,
      minYearsExperiencePassed,
      skillMatch,
      adjacentSkillsCredited,
      weightedSkillCoverage,
      sectionSkillMatches,
      cvEmbedding,
      embeddingEngine,
      tierCutoffsUsed,
      usedCorpusIdf,
      explainLines,
      externalApiCalls: 0,
      marginalCostUsd: 0,
      processingMs: Date.now() - startedAt,
    };
  }
}
