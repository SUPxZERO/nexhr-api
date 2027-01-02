import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import {
  CONTRACT_TYPES,
  EDUCATION_TIERS,
  RANK_TIERS,
  type ContractTypeDto,
  type EducationTierDto,
  type RankTierDto,
} from './recruitment.dto';

export const CRITERION_VERDICTS = [
  'MEETS',
  'DOES_NOT_MEET',
  'UNDECIDED',
] as const;
export type CriterionVerdictDto = (typeof CRITERION_VERDICTS)[number];

export const INTERVIEW_RECOMMENDATIONS = [
  'STRONG_HIRE',
  'HIRE',
  'NEUTRAL',
  'NO_HIRE',
  'STRONG_NO_HIRE',
] as const;
export type InterviewRecommendationDto =
  (typeof INTERVIEW_RECOMMENDATIONS)[number];

export const SKILL_GRAPH_RELATIONS = [
  'SYNONYM_OF',
  'ADJACENT_TO',
  'PARENT_OF',
  'IMPLIES',
] as const;
export type SkillGraphRelationDto = (typeof SKILL_GRAPH_RELATIONS)[number];

export const EVAL_STATUS_VALUES = [
  'QUEUED',
  'PARSING',
  'SCORED',
  'FAILED',
] as const;
export type EvalStatusDto = (typeof EVAL_STATUS_VALUES)[number];

function parseOptionalBool(value: unknown): unknown {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return value;
}

export class BlindModeQueryDto {
  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description:
      'When true (default), enforces BR-22 blind mode. Passing false requires recruitment:pii:unmask (Sensitive).',
  })
  @IsOptional()
  @Transform(({ obj, value }) => {
    const raw =
      obj && typeof obj === 'object' && 'blindMode' in obj
        ? (obj as Record<string, unknown>).blindMode
        : value;
    return parseOptionalBool(raw);
  })
  @IsBoolean()
  blindMode?: boolean;
}

export class BatchUploadCandidatesBodyDto {
  @ApiPropertyOptional({ type: String, example: 'BATCH_UPLOAD', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sourceChannel?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: 'When true, enqueues heavy CVs onto cv-eval-local BullMQ worker.',
  })
  @IsOptional()
  @Transform(({ obj, value }) => {
    const raw =
      obj && typeof obj === 'object' && 'asyncMode' in obj
        ? (obj as Record<string, unknown>).asyncMode
        : value;
    return parseOptionalBool(raw);
  })
  @IsBoolean()
  asyncMode?: boolean;
}

export class BatchUploadCandidatesMultipartDto extends BatchUploadCandidatesBodyDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'string', format: 'binary' },
    description: 'Up to 25 CV files (PDF, DOCX, PNG, JPEG, WebP, TXT, MD).',
  })
  files!: unknown[];
}

export class BatchUploadItemResponseDto {
  @ApiProperty({ type: String })
  fileName!: string;

  @ApiProperty({ type: Boolean })
  ok!: boolean;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  applicationId?: string;

  @ApiPropertyOptional({ type: String, enum: EVAL_STATUS_VALUES })
  evalStatus?: string;

  @ApiPropertyOptional({ type: String, enum: RANK_TIERS, nullable: true })
  rankTier?: RankTierDto | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  compositeScore?: number | null;

  @ApiPropertyOptional({ type: String })
  error?: string;
}

export class BatchUploadCandidatesResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: Number })
  totalFiles!: number;

  @ApiProperty({ type: Number })
  succeeded!: number;

  @ApiProperty({ type: Number })
  failed!: number;

  @ApiProperty({ type: Boolean })
  asyncMode!: boolean;

  @ApiProperty({ type: [BatchUploadItemResponseDto] })
  results!: BatchUploadItemResponseDto[];
}

export class OverrideCriterionDto {
  @ApiProperty({ type: String, enum: CRITERION_VERDICTS, example: 'MEETS' })
  @IsIn(CRITERION_VERDICTS)
  verdict!: CriterionVerdictDto;

  @ApiProperty({
    type: String,
    example: 'Verified NSSF compliance portfolio during technical phone screen',
    maxLength: 1000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason!: string;
}

export class InterviewGuideQueryDto {
  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  branchId?: string;

  @ApiPropertyOptional({ type: String, format: 'date', example: '2026-06-01' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate?: string;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 30, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(30)
  daysAhead?: number;
}

export class UpsertInterviewScorecardDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { technical: 4.5, communication: 4.0, labor_law: 5.0 },
  })
  @IsObject()
  criteriaRatingsJson!: Record<string, unknown>;

  @ApiProperty({ type: Number, minimum: 0, maximum: 99.99, example: 4.5 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(99.99)
  overallRating!: number;

  @ApiProperty({
    type: String,
    enum: INTERVIEW_RECOMMENDATIONS,
    example: 'STRONG_HIRE',
  })
  @IsIn(INTERVIEW_RECOMMENDATIONS)
  recommendation!: InterviewRecommendationDto;

  @ApiPropertyOptional({ type: String, maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  strengthsNote?: string;

  @ApiPropertyOptional({ type: String, maxLength: 4000 })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  concernsNote?: string;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  blindModeUsed?: boolean;

  @ApiPropertyOptional({
    type: Boolean,
    default: true,
    description: 'When true (default), marks scorecard submitted and unlocks peer calibration view.',
  })
  @IsOptional()
  @IsBoolean()
  submit?: boolean;
}

export class CompareCandidatesDto {
  @ApiProperty({
    type: [String],
    minItems: 2,
    maxItems: 4,
    description: '2 to 4 candidate application UUIDs belonging to the job.',
  })
  @IsArray()
  @ArrayMinSize(2)
  @ArrayMaxSize(4)
  @IsUUID('all', { each: true })
  applicationIds!: string[];

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  blindMode?: boolean;
}

export class TierCutoffsInputDto {
  @ApiProperty({ type: Number, example: 85, minimum: 0, maximum: 100 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  A!: number;

  @ApiProperty({ type: Number, example: 70, minimum: 0, maximum: 100 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  B!: number;

  @ApiProperty({ type: Number, example: 50, minimum: 0, maximum: 100 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  C!: number;
}

export class SimulateRubricDto {
  @ApiPropertyOptional({ type: Number, example: 0.45, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  detWeight?: number;

  @ApiPropertyOptional({ type: Number, example: 0.3, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  bm25Weight?: number;

  @ApiPropertyOptional({ type: Number, example: 0.25, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  semanticWeight?: number;

  @ApiPropertyOptional({ type: [String], example: ['NSSF'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  knockoutSkills?: string[];

  @ApiPropertyOptional({ type: String, enum: EDUCATION_TIERS })
  @IsOptional()
  @IsIn(EDUCATION_TIERS)
  preferredEducationTier?: EducationTierDto;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 60 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(60)
  minYearsExperience?: number;

  @ApiPropertyOptional({ type: () => TierCutoffsInputDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TierCutoffsInputDto)
  tierCutoffs?: TierCutoffsInputDto;
}

export class RescoreJobDto {
  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: 'When true, dispatches RESCORE_ONLY jobs to cv-eval-local worker queue.',
  })
  @IsOptional()
  @IsBoolean()
  asyncMode?: boolean;
}

export class RediscoverTalentDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  topK?: number;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  minScore?: number;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  blindMode?: boolean;
}

export class NaturalLanguageSearchDto {
  @ApiProperty({
    type: String,
    example: 'Workshop supervisor 3+ years bachelor Khmer English tier A',
    maxLength: 2000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  query!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  jobId?: string;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 15 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  blindMode?: boolean;
}

export class SimulateOfferCostDto {
  @ApiProperty({ type: Number, example: 850, minimum: 1, maximum: 10000000 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(1)
  @Max(10_000_000)
  baseSalary!: number;

  @ApiPropertyOptional({ type: String, enum: ['USD', 'KHR'], default: 'USD' })
  @IsOptional()
  @IsIn(['USD', 'KHR'])
  salaryCurrency?: 'USD' | 'KHR';

  @ApiProperty({ type: String, enum: CONTRACT_TYPES, example: 'UDC' })
  @IsIn(CONTRACT_TYPES)
  contractType!: ContractTypeDto;

  @ApiPropertyOptional({
    type: String,
    enum: ['RESIDENT', 'NON_RESIDENT'],
    default: 'RESIDENT',
  })
  @IsOptional()
  @IsIn(['RESIDENT', 'NON_RESIDENT'])
  residencyStatus?: 'RESIDENT' | 'NON_RESIDENT';

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 20, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(20)
  dependentsCount?: number;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  enableSalaryTax?: boolean;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 1000000, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1_000_000)
  fringeBenefitMonthly?: number;

  @ApiPropertyOptional({ type: String, format: 'date', example: '2026-07-01' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  validFrom?: string;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  validTo?: string | null;

  @ApiPropertyOptional({ type: Number, minimum: 100, maximum: 100000 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(100)
  @Max(100_000)
  nbcRateOverride?: number;
}

export class GenerateOfferLetterPdfDto {
  @ApiProperty({ type: String, enum: CONTRACT_TYPES, example: 'UDC' })
  @IsIn(CONTRACT_TYPES)
  contractType!: ContractTypeDto;

  @ApiProperty({ type: Number, example: 850, minimum: 1, maximum: 10000000 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(1)
  @Max(10_000_000)
  baseSalaryUsd!: number;

  @ApiPropertyOptional({ type: String, default: 'USD', maxLength: 8 })
  @IsOptional()
  @IsString()
  @MaxLength(8)
  salaryCurrency?: string;

  @ApiProperty({ type: String, format: 'date', example: '2026-07-01' })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate!: string;

  @ApiPropertyOptional({ type: String, format: 'date', nullable: true })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  validTo?: string | null;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 12, default: 3 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12)
  probationMonths?: number;

  @ApiPropertyOptional({ type: String, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  candidateFullNameEn?: string;

  @ApiPropertyOptional({ type: String, maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  candidateFullNameKh?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid' })
  @IsOptional()
  @IsUUID('all')
  branchId?: string;
}

export class RequestBlindUnmaskDto {
  @ApiProperty({
    type: String,
    example: 'Shortlisted Tier A candidate scheduled for final panel interview',
    maxLength: 500,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason!: string;

  @ApiPropertyOptional({ type: Number, minimum: 15, maximum: 120, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(15)
  @Max(120)
  ttlMinutes?: number;
}

export class TelegramApplyLinkQueryDto {
  @ApiPropertyOptional({ type: String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  botUsername?: string;
}

export class SkillGraphQueryDto {
  @ApiPropertyOptional({ type: String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  domainTag?: string;
}

export class UpsertSkillGraphEdgeDto {
  @ApiProperty({ type: String, example: 'nestjs', maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  sourceSkill!: string;

  @ApiProperty({ type: String, example: 'typescript', maxLength: 120 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  targetSkill!: string;

  @ApiProperty({
    type: String,
    enum: SKILL_GRAPH_RELATIONS,
    example: 'IMPLIES',
  })
  @IsIn(SKILL_GRAPH_RELATIONS)
  relationType!: SkillGraphRelationDto;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: 1, default: 0.6 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(1)
  transferWeight?: number;

  @ApiPropertyOptional({ type: [String], example: ['ប.ស.ស'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  aliasesKm?: string[];

  @ApiPropertyOptional({ type: [String], example: ['nest.js'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  aliasesEn?: string[];

  @ApiPropertyOptional({ type: String, example: 'ENGINEERING_IT', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  domainTag?: string;
}

// --- Explicit Structured Response DTOs for OpenAPI 3.1 & Orval Codegen ---

export class CandidateIntelligenceDossierResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String })
  jobTitle!: string;

  @ApiProperty({ type: String })
  anonymizedCode!: string;

  @ApiProperty({ type: Boolean })
  blindMode!: boolean;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  candidate!: Record<string, unknown> | null;

  @ApiProperty({ type: String })
  sourceChannel!: string;

  @ApiProperty({ type: String })
  stage!: string;

  @ApiProperty({ type: String, enum: EVAL_STATUS_VALUES })
  evalStatus!: string;

  @ApiProperty({ type: Boolean })
  knockoutPassed!: boolean;

  @ApiPropertyOptional({ type: String, enum: RANK_TIERS, nullable: true })
  rankTier!: RankTierDto | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
  scores!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  parsedCv!: Record<string, unknown>;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  evidenceSpans!: Array<Record<string, unknown>>;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  piiRedactionBoxes!: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  authenticityReport!: Record<string, unknown> | null;

  @ApiProperty({ type: 'object', additionalProperties: true })
  criteriaMatrix!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  executiveDigest!: Record<string, unknown>;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  stageEvents!: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  offerMetadata!: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  offerLetterSha256!: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  convertedEmployeeId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class CandidateTracesResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  snapshotId!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  frozenHash!: string | null;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  traces!: Array<Record<string, unknown>>;
}

export class CandidateCvPreviewResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String })
  anonymizedCode!: string;

  @ApiProperty({ type: Boolean })
  blindMode!: boolean;

  @ApiProperty({ type: String, enum: ['TEXT_ONLY_BLIND', 'UNMASKED_WITH_OVERLAY'] })
  redactionMode!: string;

  @ApiProperty({ type: String })
  fileName!: string;

  @ApiProperty({ type: String })
  mimeType!: string;

  @ApiProperty({ type: Number })
  pageCount!: number;

  @ApiProperty({ type: String })
  scrubbedText!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  sections!: Record<string, string>;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  evidenceSpans!: Array<Record<string, unknown>>;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  piiRedactionBoxes!: Array<Record<string, unknown>>;

  @ApiPropertyOptional({ type: String, nullable: true })
  presignedDownloadUrl!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  expiresInSeconds!: number | null;
}

export class CriteriaMatrixResponseDto {
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  verdicts!: Array<Record<string, unknown>>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  summary!: Record<string, unknown>;

  @ApiProperty({ type: Number })
  criteriaMetRatio!: number;

  @ApiProperty({ type: Number, example: 0 })
  externalApiCalls!: 0;

  @ApiProperty({ type: Number, example: 0 })
  marginalCostUsd!: 0;
}

export class InterviewGuideResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String })
  anonymizedCode!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  guide!: Record<string, unknown>;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  suggestedSlots!: Record<string, unknown> | null;
}

export class AggregatedScorecardsResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  viewerUserId!: string;

  @ApiProperty({ type: Boolean })
  viewerHasSubmitted!: boolean;

  @ApiProperty({ type: Boolean })
  peerFeedbackMasked!: boolean;

  @ApiProperty({ type: Boolean })
  overrideUsed!: boolean;

  @ApiProperty({ type: Number })
  totalScorecards!: number;

  @ApiProperty({ type: Number })
  submittedCount!: number;

  @ApiProperty({ type: Number })
  pendingCount!: number;

  @ApiPropertyOptional({ type: Number, nullable: true })
  avgOverallRating!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  minOverallRating!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  maxOverallRating!: number | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  ratingSpread!: number | null;

  @ApiProperty({ type: Boolean })
  calibrationAlert!: boolean;

  @ApiPropertyOptional({ type: String, nullable: true })
  calibrationAlertReasonEn!: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  calibrationAlertReasonKm!: string | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  recommendationBreakdown!: Record<string, number> | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  perCriterionAverages!: Record<string, unknown> | null;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  scorecards!: Array<Record<string, unknown>>;
}

export class CompareCandidatesResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String })
  jobTitle!: string;

  @ApiProperty({ type: [String] })
  requiredSkills!: string[];

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  candidates!: Array<Record<string, unknown>>;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  sharedCriteriaMatrix!: Array<Record<string, unknown>>;
}

export class RubricSimulationResponseDto {
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  candidates!: Array<Record<string, unknown>>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  impact!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  rubricDiff!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  currentRubric!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  proposedRubric!: Record<string, unknown>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  snapshotCandidatePayload!: Record<string, unknown>;

  @ApiProperty({ type: Number })
  processingMs!: number;
}

export class RescoreJobResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  snapshotId!: string;

  @ApiProperty({ type: String, enum: ['ASYNC_QUEUE', 'SYNC_SAFE'] })
  mode!: string;

  @ApiProperty({ type: Number })
  totalCandidates!: number;

  @ApiProperty({ type: Number })
  rescoredCount!: number;

  @ApiProperty({ type: Number })
  queuedCount!: number;

  @ApiProperty({ type: Number })
  failedCount!: number;
}

export class TalentRediscoveryResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String })
  jobTitle!: string;

  @ApiProperty({ type: String })
  embeddingEngine!: string;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  candidates!: Array<Record<string, unknown>>;
}

export class NaturalLanguageSearchResponseDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  parsedQuery!: Record<string, unknown>;

  @ApiProperty({ type: String })
  embeddingEngine!: string;

  @ApiProperty({ type: String })
  rerankerEngine!: string;

  @ApiProperty({ type: Number })
  totalMatches!: number;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  candidates!: Array<Record<string, unknown>>;
}

export class OfferCostSimulationResponseDto {
  @ApiProperty({ type: String, enum: CONTRACT_TYPES })
  contractType!: ContractTypeDto;

  @ApiProperty({ type: String })
  residencyStatus!: string;

  @ApiProperty({ type: Number })
  dependentsCount!: number;

  @ApiProperty({ type: String })
  salaryCurrency!: string;

  @ApiProperty({ type: String })
  nbcRate!: string;

  @ApiProperty({ type: String })
  nbcRateSource!: string;

  @ApiProperty({ type: String })
  effectiveDate!: string;

  @ApiProperty({ type: String })
  grossUsd!: string;

  @ApiProperty({ type: String })
  grossKhr!: string;

  @ApiProperty({ type: String })
  employeeNssfKhr!: string;

  @ApiProperty({ type: String })
  employeeNssfUsd!: string;

  @ApiProperty({ type: String })
  gdtTaxOnSalaryKhr!: string;

  @ApiProperty({ type: String })
  gdtTaxOnSalaryUsd!: string;

  @ApiProperty({ type: String })
  appliedTaxBracketRatePct!: string;

  @ApiProperty({ type: String })
  candidateNetTakeHomeKhr!: string;

  @ApiProperty({ type: String })
  candidateNetTakeHomeRoundedKhr!: string;

  @ApiProperty({ type: String })
  candidateNetTakeHomeUsd!: string;

  @ApiProperty({ type: String })
  employerNssfKhr!: string;

  @ApiProperty({ type: String })
  employerNssfUsd!: string;

  @ApiProperty({ type: String })
  employerFbtKhr!: string;

  @ApiProperty({ type: String })
  employerFbtUsd!: string;

  @ApiProperty({ type: String })
  prakas443SeniorityAccrualKhr!: string;

  @ApiProperty({ type: String })
  prakas443SeniorityAccrualUsd!: string;

  @ApiProperty({ type: String })
  art73SeveranceAccrualKhr!: string;

  @ApiProperty({ type: String })
  art73SeveranceAccrualUsd!: string;

  @ApiProperty({ type: String })
  totalTrueEmployerCostKhr!: string;

  @ApiProperty({ type: String })
  totalTrueEmployerCostUsd!: string;

  @ApiProperty({ type: String })
  employerOverheadPct!: string;

  @ApiProperty({ type: 'object', additionalProperties: true })
  fdcCompliance!: Record<string, unknown>;
}

export class StoredOfferLetterPdfResponseDto {
  @ApiProperty({ type: String })
  docType!: string;

  @ApiProperty({ type: String })
  objectKey!: string;

  @ApiProperty({ type: String })
  sha256!: string;

  @ApiProperty({ type: String })
  downloadUrl!: string;

  @ApiProperty({ type: String })
  fileName!: string;

  @ApiProperty({ type: Number })
  byteLength!: number;

  @ApiProperty({ type: String })
  renderer!: string;

  @ApiProperty({ type: String })
  verificationHash!: string;

  @ApiProperty({ type: String })
  referenceNo!: string;
}

export class RequestBlindUnmaskResponseDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  lease!: Record<string, unknown>;

  @ApiProperty({ type: String, example: 'recruitment:pii:unmask' })
  grantedScope!: string;

  @ApiProperty({ type: Number, example: 30 })
  ttlMinutes!: number;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt!: Date;
}

export class TelegramApplyLinkResponseDto {
  @ApiProperty({ type: String })
  botUsername!: string;

  @ApiProperty({ type: String })
  jobCode!: string;

  @ApiProperty({ type: String })
  startPayload!: string;

  @ApiProperty({ type: String })
  deepLinkUrl!: string;

  @ApiProperty({ type: String })
  qrPayload!: string;
}

export class SkillGraphResponseDto {
  @ApiProperty({ type: Number })
  curatedCount!: number;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  curatedSkills!: Array<Record<string, unknown>>;

  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } })
  customEdges!: Array<Record<string, unknown>>;
}

export class SkillGraphEdgeResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  edgeId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String })
  sourceSkill!: string;

  @ApiProperty({ type: String })
  targetSkill!: string;

  @ApiProperty({ type: String, enum: SKILL_GRAPH_RELATIONS })
  relationType!: SkillGraphRelationDto;

  @ApiProperty({ type: Number })
  transferWeight!: number;

  @ApiProperty({ type: [String] })
  aliasesKm!: string[];

  @ApiProperty({ type: [String] })
  aliasesEn!: string[];

  @ApiPropertyOptional({ type: String, nullable: true })
  domainTag!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class DeleteSkillGraphEdgeResponseDto {
  @ApiProperty({ type: Boolean })
  deleted!: boolean;

  @ApiProperty({ type: String, format: 'uuid' })
  edgeId!: string;
}
