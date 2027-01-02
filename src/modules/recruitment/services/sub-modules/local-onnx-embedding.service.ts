import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export const EMBEDDING_PROVIDER_PORT = Symbol('EMBEDDING_PROVIDER_PORT');
export const LOCAL_RERANKER_PORT = Symbol('LOCAL_RERANKER_PORT');
export const LOCAL_ONNX_EMBEDDING_OPTIONS = Symbol(
  'LOCAL_ONNX_EMBEDDING_OPTIONS',
);

export const LOCAL_ONNX_DEFAULT_MODEL_ID = 'Xenova/multilingual-e5-small';
export const LOCAL_ONNX_RERANKER_MODEL_ID =
  'jinaai/jina-reranker-v2-base-multilingual';
export const LOCAL_EMBEDDING_DIMENSIONS = 384 as const;
export const MAX_RERANK_CANDIDATES = 20 as const;
export const MAX_EMBEDDING_INPUT_CHARS = 120_000;
export const SECTION_CHUNK_MAX_CHARS = 1_200;
export const SECTION_CHUNK_OVERLAP_CHARS = 150;
export const SECTION_MAX_CHUNKS = 3;

export type EmbeddingEngineKind =
  | 'ONNX_E5_SMALL_INT8'
  | 'DETERMINISTIC_FALLBACK_384';

export type RerankerEngineKind =
  | 'ONNX_CROSS_ENCODER'
  | 'HYBRID_FEATURE_RERANKER';

export type EmbeddingPurpose = 'query' | 'passage';

export type CvEmbeddingSectionKey =
  | 'SUMMARY'
  | 'EXPERIENCE'
  | 'EDUCATION'
  | 'SKILLS'
  | 'LANGUAGES'
  | 'CONTACT'
  | 'OTHER';

export type PooledCvSectionKey =
  | 'SUMMARY'
  | 'EXPERIENCE'
  | 'SKILLS'
  | 'EDUCATION';

export const CV_SECTION_POOLING_WEIGHTS: Readonly<
  Record<PooledCvSectionKey, number>
> = Object.freeze({
  EXPERIENCE: 0.45,
  SKILLS: 0.3,
  SUMMARY: 0.15,
  EDUCATION: 0.1,
});

export interface EmbeddingVectorResult {
  vector: number[];
  dimensions: typeof LOCAL_EMBEDDING_DIMENSIONS;
  engine: EmbeddingEngineKind;
  modelId: string;
  normalized: boolean;
  processingMs: number;
  truncated?: boolean;
}

export interface SectionEmbeddingBreakdown {
  section: PooledCvSectionKey;
  weight: number;
  effectiveWeight: number;
  charCount: number;
  chunkCount: number;
  included: boolean;
}

export interface CvSectionEmbeddingResult extends EmbeddingVectorResult {
  sectionBreakdown: SectionEmbeddingBreakdown[];
  pooledSections: PooledCvSectionKey[];
  usedWholeDocumentFallback: boolean;
}

export interface RerankCandidateInput {
  id: string;
  text: string;
  sections?: Partial<Record<CvEmbeddingSectionKey, string>>;
  denseScore?: number;
  lexicalScore?: number;
  skillCoverage?: number;
  metadata?: Record<string, unknown>;
}

export interface RerankCandidateResult {
  id: string;
  rerankScore: number;
  originalRank: number;
  newRank: number;
  rankDelta: number;
  engine: RerankerEngineKind;
  signals: {
    crossEncoderLogit?: number;
    denseSignal: number;
    lexicalSignal: number;
    sectionFocusSignal: number;
    bilingualOverlapSignal: number;
  };
}

export interface RerankBatchResult {
  results: RerankCandidateResult[];
  engine: RerankerEngineKind;
  modelId: string;
  candidatesEvaluated: number;
  maxCandidatesCap: typeof MAX_RERANK_CANDIDATES;
  processingMs: number;
}

export interface LocalOnnxRuntimeStatus {
  embeddingEngine: EmbeddingEngineKind;
  embeddingModelId: string;
  embeddingModelDir: string | null;
  embeddingDtype: OnnxModelDtype | null;
  rerankerEngine: RerankerEngineKind;
  rerankerModelId: string;
  rerankerModelDir: string | null;
  allowRemoteModels: false;
  ompNumThreads: number;
  dimensions: typeof LOCAL_EMBEDDING_DIMENSIONS;
  marginalCostUsd: 0;
}

export interface EmbeddingProviderPort {
  readonly dimensions: typeof LOCAL_EMBEDDING_DIMENSIONS;
  readonly modelId: string;
  embedText(
    text: string,
    purpose: EmbeddingPurpose,
  ): Promise<EmbeddingVectorResult>;
  embedQuery(queryText: string): Promise<EmbeddingVectorResult>;
  embedPassage(passageText: string): Promise<EmbeddingVectorResult>;
  embedBatch(
    texts: readonly string[],
    purpose: EmbeddingPurpose,
  ): Promise<EmbeddingVectorResult[]>;
  embedCvSections(
    sections: Partial<Record<CvEmbeddingSectionKey, string>>,
    fullTextFallback?: string,
    sectionWeights?: Partial<Record<PooledCvSectionKey, number>>,
  ): Promise<CvSectionEmbeddingResult>;
  cosineSimilarity(vecA: readonly number[], vecB: readonly number[]): number;
  getRuntimeStatus(): LocalOnnxRuntimeStatus;
}

export interface LocalRerankerPort {
  readonly maxCandidates: typeof MAX_RERANK_CANDIDATES;
  rerankTopCandidates(
    queryText: string,
    candidates: readonly RerankCandidateInput[],
    options?: {
      topK?: number;
      requiredSkills?: readonly string[];
    },
  ): Promise<RerankBatchResult>;
}

export type OnnxModelDtype = 'int8' | 'q8' | 'uint8' | 'fp32';

export interface OnnxFeatureExtractorLike {
  (
    texts: string | string[],
    options?: { pooling?: 'mean' | 'cls' | 'none'; normalize?: boolean },
  ): Promise<{
    data?: Float32Array | number[];
    dims?: number[];
    tolist?: () => number[] | number[][];
  }>;
  dispose?: () => Promise<void>;
}

export interface OnnxCrossEncoderRuntimeLike {
  scorePairs(query: string, documents: readonly string[]): Promise<number[]>;
  dispose?: () => Promise<void>;
}

export interface LocalOnnxEmbeddingOptions {
  modelDir?: string;
  rerankerModelDir?: string;
  ompNumThreads?: number;
  disableOnnx?: boolean;
  pipelineFactory?: (
    modelDir: string,
    dtype: OnnxModelDtype,
    ompNumThreads: number,
  ) => Promise<OnnxFeatureExtractorLike>;
  rerankerFactory?: (
    modelDir: string,
    dtype: OnnxModelDtype,
    ompNumThreads: number,
  ) => Promise<OnnxCrossEncoderRuntimeLike>;
}

interface TransformersModuleLike {
  env: {
    allowRemoteModels: boolean;
    allowLocalModels: boolean;
    localModelPath: string;
    useBrowserCache?: boolean;
    backends?: {
      onnx?: {
        wasm?: { numThreads?: number };
      };
    };
  };
  pipeline: (
    task: string,
    model: string,
    options?: Record<string, unknown>,
  ) => Promise<OnnxFeatureExtractorLike>;
  AutoTokenizer: {
    from_pretrained: (
      model: string,
      options?: Record<string, unknown>,
    ) => Promise<
      (
        text: string[],
        options?: Record<string, unknown>,
      ) => Record<string, unknown>
    >;
  };
  AutoModelForSequenceClassification: {
    from_pretrained: (
      model: string,
      options?: Record<string, unknown>,
    ) => Promise<{
      (
        inputs: Record<string, unknown>,
      ): Promise<{ logits?: { data?: Float32Array | number[] } }>;
      dispose?: () => Promise<void>;
    }>;
  };
}

const POOLED_SECTIONS_ORDER: readonly PooledCvSectionKey[] = [
  'EXPERIENCE',
  'SKILLS',
  'SUMMARY',
  'EDUCATION',
];

const KHMER_CHAR_PATTERN = /[\u1780-\u17ff]/;
const VALID_TOKEN_PATTERN = /[a-z0-9\u1780-\u17ff+#]+/i;
const E5_PREFIX_PATTERN = /^(?:query|passage):\s*/i;

const KM_WORD_SEGMENTER: Intl.Segmenter | null =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('km', { granularity: 'word' })
    : null;

const dynamicImportEsm = new Function(
  'specifier',
  'return import(specifier);',
) as (specifier: string) => Promise<TransformersModuleLike>;

function normalizeEmbeddingText(raw: string): {
  text: string;
  truncated: boolean;
} {
  const safe = typeof raw === 'string' ? raw : '';
  const truncated = safe.length > MAX_EMBEDDING_INPUT_CHARS;
  const bounded = truncated ? safe.slice(0, MAX_EMBEDDING_INPUT_CHARS) : safe;
  const text = bounded
    .normalize('NFC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, truncated };
}

export function formatE5PrefixedText(
  raw: string,
  purpose: EmbeddingPurpose,
): { text: string; isEmpty: boolean; truncated: boolean } {
  const { text, truncated } = normalizeEmbeddingText(raw);
  if (!text) {
    return { text: '', isEmpty: true, truncated };
  }
  const stripped = text.replace(E5_PREFIX_PATTERN, '').trim();
  if (!stripped) {
    return { text: '', isEmpty: true, truncated };
  }
  return {
    text: `${purpose}: ${stripped}`,
    isEmpty: false,
    truncated,
  };
}

export function l2NormalizeVector(
  values: ArrayLike<number>,
  targetDims: number = LOCAL_EMBEDDING_DIMENSIONS,
): { vector: number[]; normalized: boolean } {
  const vec = new Array<number>(targetDims).fill(0);
  const len = Math.min(values.length, targetDims);
  let sumSq = 0;

  for (let i = 0; i < len; i += 1) {
    const val = Number(values[i]);
    if (Number.isFinite(val)) {
      vec[i] = val;
      sumSq += val * val;
    }
  }

  const norm = Math.sqrt(sumSq);
  if (!Number.isFinite(norm) || norm <= 1e-12) {
    return { vector: new Array<number>(targetDims).fill(0), normalized: false };
  }

  for (let i = 0; i < targetDims; i += 1) {
    vec[i] = Number((vec[i] / norm).toFixed(6));
  }
  return { vector: vec, normalized: true };
}

export function computeCosineSimilarity(
  vecA: readonly number[],
  vecB: readonly number[],
): number {
  const len = Math.min(vecA.length, vecB.length);
  if (len === 0) {
    return 0;
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const a = Number.isFinite(vecA[i]) ? vecA[i] : 0;
    const b = Number.isFinite(vecB[i]) ? vecB[i] : 0;
    dot += a * b;
    normA += a * a;
    normB += b * b;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (!Number.isFinite(denom) || denom <= 1e-12) {
    return 0;
  }
  return Math.max(-1, Math.min(1, dot / denom));
}

function tokenizeBilingualForProjection(text: string): string[] {
  const { text: normalized } = normalizeEmbeddingText(text);
  const lowered = normalized.toLowerCase();
  if (!lowered) {
    return [];
  }

  if (KM_WORD_SEGMENTER) {
    const tokens: string[] = [];
    for (const part of KM_WORD_SEGMENTER.segment(lowered)) {
      const seg = part.segment.trim();
      if (
        seg.length > 0 &&
        (part.isWordLike || VALID_TOKEN_PATTERN.test(seg)) &&
        VALID_TOKEN_PATTERN.test(seg)
      ) {
        tokens.push(seg);
      }
    }
    if (tokens.length > 0) {
      return tokens;
    }
  }

  return lowered
    .split(/[^a-z0-9\u1780-\u17ff+#.]+/i)
    .map((t) => t.replace(/^\.+|\.+$/g, ''))
    .filter((t) => t.length > 0);
}

function projectSignedToken(
  vec: Float64Array,
  feature: string,
  weight: number,
): void {
  const dims = vec.length;
  const digest = createHash('sha256').update(feature).digest();
  for (let k = 0; k < 4; k += 1) {
    const idx = ((digest[k * 2] << 8) | digest[k * 2 + 1]) % dims;
    const sign = (digest[8 + k] & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  }
}

/**
 * Deterministic 384d multilingual projection combining `Intl.Segmenter('km')`
 * word tokens, overlapping Khmer character trigrams (mitigating ICU static-dictionary
 * under-segmentation on proper nouns and compound words), and ASCII subword 4-grams.
 * Always L2-normalized to unit length (or zero vector when text is empty).
 */
export function computeDeterministicMultilingualEmbedding384(raw: string): {
  vector: number[];
  normalized: boolean;
} {
  const { text } = normalizeEmbeddingText(raw);
  const stripped = text.replace(E5_PREFIX_PATTERN, '').trim();
  if (!stripped) {
    return {
      vector: new Array<number>(LOCAL_EMBEDDING_DIMENSIONS).fill(0),
      normalized: false,
    };
  }

  const tokens = tokenizeBilingualForProjection(stripped);
  if (tokens.length === 0) {
    return {
      vector: new Array<number>(LOCAL_EMBEDDING_DIMENSIONS).fill(0),
      normalized: false,
    };
  }

  const vec = new Float64Array(LOCAL_EMBEDDING_DIMENSIONS);
  const tfCounts = new Map<string, number>();

  for (const token of tokens) {
    tfCounts.set(token, (tfCounts.get(token) ?? 0) + 1);
  }

  for (const [token, tf] of tfCounts.entries()) {
    const sublinearWeight = 1 + Math.log(tf);
    projectSignedToken(vec, `tok:${token}`, sublinearWeight);

    if (KHMER_CHAR_PATTERN.test(token)) {
      const chars = Array.from(token);
      if (chars.length === 2) {
        projectSignedToken(vec, `km2:${token}`, sublinearWeight * 0.5);
      } else if (chars.length >= 3) {
        const capped = Math.min(chars.length - 2, 24);
        for (let i = 0; i < capped; i += 1) {
          const tri = chars[i] + chars[i + 1] + chars[i + 2];
          projectSignedToken(vec, `km3:${tri}`, sublinearWeight * 0.45);
        }
      }
    } else if (token.length >= 5) {
      const capped = Math.min(token.length - 3, 16);
      for (let i = 0; i < capped; i += 1) {
        projectSignedToken(
          vec,
          `en4:${token.slice(i, i + 4)}`,
          sublinearWeight * 0.25,
        );
      }
    }
  }

  // Adjacent bigram features capture local phrase semantics (e.g. "labor law", "workshop supervisor")
  const maxBigrams = Math.min(tokens.length - 1, 200);
  for (let i = 0; i < maxBigrams; i += 1) {
    projectSignedToken(vec, `bi:${tokens[i]}_${tokens[i + 1]}`, 0.45);
  }

  return l2NormalizeVector(vec, LOCAL_EMBEDDING_DIMENSIONS);
}

export function chunkTextForEmbedding(
  text: string,
  maxChars: number = SECTION_CHUNK_MAX_CHARS,
  overlapChars: number = SECTION_CHUNK_OVERLAP_CHARS,
  maxChunks: number = SECTION_MAX_CHUNKS,
): string[] {
  const { text: cleaned } = normalizeEmbeddingText(text);
  if (!cleaned) {
    return [];
  }
  if (cleaned.length <= maxChars) {
    return [cleaned];
  }

  const chunks: string[] = [];
  const step = Math.max(1, maxChars - overlapChars);
  let cursor = 0;

  while (cursor < cleaned.length && chunks.length < maxChunks) {
    let end = Math.min(cleaned.length, cursor + maxChars);
    if (end < cleaned.length) {
      const lastSpace = cleaned.lastIndexOf(' ', end);
      if (lastSpace > cursor + Math.floor(maxChars * 0.65)) {
        end = lastSpace;
      }
    }
    const piece = cleaned.slice(cursor, end).trim();
    if (piece.length > 0) {
      chunks.push(piece);
    }
    if (end >= cleaned.length) {
      break;
    }
    cursor = Math.max(cursor + step, end - overlapChars);
  }

  return chunks;
}

function detectOnnxDtypeInDir(modelDir: string): OnnxModelDtype | null {
  if (!existsSync(modelDir)) {
    return null;
  }
  const hasConfig = existsSync(join(modelDir, 'config.json'));
  const hasTokenizer = existsSync(join(modelDir, 'tokenizer.json'));
  if (!hasConfig || !hasTokenizer) {
    return null;
  }

  const candidates: ReadonlyArray<{ file: string; dtype: OnnxModelDtype }> = [
    { file: join('onnx', 'model_int8.onnx'), dtype: 'int8' },
    { file: join('onnx', 'model_quantized.onnx'), dtype: 'q8' },
    { file: join('onnx', 'model_uint8.onnx'), dtype: 'uint8' },
    { file: join('onnx', 'model.onnx'), dtype: 'fp32' },
    { file: 'model_int8.onnx', dtype: 'int8' },
    { file: 'model_quantized.onnx', dtype: 'q8' },
    { file: 'model.onnx', dtype: 'fp32' },
  ];

  for (const candidate of candidates) {
    if (existsSync(join(modelDir, candidate.file))) {
      return candidate.dtype;
    }
  }
  return null;
}

function resolveFirstValidModelDir(
  candidates: readonly (string | undefined)[],
): { dir: string; dtype: OnnxModelDtype } | null {
  for (const rawCandidate of candidates) {
    if (!rawCandidate || !rawCandidate.trim()) {
      continue;
    }
    const resolved = resolve(rawCandidate.trim());
    const dtype = detectOnnxDtypeInDir(resolved);
    if (dtype) {
      return { dir: resolved, dtype };
    }
  }
  return null;
}

function normalizeScoreToUnit(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return 0;
  }
  if (value > 1) {
    return Math.max(0, Math.min(1, value / 100));
  }
  return Math.max(0, Math.min(1, value));
}

function sigmoid(logit: number): number {
  if (!Number.isFinite(logit)) {
    return 0.5;
  }
  if (logit >= 30) return 1;
  if (logit <= -30) return 0;
  return 1 / (1 + Math.exp(-logit));
}

function extractVectorsFromPipelineOutput(
  raw: {
    data?: Float32Array | number[];
    dims?: number[];
    tolist?: () => number[] | number[][];
  },
  expectedCount: number,
): number[][] {
  if (typeof raw.tolist === 'function') {
    const listed = raw.tolist();
    if (Array.isArray(listed) && listed.length > 0) {
      if (Array.isArray(listed[0])) {
        return listed as number[][];
      }
      if (expectedCount === 1) {
        return [listed as number[]];
      }
    }
  }

  if (raw.data && raw.data.length > 0) {
    const dims =
      Array.isArray(raw.dims) && raw.dims.length >= 2
        ? raw.dims[raw.dims.length - 1]
        : Math.floor(raw.data.length / Math.max(1, expectedCount));
    const result: number[][] = [];
    for (let i = 0; i < expectedCount; i += 1) {
      const start = i * dims;
      const slice = Array.from(
        (raw.data as Float32Array).slice(start, start + dims),
      );
      result.push(slice);
    }
    return result;
  }

  return [];
}

@Injectable()
export class LocalOnnxEmbeddingService
  implements EmbeddingProviderPort, LocalRerankerPort, OnModuleDestroy
{
  private readonly logger = new Logger(LocalOnnxEmbeddingService.name);
  readonly dimensions = LOCAL_EMBEDDING_DIMENSIONS;
  readonly modelId = LOCAL_ONNX_DEFAULT_MODEL_ID;
  readonly maxCandidates = MAX_RERANK_CANDIDATES;

  private readonly ompNumThreads: number;
  private readonly disableOnnx: boolean;
  private readonly resolvedEmbeddingModel: {
    dir: string;
    dtype: OnnxModelDtype;
  } | null;
  private readonly resolvedRerankerModel: {
    dir: string;
    dtype: OnnxModelDtype;
  } | null;

  private embeddingPipelinePromise: Promise<OnnxFeatureExtractorLike | null> | null =
    null;
  private embeddingOnnxFailed = false;
  private rerankerRuntimePromise: Promise<OnnxCrossEncoderRuntimeLike | null> | null =
    null;
  private rerankerOnnxFailed = false;

  constructor(
    @Optional()
    @Inject(LOCAL_ONNX_EMBEDDING_OPTIONS)
    private readonly options: LocalOnnxEmbeddingOptions = {},
  ) {
    const envThreads = Number.parseInt(process.env.OMP_NUM_THREADS ?? '', 10);
    this.ompNumThreads = Math.max(
      1,
      Math.min(
        4,
        options.ompNumThreads ??
          (Number.isFinite(envThreads) && envThreads > 0 ? envThreads : 1),
      ),
    );
    if (!process.env.OMP_NUM_THREADS) {
      process.env.OMP_NUM_THREADS = String(this.ompNumThreads);
    }
    if (!process.env.ORT_NUM_THREADS) {
      process.env.ORT_NUM_THREADS = String(this.ompNumThreads);
    }

    this.disableOnnx = Boolean(options.disableOnnx);

    if (this.disableOnnx) {
      this.resolvedEmbeddingModel = null;
      this.resolvedRerankerModel = null;
    } else {
      const explicitDir = options.modelDir;
      this.resolvedEmbeddingModel = options.pipelineFactory
        ? {
            dir: resolve(explicitDir ?? '/app/models/multilingual-e5-small'),
            dtype: 'int8',
          }
        : resolveFirstValidModelDir([
            explicitDir,
            process.env.ONNX_MODEL_PATH,
            '/app/models/multilingual-e5-small',
            join(process.cwd(), 'models', 'multilingual-e5-small'),
          ]);

      const explicitRerankerDir = options.rerankerModelDir;
      this.resolvedRerankerModel = options.rerankerFactory
        ? {
            dir: resolve(
              explicitRerankerDir ??
                '/app/models/jina-reranker-v2-base-multilingual',
            ),
            dtype: 'int8',
          }
        : resolveFirstValidModelDir([
            explicitRerankerDir,
            process.env.ONNX_RERANKER_MODEL_PATH,
            '/app/models/jina-reranker-v2-base-multilingual',
            join(process.cwd(), 'models', 'jina-reranker-v2-base-multilingual'),
          ]);
    }
  }

  getRuntimeStatus(): LocalOnnxRuntimeStatus {
    const useEmbeddingOnnx =
      !this.disableOnnx &&
      Boolean(this.resolvedEmbeddingModel) &&
      !this.embeddingOnnxFailed;
    const useRerankerOnnx =
      !this.disableOnnx &&
      Boolean(this.resolvedRerankerModel) &&
      !this.rerankerOnnxFailed;

    return {
      embeddingEngine: useEmbeddingOnnx
        ? 'ONNX_E5_SMALL_INT8'
        : 'DETERMINISTIC_FALLBACK_384',
      embeddingModelId: useEmbeddingOnnx
        ? LOCAL_ONNX_DEFAULT_MODEL_ID
        : 'deterministic-bilingual-projection-384',
      embeddingModelDir: this.resolvedEmbeddingModel?.dir ?? null,
      embeddingDtype: this.resolvedEmbeddingModel?.dtype ?? null,
      rerankerEngine: useRerankerOnnx
        ? 'ONNX_CROSS_ENCODER'
        : 'HYBRID_FEATURE_RERANKER',
      rerankerModelId: useRerankerOnnx
        ? LOCAL_ONNX_RERANKER_MODEL_ID
        : 'hybrid-multifeature-reranker-v1',
      rerankerModelDir: this.resolvedRerankerModel?.dir ?? null,
      allowRemoteModels: false,
      ompNumThreads: this.ompNumThreads,
      dimensions: LOCAL_EMBEDDING_DIMENSIONS,
      marginalCostUsd: 0,
    };
  }

  cosineSimilarity(vecA: readonly number[], vecB: readonly number[]): number {
    return computeCosineSimilarity(vecA, vecB);
  }

  async embedQuery(queryText: string): Promise<EmbeddingVectorResult> {
    return this.embedText(queryText, 'query');
  }

  async embedPassage(passageText: string): Promise<EmbeddingVectorResult> {
    return this.embedText(passageText, 'passage');
  }

  async embedText(
    text: string,
    purpose: EmbeddingPurpose,
  ): Promise<EmbeddingVectorResult> {
    const [result] = await this.embedBatch([text], purpose);
    return result;
  }

  async embedBatch(
    texts: readonly string[],
    purpose: EmbeddingPurpose,
  ): Promise<EmbeddingVectorResult[]> {
    const started = performance.now();
    if (texts.length === 0) {
      return [];
    }

    const formatted = texts.map((raw) => formatE5PrefixedText(raw, purpose));
    const nonEmptyIndices: number[] = [];
    const nonEmptyInputs: string[] = [];

    for (let i = 0; i < formatted.length; i += 1) {
      if (!formatted[i].isEmpty) {
        nonEmptyIndices.push(i);
        nonEmptyInputs.push(formatted[i].text);
      }
    }

    const extractor =
      nonEmptyInputs.length > 0 ? await this.getEmbeddingPipeline() : null;

    if (extractor && nonEmptyInputs.length > 0) {
      try {
        const rawOutput = await extractor(nonEmptyInputs, {
          pooling: 'mean',
          normalize: true,
        });
        const rawVectors = extractVectorsFromPipelineOutput(
          rawOutput,
          nonEmptyInputs.length,
        );
        if (rawVectors.length === nonEmptyInputs.length) {
          const elapsed = Number((performance.now() - started).toFixed(2));
          const outputMap = new Map<number, number[]>();
          for (let k = 0; k < nonEmptyIndices.length; k += 1) {
            outputMap.set(nonEmptyIndices[k], rawVectors[k]);
          }
          return formatted.map((entry, idx) => {
            if (entry.isEmpty) {
              return {
                vector: new Array<number>(LOCAL_EMBEDDING_DIMENSIONS).fill(0),
                dimensions: LOCAL_EMBEDDING_DIMENSIONS,
                engine: 'ONNX_E5_SMALL_INT8',
                modelId: LOCAL_ONNX_DEFAULT_MODEL_ID,
                normalized: false,
                processingMs: elapsed,
                truncated: entry.truncated,
              };
            }
            const norm = l2NormalizeVector(
              outputMap.get(idx) ?? [],
              LOCAL_EMBEDDING_DIMENSIONS,
            );
            return {
              vector: norm.vector,
              dimensions: LOCAL_EMBEDDING_DIMENSIONS,
              engine: 'ONNX_E5_SMALL_INT8',
              modelId: LOCAL_ONNX_DEFAULT_MODEL_ID,
              normalized: norm.normalized,
              processingMs: elapsed,
              truncated: entry.truncated,
            };
          });
        }
      } catch (err) {
        this.embeddingOnnxFailed = true;
        this.embeddingPipelinePromise = null;
        this.logger.warn(
          `Local ONNX embedding inference failed; falling back to deterministic 384d projection: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const elapsed = Number((performance.now() - started).toFixed(2));
    return formatted.map((entry) => {
      if (entry.isEmpty) {
        return {
          vector: new Array<number>(LOCAL_EMBEDDING_DIMENSIONS).fill(0),
          dimensions: LOCAL_EMBEDDING_DIMENSIONS,
          engine: 'DETERMINISTIC_FALLBACK_384',
          modelId: 'deterministic-bilingual-projection-384',
          normalized: false,
          processingMs: elapsed,
          truncated: entry.truncated,
        };
      }
      const fallback = computeDeterministicMultilingualEmbedding384(entry.text);
      return {
        vector: fallback.vector,
        dimensions: LOCAL_EMBEDDING_DIMENSIONS,
        engine: 'DETERMINISTIC_FALLBACK_384',
        modelId: 'deterministic-bilingual-projection-384',
        normalized: fallback.normalized,
        processingMs: elapsed,
        truncated: entry.truncated,
      };
    });
  }

  /**
   * Embeds CV sections (`EXPERIENCE`, `SKILLS`, `SUMMARY`, `EDUCATION`) separately
   * with bounded chunking so multi-page bilingual EN/KM CVs avoid 512-token truncation,
   * pools them using weighted averages (`EXPERIENCE: 0.45, SKILLS: 0.30, SUMMARY: 0.15, EDUCATION: 0.10`),
   * and L2-normalizes to a unit 384d vector.
   */
  async embedCvSections(
    sections: Partial<Record<CvEmbeddingSectionKey, string>>,
    fullTextFallback = '',
    sectionWeights?: Partial<Record<PooledCvSectionKey, number>>,
  ): Promise<CvSectionEmbeddingResult> {
    const started = performance.now();
    const resolvedWeights: Record<PooledCvSectionKey, number> = {
      EXPERIENCE: this.resolveSectionWeight(
        sectionWeights?.EXPERIENCE,
        CV_SECTION_POOLING_WEIGHTS.EXPERIENCE,
      ),
      SKILLS: this.resolveSectionWeight(
        sectionWeights?.SKILLS,
        CV_SECTION_POOLING_WEIGHTS.SKILLS,
      ),
      SUMMARY: this.resolveSectionWeight(
        sectionWeights?.SUMMARY,
        CV_SECTION_POOLING_WEIGHTS.SUMMARY,
      ),
      EDUCATION: this.resolveSectionWeight(
        sectionWeights?.EDUCATION,
        CV_SECTION_POOLING_WEIGHTS.EDUCATION,
      ),
    };

    const chunkEntries: Array<{ section: PooledCvSectionKey; chunk: string }> =
      [];
    const sectionMeta = new Map<
      PooledCvSectionKey,
      { charCount: number; chunkCount: number; included: boolean }
    >();

    for (const key of POOLED_SECTIONS_ORDER) {
      const raw = sections?.[key] ?? '';
      const chunks = chunkTextForEmbedding(raw);
      const included = chunks.length > 0 && resolvedWeights[key] > 0;
      sectionMeta.set(key, {
        charCount: raw.trim().length,
        chunkCount: included ? chunks.length : 0,
        included,
      });
      if (included) {
        for (const chunk of chunks) {
          chunkEntries.push({ section: key, chunk });
        }
      }
    }

    if (chunkEntries.length === 0) {
      const fallbackChunks = chunkTextForEmbedding(fullTextFallback);
      const emptyBreakdown: SectionEmbeddingBreakdown[] =
        POOLED_SECTIONS_ORDER.map((section) => ({
          section,
          weight: resolvedWeights[section],
          effectiveWeight: 0,
          charCount: sectionMeta.get(section)?.charCount ?? 0,
          chunkCount: 0,
          included: false,
        }));

      if (fallbackChunks.length === 0) {
        const status = this.getRuntimeStatus();
        return {
          vector: new Array<number>(LOCAL_EMBEDDING_DIMENSIONS).fill(0),
          dimensions: LOCAL_EMBEDDING_DIMENSIONS,
          engine: status.embeddingEngine,
          modelId: status.embeddingModelId,
          normalized: false,
          processingMs: Number((performance.now() - started).toFixed(2)),
          sectionBreakdown: emptyBreakdown,
          pooledSections: [],
          usedWholeDocumentFallback: true,
        };
      }

      const chunkResults = await this.embedBatch(fallbackChunks, 'passage');
      const accum = new Float64Array(LOCAL_EMBEDDING_DIMENSIONS);
      for (const res of chunkResults) {
        for (let i = 0; i < LOCAL_EMBEDDING_DIMENSIONS; i += 1) {
          accum[i] += res.vector[i];
        }
      }
      const norm = l2NormalizeVector(accum, LOCAL_EMBEDDING_DIMENSIONS);
      return {
        vector: norm.vector,
        dimensions: LOCAL_EMBEDDING_DIMENSIONS,
        engine: chunkResults[0].engine,
        modelId: chunkResults[0].modelId,
        normalized: norm.normalized,
        processingMs: Number((performance.now() - started).toFixed(2)),
        sectionBreakdown: emptyBreakdown,
        pooledSections: [],
        usedWholeDocumentFallback: true,
      };
    }

    const chunkVectors = await this.embedBatch(
      chunkEntries.map((item) => item.chunk),
      'passage',
    );

    const perSectionAccum = new Map<PooledCvSectionKey, Float64Array>();
    for (let i = 0; i < chunkEntries.length; i += 1) {
      const { section } = chunkEntries[i];
      let accum = perSectionAccum.get(section);
      if (!accum) {
        accum = new Float64Array(LOCAL_EMBEDDING_DIMENSIONS);
        perSectionAccum.set(section, accum);
      }
      const vec = chunkVectors[i].vector;
      for (let d = 0; d < LOCAL_EMBEDDING_DIMENSIONS; d += 1) {
        accum[d] += vec[d];
      }
    }

    let activeWeightSum = 0;
    const pooledSections: PooledCvSectionKey[] = [];
    for (const key of POOLED_SECTIONS_ORDER) {
      if (perSectionAccum.has(key)) {
        activeWeightSum += resolvedWeights[key];
        pooledSections.push(key);
      }
    }

    const finalAccum = new Float64Array(LOCAL_EMBEDDING_DIMENSIONS);
    const sectionBreakdown: SectionEmbeddingBreakdown[] = [];

    for (const key of POOLED_SECTIONS_ORDER) {
      const meta = sectionMeta.get(key) ?? {
        charCount: 0,
        chunkCount: 0,
        included: false,
      };
      const rawAccum = perSectionAccum.get(key);
      const effectiveWeight =
        rawAccum && activeWeightSum > 0
          ? resolvedWeights[key] / activeWeightSum
          : 0;

      sectionBreakdown.push({
        section: key,
        weight: resolvedWeights[key],
        effectiveWeight: Number(effectiveWeight.toFixed(4)),
        charCount: meta.charCount,
        chunkCount: meta.chunkCount,
        included: Boolean(rawAccum),
      });

      if (rawAccum && effectiveWeight > 0) {
        const sectionUnit = l2NormalizeVector(
          rawAccum,
          LOCAL_EMBEDDING_DIMENSIONS,
        );
        for (let d = 0; d < LOCAL_EMBEDDING_DIMENSIONS; d += 1) {
          finalAccum[d] += sectionUnit.vector[d] * effectiveWeight;
        }
      }
    }

    const normalizedPool = l2NormalizeVector(
      finalAccum,
      LOCAL_EMBEDDING_DIMENSIONS,
    );
    return {
      vector: normalizedPool.vector,
      dimensions: LOCAL_EMBEDDING_DIMENSIONS,
      engine: chunkVectors[0].engine,
      modelId: chunkVectors[0].modelId,
      normalized: normalizedPool.normalized,
      processingMs: Number((performance.now() - started).toFixed(2)),
      sectionBreakdown,
      pooledSections,
      usedWholeDocumentFallback: false,
    };
  }

  /**
   * Reranks up to `MAX_RERANK_CANDIDATES` (20) retrieval hits locally.
   * Uses offline `jinaai/jina-reranker-v2-base-multilingual` ONNX when present on disk,
   * otherwise falls back to a deterministic multi-signal dense+lexical+section reranker.
   */
  async rerankTopCandidates(
    queryText: string,
    candidates: readonly RerankCandidateInput[],
    options?: {
      topK?: number;
      requiredSkills?: readonly string[];
    },
  ): Promise<RerankBatchResult> {
    const started = performance.now();
    const capped = candidates.slice(0, MAX_RERANK_CANDIDATES);
    const topK = Math.max(
      1,
      Math.min(capped.length || 1, options?.topK ?? MAX_RERANK_CANDIDATES),
    );

    if (capped.length === 0) {
      const status = this.getRuntimeStatus();
      return {
        results: [],
        engine: status.rerankerEngine,
        modelId: status.rerankerModelId,
        candidatesEvaluated: 0,
        maxCandidatesCap: MAX_RERANK_CANDIDATES,
        processingMs: Number((performance.now() - started).toFixed(2)),
      };
    }

    const { text: cleanQuery } = normalizeEmbeddingText(queryText);
    const queryTokens = Array.from(
      new Set(tokenizeBilingualForProjection(cleanQuery)),
    );
    const requiredSkillTokens = (options?.requiredSkills ?? [])
      .map((s) => normalizeEmbeddingText(s).text.toLowerCase())
      .filter(Boolean);

    const rerankerRuntime = await this.getRerankerRuntime();
    let crossEncoderLogits: number[] | null = null;

    if (rerankerRuntime && cleanQuery.length > 0) {
      try {
        const docs = capped.map((c) => {
          const prioritized = [
            c.sections?.EXPERIENCE ?? '',
            c.sections?.SKILLS ?? '',
            c.sections?.SUMMARY ?? '',
            c.text,
          ]
            .filter((part) => part.trim().length > 0)
            .join('\n')
            .slice(0, 3_000);
          return normalizeEmbeddingText(prioritized).text || c.id;
        });
        const logits = await rerankerRuntime.scorePairs(cleanQuery, docs);
        if (logits.length === capped.length) {
          crossEncoderLogits = logits;
        }
      } catch (err) {
        this.rerankerOnnxFailed = true;
        this.rerankerRuntimePromise = null;
        this.logger.warn(
          `Local ONNX cross-encoder reranking failed; falling back to hybrid feature reranker: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    const queryEmbedFallback =
      !crossEncoderLogits &&
      capped.some((c) => typeof c.denseScore !== 'number')
        ? await this.embedQuery(cleanQuery)
        : null;

    const scored: RerankCandidateResult[] = [];
    for (let idx = 0; idx < capped.length; idx += 1) {
      const candidate = capped[idx];
      const originalRank = idx + 1;

      const docTokens = new Set(tokenizeBilingualForProjection(candidate.text));
      const experienceText = normalizeEmbeddingText(
        `${candidate.sections?.EXPERIENCE ?? ''} ${candidate.sections?.SKILLS ?? ''}`,
      ).text.toLowerCase();
      const experienceTokens = new Set(
        tokenizeBilingualForProjection(experienceText),
      );
      const docLower = normalizeEmbeddingText(
        candidate.text,
      ).text.toLowerCase();

      const lexicalOverlap =
        queryTokens.length > 0
          ? queryTokens.filter((t) => docTokens.has(t)).length /
            queryTokens.length
          : 0;

      const sectionFocusSignal =
        queryTokens.length > 0 && experienceTokens.size > 0
          ? queryTokens.filter((t) => experienceTokens.has(t)).length /
            queryTokens.length
          : lexicalOverlap * 0.65;

      let bilingualOverlapSignal = lexicalOverlap;
      if (requiredSkillTokens.length > 0) {
        const skillHits = requiredSkillTokens.filter(
          (skill) =>
            docLower.includes(skill) || experienceText.includes(skill),
        ).length;
        bilingualOverlapSignal =
          0.6 * (skillHits / requiredSkillTokens.length) +
          0.4 * lexicalOverlap;
      } else if (typeof candidate.skillCoverage === 'number') {
        bilingualOverlapSignal =
          0.6 * normalizeScoreToUnit(candidate.skillCoverage) +
          0.4 * lexicalOverlap;
      }

      let denseSignal = normalizeScoreToUnit(candidate.denseScore);
      if (typeof candidate.denseScore !== 'number' && queryEmbedFallback) {
        const candVec = await this.embedPassage(candidate.text);
        denseSignal = Math.max(
          0,
          (computeCosineSimilarity(queryEmbedFallback.vector, candVec.vector) +
            1) /
            2,
        );
      }

      const lexicalSignal =
        typeof candidate.lexicalScore === 'number'
          ? normalizeScoreToUnit(candidate.lexicalScore)
          : lexicalOverlap;

      if (crossEncoderLogits) {
        const logit = crossEncoderLogits[idx];
        const ceScore = sigmoid(logit);
        const rerankScore = Number(
          Math.max(
            0,
            Math.min(1, ceScore * 0.85 + sectionFocusSignal * 0.15),
          ).toFixed(4),
        );
        scored.push({
          id: candidate.id,
          rerankScore,
          originalRank,
          newRank: originalRank,
          rankDelta: 0,
          engine: 'ONNX_CROSS_ENCODER',
          signals: {
            crossEncoderLogit: Number(logit.toFixed(4)),
            denseSignal: Number(denseSignal.toFixed(4)),
            lexicalSignal: Number(lexicalSignal.toFixed(4)),
            sectionFocusSignal: Number(sectionFocusSignal.toFixed(4)),
            bilingualOverlapSignal: Number(bilingualOverlapSignal.toFixed(4)),
          },
        });
      } else {
        const hybridScore =
          denseSignal * 0.35 +
          lexicalSignal * 0.3 +
          sectionFocusSignal * 0.2 +
          bilingualOverlapSignal * 0.15;
        scored.push({
          id: candidate.id,
          rerankScore: Number(
            Math.max(0, Math.min(1, hybridScore)).toFixed(4),
          ),
          originalRank,
          newRank: originalRank,
          rankDelta: 0,
          engine: 'HYBRID_FEATURE_RERANKER',
          signals: {
            denseSignal: Number(denseSignal.toFixed(4)),
            lexicalSignal: Number(lexicalSignal.toFixed(4)),
            sectionFocusSignal: Number(sectionFocusSignal.toFixed(4)),
            bilingualOverlapSignal: Number(bilingualOverlapSignal.toFixed(4)),
          },
        });
      }
    }

    scored.sort(
      (a, b) => b.rerankScore - a.rerankScore || a.originalRank - b.originalRank,
    );

    const finalized = scored.slice(0, topK).map((item, idx) => {
      const newRank = idx + 1;
      return {
        ...item,
        newRank,
        rankDelta: item.originalRank - newRank,
      };
    });

    const engine: RerankerEngineKind = crossEncoderLogits
      ? 'ONNX_CROSS_ENCODER'
      : 'HYBRID_FEATURE_RERANKER';

    return {
      results: finalized,
      engine,
      modelId:
        engine === 'ONNX_CROSS_ENCODER'
          ? LOCAL_ONNX_RERANKER_MODEL_ID
          : 'hybrid-multifeature-reranker-v1',
      candidatesEvaluated: capped.length,
      maxCandidatesCap: MAX_RERANK_CANDIDATES,
      processingMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  async onModuleDestroy(): Promise<void> {
    if (this.embeddingPipelinePromise) {
      try {
        const pipe = await this.embeddingPipelinePromise;
        await pipe?.dispose?.();
      } catch {
        // Ignore teardown errors
      }
      this.embeddingPipelinePromise = null;
    }

    if (this.rerankerRuntimePromise) {
      try {
        const rt = await this.rerankerRuntimePromise;
        await rt?.dispose?.();
      } catch {
        // Ignore teardown errors
      }
      this.rerankerRuntimePromise = null;
    }
  }

  private resolveSectionWeight(
    override: number | undefined,
    fallback: number,
  ): number {
    if (typeof override === 'number' && Number.isFinite(override)) {
      return Math.max(0, override);
    }
    return fallback;
  }

  private async getEmbeddingPipeline(): Promise<OnnxFeatureExtractorLike | null> {
    if (
      this.disableOnnx ||
      this.embeddingOnnxFailed ||
      !this.resolvedEmbeddingModel
    ) {
      return null;
    }

    if (!this.embeddingPipelinePromise) {
      const { dir, dtype } = this.resolvedEmbeddingModel;
      this.embeddingPipelinePromise = (async () => {
        try {
          if (this.options.pipelineFactory) {
            return await this.options.pipelineFactory(
              dir,
              dtype,
              this.ompNumThreads,
            );
          }

          const transformers = await dynamicImportEsm(
            '@huggingface/transformers',
          );
          transformers.env.allowRemoteModels = false;
          transformers.env.allowLocalModels = true;
          transformers.env.localModelPath = dirname(dir);
          if (typeof transformers.env.useBrowserCache === 'boolean') {
            transformers.env.useBrowserCache = false;
          }

          const folderName = basename(dir);
          return await transformers.pipeline('feature-extraction', folderName, {
            dtype,
            local_files_only: true,
            session_options: {
              intraOpNumThreads: this.ompNumThreads,
              interOpNumThreads: 1,
            },
          });
        } catch (err) {
          this.embeddingOnnxFailed = true;
          this.logger.warn(
            `Unable to initialize offline ONNX embedding model at "${dir}"; using deterministic 384d fallback: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }
      })();
    }

    return this.embeddingPipelinePromise;
  }

  private async getRerankerRuntime(): Promise<OnnxCrossEncoderRuntimeLike | null> {
    if (
      this.disableOnnx ||
      this.rerankerOnnxFailed ||
      !this.resolvedRerankerModel
    ) {
      return null;
    }

    if (!this.rerankerRuntimePromise) {
      const { dir, dtype } = this.resolvedRerankerModel;
      this.rerankerRuntimePromise = (async () => {
        try {
          if (this.options.rerankerFactory) {
            return await this.options.rerankerFactory(
              dir,
              dtype,
              this.ompNumThreads,
            );
          }

          const transformers = await dynamicImportEsm(
            '@huggingface/transformers',
          );
          transformers.env.allowRemoteModels = false;
          transformers.env.allowLocalModels = true;
          transformers.env.localModelPath = dirname(dir);
          if (typeof transformers.env.useBrowserCache === 'boolean') {
            transformers.env.useBrowserCache = false;
          }

          const folderName = basename(dir);
          const tokenizer = await transformers.AutoTokenizer.from_pretrained(
            folderName,
            { local_files_only: true },
          );
          const model =
            await transformers.AutoModelForSequenceClassification.from_pretrained(
              folderName,
              {
                dtype,
                local_files_only: true,
                session_options: {
                  intraOpNumThreads: this.ompNumThreads,
                  interOpNumThreads: 1,
                },
              },
            );

          return {
            scorePairs: async (
              query: string,
              documents: readonly string[],
            ): Promise<number[]> => {
              const queries = documents.map(() => query);
              const inputs = tokenizer(queries, {
                text_pair: [...documents],
                padding: true,
                truncation: true,
                max_length: 1024,
              });
              const output = await model(inputs);
              const data = output?.logits?.data;
              if (!data || data.length === 0) {
                return documents.map(() => 0);
              }
              const stride = Math.max(
                1,
                Math.floor(data.length / documents.length),
              );
              const scores: number[] = [];
              for (let i = 0; i < documents.length; i += 1) {
                scores.push(Number(data[i * stride]) || 0);
              }
              return scores;
            },
            dispose: async () => {
              await model.dispose?.();
            },
          };
        } catch (err) {
          this.rerankerOnnxFailed = true;
          this.logger.warn(
            `Unable to initialize offline ONNX cross-encoder at "${dir}"; using hybrid feature reranker: ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }
      })();
    }

    return this.rerankerRuntimePromise;
  }
}
