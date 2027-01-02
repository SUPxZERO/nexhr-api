import { BadRequestException } from '@nestjs/common';
import {
  DEFAULT_V4_PRESET_ID,
  deriveBrandTokenBundle,
  isV4ThemePresetId,
  validateTenantBranding,
  type BrandTokenBundle,
  type V4ThemePresetId,
} from '../../../../common/utils/contrast-guard.util';
import type {
  BranchRecord,
  TenantRecord,
} from '../../data-access/interfaces/core-hr.repository.interface';

export const TENANT_BRAND_ASSET_KINDS = ['logo', 'stamp'] as const;
export type TenantBrandAssetKind = (typeof TENANT_BRAND_ASSET_KINDS)[number];

export const MAX_TENANT_BRAND_ASSET_BYTES = 2 * 1024 * 1024; // 2 MiB

const TENANT_BRAND_ASSET_BASE = [
  '',
  'api',
  'v1',
  'tenants',
  'current',
  'assets',
].join('/');
export const TENANT_LOGO_ASSET_URL = `${TENANT_BRAND_ASSET_BASE}/logo`;
export const TENANT_STAMP_ASSET_URL = `${TENANT_BRAND_ASSET_BASE}/stamp`;

export const BRANCH_CONFIG_FIELDS = [
  'letterheadSuffixEn',
  'letterheadSuffixKh',
  'addressEn',
  'addressKh',
  'phone',
  'gracePeriodMinutes',
  'localFallbackApproverRef',
] as const;

export type BranchConfigFieldKey = (typeof BRANCH_CONFIG_FIELDS)[number];
export type BranchConfigSource = 'COMPANY' | 'BRANCH';

export interface BranchConfigPatchInput {
  letterheadSuffixEn?: string | null;
  letterheadSuffixKh?: string | null;
  addressEn?: string | null;
  addressKh?: string | null;
  phone?: string | null;
  gracePeriodMinutes?: number | null;
  localFallbackApproverRef?: string | null;
}

export interface BranchConfigProvenanceItem {
  field: BranchConfigFieldKey;
  value: string | number | null;
  source: BranchConfigSource;
  isOverridden: boolean;
  inheritedValue: string | number | null;
}

export interface BranchConfigProvenanceView {
  branchId: string;
  branchName: string;
  overrideCount: number;
  items: BranchConfigProvenanceItem[];
}

export interface EnrichedTenantRecord extends TenantRecord {
  logoUrl: string | null;
  stampUrl: string | null;
  tokens: BrandTokenBundle | null;
}

export interface UploadedBrandAssetFile {
  buffer: Buffer;
  mimetype: string;
  originalname?: string;
  size?: number;
}

export interface TenantAssetUploadResult {
  objectKey: string;
  url: string;
  contentType: string;
  sizeBytes: number;
}

export interface TenantAssetStreamResult {
  buffer: Buffer;
  contentType: string;
  etag: string;
}

export const ALLOWED_IMAGE_MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
};

const EXT_TO_IMAGE_MIME: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

const DEFAULT_COMPANY_GRACE_MINUTES = 15;
// eslint-disable-next-line no-control-regex
export const BRAND_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

export function isPlainBrandRecord(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readOptionalTrimmedString(
  record: Record<string, unknown> | null | undefined,
  key: string,
): string | null {
  if (!record) return null;
  const raw = record[key];
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function readOptionalGraceMinutes(
  record: Record<string, unknown> | null | undefined,
  key: string,
): number | null {
  if (!record) return null;
  const raw = record[key];
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  if (raw < 0 || raw > 120) return null;
  return raw;
}

export function looksLikeActiveMarkup(buffer: Buffer): boolean {
  const head = buffer
    .subarray(0, Math.min(buffer.byteLength, 512))
    .toString('utf8')
    .trimStart()
    .toLowerCase();
  return (
    head.startsWith('<svg') ||
    head.startsWith('<?xml') ||
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.includes('<svg')
  );
}

export function inferMimeFromObjectKey(objectKey: string): string {
  const lastDot = objectKey.lastIndexOf('.');
  if (lastDot < 0) return 'application/octet-stream';
  const ext = objectKey.slice(lastDot + 1).toLowerCase();
  return EXT_TO_IMAGE_MIME[ext] ?? 'application/octet-stream';
}

export function assertValidAssetKind(kind: string): TenantBrandAssetKind {
  const normalized = typeof kind === 'string' ? kind.trim().toLowerCase() : '';
  if (normalized !== 'logo' && normalized !== 'stamp') {
    throw new BadRequestException(
      'Invalid asset kind: must be "logo" or "stamp".',
    );
  }
  return normalized;
}

/**
 * Pure helper enriching a TenantRecord with resolved `logoUrl`, `stampUrl`,
 * and derived WCAG 2.1 AA `BrandTokenBundle`.
 */
export function enrichTenantRecord(tenant: TenantRecord): EnrichedTenantRecord {
  const branding = isPlainBrandRecord(tenant.brandingJson)
    ? tenant.brandingJson
    : {};
  const logoObjectKey = readOptionalTrimmedString(branding, 'logoObjectKey');
  const stampObjectKey = readOptionalTrimmedString(branding, 'stampObjectKey');
  const primaryHex = readOptionalTrimmedString(branding, 'primaryHex');
  const defaultPreset: V4ThemePresetId = isV4ThemePresetId(
    branding.defaultPreset,
  )
    ? branding.defaultPreset
    : DEFAULT_V4_PRESET_ID;

  let tokens: BrandTokenBundle | null = null;
  if (primaryHex) {
    const check = validateTenantBranding({
      primaryHex,
      defaultPreset,
    });
    if (check.valid && check.tokens) {
      tokens = check.tokens;
    } else if (check.suggestedPrimaryHex) {
      tokens = deriveBrandTokenBundle(check.suggestedPrimaryHex, defaultPreset);
    }
  }

  return {
    ...tenant,
    logoUrl: logoObjectKey ? TENANT_LOGO_ASSET_URL : null,
    stampUrl: stampObjectKey ? TENANT_STAMP_ASSET_URL : null,
    tokens,
  };
}

/**
 * Pure helper computing L2 Sparse-Delta Branch Config provenance against L1 Tenant defaults.
 */
export function resolveBranchConfigProvenance(
  tenant: TenantRecord,
  branch: BranchRecord,
): BranchConfigProvenanceView {
  const branding = isPlainBrandRecord(tenant.brandingJson)
    ? tenant.brandingJson
    : {};
  const letterheadMeta = isPlainBrandRecord(branding.letterheadMeta)
    ? branding.letterheadMeta
    : {};
  const retention = isPlainBrandRecord(tenant.retentionPolicyJson)
    ? tenant.retentionPolicyJson
    : {};
  const branchConfig = isPlainBrandRecord(branch.configJson)
    ? branch.configJson
    : {};

  const inheritedGrace =
    readOptionalGraceMinutes(retention, 'defaultGraceMinutes') ??
    DEFAULT_COMPANY_GRACE_MINUTES;

  const companyDefaults: Record<BranchConfigFieldKey, string | number | null> =
    {
      letterheadSuffixEn: null,
      letterheadSuffixKh: null,
      addressEn: readOptionalTrimmedString(letterheadMeta, 'addressEn'),
      addressKh: readOptionalTrimmedString(letterheadMeta, 'addressKh'),
      phone: readOptionalTrimmedString(letterheadMeta, 'phone'),
      gracePeriodMinutes: inheritedGrace,
      localFallbackApproverRef: null,
    };

  let overrideCount = 0;
  const items: BranchConfigProvenanceItem[] = BRANCH_CONFIG_FIELDS.map(
    (field) => {
      const inheritedValue = companyDefaults[field];
      const overrideValue =
        field === 'gracePeriodMinutes'
          ? readOptionalGraceMinutes(branchConfig, field)
          : readOptionalTrimmedString(branchConfig, field);

      if (overrideValue !== null) {
        overrideCount += 1;
        return {
          field,
          value: overrideValue,
          source: 'BRANCH',
          isOverridden: true,
          inheritedValue,
        };
      }

      return {
        field,
        value: inheritedValue,
        source: 'COMPANY',
        isOverridden: false,
        inheritedValue,
      };
    },
  );

  return {
    branchId: branch.branchId,
    branchName: branch.branchName,
    overrideCount,
    items,
  };
}
