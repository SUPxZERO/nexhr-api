import { Injectable } from '@nestjs/common';

export type EducationTier = 'HIGH_SCHOOL' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'PHD';
export type CandidateRankTier = 'A' | 'B' | 'C' | 'D';

export interface Bm25PlusParams {
  k1: number;
  b: number;
  delta: number;
  avgDocLength: number;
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

export const DEFAULT_RUBRIC_WEIGHTS: RubricConfig = {
  detWeight: 0.45,
  bm25Weight: 0.3,
  semanticWeight: 0.25,
  knockoutSkills: [],
  preferredEducationTier: 'BACHELOR',
  recencyMultipliers: {
    current: 1.2,
    recent: 1.0,
    older: 0.8,
  },
};

export const DETERMINISTIC_EMBEDDING_LABEL =
  'Deterministic 384d bilingual hash embedding (pluggable ONNX_MODEL_PATH hook)';

/**
 * Normalizes rubric weights from either flat keys (`detWeight`/`bm25Weight`/`semanticWeight`)
 * or nested keys (`weights.{det,bm25,sem}`), defaulting to 0.45 / 0.30 / 0.25.
 */
export function normalizeRubricConfig(raw: unknown): RubricConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_RUBRIC_WEIGHTS };
  }

  const obj = raw as Record<string, unknown>;
  const nested =
    obj.weights && typeof obj.weights === 'object'
      ? (obj.weights as Record<string, unknown>)
      : undefined;

  const pickWeight = (
    flatKey: 'detWeight' | 'bm25Weight' | 'semanticWeight',
    nestedKey: 'det' | 'bm25' | 'sem',
    fallback: number,
  ): number => {
    const flatVal = obj[flatKey];
    if (typeof flatVal === 'number' && Number.isFinite(flatVal)) {
      return flatVal;
    }
    const nestedVal = nested?.[nestedKey];
    if (typeof nestedVal === 'number' && Number.isFinite(nestedVal)) {
      return nestedVal;
    }
    return fallback;
  };

  const preferredRaw = obj.preferredEducationTier;
  const preferredEducationTier: EducationTier =
    preferredRaw === 'HIGH_SCHOOL' ||
    preferredRaw === 'ASSOCIATE' ||
    preferredRaw === 'BACHELOR' ||
    preferredRaw === 'MASTER' ||
    preferredRaw === 'PHD'
      ? preferredRaw
      : 'BACHELOR';

  const recencyRaw =
    obj.recencyMultipliers && typeof obj.recencyMultipliers === 'object'
      ? (obj.recencyMultipliers as Partial<RecencyMultipliers>)
      : undefined;

  return {
    detWeight: pickWeight('detWeight', 'det', DEFAULT_RUBRIC_WEIGHTS.detWeight),
    bm25Weight: pickWeight('bm25Weight', 'bm25', DEFAULT_RUBRIC_WEIGHTS.bm25Weight),
    semanticWeight: pickWeight('semanticWeight', 'sem', DEFAULT_RUBRIC_WEIGHTS.semanticWeight),
    knockoutSkills: Array.isArray(obj.knockoutSkills)
      ? obj.knockoutSkills.filter((s): s is string => typeof s === 'string')
      : [],
    preferredEducationTier,
    recencyMultipliers: {
      current:
        typeof recencyRaw?.current === 'number' && Number.isFinite(recencyRaw.current)
          ? recencyRaw.current
          : DEFAULT_RECENCY.current,
      recent:
        typeof recencyRaw?.recent === 'number' && Number.isFinite(recencyRaw.recent)
          ? recencyRaw.recent
          : DEFAULT_RECENCY.recent,
      older:
        typeof recencyRaw?.older === 'number' && Number.isFinite(recencyRaw.older)
          ? recencyRaw.older
          : DEFAULT_RECENCY.older,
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

const DEFAULT_RECENCY: RecencyMultipliers = {
  current: 1.2,
  recent: 1.0,
  older: 0.8,
};

const VALID_TOKEN_PATTERN = /[a-z0-9\u1780-\u17ff+#]+/i;

const KM_WORD_SEGMENTER: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('km', { granularity: 'word' })
    : null;

function clampScore(value: number): number {
  return Number(Math.max(0, Math.min(100, value)).toFixed(4));
}

function tokenize(text: string): string[] {
  const normalized = text.toLowerCase();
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

@Injectable()
export class HybridScoringTaxonomyService {
  buildAhoCorasickTrie(skills: string[]): AhoCorasickTrieNode {
    const root: AhoCorasickTrieNode = {
      children: new Map(),
      fail: null,
      outputs: [],
    };

    for (const rawSkill of skills) {
      const normalized = rawSkill.trim().toLowerCase();
      if (!normalized) {
        continue;
      }
      let node = root;
      for (const ch of normalized) {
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
      new Set(requiredSkills.map((s) => s.trim().toLowerCase()).filter(Boolean)),
    );
    if (uniqueRequired.length === 0) {
      return { matchedSkills: [], matchCount: 0, coverageRatio: 1 };
    }

    const aliasToCanonical = new Map<string, string>();
    const triePatterns: string[] = [];

    for (const canonical of uniqueRequired) {
      aliasToCanonical.set(canonical, canonical);
      triePatterns.push(canonical);

      const defaultAliases = DEFAULT_BILINGUAL_SKILL_ALIASES[canonical] ?? [];
      const extraAliases =
        customAliases?.[canonical] ??
        customAliases?.[
          Object.keys(customAliases ?? {}).find((k) => k.trim().toLowerCase() === canonical) ?? ''
        ] ??
        [];

      for (const alias of [...defaultAliases, ...extraAliases]) {
        const normalizedAlias = alias.trim().toLowerCase();
        if (!normalizedAlias) continue;
        aliasToCanonical.set(normalizedAlias, canonical);
        triePatterns.push(normalizedAlias);
      }
    }

    const root = this.buildAhoCorasickTrie(triePatterns);
    const haystack = text.toLowerCase();
    const matched = new Set<string>();

    let node: AhoCorasickTrieNode = root;
    for (const ch of haystack) {
      while (node !== root && !node.children.has(ch)) {
        node = node.fail ?? root;
      }
      node = node.children.get(ch) ?? root;
      for (const out of node.outputs) {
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

  computeBm25PlusScore(
    queryText: string,
    documentText: string,
    params: Bm25PlusParams = BM25_PLUS_DEFAULTS,
  ): number {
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
    const avgDl = Math.max(1, params.avgDocLength);
    const normFactor = 1 - params.b + params.b * (docLen / avgDl);

    // Fixed single-doc IDF baseline (ln(2) ≈ 0.6931) scaled by query length for 0-100 stability
    const baseIdf = Math.log(2);
    let rawSum = 0;

    for (const term of queryTerms) {
      const tf = tfMap.get(term) ?? 0;
      if (tf === 0) {
        rawSum += baseIdf * params.delta;
        continue;
      }
      const numerator = tf * (params.k1 + 1);
      const denominator = tf + params.k1 * normFactor;
      rawSum += baseIdf * (numerator / denominator + params.delta);
    }

    const maxPossible = queryTerms.length * baseIdf * (params.k1 + 1 + params.delta);
    return clampScore((rawSum / Math.max(0.0001, maxPossible)) * 100);
  }

  computeLocalHashEmbedding384(text: string): number[] {
    const dims = OFFLINE_MINILM_CONFIG.dimensions;
    const vector = new Array<number>(dims).fill(0);
    const tokens = tokenize(text);

    for (const token of tokens) {
      let hash = 2166136261;
      for (let i = 0; i < token.length; i += 1) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      const index = Math.abs(hash) % dims;
      const sign = hash & 1 ? 1 : -1;
      vector[index] += sign;
    }

    const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0));
    if (norm === 0) {
      return vector;
    }
    return vector.map((v) => Number((v / norm).toFixed(6)));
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
      dot += a[i] * b[i];
      magA += a[i] * a[i];
      magB += b[i] * b[i];
    }
    const denom = Math.sqrt(magA) * Math.sqrt(magB);
    if (denom === 0) {
      return 0;
    }
    return Math.max(0, Math.min(1, dot / denom));
  }

  resolveRecencyMultiplier(
    yearsSinceRelevant?: number,
    config: RecencyMultipliers = DEFAULT_RECENCY,
  ): number {
    if (yearsSinceRelevant === undefined || yearsSinceRelevant <= 1) {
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
    const rubric = normalizeRubricConfig(input.rubric);
    const skillMatch = this.matchSkillsWithTrie(
      input.cvText,
      input.requiredSkills,
      input.skillAliases,
    );

    const knockoutList = (rubric.knockoutSkills ?? [])
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    const missingKnockoutSkills = knockoutList.filter(
      (req) => !skillMatch.matchedSkills.includes(req),
    );
    const knockoutPassed = missingKnockoutSkills.length === 0;

    const recencyMultiplier = this.resolveRecencyMultiplier(
      input.yearsSinceRelevantExperience,
      rubric.recencyMultipliers ?? DEFAULT_RECENCY,
    );

    const preferredEdu = rubric.preferredEducationTier ?? 'BACHELOR';
    const candidateEdu = input.educationTier ?? 'BACHELOR';
    const educationScore =
      EDUCATION_RANK[candidateEdu] >= EDUCATION_RANK[preferredEdu]
        ? 100
        : (EDUCATION_RANK[candidateEdu] / EDUCATION_RANK[preferredEdu]) * 100;

    const rawDet = (skillMatch.coverageRatio * 80 + (educationScore / 100) * 20) * recencyMultiplier;
    const detScore = clampScore(rawDet);

    const queryText = [input.jobDescriptionText, ...input.requiredSkills].join(' ');
    const bm25Score = this.computeBm25PlusScore(queryText, input.cvText, BM25_PLUS_DEFAULTS);

    const cvEmbedding =
      input.cvEmbedding && input.cvEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions
        ? input.cvEmbedding
        : this.computeLocalHashEmbedding384(input.cvText);
    const jobEmbedding =
      input.jobEmbedding && input.jobEmbedding.length === OFFLINE_MINILM_CONFIG.dimensions
        ? input.jobEmbedding
        : this.computeLocalHashEmbedding384(queryText);

    const semanticScore = clampScore(this.computeCosineSimilarity(cvEmbedding, jobEmbedding) * 100);

    const totalWeight =
      Math.max(0, rubric.detWeight) +
      Math.max(0, rubric.bm25Weight) +
      Math.max(0, rubric.semanticWeight);
    const safeWeight = totalWeight > 0 ? totalWeight : 1;

    const compositeScore = clampScore(
      (detScore * rubric.detWeight +
        bm25Score * rubric.bm25Weight +
        semanticScore * rubric.semanticWeight) /
        safeWeight,
    );

    const rankTier = this.assignRankTier(compositeScore, knockoutPassed);

    const onnxLoaded = Boolean(process.env.ONNX_MODEL_PATH && input.cvEmbedding && input.jobEmbedding);
    const embeddingLabel = onnxLoaded
      ? `ONNX MiniLM-L12-v2 (${process.env.ONNX_MODEL_PATH})`
      : DETERMINISTIC_EMBEDDING_LABEL;

    const explainLines = [
      `Aho-Corasick (EN/KM) matched ${skillMatch.matchCount}/${input.requiredSkills.length} required skills.`,
      `Deterministic S_det=${detScore} (recency=${recencyMultiplier}x, education=${candidateEdu}).`,
      `BM25+ (k1=${BM25_PLUS_DEFAULTS.k1}, b=${BM25_PLUS_DEFAULTS.b}, delta=${BM25_PLUS_DEFAULTS.delta}, Intl.Segmenter('km'))=${bm25Score}.`,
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
