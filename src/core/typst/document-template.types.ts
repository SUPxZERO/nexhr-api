import { z } from 'zod';

/**
 * Canonical Document Template types, presets, Zod schemas, and strict Allowlisted
 * Merge Token Catalog for `src/core/typst/`.
 * Layer-safe: zero database, ORM, or HTTP framework imports.
 */

export const DOCUMENT_TEMPLATE_TYPES = [
  'PAYSLIP',
  'CONTRACT_FDC',
  'CONTRACT_UDC',
  'OFFER_LETTER',
  'WARNING_LETTER',
  'EMPLOYMENT_CERTIFICATE',
  'LEAVE_OT_SLIP',
] as const;
export type DocumentTemplateTypeKey = (typeof DOCUMENT_TEMPLATE_TYPES)[number];

export const DOCUMENT_LAYOUT_PRESETS = [
  'CAMBODIA_OFFICIAL',
  'MODERN_EDITORIAL',
  'COMPACT_A5',
] as const;
export type DocumentLayoutPresetKey = (typeof DOCUMENT_LAYOUT_PRESETS)[number];

export const DOCUMENT_LANGUAGE_MODES = ['BILINGUAL', 'KM_ONLY', 'EN_ONLY'] as const;
export type DocumentLanguageModeKey = (typeof DOCUMENT_LANGUAGE_MODES)[number];

export const DOCUMENT_PAPER_SIZES = ['A4', 'A5'] as const;
export type DocumentPaperSizeKey = (typeof DOCUMENT_PAPER_SIZES)[number];

export const DOCUMENT_LOGO_POSITIONS = ['left', 'center', 'right'] as const;
export type DocumentLogoPositionKey = (typeof DOCUMENT_LOGO_POSITIONS)[number];

export const documentSignatureLabelSchema = z
  .object({
    roleEn: z.string().trim().min(1).max(80),
    roleKh: z.string().trim().min(1).max(80),
  })
  .strict();

export type DocumentSignatureLabel = z.infer<typeof documentSignatureLabelSchema>;

export const documentTemplateConfigSchema = z
  .object({
    paperSize: z.enum(DOCUMENT_PAPER_SIZES).default('A4'),
    logoPosition: z.enum(DOCUMENT_LOGO_POSITIONS).default('left'),
    languageMode: z.enum(DOCUMENT_LANGUAGE_MODES).default('BILINGUAL'),
    showBranchSuffix: z.boolean().default(true),
    showTaxNssfId: z.boolean().default(true),
    showEmployerNssf: z.boolean().default(true),
    showItemizedComponents: z.boolean().default(true),
    showYtdLeave: z.boolean().default(false),
    showMaskedBank: z.boolean().default(true),
    showVerificationQr: z.boolean().default(true),
    showDualCurrency: z.boolean().default(true),
    showCompanyStamp: z.boolean().default(true),
    signatureColumns: z.union([z.literal(2), z.literal(3)]).default(2),
    signatureLabels: z.array(documentSignatureLabelSchema).min(2).max(3).optional(),
    footerNoteEn: z.string().max(400).optional(),
    footerNoteKh: z.string().max(400).optional(),
    accentHex: z
      .string()
      .regex(/^#[0-9A-Fa-f]{6}$/, 'accentHex must be a strict 6-digit hex color')
      .optional(),
  })
  .strict();

export type DocumentTemplateConfig = z.infer<typeof documentTemplateConfigSchema>;
export type DocumentTemplateConfigInput = z.input<typeof documentTemplateConfigSchema>;

export const documentBodyBlockSchema = z
  .object({
    id: z.string().trim().min(1).max(64).optional(),
    headingEn: z.string().max(200),
    headingKh: z.string().max(200),
    bodyEn: z.string().max(4000),
    bodyKh: z.string().max(4000),
    enabled: z.boolean().default(true),
  })
  .strict();

export type DocumentBodyBlock = z.infer<typeof documentBodyBlockSchema>;
export const documentBodyBlocksSchema = z.array(documentBodyBlockSchema).max(30);

export interface MergeTokenDefinition {
  readonly key: AllowlistedMergeTokenKey;
  readonly category: 'employee' | 'contract' | 'tenant' | 'document';
  readonly labelEn: string;
  readonly labelKh: string;
  readonly sampleValue: string;
}

/** Strict Allowlisted Merge Token Catalog (zero eval, zero arbitrary property walks). */
export const ALLOWLISTED_MERGE_TOKENS = [
  { key: 'employee.fullNameKh', category: 'employee', labelEn: 'Employee Name (Khmer)', labelKh: 'ឈ្មោះបុគ្គលិក (ខ្មែរ)', sampleValue: 'សុខ ចាន់ថា' },
  { key: 'employee.fullNameEn', category: 'employee', labelEn: 'Employee Name (English)', labelKh: 'ឈ្មោះបុគ្គលិក (អង់គ្លេស)', sampleValue: 'Sok Chantha' },
  { key: 'employee.code', category: 'employee', labelEn: 'Employee Code', labelKh: 'អត្តលេខបុគ្គលិក', sampleValue: 'JL-0042' },
  { key: 'employee.position', category: 'employee', labelEn: 'Job Title / Position', labelKh: 'តួនាទី', sampleValue: 'Production Supervisor' },
  { key: 'employee.department', category: 'employee', labelEn: 'Department', labelKh: 'ផ្នែក', sampleValue: 'Production' },
  { key: 'employee.branch', category: 'employee', labelEn: 'Branch / Worksite', labelKh: 'សាខា', sampleValue: 'Phnom Penh HQ' },
  { key: 'employee.hireDate', category: 'employee', labelEn: 'Hire Date', labelKh: 'ថ្ងៃចូលបម្រើការងារ', sampleValue: '2024-03-01' },
  { key: 'contract.type', category: 'contract', labelEn: 'Contract Type (FDC / UDC)', labelKh: 'ប្រភេទកិច្ចសន្យា', sampleValue: 'UDC' },
  { key: 'contract.baseSalaryUsd', category: 'contract', labelEn: 'Base Salary (USD)', labelKh: 'ប្រាក់បៀវត្សមូលដ្ឋាន (USD)', sampleValue: '$450.00' },
  { key: 'contract.validFrom', category: 'contract', labelEn: 'Contract Effective From', labelKh: 'កាលបរិច្ឆេទចាប់ផ្តើម', sampleValue: '2026-01-01' },
  { key: 'contract.validTo', category: 'contract', labelEn: 'Contract End Date', labelKh: 'កាលបរិច្ឆេទបញ្ចប់', sampleValue: '2026-12-31' },
  { key: 'tenant.companyName', category: 'tenant', labelEn: 'Company Name (English)', labelKh: 'ឈ្មោះក្រុមហ៊ុន (អង់គ្លេស)', sampleValue: 'JL Enterprise Co., Ltd.' },
  { key: 'tenant.khmerName', category: 'tenant', labelEn: 'Company Name (Khmer)', labelKh: 'ឈ្មោះក្រុមហ៊ុន (ខ្មែរ)', sampleValue: 'សិប្បកម្ម ជេអិល' },
  { key: 'tenant.taxId', category: 'tenant', labelEn: 'GDT Tax ID (TIN)', labelKh: 'លេខអត្តសញ្ញាណកម្មសារពើពន្ធ', sampleValue: 'K008-902104512' },
  { key: 'tenant.nssfId', category: 'tenant', labelEn: 'NSSF Enterprise ID', labelKh: 'លេខចុះបញ្ជី ប.ស.ស.', sampleValue: 'NSSF-PP-008412' },
  { key: 'tenant.address', category: 'tenant', labelEn: 'Company Address', labelKh: 'អាសយដ្ឋានក្រុមហ៊ុន', sampleValue: '#45, St. 271, Phnom Penh, Cambodia' },
  { key: 'tenant.phone', category: 'tenant', labelEn: 'Company Phone', labelKh: 'លេខទូរស័ព្ទ', sampleValue: '+855 23 884 910' },
  { key: 'document.issueDate', category: 'document', labelEn: 'Document Issue Date', labelKh: 'កាលបរិច្ឆេទចេញឯកសារ', sampleValue: '2026-12-30' },
  { key: 'document.referenceNo', category: 'document', labelEn: 'Document Reference No.', labelKh: 'លេខយោងឯកសារ', sampleValue: 'NEXHR-2026-0042' },
] as const;

export type AllowlistedMergeTokenKey = (typeof ALLOWLISTED_MERGE_TOKENS)[number]['key'];
export const ALLOWLISTED_MERGE_TOKEN_SET: ReadonlySet<string> = new Set(
  ALLOWLISTED_MERGE_TOKENS.map((t) => t.key),
);

export interface MergeTokenContext {
  readonly employee?: {
    readonly fullNameKh?: string | null;
    readonly fullNameEn?: string | null;
    readonly code?: string | null;
    readonly position?: string | null;
    readonly department?: string | null;
    readonly branch?: string | null;
    readonly hireDate?: string | null;
  };
  readonly contract?: {
    readonly type?: string | null;
    readonly baseSalaryUsd?: string | number | null;
    readonly validFrom?: string | null;
    readonly validTo?: string | null;
  };
  readonly tenant?: {
    readonly companyName?: string | null;
    readonly khmerName?: string | null;
    readonly taxId?: string | null;
    readonly nssfId?: string | null;
    readonly address?: string | null;
    readonly phone?: string | null;
  };
  readonly document?: {
    readonly issueDate?: string | null;
    readonly referenceNo?: string | null;
  };
}

export interface TenantBrandSnapshot {
  readonly companyName: string;
  readonly khmerName: string;
  readonly branchSuffix?: string | null;
  readonly taxId?: string | null;
  readonly nssfId?: string | null;
  readonly address?: string | null;
  readonly phone?: string | null;
  readonly primaryHex?: string | null;
  readonly logoUrl?: string | null;
  readonly stampUrl?: string | null;
}

export interface TemplateBinaryAssets {
  readonly logoBytes?: Buffer | null;
  readonly stampBytes?: Buffer | null;
}

export interface PayslipItemizedLine {
  readonly code: string;
  readonly labelKh: string;
  readonly labelEn: string;
  readonly note?: string;
  readonly amountUsd: number;
  readonly amountKhr: number;
}

export interface DocumentTemplateRenderSpec {
  readonly docType: DocumentTemplateTypeKey;
  readonly layoutPreset: DocumentLayoutPresetKey;
  readonly nameEn?: string;
  readonly nameKh?: string;
  readonly config: DocumentTemplateConfigInput;
  readonly bodyBlocks?: readonly DocumentBodyBlock[] | null;
  readonly brand: TenantBrandSnapshot;
  readonly mergeContext?: MergeTokenContext;
  readonly payslipData?: Record<string, unknown>;
  readonly leaveOtData?: Record<string, unknown>;
  readonly warningData?: Record<string, unknown>;
  readonly verificationHash?: string | null;
  readonly maskedBankAccount?: string | null;
  readonly ytdLeaveBalanceDays?: string | number | null;
  readonly itemizedEarnings?: readonly PayslipItemizedLine[];
  readonly itemizedDeductions?: readonly PayslipItemizedLine[];
}

export interface InterpolatedBodyBlock {
  readonly id?: string;
  readonly headingEn: string;
  readonly headingKh: string;
  readonly bodyEn: string;
  readonly bodyKh: string;
  readonly enabled: boolean;
}

export interface DocumentPreviewPayload {
  readonly docType: DocumentTemplateTypeKey;
  readonly layoutPreset: DocumentLayoutPresetKey;
  readonly config: DocumentTemplateConfig;
  readonly accentHex: string;
  readonly header: {
    readonly companyNameEn: string;
    readonly companyNameKh: string;
    readonly branchSuffix: string | null;
    readonly taxId: string | null;
    readonly nssfId: string | null;
    readonly address: string | null;
    readonly phone: string | null;
    readonly logoUrl: string | null;
    readonly stampUrl: string | null;
    readonly documentTitleEn: string;
    readonly documentTitleKh: string;
    readonly issueDate: string;
    readonly referenceNo: string;
  };
  readonly blocks: readonly InterpolatedBodyBlock[];
  readonly signatures: readonly DocumentSignatureLabel[];
  readonly footerNoteEn: string;
  readonly footerNoteKh: string;
  readonly verificationQrPayload: string | null;
  readonly resolvedTokens: Readonly<Record<string, string>>;
  readonly htmlPreview: string;
}

export interface TemplateCompileResult {
  readonly buffer: Buffer;
  readonly renderer: 'typst' | 'fallback-dev-pdf';
  readonly contentType: 'application/pdf';
  readonly byteLength: number;
  readonly docType: DocumentTemplateTypeKey;
  readonly layoutPreset: DocumentLayoutPresetKey;
}
