import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Patch,
  PayloadTooLargeException,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  UploadedFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor, FilesInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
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
import { Action } from '../../../common/decorators/action.decorator';
import { BulkActionResponseDto } from '../../../common/dto/bulk-action.dto';
import {
  type ListEnvelope,
  parseListQuery,
} from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import type { RbacContext } from '../../../common/guards/rbac.guard';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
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
import { RecruitmentIntelligenceOrchestratorService } from '../services/sub-modules/recruitment-intelligence-orchestrator.service';
import { LOCAL_CV_PARSER_CONFIG } from '../services/sub-modules/zero-cost-parser-ocr.service';
import {
  AggregatedScorecardsResponseDto,
  BatchUploadCandidatesBodyDto,
  BatchUploadCandidatesMultipartDto,
  BatchUploadCandidatesResponseDto,
  BlindModeQueryDto,
  CandidateCvPreviewResponseDto,
  CandidateIntelligenceDossierResponseDto,
  CandidateTracesResponseDto,
  CompareCandidatesDto,
  CompareCandidatesResponseDto,
  CriteriaMatrixResponseDto,
  DeleteSkillGraphEdgeResponseDto,
  GenerateOfferLetterPdfDto,
  InterviewGuideQueryDto,
  InterviewGuideResponseDto,
  NaturalLanguageSearchDto,
  NaturalLanguageSearchResponseDto,
  OfferCostSimulationResponseDto,
  OverrideCriterionDto,
  RediscoverTalentDto,
  RequestBlindUnmaskDto,
  RequestBlindUnmaskResponseDto,
  RescoreJobDto,
  RescoreJobResponseDto,
  RubricSimulationResponseDto,
  SimulateOfferCostDto,
  SimulateRubricDto,
  SkillGraphEdgeResponseDto,
  SkillGraphQueryDto,
  SkillGraphResponseDto,
  StoredOfferLetterPdfResponseDto,
  TalentRediscoveryResponseDto,
  TelegramApplyLinkQueryDto,
  TelegramApplyLinkResponseDto,
  UpsertInterviewScorecardDto,
  UpsertSkillGraphEdgeDto,
} from './dto/recruitment-intelligence.dto';
import {
  ATS_STAGES,
  BlindScreenPreviewDto,
  BlindScreenResultResponseDto,
  BulkStageCandidatesDto,
  CANDIDATE_SORT_FIELDS,
  CandidateShortlistListEnvelopeDto,
  ChannelAnalyticsQueryDto,
  ChannelAnalyticsResponseDto,
  ConvertCandidateToEmployeeDto,
  ConvertCandidateToEmployeeResponseDto,
  CreateJobDto,
  EvaluateCandidateDto,
  EvaluateCandidateOutcomeResponseDto,
  ExportCandidatesQueryDto,
  ExportJobsQueryDto,
  JOB_SORT_FIELDS,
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

export interface RecruitmentRequestLike {
  user?: AuthenticatedUser;
  rbacContext?: Partial<RbacContext>;
}

const MAX_BASE64_FIELD_BYTES = 15 * 1024 * 1024;
const VALID_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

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
    @Optional()
    private readonly intelligenceOrchestrator?: RecruitmentIntelligenceOrchestratorService,
  ) {}

  private requireOrchestrator(): RecruitmentIntelligenceOrchestratorService {
    if (!this.intelligenceOrchestrator) {
      throw new ServiceUnavailableException(
        'RecruitmentIntelligenceOrchestratorService is not available.',
      );
    }
    return this.intelligenceOrchestrator;
  }

  private async resolveBlindAccess(
    tenantId: string,
    user: AuthenticatedUser | undefined,
    req: RecruitmentRequestLike | undefined,
    rawBlindMode?: string | boolean,
  ): Promise<{ blindMode: boolean; hasPiiUnmask: boolean }> {
    const blindMode = parseBlindMode(rawBlindMode);
    let hasPiiUnmask = req?.rbacContext?.hasPiiUnmask === true;
    if (!blindMode) {
      const clearance = await this.resolvePiiUnmaskClearance(
        tenantId,
        user,
        req,
        true,
      );
      if (!clearance.allowed) {
        throw new ForbiddenException(
          `Access denied (${clearance.decisionCode}) for recruitment:pii:unmask.`,
        );
      }
      hasPiiUnmask = true;
    }
    return { blindMode, hasPiiUnmask };
  }

  /**
   * Resolves ADM-15 `recruitment:pii:unmask` (Sensitive) clearance.
   * When `req.rbacContext` is populated by `RbacGuard`, honors `rbacContext.hasPiiUnmask === true`
   * strictly (fail closed). Falls back to `DynamicRbacEngineService` only when `rbacContext` is absent.
   */
  private async resolvePiiUnmaskClearance(
    tenantId: string,
    user: AuthenticatedUser | undefined,
    req: RecruitmentRequestLike | undefined,
    requireActorContext: boolean,
  ): Promise<{ allowed: boolean; decisionCode: string }> {
    if (req?.rbacContext !== undefined) {
      const allowed = req.rbacContext.hasPiiUnmask === true;
      return {
        allowed,
        decisionCode: allowed
          ? 'ALLOW_RBAC_CONTEXT'
          : 'DENY_NO_PII_UNMASK_GRANT',
      };
    }

    const actorUserId = requireActorContext
      ? requireActor(user)
      : user?.userId?.trim();
    if (!actorUserId || !this.dynamicRbac) {
      return {
        allowed: false,
        decisionCode: 'DENY_RBAC_UNAVAILABLE',
      };
    }

    const decision = await this.dynamicRbac.evaluatePermission({
      tenantId,
      userId: actorUserId,
      permissionTarget: 'recruitment:pii:unmask',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });

    return {
      allowed: Boolean(decision?.allowed),
      decisionCode: decision?.decisionCode ?? 'DENY_NO_GRANT',
    };
  }

  @Get('jobs')
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({ summary: 'List job requisitions for the active tenant' })
  @ApiQuery({ name: 'status', required: false, enum: ['DRAFT', 'OPEN', 'CLOSED'] })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, enum: JOB_SORT_FIELDS, type: String })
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
  @Action('recruitment.jobs.write')
  @ApiOperation({
    summary:
      'Create a new job requisition with hybrid scoring rubric, job description, custom fields, 384d embedding, and optional default onboarding RBAC role',
  })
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

  @Get('jobs/export')
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({
    summary:
      'Export filtered tenant job requisitions as styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv)',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'format', required: false, enum: [...SPREADSHEET_FORMATS] })
  @ApiQuery({ name: 'status', required: false, enum: ['DRAFT', 'OPEN', 'CLOSED'] })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, enum: JOB_SORT_FIELDS, type: String })
  @ApiQuery({ name: 'sortDir', required: false, enum: ['asc', 'desc'] })
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx) or UTF-8 BOM CSV export of filtered tenant job requisitions.',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid format, filter parameters, or export row limit exceeded.',
  })
  async exportJobs(
    @CurrentTenant() tenantId: string | null,
    @Query() query: ExportJobsQueryDto,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenant(tenantId);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');
    const filter = {
      ...(query?.status !== undefined ? { status: query.status } : {}),
      ...(query?.q !== undefined ? { q: query.q } : {}),
      ...(query?.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query?.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
    };

    if (format === 'xlsx') {
      const xlsxBuffer = await this.recruitmentService.exportJobsXlsx(
        resolvedTenantId,
        filter,
      );
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: 'nexhr-recruitment-jobs',
        xlsxBuffer,
      });
      return;
    }

    const csvText = await this.recruitmentService.exportJobsCsv(
      resolvedTenantId,
      filter,
    );
    sendSpreadsheetResponse(res, {
      format: 'csv',
      filenameBase: 'nexhr-recruitment-jobs',
      csvText,
    });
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
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
  ): Promise<JobWithRubricRecord> {
    return this.recruitmentService.getJobWithRubric(jobId, requireTenant(tenantId));
  }

  @Patch('jobs/:jobId')
  @Action('recruitment.jobs.write')
  @ApiOperation({
    summary:
      'Update job requisition details, scoring rubric, optimistic version, 384d embedding, or default onboarding RBAC role',
  })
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
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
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
  @ApiQuery({ name: 'stage', required: false, enum: ATS_STAGES, type: String })
  @ApiQuery({ name: 'rankTier', required: false, enum: ['A', 'B', 'C', 'D'] })
  @ApiQuery({ name: 'channel', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: CANDIDATE_SORT_FIELDS,
    type: String,
  })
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
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Query() query: ListCandidatesQueryDto,
    @Req() req?: RecruitmentRequestLike,
  ): Promise<ListEnvelope<CandidateShortlistItem>> {
    const resolvedTenantId = requireTenant(tenantId);
    const { blindMode, hasPiiUnmask } = await this.resolveBlindAccess(
      resolvedTenantId,
      user,
      req,
      query.blindMode,
    );

    const parsed = parseListQuery(query as unknown as Record<string, unknown>);
    return this.recruitmentService.listCandidatesForJob(jobId, resolvedTenantId, {
      blindMode,
      hasPiiUnmask,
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

  @Get('jobs/:jobId/candidates/export')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Export scored candidates for a job requisition as blind-mode-safe styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'format', required: false, enum: [...SPREADSHEET_FORMATS] })
  @ApiQuery({ name: 'blindMode', required: false, type: Boolean })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'stage', required: false, enum: ATS_STAGES, type: String })
  @ApiQuery({ name: 'rankTier', required: false, enum: ['A', 'B', 'C', 'D'] })
  @ApiQuery({ name: 'channel', required: false, type: String })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    enum: CANDIDATE_SORT_FIELDS,
    type: String,
  })
  @ApiQuery({ name: 'sortDir', required: false, enum: ['asc', 'desc'] })
  @ApiOkResponse({
    description:
      'Blind-mode-safe styled Excel (.xlsx) or UTF-8 BOM CSV export of job candidates (masks candidateName/email/phone to anonymized blind code whenever blindMode=true or caller lacks recruitment:pii:unmask Sensitive).',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid jobId, format, filter parameters, or export row limit exceeded.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async exportCandidatesForJob(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Query() query: ExportCandidatesQueryDto,
    @Res() res: SpreadsheetHttpResponseLike,
    @Req() req?: RecruitmentRequestLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenant(tenantId);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');
    const requestedBlindMode = parseBlindMode(query?.blindMode);

    let hasPiiUnmask = false;
    if (!requestedBlindMode) {
      const clearance = await this.resolvePiiUnmaskClearance(
        resolvedTenantId,
        user,
        req,
        false,
      );
      hasPiiUnmask = clearance.allowed;
    }

    const exportOptions = {
      blindMode: requestedBlindMode,
      hasPiiUnmask,
      ...(query?.q !== undefined ? { q: query.q } : {}),
      ...(query?.stage !== undefined ? { stage: query.stage } : {}),
      ...(query?.rankTier !== undefined ? { rankTier: query.rankTier } : {}),
      ...(query?.channel !== undefined ? { channel: query.channel } : {}),
      ...(query?.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query?.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
    };

    if (format === 'xlsx') {
      const xlsxBuffer = await this.recruitmentService.exportCandidatesXlsx(
        jobId,
        resolvedTenantId,
        exportOptions,
      );
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: 'nexhr-recruitment-candidates',
        xlsxBuffer,
      });
      return;
    }

    const csvText = await this.recruitmentService.exportCandidatesCsv(
      jobId,
      resolvedTenantId,
      exportOptions,
    );
    sendSpreadsheetResponse(res, {
      format: 'csv',
      filenameBase: 'nexhr-recruitment-candidates',
      csvText,
    });
  }

  @Post('jobs/:jobId/candidates/bulk-stage')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:candidates:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Bulk transition up to 200 candidate applications for a job requisition with per-item tenant/job ownership, ATS FSM enforcement, and WORM audit (CANDIDATES_BULK_STAGE_UPDATED)',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: BulkActionResponseDto,
    description: 'Per-candidate bulk stage transition summary.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid jobId, duplicate/malformed candidate UUIDs, or invalid targetStage.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async bulkTransitionCandidateStages(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Body() dto: BulkStageCandidatesDto,
  ): Promise<BulkActionResponseDto> {
    return this.recruitmentService.bulkTransitionCandidateStages({
      tenantId: requireTenant(tenantId),
      actorUserId: requireActor(user),
      jobId,
      ids: dto.ids,
      targetStage: dto.targetStage,
      reason: dto.reason,
      ...(dto.reasonCode !== undefined ? { reasonCode: dto.reasonCode } : {}),
    });
  }

  @Post('jobs/:jobId/candidates/batch-upload')
  @Action('recruitment.candidates.upload')
  @UseInterceptors(
    FilesInterceptor('files', 25, {
      limits: {
        fileSize: LOCAL_CV_PARSER_CONFIG.maxFileSizeBytes,
        files: 25,
      },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({ type: BatchUploadCandidatesMultipartDto })
  @ApiOperation({
    summary:
      'Batch upload up to 25 candidate CVs (PDF/DOCX/image/text) for local Glass-Box evaluation or async cv-eval-local queue processing',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiCreatedResponse({
    type: BatchUploadCandidatesResponseDto,
    description: 'Per-file batch CV upload & evaluation summary.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'No files provided or exceeds 25-file batch cap.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async batchUploadCandidates(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @UploadedFiles() files: UploadedCvFile[] | undefined,
    @Body() dto: BatchUploadCandidatesBodyDto,
  ) {
    return this.requireOrchestrator().batchUploadCandidates({
      tenantId: requireTenant(tenantId),
      actorUserId: requireActor(user),
      jobId,
      files: files ?? [],
      sourceChannel: dto?.sourceChannel,
      asyncMode: dto?.asyncMode,
    });
  }

  @Post('jobs/:jobId/candidates/compare')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Blind-safe 2-to-4 candidate side-by-side comparison matrix across criteria verdicts, authenticity trust, and scores',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: CompareCandidatesResponseDto,
    description: 'Side-by-side candidate comparison matrix.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Requires 2-4 distinct candidate UUIDs belonging to the job.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async compareCandidates(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Body() dto: CompareCandidatesDto,
    @Req() req?: RecruitmentRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const blindAccess = await this.resolveBlindAccess(
      resolvedTenantId,
      user,
      req,
      dto.blindMode,
    );
    return this.requireOrchestrator().compareJobCandidates(
      resolvedTenantId,
      jobId,
      dto.applicationIds,
      blindAccess,
    );
  }

  @Post('jobs/:jobId/simulate-rubric')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({
    summary:
      'Sub-15ms LineUp What-If rubric weight, knockout, min-experience, and tier-cutoff simulation for a job requisition',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: RubricSimulationResponseDto,
    description: 'Live What-If rank deltas, tier migrations, and impact metrics.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async simulateRubric(
    @CurrentTenant() tenantId: string | null,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Body() dto: SimulateRubricDto,
  ) {
    return this.requireOrchestrator().simulateJobRubric(
      requireTenant(tenantId),
      jobId,
      dto,
    );
  }

  @Post('jobs/:jobId/rescore')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:jobs:write', 'TENANT')
  @ApiOperation({
    summary:
      'Batch re-score all candidates for a job requisition under the latest rubric/snapshot while preserving manual HR stages',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: RescoreJobResponseDto,
    description: 'Job re-score execution summary.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async rescoreJob(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Body() dto: RescoreJobDto,
  ) {
    return this.requireOrchestrator().rescoreJobCandidates(
      requireTenant(tenantId),
      jobId,
      requireActor(user),
      { asyncMode: dto?.asyncMode },
    );
  }

  @Post('jobs/:jobId/rediscover')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Cross-job Silver-Medalist Talent Rediscovery via pgvector HNSW + bilingual BM25+ Reciprocal Rank Fusion (k=60)',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiOkResponse({
    type: TalentRediscoveryResponseDto,
    description: 'Top rediscovered past applicants from other jobs.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async rediscoverTalent(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Body() dto: RediscoverTalentDto,
    @Req() req?: RecruitmentRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const blindAccess = await this.resolveBlindAccess(
      resolvedTenantId,
      user,
      req,
      dto?.blindMode,
    );
    return this.requireOrchestrator().rediscoverTalentForJob(
      resolvedTenantId,
      jobId,
      {
        topK: dto?.topK,
        minScore: dto?.minScore,
        ...blindAccess,
      },
    );
  }

  @Get('jobs/:jobId/telegram-apply-link')
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({
    summary:
      'Generate Telegram Bot CV Drop-In deep-link and QR code payload for a job requisition',
  })
  @ApiParam({ name: 'jobId', format: 'uuid' })
  @ApiQuery({ name: 'botUsername', required: false, type: String })
  @ApiOkResponse({
    type: TelegramApplyLinkResponseDto,
    description: 'Telegram deep-link URL and QR payload.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Job requisition not found.',
  })
  async getTelegramApplyLink(
    @CurrentTenant() tenantId: string | null,
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Query() query: TelegramApplyLinkQueryDto,
  ) {
    return this.requireOrchestrator().getTelegramApplyLink(
      requireTenant(tenantId),
      jobId,
      query?.botUsername,
    );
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
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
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
      const cleanedBase64 = dto.fileBase64
        .replace(/^data:[^;]+;base64,/, '')
        .replace(/\s+/g, '');
      if (!cleanedBase64 || !VALID_BASE64_RE.test(cleanedBase64)) {
        throw new BadRequestException(
          'Invalid fileBase64 payload: must be valid base64-encoded content.',
        );
      }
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

  @Post('candidates/nl-search')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Unified Bilingual EN/KM Natural-Language + Hybrid RRF Candidate Search returning parsed filter pills and reranked candidates',
  })
  @ApiOkResponse({
    type: NaturalLanguageSearchResponseDto,
    description: 'Parsed NL query filter pills and top reranked candidates.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Empty or invalid natural-language search query.',
  })
  async naturalLanguageSearch(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: NaturalLanguageSearchDto,
    @Req() req?: RecruitmentRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const blindAccess = await this.resolveBlindAccess(
      resolvedTenantId,
      user,
      req,
      dto.blindMode,
    );
    return this.requireOrchestrator().naturalLanguageSearch(resolvedTenantId, {
      query: dto.query,
      jobId: dto.jobId,
      limit: clampLimit(dto.limit, 15, 50),
      ...blindAccess,
    });
  }

  @Get('candidates/:applicationId')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Get full Glass-Box Candidate Intelligence Dossier (scores, parsed CV, evidence spans, PII redaction boxes, authenticity shield, criteria matrix, executive digest, stage timeline)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiQuery({ name: 'blindMode', required: false, type: Boolean })
  @ApiOkResponse({
    type: CandidateIntelligenceDossierResponseDto,
    description: 'Full Glass-Box Candidate Intelligence Dossier.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async getCandidateDossier(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Query() query: BlindModeQueryDto,
    @Req() req?: RecruitmentRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const blindAccess = await this.resolveBlindAccess(
      resolvedTenantId,
      user,
      req,
      query?.blindMode,
    );
    return this.requireOrchestrator().getCandidateDossier(
      resolvedTenantId,
      applicationId,
      blindAccess,
    );
  }

  @Get('candidates/:applicationId/trace')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Inspect persisted RuleExecutionTrace records and KnowledgeRuleSnapshot SHA-256 cryptographic proof for a candidate evaluation',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiOkResponse({
    type: CandidateTracesResponseDto,
    description: 'Rule execution traces and snapshot cryptographic hash.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async getCandidateTraces(
    @CurrentTenant() tenantId: string | null,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
  ) {
    return this.requireOrchestrator().getCandidateTraces(
      requireTenant(tenantId),
      applicationId,
    );
  }

  @Get('candidates/:applicationId/cv')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Get blind-safe CV preview payload (scrubbed text, sections, PDF evidence span bboxes, PII redaction boxes, and presigned R2 URL ONLY when unmasked)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiQuery({ name: 'blindMode', required: false, type: Boolean })
  @ApiOkResponse({
    type: CandidateCvPreviewResponseDto,
    description: 'Blind-safe CV preview payload.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async getCandidateCvPreview(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Query() query: BlindModeQueryDto,
    @Req() req?: RecruitmentRequestLike,
  ) {
    const resolvedTenantId = requireTenant(tenantId);
    const blindAccess = await this.resolveBlindAccess(
      resolvedTenantId,
      user,
      req,
      query?.blindMode,
    );
    return this.requireOrchestrator().getCandidateCvPreview(
      resolvedTenantId,
      applicationId,
      blindAccess,
    );
  }

  @Get('candidates/:applicationId/cv/download')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Stream unmasked original candidate CV over authenticated HTTP (requires blindMode=false and recruitment:pii:unmask Sensitive clearance)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiQuery({ name: 'blindMode', required: false, type: Boolean })
  @ApiProduces('application/pdf', 'application/octet-stream')
  @ApiResponse({ status: 200, description: 'Unmasked original CV file stream.' })
  @ApiResponse({ status: 403, type: ProblemDetailsDto, description: 'Blind mode or missing recruitment:pii:unmask clearance.' })
  @ApiResponse({ status: 404, type: ProblemDetailsDto, description: 'Candidate application or CV file not found.' })
  async downloadCandidateCv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Query() query: BlindModeQueryDto,
    @Res() res: {
      setHeader(name: string, value: string): unknown;
      status(code: number): { send(body: Buffer): unknown };
    },
    @Req() req?: RecruitmentRequestLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenant(tenantId);
    const blindAccess = await this.resolveBlindAccess(
      resolvedTenantId,
      user,
      req,
      query?.blindMode,
    );
    const file = await this.requireOrchestrator().downloadCandidateCv(
      resolvedTenantId,
      applicationId,
      blindAccess,
    );
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(HttpStatus.OK).send(file.buffer);
  }

  @Patch('candidates/:applicationId/criteria/:criterionKey')
  @RequirePermission('recruitment:candidates:write', 'TENANT')
  @ApiOperation({
    summary:
      'Audited human recruiter override of a single candidate criterion verdict (MEETS | DOES_NOT_MEET | UNDECIDED) with WORM audit entry',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiParam({ name: 'criterionKey', type: String })
  @ApiOkResponse({
    type: CriteriaMatrixResponseDto,
    description: 'Updated criteria matrix with audited override metadata.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid criterionKey or override payload.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async overrideCandidateCriterion(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Param('criterionKey') criterionKey: string,
    @Body() dto: OverrideCriterionDto,
  ) {
    const trimmedKey = criterionKey?.trim();
    if (!trimmedKey || trimmedKey.length > 200) {
      throw new BadRequestException('criterionKey must be a non-empty string.');
    }
    return this.requireOrchestrator().overrideCandidateCriterion({
      tenantId: requireTenant(tenantId),
      applicationId,
      criterionKey: trimmedKey,
      actorUserId: requireActor(user),
      verdict: dto.verdict,
      reason: dto.reason,
    });
  }

  @Get('candidates/:applicationId/interview-guide')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Generate 100% local gap-driven bilingual EN/KM interview question cards plus Cambodian holiday-safe interview time slots',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiQuery({ name: 'branchId', required: false, format: 'uuid' })
  @ApiQuery({ name: 'startDate', required: false, type: String })
  @ApiQuery({ name: 'daysAhead', required: false, type: Number })
  @ApiOkResponse({
    type: InterviewGuideResponseDto,
    description: 'Gap-driven bilingual interview guide and holiday-safe slots.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async getCandidateInterviewGuide(
    @CurrentTenant() tenantId: string | null,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Query() query: InterviewGuideQueryDto,
  ) {
    return this.requireOrchestrator().getCandidateInterviewGuide(
      requireTenant(tenantId),
      applicationId,
      {
        branchId: query?.branchId,
        startDate: query?.startDate,
        daysAhead: query?.daysAhead,
      },
    );
  }

  @Get('candidates/:applicationId/scorecards')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'List blind-calibrated multi-interviewer scorecards (hides peer ratings until the viewer submits their own scorecard)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiOkResponse({
    type: AggregatedScorecardsResponseDto,
    description: 'Blind-calibrated aggregated interview scorecards.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async listCandidateScorecards(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
  ) {
    return this.requireOrchestrator().listCandidateScorecards(
      requireTenant(tenantId),
      applicationId,
      requireActor(user),
      false,
    );
  }

  @Post('candidates/:applicationId/scorecards')
  @RequirePermission('recruitment:candidates:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Create or update the authenticated interviewer scorecard for a candidate and unlock peer calibration view on submit',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiCreatedResponse({
    type: AggregatedScorecardsResponseDto,
    description: 'Updated blind-calibrated interview scorecards.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async upsertCandidateScorecard(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Body() dto: UpsertInterviewScorecardDto,
  ) {
    return this.requireOrchestrator().upsertCandidateScorecard(
      requireTenant(tenantId),
      applicationId,
      requireActor(user),
      dto,
      false,
    );
  }

  @Post('candidates/:applicationId/offer-letter/pdf')
  @RequirePermission('recruitment:candidates:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Compile 1-click bilingual EN/KM Typst Offer Letter PDF, store in R2 with SHA-256 checksum, update candidate offer metadata, and return presigned download URL',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiCreatedResponse({
    type: StoredOfferLetterPdfResponseDto,
    description: 'Stored bilingual Typst offer letter PDF metadata and presigned URL.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async generateOfferLetterPdf(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Body() dto: GenerateOfferLetterPdfDto,
  ) {
    return this.requireOrchestrator().generateOfferLetterPdf({
      tenantId: requireTenant(tenantId),
      applicationId,
      actorUserId: requireActor(user),
      contractType: dto.contractType,
      baseSalaryUsd: dto.baseSalaryUsd,
      salaryCurrency: dto.salaryCurrency,
      startDate: dto.startDate,
      validTo: dto.validTo,
      probationMonths: dto.probationMonths,
      candidateFullNameEn: dto.candidateFullNameEn,
      candidateFullNameKh: dto.candidateFullNameKh,
      branchId: dto.branchId,
    });
  }

  @Get('candidates/:applicationId/offer-letter/pdf/download')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Stream generated bilingual EN/KM Offer Letter PDF over authenticated HTTP (used directly when local-r2 fallback is active)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiProduces('application/pdf')
  @ApiResponse({ status: 200, description: 'Offer letter PDF binary stream.' })
  @ApiResponse({ status: 404, type: ProblemDetailsDto, description: 'Candidate application or offer letter PDF not found.' })
  async downloadOfferLetterPdf(
    @CurrentTenant() tenantId: string | null,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Res() res: {
      setHeader(name: string, value: string): unknown;
      status(code: number): { send(body: Buffer): unknown };
    },
  ): Promise<void> {
    const file = await this.requireOrchestrator().downloadOfferLetterPdf(
      requireTenant(tenantId),
      applicationId,
    );
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(HttpStatus.OK).send(file.buffer);
  }

  @Post('candidates/:applicationId/request-unmask')
  @RequirePermission('recruitment:candidates:read', 'TENANT')
  @ApiOperation({
    summary:
      'Request a time-boxed (default 30-min) Break-Glass JIT lease for recruitment:pii:unmask (ADM-15 / BR-22)',
  })
  @ApiParam({ name: 'applicationId', format: 'uuid' })
  @ApiCreatedResponse({
    type: RequestBlindUnmaskResponseDto,
    description: 'Time-boxed Break-Glass JIT unmask lease created.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Candidate application not found.',
  })
  async requestBlindUnmask(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Body() dto: RequestBlindUnmaskDto,
  ) {
    return this.requireOrchestrator().requestBlindUnmaskLease({
      tenantId: requireTenant(tenantId),
      applicationId,
      requesterUserId: requireActor(user),
      reason: dto.reason,
      ttlMinutes: dto.ttlMinutes,
    });
  }

  @Patch('candidates/:applicationId/stage')
  @Action('recruitment.candidates.stage-update')
  @ApiOperation({
    summary:
      'Atomically validate and persist ATS candidate stage transition with CandidateStageEvent + WORM audit entry (RCT-02)',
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
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Body() dto: StageTransitionDto,
  ): Promise<PersistedStageTransitionResult> {
    return this.recruitmentService.transitionCandidateStage(
      applicationId,
      requireTenant(tenantId),
      requireActor(user),
      dto.toStage,
      dto.fromStage,
      dto.reason,
      dto.reasonCode,
    );
  }

  @Post('candidates/:applicationId/convert-to-employee')
  @Action('recruitment.candidates.convert-to-employee')
  @ApiOperation({
    summary:
      'Atomically convert a HIRED candidate into a Core HR Employee + RUNNING EmploymentContract with auto-close headcount check, biometric auto-enrollment event, contract PDF, and WORM audit (RCT-03)',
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
    @Param('applicationId', new StrictUuidPipe('applicationId')) applicationId: string,
    @Body() dto: ConvertCandidateToEmployeeDto,
  ): Promise<ConvertCandidateToEmployeeResult> {
    return this.recruitmentService.convertCandidateToEmployee({
      ...dto,
      tenantId: requireTenant(tenantId),
      actorUserId: requireActor(user),
      applicationId,
    });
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
    @Param('jobId', new StrictUuidPipe('jobId')) jobId: string,
    @Body() dto: SemanticSearchDto,
  ): Promise<SemanticCandidateMatch[]> {
    return this.recruitmentService.findSemanticTopK(
      jobId,
      dto.queryEmbedding,
      clampLimit(dto.topK, 10, 100),
      requireTenant(tenantId),
    );
  }

  @Post('offers/simulate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({
    summary:
      'Live Cambodian Statutory Offer Cost Simulator (Net Take-Home vs True Employer Cost including NSSF, GDT ToS, FBT, Prakas 443 Seniority, and FDC 5% Severance)',
  })
  @ApiOkResponse({
    type: OfferCostSimulationResponseDto,
    description: 'Deterministic Cambodian statutory offer cost breakdown.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid offer simulation parameters.',
  })
  async simulateOfferCost(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: SimulateOfferCostDto,
  ) {
    return this.requireOrchestrator().simulateOfferCost(
      requireTenant(tenantId),
      dto,
    );
  }

  @Get('skill-graph')
  @RequirePermission('recruitment:jobs:read', 'TENANT')
  @ApiOperation({
    summary:
      'List curated 159-skill ESCO EN/KM ontology nodes and tenant-specific custom skill graph edges',
  })
  @ApiQuery({ name: 'domainTag', required: false, type: String })
  @ApiOkResponse({
    type: SkillGraphResponseDto,
    description: 'Curated ESCO EN/KM skill graph and tenant custom edges.',
  })
  async listSkillGraph(
    @CurrentTenant() tenantId: string | null,
    @Query() query: SkillGraphQueryDto,
  ) {
    return this.requireOrchestrator().listSkillGraph(
      requireTenant(tenantId),
      query?.domainTag,
    );
  }

  @Post('skill-graph')
  @RequirePermission('recruitment:jobs:write', 'TENANT')
  @ApiOperation({
    summary:
      'Create or update a tenant-custom bilingual skill graph edge (SYNONYM_OF | ADJACENT_TO | PARENT_OF | IMPLIES)',
  })
  @ApiCreatedResponse({
    type: SkillGraphEdgeResponseDto,
    description: 'Tenant custom skill graph edge persisted.',
  })
  @ApiResponse({
    status: 400,
    type: ProblemDetailsDto,
    description: 'Invalid skill edge payload.',
  })
  async upsertSkillGraphEdge(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() dto: UpsertSkillGraphEdgeDto,
  ) {
    return this.requireOrchestrator().upsertSkillGraphEdge(
      requireTenant(tenantId),
      requireActor(user),
      dto,
    );
  }

  @Delete('skill-graph/:edgeId')
  @RequirePermission('recruitment:jobs:write', 'TENANT')
  @ApiOperation({
    summary: 'Delete a tenant-custom skill graph edge by UUID',
  })
  @ApiParam({ name: 'edgeId', format: 'uuid' })
  @ApiOkResponse({
    type: DeleteSkillGraphEdgeResponseDto,
    description: 'Tenant custom skill graph edge deleted.',
  })
  @ApiResponse({
    status: 404,
    type: ProblemDetailsDto,
    description: 'Skill graph edge not found.',
  })
  async deleteSkillGraphEdge(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('edgeId', new StrictUuidPipe('edgeId')) edgeId: string,
  ) {
    return this.requireOrchestrator().deleteSkillGraphEdge(
      requireTenant(tenantId),
      requireActor(user),
      edgeId,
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
