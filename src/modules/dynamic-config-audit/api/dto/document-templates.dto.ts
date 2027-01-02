import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { z } from 'zod';
import {
  DOCUMENT_LANGUAGE_MODES,
  DOCUMENT_LAYOUT_PRESETS,
  DOCUMENT_LOGO_POSITIONS,
  DOCUMENT_PAPER_SIZES,
  DOCUMENT_TEMPLATE_TYPES,
  documentBodyBlocksSchema,
  documentTemplateConfigSchema,
} from '../../../../core/typst';

const strictUuidSchema = z.string().uuid();

export const publishDocumentTemplateSchema = z
  .object({
    branchId: strictUuidSchema.nullable().optional(),
    layoutPreset: z.enum(DOCUMENT_LAYOUT_PRESETS),
    nameEn: z.string().trim().min(1).max(128),
    nameKh: z.string().trim().min(1).max(128),
    configJson: documentTemplateConfigSchema,
    bodyBlocksJson: documentBodyBlocksSchema.nullable().optional(),
    reason: z.string().trim().max(300).nullable().optional(),
  })
  .strict();

export const previewDocumentTemplateSchema = z
  .object({
    branchId: strictUuidSchema.nullable().optional(),
    layoutPreset: z.enum(DOCUMENT_LAYOUT_PRESETS).optional(),
    nameEn: z.string().trim().min(1).max(128).optional(),
    nameKh: z.string().trim().min(1).max(128).optional(),
    configJson: documentTemplateConfigSchema.partial().optional(),
    bodyBlocksJson: documentBodyBlocksSchema.nullable().optional(),
  })
  .strict();

export const branchScopeActionSchema = z
  .object({
    branchId: strictUuidSchema.nullable().optional(),
  })
  .strict();

export class DocumentSignatureLabelDto {
  @ApiProperty({ type: String, example: 'Employer / HR Manager' })
  @IsString()
  @MaxLength(80)
  roleEn!: string;

  @ApiProperty({ type: String, example: 'ហត្ថលេខាអ្នកគ្រប់គ្រង' })
  @IsString()
  @MaxLength(80)
  roleKh!: string;
}

export class DocumentTemplateConfigDto {
  @ApiPropertyOptional({ enum: [...DOCUMENT_PAPER_SIZES], default: 'A4' })
  @IsOptional()
  @IsIn([...DOCUMENT_PAPER_SIZES])
  paperSize?: 'A4' | 'A5';

  @ApiPropertyOptional({ enum: [...DOCUMENT_LOGO_POSITIONS], default: 'left' })
  @IsOptional()
  @IsIn([...DOCUMENT_LOGO_POSITIONS])
  logoPosition?: 'left' | 'center' | 'right';

  @ApiPropertyOptional({
    enum: [...DOCUMENT_LANGUAGE_MODES],
    default: 'BILINGUAL',
  })
  @IsOptional()
  @IsIn([...DOCUMENT_LANGUAGE_MODES])
  languageMode?: 'BILINGUAL' | 'KM_ONLY' | 'EN_ONLY';

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showBranchSuffix?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showTaxNssfId?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showEmployerNssf?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showItemizedComponents?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: false })
  @IsOptional()
  @IsBoolean()
  showYtdLeave?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showMaskedBank?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showVerificationQr?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showDualCurrency?: boolean;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  showCompanyStamp?: boolean;

  @ApiPropertyOptional({ type: Number, enum: [2, 3], default: 2 })
  @IsOptional()
  @IsInt()
  @Min(2)
  @Max(3)
  signatureColumns?: 2 | 3;

  @ApiPropertyOptional({ type: [DocumentSignatureLabelDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DocumentSignatureLabelDto)
  signatureLabels?: DocumentSignatureLabelDto[];

  @ApiPropertyOptional({ type: String, maxLength: 400 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  footerNoteEn?: string;

  @ApiPropertyOptional({ type: String, maxLength: 400 })
  @IsOptional()
  @IsString()
  @MaxLength(400)
  footerNoteKh?: string;

  @ApiPropertyOptional({ type: String, example: '#1D5E4C' })
  @IsOptional()
  @IsString()
  accentHex?: string;
}

export class DocumentBodyBlockDto {
  @ApiPropertyOptional({ type: String, maxLength: 64 })
  @IsOptional()
  @IsString()
  id?: string;

  @ApiProperty({ type: String, maxLength: 200 })
  @IsString()
  headingEn!: string;

  @ApiProperty({ type: String, maxLength: 200 })
  @IsString()
  headingKh!: string;

  @ApiProperty({ type: String, maxLength: 4000 })
  @IsString()
  bodyEn!: string;

  @ApiProperty({ type: String, maxLength: 4000 })
  @IsString()
  bodyKh!: string;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class PublishDocumentTemplateDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  branchId?: string | null;

  @ApiProperty({ enum: [...DOCUMENT_LAYOUT_PRESETS] })
  @IsIn([...DOCUMENT_LAYOUT_PRESETS])
  layoutPreset!: 'CAMBODIA_OFFICIAL' | 'MODERN_EDITORIAL' | 'COMPACT_A5';

  @ApiProperty({ type: String, example: 'Cambodia Official Monthly Payslip' })
  @IsString()
  nameEn!: string;

  @ApiProperty({ type: String, example: 'ប័ណ្ណបើកប្រាក់បៀវត្សផ្លូវការកម្ពុជា' })
  @IsString()
  nameKh!: string;

  @ApiProperty({ type: DocumentTemplateConfigDto })
  @IsObject()
  @ValidateNested()
  @Type(() => DocumentTemplateConfigDto)
  configJson!: DocumentTemplateConfigDto;

  @ApiPropertyOptional({ type: [DocumentBodyBlockDto], nullable: true })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DocumentBodyBlockDto)
  bodyBlocksJson?: DocumentBodyBlockDto[] | null;

  @ApiPropertyOptional({ type: String, nullable: true, maxLength: 300 })
  @IsOptional()
  @IsString()
  reason?: string | null;
}

export class PreviewDocumentTemplateDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  branchId?: string | null;

  @ApiPropertyOptional({ enum: [...DOCUMENT_LAYOUT_PRESETS] })
  @IsOptional()
  @IsIn([...DOCUMENT_LAYOUT_PRESETS])
  layoutPreset?: 'CAMBODIA_OFFICIAL' | 'MODERN_EDITORIAL' | 'COMPACT_A5';

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  nameEn?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  nameKh?: string;

  @ApiPropertyOptional({ type: DocumentTemplateConfigDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => DocumentTemplateConfigDto)
  configJson?: DocumentTemplateConfigDto;

  @ApiPropertyOptional({ type: [DocumentBodyBlockDto], nullable: true })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => DocumentBodyBlockDto)
  bodyBlocksJson?: DocumentBodyBlockDto[] | null;
}

export class BranchScopeTemplateActionDto {
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID('all')
  branchId?: string | null;
}

export class MergeTokenDefinitionDto {
  @ApiProperty({ type: String, example: 'employee.fullNameKh' }) key!: string;
  @ApiProperty({
    type: String,
    enum: ['employee', 'contract', 'tenant', 'document'],
  })
  category!: string;
  @ApiProperty({ type: String }) labelEn!: string;
  @ApiProperty({ type: String }) labelKh!: string;
  @ApiProperty({ type: String }) sampleValue!: string;
}

export class DocumentTemplateResponseDto {
  @ApiProperty({ type: String }) templateId!: string;
  @ApiProperty({ type: String, format: 'uuid' }) tenantId!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  branchId!: string | null;
  @ApiProperty({ enum: [...DOCUMENT_TEMPLATE_TYPES] }) docType!: string;
  @ApiProperty({ enum: [...DOCUMENT_LAYOUT_PRESETS] }) layoutPreset!: string;
  @ApiProperty({ type: String }) nameEn!: string;
  @ApiProperty({ type: String }) nameKh!: string;
  @ApiProperty({ type: DocumentTemplateConfigDto })
  configJson!: DocumentTemplateConfigDto;
  @ApiPropertyOptional({ type: [DocumentBodyBlockDto], nullable: true })
  bodyBlocksJson!: DocumentBodyBlockDto[] | null;
  @ApiProperty({ type: Boolean }) isDefault!: boolean;
  @ApiProperty({ type: Boolean }) isActive!: boolean;
  @ApiProperty({ type: Number }) version!: number;
  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  updatedByUserId!: string | null;
  @ApiProperty({ type: String, enum: ['COMPANY', 'BRANCH'] }) source!: string;
  @ApiProperty({ type: String, format: 'date-time' }) createdAt!: Date;
  @ApiProperty({ type: String, format: 'date-time' }) updatedAt!: Date;
}

export class ListDocumentTemplatesResponseDto {
  @ApiProperty({ type: [DocumentTemplateResponseDto] })
  templates!: DocumentTemplateResponseDto[];

  @ApiProperty({ type: [MergeTokenDefinitionDto] })
  mergeTokens!: MergeTokenDefinitionDto[];

  @ApiProperty({ type: [String], enum: [...DOCUMENT_LAYOUT_PRESETS] })
  layoutPresets!: string[];
}

export class DocumentPreviewHeaderDto {
  @ApiProperty({ type: String }) companyNameEn!: string;
  @ApiProperty({ type: String }) companyNameKh!: string;
  @ApiPropertyOptional({ type: String, nullable: true }) branchSuffix!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) taxId!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) nssfId!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) address!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) phone!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) logoUrl!: string | null;
  @ApiPropertyOptional({ type: String, nullable: true }) stampUrl!: string | null;
  @ApiProperty({ type: String }) documentTitleEn!: string;
  @ApiProperty({ type: String }) documentTitleKh!: string;
  @ApiProperty({ type: String }) issueDate!: string;
  @ApiProperty({ type: String }) referenceNo!: string;
}

export class DocumentPreviewResponseDto {
  @ApiProperty({ enum: [...DOCUMENT_TEMPLATE_TYPES] }) docType!: string;
  @ApiProperty({ enum: [...DOCUMENT_LAYOUT_PRESETS] }) layoutPreset!: string;
  @ApiProperty({ type: DocumentTemplateConfigDto })
  config!: DocumentTemplateConfigDto;
  @ApiProperty({ type: String, example: '#1D5E4C' }) accentHex!: string;
  @ApiProperty({ type: DocumentPreviewHeaderDto })
  header!: DocumentPreviewHeaderDto;
  @ApiProperty({ type: [DocumentBodyBlockDto] })
  blocks!: DocumentBodyBlockDto[];
  @ApiProperty({ type: [DocumentSignatureLabelDto] })
  signatures!: DocumentSignatureLabelDto[];
  @ApiProperty({ type: String }) footerNoteEn!: string;
  @ApiProperty({ type: String }) footerNoteKh!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  verificationQrPayload!: string | null;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
  })
  resolvedTokens!: Record<string, string>;
  @ApiProperty({ type: String }) htmlPreview!: string;
}
