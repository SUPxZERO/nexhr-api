import { UnrecoverableError } from 'bullmq';
import {
  HybridScoringTaxonomyService,
  normalizeRubricConfig,
  type CandidateRankTier,
  type EducationTier,
} from '../../modules/recruitment/services/sub-modules/hybrid-scoring-taxonomy.service';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
  assertNonEmptyString,
} from '../worker-queues';

export type CanonicalRankTier = CandidateRankTier;

export interface CvEvalLocalJobData {
  tenantId: string;
  applicationId: string;
  jobId: string;
  requiredSkills: string[];
  cvText: string;
  jobDescriptionText?: string;
  yearsSinceRelevantExperience?: number;
  educationTier?: EducationTier;
  rubricWeights?: {
    detWeight?: number;
    bm25Weight?: number;
    semanticWeight?: number;
    knockoutSkills?: string[];
    skills?: number;
    experience?: number;
    education?: number;
  };
}

export interface JobRubricHydration {
  jobTitle: string;
  requiredSkills: string[];
  rubricWeights: unknown;
}

export interface CvEvalSaveInput {
  tenantId: string;
  applicationId: string;
  jobId: string;
  score: number;
  detScore: number;
  bm25Score: number;
  semanticScore: number;
  compositeScore: number;
  rankTier: CanonicalRankTier;
  knockoutPassed: boolean;
  cvEmbedding: number[];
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
  score: number;
  detScore: number;
  bm25Score: number;
  semanticScore: number;
  compositeScore: number;
  rankTier: CanonicalRankTier;
  knockoutPassed: boolean;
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
 * Maps a 0–100 composite score (plus knockout verdict) to canonical Prisma `RankTier` (`A | B | C | D`).
 * NEVER emits non-schema strings like `TIER_1..3`.
 */
export function scoreToRankTier(
  compositeScore: number,
  knockoutPassed = true,
): CanonicalRankTier {
  if (!knockoutPassed || !Number.isFinite(compositeScore)) {
    return 'D';
  }
  if (compositeScore >= 80) return 'A';
  if (compositeScore >= 65) return 'B';
  if (compositeScore >= 50) return 'C';
  return 'D';
}

/**
 * Deterministic zero-cost local CV skill coverage check (no paid external LLM API calls).
 */
export function scoreCvLocally(
  requiredSkills: string[],
  cvText: string,
): { score: number; matchedSkills: string[]; missingSkills: string[] } {
  const normalizedText = cvText.toLowerCase();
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
    (typeof raw.yearsSinceRelevantExperience !== 'number' ||
      !Number.isFinite(raw.yearsSinceRelevantExperience) ||
      raw.yearsSinceRelevantExperience < 0)
  ) {
    throw new UnrecoverableError(
      '[cv-eval-local] Invalid job payload: "yearsSinceRelevantExperience" must be a non-negative number.',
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

  const rawRubric = job.data.rubricWeights ?? jobContext?.rubricWeights;
  const rubric = normalizeRubricConfig(rawRubric);

  const jobDescriptionText =
    typeof raw.jobDescriptionText === 'string'
      ? raw.jobDescriptionText
      : (jobContext?.jobTitle ?? effectiveSkills.join(' '));

  const { score, matchedSkills, missingSkills } = scoreCvLocally(
    effectiveSkills,
    cvText,
  );

  const hybrid = sharedHybridScorer.evaluateCandidate({
    cvText,
    requiredSkills: effectiveSkills,
    jobDescriptionText,
    rubric,
    yearsSinceRelevantExperience: job.data.yearsSinceRelevantExperience,
    educationTier: job.data.educationTier,
  });

  const detScore = hybrid.scores.detScore;
  const bm25Score = hybrid.scores.bm25Score;
  const semanticScore = hybrid.scores.semanticScore;
  const compositeScore = hybrid.scores.compositeScore;
  const knockoutPassed = hybrid.knockoutPassed;
  const rankTier = scoreToRankTier(compositeScore, knockoutPassed);

  await port.saveScore({
    tenantId,
    applicationId,
    jobId,
    score,
    detScore,
    bm25Score,
    semanticScore,
    compositeScore,
    rankTier,
    knockoutPassed,
    cvEmbedding: hybrid.cvEmbedding,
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
    score,
    detScore,
    bm25Score,
    semanticScore,
    compositeScore,
    rankTier,
    knockoutPassed,
    matchedSkills,
    missingSkills,
    status: 'SCORED',
  };
}
