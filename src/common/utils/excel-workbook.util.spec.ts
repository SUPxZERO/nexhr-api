import { BadRequestException } from '@nestjs/common';
import { deflateRawSync } from 'node:zlib';
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Workbook, type Buffer as ExcelJsBuffer, type DataValidation } from 'exceljs';
import { describe, expect, it } from 'vitest';
import {
  MAX_SPREADSHEET_BASE64_LENGTH,
  SPREADSHEET_FORMATS,
  SpreadsheetFormatQueryDto,
  SpreadsheetImportRequestDto,
  spreadsheetFormatQuerySchema,
  spreadsheetImportRequestSchema,
} from '../dto/spreadsheet-io.dto';
import { UTF8_BOM } from './csv-export.util';
import {
  CSV_MIME_TYPE,
  DEFAULT_MAX_XLSX_COMPRESSION_RATIO,
  DEFAULT_MAX_XLSX_UNCOMPRESSED_BYTES,
  DEFAULT_MAX_XLSX_UPLOAD_BYTES,
  DEFAULT_MAX_XLSX_ZIP_ENTRIES,
  XLSX_MIME_TYPE,
  buildStyledExcelWorkbook,
  buildTwoSheetTemplateWorkbook,
  excelColumnIndexToLetter,
  formatPhnomPenhTimestamp,
  inspectZipSafety,
  parseSpreadsheetFormat,
  parseSpreadsheetUpload,
  sanitizeExcelCellValue,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from './excel-workbook.util';

interface SyntheticZipEntry {
  name: string;
  data?: Buffer;
  compressionMethod?: number;
  overrideCompressedSize?: number;
  overrideUncompressedSize?: number;
  overrideLocalHeaderOffset?: number;
}

/**
 * Pure-Node synthetic ZIP builder for red-team testing `inspectZipSafety`
 * without relying on third-party ZIP libraries.
 */
function buildSyntheticZip(entries: readonly SyntheticZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData = entry.data ?? Buffer.from('ok', 'utf8');
    const method = entry.compressionMethod ?? 8;
    const payload = method === 8 ? deflateRawSync(rawData) : rawData;
    const compressedSize = entry.overrideCompressedSize ?? payload.byteLength;
    const uncompressedSize =
      entry.overrideUncompressedSize ?? rawData.byteLength;

    const lfh = Buffer.alloc(30 + nameBuf.byteLength);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(0, 14);
    lfh.writeUInt32LE(compressedSize, 18);
    lfh.writeUInt32LE(uncompressedSize, 22);
    lfh.writeUInt16LE(nameBuf.byteLength, 26);
    lfh.writeUInt16LE(0, 28);
    nameBuf.copy(lfh, 30);

    const localOffset = entry.overrideLocalHeaderOffset ?? offset;
    localParts.push(lfh, payload);
    offset += lfh.byteLength + payload.byteLength;

    const cdfh = Buffer.alloc(46 + nameBuf.byteLength);
    cdfh.writeUInt32LE(0x02014b50, 0);
    cdfh.writeUInt16LE(20, 4);
    cdfh.writeUInt16LE(20, 6);
    cdfh.writeUInt16LE(0, 8);
    cdfh.writeUInt16LE(method, 10);
    cdfh.writeUInt32LE(0, 16);
    cdfh.writeUInt32LE(compressedSize, 20);
    cdfh.writeUInt32LE(uncompressedSize, 24);
    cdfh.writeUInt16LE(nameBuf.byteLength, 28);
    cdfh.writeUInt16LE(0, 30);
    cdfh.writeUInt16LE(0, 32);
    cdfh.writeUInt16LE(0, 34);
    cdfh.writeUInt16LE(0, 36);
    cdfh.writeUInt32LE(0, 38);
    cdfh.writeUInt32LE(localOffset, 42);
    nameBuf.copy(cdfh, 46);
    cdParts.push(cdfh);
  }

  const cdBuffer = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuffer.byteLength, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuffer, eocd]);
}

describe('excel-workbook.util', () => {
  describe('constants, helpers & parseSpreadsheetFormat', () => {
    it('exports expected security bounds and MIME constants', () => {
      expect(XLSX_MIME_TYPE).toBe(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      expect(CSV_MIME_TYPE).toBe('text/csv; charset=utf-8');
      expect(DEFAULT_MAX_XLSX_UPLOAD_BYTES).toBe(10 * 1024 * 1024);
      expect(DEFAULT_MAX_XLSX_UNCOMPRESSED_BYTES).toBe(25 * 1024 * 1024);
      expect(DEFAULT_MAX_XLSX_COMPRESSION_RATIO).toBe(50);
      expect(DEFAULT_MAX_XLSX_ZIP_ENTRIES).toBe(200);
      expect(SPREADSHEET_FORMATS).toEqual(['xlsx', 'csv']);
    });

    it('parses spreadsheet format case-insensitively and throws 400 on unknown values', () => {
      expect(parseSpreadsheetFormat(undefined)).toBe('xlsx');
      expect(parseSpreadsheetFormat(null)).toBe('xlsx');
      expect(parseSpreadsheetFormat('')).toBe('xlsx');
      expect(parseSpreadsheetFormat('   ', 'csv')).toBe('csv');
      expect(parseSpreadsheetFormat('XLSX')).toBe('xlsx');
      expect(parseSpreadsheetFormat('  CsV  ')).toBe('csv');

      expect(() => parseSpreadsheetFormat('pdf')).toThrow(BadRequestException);
      expect(() => parseSpreadsheetFormat('xls')).toThrow(BadRequestException);
      expect(() => parseSpreadsheetFormat(['xlsx', 'csv'])).toThrow(
        BadRequestException,
      );
      expect(() => parseSpreadsheetFormat(123)).toThrow(BadRequestException);
    });

    it('converts Excel column indices to letters and formats Asia/Phnom_Penh timestamps', () => {
      expect(excelColumnIndexToLetter(1)).toBe('A');
      expect(excelColumnIndexToLetter(26)).toBe('Z');
      expect(excelColumnIndexToLetter(27)).toBe('AA');
      expect(excelColumnIndexToLetter(52)).toBe('AZ');
      expect(excelColumnIndexToLetter(53)).toBe('BA');

      // 2026-04-01T17:05:09Z -> 2026-04-02 00:05:09 in Asia/Phnom_Penh (UTC+7), hour 00 never 24
      expect(
        formatPhnomPenhTimestamp(new Date('2026-04-01T17:05:09.000Z')),
      ).toBe('2026-04-02 00:05:09');
    });
  });

  describe('sanitizeExcelCellValue (native types + CWE-1236)', () => {
    it('preserves native numbers, booleans, valid Dates, and converts null/undefined/NaN to empty string', () => {
      expect(sanitizeExcelCellValue(450.75)).toBe(450.75);
      expect(sanitizeExcelCellValue(-125.5)).toBe(-125.5);
      expect(sanitizeExcelCellValue(-0)).toBe(0);
      expect(sanitizeExcelCellValue(Number.NaN)).toBe('');
      expect(sanitizeExcelCellValue(Number.POSITIVE_INFINITY)).toBe('');
      expect(sanitizeExcelCellValue(true)).toBe(true);
      expect(sanitizeExcelCellValue(false)).toBe(false);
      expect(sanitizeExcelCellValue(null)).toBe('');
      expect(sanitizeExcelCellValue(undefined)).toBe('');

      const dt = new Date('2026-04-01T00:00:00.000Z');
      expect(sanitizeExcelCellValue(dt)).toBe(dt);
      expect(sanitizeExcelCellValue(new Date('invalid'))).toBe('');
    });

    it('neutralizes CWE-1236 formula triggers including leading whitespace, tabs, CR, and LF', () => {
      expect(sanitizeExcelCellValue('=1+1')).toBe("'=1+1");
      expect(sanitizeExcelCellValue(' =CMD()')).toBe("' =CMD()");
      expect(sanitizeExcelCellValue('   +SUM(A1:A2)')).toBe("'   +SUM(A1:A2)");
      expect(sanitizeExcelCellValue('-2+3')).toBe("'-2+3");
      expect(sanitizeExcelCellValue('@SUM(1,2)')).toBe("'@SUM(1,2)");
      expect(sanitizeExcelCellValue('\t=1+1')).toBe("'\t=1+1");
      expect(sanitizeExcelCellValue('\r+1')).toBe("'\r+1");
      expect(sanitizeExcelCellValue('\n=HYPERLINK("https://evil")')).toBe(
        "'\n=HYPERLINK(\"https://evil\")",
      );
      expect(sanitizeExcelCellValue('សុខា លី')).toBe('សុខា លី');
      expect(sanitizeExcelCellValue('JL-001')).toBe('JL-001');
    });
  });

  describe('buildStyledExcelWorkbook', () => {
    it('generates executive styled .xlsx with PK magic bytes, Nordic Pine header, freeze pane, autoFilter, Khmer text, currency numFmts, totals footer, and CWE-1236 neutralization', async () => {
      const generatedAt = new Date('2026-04-15T02:30:00.000Z');
      const buffer = await buildStyledExcelWorkbook({
        sheetName: 'Payroll Register',
        title: 'NEXHR Payroll Register — របាយការណ៍បៀវត្សរ៍',
        subtitle: 'Monthly Statutory Payroll',
        tenantLabel: 'JL Enterprise (សិប្បកម្ម ជេអិល)',
        periodLabel: '2026-04',
        generatedAt,
        columns: [
          { key: 'employeeCode', header: 'Employee Code', type: 'text' },
          { key: 'fullNameKh', header: 'ឈ្មោះជាភាសាខ្មែរ', type: 'text' },
          { key: 'salaryUsd', header: 'Gross USD', type: 'currency_usd' },
          { key: 'salaryKhr', header: 'Net KHR', type: 'currency_khr' },
          { key: 'taxRate', header: 'ToS Rate', type: 'percent' },
          { key: 'hireDate', header: 'Hire Date', type: 'date' },
          { key: 'notes', header: 'Notes', type: 'text' },
        ],
        rows: [
          {
            employeeCode: 'JL-001',
            fullNameKh: 'សុខា លី',
            salaryUsd: 850.5,
            salaryKhr: 3487050,
            taxRate: 0.05,
            hireDate: '2026-01-15',
            notes: ' =CMD()',
          },
          {
            employeeCode: 'JL-002',
            fullNameKh: 'ចន្ទ សុភា',
            salaryUsd: '620.00',
            salaryKhr: 2542000,
            taxRate: 0,
            hireDate: new Date('2026-02-01T00:00:00.000Z'),
            notes: '=HYPERLINK("https://evil.example","Click")',
          },
        ],
        totalsRow: {
          employeeCode: 'TOTAL / សរុប',
          salaryUsd: 1470.5,
          salaryKhr: 6029050,
        },
      });

      // Verify PK\x03\x04 ZIP magic bytes & ZIP safety pass
      expect(buffer[0]).toBe(0x50);
      expect(buffer[1]).toBe(0x4b);
      expect(buffer[2]).toBe(0x03);
      expect(buffer[3]).toBe(0x04);
      const safety = inspectZipSafety(buffer);
      expect(safety.entryCount).toBeGreaterThan(3);
      expect(safety.compressionRatio).toBeLessThan(
        DEFAULT_MAX_XLSX_COMPRESSION_RATIO,
      );

      // Reload with ExcelJS to inspect actual serialized OOXML styles & data
      const reloaded = new Workbook();
      await reloaded.xlsx.load(buffer as unknown as ExcelJsBuffer);
      const ws = reloaded.getWorksheet('Payroll Register');
      expect(ws).toBeDefined();

      // Banner Rows 1-2 (Alabaster FFF4F2EC + Nordic Pine FF1B5E4B title + Asia/Phnom_Penh ICT timestamp)
      expect(ws!.getRow(1).getCell(1).value).toBe(
        'NEXHR Payroll Register — របាយការណ៍បៀវត្សរ៍',
      );
      expect(ws!.getRow(1).getCell(1).font?.color?.argb).toBe('FF1B5E4B');
      expect(ws!.getRow(1).getCell(1).fill).toMatchObject({
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFF4F2EC' },
      });
      expect(String(ws!.getRow(2).getCell(1).value)).toContain(
        '2026-04-15 09:30:00',
      );
      expect(String(ws!.getRow(2).getCell(1).value)).toContain(
        'Asia/Phnom_Penh',
      );

      // Branded Header Row (Row 3): Deep Nordic Pine FF1B5E4B, white bold Noto Sans Khmer size 11, height 28
      const headerRow = ws!.getRow(3);
      expect(headerRow.height).toBe(28);
      expect(headerRow.getCell(1).value).toBe('Employee Code');
      expect(headerRow.getCell(1).fill).toMatchObject({
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1B5E4B' },
      });
      expect(headerRow.getCell(1).font).toMatchObject({
        name: 'Noto Sans Khmer',
        size: 11,
        bold: true,
        color: { argb: 'FFFFFFFF' },
      });

      // Freeze pane immediately below header row (ySplit = 3) & AutoFilter A3:G5 (excluding Totals Row 6)
      expect(ws!.views[0]).toMatchObject({ state: 'frozen', ySplit: 3 });
      expect(ws!.autoFilter).toBe('A3:G5');

      // Data Row 4 (odd data row -> FFFAF9F6) & Row 5 (even data row -> FFFFFFFF)
      const row4 = ws!.getRow(4);
      const row5 = ws!.getRow(5);
      expect(row4.height).toBe(22);
      expect(row4.getCell(1).fill).toMatchObject({
        fgColor: { argb: 'FFFAF9F6' },
      });
      expect(row5.getCell(1).fill).toMatchObject({
        fgColor: { argb: 'FFFFFFFF' },
      });

      // Khmer Unicode preservation, native numbers, number formats, Date, and CWE-1236 neutralization
      expect(row4.getCell(2).value).toBe('សុខា លី');
      expect(row4.getCell(3).value).toBe(850.5);
      expect(row4.getCell(3).numFmt).toBe('$#,##0.00');
      expect(row4.getCell(4).value).toBe(3487050);
      expect(row4.getCell(4).numFmt).toBe('#,##0" ៛"');
      expect(row4.getCell(5).value).toBe(0.05);
      expect(row4.getCell(5).numFmt).toBe('0.00%');
      expect(row4.getCell(6).value).toBeInstanceOf(Date);
      expect(row4.getCell(6).numFmt).toBe('yyyy-mm-dd');
      expect(row4.getCell(7).value).toBe("' =CMD()");
      expect(row5.getCell(3).value).toBe(620);
      expect(row5.getCell(7).value).toBe(
        '\'=HYPERLINK("https://evil.example","Click")',
      );

      // Khmer-safe auto-fit widths bounded within [12, 56]
      for (let colIdx = 1; colIdx <= 7; colIdx += 1) {
        const width = ws!.getColumn(colIdx).width ?? 0;
        expect(width).toBeGreaterThanOrEqual(12);
        expect(width).toBeLessThanOrEqual(56);
      }

      // Totals Footer Row (Row 6): warm stone FFECEAE3, bold, thin top + double bottom accounting border
      const totalsRow = ws!.getRow(6);
      expect(totalsRow.getCell(1).value).toBe('TOTAL / សរុប');
      expect(totalsRow.getCell(3).value).toBe(1470.5);
      expect(totalsRow.getCell(3).numFmt).toBe('$#,##0.00');
      expect(totalsRow.getCell(4).value).toBe(6029050);
      expect(totalsRow.getCell(4).numFmt).toBe('#,##0" ៛"');
      expect(totalsRow.getCell(1).font?.bold).toBe(true);
      expect(totalsRow.getCell(1).fill).toMatchObject({
        fgColor: { argb: 'FFECEAE3' },
      });
      expect(totalsRow.getCell(3).border?.top?.style).toBe('thin');
      expect(totalsRow.getCell(3).border?.bottom?.style).toBe('double');
    });

    it('supports multi-sheet workbooks and enforces fail-closed maxRows caps', async () => {
      const multiBuffer = await buildStyledExcelWorkbook({
        workbookTitle: 'Multi-Sheet Audit Pack',
        sheets: [
          {
            sheetName: 'Summary/2026:Q1?',
            columns: [{ key: 'metric', header: 'Metric' }],
            rows: [{ metric: 'Total Employees' }],
          },
          {
            sheetName: 'Summary/2026:Q1?',
            columns: [{ key: 'code', header: 'Code' }],
            rows: [['JL-001']],
          },
        ],
      });

      const wb = new Workbook();
      await wb.xlsx.load(multiBuffer as unknown as ExcelJsBuffer);
      expect(wb.worksheets).toHaveLength(2);
      expect(wb.worksheets[0].name).toBe('Summary 2026 Q1');
      expect(wb.worksheets[1].name).toBe('Summary 2026 Q1 (2)');

      await expect(
        buildStyledExcelWorkbook({
          sheetName: 'Overflow',
          columns: [{ key: 'id', header: 'ID' }],
          rows: [{ id: '1' }, { id: '2' }, { id: '3' }],
          maxRows: 2,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        buildStyledExcelWorkbook({
          sheetName: 'InvalidBound',
          columns: [{ key: 'id', header: 'ID' }],
          rows: [],
          maxRows: 50_001,
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('buildTwoSheetTemplateWorkbook', () => {
    it('creates Template + Instructions sheets with Data Validation dropdowns (rows 2..500), bilingual guide, and seamless upload round-trip', async () => {
      const templateBuffer = await buildTwoSheetTemplateWorkbook({
        title: 'NEXHR Employee Import Template',
        titleKh: 'ទម្រង់នាំចូលបុគ្គលិក NEXHR',
        columns: [
          {
            key: 'employeeCode',
            header: 'employeeCode',
            required: true,
            formatHint: 'Unique code (e.g. JL-101)',
            descriptionEn: 'Unique employee identifier within the tenant.',
            descriptionKh: 'លេខកូដសម្គាល់បុគ្គលិកតែមួយគត់ក្នុងស្ថាប័ន។',
          },
          {
            key: 'fullNameKh',
            header: 'fullNameKh',
            required: true,
            descriptionEn: 'Legal Khmer full name.',
            descriptionKh: 'គោត្តនាម និងនាមជាភាសាខ្មែរ។',
          },
          {
            key: 'contractType',
            header: 'contractType',
            required: true,
            allowedValues: ['FDC', 'UDC'],
            descriptionEn: 'Fixed Duration (FDC) or Undetermined Duration (UDC).',
            descriptionKh: 'កិច្ចសន្យាមានកំណត់ (FDC) ឬមិនមានកំណត់ (UDC)។',
          },
          {
            key: 'salaryCurrency',
            header: 'salaryCurrency',
            required: true,
            allowedValues: ['USD', 'KHR'],
            descriptionEn: 'Contract salary currency.',
            descriptionKh: 'រូបិយប័ណ្ណប្រាក់ខែ។',
          },
          {
            key: 'hireDate',
            header: 'hireDate',
            type: 'date',
            required: true,
            formatHint: 'YYYY-MM-DD',
            descriptionEn: 'Employee start date in ISO format.',
            descriptionKh: 'ថ្ងៃខែឆ្នាំចូលបម្រើការងារ។',
          },
        ],
        sampleRows: [
          {
            employeeCode: 'JL-101',
            fullNameKh: 'សុខា លី',
            contractType: 'FDC',
            salaryCurrency: 'USD',
            hireDate: '2026-04-01',
          },
        ],
      });

      expect(templateBuffer[0]).toBe(0x50);
      expect(templateBuffer[1]).toBe(0x4b);
      expect(inspectZipSafety(templateBuffer).entryCount).toBeGreaterThan(3);

      const wb = new Workbook();
      await wb.xlsx.load(templateBuffer as unknown as ExcelJsBuffer);
      expect(wb.worksheets.map((s) => s.name)).toEqual([
        'Template',
        'Instructions',
      ]);

      const templateWs = wb.getWorksheet('Template')!;
      expect(templateWs.views[0]).toMatchObject({ state: 'frozen', ySplit: 1 });
      expect(templateWs.getRow(1).getCell(1).fill).toMatchObject({
        fgColor: { argb: 'FF1B5E4B' },
      });
      expect(templateWs.getRow(2).getCell(2).value).toBe('សុខា លី');

      // Verify Excel Data Validation dropdowns persisted on rows 2..500
      const dvModel = (
        templateWs as unknown as {
          dataValidations: { model: Record<string, DataValidation> };
        }
      ).dataValidations.model;
      expect(dvModel['C2']).toMatchObject({
        type: 'list',
        formulae: ['"FDC,UDC"'],
      });
      expect(dvModel['C500']).toMatchObject({
        type: 'list',
        formulae: ['"FDC,UDC"'],
      });
      expect(dvModel['D2']).toMatchObject({
        type: 'list',
        formulae: ['"USD,KHR"'],
      });

      // Verify Instructions Sheet bilingual headers & wrapped guide content
      const instWs = wb.getWorksheet('Instructions')!;
      expect(instWs.getRow(3).values).toEqual([
        undefined,
        'Field Key',
        'Column Header',
        'Required',
        'Format / Allowed Values',
        'Description (EN)',
        'ការពិពណ៌នា (ខ្មែរ)',
      ]);
      expect(instWs.getRow(6).getCell(4).value).toBe('Allowed: FDC, UDC');
      expect(instWs.getRow(4).getCell(6).value).toBe(
        'លេខកូដសម្គាល់បុគ្គលិកតែមួយគត់ក្នុងស្ថាប័ន។',
      );
      expect(instWs.getRow(4).getCell(5).alignment?.wrapText).toBe(true);

      // Round-trip: upload the generated 2-sheet template straight into parseSpreadsheetUpload
      const parsed = await parseSpreadsheetUpload(
        { buffer: templateBuffer, fileName: 'nexhr-employees-template.xlsx' },
        {
          maxRows: 100,
          requiredHeaders: ['employeeCode', 'fullNameKh', 'contractType'],
        },
      );
      expect(parsed.headers).toEqual([
        'employeeCode',
        'fullNameKh',
        'contractType',
        'salaryCurrency',
        'hireDate',
      ]);
      expect(parsed.totalRows).toBe(1);
      expect(parsed.rows[0]).toEqual({
        lineNumber: 2,
        rowNumber: 1,
        cells: ['JL-101', 'សុខា លី', 'FDC', 'USD', '2026-04-01'],
        values: {
          employeeCode: 'JL-101',
          fullNameKh: 'សុខា លី',
          contractType: 'FDC',
          salaryCurrency: 'USD',
          hireDate: '2026-04-01',
        },
      });
    });
  });

  describe('inspectZipSafety & parseSpreadsheetUpload security red-team', () => {
    it('rejects synthetic zip-bomb (>50x compression ratio) BEFORE ExcelJS inflates anything', async () => {
      // 250 KB of zeroes compresses to ~280 bytes (~900x ratio >> 50x limit)
      const zipBomb = buildSyntheticZip([
        { name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(250 * 1024, 0) },
      ]);

      expect(() => inspectZipSafety(zipBomb)).toThrow(BadRequestException);
      await expect(
        parseSpreadsheetUpload(
          { buffer: zipBomb, fileName: 'bomb.xlsx' },
          { maxRows: 100 },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects ZIP archives exceeding 25 MB uncompressed limit even if compressed size is tiny', () => {
      const fakeBigZip = buildSyntheticZip([
        {
          name: 'xl/worksheets/sheet1.xml',
          data: Buffer.from('small', 'utf8'),
          overrideCompressedSize: 1_000_000,
          overrideUncompressedSize: 26 * 1024 * 1024,
        },
      ]);

      expect(() => inspectZipSafety(fakeBigZip)).toThrow(BadRequestException);
    });

    it('rejects ZIP archives exceeding 200 entry cap', () => {
      const manyEntries: SyntheticZipEntry[] = Array.from(
        { length: 201 },
        (_, idx) => ({
          name: `xl/entry-${idx}.xml`,
          data: Buffer.from('<a/>', 'utf8'),
          compressionMethod: 0,
        }),
      );
      const floodedZip = buildSyntheticZip(manyEntries);

      expect(() => inspectZipSafety(floodedZip)).toThrow(BadRequestException);
    });

    it('rejects macro-enabled workbooks containing vbaProject.bin or .xlsm extension', async () => {
      const macroZip = buildSyntheticZip([
        { name: '[Content_Types].xml', data: Buffer.from('<Types/>', 'utf8') },
        { name: 'xl/vbaProject.bin', data: Buffer.from('VBA-MACRO', 'utf8') },
      ]);

      expect(() => inspectZipSafety(macroZip)).toThrow(BadRequestException);
      await expect(
        parseSpreadsheetUpload(
          { buffer: macroZip, fileName: 'payroll.xlsx' },
          { maxRows: 100 },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        parseSpreadsheetUpload(
          { csvText: 'a,b\n1,2', fileName: 'macros.xlsm' },
          { maxRows: 100 },
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        parseSpreadsheetUpload(
          { csvText: 'a,b\n1,2', fileName: 'legacy.xls' },
          { maxRows: 100 },
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects Zip-Slip path traversal, overlapping local headers, and corrupt non-ZIP payloads', async () => {
      const zipSlip = buildSyntheticZip([
        { name: '../evil.xml', data: Buffer.from('<evil/>', 'utf8') },
      ]);
      expect(() => inspectZipSafety(zipSlip)).toThrow(BadRequestException);

      const overlappingZip = buildSyntheticZip([
        {
          name: 'xl/sheet1.xml',
          data: Buffer.from('<a/>', 'utf8'),
          overrideLocalHeaderOffset: 0,
        },
        {
          name: 'xl/sheet2.xml',
          data: Buffer.from('<b/>', 'utf8'),
          overrideLocalHeaderOffset: 0,
        },
      ]);
      expect(() => inspectZipSafety(overlappingZip)).toThrow(
        BadRequestException,
      );

      // Corrupt non-ZIP payload claiming to be .xlsx
      const corrupt = Buffer.from('NOT-A-ZIP-FILE-PAYLOAD', 'utf8');
      expect(() => inspectZipSafety(corrupt)).toThrow(BadRequestException);
      await expect(
        parseSpreadsheetUpload(
          { buffer: corrupt, fileName: 'corrupt.xlsx' },
          { maxRows: 100 },
        ),
      ).rejects.toThrow(BadRequestException);

      // Truncated PK magic header with no EOCD
      const truncated = Buffer.from([
        0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
      ]);
      expect(() => inspectZipSafety(truncated)).toThrow(BadRequestException);
    });

    it('parses .xlsx via base64, extracts cached formula results without executing, formats Dates to YYYY-MM-DD, and handles CSV fallback', async () => {
      const wb = new Workbook();
      const ws = wb.addWorksheet('Import');
      ws.addRow(['code', 'nameKh', 'joinDate', 'computed', 'rich']);
      ws.addRow([
        'JL-009',
        'សុខា លី',
        new Date('2026-05-20T00:00:00.000Z'),
        { formula: 'SUM(10, 20)', result: 30 },
        { richText: [{ text: 'Phnom ' }, { text: 'Penh' }] },
      ]);
      const rawBuf = await wb.xlsx.writeBuffer();
      const xlsxBuf = Buffer.isBuffer(rawBuf)
        ? rawBuf
        : Buffer.from(rawBuf as ArrayBufferLike);

      // Base64 upload
      const fromBase64 = await parseSpreadsheetUpload(
        { base64: xlsxBuf.toString('base64'), fileName: 'upload.xlsx' },
        { maxRows: 50, requiredHeaders: ['code', 'nameKh'] },
      );
      expect(fromBase64.totalRows).toBe(1);
      expect(fromBase64.rows[0].values).toEqual({
        code: 'JL-009',
        nameKh: 'សុខា លី',
        joinDate: '2026-05-20',
        computed: '30',
        rich: 'Phnom Penh',
      });

      // CSV text fallback (UTF-8 BOM + Khmer)
      const fromCsvText = await parseSpreadsheetUpload(
        {
          csvText: `${UTF8_BOM}code,nameKh\r\nJL-010,សុខា លី\r\n`,
          fileName: 'fallback.csv',
        },
        { maxRows: 50, requiredHeaders: ['code', 'nameKh'] },
      );
      expect(fromCsvText.hadBom).toBe(true);
      expect(fromCsvText.totalRows).toBe(1);
      expect(fromCsvText.rows[0].values).toEqual({
        code: 'JL-010',
        nameKh: 'សុខា លី',
      });

      // CSV base64 fallback
      const fromCsvBase64 = await parseSpreadsheetUpload(
        {
          base64: Buffer.from('code,nameKh\nJL-011,ចន្ទ សុភា\n', 'utf8').toString(
            'base64',
          ),
          fileName: 'fallback.csv',
        },
        { maxRows: 50 },
      );
      expect(fromCsvBase64.rows[0].values.nameKh).toBe('ចន្ទ សុភា');
    });

    it('rejects __proto__, constructor, prototype, duplicate, missing required headers, and maxRows overflow in .xlsx', async () => {
      const buildSingleSheet = async (rows: unknown[][]): Promise<Buffer> => {
        const wb = new Workbook();
        const ws = wb.addWorksheet('Sheet1');
        for (const r of rows) ws.addRow(r);
        const out = await wb.xlsx.writeBuffer();
        return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBufferLike);
      };

      for (const badHeader of ['__proto__', 'constructor', 'prototype']) {
        const buf = await buildSingleSheet([
          [badHeader, 'name'],
          ['x', 'y'],
        ]);
        await expect(
          parseSpreadsheetUpload({ buffer: buf }, { maxRows: 10 }),
        ).rejects.toThrow(BadRequestException);
      }

      const dupBuf = await buildSingleSheet([
        ['code', 'CODE'],
        ['1', '2'],
      ]);
      await expect(
        parseSpreadsheetUpload({ buffer: dupBuf }, { maxRows: 10 }),
      ).rejects.toThrow(BadRequestException);

      const missingReqBuf = await buildSingleSheet([
        ['code'],
        ['JL-1'],
      ]);
      await expect(
        parseSpreadsheetUpload(
          { buffer: missingReqBuf },
          { maxRows: 10, requiredHeaders: ['code', 'fullNameKh'] },
        ),
      ).rejects.toThrow(BadRequestException);

      const overflowBuf = await buildSingleSheet([
        ['code'],
        ['1'],
        ['2'],
        ['3'],
      ]);
      await expect(
        parseSpreadsheetUpload({ buffer: overflowBuf }, { maxRows: 2 }),
      ).rejects.toThrow(BadRequestException);

      // Sparse high-row workbook (cell at row 50_000) parses sparsely without allocating 50k blank rows
      const sparseWb = new Workbook();
      const sparseWs = sparseWb.addWorksheet('Sparse');
      sparseWs.getRow(1).getCell(1).value = 'code';
      sparseWs.getRow(2).getCell(1).value = 'JL-001';
      sparseWs.getRow(50_000).getCell(1).value = 'JL-LAST';
      const sparseRaw = await sparseWb.xlsx.writeBuffer();
      const sparseBuf = Buffer.isBuffer(sparseRaw)
        ? sparseRaw
        : Buffer.from(sparseRaw as ArrayBufferLike);
      const sparseParsed = await parseSpreadsheetUpload(
        { buffer: sparseBuf },
        { maxRows: 10 },
      );
      expect(sparseParsed.totalRows).toBe(2);
      expect(sparseParsed.rows[0].lineNumber).toBe(2);
      expect(sparseParsed.rows[1].lineNumber).toBe(50_000);
      expect(sparseParsed.rows[1].values.code).toBe('JL-LAST');
    });
  });

  describe('sendSpreadsheetResponse', () => {
    it('sets standardized headers for .xlsx and .csv and sanitizes Content-Disposition & extraHeaders', () => {
      const makeMockRes = () => {
        const headers: Record<string, string> = {};
        let body: Buffer | string | undefined;
        const res: SpreadsheetHttpResponseLike = {
          setHeader: (name, value) => {
            headers[name] = value;
          },
          send: (payload) => {
            body = payload;
          },
        };
        return { res, headers, getBody: () => body };
      };

      const xlsxMock = makeMockRes();
      const sampleBuf = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
      sendSpreadsheetResponse(xlsxMock.res, {
        format: 'xlsx',
        filenameBase: '../../nexhr-audit\r\n.csv',
        xlsxBuffer: sampleBuf,
        extraHeaders: {
          'X-WORM-Chain-Head': 'abc123\r\nInjected: bad',
        },
      });

      expect(xlsxMock.headers['Content-Type']).toBe(XLSX_MIME_TYPE);
      expect(xlsxMock.headers['Cache-Control']).toBe('no-store');
      expect(xlsxMock.headers['X-Content-Type-Options']).toBe('nosniff');
      expect(xlsxMock.headers['Content-Disposition']).not.toMatch(/[\r\n]/);
      expect(xlsxMock.headers['Content-Disposition']).toContain('.xlsx"');
      expect(xlsxMock.headers['X-WORM-Chain-Head']).toBe('abc123Injected: bad');
      expect(xlsxMock.getBody()).toBe(sampleBuf);

      const csvMock = makeMockRes();
      sendSpreadsheetResponse(csvMock.res, {
        format: 'csv',
        filenameBase: 'nexhr-employees',
        csvText: `${UTF8_BOM}id\r\n1`,
      });
      expect(csvMock.headers['Content-Type']).toBe(CSV_MIME_TYPE);
      expect(csvMock.headers['Content-Disposition']).toContain(
        'filename="nexhr-employees.csv"',
      );
      expect(csvMock.getBody()).toBe(`${UTF8_BOM}id\r\n1`);
    });
  });

  describe('SpreadsheetFormatQueryDto & SpreadsheetImportRequestDto', () => {
    it('validates class-validator DTOs and Zod schemas with strict bounds and zero bare Object Swagger types', async () => {
      const validFmt = plainToInstance(SpreadsheetFormatQueryDto, {
        format: '  XLSX ',
      });
      expect(validFmt.format).toBe('xlsx');
      expect(await validate(validFmt)).toHaveLength(0);

      const invalidFmt = plainToInstance(SpreadsheetFormatQueryDto, {
        format: 'pdf',
      });
      expect((await validate(invalidFmt)).length).toBeGreaterThan(0);

      const validImport = plainToInstance(SpreadsheetImportRequestDto, {
        fileBase64: Buffer.from('a,b\n1,2').toString('base64'),
        fileName: 'employees.xlsx',
        dryRun: true,
      });
      expect(await validate(validImport)).toHaveLength(0);

      expect(
        spreadsheetFormatQuerySchema.safeParse({ format: 'CSV' }).success,
      ).toBe(true);
      expect(
        spreadsheetFormatQuerySchema.safeParse({ format: 'pdf' }).success,
      ).toBe(false);
      expect(
        spreadsheetImportRequestSchema.safeParse({ dryRun: true }).success,
      ).toBe(false);
      expect(
        spreadsheetImportRequestSchema.safeParse({
          csvText: 'a,b\n1,2',
          dryRun: true,
        }).success,
      ).toBe(true);
      expect(MAX_SPREADSHEET_BASE64_LENGTH).toBe(14 * 1024 * 1024);

      // Verify NestJS Swagger metadata emits explicit primitive types (zero bare Object)
      const fmtMeta = Reflect.getMetadata(
        'swagger/apiModelProperties',
        SpreadsheetFormatQueryDto.prototype,
        'format',
      ) as Record<string, unknown> | undefined;
      expect(fmtMeta?.type).toBe(String);
      expect(fmtMeta?.enum).toEqual(['xlsx', 'csv']);
      expect(fmtMeta?.default).toBe('xlsx');

      for (const [prop, expectedType] of [
        ['fileBase64', String],
        ['fileName', String],
        ['csvText', String],
        ['dryRun', Boolean],
      ] as const) {
        const meta = Reflect.getMetadata(
          'swagger/apiModelProperties',
          SpreadsheetImportRequestDto.prototype,
          prop,
        ) as Record<string, unknown> | undefined;
        expect(meta?.type).toBe(expectedType);
      }
    });
  });
});
