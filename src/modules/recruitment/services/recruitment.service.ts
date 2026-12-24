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
import type {
  FrozenRuleContext,
  RulePipelineStrategies,
} from '../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import { R2StorageService } from '../../../core/storage/r2-storage.service';

export const CV_EVAL_LOCAL_QUEUE = Symbol('CV_EVAL_LOCAL_QUEUE');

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
    },
    opts?: Record<string, unknown>,
  ): Promise<unknown>;
}
import {
  CreateJobInput,
  IRecruitmentRepository,
  JobWithRubricRecord,
  RECRUITMENT_REPOSITORY,
  RecruitmentJobStatus,
  RecruitmentRankTier,
  SavedCandidateRecord,
  SemanticCandidateMatch,
  UpdateJobInput,
} from '../data-access/interfaces/recruitment.repository.interface';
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
import {
  EducationTier,
  HybridEvaluationResult,
  HybridScoringTaxonomyService,
  normalizeRubricConfig,
} from './sub-modules/hybrid-scoring-taxonomy.service';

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

export interface CandidateShortlistItem {
  applicationId: string;
  jobId: string;
  anonymizedCode: string;
  blindMode: boolean;
  candidate: Record<string, unknown> | null;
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
  createdAt: Date;
  updatedAt: Date;
}

export interface PersistedStageTransitionResult extends StageTransitionResult {
  applicationId: string;
  persisted: boolean;
  updatedAt: Date;
}

function sanitizeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? 'cv-upload.bin';
  const cleaned = base.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 120);
  return cleaned || 'cv-upload.bin';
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
    @Inject(CV_EVAL_LOCAL_QUEUE)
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
    const created = await this.recruitmentRepo.createJob(input, tenantId);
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
    const updated = await this.recruitmentRepo.updateJob(jobId, input, tenantId);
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
        beforeAfterJson: { patch: input },
      },
      tenantId,
    );
    return updated;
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
      let candidate: Record<string, unknown> | null = null;
      if (!blindMode) {
        const decrypted = this.fieldEncryptionService.decrypt(row.candidatePiiEnc);
        try {
          const parsed = JSON.parse(decrypted) as unknown;
          candidate =
            parsed && typeof parsed === 'object'
              ? (parsed as Record<string, unknown>)
              : { raw: decrypted };
        } catch {
          candidate = { raw: decrypted };
        }
      }

      // Knockout failure always forces rankTier 'D'; treat non-null Tier D as knockoutPassed = false
      // when no separate persisted filterVerdict column is available.
      const knockoutPassed = row.rankTier === null ? true : row.rankTier !== 'D';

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
        knockoutPassed,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  async uploadAndEvaluateCandidate(
    cmd: UploadCandidateCommand,
  ): Promise<EvaluateCandidateOutcome> {
    const job = await this.getJobWithRubric(cmd.jobId, cmd.tenantId);

    const parsedCv = await this.parserOcrService.extractTextFromBuffer(
      cmd.buffer,
      cmd.fileName,
      cmd.mimeType,
    );

    const safeFileName = sanitizeFileName(cmd.fileName);
    const cvObjectKey = `tenants/${cmd.tenantId}/recruitment/${cmd.jobId}/${randomUUID()}-${safeFileName}`;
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
    const job = await this.getJobWithRubric(cmd.jobId, cmd.tenantId);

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
      cvObjectKey: cmd.cvObjectKey,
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
        // Retain knockout-rejected records so they are persisted as forced Tier D with trace verdict.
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
          usedOcr: parsedCv.usedOcr,
          marginalCostUsd: 0,
        },
        filterVerdict: evaluation.knockoutPassed ? 'PASS' : 'KNOCKOUT_REJECT',
        rankPosition: null,
        explainJson: {
          tier: evaluation.rankTier,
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

    const updated = await this.recruitmentRepo.updateCandidateStage(
      applicationId,
      toStage,
      tenantId,
    );
    if (!updated) {
      throw new NotFoundException(`Candidate application ${applicationId} not found.`);
    }

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        action: 'RECRUITMENT_STAGE_TRANSITIONED',
        entityType: 'CandidateApplication',
        entityId: applicationId,
        summaryEn: `Moved candidate stage from ${currentStage} to ${toStage}`,
        beforeAfterJson: {
          before: { stage: currentStage },
          after: { stage: toStage },
          reason: reason ?? null,
        },
      },
      tenantId,
    );

    return {
      applicationId,
      ...check,
      persisted: true,
      updatedAt: updated.updatedAt,
    };
  }

  async findSemanticTopK(
    jobId: string,
    queryEmbedding: number[],
    topK = 10,
    tenantId?: string,
  ): Promise<SemanticCandidateMatch[]> {
    return this.recruitmentRepo.querySemanticTopK(jobId, queryEmbedding, topK, tenantId);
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

  summarizeChannelAnalytics(entries: ChannelApplicationEntry[]): ChannelAnalyticsSummary[] {
    return this.pipelineService.summarizeChannelAnalytics(entries);
  }
}
