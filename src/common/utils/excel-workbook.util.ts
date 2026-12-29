import { BadRequestException } from '@nestjs/common';
import {
  Workbook,
  type Alignment,
  type Borders,
  type Buffer as ExcelJsBuffer,
  type CellValue,
  type DataValidation,
  type Fill,
  type Font,
  type Worksheet,
} from 'exceljs';
import type { SpreadsheetFormat } from '../dto/spreadsheet-io.dto';
import {
  DEFAULT_MAX_CSV_COLUMNS,
  DEFAULT_MAX_EXPORT_ROWS,
  HARD_MAX_EXPORT_ROWS,
  buildContentDispositionHeader,
  parseCsvBuffer,
  parseCsvText,
  type ParsedCsvResult,
  type ParsedCsvRow,
} from './csv-export.util';
import { FORBIDDEN_PROTOTYPE_KEYS } from './prototype-pollution.util';

export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const CSV_MIME_TYPE = 'text/csv; charset=utf-8';
export const DEFAULT_MAX_XLSX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const DEFAULT_MAX_XLSX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_XLSX_COMPRESSION_RATIO = 50;
export const DEFAULT_MAX_XLSX_ZIP_ENTRIES = 200;

/**
 * CWE-1236 spreadsheet formula injection pattern:
 * - Leading optional whitespace followed by `=`, `+`, `-`, or `@`
 * - Leading tab (`\t`), carriage return (`\r`), or line feed (`\n`)
 */
const CWE_1236_FORMULA_RE = /^\s*[=+\-@]|^[\t\r\n]/;

/** Strict plain numeric string (no leading whitespace, no leading `+`, no formula operators). */
const STRICT_NUMERIC_STRING_RE = /^-?\d+(?:\.\d+)?$/;

/** Strict ISO-8601 calendar date (`YYYY-MM-DD`). */
const STRICT_ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Strict ISO-8601 timestamp (`YYYY-MM-DDTHH:mm...`). */
const STRICT_ISO_DATETIME_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Executive Nordic Pine visual palette (DESIGN.md v4.0). */
const PALETTE = {
  nordicPine: 'FF1B5E4B',
  nordicPineDark: 'FF144839',
  alabasterBanner: 'FFF4F2EC',
  zebraOdd: 'FFFAF9F6',
  zebraEven: 'FFFFFFFF',
  totalsStone: 'FFECEAE3',
  hairlineBorder: 'FFE2DFD5',
  headerBorder: 'FF26735D',
  inkPrimary: 'FF17201C',
  inkMuted: 'FF4A5A54',
  white: 'FFFFFFFF',
} as const;

const KHMER_FONT_FAMILY = 'Noto Sans Khmer';
const MIN_COLUMN_WIDTH = 12;
const MAX_COLUMN_WIDTH = 56;
const DEFAULT_VALIDATION_END_ROW = 500;
const MAX_VALIDATION_END_ROW = 5000;
const RATIO_CHECK_MIN_UNCOMPRESSED_BYTES = 512;

/** ZIP binary record signatures (little-endian uint32). */
const ZIP_SIG_LOCAL_FILE_HEADER = 0x04034b50; // PK\x03\x04
const ZIP_SIG_CENTRAL_DIR_HEADER = 0x02014b50; // PK\x01\x02
const ZIP_SIG_EOCD = 0x06054b50; // PK\x05\x06
const ZIP_SIG_ZIP64_EOCD_LOCATOR = 0x07064b50; // PK\x06\x07
const ZIP_SIG_ZIP64_EOCD = 0x06064b50; // PK\x06\x06

const FORBIDDEN_MACRO_PATTERNS = [
  'vbaproject.bin',
  'vbadata.xml',
  '/macrosheets/',
  'xl/macrosheets/',
] as const;

const FORBIDDEN_UPLOAD_EXTENSIONS = new Set([
  '.xlsm',
  '.xlsb',
  '.xltm',
  '.xlam',
  '.xls',
  '.xlt',
]);

export type ExcelColumnType =
  | 'text'
  | 'integer'
  | 'decimal'
  | 'currency_usd'
  | 'currency_khr'
  | 'percent'
  | 'date'
  | 'datetime';

export type ExcelHorizontalAlign = 'left' | 'center' | 'right';

export type ExcelCellPrimitive = string | number | boolean | Date;

export interface ExcelColumnDef {
  key: string;
  header: string;
  width?: number;
  type?: ExcelColumnType;
  align?: ExcelHorizontalAlign;
}

export interface StyledExcelSheetOptions {
  /** Worksheet tab name (sanitized to <= 31 valid Excel tab characters). */
  sheetName: string;
  /** Optional executive report title rendered in a Warm Alabaster banner above the table. */
  title?: string;
  /** Optional subtitle line below the title. */
  subtitle?: string;
  /** Optional tenant display context appended to the banner subtitle line. */
  tenantLabel?: string;
  /** Optional reporting period label appended to the banner subtitle line. */
  periodLabel?: string;
  /** Optional report generation timestamp (formatted in Asia/Phnom_Penh ICT). */
  generatedAt?: Date;
  /** Ordered column definitions. */
  columns: readonly ExcelColumnDef[];
  /** Table rows as keyed records (matched by `col.key`) or positional arrays. */
  rows: readonly (Record<string, unknown> | readonly unknown[])[];
  /** Optional totals footer row keyed by `col.key`, styled with warm stone tint & accounting double bottom border. */
  totalsRow?: Record<string, string | number>;
  /** Optional per-sheet row cap (defaults to `DEFAULT_MAX_EXPORT_ROWS`, capped at `HARD_MAX_EXPORT_ROWS`). */
  maxRows?: number;
  /** Optional footnote rendered below the table/totals row. */
  footerNote?: string;
}

export type StyledExcelWorkbookOptions =
  | (StyledExcelSheetOptions & {
      sheets?: undefined;
      creator?: string;
      workbookTitle?: string;
    })
  | {
      sheets: readonly StyledExcelSheetOptions[];
      creator?: string;
      workbookTitle?: string;
      maxRows?: number;
    };

export interface TemplateColumnSpec extends ExcelColumnDef {
  /** Whether this column is mandatory during import. */
  required?: boolean;
  /** Human-readable format hint (e.g. `YYYY-MM-DD`, `Decimal >= 0`). */
  formatHint?: string;
  /** Optional enum values; attaches an Excel Data Validation dropdown across rows 2..500 on Sheet 1. */
  allowedValues?: readonly string[];
  /** English field guidance rendered in Sheet 2 (`Instructions`). */
  descriptionEn: string;
  /** Khmer field guidance rendered in Sheet 2 (`Instructions`). */
  descriptionKh: string;
  /** Optional example value used if `sampleRows` is omitted. */
  example?: unknown;
}

export interface TwoSheetTemplateOptions {
  /** Optional English workbook/template title shown on the Instructions sheet. */
  title?: string;
  /** Optional Khmer title shown on the Instructions sheet. */
  titleKh?: string;
  /** Optional subtitle guidance shown on the Instructions sheet. */
  subtitle?: string;
  /** Ordered column specifications matching the import parser headers. */
  columns: readonly TemplateColumnSpec[];
  /** 1-2 realistic bilingual EN+KH sample rows populated on Sheet 1 (`Template`). */
  sampleRows?: readonly (Record<string, unknown> | readonly unknown[])[];
  /** Final row index (inclusive) for Excel Data Validation dropdowns on Sheet 1 (defaults to 500). */
  validationEndRow?: number;
  /** Custom name for Sheet 1 (defaults to `'Template'`). */
  templateSheetName?: string;
  /** Custom name for Sheet 2 (defaults to `'Instructions'`). */
  instructionsSheetName?: string;
  /** Optional timestamp shown in Instructions banner (defaults to now in Asia/Phnom_Penh). */
  generatedAt?: Date;
}

export interface ZipSafetyOptions {
  /** Maximum compressed ZIP archive byte size (defaults to `DEFAULT_MAX_XLSX_UPLOAD_BYTES`). */
  maxUploadBytes?: number;
  /** Maximum aggregate uncompressed byte size across all entries (defaults to `DEFAULT_MAX_XLSX_UNCOMPRESSED_BYTES`). */
  maxUncompressedBytes?: number;
  /** Maximum compression ratio `uncompressed / compressed` (defaults to `DEFAULT_MAX_XLSX_COMPRESSION_RATIO`). */
  maxCompressionRatio?: number;
  /** Maximum number of ZIP entries (defaults to `DEFAULT_MAX_XLSX_ZIP_ENTRIES`). */
  maxEntries?: number;
}

export interface ZipSafetyReport {
  entryCount: number;
  compressedBytes: number;
  uncompressedBytes: number;
  compressionRatio: number;
  entries: string[];
}

export interface SpreadsheetUploadInput {
  buffer?: Buffer;
  base64?: string;
  csvText?: string;
  fileName?: string;
}

export interface ParseSpreadsheetOptions {
  /** Maximum upload payload size in bytes (defaults to `DEFAULT_MAX_XLSX_UPLOAD_BYTES` = 10 MB). */
  maxBytes?: number;
  /** Maximum accepted data rows excluding the header row (fail closed). */
  maxRows: number;
  /** Optional list of header names that must be present in the header row. */
  requiredHeaders?: readonly string[];
  /** Maximum allowed columns per row (defaults to `DEFAULT_MAX_CSV_COLUMNS`). */
  maxColumns?: number;
  /** Lowercase normalized header keys when true (defaults to false). */
  normalizeHeaders?: boolean;
  /** Optional worksheet name to read when uploading `.xlsx` (defaults to first worksheet). */
  sheetName?: string;
  /** Optional 1-based header row number when uploading `.xlsx` (defaults to 1). */
  headerRowNumber?: number;
  /** Optional ZIP safety threshold overrides. */
  zipSafety?: ZipSafetyOptions;
}

export interface SpreadsheetHttpResponseLike {
  setHeader(name: string, value: string): unknown;
  send(body: Buffer | string): unknown;
}

export interface SendSpreadsheetResponseOptions {
  format: SpreadsheetFormat;
  filenameBase: string;
  xlsxBuffer?: Buffer;
  csvText?: string;
  extraHeaders?: Record<string, string>;
}

/** Internal structural typing for ExcelJS's runtime `worksheet.dataValidations` collection. */
interface WorksheetDataValidationsLike {
  add(address: string, validation: DataValidation): DataValidation;
  find(address: string): DataValidation | undefined;
  model: Record<string, DataValidation>;
}

interface WorksheetWithDataValidations extends Worksheet {
  dataValidations?: WorksheetDataValidationsLike;
}

/**
 * Parses and validates `?format=xlsx|csv` query values case-insensitively.
 * Throws HTTP 400 `BadRequestException` for any unknown or non-string format value.
 */
export function parseSpreadsheetFormat(
  raw?: unknown,
  defaultFormat: SpreadsheetFormat = 'xlsx',
): SpreadsheetFormat {
  if (raw === undefined || raw === null) {
    return defaultFormat;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized.length === 0) {
      return defaultFormat;
    }
    if (normalized === 'xlsx' || normalized === 'csv') {
      return normalized;
    }
  }
  throw new BadRequestException({
    type: 'https://docs.nexhr.io/problems/invalid-export-format',
    title: 'Invalid Export Format',
    detail: `Unsupported spreadsheet format. Allowed values are "xlsx" and "csv".`,
  });
}

function sanitizeStringCell(raw: string): string {
  if (CWE_1236_FORMULA_RE.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

/**
 * Sanitizes a cell value for native Excel writing:
 * - Preserves finite `number`, `boolean`, valid `Date`, and converts `null`/`undefined` to `''`.
 * - Neutralizes CWE-1236 formula injection (`/^\s*[=+\-@]|^[\t\r\n]/` -> prefix `'`) on string values.
 */
export function sanitizeExcelCellValue(value: unknown): ExcelCellPrimitive {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return '';
    }
    return Object.is(value, -0) ? 0 : value;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value;
  }
  if (typeof value === 'string') {
    return sanitizeStringCell(value);
  }
  if (typeof value === 'bigint') {
    return sanitizeStringCell(value.toString());
  }
  if (typeof value === 'object') {
    const serialized = JSON.stringify(value, (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    return sanitizeStringCell(serialized ?? '');
  }
  return sanitizeStringCell(String(value));
}

/**
 * Converts a 1-based column number (`1` -> `'A'`, `27` -> `'AA'`) to an Excel column letter.
 */
export function excelColumnIndexToLetter(colIndex: number): string {
  let n = Math.trunc(colIndex);
  if (!Number.isInteger(n) || n < 1) {
    throw new BadRequestException('Excel column index must be >= 1.');
  }
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

/**
 * Formats a timestamp in Cambodia ICT (`Asia/Phnom_Penh`, `YYYY-MM-DD HH:mm:ss`).
 */
export function formatPhnomPenhTimestamp(date: Date = new Date()): string {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Phnom_Penh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(safeDate);

  const get = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? '00';

  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

function getColumnNumFmt(type?: ExcelColumnType): string | undefined {
  switch (type) {
    case 'text':
      return '@';
    case 'integer':
      return '#,##0';
    case 'decimal':
      return '#,##0.00';
    case 'currency_usd':
      return '$#,##0.00';
    case 'currency_khr':
      return '#,##0" ៛"';
    case 'percent':
      return '0.00%';
    case 'date':
      return 'yyyy-mm-dd';
    case 'datetime':
      return 'yyyy-mm-dd hh:mm';
    default:
      return undefined;
  }
}

function getDefaultColumnAlign(type?: ExcelColumnType): ExcelHorizontalAlign {
  switch (type) {
    case 'integer':
    case 'decimal':
    case 'currency_usd':
    case 'currency_khr':
    case 'percent':
      return 'right';
    case 'date':
    case 'datetime':
      return 'center';
    default:
      return 'left';
  }
}

function isNumericColumnType(type?: ExcelColumnType): boolean {
  return (
    type === 'integer' ||
    type === 'decimal' ||
    type === 'currency_usd' ||
    type === 'currency_khr' ||
    type === 'percent'
  );
}

function coerceTypedCellValue(
  rawValue: unknown,
  type?: ExcelColumnType,
): ExcelCellPrimitive {
  if (rawValue === null || rawValue === undefined || rawValue === '') {
    return '';
  }

  if (typeof rawValue === 'string') {
    if (isNumericColumnType(type) && STRICT_NUMERIC_STRING_RE.test(rawValue)) {
      const parsed = Number(rawValue);
      if (Number.isFinite(parsed)) {
        return Object.is(parsed, -0) ? 0 : parsed;
      }
    }
    if (type === 'date') {
      const dateMatch = STRICT_ISO_DATE_RE.exec(rawValue);
      if (dateMatch) {
        const year = Number(dateMatch[1]);
        const month = Number(dateMatch[2]);
        const day = Number(dateMatch[3]);
        const dt = new Date(Date.UTC(year, month - 1, day));
        if (
          dt.getUTCFullYear() === year &&
          dt.getUTCMonth() === month - 1 &&
          dt.getUTCDate() === day
        ) {
          return dt;
        }
      }
    }
    if (type === 'datetime' && STRICT_ISO_DATETIME_RE.test(rawValue)) {
      const dt = new Date(rawValue);
      if (!Number.isNaN(dt.getTime())) {
        return dt;
      }
    }
  }

  return sanitizeExcelCellValue(rawValue);
}

function measureVisualLineWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    const code = ch.codePointAt(0) ?? 0;
    if (
      (code >= 0x1780 && code <= 0x17ff) ||
      (code >= 0x19e0 && code <= 0x19ff)
    ) {
      // Khmer Unicode glyphs and stacked coeng clusters need wider horizontal padding.
      width += 1.35;
    } else if (
      (code >= 0x1100 && code <= 0x11ff) ||
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xff00 && code <= 0xff60)
    ) {
      width += 1.8;
    } else {
      width += 1;
    }
  }
  return width;
}

function measureDisplayWidth(
  value: ExcelCellPrimitive,
  type?: ExcelColumnType,
): number {
  if (value === '') {
    return 0;
  }
  if (value instanceof Date) {
    return type === 'datetime' ? 18 : 12;
  }
  if (typeof value === 'number') {
    const absStr = Math.abs(value).toLocaleString('en-US', {
      maximumFractionDigits: type === 'integer' || type === 'currency_khr' ? 0 : 2,
    });
    const signLen = value < 0 ? 1 : 0;
    if (type === 'currency_usd') return absStr.length + signLen + 3;
    if (type === 'currency_khr') return absStr.length + signLen + 4;
    if (type === 'percent') return absStr.length + signLen + 4;
    return absStr.length + signLen + 1;
  }
  if (typeof value === 'boolean') {
    return 6;
  }
  let maxLine = 0;
  for (const line of value.split(/\r?\n/)) {
    const w = measureVisualLineWidth(line);
    if (w > maxLine) maxLine = w;
  }
  return maxLine;
}

function sanitizeWorksheetName(
  rawName: string,
  usedNames: Set<string>,
  fallback: string,
): string {
  const cleaned = rawName
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31);
  let base = cleaned || fallback;
  if (base.toLowerCase() === 'history') {
    base = `${base}_1`;
  }
  let candidate = base;
  let suffix = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    const suffixText = ` (${suffix})`;
    candidate = `${base.slice(0, Math.max(1, 31 - suffixText.length))}${suffixText}`;
    suffix += 1;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

function resolveRowCellValue(
  row: Record<string, unknown> | readonly unknown[],
  colKey: string,
  colIdx: number,
): unknown {
  if (Array.isArray(row)) {
    return row[colIdx];
  }
  const record = row as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(record, colKey)) {
    return record[colKey];
  }
  return undefined;
}

function assertValidMaxRowsBound(maxRows: number): void {
  if (
    !Number.isInteger(maxRows) ||
    maxRows < 1 ||
    maxRows > HARD_MAX_EXPORT_ROWS
  ) {
    throw new BadRequestException(
      `Invalid Excel export maxRows bound: must be an integer between 1 and ${HARD_MAX_EXPORT_ROWS}.`,
    );
  }
}

function buildHairlineBorders(): Partial<Borders> {
  return {
    top: { style: 'thin', color: { argb: PALETTE.hairlineBorder } },
    bottom: { style: 'thin', color: { argb: PALETTE.hairlineBorder } },
    left: { style: 'thin', color: { argb: PALETTE.hairlineBorder } },
    right: { style: 'thin', color: { argb: PALETTE.hairlineBorder } },
  };
}

function buildHeaderBorders(): Partial<Borders> {
  return {
    top: { style: 'thin', color: { argb: PALETTE.nordicPineDark } },
    bottom: { style: 'thin', color: { argb: PALETTE.nordicPineDark } },
    left: { style: 'thin', color: { argb: PALETTE.headerBorder } },
    right: { style: 'thin', color: { argb: PALETTE.headerBorder } },
  };
}

function buildTotalsBorders(): Partial<Borders> {
  return {
    top: { style: 'thin', color: { argb: PALETTE.nordicPine } },
    bottom: { style: 'double', color: { argb: PALETTE.nordicPine } },
    left: { style: 'thin', color: { argb: PALETTE.hairlineBorder } },
    right: { style: 'thin', color: { argb: PALETTE.hairlineBorder } },
  };
}

function solidFill(argb: string): Fill {
  return {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb },
  };
}

function writeExecutiveSheet(
  workbook: Workbook,
  sheetOpts: StyledExcelSheetOptions,
  usedSheetNames: Set<string>,
  inheritedMaxRows?: number,
): void {
  const maxRows =
    sheetOpts.maxRows ?? inheritedMaxRows ?? DEFAULT_MAX_EXPORT_ROWS;
  assertValidMaxRowsBound(maxRows);

  if (sheetOpts.columns.length === 0) {
    throw new BadRequestException(
      'Excel worksheet must define at least one column.',
    );
  }
  if (sheetOpts.rows.length > maxRows) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/export-limit-exceeded',
      title: 'Export Limit Exceeded',
      detail: `Export exceeds maximum allowed limit of ${maxRows} rows. Narrow your filters and retry.`,
    });
  }

  const sheetName = sanitizeWorksheetName(
    sheetOpts.sheetName,
    usedSheetNames,
    'Export',
  );
  const worksheet = workbook.addWorksheet(sheetName, {
    properties: { defaultRowHeight: 22 },
  });

  const colCount = sheetOpts.columns.length;
  const maxColWidths = sheetOpts.columns.map((col) =>
    measureVisualLineWidth(String(sanitizeExcelCellValue(col.header))) + 3,
  );

  const hasBanner = Boolean(
    sheetOpts.title ||
      sheetOpts.subtitle ||
      sheetOpts.tenantLabel ||
      sheetOpts.periodLabel,
  );

  let currentRow = 1;

  if (hasBanner) {
    const titleText = sheetOpts.title ?? sheetName;
    const titleRow = worksheet.getRow(currentRow);
    titleRow.height = 28;
    const titleCell = titleRow.getCell(1);
    titleCell.value = sanitizeExcelCellValue(titleText);
    titleCell.font = {
      name: KHMER_FONT_FAMILY,
      size: 14,
      bold: true,
      color: { argb: PALETTE.nordicPine },
    } satisfies Partial<Font>;
    titleCell.alignment = {
      horizontal: 'left',
      vertical: 'middle',
      indent: 1,
    } satisfies Partial<Alignment>;
    for (let c = 1; c <= colCount; c += 1) {
      titleRow.getCell(c).fill = solidFill(PALETTE.alabasterBanner);
    }
    if (colCount > 1) {
      worksheet.mergeCells(currentRow, 1, currentRow, colCount);
    }
    currentRow += 1;

    const subtitleSegments: string[] = [];
    if (sheetOpts.subtitle) subtitleSegments.push(sheetOpts.subtitle);
    if (sheetOpts.tenantLabel) subtitleSegments.push(sheetOpts.tenantLabel);
    if (sheetOpts.periodLabel) subtitleSegments.push(sheetOpts.periodLabel);
    subtitleSegments.push(
      `Generated: ${formatPhnomPenhTimestamp(sheetOpts.generatedAt)} (ICT · Asia/Phnom_Penh)`,
    );

    const subtitleRow = worksheet.getRow(currentRow);
    subtitleRow.height = 20;
    const subtitleCell = subtitleRow.getCell(1);
    subtitleCell.value = sanitizeExcelCellValue(subtitleSegments.join('  |  '));
    subtitleCell.font = {
      name: KHMER_FONT_FAMILY,
      size: 9.5,
      italic: false,
      color: { argb: PALETTE.inkMuted },
    } satisfies Partial<Font>;
    subtitleCell.alignment = {
      horizontal: 'left',
      vertical: 'middle',
      indent: 1,
    } satisfies Partial<Alignment>;
    for (let c = 1; c <= colCount; c += 1) {
      const cell = subtitleRow.getCell(c);
      cell.fill = solidFill(PALETTE.alabasterBanner);
      cell.border = {
        bottom: { style: 'thin', color: { argb: PALETTE.nordicPine } },
      };
    }
    if (colCount > 1) {
      worksheet.mergeCells(currentRow, 1, currentRow, colCount);
    }
    currentRow += 1;
  }

  // Branded Deep Nordic Pine Header Row
  const headerRowNumber = currentRow;
  const headerRow = worksheet.getRow(headerRowNumber);
  headerRow.height = 28;
  const headerBorders = buildHeaderBorders();
  const headerFill = solidFill(PALETTE.nordicPine);
  const headerFont: Partial<Font> = {
    name: KHMER_FONT_FAMILY,
    size: 11,
    bold: true,
    color: { argb: PALETTE.white },
  };

  for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
    const col = sheetOpts.columns[colIdx];
    const cell = headerRow.getCell(colIdx + 1);
    cell.value = sanitizeExcelCellValue(col.header);
    cell.fill = headerFill;
    cell.font = headerFont;
    cell.border = headerBorders;
    cell.alignment = {
      horizontal: col.align ?? getDefaultColumnAlign(col.type),
      vertical: 'middle',
      wrapText: false,
    };
  }
  currentRow += 1;

  // Data Rows with Alternating Zebra Shading & Native Typed Cells
  const dataFont: Partial<Font> = {
    name: KHMER_FONT_FAMILY,
    size: 10.5,
    color: { argb: PALETTE.inkPrimary },
  };
  const oddFill = solidFill(PALETTE.zebraOdd);
  const evenFill = solidFill(PALETTE.zebraEven);
  const dataBorders = buildHairlineBorders();

  for (let rowIdx = 0; rowIdx < sheetOpts.rows.length; rowIdx += 1) {
    const sourceRow = sheetOpts.rows[rowIdx];
    const excelRow = worksheet.getRow(currentRow);
    excelRow.height = 22;
    // 1-based data row index: odd rows (1, 3, 5...) receive warm ivory #FAF9F6; even rows (2, 4, 6...) receive pure white #FFFFFF.
    const rowFill = (rowIdx + 1) % 2 === 1 ? oddFill : evenFill;

    for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
      const col = sheetOpts.columns[colIdx];
      const rawVal = resolveRowCellValue(sourceRow, col.key, colIdx);
      const cellVal = coerceTypedCellValue(rawVal, col.type);
      const cell = excelRow.getCell(colIdx + 1);

      cell.value = cellVal;
      cell.fill = rowFill;
      cell.font = dataFont;
      cell.border = dataBorders;
      cell.alignment = {
        horizontal: col.align ?? getDefaultColumnAlign(col.type),
        vertical: 'middle',
      };

      const numFmt = getColumnNumFmt(col.type);
      if (numFmt) {
        cell.numFmt = numFmt;
      }

      const displayWidth = measureDisplayWidth(cellVal, col.type);
      if (displayWidth > maxColWidths[colIdx]) {
        maxColWidths[colIdx] = displayWidth;
      }
    }

    currentRow += 1;
  }

  const lastDataRowNumber =
    sheetOpts.rows.length > 0 ? currentRow - 1 : headerRowNumber;

  // Optional Accounting Totals Footer Row
  if (sheetOpts.totalsRow) {
    const totalsExcelRow = worksheet.getRow(currentRow);
    totalsExcelRow.height = 25;
    const totalsFill = solidFill(PALETTE.totalsStone);
    const totalsFont: Partial<Font> = {
      name: KHMER_FONT_FAMILY,
      size: 10.5,
      bold: true,
      color: { argb: PALETTE.inkPrimary },
    };
    const totalsBorders = buildTotalsBorders();

    for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
      const col = sheetOpts.columns[colIdx];
      const hasVal = Object.prototype.hasOwnProperty.call(
        sheetOpts.totalsRow,
        col.key,
      );
      const rawTotal = hasVal ? sheetOpts.totalsRow[col.key] : '';
      const cellVal = coerceTypedCellValue(rawTotal, col.type);
      const cell = totalsExcelRow.getCell(colIdx + 1);

      cell.value = cellVal;
      cell.fill = totalsFill;
      cell.font = totalsFont;
      cell.border = totalsBorders;
      cell.alignment = {
        horizontal: col.align ?? getDefaultColumnAlign(col.type),
        vertical: 'middle',
      };

      const numFmt = getColumnNumFmt(col.type);
      if (numFmt && typeof cellVal === 'number') {
        cell.numFmt = numFmt;
      }

      const displayWidth = measureDisplayWidth(cellVal, col.type);
      if (displayWidth > maxColWidths[colIdx]) {
        maxColWidths[colIdx] = displayWidth;
      }
    }
    currentRow += 1;
  }

  // Optional Footer Note
  if (sheetOpts.footerNote) {
    currentRow += 1;
    const noteRow = worksheet.getRow(currentRow);
    noteRow.height = 19;
    const noteCell = noteRow.getCell(1);
    noteCell.value = sanitizeExcelCellValue(sheetOpts.footerNote);
    noteCell.font = {
      name: KHMER_FONT_FAMILY,
      size: 9,
      italic: true,
      color: { argb: PALETTE.inkMuted },
    };
    if (colCount > 1) {
      worksheet.mergeCells(currentRow, 1, currentRow, colCount);
    }
  }

  // Freeze pane immediately below header row & enable Excel AutoFilter across table data
  worksheet.views = [
    {
      state: 'frozen',
      ySplit: headerRowNumber,
      showGridLines: true,
    },
  ];
  worksheet.autoFilter = {
    from: { row: headerRowNumber, column: 1 },
    to: { row: lastDataRowNumber, column: colCount },
  };

  // Khmer-safe auto-fit column widths clamped to [12, 56]
  for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
    const col = sheetOpts.columns[colIdx];
    const width =
      typeof col.width === 'number' && Number.isFinite(col.width)
        ? Math.max(8, Math.min(80, Math.round(col.width * 10) / 10))
        : Math.max(
            MIN_COLUMN_WIDTH,
            Math.min(MAX_COLUMN_WIDTH, Math.ceil(maxColWidths[colIdx] + 4)),
          );
    worksheet.getColumn(colIdx + 1).width = width;
  }
}

async function serializeWorkbookToBuffer(workbook: Workbook): Promise<Buffer> {
  const raw = await workbook.xlsx.writeBuffer();
  if (Buffer.isBuffer(raw)) {
    return raw;
  }
  return Buffer.from(raw as ArrayBufferLike);
}

/**
 * Generates an executive multi-sheet or single-sheet styled Excel (`.xlsx`) workbook Buffer
 * following NEXHR's Nordic Pine visual identity, Khmer-safe typography & auto-fit widths,
 * frozen header panes, AutoFilter, accounting totals footer, and CWE-1236 formula neutralization.
 */
export async function buildStyledExcelWorkbook(
  opts: StyledExcelWorkbookOptions,
): Promise<Buffer> {
  const workbook = new Workbook();
  workbook.creator = opts.creator ?? 'NEXHR Enterprise HRIS';
  workbook.created = new Date();
  workbook.modified = new Date();
  if (opts.workbookTitle) {
    workbook.title = opts.workbookTitle;
  } else if (!opts.sheets && opts.title) {
    workbook.title = opts.title;
  }

  const sheets: readonly StyledExcelSheetOptions[] =
    'sheets' in opts && Array.isArray(opts.sheets) ? opts.sheets : [opts];

  if (sheets.length === 0) {
    throw new BadRequestException(
      'Excel workbook must contain at least one worksheet.',
    );
  }

  const workbookMaxRows = opts.maxRows ?? DEFAULT_MAX_EXPORT_ROWS;
  assertValidMaxRowsBound(workbookMaxRows);

  const totalRows = sheets.reduce((sum, s) => sum + s.rows.length, 0);
  if (totalRows > workbookMaxRows) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/export-limit-exceeded',
      title: 'Export Limit Exceeded',
      detail: `Export exceeds maximum allowed limit of ${workbookMaxRows} rows across all worksheets.`,
    });
  }

  const usedSheetNames = new Set<string>();
  for (const sheet of sheets) {
    writeExecutiveSheet(workbook, sheet, usedSheetNames, workbookMaxRows);
  }

  return serializeWorkbookToBuffer(workbook);
}

function buildInlineListFormula(allowedValues: readonly string[]): string | null {
  const cleaned = allowedValues
    .map((v) => String(v).trim())
    .filter((v) => v.length > 0)
    .map((v) => v.replace(/"/g, '""'));

  if (cleaned.length === 0) {
    return null;
  }

  // Excel OOXML enforces a 255-character limit on inline list validation formulae.
  const included: string[] = [];
  let charBudget = 2; // opening + closing quotes
  for (const item of cleaned) {
    const addition = (included.length > 0 ? 1 : 0) + item.length;
    if (charBudget + addition > 255) {
      break;
    }
    included.push(item);
    charBudget += addition;
  }

  if (included.length === 0) {
    return null;
  }

  return `"${included.join(',')}"`;
}

/**
 * Generates an executive 2-sheet import template workbook (`.xlsx`):
 * - **Sheet 1 (`Template`)**: Branded headers on Row 1 (parser-ready!), 1-2 bilingual EN+KH sample rows,
 *   frozen header pane, AutoFilter, auto-fit Khmer-safe widths, and Excel Data Validation dropdowns on rows `2..500`.
 * - **Sheet 2 (`Instructions`)**: Branded bilingual EN+KH field guide table (`Field Key`, `Column Header`,
 *   `Required`, `Format / Allowed Values`, `Description (EN)`, `ការពិពណ៌នា (ខ្មែរ)`) with wrapped text.
 */
export async function buildTwoSheetTemplateWorkbook(
  opts: TwoSheetTemplateOptions,
): Promise<Buffer> {
  if (opts.columns.length === 0) {
    throw new BadRequestException(
      'Template workbook must define at least one column.',
    );
  }

  const workbook = new Workbook();
  workbook.creator = 'NEXHR Enterprise HRIS';
  workbook.created = new Date();
  workbook.modified = new Date();
  workbook.title = opts.title ?? 'NEXHR Import Template';

  const usedSheetNames = new Set<string>();
  const templateSheetName = sanitizeWorksheetName(
    opts.templateSheetName ?? 'Template',
    usedSheetNames,
    'Template',
  );
  const instructionsSheetName = sanitizeWorksheetName(
    opts.instructionsSheetName ?? 'Instructions',
    usedSheetNames,
    'Instructions',
  );

  // Resolve sample rows (explicitly provided or derived from column `example` fields)
  const resolvedSampleRows: readonly (
    | Record<string, unknown>
    | readonly unknown[]
  )[] =
    opts.sampleRows && opts.sampleRows.length > 0
      ? opts.sampleRows
      : opts.columns.some((c) => c.example !== undefined)
        ? [opts.columns.map((c) => c.example ?? '')]
        : [];

  // -------------------------------------------------------------------------
  // Sheet 1: Template (Header strictly on Row 1 for seamless round-trip upload)
  // -------------------------------------------------------------------------
  const templateSheet = workbook.addWorksheet(templateSheetName, {
    properties: { defaultRowHeight: 22 },
  }) as WorksheetWithDataValidations;

  const colCount = opts.columns.length;
  const maxColWidths = opts.columns.map(
    (col) =>
      measureVisualLineWidth(String(sanitizeExcelCellValue(col.header))) + 3,
  );

  const headerRow = templateSheet.getRow(1);
  headerRow.height = 28;
  const headerFill = solidFill(PALETTE.nordicPine);
  const headerFont: Partial<Font> = {
    name: KHMER_FONT_FAMILY,
    size: 11,
    bold: true,
    color: { argb: PALETTE.white },
  };
  const headerBorders = buildHeaderBorders();

  for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
    const col = opts.columns[colIdx];
    const cell = headerRow.getCell(colIdx + 1);
    cell.value = sanitizeExcelCellValue(col.header);
    cell.fill = headerFill;
    cell.font = headerFont;
    cell.border = headerBorders;
    cell.alignment = {
      horizontal: col.align ?? getDefaultColumnAlign(col.type),
      vertical: 'middle',
    };
  }

  const dataFont: Partial<Font> = {
    name: KHMER_FONT_FAMILY,
    size: 10.5,
    color: { argb: PALETTE.inkPrimary },
  };
  const oddFill = solidFill(PALETTE.zebraOdd);
  const evenFill = solidFill(PALETTE.zebraEven);
  const dataBorders = buildHairlineBorders();

  for (let rowIdx = 0; rowIdx < resolvedSampleRows.length; rowIdx += 1) {
    const sampleRow = resolvedSampleRows[rowIdx];
    const excelRow = templateSheet.getRow(rowIdx + 2);
    excelRow.height = 22;
    const rowFill = (rowIdx + 1) % 2 === 1 ? oddFill : evenFill;

    for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
      const col = opts.columns[colIdx];
      const rawVal = resolveRowCellValue(sampleRow, col.key, colIdx);
      const cellVal = coerceTypedCellValue(rawVal, col.type);
      const cell = excelRow.getCell(colIdx + 1);
      cell.value = cellVal;
      cell.fill = rowFill;
      cell.font = dataFont;
      cell.border = dataBorders;
      cell.alignment = {
        horizontal: col.align ?? getDefaultColumnAlign(col.type),
        vertical: 'middle',
      };
      const numFmt = getColumnNumFmt(col.type);
      if (numFmt) {
        cell.numFmt = numFmt;
      }
      const w = measureDisplayWidth(cellVal, col.type);
      if (w > maxColWidths[colIdx]) {
        maxColWidths[colIdx] = w;
      }
    }
  }

  // Attach Excel Data Validation dropdowns on rows 2..validationEndRow (default 500)
  const validationEndRow = Math.max(
    2,
    Math.min(
      MAX_VALIDATION_END_ROW,
      Math.trunc(opts.validationEndRow ?? DEFAULT_VALIDATION_END_ROW),
    ),
  );

  for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
    const col = opts.columns[colIdx];
    if (!col.allowedValues || col.allowedValues.length === 0) {
      continue;
    }
    const formula = buildInlineListFormula(col.allowedValues);
    if (!formula) {
      continue;
    }
    const colLetter = excelColumnIndexToLetter(colIdx + 1);
    const rangeRef = `${colLetter}2:${colLetter}${validationEndRow}`;
    const safeChoicesSummary = col.allowedValues
      .map((v) => String(v).trim())
      .filter(Boolean)
      .join(', ')
      .slice(0, 200);

    const validation: DataValidation = {
      type: 'list',
      allowBlank: !col.required,
      formulae: [formula],
      showErrorMessage: true,
      errorStyle: 'warning',
      errorTitle: 'Invalid Value',
      error: `Allowed values: ${safeChoicesSummary}`,
      showInputMessage: true,
      promptTitle: col.header.slice(0, 32),
      prompt: `Select: ${safeChoicesSummary}`,
    };

    if (templateSheet.dataValidations) {
      templateSheet.dataValidations.add(rangeRef, validation);
    }
  }

  templateSheet.views = [
    {
      state: 'frozen',
      ySplit: 1,
      showGridLines: true,
    },
  ];
  templateSheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: {
      row: Math.max(1, resolvedSampleRows.length + 1),
      column: colCount,
    },
  };

  for (let colIdx = 0; colIdx < colCount; colIdx += 1) {
    const col = opts.columns[colIdx];
    const width =
      typeof col.width === 'number' && Number.isFinite(col.width)
        ? Math.max(8, Math.min(80, Math.round(col.width * 10) / 10))
        : Math.max(
            MIN_COLUMN_WIDTH,
            Math.min(MAX_COLUMN_WIDTH, Math.ceil(maxColWidths[colIdx] + 4)),
          );
    templateSheet.getColumn(colIdx + 1).width = width;
  }

  // -------------------------------------------------------------------------
  // Sheet 2: Instructions (Bilingual EN + KH Guide Table)
  // -------------------------------------------------------------------------
  const instructionsSheet = workbook.addWorksheet(instructionsSheetName, {
    properties: { defaultRowHeight: 24 },
  });

  const guideHeaders = [
    'Field Key',
    'Column Header',
    'Required',
    'Format / Allowed Values',
    'Description (EN)',
    'ការពិពណ៌នា (ខ្មែរ)',
  ] as const;
  const guideWidths = [22, 24, 18, 30, 44, 48] as const;

  // Title banner on Instructions sheet
  const guideTitleParts = [
    opts.title ?? 'NEXHR Import Template Instructions',
    opts.titleKh ?? 'ការណែនាំសម្រាប់ទម្រង់នាំចូលទិន្នន័យ',
  ];
  const instTitleRow = instructionsSheet.getRow(1);
  instTitleRow.height = 28;
  const instTitleCell = instTitleRow.getCell(1);
  instTitleCell.value = sanitizeExcelCellValue(guideTitleParts.join('  —  '));
  instTitleCell.font = {
    name: KHMER_FONT_FAMILY,
    size: 13.5,
    bold: true,
    color: { argb: PALETTE.nordicPine },
  };
  instTitleCell.alignment = {
    horizontal: 'left',
    vertical: 'middle',
    indent: 1,
  };
  for (let c = 1; c <= guideHeaders.length; c += 1) {
    instTitleRow.getCell(c).fill = solidFill(PALETTE.alabasterBanner);
  }
  instructionsSheet.mergeCells(1, 1, 1, guideHeaders.length);

  const instSubtitleRow = instructionsSheet.getRow(2);
  instSubtitleRow.height = 20;
  const subtitleText = [
    opts.subtitle ??
      `Fill data starting on Row 2 of the "${templateSheetName}" sheet without renaming Row 1 headers.`,
    `Generated: ${formatPhnomPenhTimestamp(opts.generatedAt)} (ICT · Asia/Phnom_Penh)`,
  ].join('  |  ');
  const instSubCell = instSubtitleRow.getCell(1);
  instSubCell.value = sanitizeExcelCellValue(subtitleText);
  instSubCell.font = {
    name: KHMER_FONT_FAMILY,
    size: 9.5,
    color: { argb: PALETTE.inkMuted },
  };
  instSubCell.alignment = {
    horizontal: 'left',
    vertical: 'middle',
    indent: 1,
  };
  for (let c = 1; c <= guideHeaders.length; c += 1) {
    const cell = instSubtitleRow.getCell(c);
    cell.fill = solidFill(PALETTE.alabasterBanner);
    cell.border = {
      bottom: { style: 'thin', color: { argb: PALETTE.nordicPine } },
    };
  }
  instructionsSheet.mergeCells(2, 1, 2, guideHeaders.length);

  // Instructions Header Row (Row 3)
  const instHeaderRow = instructionsSheet.getRow(3);
  instHeaderRow.height = 28;
  for (let c = 0; c < guideHeaders.length; c += 1) {
    const cell = instHeaderRow.getCell(c + 1);
    cell.value = guideHeaders[c];
    cell.fill = headerFill;
    cell.font = headerFont;
    cell.border = headerBorders;
    cell.alignment = {
      horizontal: c === 2 ? 'center' : 'left',
      vertical: 'middle',
      wrapText: true,
    };
  }

  // Instructions Data Rows
  for (let i = 0; i < opts.columns.length; i += 1) {
    const col = opts.columns[i];
    const row = instructionsSheet.getRow(i + 4);
    const formatParts: string[] = [];
    if (col.formatHint) {
      formatParts.push(col.formatHint);
    } else if (col.type) {
      formatParts.push(col.type);
    }
    if (col.allowedValues && col.allowedValues.length > 0) {
      formatParts.push(`Allowed: ${col.allowedValues.join(', ')}`);
    }

    const rowCells = [
      col.key,
      col.header,
      col.required ? 'Required / ចាំបាច់' : 'Optional / ជាជម្រើស',
      formatParts.join(' | ') || 'Text',
      col.descriptionEn,
      col.descriptionKh,
    ];

    const rowFill = (i + 1) % 2 === 1 ? oddFill : evenFill;
    let estimatedLines = 1;

    for (let c = 0; c < rowCells.length; c += 1) {
      const sanitized = sanitizeExcelCellValue(rowCells[c]);
      const cell = row.getCell(c + 1);
      cell.value = sanitized;
      cell.fill = rowFill;
      cell.font =
        c === 0
          ? { ...dataFont, bold: true, color: { argb: PALETTE.nordicPine } }
          : dataFont;
      cell.border = dataBorders;
      cell.alignment = {
        horizontal: c === 2 ? 'center' : 'left',
        vertical: 'top',
        wrapText: true,
      };

      const visualWidth = measureVisualLineWidth(String(sanitized));
      const approxLines = Math.max(
        1,
        Math.ceil(visualWidth / Math.max(10, guideWidths[c] - 4)),
      );
      if (approxLines > estimatedLines) {
        estimatedLines = approxLines;
      }
    }

    row.height = Math.max(24, Math.min(120, estimatedLines * 18 + 8));
  }

  instructionsSheet.views = [
    {
      state: 'frozen',
      ySplit: 3,
      showGridLines: true,
    },
  ];
  for (let c = 0; c < guideWidths.length; c += 1) {
    instructionsSheet.getColumn(c + 1).width = guideWidths[c];
  }

  return serializeWorkbookToBuffer(workbook);
}

function readUInt64AsSafeNumber(buffer: Buffer, offset: number): number {
  const big = buffer.readBigUInt64LE(offset);
  if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return Number(big);
}

function findZipEocdOffset(buffer: Buffer): number {
  const minPos = Math.max(0, buffer.byteLength - 22 - 65535);
  for (let pos = buffer.byteLength - 22; pos >= minPos; pos -= 1) {
    if (buffer.readUInt32LE(pos) === ZIP_SIG_EOCD) {
      const commentLen = buffer.readUInt16LE(pos + 20);
      if (pos + 22 + commentLen === buffer.byteLength) {
        return pos;
      }
    }
  }
  return -1;
}

function parseZip64ExtraSizes(
  buffer: Buffer,
  extraOffset: number,
  extraLen: number,
  needsUncompressed: boolean,
  needsCompressed: boolean,
  needsLocalOffset: boolean,
): { uncompressed?: number; compressed?: number; localOffset?: number } {
  const extraEnd = extraOffset + extraLen;
  let pos = extraOffset;
  while (pos + 4 <= extraEnd) {
    const headerId = buffer.readUInt16LE(pos);
    const dataSize = buffer.readUInt16LE(pos + 2);
    const dataStart = pos + 4;
    const dataEnd = dataStart + dataSize;
    if (dataEnd > extraEnd) {
      break;
    }
    if (headerId === 0x0001) {
      let cursor = dataStart;
      const out: {
        uncompressed?: number;
        compressed?: number;
        localOffset?: number;
      } = {};
      if (needsUncompressed && cursor + 8 <= dataEnd) {
        out.uncompressed = readUInt64AsSafeNumber(buffer, cursor);
        cursor += 8;
      }
      if (needsCompressed && cursor + 8 <= dataEnd) {
        out.compressed = readUInt64AsSafeNumber(buffer, cursor);
        cursor += 8;
      }
      if (needsLocalOffset && cursor + 8 <= dataEnd) {
        out.localOffset = readUInt64AsSafeNumber(buffer, cursor);
      }
      return out;
    }
    pos = dataEnd;
  }
  return {};
}

function isForbiddenMacroEntry(normalizedPath: string): boolean {
  return FORBIDDEN_MACRO_PATTERNS.some((pattern) =>
    normalizedPath.includes(pattern),
  );
}

/**
 * Pure zero-dependency ZIP End-of-Central-Directory & Central Directory binary inspector.
 * Executes BEFORE `exceljs` inflates a single byte to guarantee true zip-bomb, macro,
 * Zip-Slip path traversal, overlapping-entry, and corrupt-archive immunity.
 */
export function inspectZipSafety(
  buffer: Buffer,
  opts?: ZipSafetyOptions,
): ZipSafetyReport {
  if (!Buffer.isBuffer(buffer)) {
    throw new BadRequestException('Spreadsheet payload must be a valid Buffer.');
  }

  const maxUploadBytes = opts?.maxUploadBytes ?? DEFAULT_MAX_XLSX_UPLOAD_BYTES;
  const maxUncompressedBytes =
    opts?.maxUncompressedBytes ?? DEFAULT_MAX_XLSX_UNCOMPRESSED_BYTES;
  const maxCompressionRatio =
    opts?.maxCompressionRatio ?? DEFAULT_MAX_XLSX_COMPRESSION_RATIO;
  const maxEntries = opts?.maxEntries ?? DEFAULT_MAX_XLSX_ZIP_ENTRIES;

  if (!Number.isInteger(maxUploadBytes) || maxUploadBytes < 22) {
    throw new BadRequestException('Invalid ZIP maxUploadBytes bound.');
  }
  if (!Number.isInteger(maxUncompressedBytes) || maxUncompressedBytes < 1) {
    throw new BadRequestException('Invalid ZIP maxUncompressedBytes bound.');
  }
  if (!Number.isFinite(maxCompressionRatio) || maxCompressionRatio < 1) {
    throw new BadRequestException('Invalid ZIP maxCompressionRatio bound.');
  }
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new BadRequestException('Invalid ZIP maxEntries bound.');
  }

  if (buffer.byteLength === 0) {
    throw new BadRequestException('Uploaded .xlsx file is empty.');
  }
  if (buffer.byteLength > maxUploadBytes) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/payload-too-large',
      title: 'Payload Too Large',
      detail: `Excel upload exceeds maximum allowed size of ${maxUploadBytes} bytes.`,
    });
  }
  if (
    buffer.byteLength < 22 ||
    buffer.readUInt32LE(0) !== ZIP_SIG_LOCAL_FILE_HEADER
  ) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
      title: 'Invalid Excel Archive',
      detail:
        'Uploaded file does not have a valid .xlsx ZIP signature (PK\\x03\\x04).',
    });
  }

  const eocdPos = findZipEocdOffset(buffer);
  if (eocdPos < 0) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
      title: 'Corrupt Excel Archive',
      detail:
        'Uploaded .xlsx archive is truncated or missing its ZIP End-of-Central-Directory record.',
    });
  }

  const diskNumber = buffer.readUInt16LE(eocdPos + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdPos + 6);
  if (diskNumber !== 0 || cdStartDisk !== 0) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
      title: 'Unsupported Multi-Disk ZIP Archive',
      detail: 'Multi-disk ZIP archives are not permitted for .xlsx uploads.',
    });
  }

  let totalEntries = buffer.readUInt16LE(eocdPos + 10);
  let cdSize = buffer.readUInt32LE(eocdPos + 12);
  let cdOffset = buffer.readUInt32LE(eocdPos + 16);

  // Handle ZIP64 EOCD when standard fields carry sentinel values
  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    const locatorPos = eocdPos - 20;
    if (
      locatorPos < 0 ||
      buffer.readUInt32LE(locatorPos) !== ZIP_SIG_ZIP64_EOCD_LOCATOR
    ) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
        title: 'Corrupt ZIP64 Archive',
        detail:
          'Uploaded .xlsx archive declares ZIP64 headers but lacks a valid ZIP64 locator.',
      });
    }
    const zip64EocdOffset = readUInt64AsSafeNumber(buffer, locatorPos + 8);
    if (
      zip64EocdOffset + 56 > locatorPos ||
      buffer.readUInt32LE(zip64EocdOffset) !== ZIP_SIG_ZIP64_EOCD
    ) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
        title: 'Corrupt ZIP64 Archive',
        detail: 'Uploaded .xlsx archive has an invalid ZIP64 EOCD record.',
      });
    }
    totalEntries = readUInt64AsSafeNumber(buffer, zip64EocdOffset + 32);
    cdSize = readUInt64AsSafeNumber(buffer, zip64EocdOffset + 40);
    cdOffset = readUInt64AsSafeNumber(buffer, zip64EocdOffset + 48);
  }

  if (totalEntries === 0) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
      title: 'Empty Excel Archive',
      detail: 'Uploaded .xlsx archive contains zero ZIP entries.',
    });
  }
  if (totalEntries > maxEntries) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/zip-safety-violation',
      title: 'Unsafe Excel Archive Rejected',
      detail: `Uploaded .xlsx archive contains ${totalEntries} entries, exceeding the maximum allowed limit of ${maxEntries}.`,
    });
  }

  const cdEnd = cdOffset + cdSize;
  if (cdOffset < 0 || cdSize < 46 || cdEnd > eocdPos) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
      title: 'Corrupt Excel Central Directory',
      detail:
        'Uploaded .xlsx archive has invalid Central Directory bounds.',
    });
  }

  let cursor = cdOffset;
  let totalCompressedBytes = 0;
  let totalUncompressedBytes = 0;
  let maxObservedRatio = 0;
  const entries: string[] = [];
  const seenLocalHeaderOffsets = new Set<number>();

  for (let i = 0; i < totalEntries; i += 1) {
    if (
      cursor + 46 > cdEnd ||
      buffer.readUInt32LE(cursor) !== ZIP_SIG_CENTRAL_DIR_HEADER
    ) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
        title: 'Corrupt Excel Central Directory Entry',
        detail:
          'Uploaded .xlsx archive contains a malformed Central Directory header.',
      });
    }

    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    let compressedSize = buffer.readUInt32LE(cursor + 20);
    let uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLen = buffer.readUInt16LE(cursor + 28);
    const extraFieldLen = buffer.readUInt16LE(cursor + 30);
    const fileCommentLen = buffer.readUInt16LE(cursor + 32);
    let localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const extraStart = nameStart + fileNameLen;
    const nextCursor = extraStart + extraFieldLen + fileCommentLen;

    if (nextCursor > cdEnd) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
        title: 'Corrupt Excel Central Directory Entry',
        detail: 'Central Directory entry extends past declared bounds.',
      });
    }

    if (compressionMethod !== 0 && compressionMethod !== 8) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/zip-safety-violation',
        title: 'Unsupported Compression Method',
        detail: `Excel archive entry uses unsupported ZIP compression method (${compressionMethod}).`,
      });
    }

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      const zip64 = parseZip64ExtraSizes(
        buffer,
        extraStart,
        extraFieldLen,
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff,
      );
      if (zip64.uncompressed !== undefined) uncompressedSize = zip64.uncompressed;
      if (zip64.compressed !== undefined) compressedSize = zip64.compressed;
      if (zip64.localOffset !== undefined) localHeaderOffset = zip64.localOffset;
    }

    const entryName = buffer.toString('utf8', nameStart, extraStart);
    const normalizedPath = entryName.replace(/\\/g, '/').toLowerCase();

    if (
      entryName.includes('\0') ||
      normalizedPath.startsWith('/') ||
      /(^|\/)\.\.(\/|$)/.test(normalizedPath)
    ) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/zip-safety-violation',
        title: 'Unsafe Archive Path Rejected',
        detail: `Excel archive contains an unsafe path traversal entry "${entryName}".`,
      });
    }

    if (isForbiddenMacroEntry(normalizedPath)) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/macro-workbook-rejected',
        title: 'Macro-Enabled Workbook Rejected',
        detail:
          'Excel workbooks containing VBA macros (vbaProject.bin) are strictly forbidden.',
      });
    }

    // Cross-check Local File Header to block spoofed CD sizes and overlapping zip-bomb kernels
    if (seenLocalHeaderOffsets.has(localHeaderOffset)) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/zip-safety-violation',
        title: 'Overlapping ZIP Entries Rejected',
        detail:
          'Uploaded .xlsx archive contains overlapping local file headers (suspected zip bomb).',
      });
    }
    seenLocalHeaderOffsets.add(localHeaderOffset);

    if (
      localHeaderOffset + 30 > cdOffset ||
      buffer.readUInt32LE(localHeaderOffset) !== ZIP_SIG_LOCAL_FILE_HEADER
    ) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
        title: 'Corrupt Local File Header',
        detail:
          'Uploaded .xlsx archive has an invalid Local File Header offset.',
      });
    }

    const localFlags = buffer.readUInt16LE(localHeaderOffset + 6);
    const hasDataDescriptor = (localFlags & 0x0008) !== 0;
    const localCompressed = buffer.readUInt32LE(localHeaderOffset + 18);
    const localUncompressed = buffer.readUInt32LE(localHeaderOffset + 22);

    const effectiveUncompressed = hasDataDescriptor
      ? uncompressedSize
      : Math.max(uncompressedSize, localUncompressed);
    const effectiveCompressed = hasDataDescriptor
      ? compressedSize
      : Math.max(compressedSize, localCompressed);

    if (effectiveUncompressed > 0 && effectiveCompressed === 0) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/zip-safety-violation',
        title: 'Suspicious Compression Ratio Rejected',
        detail:
          'Uploaded .xlsx archive declares non-zero uncompressed data with zero compressed bytes.',
      });
    }

    if (
      effectiveUncompressed >= RATIO_CHECK_MIN_UNCOMPRESSED_BYTES &&
      effectiveCompressed > 0
    ) {
      const entryRatio = effectiveUncompressed / effectiveCompressed;
      if (entryRatio > maxObservedRatio) {
        maxObservedRatio = entryRatio;
      }
      if (entryRatio > maxCompressionRatio) {
        throw new BadRequestException({
          type: 'https://docs.nexhr.io/problems/zip-safety-violation',
          title: 'Zip Bomb Rejected',
          detail: `Excel archive entry "${entryName}" compression ratio (${entryRatio.toFixed(1)}x) exceeds safety limit of ${maxCompressionRatio}x.`,
        });
      }
    }

    totalCompressedBytes += effectiveCompressed;
    totalUncompressedBytes += effectiveUncompressed;

    if (totalUncompressedBytes > maxUncompressedBytes) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/zip-safety-violation',
        title: 'Uncompressed Size Limit Exceeded',
        detail: `Excel archive uncompressed size exceeds safety limit of ${maxUncompressedBytes} bytes.`,
      });
    }

    entries.push(entryName);
    cursor = nextCursor;
  }

  const aggregateRatio =
    totalCompressedBytes > 0
      ? totalUncompressedBytes / totalCompressedBytes
      : 0;
  const reportedRatio = Math.max(aggregateRatio, maxObservedRatio);

  if (
    totalUncompressedBytes >= RATIO_CHECK_MIN_UNCOMPRESSED_BYTES &&
    aggregateRatio > maxCompressionRatio
  ) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/zip-safety-violation',
      title: 'Zip Bomb Rejected',
      detail: `Excel archive aggregate compression ratio (${aggregateRatio.toFixed(1)}x) exceeds safety limit of ${maxCompressionRatio}x.`,
    });
  }

  return {
    entryCount: entries.length,
    compressedBytes: totalCompressedBytes,
    uncompressedBytes: totalUncompressedBytes,
    compressionRatio: Math.round(reportedRatio * 100) / 100,
    entries,
  };
}

function getLowerExtension(fileName?: string): string {
  if (!fileName || typeof fileName !== 'string') {
    return '';
  }
  const trimmed = fileName.trim();
  const dotIdx = trimmed.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) {
    return '';
  }
  return trimmed.slice(dotIdx).toLowerCase();
}

function hasZipMagicBytes(buffer: Buffer): boolean {
  return (
    buffer.byteLength >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

function decodeStrictBase64Buffer(base64: string, maxBytes: number): Buffer {
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) {
    throw new BadRequestException('Uploaded base64 spreadsheet payload is empty.');
  }

  const maxEncodedChars = Math.ceil(maxBytes / 3) * 4 + 4;
  if (cleaned.length > maxEncodedChars) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/payload-too-large',
      title: 'Payload Too Large',
      detail: `Encoded spreadsheet payload exceeds maximum allowed decoded size of ${maxBytes} bytes.`,
    });
  }

  if (
    cleaned.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)
  ) {
    throw new BadRequestException(
      'Uploaded spreadsheet base64 payload is malformed.',
    );
  }

  const decoded = Buffer.from(cleaned, 'base64');
  if (decoded.byteLength === 0) {
    throw new BadRequestException('Decoded spreadsheet payload is empty.');
  }
  if (decoded.byteLength > maxBytes) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/payload-too-large',
      title: 'Payload Too Large',
      detail: `Decoded spreadsheet payload exceeds maximum allowed size of ${maxBytes} bytes.`,
    });
  }
  return decoded;
}

function formatUtcIsoDate(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, '0');
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Extracts a string representation from any ExcelJS cell value WITHOUT executing formulas.
 * - Dates are formatted deterministically as `YYYY-MM-DD`.
 * - Formula cells return only their cached evaluated `result` (never re-evaluated).
 */
function extractCellText(value: CellValue): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : formatUtcIsoDate(value);
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText
        .map((part) => (typeof part.text === 'string' ? part.text : ''))
        .join('');
    }
    if ('hyperlink' in value && 'text' in value) {
      return extractCellText(value.text as CellValue);
    }
    if ('formula' in value || 'sharedFormula' in value) {
      if ('result' in value && value.result !== undefined) {
        return extractCellText(value.result as CellValue);
      }
      return '';
    }
    if ('error' in value && typeof value.error === 'string') {
      return value.error;
    }
  }
  return '';
}

function selectTargetWorksheet(
  workbook: Workbook,
  requestedSheetName?: string,
): Worksheet {
  if (requestedSheetName) {
    const exact = workbook.getWorksheet(requestedSheetName);
    if (exact) {
      return exact;
    }
    const lower = requestedSheetName.trim().toLowerCase();
    const insensitive = workbook.worksheets.find(
      (ws) => ws.name.trim().toLowerCase() === lower,
    );
    if (insensitive) {
      return insensitive;
    }
    throw new BadRequestException(
      `Excel workbook does not contain worksheet "${requestedSheetName}".`,
    );
  }

  const first = workbook.worksheets[0];
  if (!first) {
    throw new BadRequestException(
      'Excel workbook contains no readable worksheets.',
    );
  }
  return first;
}

async function parseXlsxBufferInternal(
  xlsxBuffer: Buffer,
  opts: ParseSpreadsheetOptions,
  maxBytes: number,
  maxColumns: number,
): Promise<ParsedCsvResult> {
  // CRITICAL: Run pure binary ZIP safety inspection BEFORE ExcelJS inflates a single byte!
  inspectZipSafety(xlsxBuffer, {
    maxUploadBytes: maxBytes,
    ...opts.zipSafety,
  });

  const workbook = new Workbook();
  try {
    await workbook.xlsx.load(xlsxBuffer as unknown as ExcelJsBuffer);
  } catch {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/invalid-spreadsheet',
      title: 'Invalid Excel Workbook',
      detail:
        'Uploaded .xlsx file could not be parsed as a valid OpenXML workbook.',
    });
  }

  const worksheet = selectTargetWorksheet(workbook, opts.sheetName);
  const headerRowNum = opts.headerRowNumber ?? 1;
  if (!Number.isInteger(headerRowNum) || headerRowNum < 1) {
    throw new BadRequestException('Invalid Excel headerRowNumber option.');
  }

  const headerRow = worksheet.findRow(headerRowNum);
  if (!headerRow) {
    throw new BadRequestException('Excel worksheet contains no header row.');
  }
  const rawHeaderCount = Math.max(headerRow.actualCellCount, headerRow.cellCount);
  let lastNonEmptyHeaderCol = 0;
  const rawHeaderTexts: string[] = [];

  // Scan up to maxColumns + 1 to detect excess columns fail-closed
  const scanLimit = Math.min(Math.max(rawHeaderCount, 0), maxColumns + 1);
  for (let c = 1; c <= scanLimit; c += 1) {
    const text = extractCellText(headerRow.getCell(c).value).trim();
    rawHeaderTexts.push(text);
    if (text.length > 0) {
      lastNonEmptyHeaderCol = c;
    }
  }

  if (lastNonEmptyHeaderCol === 0) {
    throw new BadRequestException('Excel worksheet contains no header row.');
  }
  if (lastNonEmptyHeaderCol > maxColumns) {
    throw new BadRequestException(
      `Excel header row exceeds maximum allowed column count of ${maxColumns}.`,
    );
  }

  const headers: string[] = [];
  const seenHeaders = new Set<string>();
  for (let c = 0; c < lastNonEmptyHeaderCol; c += 1) {
    const trimmed = rawHeaderTexts[c] ?? '';
    const header = opts.normalizeHeaders ? trimmed.toLowerCase() : trimmed;
    if (!header) {
      throw new BadRequestException(
        `Excel header at column ${c + 1} must not be empty.`,
      );
    }
    if (FORBIDDEN_PROTOTYPE_KEYS.has(header)) {
      throw new BadRequestException(
        `Spreadsheet contains forbidden header name "${header}".`,
      );
    }
    const dedupKey = header.toLowerCase();
    if (seenHeaders.has(dedupKey)) {
      throw new BadRequestException(
        `Spreadsheet contains duplicate header "${header}".`,
      );
    }
    seenHeaders.add(dedupKey);
    headers.push(header);
  }

  if (opts.requiredHeaders && opts.requiredHeaders.length > 0) {
    const headerLookup = new Set(
      opts.normalizeHeaders ? headers : headers.map((h) => h.trim()),
    );
    const missing = opts.requiredHeaders
      .map((req) =>
        opts.normalizeHeaders ? req.trim().toLowerCase() : req.trim(),
      )
      .filter((req) => !headerLookup.has(req));

    if (missing.length > 0) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-csv-headers',
        title: 'Missing Required Spreadsheet Headers',
        detail: `Spreadsheet is missing required header(s): ${missing.join(', ')}.`,
        errors: missing.map((col) => ({
          field: col,
          code: 'MISSING_CSV_HEADER',
          message: `Required spreadsheet column "${col}" is missing.`,
        })),
      });
    }
  }

  const rows: ParsedCsvRow[] = [];

  // Iterate sparsely via `eachRow({ includeEmpty: false })` so a sparse workbook with a single
  // distant cell (e.g. A1048576) cannot trigger million-row allocation DoS.
  worksheet.eachRow({ includeEmpty: false }, (excelRow, r) => {
    if (r <= headerRowNum) {
      return;
    }

    const cells: string[] = [];
    let hasNonBlank = false;

    for (let c = 1; c <= headers.length; c += 1) {
      const cellText = extractCellText(excelRow.getCell(c).value);
      cells.push(cellText);
      if (cellText.trim().length > 0) {
        hasNonBlank = true;
      }
    }

    if (!hasNonBlank) {
      return;
    }

    if (rows.length >= opts.maxRows) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/import-limit-exceeded',
        title: 'Import Row Limit Exceeded',
        detail: `Spreadsheet upload exceeds maximum allowed limit of ${opts.maxRows} data rows.`,
      });
    }

    const values: Record<string, string> = {};
    for (let colIdx = 0; colIdx < headers.length; colIdx += 1) {
      values[headers[colIdx]] = cells[colIdx] ?? '';
    }

    rows.push({
      lineNumber: r,
      rowNumber: rows.length + 1,
      cells,
      values,
    });
  });

  return {
    headers,
    rows,
    totalRows: rows.length,
    hadBom: false,
  };
}

/**
 * Unified, security-hardened spreadsheet parser supporting BOTH `.xlsx` (from `buffer` or `base64`)
 * and `.csv` (from `csvText`, `buffer`, or `base64`).
 * Returns the exact `ParsedCsvResult` contract (`{ headers, rows, totalRows, hadBom }`)
 * for drop-in compatibility with existing NEXHR import pipelines.
 */
export async function parseSpreadsheetUpload(
  input: SpreadsheetUploadInput,
  opts: ParseSpreadsheetOptions,
): Promise<ParsedCsvResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_XLSX_UPLOAD_BYTES;
  const maxColumns = opts.maxColumns ?? DEFAULT_MAX_CSV_COLUMNS;

  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new BadRequestException('Invalid spreadsheet parser maxBytes bound.');
  }
  if (!Number.isInteger(opts.maxRows) || opts.maxRows < 1) {
    throw new BadRequestException('Invalid spreadsheet parser maxRows bound.');
  }
  if (!Number.isInteger(maxColumns) || maxColumns < 1) {
    throw new BadRequestException(
      'Invalid spreadsheet parser maxColumns bound.',
    );
  }

  const ext = getLowerExtension(input.fileName);
  if (ext) {
    if (FORBIDDEN_UPLOAD_EXTENSIONS.has(ext)) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/unsupported-spreadsheet-format',
        title: 'Unsupported Legacy or Macro Excel Format',
        detail: `File extension "${ext}" is not permitted. Please upload a standard ".xlsx" or ".csv" file.`,
      });
    }
    if (ext !== '.xlsx' && ext !== '.csv') {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/unsupported-spreadsheet-format',
        title: 'Unsupported File Extension',
        detail: `File extension "${ext}" is not supported. Allowed extensions are ".xlsx" and ".csv".`,
      });
    }
  }

  const csvOpts = {
    maxBytes,
    maxRows: opts.maxRows,
    requiredHeaders: opts.requiredHeaders,
    maxColumns,
    normalizeHeaders: opts.normalizeHeaders,
  };

  if (input.buffer !== undefined) {
    if (!Buffer.isBuffer(input.buffer) || input.buffer.byteLength === 0) {
      throw new BadRequestException('Uploaded spreadsheet buffer is empty.');
    }
    if (input.buffer.byteLength > maxBytes) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/payload-too-large',
        title: 'Payload Too Large',
        detail: `Spreadsheet payload exceeds maximum allowed size of ${maxBytes} bytes.`,
      });
    }
    if (hasZipMagicBytes(input.buffer) || ext === '.xlsx') {
      return parseXlsxBufferInternal(input.buffer, opts, maxBytes, maxColumns);
    }
    return parseCsvBuffer(input.buffer, csvOpts);
  }

  if (typeof input.base64 === 'string' && input.base64.trim().length > 0) {
    const decoded = decodeStrictBase64Buffer(input.base64, maxBytes);
    if (hasZipMagicBytes(decoded) || ext === '.xlsx') {
      return parseXlsxBufferInternal(decoded, opts, maxBytes, maxColumns);
    }
    return parseCsvBuffer(decoded, csvOpts);
  }

  if (typeof input.csvText === 'string' && input.csvText.length > 0) {
    if (ext === '.xlsx') {
      throw new BadRequestException(
        'Binary .xlsx files must be uploaded via fileBase64 or buffer, not csvText.',
      );
    }
    return parseCsvText(input.csvText, csvOpts);
  }

  throw new BadRequestException(
    'Spreadsheet payload is required (provide buffer, base64, or csvText).',
  );
}

function stripHeaderControlChars(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      out += value[i];
    }
  }
  return out;
}

/**
 * Writes standardized security & download headers (`Content-Type`, sanitized `Content-Disposition`,
 * `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, plus optional domain headers)
 * and transmits the `.xlsx` Buffer or UTF-8 `.csv` string to an Express/NestJS response.
 */
export function sendSpreadsheetResponse(
  res: SpreadsheetHttpResponseLike,
  opts: SendSpreadsheetResponseOptions,
): void {
  const cleanBase =
    opts.filenameBase.replace(/\.(?:xlsx|csv)$/i, '').trim() || 'export';
  const filename = `${cleanBase}.${opts.format}`;

  res.setHeader(
    'Content-Type',
    opts.format === 'xlsx' ? XLSX_MIME_TYPE : CSV_MIME_TYPE,
  );
  res.setHeader(
    'Content-Disposition',
    buildContentDispositionHeader(filename, `export.${opts.format}`),
  );
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (opts.extraHeaders) {
    for (const [headerName, headerValue] of Object.entries(opts.extraHeaders)) {
      const safeName = stripHeaderControlChars(headerName).trim();
      if (!safeName) continue;
      res.setHeader(safeName, stripHeaderControlChars(String(headerValue)));
    }
  }

  if (opts.format === 'xlsx') {
    if (!Buffer.isBuffer(opts.xlsxBuffer)) {
      throw new BadRequestException(
        'xlsxBuffer is required when sending an xlsx spreadsheet response.',
      );
    }
    res.send(opts.xlsxBuffer);
    return;
  }

  if (typeof opts.csvText !== 'string') {
    throw new BadRequestException(
      'csvText is required when sending a csv spreadsheet response.',
    );
  }
  res.send(opts.csvText);
}
