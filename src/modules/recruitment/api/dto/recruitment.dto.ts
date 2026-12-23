import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export type AtsStageDto =
  | 'APPLIED'
  | 'SCREENING'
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

export class RubricWeightsDto {
  @ApiProperty({ example: 0.45 })
  detWeight!: number;

  @ApiProperty({ example: 0.3 })
  bm25Weight!: number;

  @ApiProperty({ example: 0.25 })
  semanticWeight!: number;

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
    enum: ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'],
    description: 'Optional optimistic-concurrency check against persisted current stage',
  })
  fromStage?: AtsStageDto;

  @ApiProperty({
    enum: ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'],
  })
  toStage!: AtsStageDto;

  @ApiPropertyOptional({ description: 'Optional reason recorded in WORM audit log' })
  reason?: string;
}

export class SemanticSearchDto {
  @ApiProperty({ type: [Number], description: '384-dim offline INT8 MiniLM query embedding' })
  queryEmbedding!: number[];

  @ApiPropertyOptional({ example: 10, minimum: 1, maximum: 100 })
  topK?: number;
}

export class ChannelAnalyticsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Optional job requisition filter' })
  jobId?: string;
}
