import { Injectable } from '@nestjs/common';
import {
  DEFAULT_TIER_CUTOFFS,
  HybridScoringTaxonomyService,
  normalizeBilingualText,
  normalizeRubricConfig,
  resolveTierCutoffs,
  type CandidateRankTier,
  type EducationTier,
  type RubricConfig,
  type TierCutoffs,
} from './hybrid-scoring-taxonomy.service';

export interface SimulatableCandidate {
  applicationId: string;
  anonymizedCode?: string;
  stage?: string;
  detScore: number;
  bm25Score: number;
  semanticScore: number;
  /** Optional stored baseline values when comparing against a persisted snapshot */
  compositeScore?: number | null;
  rankTier?: CandidateRankTier | null;
  knockoutPassed?: boolean;
  /** Optional normalized/raw matched skills enabling live knockout simulation */
  matchedSkills?: readonly string[];
  /** Optional extracted years of experience enabling live minYearsExperience knockout simulation */
  inferredYearsExperience?: number | null;
}

export type SimulatableRubricInput = Partial<RubricConfig> & {
  tierCutoffs?: Partial<TierCutoffs>;
  minYearsExperience?: number;
};

export interface LineUpPillarContributions {
  detContribution: number;
  bm25Contribution: number;
  semanticContribution: number;
}

export interface SimulatedCandidateRankItem {
  applicationId: string;
  anonymizedCode: string | null;
  stage: string | null;
  oldScore: number;
  newScore: number;
  scoreDelta: number;
  oldTier: CandidateRankTier;
  newTier: CandidateRankTier;
  tierChanged: boolean;
  oldKnockoutPassed: boolean;
  newKnockoutPassed: boolean;
  missingKnockoutSkills: string[];
  minYearsExperiencePassed: boolean | null;
  oldRank: number;
  newRank: number;
  /** Positive = moved UP in ranking (e.g. #4 -> #1 gives +3); negative = moved DOWN */
  rankDelta: number;
  contributions: LineUpPillarContributions;
}

export interface WeightDeltaEntry {
  before: number;
  after: number;
  delta: number;
}

export interface RubricDiffSummary {
  hasChanges: boolean;
  weightsChanged: {
    detWeight: WeightDeltaEntry;
    bm25Weight: WeightDeltaEntry;
    semanticWeight: WeightDeltaEntry;
  };
  knockoutSkillsAdded: string[];
  knockoutSkillsRemoved: string[];
  tierCutoffsChanged: Partial<
    Record<'A' | 'B' | 'C', { before: number; after: number }>
  >;
  minYearsExperienceChanged: {
    before: number | null;
    after: number | null;
  } | null;
  preferredEducationTierChanged: {
    before: EducationTier;
    after: EducationTier;
  } | null;
}

export interface RubricSimulationImpactSummary {
  totalCandidates: number;
  tierACountBefore: number;
  tierACountAfter: number;
  tierDistributionBefore: Record<CandidateRankTier, number>;
  tierDistributionAfter: Record<CandidateRankTier, number>;
  knockedOutBefore: number;
  knockedOutAfter: number;
  top5TurnoverCount: number;
  avgScoreDelta: number;
  maxRankGain: number;
  maxRankDrop: number;
  changedTierCount: number;
}

export interface PromotableRecruitmentSnapshotPayload {
  w_det: number;
  w_bm25: number;
  w_sem: number;
  detWeight: number;
  bm25Weight: number;
  semanticWeight: number;
  tier_cutoffs: TierCutoffs;
  knockout_skills: string[];
  preferred_education_tier: EducationTier;
  min_years_experience: number | null;
}

export interface RubricSimulationResult {
  candidates: SimulatedCandidateRankItem[];
  impact: RubricSimulationImpactSummary;
  rubricDiff: RubricDiffSummary;
  currentRubric: RubricConfig & { tierCutoffs: TierCutoffs };
  proposedRubric: RubricConfig & { tierCutoffs: TierCutoffs };
  /** Ready-to-promote payload for 1-click KnowledgeRuleSnapshot dry-run / freeze */
  snapshotCandidatePayload: PromotableRecruitmentSnapshotPayload;
  processingMs: number;
}

export interface RankedRetrievalHit {
  id: string;
  score?: number;
  /** Optional explicit 1-based rank; defaults to array index + 1 */
  rank?: number;
  metadata?: Record<string, unknown>;
}

export interface RrfFusionOptions {
  k?: number;
  denseWeight?: number;
  lexicalWeight?: number;
  limit?: number;
}

export interface RrfFusedHit {
  id: string;
  rrfScore: number;
  /** 0..100 score normalized against theoretical rank-1 consensus max */
  normalizedScore: number;
  denseRank: number | null;
  lexicalRank: number | null;
  denseScore: number | null;
  lexicalScore: number | null;
  matchedSources: ReadonlyArray<'DENSE' | 'LEXICAL'>;
  metadata?: Record<string, unknown>;
}

export interface MultiListRrfSource {
  sourceKey: string;
  weight?: number;
  hits: readonly RankedRetrievalHit[];
}

export interface MultiListRrfHit {
  id: string;
  rrfScore: number;
  normalizedScore: number;
  sourceRanks: Record<string, number>;
  sourceScores: Record<string, number | null>;
  matchedSources: string[];
  metadata?: Record<string, unknown>;
}

const scorerHelper = new HybridScoringTaxonomyService();

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(Math.max(0, Math.min(100, value)).toFixed(4));
}

function round4(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(4));
}

function normalizeSkillList(skills?: readonly string[]): string[] {
  if (!Array.isArray(skills)) return [];
  return Array.from(
    new Set(
      skills
        .filter((s): s is string => typeof s === 'string')
        .map((s) => normalizeBilingualText(s).trim().toLowerCase())
        .filter(Boolean),
    ),
  ).sort();
}

function computeWeightedComposite(
  detScore: number,
  bm25Score: number,
  semanticScore: number,
  rubric: RubricConfig,
): { composite: number; contributions: LineUpPillarContributions } {
  const safeDet = Number.isFinite(detScore) ? Math.max(0, Math.min(100, detScore)) : 0;
  const safeBm25 = Number.isFinite(bm25Score) ? Math.max(0, Math.min(100, bm25Score)) : 0;
  const safeSem = Number.isFinite(semanticScore)
    ? Math.max(0, Math.min(100, semanticScore))
    : 0;

  const wDet = Math.max(0, rubric.detWeight);
  const wBm25 = Math.max(0, rubric.bm25Weight);
  const wSem = Math.max(0, rubric.semanticWeight);
  const totalWeight = wDet + wBm25 + wSem;
  const safeTotal = totalWeight > 0 ? totalWeight : 1;

  const detContribution = round4((safeDet * wDet) / safeTotal);
  const bm25Contribution = round4((safeBm25 * wBm25) / safeTotal);
  const semanticContribution = round4((safeSem * wSem) / safeTotal);
  const composite = clampScore(
    (safeDet * wDet + safeBm25 * wBm25 + safeSem * wSem) / safeTotal,
  );

  return {
    composite,
    contributions: {
      detContribution,
      bm25Contribution,
      semanticContribution,
    },
  };
}

function evaluateCandidateKnockouts(
  candidate: SimulatableCandidate,
  rubric: RubricConfig,
  fallbackKnockoutPassed: boolean,
): {
  knockoutPassed: boolean;
  missingKnockoutSkills: string[];
  minYearsExperiencePassed: boolean | null;
} {
  const knockoutSkills = normalizeSkillList(rubric.knockoutSkills);
  let missingKnockoutSkills: string[] = [];
  let skillsPassed = fallbackKnockoutPassed;

  if (candidate.matchedSkills !== undefined) {
    const matchedSet = new Set(normalizeSkillList(candidate.matchedSkills));
    missingKnockoutSkills = knockoutSkills.filter((skill) => !matchedSet.has(skill));
    skillsPassed = missingKnockoutSkills.length === 0;
  } else if (knockoutSkills.length === 0) {
    skillsPassed = true;
  }

  let minYearsExperiencePassed: boolean | null = null;
  if (
    rubric.minYearsExperience !== undefined &&
    rubric.minYearsExperience > 0 &&
    candidate.inferredYearsExperience !== undefined &&
    candidate.inferredYearsExperience !== null &&
    Number.isFinite(candidate.inferredYearsExperience)
  ) {
    minYearsExperiencePassed =
      candidate.inferredYearsExperience >= rubric.minYearsExperience;
  }

  return {
    knockoutPassed: skillsPassed && minYearsExperiencePassed !== false,
    missingKnockoutSkills,
    minYearsExperiencePassed,
  };
}

function emptyTierDistribution(): Record<CandidateRankTier, number> {
  return { A: 0, B: 0, C: 0, D: 0 };
}

function compareRankedEntries(
  a: { knockoutPassed: boolean; score: number; detScore: number; applicationId: string },
  b: { knockoutPassed: boolean; score: number; detScore: number; applicationId: string },
): number {
  if (a.knockoutPassed !== b.knockoutPassed) {
    return a.knockoutPassed ? -1 : 1;
  }
  if (b.score !== a.score) {
    return b.score - a.score;
  }
  if (b.detScore !== a.detScore) {
    return b.detScore - a.detScore;
  }
  return a.applicationId.localeCompare(b.applicationId);
}

/**
 * Pure Layer-3 Live "What-If" Rubric Simulator (`LineUp` interactive ranking deltas)
 * and deterministic Reciprocal Rank Fusion (RRF) engine for Hybrid Search &
 * Cross-Job Talent Rediscovery.
 *
 * Executes completely in memory in `<15ms` with zero DB or external API calls.
 */
@Injectable()
export class RubricSimulatorService {
  /**
   * Simulates proposed rubric weights, knockout rules, min-years-experience, and tier cutoffs
   * over an in-memory candidate shortlist, returning LineUp stacked pillar contributions,
   * exact `oldRank -> newRank` (`rankDelta = oldRank - newRank`), aggregate impact metrics,
   * structured `rubricDiff`, and a 1-click `KnowledgeRuleSnapshot` promotion payload.
   */
  simulateRubricWhatIf(
    candidates: readonly SimulatableCandidate[],
    proposedRubric: SimulatableRubricInput,
    currentRubric?: SimulatableRubricInput,
  ): RubricSimulationResult {
    const startedAt = performance.now();

    const normalizedCurrent = normalizeRubricConfig(
      currentRubric,
      undefined,
      currentRubric?.tierCutoffs,
    );
    const currentCutoffs = resolveTierCutoffs(
      currentRubric?.tierCutoffs ?? normalizedCurrent.tierCutoffs,
      DEFAULT_TIER_CUTOFFS,
    );
    const effectiveCurrent = {
      ...normalizedCurrent,
      tierCutoffs: currentCutoffs,
    };

    // Proposed rubric inherits unspecified fields from currentRubric so partial slider patches work cleanly
    const mergedProposedRaw: SimulatableRubricInput = {
      detWeight: proposedRubric.detWeight ?? effectiveCurrent.detWeight,
      bm25Weight: proposedRubric.bm25Weight ?? effectiveCurrent.bm25Weight,
      semanticWeight: proposedRubric.semanticWeight ?? effectiveCurrent.semanticWeight,
      knockoutSkills:
        proposedRubric.knockoutSkills !== undefined
          ? proposedRubric.knockoutSkills
          : effectiveCurrent.knockoutSkills,
      preferredEducationTier:
        proposedRubric.preferredEducationTier ?? effectiveCurrent.preferredEducationTier,
      recencyMultipliers:
        proposedRubric.recencyMultipliers ?? effectiveCurrent.recencyMultipliers,
      tierCutoffs: proposedRubric.tierCutoffs
        ? { ...currentCutoffs, ...proposedRubric.tierCutoffs }
        : currentCutoffs,
      minYearsExperience:
        proposedRubric.minYearsExperience !== undefined
          ? proposedRubric.minYearsExperience
          : effectiveCurrent.minYearsExperience,
      sectionWeights: proposedRubric.sectionWeights ?? effectiveCurrent.sectionWeights,
    };

    const normalizedProposed = normalizeRubricConfig(
      mergedProposedRaw,
      undefined,
      mergedProposedRaw.tierCutoffs,
    );
    const proposedCutoffs = resolveTierCutoffs(
      mergedProposedRaw.tierCutoffs ?? normalizedProposed.tierCutoffs,
      currentCutoffs,
    );
    const effectiveProposed = {
      ...normalizedProposed,
      tierCutoffs: proposedCutoffs,
    };

    // Compute per-candidate before & after projections
    interface WorkingProjection {
      candidate: SimulatableCandidate;
      oldScore: number;
      newScore: number;
      oldTier: CandidateRankTier;
      newTier: CandidateRankTier;
      oldKnockoutPassed: boolean;
      newKnockoutPassed: boolean;
      missingKnockoutSkills: string[];
      minYearsExperiencePassed: boolean | null;
      contributions: LineUpPillarContributions;
    }

    const projections: WorkingProjection[] = candidates.map((cand) => {
      const baselineCalc = computeWeightedComposite(
        cand.detScore,
        cand.bm25Score,
        cand.semanticScore,
        effectiveCurrent,
      );
      const oldScore =
        !currentRubric &&
        typeof cand.compositeScore === 'number' &&
        Number.isFinite(cand.compositeScore)
          ? clampScore(cand.compositeScore)
          : baselineCalc.composite;

      const baselineKnockout = currentRubric
        ? evaluateCandidateKnockouts(
            cand,
            effectiveCurrent,
            cand.knockoutPassed ?? true,
          ).knockoutPassed
        : (cand.knockoutPassed ?? true);

      const oldTier =
        !currentRubric && cand.rankTier
          ? cand.rankTier
          : scorerHelper.assignRankTier(oldScore, baselineKnockout, currentCutoffs);

      const proposedCalc = computeWeightedComposite(
        cand.detScore,
        cand.bm25Score,
        cand.semanticScore,
        effectiveProposed,
      );

      const proposedKnockout = evaluateCandidateKnockouts(
        cand,
        effectiveProposed,
        baselineKnockout,
      );

      const newTier = scorerHelper.assignRankTier(
        proposedCalc.composite,
        proposedKnockout.knockoutPassed,
        proposedCutoffs,
      );

      return {
        candidate: cand,
        oldScore,
        newScore: proposedCalc.composite,
        oldTier,
        newTier,
        oldKnockoutPassed: baselineKnockout,
        newKnockoutPassed: proposedKnockout.knockoutPassed,
        missingKnockoutSkills: proposedKnockout.missingKnockoutSkills,
        minYearsExperiencePassed: proposedKnockout.minYearsExperiencePassed,
        contributions: proposedCalc.contributions,
      };
    });

    // Deterministic sorting for before and after rankings
    const sortedBefore = [...projections].sort((a, b) =>
      compareRankedEntries(
        {
          knockoutPassed: a.oldKnockoutPassed,
          score: a.oldScore,
          detScore: a.candidate.detScore,
          applicationId: a.candidate.applicationId,
        },
        {
          knockoutPassed: b.oldKnockoutPassed,
          score: b.oldScore,
          detScore: b.candidate.detScore,
          applicationId: b.candidate.applicationId,
        },
      ),
    );

    const sortedAfter = [...projections].sort((a, b) =>
      compareRankedEntries(
        {
          knockoutPassed: a.newKnockoutPassed,
          score: a.newScore,
          detScore: a.candidate.detScore,
          applicationId: a.candidate.applicationId,
        },
        {
          knockoutPassed: b.newKnockoutPassed,
          score: b.newScore,
          detScore: b.candidate.detScore,
          applicationId: b.candidate.applicationId,
        },
      ),
    );

    const oldRankById = new Map<string, number>();
    sortedBefore.forEach((p, idx) => {
      oldRankById.set(p.candidate.applicationId, idx + 1);
    });

    const oldTop5Set = new Set(
      sortedBefore.slice(0, 5).map((p) => p.candidate.applicationId),
    );
    const newTop5Ids = sortedAfter.slice(0, 5).map((p) => p.candidate.applicationId);
    const top5TurnoverCount = newTop5Ids.filter((id) => !oldTop5Set.has(id)).length;

    const tierDistributionBefore = emptyTierDistribution();
    const tierDistributionAfter = emptyTierDistribution();
    let knockedOutBefore = 0;
    let knockedOutAfter = 0;
    let scoreDeltaSum = 0;
    let maxRankGain = 0;
    let maxRankDrop = 0;
    let changedTierCount = 0;

    const simulatedItems: SimulatedCandidateRankItem[] = sortedAfter.map(
      (proj, idx) => {
        const newRank = idx + 1;
        const oldRank = oldRankById.get(proj.candidate.applicationId) ?? newRank;
        const rankDelta = oldRank - newRank;
        const scoreDelta = round4(proj.newScore - proj.oldScore);
        const tierChanged = proj.oldTier !== proj.newTier;

        tierDistributionBefore[proj.oldTier] += 1;
        tierDistributionAfter[proj.newTier] += 1;
        if (!proj.oldKnockoutPassed) knockedOutBefore += 1;
        if (!proj.newKnockoutPassed) knockedOutAfter += 1;
        scoreDeltaSum += scoreDelta;
        if (rankDelta > maxRankGain) maxRankGain = rankDelta;
        if (rankDelta < maxRankDrop) maxRankDrop = rankDelta;
        if (tierChanged) changedTierCount += 1;

        return {
          applicationId: proj.candidate.applicationId,
          anonymizedCode: proj.candidate.anonymizedCode ?? null,
          stage: proj.candidate.stage ?? null,
          oldScore: proj.oldScore,
          newScore: proj.newScore,
          scoreDelta,
          oldTier: proj.oldTier,
          newTier: proj.newTier,
          tierChanged,
          oldKnockoutPassed: proj.oldKnockoutPassed,
          newKnockoutPassed: proj.newKnockoutPassed,
          missingKnockoutSkills: proj.missingKnockoutSkills,
          minYearsExperiencePassed: proj.minYearsExperiencePassed,
          oldRank,
          newRank,
          rankDelta,
          contributions: proj.contributions,
        };
      },
    );

    const rubricDiff = this.buildRubricDiff(effectiveCurrent, effectiveProposed);

    const snapshotCandidatePayload: PromotableRecruitmentSnapshotPayload = {
      w_det: effectiveProposed.detWeight,
      w_bm25: effectiveProposed.bm25Weight,
      w_sem: effectiveProposed.semanticWeight,
      detWeight: effectiveProposed.detWeight,
      bm25Weight: effectiveProposed.bm25Weight,
      semanticWeight: effectiveProposed.semanticWeight,
      tier_cutoffs: { ...effectiveProposed.tierCutoffs },
      knockout_skills: normalizeSkillList(effectiveProposed.knockoutSkills),
      preferred_education_tier:
        effectiveProposed.preferredEducationTier ?? 'BACHELOR',
      min_years_experience: effectiveProposed.minYearsExperience ?? null,
    };

    return {
      candidates: simulatedItems,
      impact: {
        totalCandidates: candidates.length,
        tierACountBefore: tierDistributionBefore.A,
        tierACountAfter: tierDistributionAfter.A,
        tierDistributionBefore,
        tierDistributionAfter,
        knockedOutBefore,
        knockedOutAfter,
        top5TurnoverCount,
        avgScoreDelta:
          candidates.length > 0 ? round4(scoreDeltaSum / candidates.length) : 0,
        maxRankGain,
        maxRankDrop,
        changedTierCount,
      },
      rubricDiff,
      currentRubric: effectiveCurrent,
      proposedRubric: effectiveProposed,
      snapshotCandidatePayload,
      processingMs: Number((performance.now() - startedAt).toFixed(3)),
    };
  }

  /**
   * Deterministic Reciprocal Rank Fusion (Cormack, Clarke & Buettcher 2009):
   *   `RRF(d) = w_dense / (k + rank_dense(d)) + w_lexical / (k + rank_lexical(d))`
   *
   * Used to fuse pgvector HNSW dense retrieval with bilingual BM25+ lexical search
   * and cross-job Silver-Medalist Talent Rediscovery without fragile score-scale tuning.
   */
  fuseReciprocalRank(
    denseRanked: readonly RankedRetrievalHit[],
    lexicalRanked: readonly RankedRetrievalHit[],
    kOrOptions: number | RrfFusionOptions = 60,
  ): RrfFusedHit[] {
    const opts: RrfFusionOptions =
      typeof kOrOptions === 'number' ? { k: kOrOptions } : (kOrOptions ?? {});
    const k =
      typeof opts.k === 'number' && Number.isFinite(opts.k) && opts.k >= 0
        ? opts.k
        : 60;
    const denseWeight =
      typeof opts.denseWeight === 'number' &&
      Number.isFinite(opts.denseWeight) &&
      opts.denseWeight >= 0
        ? opts.denseWeight
        : 1.0;
    const lexicalWeight =
      typeof opts.lexicalWeight === 'number' &&
      Number.isFinite(opts.lexicalWeight) &&
      opts.lexicalWeight >= 0
        ? opts.lexicalWeight
        : 1.0;

    interface Bucket {
      id: string;
      denseRank: number | null;
      lexicalRank: number | null;
      denseScore: number | null;
      lexicalScore: number | null;
      metadata?: Record<string, unknown>;
    }

    const byId = new Map<string, Bucket>();

    const ingest = (
      hits: readonly RankedRetrievalHit[],
      source: 'DENSE' | 'LEXICAL',
    ): void => {
      for (let i = 0; i < hits.length; i += 1) {
        const hit = hits[i];
        if (!hit || typeof hit.id !== 'string' || hit.id.trim().length === 0) {
          continue;
        }
        const id = hit.id;
        const rank =
          typeof hit.rank === 'number' && Number.isFinite(hit.rank) && hit.rank >= 1
            ? Math.floor(hit.rank)
            : i + 1;
        const score =
          typeof hit.score === 'number' && Number.isFinite(hit.score)
            ? hit.score
            : null;

        let bucket = byId.get(id);
        if (!bucket) {
          bucket = {
            id,
            denseRank: null,
            lexicalRank: null,
            denseScore: null,
            lexicalScore: null,
            ...(hit.metadata ? { metadata: { ...hit.metadata } } : {}),
          };
          byId.set(id, bucket);
        } else if (hit.metadata) {
          bucket.metadata = { ...(bucket.metadata ?? {}), ...hit.metadata };
        }

        if (source === 'DENSE') {
          if (bucket.denseRank === null || rank < bucket.denseRank) {
            bucket.denseRank = rank;
            bucket.denseScore = score;
          }
        } else {
          if (bucket.lexicalRank === null || rank < bucket.lexicalRank) {
            bucket.lexicalRank = rank;
            bucket.lexicalScore = score;
          }
        }
      }
    };

    ingest(denseRanked, 'DENSE');
    ingest(lexicalRanked, 'LEXICAL');

    const maxPossibleRrf = (denseWeight + lexicalWeight) / (k + 1);
    const fused: RrfFusedHit[] = [];

    for (const bucket of byId.values()) {
      const denseContrib =
        bucket.denseRank !== null ? denseWeight / (k + bucket.denseRank) : 0;
      const lexicalContrib =
        bucket.lexicalRank !== null ? lexicalWeight / (k + bucket.lexicalRank) : 0;
      const rrfScore = Number((denseContrib + lexicalContrib).toFixed(8));
      const normalizedScore =
        maxPossibleRrf > 0
          ? clampScore((rrfScore / maxPossibleRrf) * 100)
          : 0;

      const matchedSources: Array<'DENSE' | 'LEXICAL'> = [];
      if (bucket.denseRank !== null) matchedSources.push('DENSE');
      if (bucket.lexicalRank !== null) matchedSources.push('LEXICAL');

      fused.push({
        id: bucket.id,
        rrfScore,
        normalizedScore,
        denseRank: bucket.denseRank,
        lexicalRank: bucket.lexicalRank,
        denseScore: bucket.denseScore,
        lexicalScore: bucket.lexicalScore,
        matchedSources,
        ...(bucket.metadata !== undefined ? { metadata: bucket.metadata } : {}),
      });
    }

    fused.sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) {
        return b.rrfScore - a.rrfScore;
      }
      if (b.matchedSources.length !== a.matchedSources.length) {
        return b.matchedSources.length - a.matchedSources.length;
      }
      const bestRankA = Math.min(
        a.denseRank ?? Number.MAX_SAFE_INTEGER,
        a.lexicalRank ?? Number.MAX_SAFE_INTEGER,
      );
      const bestRankB = Math.min(
        b.denseRank ?? Number.MAX_SAFE_INTEGER,
        b.lexicalRank ?? Number.MAX_SAFE_INTEGER,
      );
      if (bestRankA !== bestRankB) {
        return bestRankA - bestRankB;
      }
      return a.id.localeCompare(b.id);
    });

    if (
      typeof opts.limit === 'number' &&
      Number.isFinite(opts.limit) &&
      opts.limit >= 1
    ) {
      return fused.slice(0, Math.floor(opts.limit));
    }
    return fused;
  }

  /**
   * Generalized N-source Reciprocal Rank Fusion (e.g. fusing dense CV vector,
   * dense job-section vector, lexical BM25+, and skill-graph coverage).
   */
  fuseMultiListRrf(
    sources: readonly MultiListRrfSource[],
    k = 60,
    limit?: number,
  ): MultiListRrfHit[] {
    const safeK = Number.isFinite(k) && k >= 0 ? k : 60;
    const validSources = sources.filter(
      (s) => s && typeof s.sourceKey === 'string' && s.sourceKey.trim().length > 0,
    );
    if (validSources.length === 0) {
      return [];
    }

    interface Bucket {
      id: string;
      rrfScore: number;
      sourceRanks: Record<string, number>;
      sourceScores: Record<string, number | null>;
      metadata?: Record<string, unknown>;
    }

    const byId = new Map<string, Bucket>();
    let totalWeight = 0;

    for (const src of validSources) {
      const weight =
        typeof src.weight === 'number' && Number.isFinite(src.weight) && src.weight >= 0
          ? src.weight
          : 1.0;
      totalWeight += weight;

      const bestRankInSource = new Map<
        string,
        { rank: number; score: number | null; metadata?: Record<string, unknown> }
      >();

      for (let i = 0; i < src.hits.length; i += 1) {
        const hit = src.hits[i];
        if (!hit || typeof hit.id !== 'string' || hit.id.trim().length === 0) {
          continue;
        }
        const rank =
          typeof hit.rank === 'number' && Number.isFinite(hit.rank) && hit.rank >= 1
            ? Math.floor(hit.rank)
            : i + 1;
        const score =
          typeof hit.score === 'number' && Number.isFinite(hit.score)
            ? hit.score
            : null;
        const prev = bestRankInSource.get(hit.id);
        if (!prev || rank < prev.rank) {
          bestRankInSource.set(hit.id, { rank, score, metadata: hit.metadata });
        }
      }

      for (const [id, entry] of bestRankInSource.entries()) {
        let bucket = byId.get(id);
        if (!bucket) {
          bucket = {
            id,
            rrfScore: 0,
            sourceRanks: {},
            sourceScores: {},
            ...(entry.metadata ? { metadata: { ...entry.metadata } } : {}),
          };
          byId.set(id, bucket);
        } else if (entry.metadata) {
          bucket.metadata = { ...(bucket.metadata ?? {}), ...entry.metadata };
        }
        bucket.sourceRanks[src.sourceKey] = entry.rank;
        bucket.sourceScores[src.sourceKey] = entry.score;
        bucket.rrfScore += weight / (safeK + entry.rank);
      }
    }

    const maxPossible = totalWeight / (safeK + 1);
    const hits: MultiListRrfHit[] = Array.from(byId.values()).map((bucket) => ({
      id: bucket.id,
      rrfScore: Number(bucket.rrfScore.toFixed(8)),
      normalizedScore:
        maxPossible > 0 ? clampScore((bucket.rrfScore / maxPossible) * 100) : 0,
      sourceRanks: bucket.sourceRanks,
      sourceScores: bucket.sourceScores,
      matchedSources: Object.keys(bucket.sourceRanks).sort(),
      ...(bucket.metadata !== undefined ? { metadata: bucket.metadata } : {}),
    }));

    hits.sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
      if (b.matchedSources.length !== a.matchedSources.length) {
        return b.matchedSources.length - a.matchedSources.length;
      }
      return a.id.localeCompare(b.id);
    });

    if (typeof limit === 'number' && Number.isFinite(limit) && limit >= 1) {
      return hits.slice(0, Math.floor(limit));
    }
    return hits;
  }

  private buildRubricDiff(
    before: RubricConfig & { tierCutoffs: TierCutoffs },
    after: RubricConfig & { tierCutoffs: TierCutoffs },
  ): RubricDiffSummary {
    const detDelta = round4(after.detWeight - before.detWeight);
    const bm25Delta = round4(after.bm25Weight - before.bm25Weight);
    const semDelta = round4(after.semanticWeight - before.semanticWeight);

    const beforeKnockouts = new Set(normalizeSkillList(before.knockoutSkills));
    const afterKnockouts = new Set(normalizeSkillList(after.knockoutSkills));
    const knockoutSkillsAdded = Array.from(afterKnockouts)
      .filter((s) => !beforeKnockouts.has(s))
      .sort();
    const knockoutSkillsRemoved = Array.from(beforeKnockouts)
      .filter((s) => !afterKnockouts.has(s))
      .sort();

    const tierCutoffsChanged: Partial<
      Record<'A' | 'B' | 'C', { before: number; after: number }>
    > = {};
    for (const tier of ['A', 'B', 'C'] as const) {
      if (before.tierCutoffs[tier] !== after.tierCutoffs[tier]) {
        tierCutoffsChanged[tier] = {
          before: before.tierCutoffs[tier],
          after: after.tierCutoffs[tier],
        };
      }
    }

    const beforeMinYears = before.minYearsExperience ?? null;
    const afterMinYears = after.minYearsExperience ?? null;
    const minYearsExperienceChanged =
      beforeMinYears !== afterMinYears
        ? { before: beforeMinYears, after: afterMinYears }
        : null;

    const beforeEdu = before.preferredEducationTier ?? 'BACHELOR';
    const afterEdu = after.preferredEducationTier ?? 'BACHELOR';
    const preferredEducationTierChanged =
      beforeEdu !== afterEdu ? { before: beforeEdu, after: afterEdu } : null;

    const hasChanges =
      detDelta !== 0 ||
      bm25Delta !== 0 ||
      semDelta !== 0 ||
      knockoutSkillsAdded.length > 0 ||
      knockoutSkillsRemoved.length > 0 ||
      Object.keys(tierCutoffsChanged).length > 0 ||
      minYearsExperienceChanged !== null ||
      preferredEducationTierChanged !== null;

    return {
      hasChanges,
      weightsChanged: {
        detWeight: { before: before.detWeight, after: after.detWeight, delta: detDelta },
        bm25Weight: {
          before: before.bm25Weight,
          after: after.bm25Weight,
          delta: bm25Delta,
        },
        semanticWeight: {
          before: before.semanticWeight,
          after: after.semanticWeight,
          delta: semDelta,
        },
      },
      knockoutSkillsAdded,
      knockoutSkillsRemoved,
      tierCutoffsChanged,
      minYearsExperienceChanged,
      preferredEducationTierChanged,
    };
  }
}
