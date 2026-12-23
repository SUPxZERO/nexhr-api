import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import {
  CandidateParsedCvInput,
  EvaluationTraceInput,
  EvaluationTraceRecord,
  IRecruitmentRepository,
  JobWithRubricRecord,
  RecruitmentJobStatus,
  RecruitmentRankTier,
  RubricWeightsRecord,
  SavedCandidateRecord,
  SemanticCandidateMatch,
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
    findFirst: (args: { where: { jobId: string } }) => Promise<PrismaJobRow | null>;
  };
  candidateApplication: {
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
  $executeRaw: (query: TemplateStringsArray, ...values: unknown[]) => Promise<number>;
  $queryRaw: <T = unknown>(query: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
}

const DEFAULT_RUBRIC_WEIGHTS: RubricWeightsRecord = {
  detWeight: 0.4,
  bm25Weight: 0.35,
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
  const obj = raw as Partial<RubricWeightsRecord>;
  return {
    detWeight: typeof obj.detWeight === 'number' ? obj.detWeight : DEFAULT_RUBRIC_WEIGHTS.detWeight,
    bm25Weight:
      typeof obj.bm25Weight === 'number' ? obj.bm25Weight : DEFAULT_RUBRIC_WEIGHTS.bm25Weight,
    semanticWeight:
      typeof obj.semanticWeight === 'number'
        ? obj.semanticWeight
        : DEFAULT_RUBRIC_WEIGHTS.semanticWeight,
    knockoutSkills: Array.isArray(obj.knockoutSkills) ? obj.knockoutSkills : [],
    preferredEducationTier: obj.preferredEducationTier ?? 'BACHELOR',
    recencyMultipliers: obj.recencyMultipliers ?? DEFAULT_RUBRIC_WEIGHTS.recencyMultipliers,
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

@Injectable()
export class PrismaRecruitmentRepository implements IRecruitmentRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async findJobWithRubric(
    jobId: string,
    tenantId?: string,
  ): Promise<JobWithRubricRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as RecruitmentTxClient;
      const row = await tx.jobRequisition.findFirst({
        where: { jobId },
      });

      if (!row) {
        return null;
      }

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
}
