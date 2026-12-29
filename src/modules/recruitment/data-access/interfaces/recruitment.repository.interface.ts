export const RECRUITMENT_REPOSITORY = Symbol('RECRUITMENT_REPOSITORY');

export type RecruitmentRankTier = 'A' | 'B' | 'C' | 'D';

export type RecruitmentJobStatus = 'DRAFT' | 'OPEN' | 'CLOSED';

export type RecruitmentContractType = 'UDC' | 'FDC';

export type RecruitmentPayBasis =
  | 'MONTHLY_FIXED'
  | 'DAILY_RATE'
  | 'HOURLY_RATE'
  | 'PIECE_UNIT_RATE'
  | 'COMMISSION_KPI'
  | 'HYBRID';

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
  knockoutPassed: boolean;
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
  knockoutPassed: boolean;
  stage: string;
  convertedEmployeeId: string | null;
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

export interface JobStatusCountsRecord {
  DRAFT: number;
  OPEN: number;
  CLOSED: number;
}

export interface ListJobsFilter {
  status?: RecruitmentJobStatus;
  q?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
}

export interface TransitionStageAtomicInput {
  tenantId: string;
  applicationId: string;
  expectedJobId?: string;
  expectedFromStage: string;
  toStage: string;
  actorUserId: string;
  reason?: string | null;
  snapshotId?: string | null;
}

export type TransitionStageAtomicOutcome =
  | { outcome: 'UPDATED'; candidate: SavedCandidateRecord }
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'STAGE_CONFLICT'; currentStage: string };

export interface ConvertCandidateToEmployeeRepoInput {
  tenantId: string;
  applicationId: string;
  actorUserId: string;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  branchId: string;
  departmentId?: string;
  hireDate: Date;
  nationalIdEnc?: string | null;
  customFields: Record<string, unknown>;
  contractType: RecruitmentContractType;
  payBasis: RecruitmentPayBasis;
  baseSalaryEnc: string;
  salaryCurrency: string;
  validTo: Date | null;
  cumulativeFdcMonths: number;
  probationMonths: number;
  handoffMetadata: Record<string, unknown>;
}

export interface ConvertCandidateToEmployeeRepoResult {
  applicationId: string;
  jobId: string;
  employeeId: string;
  employeeCode: string;
  contractId: string;
  contractType: RecruitmentContractType;
  contractStatus: 'RUNNING';
  branchId: string;
  departmentId: string;
  hireDate: Date;
  validTo: Date | null;
  hiredCount: number;
  headcount: number;
  jobStatus: RecruitmentJobStatus;
  jobAutoClosed: boolean;
}

export interface IRecruitmentRepository {
  listJobs(
    tenantId: string,
    filter?: RecruitmentJobStatus | ListJobsFilter,
  ): Promise<JobWithRubricRecord[]>;

  countCandidatesByJobIds?(
    tenantId: string,
    jobIds: string[],
  ): Promise<Record<string, number>>;

  getJobStatusCounts(tenantId: string): Promise<JobStatusCountsRecord>;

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

  transitionCandidateStageAtomic(
    input: TransitionStageAtomicInput,
  ): Promise<TransitionStageAtomicOutcome>;

  convertHiredCandidateToEmployeeAtomic(
    input: ConvertCandidateToEmployeeRepoInput,
  ): Promise<ConvertCandidateToEmployeeRepoResult>;

  saveCandidateAndParsedCv(
    input: CandidateParsedCvInput,
    tenantId?: string,
  ): Promise<SavedCandidateRecord>;

  upsertCvVectorPgvector(
    applicationId: string,
    embedding: number[],
    tenantId: string,
  ): Promise<void>;

  querySemanticTopK(
    jobId: string | null | undefined,
    queryEmbedding: number[],
    topK: number,
    tenantId: string,
  ): Promise<SemanticCandidateMatch[]>;

  saveEvaluationTrace(
    trace: EvaluationTraceInput,
    tenantId?: string,
  ): Promise<EvaluationTraceRecord>;

  appendWormAuditLog(entry: WormAuditInput, tenantId: string): Promise<void>;

  listChannelEntries(tenantId: string, jobId?: string): Promise<ChannelEntryRecord[]>;
}
