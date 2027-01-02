import { Injectable } from '@nestjs/common';
import {
  unwrapUnitOfWork,
  type UnitOfWork,
} from '../../../../common/types/unit-of-work';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  DocumentBodyBlock,
  DocumentLayoutPresetKey,
  DocumentTemplateConfig,
  DocumentTemplateTypeKey,
} from '../../../../core/typst';
import type {
  CreateNextTemplateVersionInput,
  DocumentTemplateRecord,
  DocumentTemplateSource,
  IDocumentTemplatesRepository,
  TenantBrandContextRecord,
} from '../interfaces/document-templates.repository.interface';

interface PrismaDelegate {
  findMany(args?: unknown): Promise<Array<Record<string, unknown>>>;
  findFirst(args?: unknown): Promise<Record<string, unknown> | null>;
  create(args: unknown): Promise<Record<string, unknown>>;
  updateMany(args: unknown): Promise<{ count: number }>;
}

interface DocumentTemplatesTxClient {
  documentTemplate: PrismaDelegate;
  tenant: {
    findFirst(args?: unknown): Promise<Record<string, unknown> | null>;
  };
  branch: {
    findFirst(args?: unknown): Promise<Record<string, unknown> | null>;
  };
  wormAuditLog: {
    create(args: unknown): Promise<Record<string, unknown>>;
  };
}

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function asStr(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeLegacyConfigJson(raw: unknown): DocumentTemplateConfig {
  const cfg: Record<string, unknown> = { ...asRecord(raw) };
  if (Array.isArray(cfg.signatureLabels)) {
    const normalized: Array<{ roleEn: string; roleKh: string }> = [];
    for (const item of cfg.signatureLabels) {
      const rec = asRecord(item);
      const roleEn = asStr(rec.roleEn) ?? asStr(rec.en);
      const roleKh = asStr(rec.roleKh) ?? asStr(rec.kh);
      if (roleEn && roleKh) {
        normalized.push({ roleEn, roleKh });
      }
    }
    if (normalized.length >= 2) {
      cfg.signatureLabels = normalized.slice(0, 3);
    } else {
      delete cfg.signatureLabels;
    }
  }
  return cfg as DocumentTemplateConfig;
}

/**
 * Layer 4 Append-Only Prisma repository for `document_templates` (Op Table 51).
 * NEVER mutates or deletes historical template versions; every publish, reset,
 * or restore atomically inserts `version = max + 1` and logs WORM audit.
 */
@Injectable()
export class PrismaDocumentTemplatesRepository
  implements IDocumentTemplatesRepository
{
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  private runWithTx<T>(
    tenantId: string,
    uow: UnitOfWork | undefined,
    work: (tx: DocumentTemplatesTxClient) => Promise<T>,
  ): Promise<T> {
    if (uow) {
      return work(unwrapUnitOfWork<DocumentTemplatesTxClient>(uow, tenantId));
    }
    return this.tenantPrisma.runInTenantTransaction(
      (rawTx) => work(rawTx as DocumentTemplatesTxClient),
      tenantId,
    );
  }

  private mapRow(row: Record<string, unknown>): DocumentTemplateRecord {
    const branchId = row.branchId == null ? null : String(row.branchId);
    const source: DocumentTemplateSource = branchId ? 'BRANCH' : 'COMPANY';
    return {
      templateId: String(row.templateId),
      tenantId: String(row.tenantId),
      branchId,
      docType: String(row.docType) as DocumentTemplateTypeKey,
      layoutPreset: String(row.layoutPreset) as DocumentLayoutPresetKey,
      nameEn: String(row.nameEn ?? ''),
      nameKh: String(row.nameKh ?? ''),
      configJson: normalizeLegacyConfigJson(row.configJson),
      bodyBlocksJson: Array.isArray(row.bodyBlocksJson)
        ? (row.bodyBlocksJson as DocumentBodyBlock[])
        : null,
      isDefault: Boolean(row.isDefault),
      isActive: Boolean(row.isActive),
      version: Number(row.version ?? 1),
      updatedByUserId:
        row.updatedByUserId == null ? null : String(row.updatedByUserId),
      createdAt: toDate(row.createdAt),
      updatedAt: toDate(row.updatedAt),
      source,
    };
  }

  async listActiveTemplates(
    tenantId: string,
    branchId?: string | null,
  ): Promise<DocumentTemplateRecord[]> {
    return this.runWithTx(tenantId, undefined, async (tx) => {
      const normalizedBranchId = branchId?.trim() || null;
      const where = normalizedBranchId
        ? {
            tenantId,
            isActive: true,
            isDefault: true,
            OR: [{ branchId: null }, { branchId: normalizedBranchId }],
          }
        : {
            tenantId,
            isActive: true,
            isDefault: true,
            branchId: null,
          };

      const rows = await tx.documentTemplate.findMany({
        where,
        orderBy: [{ docType: 'asc' }, { version: 'desc' }],
      });

      const byDocType = new Map<
        DocumentTemplateTypeKey,
        DocumentTemplateRecord
      >();
      for (const raw of rows) {
        const mapped = this.mapRow(raw);
        const existing = byDocType.get(mapped.docType);
        // Branch override takes precedence over company default for the same docType
        if (!existing || (mapped.branchId !== null && existing.branchId === null)) {
          byDocType.set(mapped.docType, mapped);
        }
      }
      return Array.from(byDocType.values());
    });
  }

  async listTemplateVersions(
    tenantId: string,
    docType: DocumentTemplateTypeKey,
    branchId?: string | null,
  ): Promise<DocumentTemplateRecord[]> {
    return this.runWithTx(tenantId, undefined, async (tx) => {
      const normalizedBranchId = branchId?.trim() || null;
      const rows = await tx.documentTemplate.findMany({
        where: {
          tenantId,
          docType,
          branchId: normalizedBranchId,
        },
        orderBy: [{ version: 'desc' }],
      });
      return rows.map((row) => this.mapRow(row));
    });
  }

  async findActiveTemplate(
    tenantId: string,
    docType: DocumentTemplateTypeKey,
    branchId?: string | null,
    uow?: UnitOfWork,
  ): Promise<DocumentTemplateRecord | null> {
    return this.runWithTx(tenantId, uow, async (tx) => {
      const normalizedBranchId = branchId?.trim() || null;
      if (normalizedBranchId) {
        const branchRow = await tx.documentTemplate.findFirst({
          where: {
            tenantId,
            docType,
            branchId: normalizedBranchId,
            isActive: true,
            isDefault: true,
          },
          orderBy: [{ version: 'desc' }],
        });
        if (branchRow) return this.mapRow(branchRow);
      }

      const companyRow = await tx.documentTemplate.findFirst({
        where: {
          tenantId,
          docType,
          branchId: null,
          isActive: true,
          isDefault: true,
        },
        orderBy: [{ version: 'desc' }],
      });
      return companyRow ? this.mapRow(companyRow) : null;
    });
  }

  async findTemplateByVersion(
    tenantId: string,
    docType: DocumentTemplateTypeKey,
    version: number,
    branchId?: string | null,
    uow?: UnitOfWork,
  ): Promise<DocumentTemplateRecord | null> {
    return this.runWithTx(tenantId, uow, async (tx) => {
      const normalizedBranchId = branchId?.trim() || null;
      const row = await tx.documentTemplate.findFirst({
        where: {
          tenantId,
          docType,
          branchId: normalizedBranchId,
          version,
        },
      });
      return row ? this.mapRow(row) : null;
    });
  }

  async createNextTemplateVersion(
    tenantId: string,
    input: CreateNextTemplateVersionInput,
    uow?: UnitOfWork,
  ): Promise<DocumentTemplateRecord> {
    return this.runWithTx(tenantId, uow, async (tx) => {
      const normalizedBranchId = input.branchId?.trim() || null;

      if (normalizedBranchId) {
        const branch = await tx.branch.findFirst({
          where: { tenantId, branchId: normalizedBranchId },
          select: { branchId: true },
        });
        if (!branch) {
          throw new Error(`BRANCH_NOT_FOUND:${normalizedBranchId}`);
        }
      }

      const latest = await tx.documentTemplate.findFirst({
        where: {
          tenantId,
          docType: input.docType,
          branchId: normalizedBranchId,
        },
        orderBy: [{ version: 'desc' }],
        select: { version: true, templateId: true },
      });

      const previousVersion = latest ? Number(latest.version ?? 0) : 0;
      const nextVersion = previousVersion + 1;

      await tx.documentTemplate.updateMany({
        where: {
          tenantId,
          docType: input.docType,
          branchId: normalizedBranchId,
          isDefault: true,
        },
        data: { isDefault: false },
      });

      const created = await tx.documentTemplate.create({
        data: {
          tenantId,
          branchId: normalizedBranchId,
          docType: input.docType,
          layoutPreset: input.layoutPreset,
          nameEn: input.nameEn,
          nameKh: input.nameKh,
          configJson: input.configJson,
          bodyBlocksJson: input.bodyBlocksJson ?? null,
          isDefault: true,
          isActive: true,
          version: nextVersion,
          updatedByUserId: input.actorUserId,
        },
      });

      const mapped = this.mapRow(created);
      const action = input.auditAction ?? 'DOCUMENT_TEMPLATE_PUBLISHED';
      await tx.wormAuditLog.create({
        data: {
          tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          workflowId: input.workflowId ?? null,
          action,
          entityType: 'DocumentTemplate',
          entityId: mapped.templateId,
          isStatutoryOverride: false,
          summaryEn: `Published ${mapped.docType} template v${mapped.version} (${mapped.layoutPreset})`,
          summaryKh: `បានផ្សព្វផ្សាយគំរូឯកសារ ${mapped.docType} កំណែ v${mapped.version}`,
          beforeAfterJson: {
            docType: mapped.docType,
            branchId: mapped.branchId,
            previousVersion,
            nextVersion: mapped.version,
            layoutPreset: mapped.layoutPreset,
            reason: input.auditReason ?? null,
          },
        },
      });

      return mapped;
    });
  }

  async branchExists(
    tenantId: string,
    branchId: string,
    uow?: UnitOfWork,
  ): Promise<boolean> {
    return this.runWithTx(tenantId, uow, async (tx) => {
      const row = await tx.branch.findFirst({
        where: { tenantId, branchId },
        select: { branchId: true },
      });
      return Boolean(row);
    });
  }

  async loadTenantBrandContext(
    tenantId: string,
    branchId?: string | null,
    uow?: UnitOfWork,
  ): Promise<TenantBrandContextRecord | null> {
    return this.runWithTx(tenantId, uow, async (tx) => {
      const tenant = await tx.tenant.findFirst({
        where: { tenantId },
        select: {
          tenantId: true,
          companyName: true,
          khmerName: true,
          taxId: true,
          brandingJson: true,
        },
      });
      if (!tenant) return null;

      const branding = asRecord(tenant.brandingJson);
      const letterhead = asRecord(branding.letterheadMeta);
      const normalizedBranchId = branchId?.trim() || null;
      const branch = normalizedBranchId
        ? await tx.branch.findFirst({
            where: { tenantId, branchId: normalizedBranchId },
            select: { branchId: true, branchName: true, configJson: true },
          })
        : null;
      const branchCfg = asRecord(branch?.configJson);

      const branchSuffix =
        asStr(branchCfg.letterheadSuffixEn) ??
        asStr(branchCfg.letterheadSuffixKh) ??
        asStr(branch?.branchName);

      return {
        tenantId: String(tenant.tenantId),
        companyName: String(tenant.companyName ?? ''),
        khmerName: String(tenant.khmerName ?? tenant.companyName ?? ''),
        taxId: asStr(letterhead.taxId) ?? asStr(tenant.taxId),
        nssfId: asStr(letterhead.nssfEnterpriseId),
        address:
          asStr(branchCfg.addressEn) ??
          asStr(letterhead.addressEn) ??
          asStr(letterhead.addressKh),
        phone: asStr(branchCfg.phone) ?? asStr(letterhead.phone),
        primaryHex: asStr(branding.primaryHex),
        logoObjectKey: asStr(branding.logoObjectKey),
        stampObjectKey: asStr(branding.stampObjectKey),
        branchId: branch ? String(branch.branchId) : null,
        branchName: branch ? asStr(branch.branchName) : null,
        branchSuffix,
      };
    });
  }
}
