import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../../common/utils/bilingual-search.util';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import {
  CandidateParsedCvInput,
  CandidateWithPiiRecord,
  ChannelEntryRecord,
  ConvertCandidateToEmployeeRepoInput,
  ConvertCandidateToEmployeeRepoResult,
  CreateJobInput,
  EvaluationTraceInput,
  EvaluationTraceRecord,
  IRecruitmentRepository,
  JobStatusCountsRecord,
  JobWithRubricRecord,
  ListJobsFilter,
  RecruitmentContractType,
  RecruitmentJobStatus,
  RecruitmentPayBasis,
  RecruitmentRankTier,
  RubricWeightsRecord,
  SavedCandidateRecord,
  SemanticCandidateMatch,
  TransitionStageAtomicInput,
  TransitionStageAtomicOutcome,
  UpdateJobInput,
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

interface PrismaJobRow {
  jobId: string;
  tenantId: string;
  departmentId: string;
  snapshotId: string;
  jobTitle: string;
  requiredSkills: string[];
  rubricWeights: unknown;
  headcount: number;
  status: string;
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
  convertedEmployeeId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

interface PrismaTraceRow {
  snapshotId: string;
  traceSeq: number;
  tenantId: string;
  targetRecordId: string;
  filterVerdict: string;
  rankPosition: number | null;
  executedAt: Date;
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
      select?: { departmentId: true };
    }) => Promise<{ departmentId: string } | null>;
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
      where: {
        tenantId: string;
        status?: RecruitmentJobStatus;
        jobTitle?: { contains: string; mode: 'insensitive' };
      };
      orderBy?: Record<string, 'asc' | 'desc'>;
      take?: number;
      select?: { status: true };
    }) => Promise<PrismaJobRow[]>;
    findFirst: (args: {
      where: { jobId: string; tenantId?: string };
    }) => Promise<PrismaJobRow | null>;
    create: (args: {
      data: {
        tenantId: string;
        departmentId: string;
        snapshotId: string;
        jobTitle: string;
        requiredSkills: string[];
        rubricWeights: RubricWeightsRecord;
        headcount: number;
        status: RecruitmentJobStatus;
      };
    }) => Promise<PrismaJobRow>;
    update: (args: {
      where: { jobId: string; tenantId: string };
      data: Partial<{
        jobTitle: string;
        requiredSkills: string[];
        rubricWeights: RubricWeightsRecord;
        headcount: number;
        status: RecruitmentJobStatus;
      }>;
    }) => Promise<PrismaJobRow>;
  };
  candidateApplication: {
    findMany: (args: {
      where: { tenantId: string; jobId?: string | { in: string[] } };
      orderBy?: Array<{ compositeScore: 'desc' } | { createdAt: 'desc' }>;
      select?: { sourceChannel: true; stage: true } | { jobId: true };
    }) => Promise<PrismaCandidateRow[]>;
    findFirst: (args: {
      where: { applicationId: string; tenantId: string };
    }) => Promise<PrismaCandidateRow | null>;
    count: (args: {
      where: { tenantId: string; jobId: string; stage: string };
    }) => Promise<number>;
    create: (args: {
      data: {
        tenantId: string;
        jobId: string;
        candidatePiiEnc: string;
        sourceChannel: string;
        cvObjectKey: string;
        detScore: number;
        bm25Score: number;
        semanticScore: number;
        compositeScore: number;
        rankTier: RecruitmentRankTier;
        knockoutPassed: boolean;
        stage: string;
      };
    }) => Promise<PrismaCandidateRow>;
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
  value: { toNumber?: () => number } | number | string | null,
): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'number') {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof value.toNumber === 'function') {
    return value.toNumber();
  }
  return null;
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

function toRankTier(value: string | null): RecruitmentRankTier | null {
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

function mapJobRow(row: PrismaJobRow): JobWithRubricRecord {
  return {
    jobId: row.jobId,
    tenantId: row.tenantId,
    departmentId: row.departmentId,
    snapshotId: row.snapshotId,
    jobTitle: row.jobTitle,
    requiredSkills: row.requiredSkills,
    rubricWeights: toRubricWeights(row.rubricWeights),
    headcount: row.headcount,
    status: toJobStatus(row.status),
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

function assertRequiredTenantId(tenantId: string | undefined): string {
  const trimmed = typeof tenantId === 'string' ? tenantId.trim() : '';
  if (!trimmed) {
    throw new BadRequestException(
      'Active tenantId is required for recruitment repository operations.',
    );
  }
  return trimmed;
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
          ...(q ? { jobTitle: { contains: q, mode: 'insensitive' as const } } : {}),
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

  async createJob(input: CreateJobInput, tenantId: string): Promise<JobWithRubricRecord> {
    const resolvedTenantId = assertRequiredTenantId(tenantId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.jobRequisition.create({
        data: {
          tenantId: resolvedTenantId,
          departmentId: input.departmentId,
          snapshotId: input.snapshotId,
          jobTitle: input.jobTitle,
          requiredSkills: input.requiredSkills,
          rubricWeights: input.rubricWeights,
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
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const existing = await tx.jobRequisition.findFirst({
        where: { jobId, tenantId: resolvedTenantId },
      });
      if (!existing) {
        return null;
      }

      const data: Partial<{
        jobTitle: string;
        requiredSkills: string[];
        rubricWeights: RubricWeightsRecord;
        headcount: number;
        status: RecruitmentJobStatus;
      }> = {};
      if (input.jobTitle !== undefined) data.jobTitle = input.jobTitle;
      if (input.requiredSkills !== undefined) data.requiredSkills = input.requiredSkills;
      if (input.rubricWeights !== undefined) data.rubricWeights = input.rubricWeights;
      if (input.headcount !== undefined) data.headcount = input.headcount;
      if (input.status !== undefined) data.status = input.status;

      const updated = await tx.jobRequisition.update({
        where: { jobId, tenantId: resolvedTenantId },
        data,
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
          select: { departmentId: true },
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
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.candidateApplication.create({
        data: {
          tenantId: resolvedTenantId,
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
        },
      });
      return mapCandidateRow(row);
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
