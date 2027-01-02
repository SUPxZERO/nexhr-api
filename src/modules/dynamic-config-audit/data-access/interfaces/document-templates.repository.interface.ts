import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import type {
  DocumentBodyBlock,
  DocumentLayoutPresetKey,
  DocumentTemplateConfig,
  DocumentTemplateTypeKey,
} from '../../../../core/typst';

export const DOCUMENT_TEMPLATES_REPOSITORY = Symbol(
  'DOCUMENT_TEMPLATES_REPOSITORY',
);

export type DocumentTemplateSource = 'COMPANY' | 'BRANCH';

export interface DocumentTemplateRecord {
  readonly templateId: string;
  readonly tenantId: string;
  readonly branchId: string | null;
  readonly docType: DocumentTemplateTypeKey;
  readonly layoutPreset: DocumentLayoutPresetKey;
  readonly nameEn: string;
  readonly nameKh: string;
  readonly configJson: DocumentTemplateConfig;
  readonly bodyBlocksJson: readonly DocumentBodyBlock[] | null;
  readonly isDefault: boolean;
  readonly isActive: boolean;
  readonly version: number;
  readonly updatedByUserId: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly source: DocumentTemplateSource;
}

export interface CreateNextTemplateVersionInput {
  readonly docType: DocumentTemplateTypeKey;
  readonly branchId?: string | null;
  readonly layoutPreset: DocumentLayoutPresetKey;
  readonly nameEn: string;
  readonly nameKh: string;
  readonly configJson: DocumentTemplateConfig;
  readonly bodyBlocksJson: readonly DocumentBodyBlock[] | null;
  readonly actorUserId: string;
  readonly auditAction?:
    | 'DOCUMENT_TEMPLATE_PUBLISHED'
    | 'DOCUMENT_TEMPLATE_RESET_TO_STANDARD'
    | 'DOCUMENT_TEMPLATE_VERSION_RESTORED';
  readonly auditReason?: string | null;
  readonly workflowId?: string | null;
}

export interface TenantBrandContextRecord {
  readonly tenantId: string;
  readonly companyName: string;
  readonly khmerName: string;
  readonly taxId: string | null;
  readonly nssfId: string | null;
  readonly address: string | null;
  readonly phone: string | null;
  readonly primaryHex: string | null;
  readonly logoObjectKey: string | null;
  readonly stampObjectKey: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly branchSuffix: string | null;
}

export interface IDocumentTemplatesRepository {
  listActiveTemplates(
    tenantId: string,
    branchId?: string | null,
  ): Promise<DocumentTemplateRecord[]>;

  listTemplateVersions(
    tenantId: string,
    docType: DocumentTemplateTypeKey,
    branchId?: string | null,
  ): Promise<DocumentTemplateRecord[]>;

  findActiveTemplate(
    tenantId: string,
    docType: DocumentTemplateTypeKey,
    branchId?: string | null,
    uow?: UnitOfWork,
  ): Promise<DocumentTemplateRecord | null>;

  findTemplateByVersion(
    tenantId: string,
    docType: DocumentTemplateTypeKey,
    version: number,
    branchId?: string | null,
    uow?: UnitOfWork,
  ): Promise<DocumentTemplateRecord | null>;

  createNextTemplateVersion(
    tenantId: string,
    input: CreateNextTemplateVersionInput,
    uow?: UnitOfWork,
  ): Promise<DocumentTemplateRecord>;

  branchExists(
    tenantId: string,
    branchId: string,
    uow?: UnitOfWork,
  ): Promise<boolean>;

  loadTenantBrandContext(
    tenantId: string,
    branchId?: string | null,
    uow?: UnitOfWork,
  ): Promise<TenantBrandContextRecord | null>;
}
