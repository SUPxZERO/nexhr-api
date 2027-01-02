import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  DEFAULT_V4_PRESET_ID,
  V4_THEME_PRESET_IDS,
  deriveBrandTokenBundle,
  isV4ThemePresetId,
  validateTenantBranding,
  type BrandTokenBundle,
  type V4ThemePresetId,
} from '../../../../common/utils/contrast-guard.util';
import {
  AUTH_RBAC_REPOSITORY,
  type IAuthRbacRepository,
  type TenantBrandingSummaryRecord,
} from '../../data-access/interfaces/auth-rbac.repository.interface';

export const USER_LOCALE_OPTIONS = ['km-KH', 'en-US'] as const;
export type UserLocaleOption = (typeof USER_LOCALE_OPTIONS)[number];

export const USER_COLOR_MODE_OPTIONS = ['light', 'dark', 'system'] as const;
export type UserColorModeOption = (typeof USER_COLOR_MODE_OPTIONS)[number];

export const USER_TABLE_DENSITY_OPTIONS = ['comfortable', 'compact'] as const;
export type UserTableDensityOption = (typeof USER_TABLE_DENSITY_OPTIONS)[number];

export interface ResolvedUserPreferences {
  locale: UserLocaleOption;
  colorMode: UserColorModeOption;
  presetId: V4ThemePresetId | null;
  tableDensity: UserTableDensityOption;
  quietHoursEnabled: boolean;
}

export interface UserPreferencesPatch {
  locale?: UserLocaleOption;
  colorMode?: UserColorModeOption;
  presetId?: V4ThemePresetId | null;
  tableDensity?: UserTableDensityOption;
  quietHoursEnabled?: boolean;
}

export interface TenantBrandingHydrationView {
  companyName: string;
  khmerName: string;
  primaryHex: string | null;
  defaultPreset: V4ThemePresetId;
  defaultColorMode: UserColorModeOption;
  lockThemePreset: boolean;
  allowUserColorMode: boolean;
  logoUrl: string | null;
  stampUrl: string | null;
  tokens: BrandTokenBundle | null;
}

export const DEFAULT_USER_PREFERENCES: Readonly<ResolvedUserPreferences> = {
  locale: 'en-US',
  colorMode: 'system',
  presetId: null,
  tableDensity: 'comfortable',
  quietHoursEnabled: false,
};

const TENANT_BRAND_ASSET_BASE = ['', 'api', 'v1', 'tenants', 'current', 'assets'].join('/');
export const TENANT_LOGO_ASSET_URL = `${TENANT_BRAND_ASSET_BASE}/logo`;
export const TENANT_STAMP_ASSET_URL = `${TENANT_BRAND_ASSET_BASE}/stamp`;

const VALID_LOCALES: ReadonlySet<string> = new Set(USER_LOCALE_OPTIONS);
const VALID_COLOR_MODES: ReadonlySet<string> = new Set(USER_COLOR_MODE_OPTIONS);
const VALID_TABLE_DENSITIES: ReadonlySet<string> = new Set(
  USER_TABLE_DENSITY_OPTIONS,
);
const VALID_PRESETS: ReadonlySet<string> = new Set(V4_THEME_PRESET_IDS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Pure deterministic normalizer for L4 `user_accounts.preferences_json`.
 * Strips unknown/malformed values and fills missing keys with canonical defaults.
 */
export function normalizeUserPreferences(
  raw: unknown,
): ResolvedUserPreferences {
  if (!isPlainRecord(raw)) {
    return { ...DEFAULT_USER_PREFERENCES };
  }

  const locale =
    typeof raw.locale === 'string' && VALID_LOCALES.has(raw.locale)
      ? (raw.locale as UserLocaleOption)
      : DEFAULT_USER_PREFERENCES.locale;

  const colorMode =
    typeof raw.colorMode === 'string' && VALID_COLOR_MODES.has(raw.colorMode)
      ? (raw.colorMode as UserColorModeOption)
      : DEFAULT_USER_PREFERENCES.colorMode;

  const presetId =
    raw.presetId === null
      ? null
      : typeof raw.presetId === 'string' && VALID_PRESETS.has(raw.presetId)
        ? (raw.presetId as V4ThemePresetId)
        : DEFAULT_USER_PREFERENCES.presetId;

  const tableDensity =
    typeof raw.tableDensity === 'string' &&
    VALID_TABLE_DENSITIES.has(raw.tableDensity)
      ? (raw.tableDensity as UserTableDensityOption)
      : DEFAULT_USER_PREFERENCES.tableDensity;

  const quietHoursEnabled =
    typeof raw.quietHoursEnabled === 'boolean'
      ? raw.quietHoursEnabled
      : DEFAULT_USER_PREFERENCES.quietHoursEnabled;

  return {
    locale,
    colorMode,
    presetId,
    tableDensity,
    quietHoursEnabled,
  };
}

/**
 * Pure builder deriving the universal `/auth/me` `tenantBranding` hydration payload
 * from a tenant record + `branding_json` using the unified WCAG v4 contrast guard.
 */
export function buildTenantBrandingHydration(
  tenant: TenantBrandingSummaryRecord,
): TenantBrandingHydrationView {
  const raw = isPlainRecord(tenant.brandingJson) ? tenant.brandingJson : {};

  const defaultPreset: V4ThemePresetId = isV4ThemePresetId(raw.defaultPreset)
    ? raw.defaultPreset
    : DEFAULT_V4_PRESET_ID;

  const defaultColorMode: UserColorModeOption =
    typeof raw.defaultColorMode === 'string' &&
    VALID_COLOR_MODES.has(raw.defaultColorMode)
      ? (raw.defaultColorMode as UserColorModeOption)
      : 'system';

  const lockThemePreset = raw.lockThemePreset === true;
  const allowUserColorMode = raw.allowUserColorMode !== false;

  const logoUrl = hasNonEmptyString(raw.logoObjectKey)
    ? TENANT_LOGO_ASSET_URL
    : null;
  const stampUrl = hasNonEmptyString(raw.stampObjectKey)
    ? TENANT_STAMP_ASSET_URL
    : null;

  let primaryHex: string | null = null;
  let tokens: BrandTokenBundle | null = null;

  if (hasNonEmptyString(raw.primaryHex)) {
    const check = validateTenantBranding({
      primaryHex: raw.primaryHex,
      defaultPreset,
    });
    if (check.valid && check.primaryHex && check.tokens) {
      primaryHex = check.primaryHex;
      tokens = check.tokens;
    } else if (check.suggestedPrimaryHex) {
      primaryHex = check.suggestedPrimaryHex;
      tokens = deriveBrandTokenBundle(check.suggestedPrimaryHex, defaultPreset);
    }
  }

  return {
    companyName: tenant.companyName,
    khmerName: tenant.khmerName,
    primaryHex,
    defaultPreset,
    defaultColorMode,
    lockThemePreset,
    allowUserColorMode,
    logoUrl,
    stampUrl,
    tokens,
  };
}

/**
 * Layer 3 sub-module managing L4 Global User Preferences (`user_accounts.preferences_json`)
 * and universal L1 Tenant Branding hydration on `/api/v1/auth/me` for all authenticated roles.
 */
@Injectable()
export class UserPreferencesBrandingService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
  ) {}

  async getUserPreferences(userId: string): Promise<ResolvedUserPreferences> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive or not found.');
    }
    return normalizeUserPreferences(account.preferencesJson);
  }

  async updateUserPreferences(
    userId: string,
    patch: UserPreferencesPatch,
  ): Promise<ResolvedUserPreferences> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive or not found.');
    }

    const current = normalizeUserPreferences(account.preferencesJson);
    const merged: ResolvedUserPreferences = {
      locale: patch.locale !== undefined ? patch.locale : current.locale,
      colorMode:
        patch.colorMode !== undefined ? patch.colorMode : current.colorMode,
      presetId:
        patch.presetId !== undefined ? patch.presetId : current.presetId,
      tableDensity:
        patch.tableDensity !== undefined
          ? patch.tableDensity
          : current.tableDensity,
      quietHoursEnabled:
        patch.quietHoursEnabled !== undefined
          ? patch.quietHoursEnabled
          : current.quietHoursEnabled,
    };

    if (typeof this.authRbacRepo.updateUserPreferences === 'function') {
      const saved = await this.authRbacRepo.updateUserPreferences(userId, {
        ...merged,
      });
      return normalizeUserPreferences(saved);
    }

    return merged;
  }

  async resolveTenantBranding(
    tenantId: string | null,
  ): Promise<TenantBrandingHydrationView | null> {
    if (
      !tenantId ||
      typeof this.authRbacRepo.findTenantBrandingById !== 'function'
    ) {
      return null;
    }

    const tenant = await this.authRbacRepo.findTenantBrandingById(tenantId);
    if (!tenant) {
      return null;
    }

    return buildTenantBrandingHydration(tenant);
  }
}
