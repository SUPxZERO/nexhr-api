import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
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
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { BulkIdsRequestDto } from '../../../../common/dto/bulk-action.dto';
import {
  createListEnvelopeDto,
  ListQueryDto,
  SortDirection,
} from '../../../../common/dto/list-query.dto';
import {
  SPREADSHEET_FORMATS,
  type SpreadsheetFormat,
} from '../../../../common/dto/spreadsheet-io.dto';

export const ATS_STAGES = [
  'APPLIED',
  'SCREENING',
  'SCREENED',
  'SHORTLISTED',
  'INTERVIEW',
  'OFFER',
  'HIRED',
  'REJECTED',
  'WITHDRAWN',
] as const;

export type AtsStageDto = (typeof ATS_STAGES)[number];

export const EDUCATION_TIERS = [
  'HIGH_SCHOOL',
  'ASSOCIATE',
  'BACHELOR',
  'MASTER',
  'PHD',
] as const;

export type EducationTierDto = (typeof EDUCATION_TIERS)[number];

export const JOB_STATUSES = ['DRAFT', 'OPEN', 'CLOSED'] as const;

export type JobStatusDto = (typeof JOB_STATUSES)[number];

export const JOB_SORT_FIELDS = [
  'createdAt',
  'updatedAt',
  'jobTitle',
  'status',
  'headcount',
] as const;

export type JobSortFieldDto = (typeof JOB_SORT_FIELDS)[number];

export const CANDIDATE_SORT_FIELDS = [
  'compositeScore',
  'totalScore',
  'detScore',
  'bm25Score',
  'semanticScore',
  'createdAt',
  'updatedAt',
  'stage',
  'rankTier',
  'tier',
  'sourceChannel',
  'channel',
  'applicationId',
] as const;

export type CandidateSortFieldDto = (typeof CANDIDATE_SORT_FIELDS)[number];

export const RANK_TIERS = ['A', 'B', 'C', 'D'] as const;

export type RankTierDto = (typeof RANK_TIERS)[number];

export const CONTRACT_TYPES = ['UDC', 'FDC'] as const;

export type ContractTypeDto = (typeof CONTRACT_TYPES)[number];

export const PAY_BASIS_VALUES = [
  'MONTHLY_FIXED',
  'DAILY_RATE',
  'HOURLY_RATE',
  'PIECE_UNIT_RATE',
  'COMMISSION_KPI',
  'HYBRID',
] as const;

export type PayBasisDto = (typeof PAY_BASIS_VALUES)[number];

export class RecencyMultipliersDto {
  @ApiProperty({ type: Number, example: 1.2, minimum: 0, maximum: 10 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(10)
  current!: number;

  @ApiProperty({ type: Number, example: 1.0, minimum: 0, maximum: 10 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(10)
  recent!: number;

  @ApiProperty({ type: Number, example: 0.8, minimum: 0, maximum: 10 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(10)
  older!: number;
}

export class NestedRubricWeightsDto {
  @ApiPropertyOptional({ type: Number, example: 0.45, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  det?: number;

  @ApiPropertyOptional({ type: Number, example: 0.3, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  bm25?: number;

  @ApiPropertyOptional({ type: Number, example: 0.25, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  sem?: number;
}

export class RubricWeightsDto {
  @ApiProperty({ type: Number, example: 0.45, minimum: 0, maximum: 100 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  detWeight!: number;

  @ApiProperty({ type: Number, example: 0.3, minimum: 0, maximum: 100 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  bm25Weight!: number;

  @ApiProperty({ type: Number, example: 0.25, minimum: 0, maximum: 100 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(100)
  semanticWeight!: number;

  @ApiPropertyOptional({
    type: () => NestedRubricWeightsDto,
    description: 'Alternative nested weight format supported by normalizeRubricConfig',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => NestedRubricWeightsDto)
  weights?: NestedRubricWeightsDto;

  @ApiPropertyOptional({ type: [String], example: ['NSSF', 'Cambodia Labor Law'] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  knockoutSkills?: string[];

  @ApiPropertyOptional({
    type: String,
    enum: EDUCATION_TIERS,
    example: 'BACHELOR',
  })
  @IsOptional()
  @IsIn(EDUCATION_TIERS)
  preferredEducationTier?: EducationTierDto;

  @ApiPropertyOptional({ type: () => RecencyMultipliersDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RecencyMultipliersDto)
  recencyMultipliers?: RecencyMultipliersDto;

  @ApiPropertyOptional({
    type: Number,
    example: 2,
    minimum: 0,
    maximum: 60,
    description: 'Optional minimum years of relevant experience knockout threshold',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(60)
  minYearsExperience?: number;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: { A: 85, B: 70, C: 50 },
    description: 'Optional rank tier cutoffs (default unified snapshot: A=85, B=70, C=50)',
  })
  @IsOptional()
  @IsObject()
  tierCutoffs?: { A: number; B: number; C: number };
}

export class CreateJobDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  departmentId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  snapshotId!: string;

  @ApiProperty({ type: String, example: 'HR & Payroll Officer', maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  jobTitle!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'Lead monthly payroll processing, NSSF filings, and Prakas 443 compliance.',
    maxLength: 50_000,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(50_000)
  jobDescription?: string | null;

  @ApiProperty({
    type: [String],
    example: ['Cambodia Labor Law', 'NSSF', 'GDT Tax on Salary'],
  })
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  requiredSkills!: string[];

  @ApiProperty({ type: () => RubricWeightsDto })
  @ValidateNested()
  @Type(() => RubricWeightsDto)
  rubricWeights!: RubricWeightsDto;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
    description: 'Optional tenant custom fields JSONB payload',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  customFields?: Record<string, unknown> | null;

  @ApiProperty({ type: Number, example: 1, minimum: 1, maximum: 10000 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  headcount!: number;

  @ApiPropertyOptional({ type: String, enum: JOB_STATUSES, example: 'OPEN' })
  @IsOptional()
  @IsIn(JOB_STATUSES)
  status?: JobStatusDto;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Optional tenant RBAC role UUID auto-suggested when converting a hired candidate to an employee.',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all')
  defaultRoleId?: string | null;
}

export class UpdateJobDto {
  @ApiPropertyOptional({
    type: String,
    example: 'Senior HR & Payroll Officer',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  jobTitle?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 50_000,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @MaxLength(50_000)
  jobDescription?: string | null;

  @ApiPropertyOptional({
    type: [String],
    example: ['Cambodia Labor Law', 'NSSF', 'Prakas 443'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(128, { each: true })
  requiredSkills?: string[];

  @ApiPropertyOptional({ type: () => RubricWeightsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => RubricWeightsDto)
  rubricWeights?: RubricWeightsDto;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsObject()
  customFields?: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: Number, example: 2, minimum: 1, maximum: 10000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10_000)
  headcount?: number;

  @ApiPropertyOptional({ type: String, enum: JOB_STATUSES, example: 'OPEN' })
  @IsOptional()
  @IsIn(JOB_STATUSES)
  status?: JobStatusDto;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    description: 'Optional optimistic concurrency version check (returns 409 on mismatch)',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion?: number;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Optional tenant RBAC role UUID auto-suggested when converting a hired candidate to an employee (pass null to clear).',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @IsUUID('all')
  defaultRoleId?: string | null;
}

function normalizeUpperString(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim().toUpperCase();
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeRankTierInput(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value
    .trim()
    .toUpperCase()
    .replace(/^TIER[\s_-]+/, '');
  return trimmed.length > 0 ? trimmed : undefined;
}

function normalizeOptionalTrimmedString(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parseStrictBooleanQuery(value: unknown): unknown {
  if (value === undefined || value === null || value === '') {
    return undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') {
      return true;
    }
    if (normalized === 'false' || normalized === '0') {
      return false;
    }
  }
  return value;
}

function normalizeOptionalSpreadsheetFormat(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return value;
}

export class JobsFilterQueryDto {
  @ApiPropertyOptional({ type: String, enum: JOB_STATUSES })
  @Transform(({ value }) => normalizeUpperString(value))
  @IsOptional()
  @IsIn(JOB_STATUSES)
  status?: JobStatusDto;

  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query matched against job title.',
    example: 'HR',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    enum: JOB_SORT_FIELDS,
    description:
      'Allowlisted sort field (createdAt, updatedAt, jobTitle, status, headcount).',
    example: 'createdAt',
  })
  @Transform(({ value }) => normalizeOptionalTrimmedString(value))
  @IsOptional()
  @IsIn(JOB_SORT_FIELDS)
  sortBy?: JobSortFieldDto;

  @ApiPropertyOptional({
    enum: SortDirection,
    default: SortDirection.DESC,
    description: 'Sort direction.',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;
}

export class ExportJobsQueryDto extends JobsFilterQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }) => normalizeOptionalSpreadsheetFormat(value))
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;
}

export class ListJobsQueryDto extends JobsFilterQueryDto {
  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 200,
    description: 'Maximum number of job requisitions to return.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ExportCandidatesQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }) => normalizeOptionalSpreadsheetFormat(value))
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;

  @ApiPropertyOptional({
    type: Boolean,
    description:
      'When true (default) or caller lacks recruitment:pii:unmask (Sensitive), masks candidate PII to anonymized blind code (BR-22)',
    default: true,
  })
  @IsOptional()
  @Transform(({ obj, value }) => {
    const raw =
      obj && typeof obj === 'object' && 'blindMode' in obj
        ? (obj as Record<string, unknown>).blindMode
        : value;
    return parseStrictBooleanQuery(raw);
  })
  @IsBoolean()
  blindMode?: boolean;

  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query (never matches PII or cvObjectKey in blind mode).',
    example: 'TELEGRAM',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ATS_STAGES,
    description: 'Filter candidates by ATS pipeline stage.',
  })
  @Transform(({ value }) => normalizeUpperString(value))
  @IsOptional()
  @IsIn(ATS_STAGES)
  stage?: AtsStageDto;

  @ApiPropertyOptional({
    type: String,
    enum: RANK_TIERS,
    description: 'Filter candidates by hybrid ranking tier (A, B, C, D).',
  })
  @Transform(({ value }) => normalizeRankTierInput(value))
  @IsOptional()
  @IsIn(RANK_TIERS)
  rankTier?: RankTierDto;

  @ApiPropertyOptional({
    type: String,
    description:
      'Filter candidates by source channel (case-insensitive, e.g. TELEGRAM, LINKEDIN, DIRECT).',
    example: 'TELEGRAM',
    maxLength: 64,
  })
  @Transform(({ value }) => normalizeUpperString(value))
  @IsOptional()
  @IsString()
  @MaxLength(64)
  channel?: string;

  @ApiPropertyOptional({
    type: String,
    enum: CANDIDATE_SORT_FIELDS,
    description: 'Allowlisted candidate sort field.',
    example: 'compositeScore',
  })
  @Transform(({ value }) => normalizeOptionalTrimmedString(value))
  @IsOptional()
  @IsIn(CANDIDATE_SORT_FIELDS)
  sortBy?: CandidateSortFieldDto;

  @ApiPropertyOptional({
    enum: SortDirection,
    default: SortDirection.DESC,
    description: 'Sort direction.',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;
}

export class ListCandidatesQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    type: Boolean,
    description: 'When true (default), scrubs candidate PII from response (BR-22)',
    default: true,
  })
  @IsOptional()
  @Transform(({ obj, value }) => {
    const raw =
      obj && typeof obj === 'object' && 'blindMode' in obj
        ? (obj as Record<string, unknown>).blindMode
        : value;
    return parseStrictBooleanQuery(raw);
  })
  @IsBoolean()
  blindMode?: boolean;

  @ApiPropertyOptional({
    type: String,
    enum: CANDIDATE_SORT_FIELDS,
    description: 'Allowlisted candidate sort field.',
    example: 'compositeScore',
  })
  @Transform(({ value }) => normalizeOptionalTrimmedString(value))
  @IsOptional()
  @IsIn(CANDIDATE_SORT_FIELDS)
  override sortBy?: CandidateSortFieldDto = undefined;

  @ApiPropertyOptional({
    type: String,
    enum: ATS_STAGES,
    description: 'Filter candidates by ATS pipeline stage.',
  })
  @Transform(({ value }) => normalizeUpperString(value))
  @IsOptional()
  @IsIn(ATS_STAGES)
  stage?: AtsStageDto;

  @ApiPropertyOptional({
    type: String,
    enum: RANK_TIERS,
    description: 'Filter candidates by hybrid ranking tier (A, B, C, D).',
  })
  @Transform(({ value }) => normalizeRankTierInput(value))
  @IsOptional()
  @IsIn(RANK_TIERS)
  rankTier?: RankTierDto;

  @ApiPropertyOptional({
    type: String,
    description:
      'Filter candidates by source channel (case-insensitive, e.g. TELEGRAM, LINKEDIN, DIRECT).',
    example: 'TELEGRAM',
    maxLength: 64,
  })
  @Transform(({ value }) => normalizeUpperString(value))
  @IsOptional()
  @IsString()
  @MaxLength(64)
  channel?: string;
}

export class BulkStageCandidatesDto extends BulkIdsRequestDto {
  @ApiProperty({
    type: String,
    enum: ATS_STAGES,
    description: 'Target ATS pipeline stage applied to every valid candidate in ids.',
    example: 'SHORTLISTED',
  })
  @Transform(({ value }) => normalizeUpperString(value))
  @IsIn(ATS_STAGES)
  targetStage!: AtsStageDto;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional reason recorded in per-candidate and batch WORM audit logs.',
    maxLength: 1000,
    example: 'Batch shortlist after rubric review',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional structured reason code recorded on CandidateStageEvent.',
    maxLength: 64,
    example: 'RUBRIC_SHORTLIST',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  reasonCode?: string;
}

export class JobFacetsQueryDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Optional bilingual search query to scope live job status facets.',
    example: 'HR',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class JobFacetBucketDto {
  @ApiProperty({ type: String, enum: JOB_STATUSES, example: 'OPEN' })
  value!: JobStatusDto;

  @ApiProperty({ type: Number, example: 4 })
  count!: number;
}

export class JobRequisitionsFacetsResponseDto {
  @ApiProperty({ type: [JobFacetBucketDto] })
  status!: JobFacetBucketDto[];

  @ApiProperty({ type: Number, example: 6 })
  total!: number;
}

export class UploadCandidateBase64Dto {
  @ApiPropertyOptional({
    type: String,
    example: 'candidate-cv.pdf',
    description: 'Required for base64 JSON uploads',
    maxLength: 255,
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  fileName?: string;

  @ApiPropertyOptional({
    type: String,
    example: 'application/pdf',
    description:
      'Allowed: application/pdf, application/vnd.openxmlformats-officedocument.wordprocessingml.document, image/png, image/jpeg, image/webp, text/plain, text/markdown',
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  mimeType?: string;

  @ApiPropertyOptional({
    type: String,
    description:
      'Base64-encoded CV file content (max 10 MB decoded). Omit when using multipart/form-data.',
    maxLength: 14_000_000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(14_000_000)
  fileBase64?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Candidate full name (encrypted at rest; scrubbed in blind mode)',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  candidateName?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Candidate email address (encrypted at rest; scrubbed in blind mode)',
    maxLength: 254,
  })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  candidateEmail?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Candidate phone number (encrypted at rest; scrubbed in blind mode)',
    maxLength: 50,
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  candidatePhone?: string;

  @ApiPropertyOptional({ type: String, example: 'TELEGRAM', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sourceChannel?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional job description text for BM25+ / semantic scoring',
    maxLength: 100_000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  jobDescriptionText?: string;

  @ApiPropertyOptional({ type: Number, example: 1, minimum: 0, maximum: 80 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(80)
  yearsSinceRelevantExperience?: number;

  @ApiPropertyOptional({
    type: String,
    enum: EDUCATION_TIERS,
    example: 'BACHELOR',
  })
  @IsOptional()
  @IsIn(EDUCATION_TIERS)
  educationTier?: EducationTierDto;
}

export class EvaluateCandidateDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  jobId!: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional candidate name to scrub for BR-22 blind review',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  candidateName?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional candidate email (encrypted at rest)',
    maxLength: 254,
  })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  candidateEmail?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional candidate phone (encrypted at rest)',
    maxLength: 50,
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  candidatePhone?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional envelope-encrypted candidate PII payload',
    maxLength: 32_768,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32_768)
  candidatePiiEnc?: string;

  @ApiPropertyOptional({ type: String, example: 'DIRECT', maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sourceChannel?: string;

  @ApiProperty({
    type: String,
    example: 'tenants/11111111-1111-1111-1111-111111111111/cvs/app-001.pdf',
    maxLength: 512,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  cvObjectKey!: string;

  @ApiProperty({ type: String, example: 'candidate-cv.pdf', maxLength: 255 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName!: string;

  @ApiProperty({
    type: String,
    description: 'Locally extracted CV text content',
    maxLength: 500_000,
  })
  @IsString()
  @MaxLength(500_000)
  extractedText!: string;

  @ApiPropertyOptional({ type: Number, example: 2, minimum: 1, maximum: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  pageCount?: number;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional job description text for BM25+ / semantic scoring',
    maxLength: 100_000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  jobDescriptionText?: string;

  @ApiPropertyOptional({ type: Number, example: 1, minimum: 0, maximum: 80 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0)
  @Max(80)
  yearsSinceRelevantExperience?: number;

  @ApiPropertyOptional({
    type: String,
    enum: EDUCATION_TIERS,
    example: 'BACHELOR',
  })
  @IsOptional()
  @IsIn(EDUCATION_TIERS)
  educationTier?: EducationTierDto;
}

export class BlindScreenPreviewDto {
  @ApiProperty({
    type: String,
    description: 'Raw CV text to scrub for PII (BR-22)',
    maxLength: 200_000,
  })
  @IsString()
  @MaxLength(200_000)
  rawText!: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional candidate name to redact',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  candidateName?: string;
}

export class StageTransitionDto {
  @ApiPropertyOptional({
    type: String,
    enum: ATS_STAGES,
    description: 'Optional optimistic-concurrency check against persisted current stage',
  })
  @IsOptional()
  @IsIn(ATS_STAGES)
  fromStage?: AtsStageDto;

  @ApiProperty({
    type: String,
    enum: ATS_STAGES,
  })
  @IsIn(ATS_STAGES)
  toStage!: AtsStageDto;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional reason recorded in WORM audit log',
    maxLength: 1000,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional structured reason code recorded on CandidateStageEvent',
    maxLength: 64,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  reasonCode?: string;
}

export class SemanticSearchDto {
  @ApiProperty({
    type: [Number],
    description: '384-dim bilingual query embedding (deterministic hash or pluggable ONNX model)',
  })
  @IsArray()
  @ArrayMinSize(384)
  @ArrayMaxSize(384)
  @IsNumber({ allowNaN: false, allowInfinity: false }, { each: true })
  queryEmbedding!: number[];

  @ApiPropertyOptional({ type: Number, example: 10, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  topK?: number;
}

export class SemanticTextQueryDto {
  @ApiProperty({
    type: String,
    example: 'Cambodia Labor Law NSSF ពន្ធលើប្រាក់បៀវត្ស',
    description: 'Bilingual EN/KM text query embedded server-side into 384 dimensions',
    maxLength: 10_000,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(10_000)
  textQuery!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Optional job requisition filter; searches across all tenant jobs when omitted',
  })
  @IsOptional()
  @IsUUID('all')
  jobId?: string;

  @ApiPropertyOptional({ type: Number, example: 10, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class ConvertCandidateToEmployeeDto {
  @ApiProperty({ type: String, example: 'JL-031', maxLength: 64 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  employeeCode!: string;

  @ApiProperty({ type: String, example: 'Chan Dara', maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  fullNameEn!: string;

  @ApiProperty({ type: String, example: 'ចាន់ ដារ៉ា', maxLength: 200 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  fullNameKh!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID('all')
  branchId!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Defaults to the job requisition departmentId when omitted',
  })
  @IsOptional()
  @IsUUID('all')
  departmentId?: string;

  @ApiProperty({ type: String, format: 'date', example: '2026-12-01', maxLength: 32 })
  @IsString()
  @IsNotEmpty()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'hireDate must be an ISO calendar date (YYYY-MM-DD).',
  })
  @MaxLength(32)
  hireDate!: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '+855 12 999 888',
    description: 'Encrypted at rest via AES-256-GCM',
    maxLength: 50,
  })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  phone?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'chan.dara@example.kh',
    description: 'Encrypted at rest via AES-256-GCM',
    maxLength: 254,
  })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional plaintext national ID (encrypted server-side via AES-256-GCM)',
    maxLength: 128,
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  nationalId?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Optional pre-encrypted or plaintext national ID alias',
    maxLength: 1024,
  })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  nationalIdEnc?: string | null;

  @ApiProperty({ type: String, enum: CONTRACT_TYPES, example: 'FDC' })
  @IsIn(CONTRACT_TYPES)
  contractType!: ContractTypeDto;

  @ApiPropertyOptional({
    type: String,
    enum: PAY_BASIS_VALUES,
    default: 'MONTHLY_FIXED',
  })
  @IsOptional()
  @IsIn(PAY_BASIS_VALUES)
  payBasis?: PayBasisDto;

  @ApiProperty({ type: Number, example: 650, minimum: 0.01, maximum: 10000000 })
  @Type(() => Number)
  @IsNumber({ allowNaN: false, allowInfinity: false })
  @Min(0.01)
  @Max(10_000_000)
  baseSalary!: number;

  @ApiPropertyOptional({ type: String, example: 'USD', default: 'USD', maxLength: 8 })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z]{3,8}$/, {
    message: 'salaryCurrency must be a 3-8 letter currency code (e.g. USD, KHR).',
  })
  @MaxLength(8)
  salaryCurrency?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'date',
    nullable: true,
    example: '2027-11-30',
    description: 'Required when contractType is FDC (< 24 months statutory cap, Art. 67)',
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'validTo must be an ISO calendar date (YYYY-MM-DD).',
  })
  @MaxLength(32)
  validTo?: string | null;

  @ApiPropertyOptional({ type: Number, example: 3, minimum: 0, maximum: 12 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(12)
  probationMonths?: number;
}

export class ConvertCandidateToEmployeeResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  employeeId!: string;

  @ApiProperty({ type: String, example: 'JL-031' })
  employeeCode!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  contractId!: string;

  @ApiProperty({ type: String, enum: CONTRACT_TYPES })
  contractType!: ContractTypeDto;

  @ApiProperty({ type: String, enum: ['RUNNING'], example: 'RUNNING' })
  contractStatus!: 'RUNNING';

  @ApiProperty({ type: String, format: 'uuid' })
  branchId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  departmentId!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  hireDate!: Date;

  @ApiPropertyOptional({ type: String, format: 'date-time', nullable: true })
  validTo!: Date | null;

  @ApiProperty({ type: Number, example: 1 })
  hiredCount!: number;

  @ApiProperty({ type: Number, example: 1 })
  headcount!: number;

  @ApiProperty({ type: String, enum: JOB_STATUSES, example: 'CLOSED' })
  jobStatus!: JobStatusDto;

  @ApiProperty({ type: Boolean, example: true })
  jobAutoClosed!: boolean;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Default onboarding RBAC role UUID inherited from the JobRequisition (or Department fallback) for HR auto-fill.',
  })
  defaultRoleId?: string | null;
}

export class ChannelAnalyticsQueryDto {
  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Optional job requisition filter',
  })
  @IsOptional()
  @IsUUID('all')
  jobId?: string;
}

export class JobWithRubricResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  departmentId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  snapshotId!: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    nullable: true,
    description:
      'Optional tenant RBAC role UUID auto-suggested when converting a hired candidate to an employee.',
  })
  defaultRoleId?: string | null;

  @ApiProperty({ type: String, example: 'HR & Payroll Officer' })
  jobTitle!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  jobDescription?: string | null;

  @ApiProperty({ type: [String] })
  requiredSkills!: string[];

  @ApiProperty({ type: () => RubricWeightsDto })
  rubricWeights!: RubricWeightsDto;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    nullable: true,
  })
  customFields?: Record<string, unknown> | null;

  @ApiProperty({ type: Number, example: 1 })
  headcount!: number;

  @ApiProperty({ type: String, enum: JOB_STATUSES })
  status!: JobStatusDto;

  @ApiPropertyOptional({ type: Number, example: 1 })
  version?: number;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class CandidateUnmaskedPiiDto {
  @ApiPropertyOptional({ type: String, nullable: true, example: 'Chan Dara' })
  name?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'chan.dara@example.kh' })
  email?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: '+855 12 999 888' })
  phone?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'candidate-cv.pdf' })
  fileName?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'CV-HR-01' })
  candidate_id?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, example: 'ANON-CV-HR-01' })
  anonymized_code?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  raw?: string | null;
}

export class CandidateShortlistItemResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String, example: 'ANON-1234ABCD' })
  anonymizedCode!: string;

  @ApiProperty({ type: Boolean, example: true })
  blindMode!: boolean;

  @ApiPropertyOptional({
    type: () => CandidateUnmaskedPiiDto,
    nullable: true,
    description: 'Null when blindMode=true (BR-22)',
  })
  candidate!: CandidateUnmaskedPiiDto | null;

  @ApiProperty({ type: String, example: 'TELEGRAM' })
  sourceChannel!: string;

  @ApiProperty({ type: String, example: 'SCREENING' })
  stage!: string;

  @ApiPropertyOptional({ type: String, example: 'SCORED' })
  evalStatus?: string;

  @ApiProperty({
    type: String,
    example: 'tenants/11111111-1111-1111-1111-111111111111/recruitment/job/uuid.pdf',
  })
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

  @ApiProperty({ type: String, enum: RANK_TIERS, nullable: true })
  rankTier!: RankTierDto | null;

  @ApiProperty({ type: String, enum: RANK_TIERS, nullable: true })
  tier!: RankTierDto | null;

  @ApiProperty({ type: Boolean, example: true })
  knockoutPassed!: boolean;

  @ApiPropertyOptional({ type: Number, nullable: true })
  trustScore?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  authenticityRiskLevel?: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true })
  inferredYearsExperience?: number | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  inferredEducationTier?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true })
  embeddingEngine?: string | null;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  convertedEmployeeId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class SavedCandidateResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String, example: 'DIRECT' })
  sourceChannel!: string;

  @ApiProperty({
    type: String,
    example: 'tenants/11111111-1111-1111-1111-111111111111/recruitment/job/uuid.pdf',
  })
  cvObjectKey!: string;

  @ApiProperty({ type: Number, nullable: true })
  detScore!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  bm25Score!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  semanticScore!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  compositeScore!: number | null;

  @ApiProperty({ type: String, enum: RANK_TIERS, nullable: true })
  rankTier!: RankTierDto | null;

  @ApiProperty({ type: Boolean, example: true })
  knockoutPassed!: boolean;

  @ApiProperty({ type: String, example: 'SCREENING' })
  stage!: string;

  @ApiPropertyOptional({ type: String, example: 'SCORED' })
  evalStatus?: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  convertedEmployeeId!: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class ParsedCvSectionsDto {
  @ApiProperty({ type: String })
  SUMMARY!: string;

  @ApiProperty({ type: String })
  EXPERIENCE!: string;

  @ApiProperty({ type: String })
  EDUCATION!: string;

  @ApiProperty({ type: String })
  SKILLS!: string;

  @ApiProperty({ type: String })
  LANGUAGES!: string;

  @ApiProperty({ type: String })
  CONTACT!: string;

  @ApiProperty({ type: String })
  OTHER!: string;
}

export class ParsedCvDocumentResponseDto {
  @ApiProperty({ type: String })
  fileName!: string;

  @ApiProperty({
    type: String,
    enum: [
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/png',
      'image/jpeg',
      'image/webp',
      'text/plain',
      'text/markdown',
      'UNKNOWN',
    ],
  })
  mimeType!: string;

  @ApiProperty({ type: Boolean })
  magicByteValid!: boolean;

  @ApiProperty({ type: Number })
  pageCount!: number;

  @ApiProperty({ type: Number })
  charsPerPage!: number;

  @ApiProperty({ type: Boolean })
  usedOcr!: boolean;

  @ApiProperty({ type: [String] })
  ocrLanguages!: readonly string[];

  @ApiProperty({ type: String })
  rawText!: string;

  @ApiProperty({ type: () => ParsedCvSectionsDto })
  sections!: ParsedCvSectionsDto;

  @ApiProperty({ type: String, enum: ['LOCAL_ZERO_COST'] })
  engine!: 'LOCAL_ZERO_COST';

  @ApiProperty({ type: Number, example: 0 })
  marginalCostUsd!: 0;

  @ApiProperty({ type: Number })
  processingMs!: number;
}

export class RedactedCountsDto {
  @ApiProperty({ type: Number })
  emails!: number;

  @ApiProperty({ type: Number })
  phones!: number;

  @ApiProperty({ type: Number })
  nationalIds!: number;

  @ApiProperty({ type: Number })
  names!: number;

  @ApiProperty({ type: Number })
  honorifics!: number;

  @ApiProperty({ type: Number })
  ageHints!: number;

  @ApiPropertyOptional({ type: Number })
  genders?: number;

  @ApiPropertyOptional({ type: Number })
  addresses?: number;

  @ApiPropertyOptional({ type: Number })
  photos?: number;
}

export class BlindScreenResultResponseDto {
  @ApiProperty({ type: String })
  scrubbedText!: string;

  @ApiProperty({ type: () => RedactedCountsDto })
  redactedCounts!: RedactedCountsDto;

  @ApiProperty({ type: String, enum: ['BR-22'] })
  policyTag!: 'BR-22';
}

export class HybridScoreBreakdownDto {
  @ApiProperty({ type: Number })
  detScore!: number;

  @ApiProperty({ type: Number })
  bm25Score!: number;

  @ApiProperty({ type: Number })
  semanticScore!: number;

  @ApiProperty({ type: Number })
  compositeScore!: number;

  @ApiProperty({ type: Number })
  recencyMultiplier!: number;

  @ApiProperty({ type: Number })
  educationScore!: number;
}

export class SkillMatchResultDto {
  @ApiProperty({ type: [String] })
  matchedSkills!: string[];

  @ApiProperty({ type: Number })
  matchCount!: number;

  @ApiProperty({ type: Number })
  coverageRatio!: number;
}

export class HybridEvaluationResultResponseDto {
  @ApiProperty({ type: () => HybridScoreBreakdownDto })
  scores!: HybridScoreBreakdownDto;

  @ApiProperty({ type: String, enum: RANK_TIERS })
  rankTier!: RankTierDto;

  @ApiProperty({ type: Boolean })
  knockoutPassed!: boolean;

  @ApiProperty({ type: [String] })
  missingKnockoutSkills!: string[];

  @ApiProperty({ type: () => SkillMatchResultDto })
  skillMatch!: SkillMatchResultDto;

  @ApiProperty({ type: [Number] })
  cvEmbedding!: number[];

  @ApiProperty({ type: [String] })
  explainLines!: string[];

  @ApiProperty({ type: Number, example: 0 })
  externalApiCalls!: 0;

  @ApiProperty({ type: Number, example: 0 })
  marginalCostUsd!: 0;

  @ApiProperty({ type: Number })
  processingMs!: number;
}

export class EvaluateCandidateOutcomeResponseDto {
  @ApiProperty({ type: () => SavedCandidateResponseDto })
  candidate!: SavedCandidateResponseDto;

  @ApiProperty({ type: () => ParsedCvDocumentResponseDto })
  parsedCv!: ParsedCvDocumentResponseDto;

  @ApiProperty({ type: () => BlindScreenResultResponseDto })
  blindScreen!: BlindScreenResultResponseDto;

  @ApiProperty({ type: () => HybridEvaluationResultResponseDto })
  evaluation!: HybridEvaluationResultResponseDto;

  @ApiProperty({ type: Number, example: 1 })
  traceSeq!: number;
}

export class PersistedStageTransitionResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: Boolean })
  allowed!: boolean;

  @ApiProperty({ type: String, enum: ATS_STAGES })
  fromStage!: AtsStageDto;

  @ApiProperty({ type: String, enum: ATS_STAGES })
  toStage!: AtsStageDto;

  @ApiProperty({ type: String })
  reason!: string;

  @ApiProperty({ type: Boolean })
  persisted!: boolean;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: Date;
}

export class SemanticCandidateMatchResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  applicationId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  jobId!: string;

  @ApiProperty({ type: String })
  sourceChannel!: string;

  @ApiProperty({ type: String })
  stage!: string;

  @ApiProperty({ type: String, enum: RANK_TIERS, nullable: true })
  rankTier!: RankTierDto | null;

  @ApiProperty({ type: Number, nullable: true })
  compositeScore!: number | null;

  @ApiProperty({ type: Number, example: 0.87 })
  cosineSimilarity!: number;
}

export class ChannelAnalyticsSummaryResponseDto {
  @ApiProperty({ type: String, example: 'TELEGRAM' })
  channel!: string;

  @ApiProperty({ type: Number, example: 12 })
  totalApplications!: number;

  @ApiProperty({ type: Number, example: 5 })
  interviewedCount!: number;

  @ApiProperty({ type: Number, example: 2 })
  hiredCount!: number;

  @ApiProperty({ type: Number, example: 3 })
  rejectedCount!: number;

  @ApiProperty({ type: Number, example: 16.67 })
  conversionRatePct!: number;
}

export class JobStatusCountsResponseDto {
  @ApiProperty({ type: Number, example: 1 })
  DRAFT!: number;

  @ApiProperty({ type: Number, example: 3 })
  OPEN!: number;

  @ApiProperty({ type: Number, example: 2 })
  CLOSED!: number;
}

export class ChannelAnalyticsResponseDto {
  @ApiProperty({ type: [ChannelAnalyticsSummaryResponseDto] })
  channels!: ChannelAnalyticsSummaryResponseDto[];

  @ApiProperty({ type: Number, example: 3 })
  openJobsCount!: number;

  @ApiProperty({ type: () => JobStatusCountsResponseDto })
  jobStatusCounts!: JobStatusCountsResponseDto;
}

export class CandidateShortlistListEnvelopeDto extends createListEnvelopeDto(
  CandidateShortlistItemResponseDto,
  'CandidateShortlistListEnvelopeDto',
) {}
