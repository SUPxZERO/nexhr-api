import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class EvaluateCandidateDto {
  @ApiProperty({ format: 'uuid' })
  tenantId!: string;

  @ApiProperty({ format: 'uuid' })
  jobId!: string;

  @ApiPropertyOptional({ description: 'Optional candidate name to scrub for BR-22 blind review' })
  candidateName?: string;

  @ApiProperty({ description: 'Envelope-encrypted candidate PII payload' })
  candidatePiiEnc!: string;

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
  educationTier?: 'HIGH_SCHOOL' | 'ASSOCIATE' | 'BACHELOR' | 'MASTER' | 'PHD';
}

export class BlindScreenPreviewDto {
  @ApiProperty({ description: 'Raw CV text to scrub for PII (BR-22)' })
  rawText!: string;

  @ApiPropertyOptional({ description: 'Optional candidate name to redact' })
  candidateName?: string;
}

export class StageTransitionDto {
  @ApiProperty({
    enum: ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'],
  })
  fromStage!:
    | 'APPLIED'
    | 'SCREENING'
    | 'INTERVIEW'
    | 'OFFER'
    | 'HIRED'
    | 'REJECTED'
    | 'WITHDRAWN';

  @ApiProperty({
    enum: ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'],
  })
  toStage!:
    | 'APPLIED'
    | 'SCREENING'
    | 'INTERVIEW'
    | 'OFFER'
    | 'HIRED'
    | 'REJECTED'
    | 'WITHDRAWN';
}

export class SemanticSearchDto {
  @ApiProperty({ type: [Number], description: '384-dim offline INT8 MiniLM query embedding' })
  queryEmbedding!: number[];

  @ApiPropertyOptional({ example: 10, minimum: 1, maximum: 100 })
  topK?: number;

  @ApiPropertyOptional({ format: 'uuid' })
  tenantId?: string;
}

export class ChannelAnalyticsItemDto {
  @ApiProperty({ example: 'TELEGRAM' })
  sourceChannel!: string;

  @ApiProperty({
    enum: ['APPLIED', 'SCREENING', 'INTERVIEW', 'OFFER', 'HIRED', 'REJECTED', 'WITHDRAWN'],
  })
  stage!:
    | 'APPLIED'
    | 'SCREENING'
    | 'INTERVIEW'
    | 'OFFER'
    | 'HIRED'
    | 'REJECTED'
    | 'WITHDRAWN';
}

export class ChannelAnalyticsRequestDto {
  @ApiProperty({ type: [ChannelAnalyticsItemDto] })
  entries!: ChannelAnalyticsItemDto[];
}
