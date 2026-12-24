import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export type AtsStageDto =
  | 'APPLIED'
  | 'SCREENING'
  | 'SCREENED'
  | 'SHORTLISTED'
  | 'INTERVIEW'
  | 'OFFER'
  | 'HIRED'
  | 'REJECTED'
  | 'WITHDRAWN';

export type EducationTierDto = 'HIGH_SCHOOL' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'PHD';

export type JobStatusDto = 'DRAFT' | 'OPEN' | 'CLOSED';

export class RecencyMultipliersDto {
  @ApiProperty({ example: 1.2 })
  current!: number;

  @ApiProperty({ example: 1.0 })
  recent!: number;

  @ApiProperty({ example: 0.8 })
  older!: number;
}

export class NestedRubricWeightsDto {
  @ApiPropertyOptional({ example: 0.45 })
  det?: number;

  @ApiPropertyOptional({ example: 0.3 })
  bm25?: number;

  @ApiPropertyOptional({ example: 0.25 })
  sem?: number;
}

export class RubricWeightsDto {
  @ApiProperty({ example: 0.45 })
  detWeight!: number;

  @ApiProperty({ example: 0.3 })
  bm25Weight!: number;

  @ApiProperty({ example: 0.25 })
  semanticWeight!: number;

  @ApiPropertyOptional({
    type: NestedRubricWeightsDto,
    description: 'Alternative nested weight format supported by normalizeRubricConfig',
  })
  weights?: NestedRubricWeightsDto;

  @ApiPropertyOptional({ type: [String], example: ['NSSF', 'Cambodia Labor Law'] })
  knockoutSkills?: string[];

  @ApiPropertyOptional({
    enum: ['HIGH_SCHOOL', 'ASSOCIATE', 'BACHELOR', 'MASTER', 'PHD'],
    example: 'BACHELOR',
  })
  preferredEducationTier?: EducationTierDto;

  @ApiPropertyOptional({ type: RecencyMultipliersDto })
  recencyMultipliers?: RecencyMultipliersDto;
}

export class CreateJobDto {
  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiProperty({ format: 'uuid' })
  snapshotId!: string;

  @ApiProperty({ example: 'HR & Payroll Officer' })
  jobTitle!: string;

  @ApiProperty({ type: [String], example: ['Cambodia Labor Law', 'NSSF', 'GDT Tax on Salary'] })
  requiredSkills!: string[];

  @ApiProperty({ type: RubricWeightsDto })
  rubricWeights!: RubricWeightsDto;

  @ApiProperty({ example: 1, minimum: 1 })
  headcount!: number;

  @ApiPropertyOptional({ enum: ['DRAFT', 'OPEN', 'CLOSED'], example: 'OPEN' })
  status?: JobStatusDto;
}

export class UpdateJobDto {
  @ApiPropertyOptional({ example: 'Senior HR & Payroll Officer' })
  jobTitle?: string;

  @ApiPropertyOptional({ type: [String], example: ['Cambodia Labor Law', 'NSSF', 'Prakas 443'] })
  requiredSkills?: string[];

  @ApiPropertyOptional({ type: RubricWeightsDto })
  rubricWeights?: RubricWeightsDto;

  @ApiPropertyOptional({ example: 2, minimum: 1 })
  headcount?: number;

  @ApiPropertyOptional({ enum: ['DRAFT', 'OPEN', 'CLOSED'], example: 'OPEN' })
  status?: JobStatusDto;
}

export class ListJobsQueryDto {
  @ApiPropertyOptional({ enum: ['DRAFT', 'OPEN', 'CLOSED'] })
  status?: JobStatusDto;
}

export class ListCandidatesQueryDto {
  @ApiPropertyOptional({
    description: 'When true (default), scrubs candidate PII from response (BR-22)',
    default: true,
    type: Boolean,
  })
  blindMode?: string | boolean;
}

export class UploadCandidateBase64Dto {
  @ApiPropertyOptional({ example: 'candidate-cv.pdf', description: 'Required for base64 JSON uploads' })
  fileName?: string;

  @ApiPropertyOptional({
    example: 'application/pdf',
    description: 'Allowed: application/pdf, application/vnd.openxmlformats-officedocument.wordprocessingml.document, text/plain, text/markdown',
  })
  mimeType?: string;

  @ApiPropertyOptional({
    description: 'Base64-encoded CV file content (max 10 MB decoded). Omit when using multipart/form-data.',
  })
  fileBase64?: string;

  @ApiPropertyOptional({ description: 'Candidate full name (encrypted at rest; scrubbed in blind mode)' })
  candidateName?: string;

  @ApiPropertyOptional({ description: 'Candidate email address (encrypted at rest; scrubbed in blind mode)' })
  candidateEmail?: string;

  @ApiPropertyOptional({ description: 'Candidate phone number (encrypted at rest; scrubbed in blind mode)' })
  candidatePhone?: string;

  @ApiPropertyOptional({ example: 'TELEGRAM' })
  sourceChannel?: string;

  @ApiPropertyOptional({ description: 'Optional job description text for BM25+ / semantic scoring' })
  jobDescriptionText?: string;

  @ApiPropertyOptional({ example: 1 })
  yearsSinceRelevantExperience?: number;

  @ApiPropertyOptional({
    enum: ['HIGH_SCHOOL', 'ASSOCIATE', 'BACHELOR', 'MASTER', 'PHD'],
    example: 'BACHELOR',
  })
  educationTier?: EducationTierDto;
}

export class EvaluateCandidateDto {
  @ApiProperty({ format: 'uuid' })
  jobId!: string;

  @ApiPropertyOptional({ description: 'Optional candidate name to scrub for BR-22 blind review' })
  candidateName?: string;

  @ApiPropertyOptional({ description: 'Optional candidate email (encrypted at rest)' })
  candidateEmail?: string;

  @ApiPropertyOptional({ description: 'Optional candidate phone (encrypted at rest)' })
  candidatePhone?: string;

  @ApiPropertyOptional({ description: 'Optional envelope-encrypted candidate PII payload' })
  candidatePiiEnc?: string;

  @ApiPropertyOptional({ example: 'DIRECT' })
  sourceChannel?: string;

  @ApiProperty({ example: 'tenants/jl/cvs/app-001.pdf' })
  cvObjectKey!: string;

  @ApiProperty({ example: 'candidate-cv.pdf' })
  fileName!: string;

  @ApiProperty({ description: 'Locally extracted CV text content' })
  extractedText!: string;

  @ApiPropertyOptional({ example: 2 })
  pageCount?: number;

  @ApiPropertyOptional({ description: 'Optional job description text for BM25+ / semantic scoring' })
  jobDescriptionText?: string;

  @ApiPropertyOptional({ example: 1 })
  yearsSinceRelevantExperience?: number;

  @ApiPropertyOptional({
    enum: ['HIGH_SCHOOL', 'ASSOCIATE', 'BACHELOR', 'MASTER', 'PHD'],
    example: 'BACHELOR',
  })
  educationTier?: EducationTierDto;
}

export class BlindScreenPreviewDto {
  @ApiProperty({ description: 'Raw CV text to scrub for PII (BR-22)' })
  rawText!: string;

  @ApiPropertyOptional({ description: 'Optional candidate name to redact' })
  candidateName?: string;
}

export class StageTransitionDto {
  @ApiPropertyOptional({
    enum: [
      'APPLIED',
      'SCREENING',
      'SCREENED',
      'SHORTLISTED',
      'INTERVIEW',
      'OFFER',
      'HIRED',
      'REJECTED',
      'WITHDRAWN',
    ],
    description: 'Optional optimistic-concurrency check against persisted current stage',
  })
  fromStage?: AtsStageDto;

  @ApiProperty({
    enum: [
      'APPLIED',
      'SCREENING',
      'SCREENED',
      'SHORTLISTED',
      'INTERVIEW',
      'OFFER',
      'HIRED',
      'REJECTED',
      'WITHDRAWN',
    ],
  })
  toStage!: AtsStageDto;

  @ApiPropertyOptional({ description: 'Optional reason recorded in WORM audit log' })
  reason?: string;
}

export class SemanticSearchDto {
  @ApiProperty({
    type: [Number],
    description: '384-dim bilingual query embedding (deterministic hash or pluggable ONNX model)',
  })
  queryEmbedding!: number[];

  @ApiPropertyOptional({ example: 10, minimum: 1, maximum: 100 })
  topK?: number;
}

export class ChannelAnalyticsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Optional job requisition filter' })
  jobId?: string;
}

export class ProblemDetailsErrorDto {
  @ApiPropertyOptional({ example: 'fileName' })
  field?: string;

  @ApiPropertyOptional({ example: 'VALIDATION_ERROR' })
  code?: string;

  @ApiProperty({ example: 'fileName is required when uploading fileBase64 JSON.' })
  message!: string;
}

export class ProblemDetailsDto {
  @ApiProperty({ example: 'https://docs.nexhr.io/problems/http-403' })
  type!: string;

  @ApiProperty({ example: 'FORBIDDEN' })
  title!: string;

  @ApiProperty({ example: 403 })
  status!: number;

  @ApiProperty({ example: 'Access denied for recruitment:pii:unmask.' })
  detail!: string;

  @ApiProperty({ example: '/api/v1/recruitment/jobs/1111/candidates?blindMode=false' })
  instance!: string;

  @ApiPropertyOptional({ type: [ProblemDetailsErrorDto] })
  errors?: ProblemDetailsErrorDto[];
}

export class JobWithRubricResponseDto {
  @ApiProperty({ format: 'uuid' })
  jobId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  departmentId!: string;

  @ApiProperty({ format: 'uuid' })
  snapshotId!: string;

  @ApiProperty({ example: 'HR & Payroll Officer' })
  jobTitle!: string;

  @ApiProperty({ type: [String] })
  requiredSkills!: string[];

  @ApiProperty({ type: RubricWeightsDto })
  rubricWeights!: RubricWeightsDto;

  @ApiProperty({ example: 1 })
  headcount!: number;

  @ApiProperty({ enum: ['DRAFT', 'OPEN', 'CLOSED'] })
  status!: JobStatusDto;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class CandidateShortlistItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ format: 'uuid' })
  jobId!: string;

  @ApiProperty({ example: 'ANON-1234ABCD' })
  anonymizedCode!: string;

  @ApiProperty({ example: true })
  blindMode!: boolean;

  @ApiProperty({ type: Object, nullable: true, description: 'Null when blindMode=true (BR-22)' })
  candidate!: Record<string, unknown> | null;

  @ApiProperty({ example: 'TELEGRAM' })
  sourceChannel!: string;

  @ApiProperty({ example: 'SCREENING' })
  stage!: string;

  @ApiProperty({ example: 'tenants/jl/recruitment/job/uuid-cv.pdf' })
  cvObjectKey!: string;

  @ApiProperty({ type: Number, nullable: true })
  detScore!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  bm25Score!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  semanticScore!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  compositeScore!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  totalScore!: number | null;

  @ApiProperty({ enum: ['A', 'B', 'C', 'D'], nullable: true })
  rankTier!: 'A' | 'B' | 'C' | 'D' | null;

  @ApiProperty({ enum: ['A', 'B', 'C', 'D'], nullable: true })
  tier!: 'A' | 'B' | 'C' | 'D' | null;

  @ApiProperty({ example: true })
  knockoutPassed!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class SavedCandidateResponseDto {
  @ApiProperty({ format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  jobId!: string;

  @ApiProperty({ example: 'DIRECT' })
  sourceChannel!: string;

  @ApiProperty({ example: 'tenants/jl/recruitment/job/uuid-cv.pdf' })
  cvObjectKey!: string;

  @ApiProperty({ type: Number, nullable: true })
  detScore!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  bm25Score!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  semanticScore!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  compositeScore!: number | null;

  @ApiProperty({ enum: ['A', 'B', 'C', 'D'], nullable: true })
  rankTier!: 'A' | 'B' | 'C' | 'D' | null;

  @ApiProperty({ example: 'SCREENING' })
  stage!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class ParsedCvSectionsDto {
  @ApiProperty()
  SUMMARY!: string;

  @ApiProperty()
  EXPERIENCE!: string;

  @ApiProperty()
  EDUCATION!: string;

  @ApiProperty()
  SKILLS!: string;

  @ApiProperty()
  LANGUAGES!: string;

  @ApiProperty()
  CONTACT!: string;

  @ApiProperty()
  OTHER!: string;
}

export class ParsedCvDocumentResponseDto {
  @ApiProperty()
  fileName!: string;

  @ApiProperty({
    enum: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain',
      'text/markdown',
      'UNKNOWN',
    ],
  })
  mimeType!: string;

  @ApiProperty()
  magicByteValid!: boolean;

  @ApiProperty()
  pageCount!: number;

  @ApiProperty()
  charsPerPage!: number;

  @ApiProperty()
  usedOcr!: boolean;

  @ApiProperty({ type: [String] })
  ocrLanguages!: string[];

  @ApiProperty()
  rawText!: string;

  @ApiProperty({ type: ParsedCvSectionsDto })
  sections!: ParsedCvSectionsDto;

  @ApiProperty({ enum: ['LOCAL_ZERO_COST'] })
  engine!: 'LOCAL_ZERO_COST';

  @ApiProperty({ example: 0 })
  marginalCostUsd!: 0;

  @ApiProperty()
  processingMs!: number;
}

export class RedactedCountsDto {
  @ApiProperty()
  emails!: number;

  @ApiProperty()
  phones!: number;

  @ApiProperty()
  nationalIds!: number;

  @ApiProperty()
  names!: number;

  @ApiProperty()
  honorifics!: number;

  @ApiProperty()
  ageHints!: number;
}

export class BlindScreenResultResponseDto {
  @ApiProperty()
  scrubbedText!: string;

  @ApiProperty({ type: RedactedCountsDto })
  redactedCounts!: RedactedCountsDto;

  @ApiProperty({ enum: ['BR-22'] })
  policyTag!: 'BR-22';
}

export class HybridScoreBreakdownDto {
  @ApiProperty()
  detScore!: number;

  @ApiProperty()
  bm25Score!: number;

  @ApiProperty()
  semanticScore!: number;

  @ApiProperty()
  compositeScore!: number;

  @ApiProperty()
  recencyMultiplier!: number;

  @ApiProperty()
  educationScore!: number;
}

export class SkillMatchResultDto {
  @ApiProperty({ type: [String] })
  matchedSkills!: string[];

  @ApiProperty()
  matchCount!: number;

  @ApiProperty()
  coverageRatio!: number;
}

export class HybridEvaluationResultResponseDto {
  @ApiProperty({ type: HybridScoreBreakdownDto })
  scores!: HybridScoreBreakdownDto;

  @ApiProperty({ enum: ['A', 'B', 'C', 'D'] })
  rankTier!: 'A' | 'B' | 'C' | 'D';

  @ApiProperty()
  knockoutPassed!: boolean;

  @ApiProperty({ type: [String] })
  missingKnockoutSkills!: string[];

  @ApiProperty({ type: SkillMatchResultDto })
  skillMatch!: SkillMatchResultDto;

  @ApiProperty({ type: [Number] })
  cvEmbedding!: number[];

  @ApiProperty({ type: [String] })
  explainLines!: string[];

  @ApiProperty({ example: 0 })
  externalApiCalls!: 0;

  @ApiProperty({ example: 0 })
  marginalCostUsd!: 0;

  @ApiProperty()
  processingMs!: number;
}

export class EvaluateCandidateOutcomeResponseDto {
  @ApiProperty({ type: SavedCandidateResponseDto })
  candidate!: SavedCandidateResponseDto;

  @ApiProperty({ type: ParsedCvDocumentResponseDto })
  parsedCv!: ParsedCvDocumentResponseDto;

  @ApiProperty({ type: BlindScreenResultResponseDto })
  blindScreen!: BlindScreenResultResponseDto;

  @ApiProperty({ type: HybridEvaluationResultResponseDto })
  evaluation!: HybridEvaluationResultResponseDto;

  @ApiProperty({ example: 1 })
  traceSeq!: number;
}

export class PersistedStageTransitionResponseDto {
  @ApiProperty({ format: 'uuid' })
  applicationId!: string;

  @ApiProperty()
  allowed!: boolean;

  @ApiProperty()
  fromStage!: AtsStageDto;

  @ApiProperty()
  toStage!: AtsStageDto;

  @ApiProperty()
  reason!: string;

  @ApiProperty()
  persisted!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class SemanticCandidateMatchResponseDto {
  @ApiProperty({ format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ format: 'uuid' })
  jobId!: string;

  @ApiProperty()
  sourceChannel!: string;

  @ApiProperty()
  stage!: string;

  @ApiProperty({ enum: ['A', 'B', 'C', 'D'], nullable: true })
  rankTier!: 'A' | 'B' | 'C' | 'D' | null;

  @ApiProperty({ type: Number, nullable: true })
  compositeScore!: number | null;

  @ApiProperty({ example: 0.87 })
  cosineSimilarity!: number;
}

export class ChannelAnalyticsSummaryResponseDto {
  @ApiProperty({ example: 'TELEGRAM' })
  channel!: string;

  @ApiProperty({ example: 12 })
  totalApplications!: number;

  @ApiProperty({ example: 5 })
  interviewedCount!: number;

  @ApiProperty({ example: 2 })
  hiredCount!: number;

  @ApiProperty({ example: 3 })
  rejectedCount!: number;

  @ApiProperty({ example: 16.67 })
  conversionRatePct!: number;
}
