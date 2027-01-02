import type { ListEnvelope } from '../../../../common/dto/list-query.dto';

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

export type CandidateEvalStatus = 'QUEUED' | 'PARSING' | 'SCORED' | 'FAILED';

export type InterviewRecommendation =
  | 'STRONG_HIRE'
  | 'HIRE'
  | 'NEUTRAL'
  | 'NO_HIRE'
  | 'STRONG_NO_HIRE';

export type SkillGraphRelationType =
  | 'SYNONYM_OF'
  | 'ADJACENT_TO'
  | 'PARENT_OF'
  | 'IMPLIES';

export interface RubricWeightsRecord {
  detWeight: number;
  bm25Weight: number;
  semanticWeight: number;
  knockoutSkills?: string[];
  preferredEducationTier?:
    | 'HIGH_SCHOOL'
    | 'ASSOCIATE'
    | 'BACHELOR'
    | 'MASTER'
    | 'PHD';
  minYearsExperience?: number;
  tierCutoffs?: {
    A: number;
    B: number;
    C: number;
  };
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
  defaultRoleId?: string | null;
  jobTitle: string;
  jobDescription?: string | null;
  requiredSkills: string[];
  rubricWeights: RubricWeightsRecord;
  customFields?: Record<string, unknown> | null;
  headcount: number;
  status: RecruitmentJobStatus;
  version?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateJobInput {
  departmentId: string;
  snapshotId: string;
  defaultRoleId?: string | null;
  jobTitle: string;
  jobDescription?: string | null;
  requiredSkills: string[];
  rubricWeights: RubricWeightsRecord;
  customFields?: Record<string, unknown> | null;
  headcount: number;
  status?: RecruitmentJobStatus;
}

export interface UpdateJobInput {
  defaultRoleId?: string | null;
  jobTitle?: string;
  jobDescription?: string | null;
  requiredSkills?: string[];
  rubricWeights?: RubricWeightsRecord;
  customFields?: Record<string, unknown> | null;
  headcount?: number;
  status?: RecruitmentJobStatus;
  expectedVersion?: number;
}

export interface CandidateParsedCvInput {
  tenantId: string;
  jobId: string;
  candidatePiiEnc: string;
  sourceChannel: string;
  cvObjectKey: string;
  detScore?: number | null;
  bm25Score?: number | null;
  semanticScore?: number | null;
  compositeScore?: number | null;
  rankTier?: RecruitmentRankTier | null;
  knockoutPassed?: boolean;
  stage?: string;
  evalStatus?: CandidateEvalStatus;
  parsedCvJson?: Record<string, unknown> | null;
  scrubbedText?: string | null;
  evidenceSpansJson?: unknown | null;
  authenticityFlagsJson?: Record<string, unknown> | null;
  criteriaVerdictsJson?: unknown | null;
  customFields?: Record<string, unknown> | null;
  offerLetterObjectKey?: string | null;
  offerLetterSha256?: string | null;
  offerMetadataJson?: Record<string, unknown> | null;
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
  evalStatus?: CandidateEvalStatus;
  parsedCvJson?: Record<string, unknown> | null;
  scrubbedText?: string | null;
  evidenceSpansJson?: unknown | null;
  authenticityFlagsJson?: Record<string, unknown> | null;
  criteriaVerdictsJson?: unknown | null;
  customFields?: Record<string, unknown> | null;
  offerLetterObjectKey?: string | null;
  offerLetterSha256?: string | null;
  offerMetadataJson?: Record<string, unknown> | null;
  convertedEmployeeId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CandidateWithPiiRecord extends SavedCandidateRecord {
  candidatePiiEnc: string;
}

export interface UpdateCandidateEvaluationInput {
  detScore?: number | null;
  bm25Score?: number | null;
  semanticScore?: number | null;
  compositeScore?: number | null;
  rankTier?: RecruitmentRankTier | null;
  knockoutPassed?: boolean;
  evalStatus?: CandidateEvalStatus;
  parsedCvJson?: Record<string, unknown> | null;
  scrubbedText?: string | null;
  evidenceSpansJson?: unknown | null;
  authenticityFlagsJson?: Record<string, unknown> | null;
  criteriaVerdictsJson?: unknown | null;
  customFields?: Record<string, unknown> | null;
  cvEmbedding?: number[];
  /**
   * When false (default), advances stage from `APPLIED` -> `initialStage` (default `SCREENED`)
   * ONLY if the persisted stage is still `APPLIED`, never clobbering manual HR stages.
   * When true, leaves `stage` completely untouched (ideal for rescore-only runs).
   */
  preserveStage?: boolean;
  initialStage?: 'SCREENING' | 'SCREENED';
  actorUserId?: string | null;
}

export interface UpdateCandidateOfferLetterInput {
  offerLetterObjectKey: string;
  offerLetterSha256: string;
  offerMetadataJson?: Record<string, unknown> | null;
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

export interface TalentRediscoveryMatch {
  applicationId: string;
  jobId: string;
  originalJobTitle: string;
  sourceChannel: string;
  stage: string;
  rankTier: RecruitmentRankTier | null;
  detScore: number | null;
  bm25Score: number | null;
  semanticScore: number | null;
  compositeScore: number | null;
  knockoutPassed: boolean;
  convertedEmployeeId: string | null;
  cosineSimilarity: number;
  createdAt: Date;
}

export interface CorpusDocumentStats {
  totalDocs: number;
  scrubbedDocs: Array<{
    applicationId: string;
    scrubbedText: string;
  }>;
}

export interface ListCandidatesSqlOptions {
  blindMode?: boolean;
  q?: string;
  stage?: string;
  rankTier?: RecruitmentRankTier;
  channel?: string;
  evalStatus?: CandidateEvalStatus;
  knockoutPassed?: boolean;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export type ListCandidatesSqlEnvelope = ListEnvelope<CandidateWithPiiRecord>;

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

export interface RuleExecutionTraceDetailRecord extends EvaluationTraceRecord {
  moduleKey: string;
  factsSummary: Record<string, unknown>;
  explainJson: Record<string, unknown>;
}

export interface AppendCandidateStageEventInput {
  applicationId: string;
  jobId: string;
  fromStage?: string | null;
  toStage: string;
  reasonCode?: string | null;
  reasonNote?: string | null;
  actorUserId?: string | null;
}

export interface CandidateStageEventRecord {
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

export interface UpsertInterviewScorecardInput {
  applicationId: string;
  jobId: string;
  interviewerUserId: string;
  criteriaRatingsJson: Record<string, unknown> | unknown[];
  overallRating: number;
  recommendation: InterviewRecommendation;
  strengthsNote?: string | null;
  concernsNote?: string | null;
  blindModeUsed?: boolean;
  submittedAt?: Date | null;
}

export interface InterviewScorecardRecord {
  scorecardId: string;
  tenantId: string;
  applicationId: string;
  jobId: string;
  interviewerUserId: string;
  criteriaRatingsJson: Record<string, unknown> | unknown[];
  overallRating: number;
  recommendation: InterviewRecommendation;
  strengthsNote: string | null;
  concernsNote: string | null;
  blindModeUsed: boolean;
  submittedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertSkillGraphEdgeInput {
  sourceSkill: string;
  targetSkill: string;
  relationType: SkillGraphRelationType;
  transferWeight?: number;
  aliasesKm?: string[];
  aliasesEn?: string[];
  domainTag?: string | null;
}

export interface SkillGraphEdgeRecord {
  edgeId: string;
  tenantId: string;
  sourceSkill: string;
  targetSkill: string;
  relationType: SkillGraphRelationType;
  transferWeight: number;
  aliasesKm: string[];
  aliasesEn: string[];
  domainTag: string | null;
  createdAt: Date;
  updatedAt: Date;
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
  reasonCode?: string | null;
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
  defaultRoleId?: string | null;
}

export interface IRecruitmentRepository {
  roleExistsInTenant?(roleId: string, tenantId: string): Promise<boolean>;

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

  findJobById?(tenantId: string, jobId: string): Promise<JobWithRubricRecord | null>;

  updateJobEmbedding?(
    tenantId: string,
    jobId: string,
    embedding384: number[],
  ): Promise<void>;

  listCandidatesByJob(jobId: string, tenantId: string): Promise<CandidateWithPiiRecord[]>;

  listCandidatesForJob?(
    tenantId: string,
    jobId: string,
    options?: ListCandidatesSqlOptions,
  ): Promise<ListCandidatesSqlEnvelope>;

  findCandidateById(
    applicationId: string,
    tenantId: string,
  ): Promise<CandidateWithPiiRecord | null>;

  findCandidateDetail?(
    tenantId: string,
    applicationId: string,
  ): Promise<CandidateWithPiiRecord | null>;

  listCandidatesByIds?(
    tenantId: string,
    applicationIds: string[],
  ): Promise<CandidateWithPiiRecord[]>;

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

  createCandidateApplication?(
    tenantId: string,
    input: Omit<CandidateParsedCvInput, 'tenantId'> & { tenantId?: string },
  ): Promise<SavedCandidateRecord>;

  updateCandidateEvaluation?(
    tenantId: string,
    applicationId: string,
    payload: UpdateCandidateEvaluationInput,
  ): Promise<SavedCandidateRecord | null>;

  updateCandidateEvaluationSafe?(
    tenantId: string,
    applicationId: string,
    payload: UpdateCandidateEvaluationInput,
  ): Promise<SavedCandidateRecord | null>;

  updateCandidateEvalStatus?(
    tenantId: string,
    applicationId: string,
    evalStatus: CandidateEvalStatus,
  ): Promise<SavedCandidateRecord | null>;

  updateCandidateCriteriaVerdicts?(
    tenantId: string,
    applicationId: string,
    criteriaVerdictsJson: unknown,
  ): Promise<SavedCandidateRecord | null>;

  updateCandidateOfferLetter?(
    tenantId: string,
    applicationId: string,
    payload: UpdateCandidateOfferLetterInput,
  ): Promise<SavedCandidateRecord | null>;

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

  queryCrossJobTalentRediscovery?(
    tenantId: string,
    queryEmbedding384: number[],
    excludeJobId: string | null | undefined,
    topK: number,
    minScore?: number,
  ): Promise<TalentRediscoveryMatch[]>;

  getCorpusDocumentStats?(
    tenantId: string,
    jobId?: string,
    maxDocs?: number,
  ): Promise<CorpusDocumentStats>;

  saveEvaluationTrace(
    trace: EvaluationTraceInput,
    tenantId?: string,
  ): Promise<EvaluationTraceRecord>;

  findRuleExecutionTracesForApplication?(
    tenantId: string,
    applicationId: string,
  ): Promise<RuleExecutionTraceDetailRecord[]>;

  appendCandidateStageEvent?(
    tenantId: string,
    input: AppendCandidateStageEventInput,
  ): Promise<CandidateStageEventRecord>;

  listCandidateStageEvents?(
    tenantId: string,
    applicationId: string,
  ): Promise<CandidateStageEventRecord[]>;

  upsertInterviewScorecard?(
    tenantId: string,
    input: UpsertInterviewScorecardInput,
  ): Promise<InterviewScorecardRecord>;

  listInterviewScorecards?(
    tenantId: string,
    applicationId: string,
  ): Promise<InterviewScorecardRecord[]>;

  listSkillGraphEdges?(
    tenantId: string,
    domainTag?: string,
  ): Promise<SkillGraphEdgeRecord[]>;

  upsertSkillGraphEdge?(
    tenantId: string,
    input: UpsertSkillGraphEdgeInput,
  ): Promise<SkillGraphEdgeRecord>;

  deleteSkillGraphEdge?(tenantId: string, edgeId: string): Promise<boolean>;

  appendWormAuditLog(entry: WormAuditInput, tenantId: string): Promise<void>;

  listChannelEntries(tenantId: string, jobId?: string): Promise<ChannelEntryRecord[]>;
}
