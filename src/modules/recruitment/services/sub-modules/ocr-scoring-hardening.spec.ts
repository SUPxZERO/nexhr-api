import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import { writeFile } from 'node:fs/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  HybridScoringTaxonomyService,
  MAX_RECENCY_MULTIPLIER,
  MAX_RUBRIC_WEIGHT,
  normalizeRubricConfig,
  type EducationTier,
} from './hybrid-scoring-taxonomy.service';
import { JobPipelineBlindScreeningService } from './job-pipeline-blind-screening.service';
import {
  MAX_PDF_PAGES,
  buildSanitizedExecEnv,
  inspectDocxZipSafety,
  inspectPdfOperatorListAnomalies,
  ZeroCostParserOcrService,
} from './zero-cost-parser-ocr.service';

function buildMinimalSyntheticPdf(streamContent: string): Buffer {
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n',
    `5 0 obj << /Length ${Buffer.byteLength(streamContent, 'latin1')} >> stream\n${streamContent}\nendstream endobj\n`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(pdf.length);
    pdf += o;
  }
  const xrefPos = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}

interface SyntheticZipEntry {
  name: string;
  compressedSize?: number;
  uncompressedSize?: number;
  flags?: number;
}

function buildSyntheticZip(entries: SyntheticZipEntry[]): Buffer {
  const cdChunks: Buffer[] = [];
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0); // Central directory signature
    header.writeUInt16LE(entry.flags ?? 0, 8);
    header.writeUInt32LE(entry.compressedSize ?? 100, 20);
    header.writeUInt32LE(entry.uncompressedSize ?? 200, 24);
    header.writeUInt16LE(nameBuf.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    cdChunks.push(header, nameBuf);
  }
  const cd = Buffer.concat(cdChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(0, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([cd, eocd]);
}

describe('ZeroCostParserOcrService Security Hardening', () => {
  it('accepts valid OOXML ZIP metadata and rejects zip bombs, traversal, encrypted entries, and non-OOXML archives', () => {
    const valid = buildSyntheticZip([
      { name: '[Content_Types].xml', compressedSize: 200, uncompressedSize: 500 },
      { name: 'word/document.xml', compressedSize: 1000, uncompressedSize: 5000 },
    ]);
    expect(() => inspectDocxZipSafety(valid)).not.toThrow();

    const truncated = Buffer.from('PK\x03\x04short');
    expect(() => inspectDocxZipSafety(truncated)).toThrow(BadRequestException);

    const traversal = buildSyntheticZip([
      { name: '[Content_Types].xml' },
      { name: '../etc/passwd' },
    ]);
    expect(() => inspectDocxZipSafety(traversal)).toThrow(BadRequestException);

    const encrypted = buildSyntheticZip([
      { name: '[Content_Types].xml', flags: 0x01 },
    ]);
    expect(() => inspectDocxZipSafety(encrypted)).toThrow(BadRequestException);

    const nonOoxml = buildSyntheticZip([
      { name: 'payload.txt', compressedSize: 10, uncompressedSize: 20 },
    ]);
    expect(() => inspectDocxZipSafety(nonOoxml)).toThrow(BadRequestException);

    // Non-DOCX OOXML archive (e.g. XLSX/PPTX missing word/document.xml) MUST be rejected
    const xlsxDisguisedAsDocx = buildSyntheticZip([
      { name: '[Content_Types].xml', compressedSize: 100, uncompressedSize: 200 },
      { name: 'xl/workbook.xml', compressedSize: 100, uncompressedSize: 200 },
    ]);
    expect(() => inspectDocxZipSafety(xlsxDisguisedAsDocx)).toThrow(
      BadRequestException,
    );

    const zipBomb = buildSyntheticZip([
      {
        name: 'word/document.xml',
        compressedSize: 1024,
        uncompressedSize: 200 * 1024 * 1024, // 200 MB uncompressed / 1 KB compressed
      },
    ]);
    expect(() => inspectDocxZipSafety(zipBomb)).toThrow(PayloadTooLargeException);
  });

  it('rejects PDFs exceeding MAX_PDF_PAGES and fileNames containing NUL bytes', async () => {
    const parser = new ZeroCostParserOcrService();
    (parser as unknown as { loadUnpdf: () => Promise<unknown> }).loadUnpdf = vi.fn(
      async () => ({
        extractText: async () => ({
          totalPages: MAX_PDF_PAGES + 1,
          text: 'oversized pdf',
        }),
      }),
    );

    await expect(
      parser.extractTextFromBuffer(
        Buffer.from('%PDF-1.7\nbody', 'utf8'),
        'huge-pages.pdf',
        'application/pdf',
      ),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);

    expect(() =>
      parser.resolveAllowedMimeType(
        'evil\0.txt',
        new Uint8Array(Buffer.from('hello', 'utf8')),
        'text/plain',
      ),
    ).toThrow(BadRequestException);
  });

  it('JobPipelineBlindScreeningService.applyBlindScreeningMask strips all PII unless blindMode=false AND hasPiiUnmask=true', () => {
    const blindSvc = new JobPipelineBlindScreeningService();
    const rawPii = {
      name: 'Sokha Chan',
      email: 'sokha@example.kh',
      phone: '+855 12 345 678',
      photo: 'https://cdn.example.kh/photo.jpg',
      gender: 'Female',
      nationalId: 'KH-12345678',
      address: '#10 St 271 Phnom Penh',
      fileName: 'sokha-cv.pdf',
    };

    const blindDefault = blindSvc.applyBlindScreeningMask(rawPii, 'ANON-1234ABCD', {
      blindMode: true,
      hasPiiUnmask: true,
    });
    expect(blindDefault.effectiveBlindMode).toBe(true);
    expect(blindDefault.candidate).toBeNull();
    expect(blindDefault.exportIdentity).toEqual({
      candidateName: 'ANON-1234ABCD',
      email: 'ANON-1234ABCD',
      phone: 'ANON-1234ABCD',
    });

    const missingGrant = blindSvc.applyBlindScreeningMask(rawPii, 'ANON-1234ABCD', {
      blindMode: false,
      hasPiiUnmask: false,
    });
    expect(missingGrant.effectiveBlindMode).toBe(true);
    expect(missingGrant.candidate).toBeNull();
    expect(missingGrant.exportIdentity.candidateName).toBe('ANON-1234ABCD');

    const unmasked = blindSvc.applyBlindScreeningMask(rawPii, 'ANON-1234ABCD', {
      blindMode: false,
      hasPiiUnmask: true,
    });
    expect(unmasked.effectiveBlindMode).toBe(false);
    expect(unmasked.candidate).toEqual({
      name: 'Sokha Chan',
      email: 'sokha@example.kh',
      phone: '+855 12 345 678',
      fileName: 'sokha-cv.pdf',
    });
    expect(unmasked.exportIdentity).toEqual({
      candidateName: 'Sokha Chan',
      email: 'sokha@example.kh',
      phone: '+855 12 345 678',
    });
  });

  it('strips secrets from pdftoppm execFile environment allowlist', () => {
    const env = buildSanitizedExecEnv({
      PATH: '/usr/bin',
      HOME: '/tmp',
      DATABASE_URL: 'postgres://secret',
      JWT_SECRET: 'top-secret',
      AWS_SECRET_ACCESS_KEY: 'aws-secret',
    });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.HOME).toBe('/tmp');
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.JWT_SECRET).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
  });

  it('passes shell: false, maxBuffer, and sanitized env to pdfExecFile and guards NaN page counts', async () => {
    const service = new ZeroCostParserOcrService();
    const execSpy = vi.fn(async () => ({ stdout: '', stderr: '' }));
    (service as unknown as { pdfExecFile: typeof execSpy }).pdfExecFile = execSpy;

    const prevSecret = process.env.DATABASE_URL;
    process.env.DATABASE_URL = 'postgres://should-not-leak';
    try {
      await service.rasterizePdfToPngPages(Buffer.from('%PDF-1.4\n'), Number.NaN);
    } finally {
      if (prevSecret === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prevSecret;
      }
    }

    expect(execSpy).toHaveBeenCalledTimes(1);
    const [file, args, options] = execSpy.mock.calls[0] as unknown as [
      string,
      string[],
      { shell?: boolean; maxBuffer?: number; timeout?: number; env?: NodeJS.ProcessEnv },
    ];
    expect(file).toBe('pdftoppm');
    expect(args).toContain('-l');
    expect(options.shell).toBe(false);
    expect(options.maxBuffer).toBe(4 * 1024 * 1024);
    expect(options.timeout).toBe(30_000);
    expect(options.env?.DATABASE_URL).toBeUndefined();

    const decision = service.shouldTriggerLocalOcr(Number.NaN, Number.NaN);
    expect(Number.isFinite(decision.charsPerPage)).toBe(true);
    expect(decision.charsPerPage).toBe(0);

    const parsed = service.parseCv({
      fileName: 'cv.txt',
      extractedText: 'Summary\nHello',
      pageCount: Number.NaN,
    });
    expect(parsed.pageCount).toBe(1);
  });
});

describe('HybridScoringTaxonomyService Hardening', () => {
  const service = new HybridScoringTaxonomyService();

  it('sanitizes invalid BM25+ parameters passed directly to computeBm25PlusScore', () => {
    const score = service.computeBm25PlusScore(
      'Cambodia Labor Law NSSF',
      'Experienced with Cambodia Labor Law and NSSF compliance.',
      { k1: -5, b: 2.5, delta: Number.NaN, avgDocLength: 0 },
    );
    expect(Number.isFinite(score)).toBe(true);
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThanOrEqual(100);
  });

  it('handles prototype keys safely in matchSkillsWithTrie without throwing TypeError', () => {
    const result = service.matchSkillsWithTrie(
      'toString constructor __proto__ nssf',
      ['toString', 'constructor', '__proto__', 'nssf'],
      { toString: ['x'], constructor: ['y'] },
    );
    expect(result.matchedSkills).toContain('nssf');
  });

  it('returns 0 cosine similarity when embeddings contain NaN or Infinity', () => {
    expect(service.computeCosineSimilarity([1, Number.NaN], [1, 1])).toBe(0);
    expect(service.computeCosineSimilarity([Number.POSITIVE_INFINITY, 0], [1, 0])).toBe(0);
  });

  it('caps extreme rubric weights and recency multipliers and handles invalid educationTier safely', () => {
    const rubric = normalizeRubricConfig({
      detWeight: 1e9,
      bm25Weight: -10,
      semanticWeight: Number.POSITIVE_INFINITY,
      recencyMultipliers: { current: 999, recent: -2, older: Number.NaN },
    });
    expect(rubric.detWeight).toBe(MAX_RUBRIC_WEIGHT);
    expect(rubric.bm25Weight).toBe(0);
    expect(rubric.semanticWeight).toBe(0.25);
    expect(rubric.recencyMultipliers?.current).toBe(MAX_RECENCY_MULTIPLIER);
    expect(rubric.recencyMultipliers?.recent).toBe(0);
    expect(rubric.recencyMultipliers?.older).toBe(0.8);

    const evalResult = service.evaluateCandidate({
      cvText: 'Cambodia Labor Law NSSF',
      requiredSkills: ['NSSF'],
      jobDescriptionText: 'HR Officer NSSF',
      rubric,
      yearsSinceRelevantExperience: Number.NaN,
      educationTier: 'toString' as unknown as EducationTier,
    });
    expect(Number.isFinite(evalResult.scores.compositeScore)).toBe(true);
    expect(Number.isFinite(evalResult.scores.educationScore)).toBe(true);
    expect(evalResult.externalApiCalls).toBe(0);
    expect(evalResult.marginalCostUsd).toBe(0);
  });
});

describe('ZeroCostParserOcrService Wave 1A Glass-Box Parser & Operator Inspection', () => {
  it('preserves inline content after colon/dash on EN and Khmer section headers without breaking narrative prose', () => {
    const parser = new ZeroCostParserOcrService();
    const segmented = parser.segmentSections(
      [
        'Summary: Dedicated payroll specialist with 5 years in Cambodia.',
        'Experience working across multi-branch factories in Phnom Penh.',
        'Skills: TypeScript, NestJS, PostgreSQL',
        'ជំនាញ៖ គណនេយ្យ, ប.ស.ស, ច្បាប់ការងារកម្ពុជា',
        'Education - Bachelor of Accounting',
        'Languages: Khmer, English',
      ].join('\n'),
    );

    expect(segmented.SUMMARY).toContain('Dedicated payroll specialist');
    // Narrative sentence starting with "Experience working..." stays inside SUMMARY (not swallowed)
    expect(segmented.SUMMARY).toContain('Experience working across multi-branch');
    expect(segmented.SKILLS).toContain('TypeScript, NestJS, PostgreSQL');
    expect(segmented.SKILLS).toContain('គណនេយ្យ, ប.ស.ស');
    expect(segmented.EDUCATION).toContain('Bachelor of Accounting');
    expect(segmented.LANGUAGES).toContain('Khmer, English');
  });

  it('triggers per-page OCR ONLY on sparse pages of mixed digital + scanned PDFs while preserving digital pages', async () => {
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ocrRunner = vi.fn(
      async () => 'Scanned Page 2 OCR\nជំនាញ៖ ប.ស.ស, ច្បាប់ការងារកម្ពុជា',
    );
    const parser = new ZeroCostParserOcrService(ocrRunner);

    // Mixed 3-page PDF: page 1 digital (120+ chars), page 2 scanned (0 chars), page 3 digital (100+ chars)
    (parser as unknown as { loadUnpdf: () => Promise<unknown> }).loadUnpdf = vi.fn(
      async () => ({
        extractText: async () => ({
          totalPages: 3,
          text: [
            'Page 1 Digital Summary: Senior HR & Payroll Officer with extensive experience managing Cambodian Labor Law compliance and monthly payroll.',
            '   ',
            'Page 3 Digital Education: Bachelor of Business Administration from Norton University, Phnom Penh, Cambodia.',
          ],
        }),
      }),
    );

    const execSpy = vi.fn(async (_bin: string, args: readonly string[]) => {
      // Must target ONLY page 2 (-f 2 -l 2)
      expect(_bin).toBe('pdftoppm');
      expect(args.slice(0, 6)).toEqual(['-png', '-r', '200', '-f', '2', '-l']);
      expect(args[6]).toBe('2');
      const prefix = args[8]!;
      await writeFile(`${prefix}-2.png`, fakePng);
      return { stdout: '', stderr: '' };
    });
    (parser as unknown as { pdfExecFile: typeof execSpy }).pdfExecFile = execSpy;

    const parsed = await parser.extractTextFromBuffer(
      Buffer.from('%PDF-1.7\nmixed-digital-scanned', 'utf8'),
      'mixed-cv.pdf',
      'application/pdf',
    );

    expect(execSpy).toHaveBeenCalledTimes(1);
    expect(ocrRunner).toHaveBeenCalledTimes(1);
    expect(parsed.usedOcr).toBe(true);
    expect(parsed.ocrPages).toEqual([2]);
    expect(parsed.rawText).toContain('Page 1 Digital Summary');
    expect(parsed.rawText).toContain('Scanned Page 2 OCR');
    expect(parsed.rawText).toContain('Page 3 Digital Education');
    expect(parsed.sections.SKILLS).toContain('ប.ស.ស');
  });

  it('extracts normalized [0..1] PDF bounding boxes and detects white-on-white, micro-font, and off-page operator anomalies on a real synthetic PDF', async () => {
    const parser = new ZeroCostParserOcrService();
    const stream = [
      'BT',
      '/F1 12 Tf 0 0 0 rg 1 0 0 1 72 720 Tm (EXPERIENCE) Tj',
      '/F1 11 Tf 0 0 0 rg 1 0 0 1 72 700 Tm (Senior HR Officer at JL Enterprise managing NSSF and Payroll compliance) Tj',
      '1 1 1 rg /F1 10 Tf 1 0 0 1 72 680 Tm (hidden white text kubernetes rust) Tj',
      '0 0 0 rg /F1 1.5 Tf 1 0 0 1 72 660 Tm (micro font stuffed keywords) Tj',
      '0 0 0 rg /F1 10 Tf 1 0 0 1 -150 640 Tm (offpage secret text) Tj',
      'ET',
    ].join('\n');
    const pdfBuffer = buildMinimalSyntheticPdf(stream);

    const parsed = await parser.extractTextFromBuffer(
      pdfBuffer,
      'adversarial-cv.pdf',
      'application/pdf',
    );

    expect(parsed.pageCount).toBe(1);
    expect(parsed.pageTextSpans).toBeDefined();
    expect(parsed.pageTextSpans!.length).toBeGreaterThanOrEqual(2);
    for (const span of parsed.pageTextSpans!) {
      expect(span.page).toBe(1);
      expect(span.x).toBeGreaterThanOrEqual(0);
      expect(span.x).toBeLessThanOrEqual(1);
      expect(span.top).toBeGreaterThanOrEqual(0);
      expect(span.top).toBeLessThanOrEqual(1);
      expect(span.width).toBeGreaterThanOrEqual(0);
      expect(span.height).toBeGreaterThan(0);
    }

    const anomalyTypes = (parsed.pdfOperatorAnomalies ?? []).map((a) => a.type);
    expect(anomalyTypes).toContain('WHITE_TEXT');
    expect(anomalyTypes).toContain('MICRO_FONT');
    expect(anomalyTypes).toContain('OFF_PAGE_TEXT');
    expect(
      parsed.pdfOperatorAnomalies!.find((a) => a.type === 'WHITE_TEXT')?.snippet,
    ).toContain('hidden white text');
  });

  it('orders multi-column PDF spans in column-aware reading order (left column before right column)', async () => {
    const parser = new ZeroCostParserOcrService();
    const leftLines = [
      { str: 'EXPERIENCE', y: 700 },
      { str: '2022 - Present: HR Lead', y: 675 },
      { str: 'Managed NSSF filings', y: 650 },
      { str: '2019 - 2022: HR Officer', y: 625 },
      { str: 'Handled GDT payroll', y: 600 },
    ];
    const rightLines = [
      { str: 'SKILLS', y: 700 },
      { str: 'Cambodia Labor Law', y: 675 },
      { str: 'Prakas 443', y: 650 },
      { str: 'EDUCATION', y: 625 },
      { str: 'Bachelor of Business', y: 600 },
    ];

    const items = [
      // Interleaved top-to-bottom like raw PDF streams
      ...leftLines.flatMap((l, idx) => [
        { str: l.str, width: 180, height: 11, transform: [11, 0, 0, 11, 40, l.y] },
        {
          str: rightLines[idx].str,
          width: 180,
          height: 11,
          transform: [11, 0, 0, 11, 330, rightLines[idx].y],
        },
      ]),
    ];

    (parser as unknown as { loadUnpdf: () => Promise<unknown> }).loadUnpdf = vi.fn(
      async () => ({
        getDocumentProxy: async () => ({
          numPages: 1,
          getPage: async () => ({
            getViewport: () => ({ width: 612, height: 792, viewBox: [0, 0, 612, 792] }),
            getTextContent: async () => ({ items }),
            getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
          }),
        }),
      }),
    );

    const parsed = await parser.extractTextFromBuffer(
      Buffer.from('%PDF-1.7\nmulti-col', 'utf8'),
      'two-col-cv.pdf',
      'application/pdf',
    );

    expect(parsed.pagesMeta?.[0]?.columnLayout).toBe('MULTI_COLUMN');
    // Left column (EXPERIENCE + GDT payroll) MUST appear completely before right column (SKILLS + Bachelor)
    expect(parsed.rawText.indexOf('Handled GDT payroll')).toBeLessThan(
      parsed.rawText.indexOf('SKILLS'),
    );
    expect(parsed.sections.EXPERIENCE).toContain('Handled GDT payroll');
    expect(parsed.sections.SKILLS).toContain('Prakas 443');
    expect(parsed.sections.EDUCATION).toContain('Bachelor of Business');
  });

  it('detects invisible rendering mode (Tr=3) in inspectPdfOperatorListAnomalies and keeps preprocessImageForOcr fail-open', async () => {
    const anomalies = inspectPdfOperatorListAnomalies(
      {
        fnArray: [31, 38, 37, 42, 44, 32],
        argsArray: [
          null,
          [3],
          ['F1', 10],
          [1, 0, 0, 1, 72, 700],
          [[{ unicode: 'invisible hidden prompt injection' }]],
          null,
        ],
      },
      1,
      { width: 612, height: 792, viewBox: [0, 0, 612, 792] },
    );
    expect(anomalies.some((a) => a.type === 'INVISIBLE_RENDER_MODE')).toBe(true);

    const parser = new ZeroCostParserOcrService();
    const tinyBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const prepared = await parser.preprocessImageForOcr(tinyBuf);
    expect(prepared).toEqual(tinyBuf);
  });
});
