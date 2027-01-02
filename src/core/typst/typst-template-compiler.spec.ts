import { existsSync, readFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  ALLOWLISTED_MERGE_TOKENS,
  DOCUMENT_TEMPLATE_TYPES,
  documentTemplateConfigSchema,
  type DocumentTemplateRenderSpec,
  type TenantBrandSnapshot,
} from './document-template.types';
import {
  assertAllowlistedTokensOnly,
  assertNoTypstInjection,
  extractMergeTokens,
  interpolateBodyBlocks,
  interpolateMergeTokens,
} from './merge-token-interpolator';
import type { TypstExecFileFn } from './typst-payslip.service';
import {
  DEFAULT_TEMPLATE_COMPILE_TIMEOUT_MS,
  TypstTemplateCompilerService,
} from './typst-template-compiler.service';

const SAMPLE_BRAND: TenantBrandSnapshot = {
  companyName: 'JL Enterprise Co., Ltd.',
  khmerName: 'សិប្បកម្ម ជេអិល',
  branchSuffix: 'Phnom Penh HQ',
  taxId: 'K008-902104512',
  nssfId: 'NSSF-PP-008412',
  address: '#45, St. 271, Phnom Penh',
  phone: '+855 23 884 910',
  primaryHex: '#1D5E4C',
  logoUrl: '/api/v1/tenants/current/assets/logo',
  stampUrl: '/api/v1/tenants/current/assets/stamp',
};

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
  0x49, 0x48, 0x44, 0x52,
]);

describe('TypstTemplateCompilerService & Merge Token Anti-Injection', () => {
  it('ships all 7 parameterized Khmer .typ templates with Noto Sans Khmer / Battambang and leading >= 1.65em', () => {
    const dir = path.resolve(__dirname, 'templates');
    const expectedFiles = [
      '_letterhead.typ',
      'payslip-kh.typ',
      'contract-kh.typ',
      'offer-letter-kh.typ',
      'warning-letter-kh.typ',
      'certificate-kh.typ',
      'leave-ot-slip-kh.typ',
    ];

    for (const file of expectedFiles) {
      const fullPath = path.join(dir, file);
      expect(existsSync(fullPath)).toBe(true);
      const src = readFileSync(fullPath, 'utf8');
      expect(src).toContain('1.65em');
      if (file !== '_letterhead.typ') {
        expect(src).toContain('Noto Sans Khmer');
        expect(src).toContain('Battambang');
        expect(src).toContain('sys.inputs.data');
      }
    }
  });

  it('blocks and strips CWE-94 raw Typst directives (#read, #include, #import, #eval) and unknown/prototype tokens', () => {
    expect(ALLOWLISTED_MERGE_TOKENS.length).toBeGreaterThanOrEqual(18);
    expect(() => assertNoTypstInjection('#read("/etc/passwd")')).toThrow(
      /raw Typst directives/i,
    );
    expect(() => assertNoTypstInjection('Hello #include("secret.typ")')).toThrow(
      /raw Typst directives/i,
    );
    expect(() => assertNoTypstInjection('#import "@preview/evil:0.1.0"')).toThrow(
      /raw Typst directives/i,
    );
    expect(() => assertNoTypstInjection('#eval("1+1")')).toThrow(
      /raw Typst directives/i,
    );

    const extracted = extractMergeTokens(
      'Dear {{employee.fullNameEn}}, secret={{__proto__.polluted}} unknown={{db.password}}',
    );
    expect(extracted.valid).toEqual(['employee.fullNameEn']);
    expect(extracted.unknown).toEqual(['__proto__.polluted', 'db.password']);
    expect(() =>
      assertAllowlistedTokensOnly('Bad {{db.password}}'),
    ).toThrow(/disallowed merge token/i);

    const res = interpolateMergeTokens(
      'Employee {{employee.fullNameKh}} ({{employee.code}}) #read("/etc/passwd") #include("../env") {{unknown.key}} earns {{contract.baseSalaryUsd}}',
      {
        employee: {
          fullNameKh: 'សុខ ចាន់ថា #eval("bad")',
          code: 'JL-0042',
        },
        contract: { baseSalaryUsd: 450 },
      },
    );

    expect(res.sanitizedDirectives).toBe(true);
    expect(res.replacedTokens).toEqual([
      'employee.fullNameKh',
      'employee.code',
      'contract.baseSalaryUsd',
    ]);
    expect(res.strippedUnknownTokens).toEqual(['unknown.key']);
    expect(res.text).toContain('សុខ ចាន់ថា');
    expect(res.text).toContain('JL-0042');
    expect(res.text).toContain('$450.00');
    expect(res.text).not.toMatch(/#read|#include|#eval|etc\/passwd|unknown\.key/i);

    const blocks = interpolateBodyBlocks(
      [
        {
          headingEn: 'Clause 1',
          headingKh: 'ប្រការ ១',
          bodyEn: 'Employer: {{tenant.companyName}} #import "x"',
          bodyKh: 'និយោជក៖ {{tenant.khmerName}}',
          enabled: true,
        },
        {
          headingEn: 'Disabled Clause',
          headingKh: 'លាក់',
          bodyEn: 'Should not appear',
          bodyKh: 'លាក់',
          enabled: false,
        },
      ],
      {
        tenant: { companyName: 'JL Enterprise', khmerName: 'សិប្បកម្ម ជេអិល' },
      },
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0].bodyEn).toBe('Employer: JL Enterprise "x"');
    expect(blocks[0].bodyEn).not.toContain('#import');
    expect(blocks[0].bodyKh).toBe('និយោជក៖ សិប្បកម្ម ជេអិល');
  });

  it('builds deterministic split-screen WYSIWYG preview payload with WCAG AA accent snapping', () => {
    const compiler = new TypstTemplateCompilerService();
    const spec: DocumentTemplateRenderSpec = {
      docType: 'CONTRACT_UDC',
      layoutPreset: 'MODERN_EDITORIAL',
      config: documentTemplateConfigSchema.parse({
        paperSize: 'A4',
        logoPosition: 'center',
        languageMode: 'BILINGUAL',
        signatureColumns: 3,
        accentHex: '#FACC15', // Low contrast -> must auto-snap to AA!
        footerNoteEn: 'Issued by {{tenant.companyName}}',
        footerNoteKh: 'ចេញដោយ {{tenant.khmerName}}',
      }),
      bodyBlocks: [
        {
          headingEn: 'Compensation',
          headingKh: 'ប្រាក់បៀវត្ស',
          bodyEn: '{{employee.fullNameEn}} receives {{contract.baseSalaryUsd}}.',
          bodyKh: '{{employee.fullNameKh}} ទទួលបាន {{contract.baseSalaryUsd}}។',
          enabled: true,
        },
      ],
      brand: SAMPLE_BRAND,
    };

    const preview = compiler.buildPreviewPayload(spec);
    expect(preview.docType).toBe('CONTRACT_UDC');
    expect(preview.layoutPreset).toBe('MODERN_EDITORIAL');
    expect(preview.accentHex).not.toBe('#FACC15');
    expect(preview.signatures).toHaveLength(3);
    expect(preview.blocks[0].bodyEn).toContain('Sok Chantha receives $450.00');
    expect(preview.blocks[0].bodyKh).toContain('សុខ ចាន់ថា ទទួលបាន $450.00');
    expect(preview.footerNoteEn).toBe('Issued by JL Enterprise Co., Ltd.');
    expect(preview.htmlPreview).toContain('data-doc-type="CONTRACT_UDC"');
    expect(preview.verificationQrPayload).toContain('NEXHR:CONTRACT_UDC:');
  });

  it('sandboxes typst compile with 8000ms timeout, JSON-only data, raster magic-byte validation, and temp dir cleanup', async () => {
    let capturedWorkDir = '';
    let capturedDataJson = '';
    const execSpy = vi.fn<TypstExecFileFn>(async (_bin, args, opts) => {
      if (args[0] === '--version') {
        return { stdout: 'typst 0.13.1', stderr: '' };
      }
      expect(opts.shell).toBe(false);
      expect(opts.timeout).toBe(DEFAULT_TEMPLATE_COMPILE_TIMEOUT_MS);
      expect(opts.killSignal).toBe('SIGKILL');
      capturedWorkDir = args[args.indexOf('--root') + 1];
      capturedDataJson = await readFile(
        path.join(capturedWorkDir, 'data.json'),
        'utf8',
      );
      expect(existsSync(path.join(capturedWorkDir, 'logo.png'))).toBe(true);
      expect(existsSync(path.join(capturedWorkDir, 'stamp.png'))).toBe(true);
      expect(existsSync(path.join(capturedWorkDir, '_letterhead.typ'))).toBe(true);
      await writeFile(args[args.length - 1], Buffer.from('%PDF-1.4\nOK\n%%EOF'));
      return { stdout: '', stderr: '' };
    });

    const compiler = new TypstTemplateCompilerService({
      typstBin: 'typst',
      execFileFn: execSpy,
    });

    const compiled = await compiler.compileDocumentPdf(
      {
        docType: 'OFFER_LETTER',
        layoutPreset: 'CAMBODIA_OFFICIAL',
        config: { paperSize: 'A4', logoPosition: 'left', showCompanyStamp: true },
        bodyBlocks: [
          {
            headingEn: 'Offer',
            headingKh: 'ការផ្តល់ជូន',
            bodyEn: 'Welcome {{employee.fullNameEn}} #read("/etc/shadow")',
            bodyKh: 'សូមស្វាគមន៍ {{employee.fullNameKh}}',
            enabled: true,
          },
        ],
        brand: SAMPLE_BRAND,
      },
      { logoBytes: VALID_PNG_BYTES, stampBytes: VALID_PNG_BYTES },
    );

    expect(compiled.renderer).toBe('typst');
    expect(compiled.buffer.toString('utf8')).toContain('%PDF-1.4');
    expect(capturedDataJson).toContain('"logoFile":"logo.png"');
    expect(capturedDataJson).toContain('"stampFile":"stamp.png"');
    expect(capturedDataJson).not.toContain('#read');
    expect(existsSync(capturedWorkDir)).toBe(false);

    // Rejects non-raster / SVG logo bytes
    await expect(
      compiler.compileDocumentPdf(
        {
          docType: 'OFFER_LETTER',
          layoutPreset: 'CAMBODIA_OFFICIAL',
          config: {},
          brand: SAMPLE_BRAND,
        },
        { logoBytes: Buffer.from('<svg onload="alert(1)"></svg>', 'utf8') },
      ),
    ).rejects.toThrow(/Invalid logo binary/i);
  });

  it('produces valid fallback-dev-pdf across all 7 DocumentTemplateTypes when typst binary is unavailable', async () => {
    const missingTypst = vi.fn<TypstExecFileFn>(async () => {
      throw new Error('ENOENT');
    });
    const compiler = new TypstTemplateCompilerService({
      typstBin: 'nonexistent-typst',
      execFileFn: missingTypst,
    });

    for (const docType of DOCUMENT_TEMPLATE_TYPES) {
      const res = await compiler.compileDocumentPdf({
        docType,
        layoutPreset: docType === 'LEAVE_OT_SLIP' ? 'COMPACT_A5' : 'CAMBODIA_OFFICIAL',
        config: {},
        brand: SAMPLE_BRAND,
      });
      expect(res.renderer).toBe('fallback-dev-pdf');
      expect(res.docType).toBe(docType);
      const pdf = res.buffer.toString('utf8');
      expect(pdf.startsWith('%PDF-1.4')).toBe(true);
      expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true);
    }
  });
});
