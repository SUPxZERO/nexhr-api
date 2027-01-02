import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  CriteriaInterviewIntelService,
  type InterviewScorecardInput,
} from './criteria-interview-intel.service';

const KHMER_SCRIPT_RE = /[\u1780-\u17ff]/;

describe('CriteriaInterviewIntelService', () => {
  const service = new CriteriaInterviewIntelService();

  describe('1. Per-Criterion Evaluation Matrix & Overrides', () => {
    it('evaluates knockout, must-have, should-have, education, experience, and bilingual language criteria with evidence grounding', () => {
      const cvText = [
        'EXPERIENCE',
        'HR & Payroll Officer at JL Enterprise (2020 - Present)',
        'Managed monthly payroll processing, ប.ស.ស (NSSF) declarations, and GDT tax on salary.',
        'Applied Cambodia Labor Law and supported recruitment interviews.',
        'EDUCATION',
        'Bachelor of Business Administration, Norton University',
        'LANGUAGES: Khmer (Native), English (Fluent) — ភាសាខ្មែរ និង ភាសាអង់គ្លេស',
      ].join('\n');

      const result = service.evaluateCriteriaMatrix({
        cvText,
        jobTitle: 'Senior HR & Payroll Specialist',
        jobDescriptionText:
          'Requires 3+ years experience in Cambodia Labor Law, NSSF, payroll, and bilingual Khmer/English communication.',
        knockoutSkills: ['NSSF', 'Prakas 443'],
        requiredSkills: ['Cambodia Labor Law', 'Payroll', 'HRIS'],
        shouldHaveSkills: ['Excel'],
        preferredEducationTier: 'BACHELOR',
        minYearsExperience: 3,
        requiredLanguages: ['KM', 'EN'],
        adjacentInferences: [
          {
            requiredSkill: 'HRIS',
            matchedEvidenceSkill: 'Payroll',
            relationType: 'ADJACENT_TO',
            creditWeight: 0.55,
            section: 'EXPERIENCE',
          },
        ],
        evidenceSpans: [
          {
            id: 'span-nssf-1',
            criterionKey: 'knockout:nssf',
            label: 'NSSF',
            snippet: 'Managed monthly payroll processing, ប.ស.ស (NSSF) declarations',
            page: 1,
          },
        ],
      });

      expect(result.externalApiCalls).toBe(0);
      expect(result.marginalCostUsd).toBe(0);

      const byKey = new Map(result.verdicts.map((v) => [v.criterionKey, v]));

      // Direct knockout pass with linked evidenceSpanId
      const nssf = byKey.get('knockout:nssf');
      expect(nssf).toBeDefined();
      expect(nssf?.importance).toBe('KNOCKOUT');
      expect(nssf?.verdict).toBe('MEETS');
      expect(nssf?.matchSource).toBe('DIRECT');
      expect(nssf?.confidence).toBe('HIGH');
      expect(nssf?.evidenceSpanId).toBe('span-nssf-1');
      expect(nssf?.evidenceSnippet).toContain('ប.ស.ស');
      expect(nssf?.labelKm).toMatch(KHMER_SCRIPT_RE);

      // Missing knockout fails cleanly
      const prakas = byKey.get('knockout:prakas-443');
      expect(prakas?.importance).toBe('KNOCKOUT');
      expect(prakas?.verdict).toBe('DOES_NOT_MEET');
      expect(prakas?.matchSource).toBe('NONE');
      expect(prakas?.evidenceSnippet).toBeNull();

      // Adjacent match (creditWeight 0.55 < 0.70) surfaces as UNDECIDED for human probe
      const hris = byKey.get('skill:hris');
      expect(hris?.verdict).toBe('UNDECIDED');
      expect(hris?.matchSource).toBe('ADJACENT');
      expect(hris?.evidenceSnippet).toContain('Payroll');

      // Should-have missing skill
      const excel = byKey.get('skill:excel');
      expect(excel?.importance).toBe('SHOULD_HAVE');
      expect(excel?.verdict).toBe('DOES_NOT_MEET');

      // Education, Experience, and Bilingual Language criteria
      expect(byKey.get('education:bachelor')?.verdict).toBe('MEETS');
      expect(byKey.get('experience:min-3-years')?.verdict).toBe('MEETS');
      expect(byKey.get('language:bilingual-km-en')?.verdict).toBe('MEETS');

      expect(result.summary.knockoutTotal).toBe(2);
      expect(result.summary.knockoutPassedCount).toBe(1);
      expect(result.summary.knockoutFailedCount).toBe(1);
      expect(result.criteriaMetRatio).toBe(result.summary.criteriaMetRatio);
      expect(result.summary.criteriaMetRatio).toBeGreaterThan(0.5);
    });

    it('matches Khmer Unicode aliases and refuses to auto-pass knockout criteria via weak adjacency or fake education defaults', () => {
      const khmerCv = [
        'បទពិសោធន៍ការងារ',
        'ប្រធានរោងជាង នៅសិប្បកម្ម ជេអិល (២០២១ - បច្ចុប្បន្ន)',
        'ទទួលខុសត្រូវលើការគ្រប់គ្រងរោងជាង ត្រួតពិនិត្យគុណភាព និងសុវត្ថិភាពការងារ។',
      ].join('\n');

      const result = service.evaluateCriteriaMatrix({
        cvText: khmerCv,
        knockoutSkills: ['Preventive Maintenance'],
        requiredSkills: ['Workshop Supervision', 'Quality Control'],
        preferredEducationTier: 'BACHELOR',
        adjacentInferences: [
          {
            requiredSkill: 'Preventive Maintenance',
            matchedEvidenceSkill: 'Workshop Supervision',
            relationType: 'IMPLIES',
            creditWeight: 0.78, // High weight, but KNOCKOUT must still be UNDECIDED for human confirmation
          },
        ],
      });

      const byKey = new Map(result.verdicts.map((v) => [v.criterionKey, v]));

      expect(byKey.get('skill:workshop-supervision')?.verdict).toBe('MEETS');
      expect(byKey.get('skill:workshop-supervision')?.matchSource).toBe('ALIAS');
      expect(byKey.get('skill:quality-control')?.verdict).toBe('MEETS');
      expect(byKey.get('skill:quality-control')?.matchSource).toBe('ALIAS');

      // Knockout skill with adjacent inference MUST remain UNDECIDED (never auto-passed)
      expect(byKey.get('knockout:preventive-maintenance')?.verdict).toBe(
        'UNDECIDED',
      );
      expect(byKey.get('knockout:preventive-maintenance')?.matchSource).toBe(
        'ADJACENT',
      );

      // Undetected education MUST be UNDECIDED (no fake BACHELOR default)
      expect(byKey.get('education:bachelor')?.verdict).toBe('UNDECIDED');
      expect(byKey.get('education:bachelor')?.confidence).toBe('LOW');
    });

    it('immutably applies recruiter criterion override and recalculates criteriaMetRatio and summary', () => {
      const initial = service.evaluateCriteriaMatrix({
        cvText:
          'Experienced Workshop Supervisor with Safety Compliance and Shift Scheduling experience across 4 years in Phnom Penh.',
        knockoutSkills: ['CNC'],
        requiredSkills: ['Workshop Supervision', 'Safety Compliance'],
      });

      expect(initial.summary.knockoutFailedCount).toBe(1);
      const beforeRatio = initial.criteriaMetRatio;

      const updated = service.applyCriterionOverride(
        initial.verdicts,
        'knockout:cnc',
        {
          verdict: 'MEETS',
          reason: 'Verified hands-on CNC operation certificate during phone screen.',
          actorUserId: 'user-hr-001',
          overriddenAt: '2026-12-30T08:00:00.000Z',
        },
      );

      // Original verdicts array must not be mutated
      expect(
        initial.verdicts.find((v) => v.criterionKey === 'knockout:cnc')?.verdict,
      ).toBe('DOES_NOT_MEET');

      const overridden = updated.verdicts.find(
        (v) => v.criterionKey === 'knockout:cnc',
      );
      expect(overridden?.verdict).toBe('MEETS');
      expect(overridden?.engineVerdict).toBe('DOES_NOT_MEET');
      expect(overridden?.override).toEqual({
        verdict: 'MEETS',
        reason: 'Verified hands-on CNC operation certificate during phone screen.',
        actorUserId: 'user-hr-001',
        overriddenAt: '2026-12-30T08:00:00.000Z',
      });
      expect(updated.summary.overriddenCount).toBe(1);
      expect(updated.summary.knockoutPassedCount).toBe(1);
      expect(updated.summary.knockoutFailedCount).toBe(0);
      expect(updated.criteriaMetRatio).toBeGreaterThan(beforeRatio);
      expect(updated.criteriaMetRatio).toBe(1);

      // Rejects invalid keys or empty reason
      expect(() =>
        service.applyCriterionOverride(initial.verdicts, 'missing:key', {
          verdict: 'MEETS',
          reason: 'Valid reason',
          actorUserId: 'user-1',
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        service.applyCriterionOverride(initial.verdicts, 'knockout:cnc', {
          verdict: 'MEETS',
          reason: '  ',
          actorUserId: 'user-1',
        }),
      ).toThrow(BadRequestException);
    });
  });

  describe('2. Gap-Driven Bilingual (EN + KM) Interview Guide Generator', () => {
    it('generates 6-10 prioritized bilingual cards combining authenticity probes, gap probes, adjacency transfer, domain scenarios, and behavioral cards', () => {
      const matrix = service.evaluateCriteriaMatrix({
        cvText:
          'Workshop Supervisor with 4 years leading shift scheduling and safety compliance (PPE) at JL Enterprise workshop.',
        knockoutSkills: ['Preventive Maintenance'],
        requiredSkills: ['Workshop Supervision', 'Safety Compliance', 'CNC'],
        adjacentInferences: [
          {
            requiredSkill: 'CNC',
            matchedEvidenceSkill: 'Workshop Supervision',
            relationType: 'ADJACENT_TO',
            creditWeight: 0.55,
          },
        ],
      });

      const guide = service.generateTailoredInterviewGuide({
        jobTitle: 'Workshop Operations Supervisor (ប្រធានរោងជាង)',
        jobDescriptionText:
          'Supervise factory workshop safety PPE, CNC machining, preventive maintenance, and shift quality control.',
        requiredSkills: ['Workshop Supervision', 'Safety Compliance', 'CNC'],
        verdicts: matrix.verdicts,
        adjacentInferences: [
          {
            requiredSkill: 'CNC',
            matchedEvidenceSkill: 'Workshop Supervision',
            relationType: 'ADJACENT_TO',
            creditWeight: 0.55,
          },
        ],
        authenticityFlags: [
          {
            code: 'TIMELINE_OVERLAP',
            severity: 'MEDIUM',
            message: 'Concurrent full-time roles overlap by 6 months.',
          },
          {
            code: 'UNCONTEXTUALIZED_SKILL_CLAIM',
            severity: 'LOW',
            skill: 'Safety Compliance',
            message: 'Listed in skills header but absent from work bullets.',
          },
        ],
        maxQuestions: 9,
      });

      expect(guide.detectedDomain).toBe('WORKSHOP_MANUFACTURING');
      expect(guide.externalApiCalls).toBe(0);
      expect(guide.marginalCostUsd).toBe(0);
      expect(guide.questions.length).toBeGreaterThanOrEqual(6);
      expect(guide.questions.length).toBeLessThanOrEqual(10);
      expect(guide.totalEstimatedMinutes).toBeGreaterThan(25);

      const categories = new Set(guide.questions.map((q) => q.category));
      expect(categories.has('AUTHENTICITY_CHECK')).toBe(true);
      expect(categories.has('GAP_PROBE')).toBe(true);
      expect(categories.has('ADJACENCY_TRANSFER')).toBe(true);
      expect(categories.has('ROLE_SCENARIO')).toBe(true);

      // Every single card must carry natural Khmer Unicode across all Km fields
      for (const card of guide.questions) {
        expect(card.id.length).toBeGreaterThan(0);
        expect(card.questionEn.length).toBeGreaterThan(20);
        expect(card.questionKm).toMatch(KHMER_SCRIPT_RE);
        expect(card.rationaleKm).toMatch(KHMER_SCRIPT_RE);
        expect(card.strongSignalKm).toMatch(KHMER_SCRIPT_RE);
        expect(card.redFlagKm).toMatch(KHMER_SCRIPT_RE);
        expect(card.estimatedMinutes).toBeGreaterThanOrEqual(4);
      }
    });

    it('detects HR/Payroll, Software Engineering, and Finance domains accurately and still returns >= 6 cards even with zero gaps', () => {
      const hrGuide = service.generateTailoredInterviewGuide({
        jobTitle: 'Payroll & NSSF Compliance Specialist',
        requiredSkills: ['Cambodia Labor Law', 'NSSF', 'Prakas 443'],
        verdicts: [],
      });
      expect(hrGuide.detectedDomain).toBe('HR_PAYROLL_COMPLIANCE');
      expect(hrGuide.questions.length).toBeGreaterThanOrEqual(6);
      expect(hrGuide.questions.some((q) => q.id.includes('hr-cambodia'))).toBe(
        true,
      );

      const engGuide = service.generateTailoredInterviewGuide({
        jobTitle: 'Senior Full-Stack TypeScript / NestJS Engineer',
        requiredSkills: ['TypeScript', 'NestJS', 'PostgreSQL', 'Row-Level Security'],
        verdicts: [],
      });
      expect(engGuide.detectedDomain).toBe('SOFTWARE_ENGINEERING');
      expect(engGuide.questions.length).toBeGreaterThanOrEqual(6);

      const finGuide = service.generateTailoredInterviewGuide({
        jobTitle: 'Senior Accountant & GDT Tax Reconciliation Officer',
        requiredSkills: ['Accounting', 'QuickBooks', 'Audit'],
        verdicts: [],
      });
      expect(finGuide.detectedDomain).toBe('FINANCE_ACCOUNTING');
      expect(finGuide.questions.length).toBeGreaterThanOrEqual(6);
    });
  });

  describe('3. Deterministic Executive Candidate Digest', () => {
    it('grounds headline, strengths, risks, and action strictly in actual metrics for an EXCEPTIONAL candidate', () => {
      const digest = service.buildExecutiveDigest({
        jobTitle: 'HR & Payroll Lead',
        compositeScore: 91.4,
        detScore: 95,
        bm25Score: 86,
        semanticScore: 89.2,
        knockoutPassed: true,
        matchedSkills: ['Cambodia Labor Law', 'NSSF', 'Prakas 443', 'Payroll'],
        adjacentSkills: [
          { requiredSkill: 'HRIS', matchedEvidenceSkill: 'Payroll' },
        ],
        missingSkills: [],
        inferredYearsExperience: 6,
        inferredEducationTier: 'BACHELOR',
        inferredLanguages: ['KM', 'EN'],
        authenticityTrustScore: 96,
        authenticityRiskLevel: 'CLEAN',
      });

      expect(digest.fitBand).toBe('EXCEPTIONAL');
      expect(digest.externalApiCalls).toBe(0);
      expect(digest.marginalCostUsd).toBe(0);
      expect(digest.headlineEn).toContain('91.4/100');
      expect(digest.headlineKm).toMatch(KHMER_SCRIPT_RE);
      expect(digest.topStrengthsEn.length).toBeGreaterThanOrEqual(2);
      expect(digest.topStrengthsEn.length).toBeLessThanOrEqual(3);
      expect(digest.topStrengthsKm.length).toBe(digest.topStrengthsEn.length);
      expect(digest.keyGapsOrRisksEn.length).toBe(1);
      expect(digest.recommendedActionEn.toLowerCase()).toContain('interview');
      expect(digest.recommendedActionKm).toMatch(KHMER_SCRIPT_RE);
      expect(digest.groundedMetrics.matchedSkillCount).toBe(4);
    });

    it('assigns KNOCKED_OUT when knockout fails and cites missing knockout + authenticity flags without auto-rejecting', () => {
      const digest = service.buildExecutiveDigest({
        jobTitle: 'Workshop Supervisor',
        compositeScore: 78.5,
        detScore: 72,
        bm25Score: 80,
        semanticScore: 82,
        knockoutPassed: false,
        missingKnockoutSkills: ['Safety Compliance'],
        matchedSkills: ['Workshop Supervision'],
        missingSkills: ['Safety Compliance', 'CNC'],
        authenticityTrustScore: 42,
        authenticityRiskLevel: 'FLAGGED',
        authenticityFlags: [
          { code: 'HIDDEN_WHITE_TEXT', severity: 'CRITICAL' },
          { code: 'PROMPT_INJECTION_PATTERN', severity: 'CRITICAL' },
        ],
      });

      expect(digest.fitBand).toBe('KNOCKED_OUT');
      expect(digest.keyGapsOrRisksEn.some((r) => r.includes('Safety Compliance'))).toBe(
        true,
      );
      expect(digest.keyGapsOrRisksEn.some((r) => r.includes('HIDDEN_WHITE_TEXT'))).toBe(
        true,
      );
      expect(digest.keyGapsOrRisksKm.every((r) => KHMER_SCRIPT_RE.test(r))).toBe(
        true,
      );
      // Human-in-the-loop language: holds for recruiter confirmation
      expect(digest.recommendedActionEn.toLowerCase()).toContain('recruiter');
    });
  });

  describe('4. Natural-Language Bilingual Search Query Parser (EN & KM)', () => {
    it('parses English multi-constraint recruiter query into structured filter pills and residual query', () => {
      const parsed = service.parseNaturalLanguageQuery(
        'Workshop supervisor 3+ years bachelor Khmer English tier A shortlisted',
      );

      expect(parsed.minYears).toBe(3);
      expect(parsed.educationTier).toBe('BACHELOR');
      expect(parsed.languages).toEqual(['KM', 'EN']);
      expect(parsed.rankTier).toBe('A');
      expect(parsed.stage).toBe('SHORTLISTED');
      expect(parsed.extractedSkillHints).toContain('workshop supervision');
      expect(parsed.residualSemanticQuery.toLowerCase()).toBe(
        'workshop supervisor',
      );

      const pillKeys = parsed.parsedPills.map((p) => p.key);
      expect(pillKeys).toContain('minYears');
      expect(pillKeys).toContain('educationTier');
      expect(pillKeys).toContain('language');
      expect(pillKeys).toContain('rankTier');
      expect(pillKeys).toContain('stage');
      expect(pillKeys).toContain('skill');
    });

    it('parses Khmer Unicode queries including Khmer digits (០-៩) and avoids Khmer education substring collisions', () => {
      const khmerWorkshop = service.parseNaturalLanguageQuery(
        'ប្រធានរោងជាង ៣ឆ្នាំ បរិញ្ញាបត្រ ភាសាខ្មែរ',
      );
      expect(khmerWorkshop.minYears).toBe(3);
      expect(khmerWorkshop.educationTier).toBe('BACHELOR');
      expect(khmerWorkshop.languages).toEqual(['KM']);
      expect(khmerWorkshop.extractedSkillHints).toContain(
        'workshop supervision',
      );
      expect(khmerWorkshop.residualSemanticQuery).toBe('ប្រធានរោងជាង');

      // Collision check: អនុបណ្ឌិត MUST be MASTER (not PHD) & បរិញ្ញាបត្ររង MUST be ASSOCIATE (not BACHELOR)
      const masterQuery = service.parseNaturalLanguageQuery(
        'គណនេយ្យករ ២+ ឆ្នាំ អនុបណ្ឌិត ភាសាអង់គ្លេស ថ្នាក់ B',
      );
      expect(masterQuery.minYears).toBe(2);
      expect(masterQuery.educationTier).toBe('MASTER');
      expect(masterQuery.languages).toEqual(['EN']);
      expect(masterQuery.rankTier).toBe('B');
      expect(masterQuery.extractedSkillHints).toContain('accounting');

      const associateQuery = service.parseNaturalLanguageQuery(
        'បរិញ្ញាបត្ររង ប.ស.ស ពីរភាសា',
      );
      expect(associateQuery.educationTier).toBe('ASSOCIATE');
      expect(associateQuery.languages).toEqual(['KM', 'EN']);
      expect(associateQuery.extractedSkillHints).toContain('nssf');
    });

    it('does not misclassify "Khmer Unicode" or "Cambodian Labor Law" as language-only tokens', () => {
      const parsed = service.parseNaturalLanguageQuery(
        'Cambodian Labor Law Khmer Unicode 5 years',
      );
      expect(parsed.minYears).toBe(5);
      expect(parsed.languages).toEqual([]);
      expect(parsed.extractedSkillHints).toContain('cambodia labor law');
      expect(parsed.extractedSkillHints).toContain('khmer unicode');
    });
  });

  describe('5. Blind-Calibrated Scorecard Aggregator', () => {
    const sampleScorecards: InterviewScorecardInput[] = [
      {
        scorecardId: 'sc-1',
        applicationId: 'app-1',
        interviewerUserId: 'interviewer-alice',
        interviewerName: 'Alice',
        criteriaRatingsJson: { technical: 4.5, safety: 5.0 },
        overallRating: { toNumber: () => 4.75 }, // Decimal-like object
        recommendation: 'STRONG_HIRE',
        strengthsNote: 'Deep factory safety mastery.',
        concernsNote: 'None major.',
        blindModeUsed: true,
        submittedAt: '2026-12-30T06:00:00.000Z',
      },
      {
        scorecardId: 'sc-2',
        applicationId: 'app-1',
        interviewerUserId: 'interviewer-bob',
        interviewerName: 'Bob',
        criteriaRatingsJson: [
          { criterionKey: 'technical', rating: 2.0 },
          { criterionKey: 'safety', rating: 3.0 },
        ],
        overallRating: '2.25',
        recommendation: 'NO_HIRE',
        strengthsNote: 'Polite communication.',
        concernsNote: 'Weak preventive maintenance planning.',
        blindModeUsed: true,
        submittedAt: '2026-12-30T06:30:00.000Z',
      },
      {
        scorecardId: 'sc-3',
        applicationId: 'app-1',
        interviewerUserId: 'interviewer-carol',
        interviewerName: 'Carol',
        criteriaRatingsJson: { technical: 4.0 },
        overallRating: 4.0,
        recommendation: 'HIRE',
        strengthsNote: 'Draft in progress.',
        concernsNote: null,
        blindModeUsed: true,
        submittedAt: null, // Unsubmitted draft
      },
    ];

    it('masks all peer ratings, notes, and aggregate consensus until viewer submits their own scorecard', () => {
      const beforeSubmit = service.aggregateInterviewScorecards(
        sampleScorecards,
        'interviewer-carol',
        false,
      );

      expect(beforeSubmit.viewerHasSubmitted).toBe(false);
      expect(beforeSubmit.peerFeedbackMasked).toBe(true);
      expect(beforeSubmit.overrideUsed).toBe(false);
      expect(beforeSubmit.totalScorecards).toBe(3);
      expect(beforeSubmit.submittedCount).toBe(2);
      expect(beforeSubmit.pendingCount).toBe(1);

      // Zero anchoring leak before submission
      expect(beforeSubmit.avgOverallRating).toBeNull();
      expect(beforeSubmit.ratingSpread).toBeNull();
      expect(beforeSubmit.recommendationBreakdown).toBeNull();
      expect(beforeSubmit.perCriterionAverages).toBeNull();
      expect(beforeSubmit.calibrationAlert).toBe(false);

      // Peers masked; Carol's own draft remains visible to Carol
      const aliceView = beforeSubmit.scorecards.find(
        (s) => s.interviewerUserId === 'interviewer-alice',
      );
      expect(aliceView?.masked).toBe(true);
      expect(aliceView?.overallRating).toBeNull();
      expect(aliceView?.recommendation).toBeNull();
      expect(aliceView?.strengthsNote).toBeNull();
      expect(aliceView?.isSubmitted).toBe(true);

      const carolView = beforeSubmit.scorecards.find(
        (s) => s.interviewerUserId === 'interviewer-carol',
      );
      expect(carolView?.masked).toBe(false);
      expect(carolView?.isViewerOwn).toBe(true);
      expect(carolView?.overallRating).toBe(4);
      expect(carolView?.strengthsNote).toBe('Draft in progress.');
    });

    it('reveals peer scorecards, consensus metrics, and triggers calibrationAlert when spread >= 2.0 after viewer submits', () => {
      const afterSubmit = service.aggregateInterviewScorecards(
        sampleScorecards,
        'interviewer-alice',
        false,
      );

      expect(afterSubmit.viewerHasSubmitted).toBe(true);
      expect(afterSubmit.peerFeedbackMasked).toBe(false);
      expect(afterSubmit.overrideUsed).toBe(false);
      expect(afterSubmit.scorecards.every((s) => !s.masked)).toBe(true);

      // Computed strictly across the 2 SUBMITTED rows (4.75 and 2.25; ignores Carol's draft 4.0)
      expect(afterSubmit.avgOverallRating).toBe(3.5);
      expect(afterSubmit.minOverallRating).toBe(2.25);
      expect(afterSubmit.maxOverallRating).toBe(4.75);
      expect(afterSubmit.ratingSpread).toBe(2.5);
      expect(afterSubmit.calibrationAlert).toBe(true);
      expect(afterSubmit.calibrationAlertReasonEn).toContain('2.5');
      expect(afterSubmit.calibrationAlertReasonKm).toMatch(KHMER_SCRIPT_RE);

      expect(afterSubmit.recommendationBreakdown).toEqual({
        STRONG_HIRE: 1,
        HIRE: 0,
        NEUTRAL: 0,
        NO_HIRE: 1,
        STRONG_NO_HIRE: 0,
      });

      expect(afterSubmit.perCriterionAverages?.technical).toEqual({
        avgRating: 3.25,
        minRating: 2,
        maxRating: 4.5,
        spread: 2.5,
        count: 2,
      });
    });

    it('allows authorized blind-calibration override for HR admins who have not submitted a scorecard', () => {
      const adminView = service.aggregateInterviewScorecards(
        sampleScorecards,
        'hr-admin-99',
        true,
      );

      expect(adminView.viewerHasSubmitted).toBe(false);
      expect(adminView.peerFeedbackMasked).toBe(false);
      expect(adminView.overrideUsed).toBe(true);
      expect(adminView.avgOverallRating).toBe(3.5);
      expect(adminView.calibrationAlert).toBe(true);
      expect(adminView.scorecards.every((s) => !s.masked)).toBe(true);
    });

    it('does not raise calibrationAlert when interviewer spread is below 2.0', () => {
      const alignedScorecards: InterviewScorecardInput[] = [
        {
          scorecardId: 'sc-a',
          applicationId: 'app-2',
          interviewerUserId: 'u1',
          overallRating: 4.5,
          recommendation: 'STRONG_HIRE',
          submittedAt: '2026-12-30T07:00:00Z',
        },
        {
          scorecardId: 'sc-b',
          applicationId: 'app-2',
          interviewerUserId: 'u2',
          overallRating: 3.75,
          recommendation: 'HIRE',
          submittedAt: '2026-12-30T07:10:00Z',
        },
      ];

      const result = service.aggregateInterviewScorecards(
        alignedScorecards,
        'u1',
        false,
      );
      expect(result.avgOverallRating).toBe(4.13);
      expect(result.ratingSpread).toBe(0.75);
      expect(result.calibrationAlert).toBe(false);
      expect(result.calibrationAlertReasonEn).toBeNull();
      expect(result.calibrationAlertReasonKm).toBeNull();
    });
  });

  describe('6. Edge-Case & Adversarial Input Hardening', () => {
    it('handles sparse CVs, borderline experience, empty queries, and prototype keys safely without throwing', () => {
      const sparse = service.evaluateCriteriaMatrix({
        cvText: 'Short CV',
        requiredSkills: ['NSSF', '__proto__', 'constructor'],
        minYearsExperience: 4,
        inferredYearsExperience: 3, // 75% of 4 -> UNDECIDED borderline
        skillAliases: {
          __proto__: ['bad'],
          constructor: ['bad'],
        },
      });

      const byKey = new Map(sparse.verdicts.map((v) => [v.criterionKey, v]));
      expect(byKey.get('skill:nssf')?.verdict).toBe('UNDECIDED');
      expect(byKey.get('skill:nssf')?.confidence).toBe('LOW');
      expect(byKey.get('experience:min-4-years')?.verdict).toBe('UNDECIDED');
      expect(byKey.get('experience:min-4-years')?.confidence).toBe('MEDIUM');

      const emptyQuery = service.parseNaturalLanguageQuery('   ');
      expect(emptyQuery.parsedPills).toEqual([]);
      expect(emptyQuery.languages).toEqual([]);
      expect(emptyQuery.residualSemanticQuery).toBe('');

      const safeAgg = service.aggregateInterviewScorecards(
        [
          {
            scorecardId: 'sc-proto',
            applicationId: 'app-x',
            interviewerUserId: 'u-proto',
            criteriaRatingsJson: { __proto__: 5, safety: 4.5 },
            overallRating: Number.NaN,
            recommendation: 'INVALID_REC',
            submittedAt: '2026-12-30T08:00:00Z',
          },
        ],
        'u-proto',
        false,
      );
      expect(safeAgg.avgOverallRating).toBeNull();
      expect(safeAgg.scorecards[0].criteriaRatings).toEqual({ safety: 4.5 });
      expect(safeAgg.scorecards[0].recommendation).toBeNull();
    });
  });
});
