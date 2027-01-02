import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { createUnitOfWork } from '../../../../common/types/unit-of-work';
import { ApprovalRegistryService } from '../../../../core/approvals';
import {
  ALLOWLISTED_MERGE_TOKENS,
  DOCUMENT_LAYOUT_PRESETS,
  TypstTemplateCompilerService,
  type DocumentTemplateConfig,
} from '../../../../core/typst';
import type { R2StorageService } from '../../../../core/storage/r2-storage.service';
import type {
  DocumentTemplateRecord,
  IDocumentTemplatesRepository,
} from '../../data-access/interfaces/document-templates.repository.interface';
import type { IDynamicConfigRepository } from '../../data-access/interfaces/dynamic-config.repository.interface';
import { DocumentTemplateService } from './document-template.service';
import { MetaConfigService } from './meta-config.service';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const BRANCH_ID = '00000000-0000-4000-8000-000000000010';
const ACTOR_ID = '00000000-0000-4000-8000-000000000099';
const ROLE_ID = '00000000-0000-4000-8000-000000000055';

const BASE_CONFIG: DocumentTemplateConfig = {
  paperSize: 'A4',
  logoPosition: 'left',
  languageMode: 'BILINGUAL',
  showBranchSuffix: true,
  showTaxNssfId: true,
  showEmployerNssf: true,
  showItemizedComponents: true,
  showYtdLeave: false,
  showMaskedBank: true,
  showVerificationQr: true,
  showDualCurrency: true,
  showCompanyStamp: true,
  signatureColumns: 2,
};

function createMockTemplatesRepo(): IDocumentTemplatesRepository {
  return {
    listActiveTemplates: vi.fn().mockResolvedValue([]),
    listTemplateVersions: vi.fn().mockResolvedValue([]),
    findActiveTemplate: vi.fn().mockResolvedValue(null),
    findTemplateByVersion: vi.fn().mockResolvedValue(null),
    createNextTemplateVersion: vi.fn(),
    branchExists: vi.fn().mockResolvedValue(true),
    loadTenantBrandContext: vi.fn().mockResolvedValue({
      tenantId: TENANT_ID,
      companyName: 'JL Enterprise Co., Ltd.',
      khmerName: 'សិប្បកម្ម ជេអិល',
      taxId: 'K008-902104512',
      nssfId: 'NSSF-PP-008412',
      address: '#45 St 271, Phnom Penh',
      phone: '+855 23 884 910',
      primaryHex: '#1D5E4C',
      logoObjectKey: `tenants/${TENANT_ID}/branding/logo.png`,
      stampObjectKey: null,
      branchId: null,
      branchName: null,
      branchSuffix: null,
    }),
  };
}

describe('DocumentTemplateService & RoleLayoutPreference Lock/Reset', () => {
  it('lists all 7 doc types (synthesizing Cambodia defaults for unseeded types) + mergeTokens + layoutPresets', async () => {
    const repo = createMockTemplatesRepo();
    const compiler = new TypstTemplateCompilerService({
      execFileFn: vi.fn().mockRejectedValue(new Error('ENOENT')),
    });
    const service = new DocumentTemplateService(repo, compiler);

    const res = await service.listActiveTemplates(TENANT_ID);
    expect(res.templates).toHaveLength(7);
    expect(res.mergeTokens).toEqual(ALLOWLISTED_MERGE_TOKENS);
    expect(res.layoutPresets).toEqual(DOCUMENT_LAYOUT_PRESETS);
    expect(res.templates.every((t) => t.source === 'COMPANY')).toBe(true);
  });

  it('publishes next append-only version, blocks CWE-94 Typst directives, unknown tokens, and low-contrast accentHex', async () => {
    const repo = createMockTemplatesRepo();
    const compiler = new TypstTemplateCompilerService({
      execFileFn: vi.fn().mockRejectedValue(new Error('ENOENT')),
    });
    const registry = new ApprovalRegistryService();
    const service = new DocumentTemplateService(repo, compiler, undefined, registry);
    service.onModuleInit();

    expect(registry.getMutationExecutor('core-hr.templates.update')).toBeDefined();

    // CWE-94 directive rejected
    await expect(
      service.publishNextVersion(
        TENANT_ID,
        'OFFER_LETTER',
        {
          layoutPreset: 'CAMBODIA_OFFICIAL',
          nameEn: 'Offer',
          nameKh: 'លិខិត',
          configJson: BASE_CONFIG,
          bodyBlocksJson: [
            {
              headingEn: 'Hack',
              headingKh: 'សាក',
              bodyEn: 'Hello #read("/etc/passwd")',
              bodyKh: 'សួស្តី',
              enabled: true,
            },
          ],
        },
        ACTOR_ID,
      ),
    ).rejects.toThrow(BadRequestException);

    // Unknown merge token rejected
    await expect(
      service.publishNextVersion(
        TENANT_ID,
        'OFFER_LETTER',
        {
          layoutPreset: 'CAMBODIA_OFFICIAL',
          nameEn: 'Offer',
          nameKh: 'លិខិត',
          configJson: BASE_CONFIG,
          bodyBlocksJson: [
            {
              headingEn: 'Bad Token',
              headingKh: 'សាក',
              bodyEn: 'Secret {{system.dbPassword}}',
              bodyKh: 'សួស្តី',
              enabled: true,
            },
          ],
        },
        ACTOR_ID,
      ),
    ).rejects.toThrow(BadRequestException);

    // Low-contrast accentHex rejected
    await expect(
      service.publishNextVersion(
        TENANT_ID,
        'PAYSLIP',
        {
          layoutPreset: 'MODERN_EDITORIAL',
          nameEn: 'Payslip',
          nameKh: 'ប័ណ្ណប្រាក់ខែ',
          configJson: { ...BASE_CONFIG, accentHex: '#FACC15' },
        },
        ACTOR_ID,
      ),
    ).rejects.toThrow(BadRequestException);

    // Valid publish creates append-only version
    const published: DocumentTemplateRecord = {
      templateId: 'tpl-2',
      tenantId: TENANT_ID,
      branchId: BRANCH_ID,
      docType: 'CONTRACT_UDC',
      layoutPreset: 'MODERN_EDITORIAL',
      nameEn: 'JL UDC Contract',
      nameKh: 'កិច្ចសន្យា UDC',
      configJson: { ...BASE_CONFIG, accentHex: '#1D5E4C' },
      bodyBlocksJson: [
        {
          headingEn: 'Compensation',
          headingKh: 'ប្រាក់បៀវត្ស',
          bodyEn: '{{employee.fullNameEn}} earns {{contract.baseSalaryUsd}}',
          bodyKh: '{{employee.fullNameKh}} ទទួល {{contract.baseSalaryUsd}}',
          enabled: true,
        },
      ],
      isDefault: true,
      isActive: true,
      version: 2,
      updatedByUserId: ACTOR_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
      source: 'BRANCH',
    };
    vi.mocked(repo.createNextTemplateVersion).mockResolvedValueOnce(published);

    const out = await service.publishNextVersion(
      TENANT_ID,
      'CONTRACT_UDC',
      {
        branchId: BRANCH_ID,
        layoutPreset: 'MODERN_EDITORIAL',
        nameEn: 'JL UDC Contract',
        nameKh: 'កិច្ចសន្យា UDC',
        configJson: { ...BASE_CONFIG, accentHex: '#1D5E4C' },
        bodyBlocksJson: [...published.bodyBlocksJson!],
      },
      ACTOR_ID,
    );
    expect(out.version).toBe(2);
    expect(out.source).toBe('BRANCH');
    expect(repo.createNextTemplateVersion).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({
        docType: 'CONTRACT_UDC',
        branchId: BRANCH_ID,
        auditAction: 'DOCUMENT_TEMPLATE_PUBLISHED',
      }),
      undefined,
    );

    // Pattern B executor commits inside uow
    const uow = createUnitOfWork(TENANT_ID, {});
    vi.mocked(repo.createNextTemplateVersion).mockResolvedValueOnce(published);
    const execRes = await registry
      .requireMutationExecutor('core-hr.templates.update')
      .execute(uow, TENANT_ID, {
        entityId: 'CONTRACT_UDC',
        payload: {
          layoutPreset: 'MODERN_EDITORIAL',
          nameEn: 'JL UDC Contract',
          nameKh: 'កិច្ចសន្យា UDC',
          configJson: BASE_CONFIG,
        },
        actorUserId: ACTOR_ID,
        approverUserId: 'approver-1',
        changeRequestId: 'cr-1',
      });
    expect(execRes.entityId).toBe('tpl-2');
    expect(vi.mocked(repo.createNextTemplateVersion).mock.calls[1][2]).toBe(uow);
  });

  it('resets to Cambodia Official Standard and restores historical versions as new append-only versions', async () => {
    const repo = createMockTemplatesRepo();
    const compiler = new TypstTemplateCompilerService({
      execFileFn: vi.fn().mockRejectedValue(new Error('ENOENT')),
    });
    const service = new DocumentTemplateService(repo, compiler);

    vi.mocked(repo.createNextTemplateVersion).mockResolvedValueOnce({
      templateId: 'tpl-reset-3',
      tenantId: TENANT_ID,
      branchId: null,
      docType: 'PAYSLIP',
      layoutPreset: 'CAMBODIA_OFFICIAL',
      nameEn: 'Cambodia Official Monthly Payslip',
      nameKh: 'ប័ណ្ណបើកប្រាក់បៀវត្សផ្លូវការកម្ពុជា',
      configJson: BASE_CONFIG,
      bodyBlocksJson: [],
      isDefault: true,
      isActive: true,
      version: 3,
      updatedByUserId: ACTOR_ID,
      createdAt: new Date(),
      updatedAt: new Date(),
      source: 'COMPANY',
    });

    const resetRes = await service.resetToCambodiaStandard(
      TENANT_ID,
      'PAYSLIP',
      ACTOR_ID,
    );
    expect(resetRes.version).toBe(3);
    expect(repo.createNextTemplateVersion).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({
        auditAction: 'DOCUMENT_TEMPLATE_RESET_TO_STANDARD',
      }),
    );

    vi.mocked(repo.findTemplateByVersion).mockResolvedValueOnce(null);
    await expect(
      service.restoreVersion(TENANT_ID, 'PAYSLIP', 99, ACTOR_ID),
    ).rejects.toThrow(NotFoundException);

    vi.mocked(repo.findTemplateByVersion).mockResolvedValueOnce(resetRes);
    vi.mocked(repo.createNextTemplateVersion).mockResolvedValueOnce({
      ...resetRes,
      templateId: 'tpl-restore-4',
      version: 4,
    });
    const restored = await service.restoreVersion(TENANT_ID, 'PAYSLIP', 3, ACTOR_ID);
    expect(restored.version).toBe(4);
    expect(repo.createNextTemplateVersion).toHaveBeenLastCalledWith(
      TENANT_ID,
      expect.objectContaining({
        auditAction: 'DOCUMENT_TEMPLATE_VERSION_RESTORED',
      }),
    );
  });

  it('generates WYSIWYG preview payload and throttled Sample PDF using tenant brand context & R2 asset lookup', async () => {
    const repo = createMockTemplatesRepo();
    const compiler = new TypstTemplateCompilerService({
      execFileFn: vi.fn().mockRejectedValue(new Error('ENOENT')),
    });
    const mockR2 = {
      assertTenantKeyPrefix: vi.fn((_t: string, k: string) => k),
      getObject: vi.fn().mockRejectedValue(new Error('not uploaded yet')),
    } as unknown as R2StorageService;
    const service = new DocumentTemplateService(repo, compiler, mockR2);

    const preview = await service.previewTemplate(TENANT_ID, 'OFFER_LETTER', {
      layoutPreset: 'MODERN_EDITORIAL',
      configJson: { signatureColumns: 3 },
    });
    expect(preview.header.companyNameEn).toBe('JL Enterprise Co., Ltd.');
    expect(preview.header.logoUrl).toBe('/api/v1/tenants/current/assets/logo');
    expect(preview.signatures).toHaveLength(3);
    expect(preview.htmlPreview).toContain('data-doc-type="OFFER_LETTER"');

    const pdf = await service.previewTemplatePdf(TENANT_ID, 'OFFER_LETTER', {});
    expect(pdf.contentType).toBe('application/pdf');
    expect(pdf.filename).toBe('nexhr-offer_letter-sample.pdf');
    expect(pdf.buffer.toString('utf8').startsWith('%PDF-1.4')).toBe(true);
  });

  it('enforces RoleLayoutPreference.isLocked on user overrides and supports DELETE layout reset', async () => {
    const dynamicRepo = {
      getActorApprovalContext: vi
        .fn()
        .mockResolvedValue({ roleIds: [ROLE_ID], roleNames: ['EMPLOYEE'] }),
      findRoleLayoutPreferences: vi.fn().mockResolvedValue([
        {
          layoutId: 'lay-role-1',
          tenantId: TENANT_ID,
          roleId: ROLE_ID,
          userId: null,
          surface: 'sidebar',
          layoutJson: { collapsed: true },
          isLocked: true,
          updatedAt: new Date(),
        },
        {
          layoutId: 'lay-user-1',
          tenantId: TENANT_ID,
          roleId: null,
          userId: ACTOR_ID,
          surface: 'sidebar',
          layoutJson: { collapsed: false },
          isLocked: false,
          updatedAt: new Date(),
        },
      ]),
      upsertRoleLayoutPreference: vi.fn().mockResolvedValue({
        layoutId: 'lay-role-1',
        tenantId: TENANT_ID,
        roleId: ROLE_ID,
        userId: null,
        surface: 'sidebar',
        layoutJson: { collapsed: true },
        isLocked: true,
        updatedAt: new Date(),
      }),
      deleteRoleLayoutPreference: vi.fn().mockResolvedValue({ deleted: true }),
    } as unknown as IDynamicConfigRepository;

    const mockRbac = {
      evaluatePermission: vi.fn().mockResolvedValue({ allowed: true }),
    };
    const meta = new MetaConfigService(dynamicRepo, mockRbac as never);

    // Locked role layout overrides stale user layout and flags isLocked=true
    const merged = await meta.getLayoutPreference(TENANT_ID, 'sidebar', ACTOR_ID);
    expect(merged.isLocked).toBe(true);
    expect(merged.source).toBe('role');
    expect(merged.layoutJson.collapsed).toBe(true);

    // User personal override blocked with 403 when role layout isLocked=true
    await expect(
      meta.upsertLayoutPreference({
        tenantId: TENANT_ID,
        surface: 'sidebar',
        actorUserId: ACTOR_ID,
        layoutJson: { collapsed: false },
      }),
    ).rejects.toThrow(ForbiddenException);

    // Admin can lock/unlock role template
    const savedRole = await meta.upsertLayoutPreference({
      tenantId: TENANT_ID,
      surface: 'sidebar',
      actorUserId: ACTOR_ID,
      roleId: ROLE_ID,
      layoutJson: { collapsed: true },
      isLocked: true,
    });
    expect(savedRole.isLocked).toBe(true);

    // User can reset personal override via DELETE
    const resetUser = await meta.deleteLayoutPreference({
      tenantId: TENANT_ID,
      surface: 'sidebar',
      actorUserId: ACTOR_ID,
    });
    expect(resetUser).toEqual({
      reset: true,
      surface: 'sidebar',
      scope: 'user',
      deleted: true,
    });

    // Admin can reset role override via DELETE ?roleId=
    const resetRole = await meta.deleteLayoutPreference({
      tenantId: TENANT_ID,
      surface: 'sidebar',
      actorUserId: ACTOR_ID,
      roleId: ROLE_ID,
    });
    expect(resetRole).toEqual({
      reset: true,
      surface: 'sidebar',
      scope: 'role',
      deleted: true,
    });
  });
});
