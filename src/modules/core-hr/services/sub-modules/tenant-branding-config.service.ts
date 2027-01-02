import { createHash } from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { assertNoPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import { isValidUuid } from '../../../../common/utils/uuid.util';
import {
  R2StorageService,
  assertMagicBytesMatchContentType,
} from '../../../../core/storage/r2-storage.service';
import {
  CORE_HR_REPOSITORY,
  type ICoreHrRepository,
  type TenantOverrideSprawlRecord,
  type TenantRecord,
} from '../../data-access/interfaces/core-hr.repository.interface';
import {
  ALLOWED_IMAGE_MIME_TO_EXT,
  BRANCH_CONFIG_FIELDS,
  BRAND_CONTROL_CHAR_RE,
  MAX_TENANT_BRAND_ASSET_BYTES,
  TENANT_LOGO_ASSET_URL,
  TENANT_STAMP_ASSET_URL,
  assertValidAssetKind,
  enrichTenantRecord,
  inferMimeFromObjectKey,
  isPlainBrandRecord,
  looksLikeActiveMarkup,
  readOptionalTrimmedString,
  resolveBranchConfigProvenance,
  type BranchConfigPatchInput,
  type BranchConfigProvenanceView,
  type EnrichedTenantRecord,
  type TenantAssetStreamResult,
  type TenantAssetUploadResult,
  type UploadedBrandAssetFile,
} from './tenant-branding-config.util';

export * from './tenant-branding-config.util';

/**
 * Layer 3 sub-module managing Tenant Branding v2 assets (R2 Logo/Stamp upload & proxy),
 * L2 Sparse-Delta Branch Config provenance & reset, and Override Sprawl (`PLT-07`).
 */
@Injectable()
export class TenantBrandingConfigService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
    @Optional()
    private readonly r2Storage?: R2StorageService,
  ) {}

  enrichTenant(tenant: TenantRecord): EnrichedTenantRecord {
    return enrichTenantRecord(tenant);
  }

  async uploadTenantAsset(
    tenantId: string,
    rawKind: string,
    file: UploadedBrandAssetFile | undefined,
    actorUserId?: string,
  ): Promise<TenantAssetUploadResult> {
    const kind = assertValidAssetKind(rawKind);
    if (!this.r2Storage) {
      throw new BadRequestException('Object storage service is unavailable.');
    }

    if (
      !file ||
      !Buffer.isBuffer(file.buffer) ||
      file.buffer.byteLength === 0
    ) {
      throw new BadRequestException(
        'A non-empty PNG, JPEG, or WebP image file is required.',
      );
    }

    if (file.buffer.byteLength > MAX_TENANT_BRAND_ASSET_BYTES) {
      throw new PayloadTooLargeException(
        `Brand ${kind} exceeds maximum allowed size of 2 MB.`,
      );
    }

    const baseMime = (file.mimetype ?? '').split(';')[0].trim().toLowerCase();
    const ext = ALLOWED_IMAGE_MIME_TO_EXT[baseMime];
    if (!ext || looksLikeActiveMarkup(file.buffer)) {
      throw new UnsupportedMediaTypeException(
        `Unsupported media type "${file.mimetype || 'unknown'}": only raster PNG, JPEG, and WebP images are permitted (SVG/active types rejected).`,
      );
    }

    const normalizedMime = baseMime === 'image/jpg' ? 'image/jpeg' : baseMime;
    try {
      assertMagicBytesMatchContentType(file.buffer, normalizedMime);
    } catch (error) {
      throw new UnsupportedMediaTypeException(
        error instanceof Error
          ? error.message
          : 'Uploaded file signature does not match declared image MIME type.',
      );
    }

    const tenant = await this.repository.findTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }

    // Strictly tenant-prefixed key matching R2StorageService.assertTenantKeyPrefix
    const objectKey = `tenants/${tenantId}/branding/${kind}-${Date.now()}.${ext}`;
    const stored = await this.r2Storage.putObject(
      objectKey,
      file.buffer,
      normalizedMime,
      tenantId,
    );

    const existingBranding = isPlainBrandRecord(tenant.brandingJson)
      ? { ...tenant.brandingJson }
      : {};
    const fieldName = kind === 'logo' ? 'logoObjectKey' : 'stampObjectKey';
    const previousKey = readOptionalTrimmedString(existingBranding, fieldName);
    const nextBranding: Record<string, unknown> = {
      ...existingBranding,
      [fieldName]: stored.key,
    };

    await this.repository.updateTenant(tenantId, {
      brandingJson: nextBranding,
    });

    if (
      this.repository.writeAuditLog &&
      actorUserId &&
      isValidUuid(actorUserId)
    ) {
      await this.repository.writeAuditLog({
        tenantId,
        actorUserId,
        actorKind: 'HUMAN',
        action: 'TENANT_BRAND_ASSET_UPLOADED',
        entityType: 'Tenant',
        entityId: tenantId,
        summaryEn: `Uploaded tenant brand ${kind} asset (${normalizedMime}, ${stored.size} bytes)`,
        summaryKh: `បានផ្ទុកឡើងរូបភាព ${kind === 'logo' ? 'ឡូហ្គោ' : 'ត្រាក្រុមហ៊ុន'} របស់អង្គភាព`,
        beforeAfterJson: {
          kind,
          beforeObjectKey: previousKey,
          afterObjectKey: stored.key,
          contentType: normalizedMime,
          sizeBytes: stored.size,
        },
      });
    }

    return {
      objectKey: stored.key,
      url: kind === 'logo' ? TENANT_LOGO_ASSET_URL : TENANT_STAMP_ASSET_URL,
      contentType: normalizedMime,
      sizeBytes: stored.size,
    };
  }

  async getTenantAsset(
    tenantId: string,
    rawKind: string,
  ): Promise<TenantAssetStreamResult> {
    const kind = assertValidAssetKind(rawKind);
    if (!this.r2Storage) {
      throw new NotFoundException('Object storage service is unavailable.');
    }

    const tenant = await this.repository.findTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }

    const branding = isPlainBrandRecord(tenant.brandingJson)
      ? tenant.brandingJson
      : {};
    const fieldName = kind === 'logo' ? 'logoObjectKey' : 'stampObjectKey';
    const rawObjectKey = readOptionalTrimmedString(branding, fieldName);
    if (!rawObjectKey) {
      throw new NotFoundException(`Tenant brand ${kind} is not configured.`);
    }

    let safeKey: string;
    try {
      safeKey = this.r2Storage.assertTenantKeyPrefix(tenantId, rawObjectKey);
    } catch {
      throw new NotFoundException(
        `Tenant brand ${kind} asset key is invalid or outside tenant scope.`,
      );
    }

    let buffer: Buffer;
    try {
      buffer = await this.r2Storage.getObject(safeKey, tenantId);
    } catch {
      throw new NotFoundException(`Tenant brand ${kind} asset not found.`);
    }

    const contentType = inferMimeFromObjectKey(safeKey);
    const digest = createHash('sha256')
      .update(buffer)
      .digest('hex')
      .slice(0, 32);

    return {
      buffer,
      contentType,
      etag: `"${digest}"`,
    };
  }

  async getBranchConfig(
    tenantId: string,
    branchId: string,
  ): Promise<BranchConfigProvenanceView> {
    const [tenant, branch] = await Promise.all([
      this.repository.findTenantById(tenantId),
      this.repository.findBranchById(tenantId, branchId),
    ]);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    if (!branch) {
      throw new NotFoundException(`Branch ${branchId} not found`);
    }
    return resolveBranchConfigProvenance(tenant, branch);
  }

  async updateBranchConfig(
    tenantId: string,
    branchId: string,
    patch: BranchConfigPatchInput,
    actorUserId?: string,
  ): Promise<BranchConfigProvenanceView> {
    assertNoPrototypePollution(patch, 'branchConfig');
    const [tenant, existing] = await Promise.all([
      this.repository.findTenantById(tenantId),
      this.repository.findBranchById(tenantId, branchId),
    ]);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    if (!existing) {
      throw new NotFoundException(`Branch ${branchId} not found`);
    }

    // Build strict sparse-delta configJson (omitting null/blank values so untouched keys inherit Company)
    const sparse: Record<string, string | number> = {};
    for (const field of BRANCH_CONFIG_FIELDS) {
      const val = patch[field];
      if (val === undefined || val === null) {
        continue;
      }
      if (field === 'gracePeriodMinutes') {
        if (
          typeof val !== 'number' ||
          !Number.isInteger(val) ||
          val < 0 ||
          val > 120
        ) {
          throw new BadRequestException(
            'gracePeriodMinutes must be an integer between 0 and 120.',
          );
        }
        sparse[field] = val;
      } else {
        if (typeof val !== 'string' || BRAND_CONTROL_CHAR_RE.test(val)) {
          throw new BadRequestException(
            `${field} must be a valid string without control characters.`,
          );
        }
        const trimmed = val.trim();
        if (trimmed.length > 0) {
          sparse[field] = trimmed;
        }
      }
    }

    const nextConfigJson = Object.keys(sparse).length > 0 ? sparse : null;
    const updated = this.repository.updateBranchConfig
      ? await this.repository.updateBranchConfig(
          tenantId,
          branchId,
          nextConfigJson,
        )
      : { ...existing, configJson: nextConfigJson };

    if (
      this.repository.writeAuditLog &&
      actorUserId &&
      isValidUuid(actorUserId)
    ) {
      await this.repository.writeAuditLog({
        tenantId,
        actorUserId,
        actorKind: 'HUMAN',
        action: 'BRANCH_CONFIG_UPDATED',
        entityType: 'Branch',
        entityId: branchId,
        summaryEn: `Updated L2 branch configuration overrides for ${updated.branchName}`,
        summaryKh: `បានធ្វើបច្ចុប្បន្នភាពការកំណត់កម្រិតសាខា ${updated.branchName}`,
        beforeAfterJson: {
          before: existing.configJson ?? null,
          after: nextConfigJson,
        },
      });
    }

    return resolveBranchConfigProvenance(tenant, updated);
  }

  async resetBranchConfig(
    tenantId: string,
    branchId: string,
    actorUserId?: string,
  ): Promise<BranchConfigProvenanceView> {
    const [tenant, existing] = await Promise.all([
      this.repository.findTenantById(tenantId),
      this.repository.findBranchById(tenantId, branchId),
    ]);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    if (!existing) {
      throw new NotFoundException(`Branch ${branchId} not found`);
    }

    const updated = this.repository.updateBranchConfig
      ? await this.repository.updateBranchConfig(tenantId, branchId, null)
      : { ...existing, configJson: null };

    if (
      this.repository.writeAuditLog &&
      actorUserId &&
      isValidUuid(actorUserId)
    ) {
      await this.repository.writeAuditLog({
        tenantId,
        actorUserId,
        actorKind: 'HUMAN',
        action: 'BRANCH_CONFIG_RESET',
        entityType: 'Branch',
        entityId: branchId,
        summaryEn: `Reset L2 branch configuration overrides to inherited company defaults for ${updated.branchName}`,
        summaryKh: `បានកំណត់ការកំណត់សាខា ${updated.branchName} ត្រឡប់ទៅតាមលំនាំដើមក្រុមហ៊ុន`,
        beforeAfterJson: {
          before: existing.configJson ?? null,
          after: null,
        },
      });
    }

    return resolveBranchConfigProvenance(tenant, updated);
  }

  async getOverrideSprawl(
    tenantId: string,
  ): Promise<TenantOverrideSprawlRecord> {
    const tenant = await this.repository.findTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    if (this.repository.getTenantOverrideSprawl) {
      return this.repository.getTenantOverrideSprawl(tenantId);
    }
    return {
      totalBranches: 0,
      branchesWithOverrides: 0,
      totalDepartments: 0,
      departmentsWithOverrides: 0,
      policyOverrideCount: 0,
      branchHolidayOverrideCount: 0,
    };
  }
}
