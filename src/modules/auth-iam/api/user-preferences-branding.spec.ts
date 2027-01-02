import 'reflect-metadata';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_V4_PRESET_ID,
  validateTenantBranding,
} from '../../../common/utils/contrast-guard.util';
import type {
  IAuthRbacRepository,
  TenantBrandingSummaryRecord,
  UserAccountRecord,
} from '../data-access/interfaces/auth-rbac.repository.interface';
import type { AuthIamService } from '../services/auth-iam.service';
import type { LeanNestAuthRtrService } from '../services/sub-modules/lean-nest-auth-rtr.service';
import {
  DEFAULT_USER_PREFERENCES,
  TENANT_LOGO_ASSET_URL,
  TENANT_STAMP_ASSET_URL,
  UserPreferencesBrandingService,
  buildTenantBrandingHydration,
  normalizeUserPreferences,
} from '../services/sub-modules/user-preferences-branding.service';
import { AuthIamController } from './auth-iam.controller';
import { userPreferencesSchema } from './dto/user-preferences.dto';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

function makeUserAccount(
  overrides: Partial<UserAccountRecord> = {},
): UserAccountRecord {
  return {
    userId: USER_ID,
    email: 'staff@jl-enterprise.local',
    passwordHash: 'hash',
    tokenVersion: 1,
    mfaEnabled: false,
    totpSecretEnc: null,
    webauthnCredentialsJson: null,
    passkeySignCount: BigInt(0),
    telegramChatId: null,
    preferencesJson: null,
    isSystemPrincipal: false,
    status: 'ACTIVE',
    ...overrides,
  };
}

describe('UserPreferencesBranding — L4 Preferences & Universal /auth/me Branding', () => {
  it('normalizes empty/malformed preferencesJson to canonical defaults', () => {
    expect(normalizeUserPreferences(null)).toEqual(DEFAULT_USER_PREFERENCES);
    expect(
      normalizeUserPreferences({
        locale: 'fr-FR',
        colorMode: 'neon',
        presetId: 'unknown-preset',
        tableDensity: 'huge',
        quietHoursEnabled: 'yes',
      }),
    ).toEqual(DEFAULT_USER_PREFERENCES);
  });

  it('merges L4 user preference updates and persists via repository', async () => {
    let storedPrefs: Record<string, unknown> = {
      locale: 'km-KH',
      colorMode: 'dark',
      presetId: 'cobalt-ledger',
      tableDensity: 'compact',
      quietHoursEnabled: false,
    };

    const repo = {
      findUserAccountById: vi.fn().mockImplementation(async () =>
        makeUserAccount({ preferencesJson: storedPrefs }),
      ),
      updateUserPreferences: vi
        .fn()
        .mockImplementation(
          async (_uid: string, next: Record<string, unknown>) => {
            storedPrefs = next;
            return next;
          },
        ),
    } as unknown as IAuthRbacRepository;

    const service = new UserPreferencesBrandingService(repo);
    const initial = await service.getUserPreferences(USER_ID);
    expect(initial.locale).toBe('km-KH');
    expect(initial.colorMode).toBe('dark');

    const updated = await service.updateUserPreferences(USER_ID, {
      presetId: null,
      quietHoursEnabled: true,
    });
    expect(updated).toEqual({
      locale: 'km-KH',
      colorMode: 'dark',
      presetId: null,
      tableDensity: 'compact',
      quietHoursEnabled: true,
    });
    expect(repo.updateUserPreferences).toHaveBeenCalledWith(USER_ID, updated);
  });

  it('rejects inactive users when reading or updating preferences', async () => {
    const repo = {
      findUserAccountById: vi
        .fn()
        .mockResolvedValue(makeUserAccount({ status: 'SUSPENDED' })),
    } as unknown as IAuthRbacRepository;
    const service = new UserPreferencesBrandingService(repo);

    await expect(service.getUserPreferences(USER_ID)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      service.updateUserPreferences(USER_ID, { locale: 'km-KH' }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('validates userPreferencesSchema strictly and rejects unknown keys or invalid enums', () => {
    expect(
      userPreferencesSchema.safeParse({
        locale: 'km-KH',
        colorMode: 'dark',
        presetId: 'nordic-pine',
        tableDensity: 'compact',
        quietHoursEnabled: true,
      }).success,
    ).toBe(true);

    expect(userPreferencesSchema.safeParse({ presetId: null }).success).toBe(
      true,
    );
    expect(userPreferencesSchema.safeParse({ locale: 'ja-JP' }).success).toBe(
      false,
    );
    expect(
      userPreferencesSchema.safeParse({ injectedKey: true }).success,
    ).toBe(false);
  });

  it('hydrates universal tenantBranding with asset proxy URLs and WCAG AA tokens for all roles', async () => {
    const tenantSummary: TenantBrandingSummaryRecord = {
      tenantId: TENANT_ID,
      companyName: 'JL Enterprise Co., Ltd.',
      khmerName: 'សិប្បកម្ម ជេអិល',
      brandingJson: {
        primaryHex: '#1D5E4C',
        defaultPreset: 'nordic-pine',
        defaultColorMode: 'light',
        lockThemePreset: true,
        allowUserColorMode: false,
        logoObjectKey: `tenants/${TENANT_ID}/branding/logo-1700000000000.png`,
        stampObjectKey: `tenants/${TENANT_ID}/branding/stamp-1700000000000.png`,
      },
    };

    const repo = {
      findTenantBrandingById: vi.fn().mockResolvedValue(tenantSummary),
    } as unknown as IAuthRbacRepository;

    const service = new UserPreferencesBrandingService(repo);
    const hydrated = await service.resolveTenantBranding(TENANT_ID);

    const expectedCheck = validateTenantBranding({
      primaryHex: '#1D5E4C',
      defaultPreset: 'nordic-pine',
    });

    expect(hydrated).toEqual({
      companyName: 'JL Enterprise Co., Ltd.',
      khmerName: 'សិប្បកម្ម ជេអិល',
      primaryHex: '#1D5E4C',
      defaultPreset: 'nordic-pine',
      defaultColorMode: 'light',
      lockThemePreset: true,
      allowUserColorMode: false,
      logoUrl: TENANT_LOGO_ASSET_URL,
      stampUrl: TENANT_STAMP_ASSET_URL,
      tokens: expectedCheck.tokens,
    });
  });

  it('returns clean defaults and null URLs/tokens when tenant brandingJson is unset', () => {
    const hydrated = buildTenantBrandingHydration({
      tenantId: TENANT_ID,
      companyName: 'Clean SME',
      khmerName: 'ក្រុមហ៊ុនស្អាត',
      brandingJson: null,
    });

    expect(hydrated).toEqual({
      companyName: 'Clean SME',
      khmerName: 'ក្រុមហ៊ុនស្អាត',
      primaryHex: null,
      defaultPreset: DEFAULT_V4_PRESET_ID,
      defaultColorMode: 'system',
      lockThemePreset: false,
      allowUserColorMode: true,
      logoUrl: null,
      stampUrl: null,
      tokens: null,
    });
  });

  it('wires GET/PUT /auth/preferences cleanly through AuthIamController with strict Zod rejection', async () => {
    const getUserPreferences = vi
      .fn()
      .mockResolvedValue(DEFAULT_USER_PREFERENCES);
    const updateUserPreferences = vi.fn().mockResolvedValue({
      ...DEFAULT_USER_PREFERENCES,
      locale: 'km-KH',
    });
    const controller = new AuthIamController(
      {
        getUserPreferences,
        updateUserPreferences,
      } as unknown as AuthIamService,
      {} as LeanNestAuthRtrService,
    );

    const actor = {
      userId: USER_ID,
      email: 'employee@jl.kh',
      tenantId: TENANT_ID,
      sessionId: '33333333-3333-4333-8333-333333333333',
      tokenVersion: 1,
      roleKeys: ['EMPLOYEE'],
    };

    const got = await controller.getPreferences(actor);
    expect(got).toEqual(DEFAULT_USER_PREFERENCES);

    const updated = await controller.updatePreferences(actor, {
      locale: 'km-KH',
    });
    expect(updated.locale).toBe('km-KH');
    expect(updateUserPreferences).toHaveBeenCalledWith(USER_ID, {
      locale: 'km-KH',
    });

    await expect(
      controller.updatePreferences(actor, { locale: 'invalid-locale' }),
    ).rejects.toThrow(BadRequestException);
  });
});
