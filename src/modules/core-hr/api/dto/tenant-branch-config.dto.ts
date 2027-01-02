import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { z } from 'zod';
import {
  V4_THEME_PRESET_IDS,
  type V4ThemePresetId,
} from '../../../../common/utils/contrast-guard.util';
import {
  BRANCH_CONFIG_FIELDS,
  type BranchConfigFieldKey,
  type BranchConfigSource,
} from '../../services/sub-modules/tenant-branding-config.service';

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;
const COLOR_MODES = ['light', 'dark', 'system'] as const;
type ColorModeValue = (typeof COLOR_MODES)[number];

const safeObjectKeySchema = z
  .string()
  .max(512)
  .refine(
    (val) => !val.includes('..') && !val.startsWith('/'),
    'Asset objectKey cannot contain path traversal or start with "/".',
  );

export const tenantLetterheadMetaSchema = z
  .object({
    addressEn: z.string().trim().max(300).nullable().optional(),
    addressKh: z.string().trim().max(300).nullable().optional(),
    phone: z.string().trim().max(64).nullable().optional(),
    taxId: z.string().trim().max(64).nullable().optional(),
    nssfEnterpriseId: z.string().trim().max(64).nullable().optional(),
  })
  .strict();

export const tenantBrandingSchema = z
  .object({
    primaryHex: z
      .string()
      .max(32)
      .regex(
        HEX_COLOR_REGEX,
        'primaryHex must be a valid 6-digit hex color (e.g. #1D5E4C).',
      )
      .nullable()
      .optional(),
    defaultPreset: z.enum(V4_THEME_PRESET_IDS).nullable().optional(),
    defaultColorMode: z.enum(COLOR_MODES).nullable().optional(),
    lockThemePreset: z.boolean().optional(),
    allowUserColorMode: z.boolean().optional(),
    logoObjectKey: safeObjectKeySchema.nullable().optional(),
    stampObjectKey: safeObjectKeySchema.nullable().optional(),
    letterheadMeta: tenantLetterheadMetaSchema.nullable().optional(),
  })
  .strict();

export const updateBranchConfigSchema = z
  .object({
    letterheadSuffixEn: z.string().trim().max(200).nullable().optional(),
    letterheadSuffixKh: z.string().trim().max(200).nullable().optional(),
    addressEn: z.string().trim().max(300).nullable().optional(),
    addressKh: z.string().trim().max(300).nullable().optional(),
    phone: z.string().trim().max(64).nullable().optional(),
    gracePeriodMinutes: z.number().int().min(0).max(120).nullable().optional(),
    localFallbackApproverRef: z.string().trim().max(128).nullable().optional(),
  })
  .strict();

export class TenantLetterheadMetaDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: 300,
    nullable: true,
    example: 'Street 271, Phnom Penh, Cambodia',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  addressEn?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 300,
    nullable: true,
    example: 'ផ្លូវលេខ ២៧១ រាជធានីភ្នំពេញ កម្ពុជា',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  addressKh?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 64,
    nullable: true,
    example: '+855 23 123 456',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  phone?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 64,
    nullable: true,
    example: 'K001-901234567',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  taxId?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 64,
    nullable: true,
    example: 'NSSF-KH-2026-001',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  nssfEnterpriseId?: string | null;
}

export class TenantBrandTokensDto {
  @ApiProperty({ type: String, example: '#1D5E4C' })
  primary!: string;

  @ApiProperty({ type: String, example: '#195343' })
  primaryHover!: string;

  @ApiProperty({ type: String, example: '#EDF2F1' })
  accentSubtle!: string;

  @ApiProperty({ type: String, example: '#195141' })
  accentText!: string;

  @ApiProperty({ type: String, example: '#FFFFFF' })
  accentForeground!: string;

  @ApiProperty({ type: String, example: '#8EC5B6' })
  primaryDark!: string;

  @ApiProperty({ type: String, example: '#97CABC' })
  primaryHoverDark!: string;

  @ApiProperty({ type: String, example: '#142822' })
  accentSubtleDark!: string;

  @ApiProperty({ type: String, example: '#8EC5B6' })
  accentTextDark!: string;

  @ApiProperty({ type: String, example: '#121212' })
  accentForegroundDark!: string;
}

export class TenantBrandingDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: 32,
    example: '#1D5E4C',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @Matches(HEX_COLOR_REGEX)
  primaryHex?: string | null;

  @ApiPropertyOptional({
    type: String,
    enum: [...V4_THEME_PRESET_IDS],
    nullable: true,
    example: 'nordic-pine',
  })
  @IsOptional()
  @IsIn(V4_THEME_PRESET_IDS)
  defaultPreset?: V4ThemePresetId | null;

  @ApiPropertyOptional({
    type: String,
    enum: [...COLOR_MODES],
    nullable: true,
    example: 'system',
  })
  @IsOptional()
  @IsIn(COLOR_MODES)
  defaultColorMode?: ColorModeValue | null;

  @ApiPropertyOptional({ type: Boolean, example: false })
  @IsOptional()
  @IsBoolean()
  lockThemePreset?: boolean;

  @ApiPropertyOptional({ type: Boolean, example: true })
  @IsOptional()
  @IsBoolean()
  allowUserColorMode?: boolean;

  @ApiPropertyOptional({
    type: String,
    maxLength: 512,
    example: 'tenants/00000000-0000-0000-0000-000000000001/branding/logo-1700000000000.png',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  logoObjectKey?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 512,
    example: 'tenants/00000000-0000-0000-0000-000000000001/branding/stamp-1700000000000.png',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  stampObjectKey?: string | null;

  @ApiPropertyOptional({
    type: () => TenantLetterheadMetaDto,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => TenantLetterheadMetaDto)
  letterheadMeta?: TenantLetterheadMetaDto | null;
}

export class TenantAssetUploadBodyDto {
  @ApiProperty({
    type: 'string',
    format: 'binary',
    description: 'Raster PNG, JPEG, or WebP image file (<= 2 MB).',
  })
  file!: string;
}

export class TenantAssetUploadResponseDto {
  @ApiProperty({
    type: String,
    example:
      'tenants/00000000-0000-0000-0000-000000000001/branding/logo-1700000000000.png',
  })
  objectKey!: string;

  @ApiProperty({
    type: String,
    example: '/api/v1/tenants/current/assets/logo',
  })
  url!: string;

  @ApiProperty({ type: String, example: 'image/png' })
  contentType!: string;

  @ApiProperty({ type: Number, example: 24576 })
  sizeBytes!: number;
}

export class UpdateBranchConfigDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: 200,
    nullable: true,
    example: 'Prek Pnov Factory Branch',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  letterheadSuffixEn?: string | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 200,
    nullable: true,
    example: 'សាខារោងចក្រព្រែកព្នៅ',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  letterheadSuffixKh?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 300, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  addressEn?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 300, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  addressKh?: string | null;

  @ApiPropertyOptional({ type: String, maxLength: 64, nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  phone?: string | null;

  @ApiPropertyOptional({
    type: Number,
    minimum: 0,
    maximum: 120,
    nullable: true,
    example: 10,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(120)
  gracePeriodMinutes?: number | null;

  @ApiPropertyOptional({
    type: String,
    maxLength: 128,
    nullable: true,
    example: 'BRANCH_MANAGER',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  localFallbackApproverRef?: string | null;
}

export class BranchConfigProvenanceItemDto {
  @ApiProperty({
    type: String,
    enum: [...BRANCH_CONFIG_FIELDS],
    example: 'gracePeriodMinutes',
  })
  field!: BranchConfigFieldKey;

  @ApiPropertyOptional({
    type: String,
    oneOf: [{ type: 'string' }, { type: 'number' }],
    nullable: true,
    example: 15,
  })
  value!: string | number | null;

  @ApiProperty({ type: String, enum: ['COMPANY', 'BRANCH'], example: 'COMPANY' })
  source!: BranchConfigSource;

  @ApiProperty({ type: Boolean, example: false })
  isOverridden!: boolean;

  @ApiPropertyOptional({
    type: String,
    oneOf: [{ type: 'string' }, { type: 'number' }],
    nullable: true,
    example: 15,
  })
  inheritedValue!: string | number | null;
}

export class BranchConfigResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  branchId!: string;

  @ApiProperty({ type: String, example: 'Phnom Penh HQ' })
  branchName!: string;

  @ApiProperty({ type: Number, example: 2 })
  overrideCount!: number;

  @ApiProperty({ type: () => [BranchConfigProvenanceItemDto] })
  items!: BranchConfigProvenanceItemDto[];
}

export class TenantOverrideSprawlResponseDto {
  @ApiProperty({ type: Number, example: 3 })
  totalBranches!: number;

  @ApiProperty({ type: Number, example: 1 })
  branchesWithOverrides!: number;

  @ApiProperty({ type: Number, example: 8 })
  totalDepartments!: number;

  @ApiProperty({ type: Number, example: 2 })
  departmentsWithOverrides!: number;

  @ApiProperty({ type: Number, example: 4 })
  policyOverrideCount!: number;

  @ApiProperty({ type: Number, example: 2 })
  branchHolidayOverrideCount!: number;
}
