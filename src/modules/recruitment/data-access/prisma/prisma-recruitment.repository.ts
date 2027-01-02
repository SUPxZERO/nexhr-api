import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  decodeCursor,
  encodeCursor,
  type ListEnvelope,
} from '../../../../common/dto/list-query.dto';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../../common/utils/bilingual-search.util';
import { isValidUuid } from '../../../../common/utils/uuid.util';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import {
  AppendCandidateStageEventInput,
  CandidateEvalStatus,
  CandidateParsedCvInput,
  CandidateStageEventRecord,
  CandidateWithPiiRecord,
  ChannelEntryRecord,
  ConvertCandidateToEmployeeRepoInput,
  ConvertCandidateToEmployeeRepoResult,
  CorpusDocumentStats,
  CreateJobInput,
  EvaluationTraceInput,
  EvaluationTraceRecord,
  InterviewRecommendation,
  InterviewScorecardRecord,
  IRecruitmentRepository,
  JobStatusCountsRecord,
  JobWithRubricRecord,
  ListCandidatesSqlEnvelope,
  ListCandidatesSqlOptions,
  ListJobsFilter,
  RecruitmentContractType,
  RecruitmentJobStatus,
  RecruitmentPayBasis,
  RecruitmentRankTier,
  RubricWeightsRecord,
  RuleExecutionTraceDetailRecord,
  SavedCandidateRecord,
  SemanticCandidateMatch,
  SkillGraphEdgeRecord,
  SkillGraphRelationType,
  TalentRediscoveryMatch,
  TransitionStageAtomicInput,
  TransitionStageAtomicOutcome,
  UpdateCandidateEvaluationInput,
  UpdateCandidateOfferLetterInput,
  UpdateJobInput,
  UpsertInterviewScorecardInput,
  UpsertSkillGraphEdgeInput,
  WormAuditInput,
} from '../interfaces/recruitment.repository.interface';

const JOB_SORT_ALLOWLIST: Record<
  string,
  'createdAt' | 'updatedAt' | 'jobTitle' | 'status' | 'headcount'
> = {
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  jobTitle: 'jobTitle',
  status: 'status',
  headcount: 'headcount',
};

type CandidateSqlSortField =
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

const CANDIDATE_SORT_ALLOWLIST: Record<string, CandidateSqlSortField> = {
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

const NULLABLE_CANDIDATE_SORT_FIELDS = new Set<CandidateSqlSortField>([
  'compositeScore',
  'detScore',
  'bm25Score',
  'semanticScore',
  'rankTier',
]);

const NUMERIC_CANDIDATE_SORT_FIELDS = new Set<CandidateSqlSortField>([
  'compositeScore',
  'detScore',
  'bm25Score',
  'semanticScore',
]);

const DATE_CANDIDATE_SORT_FIELDS = new Set<CandidateSqlSortField>([
  'createdAt',
  'updatedAt',
]);

const CANONICAL_RANK_TIERS: readonly RecruitmentRankTier[] = ['A', 'B', 'C', 'D'];

const VALID_EVAL_STATUSES = new Set<CandidateEvalStatus>([
  'QUEUED',
  'PARSING',
  'SCORED',
  'FAILED',
]);

const VALID_ATS_STAGES = new Set<string>([
  'APPLIED',
  'SCREENING',
  'SCREENED',
  'SHORTLISTED',
  'INTERVIEW',
  'OFFER',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
]);

const VALID_RECOMMENDATIONS = new Set<InterviewRecommendation>([
  'STRONG_HIRE',
  'HIRE',
  'NEUTRAL',
  'NO_HIRE',
  'STRONG_NO_HIRE',
]);

const VALID_SKILL_RELATIONS = new Set<SkillGraphRelationType>([
  'SYNONYM_OF',
  'ADJACENT_TO',
  'PARENT_OF',
  'IMPLIES',
]);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const ANON_PREFIX_RE = /^(?:anon-)?([0-9a-f]{2,8})$/i;
const MAX_COMPARISON_IDS = 50;
const MAX_CORPUS_DOCS = 1000;
const DEFAULT_CORPUS_DOCS = 500;

interface PrismaJobRow {
  jobId: string;
  tenantId: string;
  departmentId: string;
  snapshotId: string;
  defaultRoleId?: string | null;
  jobTitle: string;
  jobDescription?: string | null;
  requiredSkills: string[];
  rubricWeights: unknown;
  customFields?: unknown;
  headcount: number;
  status: string;
  version?: number;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaCandidateRow {
  applicationId: string;
  tenantId: string;
  jobId: string;
  candidatePiiEnc: string;
  sourceChannel: string;
  cvObjectKey: string;
  detScore: { toNumber?: () => number } | number | string | null;
  bm25Score: { toNumber?: () => number } | number | string | null;
  semanticScore: { toNumber?: () => number } | number | string | null;
  compositeScore: { toNumber?: () => number } | number | string | null;
  rankTier: string | null;
  knockoutPassed?: boolean;
  stage: string;
  evalStatus?: string;
  parsedCvJson?: unknown;
  scrubbedText?: string | null;
  evidenceSpansJson?: unknown;
  authenticityFlagsJson?: unknown;
  criteriaVerdictsJson?: unknown;
  customFields?: unknown;
  offerLetterObjectKey?: string | null;
  offerLetterSha256?: string | null;
  offerMetadataJson?: unknown;
  convertedEmployeeId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaTraceRow {
  snapshotId: string;
  traceSeq: number;
  tenantId: string;
  moduleKey?: string;
  targetRecordId: string;
  factsSummary?: unknown;
  filterVerdict: string;
  rankPosition: number | null;
  explainJson?: unknown;
  executedAt: Date;
}

interface PrismaStageEventRow {
  eventId: string;
  tenantId: string;
  applicationId: string;
  jobId: string;
  fromStage: string | null;
  toStage: string;
  reasonCode: string | null;
  reasonNote: string | null;
  actorUserId: string | null;
  createdAt: Date;
}

interface PrismaInterviewScorecardRow {
  scorecardId: string;
  tenantId: string;
  applicationId: string;
  jobId: string;
  interviewerUserId: string;
  criteriaRatingsJson: unknown;
  overallRating: { toNumber?: () => number } | number | string;
  recommendation: string;
  strengthsNote: string | null;
  concernsNote: string | null;
  blindModeUsed: boolean;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaSkillGraphEdgeRow {
  edgeId: string;
  tenantId: string;
  sourceSkill: string;
  targetSkill: string;
  relationType: string;
  transferWeight: { toNumber?: () => number } | number | string;
  aliasesKm: string[];
  aliasesEn: string[];
  domainTag: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaEmployeeCreatedRow {
  employeeId: string;
  employeeCode: string;
  branchId: string;
  departmentId: string;
  hireDate: Date;
}

interface PrismaContractCreatedRow {
  contractId: string;
  contractType: string;
  status: string;
  validTo: Date | null;
}

interface SemanticRawRow {
  application_id: string;
  job_id: string;
  source_channel: string;
  stage: string;
  rank_tier: string | null;
  composite_score: number | string | null;
  cosine_similarity: number | string;
}

interface TalentRediscoveryRawRow {
  application_id: string;
  job_id: string;
  original_job_title: string;
  source_channel: string;
  stage: string;
  rank_tier: string | null;
  det_score: number | string | null;
  bm25_score: number | string | null;
  semantic_score: number | string | null;
  composite_score: number | string | null;
  knockout_passed: boolean | null;
  converted_employee_id: string | null;
  cosine_similarity: number | string;
  created_at: Date | string;
}

interface GroupByFacetRow {
  rankTier?: string | null;
  stage?: string | null;
  sourceChannel?: string | null;
  _count?: { _all?: number };
}

interface RecruitmentTxClient {
  branch: {
    findFirst: (args: {
      where: { branchId: string; tenantId: string };
      select?: { branchId: true };
    }) => Promise<{ branchId: string } | null>;
  };
  department: {
    findFirst: (args: {
      where: { departmentId: string; tenantId: string };
      select?: { departmentId: true; defaultRoleId?: true };
    }) => Promise<{ departmentId: string; defaultRoleId?: string | null } | null>;
  };
  role?: {
    findFirst: (args: {
      where: { roleId: string; tenantId: string };
      select?: { roleId: true };
    }) => Promise<{ roleId: string } | null>;
  };
  employee: {
    findFirst: (args: {
      where: { tenantId: string; employeeCode: string };
      select?: { employeeId: true };
    }) => Promise<{ employeeId: string } | null>;
    create: (args: {
      data: {
        tenantId: string;
        branchId: string;
        departmentId: string;
        employeeCode: string;
        fullNameEn: string;
        fullNameKh: string;
        hireDate: Date;
        nationalIdEnc: string | null;
        status: string;
        customFields: Record<string, unknown>;
      };
    }) => Promise<PrismaEmployeeCreatedRow>;
  };
  employmentContract: {
    create: (args: {
      data: {
        tenantId: string;
        employeeId: string;
        contractType: RecruitmentContractType;
        payBasis: RecruitmentPayBasis;
        baseSalaryEnc: string;
        salaryCurrency: string;
        validFrom: Date;
        validTo: Date | null;
        cumulativeFdcMonths: number;
        probationMonths: number;
        status: 'RUNNING';
      };
    }) => Promise<PrismaContractCreatedRow>;
  };
  jobRequisition: {
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, 'asc' | 'desc'>;
      take?: number;
      select?: { status: true };
    }) => Promise<PrismaJobRow[]>;
    findFirst: (args: {
      where: { jobId: string; tenantId?: string };
    }) => Promise<PrismaJobRow | null>;
    create: (args: {
      data: Record<string, unknown>;
    }) => Promise<PrismaJobRow>;
    update: (args: {
      where: { jobId: string; tenantId: string };
      data: Record<string, unknown>;
    }) => Promise<PrismaJobRow>;
    updateMany?: (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
  };
  candidateApplication: {
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: unknown;
      take?: number;
      select?: Record<string, boolean>;
    }) => Promise<PrismaCandidateRow[]>;
    findFirst: (args: {
      where: { applicationId: string; tenantId: string };
    }) => Promise<PrismaCandidateRow | null>;
    count: (args: {
      where: Record<string, unknown>;
    }) => Promise<number>;
    create: (args: {
      data: Record<string, unknown>;
    }) => Promise<PrismaCandidateRow>;
    updateMany?: (args: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => Promise<{ count: number }>;
    groupBy?: (args: {
      by: string[];
      where: Record<string, unknown>;
      _count: { _all: true };
    }) => Promise<GroupByFacetRow[]>;
  };
  candidateStageEvent?: {
    create: (args: {
      data: Record<string, unknown>;
    }) => Promise<PrismaStageEventRow>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, 'asc' | 'desc'>;
      take?: number;
    }) => Promise<PrismaStageEventRow[]>;
  };
  interviewScorecard?: {
    upsert: (args: {
      where: {
        tenantId_applicationId_interviewerUserId: {
          tenantId: string;
          applicationId: string;
          interviewerUserId: string;
        };
      };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) => Promise<PrismaInterviewScorecardRow>;
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Record<string, 'asc' | 'desc'>;
      take?: number;
    }) => Promise<PrismaInterviewScorecardRow[]>;
  };
  skillGraphEdge?: {
    findMany: (args: {
      where: Record<string, unknown>;
      orderBy?: Array<Record<string, 'asc' | 'desc'>>;
      take?: number;
    }) => Promise<PrismaSkillGraphEdgeRow[]>;
    upsert: (args: {
      where: {
        tenantId_sourceSkill_targetSkill_relationType: {
          tenantId: string;
          sourceSkill: string;
          targetSkill: string;
          relationType: string;
        };
      };
      create: Record<string, unknown>;
      update: Record<string, unknown>;
    }) => Promise<PrismaSkillGraphEdgeRow>;
    deleteMany: (args: {
      where: { tenantId: string; edgeId: string };
    }) => Promise<{ count: number }>;
  };
  ruleExecutionTrace: {
    aggregate: (args: {
      where: { snapshotId: string; tenantId: string };
      _max: { traceSeq: true };
    }) => Promise<{ _max: { traceSeq: number | null } }>;
    create: (args: {
      data: {
        snapshotId: string;
        traceSeq: number;
        tenantId: string;
        moduleKey: 'RECRUITMENT';
        targetRecordId: string;
        factsSummary: Record<string, unknown>;
        filterVerdict: string;
        rankPosition: number | null;
        explainJson: Record<string, unknown>;
      };
    }) => Promise<PrismaTraceRow>;
    findMany?: (args: {
      where: Record<string, unknown>;
      orderBy?: Array<Record<string, 'asc' | 'desc'>>;
      take?: number;
    }) => Promise<PrismaTraceRow[]>;
  };
  wormAuditLog: {
    create: (args: {
      data: {
        tenantId: string;
        actorUserId: string;
        actorKind: 'HUMAN';
        snapshotId?: string | null;
        action: string;
        entityType: string;
        entityId?: string | null;
        summaryEn?: string | null;
        summaryKh?: string | null;
        beforeAfterJson: Record<string, unknown>;
      };
    }) => Promise<unknown>;
  };
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>;
  $queryRaw: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
}

const DEFAULT_RUBRIC_WEIGHTS: RubricWeightsRecord = {
  detWeight: 0.45,
  bm25Weight: 0.3,
  semanticWeight: 0.25,
  knockoutSkills: [],
  preferredEducationTier: 'BACHELOR',
  recencyMultipliers: {
    current: 1.2,
    recent: 1.0,
    older: 0.8,
  },
};

function toNullableNumber(
  value: { toNumber?: () => number } | number | string | null | undefined,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value.toNumber === 'function') {
    const n = value.toNumber();
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toJsonRecordOrNull(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function toPrismaNullableJson(
  value: unknown,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.DbNull;
  return value as Prisma.InputJsonValue;
}

const EMBEDDING_DIM = 384;
const DANGEROUS_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeOwnKey(obj: object, key: string): boolean {
  return (
    !DANGEROUS_PROTOTYPE_KEYS.has(key) &&
    Object.prototype.hasOwnProperty.call(obj, key)
  );
}

function toRubricWeights(raw: unknown): RubricWeightsRecord {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_RUBRIC_WEIGHTS;
  }
  const obj = raw as Record<string, unknown>;
  const nested =
    isSafeOwnKey(obj, 'weights') &&
    obj.weights &&
    typeof obj.weights === 'object'
      ? (obj.weights as Record<string, unknown>)
      : undefined;

  const pickWeight = (
    flatKey: 'detWeight' | 'bm25Weight' | 'semanticWeight',
    nestedKey: 'det' | 'bm25' | 'sem',
    fallback: number,
  ): number => {
    if (isSafeOwnKey(obj, flatKey)) {
      const flatVal = obj[flatKey];
      if (typeof flatVal === 'number' && Number.isFinite(flatVal)) {
        return Math.min(100, Math.max(0, flatVal));
      }
    }
    if (nested && isSafeOwnKey(nested, nestedKey)) {
      const nestedVal = nested[nestedKey];
      if (typeof nestedVal === 'number' && Number.isFinite(nestedVal)) {
        return Math.min(100, Math.max(0, nestedVal));
      }
    }
    return Math.min(100, Math.max(0, fallback));
  };

  const preferredRaw = isSafeOwnKey(obj, 'preferredEducationTier')
    ? obj.preferredEducationTier
    : undefined;
  const preferredEducationTier: RubricWeightsRecord['preferredEducationTier'] =
    preferredRaw === 'HIGH_SCHOOL' ||
    preferredRaw === 'ASSOCIATE' ||
    preferredRaw === 'BACHELOR' ||
    preferredRaw === 'MASTER' ||
    preferredRaw === 'PHD'
      ? preferredRaw
      : 'BACHELOR';

  const recencyRaw =
    isSafeOwnKey(obj, 'recencyMultipliers') &&
    obj.recencyMultipliers &&
    typeof obj.recencyMultipliers === 'object'
      ? (obj.recencyMultipliers as Record<string, unknown>)
      : undefined;
  const defaultRecency = DEFAULT_RUBRIC_WEIGHTS.recencyMultipliers as {
    current: number;
    recent: number;
    older: number;
  };
  const pickRecency = (key: 'current' | 'recent' | 'older'): number => {
    const val = recencyRaw && isSafeOwnKey(recencyRaw, key) ? recencyRaw[key] : undefined;
    return typeof val === 'number' && Number.isFinite(val)
      ? Math.min(10, Math.max(0, val))
      : defaultRecency[key];
  };

  const minYearsRaw = isSafeOwnKey(obj, 'minYearsExperience')
    ? obj.minYearsExperience
    : undefined;
  const minYearsExperience =
    typeof minYearsRaw === 'number' && Number.isFinite(minYearsRaw) && minYearsRaw >= 0
      ? Math.min(60, minYearsRaw)
      : undefined;

  const cutoffsRaw =
    isSafeOwnKey(obj, 'tierCutoffs') &&
    obj.tierCutoffs &&
    typeof obj.tierCutoffs === 'object'
      ? (obj.tierCutoffs as Record<string, unknown>)
      : undefined;
  const tierCutoffs =
    cutoffsRaw &&
    typeof cutoffsRaw.A === 'number' &&
    typeof cutoffsRaw.B === 'number' &&
    typeof cutoffsRaw.C === 'number' &&
    Number.isFinite(cutoffsRaw.A) &&
    Number.isFinite(cutoffsRaw.B) &&
    Number.isFinite(cutoffsRaw.C)
      ? {
          A: Math.max(0, Math.min(100, cutoffsRaw.A)),
          B: Math.max(0, Math.min(100, cutoffsRaw.B)),
          C: Math.max(0, Math.min(100, cutoffsRaw.C)),
        }
      : undefined;

  return {
    detWeight: pickWeight('detWeight', 'det', DEFAULT_RUBRIC_WEIGHTS.detWeight),
    bm25Weight: pickWeight('bm25Weight', 'bm25', DEFAULT_RUBRIC_WEIGHTS.bm25Weight),
    semanticWeight: pickWeight(
      'semanticWeight',
      'sem',
      DEFAULT_RUBRIC_WEIGHTS.semanticWeight,
    ),
    knockoutSkills:
      isSafeOwnKey(obj, 'knockoutSkills') && Array.isArray(obj.knockoutSkills)
        ? obj.knockoutSkills
            .filter((s): s is string => typeof s === 'string')
            .slice(0, 100)
        : [],
    preferredEducationTier,
    ...(minYearsExperience !== undefined ? { minYearsExperience } : {}),
    ...(tierCutoffs !== undefined ? { tierCutoffs } : {}),
    recencyMultipliers: {
      current: pickRecency('current'),
      recent: pickRecency('recent'),
      older: pickRecency('older'),
    },
  };
}

function formatPgVector(embedding: number[]): string {
  if (!Array.isArray(embedding) || embedding.length !== EMBEDDING_DIM) {
    throw new BadRequestException(
      `Embedding vector must contain exactly ${EMBEDDING_DIM} numeric dimensions.`,
    );
  }
  const sanitized = embedding.map((v) =>
    typeof v === 'number' && Number.isFinite(v) ? v : 0,
  );
  return `[${sanitized.join(',')}]`;
}

function toRankTier(value: string | null | undefined): RecruitmentRankTier | null {
  if (!value) {
    return null;
  }
  const normalized = value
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

function toJobStatus(value: string): RecruitmentJobStatus {
  if (value === 'DRAFT' || value === 'OPEN' || value === 'CLOSED') {
    return value;
  }
  return 'OPEN';
}

function toEvalStatus(value: string | null | undefined): CandidateEvalStatus {
  if (value && VALID_EVAL_STATUSES.has(value as CandidateEvalStatus)) {
    return value as CandidateEvalStatus;
  }
  return 'SCORED';
}

function assertValidEvalStatus(raw: string): CandidateEvalStatus {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!VALID_EVAL_STATUSES.has(normalized as CandidateEvalStatus)) {
    throw new BadRequestException(
      `Invalid candidate evalStatus "${String(raw)}". Expected QUEUED, PARSING, SCORED, or FAILED.`,
    );
  }
  return normalized as CandidateEvalStatus;
}

function assertValidStage(raw: string, fieldName = 'stage'): string {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!VALID_ATS_STAGES.has(normalized)) {
    throw new BadRequestException(
      `Invalid ${fieldName} "${String(raw)}".`,
    );
  }
  return normalized;
}

function assertValidRecommendation(raw: string): InterviewRecommendation {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!VALID_RECOMMENDATIONS.has(normalized as InterviewRecommendation)) {
    throw new BadRequestException(
      `Invalid interview recommendation "${String(raw)}".`,
    );
  }
  return normalized as InterviewRecommendation;
}

function assertValidSkillRelation(raw: string): SkillGraphRelationType {
  const normalized = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (!VALID_SKILL_RELATIONS.has(normalized as SkillGraphRelationType)) {
    throw new BadRequestException(
      `Invalid skill graph relationType "${String(raw)}".`,
    );
  }
  return normalized as SkillGraphRelationType;
}

function mapJobRow(row: PrismaJobRow): JobWithRubricRecord {
  return {
    jobId: row.jobId,
    tenantId: row.tenantId,
    departmentId: row.departmentId,
    snapshotId: row.snapshotId,
    defaultRoleId: row.defaultRoleId ?? null,
    jobTitle: row.jobTitle,
    jobDescription: row.jobDescription ?? null,
    requiredSkills: row.requiredSkills,
    rubricWeights: toRubricWeights(row.rubricWeights),
    customFields: toJsonRecordOrNull(row.customFields),
    headcount: row.headcount,
    status: toJobStatus(row.status),
    version:
      typeof row.version === 'number' && Number.isFinite(row.version)
        ? row.version
        : 1,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapCandidateRow(row: PrismaCandidateRow): SavedCandidateRecord {
  return {
    applicationId: row.applicationId,
    tenantId: row.tenantId,
    jobId: row.jobId,
    sourceChannel: row.sourceChannel,
    cvObjectKey: row.cvObjectKey,
    detScore: toNullableNumber(row.detScore),
    bm25Score: toNullableNumber(row.bm25Score),
    semanticScore: toNullableNumber(row.semanticScore),
    compositeScore: toNullableNumber(row.compositeScore),
    rankTier: toRankTier(row.rankTier),
    knockoutPassed: row.knockoutPassed === undefined ? true : Boolean(row.knockoutPassed),
    stage: row.stage,
    evalStatus: toEvalStatus(row.evalStatus),
    parsedCvJson: toJsonRecordOrNull(row.parsedCvJson),
    scrubbedText: row.scrubbedText ?? null,
    evidenceSpansJson: row.evidenceSpansJson ?? null,
    authenticityFlagsJson: toJsonRecordOrNull(row.authenticityFlagsJson),
    criteriaVerdictsJson: row.criteriaVerdictsJson ?? null,
    customFields: toJsonRecordOrNull(row.customFields),
    offerLetterObjectKey: row.offerLetterObjectKey ?? null,
    offerLetterSha256: row.offerLetterSha256 ? row.offerLetterSha256.trim() : null,
    offerMetadataJson: toJsonRecordOrNull(row.offerMetadataJson),
    convertedEmployeeId: row.convertedEmployeeId ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapCandidateWithPiiRow(row: PrismaCandidateRow): CandidateWithPiiRecord {
  return {
    ...mapCandidateRow(row),
    candidatePiiEnc: row.candidatePiiEnc,
  };
}

function mapStageEventRow(row: PrismaStageEventRow): CandidateStageEventRecord {
  return {
    eventId: row.eventId,
    tenantId: row.tenantId,
    applicationId: row.applicationId,
    jobId: row.jobId,
    fromStage: row.fromStage ?? null,
    toStage: row.toStage,
    reasonCode: row.reasonCode ?? null,
    reasonNote: row.reasonNote ?? null,
    actorUserId: row.actorUserId ?? null,
    createdAt: row.createdAt,
  };
}

function mapScorecardRow(row: PrismaInterviewScorecardRow): InterviewScorecardRecord {
  const rating = toNullableNumber(row.overallRating) ?? 0;
  const criteriaRatingsJson =
    row.criteriaRatingsJson && typeof row.criteriaRatingsJson === 'object'
      ? (row.criteriaRatingsJson as Record<string, unknown> | unknown[])
      : {};
  return {
    scorecardId: row.scorecardId,
    tenantId: row.tenantId,
    applicationId: row.applicationId,
    jobId: row.jobId,
    interviewerUserId: row.interviewerUserId,
    criteriaRatingsJson,
    overallRating: rating,
    recommendation: assertValidRecommendation(row.recommendation),
    strengthsNote: row.strengthsNote ?? null,
    concernsNote: row.concernsNote ?? null,
    blindModeUsed: Boolean(row.blindModeUsed),
    submittedAt: row.submittedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapSkillEdgeRow(row: PrismaSkillGraphEdgeRow): SkillGraphEdgeRecord {
  const weight = toNullableNumber(row.transferWeight) ?? 0.6;
  return {
    edgeId: row.edgeId,
    tenantId: row.tenantId,
    sourceSkill: row.sourceSkill,
    targetSkill: row.targetSkill,
    relationType: assertValidSkillRelation(row.relationType),
    transferWeight: weight,
    aliasesKm: Array.isArray(row.aliasesKm) ? row.aliasesKm : [],
    aliasesEn: Array.isArray(row.aliasesEn) ? row.aliasesEn : [],
    domainTag: row.domainTag ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function assertRequiredTenantId(tenantId: string | undefined): string {
  const trimmed = typeof tenantId === 'string' ? tenantId.trim() : '';
  if (!trimmed) {
    throw new BadRequestException(
      'Active tenantId is required for recruitment repository operations.',
    );
  }
  return trimmed;
}

function assertTenantOfferObjectKey(objectKey: string, tenantId: string): string {
  const trimmed = typeof objectKey === 'string' ? objectKey.trim() : '';
  const expectedPrefix = `tenants/${tenantId}/`;
  if (
    !trimmed.startsWith(expectedPrefix) ||
    trimmed.length <= expectedPrefix.length ||
    trimmed.includes('..') ||
    trimmed.includes('\\')
  ) {
    throw new BadRequestException(
      `Invalid offerLetterObjectKey: must start with "${expectedPrefix}" without path traversal.`,
    );
  }
  return trimmed;
}

function getCandidateCursorSortValue(
  item: CandidateWithPiiRecord,
  sortField: CandidateSqlSortField,
): string | number | null {
  switch (sortField) {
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

function buildCandidateCursorWhere(
  baseWhere: Record<string, unknown>,
  cursorRaw: string | undefined,
  sortField: CandidateSqlSortField,
  sortDir: 'asc' | 'desc',
): Record<string, unknown> {
  const decoded = decodeCursor<{
    sortBy?: string;
    sortVal?: string | number | null;
    id?: string;
  }>(cursorRaw);

  if (!decoded || typeof decoded.id !== 'string' || !decoded.id.trim()) {
    return baseWhere;
  }
  if (decoded.sortBy && decoded.sortBy !== sortField) {
    return baseWhere;
  }

  const cmp = sortDir === 'asc' ? 'gt' : 'lt';
  const cursorId = decoded.id.trim();
  const rawVal = decoded.sortVal;

  let cursorPredicate: Record<string, unknown>;
  if (sortField === 'applicationId') {
    cursorPredicate = { applicationId: { [cmp]: cursorId } };
  } else if (NULLABLE_CANDIDATE_SORT_FIELDS.has(sortField)) {
    if (rawVal === undefined || rawVal === null) {
      cursorPredicate = {
        AND: [{ [sortField]: null }, { applicationId: { [cmp]: cursorId } }],
      };
    } else {
      const typedVal = NUMERIC_CANDIDATE_SORT_FIELDS.has(sortField)
        ? Number(rawVal)
        : String(rawVal);
      if (
        NUMERIC_CANDIDATE_SORT_FIELDS.has(sortField) &&
        !Number.isFinite(typedVal as number)
      ) {
        return baseWhere;
      }
      cursorPredicate = {
        OR: [
          { [sortField]: { [cmp]: typedVal } },
          { AND: [{ [sortField]: typedVal }, { applicationId: { [cmp]: cursorId } }] },
          { [sortField]: null },
        ],
      };
    }
  } else if (DATE_CANDIDATE_SORT_FIELDS.has(sortField)) {
    if (rawVal === undefined || rawVal === null) {
      return baseWhere;
    }
    const parsedDate = new Date(String(rawVal));
    if (Number.isNaN(parsedDate.getTime())) {
      return baseWhere;
    }
    cursorPredicate = {
      OR: [
        { [sortField]: { [cmp]: parsedDate } },
        { AND: [{ [sortField]: parsedDate }, { applicationId: { [cmp]: cursorId } }] },
      ],
    };
  } else {
    if (rawVal === undefined || rawVal === null) {
      return baseWhere;
    }
    const strVal = String(rawVal);
    cursorPredicate = {
      OR: [
        { [sortField]: { [cmp]: strVal } },
        { AND: [{ [sortField]: strVal }, { applicationId: { [cmp]: cursorId } }] },
      ],
    };
  }

  return {
    ...baseWhere,
    AND: [
      ...(Array.isArray(baseWhere.AND) ? baseWhere.AND : []),
      cursorPredicate,
    ],
  };
}

@Injectable()
export class PrismaRecruitmentRepository implements IRecruitmentRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async listJobs(
    tenantId: string,
    filter?: RecruitmentJobStatus | ListJobsFilter,
  ): Promise<JobWithRubricRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const normalizedFilter: ListJobsFilter =
      typeof filter === 'string' ? { status: filter } : (filter ?? {});
    const status = normalizedFilter.status;
    const q = normalizeBilingualQuery(normalizedFilter.q);
    const sortField = resolveSortField(
      normalizedFilter.sortBy,
      JOB_SORT_ALLOWLIST,
      'createdAt',
    );
    const sortDir: 'asc' | 'desc' =
      normalizedFilter.sortDir === 'asc' ? 'asc' : 'desc';
    const take =
      typeof normalizedFilter.limit === 'number' &&
      Number.isFinite(normalizedFilter.limit)
        ? Math.max(1, Math.min(200, Math.trunc(normalizedFilter.limit)))
        : undefined;

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.jobRequisition.findMany({
        where: {
          tenantId: resolvedTenantId,
          ...(status ? { status } : {}),
          ...(q
            ? {
                OR: [
                  { jobTitle: { contains: q, mode: 'insensitive' as const } },
                  { jobDescription: { contains: q, mode: 'insensitive' as const } },
                ],
              }
            : {}),
        },
        orderBy: { [sortField]: sortDir },
        ...(take !== undefined ? { take } : {}),
      });
      return rows.map(mapJobRow);
    }, resolvedTenantId);
  }

  async getJobStatusCounts(tenantId: string): Promise<JobStatusCountsRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.jobRequisition.findMany({
        where: { tenantId: resolvedTenantId },
        select: { status: true },
      });
      const counts: JobStatusCountsRecord = { DRAFT: 0, OPEN: 0, CLOSED: 0 };
      for (const row of rows) {
        const status = toJobStatus(row.status);
        counts[status] += 1;
      }
      return counts;
    }, resolvedTenantId);
  }

  private async assertDefaultRoleInTenantTx(
    tx: RecruitmentTxClient,
    tenantId: string,
    defaultRoleId: string | null | undefined,
  ): Promise<void> {
    if (!defaultRoleId) {
      return;
    }
    if (!tx.role) {
      throw new BadRequestException(
        `Role lookup unavailable: cannot validate defaultRoleId "${defaultRoleId}" in active tenant.`,
      );
    }
    const found = await tx.role.findFirst({
      where: { roleId: defaultRoleId, tenantId },
      select: { roleId: true },
    });
    if (!found) {
      throw new BadRequestException(
        `Default role "${defaultRoleId}" does not exist in active tenant.`,
      );
    }
  }

  async roleExistsInTenant(roleId: string, tenantId: string): Promise<boolean> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.role) {
        return false;
      }
      const found = await tx.role.findFirst({
        where: { roleId, tenantId: resolvedTenantId },
        select: { roleId: true },
      });
      return Boolean(found);
    }, resolvedTenantId);
  }

  async createJob(input: CreateJobInput, tenantId: string): Promise<JobWithRubricRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (input.defaultRoleId) {
        await this.assertDefaultRoleInTenantTx(
          tx,
          resolvedTenantId,
          input.defaultRoleId,
        );
      }
      const row = await tx.jobRequisition.create({
        data: {
          tenantId: resolvedTenantId,
          departmentId: input.departmentId,
          snapshotId: input.snapshotId,
          ...(input.defaultRoleId !== undefined
            ? { defaultRoleId: input.defaultRoleId }
            : {}),
          jobTitle: input.jobTitle,
          ...(input.jobDescription !== undefined
            ? { jobDescription: input.jobDescription }
            : {}),
          requiredSkills: input.requiredSkills,
          rubricWeights: input.rubricWeights,
          ...(input.customFields !== undefined
            ? { customFields: toPrismaNullableJson(input.customFields) }
            : {}),
          headcount: input.headcount,
          status: input.status ?? 'OPEN',
        },
      });
      return mapJobRow(row);
    }, resolvedTenantId);
  }

  async updateJob(
    jobId: string,
    input: UpdateJobInput,
    tenantId: string,
  ): Promise<JobWithRubricRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    if (
      input.expectedVersion !== undefined &&
      (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)
    ) {
      throw new BadRequestException(
        'expectedVersion must be a positive integer.',
      );
    }

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const existing = await tx.jobRequisition.findFirst({
        where: { jobId, tenantId: resolvedTenantId },
      });
      if (!existing) {
        return null;
      }

      if (input.defaultRoleId) {
        await this.assertDefaultRoleInTenantTx(
          tx,
          resolvedTenantId,
          input.defaultRoleId,
        );
      }

      const data: Record<string, unknown> = {};
      if (input.defaultRoleId !== undefined) data.defaultRoleId = input.defaultRoleId;
      if (input.jobTitle !== undefined) data.jobTitle = input.jobTitle;
      if (input.jobDescription !== undefined) data.jobDescription = input.jobDescription;
      if (input.requiredSkills !== undefined) data.requiredSkills = input.requiredSkills;
      if (input.rubricWeights !== undefined) data.rubricWeights = input.rubricWeights;
      if (input.customFields !== undefined) {
        data.customFields = toPrismaNullableJson(input.customFields);
      }
      if (input.headcount !== undefined) data.headcount = input.headcount;
      if (input.status !== undefined) data.status = input.status;

      if (input.expectedVersion !== undefined) {
        if (typeof tx.jobRequisition.updateMany === 'function') {
          const result = await tx.jobRequisition.updateMany({
            where: {
              jobId,
              tenantId: resolvedTenantId,
              version: input.expectedVersion,
            },
            data: {
              ...data,
              version: { increment: 1 },
            },
          });
          if (result.count === 0) {
            const latest = await tx.jobRequisition.findFirst({
              where: { jobId, tenantId: resolvedTenantId },
            });
            if (!latest) {
              return null;
            }
            throw new ConflictException(
              `Job requisition ${jobId} version conflict: expected version ${input.expectedVersion} but found ${latest.version ?? 1}.`,
            );
          }
          const refreshed = await tx.jobRequisition.findFirst({
            where: { jobId, tenantId: resolvedTenantId },
          });
          return refreshed ? mapJobRow(refreshed) : null;
        }

        const currentVersion =
          typeof existing.version === 'number' ? existing.version : 1;
        if (currentVersion !== input.expectedVersion) {
          throw new ConflictException(
            `Job requisition ${jobId} version conflict: expected version ${input.expectedVersion} but found ${currentVersion}.`,
          );
        }
        const updated = await tx.jobRequisition.update({
          where: { jobId, tenantId: resolvedTenantId },
          data: {
            ...data,
            version: { increment: 1 },
          },
        });
        return mapJobRow(updated);
      }

      const updated = await tx.jobRequisition.update({
        where: { jobId, tenantId: resolvedTenantId },
        data: {
          ...data,
          version: { increment: 1 },
        },
      });
      return mapJobRow(updated);
    }, resolvedTenantId);
  }

  async findJobWithRubric(
    jobId: string,
    tenantId?: string,
  ): Promise<JobWithRubricRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.jobRequisition.findFirst({
        where: { jobId, tenantId: resolvedTenantId },
      });
      return row ? mapJobRow(row) : null;
    }, resolvedTenantId);
  }

  async findJobById(
    tenantId: string,
    jobId: string,
  ): Promise<JobWithRubricRecord | null> {
    return this.findJobWithRubric(jobId, tenantId);
  }

  async updateJobEmbedding(
    tenantId: string,
    jobId: string,
    embedding384: number[],
  ): Promise<void> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const vectorLiteral = formatPgVector(embedding384);
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.$executeRaw`
        UPDATE job_requisitions
           SET job_embedding = ${vectorLiteral}::vector(384),
               updated_at = NOW()
         WHERE tenant_id = ${resolvedTenantId}::uuid
           AND job_id = ${jobId}::uuid
      `;
    }, resolvedTenantId);
  }

  async listCandidatesByJob(
    jobId: string,
    tenantId: string,
  ): Promise<CandidateWithPiiRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.candidateApplication.findMany({
        where: { tenantId: resolvedTenantId, jobId },
        orderBy: [{ compositeScore: 'desc' }, { createdAt: 'desc' }],
      });
      return rows.map(mapCandidateWithPiiRow);
    }, resolvedTenantId);
  }

  async listCandidatesForJob(
    tenantId: string,
    jobId: string,
    options: ListCandidatesSqlOptions = {},
  ): Promise<ListCandidatesSqlEnvelope> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const blindMode = options.blindMode !== false;
    const q = normalizeBilingualQuery(options.q);
    const sortField = resolveSortField(
      options.sortBy,
      CANDIDATE_SORT_ALLOWLIST,
      'compositeScore',
    );
    const sortDir: 'asc' | 'desc' = options.sortDir === 'asc' ? 'asc' : 'desc';
    const limit =
      typeof options.limit === 'number' && Number.isFinite(options.limit)
        ? Math.max(1, Math.min(200, Math.trunc(options.limit)))
        : 25;

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const queryBaseWhere: Record<string, unknown> = {
        tenantId: resolvedTenantId,
        jobId,
      };

      if (q) {
        const orClauses: Array<Record<string, unknown>> = [
          { sourceChannel: { contains: q, mode: 'insensitive' } },
          { stage: { contains: q, mode: 'insensitive' } },
        ];
        const maybeTier = toRankTier(q);
        if (maybeTier) {
          orClauses.push({ rankTier: maybeTier });
        }
        const queryValue: unknown = q;
        if (isValidUuid(queryValue)) {
          orClauses.push({ applicationId: queryValue.toLowerCase() });
        } else if (ANON_PREFIX_RE.test(q) && typeof tx.$queryRaw === 'function') {
          const hexPrefix = q.replace(/^anon-/i, '').toUpperCase();
          const anonLike = `ANON-${hexPrefix}%`;
          const matchedRows = await tx.$queryRaw<Array<{ application_id: string }>>`
            SELECT application_id
              FROM candidate_applications
             WHERE tenant_id = ${resolvedTenantId}::uuid
               AND job_id = ${jobId}::uuid
               AND ('ANON-' || UPPER(LEFT(application_id::text, 8))) LIKE ${anonLike}
             LIMIT 500
          `;
          if (matchedRows.length > 0) {
            orClauses.push({
              applicationId: { in: matchedRows.map((r) => r.application_id) },
            });
          }
        }
        // BR-22 blind-mode search-oracle protection: NEVER match cvObjectKey when blindMode=true
        if (!blindMode) {
          orClauses.push({ cvObjectKey: { contains: q, mode: 'insensitive' } });
        }
        queryBaseWhere.AND = [{ OR: orClauses }];
      }

      const filteredWhere: Record<string, unknown> = { ...queryBaseWhere };
      if (options.stage) {
        filteredWhere.stage = {
          equals: options.stage.trim().toUpperCase(),
          mode: 'insensitive',
        };
      }
      if (options.rankTier) {
        const normalizedTier = toRankTier(options.rankTier);
        if (normalizedTier) {
          filteredWhere.rankTier = normalizedTier;
        }
      }
      if (options.channel) {
        filteredWhere.sourceChannel = {
          equals: options.channel.trim(),
          mode: 'insensitive',
        };
      }
      if (options.evalStatus) {
        filteredWhere.evalStatus = assertValidEvalStatus(options.evalStatus);
      }
      if (typeof options.knockoutPassed === 'boolean') {
        filteredWhere.knockoutPassed = options.knockoutPassed;
      }

      const pagedWhere = buildCandidateCursorWhere(
        filteredWhere,
        options.cursor,
        sortField,
        sortDir,
      );

      const orderBy =
        sortField === 'applicationId'
          ? [{ applicationId: sortDir }]
          : NULLABLE_CANDIDATE_SORT_FIELDS.has(sortField)
            ? [{ [sortField]: { sort: sortDir, nulls: 'last' } }, { applicationId: sortDir }]
            : [{ [sortField]: sortDir }, { applicationId: sortDir }];

      const [rows, total] = await Promise.all([
        tx.candidateApplication.findMany({
          where: pagedWhere,
          orderBy,
          take: limit + 1,
        }),
        tx.candidateApplication.count({ where: filteredWhere }),
      ]);

      const hasNextPage = rows.length > limit;
      const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
      const items = pageRows.map(mapCandidateWithPiiRow);
      const lastItem = items.length > 0 ? items[items.length - 1] : null;
      const lastSortVal = lastItem
        ? getCandidateCursorSortValue(lastItem, sortField)
        : null;
      const nextCursor =
        hasNextPage && lastItem
          ? encodeCursor({
              sortBy: sortField,
              ...(lastSortVal !== null ? { sortVal: lastSortVal } : {}),
              id: lastItem.applicationId,
            })
          : null;

      let facets: ListEnvelope<CandidateWithPiiRecord>['facets'];
      if (options.includeFacets) {
        if (typeof tx.candidateApplication.groupBy === 'function') {
          const [tierGroups, stageGroups, channelGroups] = await Promise.all([
            tx.candidateApplication.groupBy({
              by: ['rankTier'],
              where: queryBaseWhere,
              _count: { _all: true },
            }),
            tx.candidateApplication.groupBy({
              by: ['stage'],
              where: queryBaseWhere,
              _count: { _all: true },
            }),
            tx.candidateApplication.groupBy({
              by: ['sourceChannel'],
              where: queryBaseWhere,
              _count: { _all: true },
            }),
          ]);

          const tierCounts = new Map<RecruitmentRankTier, number>();
          for (const g of tierGroups) {
            const tier = toRankTier(g.rankTier);
            if (tier) {
              tierCounts.set(
                tier,
                (tierCounts.get(tier) ?? 0) + Number(g._count?._all ?? 0),
              );
            }
          }

          facets = {
            rankTier: CANONICAL_RANK_TIERS.map((tier) => ({
              value: tier,
              count: tierCounts.get(tier) ?? 0,
            })),
            stage: buildFacetBuckets(
              stageGroups.map((g) => ({
                value: (g.stage ?? '').trim().toUpperCase(),
                count: Number(g._count?._all ?? 0),
              })),
            ),
            channel: buildFacetBuckets(
              channelGroups.map((g) => ({
                value: (g.sourceChannel ?? '').trim().toUpperCase(),
                count: Number(g._count?._all ?? 0),
              })),
            ),
          };
        } else {
          facets = {
            rankTier: CANONICAL_RANK_TIERS.map((tier) => ({
              value: tier,
              count: items.filter((item) => item.rankTier === tier).length,
            })),
            stage: buildFacetBuckets(
              items.map((item) => ({
                value: item.stage.trim().toUpperCase(),
                count: 1,
              })),
            ),
            channel: buildFacetBuckets(
              items.map((item) => ({
                value: item.sourceChannel.trim().toUpperCase(),
                count: 1,
              })),
            ),
          };
        }
      }

      return {
        items,
        pageInfo: {
          nextCursor,
          hasNextPage,
          limit,
          total,
        },
        ...(facets !== undefined ? { facets } : {}),
      };
    }, resolvedTenantId);
  }

  async findCandidateById(
    applicationId: string,
    tenantId: string,
  ): Promise<CandidateWithPiiRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.candidateApplication.findFirst({
        where: { applicationId, tenantId: resolvedTenantId },
      });
      return row ? mapCandidateWithPiiRow(row) : null;
    }, resolvedTenantId);
  }

  async findCandidateDetail(
    tenantId: string,
    applicationId: string,
  ): Promise<CandidateWithPiiRecord | null> {
    return this.findCandidateById(applicationId, tenantId);
  }

  async listCandidatesByIds(
    tenantId: string,
    applicationIds: string[],
  ): Promise<CandidateWithPiiRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const uniqueIds = Array.from(
      new Set(
        (applicationIds ?? [])
          .filter((id): id is string => typeof id === 'string')
          .map((id) => id.trim())
          .filter((id) => id.length > 0),
      ),
    ).slice(0, MAX_COMPARISON_IDS);

    if (uniqueIds.length === 0) {
      return [];
    }

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.candidateApplication.findMany({
        where: {
          tenantId: resolvedTenantId,
          applicationId: { in: uniqueIds },
        },
      });
      const byId = new Map(
        rows.map((row) => [row.applicationId, mapCandidateWithPiiRow(row)]),
      );
      const ordered: CandidateWithPiiRecord[] = [];
      for (const id of uniqueIds) {
        const hit = byId.get(id);
        if (hit) {
          ordered.push(hit);
        }
      }
      return ordered;
    }, resolvedTenantId);
  }

  async updateCandidateStage(
    applicationId: string,
    toStage: string,
    tenantId: string,
  ): Promise<SavedCandidateRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const existing = await tx.candidateApplication.findFirst({
        where: { applicationId, tenantId: resolvedTenantId },
      });
      if (!existing) {
        return null;
      }

      const affected = await tx.$executeRaw`
        UPDATE candidate_applications
        SET stage = ${toStage},
            updated_at = NOW()
        WHERE tenant_id = ${resolvedTenantId}::uuid
          AND application_id = ${applicationId}::uuid
          AND stage = ${existing.stage}
      `;
      if (affected === 0) {
        return null;
      }

      const updated = await tx.candidateApplication.findFirst({
        where: { applicationId, tenantId: resolvedTenantId },
      });
      return updated ? mapCandidateRow(updated) : null;
    }, resolvedTenantId);
  }

  async transitionCandidateStageAtomic(
    input: TransitionStageAtomicInput,
  ): Promise<TransitionStageAtomicOutcome> {
    const resolvedTenantId = assertRequiredTenantId(input.tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;

      const affected = input.expectedJobId
        ? await tx.$executeRaw`
            UPDATE candidate_applications
            SET stage = ${input.toStage},
                updated_at = NOW()
            WHERE tenant_id = ${resolvedTenantId}::uuid
              AND application_id = ${input.applicationId}::uuid
              AND job_id = ${input.expectedJobId}::uuid
              AND stage = ${input.expectedFromStage}
          `
        : await tx.$executeRaw`
            UPDATE candidate_applications
            SET stage = ${input.toStage},
                updated_at = NOW()
            WHERE tenant_id = ${resolvedTenantId}::uuid
              AND application_id = ${input.applicationId}::uuid
              AND stage = ${input.expectedFromStage}
          `;

      if (affected === 0) {
        const current = await tx.candidateApplication.findFirst({
          where: { applicationId: input.applicationId, tenantId: resolvedTenantId },
        });
        if (!current) {
          return { outcome: 'NOT_FOUND' };
        }
        if (input.expectedJobId && current.jobId !== input.expectedJobId) {
          return { outcome: 'NOT_FOUND' };
        }
        return { outcome: 'STAGE_CONFLICT', currentStage: current.stage };
      }

      const updated = await tx.candidateApplication.findFirst({
        where: { applicationId: input.applicationId, tenantId: resolvedTenantId },
      });
      if (!updated) {
        return { outcome: 'NOT_FOUND' };
      }

      if (tx.candidateStageEvent && typeof tx.candidateStageEvent.create === 'function') {
        await tx.candidateStageEvent.create({
          data: {
            tenantId: resolvedTenantId,
            applicationId: input.applicationId,
            jobId: updated.jobId,
            fromStage: input.expectedFromStage,
            toStage: input.toStage,
            reasonCode: input.reasonCode ?? null,
            reasonNote: input.reason ?? null,
            actorUserId: isValidUuid(input.actorUserId) ? input.actorUserId : null,
          },
        });
      }

      await tx.wormAuditLog.create({
        data: {
          tenantId: resolvedTenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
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
        },
      });

      return { outcome: 'UPDATED', candidate: mapCandidateRow(updated) };
    }, resolvedTenantId);
  }

  async convertHiredCandidateToEmployeeAtomic(
    input: ConvertCandidateToEmployeeRepoInput,
  ): Promise<ConvertCandidateToEmployeeRepoResult> {
    const resolvedTenantId = assertRequiredTenantId(input.tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;

      const candidate = await tx.candidateApplication.findFirst({
        where: { applicationId: input.applicationId, tenantId: resolvedTenantId },
      });
      if (!candidate) {
        throw new NotFoundException(
          `Candidate application ${input.applicationId} not found.`,
        );
      }
      if (candidate.convertedEmployeeId) {
        throw new ConflictException(
          `Candidate application ${input.applicationId} has already been converted to employee ${candidate.convertedEmployeeId}.`,
        );
      }
      if (candidate.stage !== 'HIRED') {
        throw new BadRequestException(
          `Candidate application ${input.applicationId} must be in "HIRED" stage before converting to an employee (current stage: "${candidate.stage}").`,
        );
      }

      const job = await tx.jobRequisition.findFirst({
        where: { jobId: candidate.jobId, tenantId: input.tenantId },
      });
      if (!job) {
        throw new NotFoundException(`Job requisition ${candidate.jobId} not found.`);
      }

      const resolvedDepartmentId = input.departmentId ?? job.departmentId;

      const [branch, department, duplicateCode] = await Promise.all([
        tx.branch.findFirst({
          where: { branchId: input.branchId, tenantId: input.tenantId },
          select: { branchId: true },
        }),
        tx.department.findFirst({
          where: { departmentId: resolvedDepartmentId, tenantId: input.tenantId },
          select: { departmentId: true, defaultRoleId: true },
        }),
        tx.employee.findFirst({
          where: { tenantId: input.tenantId, employeeCode: input.employeeCode },
          select: { employeeId: true },
        }),
      ]);

      if (!branch) {
        throw new BadRequestException(
          `Branch ${input.branchId} does not exist in active tenant.`,
        );
      }
      if (!department) {
        throw new BadRequestException(
          `Department ${resolvedDepartmentId} does not exist in active tenant.`,
        );
      }
      if (duplicateCode) {
        throw new ConflictException(
          `Employee code "${input.employeeCode}" already exists in active tenant.`,
        );
      }

      const createdEmployee = await tx.employee.create({
        data: {
          tenantId: input.tenantId,
          branchId: input.branchId,
          departmentId: resolvedDepartmentId,
          employeeCode: input.employeeCode,
          fullNameEn: input.fullNameEn,
          fullNameKh: input.fullNameKh,
          hireDate: input.hireDate,
          nationalIdEnc: input.nationalIdEnc ?? null,
          status: 'ACTIVE',
          customFields: input.customFields,
        },
      });

      const createdContract = await tx.employmentContract.create({
        data: {
          tenantId: input.tenantId,
          employeeId: createdEmployee.employeeId,
          contractType: input.contractType,
          payBasis: input.payBasis,
          baseSalaryEnc: input.baseSalaryEnc,
          salaryCurrency: input.salaryCurrency,
          validFrom: input.hireDate,
          validTo: input.validTo,
          cumulativeFdcMonths: input.cumulativeFdcMonths,
          probationMonths: input.probationMonths,
          status: 'RUNNING',
        },
      });

      const linkedRows = await tx.$executeRaw`
        UPDATE candidate_applications
        SET converted_employee_id = ${createdEmployee.employeeId}::uuid,
            updated_at = NOW()
        WHERE tenant_id = ${input.tenantId}::uuid
          AND application_id = ${input.applicationId}::uuid
          AND stage = 'HIRED'
          AND converted_employee_id IS NULL
      `;

      if (linkedRows === 0) {
        throw new ConflictException(
          `Candidate application ${input.applicationId} was concurrently converted or stage changed.`,
        );
      }

      const hiredCount = await tx.candidateApplication.count({
        where: {
          tenantId: input.tenantId,
          jobId: job.jobId,
          stage: 'HIRED',
        },
      });

      let finalJobStatus = toJobStatus(job.status);
      let jobAutoClosed = false;
      if (hiredCount >= job.headcount && finalJobStatus !== 'CLOSED') {
        await tx.jobRequisition.update({
          where: { jobId: job.jobId, tenantId: input.tenantId },
          data: { status: 'CLOSED' },
        });
        finalJobStatus = 'CLOSED';
        jobAutoClosed = true;
      }

      const resolvedDefaultRoleId =
        job.defaultRoleId ?? department.defaultRoleId ?? null;

      await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          snapshotId: job.snapshotId,
          action: 'RECRUITMENT_CANDIDATE_CONVERTED_TO_EMPLOYEE',
          entityType: 'CandidateApplication',
          entityId: input.applicationId,
          summaryEn: `Converted hired candidate ${input.applicationId} to employee ${createdEmployee.employeeCode} (${input.contractType})`,
          beforeAfterJson: {
            handoff: input.handoffMetadata,
            before: {
              convertedEmployeeId: null,
              jobStatus: job.status,
            },
            after: {
              convertedEmployeeId: createdEmployee.employeeId,
              employeeCode: createdEmployee.employeeCode,
              contractId: createdContract.contractId,
              contractType: input.contractType,
              contractStatus: 'RUNNING',
              hiredCount,
              headcount: job.headcount,
              jobStatus: finalJobStatus,
              jobAutoClosed,
              defaultRoleId: resolvedDefaultRoleId,
            },
          },
        },
      });

      return {
        applicationId: input.applicationId,
        jobId: job.jobId,
        employeeId: createdEmployee.employeeId,
        employeeCode: createdEmployee.employeeCode,
        contractId: createdContract.contractId,
        contractType: input.contractType,
        contractStatus: 'RUNNING',
        branchId: createdEmployee.branchId,
        departmentId: createdEmployee.departmentId,
        hireDate: createdEmployee.hireDate,
        validTo: createdContract.validTo,
        hiredCount,
        headcount: job.headcount,
        jobStatus: finalJobStatus,
        jobAutoClosed,
        defaultRoleId: resolvedDefaultRoleId,
      };
    }, input.tenantId);
  }

  async saveCandidateAndParsedCv(
    input: CandidateParsedCvInput,
    tenantId?: string,
  ): Promise<SavedCandidateRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId ?? input.tenantId);
    if (input.tenantId && input.tenantId.trim() !== resolvedTenantId) {
      throw new BadRequestException(
        'Candidate tenantId does not match active tenant context.',
      );
    }
    const evalStatus =
      input.evalStatus !== undefined
        ? assertValidEvalStatus(input.evalStatus)
        : undefined;

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const data: Record<string, unknown> = {
        tenantId: resolvedTenantId,
        jobId: input.jobId,
        candidatePiiEnc: input.candidatePiiEnc,
        sourceChannel: input.sourceChannel,
        cvObjectKey: input.cvObjectKey,
        detScore: input.detScore ?? null,
        bm25Score: input.bm25Score ?? null,
        semanticScore: input.semanticScore ?? null,
        compositeScore: input.compositeScore ?? null,
        rankTier: input.rankTier ?? null,
        knockoutPassed: input.knockoutPassed ?? true,
        stage: input.stage ?? 'APPLIED',
      };
      if (evalStatus !== undefined) data.evalStatus = evalStatus;
      if (input.parsedCvJson !== undefined) {
        data.parsedCvJson = toPrismaNullableJson(input.parsedCvJson);
      }
      if (input.scrubbedText !== undefined) data.scrubbedText = input.scrubbedText;
      if (input.evidenceSpansJson !== undefined) {
        data.evidenceSpansJson = toPrismaNullableJson(input.evidenceSpansJson);
      }
      if (input.authenticityFlagsJson !== undefined) {
        data.authenticityFlagsJson = toPrismaNullableJson(input.authenticityFlagsJson);
      }
      if (input.criteriaVerdictsJson !== undefined) {
        data.criteriaVerdictsJson = toPrismaNullableJson(input.criteriaVerdictsJson);
      }
      if (input.customFields !== undefined) {
        data.customFields = toPrismaNullableJson(input.customFields);
      }
      if (input.offerLetterObjectKey !== undefined) {
        data.offerLetterObjectKey = input.offerLetterObjectKey;
      }
      if (input.offerLetterSha256 !== undefined) {
        data.offerLetterSha256 = input.offerLetterSha256;
      }
      if (input.offerMetadataJson !== undefined) {
        data.offerMetadataJson = toPrismaNullableJson(input.offerMetadataJson);
      }

      const row = await tx.candidateApplication.create({ data });
      return mapCandidateRow(row);
    }, resolvedTenantId);
  }

  async createCandidateApplication(
    tenantId: string,
    input: Omit<CandidateParsedCvInput, 'tenantId'> & { tenantId?: string },
  ): Promise<SavedCandidateRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.saveCandidateAndParsedCv(
      {
        ...input,
        tenantId: input.tenantId ?? resolvedTenantId,
      },
      resolvedTenantId,
    );
  }

  async updateCandidateEvaluation(
    tenantId: string,
    applicationId: string,
    payload: UpdateCandidateEvaluationInput,
  ): Promise<SavedCandidateRecord | null> {
    return this.updateCandidateEvaluationSafe(tenantId, applicationId, payload);
  }

  /**
   * Atomically updates candidate evaluation scores, JSONB intelligence payloads,
   * optional 384d pgvector embedding, and `evalStatus` (default `'SCORED'`)
   * WITHOUT clobbering manual HR stage transitions once a candidate has moved
   * past `'APPLIED'`.
   */
  async updateCandidateEvaluationSafe(
    tenantId: string,
    applicationId: string,
    payload: UpdateCandidateEvaluationInput,
  ): Promise<SavedCandidateRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const evalStatus = assertValidEvalStatus(payload.evalStatus ?? 'SCORED');
    const vectorLiteral =
      payload.cvEmbedding !== undefined ? formatPgVector(payload.cvEmbedding) : null;
    const initialStage =
      payload.initialStage === 'SCREENING' ? 'SCREENING' : 'SCREENED';

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const updateData: Record<string, unknown> = { evalStatus };

      if (payload.detScore !== undefined) updateData.detScore = payload.detScore;
      if (payload.bm25Score !== undefined) updateData.bm25Score = payload.bm25Score;
      if (payload.semanticScore !== undefined) {
        updateData.semanticScore = payload.semanticScore;
      }
      if (payload.compositeScore !== undefined) {
        updateData.compositeScore = payload.compositeScore;
      }
      if (payload.rankTier !== undefined) updateData.rankTier = payload.rankTier;
      if (payload.knockoutPassed !== undefined) {
        updateData.knockoutPassed = payload.knockoutPassed;
      }
      if (payload.parsedCvJson !== undefined) {
        updateData.parsedCvJson = toPrismaNullableJson(payload.parsedCvJson);
      }
      if (payload.scrubbedText !== undefined) {
        updateData.scrubbedText = payload.scrubbedText;
      }
      if (payload.evidenceSpansJson !== undefined) {
        updateData.evidenceSpansJson = toPrismaNullableJson(payload.evidenceSpansJson);
      }
      if (payload.authenticityFlagsJson !== undefined) {
        updateData.authenticityFlagsJson = toPrismaNullableJson(
          payload.authenticityFlagsJson,
        );
      }
      if (payload.criteriaVerdictsJson !== undefined) {
        updateData.criteriaVerdictsJson = toPrismaNullableJson(
          payload.criteriaVerdictsJson,
        );
      }
      if (payload.customFields !== undefined) {
        updateData.customFields = toPrismaNullableJson(payload.customFields);
      }

      if (typeof tx.candidateApplication.updateMany !== 'function') {
        throw new BadRequestException(
          'CandidateApplication updateMany is unavailable in repository transaction.',
        );
      }

      const updatedResult = await tx.candidateApplication.updateMany({
        where: { tenantId: resolvedTenantId, applicationId },
        data: updateData,
      });
      if (updatedResult.count === 0) {
        return null;
      }

      // Only advance stage from APPLIED -> initialStage; NEVER overwrite HR stages!
      let stageAdvanced = false;
      if (payload.preserveStage !== true) {
        const stageAffected = await tx.$executeRaw`
          UPDATE candidate_applications
             SET stage = ${initialStage},
                 updated_at = NOW()
           WHERE tenant_id = ${resolvedTenantId}::uuid
             AND application_id = ${applicationId}::uuid
             AND stage = 'APPLIED'
        `;
        stageAdvanced = stageAffected > 0;
      }

      if (vectorLiteral !== null) {
        await tx.$executeRaw`
          UPDATE candidate_applications
             SET cv_embedding = ${vectorLiteral}::vector(384),
                 updated_at = NOW()
           WHERE tenant_id = ${resolvedTenantId}::uuid
             AND application_id = ${applicationId}::uuid
        `;
      }

      const refreshed = await tx.candidateApplication.findFirst({
        where: { tenantId: resolvedTenantId, applicationId },
      });
      if (!refreshed) {
        return null;
      }

      if (
        stageAdvanced &&
        tx.candidateStageEvent &&
        typeof tx.candidateStageEvent.create === 'function'
      ) {
        await tx.candidateStageEvent.create({
          data: {
            tenantId: resolvedTenantId,
            applicationId,
            jobId: refreshed.jobId,
            fromStage: 'APPLIED',
            toStage: initialStage,
            reasonCode: 'AUTO_EVAL_SCORED',
            reasonNote: 'Automated local CV evaluation completed.',
            actorUserId:
              payload.actorUserId && isValidUuid(payload.actorUserId)
                ? payload.actorUserId
                : null,
          },
        });
      }

      return mapCandidateRow(refreshed);
    }, resolvedTenantId);
  }

  async updateCandidateEvalStatus(
    tenantId: string,
    applicationId: string,
    evalStatus: CandidateEvalStatus,
  ): Promise<SavedCandidateRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const validatedStatus = assertValidEvalStatus(evalStatus);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (typeof tx.candidateApplication.updateMany !== 'function') {
        throw new BadRequestException(
          'CandidateApplication updateMany is unavailable in repository transaction.',
        );
      }
      const res = await tx.candidateApplication.updateMany({
        where: { tenantId: resolvedTenantId, applicationId },
        data: { evalStatus: validatedStatus },
      });
      if (res.count === 0) {
        return null;
      }
      const row = await tx.candidateApplication.findFirst({
        where: { tenantId: resolvedTenantId, applicationId },
      });
      return row ? mapCandidateRow(row) : null;
    }, resolvedTenantId);
  }

  async updateCandidateCriteriaVerdicts(
    tenantId: string,
    applicationId: string,
    criteriaVerdictsJson: unknown,
  ): Promise<SavedCandidateRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (typeof tx.candidateApplication.updateMany !== 'function') {
        throw new BadRequestException(
          'CandidateApplication updateMany is unavailable in repository transaction.',
        );
      }
      const res = await tx.candidateApplication.updateMany({
        where: { tenantId: resolvedTenantId, applicationId },
        data: {
          criteriaVerdictsJson: toPrismaNullableJson(criteriaVerdictsJson),
        },
      });
      if (res.count === 0) {
        return null;
      }
      const row = await tx.candidateApplication.findFirst({
        where: { tenantId: resolvedTenantId, applicationId },
      });
      return row ? mapCandidateRow(row) : null;
    }, resolvedTenantId);
  }

  async updateCandidateOfferLetter(
    tenantId: string,
    applicationId: string,
    payload: UpdateCandidateOfferLetterInput,
  ): Promise<SavedCandidateRecord | null> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const safeObjectKey = assertTenantOfferObjectKey(
      payload.offerLetterObjectKey,
      resolvedTenantId,
    );
    const sha256 =
      typeof payload.offerLetterSha256 === 'string'
        ? payload.offerLetterSha256.trim().toLowerCase()
        : '';
    if (!SHA256_HEX_RE.test(sha256)) {
      throw new BadRequestException(
        'offerLetterSha256 must be a valid 64-character hexadecimal SHA-256 digest.',
      );
    }

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (typeof tx.candidateApplication.updateMany !== 'function') {
        throw new BadRequestException(
          'CandidateApplication updateMany is unavailable in repository transaction.',
        );
      }
      const res = await tx.candidateApplication.updateMany({
        where: { tenantId: resolvedTenantId, applicationId },
        data: {
          offerLetterObjectKey: safeObjectKey,
          offerLetterSha256: sha256,
          ...(payload.offerMetadataJson !== undefined
            ? { offerMetadataJson: toPrismaNullableJson(payload.offerMetadataJson) }
            : {}),
        },
      });
      if (res.count === 0) {
        return null;
      }
      const row = await tx.candidateApplication.findFirst({
        where: { tenantId: resolvedTenantId, applicationId },
      });
      return row ? mapCandidateRow(row) : null;
    }, resolvedTenantId);
  }

  async upsertCvVectorPgvector(
    applicationId: string,
    embedding: number[],
    tenantId: string,
  ): Promise<void> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const vectorLiteral = formatPgVector(embedding);
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.$executeRaw`
        UPDATE candidate_applications
        SET cv_embedding = ${vectorLiteral}::vector(384),
            updated_at = NOW()
        WHERE tenant_id = ${resolvedTenantId}::uuid
          AND application_id = ${applicationId}::uuid
      `;
    }, resolvedTenantId);
  }

  async querySemanticTopK(
    jobId: string | null | undefined,
    queryEmbedding: number[],
    topK: number,
    tenantId: string,
  ): Promise<SemanticCandidateMatch[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const safeTopK = Number.isFinite(topK)
      ? Math.max(1, Math.min(100, Math.floor(topK)))
      : 10;
    const vectorLiteral = formatPgVector(queryEmbedding);

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.$executeRaw`SET LOCAL hnsw.iterative_scan = 'relaxed_order'`;

      const rows = jobId
        ? await tx.$queryRaw<SemanticRawRow[]>`
            SELECT
              application_id,
              job_id,
              source_channel,
              stage,
              rank_tier,
              composite_score,
              1 - (cv_embedding <=> ${vectorLiteral}::vector(384)) AS cosine_similarity
            FROM candidate_applications
            WHERE tenant_id = ${resolvedTenantId}::uuid
              AND job_id = ${jobId}::uuid
              AND cv_embedding IS NOT NULL
            ORDER BY cv_embedding <=> ${vectorLiteral}::vector(384) ASC
            LIMIT ${safeTopK}
          `
        : await tx.$queryRaw<SemanticRawRow[]>`
            SELECT
              application_id,
              job_id,
              source_channel,
              stage,
              rank_tier,
              composite_score,
              1 - (cv_embedding <=> ${vectorLiteral}::vector(384)) AS cosine_similarity
            FROM candidate_applications
            WHERE tenant_id = ${resolvedTenantId}::uuid
              AND cv_embedding IS NOT NULL
            ORDER BY cv_embedding <=> ${vectorLiteral}::vector(384) ASC
            LIMIT ${safeTopK}
          `;

      return rows.map((row) => ({
        applicationId: row.application_id,
        jobId: row.job_id,
        sourceChannel: row.source_channel,
        stage: row.stage,
        rankTier: toRankTier(row.rank_tier),
        compositeScore:
          row.composite_score === null || row.composite_score === undefined
            ? null
            : Number(row.composite_score),
        cosineSimilarity: Number(row.cosine_similarity),
      }));
    }, resolvedTenantId);
  }

  async queryCrossJobTalentRediscovery(
    tenantId: string,
    queryEmbedding384: number[],
    excludeJobId: string | null | undefined,
    topK: number,
    minScore?: number,
  ): Promise<TalentRediscoveryMatch[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const safeTopK = Number.isFinite(topK)
      ? Math.max(1, Math.min(100, Math.floor(topK)))
      : 10;
    const vectorLiteral = formatPgVector(queryEmbedding384);
    const safeMinScore =
      minScore !== undefined && Number.isFinite(minScore)
        ? Math.max(0, Math.min(100, minScore))
        : null;
    const normalizedExcludeJobId =
      typeof excludeJobId === 'string' && excludeJobId.trim().length > 0
        ? excludeJobId.trim()
        : null;

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.$executeRaw`SET LOCAL hnsw.iterative_scan = 'relaxed_order'`;

      let rows: TalentRediscoveryRawRow[];
      if (normalizedExcludeJobId && safeMinScore !== null) {
        rows = await tx.$queryRaw<TalentRediscoveryRawRow[]>`
          SELECT
            ca.application_id,
            ca.job_id,
            jr.job_title AS original_job_title,
            ca.source_channel,
            ca.stage,
            ca.rank_tier,
            ca.det_score,
            ca.bm25_score,
            ca.semantic_score,
            ca.composite_score,
            ca.knockout_passed,
            ca.converted_employee_id,
            1 - (ca.cv_embedding <=> ${vectorLiteral}::vector(384)) AS cosine_similarity,
            ca.created_at
          FROM candidate_applications ca
          INNER JOIN job_requisitions jr
            ON jr.tenant_id = ca.tenant_id
           AND jr.job_id = ca.job_id
          WHERE ca.tenant_id = ${resolvedTenantId}::uuid
            AND ca.job_id <> ${normalizedExcludeJobId}::uuid
            AND ca.cv_embedding IS NOT NULL
            AND ca.composite_score >= ${safeMinScore}
          ORDER BY ca.cv_embedding <=> ${vectorLiteral}::vector(384) ASC
          LIMIT ${safeTopK}
        `;
      } else if (normalizedExcludeJobId) {
        rows = await tx.$queryRaw<TalentRediscoveryRawRow[]>`
          SELECT
            ca.application_id,
            ca.job_id,
            jr.job_title AS original_job_title,
            ca.source_channel,
            ca.stage,
            ca.rank_tier,
            ca.det_score,
            ca.bm25_score,
            ca.semantic_score,
            ca.composite_score,
            ca.knockout_passed,
            ca.converted_employee_id,
            1 - (ca.cv_embedding <=> ${vectorLiteral}::vector(384)) AS cosine_similarity,
            ca.created_at
          FROM candidate_applications ca
          INNER JOIN job_requisitions jr
            ON jr.tenant_id = ca.tenant_id
           AND jr.job_id = ca.job_id
          WHERE ca.tenant_id = ${resolvedTenantId}::uuid
            AND ca.job_id <> ${normalizedExcludeJobId}::uuid
            AND ca.cv_embedding IS NOT NULL
          ORDER BY ca.cv_embedding <=> ${vectorLiteral}::vector(384) ASC
          LIMIT ${safeTopK}
        `;
      } else if (safeMinScore !== null) {
        rows = await tx.$queryRaw<TalentRediscoveryRawRow[]>`
          SELECT
            ca.application_id,
            ca.job_id,
            jr.job_title AS original_job_title,
            ca.source_channel,
            ca.stage,
            ca.rank_tier,
            ca.det_score,
            ca.bm25_score,
            ca.semantic_score,
            ca.composite_score,
            ca.knockout_passed,
            ca.converted_employee_id,
            1 - (ca.cv_embedding <=> ${vectorLiteral}::vector(384)) AS cosine_similarity,
            ca.created_at
          FROM candidate_applications ca
          INNER JOIN job_requisitions jr
            ON jr.tenant_id = ca.tenant_id
           AND jr.job_id = ca.job_id
          WHERE ca.tenant_id = ${resolvedTenantId}::uuid
            AND ca.cv_embedding IS NOT NULL
            AND ca.composite_score >= ${safeMinScore}
          ORDER BY ca.cv_embedding <=> ${vectorLiteral}::vector(384) ASC
          LIMIT ${safeTopK}
        `;
      } else {
        rows = await tx.$queryRaw<TalentRediscoveryRawRow[]>`
          SELECT
            ca.application_id,
            ca.job_id,
            jr.job_title AS original_job_title,
            ca.source_channel,
            ca.stage,
            ca.rank_tier,
            ca.det_score,
            ca.bm25_score,
            ca.semantic_score,
            ca.composite_score,
            ca.knockout_passed,
            ca.converted_employee_id,
            1 - (ca.cv_embedding <=> ${vectorLiteral}::vector(384)) AS cosine_similarity,
            ca.created_at
          FROM candidate_applications ca
          INNER JOIN job_requisitions jr
            ON jr.tenant_id = ca.tenant_id
           AND jr.job_id = ca.job_id
          WHERE ca.tenant_id = ${resolvedTenantId}::uuid
            AND ca.cv_embedding IS NOT NULL
          ORDER BY ca.cv_embedding <=> ${vectorLiteral}::vector(384) ASC
          LIMIT ${safeTopK}
        `;
      }

      return rows.map((row) => ({
        applicationId: row.application_id,
        jobId: row.job_id,
        originalJobTitle: row.original_job_title,
        sourceChannel: row.source_channel,
        stage: row.stage,
        rankTier: toRankTier(row.rank_tier),
        detScore: toNullableNumber(row.det_score),
        bm25Score: toNullableNumber(row.bm25_score),
        semanticScore: toNullableNumber(row.semantic_score),
        compositeScore: toNullableNumber(row.composite_score),
        knockoutPassed:
          row.knockout_passed === null || row.knockout_passed === undefined
            ? true
            : Boolean(row.knockout_passed),
        convertedEmployeeId: row.converted_employee_id ?? null,
        cosineSimilarity: Number(row.cosine_similarity),
        createdAt:
          row.created_at instanceof Date
            ? row.created_at
            : new Date(row.created_at),
      }));
    }, resolvedTenantId);
  }

  async getCorpusDocumentStats(
    tenantId: string,
    jobId?: string,
    maxDocs: number = DEFAULT_CORPUS_DOCS,
  ): Promise<CorpusDocumentStats> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const safeMaxDocs = Number.isFinite(maxDocs)
      ? Math.max(1, Math.min(MAX_CORPUS_DOCS, Math.floor(maxDocs)))
      : DEFAULT_CORPUS_DOCS;

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const where: Record<string, unknown> = {
        tenantId: resolvedTenantId,
        ...(jobId ? { jobId } : {}),
        scrubbedText: { not: null },
      };

      const [totalDocs, rows] = await Promise.all([
        tx.candidateApplication.count({ where }),
        tx.candidateApplication.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          take: safeMaxDocs,
          select: { applicationId: true, scrubbedText: true },
        }),
      ]);

      const scrubbedDocs = rows
        .filter(
          (r): r is PrismaCandidateRow & { scrubbedText: string } =>
            typeof r.scrubbedText === 'string' && r.scrubbedText.trim().length > 0,
        )
        .map((r) => ({
          applicationId: r.applicationId,
          scrubbedText: r.scrubbedText,
        }));

      return {
        totalDocs,
        scrubbedDocs,
      };
    }, resolvedTenantId);
  }

  async saveEvaluationTrace(
    trace: EvaluationTraceInput,
    tenantId?: string,
  ): Promise<EvaluationTraceRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId ?? trace.tenantId);
    if (trace.tenantId && trace.tenantId.trim() !== resolvedTenantId) {
      throw new BadRequestException(
        'Evaluation trace tenantId does not match active tenant context.',
      );
    }
    const lockScopeKey = `${resolvedTenantId}:${trace.snapshotId}`;
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockScopeKey}))`;
      const agg = await tx.ruleExecutionTrace.aggregate({
        where: { snapshotId: trace.snapshotId, tenantId: resolvedTenantId },
        _max: { traceSeq: true },
      });
      const nextSeq = (agg._max.traceSeq ?? 0) + 1;

      const created = await tx.ruleExecutionTrace.create({
        data: {
          snapshotId: trace.snapshotId,
          traceSeq: nextSeq,
          tenantId: resolvedTenantId,
          moduleKey: 'RECRUITMENT',
          targetRecordId: trace.targetRecordId,
          factsSummary: trace.factsSummary,
          filterVerdict: trace.filterVerdict,
          rankPosition: trace.rankPosition ?? null,
          explainJson: trace.explainJson,
        },
      });

      return {
        snapshotId: created.snapshotId,
        traceSeq: created.traceSeq,
        tenantId: created.tenantId,
        targetRecordId: created.targetRecordId,
        filterVerdict: created.filterVerdict,
        rankPosition: created.rankPosition,
        executedAt: created.executedAt,
      };
    }, resolvedTenantId);
  }

  async findRuleExecutionTracesForApplication(
    tenantId: string,
    applicationId: string,
  ): Promise<RuleExecutionTraceDetailRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (typeof tx.ruleExecutionTrace.findMany !== 'function') {
        return [];
      }
      const rows = await tx.ruleExecutionTrace.findMany({
        where: {
          tenantId: resolvedTenantId,
          moduleKey: 'RECRUITMENT',
          targetRecordId: applicationId,
        },
        orderBy: [{ executedAt: 'desc' }, { traceSeq: 'desc' }],
        take: 50,
      });

      return rows.map((row) => ({
        snapshotId: row.snapshotId,
        traceSeq: row.traceSeq,
        tenantId: row.tenantId,
        moduleKey: row.moduleKey ?? 'RECRUITMENT',
        targetRecordId: row.targetRecordId,
        factsSummary: toJsonRecordOrNull(row.factsSummary) ?? {},
        filterVerdict: row.filterVerdict,
        rankPosition: row.rankPosition ?? null,
        explainJson: toJsonRecordOrNull(row.explainJson) ?? {},
        executedAt: row.executedAt,
      }));
    }, resolvedTenantId);
  }

  async appendCandidateStageEvent(
    tenantId: string,
    input: AppendCandidateStageEventInput,
  ): Promise<CandidateStageEventRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const toStage = assertValidStage(input.toStage, 'toStage');
    const fromStage =
      input.fromStage !== undefined && input.fromStage !== null
        ? assertValidStage(input.fromStage, 'fromStage')
        : null;

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.candidateStageEvent) {
        throw new BadRequestException(
          'CandidateStageEvent repository delegate is unavailable.',
        );
      }
      const row = await tx.candidateStageEvent.create({
        data: {
          tenantId: resolvedTenantId,
          applicationId: input.applicationId,
          jobId: input.jobId,
          fromStage,
          toStage,
          reasonCode: input.reasonCode?.trim() || null,
          reasonNote: input.reasonNote?.trim() || null,
          actorUserId:
            input.actorUserId && isValidUuid(input.actorUserId)
              ? input.actorUserId
              : null,
        },
      });
      return mapStageEventRow(row);
    }, resolvedTenantId);
  }

  async listCandidateStageEvents(
    tenantId: string,
    applicationId: string,
  ): Promise<CandidateStageEventRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.candidateStageEvent) {
        return [];
      }
      const rows = await tx.candidateStageEvent.findMany({
        where: { tenantId: resolvedTenantId, applicationId },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });
      return rows.map(mapStageEventRow);
    }, resolvedTenantId);
  }

  async upsertInterviewScorecard(
    tenantId: string,
    input: UpsertInterviewScorecardInput,
  ): Promise<InterviewScorecardRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const recommendation = assertValidRecommendation(input.recommendation);
    if (
      typeof input.overallRating !== 'number' ||
      !Number.isFinite(input.overallRating) ||
      input.overallRating < 0 ||
      input.overallRating > 99.99
    ) {
      throw new BadRequestException(
        'overallRating must be a finite number between 0 and 99.99.',
      );
    }

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.interviewScorecard) {
        throw new BadRequestException(
          'InterviewScorecard repository delegate is unavailable.',
        );
      }

      const row = await tx.interviewScorecard.upsert({
        where: {
          tenantId_applicationId_interviewerUserId: {
            tenantId: resolvedTenantId,
            applicationId: input.applicationId,
            interviewerUserId: input.interviewerUserId,
          },
        },
        create: {
          tenantId: resolvedTenantId,
          applicationId: input.applicationId,
          jobId: input.jobId,
          interviewerUserId: input.interviewerUserId,
          criteriaRatingsJson: input.criteriaRatingsJson,
          overallRating: Number(input.overallRating.toFixed(2)),
          recommendation,
          strengthsNote: input.strengthsNote ?? null,
          concernsNote: input.concernsNote ?? null,
          blindModeUsed: input.blindModeUsed ?? true,
          submittedAt: input.submittedAt ?? null,
        },
        update: {
          criteriaRatingsJson: input.criteriaRatingsJson,
          overallRating: Number(input.overallRating.toFixed(2)),
          recommendation,
          ...(input.strengthsNote !== undefined
            ? { strengthsNote: input.strengthsNote }
            : {}),
          ...(input.concernsNote !== undefined
            ? { concernsNote: input.concernsNote }
            : {}),
          ...(input.blindModeUsed !== undefined
            ? { blindModeUsed: input.blindModeUsed }
            : {}),
          ...(input.submittedAt !== undefined
            ? { submittedAt: input.submittedAt }
            : {}),
        },
      });
      return mapScorecardRow(row);
    }, resolvedTenantId);
  }

  async listInterviewScorecards(
    tenantId: string,
    applicationId: string,
  ): Promise<InterviewScorecardRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.interviewScorecard) {
        return [];
      }
      const rows = await tx.interviewScorecard.findMany({
        where: { tenantId: resolvedTenantId, applicationId },
        orderBy: { createdAt: 'asc' },
        take: 100,
      });
      return rows.map(mapScorecardRow);
    }, resolvedTenantId);
  }

  async listSkillGraphEdges(
    tenantId: string,
    domainTag?: string,
  ): Promise<SkillGraphEdgeRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const trimmedDomain = domainTag?.trim();
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.skillGraphEdge) {
        return [];
      }
      const rows = await tx.skillGraphEdge.findMany({
        where: {
          tenantId: resolvedTenantId,
          ...(trimmedDomain ? { domainTag: trimmedDomain } : {}),
        },
        orderBy: [{ sourceSkill: 'asc' }, { targetSkill: 'asc' }],
        take: 1000,
      });
      return rows.map(mapSkillEdgeRow);
    }, resolvedTenantId);
  }

  async upsertSkillGraphEdge(
    tenantId: string,
    input: UpsertSkillGraphEdgeInput,
  ): Promise<SkillGraphEdgeRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const sourceSkill = input.sourceSkill?.trim().slice(0, 120) ?? '';
    const targetSkill = input.targetSkill?.trim().slice(0, 120) ?? '';
    if (!sourceSkill || !targetSkill) {
      throw new BadRequestException(
        'sourceSkill and targetSkill must be non-empty strings.',
      );
    }
    const relationType = assertValidSkillRelation(input.relationType);
    const transferWeight =
      input.transferWeight !== undefined ? input.transferWeight : 0.6;
    if (
      typeof transferWeight !== 'number' ||
      !Number.isFinite(transferWeight) ||
      transferWeight < 0 ||
      transferWeight > 1
    ) {
      throw new BadRequestException(
        'transferWeight must be a finite number between 0 and 1.',
      );
    }

    const aliasesKm = Array.isArray(input.aliasesKm)
      ? input.aliasesKm.map((s) => s.trim()).filter(Boolean).slice(0, 50)
      : [];
    const aliasesEn = Array.isArray(input.aliasesEn)
      ? input.aliasesEn.map((s) => s.trim()).filter(Boolean).slice(0, 50)
      : [];

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.skillGraphEdge) {
        throw new BadRequestException(
          'SkillGraphEdge repository delegate is unavailable.',
        );
      }
      const row = await tx.skillGraphEdge.upsert({
        where: {
          tenantId_sourceSkill_targetSkill_relationType: {
            tenantId: resolvedTenantId,
            sourceSkill,
            targetSkill,
            relationType,
          },
        },
        create: {
          tenantId: resolvedTenantId,
          sourceSkill,
          targetSkill,
          relationType,
          transferWeight: Number(transferWeight.toFixed(3)),
          aliasesKm,
          aliasesEn,
          domainTag: input.domainTag?.trim() || null,
        },
        update: {
          transferWeight: Number(transferWeight.toFixed(3)),
          aliasesKm,
          aliasesEn,
          ...(input.domainTag !== undefined
            ? { domainTag: input.domainTag?.trim() || null }
            : {}),
        },
      });
      return mapSkillEdgeRow(row);
    }, resolvedTenantId);
  }

  async deleteSkillGraphEdge(
    tenantId: string,
    edgeId: string,
  ): Promise<boolean> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      if (!tx.skillGraphEdge) {
        return false;
      }
      const res = await tx.skillGraphEdge.deleteMany({
        where: { tenantId: resolvedTenantId, edgeId },
      });
      return res.count > 0;
    }, resolvedTenantId);
  }

  async appendWormAuditLog(entry: WormAuditInput, tenantId: string): Promise<void> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    if (entry.tenantId && entry.tenantId.trim() !== resolvedTenantId) {
      throw new BadRequestException(
        'Audit log tenantId does not match active tenant context.',
      );
    }
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.wormAuditLog.create({
        data: {
          tenantId: resolvedTenantId,
          actorUserId: entry.actorUserId,
          actorKind: 'HUMAN',
          snapshotId: entry.snapshotId ?? null,
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId ?? null,
          summaryEn: entry.summaryEn ?? null,
          summaryKh: entry.summaryKh ?? null,
          beforeAfterJson: entry.beforeAfterJson,
        },
      });
    }, resolvedTenantId);
  }

  async listChannelEntries(
    tenantId: string,
    jobId?: string,
  ): Promise<ChannelEntryRecord[]> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.candidateApplication.findMany({
        where: jobId ? { tenantId: resolvedTenantId, jobId } : { tenantId: resolvedTenantId },
        select: { sourceChannel: true, stage: true },
      });
      return rows.map((row) => ({
        sourceChannel: row.sourceChannel,
        stage: row.stage,
      }));
    }, resolvedTenantId);
  }

  async countCandidatesByJobIds(
    tenantId: string,
    jobIds: string[],
  ): Promise<Record<string, number>> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    const uniqueJobIds = Array.from(
      new Set(jobIds.map((id) => id.trim()).filter((id) => id.length > 0)),
    );
    if (uniqueJobIds.length === 0) {
      return {};
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.candidateApplication.findMany({
        where: { tenantId: resolvedTenantId, jobId: { in: uniqueJobIds } },
        select: { jobId: true },
      });
      const counts: Record<string, number> = {};
      for (const row of rows) {
        counts[row.jobId] = (counts[row.jobId] ?? 0) + 1;
      }
      return counts;
    }, resolvedTenantId);
  }
}
