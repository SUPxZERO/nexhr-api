export const RECRUITMENT_REPOSITORY = Symbol('RECRUITMENT_REPOSITORY');

export type RecruitmentRankTier = 'A' | 'B' | 'C' | 'D';

export type RecruitmentJobStatus = 'DRAFT' | 'OPEN' | 'CLOSED';

export interface RubricWeightsRecord {
  detWeight: number;
  bm25Weight: number;
  semanticWeight: number;
  knockoutSkills?: string[];
  preferredEducationTier?: 'HIGH_SCHOOL' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'PHD';
  recencyMultipliers?: {
    current: number;
    recent: number;
    older: number;
  };
}

export interface JobWithRubricRecord {
  jobId: string;
  tenantId: string;
  departmentId: string;
  snapshotId: string;
  jobTitle: string;
  requiredSkills: string[];
  rubricWeights: RubricWeightsRecord;
  headcount: number;
  status: RecruitmentJobStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateJobInput {
  departmentId: string;
  snapshotId: string;
  jobTitle: string;
  requiredSkills: string[];
  rubricWeights: RubricWeightsRecord;
  headcount: number;
  status?: RecruitmentJobStatus;
}

export interface UpdateJobInput {
  jobTitle?: string;
  requiredSkills?: string[];
  rubricWeights?: RubricWeightsRecord;
  headcount?: number;
  status?: RecruitmentJobStatus;
}

export interface CandidateParsedCvInput {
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
  stage?: string;
}

export interface SavedCandidateRecord {
  applicationId: string;
  tenantId: string;
  jobId: string;
  sourceChannel: string;
  cvObjectKey: string;
  detScore: number | null;
  bm25Score: number | null;
  semanticScore: number | null;
  compositeScore: number | null;
  rankTier: RecruitmentRankTier | null;
  stage: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CandidateWithPiiRecord extends SavedCandidateRecord {
  candidatePiiEnc: string;
}

export interface SemanticCandidateMatch {
  applicationId: string;
  jobId: string;
  sourceChannel: string;
  stage: string;
  rankTier: RecruitmentRankTier | null;
  compositeScore: number | null;
  cosineSimilarity: number;
}

export interface EvaluationTraceInput {
  snapshotId: string;
  tenantId: string;
  targetRecordId: string;
  factsSummary: Record<string, unknown>;
  filterVerdict: string;
  rankPosition?: number | null;
  explainJson: Record<string, unknown>;
}

export interface EvaluationTraceRecord {
  snapshotId: string;
  traceSeq: number;
  tenantId: string;
  targetRecordId: string;
  filterVerdict: string;
  rankPosition: number | null;
  executedAt: Date;
}

export interface WormAuditInput {
  tenantId: string;
  actorUserId: string;
  snapshotId?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  summaryEn?: string | null;
  summaryKh?: string | null;
  beforeAfterJson: Record<string, unknown>;
}

export interface ChannelEntryRecord {
  sourceChannel: string;
  stage: string;
}

export interface IRecruitmentRepository {
  listJobs(tenantId: string, status?: RecruitmentJobStatus): Promise<JobWithRubricRecord[]>;

  createJob(input: CreateJobInput, tenantId: string): Promise<JobWithRubricRecord>;

  updateJob(
    jobId: string,
    input: UpdateJobInput,
    tenantId: string,
  ): Promise<JobWithRubricRecord | null>;

  findJobWithRubric(jobId: string, tenantId?: string): Promise<JobWithRubricRecord | null>;

  listCandidatesByJob(jobId: string, tenantId: string): Promise<CandidateWithPiiRecord[]>;

  findCandidateById(
    applicationId: string,
    tenantId: string,
  ): Promise<CandidateWithPiiRecord | null>;

  updateCandidateStage(
    applicationId: string,
    toStage: string,
    tenantId: string,
  ): Promise<SavedCandidateRecord | null>;

  saveCandidateAndParsedCv(
    input: CandidateParsedCvInput,
    tenantId?: string,
  ): Promise<SavedCandidateRecord>;

  upsertCvVectorPgvector(
    applicationId: string,
    embedding: number[],
    tenantId?: string,
  ): Promise<void>;

  querySemanticTopK(
    jobId: string,
    queryEmbedding: number[],
    topK: number,
    tenantId?: string,
  ): Promise<SemanticCandidateMatch[]>;

  saveEvaluationTrace(
    trace: EvaluationTraceInput,
    tenantId?: string,
  ): Promise<EvaluationTraceRecord>;

  appendWormAuditLog(entry: WormAuditInput, tenantId: string): Promise<void>;

  listChannelEntries(tenantId: string, jobId?: string): Promise<ChannelEntryRecord[]>;
}
