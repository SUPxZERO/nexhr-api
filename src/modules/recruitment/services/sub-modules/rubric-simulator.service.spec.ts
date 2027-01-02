import { describe, expect, it, vi } from 'vitest';
import type { INestApplicationContext } from '@nestjs/common';
import { UnrecoverableError } from 'bullmq';

vi.mock('../../../../app.module', () => ({
  AppModule: class MockAppModule {},
}));

import {
  DEFAULT_TIER_CUTOFFS,
  HybridScoringTaxonomyService,
  computeBm25CorpusStats,
  extractKhmerCharTrigrams,
  extractSnapshotScoringOverrides,
  normalizeRubricConfig,
  resolveTierCutoffs,
  stripNegatedClauses,
} from './hybrid-scoring-taxonomy.service';
import {
  RubricSimulatorService,
  type SimulatableCandidate,
} from './rubric-simulator.service';
import {
  mergeJobAndPayloadRubric,
  processCvEvalLocalJob,
  scoreToRankTier,
  type CvEvalSaveInput,
} from '../../../../worker/processors/cv-eval-local.processor';
import { buildWorkerProcessorRegistry } from '../../../../worker.main';

const TEST_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const TEST_APP_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TEST_JOB_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('HybridScoringTaxonomyService — Wave 1A Upgrades', () => {
  const scoring = new HybridScoringTaxonomyService();

  it('unifies tier cutoffs to { A: 85, B: 70, C: 50 } matching KnowledgeRuleSnapshot and honors snapshot overrides', () => {
    expect(DEFAULT_TIER_CUTOFFS).toEqual({ A: 85, B: 70, C: 50 });

    // Default unified thresholds (fixing legacy 80/65/50 drift)
    expect(scoring.assignRankTier(85, true)).toBe('A');
    expect(scoring.assignRankTier(84.99, true)).toBe('B');
    expect(scoring.assignRankTier(70, true)).toBe('B');
    expect(scoring.assignRankTier(69.99, true)).toBe('C');
    expect(scoring.assignRankTier(50, true)).toBe('C');
    expect(scoring.assignRankTier(49.99, true)).toBe('D');
    expect(scoring.assignRankTier(99, false)).toBe('D');

    // scoreToRankTier in cv-eval-local processor matches 1:1
    expect(scoreToRankTier(84.5, true)).toBe('B');
    expect(scoreToRankTier(85.0, true)).toBe('A');
    expect(scoreToRankTier(69.0, true)).toBe('C');
    expect(scoreToRankTier(70.0, true)).toBe('B');

    // Snapshot snake_case extraction + override
    const overrides = extractSnapshotScoringOverrides({
      w_det: 0.5,
      w_bm25: 0.25,
      w_sem: 0.25,
      tier_cutoffs: { A: 90, B: 75, C: 55 },
      bm25_plus: { k1: 1.8, b: 0.7, delta: 0.8 },
      skill_aliases: { nssf: ['ប.ស.ស'] },
    });
    expect(overrides.tierCutoffs).toEqual({ A: 90, B: 75, C: 55 });
    expect(overrides.defaultRubricWeights).toEqual({
      detWeight: 0.5,
      bm25Weight: 0.25,
      semanticWeight: 0.25,
    });
    expect(scoring.assignRankTier(88, true, overrides.tierCutoffs)).toBe('B');
    expect(scoring.assignRankTier(90, true, overrides.tierCutoffs)).toBe('A');

    // Monotonicity clamp: B cannot exceed A, C cannot exceed B
    expect(resolveTierCutoffs({ A: 75, B: 85, C: 90 })).toEqual({
      A: 75,
      B: 75,
      C: 75,
    });
  });

  it('uses real corpus IDF, EN+KM stopword filtering, overlapping Khmer character trigrams, and bilingual expandedQueryTerms in BM25+', () => {
    // 1. Overlapping Khmer character trigrams
    const trigrams = extractKhmerCharTrigrams('ប្រធានរោងជាង');
    expect(trigrams.length).toBeGreaterThan(5);
    expect(trigrams.every((t) => t.startsWith('km3:'))).toBe(true);

    // Compound Khmer word differing in segmentation still scores positive via km3 trigrams
    const compoundRecall = scoring.computeBm25PlusScore(
      'ប្រធានរោងជាងដែក',
      'បទពិសោធន៍ជា ប្រធាន រោងជាង ដែក រយៈពេល ៥ឆ្នាំ',
    );
    expect(compoundRecall).toBeGreaterThan(25);

    // 2. Real corpus IDF weights rare domain terms higher than ubiquitous generic words
    const corpusDocs = [
      'experienced officer working in phnom penh office team',
      'experienced officer working in phnom penh office team',
      'experienced officer working in phnom penh office team',
      'experienced officer working in phnom penh office team',
      'experienced officer working in phnom penh office team with prakas 443 seniority',
    ];
    const corpusStats = computeBm25CorpusStats(corpusDocs);
    expect(corpusStats.totalDocs).toBe(5);
    expect(corpusStats.docFreqs['prakas']).toBe(1);
    expect(corpusStats.docFreqs['officer']).toBe(5);

    const query = 'officer prakas seniority';
    const rareDocScore = scoring.computeBm25PlusScore(
      query,
      'prakas seniority specialist',
      undefined,
      { corpusStats },
    );
    const ubiquitousDocScore = scoring.computeBm25PlusScore(
      query,
      'officer specialist',
      undefined,
      { corpusStats },
    );
    expect(rareDocScore).toBeGreaterThan(ubiquitousDocScore);

    // 3. Bilingual EN<->KM expandedQueryTerms gives full credit to Khmer CV without diluting English CV
    const enCvScoreNoExp = scoring.computeBm25PlusScore(
      'Payroll NSSF Compliance',
      'Managed monthly Payroll and NSSF compliance for 120 staff.',
    );
    const enCvScoreWithExp = scoring.computeBm25PlusScore(
      'Payroll NSSF Compliance',
      'Managed monthly Payroll and NSSF compliance for 120 staff.',
      undefined,
      { expandedQueryTerms: ['គណនាប្រាក់បៀវត្ស', 'បេឡាជាតិសន្តិសុខសង្គម', 'ប.ស.ស'] },
    );
    expect(enCvScoreWithExp).toBeGreaterThanOrEqual(enCvScoreNoExp);

    const kmCvScoreNoExp = scoring.computeBm25PlusScore(
      'Payroll NSSF',
      'ជំនាញ គណនាប្រាក់បៀវត្ស និង បេឡាជាតិសន្តិសុខសង្គម ប.ស.ស',
    );
    const kmCvScoreWithExp = scoring.computeBm25PlusScore(
      'Payroll NSSF',
      'ជំនាញ គណនាប្រាក់បៀវត្ស និង បេឡាជាតិសន្តិសុខសង្គម ប.ស.ស',
      undefined,
      { expandedQueryTerms: ['គណនាប្រាក់បៀវត្ស', 'បេឡាជាតិសន្តិសុខសង្គម', 'ប.ស.ស'] },
    );
    expect(kmCvScoreNoExp).toBe(0);
    expect(kmCvScoreWithExp).toBeGreaterThan(40);
  });

  it('applies section-weighted deterministic scoring, adjacent skill credit, minYearsExperience knockout, and neutral unknown defaults', () => {
    const baseRubric = normalizeRubricConfig({
      detWeight: 0.45,
      bm25Weight: 0.3,
      semanticWeight: 0.25,
      knockoutSkills: ['TypeScript'],
      preferredEducationTier: 'BACHELOR',
      minYearsExperience: 3,
    });

    // 1. Neutral unknown defaults (education=50, recency=1.0x — NO fake 100 edu or 1.2x recency boost!)
    const unannotated = scoring.evaluateCandidate({
      cvText: 'TypeScript NestJS PostgreSQL',
      requiredSkills: ['TypeScript', 'NestJS', 'PostgreSQL'],
      jobDescriptionText: 'Backend Engineer',
      rubric: baseRubric,
    });
    expect(unannotated.scores.educationScore).toBe(50);
    expect(unannotated.scores.recencyMultiplier).toBe(1.0);
    // 100% skills (80) + 50% education (10) = 90 * 1.0 = 90
    expect(unannotated.scores.detScore).toBe(90);

    // Explicit values still work identically (BACHELOR=100, current=1.2x -> clamped 100)
    const explicit = scoring.evaluateCandidate({
      cvText: 'TypeScript NestJS PostgreSQL',
      requiredSkills: ['TypeScript', 'NestJS', 'PostgreSQL'],
      jobDescriptionText: 'Backend Engineer',
      rubric: baseRubric,
      educationTier: 'BACHELOR',
      yearsSinceRelevantExperience: 0.5,
    });
    expect(explicit.scores.educationScore).toBe(100);
    expect(explicit.scores.recencyMultiplier).toBe(1.2);
    expect(explicit.scores.detScore).toBe(100);

    // 2. Section-weighted scoring: skill backed by EXPERIENCE (1.0) outscores bare SKILLS dump (0.85) or OTHER (0.65)
    const expBacked = scoring.evaluateCandidate({
      cvText: 'TypeScript NestJS PostgreSQL',
      sections: {
        EXPERIENCE: 'Built production TypeScript, NestJS, and PostgreSQL APIs for 4 years.',
      },
      requiredSkills: ['TypeScript', 'NestJS', 'PostgreSQL'],
      jobDescriptionText: 'Backend Engineer',
      rubric: baseRubric,
      inferredYearsExperience: 4,
    });
    const keywordDump = scoring.evaluateCandidate({
      cvText: 'TypeScript NestJS PostgreSQL',
      sections: {
        OTHER: 'Interests: TypeScript NestJS PostgreSQL',
      },
      requiredSkills: ['TypeScript', 'NestJS', 'PostgreSQL'],
      jobDescriptionText: 'Backend Engineer',
      rubric: baseRubric,
      inferredYearsExperience: 4,
    });
    expect(expBacked.weightedSkillCoverage).toBe(1);
    expect(keywordDump.weightedSkillCoverage).toBe(0.65);
    expect(expBacked.scores.detScore).toBeGreaterThan(keywordDump.scores.detScore);
    expect(expBacked.sectionSkillMatches['typescript']).toBe('EXPERIENCE');
    expect(keywordDump.sectionSkillMatches['typescript']).toBe('OTHER');

    // 3. Adjacent skill credit boosts deterministic score without bypassing skill knockouts
    const withAdjacent = scoring.evaluateCandidate({
      cvText: 'TypeScript Express MySQL',
      requiredSkills: ['TypeScript', 'NestJS', 'PostgreSQL'],
      jobDescriptionText: 'Backend Engineer',
      rubric: baseRubric,
      adjacentSkillMatches: [
        {
          skill: 'PostgreSQL',
          creditWeight: 0.6,
          matchedVia: 'MySQL',
          relationType: 'ADJACENT_TO',
          section: 'EXPERIENCE',
        },
      ],
      inferredYearsExperience: 4,
    });
    expect(withAdjacent.adjacentSkillsCredited).toHaveLength(1);
    expect(withAdjacent.weightedSkillCoverage).toBeCloseTo((1 + 0.6) / 3, 3);

    // 4. Real minYearsExperience knockout enforces Tier D when candidate has fewer years than required
    const underExp = scoring.evaluateCandidate({
      cvText: 'TypeScript NestJS PostgreSQL',
      requiredSkills: ['TypeScript', 'NestJS', 'PostgreSQL'],
      jobDescriptionText: 'Backend Engineer',
      rubric: baseRubric,
      inferredYearsExperience: 1,
      educationTier: 'BACHELOR',
      yearsSinceRelevantExperience: 0,
    });
    expect(underExp.minYearsExperiencePassed).toBe(false);
    expect(underExp.knockoutPassed).toBe(false);
    expect(underExp.rankTier).toBe('D');
    expect(underExp.knockoutReasons).toContain('BELOW_MIN_YEARS_EXPERIENCE:1<3');
  });

  it('accepts caller-supplied 384d ONNX vectors and tags embeddingEngine honestly in result & explainLines', () => {
    const unitVec = new Array<number>(384).fill(0);
    unitVec[0] = 1;

    const onnxEval = scoring.evaluateCandidate({
      cvText: 'Payroll specialist',
      requiredSkills: ['Payroll'],
      jobDescriptionText: 'HR Payroll',
      rubric: normalizeRubricConfig({}),
      cvEmbedding: unitVec,
      jobEmbedding: unitVec,
      embeddingEngine: 'ONNX_E5_SMALL_INT8',
    });
    expect(onnxEval.embeddingEngine).toBe('ONNX_E5_SMALL_INT8');
    expect(onnxEval.scores.semanticScore).toBe(100);
    expect(
      onnxEval.explainLines.some((l) => l.includes('ONNX_E5_SMALL_INT8')),
    ).toBe(true);

    const hashEval = scoring.evaluateCandidate({
      cvText: 'Payroll specialist',
      requiredSkills: ['Payroll'],
      jobDescriptionText: 'HR Payroll',
      rubric: normalizeRubricConfig({}),
    });
    expect(hashEval.embeddingEngine).toBe('HASH_FALLBACK_384');
    expect(
      hashEval.explainLines.some((l) => l.includes('HASH_FALLBACK_384')),
    ).toBe(true);
  });

  it('strips EN and KM negated clauses before Aho-Corasick skill matching & knockouts while preserving positive clauses', () => {
    // 1. Exact JL-SEED-V1 negated benchmark cases (CV-HR-08, CV-WKS-08, CV-ENG-08)
    const hr08 = scoring.evaluateCandidate({
      cvText:
        '2022-2026: Managed HRIS onboarding, Excel attendance sheets, and Cambodia Labor Law contracts. No NSSF or GDT Tax on Salary filing experience.',
      requiredSkills: ['Cambodia Labor Law', 'NSSF', 'GDT Tax on Salary', 'Excel', 'HRIS'],
      jobDescriptionText: 'HR & Payroll Officer',
      rubric: normalizeRubricConfig({
        knockoutSkills: ['NSSF', 'GDT Tax on Salary'],
      }),
    });
    expect(hr08.skillMatch.matchedSkills).toEqual(['cambodia labor law', 'excel', 'hris']);
    expect(hr08.knockoutPassed).toBe(false);
    expect(hr08.missingKnockoutSkills).toEqual(['nssf', 'gdt tax on salary']);
    expect(hr08.rankTier).toBe('D');

    const wks08 = scoring.evaluateCandidate({
      cvText:
        '2021-2026: Preventive Maintenance, CNC repair, Quality Control, and Safety Compliance. Individual contributor without Workshop Supervision or Shift Scheduling.',
      requiredSkills: [
        'Safety Compliance',
        'Preventive Maintenance',
        'Quality Control',
        'CNC',
        'Workshop Supervision',
        'Shift Scheduling',
      ],
      jobDescriptionText: 'Workshop Supervisor',
      rubric: normalizeRubricConfig({
        knockoutSkills: ['Workshop Supervision', 'Shift Scheduling'],
      }),
    });
    expect(wks08.skillMatch.matchedSkills).toEqual([
      'cnc',
      'preventive maintenance',
      'quality control',
      'safety compliance',
    ]);
    expect(wks08.knockoutPassed).toBe(false);
    expect(wks08.missingKnockoutSkills).toEqual([
      'workshop supervision',
      'shift scheduling',
    ]);

    const eng08 = scoring.evaluateCandidate({
      cvText:
        '2022-2026: Built Next.js frontends in TypeScript with Playwright tests and Docker CI. No NestJS or PostgreSQL backend experience.',
      requiredSkills: ['TypeScript', 'Next.js', 'Docker', 'Playwright', 'NestJS', 'PostgreSQL'],
      jobDescriptionText: 'Full-Stack Engineer',
      rubric: normalizeRubricConfig({
        knockoutSkills: ['NestJS', 'PostgreSQL'],
      }),
    });
    expect(eng08.skillMatch.matchedSkills).toEqual([
      'docker',
      'next.js',
      'playwright',
      'typescript',
    ]);
    expect(eng08.knockoutPassed).toBe(false);
    expect(eng08.missingKnockoutSkills).toEqual(['nestjs', 'postgresql']);

    // 2. Contrastive pivot ("but") & separate positive sentence retain positive skills
    const contrastive = scoring.matchSkillsWithTrie(
      'Lack of NestJS and no experience in Docker, but strong TypeScript and PostgreSQL. Also not only Next.js but also Playwright.',
      ['TypeScript', 'PostgreSQL', 'Next.js', 'Playwright', 'NestJS', 'Docker'],
    );
    expect(contrastive.matchedSkills).toEqual([
      'next.js',
      'playwright',
      'postgresql',
      'typescript',
    ]);

    // Positive mention in another sentence still matches even after an earlier negated mention
    const positiveLater = scoring.matchSkillsWithTrie(
      'Had no NSSF experience in 2020. Managed full NSSF and Payroll filings from 2022-2026.',
      ['NSSF', 'Payroll'],
    );
    expect(positiveLater.matchedSkills).toEqual(['nssf', 'payroll']);

    // 3. Khmer negation ("មិនមាន", "គ្មាន", "ពុំមាន") + Khmer contrastive ("ប៉ុន្តែ") + Khmer positive guard ("គ្មានគ្រោះថ្នាក់")
    const kmNegated = scoring.evaluateCandidate({
      cvText:
        'មានបទពិសោធន៍ គណនាប្រាក់បៀវត្ស និង គ្មានគ្រោះថ្នាក់ការងារ លើ សុវត្ថិភាពការងារ។ មិនមានបទពិសោធន៍ ប.ស.ស និង ពន្ធលើប្រាក់បៀវត្ស។ គ្មានជំនាញ គ្រប់គ្រងរោងជាង ប៉ុន្តែ មានជំនាញ ត្រួតពិនិត្យគុណភាព។ ពុំមាន ច្បាប់ការងារកម្ពុជា។',
      requiredSkills: [
        'Payroll',
        'Safety Compliance',
        'NSSF',
        'GDT Tax on Salary',
        'Workshop Supervision',
        'Quality Control',
        'Cambodia Labor Law',
      ],
      jobDescriptionText: 'Bilingual HR / Ops',
      rubric: normalizeRubricConfig({ knockoutSkills: ['NSSF'] }),
    });
    expect(kmNegated.skillMatch.matchedSkills).toEqual([
      'payroll',
      'quality control',
      'safety compliance',
    ]);
    expect(kmNegated.knockoutPassed).toBe(false);
    expect(kmNegated.missingKnockoutSkills).toEqual(['nssf']);

    // Positive achievement guard ("No safety incidents" / "without errors") & "No. 12" untouched
    const cleanedPositive = stripNegatedClauses(
      'No safety incidents across Safety Compliance audits without errors at No. 12 St 271.',
    );
    expect(cleanedPositive).toContain('Safety Compliance');
  });
});

describe('RubricSimulatorService — LineUp What-If Simulator & RRF', () => {
  const simulator = new RubricSimulatorService();

  const sampleCandidates: SimulatableCandidate[] = [
    {
      applicationId: 'cand-1',
      anonymizedCode: 'ANON-0001',
      stage: 'SCREENED',
      detScore: 95,
      bm25Score: 60,
      semanticScore: 55,
      matchedSkills: ['nssf', 'payroll', 'excel'],
      inferredYearsExperience: 4,
    },
    {
      applicationId: 'cand-2',
      anonymizedCode: 'ANON-0002',
      stage: 'SCREENED',
      detScore: 70,
      bm25Score: 90,
      semanticScore: 92,
      matchedSkills: ['nssf', 'payroll', 'cambodia labor law'],
      inferredYearsExperience: 5,
    },
    {
      applicationId: 'cand-3',
      anonymizedCode: 'ANON-0003',
      stage: 'INTERVIEW',
      detScore: 82,
      bm25Score: 78,
      semanticScore: 80,
      matchedSkills: ['nssf', 'excel'],
      inferredYearsExperience: 2,
    },
    {
      applicationId: 'cand-4',
      anonymizedCode: 'ANON-0004',
      stage: 'SCREENED',
      detScore: 60,
      bm25Score: 95,
      semanticScore: 98,
      matchedSkills: ['payroll', 'cambodia labor law'],
      inferredYearsExperience: 6,
    },
    {
      applicationId: 'cand-5',
      anonymizedCode: 'ANON-0005',
      stage: 'SCREENED',
      detScore: 88,
      bm25Score: 85,
      semanticScore: 86,
      matchedSkills: ['nssf', 'payroll', 'cambodia labor law', 'prakas 443'],
      inferredYearsExperience: 7,
    },
    {
      applicationId: 'cand-6',
      anonymizedCode: 'ANON-0006',
      stage: 'APPLIED',
      detScore: 50,
      bm25Score: 45,
      semanticScore: 40,
      matchedSkills: ['excel'],
      inferredYearsExperience: 1,
    },
    {
      applicationId: 'cand-7',
      anonymizedCode: 'ANON-0007',
      stage: 'SCREENED',
      detScore: 55,
      bm25Score: 88,
      semanticScore: 96,
      matchedSkills: ['payroll', 'cambodia labor law'],
      inferredYearsExperience: 5,
    },
  ];

  it('recomputes LineUp scores, exact rankDelta, knockout toggles, impact summary, rubricDiff, and snapshotCandidatePayload', () => {
    const currentRubric = {
      detWeight: 0.7,
      bm25Weight: 0.15,
      semanticWeight: 0.15,
      knockoutSkills: ['nssf'],
      tierCutoffs: { A: 85, B: 70, C: 50 },
    };

    // Shift weight strongly to semantic + add minYearsExperience=3 + remove nssf knockout
    const proposedRubric = {
      detWeight: 0.15,
      bm25Weight: 0.25,
      semanticWeight: 0.6,
      knockoutSkills: [],
      minYearsExperience: 3,
      tierCutoffs: { A: 82, B: 68, C: 50 },
    };

    const result = simulator.simulateRubricWhatIf(
      sampleCandidates,
      proposedRubric,
      currentRubric,
    );

    expect(result.candidates).toHaveLength(7);
    expect(result.processingMs).toBeGreaterThanOrEqual(0);
    expect(result.processingMs).toBeLessThan(250);

    // cand-4 was knocked out before (missing nssf -> oldRank 5), now passes with high semantic score -> big positive rankDelta!
    const cand4 = result.candidates.find((c) => c.applicationId === 'cand-4')!;
    expect(cand4.oldKnockoutPassed).toBe(false);
    expect(cand4.newKnockoutPassed).toBe(true);
    expect(cand4.oldTier).toBe('D');
    expect(cand4.newTier).toBe('A');
    expect(cand4.rankDelta).toBeGreaterThan(0);
    expect(cand4.newRank).toBeLessThan(cand4.oldRank);

    // cand-7 jumps from outside Top-5 (oldRank 6, knocked out) straight into Top-5 -> drives real top5TurnoverCount >= 1
    const cand7 = result.candidates.find((c) => c.applicationId === 'cand-7')!;
    expect(cand7.oldRank).toBeGreaterThan(5);
    expect(cand7.newRank).toBeLessThanOrEqual(5);

    // cand-3 had 2 years experience -> now knocked out by minYearsExperience=3
    const cand3 = result.candidates.find((c) => c.applicationId === 'cand-3')!;
    expect(cand3.minYearsExperiencePassed).toBe(false);
    expect(cand3.newKnockoutPassed).toBe(false);
    expect(cand3.newTier).toBe('D');

    // Contributions sum cleanly to newScore
    for (const item of result.candidates) {
      const sum =
        item.contributions.detContribution +
        item.contributions.bm25Contribution +
        item.contributions.semanticContribution;
      expect(sum).toBeCloseTo(item.newScore, 2);
    }

    // Impact metrics & rubricDiff
    expect(result.impact.totalCandidates).toBe(7);
    expect(result.impact.top5TurnoverCount).toBeGreaterThanOrEqual(1);
    expect(result.rubricDiff.hasChanges).toBe(true);
    expect(result.rubricDiff.knockoutSkillsRemoved).toEqual(['nssf']);
    expect(result.rubricDiff.minYearsExperienceChanged).toEqual({
      before: null,
      after: 3,
    });
    expect(result.rubricDiff.tierCutoffsChanged.A).toEqual({
      before: 85,
      after: 82,
    });
    expect(result.snapshotCandidatePayload.tier_cutoffs).toEqual({
      A: 82,
      B: 68,
      C: 50,
    });
    expect(result.snapshotCandidatePayload.min_years_experience).toBe(3);
  });

  it('executes 250-candidate LineUp simulation fast even under parallel CI contention', () => {
    const bulk: SimulatableCandidate[] = Array.from({ length: 250 }, (_, i) => ({
      applicationId: `cand-${String(i).padStart(4, '0')}`,
      detScore: (i * 37) % 101,
      bm25Score: (i * 53) % 101,
      semanticScore: (i * 71) % 101,
      matchedSkills: i % 3 === 0 ? ['nssf'] : ['nssf', 'payroll'],
      inferredYearsExperience: (i % 8) + 1,
    }));

    const proposed = {
      detWeight: 0.3,
      bm25Weight: 0.3,
      semanticWeight: 0.4,
      minYearsExperience: 2,
    };
    const current = { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 };

    // Warm up JIT once, then measure best of 5 runs to avoid OS preemption/GC jitter under 100+ parallel Vitest workers
    simulator.simulateRubricWhatIf(bulk, proposed, current);
    let bestMs = Number.POSITIVE_INFINITY;
    let lastCount = 0;
    for (let run = 0; run < 5; run += 1) {
      const res = simulator.simulateRubricWhatIf(bulk, proposed, current);
      lastCount = res.candidates.length;
      if (res.processingMs < bestMs) {
        bestMs = res.processingMs;
      }
    }
    expect(lastCount).toBe(250);
    expect(bestMs).toBeLessThan(50);
  });

  it('computes exact deterministic Reciprocal Rank Fusion (RRF) for hybrid search & Talent Rediscovery', () => {
    const dense = [
      { id: 'app-a', score: 0.92 }, // rank 1
      { id: 'app-b', score: 0.88 }, // rank 2
      { id: 'app-c', score: 0.81 }, // rank 3
    ];
    const lexical = [
      { id: 'app-b', score: 85.0 }, // rank 1
      { id: 'app-d', score: 79.0 }, // rank 2
      { id: 'app-a', score: 72.0 }, // rank 3
    ];

    const fused = simulator.fuseReciprocalRank(dense, lexical, 60);

    // app-b: 1/(60+2) + 1/(60+1) = 0.01612903 + 0.01639344 = 0.03252247
    // app-a: 1/(60+1) + 1/(60+3) = 0.01639344 + 0.01587302 = 0.03226646
    // app-d: 1/(60+2)            = 0.01612903
    // app-c: 1/(60+3)            = 0.01587302
    expect(fused.map((h) => h.id)).toEqual(['app-b', 'app-a', 'app-d', 'app-c']);
    expect(fused[0].rrfScore).toBeCloseTo(1 / 62 + 1 / 61, 6);
    expect(fused[0].matchedSources).toEqual(['DENSE', 'LEXICAL']);
    expect(fused[0].denseRank).toBe(2);
    expect(fused[0].lexicalRank).toBe(1);
    expect(fused[2].matchedSources).toEqual(['LEXICAL']);
    expect(fused[3].matchedSources).toEqual(['DENSE']);

    // Multi-list RRF generalizes cleanly across 3+ ranking signals
    const multi = simulator.fuseMultiListRrf(
      [
        { sourceKey: 'dense_cv', hits: [{ id: 'x' }, { id: 'y' }] },
        { sourceKey: 'bm25_km', hits: [{ id: 'y' }, { id: 'z' }] },
        { sourceKey: 'skill_graph', hits: [{ id: 'y' }, { id: 'x' }] },
      ],
      60,
      2,
    );
    expect(multi).toHaveLength(2);
    expect(multi[0].id).toBe('y');
    expect(multi[0].matchedSources).toEqual(['bm25_km', 'dense_cv', 'skill_graph']);
  });
});

describe('P0 API/Worker Split-Brain Corruption Regression Proof', () => {
  it('merges full jobContext.rubricWeights so partial queue rubricWeights NEVER wipe knockoutSkills, minYearsExperience, or tierCutoffs', async () => {
    const merged = mergeJobAndPayloadRubric(
      {
        detWeight: 0.45,
        bm25Weight: 0.3,
        semanticWeight: 0.25,
        knockoutSkills: ['NSSF', 'Cambodia Labor Law'],
        preferredEducationTier: 'MASTER',
        recencyMultipliers: { current: 1.15, recent: 1.0, older: 0.75 },
        minYearsExperience: 3,
        tierCutoffs: { A: 88, B: 72, C: 52 },
      },
      // Legacy partial payload sent by RecruitmentService — ONLY weights, no knockouts!
      { detWeight: 0.5, bm25Weight: 0.25, semanticWeight: 0.25 },
    );

    expect(merged.detWeight).toBe(0.5);
    expect(merged.knockoutSkills).toEqual(['NSSF', 'Cambodia Labor Law']);
    expect(merged.preferredEducationTier).toBe('MASTER');
    expect(merged.recencyMultipliers).toEqual({
      current: 1.15,
      recent: 1.0,
      older: 0.75,
    });
    expect(merged.minYearsExperience).toBe(3);
    expect(merged.tierCutoffs).toEqual({ A: 88, B: 72, C: 52 });

    // End-to-end processor test: candidate missing knockout skill 'NSSF' MUST remain knockoutPassed=false & Tier D!
    const saveScore = vi.fn(async (_input: CvEvalSaveInput) => undefined);
    const res = await processCvEvalLocalJob(
      {
        id: 'p0-ko-preserve',
        data: {
          tenantId: TEST_TENANT_ID,
          applicationId: TEST_APP_ID,
          jobId: TEST_JOB_ID,
          mode: 'RESCORE_ONLY',
          requiredSkills: ['Cambodia Labor Law', 'NSSF', 'Payroll'],
          cvText: 'Senior Payroll specialist experienced in Cambodia Labor Law and Payroll.',
          rubricWeights: {
            detWeight: 0.45,
            bm25Weight: 0.3,
            semanticWeight: 0.25,
          },
        },
      },
      {
        loadJobContext: async () => ({
          jobTitle: 'HR & Payroll Officer',
          jobDescription: 'Manage Cambodia Labor Law, NSSF, and monthly Payroll.',
          requiredSkills: ['Cambodia Labor Law', 'NSSF', 'Payroll'],
          rubricWeights: {
            detWeight: 0.45,
            bm25Weight: 0.3,
            semanticWeight: 0.25,
            knockoutSkills: ['NSSF'],
            preferredEducationTier: 'BACHELOR',
          },
          snapshotOverrides: {
            tierCutoffs: { A: 85, B: 70, C: 50 },
          },
        }),
        saveScore,
      },
    );

    expect(res.knockoutPassed).toBe(false);
    expect(res.missingKnockoutSkills).toEqual(['nssf']);
    expect(res.rankTier).toBe('D');
    expect(res.mode).toBe('RESCORE_ONLY');
    expect(res.evalStatus).toBe('SCORED');

    const saved = saveScore.mock.calls[0]?.[0];
    expect(saved).toBeDefined();
    expect(saved?.knockoutPassed).toBe(false);
    expect(saved?.rankTier).toBe('D');
    expect(saved?.preserveExistingStage).toBe(true);
    expect(saved?.initializeStageIfApplied).toBe(false);
    expect(saved?.evalStatus).toBe('SCORED');
  });

  it('supports EVALUATE_NEW, RESCORE_ONLY, and BATCH_UPLOAD modes and rejects invalid mode with UnrecoverableError', async () => {
    const saveScore = vi.fn(async (_input: CvEvalSaveInput) => undefined);

    await processCvEvalLocalJob(
      {
        id: 'batch-1',
        data: {
          tenantId: TEST_TENANT_ID,
          applicationId: TEST_APP_ID,
          jobId: TEST_JOB_ID,
          mode: 'BATCH_UPLOAD',
          requiredSkills: ['TypeScript'],
          cvText: 'TypeScript engineer',
        },
      },
      { saveScore },
    );
    expect(saveScore.mock.calls[0]?.[0]?.mode).toBe('BATCH_UPLOAD');
    expect(saveScore.mock.calls[0]?.[0]?.initializeStageIfApplied).toBe(true);

    await expect(
      processCvEvalLocalJob(
        {
          id: 'bad-mode',
          data: {
            tenantId: TEST_TENANT_ID,
            applicationId: TEST_APP_ID,
            jobId: TEST_JOB_ID,
            mode: 'OVERWRITE_EVERYTHING' as never,
            requiredSkills: ['TypeScript'],
            cvText: 'TypeScript engineer',
          },
        },
        { saveScore },
      ),
    ).rejects.toThrow(UnrecoverableError);
  });

  it('worker.main.ts cv-eval-local handler executes atomic stage-preserving SQL and hydrates snapshot overrides without clobbering HR stages', async () => {
    // Simulate a candidate already promoted by HR to 'INTERVIEW'
    let persistedStage = 'INTERVIEW';
    let persistedEvalStatus = 'QUEUED';
    let persistedKnockoutPassed = true;
    let persistedTier = 'A';
    const executedQueries: string[] = [];

    const mockTx = {
      jobRequisition: {
        findFirst: vi.fn(async () => ({
          jobTitle: 'HR & Payroll Officer',
          requiredSkills: ['NSSF', 'Payroll'],
          rubricWeights: {
            detWeight: 0.45,
            bm25Weight: 0.3,
            semanticWeight: 0.25,
            knockoutSkills: ['NSSF'],
          },
          snapshotId: '33333333-3333-4333-8333-333333333333',
        })),
      },
      knowledgeRuleSnapshot: {
        findFirst: vi.fn(async () => ({
          rulePayload: {
            w_det: 0.45,
            w_bm25: 0.3,
            w_sem: 0.25,
            tier_cutoffs: { A: 85, B: 70, C: 50 },
          },
        })),
      },
      $queryRaw: vi.fn(async () => [
        { job_description: 'Handle monthly Payroll and NSSF filings.' },
      ]),
      $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const sql = strings.join('?');
        executedQueries.push(sql);
        // Simulate Postgres CASE WHEN shouldAdvanceApplied AND stage = 'APPLIED' THEN 'SCREENED' ELSE stage END
        const rankTier = String(values[4]);
        const knockoutPassed = Boolean(values[5]);
        const evalStatus = String(values[6]);
        const shouldAdvanceApplied = Boolean(values[7]);

        persistedTier = rankTier;
        persistedKnockoutPassed = knockoutPassed;
        persistedEvalStatus = evalStatus;
        if (shouldAdvanceApplied && persistedStage === 'APPLIED') {
          persistedStage = 'SCREENED';
        }
        return 1;
      }),
    };

    const mockApp = {
      get: vi.fn((token: unknown) => {
        if (
          typeof token === 'function' &&
          typeof (token as { prototype?: { runInTenantTransaction?: unknown } })
            .prototype?.runInTenantTransaction === 'function'
        ) {
          return {
            runInTenantTransaction: async <T>(
              fn: (tx: unknown) => Promise<T>,
            ) => fn(mockTx),
          };
        }
        throw new Error('Optional token not registered');
      }),
    } as unknown as INestApplicationContext;

    const registry = buildWorkerProcessorRegistry(mockApp);

    // 1. Candidate already in INTERVIEW + missing knockout skill NSSF -> stage MUST remain INTERVIEW, knockoutPassed MUST become false!
    await registry['cv-eval-local']({
      id: 'w-1',
      data: {
        tenantId: TEST_TENANT_ID,
        applicationId: TEST_APP_ID,
        jobId: TEST_JOB_ID,
        mode: 'EVALUATE_NEW',
        requiredSkills: ['NSSF', 'Payroll'],
        cvText: 'Experienced Payroll clerk (no social security filings).',
        rubricWeights: { detWeight: 0.45, bm25Weight: 0.3, semanticWeight: 0.25 },
      },
    });

    expect(persistedStage).toBe('INTERVIEW');
    expect(persistedEvalStatus).toBe('SCORED');
    expect(persistedKnockoutPassed).toBe(false);
    expect(persistedTier).toBe('D');
    expect(executedQueries[0]).toContain("WHEN ? AND stage = 'APPLIED' THEN 'SCREENED'");
    expect(executedQueries[0]).toContain('eval_status =');

    // 2. Candidate in APPLIED with mode='EVALUATE_NEW' -> advances APPLIED -> SCREENED
    persistedStage = 'APPLIED';
    await registry['cv-eval-local']({
      id: 'w-2',
      data: {
        tenantId: TEST_TENANT_ID,
        applicationId: TEST_APP_ID,
        jobId: TEST_JOB_ID,
        mode: 'EVALUATE_NEW',
        requiredSkills: ['NSSF', 'Payroll'],
        cvText: 'Experienced Payroll and NSSF specialist.',
      },
    });
    expect(persistedStage).toBe('SCREENED');
    expect(persistedKnockoutPassed).toBe(true);

    // 3. Candidate in APPLIED with mode='RESCORE_ONLY' -> stays APPLIED (never touches stage)
    persistedStage = 'APPLIED';
    await registry['cv-eval-local']({
      id: 'w-3',
      data: {
        tenantId: TEST_TENANT_ID,
        applicationId: TEST_APP_ID,
        jobId: TEST_JOB_ID,
        mode: 'RESCORE_ONLY',
        requiredSkills: ['NSSF', 'Payroll'],
        cvText: 'Experienced Payroll and NSSF specialist.',
      },
    });
    expect(persistedStage).toBe('APPLIED');
  });
});
