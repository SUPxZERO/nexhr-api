import {
  DEFAULT_V4_PRESET_ID,
  V4_PRESET_SURFACES,
  validateTenantBranding,
} from '../../common/utils/contrast-guard.util';
import {
  ALLOWLISTED_MERGE_TOKENS,
  documentBodyBlocksSchema,
  documentTemplateConfigSchema,
  type DocumentBodyBlock,
  type DocumentPreviewPayload,
  type DocumentSignatureLabel,
  type DocumentTemplateConfig,
  type DocumentTemplateRenderSpec,
  type DocumentTemplateTypeKey,
  type MergeTokenContext,
  type TenantBrandSnapshot,
} from './document-template.types';
import {
  buildResolvedTokenMap,
  interpolateBodyBlocks,
  interpolateMergeTokens,
  sanitizePlainDocumentText,
} from './merge-token-interpolator';

const DEFAULT_ACCENT_HEX = V4_PRESET_SURFACES[DEFAULT_V4_PRESET_ID].defaultPrimaryHex;

export const DOC_TITLES: Readonly<
  Record<DocumentTemplateTypeKey, { readonly en: string; readonly kh: string }>
> = {
  PAYSLIP: { en: 'Employee Payslip', kh: 'ប័ណ្ណបើកប្រាក់បៀវត្ស' },
  CONTRACT_FDC: {
    en: 'Fixed Duration Employment Contract (FDC)',
    kh: 'កិច្ចសន្យាការងារមានថេរវេលាកំណត់',
  },
  CONTRACT_UDC: {
    en: 'Undetermined Duration Employment Contract (UDC)',
    kh: 'កិច្ចសន្យាការងារមានថេរវេលាមិនកំណត់',
  },
  OFFER_LETTER: { en: 'Employment Offer Letter', kh: 'លិខិតផ្តល់ជូនការងារ' },
  WARNING_LETTER: {
    en: 'Official Disciplinary Warning Notice',
    kh: 'លិខិតព្រមានជាផ្លូវការ',
  },
  EMPLOYMENT_CERTIFICATE: {
    en: 'Certificate of Employment',
    kh: 'លិខិតបញ្ជាក់ការងារ',
  },
  LEAVE_OT_SLIP: {
    en: 'Leave & Overtime Approval Slip',
    kh: 'ប័ណ្ណអនុញ្ញាតច្បាប់ និងថែមម៉ោង',
  },
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapePdfAscii(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

export function buildFallbackPdfBuffer(lines: readonly string[]): Buffer {
  const textOps = lines
    .slice(0, 42)
    .map((line, i) => `BT /F1 9 Tf 36 ${792 - i * 16} Td (${escapePdfAscii(line)}) Tj ET`)
    .join('\n');
  const stream = `${textOps}\n`;
  const objs = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`,
  ];
  const header = '%PDF-1.4\n';
  const offsets: number[] = [0];
  let cursor = Buffer.byteLength(header, 'utf8');
  for (const obj of objs) {
    offsets.push(cursor);
    cursor += Buffer.byteLength(obj, 'utf8');
  }
  const xref = [
    'xref',
    `0 ${objs.length + 1}`,
    '0000000000 65535 f ',
    ...offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n `),
  ].join('\n');
  const trailer = `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`;
  return Buffer.from(`${header}${objs.join('')}${xref}\n${trailer}`, 'utf8');
}

export function buildSampleMergeContext(
  brand: TenantBrandSnapshot,
  override?: MergeTokenContext,
): MergeTokenContext {
  const byKey = new Map(ALLOWLISTED_MERGE_TOKENS.map((t) => [t.key, t.sampleValue]));
  return {
    employee: {
      fullNameKh: override?.employee?.fullNameKh ?? byKey.get('employee.fullNameKh')!,
      fullNameEn: override?.employee?.fullNameEn ?? byKey.get('employee.fullNameEn')!,
      code: override?.employee?.code ?? byKey.get('employee.code')!,
      position: override?.employee?.position ?? byKey.get('employee.position')!,
      department: override?.employee?.department ?? byKey.get('employee.department')!,
      branch: override?.employee?.branch ?? brand.branchSuffix ?? byKey.get('employee.branch')!,
      hireDate: override?.employee?.hireDate ?? byKey.get('employee.hireDate')!,
    },
    contract: {
      type: override?.contract?.type ?? byKey.get('contract.type')!,
      baseSalaryUsd: override?.contract?.baseSalaryUsd ?? byKey.get('contract.baseSalaryUsd')!,
      validFrom: override?.contract?.validFrom ?? byKey.get('contract.validFrom')!,
      validTo: override?.contract?.validTo ?? byKey.get('contract.validTo')!,
    },
    tenant: {
      companyName: override?.tenant?.companyName ?? brand.companyName,
      khmerName: override?.tenant?.khmerName ?? brand.khmerName,
      taxId: override?.tenant?.taxId ?? brand.taxId ?? byKey.get('tenant.taxId')!,
      nssfId: override?.tenant?.nssfId ?? brand.nssfId ?? byKey.get('tenant.nssfId')!,
      address: override?.tenant?.address ?? brand.address ?? byKey.get('tenant.address')!,
      phone: override?.tenant?.phone ?? brand.phone ?? byKey.get('tenant.phone')!,
    },
    document: {
      issueDate: override?.document?.issueDate ?? byKey.get('document.issueDate')!,
      referenceNo: override?.document?.referenceNo ?? byKey.get('document.referenceNo')!,
    },
  };
}

function defaultSignatures(config: DocumentTemplateConfig): DocumentSignatureLabel[] {
  if (config.signatureLabels && config.signatureLabels.length >= 2) {
    return config.signatureLabels.slice(0, config.signatureColumns);
  }
  const base: DocumentSignatureLabel[] = [
    { roleEn: 'Employer / HR Manager', roleKh: 'ហត្ថលេខាអ្នកគ្រប់គ្រង' },
    { roleEn: 'Employee', roleKh: 'ហត្ថលេខាបុគ្គលិក' },
  ];
  if (config.signatureColumns === 3) {
    base.splice(1, 0, { roleEn: 'Department Head', roleKh: 'ប្រធានផ្នែក' });
  }
  return base;
}

export function resolveSafeAccentHex(
  config: DocumentTemplateConfig,
  brand: TenantBrandSnapshot,
): string {
  const candidate = config.accentHex ?? brand.primaryHex ?? DEFAULT_ACCENT_HEX;
  const check = validateTenantBranding({ primaryHex: candidate });
  return check.valid && check.primaryHex
    ? check.primaryHex
    : check.suggestedPrimaryHex ?? DEFAULT_ACCENT_HEX;
}

export function buildDocumentPreviewPayload(
  spec: DocumentTemplateRenderSpec,
  sampleOverride?: MergeTokenContext,
): DocumentPreviewPayload {
  const config = documentTemplateConfigSchema.parse(spec.config ?? {});
  const rawBlocks: readonly DocumentBodyBlock[] = spec.bodyBlocks
    ? documentBodyBlocksSchema.parse(spec.bodyBlocks)
    : [];
  const context = buildSampleMergeContext(
    spec.brand,
    sampleOverride ?? spec.mergeContext,
  );
  const accentHex = resolveSafeAccentHex(config, spec.brand);
  const blocks = interpolateBodyBlocks(rawBlocks, context);
  const resolvedTokens = buildResolvedTokenMap(context);
  const title = DOC_TITLES[spec.docType];
  const signatures = defaultSignatures(config);
  const footerNoteEn = interpolateMergeTokens(config.footerNoteEn ?? '', context, { maxLength: 400 }).text;
  const footerNoteKh = interpolateMergeTokens(config.footerNoteKh ?? '', context, { maxLength: 400 }).text;

  const header = {
    companyNameEn: sanitizePlainDocumentText(spec.brand.companyName, 200).text,
    companyNameKh: sanitizePlainDocumentText(spec.brand.khmerName, 200).text,
    branchSuffix:
      config.showBranchSuffix && spec.brand.branchSuffix
        ? sanitizePlainDocumentText(spec.brand.branchSuffix, 120).text
        : null,
    taxId:
      config.showTaxNssfId && spec.brand.taxId
        ? sanitizePlainDocumentText(spec.brand.taxId, 64).text
        : null,
    nssfId:
      config.showTaxNssfId && spec.brand.nssfId
        ? sanitizePlainDocumentText(spec.brand.nssfId, 64).text
        : null,
    address: spec.brand.address ? sanitizePlainDocumentText(spec.brand.address, 240).text : null,
    phone: spec.brand.phone ? sanitizePlainDocumentText(spec.brand.phone, 64).text : null,
    logoUrl: spec.brand.logoUrl ?? null,
    stampUrl: config.showCompanyStamp ? (spec.brand.stampUrl ?? null) : null,
    documentTitleEn: title.en,
    documentTitleKh: title.kh,
    issueDate: resolvedTokens['document.issueDate'] ?? '',
    referenceNo: resolvedTokens['document.referenceNo'] ?? '',
  };

  const verificationQrPayload = config.showVerificationQr
    ? sanitizePlainDocumentText(
        spec.verificationHash ?? `NEXHR:${spec.docType}:${header.referenceNo}`,
        180,
      ).text
    : null;

  const blocksHtml = blocks
    .map((b) => {
      const heading =
        config.languageMode === 'KM_ONLY'
          ? escapeHtml(b.headingKh)
          : config.languageMode === 'EN_ONLY'
            ? escapeHtml(b.headingEn)
            : `${escapeHtml(b.headingKh)} / ${escapeHtml(b.headingEn)}`;
      const body =
        config.languageMode === 'KM_ONLY'
          ? `<p>${escapeHtml(b.bodyKh)}</p>`
          : config.languageMode === 'EN_ONLY'
            ? `<p>${escapeHtml(b.bodyEn)}</p>`
            : `<p>${escapeHtml(b.bodyKh)}</p><p>${escapeHtml(b.bodyEn)}</p>`;
      return `<section><h3>${heading}</h3>${body}</section>`;
    })
    .join('');

  const htmlPreview = [
    `<article data-doc-type="${spec.docType}" data-preset="${spec.layoutPreset}" data-paper="${config.paperSize}" style="--doc-accent:${accentHex}">`,
    `<header><h1>${escapeHtml(header.companyNameKh)}</h1><h2>${escapeHtml(header.companyNameEn)}</h2><p>${escapeHtml(title.kh)} / ${escapeHtml(title.en)}</p></header>`,
    blocksHtml,
    `<footer>${escapeHtml(footerNoteKh)} ${escapeHtml(footerNoteEn)}</footer>`,
    `</article>`,
  ].join('');

  return {
    docType: spec.docType,
    layoutPreset: spec.layoutPreset,
    config,
    accentHex,
    header,
    blocks,
    signatures,
    footerNoteEn,
    footerNoteKh,
    verificationQrPayload,
    resolvedTokens,
    htmlPreview,
  };
}
