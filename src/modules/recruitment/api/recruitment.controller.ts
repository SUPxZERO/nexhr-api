import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  AuthenticatedUser,
  CurrentTenant,
  CurrentUser,
} from '../../../common/decorators';
import {
  JobWithRubricRecord,
  SemanticCandidateMatch,
} from '../data-access/interfaces/recruitment.repository.interface';
import {
  CandidateShortlistItem,
  EvaluateCandidateOutcome,
  PersistedStageTransitionResult,
  RecruitmentService,
} from '../services/recruitment.service';
import {
  BlindScreenResult,
  ChannelAnalyticsSummary,
} from '../services/sub-modules/job-pipeline-blind-screening.service';
import {
  BlindScreenPreviewDto,
  ChannelAnalyticsQueryDto,
  CreateJobDto,
  EvaluateCandidateDto,
  ListCandidatesQueryDto,
  ListJobsQueryDto,
  SemanticSearchDto,
  StageTransitionDto,
  UpdateJobDto,
  UploadCandidateBase64Dto,
} from './dto/recruitment.dto';

interface UploadedCvFile {
  originalname: string;
  mimetype: string;
  buffer: Buffer;
  size: number;
}

function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new ForbiddenException('Active tenant context is required for recruitment operations.');
  }
  return tenantId;
}

function requireActor(user?: AuthenticatedUser): string {
  if (!user?.userId) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return user.userId;
}

function parseBlindMode(raw?: string | boolean): boolean {
  if (raw === undefined || raw === null) {
    return true;
  }
  if (typeof raw === 'boolean') {
    return raw;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized !== 'false' && normalized !== '0';
}

@ApiTags('recruitment')
@ApiBearerAuth()
@Controller('recruitment')
export class RecruitmentController {
  constructor(private readonly recruitmentService: RecruitmentService) {}

  @Get('jobs')
  @ApiOperation({ summary: 'List job requisitions for the active tenant' })
  @ApiQuery({ name: 'status', required: false, enum: ['DRAFT', 'OPEN', 'CLOSED'] })
  @ApiResponse({ status: 200, description: 'List of tenant job requisitions.' })
  async listJobs(
    @CurrentTenant() tenantId: string | null,
    @Query() query: ListJobsQueryDto,
  ): Promise<JobWithRubricRecord[]> {
    return this.recruitmentService.listJobs(requireTenant(tenantId), query.status);
  }

  @Post('jobs')
  @ApiOperation({ summary: 'Create a new job requisition with hybrid scoring rubric' })
  @ApiResponse({ status: 201, description: 'Job requisition created and WORM-audited.' })
  async createJob(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: CreateJobDto,
  ): Promise<JobWithRubricRecord> {
    return this.recruitmentService.createJob(requireTenant(tenantId), requireActor(user), dto);
  }

  @Get('jobs/:jobId')
  @ApiOperation({ summary: 'Get job requisition and hybrid scoring rubric (RCT-01)' })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Job requisition and scoring rubric.' })
  @ApiResponse({ status: 404, description: 'Job requisition not found.' })
  async getJobWithRubric(
    @CurrentTenant() tenantId: string | null,
    @Param('jobId') jobId: string,
  ): Promise<JobWithRubricRecord> {
    return this.recruitmentService.getJobWithRubric(jobId, requireTenant(tenantId));
  }

  @Patch('jobs/:jobId')
  @ApiOperation({ summary: 'Update job requisition details or scoring rubric' })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Job requisition updated and WORM-audited.' })
  @ApiResponse({ status: 404, description: 'Job requisition not found.' })
  async updateJob(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId') jobId: string,
    @Body() dto: UpdateJobDto,
  ): Promise<JobWithRubricRecord> {
    return this.recruitmentService.updateJob(
      jobId,
      requireTenant(tenantId),
      requireActor(user),
      dto,
    );
  }

  @Get('jobs/:jobId/candidates')
  @ApiOperation({
    summary: 'List scored candidate shortlist for a job requisition (supports BR-22 blindMode)',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiQuery({ name: 'blindMode', required: false, type: Boolean })
  @ApiResponse({ status: 200, description: 'Scored candidate shortlist.' })
  async listCandidatesForJob(
    @CurrentTenant() tenantId: string | null,
    @Param('jobId') jobId: string,
    @Query() query: ListCandidatesQueryDto,
  ): Promise<CandidateShortlistItem[]> {
    return this.recruitmentService.listCandidatesForJob(
      jobId,
      requireTenant(tenantId),
      parseBlindMode(query.blindMode),
    );
  }

  @Post('jobs/:jobId/candidates/upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }))
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary:
      'Upload CV (multipart or base64 JSON), store in R2, extract text via unpdf/mammoth, score locally ($0.00), encrypt PII, and persist vector + trace',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiResponse({ status: 201, description: 'CV uploaded, parsed, scored, and persisted.' })
  @ApiResponse({ status: 400, description: 'Corrupt file or missing payload.' })
  @ApiResponse({ status: 413, description: 'File exceeds 10 MB size cap.' })
  @ApiResponse({ status: 415, description: 'Unsupported MIME type or file signature.' })
  async uploadCandidateCv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId') jobId: string,
    @UploadedFile() file: UploadedCvFile | undefined,
    @Body() dto: UploadCandidateBase64Dto,
  ): Promise<EvaluateCandidateOutcome> {
    const resolvedTenantId = requireTenant(tenantId);
    const resolvedActorId = requireActor(user);

    let buffer: Buffer;
    let fileName: string;
    let mimeType: string | undefined;

    if (file && file.buffer) {
      buffer = file.buffer;
      fileName = file.originalname || dto.fileName || 'uploaded-cv.pdf';
      mimeType = file.mimetype || dto.mimeType;
    } else if (dto.fileBase64) {
      if (!dto.fileName) {
        throw new BadRequestException('fileName is required when uploading fileBase64 JSON.');
      }
      const cleanedBase64 = dto.fileBase64.replace(/^data:[^;]+;base64,/, '').trim();
      buffer = Buffer.from(cleanedBase64, 'base64');
      fileName = dto.fileName;
      mimeType = dto.mimeType;
    } else {
      throw new BadRequestException(
        'Provide either a multipart "file" upload or JSON "fileBase64" with "fileName".',
      );
    }

    return this.recruitmentService.uploadAndEvaluateCandidate({
      tenantId: resolvedTenantId,
      actorUserId: resolvedActorId,
      jobId,
      fileName,
      mimeType,
      buffer,
      candidateName: dto.candidateName,
      candidateEmail: dto.candidateEmail,
      candidatePhone: dto.candidatePhone,
      sourceChannel: dto.sourceChannel,
      jobDescriptionText: dto.jobDescriptionText,
      yearsSinceRelevantExperience: dto.yearsSinceRelevantExperience,
      educationTier: dto.educationTier,
    });
  }

  @Post('candidates/evaluate')
  @ApiOperation({
    summary: 'Run 100% local zero-cost CV pipeline (OCR + blind screen + hybrid scoring + pgvector)',
  })
  @ApiResponse({ status: 201, description: 'Candidate evaluated and persisted.' })
  async evaluateCandidate(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: EvaluateCandidateDto,
  ): Promise<EvaluateCandidateOutcome> {
    return this.recruitmentService.evaluateAndSaveCandidate({
      ...dto,
      tenantId: requireTenant(tenantId),
      actorUserId: requireActor(user),
    });
  }

  @Post('candidates/blind-screen')
  @ApiOperation({ summary: 'Preview PII-scrubbed blind-screening output (BR-22)' })
  @ApiResponse({ status: 200, description: 'PII-scrubbed text and redaction counts.' })
  previewBlindScreen(@Body() dto: BlindScreenPreviewDto): BlindScreenResult {
    return this.recruitmentService.scrubCvForBlindReview(dto.rawText, dto.candidateName);
  }

  @Patch('candidates/:applicationId/stage')
  @ApiOperation({
    summary: 'Validate and persist ATS candidate stage transition with WORM audit entry (RCT-02)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Stage transition persisted and WORM-audited.' })
  @ApiResponse({ status: 400, description: 'Invalid ATS stage transition.' })
  @ApiResponse({ status: 404, description: 'Candidate application not found.' })
  @ApiResponse({ status: 409, description: 'Optimistic stage mismatch.' })
  async transitionStage(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId') applicationId: string,
    @Body() dto: StageTransitionDto,
  ): Promise<PersistedStageTransitionResult> {
    return this.recruitmentService.transitionCandidateStage(
      applicationId,
      requireTenant(tenantId),
      requireActor(user),
      dto.toStage,
      dto.fromStage,
      dto.reason,
    );
  }

  @Post('jobs/:jobId/semantic-search')
  @ApiOperation({ summary: 'Query semantic top-K candidates via pgvector(384) HNSW' })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Top-K semantic candidate matches.' })
  async semanticSearch(
    @CurrentTenant() tenantId: string | null,
    @Param('jobId') jobId: string,
    @Body() dto: SemanticSearchDto,
  ): Promise<SemanticCandidateMatch[]> {
    return this.recruitmentService.findSemanticTopK(
      jobId,
      dto.queryEmbedding,
      dto.topK ?? 10,
      requireTenant(tenantId),
    );
  }

  @Get('analytics/channels')
  @ApiOperation({ summary: 'Compute recruitment source channel analytics from tenant pipeline (RCT-04)' })
  @ApiQuery({ name: 'jobId', required: false, format: 'uuid' })
  @ApiResponse({ status: 200, description: 'Aggregated channel conversion analytics.' })
  async channelAnalytics(
    @CurrentTenant() tenantId: string | null,
    @Query() query: ChannelAnalyticsQueryDto,
  ): Promise<ChannelAnalyticsSummary[]> {
    return this.recruitmentService.getChannelAnalytics(requireTenant(tenantId), query.jobId);
  }
}
