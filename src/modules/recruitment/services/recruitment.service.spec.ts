import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { CV_EVAL_QUEUE } from '../../../core/queues/queues.tokens';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import type { R2StorageService } from '../../../core/storage/r2-storage.service';
import type {
  CandidateWithPiiRecord,
  ConvertCandidateToEmployeeRepoInput,
  IRecruitmentRepository,
  JobWithRubricRecord,
  SavedCandidateRecord,
  WormAuditInput,
} from '../data-access/interfaces/recruitment.repository.interface';
import {
  CV_EVAL_LOCAL_QUEUE,
  type CvEvalQueuePort,
  RecruitmentService,
} from './recruitment.service';
import {
  DETERMINISTIC_EMBEDDING_LABEL,
  HybridScoringTaxonomyService,
  normalizeRubricConfig,
  resolveBm25PlusParams,
} from './sub-modules/hybrid-scoring-taxonomy.service';
import { JobPipelineBlindScreeningService } from './sub-modules/job-pipeline-blind-screening.service';
import {
  type TesseractModuleLike,
  type TesseractWorkerLike,
  ZeroCostParserOcrService,
} from './sub-modules/zero-cost-parser-ocr.service';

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

/** Exact replica of `buildDeterministicEmbedding384` in `prisma/seed-jl-v1.ts` to verify 1:1 parity */
function seedBuildDeterministicEmbedding384(text: string): number[] {
  const dim = 384;
  const vec = new Float64Array(dim);
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9\u1780-\u17ff]+/)
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) {
    vec[0] = 1;
    return Array.from(vec);
  }
  for (const tok of tokens) {
    const h = createHash('sha256').update(tok).digest();
    for (let k = 0; k < 4; k += 1) {
      const idx = ((h[k * 2] << 8) | h[k * 2 + 1]) % dim;
      const sign = (h[8 + k] & 1) === 0 ? 1 : -1;
      vec[idx] += sign;
    }
  }
  let normSq = 0;
  for (let i = 0; i < dim; i += 1) normSq += vec[i] * vec[i];
  const norm = Math.sqrt(normSq) || 1;
  return Array.from(vec, (v) => Number((v / norm).toFixed(6)));
}

function createHarness() {
  const savedCandidates: CandidateWithPiiRecord[] = [];
  const createdEmployees: Array<
    ConvertCandidateToEmployeeRepoInput & { employeeId: string; contractId: string }
  > = [];
  const auditLogs: WormAuditInput[] = [];
  const vectors = new Map<string, number[]>();
  const storedObjects = new Map<string, { buffer: Buffer; contentType: string }>();

  const defaultJob: JobWithRubricRecord = {
    jobId: '11111111-1111-1111-1111-111111111111',
    tenantId: '22222222-2222-2222-2222-222222222222',
    departmentId: '33333333-3333-3333-3333-333333333333',
    snapshotId: '44444444-4444-4444-4444-444444444444',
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
    getJobStatusCounts: vi.fn(async () => ({
      DRAFT: defaultJob.status === 'DRAFT' ? 1 : 0,
      OPEN: defaultJob.status === 'OPEN' ? 1 : 0,
      CLOSED: defaultJob.status === 'CLOSED' ? 1 : 0,
    })),
    createJob: vi.fn(async (input, tenantId) => ({
      ...defaultJob,
      ...input,
      tenantId,
      status: input.status ?? 'OPEN',
    })),
    updateJob: vi.fn(async (jobId, input) => {
      if (jobId !== defaultJob.jobId) return null;
      Object.assign(defaultJob, input, { updatedAt: new Date() });
      return { ...defaultJob };
    }),
    findJobWithRubric: vi.fn(async (jobId) =>
      jobId === defaultJob.jobId ? { ...defaultJob } : null,
    ),
    listCandidatesByJob: vi.fn(async (jobId, tenantId) =>
      savedCandidates.filter((c) => c.jobId === jobId && c.tenantId === tenantId),
    ),
    findCandidateById: vi.fn(
      async (applicationId, tenantId) =>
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
    transitionCandidateStageAtomic: vi.fn(async (input) => {
      const target = savedCandidates.find(
        (c) =>
          c.applicationId === input.applicationId && c.tenantId === input.tenantId,
      );
      if (!target) {
        return { outcome: 'NOT_FOUND' as const };
      }
      if (target.stage !== input.expectedFromStage) {
        return { outcome: 'STAGE_CONFLICT' as const, currentStage: target.stage };
      }
      target.stage = input.toStage;
      target.updatedAt = new Date();
      auditLogs.push({
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        snapshotId: input.snapshotId ?? null,
        action: 'RECRUITMENT_STAGE_TRANSITIONED',
        entityType: 'CandidateApplication',
        entityId: input.applicationId,
        summaryEn: `Moved candidate stage from ${input.expectedFromStage} to ${input.toStage}`,
        beforeAfterJson: {
          before: { stage: input.expectedFromStage },
          after: { stage: input.toStage },
          reason: input.reason ?? null,
        },
      });
      return { outcome: 'UPDATED' as const, candidate: { ...target } };
    }),
    convertHiredCandidateToEmployeeAtomic: vi.fn(async (input) => {
      const target = savedCandidates.find(
        (c) =>
          c.applicationId === input.applicationId && c.tenantId === input.tenantId,
      );
      if (!target) {
        throw new NotFoundException(`Candidate ${input.applicationId} not found.`);
      }
      if (target.convertedEmployeeId) {
        throw new ConflictException(
          `Candidate ${input.applicationId} already converted.`,
        );
      }
      if (target.stage !== 'HIRED') {
        throw new BadRequestException('Candidate must be HIRED.');
      }
      if (
        createdEmployees.some(
          (e) => e.tenantId === input.tenantId && e.employeeCode === input.employeeCode,
        )
      ) {
        throw new ConflictException('Duplicate employeeCode.');
      }

      const employeeId = `emp-${createdEmployees.length + 1}`;
      const contractId = `ctr-${createdEmployees.length + 1}`;
      createdEmployees.push({ ...input, employeeId, contractId });
      target.convertedEmployeeId = employeeId;
      target.updatedAt = new Date();

      const hiredCount = savedCandidates.filter(
        (c) =>
          c.tenantId === input.tenantId &&
          c.jobId === target.jobId &&
          c.stage === 'HIRED',
      ).length;

      let jobAutoClosed = false;
      if (hiredCount >= defaultJob.headcount && defaultJob.status !== 'CLOSED') {
        defaultJob.status = 'CLOSED';
        jobAutoClosed = true;
      }

      auditLogs.push({
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        snapshotId: defaultJob.snapshotId,
        action: 'RECRUITMENT_CANDIDATE_CONVERTED_TO_EMPLOYEE',
        entityType: 'CandidateApplication',
        entityId: input.applicationId,
        summaryEn: `Converted candidate ${input.applicationId} to ${input.employeeCode}`,
        beforeAfterJson: {
          employeeId,
          contractId,
          jobAutoClosed,
        },
      });

      return {
        applicationId: input.applicationId,
        jobId: target.jobId,
        employeeId,
        employeeCode: input.employeeCode,
        contractId,
        contractType: input.contractType,
        contractStatus: 'RUNNING' as const,
        branchId: input.branchId,
        departmentId: input.departmentId ?? defaultJob.departmentId,
        hireDate: input.hireDate,
        validTo: input.validTo,
        hiredCount,
        headcount: defaultJob.headcount,
        jobStatus: defaultJob.status,
        jobAutoClosed,
      };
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
        knockoutPassed: input.knockoutPassed,
        stage: input.stage ?? 'APPLIED',
        convertedEmployeeId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      savedCandidates.push(record);
      return record;
    }),
    upsertCvVectorPgvector: vi.fn(async (applicationId, embedding) => {
      vectors.set(applicationId, embedding);
    }),
    querySemanticTopK: vi.fn(async (jobId, queryEmbedding, topK, tenantId) => {
      const scoring = new HybridScoringTaxonomyService();
      return savedCandidates
        .filter(
          (c) =>
            c.tenantId === tenantId &&
            (!jobId || c.jobId === jobId) &&
            vectors.has(c.applicationId),
        )
        .map((c) => ({
          applicationId: c.applicationId,
          jobId: c.jobId,
          sourceChannel: c.sourceChannel,
          stage: c.stage,
          rankTier: c.rankTier,
          compositeScore: c.compositeScore,
          cosineSimilarity: scoring.computeCosineSimilarity(
            queryEmbedding,
            vectors.get(c.applicationId)!,
          ),
        }))
        .sort((a, b) => b.cosineSimilarity - a.cosineSimilarity)
        .slice(0, topK);
    }),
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
      return {
        key,
        storage: 'local-fallback' as const,
        size: buffer.byteLength,
        contentType,
      };
    }),
  } as unknown as R2StorageService;

  const fieldEncryption = {
    isEncrypted: vi.fn((v: string) => v.startsWith('v1:') || v.startsWith('v2:')),
    encrypt: vi.fn(
      (plaintext: string) =>
        `v1:mock-iv:mock-tag:${Buffer.from(plaintext).toString('base64')}`,
    ),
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
    createdEmployees,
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

      const skillKnockoutExpected =
        candidate.knockout_checks.missing_must_haves.length === 0;
      if (result.knockoutPassed === skillKnockoutExpected) {
        totalKnockoutMatches += 1;
      }
    }

    const totalMs = performance.now() - start;
    const avgMsPerCv = totalMs / dataset.candidates.length;
    expect(avgMsPerCv).toBeLessThan(150);
    expect(totalKnockoutMatches).toBeGreaterThanOrEqual(27);
  });

  it('fixes BM25+ zero-match floor (tf=0 => 0) and clamps negative rubric weights >= 0', () => {
    const scoring = new HybridScoringTaxonomyService();

    // Zero lexical overlap MUST return 0 (eliminating the legacy 28.57% delta floor)
    const zeroScore = scoring.computeBm25PlusScore(
      'Cambodia Labor Law NSSF Prakas 443 GDT Payroll',
      ' culinary pastry baking barista espresso hospitality',
    );
    expect(zeroScore).toBe(0);

    const positiveScore = scoring.computeBm25PlusScore(
      'Cambodia Labor Law NSSF Payroll',
      'Experienced HR Officer specializing in Cambodia Labor Law, NSSF, and Payroll.',
    );
    expect(positiveScore).toBeGreaterThan(40);

    // Negative rubric weights are clamped to 0
    const clamped = normalizeRubricConfig({
      detWeight: -10,
      bm25Weight: 0.4,
      semanticWeight: -0.5,
      recencyMultipliers: { current: -2, recent: 1.0, older: -0.5 },
    });
    expect(clamped.detWeight).toBe(0);
    expect(clamped.bm25Weight).toBe(0.4);
    expect(clamped.semanticWeight).toBe(0);
    expect(clamped.recencyMultipliers?.current).toBe(0);
    expect(clamped.recencyMultipliers?.older).toBe(0);
  });

  it('enforces ASCII word boundaries on short aliases while preserving Khmer ZWSP & substring matching and knockoutSkills trie inclusion', () => {
    const scoring = new HybridScoringTaxonomyService();

    // Pure-ASCII short aliases ('ts', 'rls', 'ppe', 'hris') MUST NOT match inside unrelated English words
    const falsePositiveDoc =
      'Delivered strong results across multiple urls, stopped incidents early, and mentored Christian interns.';
    const noFalsePositives = scoring.matchSkillsWithTrie(falsePositiveDoc, [
      'TypeScript',
      'Row-Level Security',
      'Safety Compliance',
      'HRIS',
    ]);
    expect(noFalsePositives.matchedSkills).toEqual([]);
    expect(noFalsePositives.matchCount).toBe(0);

    // Standalone ASCII aliases DO match on word boundaries
    const trueAsciiDoc =
      'Built backend services in TS with PostgreSQL (RLS), PPE tracking, and HRIS workflows.';
    const asciiMatches = scoring.matchSkillsWithTrie(trueAsciiDoc, [
      'TypeScript',
      'Row-Level Security',
      'Safety Compliance',
      'HRIS',
    ]);
    expect(asciiMatches.matchedSkills).toEqual([
      'hris',
      'row-level security',
      'safety compliance',
      'typescript',
    ]);

    // Khmer text with U+200B ZWSP / U+FEFF BOM and unspaced Khmer sentences match cleanly
    const khmerZwspDoc =
      '\uFEFFមានបទពិសោធន៍ផ្នែកច្បាប់\u200Bការងារ\u200Bកម្ពុជានិងបេឡា\u200Bជាតិ\u200Bសន្តិសុខ\u200Bសង្គមព្រមទាំងពន្ធ\u200Bលើ\u200Bប្រាក់\u200Bបៀវត្ស។';
    const khmerMatches = scoring.matchSkillsWithTrie(khmerZwspDoc, [
      'Cambodia Labor Law',
      'NSSF',
      'GDT Tax on Salary',
    ]);
    expect(khmerMatches.matchedSkills).toEqual([
      'cambodia labor law',
      'gdt tax on salary',
      'nssf',
    ]);

    // knockoutSkills absent from requiredSkills are still included in the trie and pass knockout
    const evalWithSeparateKnockout = scoring.evaluateCandidate({
      cvText: 'ជំនាញ៖ ប.ស.ស និង គណនាប្រាក់បៀវត្ស',
      requiredSkills: ['Payroll'],
      jobDescriptionText: 'Payroll Specialist',
      rubric: {
        detWeight: 0.45,
        bm25Weight: 0.3,
        semanticWeight: 0.25,
        knockoutSkills: ['NSSF'], // Not in requiredSkills, matched via Khmer alias ប.ស.ស
      },
    });
    expect(evalWithSeparateKnockout.knockoutPassed).toBe(true);
    expect(evalWithSeparateKnockout.missingKnockoutSkills).toEqual([]);
  });

  it('segments Khmer CV section headers without broken \\b word boundary', () => {
    const parser = new ZeroCostParserOcrService();
    const segmented = parser.segmentSections(
      [
        'សង្ខេប',
        'មន្ត្រីធនធានមនុស្សមានបទពិសោធន៍ ៥ ឆ្នាំ',
        'បទពិសោធន៍៖',
        'គ្រប់គ្រងបៀវត្សនៅសិប្បកម្ម ជេអិល',
        'ជំនាញ\u200B:',
        'ច្បាប់ការងារកម្ពុជា និង ប.ស.ស',
        'ការអប់រំ -',
        'បរិញ្ញាបត្រគ្រប់គ្រងពាណិជ្ជកម្ម',
      ].join('\n'),
    );

    expect(segmented.SUMMARY).toContain('៥ ឆ្នាំ');
    expect(segmented.EXPERIENCE).toContain('សិប្បកម្ម ជេអិល');
    expect(segmented.SKILLS).toContain('ច្បាប់ការងារកម្ពុជា');
    expect(segmented.EDUCATION).toContain('បរិញ្ញាបត្រ');
  });

  it('verifies PNG, JPEG, WebP, PDF, DOCX, and strict UTF-8 .txt/.md magic bytes and rejects spoofed/extensionless files', async () => {
    const ocrRunner = vi.fn(
      async () => 'Image OCR CV: Cambodia Labor Law, NSSF, Payroll',
    );
    const parser = new ZeroCostParserOcrService(ocrRunner);

    // PNG (\x89PNG\r\n\x1a\n)
    const pngBuffer = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const pngDoc = await parser.extractTextFromBuffer(pngBuffer, 'scan.png', 'image/png');
    expect(pngDoc.mimeType).toBe('image/png');
    expect(pngDoc.usedOcr).toBe(true);
    expect(pngDoc.ocrLanguages).toEqual(['eng', 'khm']);
    expect(pngDoc.rawText).toContain('Cambodia Labor Law');

    // JPEG (\xFF\xD8\xFF)
    const jpgBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const jpgDoc = await parser.extractTextFromBuffer(
      jpgBuffer,
      'photo.jpeg',
      'image/jpeg',
    );
    expect(jpgDoc.mimeType).toBe('image/jpeg');
    expect(jpgDoc.usedOcr).toBe(true);

    // WebP (RIFF....WEBP)
    const webpBuffer = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);
    const webpDoc = await parser.extractTextFromBuffer(
      webpBuffer,
      'resume.webp',
      'image/webp',
    );
    expect(webpDoc.mimeType).toBe('image/webp');
    expect(webpDoc.usedOcr).toBe(true);

    // Valid UTF-8 TXT does NOT mark usedOcr=true even when short (< 30 chars)!
    const shortTxtDoc = await parser.extractTextFromBuffer(
      Buffer.from('NSSF, Payroll', 'utf8'),
      'short.txt',
      'text/plain',
    );
    expect(shortTxtDoc.mimeType).toBe('text/plain');
    expect(shortTxtDoc.usedOcr).toBe(false);
    expect(shortTxtDoc.ocrLanguages).toEqual([]);

    // Invalid UTF-8 bytes inside .txt are rejected
    await expect(
      parser.extractTextFromBuffer(
        Buffer.from([0x4e, 0x53, 0x53, 0x46, 0xff, 0xfe]),
        'corrupt.txt',
        'text/plain',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Extensionless arbitrary data without binary magic bytes is rejected (no text/plain spoofing)
    await expect(
      parser.extractTextFromBuffer(Buffer.from('not-an-allowlisted-ext', 'utf8'), 'payload'),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);

    // Unsupported MIME type
    await expect(
      parser.extractTextFromBuffer(
        Buffer.from('<html></html>'),
        'cv.html',
        'text/html',
      ),
    ).rejects.toBeInstanceOf(UnsupportedMediaTypeException);

    // Empty file
    await expect(
      parser.extractTextFromBuffer(Buffer.alloc(0), 'empty.txt', 'text/plain'),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Oversized file (> 10 MB)
    await expect(
      parser.extractTextFromBuffer(
        Buffer.alloc(10 * 1024 * 1024 + 1, 0x41),
        'huge.txt',
        'text/plain',
      ),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);

    // Corrupt PDF
    await expect(
      parser.extractTextFromBuffer(
        Buffer.from('%PDF-1.7\nnot-a-valid-pdf-stream', 'utf8'),
        'broken.pdf',
        'application/pdf',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Spoofed DOCX & spoofed PNG
    await expect(
      parser.extractTextFromBuffer(
        Buffer.from('plain text masquerading as docx', 'utf8'),
        'spoofed.docx',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      parser.extractTextFromBuffer(
        Buffer.from('plain text masquerading as png', 'utf8'),
        'spoofed.png',
        'image/png',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rasterizes low-text PDFs via pdftoppm -png -r 200 (cleaning temp dir), falls back cleanly when pdftoppm is missing, and bounds tesseract worker pool to max 2', async () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    let capturedTempDir = '';

    const ocrRunner = vi.fn(
      async (img: Buffer) =>
        `Page OCR (${img.length}B): Cambodia Labor Law, NSSF, GDT Tax on Salary, Payroll`,
    );
    const parser = new ZeroCostParserOcrService(ocrRunner);
    (parser as unknown as { loadUnpdf: () => Promise<unknown> }).loadUnpdf = vi.fn(
      async () => ({
        extractText: async () => ({ totalPages: 5, text: '   ' }),
      }),
    );
    (parser as unknown as { pdfExecFile: unknown }).pdfExecFile = vi.fn(
      async (_bin: string, args: readonly string[]) => {
        // Verify pdftoppm args: -png -r 200 -f 1 -l 3 <inputPdf> <outputPrefix>
        expect(_bin).toBe('pdftoppm');
        expect(args.slice(0, 6)).toEqual(['-png', '-r', '200', '-f', '1', '-l']);
        expect(args[6]).toBe('3'); // capped at first 3 pages even when totalPages=5
        const prefix = args[8]!;
        capturedTempDir = resolve(prefix, '..');
        await writeFile(`${prefix}-1.png`, fakePng);
        await writeFile(`${prefix}-2.png`, fakePng);
        return { stdout: '', stderr: '' };
      },
    );

    const parsed = await parser.extractTextFromBuffer(
      Buffer.from('%PDF-1.7\nscanned-pdf-content', 'utf8'),
      'scanned.pdf',
      'application/pdf',
    );
    expect(ocrRunner).toHaveBeenCalledTimes(2);
    expect(parsed.usedOcr).toBe(true);
    expect(parsed.ocrLanguages).toEqual(['eng', 'khm']);
    expect(parsed.rawText).toContain('Cambodia Labor Law');
    // Temp directory MUST be cleaned up in finally
    expect(capturedTempDir.length).toBeGreaterThan(0);
    expect(existsSync(capturedTempDir)).toBe(false);

    // When pdftoppm binary is unavailable (ENOENT on Windows dev host), logs warning & returns usedOcr: false cleanly
    const noPopplerParser = new ZeroCostParserOcrService(ocrRunner);
    (noPopplerParser as unknown as { loadUnpdf: () => Promise<unknown> }).loadUnpdf =
      vi.fn(async () => ({
        extractText: async () => ({ totalPages: 1, text: 'short' }),
      }));
    (noPopplerParser as unknown as { pdfExecFile: unknown }).pdfExecFile = vi.fn(
      async () => {
        const err = Object.assign(new Error('spawn pdftoppm ENOENT'), {
          code: 'ENOENT',
        });
        throw err;
      },
    );
    const gracefulFallback = await noPopplerParser.extractTextFromBuffer(
      Buffer.from('%PDF-1.7\nscanned-pdf-content', 'utf8'),
      'scanned-win.pdf',
      'application/pdf',
    );
    expect(gracefulFallback.usedOcr).toBe(false);
    expect(gracefulFallback.ocrLanguages).toEqual([]);
    expect(gracefulFallback.rawText).toBe('short');

    // Bounded max-2 reusable tesseract.js worker pool with offline TESSERACT_LANG_PATH
    const tempTessDir = mkdtempSync(join(os.tmpdir(), 'nexhr-tessdata-test-'));
    const prevLangPath = process.env.TESSERACT_LANG_PATH;
    process.env.TESSERACT_LANG_PATH = tempTessDir;
    try {
      const pooledParser = new ZeroCostParserOcrService();
      let createdCount = 0;
      const mockModule: TesseractModuleLike = {
        createWorker: vi.fn(async (_langs, oem, options): Promise<TesseractWorkerLike> => {
          createdCount += 1;
          expect(oem).toBe(1);
          expect(options).toMatchObject({
            langPath: tempTessDir,
            gzip: true,
            cachePath: os.tmpdir(),
          });
          return {
            recognize: vi.fn(async () => {
              await new Promise((r) => setTimeout(r, 15));
              return { data: { text: 'Pooled bilingual OCR output' } };
            }),
            terminate: vi.fn(async () => undefined),
          };
        }),
      };
      (
        pooledParser as unknown as { loadTesseract: () => Promise<TesseractModuleLike> }
      ).loadTesseract = vi.fn(async () => mockModule);

      // Fire 4 concurrent OCR requests -> pool must cap createWorker at 2 and reuse them!
      const results = await Promise.all([
        pooledParser.runLocalOcr(fakePng),
        pooledParser.runLocalOcr(fakePng),
        pooledParser.runLocalOcr(fakePng),
        pooledParser.runLocalOcr(fakePng),
      ]);
      expect(results).toHaveLength(4);
      expect(createdCount).toBe(2);
      await pooledParser.onModuleDestroy();
    } finally {
      if (prevLangPath === undefined) {
        delete process.env.TESSERACT_LANG_PATH;
      } else {
        process.env.TESSERACT_LANG_PATH = prevLangPath;
      }
      rmSync(tempTessDir, { recursive: true, force: true });
    }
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

  it('uploads CV to R2 with opaque tenant key, validates cvObjectKey prefix, rejects non-OPEN jobs, and reads real persisted knockoutPassed', async () => {
    const { service, storedObjects, vectors, auditLogs, savedCandidates, defaultJob } =
      createHarness();

    // Canonical CV_EVAL_QUEUE token parity
    expect(CV_EVAL_LOCAL_QUEUE).toBe(CV_EVAL_QUEUE);
    expect(CV_EVAL_QUEUE).toBe(Symbol.for('CV_EVAL_QUEUE'));

    const uploadOutcome = await service.uploadAndEvaluateCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      fileName: 'chan-dara-cv.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from(
        'Summary\nHR Officer with Cambodia Labor Law, NSSF (ប.ស.ស), GDT Tax on Salary, Payroll, HRIS experience.\nEmail: chan.dara@example.kh',
        'utf8'),
      candidateName: 'Chan Dara',
      candidateEmail: 'chan.dara@example.kh',
      candidatePhone: '+855 12 999 888',
      sourceChannel: 'TELEGRAM',
    });

    expect(uploadOutcome.evaluation.marginalCostUsd).toBe(0);
    expect(uploadOutcome.candidate.cvObjectKey).toMatch(
      new RegExp(`^tenants/${defaultJob.tenantId}/recruitment/${defaultJob.jobId}/`),
    );
    expect(uploadOutcome.candidate.cvObjectKey).not.toContain('chan-dara');
    expect(storedObjects.size).toBe(1);
    expect(vectors.get(uploadOutcome.candidate.applicationId)).toHaveLength(384);
    expect(auditLogs.some((a) => a.action === 'RECRUITMENT_CANDIDATE_UPLOADED')).toBe(
      true,
    );

    // Cross-tenant or path-traversal cvObjectKey MUST be rejected
    await expect(
      service.evaluateAndSaveCandidate({
        tenantId: defaultJob.tenantId,
        actorUserId: 'user-hr-001',
        jobId: defaultJob.jobId,
        cvObjectKey: 'tenants/other-tenant-999/cvs/steal.pdf',
        fileName: 'steal.pdf',
        extractedText: 'Cambodia Labor Law, NSSF',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.evaluateAndSaveCandidate({
        tenantId: defaultJob.tenantId,
        actorUserId: 'user-hr-001',
        jobId: defaultJob.jobId,
        cvObjectKey: `tenants/${defaultJob.tenantId}/../other/steal.pdf`,
        fileName: 'steal.pdf',
        extractedText: 'Cambodia Labor Law, NSSF',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Persisted knockoutPassed MUST NOT be derived from rankTier !== 'D':
    // A low-scoring Tier D candidate who passed knockout skills must retain knockoutPassed = true!
    savedCandidates.push(
      {
        applicationId: 'app-tier-d-passed-ko',
        tenantId: defaultJob.tenantId,
        jobId: defaultJob.jobId,
        candidatePiiEnc: 'v1:a:b:c',
        sourceChannel: 'DIRECT',
        cvObjectKey: `tenants/${defaultJob.tenantId}/cvs/low-pass.pdf`,
        detScore: 32,
        bm25Score: 18,
        semanticScore: 20,
        compositeScore: 24.8,
        rankTier: 'D',
        knockoutPassed: true,
        stage: 'SCREENED',
        convertedEmployeeId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        applicationId: 'app-tier-d-failed-ko',
        tenantId: defaultJob.tenantId,
        jobId: defaultJob.jobId,
        candidatePiiEnc: 'v1:a:b:c',
        sourceChannel: 'DIRECT',
        cvObjectKey: `tenants/${defaultJob.tenantId}/cvs/ko-fail.pdf`,
        detScore: 70,
        bm25Score: 70,
        semanticScore: 70,
        compositeScore: 70,
        rankTier: 'D',
        knockoutPassed: false,
        stage: 'SCREENING',
        convertedEmployeeId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    );

    const blindList = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      { blindMode: true, includeFacets: true },
    );
    expect(
      blindList.items.find((c) => c.applicationId === 'app-tier-d-passed-ko')
        ?.knockoutPassed,
    ).toBe(true);
    expect(
      blindList.items.find((c) => c.applicationId === 'app-tier-d-failed-ko')
        ?.knockoutPassed,
    ).toBe(false);
    expect(blindList.pageInfo).toMatchObject({
      hasNextPage: false,
      nextCursor: null,
      total: 3,
    });
    expect(blindList.facets?.rankTier.length).toBeGreaterThanOrEqual(1);
    expect(blindList.facets?.stage.length).toBeGreaterThanOrEqual(1);

    // Keyset pagination & filtering by stage/rankTier
    const page1 = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      { blindMode: true, limit: 1, includeFacets: true },
    );
    expect(page1.items).toHaveLength(1);
    expect(page1.pageInfo.hasNextPage).toBe(true);
    expect(page1.pageInfo.nextCursor).toBeTruthy();

    const page2 = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      { blindMode: true, limit: 1, cursor: page1.pageInfo.nextCursor! },
    );
    expect(page2.items).toHaveLength(1);
    expect(page2.items[0].applicationId).not.toBe(page1.items[0].applicationId);

    const screenedOnly = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      { blindMode: true, stage: 'SCREENED' },
    );
    expect(screenedOnly.items).toHaveLength(1);
    expect(screenedOnly.items[0].applicationId).toBe('app-tier-d-passed-ko');

    // Non-blind mode decrypts typed PII
    const unblindList = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      false,
    );
    expect(unblindList.items[0].candidate).toMatchObject({
      name: 'Chan Dara',
      email: 'chan.dara@example.kh',
    });

    // Reject CV upload and evaluate when job.status !== 'OPEN'
    await service.updateJob(defaultJob.jobId, defaultJob.tenantId, 'user-hr-001', {
      status: 'CLOSED',
    });
    await expect(
      service.uploadAndEvaluateCandidate({
        tenantId: defaultJob.tenantId,
        actorUserId: 'user-hr-001',
        jobId: defaultJob.jobId,
        fileName: 'late.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('Cambodia Labor Law, NSSF', 'utf8'),
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('matches seeded 384d CV embeddings 1:1 on semanticQueryByText and validates 384d queryEmbedding on findSemanticTopK', async () => {
    const { service, hybridScoringService, defaultJob } = createHarness();

    // 1:1 bit-for-bit equality with prisma/seed-jl-v1.ts buildDeterministicEmbedding384 on English text
    const sampleText =
      'JOB-HR-001 Cambodia Labor Law NSSF GDT Tax on Salary Payroll Prakas 443';
    expect(hybridScoringService.computeLocalHashEmbedding384(sampleText)).toEqual(
      seedBuildDeterministicEmbedding384(sampleText),
    );

    await service.evaluateAndSaveCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      candidateName: 'Payroll Expert',
      cvObjectKey: `tenants/${defaultJob.tenantId}/cvs/payroll.pdf`,
      fileName: 'payroll.pdf',
      extractedText:
        'Cambodia Labor Law NSSF GDT Tax on Salary Prakas 443 Payrollគណនាប្រាក់បៀវត្ស',
    });
    await service.evaluateAndSaveCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      candidateName: 'CNC Operator',
      cvObjectKey: `tenants/${defaultJob.tenantId}/cvs/cnc.pdf`,
      fileName: 'cnc.pdf',
      extractedText: 'CNC machining lathe workshop preventive maintenance',
    });

    const matches = await service.semanticQueryByText(
      defaultJob.tenantId,
      'Cambodia Labor Law NSSF ប្រាក់បៀវត្ស',
      defaultJob.jobId,
      5,
    );
    expect(matches).toHaveLength(2);
    expect(matches[0].applicationId).toBe('app-1');
    expect(matches[0].cosineSimilarity).toBeGreaterThan(matches[1].cosineSimilarity);

    // Invalid queryEmbedding length throws 400 BadRequestException
    await expect(
      service.findSemanticTopK(defaultJob.jobId, [0.1, 0.2], 5, defaultJob.tenantId),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('executes atomic stage transitions and RCT-03 HIRED -> Employee + Contract conversion with headcount auto-close and 409 idempotency', async () => {
    const {
      service,
      savedCandidates,
      createdEmployees,
      auditLogs,
      defaultJob,
      fieldEncryption,
    } = createHarness();

    const evaluated = await service.evaluateAndSaveCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      candidateName: 'Sokha Meas',
      candidateEmail: 'sokha.meas@example.kh',
      candidatePhone: '+855 12 333 444',
      sourceChannel: 'DIRECT',
      cvObjectKey: `tenants/${defaultJob.tenantId}/cvs/sokha.pdf`,
      fileName: 'sokha.pdf',
      extractedText:
        'Cambodia Labor Law, NSSF, GDT Tax on Salary, Payroll, HRIS',
    });

    expect(
      evaluated.evaluation.explainLines.some((l) =>
        l.includes(DETERMINISTIC_EMBEDDING_LABEL),
      ),
    ).toBe(true);

    const appId = evaluated.candidate.applicationId;

    // Cannot convert before reaching HIRED stage
    await expect(
      service.convertCandidateToEmployee({
        tenantId: defaultJob.tenantId,
        actorUserId: 'user-hr-001',
        applicationId: appId,
        employeeCode: 'JL-031',
        fullNameEn: 'Sokha Meas',
        fullNameKh: 'មាស សុខា',
        branchId: '55555555-5555-5555-5555-555555555555',
        hireDate: '2026-12-01',
        contractType: 'FDC',
        baseSalary: 650,
        validTo: '2027-11-30',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Advance atomically through SCREENING -> INTERVIEW -> OFFER -> HIRED
    await service.transitionCandidateStage(
      appId,
      defaultJob.tenantId,
      'user-hr-001',
      'INTERVIEW',
      'SCREENING',
    );
    await service.transitionCandidateStage(
      appId,
      defaultJob.tenantId,
      'user-hr-001',
      'OFFER',
      'INTERVIEW',
    );
    const hiredTransition = await service.transitionCandidateStage(
      appId,
      defaultJob.tenantId,
      'user-hr-001',
      'HIRED',
      'OFFER',
      'Offer accepted',
    );
    expect(hiredTransition.toStage).toBe('HIRED');
    expect(savedCandidates[0].stage).toBe('HIRED');

    // FDC requires validTo and <= 24 months statutory cap
    await expect(
      service.convertCandidateToEmployee({
        tenantId: defaultJob.tenantId,
        actorUserId: 'user-hr-001',
        applicationId: appId,
        employeeCode: 'JL-031',
        fullNameEn: 'Sokha Meas',
        fullNameKh: 'មាស សុខា',
        branchId: '55555555-5555-5555-5555-555555555555',
        hireDate: '2026-12-01',
        contractType: 'FDC',
        baseSalary: 650,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Convert HIRED candidate -> Employee + RUNNING FDC Contract + auto-close Job (headcount=1)
    const converted = await service.convertCandidateToEmployee({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      applicationId: appId,
      employeeCode: 'JL-031',
      fullNameEn: 'Sokha Meas',
      fullNameKh: 'មាស សុខា',
      branchId: '55555555-5555-5555-5555-555555555555',
      hireDate: '2026-12-01',
      nationalId: 'KH-99887766',
      contractType: 'FDC',
      baseSalary: 650,
      salaryCurrency: 'USD',
      validTo: '2027-11-30',
    });

    expect(converted.employeeCode).toBe('JL-031');
    expect(converted.contractType).toBe('FDC');
    expect(converted.contractStatus).toBe('RUNNING');
    expect(converted.jobAutoClosed).toBe(true);
    expect(converted.jobStatus).toBe('CLOSED');
    expect(savedCandidates[0].convertedEmployeeId).toBe(converted.employeeId);

    // Verify phone, email, nationalId, and baseSalary were AES-256-GCM encrypted
    const savedEmp = createdEmployees[0];
    expect(savedEmp.nationalIdEnc).toMatch(/^v1:/);
    expect(fieldEncryption.decrypt(savedEmp.nationalIdEnc!)).toBe('KH-99887766');
    expect(savedEmp.baseSalaryEnc).toMatch(/^v1:/);
    expect(fieldEncryption.decrypt(savedEmp.baseSalaryEnc)).toBe('650');
    expect(String(savedEmp.customFields.phoneEnc)).toMatch(/^v1:/);
    expect(String(savedEmp.customFields.emailEnc)).toMatch(/^v1:/);
    expect(
      auditLogs.some(
        (a) => a.action === 'RECRUITMENT_CANDIDATE_CONVERTED_TO_EMPLOYEE',
      ),
    ).toBe(true);

    // Second conversion attempt MUST throw 409 ConflictException (idempotency guard)
    await expect(
      service.convertCandidateToEmployee({
        tenantId: defaultJob.tenantId,
        actorUserId: 'user-hr-001',
        applicationId: appId,
        employeeCode: 'JL-032',
        fullNameEn: 'Sokha Meas',
        fullNameKh: 'មាស សុខា',
        branchId: '55555555-5555-5555-5555-555555555555',
        hireDate: '2026-12-01',
        contractType: 'UDC',
        baseSalary: 650,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('enqueues cv-eval-local via canonical CV_EVAL_QUEUE token and computes channel analytics', async () => {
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
      sourceChannel: 'TELEGRAM',
      cvObjectKey: `tenants/${h.defaultJob.tenantId}/cvs/q.pdf`,
      fileName: 'q.pdf',
      extractedText: 'Cambodia Labor Law, NSSF, Payroll',
    });

    expect(queue.add).toHaveBeenCalledWith(
      'cv-eval-local',
      expect.objectContaining({
        tenantId: h.defaultJob.tenantId,
        jobId: h.defaultJob.jobId,
        precomputedEvaluation: expect.objectContaining({
          knockoutPassed: true,
        }),
      }),
    );

    const analytics = await queuedService.getChannelAnalytics(h.defaultJob.tenantId);
    expect(analytics.channels).toHaveLength(1);
    expect(analytics.channels[0].channel).toBe('TELEGRAM');
    expect(analytics.openJobsCount).toBe(1);
    expect(analytics.jobStatusCounts).toEqual({ DRAFT: 0, OPEN: 1, CLOSED: 0 });
  });

  it('supports optional RECRUITMENT snapshot override hooks for BM25+ and default rubric weights', () => {
    const scoring = new HybridScoringTaxonomyService();
    const resolvedBm25 = resolveBm25PlusParams({ k1: 2.0, b: 1.5, delta: -1 });
    expect(resolvedBm25).toEqual({
      k1: 2.0,
      b: 1,
      delta: 0,
      avgDocLength: 350,
    });

    const overriddenDefaults = normalizeRubricConfig(undefined, {
      detWeight: 0.6,
      bm25Weight: 0.25,
      semanticWeight: 0.15,
    });
    expect(overriddenDefaults.detWeight).toBe(0.6);
    expect(overriddenDefaults.bm25Weight).toBe(0.25);
    expect(overriddenDefaults.semanticWeight).toBe(0.15);

    const evalResult = scoring.evaluateCandidate({
      cvText: 'Cambodia Labor Law NSSF Payroll',
      requiredSkills: ['Cambodia Labor Law', 'NSSF'],
      jobDescriptionText: 'HR Officer',
      rubric: {} as never,
      bm25PlusParams: { k1: 1.8, b: 0.6, delta: 0.5 },
      defaultRubricWeights: { detWeight: 0.5, bm25Weight: 0.3, semanticWeight: 0.2 },
    });
    expect(
      evalResult.explainLines.some((l) => l.includes('k1=1.8, b=0.6, delta=0.5')),
    ).toBe(true);
  });

  it('scrubs gender, address, photo, and Khmer PII fields, prevents blind cvObjectKey search oracle, and omits candidatePiiEnc from evaluation output', async () => {
    const { service, defaultJob } = createHarness();
    const raw =
      'Photo: https://example.kh/headshot.png Gender: Female ភេទ: ស្រី Address: #12 St 271, Phnom Penh អាសយដ្ឋាន: ភ្នំពេញ អត្តសញ្ញាណប័ណ្ណ: KH88776655 ថ្ងៃខែឆ្នាំកំណើត: 1995-05-12';
    const scrubbed = service.scrubCvForBlindReview(raw);
    expect(scrubbed.scrubbedText).not.toContain('headshot.png');
    expect(scrubbed.scrubbedText).not.toContain('Female');
    expect(scrubbed.scrubbedText).not.toContain('ភេទ: ស្រី');
    expect(scrubbed.scrubbedText).not.toContain('St 271');
    expect(scrubbed.scrubbedText).not.toContain('KH88776655');
    expect(scrubbed.scrubbedText).not.toContain('1995-05-12');
    expect(scrubbed.redactedCounts.photos).toBe(1);
    expect(scrubbed.redactedCounts.genders).toBe(2);
    expect(scrubbed.redactedCounts.addresses).toBeGreaterThanOrEqual(1);
    expect(scrubbed.redactedCounts.nationalIds).toBe(1);
    expect(scrubbed.redactedCounts.ageHints).toBe(1);

    const outcome = await service.evaluateAndSaveCandidate({
      tenantId: defaultJob.tenantId,
      actorUserId: 'user-hr-001',
      jobId: defaultJob.jobId,
      candidateName: 'Sokha Secret',
      cvObjectKey: `tenants/${defaultJob.tenantId}/cvs/sokha-secret-cv.pdf`,
      fileName: 'sokha-secret-cv.pdf',
      extractedText: 'Cambodia Labor Law, NSSF, Payroll',
    });
    expect('candidatePiiEnc' in outcome.candidate).toBe(false);

    // Blind mode search MUST NOT leak filename PII from cvObjectKey
    const blindMatch = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      { blindMode: true, q: 'sokha-secret' },
    );
    expect(blindMatch.items).toHaveLength(0);

    // Non-blind mode may still search cvObjectKey
    const unblindMatch = await service.listCandidatesForJob(
      defaultJob.jobId,
      defaultJob.tenantId,
      { blindMode: false, q: 'sokha-secret' },
    );
    expect(unblindMatch.items).toHaveLength(1);
  });

  it('enforces strict ATS FSM transitions, rejects unknown persisted stages, and verifies tenant job existence in channel analytics', async () => {
    const { service, savedCandidates, defaultJob } = createHarness();

    expect(service.validateStageTransition('APPLIED', 'HIRED').allowed).toBe(false);
    expect(service.validateStageTransition('SCREENING', 'OFFER').allowed).toBe(false);
    expect(service.validateStageTransition('HIRED', 'OFFER').allowed).toBe(false);
    expect(service.validateStageTransition('HIRED', 'HIRED').allowed).toBe(false);
    expect(service.validateStageTransition('REJECTED', 'SCREENING').allowed).toBe(false);
    expect(service.validateStageTransition('WITHDRAWN', 'APPLIED').allowed).toBe(false);
    expect(
      service.validateStageTransition('toString' as never, 'HIRED').allowed,
    ).toBe(false);

    savedCandidates.push({
      applicationId: 'app-corrupt-stage',
      tenantId: defaultJob.tenantId,
      jobId: defaultJob.jobId,
      candidatePiiEnc: 'v1:a:b:c',
      sourceChannel: 'DIRECT',
      cvObjectKey: `tenants/${defaultJob.tenantId}/cvs/corrupt.pdf`,
      detScore: 50,
      bm25Score: 50,
      semanticScore: 50,
      compositeScore: 50,
      rankTier: 'B',
      knockoutPassed: true,
      stage: 'CORRUPTED_STAGE',
      convertedEmployeeId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    await expect(
      service.transitionCandidateStage(
        'app-corrupt-stage',
        defaultJob.tenantId,
        'user-hr-001',
        'SCREENING',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Cross-tenant / nonexistent jobId in getChannelAnalytics throws 404 NotFoundException
    await expect(
      service.getChannelAnalytics(
        defaultJob.tenantId,
        '99999999-9999-9999-9999-999999999999',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
