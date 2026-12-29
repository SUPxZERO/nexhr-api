import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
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
  ZeroCostParserOcrService,
} from './zero-cost-parser-ocr.service';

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
