import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  IRecruitmentRepository,
  JobWithRubricRecord,
  RECRUITMENT_REPOSITORY,
  SavedCandidateRecord,
  SemanticCandidateMatch,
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
} from './sub-modules/hybrid-scoring-taxonomy.service';

export interface EvaluateCandidateCommand {
  tenantId: string;
  jobId: string;
  candidateName?: string;
  candidatePiiEnc: string;
  sourceChannel?: string;
  cvObjectKey: string;
  fileName: string;
  extractedText: string;
  pageCount?: number;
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

@Injectable()
export class RecruitmentService {
  constructor(
    @Inject(RECRUITMENT_REPOSITORY)
    private readonly recruitmentRepo: IRecruitmentRepository,
    private readonly pipelineService: JobPipelineBlindScreeningService,
    private readonly parserOcrService: ZeroCostParserOcrService,
    private readonly hybridScoringService: HybridScoringTaxonomyService,
  ) {}

  async getJobWithRubric(jobId: string, tenantId?: string): Promise<JobWithRubricRecord> {
    const job = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!job) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }
    return job;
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

    const blindScreen = this.pipelineService.scrubCandidatePii(
      parsedCv.rawText,
      cmd.candidateName,
    );

    const evaluation = this.hybridScoringService.evaluateCandidate({
      cvText: blindScreen.scrubbedText,
      requiredSkills: job.requiredSkills,
      jobDescriptionText: cmd.jobDescriptionText ?? job.jobTitle,
      rubric: job.rubricWeights,
      yearsSinceRelevantExperience: cmd.yearsSinceRelevantExperience,
      educationTier: cmd.educationTier,
    });

    const candidate = await this.recruitmentRepo.saveCandidateAndParsedCv(
      {
        tenantId: cmd.tenantId,
        jobId: cmd.jobId,
        candidatePiiEnc: cmd.candidatePiiEnc,
        sourceChannel: cmd.sourceChannel ?? 'DIRECT',
        cvObjectKey: cmd.cvObjectKey,
        detScore: evaluation.scores.detScore,
        bm25Score: evaluation.scores.bm25Score,
        semanticScore: evaluation.scores.semanticScore,
        compositeScore: evaluation.scores.compositeScore,
        rankTier: evaluation.rankTier,
        stage: 'SCREENING',
      },
      cmd.tenantId,
    );

    await this.recruitmentRepo.upsertCvVectorPgvector(
      candidate.applicationId,
      evaluation.cvEmbedding,
      cmd.tenantId,
    );

    const trace = await this.recruitmentRepo.saveEvaluationTrace(
      {
        snapshotId: job.snapshotId,
        tenantId: cmd.tenantId,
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
        },
      },
      cmd.tenantId,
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

  async findSemanticTopK(
    jobId: string,
    queryEmbedding: number[],
    topK = 10,
    tenantId?: string,
  ): Promise<SemanticCandidateMatch[]> {
    return this.recruitmentRepo.querySemanticTopK(jobId, queryEmbedding, topK, tenantId);
  }

  summarizeChannelAnalytics(entries: ChannelApplicationEntry[]): ChannelAnalyticsSummary[] {
    return this.pipelineService.summarizeChannelAnalytics(entries);
  }
}
