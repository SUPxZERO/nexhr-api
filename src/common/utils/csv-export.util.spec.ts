import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  HARD_MAX_EXPORT_ROWS,
  UTF8_BOM,
  buildContentDispositionHeader,
  buildUtf8BomCsv,
  parseCsvBuffer,
  parseCsvText,
  sanitizeCsvCell,
} from './csv-export.util';

describe('csv-export.util', () => {
  describe('sanitizeCsvCell (CWE-1236 + RFC 4180)', () => {
    it('neutralizes formula triggers including leading whitespace, tabs, CR, and LF', () => {
      expect(sanitizeCsvCell('=1+1')).toBe("'=1+1");
      expect(sanitizeCsvCell(' =1+1')).toBe("' =1+1");
      expect(sanitizeCsvCell('   +1+1')).toBe("'   +1+1");
      expect(sanitizeCsvCell('-2+3')).toBe("'-2+3");
      expect(sanitizeCsvCell('@SUM(1+1)')).toBe("'@SUM(1+1)");
      expect(sanitizeCsvCell('\t=1+1')).toBe("'\t=1+1");
      expect(sanitizeCsvCell('\tplain')).toBe("'\tplain");
      expect(sanitizeCsvCell('\r+1')).toBe(`"'\r+1"`);
      expect(sanitizeCsvCell('\n=cmd')).toBe(`"'\n=cmd"`);
      expect(sanitizeCsvCell('  \t\n=cmd|\' /C calc\'!A0')).toBe(
        `"'\u0020\u0020\t\n=cmd|' /C calc'!A0"`,
      );
      expect(sanitizeCsvCell('=HYPERLINK("https://evil.example","click")')).toBe(
        `"'=HYPERLINK(""https://evil.example"",""click"")"`,
      );
    });

    it('escapes RFC 4180 special characters and preserves Khmer Unicode cleanly', () => {
      expect(sanitizeCsvCell(null)).toBe('');
      expect(sanitizeCsvCell(undefined)).toBe('');
      expect(sanitizeCsvCell('សុខ ដារ៉ា')).toBe('សុខ ដារ៉ា');
      expect(sanitizeCsvCell('Phnom Penh, Cambodia')).toBe(
        '"Phnom Penh, Cambodia"',
      );
      expect(sanitizeCsvCell('He said "សួស្តី"')).toBe('"He said ""សួស្តី"""');
      expect(sanitizeCsvCell('line1\nline2')).toBe('"line1\nline2"');
      expect(sanitizeCsvCell(new Date('2026-04-01T00:00:00.000Z'))).toBe(
        '2026-04-01T00:00:00.000Z',
      );
      expect(sanitizeCsvCell(1234567890123456789n)).toBe('1234567890123456789');
      expect(sanitizeCsvCell({ a: 1, seq: 9n })).toBe('"{""a"":1,""seq"":""9""}"');
    });
  });

  describe('buildUtf8BomCsv', () => {
    it('always prepends UTF-8 BOM, sanitizes headers & rows, and uses CRLF', () => {
      const csv = buildUtf8BomCsv(
        ['employee_code', '=malicious_header', 'full_name_kh'],
        [
          ['JL-001', ' =SUM(A1:A2)', 'សុខ ដារ៉ា'],
          ['JL-002', 'Normal, "quoted"', 'ចន្ទ សុភា'],
        ],
      );

      expect(csv.startsWith(UTF8_BOM)).toBe(true);
      const lines = csv.slice(1).split('\r\n');
      expect(lines).toEqual([
        "employee_code,'=malicious_header,full_name_kh",
        "JL-001,' =SUM(A1:A2),សុខ ដារ៉ា",
        'JL-002,"Normal, ""quoted""",ចន្ទ សុភា',
      ]);
    });

    it('fails closed with BadRequestException when row count exceeds maxRows cap', () => {
      expect(() =>
        buildUtf8BomCsv(['id'], [['1'], ['2'], ['3']], { maxRows: 2 }),
      ).toThrow(BadRequestException);

      expect(() =>
        buildUtf8BomCsv(['id'], [['1']], { maxRows: 0 }),
      ).toThrow(BadRequestException);

      expect(() =>
        buildUtf8BomCsv(['id'], [['1']], { maxRows: HARD_MAX_EXPORT_ROWS + 1 }),
      ).toThrow(BadRequestException);

      expect(DEFAULT_MAX_EXPORT_ROWS).toBe(10_000);
    });
  });

  describe('buildContentDispositionHeader', () => {
    it('strips CRLF, quotes, semicolons, control chars, and path separators', () => {
      const injected =
        '../../etc/passwd\r\nSet-Cookie: pwn=1; filename="evil.exe"\\test.csv';
      const header = buildContentDispositionHeader(injected);

      expect(header).not.toMatch(/[\r\n\0]/);
      expect(header).toMatch(/^attachment; filename="[A-Za-z0-9._-]+"; filename\*=UTF-8''[^"\r\n;]+$/);
      expect(header).not.toContain('..');
      expect(header).not.toContain('/');
      expect(header).not.toContain('\\');
    });

    it('emits ASCII fallback and RFC 5987 UTF-8 filename for Khmer names', () => {
      const header = buildContentDispositionHeader('របាយការណ៍-2026.csv');
      expect(header).toContain('attachment; filename="2026.csv";');
      expect(header).toContain(
        `filename*=UTF-8''${encodeURIComponent('របាយការណ៍-2026.csv')}`,
      );

      const pureKhmer = buildContentDispositionHeader('របាយការណ៍.csv');
      expect(pureKhmer).toContain('attachment; filename="export.csv";');
      expect(pureKhmer).toContain("filename*=UTF-8''");

      const empty = buildContentDispositionHeader('   ...   ');
      expect(empty).toBe(
        `attachment; filename="export.csv"; filename*=UTF-8''export.csv`,
      );
    });
  });

  describe('parseCsvBuffer & parseCsvText', () => {
    it('parses UTF-8 BOM, Khmer text, RFC 4180 multiline quoted fields, and tracks exact physical lineNumber', () => {
      const raw =
        `${UTF8_BOM}code,name_kh,notes\r\n` +
        `JL-001,សុខ ដារ៉ា,"Line 1\r\nLine 2 ""quoted"", ok"\r\n` +
        `JL-002,ចន្ទ សុភា,Simple\r\n`;
      const result = parseCsvBuffer(Buffer.from(raw, 'utf8'), {
        maxBytes: 1024 * 1024,
        maxRows: 100,
        requiredHeaders: ['code', 'name_kh'],
      });

      expect(result.hadBom).toBe(true);
      expect(result.headers).toEqual(['code', 'name_kh', 'notes']);
      expect(result.totalRows).toBe(2);
      expect(result.rows[0]).toEqual({
        lineNumber: 2,
        rowNumber: 1,
        cells: ['JL-001', 'សុខ ដារ៉ា', 'Line 1\r\nLine 2 "quoted", ok'],
        values: {
          code: 'JL-001',
          name_kh: 'សុខ ដារ៉ា',
          notes: 'Line 1\r\nLine 2 "quoted", ok',
        },
      });
      // Row 2 physically starts on line 4 because Row 1's quoted field spanned lines 2-3.
      expect(result.rows[1].lineNumber).toBe(4);
      expect(result.rows[1].rowNumber).toBe(2);
      expect(result.rows[1].values).toEqual({
        code: 'JL-002',
        name_kh: 'ចន្ទ សុភា',
        notes: 'Simple',
      });
    });

    it('rejects null bytes, binary files (PNG/ZIP/invalid UTF-8), empty, and oversized buffers', () => {
      expect(() =>
        parseCsvBuffer(Buffer.alloc(0), { maxBytes: 100, maxRows: 10 }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvBuffer(Buffer.from('a,b\n1,2', 'utf8'), {
          maxBytes: 4,
          maxRows: 10,
        }),
      ).toThrow(BadRequestException);

      // Null byte inside CSV
      expect(() =>
        parseCsvBuffer(Buffer.from('a,b\n1\x00,2', 'utf8'), {
          maxBytes: 1024,
          maxRows: 10,
        }),
      ).toThrow(BadRequestException);

      // ZIP / XLSX magic header (PK\x03\x04)
      expect(() =>
        parseCsvBuffer(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]), {
          maxBytes: 1024,
          maxRows: 10,
        }),
      ).toThrow(BadRequestException);

      // Invalid UTF-8 byte sequence
      expect(() =>
        parseCsvBuffer(Buffer.from([0x61, 0x2c, 0x62, 0x0a, 0xff, 0xfe]), {
          maxBytes: 1024,
          maxRows: 10,
        }),
      ).toThrow(BadRequestException);
    });

    it('enforces maxRows cap, requiredHeaders, duplicate headers, malformed quotes, and prototype-pollution headers', () => {
      expect(() =>
        parseCsvText('a,b\n1,2\n3,4\n5,6', { maxBytes: 1024, maxRows: 2 }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvText('a,b\n1,2', {
          maxBytes: 1024,
          maxRows: 10,
          requiredHeaders: ['a', 'missing_col'],
        }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvText('a,A\n1,2', { maxBytes: 1024, maxRows: 10 }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvText('a,b\n"unterminated,2', { maxBytes: 1024, maxRows: 10 }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvText('a,b\nfoo"bar,2', { maxBytes: 1024, maxRows: 10 }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvText('__proto__,name\nx,y', { maxBytes: 1024, maxRows: 10 }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvText('constructor,name\nx,y', { maxBytes: 1024, maxRows: 10 }),
      ).toThrow(BadRequestException);

      expect(() =>
        parseCsvText('prototype,name\nx,y', { maxBytes: 1024, maxRows: 10 }),
      ).toThrow(BadRequestException);
    });
  });
});
