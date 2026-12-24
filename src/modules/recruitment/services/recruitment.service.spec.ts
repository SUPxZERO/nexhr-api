import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import type { R2StorageService } from '../../../core/storage/r2-storage.service';
import type {
  CandidateWithPiiRecord,
  IRecruitmentRepository,
  JobWithRubricRecord,
  SavedCandidateRecord,
  WormAuditInput,
} from '../data-access/interfaces/recruitment.repository.interface';
import { type CvEvalQueuePort, RecruitmentService } from './recruitment.service';
import {
  DETERMINISTIC_EMBEDDING_LABEL,
  HybridScoringTaxonomyService,
  normalizeRubricConfig,
} from './sub-modules/hybrid-scoring-taxonomy.service';
import { JobPipelineBlindScreeningService } from './sub-modules/job-pipeline-blind-screening.service';
import { ZeroCostParserOcrService } from './sub-modules/zero-cost-parser-ocr.service';

interface BenchmarkRequisition {
  job_id: string;
  title_en: string;
  title_km: string;
  must_have_skills: string[];
  preferred_skills: string[];
  rubric_weights: {
    w_det: number;
    w_bm25: number;
    w_sem: number;
  };
}

interface BenchmarkCandidate {
  candidate_id: string;
  job_id: string;
  anonymized_code: string;
  years_experience: number;
  education_level: string;
  expected_matched_skills: string[];
  sections: {
    summary: string;
    experience: string;
    education: string;
    skills: string;
  };
  knockout_checks: {
    passed: boolean;
    missing_must_haves: string[];
  };
  hr_ground_truth: {
    relevance_score: number;
    tier: 'A' | 'B' | 'C' | 'D';
  };
}

interface BenchmarkDataset {
  benchmark_id: string;
  requisitions: BenchmarkRequisition[];
  canonical_skill_taxonomy: Record<string, string[]>;
  candidates: BenchmarkCandidate[];
}

function loadBenchmarkDataset(): BenchmarkDataset {
  const datasetPath = resolve(
    process.cwd(),
    '..',
    'doc',
    'thesis',
    'datasets',
    'jl_seed_v1',
    'cv_benchmark_30_en_km.json',
  );
  return JSON.parse(readFileSync(datasetPath, 'utf8')) as BenchmarkDataset;
}

function createHarness() {
  const savedCandidates: CandidateWithPiiRecord[] = [];
  const auditLogs: WormAuditInput[] = [];
  const vectors = new Map<string, number[]>();
  const storedObjects = new Map<string, { buffer: Buffer; contentType: string }>();

  const defaultJob: JobWithRubricRecord = {
    jobId: '11111111-1111-1111-1111-111111111111',
    tenantId: 'tenant-jl-001',
    departmentId: 'dept-hr-001',
    snapshotId: 'snap-2026-01',
    jobTitle: 'HR & Payroll Officer',
    requiredSkills: ['Cambodia Labor Law', 'NSSF', 'GDT Tax on Salary', 'Payroll', 'HRIS'],
    rubricWeights: {
      detWeight: 0.45,
      bm25Weight: 0.3,
      semanticWeight: 0.25,
      knockoutSkills: ['Cambodia Labor Law', 'NSSF'],
      preferredEducationTier: 'BACHELOR',
    },
    headcount: 1,
    status: 'OPEN',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };

  const repo: IRecruitmentRepository = {
    listJobs: vi.fn(async () => [defaultJob]),
    createJob: vi.fn(async (input, tenantId) => ({
      ...defaultJob,
      ...input,
      tenantId,
      status: input.status ?? 'OPEN',
    })),
    updateJob: vi.fn(async (jobId, input) =>
      jobId === defaultJob.jobId ? { ...defaultJob, ...input, updatedAt: new Date() } : null,
    ),
    findJobWithRubric: vi.fn(async (jobId) => (jobId === defaultJob.jobId ? defaultJob : null)),
    listCandidatesByJob: vi.fn(async (jobId, tenantId) =>
      savedCandidates.filter((c) => c.jobId === jobId && c.tenantId === tenantId),
    ),
    findCandidateById: vi.fn(async (applicationId, tenantId) =>
      savedCandidates.find(
        (c) => c.applicationId === applicationId && c.tenantId === tenantId,
      ) ?? null,
    ),
    updateCandidateStage: vi.fn(async (applicationId, toStage, tenantId) => {
      const target = savedCandidates.find(
        (c) => c.applicationId === applicationId && c.tenantId === tenantId,
      );
      if (!target) return null;
      target.stage = toStage;
      target.updatedAt = new Date();
      return { ...target } as SavedCandidateRecord;
    }),
    saveCandidateAndParsedCv: vi.fn(async (input) => {
      const record: CandidateWithPiiRecord = {
        applicationId: `app-${savedCandidates.length + 1}`,
        tenantId: input.tenantId,
        jobId: input.jobId,
        candidatePiiEnc: input.candidatePiiEnc,
        sourceChannel: input.sourceChannel,
        cvObjectKey: input.cvObjectKey,
        detScore: input.detScore,
        bm25Score: input.bm25Score,
        semanticScore: input.semanticScore,
        compositeScore: input.compositeScore,
        rankTier: input.rankTier,
        stage: input.stage ?? 'APPLIED',
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      savedCandidates.push(record);
      return record;
    }),
    upsertCvVectorPgvector: vi.fn(async (applicationId, embedding) => {
      vectors.set(applicationId, embedding);
    }),
    querySemanticTopK: vi.fn(async () => []),
    saveEvaluationTrace: vi.fn(async (trace) => ({
      snapshotId: trace.snapshotId,
      traceSeq: 1,
      tenantId: trace.tenantId,
      targetRecordId: trace.targetRecordId,
      filterVerdict: trace.filterVerdict,
      rankPosition: null,
      executedAt: new Date(),
    })),
    appendWormAuditLog: vi.fn(async (entry) => {
      auditLogs.push(entry);
    }),
    listChannelEntries: vi.fn(async (tenantId) =>
      savedCandidates
        .filter((c) => c.tenantId === tenantId)
        .map((c) => ({ sourceChannel: c.sourceChannel, stage: c.stage })),
    ),
  };

  const r2Storage = {
    putObject: vi.fn(async (key: string, buffer: Buffer, contentType: string) => {
      storedObjects.set(key, { buffer, contentType });
      return { key, storage: 'local-fallback' as const, size: buffer.byteLength, contentType };
    }),
  } as unknown as R2StorageService;

  const fieldEncryption = {
    isEncrypted: vi.fn((v: string) => v.startsWith('v1:')),
    encrypt: vi.fn((plaintext: string) => `v1:mock-iv:mock-tag:${Buffer.from(plaintext).toString('base64')}`),
    decrypt: vi.fn((envelope: string) => {
      if (!envelope.startsWith('v1:')) return envelope;
      const b64 = envelope.split(':')[3] ?? '';
      return Buffer.from(b64, 'base64').toString('utf8');
    }),
  } as unknown as FieldEncryptionService;

  const pipelineService = new JobPipelineBlindScreeningService();
  const parserOcrService = new ZeroCostParserOcrService();
  const hybridScoringService = new HybridScoringTaxonomyService();
  const service = new RecruitmentService(
    repo,
    pipelineService,
    parserOcrService,
    hybridScoringService,
    r2Storage,
    fieldEncryption,
  );

  return {
    service,
    repo,
    r2Storage,
    fieldEncryption,
    parserOcrService,
    hybridScoringService,
    pipelineService,
    savedCandidates,
    auditLogs,
    vectors,
    storedObjects,
    defaultJob,
  };
}

describe('RecruitmentModule', () => {
  it('scores all 30 bilingual EN/KM benchmark CVs at $0.00 cost and <150ms/CV', () => {
    const dataset = loadBenchmarkDataset();
    expect(dataset.candidates).toHaveLength(30);

    const scoring = new HybridScoringTaxonomyService();
    const reqById = new Map(dataset.requisitions.map((r) => [r.job_id, r]));

    const start = performance.now();
    let totalKnockoutMatches = 0;

    for (const candidate of dataset.candidates) {
      const req = reqById.get(candidate.job_id);
      expect(req).toBeDefined();
      const allSkills = [...req!.must_have_skills, ...req!.preferred_skills];
      const cvText = [
        candidate.sections.summary,
        candidate.sections.experience,
        candidate.sections.education,
        candidate.sections.skills,
      ].join('\n');

      const result = scoring.evaluateCandidate({
        cvText,
        requiredSkills: allSkills,
        jobDescriptionText: `${req!.title_en} ${req!.title_km}`,
        rubric: {
          detWeight: req!.rubric_weights.w_det,
          bm25Weight: req!.rubric_weights.w_bm25,
          semanticWeight: req!.rubric_weights.w_sem,
          knockoutSkills: req!.must_have_skills,
        },
        skillAliases: dataset.canonical_skill_taxonomy,
      });

      expect(result.externalApiCalls).toBe(0);
      expect(result.marginalCostUsd).toBe(0);
      expect(result.cvEmbedding).toHaveLength(384);
      expect(result.processingMs).toBeLessThan(150);

      const skillKnockoutExpected = candidate.knockout_checks.missing_must_haves.length === 0;
      if (result.knockoutPassed === skillKnockoutExpected) {
        totalKnockoutMatches += 1;
      }
    }

    const totalMs = performance.now() - start;
    const avgMsPerCv = totalMs / dataset.candidates.length;
    expect(avgMsPerCv).toBeLessThan(150);
    // Skill knockout filter should accurately agree with benchmark missing_must_haves across all 30 CVs
    expect(totalKnockoutMatches).toBeGreaterThanOrEqual(27);
  });

  it('scrubs English and Khmer PII in blind screening (BR-22)', () => {
    const { service } = createHarness();
    const raw =
      'លោក សុខ វិបុល (Mr. Sok Vibol), Email: vibol.sok@example.kh, Tel: +855 12 345 678, NID: KH12345678, Age: 29. Skills: Cambodia Labor Law, NSSF.';
    const result = service.scrubCvForBlindReview(raw, 'សុខ វិបុល Sok Vibol');

    expect(result.policyTag).toBe('BR-22');
    expect(result.scrubbedText).not.toContain('vibol.sok@example.kh');
    expect(result.scrubbedText).not.toContain('+855 12 345 678');
    expect(result.scrubbedText).not.toContain('KH12345678');
    expect(result.scrubbedText).not.toContain('សុខ');
    expect(result.scrubbedText).not.toContain('Vibol');
    expect(result.redactedCounts.emails).toBe(1);
    expect(result.redactedCounts.phones).toBe(1);
    expect(result.redactedCounts.nationalIds).toBe(1);
    expect(result.redactedCounts.names).toBeGreaterThanOrEqual(2);
    expect(result.redactedCounts.honorifics).toBeGreaterThanOrEqual(2);
  });

  it('validates MIME allowlist, size cap, and handles corrupt PDF/DOCX gracefully', async () => {
    const { parserOcrService } = createHarness();

    // Valid UTF-8 TXT
    const txtDoc = await parserOcrService.extractTextFromBuffer(
      Buffer.from('Skills:\nCambodia Labor Law\nNSSF\nពន្ធលើប្រាក់បៀវត្ស', 'utf8'),
      'candidate.txt',
      'text/plain',
    );
    expect(txtDoc.mimeType).toBe('text/plain');
    expect(txtDoc.rawText).toContain('NSSF');
    expect(txtDoc.marginalCostUsd).toBe(0);

    // Unsupported MIME type
    await expect(
      parserOcrService.extractTextFromBuffer(
        Buffer.from('<html></html>'),
        'cv.html',
        'text/html',
      ),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);

    // Empty file
    await expect(
      parserOcrService.extractTextFromBuffer(Buffer.alloc(0), 'empty.txt', 'text/plain'),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Oversized file (> 10 MB)
    await expect(
      parserOcrService.extractTextFromBuffer(
        Buffer.alloc(10 * 1024 * 1024 + 1, 0x41),
        'huge.txt',
        'text/plain',
      ),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);

    // Corrupt PDF
    await expect(
      parserOcrService.extractTextFromBuffer(
        Buffer.from('%PDF-1.7\nnot-a-valid-pdf-stream', 'utf8'),
        'broken.pdf',
        'application/pdf',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Spoofed DOCX (missing ZIP magic bytes)
    await expect(
      parserOcrService.extractTextFromBuffer(
        Buffer.from('plain text masquerading as docx', 'utf8'),
        'spoofed.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('uploads CV to R2, encrypts PII, persists vector & trace, and scrubs PII in blindMode shortlist', async () => {
    const { service, storedObjects, vectors, auditLogs, defaultJob } = createHarness();

    const uploadOutcome = await service.uploadAndEvaluateCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      fileName: 'chan-dara-cv.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        'Summary\nHR Officer with Cambodia Labor Law, NSSF (ប.ស.ស), GDT Tax on Salary, Payroll, HRIS experience.\nEmail: chan.dara@example.kh',
        'utf8',
      ),
      candidateName: 'Chan Dara',
      candidateEmail: 'chan.dara@example.kh',
      candidatePhone: '+855 12 999 888',
      sourceChannel: 'TELEGRAM',
    });

    expect(uploadOutcome.evaluation.marginalCostUsd).toBe(0);
    expect(uploadOutcome.evaluation.externalApiCalls).toBe(0);
    expect(storedObjects.size).toBe(1);
    expect(vectors.get(uploadOutcome.candidate.applicationId)).toHaveLength(384);
    expect(auditLogs.some((a) => a.action === 'RECRUITMENT_CANDIDATE_UPLOADED')).toBe(true);

    // Blind mode (default) must NOT expose candidate PII
    const blindList = await service.listCandidatesForJob(defaultJob.jobId, defaultJob.tenantId, true);
    expect(blindList).toHaveLength(1);
    expect(blindList[0].blindMode).toBe(true);
    expect(blindList[0].candidate).toBeNull();
    expect(blindList[0].anonymizedCode).toMatch(/^ANON-/);
    expect(blindList[0].totalScore).toBe(blindList[0].compositeScore);

    // Non-blind mode decrypts PII
    const unblindList = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      false,
    );
    expect(unblindList[0].blindMode).toBe(false);
    expect(unblindList[0].candidate).toMatchObject({
      name: 'Chan Dara',
      email: 'chan.dara@example.kh',
    });
  });

  it('persists stage transitions in PostgreSQL and appends WORM audit log', async () => {
    const { service, savedCandidates, auditLogs, defaultJob } = createHarness();

    const evaluated = await service.evaluateAndSaveCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      candidateName: 'Sokha Meas',
      sourceChannel: 'DIRECT',
      cvObjectKey: 'tenants/jl/cvs/sokha.pdf',
      fileName: 'sokha.pdf',
      extractedText: 'Cambodia Labor Law, NSSF, GDT Tax on Salary, Payroll, HRIS',
    });

    const id = evaluated.candidate.applicationId;
    expect(savedCandidates[0].stage).toBe('SCREENING');

    // Valid transition: SCREENING -> INTERVIEW
    const transition = await service.transitionCandidateStage(
      id,
      defaultJob.tenantId,
      'user-hr-001',
      'INTERVIEW',
      'SCREENING',
      'Strong statutory payroll fit',
    );
    expect(transition.allowed).toBe(true);
    expect(transition.persisted).toBe(true);
    expect(transition.fromStage).toBe('SCREENING');
    expect(transition.toStage).toBe('INTERVIEW');
    expect(savedCandidates[0].stage).toBe('INTERVIEW');
    expect(
      auditLogs.some(
        (log) =>
          log.action === 'RECRUITMENT_STAGE_TRANSITIONED' &&
          log.entityId === id &&
          JSON.stringify(log.beforeAfterJson).includes('INTERVIEW'),
      ),
    ).toBe(true);

    // Invalid transition: INTERVIEW -> APPLIED
    await expect(
      service.transitionCandidateStage(id, defaultJob.tenantId, 'user-hr-001', 'APPLIED'),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Optimistic stage mismatch
    await expect(
      service.transitionCandidateStage(
        id,
        defaultJob.tenantId,
        'user-hr-001',
        'OFFER',
        'SCREENING',
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // Unknown application
    await expect(
      service.transitionCandidateStage(
        'missing-id',
        defaultJob.tenantId,
        'user-hr-001',
        'INTERVIEW',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('computes channel analytics from persisted tenant applications', async () => {
    const { service, savedCandidates, defaultJob } = createHarness();
    savedCandidates.push(
      {
        applicationId: 'c1',
        tenantId: defaultJob.tenantId,
        jobId: defaultJob.jobId,
        candidatePiiEnc: 'v1:a:b:c',
        sourceChannel: 'TELEGRAM',
        cvObjectKey: 'k1',
        detScore: 80,
        bm25Score: 70,
        semanticScore: 60,
        compositeScore: 72,
        rankTier: 'B',
        stage: 'HIRED',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        applicationId: 'c2',
        tenantId: defaultJob.tenantId,
        jobId: defaultJob.jobId,
        candidatePiiEnc: 'v1:a:b:c',
        sourceChannel: 'TELEGRAM',
        cvObjectKey: 'k2',
        detScore: 60,
        bm25Score: 55,
        semanticScore: 50,
        compositeScore: 56,
        rankTier: 'C',
        stage: 'REJECTED',
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );

    const analytics = await service.getChannelAnalytics(defaultJob.tenantId);
    expect(analytics).toHaveLength(1);
    expect(analytics[0]).toEqual({
      channel: 'TELEGRAM',
      totalApplications: 2,
      interviewedCount: 1,
      hiredCount: 1,
      rejectedCount: 1,
      conversionRatePct: 50,
    });
  });

  it('uses honest embedding explain label, supports unified rubricWeights, and fixes knockoutPassed (L2)', async () => {
    const { service, savedCandidates, defaultJob } = createHarness();

    // Nested weights.{det,bm25,sem}
    expect(normalizeRubricConfig({ weights: { det: 0.5, bm25: 0.2, sem: 0.3 } })).toMatchObject({
      detWeight: 0.5,
      bm25Weight: 0.2,
      semanticWeight: 0.3,
    });
    // Flat defaults to 0.45 / 0.30 / 0.25
    expect(normalizeRubricConfig({})).toMatchObject({
      detWeight: 0.45,
      bm25Weight: 0.3,
      semanticWeight: 0.25,
    });

    const outcome = await service.evaluateAndSaveCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      sourceChannel: 'DIRECT',
      cvObjectKey: 'tenants/jl/cvs/test.pdf',
      fileName: 'test.pdf',
      extractedText: 'Cambodia Labor Law, NSSF, Payroll, HRIS',
    });

    expect(outcome.evaluation.explainLines.some((l) => l.includes(DETERMINISTIC_EMBEDDING_LABEL))).toBe(true);
    expect(outcome.evaluation.explainLines.some((l) => l.includes('MiniLM-L12-v2'))).toBe(false);

    // Tier D with low score (<50) must NOT falsely report knockoutPassed=true
    savedCandidates.push({
      applicationId: 'app-tier-d-low',
      tenantId: defaultJob.tenantId,
      jobId: defaultJob.jobId,
      candidatePiiEnc: 'v1:a:b:c',
      sourceChannel: 'DIRECT',
      cvObjectKey: 'k-low',
      detScore: 20,
      bm25Score: 20,
      semanticScore: 20,
      compositeScore: 20,
      rankTier: 'D',
      stage: 'SCREENED',
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const list = await service.listCandidatesForJob(defaultJob.jobId, defaultJob.tenantId, true);
    const tierD = list.find((c) => c.applicationId === 'app-tier-d-low');
    expect(tierD?.knockoutPassed).toBe(false);

    // Preserves SCREENED / SHORTLISTED stage transitions
    const moved = await service.transitionCandidateStage(
      'app-tier-d-low',
      defaultJob.tenantId,
      'user-hr-001',
      'SHORTLISTED',
      'SCREENED',
    );
    expect(moved.fromStage).toBe('SCREENED');
    expect(moved.toStage).toBe('SHORTLISTED');
  });

  it('triggers mockable OCR fallback when unpdf returns < 50 chars and enqueues cv-eval-local job cleanly', async () => {
    const ocrRunner = vi.fn(async () => 'Scanned CV text: Cambodia Labor Law, NSSF, GDT Tax on Salary, Payroll');
    const parser = new ZeroCostParserOcrService(ocrRunner);
    // Mock loadUnpdf so test stays fast and deterministic
    (parser as unknown as { loadUnpdf: () => Promise<unknown> }).loadUnpdf = vi.fn(async () => ({
      extractText: async () => ({ totalPages: 1, text: '   ' }),
    }));

    const parsed = await parser.extractTextFromBuffer(
      Buffer.from('%PDF-1.7\nminimal-pdf-content', 'utf8'),
      'scanned.pdf',
      'application/pdf',
    );
    expect(ocrRunner).toHaveBeenCalledTimes(1);
    expect(parsed.usedOcr).toBe(true);
    expect(parsed.rawText).toContain('Cambodia Labor Law');

    // Error guard: OCR failure does not crash upload
    const failingParser = new ZeroCostParserOcrService(async () => {
      throw new Error('offline tessdata missing');
    });
    (failingParser as unknown as { loadUnpdf: () => Promise<unknown> }).loadUnpdf = vi.fn(async () => ({
      extractText: async () => ({ totalPages: 1, text: 'short text' }),
    }));
    const fallbackDoc = await failingParser.extractTextFromBuffer(
      Buffer.from('%PDF-1.7\nminimal-pdf-content', 'utf8'),
      'scanned.pdf',
      'application/pdf',
    );
    expect(fallbackDoc.rawText).toBe('short text');

    // Queue enqueueing via optional CV_EVAL_LOCAL_QUEUE token
    const h = createHarness();
    const queue: CvEvalQueuePort = { add: vi.fn(async () => ({ id: 'job-1' })) };
    const queuedService = new RecruitmentService(
      h.repo,
      h.pipelineService,
      h.parserOcrService,
      h.hybridScoringService,
      h.r2Storage,
      h.fieldEncryption,
      new RulePipelineRunner(),
      queue,
    );
    await queuedService.evaluateAndSaveCandidate({
      tenantId: h.defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: h.defaultJob.jobId,
      sourceChannel: 'DIRECT',
      cvObjectKey: 'tenants/jl/cvs/q.pdf',
      fileName: 'q.pdf',
      extractedText: 'Cambodia Labor Law, NSSF, Payroll',
    });
    expect(queue.add).toHaveBeenCalledWith(
      'cv-eval-local',
      expect.objectContaining({
        tenantId: h.defaultJob.tenantId,
        jobId: h.defaultJob.jobId,
      }),
    );
  });
});
