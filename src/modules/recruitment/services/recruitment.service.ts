import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { CV_EVAL_QUEUE } from '../../../core/queues/queues.tokens';
import type {
  FrozenRuleContext,
  RulePipelineStrategies,
} from '../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import { R2StorageService } from '../../../core/storage/r2-storage.service';
import {
  ConvertCandidateToEmployeeRepoResult,
  CreateJobInput,
  IRecruitmentRepository,
  JobWithRubricRecord,
  RECRUITMENT_REPOSITORY,
  RecruitmentContractType,
  RecruitmentJobStatus,
  RecruitmentPayBasis,
  RecruitmentRankTier,
  SavedCandidateRecord,
  SemanticCandidateMatch,
  UpdateJobInput,
} from '../data-access/interfaces/recruitment.repository.interface';
import {
  EducationTier,
  HybridEvaluationResult,
  HybridScoringTaxonomyService,
  OFFLINE_MINILM_CONFIG,
  normalizeRubricConfig,
} from './sub-modules/hybrid-scoring-taxonomy.service';
import {
  AtsStage,
  BlindScreenResult,
  ChannelAnalyticsSummary,
  ChannelApplicationEntry,
  JobPipelineBlindScreeningService,
  StageTransitionResult,
} from './sub-modules/job-pipeline-blind-screening.service';
import {
  ParsedCvDocument,
  ZeroCostParserOcrService,
} from './sub-modules/zero-cost-parser-ocr.service';

export { CV_EVAL_QUEUE, CV_EVAL_QUEUE as CV_EVAL_LOCAL_QUEUE };

export interface CvEvalQueuePort {
  add(
    name: string,
    data: {
      tenantId: string;
      applicationId: string;
      jobId: string;
      requiredSkills: string[];
      cvText: string;
      rubricWeights?: {
        detWeight: number;
        bm25Weight: number;
        semanticWeight: number;
      };
      precomputedEvaluation?: {
        detScore: number;
        bm25Score: number;
        semanticScore: number;
        compositeScore: number;
        rankTier: RecruitmentRankTier;
        knockoutPassed: boolean;
      };
    },
    opts?: Record<string, unknown>,
  ): Promise<unknown>;
}

export interface EvaluateCandidateCommand {
  tenantId: string;
  actorUserId: string;
  jobId: string;
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  candidatePiiEnc?: string;
  sourceChannel?: string;
  cvObjectKey: string;
  fileName: string;
  extractedText: string;
  pageCount?: number;
  jobDescriptionText?: string;
  yearsSinceRelevantExperience?: number;
  educationTier?: EducationTier;
}

export interface UploadCandidateCommand {
  tenantId: string;
  actorUserId: string;
  jobId: string;
  fileName: string;
  mimeType?: string;
  buffer: Buffer;
  candidateName?: string;
  candidateEmail?: string;
  candidatePhone?: string;
  sourceChannel?: string;
  jobDescriptionText?: string;
  yearsSinceRelevantExperience?: number;
  educationTier?: EducationTier;
}

export interface EvaluateCandidateOutcome {
  candidate: SavedCandidateRecord;
  parsedCv: ParsedCvDocument;
  blindScreen: BlindScreenResult;
  evaluation: HybridEvaluationResult;
  traceSeq: number;
}

export interface UnmaskedCandidatePii {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  fileName?: string | null;
  candidate_id?: string | null;
  anonymized_code?: string | null;
  raw?: string | null;
}

export interface CandidateShortlistItem {
  applicationId: string;
  jobId: string;
  anonymizedCode: string;
  blindMode: boolean;
  candidate: UnmaskedCandidatePii | null;
  sourceChannel: string;
  stage: string;
  cvObjectKey: string;
  detScore: number | null;
  bm25Score: number | null;
  semanticScore: number | null;
  compositeScore: number | null;
  totalScore: number | null;
  rankTier: RecruitmentRankTier | null;
  tier: RecruitmentRankTier | null;
  knockoutPassed: boolean;
  convertedEmployeeId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface PersistedStageTransitionResult extends StageTransitionResult {
  applicationId: string;
  persisted: boolean;
  updatedAt: Date;
}

export interface ConvertCandidateToEmployeeCommand {
  tenantId: string;
  actorUserId: string;
  applicationId: string;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  branchId: string;
  departmentId?: string;
  hireDate: string;
  phone?: string | null;
  email?: string | null;
  nationalId?: string | null;
  nationalIdEnc?: string | null;
  contractType: RecruitmentContractType;
  payBasis?: RecruitmentPayBasis;
  baseSalary: number | string;
  salaryCurrency?: string;
  validTo?: string | null;
  probationMonths?: number;
}

export type ConvertCandidateToEmployeeResult = ConvertCandidateToEmployeeRepoResult;

const FDC_STATUTORY_MAX_MONTHS = 24;

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'cv-upload.bin';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
  return cleaned || 'cv-upload.bin';
}

function resolveSafeExtension(fileName: string): string {
  const lower = fileName.trim().toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  if (dotIdx < 0) {
    return '.bin';
  }
  const ext = lower.slice(dotIdx);
  return /^\.[a-z0-9]{1,8}$/.test(ext) ? ext : '.bin';
}

function validateTenantObjectKey(cvObjectKey: string, tenantId: string): string {
  const trimmed = cvObjectKey.trim();
  const expectedPrefix = `tenants/${tenantId}/`;
  if (
    !trimmed.startsWith(expectedPrefix) ||
    trimmed.length <= expectedPrefix.length ||
    trimmed.includes('..') ||
    trimmed.includes('\\')
  ) {
    throw new BadRequestException(
      `Invalid cvObjectKey: must start with "${expectedPrefix}" without path traversal segments.`,
    );
  }
  return trimmed;
}

function parseStage(raw: string): AtsStage {
  const valid: AtsStage[] = [
    'APPLIED',
    'SCREENING',
    'SCREENED',
    'SHORTLISTED',
    'INTERVIEW',
    'OFFER',
    'HIRED',
    'REJECTED',
    'WITHDRAWN',
  ];
  if (valid.includes(raw as AtsStage)) {
    return raw as AtsStage;
  }
  return 'APPLIED';
}

function assertJobIsOpen(job: JobWithRubricRecord): void {
  if (job.status !== 'OPEN') {
    throw new ConflictException(
      `Job requisition ${job.jobId} has status "${job.status}" and is not open for candidate applications.`,
    );
  }
}

function parseIsoDateOrThrow(raw: string, fieldName: string): Date {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}(?:T.*)?$/.test(trimmed)) {
    throw new BadRequestException(
      `Invalid ${fieldName} "${raw}": expected ISO date (YYYY-MM-DD).`,
    );
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`Invalid ${fieldName} "${raw}".`);
  }
  return parsed;
}

interface CandidatePipelineFacts {
  scrubbedText: string;
  requiredSkills: string[];
  jobDescriptionText: string;
  rubric: ReturnType<typeof normalizeRubricConfig>;
  yearsSinceRelevantExperience?: number;
  educationTier?: EducationTier;
  usedOcr: boolean;
}

@Injectable()
export class RecruitmentService {
  private readonly logger = new Logger(RecruitmentService.name);
  private readonly rulePipelineRunner: RulePipelineRunner<
    {
      cvText: string;
      requiredSkills: string[];
      jobDescriptionText: string;
      rubric: unknown;
      yearsSinceRelevantExperience?: number;
      educationTier?: EducationTier;
      usedOcr: boolean;
    },
    CandidatePipelineFacts,
    HybridEvaluationResult,
    HybridEvaluationResult,
    {
      lines: string[];
      traceId: string;
      stageTimingsMs: Record<string, number>;
    }
  >;

  constructor(
    @Inject(RECRUITMENT_REPOSITORY)
    private readonly recruitmentRepo: IRecruitmentRepository,
    private readonly pipelineService: JobPipelineBlindScreeningService,
    private readonly parserOcrService: ZeroCostParserOcrService,
    private readonly hybridScoringService: HybridScoringTaxonomyService,
    private readonly r2StorageService: R2StorageService,
    private readonly fieldEncryptionService: FieldEncryptionService,
    @Optional() rulePipelineRunner?: RulePipelineRunner,
    @Optional()
    @Inject(CV_EVAL_QUEUE)
    private readonly cvEvalQueue?: CvEvalQueuePort,
  ) {
    this.rulePipelineRunner =
      (rulePipelineRunner as typeof this.rulePipelineRunner) ?? new RulePipelineRunner();
  }

  async listJobs(
    tenantId: string,
    status?: RecruitmentJobStatus,
  ): Promise<JobWithRubricRecord[]> {
    return this.recruitmentRepo.listJobs(tenantId, status);
  }

  async createJob(
    tenantId: string,
    actorUserId: string,
    input: CreateJobInput,
  ): Promise<JobWithRubricRecord> {
    const normalizedInput: CreateJobInput = {
      ...input,
      rubricWeights: normalizeRubricConfig(input.rubricWeights),
    };
    const created = await this.recruitmentRepo.createJob(normalizedInput, tenantId);
    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        snapshotId: created.snapshotId,
        action: 'RECRUITMENT_JOB_CREATED',
        entityType: 'JobRequisition',
        entityId: created.jobId,
        summaryEn: `Created job requisition "${created.jobTitle}"`,
        beforeAfterJson: { after: { jobId: created.jobId, status: created.status } },
      },
      tenantId,
    );
    return created;
  }

  async getJobWithRubric(jobId: string, tenantId?: string): Promise<JobWithRubricRecord> {
    const job = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }
    return job;
  }

  async updateJob(
    jobId: string,
    tenantId: string,
    actorUserId: string,
    input: UpdateJobInput,
  ): Promise<JobWithRubricRecord> {
    const normalizedPatch: UpdateJobInput = {
      ...input,
      ...(input.rubricWeights !== undefined
        ? { rubricWeights: normalizeRubricConfig(input.rubricWeights) }
        : {}),
    };
    const updated = await this.recruitmentRepo.updateJob(jobId, normalizedPatch, tenantId);
    if (!updated) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }
    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        snapshotId: updated.snapshotId,
        action: 'RECRUITMENT_JOB_UPDATED',
        entityType: 'JobRequisition',
        entityId: updated.jobId,
        summaryEn: `Updated job requisition "${updated.jobTitle}"`,
        beforeAfterJson: { patch: normalizedPatch },
      },
      tenantId,
    );
    return updated;
  }

  private decryptCandidatePiiObject(candidatePiiEnc: string): UnmaskedCandidatePii {
    const decrypted = this.fieldEncryptionService.decrypt(candidatePiiEnc);
    try {
      const parsed = JSON.parse(decrypted) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        return {
          ...(typeof record.name === 'string' || record.name === null
            ? { name: record.name as string | null }
            : {}),
          ...(typeof record.email === 'string' || record.email === null
            ? { email: record.email as string | null }
            : {}),
          ...(typeof record.phone === 'string' || record.phone === null
            ? { phone: record.phone as string | null }
            : {}),
          ...(typeof record.fileName === 'string' || record.fileName === null
            ? { fileName: record.fileName as string | null }
            : {}),
          ...(typeof record.candidate_id === 'string' || record.candidate_id === null
            ? { candidate_id: record.candidate_id as string | null }
            : {}),
          ...(typeof record.anonymized_code === 'string' || record.anonymized_code === null
            ? { anonymized_code: record.anonymized_code as string | null }
            : {}),
        };
      }
      return { raw: decrypted };
    } catch {
      return { raw: decrypted };
    }
  }

  async listCandidatesForJob(
    jobId: string,
    tenantId: string,
    blindMode = true,
  ): Promise<CandidateShortlistItem[]> {
    // Ensure job exists in tenant before listing candidates
    await this.getJobWithRubric(jobId, tenantId);
    const rows = await this.recruitmentRepo.listCandidatesByJob(jobId, tenantId);

    return rows.map((row) => {
      const candidate: UnmaskedCandidatePii | null = blindMode
        ? null
        : this.decryptCandidatePiiObject(row.candidatePiiEnc);

      return {
        applicationId: row.applicationId,
        jobId: row.jobId,
        anonymizedCode: `ANON-${row.applicationId.slice(0, 8).toUpperCase()}`,
        blindMode,
        candidate,
        sourceChannel: row.sourceChannel,
        stage: row.stage,
        cvObjectKey: row.cvObjectKey,
        detScore: row.detScore,
        bm25Score: row.bm25Score,
        semanticScore: row.semanticScore,
        compositeScore: row.compositeScore,
        totalScore: row.compositeScore,
        rankTier: row.rankTier,
        tier: row.rankTier,
        knockoutPassed: Boolean(row.knockoutPassed),
        convertedEmployeeId: row.convertedEmployeeId ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  async uploadAndEvaluateCandidate(
    cmd: UploadCandidateCommand,
  ): Promise<EvaluateCandidateOutcome> {
    const job = await this.getJobWithRubric(cmd.jobId, cmd.tenantId);
    assertJobIsOpen(job);

    const parsedCv = await this.parserOcrService.extractTextFromBuffer(
      cmd.buffer,
      cmd.fileName,
      cmd.mimeType,
    );

    const safeFileName = sanitizeFileName(cmd.fileName);
    const safeExt = resolveSafeExtension(safeFileName);
    // Opaque UUID object key scoped under tenants/${tenantId}/ prevents candidate filename PII leakage
    const cvObjectKey = `tenants/${cmd.tenantId}/recruitment/${cmd.jobId}/${randomUUID()}${safeExt}`;
    const storedMime =
      parsedCv.mimeType === 'UNKNOWN' ? 'application/octet-stream' : parsedCv.mimeType;

    await this.r2StorageService.putObject(cvObjectKey, cmd.buffer, storedMime);

    const piiPayload = JSON.stringify({
      name: cmd.candidateName ?? null,
      email: cmd.candidateEmail ?? null,
      phone: cmd.candidatePhone ?? null,
      fileName: safeFileName,
    });
    const candidatePiiEnc = this.fieldEncryptionService.encrypt(piiPayload);

    return this.scoreAndPersistCandidate({
      tenantId: cmd.tenantId,
      actorUserId: cmd.actorUserId,
      job,
      parsedCv,
      candidateName: cmd.candidateName,
      candidatePiiEnc,
      sourceChannel: cmd.sourceChannel ?? 'DIRECT',
      cvObjectKey,
      jobDescriptionText: cmd.jobDescriptionText,
      yearsSinceRelevantExperience: cmd.yearsSinceRelevantExperience,
      educationTier: cmd.educationTier,
      auditAction: 'RECRUITMENT_CANDIDATE_UPLOADED',
    });
  }

  async evaluateAndSaveCandidate(
    cmd: EvaluateCandidateCommand,
  ): Promise<EvaluateCandidateOutcome> {
    const validatedObjectKey = validateTenantObjectKey(cmd.cvObjectKey, cmd.tenantId);
    const job = await this.getJobWithRubric(cmd.jobId, cmd.tenantId);
    assertJobIsOpen(job);

    const parsedCv = this.parserOcrService.parseCv({
      fileName: cmd.fileName,
      extractedText: cmd.extractedText,
      pageCount: cmd.pageCount,
    });

    const candidatePiiEnc =
      cmd.candidatePiiEnc && this.fieldEncryptionService.isEncrypted(cmd.candidatePiiEnc)
        ? cmd.candidatePiiEnc
        : this.fieldEncryptionService.encrypt(
            cmd.candidatePiiEnc ??
              JSON.stringify({
                name: cmd.candidateName ?? null,
                email: cmd.candidateEmail ?? null,
                phone: cmd.candidatePhone ?? null,
              }),
          );

    return this.scoreAndPersistCandidate({
      tenantId: cmd.tenantId,
      actorUserId: cmd.actorUserId,
      job,
      parsedCv,
      candidateName: cmd.candidateName,
      candidatePiiEnc,
      sourceChannel: cmd.sourceChannel ?? 'DIRECT',
      cvObjectKey: validatedObjectKey,
      jobDescriptionText: cmd.jobDescriptionText,
      yearsSinceRelevantExperience: cmd.yearsSinceRelevantExperience,
      educationTier: cmd.educationTier,
      auditAction: 'RECRUITMENT_CANDIDATE_EVALUATED',
    });
  }

  private async scoreAndPersistCandidate(params: {
    tenantId: string;
    actorUserId: string;
    job: JobWithRubricRecord;
    parsedCv: ParsedCvDocument;
    candidateName?: string;
    candidatePiiEnc: string;
    sourceChannel: string;
    cvObjectKey: string;
    jobDescriptionText?: string;
    yearsSinceRelevantExperience?: number;
    educationTier?: EducationTier;
    auditAction: string;
  }): Promise<EvaluateCandidateOutcome> {
    const { job, parsedCv } = params;

    const blindScreen = this.pipelineService.scrubCandidatePii(
      parsedCv.rawText,
      params.candidateName,
    );

    const normalizedRubric = normalizeRubricConfig(job.rubricWeights);

    const ruleCtx: FrozenRuleContext = {
      snapshotId: job.snapshotId,
      tenantId: params.tenantId,
      moduleKey: 'RECRUITMENT',
      frozenHash: `rec-${job.snapshotId}-${job.jobId}`,
      validFrom: job.createdAt,
      validTo: null,
      rulesPayload: {
        requiredSkills: job.requiredSkills,
        rubricWeights: normalizedRubric,
      },
    };

    const strategies: RulePipelineStrategies<
      {
        cvText: string;
        requiredSkills: string[];
        jobDescriptionText: string;
        rubric: unknown;
        yearsSinceRelevantExperience?: number;
        educationTier?: EducationTier;
        usedOcr: boolean;
      },
      CandidatePipelineFacts,
      HybridEvaluationResult,
      HybridEvaluationResult,
      {
        lines: string[];
        traceId: string;
        stageTimingsMs: Record<string, number>;
      }
    > = {
      factNormalizer: {
        normalize: (input) => ({
          scrubbedText: input.cvText,
          requiredSkills: input.requiredSkills,
          jobDescriptionText: input.jobDescriptionText,
          rubric: normalizeRubricConfig(input.rubric),
          yearsSinceRelevantExperience: input.yearsSinceRelevantExperience,
          educationTier: input.educationTier,
          usedOcr: input.usedOcr,
        }),
      },
      ruleEvaluator: {
        evaluate: (facts) => [
          this.hybridScoringService.evaluateCandidate({
            cvText: facts.scrubbedText,
            requiredSkills: facts.requiredSkills,
            jobDescriptionText: facts.jobDescriptionText,
            rubric: facts.rubric,
            yearsSinceRelevantExperience: facts.yearsSinceRelevantExperience,
            educationTier: facts.educationTier,
          }),
        ],
      },
      filterStrategy: {
        // Retain knockout-rejected records so they are persisted with real knockoutPassed=false and forced Tier D.
        filter: (items) => items,
      },
      rankStrategy: {
        rank: (items) => items[0],
      },
      explainBuilder: {
        build: (_facts, ranked, _ctx, trace) => ({
          lines: ranked.explainLines,
          traceId: trace.traceId,
          stageTimingsMs: { ...trace.stageTimingsMs },
        }),
      },
    };

    const pipelineResult = await this.rulePipelineRunner.execute(
      {
        cvText: blindScreen.scrubbedText,
        requiredSkills: job.requiredSkills,
        jobDescriptionText: params.jobDescriptionText ?? job.jobTitle,
        rubric: normalizedRubric,
        yearsSinceRelevantExperience: params.yearsSinceRelevantExperience,
        educationTier: params.educationTier,
        usedOcr: parsedCv.usedOcr,
      },
      ruleCtx,
      strategies,
      params.actorUserId,
    );

    const evaluation = pipelineResult.ranked;

    const candidate = await this.recruitmentRepo.saveCandidateAndParsedCv(
      {
        tenantId: params.tenantId,
        jobId: job.jobId,
        candidatePiiEnc: params.candidatePiiEnc,
        sourceChannel: params.sourceChannel,
        cvObjectKey: params.cvObjectKey,
        detScore: evaluation.scores.detScore,
        bm25Score: evaluation.scores.bm25Score,
        semanticScore: evaluation.scores.semanticScore,
        compositeScore: evaluation.scores.compositeScore,
        rankTier: evaluation.rankTier,
        knockoutPassed: evaluation.knockoutPassed,
        stage: 'SCREENING',
      },
      params.tenantId,
    );

    await this.recruitmentRepo.upsertCvVectorPgvector(
      candidate.applicationId,
      evaluation.cvEmbedding,
      params.tenantId,
    );

    const trace = await this.recruitmentRepo.saveEvaluationTrace(
      {
        snapshotId: job.snapshotId,
        tenantId: params.tenantId,
        targetRecordId: candidate.applicationId,
        factsSummary: {
          jobId: job.jobId,
          matchedSkillsCount: evaluation.skillMatch.matchCount,
          requiredSkillsCount: job.requiredSkills.length,
          knockoutPassed: evaluation.knockoutPassed,
          usedOcr: parsedCv.usedOcr,
          marginalCostUsd: 0,
        },
        filterVerdict: evaluation.knockoutPassed ? 'PASS' : 'KNOCKOUT_REJECT',
        rankPosition: null,
        explainJson: {
          tier: evaluation.rankTier,
          knockoutPassed: evaluation.knockoutPassed,
          scores: evaluation.scores,
          explainLines: evaluation.explainLines,
          missingKnockoutSkills: evaluation.missingKnockoutSkills,
          pipelineTraceId: pipelineResult.trace.traceId,
          stageTimingsMs: pipelineResult.trace.stageTimingsMs,
        },
      },
      params.tenantId,
    );

    if (this.cvEvalQueue) {
      try {
        await this.cvEvalQueue.add('cv-eval-local', {
          tenantId: params.tenantId,
          applicationId: candidate.applicationId,
          jobId: job.jobId,
          requiredSkills: job.requiredSkills,
          cvText: blindScreen.scrubbedText,
          rubricWeights: {
            detWeight: normalizedRubric.detWeight,
            bm25Weight: normalizedRubric.bm25Weight,
            semanticWeight: normalizedRubric.semanticWeight,
          },
          precomputedEvaluation: {
            detScore: evaluation.scores.detScore,
            bm25Score: evaluation.scores.bm25Score,
            semanticScore: evaluation.scores.semanticScore,
            compositeScore: evaluation.scores.compositeScore,
            rankTier: evaluation.rankTier,
            knockoutPassed: evaluation.knockoutPassed,
          },
        });
      } catch (err) {
        this.logger.warn(
          `BullMQ cv-eval-local enqueue skipped for ${candidate.applicationId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        snapshotId: job.snapshotId,
        action: params.auditAction,
        entityType: 'CandidateApplication',
        entityId: candidate.applicationId,
        summaryEn: `Evaluated candidate ${candidate.applicationId} -> Tier ${evaluation.rankTier} ($0.00 cost)`,
        beforeAfterJson: {
          jobId: job.jobId,
          rankTier: evaluation.rankTier,
          knockoutPassed: evaluation.knockoutPassed,
          compositeScore: evaluation.scores.compositeScore,
          marginalCostUsd: 0,
        },
      },
      params.tenantId,
    );

    return {
      candidate,
      parsedCv,
      blindScreen,
      evaluation,
      traceSeq: trace.traceSeq,
    };
  }

  scrubCvForBlindReview(rawText: string, candidateName?: string): BlindScreenResult {
    return this.pipelineService.scrubCandidatePii(rawText, candidateName);
  }

  validateStageTransition(fromStage: AtsStage, toStage: AtsStage): StageTransitionResult {
    return this.pipelineService.validateStageTransition(fromStage, toStage);
  }

  async transitionCandidateStage(
    applicationId: string,
    tenantId: string,
    actorUserId: string,
    toStage: AtsStage,
    fromStageOverride?: AtsStage,
    reason?: string,
  ): Promise<PersistedStageTransitionResult> {
    const existing = await this.recruitmentRepo.findCandidateById(applicationId, tenantId);
    if (!existing) {
      throw new NotFoundException(`Candidate application ${applicationId} not found.`);
    }

    const currentStage = parseStage(existing.stage);
    if (fromStageOverride && fromStageOverride !== currentStage) {
      throw new ConflictException(
        `Stage mismatch: expected current stage "${fromStageOverride}" but found "${currentStage}".`,
      );
    }

    const check = this.pipelineService.validateStageTransition(currentStage, toStage);
    if (!check.allowed) {
      throw new BadRequestException(check.reason);
    }

    const atomicResult = await this.recruitmentRepo.transitionCandidateStageAtomic({
      tenantId,
      applicationId,
      expectedFromStage: currentStage,
      toStage,
      actorUserId,
      reason: reason ?? null,
    });

    if (atomicResult.outcome === 'NOT_FOUND') {
      throw new NotFoundException(`Candidate application ${applicationId} not found.`);
    }
    if (atomicResult.outcome === 'STAGE_CONFLICT') {
      throw new ConflictException(
        `Concurrent stage modification: expected "${currentStage}" but found "${atomicResult.currentStage}".`,
      );
    }

    return {
      applicationId,
      ...check,
      persisted: true,
      updatedAt: atomicResult.candidate.updatedAt,
    };
  }

  async convertCandidateToEmployee(
    cmd: ConvertCandidateToEmployeeCommand,
  ): Promise<ConvertCandidateToEmployeeResult> {
    const employeeCode = cmd.employeeCode.trim();
    if (!employeeCode) {
      throw new BadRequestException('employeeCode is required.');
    }

    const hireDate = parseIsoDateOrThrow(cmd.hireDate, 'hireDate');

    let validTo: Date | null = null;
    let cumulativeFdcMonths = 0;
    if (cmd.contractType === 'FDC') {
      if (!cmd.validTo || !cmd.validTo.trim()) {
        throw new BadRequestException(
          'validTo date is required when contractType is "FDC".',
        );
      }
      validTo = parseIsoDateOrThrow(cmd.validTo, 'validTo');
      if (validTo.getTime() <= hireDate.getTime()) {
        throw new BadRequestException('FDC validTo date must be after hireDate.');
      }
      cumulativeFdcMonths = Number(
        ((validTo.getTime() - hireDate.getTime()) / (1000 * 60 * 60 * 24 * 30.4375)).toFixed(
          2,
        ),
      );
      if (cumulativeFdcMonths > FDC_STATUTORY_MAX_MONTHS) {
        throw new BadRequestException(
          `FDC contract duration (${cumulativeFdcMonths} months) exceeds the ${FDC_STATUTORY_MAX_MONTHS}-month statutory cap.`,
        );
      }
    } else if (cmd.validTo && cmd.validTo.trim()) {
      validTo = parseIsoDateOrThrow(cmd.validTo, 'validTo');
      if (validTo.getTime() < hireDate.getTime()) {
        throw new BadRequestException('validTo date must be on or after hireDate.');
      }
    }

    const numericSalary = Number(cmd.baseSalary);
    if (!Number.isFinite(numericSalary) || numericSalary <= 0) {
      throw new BadRequestException('baseSalary must be a positive number.');
    }

    const existingCandidate = await this.recruitmentRepo.findCandidateById(
      cmd.applicationId,
      cmd.tenantId,
    );
    if (!existingCandidate) {
      throw new NotFoundException(`Candidate application ${cmd.applicationId} not found.`);
    }
    if (existingCandidate.convertedEmployeeId) {
      throw new ConflictException(
        `Candidate application ${cmd.applicationId} has already been converted to employee ${existingCandidate.convertedEmployeeId}.`,
      );
    }
    if (existingCandidate.stage !== 'HIRED') {
      throw new BadRequestException(
        `Candidate application ${cmd.applicationId} must be in "HIRED" stage before converting to an employee (current stage: "${existingCandidate.stage}").`,
      );
    }

    const job = await this.getJobWithRubric(existingCandidate.jobId, cmd.tenantId);
    const resolvedDepartmentId = cmd.departmentId ?? job.departmentId;

    const storedPii = this.decryptCandidatePiiObject(existingCandidate.candidatePiiEnc);
    const fullNameEn =
      cmd.fullNameEn?.trim() || storedPii.name?.trim() || 'Converted Candidate';
    const fullNameKh =
      cmd.fullNameKh?.trim() ||
      cmd.fullNameEn?.trim() ||
      storedPii.name?.trim() ||
      'បុគ្គលិកថ្មី';

    const rawPhone = cmd.phone?.trim() || storedPii.phone?.trim() || null;
    const rawEmail = cmd.email?.trim() || storedPii.email?.trim() || null;
    const rawNationalId = cmd.nationalId?.trim() || cmd.nationalIdEnc?.trim() || null;

    const encryptField = (val: string | null): string | null => {
      if (!val) return null;
      return this.fieldEncryptionService.isEncrypted(val)
        ? val
        : this.fieldEncryptionService.encrypt(val);
    };

    const phoneEnc = encryptField(rawPhone);
    const emailEnc = encryptField(rawEmail);
    const nationalIdEnc = encryptField(rawNationalId);
    const baseSalaryStr = String(cmd.baseSalary).trim();
    const baseSalaryEnc = this.fieldEncryptionService.isEncrypted(baseSalaryStr)
      ? baseSalaryStr
      : this.fieldEncryptionService.encrypt(baseSalaryStr);

    const handoff = this.pipelineService.buildConversionHandoff(
      cmd.applicationId,
      job.jobId,
      resolvedDepartmentId,
      hireDate.toISOString().slice(0, 10),
    );

    const customFields: Record<string, unknown> = {
      sourceApplicationId: cmd.applicationId,
      sourceJobId: job.jobId,
      ...(phoneEnc ? { phoneEnc } : {}),
      ...(emailEnc ? { emailEnc } : {}),
    };

    return this.recruitmentRepo.convertHiredCandidateToEmployeeAtomic({
      tenantId: cmd.tenantId,
      applicationId: cmd.applicationId,
      actorUserId: cmd.actorUserId,
      employeeCode,
      fullNameEn,
      fullNameKh,
      branchId: cmd.branchId,
      departmentId: resolvedDepartmentId,
      hireDate,
      nationalIdEnc,
      customFields,
      contractType: cmd.contractType,
      payBasis: cmd.payBasis ?? 'MONTHLY_FIXED',
      baseSalaryEnc,
      salaryCurrency: (cmd.salaryCurrency ?? 'USD').trim().toUpperCase() || 'USD',
      validTo,
      cumulativeFdcMonths,
      probationMonths: cmd.probationMonths ?? 3,
      handoffMetadata: { ...handoff },
    });
  }

  async findSemanticTopK(
    jobId: string,
    queryEmbedding: number[],
    topK = 10,
    tenantId: string,
  ): Promise<SemanticCandidateMatch[]> {
    if (
      !Array.isArray(queryEmbedding) ||
      queryEmbedding.length !== OFFLINE_MINILM_CONFIG.dimensions ||
      queryEmbedding.some((v) => typeof v !== 'number' || !Number.isFinite(v))
    ) {
      throw new BadRequestException(
        `queryEmbedding must be an array of ${OFFLINE_MINILM_CONFIG.dimensions} finite numbers.`,
      );
    }
    await this.getJobWithRubric(jobId, tenantId);
    return this.recruitmentRepo.querySemanticTopK(jobId, queryEmbedding, topK, tenantId);
  }

  async semanticQueryByText(
    tenantId: string,
    textQuery: string,
    jobId?: string,
    limit = 10,
  ): Promise<SemanticCandidateMatch[]> {
    const trimmed = textQuery?.trim() ?? '';
    if (!trimmed) {
      throw new BadRequestException('textQuery must be a non-empty string.');
    }
    if (jobId) {
      await this.getJobWithRubric(jobId, tenantId);
    }
    const queryEmbedding = this.hybridScoringService.computeLocalHashEmbedding384(trimmed);
    return this.recruitmentRepo.querySemanticTopK(jobId, queryEmbedding, limit, tenantId);
  }

  async getChannelAnalytics(
    tenantId: string,
    jobId?: string,
  ): Promise<ChannelAnalyticsSummary[]> {
    const rows = await this.recruitmentRepo.listChannelEntries(tenantId, jobId);
    const entries: ChannelApplicationEntry[] = rows.map((row) => ({
      sourceChannel: row.sourceChannel,
      stage: parseStage(row.stage),
    }));
    return this.pipelineService.summarizeChannelAnalytics(entries);
  }

  summarizeChannelAnalytics(
    entries: ChannelApplicationEntry[],
  ): ChannelAnalyticsSummary[] {
    return this.pipelineService.summarizeChannelAnalytics(entries);
  }
}
