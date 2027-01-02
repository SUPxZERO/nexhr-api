import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { randomUUID } from 'node:crypto';
import {
  BulkItemStatus,
  MAX_BULK_ITEMS,
  buildBulkActionResponse,
  type BulkActionResponseDto,
  type BulkItemResultDto,
} from '../../../common/dto/bulk-action.dto';
import {
  decodeCursor,
  encodeCursor,
  type ListEnvelope,
  SortDirection,
} from '../../../common/dto/list-query.dto';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../common/utils/bilingual-search.util';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  buildUtf8BomCsv,
} from '../../../common/utils/csv-export.util';
import {
  buildStyledExcelWorkbook,
  type ExcelColumnDef,
} from '../../../common/utils/excel-workbook.util';
import { assertUuid, assertUuidArray } from '../../../common/utils/uuid.util';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { CV_EVAL_QUEUE } from '../../../core/queues/queues.tokens';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import { R2StorageService } from '../../../core/storage/r2-storage.service';
import {
  AUTH_RBAC_REPOSITORY,
  type IAuthRbacRepository,
} from '../../auth-iam/data-access/interfaces/auth-rbac.repository.interface';
import { DynamicRbacEngineService } from '../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import {
  ConvertCandidateToEmployeeRepoResult,
  CreateJobInput,
  IRecruitmentRepository,
  JobStatusCountsRecord,
  JobWithRubricRecord,
  ListJobsFilter,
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
  CandidatePiiFields,
  ChannelAnalyticsSummary,
  ChannelApplicationEntry,
  JobPipelineBlindScreeningService,
  StageTransitionResult,
} from './sub-modules/job-pipeline-blind-screening.service';
import {
  ParsedCvDocument,
  ZeroCostParserOcrService,
} from './sub-modules/zero-cost-parser-ocr.service';
import { BilingualSkillGraphService } from './sub-modules/bilingual-skill-graph.service';
import { CriteriaInterviewIntelService } from './sub-modules/criteria-interview-intel.service';
import { CvAuthenticityExtractorService } from './sub-modules/cv-authenticity-extractor.service';
import { LocalOnnxEmbeddingService } from './sub-modules/local-onnx-embedding.service';
import {
  RecruitmentApprovalExecutorsService,
  RecruitmentEcosystemService,
} from './sub-modules/recruitment-ecosystem.service';
import { RecruitmentIntelligenceOrchestratorService } from './sub-modules/recruitment-intelligence-orchestrator.service';
import { RubricSimulatorService } from './sub-modules/rubric-simulator.service';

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
  evalStatus?: string;
  cvObjectKey: string;
  detScore: number | null;
  bm25Score: number | null;
  semanticScore: number | null;
  compositeScore: number | null;
  totalScore: number | null;
  rankTier: RecruitmentRankTier | null;
  tier: RecruitmentRankTier | null;
  knockoutPassed: boolean;
  trustScore?: number | null;
  authenticityRiskLevel?: string | null;
  inferredYearsExperience?: number | null;
  inferredEducationTier?: string | null;
  embeddingEngine?: string | null;
  convertedEmployeeId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ListCandidatesOptions {
  blindMode?: boolean;
  hasPiiUnmask?: boolean;
  q?: string;
  stage?: AtsStage;
  rankTier?: RecruitmentRankTier;
  channel?: string;
  sortBy?: string;
  sortDir?: SortDirection;
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface ExportCandidatesOptions {
  blindMode?: boolean;
  hasPiiUnmask?: boolean;
  q?: string;
  stage?: AtsStage;
  rankTier?: RecruitmentRankTier;
  channel?: string;
  sortBy?: string;
  sortDir?: SortDirection;
}

export interface BulkStageCandidatesCommand {
  tenantId: string;
  actorUserId: string;
  jobId: string;
  ids: string[];
  targetStage: AtsStage;
  reason?: string;
  reasonCode?: string;
}

export const JOBS_EXPORT_CSV_HEADERS = [
  'jobId',
  'jobTitle',
  'status',
  'headcount',
  'departmentId',
  'snapshotId',
  'requiredSkills',
  'detWeight',
  'bm25Weight',
  'semanticWeight',
  'knockoutSkills',
  'createdAt',
  'updatedAt',
] as const;

export const CANDIDATES_EXPORT_CSV_HEADERS = [
  'applicationId',
  'anonymizedCode',
  'blindMode',
  'candidateName',
  'email',
  'phone',
  'sourceChannel',
  'stage',
  'rankTier',
  'compositeScore',
  'detScore',
  'bm25Score',
  'semanticScore',
  'knockoutPassed',
  'convertedEmployeeId',
  'createdAt',
  'updatedAt',
] as const;

const JOBS_EXPORT_XLSX_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'jobId', header: 'Job ID', type: 'text' },
  { key: 'jobTitle', header: 'Job Title / ចំណងជើងការងារ', type: 'text' },
  { key: 'status', header: 'Status', type: 'text', align: 'center' },
  { key: 'headcount', header: 'Headcount', type: 'integer' },
  { key: 'candidateCount', header: 'Candidates', type: 'integer' },
  { key: 'departmentId', header: 'Department ID', type: 'text' },
  { key: 'snapshotId', header: 'Rule Snapshot ID', type: 'text' },
  { key: 'requiredSkills', header: 'Required Skills', type: 'text' },
  { key: 'detWeight', header: 'Deterministic Weight', type: 'percent' },
  { key: 'bm25Weight', header: 'BM25 Weight', type: 'percent' },
  { key: 'semanticWeight', header: 'Semantic Weight', type: 'percent' },
  { key: 'knockoutSkills', header: 'Knockout Skills', type: 'text' },
  { key: 'createdAt', header: 'Created At', type: 'datetime' },
  { key: 'updatedAt', header: 'Updated At', type: 'datetime' },
];

const CANDIDATES_EXPORT_XLSX_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'applicationId', header: 'Application ID', type: 'text' },
  { key: 'anonymizedCode', header: 'Blind Code', type: 'text', align: 'center' },
  { key: 'blindMode', header: 'Blind Mode', type: 'text', align: 'center' },
  { key: 'candidateName', header: 'Candidate Name / ឈ្មោះបេក្ខជន', type: 'text' },
  { key: 'email', header: 'Email', type: 'text' },
  { key: 'phone', header: 'Phone', type: 'text' },
  { key: 'sourceChannel', header: 'Source Channel', type: 'text', align: 'center' },
  { key: 'stage', header: 'ATS Stage', type: 'text', align: 'center' },
  { key: 'rankTier', header: 'Rank Tier', type: 'text', align: 'center' },
  { key: 'compositeScore', header: 'Composite Score', type: 'decimal' },
  { key: 'compositePercent', header: 'Match %', type: 'percent' },
  { key: 'detScore', header: 'Deterministic Score', type: 'decimal' },
  { key: 'bm25Score', header: 'BM25 Score', type: 'decimal' },
  { key: 'semanticScore', header: 'Semantic Score', type: 'decimal' },
  { key: 'knockoutPassed', header: 'Knockout Passed', type: 'text', align: 'center' },
  { key: 'convertedEmployeeId', header: 'Converted Employee ID', type: 'text' },
  { key: 'createdAt', header: 'Applied At', type: 'datetime' },
  { key: 'updatedAt', header: 'Updated At', type: 'datetime' },
];

function normalizeRubricWeightRatio(weight?: number): number | '' {
  if (typeof weight !== 'number' || !Number.isFinite(weight)) {
    return '';
  }
  return weight > 1 ? Number((weight / 100).toFixed(6)) : weight;
}

export const CANDIDATE_APPLICATIONS_TABLE = 'candidate_applications';
export const CANDIDATE_PII_ENC_COLUMN = 'candidate_pii_enc';
export const EMPLOYEES_TABLE = 'employees';
export const EMPLOYEE_NATIONAL_ID_ENC_COLUMN = 'national_id_enc';
export const EMPLOYEE_PHONE_ENC_COLUMN = 'custom_fields_phone_enc';
export const EMPLOYEE_EMAIL_ENC_COLUMN = 'custom_fields_email_enc';
export const EMPLOYMENT_CONTRACTS_TABLE = 'employment_contracts';
export const CONTRACT_BASE_SALARY_ENC_COLUMN = 'base_salary_enc';

export interface ChannelAnalyticsResponse {
  channels: ChannelAnalyticsSummary[];
  openJobsCount: number;
  jobStatusCounts: JobStatusCountsRecord;
}

type CandidateSortKey =
  | 'compositeScore'
  | 'detScore'
  | 'bm25Score'
  | 'semanticScore'
  | 'createdAt'
  | 'updatedAt'
  | 'stage'
  | 'rankTier'
  | 'sourceChannel'
  | 'applicationId';

const CANDIDATE_SORT_ALLOWLIST: Record<string, CandidateSortKey> = {
  compositeScore: 'compositeScore',
  totalScore: 'compositeScore',
  detScore: 'detScore',
  bm25Score: 'bm25Score',
  semanticScore: 'semanticScore',
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  stage: 'stage',
  rankTier: 'rankTier',
  tier: 'rankTier',
  sourceChannel: 'sourceChannel',
  channel: 'sourceChannel',
  applicationId: 'applicationId',
};

const CANONICAL_RANK_TIERS: readonly RecruitmentRankTier[] = ['A', 'B', 'C', 'D'];

function normalizeRankTierValue(raw?: string | null): RecruitmentRankTier | null {
  if (!raw) {
    return null;
  }
  const normalized = raw
    .trim()
    .toUpperCase()
    .replace(/^TIER[\s_-]+/, '');
  if (
    normalized === 'A' ||
    normalized === 'B' ||
    normalized === 'C' ||
    normalized === 'D'
  ) {
    return normalized;
  }
  return null;
}

function normalizeFacetKey(raw?: string | null): string {
  return (raw ?? '').trim().toUpperCase();
}

function compareNullablePrimitive(
  a: string | number | null,
  b: string | number | null,
  dir: 1 | -1,
): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === 'number' && typeof b === 'number') {
    return (a - b) * dir;
  }
  return String(a).localeCompare(String(b)) * dir;
}

function getCandidateSortValue(
  item: CandidateShortlistItem,
  sortBy: CandidateSortKey,
): string | number | null {
  switch (sortBy) {
    case 'compositeScore':
      return item.compositeScore;
    case 'detScore':
      return item.detScore;
    case 'bm25Score':
      return item.bm25Score;
    case 'semanticScore':
      return item.semanticScore;
    case 'createdAt':
      return item.createdAt instanceof Date
        ? item.createdAt.toISOString()
        : String(item.createdAt);
    case 'updatedAt':
      return item.updatedAt instanceof Date
        ? item.updatedAt.toISOString()
        : String(item.updatedAt);
    case 'stage':
      return item.stage;
    case 'rankTier':
      return item.rankTier;
    case 'sourceChannel':
      return item.sourceChannel;
    case 'applicationId':
      return item.applicationId;
  }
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
const STRICT_ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const STRICT_SALARY_DECIMAL_REGEX = /^\d{1,12}(?:\.\d{1,4})?$/;
const MAX_CONVERSION_SALARY = new Decimal('10000000');
const SALARY_CURRENCY_REGEX = /^[A-Z]{3,8}$/;

function addClampedUtcMonths(
  year: number,
  monthIndex: number,
  day: number,
  monthsToAdd: number,
): number {
  const totalMonths = year * 12 + monthIndex + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const daysInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);
  return Date.UTC(targetYear, targetMonth, clampedDay);
}

/**
 * Computes exact inclusive calendar-month duration between `[validFrom, validTo]`
 * under Cambodian Labor Law Art. 67 (1:1 parity with Core HR `computeFdcDurationMonths`).
 * E.g. `2025-01-01..2026-12-31` => `24`, `2026-12-01..2027-11-30` => `12`.
 */
export function computeFdcDurationMonths(validFrom: Date, validTo: Date): number {
  const sY = validFrom.getUTCFullYear();
  const sM = validFrom.getUTCMonth();
  const sD = validFrom.getUTCDate();
  const startMs = Date.UTC(sY, sM, sD);
  const endExclusiveDate = new Date(
    Date.UTC(
      validTo.getUTCFullYear(),
      validTo.getUTCMonth(),
      validTo.getUTCDate() + 1,
    ),
  );
  const endExclusiveMs = endExclusiveDate.getTime();
  if (endExclusiveMs <= startMs) {
    return 0;
  }

  let wholeMonths =
    (endExclusiveDate.getUTCFullYear() - sY) * 12 +
    (endExclusiveDate.getUTCMonth() - sM);
  if (addClampedUtcMonths(sY, sM, sD, wholeMonths) > endExclusiveMs) {
    wholeMonths = Math.max(0, wholeMonths - 1);
  }

  const anchorMs = addClampedUtcMonths(sY, sM, sD, wholeMonths);
  const nextAnchorMs = addClampedUtcMonths(sY, sM, sD, wholeMonths + 1);
  const spanDays = Math.max(
    1,
    Math.round((nextAnchorMs - anchorMs) / 86_400_000),
  );
  const remainderDays = Math.max(
    0,
    Math.round((endExclusiveMs - anchorMs) / 86_400_000),
  );

  return new Decimal(wholeMonths)
    .plus(new Decimal(remainderDays).div(spanDays))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();
}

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

function clampBoundedLimit(
  raw: number | undefined,
  fallback: number,
  max: number,
): number {
  if (raw === undefined || !Number.isFinite(raw)) {
    return fallback;
  }
  return Math.max(1, Math.min(max, Math.trunc(raw)));
}

const VALID_ATS_STAGES: readonly AtsStage[] = [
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

function parseStageStrict(raw: string): AtsStage {
  if (VALID_ATS_STAGES.includes(raw as AtsStage)) {
    return raw as AtsStage;
  }
  throw new BadRequestException(`Unrecognized persisted ATS stage "${raw}".`);
}

function parseStage(raw: string): AtsStage {
  if (VALID_ATS_STAGES.includes(raw as AtsStage)) {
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

/**
 * Parses a strict ISO `YYYY-MM-DD` calendar date into UTC midnight `Date`,
 * rejecting nonexistent calendar dates (e.g. `2026-02-31`, `2026-02-29`).
 */
export function parseStrictIsoCalendarDate(raw: string, fieldName: string): Date {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!STRICT_ISO_DATE_REGEX.test(trimmed)) {
    throw new BadRequestException(
      `Invalid ${fieldName} "${raw}": expected ISO calendar date (YYYY-MM-DD).`,
    );
  }
  const [y, m, d] = trimmed.split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  if (
    parsed.getUTCFullYear() !== y ||
    parsed.getUTCMonth() !== m - 1 ||
    parsed.getUTCDate() !== d
  ) {
    throw new BadRequestException(
      `Invalid ${fieldName} "${raw}": nonexistent calendar date.`,
    );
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
export class RecruitmentService implements OnModuleInit {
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
  private readonly resolvedOrchestrator: RecruitmentIntelligenceOrchestratorService;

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
    @Optional()
    private readonly dynamicRbac?: DynamicRbacEngineService,
    @Optional()
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo?: IAuthRbacRepository,
    @Optional()
    private readonly intelligenceOrchestrator?: RecruitmentIntelligenceOrchestratorService,
    @Optional()
    private readonly ecosystemService?: RecruitmentEcosystemService,
    @Optional()
    private readonly approvalExecutors?: RecruitmentApprovalExecutorsService,
  ) {
    this.rulePipelineRunner =
      (rulePipelineRunner as typeof this.rulePipelineRunner) ?? new RulePipelineRunner();
    this.resolvedOrchestrator =
      this.intelligenceOrchestrator ??
      new RecruitmentIntelligenceOrchestratorService(
        this.recruitmentRepo,
        this.pipelineService,
        this.parserOcrService,
        this.hybridScoringService,
        new CvAuthenticityExtractorService(),
        new BilingualSkillGraphService(),
        new LocalOnnxEmbeddingService(),
        new CriteriaInterviewIntelService(),
        new RubricSimulatorService(),
        this.r2StorageService,
        this.fieldEncryptionService,
        undefined,
        this.ecosystemService,
        this.rulePipelineRunner as unknown as RulePipelineRunner,
        this.cvEvalQueue,
      );
  }

  onModuleInit(): void {
    if (this.approvalExecutors) {
      this.approvalExecutors.registerDelegate({
        createJob: (tenantId, actorUserId, input) =>
          this.createJob(tenantId, actorUserId, input),
        updateJob: (jobId, tenantId, actorUserId, input) =>
          this.updateJob(jobId, tenantId, actorUserId, input),
        transitionCandidateStage: (
          applicationId,
          tenantId,
          actorUserId,
          toStage,
          fromStageOverride,
          reason,
        ) =>
          this.transitionCandidateStage(
            applicationId,
            tenantId,
            actorUserId,
            toStage,
            fromStageOverride,
            reason,
          ),
        convertCandidateToEmployee: (cmd) =>
          this.convertCandidateToEmployee(
            cmd as unknown as ConvertCandidateToEmployeeCommand,
          ),
      });
    }
  }

  async listJobs(
    tenantId: string,
    filter?: RecruitmentJobStatus | ListJobsFilter,
  ): Promise<JobWithRubricRecord[]> {
    const normalizedFilter =
      filter && typeof filter === 'object' && filter.limit !== undefined
        ? { ...filter, limit: clampBoundedLimit(filter.limit, 25, 200) }
        : filter;
    return this.recruitmentRepo.listJobs(tenantId, normalizedFilter);
  }

  async getJobFacets(
    tenantId: string,
    q?: string,
  ): Promise<{
    status: Array<{ value: RecruitmentJobStatus; count: number }>;
    total: number;
  }> {
    const normalizedQ = normalizeBilingualQuery(q);
    if (!normalizedQ) {
      const counts = await this.recruitmentRepo.getJobStatusCounts(tenantId);
      const status: Array<{ value: RecruitmentJobStatus; count: number }> = [
        { value: 'OPEN', count: counts.OPEN },
        { value: 'DRAFT', count: counts.DRAFT },
        { value: 'CLOSED', count: counts.CLOSED },
      ];
      return {
        status,
        total: counts.OPEN + counts.DRAFT + counts.CLOSED,
      };
    }

    const jobs = await this.recruitmentRepo.listJobs(tenantId, {
      q: normalizedQ,
    });
    const counts: Record<RecruitmentJobStatus, number> = {
      DRAFT: 0,
      OPEN: 0,
      CLOSED: 0,
    };
    for (const job of jobs) {
      counts[job.status] = (counts[job.status] ?? 0) + 1;
    }
    return {
      status: [
        { value: 'OPEN', count: counts.OPEN },
        { value: 'DRAFT', count: counts.DRAFT },
        { value: 'CLOSED', count: counts.CLOSED },
      ],
      total: jobs.length,
    };
  }

  private async validateOptionalDefaultRoleId(
    tenantId: string,
    actorUserId: string,
    defaultRoleId: string | null | undefined,
  ): Promise<string | null | undefined> {
    if (defaultRoleId === undefined) {
      return undefined;
    }
    if (defaultRoleId === null) {
      return null;
    }
    const validatedRoleId = assertUuid(defaultRoleId, 'defaultRoleId');

    if (this.authRbacRepo) {
      const targetRole = this.authRbacRepo.findRoleById
        ? await this.authRbacRepo.findRoleById(tenantId, validatedRoleId)
        : ((await this.authRbacRepo.listRoles(tenantId)).find(
            (r) => r.roleId.toLowerCase() === validatedRoleId.toLowerCase(),
          ) ?? null);
      if (!targetRole) {
        throw new BadRequestException(
          `Default role "${validatedRoleId}" does not exist in active tenant.`,
        );
      }
      if (
        targetRole.isSystemDefault === true &&
        targetRole.roleName.trim().toUpperCase() === 'OWNER'
      ) {
        throw new ForbiddenException(
          'DEFAULT_ROLE_OWNER_FORBIDDEN: System-default OWNER role cannot be assigned as a job requisition default role.',
        );
      }
      if (this.dynamicRbac) {
        if (!actorUserId || !actorUserId.trim()) {
          throw new ForbiddenException(
            'PRM-13 violation: authenticated actor context is required to assign defaultRoleId.',
          );
        }
        const targetGrants = await this.authRbacRepo.findRoleGrants(tenantId, [
          targetRole.roleId,
        ]);
        await this.dynamicRbac.assertCallerCanAssignGrants(
          tenantId,
          actorUserId,
          targetGrants.map((g) => ({
            effect: g.effect,
            permissionTarget: g.permissionTarget,
            scopeTier: g.scopeTier,
            conditionsJson: g.conditionsJson,
          })),
        );
      }
      return validatedRoleId;
    }

    if (typeof this.recruitmentRepo.roleExistsInTenant === 'function') {
      const exists = await this.recruitmentRepo.roleExistsInTenant(
        validatedRoleId,
        tenantId,
      );
      if (!exists) {
        throw new BadRequestException(
          `Default role "${validatedRoleId}" does not exist in active tenant.`,
        );
      }
    }
    return validatedRoleId;
  }

  async createJob(
    tenantId: string,
    actorUserId: string,
    input: CreateJobInput,
  ): Promise<JobWithRubricRecord> {
    const validatedDefaultRoleId = await this.validateOptionalDefaultRoleId(
      tenantId,
      actorUserId,
      input.defaultRoleId,
    );
    const normalizedInput: CreateJobInput = {
      ...input,
      ...(validatedDefaultRoleId !== undefined
        ? { defaultRoleId: validatedDefaultRoleId }
        : {}),
      rubricWeights: normalizeRubricConfig(input.rubricWeights),
    };
    const created = await this.recruitmentRepo.createJob(normalizedInput, tenantId);
    await this.resolvedOrchestrator.computeAndPersistJobEmbedding(tenantId, created);
    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        snapshotId: created.snapshotId,
        action: 'RECRUITMENT_JOB_CREATED',
        entityType: 'JobRequisition',
        entityId: created.jobId,
        summaryEn: `Created job requisition "${created.jobTitle}"`,
        summaryKh: `បានបង្កើតសំណើជ្រើសរើសបុគ្គលិក "${created.jobTitle}"`,
        beforeAfterJson: {
          after: {
            jobId: created.jobId,
            jobTitle: created.jobTitle,
            status: created.status,
            headcount: created.headcount,
            defaultRoleId: created.defaultRoleId ?? null,
          },
        },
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
    const existing = await this.recruitmentRepo.findJobWithRubric(jobId, tenantId);
    if (!existing) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }
    const validatedDefaultRoleId = await this.validateOptionalDefaultRoleId(
      tenantId,
      actorUserId,
      input.defaultRoleId,
    );
    const normalizedPatch: UpdateJobInput = {
      ...input,
      ...(validatedDefaultRoleId !== undefined
        ? { defaultRoleId: validatedDefaultRoleId }
        : {}),
      ...(input.rubricWeights !== undefined
        ? { rubricWeights: normalizeRubricConfig(input.rubricWeights) }
        : {}),
    };
    const updated = await this.recruitmentRepo.updateJob(jobId, normalizedPatch, tenantId);
    if (!updated) {
      throw new NotFoundException(`Job requisition ${jobId} not found.`);
    }
    if (
      input.jobTitle !== undefined ||
      input.jobDescription !== undefined ||
      input.requiredSkills !== undefined
    ) {
      await this.resolvedOrchestrator.computeAndPersistJobEmbedding(tenantId, updated);
    }
    const isClosing = existing.status !== 'CLOSED' && updated.status === 'CLOSED';
    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId,
        actorUserId,
        snapshotId: updated.snapshotId,
        action: isClosing ? 'RECRUITMENT_JOB_CLOSED' : 'RECRUITMENT_JOB_UPDATED',
        entityType: 'JobRequisition',
        entityId: updated.jobId,
        summaryEn: isClosing
          ? `Closed job requisition "${updated.jobTitle}"`
          : `Updated job requisition "${updated.jobTitle}"`,
        summaryKh: isClosing
          ? `បានបិទសំណើជ្រើសរើសបុគ្គលិក "${updated.jobTitle}"`
          : `បានកែប្រែសំណើជ្រើសរើសបុគ្គលិក "${updated.jobTitle}"`,
        beforeAfterJson: {
          before: {
            jobTitle: existing.jobTitle,
            status: existing.status,
            headcount: existing.headcount,
            defaultRoleId: existing.defaultRoleId ?? null,
          },
          after: {
            jobTitle: updated.jobTitle,
            status: updated.status,
            headcount: updated.headcount,
            defaultRoleId: updated.defaultRoleId ?? null,
          },
          patch: normalizedPatch,
        },
      },
      tenantId,
    );
    return updated;
  }

  /**
   * Encrypts a sensitive recruitment/CoreHR field with AES-256-GCM `v2:` envelope
   * bound to `FieldEncryptionService.formatAad(tenantId, table, column)`.
   * Safely upgrades valid legacy `v1:` envelopes to `v2:` and never passes through
   * cross-tenant or mismatched-AAD `v2:` ciphertexts.
   */
  private encryptFieldWithAad(
    tenantId: string,
    table: string,
    column: string,
    value: string | null | undefined,
  ): string | null {
    if (value === null || value === undefined) {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const aad = FieldEncryptionService.formatAad(tenantId, table, column);

    if (this.fieldEncryptionService.isEncrypted(trimmed)) {
      if (trimmed.startsWith('v2:')) {
        try {
          this.fieldEncryptionService.decrypt(trimmed, aad, {
            requireV2: true,
            allowLegacyPlaintext: false,
          });
          return trimmed;
        } catch {
          return this.fieldEncryptionService.encrypt(trimmed, aad);
        }
      }
      try {
        const plaintext = this.fieldEncryptionService.decrypt(trimmed);
        return this.fieldEncryptionService.encrypt(plaintext, aad);
      } catch {
        return this.fieldEncryptionService.encrypt(trimmed, aad);
      }
    }

    return this.fieldEncryptionService.encrypt(trimmed, aad);
  }

  private decryptCandidatePiiObject(
    candidatePiiEnc: string,
    tenantId: string,
  ): CandidatePiiFields {
    const aad = FieldEncryptionService.formatAad(
      tenantId,
      CANDIDATE_APPLICATIONS_TABLE,
      CANDIDATE_PII_ENC_COLUMN,
    );
    const decrypted = this.fieldEncryptionService.decrypt(candidatePiiEnc, aad);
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
          ...(typeof record.photo === 'string' || record.photo === null
            ? { photo: record.photo as string | null }
            : {}),
          ...(typeof record.gender === 'string' || record.gender === null
            ? { gender: record.gender as string | null }
            : {}),
          ...(typeof record.nationalId === 'string' || record.nationalId === null
            ? { nationalId: record.nationalId as string | null }
            : {}),
          ...(typeof record.address === 'string' || record.address === null
            ? { address: record.address as string | null }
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

  async exportJobsCsv(
    tenantId: string,
    filter?: ListJobsFilter,
  ): Promise<string> {
    const jobs = await this.recruitmentRepo.listJobs(tenantId, {
      ...(filter?.status !== undefined ? { status: filter.status } : {}),
      ...(filter?.q !== undefined ? { q: filter.q } : {}),
      ...(filter?.sortBy !== undefined ? { sortBy: filter.sortBy } : {}),
      ...(filter?.sortDir !== undefined ? { sortDir: filter.sortDir } : {}),
    });

    const rows = jobs.map((job) => [
      job.jobId,
      job.jobTitle,
      job.status,
      job.headcount,
      job.departmentId,
      job.snapshotId,
      (job.requiredSkills ?? []).join('; '),
      job.rubricWeights?.detWeight ?? '',
      job.rubricWeights?.bm25Weight ?? '',
      job.rubricWeights?.semanticWeight ?? '',
      (job.rubricWeights?.knockoutSkills ?? []).join('; '),
      job.createdAt instanceof Date ? job.createdAt.toISOString() : String(job.createdAt),
      job.updatedAt instanceof Date ? job.updatedAt.toISOString() : String(job.updatedAt),
    ]);

    return buildUtf8BomCsv(JOBS_EXPORT_CSV_HEADERS, rows, {
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async exportJobsXlsx(
    tenantId: string,
    filter?: ListJobsFilter,
  ): Promise<Buffer> {
    const jobs = await this.recruitmentRepo.listJobs(tenantId, {
      ...(filter?.status !== undefined ? { status: filter.status } : {}),
      ...(filter?.q !== undefined ? { q: filter.q } : {}),
      ...(filter?.sortBy !== undefined ? { sortBy: filter.sortBy } : {}),
      ...(filter?.sortDir !== undefined ? { sortDir: filter.sortDir } : {}),
    });

    const candidateCounts =
      jobs.length > 0 &&
      typeof this.recruitmentRepo.countCandidatesByJobIds === 'function'
        ? await this.recruitmentRepo.countCandidatesByJobIds(
            tenantId,
            jobs.map((job) => job.jobId),
          )
        : {};

    let totalHeadcount = 0;
    let totalCandidates = 0;

    const rows = jobs.map((job) => {
      const candidateCount = candidateCounts[job.jobId] ?? 0;
      totalHeadcount += Number.isFinite(job.headcount) ? job.headcount : 0;
      totalCandidates += candidateCount;
      return {
        jobId: job.jobId,
        jobTitle: job.jobTitle,
        status: job.status,
        headcount: job.headcount,
        candidateCount,
        departmentId: job.departmentId,
        snapshotId: job.snapshotId,
        requiredSkills: (job.requiredSkills ?? []).join('; '),
        detWeight: normalizeRubricWeightRatio(job.rubricWeights?.detWeight),
        bm25Weight: normalizeRubricWeightRatio(job.rubricWeights?.bm25Weight),
        semanticWeight: normalizeRubricWeightRatio(
          job.rubricWeights?.semanticWeight,
        ),
        knockoutSkills: (job.rubricWeights?.knockoutSkills ?? []).join('; '),
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
      };
    });

    return buildStyledExcelWorkbook({
      sheetName: 'Job Requisitions',
      title: 'NEXHR Recruitment Job Requisitions',
      subtitle:
        'Filtered tenant job requisitions, hybrid scoring rubric weights & candidate counts',
      columns: JOBS_EXPORT_XLSX_COLUMNS,
      rows,
      ...(rows.length > 0
        ? {
            totalsRow: {
              jobTitle: 'TOTAL',
              headcount: totalHeadcount,
              candidateCount: totalCandidates,
            },
          }
        : {}),
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  private async prepareCandidatesForExport(
    jobId: string,
    tenantId: string,
    options: ExportCandidatesOptions = {},
  ): Promise<{
    job: JobWithRubricRecord;
    effectiveBlindMode: boolean;
    rows: Array<{
      item: CandidateShortlistItem;
      exportIdentity: {
        candidateName: string;
        email: string;
        phone: string;
      };
    }>;
  }> {
    const job = await this.getJobWithRubric(jobId, tenantId);
    const requestedBlindMode = options.blindMode ?? true;
    const hasPiiUnmask = options.hasPiiUnmask === true;
    const jobForcesBlind =
      (job as JobWithRubricRecord & { blindMode?: boolean }).blindMode === true;
    const effectiveBlindMode =
      jobForcesBlind || requestedBlindMode || !hasPiiUnmask;

    const q = normalizeBilingualQuery(options.q)?.toLowerCase();
    const sortBy = resolveSortField(
      options.sortBy,
      CANDIDATE_SORT_ALLOWLIST,
      'compositeScore',
    );
    const sortDir: SortDirection =
      options.sortDir === SortDirection.ASC
        ? SortDirection.ASC
        : SortDirection.DESC;
    const dirMultiplier: 1 | -1 = sortDir === SortDirection.ASC ? 1 : -1;

    const rows = await this.recruitmentRepo.listCandidatesByJob(jobId, tenantId);

    const mapped = rows.map((row) => {
      const anonymizedCode = `ANON-${row.applicationId.slice(0, 8).toUpperCase()}`;
      const rawPii = effectiveBlindMode
        ? null
        : this.decryptCandidatePiiObject(row.candidatePiiEnc, tenantId);
      const masked = this.pipelineService.applyBlindScreeningMask(
        rawPii,
        anonymizedCode,
        {
          blindMode: requestedBlindMode || jobForcesBlind,
          hasPiiUnmask,
        },
      );

      const item: CandidateShortlistItem = {
        applicationId: row.applicationId,
        jobId: row.jobId,
        anonymizedCode,
        blindMode: masked.effectiveBlindMode,
        candidate: masked.candidate,
        sourceChannel: row.sourceChannel,
        stage: row.stage,
        cvObjectKey: row.cvObjectKey,
        detScore: row.detScore,
        bm25Score: row.bm25Score,
        semanticScore: row.semanticScore,
        compositeScore: row.compositeScore,
        totalScore: row.compositeScore,
        rankTier: normalizeRankTierValue(row.rankTier),
        tier: normalizeRankTierValue(row.rankTier),
        knockoutPassed: Boolean(row.knockoutPassed),
        convertedEmployeeId: row.convertedEmployeeId ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };

      return { item, exportIdentity: masked.exportIdentity };
    });

    const normalizedStageFilter = normalizeFacetKey(options.stage);
    const normalizedRankTierFilter = normalizeRankTierValue(options.rankTier);
    const normalizedChannelFilter = normalizeFacetKey(options.channel);

    const filtered = mapped.filter(({ item }) => {
      if (q) {
        const haystackParts = [
          item.applicationId,
          item.anonymizedCode,
          item.sourceChannel,
          item.stage,
          item.rankTier ?? '',
        ];
        if (!effectiveBlindMode && item.candidate) {
          haystackParts.push(
            item.candidate.name ?? '',
            item.candidate.email ?? '',
            item.candidate.phone ?? '',
            item.candidate.fileName ?? '',
          );
        }
        if (!haystackParts.join(' ').toLowerCase().includes(q)) {
          return false;
        }
      }
      if (
        normalizedStageFilter &&
        normalizeFacetKey(item.stage) !== normalizedStageFilter
      ) {
        return false;
      }
      if (
        normalizedRankTierFilter &&
        normalizeRankTierValue(item.rankTier) !== normalizedRankTierFilter
      ) {
        return false;
      }
      if (
        normalizedChannelFilter &&
        normalizeFacetKey(item.sourceChannel) !== normalizedChannelFilter
      ) {
        return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      const cmp = compareNullablePrimitive(
        getCandidateSortValue(a.item, sortBy),
        getCandidateSortValue(b.item, sortBy),
        dirMultiplier,
      );
      if (cmp !== 0) return cmp;
      return a.item.applicationId.localeCompare(b.item.applicationId) * dirMultiplier;
    });

    return { job, effectiveBlindMode, rows: filtered };
  }

  async exportCandidatesCsv(
    jobId: string,
    tenantId: string,
    options: ExportCandidatesOptions = {},
  ): Promise<string> {
    const { rows: filtered } = await this.prepareCandidatesForExport(
      jobId,
      tenantId,
      options,
    );

    const csvRows = filtered.map(({ item, exportIdentity }) => [
      item.applicationId,
      item.anonymizedCode,
      item.blindMode,
      exportIdentity.candidateName,
      exportIdentity.email,
      exportIdentity.phone,
      item.sourceChannel,
      item.stage,
      item.rankTier ?? '',
      item.compositeScore ?? '',
      item.detScore ?? '',
      item.bm25Score ?? '',
      item.semanticScore ?? '',
      item.knockoutPassed,
      item.convertedEmployeeId ?? '',
      item.createdAt instanceof Date ? item.createdAt.toISOString() : String(item.createdAt),
      item.updatedAt instanceof Date ? item.updatedAt.toISOString() : String(item.updatedAt),
    ]);

    return buildUtf8BomCsv(CANDIDATES_EXPORT_CSV_HEADERS, csvRows, {
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async exportCandidatesXlsx(
    jobId: string,
    tenantId: string,
    options: ExportCandidatesOptions = {},
  ): Promise<Buffer> {
    const { job, effectiveBlindMode, rows: filtered } =
      await this.prepareCandidatesForExport(jobId, tenantId, options);

    const excelRows = filtered.map(({ item, exportIdentity }) => ({
      applicationId: item.applicationId,
      anonymizedCode: item.anonymizedCode,
      blindMode: item.blindMode,
      candidateName: exportIdentity.candidateName,
      email: exportIdentity.email,
      phone: exportIdentity.phone,
      sourceChannel: item.sourceChannel,
      stage: item.stage,
      rankTier: item.rankTier ?? '',
      compositeScore: item.compositeScore ?? '',
      compositePercent:
        item.compositeScore !== null
          ? Number((item.compositeScore / 100).toFixed(6))
          : '',
      detScore: item.detScore ?? '',
      bm25Score: item.bm25Score ?? '',
      semanticScore: item.semanticScore ?? '',
      knockoutPassed: item.knockoutPassed,
      convertedEmployeeId: item.convertedEmployeeId ?? '',
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    }));

    return buildStyledExcelWorkbook({
      sheetName: 'Candidates',
      title: `NEXHR Candidate Shortlist — ${job.jobTitle}`,
      subtitle: effectiveBlindMode
        ? 'Blind Screening Mode: ACTIVE (BR-22 PII Masked — ANON Codes Only)'
        : 'Authorized Unmasked Candidate Shortlist (recruitment:pii:unmask)',
      columns: CANDIDATES_EXPORT_XLSX_COLUMNS,
      rows: excelRows,
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async bulkTransitionCandidateStages(
    cmd: BulkStageCandidatesCommand,
  ): Promise<BulkActionResponseDto> {
    assertUuid(cmd.jobId, 'jobId');
    const validatedIds = assertUuidArray(cmd.ids, 'ids', {
      min: 1,
      max: MAX_BULK_ITEMS,
      unique: true,
    });
    const targetStage = parseStageStrict(cmd.targetStage);
    const trimmedReason = cmd.reason?.trim() || null;

    const job = await this.getJobWithRubric(cmd.jobId, cmd.tenantId);

    const results: BulkItemResultDto[] = [];

    for (const applicationId of validatedIds) {
      const existing = await this.recruitmentRepo.findCandidateById(
        applicationId,
        cmd.tenantId,
      );
      if (!existing) {
        results.push({
          id: applicationId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'NOT_FOUND',
          message: `Candidate application ${applicationId} not found.`,
        });
        continue;
      }

      if (existing.jobId !== cmd.jobId) {
        results.push({
          id: applicationId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'CROSS_JOB_MISMATCH',
          message: `Candidate application ${applicationId} does not belong to job requisition ${cmd.jobId}.`,
        });
        continue;
      }

      let currentStage: AtsStage;
      try {
        currentStage = parseStageStrict(existing.stage);
      } catch (err) {
        results.push({
          id: applicationId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'INVALID_CURRENT_STAGE',
          message:
            err instanceof Error ? err.message : 'Unrecognized persisted ATS stage.',
        });
        continue;
      }

      const check = this.pipelineService.validateStageTransition(
        currentStage,
        targetStage,
      );
      if (!check.allowed) {
        results.push({
          id: applicationId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'INVALID_STAGE_TRANSITION',
          message: check.reason,
        });
        continue;
      }

      const atomicResult = await this.recruitmentRepo.transitionCandidateStageAtomic({
        tenantId: cmd.tenantId,
        applicationId,
        expectedJobId: cmd.jobId,
        expectedFromStage: currentStage,
        toStage: targetStage,
        actorUserId: cmd.actorUserId,
        reason: trimmedReason,
        reasonCode: cmd.reasonCode?.trim() || null,
        snapshotId: job.snapshotId,
      });

      if (atomicResult.outcome === 'UPDATED') {
        results.push({
          id: applicationId,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        });
      } else if (atomicResult.outcome === 'NOT_FOUND') {
        results.push({
          id: applicationId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'NOT_FOUND',
          message: `Candidate application ${applicationId} not found in job ${cmd.jobId}.`,
        });
      } else {
        results.push({
          id: applicationId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: 'STAGE_CONFLICT',
          message: `Concurrent stage modification: expected "${currentStage}" but found "${atomicResult.currentStage}".`,
        });
      }
    }

    const response = buildBulkActionResponse(results);

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId: cmd.tenantId,
        actorUserId: cmd.actorUserId,
        snapshotId: job.snapshotId,
        action: 'CANDIDATES_BULK_STAGE_UPDATED',
        entityType: 'JobRequisition',
        entityId: cmd.jobId,
        summaryEn: `Bulk stage transition to ${targetStage}: ${response.succeeded}/${response.total} succeeded, ${response.failed} failed`,
        summaryKh: `ប្តូរដំណាក់កាលបេក្ខជនជាក្រុមទៅ ${targetStage}: ជោគជ័យ ${response.succeeded}/${response.total}`,
        beforeAfterJson: {
          after: {
            jobId: cmd.jobId,
            targetStage,
            reason: trimmedReason,
            total: response.total,
            succeeded: response.succeeded,
            failed: response.failed,
            succeededIds: response.results.filter((r) => r.ok).map((r) => r.id),
            failedItems: response.results
              .filter((r) => !r.ok)
              .map((r) => ({ id: r.id, errorCode: r.errorCode })),
          },
        },
      },
      cmd.tenantId,
    );

    return response;
  }

  async listCandidatesForJob(
    jobId: string,
    tenantId: string,
    optionsOrBlindMode: boolean | ListCandidatesOptions = true,
  ): Promise<ListEnvelope<CandidateShortlistItem>> {
    const options: ListCandidatesOptions =
      typeof optionsOrBlindMode === 'boolean'
        ? { blindMode: optionsOrBlindMode }
        : optionsOrBlindMode;
    const requestedBlindMode = options.blindMode ?? true;
    const hasPiiUnmask =
      options.hasPiiUnmask !== undefined
        ? options.hasPiiUnmask === true
        : !requestedBlindMode;
    const q = normalizeBilingualQuery(options.q)?.toLowerCase();
    const sortBy = resolveSortField(
      options.sortBy,
      CANDIDATE_SORT_ALLOWLIST,
      'compositeScore',
    );
    const sortDir: SortDirection =
      options.sortDir === SortDirection.ASC
        ? SortDirection.ASC
        : SortDirection.DESC;
    const dirMultiplier: 1 | -1 = sortDir === SortDirection.ASC ? 1 : -1;
    const limit = clampBoundedLimit(options.limit, 25, 200);
    const includeFacets = Boolean(options.includeFacets);

    // Ensure job exists in tenant before listing candidates
    const job = await this.getJobWithRubric(jobId, tenantId);
    const jobForcesBlind =
      (job as JobWithRubricRecord & { blindMode?: boolean }).blindMode === true;
    const effectiveBlindMode =
      jobForcesBlind || requestedBlindMode || !hasPiiUnmask;

    // Push filtering/sorting/keyset pagination + facets down to SQL whenever safe
    // (blindMode=true OR no search term `q` that requires decrypting AES-256-GCM PII).
    if (
      (effectiveBlindMode || !q) &&
      typeof this.recruitmentRepo.listCandidatesForJob === 'function'
    ) {
      const sqlEnvelope = await this.recruitmentRepo.listCandidatesForJob(
        tenantId,
        jobId,
        {
          blindMode: effectiveBlindMode,
          q,
          stage: options.stage,
          rankTier: options.rankTier,
          channel: options.channel,
          sortBy,
          sortDir: sortDir === SortDirection.ASC ? 'asc' : 'desc',
          cursor: options.cursor,
          limit,
          includeFacets,
        },
      );
      const items: CandidateShortlistItem[] = sqlEnvelope.items.map((row) => {
        const anonymizedCode = `ANON-${row.applicationId.slice(0, 8).toUpperCase()}`;
        const rawPii = effectiveBlindMode
          ? null
          : this.decryptCandidatePiiObject(row.candidatePiiEnc, tenantId);
        const masked = this.pipelineService.applyBlindScreeningMask(
          rawPii,
          anonymizedCode,
          {
            blindMode: requestedBlindMode || jobForcesBlind,
            hasPiiUnmask,
          },
        );
        const parsed = row.parsedCvJson ?? {};
        return {
          applicationId: row.applicationId,
          jobId: row.jobId,
          anonymizedCode,
          blindMode: masked.effectiveBlindMode,
          candidate: masked.candidate,
          sourceChannel: row.sourceChannel,
          stage: row.stage,
          evalStatus: row.evalStatus ?? 'SCORED',
          cvObjectKey: row.cvObjectKey,
          detScore: row.detScore,
          bm25Score: row.bm25Score,
          semanticScore: row.semanticScore,
          compositeScore: row.compositeScore,
          totalScore: row.compositeScore,
          rankTier: normalizeRankTierValue(row.rankTier),
          tier: normalizeRankTierValue(row.rankTier),
          knockoutPassed: Boolean(row.knockoutPassed),
          trustScore:
            typeof row.authenticityFlagsJson?.trustScore === 'number'
              ? (row.authenticityFlagsJson.trustScore as number)
              : null,
          authenticityRiskLevel:
            typeof row.authenticityFlagsJson?.riskLevel === 'string'
              ? (row.authenticityFlagsJson.riskLevel as string)
              : null,
          inferredYearsExperience:
            typeof parsed.inferredYearsExperience === 'number'
              ? (parsed.inferredYearsExperience as number)
              : null,
          inferredEducationTier:
            typeof parsed.inferredEducationTier === 'string'
              ? (parsed.inferredEducationTier as string)
              : null,
          embeddingEngine:
            typeof parsed.embeddingEngine === 'string'
              ? (parsed.embeddingEngine as string)
              : null,
          convertedEmployeeId: row.convertedEmployeeId ?? null,
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      });
      return {
        items,
        pageInfo: sqlEnvelope.pageInfo,
        ...(sqlEnvelope.facets !== undefined ? { facets: sqlEnvelope.facets } : {}),
      };
    }

    const rows = await this.recruitmentRepo.listCandidatesByJob(jobId, tenantId);

    const mapped: CandidateShortlistItem[] = rows.map((row) => {
      const anonymizedCode = `ANON-${row.applicationId.slice(0, 8).toUpperCase()}`;
      const rawPii = effectiveBlindMode
        ? null
        : this.decryptCandidatePiiObject(row.candidatePiiEnc, tenantId);
      const masked = this.pipelineService.applyBlindScreeningMask(
        rawPii,
        anonymizedCode,
        {
          blindMode: requestedBlindMode || jobForcesBlind,
          hasPiiUnmask,
        },
      );

      return {
        applicationId: row.applicationId,
        jobId: row.jobId,
        anonymizedCode,
        blindMode: masked.effectiveBlindMode,
        candidate: masked.candidate,
        sourceChannel: row.sourceChannel,
        stage: row.stage,
        evalStatus: row.evalStatus ?? 'SCORED',
        cvObjectKey: row.cvObjectKey,
        detScore: row.detScore,
        bm25Score: row.bm25Score,
        semanticScore: row.semanticScore,
        compositeScore: row.compositeScore,
        totalScore: row.compositeScore,
        rankTier: normalizeRankTierValue(row.rankTier),
        tier: normalizeRankTierValue(row.rankTier),
        knockoutPassed: Boolean(row.knockoutPassed),
        trustScore:
          typeof row.authenticityFlagsJson?.trustScore === 'number'
            ? (row.authenticityFlagsJson.trustScore as number)
            : null,
        authenticityRiskLevel:
          typeof row.authenticityFlagsJson?.riskLevel === 'string'
            ? (row.authenticityFlagsJson.riskLevel as string)
            : null,
        inferredYearsExperience:
          typeof row.parsedCvJson?.inferredYearsExperience === 'number'
            ? (row.parsedCvJson.inferredYearsExperience as number)
            : null,
        inferredEducationTier:
          typeof row.parsedCvJson?.inferredEducationTier === 'string'
            ? (row.parsedCvJson.inferredEducationTier as string)
            : null,
        embeddingEngine:
          typeof row.parsedCvJson?.embeddingEngine === 'string'
            ? (row.parsedCvJson.embeddingEngine as string)
            : null,
        convertedEmployeeId: row.convertedEmployeeId ?? null,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });

    const normalizedStageFilter = normalizeFacetKey(options.stage);
    const normalizedRankTierFilter = normalizeRankTierValue(options.rankTier);
    const normalizedChannelFilter = normalizeFacetKey(options.channel);

    const queryMatched = q
      ? mapped.filter((item) => {
          const haystackParts = [
            item.applicationId,
            item.anonymizedCode,
            item.sourceChannel,
            item.stage,
            item.rankTier ?? '',
          ];
          if (!effectiveBlindMode) {
            haystackParts.push(item.cvObjectKey);
            if (item.candidate) {
              haystackParts.push(
                item.candidate.name ?? '',
                item.candidate.email ?? '',
                item.candidate.phone ?? '',
                item.candidate.fileName ?? '',
              );
            }
          }
          return haystackParts.join(' ').toLowerCase().includes(q);
        })
      : mapped;

    const facets = includeFacets
      ? {
          rankTier: CANONICAL_RANK_TIERS.map((tier) => ({
            value: tier,
            count: queryMatched.filter(
              (item) => normalizeRankTierValue(item.rankTier) === tier,
            ).length,
          })),
          stage: buildFacetBuckets(
            queryMatched.map((item) => ({
              value: normalizeFacetKey(item.stage),
              count: 1,
            })),
          ),
          channel: buildFacetBuckets(
            queryMatched.map((item) => ({
              value: normalizeFacetKey(item.sourceChannel),
              count: 1,
            })),
          ),
        }
      : undefined;

    const filtered = queryMatched.filter((item) => {
      if (
        normalizedStageFilter &&
        normalizeFacetKey(item.stage) !== normalizedStageFilter
      ) {
        return false;
      }
      if (
        normalizedRankTierFilter &&
        normalizeRankTierValue(item.rankTier) !== normalizedRankTierFilter
      ) {
        return false;
      }
      if (
        normalizedChannelFilter &&
        normalizeFacetKey(item.sourceChannel) !== normalizedChannelFilter
      ) {
        return false;
      }
      return true;
    });

    filtered.sort((a, b) => {
      const cmp = compareNullablePrimitive(
        getCandidateSortValue(a, sortBy),
        getCandidateSortValue(b, sortBy),
        dirMultiplier,
      );
      if (cmp !== 0) return cmp;
      return a.applicationId.localeCompare(b.applicationId) * dirMultiplier;
    });

    const decodedCursor = decodeCursor<{
      sortBy?: string;
      sortVal?: string | number | null;
      id?: string;
    }>(options.cursor);

    const afterCursor =
      decodedCursor &&
      typeof decodedCursor.id === 'string' &&
      decodedCursor.sortBy === sortBy
        ? filtered.filter((item) => {
            const itemVal = getCandidateSortValue(item, sortBy);
            const cursorVal =
              decodedCursor.sortVal === undefined ? null : decodedCursor.sortVal;
            const cmp = compareNullablePrimitive(itemVal, cursorVal, dirMultiplier);
            if (cmp > 0) return true;
            if (cmp < 0) return false;
            return (
              item.applicationId.localeCompare(decodedCursor.id!) * dirMultiplier > 0
            );
          })
        : filtered;

    const hasNextPage = afterCursor.length > limit;
    const items = afterCursor.slice(0, limit);
    const lastItem = items.length > 0 ? items[items.length - 1] : null;
    const nextCursor =
      hasNextPage && lastItem
        ? encodeCursor({
            sortBy,
            ...(getCandidateSortValue(lastItem, sortBy) !== null
              ? {
                  sortVal: getCandidateSortValue(lastItem, sortBy) as
                    | string
                    | number,
                }
              : {}),
            id: lastItem.applicationId,
          })
        : null;

    return {
      items,
      pageInfo: {
        nextCursor,
        hasNextPage,
        limit,
        total: filtered.length,
      },
      ...(facets !== undefined ? { facets } : {}),
    };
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
    const candidatePiiEnc = this.fieldEncryptionService.encrypt(
      piiPayload,
      FieldEncryptionService.formatAad(
        cmd.tenantId,
        CANDIDATE_APPLICATIONS_TABLE,
        CANDIDATE_PII_ENC_COLUMN,
      ),
    );

    return this.scoreAndPersistCandidate({
      tenantId: cmd.tenantId,
      actorUserId: cmd.actorUserId,
      job,
      parsedCv,
      candidateName: cmd.candidateName,
      candidateEmail: cmd.candidateEmail,
      candidatePhone: cmd.candidatePhone,
      safeFileName,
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

    const rawPiiInput =
      cmd.candidatePiiEnc ??
      JSON.stringify({
        name: cmd.candidateName ?? null,
        email: cmd.candidateEmail ?? null,
        phone: cmd.candidatePhone ?? null,
      });
    const candidatePiiEnc =
      this.encryptFieldWithAad(
        cmd.tenantId,
        CANDIDATE_APPLICATIONS_TABLE,
        CANDIDATE_PII_ENC_COLUMN,
        rawPiiInput,
      ) ??
      this.fieldEncryptionService.encrypt(
        JSON.stringify({ name: null, email: null, phone: null }),
        FieldEncryptionService.formatAad(
          cmd.tenantId,
          CANDIDATE_APPLICATIONS_TABLE,
          CANDIDATE_PII_ENC_COLUMN,
        ),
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
    candidateEmail?: string;
    candidatePhone?: string;
    safeFileName?: string;
    candidatePiiEnc: string;
    sourceChannel: string;
    cvObjectKey: string;
    jobDescriptionText?: string;
    yearsSinceRelevantExperience?: number;
    educationTier?: EducationTier;
    auditAction: string;
  }): Promise<EvaluateCandidateOutcome> {
    const { job, parsedCv } = params;

    const bundle = await this.resolvedOrchestrator.runGlassBoxEvaluation({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      job,
      parsedCv,
      candidateName: params.candidateName,
      candidateEmail: params.candidateEmail,
      candidatePhone: params.candidatePhone,
      jobDescriptionText: params.jobDescriptionText,
      yearsSinceRelevantExperience: params.yearsSinceRelevantExperience,
      educationTier: params.educationTier,
    });

    const blindScreen = bundle.blindScreen;
    const evaluation = bundle.evaluation;

    // Enrich candidatePiiEnc when upload omitted contact fields and parser auto-extracted them
    let effectivePiiEnc = params.candidatePiiEnc;
    if (
      !params.candidateName &&
      !params.candidateEmail &&
      !params.candidatePhone &&
      (bundle.resolvedCandidateName ||
        bundle.resolvedCandidateEmail ||
        bundle.resolvedCandidatePhone)
    ) {
      effectivePiiEnc = this.fieldEncryptionService.encrypt(
        JSON.stringify({
          name: bundle.resolvedCandidateName,
          email: bundle.resolvedCandidateEmail,
          phone: bundle.resolvedCandidatePhone,
          ...(params.safeFileName ? { fileName: params.safeFileName } : {}),
        }),
        FieldEncryptionService.formatAad(
          params.tenantId,
          CANDIDATE_APPLICATIONS_TABLE,
          CANDIDATE_PII_ENC_COLUMN,
        ),
      );
    }

    const savedCandidate = await this.recruitmentRepo.saveCandidateAndParsedCv(
      {
        tenantId: params.tenantId,
        jobId: job.jobId,
        candidatePiiEnc: effectivePiiEnc,
        sourceChannel: params.sourceChannel,
        cvObjectKey: params.cvObjectKey,
        detScore: evaluation.scores.detScore,
        bm25Score: evaluation.scores.bm25Score,
        semanticScore: evaluation.scores.semanticScore,
        compositeScore: evaluation.scores.compositeScore,
        rankTier: evaluation.rankTier,
        knockoutPassed: evaluation.knockoutPassed,
        stage: 'SCREENING',
        evalStatus: 'SCORED',
        parsedCvJson: bundle.parsedCvJson,
        scrubbedText: blindScreen.scrubbedText,
        evidenceSpansJson: bundle.evidenceSpans,
        authenticityFlagsJson:
          bundle.authenticityReport as unknown as Record<string, unknown>,
        criteriaVerdictsJson: bundle.criteriaMatrix.verdicts,
      },
      params.tenantId,
    );
    const candidate: SavedCandidateRecord = {
      applicationId: savedCandidate.applicationId,
      tenantId: savedCandidate.tenantId,
      jobId: savedCandidate.jobId,
      sourceChannel: savedCandidate.sourceChannel,
      cvObjectKey: savedCandidate.cvObjectKey,
      detScore: savedCandidate.detScore,
      bm25Score: savedCandidate.bm25Score,
      semanticScore: savedCandidate.semanticScore,
      compositeScore: savedCandidate.compositeScore,
      rankTier: savedCandidate.rankTier,
      knockoutPassed: savedCandidate.knockoutPassed,
      stage: savedCandidate.stage,
      evalStatus: savedCandidate.evalStatus ?? 'SCORED',
      convertedEmployeeId: savedCandidate.convertedEmployeeId,
      createdAt: savedCandidate.createdAt,
      updatedAt: savedCandidate.updatedAt,
    };

    await this.recruitmentRepo.upsertCvVectorPgvector(
      candidate.applicationId,
      evaluation.cvEmbedding,
      params.tenantId,
    );

    const trace = await this.recruitmentRepo.saveEvaluationTrace(
      {
        snapshotId: bundle.snapshotId,
        tenantId: params.tenantId,
        targetRecordId: candidate.applicationId,
        factsSummary: {
          jobId: job.jobId,
          matchedSkillsCount: evaluation.skillMatch.matchCount,
          requiredSkillsCount: job.requiredSkills.length,
          knockoutPassed: evaluation.knockoutPassed,
          usedOcr: parsedCv.usedOcr,
          embeddingEngine: bundle.embeddingEngine,
          trustScore: bundle.authenticityReport.trustScore,
          snapshotSource: bundle.snapshotSource,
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
          frozenHash: bundle.frozenHash,
          pipelineTraceId: bundle.pipelineTraceId,
          stageTimingsMs: bundle.stageTimingsMs,
        },
      },
      params.tenantId,
    );

    await this.recruitmentRepo.appendCandidateStageEvent?.(params.tenantId, {
      applicationId: candidate.applicationId,
      jobId: job.jobId,
      fromStage: null,
      toStage: 'SCREENING',
      reasonCode: 'CV_EVALUATED',
      reasonNote: `Evaluated -> Tier ${evaluation.rankTier} (${evaluation.scores.compositeScore})`,
      actorUserId: params.actorUserId,
    });

    await this.resolvedOrchestrator.notifyTierAIfEligible({
      tenantId: params.tenantId,
      job,
      candidate,
      evaluation,
      actorUserId: params.actorUserId,
    });

    await this.recruitmentRepo.appendWormAuditLog(
      {
        tenantId: params.tenantId,
        actorUserId: params.actorUserId,
        snapshotId: bundle.snapshotId,
        action: params.auditAction,
        entityType: 'CandidateApplication',
        entityId: candidate.applicationId,
        summaryEn: `Evaluated candidate ${candidate.applicationId} -> Tier ${evaluation.rankTier} ($0.00 cost)`,
        beforeAfterJson: {
          jobId: job.jobId,
          rankTier: evaluation.rankTier,
          knockoutPassed: evaluation.knockoutPassed,
          compositeScore: evaluation.scores.compositeScore,
          embeddingEngine: bundle.embeddingEngine,
          trustScore: bundle.authenticityReport.trustScore,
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
    reasonCode?: string,
  ): Promise<PersistedStageTransitionResult> {
    const existing = await this.recruitmentRepo.findCandidateById(applicationId, tenantId);
    if (!existing) {
      throw new NotFoundException(`Candidate application ${applicationId} not found.`);
    }

    const currentStage = parseStageStrict(existing.stage);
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
      reasonCode: reasonCode ?? null,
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

    const hireDate = parseStrictIsoCalendarDate(cmd.hireDate, 'hireDate');

    let validTo: Date | null = null;
    let cumulativeFdcMonths = 0;
    if (cmd.contractType === 'FDC') {
      if (!cmd.validTo || !cmd.validTo.trim()) {
        throw new BadRequestException(
          'validTo date is required when contractType is "FDC".',
        );
      }
      validTo = parseStrictIsoCalendarDate(cmd.validTo, 'validTo');
      if (validTo.getTime() <= hireDate.getTime()) {
        throw new BadRequestException('FDC validTo date must be after hireDate.');
      }
      cumulativeFdcMonths = computeFdcDurationMonths(hireDate, validTo);
      if (cumulativeFdcMonths >= FDC_STATUTORY_MAX_MONTHS) {
        throw new BadRequestException(
          `FDC contract duration (${cumulativeFdcMonths} months) meets or exceeds the ${FDC_STATUTORY_MAX_MONTHS}-month statutory cap (Cambodian Labor Law Art. 67).`,
        );
      }
    } else if (cmd.validTo && cmd.validTo.trim()) {
      validTo = parseStrictIsoCalendarDate(cmd.validTo, 'validTo');
      if (validTo.getTime() < hireDate.getTime()) {
        throw new BadRequestException('validTo date must be on or after hireDate.');
      }
    }

    const baseSalaryStr = String(cmd.baseSalary ?? '').trim();
    let parsedSalary: Decimal;
    try {
      if (!STRICT_SALARY_DECIMAL_REGEX.test(baseSalaryStr)) {
        throw new Error('Invalid decimal format');
      }
      parsedSalary = new Decimal(baseSalaryStr);
    } catch {
      throw new BadRequestException('baseSalary must be a positive decimal number.');
    }
    if (
      !parsedSalary.isFinite() ||
      parsedSalary.lte(0) ||
      parsedSalary.gt(MAX_CONVERSION_SALARY)
    ) {
      throw new BadRequestException(
        `baseSalary must be a positive number up to ${MAX_CONVERSION_SALARY.toFixed(0)}.`,
      );
    }

    const normalizedCurrency =
      (cmd.salaryCurrency ?? 'USD').trim().toUpperCase() || 'USD';
    if (!SALARY_CURRENCY_REGEX.test(normalizedCurrency)) {
      throw new BadRequestException(
        'salaryCurrency must be a 3-8 letter currency code (e.g. USD, KHR).',
      );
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

    const storedPii = this.decryptCandidatePiiObject(
      existingCandidate.candidatePiiEnc,
      cmd.tenantId,
    );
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

    const phoneEnc = this.encryptFieldWithAad(
      cmd.tenantId,
      EMPLOYEES_TABLE,
      EMPLOYEE_PHONE_ENC_COLUMN,
      rawPhone,
    );
    const emailEnc = this.encryptFieldWithAad(
      cmd.tenantId,
      EMPLOYEES_TABLE,
      EMPLOYEE_EMAIL_ENC_COLUMN,
      rawEmail,
    );
    const nationalIdEnc = this.encryptFieldWithAad(
      cmd.tenantId,
      EMPLOYEES_TABLE,
      EMPLOYEE_NATIONAL_ID_ENC_COLUMN,
      rawNationalId,
    );
    const baseSalaryEnc = this.fieldEncryptionService.encrypt(
      baseSalaryStr,
      FieldEncryptionService.formatAad(
        cmd.tenantId,
        EMPLOYMENT_CONTRACTS_TABLE,
        CONTRACT_BASE_SALARY_ENC_COLUMN,
      ),
    );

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

    const converted = await this.recruitmentRepo.convertHiredCandidateToEmployeeAtomic({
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
      salaryCurrency: normalizedCurrency,
      validTo,
      cumulativeFdcMonths,
      probationMonths: cmd.probationMonths ?? 3,
      handoffMetadata: {
        ...handoff,
        defaultRoleId: job.defaultRoleId ?? null,
      },
    });

    if (this.ecosystemService) {
      try {
        this.ecosystemService.emitCandidateConvertedEvent({
          tenantId: cmd.tenantId,
          applicationId: cmd.applicationId,
          jobId: job.jobId,
          employeeId: converted.employeeId,
          employeeCode: converted.employeeCode,
          fullNameEn,
          fullNameKh,
          branchId: converted.branchId,
          departmentId: converted.departmentId,
          contractId: converted.contractId,
          contractType: cmd.contractType,
          defaultRoleId: converted.defaultRoleId ?? job.defaultRoleId ?? null,
          actorUserId: cmd.actorUserId,
        });
      } catch (err) {
        this.logger.warn(
          `Non-fatal candidate converted event emission skipped for ${converted.employeeId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      try {
        await this.ecosystemService.compileAndStoreEmploymentContractPdf({
          tenantId: cmd.tenantId,
          employeeId: converted.employeeId,
          employeeCode: converted.employeeCode,
          contractId: converted.contractId,
          branchId: converted.branchId,
          fullNameEn,
          fullNameKh,
          positionTitle: job.jobTitle,
          contractType: cmd.contractType,
          baseSalaryUsd: baseSalaryStr,
          salaryCurrency: normalizedCurrency,
          validFrom: hireDate.toISOString().slice(0, 10),
          validTo: validTo ? validTo.toISOString().slice(0, 10) : null,
          hireDate: hireDate.toISOString().slice(0, 10),
        });
      } catch (err) {
        this.logger.warn(
          `Non-fatal contract PDF compilation skipped for employee ${converted.employeeId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      ...converted,
      defaultRoleId: converted.defaultRoleId ?? job.defaultRoleId ?? null,
    };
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
    const boundedTopK = clampBoundedLimit(topK, 10, 100);
    await this.getJobWithRubric(jobId, tenantId);
    return this.recruitmentRepo.querySemanticTopK(
      jobId,
      queryEmbedding,
      boundedTopK,
      tenantId,
    );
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
    const boundedLimit = clampBoundedLimit(limit, 10, 100);
    const embedded = await this.resolvedOrchestrator
      .runQueryEmbedding(trimmed)
      .catch(() => null);
    const queryEmbedding =
      embedded ?? this.hybridScoringService.computeLocalHashEmbedding384(trimmed);
    return this.recruitmentRepo.querySemanticTopK(
      jobId,
      queryEmbedding,
      boundedLimit,
      tenantId,
    );
  }

  async getChannelAnalytics(
    tenantId: string,
    jobId?: string,
  ): Promise<ChannelAnalyticsResponse> {
    if (jobId) {
      await this.getJobWithRubric(jobId, tenantId);
    }
    const [rows, jobStatusCounts] = await Promise.all([
      this.recruitmentRepo.listChannelEntries(tenantId, jobId),
      this.recruitmentRepo.getJobStatusCounts(tenantId),
    ]);
    const entries: ChannelApplicationEntry[] = rows.map((row) => ({
      sourceChannel: row.sourceChannel,
      stage: parseStage(row.stage),
    }));
    return {
      channels: this.pipelineService.summarizeChannelAnalytics(entries),
      openJobsCount: jobStatusCounts.OPEN,
      jobStatusCounts,
    };
  }

  summarizeChannelAnalytics(
    entries: ChannelApplicationEntry[],
  ): ChannelAnalyticsSummary[] {
    return this.pipelineService.summarizeChannelAnalytics(entries);
  }
}
