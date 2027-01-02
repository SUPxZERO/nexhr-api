import { UnrecoverableError } from 'bullmq';
import {
  DEFAULT_TIER_CUTOFFS,
  HybridScoringTaxonomyService,
  normalizeRubricConfig,
  resolveTierCutoffs,
  stripNegatedClauses,
  type AdjacentSkillMatch,
  type Bm25CorpusStats,
  type CandidateRankTier,
  type CvSectionTexts,
  type EducationTier,
  type EmbeddingEngineTag,
  type RecencyMultipliers,
  type RecruitmentScoringSnapshotOverrides,
  type RubricConfig,
  type SectionWeightsConfig,
  type TierCutoffs,
} from '../../modules/recruitment/services/sub-modules/hybrid-scoring-taxonomy.service';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
  assertNonEmptyString,
} from '../worker-queues';

export type CanonicalRankTier = CandidateRankTier;

export type CvEvalMode = 'EVALUATE_NEW' | 'RESCORE_ONLY' | 'BATCH_UPLOAD';

export type CvEvalStatus = 'QUEUED' | 'PARSING' | 'SCORED' | 'FAILED';

const VALID_CV_EVAL_MODES: ReadonlySet<string> = new Set([
  'EVALUATE_NEW',
  'RESCORE_ONLY',
  'BATCH_UPLOAD',
]);

export interface CvEvalLocalJobData {
  tenantId: string;
  applicationId: string;
  jobId: string;
  mode?: CvEvalMode;
  requiredSkills: string[];
  cvText: string;
  jobDescriptionText?: string;
  yearsSinceRelevantExperience?: number | null;
  educationTier?: EducationTier | 'UNKNOWN' | null;
  minYearsExperience?: number;
  inferredYearsExperience?: number | null;
  sections?: CvSectionTexts;
  adjacentSkillMatches?: readonly AdjacentSkillMatch[];
  corpusStats?: Bm25CorpusStats;
  expandedQueryTerms?: readonly string[];
  cvEmbedding?: number[];
  jobEmbedding?: number[];
  embeddingEngine?: EmbeddingEngineTag;
  tierCutoffs?: Partial<TierCutoffs>;
  rubricWeights?: {
    detWeight?: number;
    bm25Weight?: number;
    semanticWeight?: number;
    knockoutSkills?: string[];
    preferredEducationTier?: EducationTier;
    recencyMultipliers?: RecencyMultipliers;
    tierCutoffs?: Partial<TierCutoffs>;
    minYearsExperience?: number;
    sectionWeights?: Partial<SectionWeightsConfig>;
    skills?: number;
    experience?: number;
    education?: number;
  };
}

export interface JobRubricHydration {
  jobTitle: string;
  jobDescription?: string | null;
  requiredSkills: string[];
  rubricWeights: unknown;
  snapshotOverrides?: RecruitmentScoringSnapshotOverrides;
}

export interface CvEvalSaveInput {
  tenantId: string;
  applicationId: string;
  jobId: string;
  mode: CvEvalMode;
  /** Always true: worker NEVER downgrades or overwrites HR stage decisions past APPLIED */
  preserveExistingStage: true;
  /** True only for EVALUATE_NEW / BATCH_UPLOAD so APPLIED initializes to SCREENED; false for RESCORE_ONLY */
  initializeStageIfApplied: boolean;
  evalStatus: 'SCORED';
  score: number;
  detScore: number;
  bm25Score: number;
  semanticScore: number;
  compositeScore: number;
  rankTier: CanonicalRankTier;
  tierCutoffsUsed: TierCutoffs;
  knockoutPassed: boolean;
  missingKnockoutSkills: string[];
  knockoutReasons: string[];
  cvEmbedding: number[];
  embeddingEngine: EmbeddingEngineTag;
  matchedSkills: string[];
  missingSkills: string[];
  status: 'SCORED';
  engine: 'LOCAL_ZERO_COST';
}

export interface CvEvalPersistencePort {
  loadJobContext?(
    tenantId: string,
    jobId: string,
  ): Promise<JobRubricHydration | null>;
  saveScore(input: CvEvalSaveInput): Promise<void>;
}

export interface CvEvalLocalResult {
  ok: true;
  queue: 'cv-eval-local';
  jobId: string | undefined;
  applicationId: string;
  mode: CvEvalMode;
  evalStatus: 'SCORED';
  score: number;
  detScore: number;
  bm25Score: number;
  semanticScore: number;
  compositeScore: number;
  rankTier: CanonicalRankTier;
  tierCutoffsUsed: TierCutoffs;
  knockoutPassed: boolean;
  missingKnockoutSkills: string[];
  knockoutReasons: string[];
  embeddingEngine: EmbeddingEngineTag;
  matchedSkills: string[];
  missingSkills: string[];
  status: 'SCORED';
}

export const MAX_CV_TEXT_CHARS = 200_000;
export const MAX_JOB_DESC_CHARS = 50_000;
export const MAX_REQUIRED_SKILLS = 100;
export const MAX_SKILL_LABEL_CHARS = 128;

const sharedHybridScorer = new HybridScoringTaxonomyService();

/**
 * Maps a 0–100 composite score (plus knockout verdict) to canonical Prisma `RankTier` (`A | B | C | D`)
 * using unified `KnowledgeRuleSnapshot` cutoffs `{ A: 85, B: 70, C: 50 }` by default.
 * NEVER emits non-schema strings like `TIER_1..3`.
 */
export function scoreToRankTier(
  compositeScore: number,
  knockoutPassed = true,
  tierCutoffs?: Partial<TierCutoffs>,
): CanonicalRankTier {
  return sharedHybridScorer.assignRankTier(
    compositeScore,
    knockoutPassed,
    tierCutoffs,
  );
}

/**
 * Merges the persisted `jobContext.rubricWeights` with any partial payload override so
 * passing `{ detWeight, bm25Weight, semanticWeight }` NEVER erases `knockoutSkills`,
 * `preferredEducationTier`, `recencyMultipliers`, `minYearsExperience`, or `tierCutoffs`.
 * Fixes P0 API/Worker Split-Brain Corruption where partial queue payloads wiped knockouts.
 */
export function mergeJobAndPayloadRubric(
  jobContextRubric: unknown,
  payloadRubric: CvEvalLocalJobData['rubricWeights'],
  snapshotOverrides?: RecruitmentScoringSnapshotOverrides,
): RubricConfig & { tierCutoffs: TierCutoffs } {
  const baseRubric = normalizeRubricConfig(
    jobContextRubric,
    snapshotOverrides?.defaultRubricWeights,
    snapshotOverrides?.tierCutoffs,
  );
  const baseCutoffs = resolveTierCutoffs(
    baseRubric.tierCutoffs,
    resolveTierCutoffs(snapshotOverrides?.tierCutoffs, DEFAULT_TIER_CUTOFFS),
  );

  if (!payloadRubric || typeof payloadRubric !== 'object') {
    return {
      ...baseRubric,
      tierCutoffs: baseCutoffs,
    };
  }

  const mergedRaw: Record<string, unknown> = {
    detWeight:
      typeof payloadRubric.detWeight === 'number' &&
      Number.isFinite(payloadRubric.detWeight)
        ? payloadRubric.detWeight
        : baseRubric.detWeight,
    bm25Weight:
      typeof payloadRubric.bm25Weight === 'number' &&
      Number.isFinite(payloadRubric.bm25Weight)
        ? payloadRubric.bm25Weight
        : baseRubric.bm25Weight,
    semanticWeight:
      typeof payloadRubric.semanticWeight === 'number' &&
      Number.isFinite(payloadRubric.semanticWeight)
        ? payloadRubric.semanticWeight
        : baseRubric.semanticWeight,
    knockoutSkills: Array.isArray(payloadRubric.knockoutSkills)
      ? payloadRubric.knockoutSkills
      : baseRubric.knockoutSkills,
    preferredEducationTier:
      payloadRubric.preferredEducationTier ?? baseRubric.preferredEducationTier,
    recencyMultipliers:
      payloadRubric.recencyMultipliers ?? baseRubric.recencyMultipliers,
    tierCutoffs: payloadRubric.tierCutoffs
      ? resolveTierCutoffs(payloadRubric.tierCutoffs, baseCutoffs)
      : baseCutoffs,
    minYearsExperience:
      payloadRubric.minYearsExperience ?? baseRubric.minYearsExperience,
    sectionWeights: payloadRubric.sectionWeights ?? baseRubric.sectionWeights,
  };

  const normalized = normalizeRubricConfig(
    mergedRaw,
    snapshotOverrides?.defaultRubricWeights,
    baseCutoffs,
  );
  return {
    ...normalized,
    tierCutoffs: resolveTierCutoffs(normalized.tierCutoffs, baseCutoffs),
  };
}

/**
 * Deterministic zero-cost local CV skill coverage check (no paid external LLM API calls).
 */
export function scoreCvLocally(
  requiredSkills: string[],
  cvText: string,
): { score: number; matchedSkills: string[]; missingSkills: string[] } {
  const normalizedText = stripNegatedClauses(cvText).toLowerCase();
  const uniqueSkills = Array.from(
    new Set(requiredSkills.map((s) => s.trim()).filter((s) => s.length > 0)),
  );

  if (uniqueSkills.length === 0) {
    return { score: 0, matchedSkills: [], missingSkills: [] };
  }

  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];

  for (const skill of uniqueSkills) {
    const trieMatch = sharedHybridScorer.matchSkillsWithTrie(cvText, [skill]);
    if (
      trieMatch.matchCount > 0 ||
      normalizedText.includes(skill.toLowerCase())
    ) {
      matchedSkills.push(skill);
    } else {
      missingSkills.push(skill);
    }
  }

  const score = Math.round((matchedSkills.length / uniqueSkills.length) * 100);
  return { score, matchedSkills, missingSkills };
}

export async function processCvEvalLocalJob(
  job: { id?: string; data: CvEvalLocalJobData },
  port: CvEvalPersistencePort,
): Promise<CvEvalLocalResult> {
  const raw = assertJobPayloadObject(job?.data, 'cv-eval-local');
  const tenantId = assertCanonicalTenantId(raw.tenantId, 'cv-eval-local');
  const applicationId = assertNonEmptyString(
    raw.applicationId,
    'applicationId',
    'cv-eval-local',
  );
  const jobId = assertNonEmptyString(raw.jobId, 'jobId', 'cv-eval-local');

  let mode: CvEvalMode = 'EVALUATE_NEW';
  if (raw.mode !== undefined) {
    if (typeof raw.mode !== 'string' || !VALID_CV_EVAL_MODES.has(raw.mode)) {
      throw new UnrecoverableError(
        `[cv-eval-local] Invalid job payload: "mode" must be EVALUATE_NEW, RESCORE_ONLY, or BATCH_UPLOAD.`,
      );
    }
    mode = raw.mode as CvEvalMode;
  }

  if (typeof raw.cvText !== 'string') {
    throw new UnrecoverableError(
      '[cv-eval-local] Invalid job payload: "cvText" must be a string.',
    );
  }
  if (raw.cvText.length > MAX_CV_TEXT_CHARS) {
    throw new UnrecoverableError(
      `[cv-eval-local] Invalid job payload: "cvText" exceeds maximum length of ${MAX_CV_TEXT_CHARS} characters.`,
    );
  }
  if (
    raw.requiredSkills !== undefined &&
    (!Array.isArray(raw.requiredSkills) ||
      raw.requiredSkills.length > MAX_REQUIRED_SKILLS ||
      !raw.requiredSkills.every(
        (s) => typeof s === 'string' && s.length <= MAX_SKILL_LABEL_CHARS,
      ))
  ) {
    throw new UnrecoverableError(
      `[cv-eval-local] Invalid job payload: "requiredSkills" must be a string array with at most ${MAX_REQUIRED_SKILLS} entries.`,
    );
  }
  if (
    raw.jobDescriptionText !== undefined &&
    (typeof raw.jobDescriptionText !== 'string' ||
      raw.jobDescriptionText.length > MAX_JOB_DESC_CHARS)
  ) {
    throw new UnrecoverableError(
      `[cv-eval-local] Invalid job payload: "jobDescriptionText" must be a string up to ${MAX_JOB_DESC_CHARS} characters.`,
    );
  }
  if (
    raw.yearsSinceRelevantExperience !== undefined &&
    raw.yearsSinceRelevantExperience !== null &&
    (typeof raw.yearsSinceRelevantExperience !== 'number' ||
      !Number.isFinite(raw.yearsSinceRelevantExperience) ||
      raw.yearsSinceRelevantExperience < 0)
  ) {
    throw new UnrecoverableError(
      '[cv-eval-local] Invalid job payload: "yearsSinceRelevantExperience" must be a non-negative number.',
    );
  }
  if (
    raw.inferredYearsExperience !== undefined &&
    raw.inferredYearsExperience !== null &&
    (typeof raw.inferredYearsExperience !== 'number' ||
      !Number.isFinite(raw.inferredYearsExperience) ||
      raw.inferredYearsExperience < 0)
  ) {
    throw new UnrecoverableError(
      '[cv-eval-local] Invalid job payload: "inferredYearsExperience" must be a non-negative number.',
    );
  }
  if (
    raw.minYearsExperience !== undefined &&
    (typeof raw.minYearsExperience !== 'number' ||
      !Number.isFinite(raw.minYearsExperience) ||
      raw.minYearsExperience < 0)
  ) {
    throw new UnrecoverableError(
      '[cv-eval-local] Invalid job payload: "minYearsExperience" must be a non-negative number.',
    );
  }
  const cvText = raw.cvText;

  const jobContext = port.loadJobContext
    ? await port.loadJobContext(tenantId, jobId)
    : null;

  const effectiveSkills =
    Array.isArray(raw.requiredSkills) && raw.requiredSkills.length > 0
      ? (raw.requiredSkills as string[])
      : (jobContext?.requiredSkills ?? []).slice(0, MAX_REQUIRED_SKILLS);

  // P0 Fix: merge full jobContext.rubricWeights + snapshot overrides with payload rubric (never wipe knockouts/tiers)
  const mergedRubric = mergeJobAndPayloadRubric(
    jobContext?.rubricWeights,
    job.data.rubricWeights,
    jobContext?.snapshotOverrides,
  );
  const effectiveCutoffs = resolveTierCutoffs(
    job.data.tierCutoffs ?? mergedRubric.tierCutoffs,
    DEFAULT_TIER_CUTOFFS,
  );

  const jobDescriptionText =
    typeof raw.jobDescriptionText === 'string' && raw.jobDescriptionText.trim().length > 0
      ? raw.jobDescriptionText
      : jobContext?.jobDescription && jobContext.jobDescription.trim().length > 0
        ? jobContext.jobDescription
        : (jobContext?.jobTitle ?? effectiveSkills.join(' '));

  const { score, matchedSkills, missingSkills } = scoreCvLocally(
    effectiveSkills,
    cvText,
  );

  const hybrid = sharedHybridScorer.evaluateCandidate({
    cvText,
    requiredSkills: effectiveSkills,
    jobDescriptionText,
    rubric: mergedRubric,
    yearsSinceRelevantExperience: job.data.yearsSinceRelevantExperience,
    educationTier: job.data.educationTier,
    minYearsExperience: job.data.minYearsExperience ?? mergedRubric.minYearsExperience,
    inferredYearsExperience: job.data.inferredYearsExperience,
    sections: job.data.sections,
    adjacentSkillMatches: job.data.adjacentSkillMatches,
    corpusStats: job.data.corpusStats,
    expandedQueryTerms: job.data.expandedQueryTerms
      ? [...job.data.expandedQueryTerms]
      : undefined,
    cvEmbedding: job.data.cvEmbedding,
    jobEmbedding: job.data.jobEmbedding,
    embeddingEngine: job.data.embeddingEngine,
    tierCutoffs: effectiveCutoffs,
    bm25PlusParams: jobContext?.snapshotOverrides?.bm25Plus,
    defaultRubricWeights: jobContext?.snapshotOverrides?.defaultRubricWeights,
    skillAliases: jobContext?.snapshotOverrides?.skillAliases,
  });

  const detScore = hybrid.scores.detScore;
  const bm25Score = hybrid.scores.bm25Score;
  const semanticScore = hybrid.scores.semanticScore;
  const compositeScore = hybrid.scores.compositeScore;
  const knockoutPassed = hybrid.knockoutPassed;
  const rankTier = scoreToRankTier(compositeScore, knockoutPassed, effectiveCutoffs);

  await port.saveScore({
    tenantId,
    applicationId,
    jobId,
    mode,
    preserveExistingStage: true,
    initializeStageIfApplied: mode !== 'RESCORE_ONLY',
    evalStatus: 'SCORED',
    score,
    detScore,
    bm25Score,
    semanticScore,
    compositeScore,
    rankTier,
    tierCutoffsUsed: effectiveCutoffs,
    knockoutPassed,
    missingKnockoutSkills: hybrid.missingKnockoutSkills,
    knockoutReasons: hybrid.knockoutReasons,
    cvEmbedding: hybrid.cvEmbedding,
    embeddingEngine: hybrid.embeddingEngine,
    matchedSkills,
    missingSkills,
    status: 'SCORED',
    engine: 'LOCAL_ZERO_COST',
  });

  return {
    ok: true,
    queue: 'cv-eval-local',
    jobId: job.id,
    applicationId,
    mode,
    evalStatus: 'SCORED',
    score,
    detScore,
    bm25Score,
    semanticScore,
    compositeScore,
    rankTier,
    tierCutoffsUsed: effectiveCutoffs,
    knockoutPassed,
    missingKnockoutSkills: hybrid.missingKnockoutSkills,
    knockoutReasons: hybrid.knockoutReasons,
    embeddingEngine: hybrid.embeddingEngine,
    matchedSkills,
    missingSkills,
    status: 'SCORED',
  };
}
