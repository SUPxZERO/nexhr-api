import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../../common/decorators';
import {
  R2StorageService,
  assertTenantKeyPrefix,
} from '../../../core/storage/r2-storage.service';
import type {
  BranchRecord,
  ICoreHrRepository,
  TenantOverrideSprawlRecord,
  TenantRecord,
} from '../data-access/interfaces/core-hr.repository.interface';
import type { CoreHrService } from '../services/core-hr.service';
import {
  MAX_TENANT_BRAND_ASSET_BYTES,
  TENANT_LOGO_ASSET_URL,
  TENANT_STAMP_ASSET_URL,
  TenantBrandingConfigService,
  enrichTenantRecord,
} from '../services/sub-modules/tenant-branding-config.service';
import { BranchesController } from './branches.controller';
import {
  tenantBrandingSchema,
  updateBranchConfigSchema,
} from './dto/tenant-branch-config.dto';
import { TenantsController } from './tenants.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT_ID = '99999999-9999-4999-8999-999999999999';
const BRANCH_A = '22222222-2222-4222-8222-222222222221';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
]);
const VALID_WEBP_BYTES = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  0x56, 0x50, 0x38, 0x20,
]);

function makeTenant(overrides: Partial<TenantRecord> = {}): TenantRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    tenantId: TENANT_ID,
    companyName: 'JL Enterprise Co., Ltd.',
    khmerName: 'សិប្បកម្ម ជេអិល',
    taxId: 'K001-901234567',
    domainSlug: 'jl-enterprise',
    status: 'ACTIVE',
    defaultCurrency: 'USD',
    retentionPolicyJson: null,
    brandingJson: {
      primaryHex: '#1D5E4C',
      defaultPreset: 'nordic-pine',
      defaultColorMode: 'system',
      lockThemePreset: false,
      allowUserColorMode: true,
      letterheadMeta: {
        addressEn: 'Street 271, Phnom Penh',
        addressKh: 'ផ្លូវ ២៧១ ភ្នំពេញ',
        phone: '+855 23 111 222',
      },
    },
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeBranch(overrides: Partial<BranchRecord> = {}): BranchRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    branchId: BRANCH_A,
    tenantId: TENANT_ID,
    branchName: 'Prek Pnov Factory',
    isPilot: true,
    radiusMeters: 150,
    deviceIps: [],
    configJson: null,
    latitude: 11.5564,
    longitude: 104.9282,
    geofencePolygon: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildMockHarness(
  initialTenant?: TenantRecord,
  initialBranch?: BranchRecord,
) {
  let tenantState = initialTenant ?? makeTenant();
  let branchState = initialBranch ?? makeBranch();
  const objectStore = new Map<string, Buffer>();

  const repository = {
    findTenantById: vi.fn().mockImplementation(async () => tenantState),
    updateTenant: vi
      .fn()
      .mockImplementation(
        async (_tid: string, input: { brandingJson?: unknown }) => {
          tenantState = {
            ...tenantState,
            brandingJson: input.brandingJson ?? null,
          };
          return tenantState;
        },
      ),
    findBranchById: vi
      .fn()
      .mockImplementation(async (_tid: string, id: string) =>
        id === branchState.branchId ? branchState : null,
      ),
    updateBranchConfig: vi
      .fn()
      .mockImplementation(
        async (
          _tid: string,
          _bid: string,
          configJson: Record<string, unknown> | null,
        ) => {
          branchState = { ...branchState, configJson };
          return branchState;
        },
      ),
    getTenantOverrideSprawl: vi.fn().mockResolvedValue({
      totalBranches: 3,
      branchesWithOverrides: 1,
      totalDepartments: 6,
      departmentsWithOverrides: 2,
      policyOverrideCount: 4,
      branchHolidayOverrideCount: 2,
    } satisfies TenantOverrideSprawlRecord),
    writeAuditLog: vi.fn().mockResolvedValue('audit-brand-1'),
  } as unknown as ICoreHrRepository;

  const r2Storage = {
    assertTenantKeyPrefix: vi.fn((tid: string, key: string) =>
      assertTenantKeyPrefix(tid, key),
    ),
    putObject: vi
      .fn()
      .mockImplementation(
        async (key: string, buf: Buffer, contentType: string, tid?: string) => {
          const safeKey = tid ? assertTenantKeyPrefix(tid, key) : key;
          objectStore.set(safeKey, buf);
          return {
            key: safeKey,
            storage: 'local-fallback' as const,
            size: buf.byteLength,
            contentType,
          };
        },
      ),
    getObject: vi.fn().mockImplementation(async (key: string, tid?: string) => {
      const safeKey = tid ? assertTenantKeyPrefix(tid, key) : key;
      const found = objectStore.get(safeKey);
      if (!found) {
        throw new Error('ENOENT');
      }
      return found;
    }),
  } as unknown as R2StorageService;

  const service = new TenantBrandingConfigService(repository, r2Storage);
  return {
    service,
    repository,
    r2Storage,
    objectStore,
    getTenant: () => tenantState,
    getBranch: () => branchState,
  };
}

describe('TenantBrandingConfig — Branding v2, Logo/Stamp R2 Assets, L2 Branch Config & Sprawl', () => {
  it('validates v2 tenantBrandingSchema fields and enriches tenant with logoUrl, stampUrl & WCAG tokens', () => {
    const parsed = tenantBrandingSchema.safeParse({
      primaryHex: '#1D5E4C',
      defaultPreset: 'nordic-pine',
      defaultColorMode: 'light',
      lockThemePreset: true,
      allowUserColorMode: true,
      logoObjectKey: `tenants/${TENANT_ID}/branding/logo-1.png`,
      stampObjectKey: `tenants/${TENANT_ID}/branding/stamp-1.png`,
      letterheadMeta: {
        addressEn: 'Phnom Penh',
        nssfEnterpriseId: 'NSSF-001',
      },
    });
    expect(parsed.success).toBe(true);

    const enriched = enrichTenantRecord(
      makeTenant({
        brandingJson: {
          primaryHex: '#1D5E4C',
          defaultPreset: 'nordic-pine',
          logoObjectKey: `tenants/${TENANT_ID}/branding/logo-1.png`,
          stampObjectKey: `tenants/${TENANT_ID}/branding/stamp-1.png`,
        },
      }),
    );

    expect(enriched.logoUrl).toBe(TENANT_LOGO_ASSET_URL);
    expect(enriched.stampUrl).toBe(TENANT_STAMP_ASSET_URL);
    expect(enriched.tokens?.primary).toBe('#1D5E4C');
    expect(enriched.tokens?.primaryDark).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('uploads valid PNG logo & WebP stamp into tenant-prefixed R2 key, persists brandingJson, logs WORM, and streams via proxy', async () => {
    const { service, repository, getTenant } = buildMockHarness();

    const logoRes = await service.uploadTenantAsset(
      TENANT_ID,
      'logo',
      {
        buffer: VALID_PNG_BYTES,
        mimetype: 'image/png',
        originalname: 'logo.png',
      },
      ACTOR_ID,
    );
    expect(logoRes.objectKey).toMatch(
      new RegExp(`^tenants/${TENANT_ID}/branding/logo-\\d+\\.png$`),
    );
    expect(logoRes.url).toBe(TENANT_LOGO_ASSET_URL);
    expect(logoRes.contentType).toBe('image/png');
    expect(logoRes.sizeBytes).toBe(VALID_PNG_BYTES.byteLength);
    expect(repository.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'TENANT_BRAND_ASSET_UPLOADED',
        entityType: 'Tenant',
      }),
    );

    const stampRes = await service.uploadTenantAsset(
      TENANT_ID,
      'stamp',
      {
        buffer: VALID_WEBP_BYTES,
        mimetype: 'image/webp',
        originalname: 'stamp.webp',
      },
      ACTOR_ID,
    );
    expect(stampRes.url).toBe(TENANT_STAMP_ASSET_URL);
    expect(
      (getTenant().brandingJson as Record<string, unknown>).logoObjectKey,
    ).toBe(logoRes.objectKey);
    expect(
      (getTenant().brandingJson as Record<string, unknown>).stampObjectKey,
    ).toBe(stampRes.objectKey);

    const streamed = await service.getTenantAsset(TENANT_ID, 'logo');
    expect(streamed.contentType).toBe('image/png');
    expect(streamed.buffer.equals(VALID_PNG_BYTES)).toBe(true);
    expect(streamed.etag).toMatch(/^"[a-f0-9]{32}"$/);
  });

  it('rejects SVG uploads, spoofed SVG-as-PNG, >2MB files, invalid kind, and cross-tenant proxy keys', async () => {
    const { service } = buildMockHarness();

    await expect(
      service.uploadTenantAsset(
        TENANT_ID,
        'logo',
        {
          buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
          mimetype: 'image/svg+xml',
        },
        ACTOR_ID,
      ),
    ).rejects.toThrow(UnsupportedMediaTypeException);

    await expect(
      service.uploadTenantAsset(
        TENANT_ID,
        'logo',
        {
          buffer: Buffer.from('<svg><script>alert(1)</script></svg>'),
          mimetype: 'image/png',
        },
        ACTOR_ID,
      ),
    ).rejects.toThrow(UnsupportedMediaTypeException);

    const oversized = Buffer.alloc(MAX_TENANT_BRAND_ASSET_BYTES + 1, 0x00);
    VALID_PNG_BYTES.copy(oversized, 0);
    await expect(
      service.uploadTenantAsset(
        TENANT_ID,
        'stamp',
        { buffer: oversized, mimetype: 'image/png' },
        ACTOR_ID,
      ),
    ).rejects.toThrow(PayloadTooLargeException);

    await expect(
      service.uploadTenantAsset(
        TENANT_ID,
        'favicon',
        { buffer: VALID_PNG_BYTES, mimetype: 'image/png' },
        ACTOR_ID,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(service.getTenantAsset(TENANT_ID, 'logo')).rejects.toThrow(
      NotFoundException,
    );

    const crossTenantHarness = buildMockHarness(
      makeTenant({
        brandingJson: {
          logoObjectKey: `tenants/${OTHER_TENANT_ID}/branding/logo-1.png`,
        },
      }),
    );
    await expect(
      crossTenantHarness.service.getTenantAsset(TENANT_ID, 'logo'),
    ).rejects.toThrow(NotFoundException);
  });

  it('computes L2 sparse-delta Branch Config provenance (COMPANY vs BRANCH), updates selectively, and resets cleanly', async () => {
    const { service, getBranch } = buildMockHarness();

    const baseline = await service.getBranchConfig(TENANT_ID, BRANCH_A);
    expect(baseline.overrideCount).toBe(0);
    expect(baseline.items).toHaveLength(7);
    expect(
      baseline.items.every((i) => i.source === 'COMPANY' && !i.isOverridden),
    ).toBe(true);
    expect(baseline.items.find((i) => i.field === 'addressEn')).toMatchObject({
      value: 'Street 271, Phnom Penh',
      inheritedValue: 'Street 271, Phnom Penh',
      source: 'COMPANY',
      isOverridden: false,
    });
    expect(
      baseline.items.find((i) => i.field === 'gracePeriodMinutes'),
    ).toMatchObject({
      value: 15,
      inheritedValue: 15,
      source: 'COMPANY',
      isOverridden: false,
    });

    const updated = await service.updateBranchConfig(
      TENANT_ID,
      BRANCH_A,
      {
        letterheadSuffixEn: 'Prek Pnov Factory',
        gracePeriodMinutes: 10,
        addressEn: null,
      },
      ACTOR_ID,
    );
    expect(updated.overrideCount).toBe(2);
    expect(getBranch().configJson).toEqual({
      letterheadSuffixEn: 'Prek Pnov Factory',
      gracePeriodMinutes: 10,
    });
    expect(
      updated.items.find((i) => i.field === 'gracePeriodMinutes'),
    ).toEqual({
      field: 'gracePeriodMinutes',
      value: 10,
      source: 'BRANCH',
      isOverridden: true,
      inheritedValue: 15,
    });
    expect(updated.items.find((i) => i.field === 'addressEn')?.source).toBe(
      'COMPANY',
    );

    const reset = await service.resetBranchConfig(
      TENANT_ID,
      BRANCH_A,
      ACTOR_ID,
    );
    expect(reset.overrideCount).toBe(0);
    expect(getBranch().configJson).toBeNull();
    expect(
      reset.items.every((i) => i.source === 'COMPANY' && !i.isOverridden),
    ).toBe(true);
  });

  it('enforces branch scope on BranchesController L2 config routes and streams Cache-Control/ETag/304 on TenantsController proxy', async () => {
    const { service } = buildMockHarness();
    const coreHrMock = {
      getBranchConfig: vi.fn((tid: string, bid: string) =>
        service.getBranchConfig(tid, bid),
      ),
      updateBranchConfig: vi.fn(
        (tid: string, bid: string, dto: unknown, actor: string) =>
          service.updateBranchConfig(tid, bid, dto as never, actor),
      ),
      resetBranchConfig: vi.fn((tid: string, bid: string, actor: string) =>
        service.resetBranchConfig(tid, bid, actor),
      ),
      getTenantAsset: vi.fn((tid: string, kind: string) =>
        service.getTenantAsset(tid, kind),
      ),
      getOverrideSprawl: vi.fn((tid: string) => service.getOverrideSprawl(tid)),
    } as unknown as CoreHrService;

    const actor: AuthenticatedUser = {
      userId: ACTOR_ID,
      email: 'mgr@jl.kh',
      tenantId: TENANT_ID,
      sessionId: '66666666-6666-4666-8666-666666666666',
      tokenVersion: 1,
      roleKeys: ['BRANCH_MANAGER'],
    };

    const branchesCtrl = new BranchesController(coreHrMock);
    const branchAReq = {
      rbacContext: {
        effectiveScope: 'BRANCH' as const,
        actorUserId: ACTOR_ID,
        actorBranchId: BRANCH_A,
      },
    };

    const ownConfig = await branchesCtrl.getBranchConfig(
      TENANT_ID,
      actor,
      branchAReq,
      BRANCH_A,
    );
    expect(ownConfig.branchId).toBe(BRANCH_A);

    expect(() =>
      branchesCtrl.getBranchConfig(TENANT_ID, actor, branchAReq, BRANCH_B),
    ).toThrow(ForbiddenException);

    expect(
      updateBranchConfigSchema.safeParse({ gracePeriodMinutes: 999 }).success,
    ).toBe(false);

    await service.uploadTenantAsset(
      TENANT_ID,
      'logo',
      { buffer: VALID_PNG_BYTES, mimetype: 'image/png' },
      ACTOR_ID,
    );
    const tenantsCtrl = new TenantsController(coreHrMock);
    const headers: Record<string, string> = {};
    let statusCode = 0;
    let sentBuf: Buffer | undefined;
    const mockRes = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      setHeader(name: string, value: string) {
        headers[name] = value;
      },
      send(body?: Buffer) {
        sentBuf = body;
      },
    };

    await tenantsCtrl.getCurrentTenantAsset(TENANT_ID, 'logo', {}, mockRes);
    expect(statusCode).toBe(200);
    expect(headers['Cache-Control']).toBe('private, max-age=3600');
    expect(headers['Content-Type']).toBe('image/png');
    expect(headers.ETag).toMatch(/^"[a-f0-9]{32}"$/);
    expect(sentBuf?.equals(VALID_PNG_BYTES)).toBe(true);

    sentBuf = undefined;
    await tenantsCtrl.getCurrentTenantAsset(
      TENANT_ID,
      'logo',
      { headers: { 'if-none-match': headers.ETag } },
      mockRes,
    );
    expect(statusCode).toBe(304);
    expect(sentBuf).toBeUndefined();

    const sprawl = await tenantsCtrl.getCurrentTenantOverrideSprawl(TENANT_ID);
    expect(sprawl).toEqual({
      totalBranches: 3,
      branchesWithOverrides: 1,
      totalDepartments: 6,
      departmentsWithOverrides: 2,
      policyOverrideCount: 4,
      branchHolidayOverrideCount: 2,
    });
  });
});
