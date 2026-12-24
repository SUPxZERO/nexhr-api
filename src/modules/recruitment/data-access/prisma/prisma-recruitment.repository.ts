import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import {
  CandidateParsedCvInput,
  CandidateWithPiiRecord,
  ChannelEntryRecord,
  CreateJobInput,
  EvaluationTraceInput,
  EvaluationTraceRecord,
  IRecruitmentRepository,
  JobWithRubricRecord,
  RecruitmentJobStatus,
  RecruitmentRankTier,
  RubricWeightsRecord,
  SavedCandidateRecord,
  SemanticCandidateMatch,
  UpdateJobInput,
  WormAuditInput,
} from '../interfaces/recruitment.repository.interface';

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
  stage: string;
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
  jobRequisition: {
    findMany: (args: {
      where: { tenantId: string; status?: RecruitmentJobStatus };
      orderBy: { createdAt: 'desc' };
    }) => Promise<PrismaJobRow[]>;
    findFirst: (args: { where: { jobId: string; tenantId?: string } }) => Promise<PrismaJobRow | null>;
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
      where: { jobId: string };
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
      where: { tenantId: string; jobId?: string };
      orderBy?: Array<{ compositeScore: 'desc' } | { createdAt: 'desc' }>;
      select?: { sourceChannel: true; stage: true };
    }) => Promise<PrismaCandidateRow[]>;
    findFirst: (args: {
      where: { applicationId: string; tenantId: string };
    }) => Promise<PrismaCandidateRow | null>;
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
        stage: string;
      };
    }) => Promise<PrismaCandidateRow>;
    update: (args: {
      where: { applicationId: string };
      data: { stage: string };
    }) => Promise<PrismaCandidateRow>;
  };
  ruleExecutionTrace: {
    aggregate: (args: {
      where: { snapshotId: string };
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

function toRubricWeights(raw: unknown): RubricWeightsRecord {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_RUBRIC_WEIGHTS;
  }
  const obj = raw as Record<string, unknown>;
  const nested =
    obj.weights && typeof obj.weights === 'object'
      ? (obj.weights as Record<string, unknown>)
      : undefined;

  const pickWeight = (
    flatKey: 'detWeight' | 'bm25Weight' | 'semanticWeight',
    nestedKey: 'det' | 'bm25' | 'sem',
    fallback: number,
  ): number => {
    const flatVal = obj[flatKey];
    if (typeof flatVal === 'number' && Number.isFinite(flatVal)) {
      return flatVal;
    }
    const nestedVal = nested?.[nestedKey];
    if (typeof nestedVal === 'number' && Number.isFinite(nestedVal)) {
      return nestedVal;
    }
    return fallback;
  };

  const preferredRaw = obj.preferredEducationTier;
  const preferredEducationTier: RubricWeightsRecord['preferredEducationTier'] =
    preferredRaw === 'HIGH_SCHOOL' ||
    preferredRaw === 'ASSOCIATE' ||
    preferredRaw === 'BACHELOR' ||
    preferredRaw === 'MASTER' ||
    preferredRaw === 'PHD'
      ? preferredRaw
      : 'BACHELOR';

  return {
    detWeight: pickWeight('detWeight', 'det', DEFAULT_RUBRIC_WEIGHTS.detWeight),
    bm25Weight: pickWeight('bm25Weight', 'bm25', DEFAULT_RUBRIC_WEIGHTS.bm25Weight),
    semanticWeight: pickWeight('semanticWeight', 'sem', DEFAULT_RUBRIC_WEIGHTS.semanticWeight),
    knockoutSkills: Array.isArray(obj.knockoutSkills)
      ? obj.knockoutSkills.filter((s): s is string => typeof s === 'string')
      : [],
    preferredEducationTier,
    recencyMultipliers:
      obj.recencyMultipliers && typeof obj.recencyMultipliers === 'object'
        ? (obj.recencyMultipliers as RubricWeightsRecord['recencyMultipliers'])
        : DEFAULT_RUBRIC_WEIGHTS.recencyMultipliers,
  };
}

function formatPgVector(embedding: number[]): string {
  const sanitized = embedding.map((v) => (Number.isFinite(v) ? v : 0));
  return `[${sanitized.join(',')}]`;
}

function toRankTier(value: string | null): RecruitmentRankTier | null {
  if (value === 'A' || value === 'B' || value === 'C' || value === 'D') {
    return value;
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
    stage: row.stage,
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

@Injectable()
export class PrismaRecruitmentRepository implements IRecruitmentRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async listJobs(tenantId: string, status?: RecruitmentJobStatus): Promise<JobWithRubricRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.jobRequisition.findMany({
        where: status ? { tenantId, status } : { tenantId },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map(mapJobRow);
    }, tenantId);
  }

  async createJob(input: CreateJobInput, tenantId: string): Promise<JobWithRubricRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.jobRequisition.create({
        data: {
          tenantId,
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
    }, tenantId);
  }

  async updateJob(
    jobId: string,
    input: UpdateJobInput,
    tenantId: string,
  ): Promise<JobWithRubricRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const existing = await tx.jobRequisition.findFirst({
        where: { jobId, tenantId },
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
        where: { jobId },
        data,
      });
      return mapJobRow(updated);
    }, tenantId);
  }

  async findJobWithRubric(
    jobId: string,
    tenantId?: string,
  ): Promise<JobWithRubricRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.jobRequisition.findFirst({
        where: tenantId ? { jobId, tenantId } : { jobId },
      });
      return row ? mapJobRow(row) : null;
    }, tenantId);
  }

  async listCandidatesByJob(jobId: string, tenantId: string): Promise<CandidateWithPiiRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.candidateApplication.findMany({
        where: { tenantId, jobId },
        orderBy: [{ compositeScore: 'desc' }, { createdAt: 'desc' }],
      });
      return rows.map(mapCandidateWithPiiRow);
    }, tenantId);
  }

  async findCandidateById(
    applicationId: string,
    tenantId: string,
  ): Promise<CandidateWithPiiRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.candidateApplication.findFirst({
        where: { applicationId, tenantId },
      });
      return row ? mapCandidateWithPiiRow(row) : null;
    }, tenantId);
  }

  async updateCandidateStage(
    applicationId: string,
    toStage: string,
    tenantId: string,
  ): Promise<SavedCandidateRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const existing = await tx.candidateApplication.findFirst({
        where: { applicationId, tenantId },
      });
      if (!existing) {
        return null;
      }

      const updated = await tx.candidateApplication.update({
        where: { applicationId },
        data: { stage: toStage },
      });
      return mapCandidateRow(updated);
    }, tenantId);
  }

  async saveCandidateAndParsedCv(
    input: CandidateParsedCvInput,
    tenantId?: string,
  ): Promise<SavedCandidateRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.candidateApplication.create({
        data: {
          tenantId: input.tenantId,
          jobId: input.jobId,
          candidatePiiEnc: input.candidatePiiEnc,
          sourceChannel: input.sourceChannel,
          cvObjectKey: input.cvObjectKey,
          detScore: input.detScore,
          bm25Score: input.bm25Score,
          semanticScore: input.semanticScore,
          compositeScore: input.compositeScore,
          rankTier: input.rankTier,
          stage: input.stage ?? 'APPLIED',
        },
      });
      return mapCandidateRow(row);
    }, tenantId ?? input.tenantId);
  }

  async upsertCvVectorPgvector(
    applicationId: string,
    embedding: number[],
    tenantId?: string,
  ): Promise<void> {
    const vectorLiteral = formatPgVector(embedding);
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.$executeRaw`
        UPDATE candidate_applications
        SET cv_embedding = ${vectorLiteral}::vector,
            updated_at = NOW()
        WHERE application_id = ${applicationId}::uuid
      `;
    }, tenantId);
  }

  async querySemanticTopK(
    jobId: string,
    queryEmbedding: number[],
    topK: number,
    tenantId?: string,
  ): Promise<SemanticCandidateMatch[]> {
    const safeTopK = Math.max(1, Math.min(100, Math.floor(topK)));
    const vectorLiteral = formatPgVector(queryEmbedding);

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.$queryRaw<SemanticRawRow[]>`
        SELECT
          application_id,
          job_id,
          source_channel,
          stage,
          rank_tier,
          composite_score,
          1 - (cv_embedding <=> ${vectorLiteral}::vector) AS cosine_similarity
        FROM candidate_applications
        WHERE job_id = ${jobId}::uuid
          AND cv_embedding IS NOT NULL
        ORDER BY cv_embedding <=> ${vectorLiteral}::vector ASC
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
    }, tenantId);
  }

  async saveEvaluationTrace(
    trace: EvaluationTraceInput,
    tenantId?: string,
  ): Promise<EvaluationTraceRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const agg = await tx.ruleExecutionTrace.aggregate({
        where: { snapshotId: trace.snapshotId },
        _max: { traceSeq: true },
      });
      const nextSeq = (agg._max.traceSeq ?? 0) + 1;

      const created = await tx.ruleExecutionTrace.create({
        data: {
          snapshotId: trace.snapshotId,
          traceSeq: nextSeq,
          tenantId: trace.tenantId,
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
    }, tenantId ?? trace.tenantId);
  }

  async appendWormAuditLog(entry: WormAuditInput, tenantId: string): Promise<void> {
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      await tx.wormAuditLog.create({
        data: {
          tenantId: entry.tenantId,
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
    }, tenantId);
  }

  async listChannelEntries(tenantId: string, jobId?: string): Promise<ChannelEntryRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const rows = await tx.candidateApplication.findMany({
        where: jobId ? { tenantId, jobId } : { tenantId },
        select: { sourceChannel: true, stage: true },
      });
      return rows.map((row) => ({
        sourceChannel: row.sourceChannel,
        stage: row.stage,
      }));
    }, tenantId);
  }
}
