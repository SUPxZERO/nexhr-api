import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import { z } from 'zod';
import {
  V4_THEME_PRESET_IDS,
  type V4ThemePresetId,
} from '../../../../common/utils/contrast-guard.util';
import {
  USER_COLOR_MODE_OPTIONS,
  USER_LOCALE_OPTIONS,
  USER_TABLE_DENSITY_OPTIONS,
  type UserColorModeOption,
  type UserLocaleOption,
  type UserTableDensityOption,
} from '../../services/sub-modules/user-preferences-branding.service';

export const userPreferencesSchema = z
  .object({
    locale: z.enum(USER_LOCALE_OPTIONS).optional(),
    colorMode: z.enum(USER_COLOR_MODE_OPTIONS).optional(),
    presetId: z.enum(V4_THEME_PRESET_IDS).nullable().optional(),
    tableDensity: z.enum(USER_TABLE_DENSITY_OPTIONS).optional(),
    quietHoursEnabled: z.boolean().optional(),
  })
  .strict();

export class UpdateUserPreferencesRequestDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...USER_LOCALE_OPTIONS],
    example: 'km-KH',
    description: 'Preferred UI locale synced globally across devices & tenants.',
  })
  @IsOptional()
  @IsIn(USER_LOCALE_OPTIONS)
  locale?: UserLocaleOption;

  @ApiPropertyOptional({
    type: String,
    enum: [...USER_COLOR_MODE_OPTIONS],
    example: 'system',
    description:
      'Preferred Light / Dark / System color mode (honors Tenant allowUserColorMode).',
  })
  @IsOptional()
  @IsIn(USER_COLOR_MODE_OPTIONS)
  colorMode?: UserColorModeOption;

  @ApiPropertyOptional({
    type: String,
    enum: [...V4_THEME_PRESET_IDS],
    nullable: true,
    example: 'nordic-pine',
    description:
      'Personal DESIGN.md v4 visual preset override (null inherits active Tenant defaultPreset).',
  })
  @IsOptional()
  @IsIn(V4_THEME_PRESET_IDS)
  presetId?: V4ThemePresetId | null;

  @ApiPropertyOptional({
    type: String,
    enum: [...USER_TABLE_DENSITY_OPTIONS],
    example: 'comfortable',
    description: 'Preferred data table vertical density.',
  })
  @IsOptional()
  @IsIn(USER_TABLE_DENSITY_OPTIONS)
  tableDensity?: UserTableDensityOption;

  @ApiPropertyOptional({
    type: Boolean,
    example: false,
    description:
      'Suppresses non-urgent push/Telegram notifications during personal quiet hours (security/MFA alerts always bypass).',
  })
  @IsOptional()
  @IsBoolean()
  quietHoursEnabled?: boolean;
}

export class UserPreferencesResponseDto {
  @ApiProperty({ type: String, enum: [...USER_LOCALE_OPTIONS], example: 'en-US' })
  locale!: UserLocaleOption;

  @ApiProperty({ type: String, enum: [...USER_COLOR_MODE_OPTIONS], example: 'system' })
  colorMode!: UserColorModeOption;

  @ApiPropertyOptional({
    type: String,
    enum: [...V4_THEME_PRESET_IDS],
    nullable: true,
    example: null,
  })
  presetId!: V4ThemePresetId | null;

  @ApiProperty({
    type: String,
    enum: [...USER_TABLE_DENSITY_OPTIONS],
    example: 'comfortable',
  })
  tableDensity!: UserTableDensityOption;

  @ApiProperty({ type: Boolean, example: false })
  quietHoursEnabled!: boolean;
}

export class BrandTokenBundleDto {
  @ApiProperty({ example: '#1D5E4C' })
  primary!: string;

  @ApiProperty({ example: '#195343' })
  primaryHover!: string;

  @ApiProperty({ example: '#EDF2F1' })
  accentSubtle!: string;

  @ApiProperty({ example: '#195141' })
  accentText!: string;

  @ApiProperty({ example: '#FFFFFF' })
  accentForeground!: string;

  @ApiProperty({ example: '#8EC5B6' })
  primaryDark!: string;

  @ApiProperty({ example: '#97CABC' })
  primaryHoverDark!: string;

  @ApiProperty({ example: '#142822' })
  accentSubtleDark!: string;

  @ApiProperty({ example: '#8EC5B6' })
  accentTextDark!: string;

  @ApiProperty({ example: '#121212' })
  accentForegroundDark!: string;
}

export class TenantBrandingHydrationDto {
  @ApiProperty({ example: 'JL Enterprise Co., Ltd.' })
  companyName!: string;

  @ApiProperty({ example: 'សិប្បកម្ម ជេអិល' })
  khmerName!: string;

  @ApiPropertyOptional({ type: String, nullable: true, example: '#1D5E4C' })
  primaryHex!: string | null;

  @ApiProperty({
    type: String,
    enum: [...V4_THEME_PRESET_IDS],
    example: 'nordic-pine',
  })
  defaultPreset!: V4ThemePresetId;

  @ApiProperty({
    type: String,
    enum: [...USER_COLOR_MODE_OPTIONS],
    example: 'system',
  })
  defaultColorMode!: UserColorModeOption;

  @ApiProperty({ type: Boolean, example: false })
  lockThemePreset!: boolean;

  @ApiProperty({ type: Boolean, example: true })
  allowUserColorMode!: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '/api/v1/tenants/current/assets/logo',
  })
  logoUrl!: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '/api/v1/tenants/current/assets/stamp',
  })
  stampUrl!: string | null;

  @ApiPropertyOptional({
    type: () => BrandTokenBundleDto,
    nullable: true,
  })
  tokens!: BrandTokenBundleDto | null;
}
