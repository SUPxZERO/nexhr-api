import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  EvaluateCandidateOutcome,
  RecruitmentService,
} from '../services/recruitment.service';
import {
  JobWithRubricRecord,
  SemanticCandidateMatch,
} from '../data-access/interfaces/recruitment.repository.interface';
import {
  BlindScreenResult,
  ChannelAnalyticsSummary,
  StageTransitionResult,
} from '../services/sub-modules/job-pipeline-blind-screening.service';
import {
  BlindScreenPreviewDto,
  ChannelAnalyticsRequestDto,
  EvaluateCandidateDto,
  SemanticSearchDto,
  StageTransitionDto,
} from './dto/recruitment.dto';

@ApiTags('recruitment')
@Controller('recruitment')
export class RecruitmentController {
  constructor(private readonly recruitmentService: RecruitmentService) {}

  @Get('jobs/:jobId')
  @ApiOperation({ summary: 'Get job requisition and hybrid scoring rubric (RCT-01)' })
  async getJobWithRubric(
    @Param('jobId') jobId: string,
    @Query('tenantId') tenantId?: string,
  ): Promise<JobWithRubricRecord> {
    return this.recruitmentService.getJobWithRubric(jobId, tenantId);
  }

  @Post('candidates/evaluate')
  @ApiOperation({
    summary: 'Run 100% local zero-cost CV pipeline (OCR + blind screen + hybrid scoring + pgvector)',
  })
  async evaluateCandidate(
    @Body() dto: EvaluateCandidateDto,
  ): Promise<EvaluateCandidateOutcome> {
    return this.recruitmentService.evaluateAndSaveCandidate(dto);
  }

  @Post('candidates/blind-screen')
  @ApiOperation({ summary: 'Preview PII-scrubbed blind-screening output (BR-22)' })
  previewBlindScreen(@Body() dto: BlindScreenPreviewDto): BlindScreenResult {
    return this.recruitmentService.scrubCvForBlindReview(dto.rawText, dto.candidateName);
  }

  @Patch('candidates/:applicationId/stage')
  @ApiOperation({ summary: 'Validate ATS candidate stage transition (RCT-02)' })
  transitionStage(
    @Param('applicationId') applicationId: string,
    @Body() dto: StageTransitionDto,
  ): StageTransitionResult & { applicationId: string } {
    return {
      applicationId,
      ...this.recruitmentService.validateStageTransition(dto.fromStage, dto.toStage),
    };
  }

  @Post('jobs/:jobId/semantic-search')
  @ApiOperation({ summary: 'Query semantic top-K candidates via pgvector(384) HNSW' })
  async semanticSearch(
    @Param('jobId') jobId: string,
    @Body() dto: SemanticSearchDto,
  ): Promise<SemanticCandidateMatch[]> {
    return this.recruitmentService.findSemanticTopK(
      jobId,
      dto.queryEmbedding,
      dto.topK ?? 10,
      dto.tenantId,
    );
  }

  @Post('analytics/channels')
  @ApiOperation({ summary: 'Compute recruitment source channel analytics (RCT-04)' })
  channelAnalytics(@Body() dto: ChannelAnalyticsRequestDto): ChannelAnalyticsSummary[] {
    return this.recruitmentService.summarizeChannelAnalytics(dto.entries);
  }
}
