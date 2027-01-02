import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  type MutationExecutor,
} from '../../../../core/approvals';
import { R2StorageService } from '../../../../core/storage/r2-storage.service';
import {
  ALLOWLISTED_MERGE_TOKENS,
  DOCUMENT_LAYOUT_PRESETS,
  DOCUMENT_TEMPLATE_TYPES,
  TypstTemplateCompilerService,
  documentBodyBlocksSchema,
  documentTemplateConfigSchema,
  type DocumentBodyBlock,
  type DocumentLayoutPresetKey,
  type DocumentPreviewPayload,
  type DocumentTemplateConfigInput,
  type DocumentTemplateTypeKey,
  type MergeTokenContext,
  type TemplateBinaryAssets,
} from '../../../../core/typst';
import {
  DOCUMENT_TEMPLATES_REPOSITORY,
  type DocumentTemplateRecord,
  type IDocumentTemplatesRepository,
  type TenantBrandContextRecord,
} from '../../data-access/interfaces/document-templates.repository.interface';
import {
  assertSafeDocumentContent,
  assertValidDocType,
  getCambodiaStandardTemplate,
  toBrandSnapshot,
} from './document-template-defaults.util';

export { assertValidDocType };

export interface DocumentBodyBlockInput {
  readonly id?: string;
  readonly headingEn: string;
  readonly headingKh: string;
  readonly bodyEn: string;
  readonly bodyKh: string;
  readonly enabled?: boolean;
}

export interface PublishDocumentTemplateInput {
  readonly branchId?: string | null;
  readonly layoutPreset: DocumentLayoutPresetKey;
  readonly nameEn: string;
  readonly nameKh: string;
  readonly configJson: DocumentTemplateConfigInput;
  readonly bodyBlocksJson?: readonly DocumentBodyBlockInput[] | null;
  readonly reason?: string | null;
}

export interface PreviewDocumentTemplateInput {
  readonly branchId?: string | null;
  readonly layoutPreset?: DocumentLayoutPresetKey;
  readonly nameEn?: string;
  readonly nameKh?: string;
  readonly configJson?: DocumentTemplateConfigInput;
  readonly bodyBlocksJson?: readonly DocumentBodyBlockInput[] | null;
  readonly sampleContext?: MergeTokenContext;
}

export interface ListDocumentTemplatesResult {
  readonly templates: readonly DocumentTemplateRecord[];
  readonly mergeTokens: typeof ALLOWLISTED_MERGE_TOKENS;
  readonly layoutPresets: typeof DOCUMENT_LAYOUT_PRESETS;
}

export interface PreviewDocumentPdfResult {
  readonly buffer: Buffer;
  readonly renderer: 'typst' | 'fallback-dev-pdf';
  readonly contentType: 'application/pdf';
  readonly byteLength: number;
  readonly filename: string;
}

const VALID_DOC_TYPE_SET: ReadonlySet<string> = new Set(DOCUMENT_TEMPLATE_TYPES);
const VALID_PRESET_SET: ReadonlySet<string> = new Set(DOCUMENT_LAYOUT_PRESETS);

/**
 * Layer 3 Document Template Studio service.
 * Enforces Zod config validation, CWE-94 anti-injection & allowlisted token checks,
 * append-only versioning, WYSIWYG preview, and throttled Typst Sample PDF compilation.
 */
@Injectable()
export class DocumentTemplateService implements OnModuleInit {
  constructor(
    @Inject(DOCUMENT_TEMPLATES_REPOSITORY)
    private readonly repository: IDocumentTemplatesRepository,
    private readonly typstCompiler: TypstTemplateCompilerService,
    @Optional() private readonly r2Storage?: R2StorageService,
    @Optional() private readonly approvalRegistry?: ApprovalRegistryService,
  ) {}

  onModuleInit(): void {
    if (!this.approvalRegistry) return;
    if (!this.approvalRegistry.getMutationExecutor('core-hr.templates.update')) {
      this.approvalRegistry.registerMutationExecutor(this.buildTemplateUpdateExecutor());
    }
  }

  private buildTemplateUpdateExecutor(): MutationExecutor {
    return {
      actionId: 'core-hr.templates.update',
      entityType: 'DocumentTemplate',
      loadBeforeSnapshot: async (uow, tenantId, entityId) => {
        const upper = entityId?.toUpperCase() ?? '';
        if (!VALID_DOC_TYPE_SET.has(upper)) return { version: 1, snapshot: null };
        const active = await this.repository.findActiveTemplate(
          tenantId, upper as DocumentTemplateTypeKey, null, uow,
        );
        if (!active) return { version: 1, snapshot: null };
        return {
          version: active.version,
          snapshot: {
            docType: active.docType,
            layoutPreset: active.layoutPreset,
            nameEn: active.nameEn,
            nameKh: active.nameKh,
            configJson: active.configJson,
            bodyBlocksJson: active.bodyBlocksJson,
          },
          branchId: active.branchId,
        };
      },
      execute: async (uow, tenantId, ctx) => {
        const p = ctx.payload;
        const docType = assertValidDocType(String(p.docType ?? ctx.entityId ?? ''));
        const std = getCambodiaStandardTemplate(docType);
        const saved = await this.publishNextVersion(
          tenantId,
          docType,
          {
            branchId: typeof p.branchId === 'string' ? p.branchId : null,
            layoutPreset: (p.layoutPreset as DocumentLayoutPresetKey) ?? 'CAMBODIA_OFFICIAL',
            nameEn: String(p.nameEn ?? std.nameEn),
            nameKh: String(p.nameKh ?? std.nameKh),
            configJson: (p.configJson as DocumentTemplateConfigInput) ?? {},
            bodyBlocksJson: Array.isArray(p.bodyBlocksJson)
              ? (p.bodyBlocksJson as DocumentBodyBlockInput[])
              : null,
            reason: typeof p.reason === 'string' ? p.reason : null,
          },
          ctx.approverUserId,
          uow,
          ctx.workflowId ?? null,
        );
        return {
          entityId: saved.templateId,
          summary: { docType: saved.docType, version: saved.version, layoutPreset: saved.layoutPreset },
        };
      },
    };
  }

  private async assertBranchIfPresent(
    tenantId: string,
    branchId?: string | null,
    uow?: UnitOfWork,
  ): Promise<void> {
    if (!branchId) return;
    if (!(await this.repository.branchExists(tenantId, branchId, uow))) {
      throw new NotFoundException(`Branch "${branchId}" not found in active tenant.`);
    }
  }

  private parseBlocks(
    raw: readonly DocumentBodyBlockInput[] | null | undefined,
    label: string,
  ): readonly DocumentBodyBlock[] | null {
    if (raw === undefined || raw === null) return null;
    const res = documentBodyBlocksSchema.safeParse(raw);
    if (!res.success) {
      throw new BadRequestException({ message: label, errors: res.error.flatten() });
    }
    return res.data;
  }

  async listActiveTemplates(
    tenantId: string,
    branchId?: string | null,
  ): Promise<ListDocumentTemplatesResult> {
    await this.assertBranchIfPresent(tenantId, branchId);
    const stored = await this.repository.listActiveTemplates(tenantId, branchId);
    const byType = new Map(stored.map((t) => [t.docType, t]));
    const now = new Date();

    const templates: DocumentTemplateRecord[] = DOCUMENT_TEMPLATE_TYPES.map((docType) => {
      const existing = byType.get(docType);
      if (existing) return existing;
      const std = getCambodiaStandardTemplate(docType);
      return {
        templateId: `default:${docType}`,
        tenantId,
        branchId: null,
        docType,
        layoutPreset: std.layoutPreset,
        nameEn: std.nameEn,
        nameKh: std.nameKh,
        configJson: std.configJson,
        bodyBlocksJson: std.bodyBlocksJson,
        isDefault: true,
        isActive: true,
        version: 0,
        updatedByUserId: null,
        createdAt: now,
        updatedAt: now,
        source: 'COMPANY',
      };
    });

    return { templates, mergeTokens: ALLOWLISTED_MERGE_TOKENS, layoutPresets: DOCUMENT_LAYOUT_PRESETS };
  }

  async listTemplateVersions(
    tenantId: string,
    rawDocType: string,
    branchId?: string | null,
  ): Promise<DocumentTemplateRecord[]> {
    const docType = assertValidDocType(rawDocType);
    await this.assertBranchIfPresent(tenantId, branchId);
    return this.repository.listTemplateVersions(tenantId, docType, branchId);
  }

  async publishNextVersion(
    tenantId: string,
    rawDocType: string,
    input: PublishDocumentTemplateInput,
    actorUserId: string,
    uow?: UnitOfWork,
    workflowId?: string | null,
  ): Promise<DocumentTemplateRecord> {
    const docType = assertValidDocType(rawDocType);
    if (!VALID_PRESET_SET.has(input.layoutPreset)) {
      throw new BadRequestException(
        `Invalid layoutPreset "${input.layoutPreset}". Allowed: ${DOCUMENT_LAYOUT_PRESETS.join(', ')}.`,
      );
    }

    const parsedConfig = documentTemplateConfigSchema.safeParse(input.configJson);
    if (!parsedConfig.success) {
      throw new BadRequestException({
        message: 'Invalid document template configJson.',
        errors: parsedConfig.error.flatten(),
      });
    }

    const parsedBlocks = this.parseBlocks(
      input.bodyBlocksJson,
      'Invalid document template bodyBlocksJson.',
    );
    assertSafeDocumentContent(parsedConfig.data, parsedBlocks);
    await this.assertBranchIfPresent(tenantId, input.branchId, uow);

    try {
      return await this.repository.createNextTemplateVersion(
        tenantId,
        {
          docType,
          branchId: input.branchId ?? null,
          layoutPreset: input.layoutPreset,
          nameEn: input.nameEn.trim(),
          nameKh: input.nameKh.trim(),
          configJson: parsedConfig.data,
          bodyBlocksJson: parsedBlocks,
          actorUserId,
          auditAction: 'DOCUMENT_TEMPLATE_PUBLISHED',
          auditReason: input.reason ?? null,
          workflowId: workflowId ?? null,
        },
        uow,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith('BRANCH_NOT_FOUND:')) {
        throw new NotFoundException(`Branch "${input.branchId}" not found in active tenant.`);
      }
      throw err;
    }
  }

  async resetToCambodiaStandard(
    tenantId: string,
    rawDocType: string,
    actorUserId: string,
    branchId?: string | null,
  ): Promise<DocumentTemplateRecord> {
    const docType = assertValidDocType(rawDocType);
    await this.assertBranchIfPresent(tenantId, branchId);
    const std = getCambodiaStandardTemplate(docType);
    return this.repository.createNextTemplateVersion(tenantId, {
      docType,
      branchId: branchId ?? null,
      layoutPreset: std.layoutPreset,
      nameEn: std.nameEn,
      nameKh: std.nameKh,
      configJson: std.configJson,
      bodyBlocksJson: std.bodyBlocksJson,
      actorUserId,
      auditAction: 'DOCUMENT_TEMPLATE_RESET_TO_STANDARD',
      auditReason: 'Reset to Cambodia Official Standard defaults',
    });
  }

  async restoreVersion(
    tenantId: string,
    rawDocType: string,
    sourceVersion: number,
    actorUserId: string,
    branchId?: string | null,
  ): Promise<DocumentTemplateRecord> {
    const docType = assertValidDocType(rawDocType);
    if (!Number.isInteger(sourceVersion) || sourceVersion < 1) {
      throw new BadRequestException('version must be a positive integer.');
    }
    const historical = await this.repository.findTemplateByVersion(
      tenantId, docType, sourceVersion, branchId,
    );
    if (!historical) {
      throw new NotFoundException(`Template ${docType} version v${sourceVersion} not found.`);
    }
    return this.repository.createNextTemplateVersion(tenantId, {
      docType,
      branchId: branchId ?? null,
      layoutPreset: historical.layoutPreset,
      nameEn: historical.nameEn,
      nameKh: historical.nameKh,
      configJson: historical.configJson,
      bodyBlocksJson: historical.bodyBlocksJson,
      actorUserId,
      auditAction: 'DOCUMENT_TEMPLATE_VERSION_RESTORED',
      auditReason: `Restored from historical version v${sourceVersion}`,
    });
  }

  private async resolveRenderContext(
    tenantId: string,
    rawDocType: string,
    draft: PreviewDocumentTemplateInput,
  ) {
    const docType = assertValidDocType(rawDocType);
    await this.assertBranchIfPresent(tenantId, draft.branchId);
    const active = await this.repository.findActiveTemplate(tenantId, docType, draft.branchId);
    const std = getCambodiaStandardTemplate(docType);
    const mergedConfig = documentTemplateConfigSchema.safeParse({
      ...(active?.configJson ?? std.configJson),
      ...(draft.configJson ?? {}),
    });
    if (!mergedConfig.success) {
      throw new BadRequestException({
        message: 'Invalid preview configJson.',
        errors: mergedConfig.error.flatten(),
      });
    }

    const blocks =
      draft.bodyBlocksJson !== undefined && draft.bodyBlocksJson !== null
        ? this.parseBlocks(draft.bodyBlocksJson, 'Invalid preview bodyBlocksJson.')
        : (active?.bodyBlocksJson ?? std.bodyBlocksJson);

    assertSafeDocumentContent(mergedConfig.data, blocks);
    const brandCtx = await this.repository.loadTenantBrandContext(tenantId, draft.branchId);
    return {
      docType,
      brandCtx,
      spec: {
        docType,
        layoutPreset: draft.layoutPreset ?? active?.layoutPreset ?? std.layoutPreset,
        nameEn: draft.nameEn ?? active?.nameEn ?? std.nameEn,
        nameKh: draft.nameKh ?? active?.nameKh ?? std.nameKh,
        config: mergedConfig.data,
        bodyBlocks: blocks,
        brand: toBrandSnapshot(brandCtx),
        mergeContext: draft.sampleContext,
      },
    };
  }

  async previewTemplate(
    tenantId: string,
    rawDocType: string,
    draft: PreviewDocumentTemplateInput = {},
  ): Promise<DocumentPreviewPayload> {
    const { spec } = await this.resolveRenderContext(tenantId, rawDocType, draft);
    return this.typstCompiler.buildPreviewPayload(spec, draft.sampleContext);
  }

  async previewTemplatePdf(
    tenantId: string,
    rawDocType: string,
    draft: PreviewDocumentTemplateInput = {},
  ): Promise<PreviewDocumentPdfResult> {
    const { docType, brandCtx, spec } = await this.resolveRenderContext(
      tenantId, rawDocType, draft,
    );
    const assets = await this.loadSafeBrandAssets(tenantId, brandCtx);
    const compiled = await this.typstCompiler.compileDocumentPdf(spec, assets);
    return {
      buffer: compiled.buffer,
      renderer: compiled.renderer,
      contentType: compiled.contentType,
      byteLength: compiled.byteLength,
      filename: `nexhr-${docType.toLowerCase()}-sample.pdf`,
    };
  }

  private async loadSafeBrandAssets(
    tenantId: string,
    brandCtx: TenantBrandContextRecord | null,
  ): Promise<TemplateBinaryAssets> {
    if (!this.r2Storage || !brandCtx) return {};
    const loadKey = async (key: string | null): Promise<Buffer | null> => {
      if (!key) return null;
      try {
        const normalized = key.startsWith(`tenants/${tenantId}/`)
          ? key
          : key.startsWith(`${tenantId}/`)
            ? `tenants/${key}`
            : key;
        const safeKey = this.r2Storage!.assertTenantKeyPrefix(tenantId, normalized);
        return await this.r2Storage!.getObject(safeKey, tenantId);
      } catch {
        return null;
      }
    };
    const [logoBytes, stampBytes] = await Promise.all([
      loadKey(brandCtx.logoObjectKey),
      loadKey(brandCtx.stampObjectKey),
    ]);
    return { logoBytes, stampBytes };
  }
}
