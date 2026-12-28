import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  PayloadTooLargeException,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiOkResponse,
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
  RequirePermission,
} from '../../../common/decorators';
import {
  type ListEnvelope,
  parseListQuery,
} from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { DynamicRbacEngineService } from '../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import {
  JobWithRubricRecord,
  SemanticCandidateMatch,
} from '../data-access/interfaces/recruitment.repository.interface';
import {
  CandidateShortlistItem,
  ChannelAnalyticsResponse,
  ConvertCandidateToEmployeeResult,
  EvaluateCandidateOutcome,
  PersistedStageTransitionResult,
  RecruitmentService,
} from '../services/recruitment.service';
import { BlindScreenResult } from '../services/sub-modules/job-pipeline-blind-screening.service';
import { LOCAL_CV_PARSER_CONFIG } from '../services/sub-modules/zero-cost-parser-ocr.service';
import {
  BlindScreenPreviewDto,
  BlindScreenResultResponseDto,
  CandidateShortlistListEnvelopeDto,
  ChannelAnalyticsQueryDto,
  ChannelAnalyticsResponseDto,
  ConvertCandidateToEmployeeDto,
  ConvertCandidateToEmployeeResponseDto,
  CreateJobDto,
  EvaluateCandidateDto,
  EvaluateCandidateOutcomeResponseDto,
  JobFacetsQueryDto,
  JobRequisitionsFacetsResponseDto,
  JobWithRubricResponseDto,
  ListCandidatesQueryDto,
  ListJobsQueryDto,
  PersistedStageTransitionResponseDto,
  SemanticCandidateMatchResponseDto,
  SemanticSearchDto,
  SemanticTextQueryDto,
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

const MAX_BASE64_FIELD_BYTES = 15 * 1024 * 1024;

function requireTenant(tenantId: string | null): string {
  const trimmed = tenantId?.trim();
  if (!trimmed) {
    throw new ForbiddenException(
      'Active tenant context is required for recruitment operations.',
    );
  }
  return trimmed;
}

function requireActor(user?: AuthenticatedUser): string {
  const trimmed = user?.userId?.trim();
  if (!trimmed) {
    throw new ForbiddenException('Authenticated user context is required.');
  }
  return trimmed;
}

function clampLimit(raw: number | undefined, fallback: number, max: number): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.max(1, Math.min(max, Math.trunc(raw)));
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
@ApiCookieAuth('cookieAuth')
@ApiResponse({
  status: 401,
  type: ProblemDetailsDto,
  description: 'Authentication required.',
})
@ApiResponse({
  status: 403,
  type: ProblemDetailsDto,
  description: 'Insufficient RBAC permission.',
})
@Controller('recruitment')
export class RecruitmentController {
  constructor(
    private readonly recruitmentService: RecruitmentService,
    @Optional() private readonly dynamicRbac?: DynamicRbacEngineService,
  ) {}

  @Get('jobs')
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({ summary: 'List job requisitions for the active tenant' })
  @ApiQuery({ name: 'status', required: false, enum: ['DRAFT', 'OPEN', 'CLOSED'] })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    type: JobWithRubricResponseDto,
    isArray: true,
    description: 'List of tenant job requisitions.',
  })
  async listJobs(
    @CurrentTenant() tenantId: string | null,
    @Query() query: ListJobsQueryDto,
  ): Promise<JobWithRubricRecord[]> {
    return this.recruitmentService.listJobs(requireTenant(tenantId), {
      ...(query.status !== undefined ? { status: query.status } : {}),
      ...(query.q !== undefined ? { q: query.q } : {}),
      ...(query.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
      ...(query.limit !== undefined
        ? { limit: clampLimit(query.limit, 25, 200) }
        : {}),
    });
  }

  @Post('jobs')
  @RequirePermission('recruitment:jobs:write', 'TENANT')
  @ApiOperation({ summary: 'Create a new job requisition with hybrid scoring rubric' })
  @ApiCreatedResponse({
    type: JobWithRubricResponseDto,
    description: 'Job requisition created and WORM-audited.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid job payload.',
  })
  async createJob(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: CreateJobDto,
  ): Promise<JobWithRubricRecord> {
    return this.recruitmentService.createJob(
      requireTenant(tenantId),
      requireActor(user),
      dto,
    );
  }

  @Get('jobs/facets')
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({
    summary: 'Get live status facet counts for tenant job requisitions',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiOkResponse({
    type: JobRequisitionsFacetsResponseDto,
    description: 'Live job requisition status facet counts.',
  })
  async getJobFacets(
    @CurrentTenant() tenantId: string | null,
    @Query() query: JobFacetsQueryDto,
  ): Promise<{
    status: Array<{ value: 'DRAFT' | 'OPEN' | 'CLOSED'; count: number }>;
    total: number;
  }> {
    return this.recruitmentService.getJobFacets(requireTenant(tenantId), query.q);
  }

  @Get('jobs/:jobId')
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({ summary: 'Get job requisition and hybrid scoring rubric (RCT-01)' })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: JobWithRubricResponseDto,
    description: 'Job requisition and scoring rubric.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async getJobWithRubric(
    @CurrentTenant() tenantId: string | null,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
  ): Promise<JobWithRubricRecord> {
    return this.recruitmentService.getJobWithRubric(jobId, requireTenant(tenantId));
  }

  @Patch('jobs/:jobId')
  @RequirePermission('recruitment:jobs:write', 'TENANT')
  @ApiOperation({ summary: 'Update job requisition details or scoring rubric' })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: JobWithRubricResponseDto,
    description: 'Job requisition updated and WORM-audited.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid update payload.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async updateJob(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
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
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'List scored candidate shortlist for a job requisition (blindMode=false requires recruitment:pii:unmask Sensitive)',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiQuery({ name: 'blindMode', required: false, type: Boolean })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'stage', required: false, type: String })
  @ApiQuery({ name: 'rankTier', required: false, enum: ['A', 'B', 'C', 'D'] })
  @ApiQuery({ name: 'channel', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: ['asc', 'desc'] })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiQuery({ name: 'includeFacets', required: false, type: Boolean })
  @ApiOkResponse({
    type: CandidateShortlistListEnvelopeDto,
    description: 'Paginated scored candidate shortlist with optional facets.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async listCandidatesForJob(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @Query() query: ListCandidatesQueryDto,
  ): Promise<ListEnvelope<CandidateShortlistItem>> {
    const resolvedTenantId = requireTenant(tenantId);
    const blindMode = parseBlindMode(query.blindMode);

    if (!blindMode) {
      const actorUserId = requireActor(user);
      if (!this.dynamicRbac) {
        throw new ForbiddenException(
          'Access denied: recruitment:pii:unmask (Sensitive) check unavailable.',
        );
      }
      const decision = await this.dynamicRbac.evaluatePermission({
        tenantId: resolvedTenantId,
        userId: actorUserId,
        permissionTarget: 'recruitment:pii:unmask',
        requestedScope: 'TENANT',
        fieldSensitivity: 'Sensitive',
      });
      if (!decision.allowed) {
        throw new ForbiddenException(
          `Access denied (${decision.decisionCode}) for recruitment:pii:unmask.`,
        );
      }
    }

    const parsed = parseListQuery(query as unknown as Record<string, unknown>);
    return this.recruitmentService.listCandidatesForJob(jobId, resolvedTenantId, {
      blindMode,
      q: parsed.q,
      stage: query.stage,
      rankTier: query.rankTier,
      channel: query.channel,
      sortBy: parsed.sortBy,
      sortDir: parsed.sortDir,
      cursor: parsed.cursor,
      limit: parsed.limit,
      includeFacets: parsed.includeFacets,
    });
  }

  @Post('jobs/:jobId/candidates/upload')
  @RequirePermission('recruitment:candidates:write', 'TENANT', 'Sensitive')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: LOCAL_CV_PARSER_CONFIG.maxFileSizeBytes,
        fieldSize: MAX_BASE64_FIELD_BYTES,
      },
    }),
  )
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiOperation({
    summary:
      'Upload CV (PDF, DOCX, PNG, JPEG, WebP, TXT, MD), store in R2, extract text via unpdf/mammoth + offline pdftoppm/tesseract.js OCR, score locally ($0.00), encrypt PII, and persist vector + trace',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiCreatedResponse({
    type: EvaluateCandidateOutcomeResponseDto,
    description: 'CV uploaded, parsed, scored, and persisted.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Corrupt file or missing payload.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Job requisition is not OPEN.',
  })
  @ApiResponse({
    status: 413,
    type: ProblemDetailsDto,
    description: 'File exceeds 10 MB size cap.',
  })
  @ApiResponse({
    status: 415,
    type: ProblemDetailsDto,
    description: 'Unsupported MIME type or file signature.',
  })
  async uploadCandidateCv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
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
        throw new BadRequestException(
          'fileName is required when uploading fileBase64 JSON.',
        );
      }
      const cleanedBase64 = dto.fileBase64.replace(/^data:[^;]+;base64,/, '').trim();
      const estimatedBytes = Math.floor((cleanedBase64.length * 3) / 4);
      if (estimatedBytes > LOCAL_CV_PARSER_CONFIG.maxFileSizeBytes + 16) {
        throw new PayloadTooLargeException(
          `Uploaded CV exceeds maximum allowed size of ${LOCAL_CV_PARSER_CONFIG.maxFileSizeBytes} bytes (10 MB).`,
        );
      }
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
  @RequirePermission('recruitment:candidates:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Run 100% local zero-cost CV pipeline (blind screen + hybrid scoring + pgvector)',
  })
  @ApiCreatedResponse({
    type: EvaluateCandidateOutcomeResponseDto,
    description: 'Candidate evaluated and persisted.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid evaluation input or cross-tenant cvObjectKey.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Job requisition is not OPEN.',
  })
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
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({ summary: 'Preview PII-scrubbed blind-screening output (BR-22)' })
  @ApiOkResponse({
    type: BlindScreenResultResponseDto,
    description: 'PII-scrubbed text and redaction counts.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid blind-screen input.',
  })
  previewBlindScreen(@Body() dto: BlindScreenPreviewDto): BlindScreenResult {
    return this.recruitmentService.scrubCvForBlindReview(
      dto.rawText,
      dto.candidateName,
    );
  }

  @Patch('candidates/:applicationId/stage')
  @RequirePermission('recruitment:candidates:write', 'TENANT')
  @ApiOperation({
    summary:
      'Atomically validate and persist ATS candidate stage transition with WORM audit entry (RCT-02)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiOkResponse({
    type: PersistedStageTransitionResponseDto,
    description: 'Stage transition persisted and WORM-audited.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid ATS stage transition.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Optimistic stage mismatch.',
  })
  async transitionStage(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new ParseUUIDPipe()) applicationId: string,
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

  @Post('candidates/:applicationId/convert-to-employee')
  @RequirePermission('recruitment:candidates:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Atomically convert a HIRED candidate into a Core HR Employee + RUNNING EmploymentContract with auto-close headcount check and WORM audit (RCT-03)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiCreatedResponse({
    type: ConvertCandidateToEmployeeResponseDto,
    description: 'Hired candidate converted to Core HR Employee and EmploymentContract.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid conversion payload or candidate is not in HIRED stage.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application or job requisition not found.',
  })
  @ApiResponse({
    status: 409,
    type: ProblemDetailsDto,
    description: 'Candidate already converted or duplicate employeeCode.',
  })
  async convertCandidateToEmployee(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new ParseUUIDPipe()) applicationId: string,
    @Body() dto: ConvertCandidateToEmployeeDto,
  ): Promise<ConvertCandidateToEmployeeResult> {
    return this.recruitmentService.convertCandidateToEmployee({
      ...dto,
      tenantId: requireTenant(tenantId),
      actorUserId: requireActor(user),
      applicationId,
    });
  }

  @Post('candidates/semantic-query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Query semantic top-K candidates from bilingual EN/KM text using canonical server-side 384d embedding + pgvector HNSW iterative scan',
  })
  @ApiOkResponse({
    type: SemanticCandidateMatchResponseDto,
    isArray: true,
    description: 'Top-K semantic candidate matches.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid semantic query payload.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async semanticQuery(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: SemanticTextQueryDto,
  ): Promise<SemanticCandidateMatch[]> {
    return this.recruitmentService.semanticQueryByText(
      requireTenant(tenantId),
      dto.textQuery,
      dto.jobId,
      clampLimit(dto.limit, 10, 100),
    );
  }

  @Post('jobs/:jobId/semantic-search')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary: 'Query semantic top-K candidates for a job via pgvector(384) HNSW',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: SemanticCandidateMatchResponseDto,
    isArray: true,
    description: 'Top-K semantic candidate matches.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid 384-dim query embedding.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async semanticSearch(
    @CurrentTenant() tenantId: string | null,
    @Param('jobId', new ParseUUIDPipe()) jobId: string,
    @Body() dto: SemanticSearchDto,
  ): Promise<SemanticCandidateMatch[]> {
    return this.recruitmentService.findSemanticTopK(
      jobId,
      dto.queryEmbedding,
      clampLimit(dto.topK, 10, 100),
      requireTenant(tenantId),
    );
  }

  @Get('analytics/channels')
  @RequirePermission('recruitment:analytics:read', 'TENANT')
  @ApiOperation({
    summary:
      'Compute recruitment source channel analytics and job status KPI counts from tenant pipeline (RCT-04)',
  })
  @ApiQuery({ name: 'jobId', required: false, format: 'uuid' })
  @ApiOkResponse({
    type: ChannelAnalyticsResponseDto,
    description: 'Aggregated channel conversion analytics and job status counts.',
  })
  async channelAnalytics(
    @CurrentTenant() tenantId: string | null,
    @Query() query: ChannelAnalyticsQueryDto,
  ): Promise<ChannelAnalyticsResponse> {
    return this.recruitmentService.getChannelAnalytics(
      requireTenant(tenantId),
      query.jobId,
    );
  }
}
