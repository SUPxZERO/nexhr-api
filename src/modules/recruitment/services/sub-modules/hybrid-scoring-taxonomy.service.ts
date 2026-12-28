import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';

export type EducationTier = 'HIGH_SCHOOL' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'PHD';
export type CandidateRankTier = 'A' | 'B' | 'C' | 'D';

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
}

export interface OfflineMiniLmConfig {
  modelId: 'paraphrase-multilingual-MiniLM-L12-v2';
  quantization: 'INT8';
  dimensions: 384;
  allowRemoteModels: false;
  modelPath: '/app/models/';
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
}

export interface HybridEvaluationInput {
  cvText: string;
  requiredSkills: string[];
  jobDescriptionText: string;
  rubric: RubricConfig;
  yearsSinceRelevantExperience?: number;
  educationTier?: EducationTier;
  cvEmbedding?: number[];
  jobEmbedding?: number[];
  skillAliases?: Record<string, string[]>;
  bm25PlusParams?: Partial<Bm25PlusParams>;
  defaultRubricWeights?: Partial<
    Pick<RubricConfig, 'detWeight' | 'bm25Weight' | 'semanticWeight'>
  >;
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
  skillMatch: SkillMatchResult;
  cvEmbedding: number[];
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
};

export const DETERMINISTIC_EMBEDDING_LABEL =
  'Deterministic 384d bilingual hash embedding (pluggable ONNX_MODEL_PATH hook)';

export const MAX_SCORING_TEXT_LENGTH = 200_000;
export const MAX_REQUIRED_SKILLS = 200;
export const MAX_SKILL_LENGTH = 128;
export const MAX_ALIAS_COUNT_PER_SKILL = 30;
export const MAX_RUBRIC_WEIGHT = 100;
export const MAX_RECENCY_MULTIPLIER = 10;

const DANGEROUS_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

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
 * Normalizes rubric weights from either flat keys (`detWeight`/`bm25Weight`/`semanticWeight`)
 * or nested keys (`weights.{det,bm25,sem}`), defaulting to 0.45 / 0.30 / 0.25 (or optional
 * RECRUITMENT snapshot override defaults) and clamping all weights and recency multipliers `>= 0`.
 */
export function normalizeRubricConfig(
  raw: unknown,
  defaultOverrides?: Partial<
    Pick<RubricConfig, 'detWeight' | 'bm25Weight' | 'semanticWeight'>
  >,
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

  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_RUBRIC_WEIGHTS,
      detWeight: defaultDet,
      bm25Weight: defaultBm25,
      semanticWeight: defaultSem,
      recencyMultipliers: { ...DEFAULT_RECENCY },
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
    fallback: number,
  ): number => {
    if (isSafeOwnKey(obj, flatKey)) {
      const flatVal = obj[flatKey];
      if (typeof flatVal === 'number' && Number.isFinite(flatVal)) {
        return Math.min(MAX_RUBRIC_WEIGHT, Math.max(0, flatVal));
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

  return {
    detWeight: pickWeight('detWeight', 'det', defaultDet),
    bm25Weight: pickWeight('bm25Weight', 'bm25', defaultBm25),
    semanticWeight: pickWeight('semanticWeight', 'sem', defaultSem),
    knockoutSkills:
      isSafeOwnKey(obj, 'knockoutSkills') && Array.isArray(obj.knockoutSkills)
        ? obj.knockoutSkills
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
const ASCII_WORD_CHAR_PATTERN = /[a-z0-9_]/i;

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

function tokenize(text: string): string[] {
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
    const haystack = normalizeBilingualText(text).toLowerCase();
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
   * Lv & Zhai (2011) BM25+ lexical scoring with `Intl.Segmenter('km')` Khmer word segmentation.
   * Applies the lower-bound `+ delta` strictly when `tf > 0` so zero-match CVs score `0`.
   */
  computeBm25PlusScore(
    queryText: string,
    documentText: string,
    params: Bm25PlusParams = BM25_PLUS_DEFAULTS,
  ): number {
    const safeParams = resolveBm25PlusParams(params);
    const queryTerms = Array.from(new Set(tokenize(queryText)));
    const docTokens = tokenize(documentText);
    if (queryTerms.length === 0 || docTokens.length === 0) {
      return 0;
    }

    const tfMap = new Map<string, number>();
    for (const token of docTokens) {
      tfMap.set(token, (tfMap.get(token) ?? 0) + 1);
    }

    const docLen = docTokens.length;
    const avgDl = Math.max(1, safeParams.avgDocLength);
    const normFactor = Math.max(
      0.0001,
      1 - safeParams.b + safeParams.b * (docLen / avgDl),
    );

    // Fixed single-doc IDF baseline (ln(2) ≈ 0.6931) scaled by query length for 0-100 stability
    const baseIdf = Math.log(2);
    let rawSum = 0;

    for (const term of queryTerms) {
      const tf = tfMap.get(term) ?? 0;
      if (tf <= 0) {
        continue;
      }
      const numerator = tf * (safeParams.k1 + 1);
      const denominator = tf + safeParams.k1 * normFactor;
      rawSum += baseIdf * (numerator / Math.max(0.0001, denominator) + safeParams.delta);
    }

    const maxPossible =
      queryTerms.length * baseIdf * (safeParams.k1 + 1 + safeParams.delta);
    return clampScore((rawSum / Math.max(0.0001, maxPossible)) * 100);
  }

  /**
   * Canonical 384-dimensional L2-normalized bilingual feature-hashed embedding.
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

  resolveRecencyMultiplier(
    yearsSinceRelevant?: number,
    config: RecencyMultipliers = DEFAULT_RECENCY,
  ): number {
    if (
      yearsSinceRelevant === undefined ||
      !Number.isFinite(yearsSinceRelevant) ||
      yearsSinceRelevant <= 1
    ) {
      return config.current;
    }
    if (yearsSinceRelevant <= 3) {
      return config.recent;
    }
    return config.older;
  }

  assignRankTier(compositeScore: number, knockoutPassed: boolean): CandidateRankTier {
    if (!knockoutPassed) {
      return 'D';
    }
    if (compositeScore >= 80) {
      return 'A';
    }
    if (compositeScore >= 65) {
      return 'B';
    }
    if (compositeScore >= 50) {
      return 'C';
    }
    return 'D';
  }

  evaluateCandidate(input: HybridEvaluationInput): HybridEvaluationResult {
    const startedAt = Date.now();
    const rubric = normalizeRubricConfig(input.rubric, input.defaultRubricWeights);
    const bm25Params = resolveBm25PlusParams(input.bm25PlusParams);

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

    const missingKnockoutSkills = knockoutList.filter(
      (req) => !combinedMatch.matchedSkills.includes(req),
    );
    const knockoutPassed = missingKnockoutSkills.length === 0;

    const recencyMultiplier = this.resolveRecencyMultiplier(
      input.yearsSinceRelevantExperience,
      rubric.recencyMultipliers ?? DEFAULT_RECENCY,
    );

    const preferredEduRaw = rubric.preferredEducationTier ?? 'BACHELOR';
    const preferredEdu: EducationTier = isSafeOwnKey(EDUCATION_RANK, preferredEduRaw)
      ? preferredEduRaw
      : 'BACHELOR';
    const candidateEduRaw = input.educationTier ?? 'BACHELOR';
    const candidateEdu: EducationTier = isSafeOwnKey(EDUCATION_RANK, candidateEduRaw)
      ? candidateEduRaw
      : 'BACHELOR';
    const educationScore =
      EDUCATION_RANK[candidateEdu] >= EDUCATION_RANK[preferredEdu]
        ? 100
        : (EDUCATION_RANK[candidateEdu] / EDUCATION_RANK[preferredEdu]) * 100;

    const rawDet =
      (skillMatch.coverageRatio * 80 + (educationScore / 100) * 20) * recencyMultiplier;
    const detScore = clampScore(rawDet);

    const queryText = [input.jobDescriptionText, ...input.requiredSkills].join(' ');
    const bm25Score = this.computeBm25PlusScore(queryText, input.cvText, bm25Params);

    const cvEmbedding =
      input.cvEmbedding && input.cvEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions
        ? input.cvEmbedding
        : this.computeLocalHashEmbedding384(input.cvText);
    const jobEmbedding =
      input.jobEmbedding && input.jobEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions
        ? input.jobEmbedding
        : this.computeLocalHashEmbedding384(queryText);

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

    const rankTier = this.assignRankTier(compositeScore, knockoutPassed);

    const onnxLoaded = Boolean(
      process.env.ONNX_MODEL_PATH && input.cvEmbedding && input.jobEmbedding,
    );
    const embeddingLabel = onnxLoaded
      ? `ONNX MiniLM-L12-v2 (${process.env.ONNX_MODEL_PATH})`
      : DETERMINISTIC_EMBEDDING_LABEL;

    const explainLines = [
      `Aho-Corasick (EN/KM) matched ${skillMatch.matchCount}/${normalizedRequired.length} required skills.`,
      `Deterministic S_det=${detScore} (recency=${recencyMultiplier}x, education=${candidateEdu}).`,
      `BM25+ (k1=${bm25Params.k1}, b=${bm25Params.b}, delta=${bm25Params.delta}, Intl.Segmenter('km'))=${bm25Score}.`,
      `${embeddingLabel} semantic=${semanticScore}.`,
      knockoutPassed
        ? `Knockout filter passed -> Composite=${compositeScore} -> Tier ${rankTier}.`
        : `Knockout filter failed (missing: ${missingKnockoutSkills.join(', ')}) -> Forced Tier D.`,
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
      skillMatch,
      cvEmbedding,
      explainLines,
      externalApiCalls: 0,
      marginalCostUsd: 0,
      processingMs: Date.now() - startedAt,
    };
  }
}
