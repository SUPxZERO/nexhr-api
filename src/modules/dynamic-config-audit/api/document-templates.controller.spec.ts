import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOW_AUTHENTICATED_KEY,
  REQUIRE_PERMISSION_KEY,
} from '../../../common/decorators';
import { ACTION_KEY_META } from '../../../common/decorators/action.decorator';
import { documentTemplateConfigSchema } from '../../../core/typst';
import { PrismaDocumentTemplatesRepository } from '../data-access/prisma/prisma-document-templates.repository';
import type { DocumentTemplateService } from '../services/sub-modules/document-template.service';
import { DocumentTemplatesController } from './document-templates.controller';
import { DynamicConfigAuditController } from './dynamic-config-audit.controller';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const USER_ID = '00000000-0000-4000-8000-000000000099';
const BRANCH_ID = '00000000-0000-4000-8000-000000000010';

describe('DocumentTemplatesController, Layout Reset Route & PrismaDocumentTemplatesRepository', () => {
  it('enforces @Action permissions, @Throttle(15/60s) on preview-pdf, and @AllowAuthenticated on DELETE /config/layouts/:surface', () => {
    const reflector = new Reflector();
    const proto = DocumentTemplatesController.prototype;

    expect(
      reflector.get(ACTION_KEY_META, proto.listTemplates),
    ).toBe('core-hr.templates.view');
    expect(
      reflector.get(ACTION_KEY_META, proto.listVersions),
    ).toBe('core-hr.templates.view');
    expect(
      reflector.get(ACTION_KEY_META, proto.previewTemplate),
    ).toBe('core-hr.templates.view');
    expect(
      reflector.get(ACTION_KEY_META, proto.previewTemplatePdf),
    ).toBe('core-hr.templates.view');
    expect(
      reflector.get(ACTION_KEY_META, proto.publishTemplate),
    ).toBe('core-hr.templates.update');
    expect(
      reflector.get(ACTION_KEY_META, proto.resetTemplate),
    ).toBe('core-hr.templates.update');
    expect(
      reflector.get(ACTION_KEY_META, proto.restoreVersion),
    ).toBe('core-hr.templates.update');

    expect(
      reflector.get(REQUIRE_PERMISSION_KEY, proto.publishTemplate)?.target,
    ).toBe('core-hr:templates:write');

    // Verify @Throttle({ default: { limit: 15, ttl: 60_000 } }) metadata on previewTemplatePdf
    const throttleKeys = Reflect.getMetadataKeys(proto.previewTemplatePdf);
    const limitKey = throttleKeys.find((k) =>
      String(k).includes('THROTTLER:LIMIT'),
    );
    const ttlKey = throttleKeys.find((k) =>
      String(k).includes('THROTTLER:TTL'),
    );
    expect(limitKey).toBeDefined();
    expect(ttlKey).toBeDefined();
    expect(Reflect.getMetadata(limitKey!, proto.previewTemplatePdf)).toBe(15);
    expect(Reflect.getMetadata(ttlKey!, proto.previewTemplatePdf)).toBe(60000);

    // DELETE /config/layouts/:surface allows authenticated users
    expect(
      reflector.get(
        ALLOW_AUTHENTICATED_KEY,
        DynamicConfigAuditController.prototype.deleteLayoutPreference,
      ),
    ).toBe(true);
  });

  it('delegates controller previewTemplatePdf into StreamableFile with inline PDF disposition', async () => {
    const mockSvc = {
      previewTemplatePdf: vi.fn().mockResolvedValue({
        buffer: Buffer.from('%PDF-1.4\nSAMPLE\n%%EOF'),
        renderer: 'fallback-dev-pdf',
        contentType: 'application/pdf',
        byteLength: 21,
        filename: 'nexhr-payslip-sample.pdf',
      }),
    } as unknown as DocumentTemplateService;

    const ctrl = new DocumentTemplatesController(mockSvc);
    const file = await ctrl.previewTemplatePdf(TENANT_ID, 'PAYSLIP', {});
    expect(file.getHeaders().type).toBe('application/pdf');
    expect(file.getHeaders().disposition).toContain('nexhr-payslip-sample.pdf');
    expect(mockSvc.previewTemplatePdf).toHaveBeenCalledWith(
      TENANT_ID,
      'PAYSLIP',
      {},
    );
  });

  it('PrismaDocumentTemplatesRepository appends version = max + 1, flips prior isDefault=false, never deletes, and logs WORM audit', async () => {
    const tx = {
      branch: {
        findFirst: vi.fn().mockResolvedValue({ branchId: BRANCH_ID }),
      },
      documentTemplate: {
        findFirst: vi.fn().mockResolvedValue({ version: 2, templateId: 'tpl-2' }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        create: vi.fn().mockImplementation(async ({ data }) => ({
          templateId: 'tpl-3',
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        findMany: vi.fn().mockResolvedValue([]),
      },
      wormAuditLog: {
        create: vi.fn().mockResolvedValue({ auditId: 'worm-tpl-1' }),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (cb: (t: unknown) => Promise<unknown>) => cb(tx),
      ),
    };

    const repo = new PrismaDocumentTemplatesRepository(tenantPrisma as never);
    const created = await repo.createNextTemplateVersion(TENANT_ID, {
      docType: 'PAYSLIP',
      branchId: BRANCH_ID,
      layoutPreset: 'MODERN_EDITORIAL',
      nameEn: 'Branch Payslip',
      nameKh: 'ប័ណ្ណប្រាក់ខែសាខា',
      configJson: {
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
      },
      bodyBlocksJson: null,
      actorUserId: USER_ID,
    });

    expect(created.version).toBe(3);
    expect(created.source).toBe('BRANCH');
    expect(tx.documentTemplate.updateMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        docType: 'PAYSLIP',
        branchId: BRANCH_ID,
        isDefault: true,
      },
      data: { isDefault: false },
    });
    expect(tx.wormAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          action: 'DOCUMENT_TEMPLATE_PUBLISHED',
          entityType: 'DocumentTemplate',
          entityId: 'tpl-3',
        }),
      }),
    );
  });

  it('PrismaDocumentTemplatesRepository defensively normalizes legacy { en, kh } signatureLabels to strict { roleEn, roleKh } on read', async () => {
    const tx = {
      documentTemplate: {
        findMany: vi.fn().mockResolvedValue([
          {
            templateId: 'tpl-legacy-1',
            tenantId: TENANT_ID,
            branchId: null,
            docType: 'PAYSLIP',
            layoutPreset: 'CAMBODIA_OFFICIAL',
            nameEn: 'Official Payslip',
            nameKh: 'ប័ណ្ណប្រាក់ខែ',
            configJson: {
              paperSize: 'A4',
              logoPosition: 'left',
              languageMode: 'BILINGUAL',
              signatureColumns: 2,
              signatureLabels: [
                { en: 'Employer / HR', kh: 'និយោជក / ធនធានមនុស្ស' },
                { en: 'Employee', kh: 'បុគ្គលិក' },
              ],
            },
            bodyBlocksJson: null,
            isDefault: true,
            isActive: true,
            version: 1,
            updatedByUserId: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (cb: (t: unknown) => Promise<unknown>) => cb(tx),
      ),
    };

    const repo = new PrismaDocumentTemplatesRepository(tenantPrisma as never);
    const list = await repo.listActiveTemplates(TENANT_ID);

    expect(list).toHaveLength(1);
    expect(list[0].configJson.signatureLabels).toEqual([
      { roleEn: 'Employer / HR', roleKh: 'និយោជក / ធនធានមនុស្ស' },
      { roleEn: 'Employee', roleKh: 'បុគ្គលិក' },
    ]);
    expect(
      documentTemplateConfigSchema.safeParse(list[0].configJson).success,
    ).toBe(true);
  });
});
