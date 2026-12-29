import { BadRequestException } from '@nestjs/common';
import { FORBIDDEN_PROTOTYPE_KEYS } from './prototype-pollution.util';

export const UTF8_BOM = '\uFEFF';
export const DEFAULT_MAX_EXPORT_ROWS = 10_000;
export const HARD_MAX_EXPORT_ROWS = 50_000;
export const DEFAULT_MAX_CSV_COLUMNS = 100;

/**
 * CWE-1236 spreadsheet formula injection pattern:
 * - Leading optional whitespace followed by `=`, `+`, `-`, or `@`
 * - Leading tab (`\t`), carriage return (`\r`), or line feed (`\n`)
 */
const CWE_1236_FORMULA_RE = /^\s*[=+\-@]|^[\t\r\n]/;

const MAX_FILENAME_LENGTH = 180;

function stringifyCellValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (typeof value === 'object') {
    return JSON.stringify(value, (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
  }
  return String(value);
}

/**
 * Neutralizes CWE-1236 formula injection (including leading whitespace/tabs/CR/LF)
 * by prefixing with a single quote (`'`), then applies RFC 4180 double-quote escaping.
 */
export function sanitizeCsvCell(value: unknown): string {
  let text = stringifyCellValue(value);

  if (CWE_1236_FORMULA_RE.test(text)) {
    text = `'${text}`;
  }

  if (
    text.includes('"') ||
    text.includes(',') ||
    text.includes('\n') ||
    text.includes('\r')
  ) {
    return `"${text.replace(/"/g, '""')}"`;
  }

  return text;
}

export interface BuildCsvOptions {
  /** Maximum number of data rows allowed (defaults to `DEFAULT_MAX_EXPORT_ROWS`, capped at `HARD_MAX_EXPORT_ROWS`). */
  maxRows?: number;
}

/**
 * Builds an RFC 4180 CSV string with an explicit leading UTF-8 BOM (`\uFEFF`)
 * for lossless Khmer Unicode rendering in Excel.
 * Fails closed (`400 Bad Request`) when `rows.length` exceeds the bounded row cap.
 */
export function buildUtf8BomCsv(
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  opts?: BuildCsvOptions,
): string {
  const maxRows = opts?.maxRows ?? DEFAULT_MAX_EXPORT_ROWS;
  if (
    !Number.isInteger(maxRows) ||
    maxRows < 1 ||
    maxRows > HARD_MAX_EXPORT_ROWS
  ) {
    throw new BadRequestException(
      `Invalid CSV export maxRows bound: must be an integer between 1 and ${HARD_MAX_EXPORT_ROWS}.`,
    );
  }

  if (rows.length > maxRows) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/export-limit-exceeded',
      title: 'Export Limit Exceeded',
      detail: `Export exceeds maximum allowed limit of ${maxRows} rows. Narrow your filters and retry.`,
    });
  }

  if (headers.length === 0) {
    return UTF8_BOM;
  }

  const headerLine = headers.map((h) => sanitizeCsvCell(h)).join(',');
  const dataLines = rows.map((row) =>
    headers.map((_, idx) => sanitizeCsvCell(row[idx])).join(','),
  );

  return `${UTF8_BOM}${[headerLine, ...dataLines].join('\r\n')}`;
}

function stripControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code > 0x1f && code !== 0x7f) {
      out += input[i];
    }
  }
  return out;
}

function encodeRfc5987Value(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*!]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function splitExtension(name: string): { base: string; ext: string } {
  const dotIdx = name.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === name.length - 1) {
    return { base: name, ext: '' };
  }
  const ext = name.slice(dotIdx);
  if (!/^\.[A-Za-z0-9]{1,10}$/.test(ext)) {
    return { base: name, ext: '' };
  }
  return { base: name.slice(0, dotIdx), ext };
}

/**
 * Builds a header-injection-safe `Content-Disposition` attachment header.
 * Strips CR/LF/control chars, quotes, semicolons, and path separators, emitting
 * both an ASCII-safe `filename="..."` fallback and an RFC 5987 `filename*=UTF-8''...`.
 */
export function buildContentDispositionHeader(
  filename: string,
  fallbackFilename = 'export.csv',
): string {
  const safeFallback =
    stripControlChars(fallbackFilename)
      .replace(/[^A-Za-z0-9._-]/g, '_')
      .replace(/^\.+/, '')
      .slice(0, MAX_FILENAME_LENGTH) || 'export.csv';

  const raw = typeof filename === 'string' ? filename : '';
  // Reject/strip CR, LF, NUL, other control chars, path separators, traversal sequences, quotes, and semicolons.
  const cleanedUnicode = stripControlChars(raw)
    .replace(/[/\\]/g, '_')
    .replace(/["';]/g, '')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[._\s]+|[._\s]+$/g, '')
    .slice(0, MAX_FILENAME_LENGTH);

  const effectiveUnicode = cleanedUnicode || safeFallback;

  const { base: unicodeBase, ext: unicodeExt } = splitExtension(effectiveUnicode);
  const asciiBase = unicodeBase
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');

  const { base: fallbackBase, ext: fallbackExt } = splitExtension(safeFallback);
  const asciiSafe = (
    asciiBase
      ? `${asciiBase}${unicodeExt}`
      : `${fallbackBase || 'export'}${unicodeExt || fallbackExt}`
  ).slice(0, MAX_FILENAME_LENGTH);

  const utf8Encoded = encodeRfc5987Value(effectiveUnicode);
  return `attachment; filename="${asciiSafe}"; filename*=UTF-8''${utf8Encoded}`;
}

export interface ParseCsvBufferOptions {
  /** Maximum accepted payload size in bytes (fail closed). */
  maxBytes: number;
  /** Maximum accepted data rows excluding the header row (fail closed). */
  maxRows: number;
  /** Optional list of header names that must be present in the CSV header row. */
  requiredHeaders?: readonly string[];
  /** Maximum allowed columns per row (defaults to `DEFAULT_MAX_CSV_COLUMNS`). */
  maxColumns?: number;
  /** Lowercase normalized header keys when true (defaults to false — preserves trimmed casing). */
  normalizeHeaders?: boolean;
}

export interface ParsedCsvRow {
  /** 1-based physical starting line number in the source CSV file (header is line 1). */
  lineNumber: number;
  /** 1-based logical data row index (first data row after header is 1). */
  rowNumber: number;
  /** Raw parsed cell values in column order. */
  cells: string[];
  /** Record keyed by header name (guaranteed free of prototype-pollution keys). */
  values: Record<string, string>;
}

export interface ParsedCsvResult {
  headers: string[];
  rows: ParsedCsvRow[];
  totalRows: number;
  hadBom: boolean;
}

function hasBinaryControlBytes(buffer: Buffer): boolean {
  for (let i = 0; i < buffer.byteLength; i += 1) {
    const byte = buffer[i];
    // Allow TAB (0x09), LF (0x0A), CR (0x0D); reject NUL and all other C0 binary control bytes.
    if (byte === 0x00 || (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d)) {
      return true;
    }
  }
  return false;
}

interface RawParsedRecord {
  lineNumber: number;
  cells: string[];
}

function parseRfc4180Records(
  cleanText: string,
  maxDataRows: number,
  maxColumns: number,
): RawParsedRecord[] {
  const records: RawParsedRecord[] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;
  let fieldStarted = false;
  let justClosedQuote = false;
  let currentLine = 1;
  let recordStartLine = 1;

  const pushCell = (): void => {
    if (currentRow.length >= maxColumns) {
      throw new BadRequestException(
        `CSV row at line ${recordStartLine} exceeds maximum allowed column count of ${maxColumns}.`,
      );
    }
    currentRow.push(currentCell);
    currentCell = '';
    fieldStarted = false;
    justClosedQuote = false;
  };

  const flushRecord = (): void => {
    pushCell();
    const isBlankRow = currentRow.every((cell) => cell.trim().length === 0);
    if (!isBlankRow) {
      // First non-blank record is the header; subsequent records count against maxDataRows.
      if (records.length > maxDataRows) {
        throw new BadRequestException({
          type: 'https://docs.nexhr.io/problems/import-limit-exceeded',
          title: 'Import Row Limit Exceeded',
          detail: `CSV upload exceeds maximum allowed limit of ${maxDataRows} data rows.`,
        });
      }
      records.push({ lineNumber: recordStartLine, cells: currentRow });
    }
    currentRow = [];
  };

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];

    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        if (ch === '\r') {
          if (cleanText[i + 1] === '\n') {
            currentCell += '\r\n';
            i += 1;
          } else {
            currentCell += '\r';
          }
          currentLine += 1;
        } else if (ch === '\n') {
          currentCell += '\n';
          currentLine += 1;
        } else {
          currentCell += ch;
        }
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === ',') {
        pushCell();
        continue;
      }
      if (ch === '\r') {
        if (cleanText[i + 1] === '\n') {
          i += 1;
        }
        flushRecord();
        currentLine += 1;
        recordStartLine = currentLine;
        continue;
      }
      if (ch === '\n') {
        flushRecord();
        currentLine += 1;
        recordStartLine = currentLine;
        continue;
      }
      throw new BadRequestException(
        `Malformed CSV at line ${currentLine}: unexpected character after closing quote.`,
      );
    }

    if (ch === '"') {
      if (fieldStarted) {
        throw new BadRequestException(
          `Malformed CSV at line ${currentLine}: unescaped quote inside unquoted field.`,
        );
      }
      if (currentRow.length === 0 && !fieldStarted) {
        recordStartLine = currentLine;
      }
      inQuotes = true;
      fieldStarted = true;
      continue;
    }

    if (ch === ',') {
      if (currentRow.length === 0 && !fieldStarted) {
        recordStartLine = currentLine;
      }
      pushCell();
      continue;
    }

    if (ch === '\r') {
      if (cleanText[i + 1] === '\n') {
        i += 1;
      }
      flushRecord();
      currentLine += 1;
      recordStartLine = currentLine;
      continue;
    }

    if (ch === '\n') {
      flushRecord();
      currentLine += 1;
      recordStartLine = currentLine;
      continue;
    }

    if (currentRow.length === 0 && !fieldStarted) {
      recordStartLine = currentLine;
    }
    fieldStarted = true;
    currentCell += ch;
  }

  if (inQuotes) {
    throw new BadRequestException(
      `Malformed CSV at line ${recordStartLine}: unterminated double-quoted field.`,
    );
  }

  if (fieldStarted || currentRow.length > 0 || justClosedQuote) {
    flushRecord();
  }

  return records;
}

/**
 * Validates and parses a raw UTF-8 CSV `Buffer`:
 * - Enforces strict byte size cap (`maxBytes`) and data row cap (`maxRows`)
 * - Rejects null bytes, binary control bytes, and invalid UTF-8 byte sequences
 * - Strips optional UTF-8 BOM (`\uFEFF`)
 * - Parses RFC 4180 multiline quoted fields while tracking exact 1-based physical `lineNumber`
 * - Rejects duplicate or prototype-pollution headers (`__proto__`, `constructor`, `prototype`)
 * - Validates optional `requiredHeaders`
 */
export function parseCsvBuffer(
  buffer: Buffer,
  opts: ParseCsvBufferOptions,
): ParsedCsvResult {
  if (!Buffer.isBuffer(buffer)) {
    throw new BadRequestException('CSV payload must be a valid Buffer.');
  }

  if (!Number.isInteger(opts.maxBytes) || opts.maxBytes < 1) {
    throw new BadRequestException('Invalid CSV parser maxBytes bound.');
  }
  if (!Number.isInteger(opts.maxRows) || opts.maxRows < 1) {
    throw new BadRequestException('Invalid CSV parser maxRows bound.');
  }

  const maxColumns = opts.maxColumns ?? DEFAULT_MAX_CSV_COLUMNS;
  if (!Number.isInteger(maxColumns) || maxColumns < 1) {
    throw new BadRequestException('Invalid CSV parser maxColumns bound.');
  }

  if (buffer.byteLength === 0) {
    throw new BadRequestException('CSV payload is empty.');
  }

  if (buffer.byteLength > opts.maxBytes) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/payload-too-large',
      title: 'Payload Too Large',
      detail: `CSV payload exceeds maximum allowed size of ${opts.maxBytes} bytes.`,
    });
  }

  if (hasBinaryControlBytes(buffer)) {
    throw new BadRequestException(
      'CSV payload contains binary or null-byte data and cannot be parsed.',
    );
  }

  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(buffer);
  } catch {
    throw new BadRequestException(
      'CSV payload must be valid UTF-8 encoded text.',
    );
  }

  const hadBom = decoded.startsWith(UTF8_BOM);
  const cleanText = hadBom ? decoded.slice(1) : decoded;

  const records = parseRfc4180Records(cleanText, opts.maxRows, maxColumns);
  if (records.length === 0) {
    throw new BadRequestException('CSV payload contains no header row.');
  }

  const rawHeaders = records[0].cells;
  const headers: string[] = [];
  const seenHeaders = new Set<string>();

  for (let i = 0; i < rawHeaders.length; i += 1) {
    const trimmed = rawHeaders[i].trim();
    const header = opts.normalizeHeaders ? trimmed.toLowerCase() : trimmed;
    if (!header) {
      throw new BadRequestException(
        `CSV header at column ${i + 1} must not be empty.`,
      );
    }
    if (FORBIDDEN_PROTOTYPE_KEYS.has(header)) {
      throw new BadRequestException(
        `CSV contains forbidden header name "${header}".`,
      );
    }
    const dedupKey = header.toLowerCase();
    if (seenHeaders.has(dedupKey)) {
      throw new BadRequestException(
        `CSV contains duplicate header "${header}".`,
      );
    }
    seenHeaders.add(dedupKey);
    headers.push(header);
  }

  if (opts.requiredHeaders && opts.requiredHeaders.length > 0) {
    const headerLookup = new Set(
      opts.normalizeHeaders
        ? headers
        : headers.map((h) => h.trim()),
    );
    const missing = opts.requiredHeaders
      .map((req) => (opts.normalizeHeaders ? req.trim().toLowerCase() : req.trim()))
      .filter((req) => !headerLookup.has(req));

    if (missing.length > 0) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-csv-headers',
        title: 'Missing Required CSV Headers',
        detail: `CSV is missing required header(s): ${missing.join(', ')}.`,
        errors: missing.map((col) => ({
          field: col,
          code: 'MISSING_CSV_HEADER',
          message: `Required CSV column "${col}" is missing.`,
        })),
      });
    }
  }

  const dataRecords = records.slice(1);
  if (dataRecords.length > opts.maxRows) {
    throw new BadRequestException({
      type: 'https://docs.nexhr.io/problems/import-limit-exceeded',
      title: 'Import Row Limit Exceeded',
      detail: `CSV upload exceeds maximum allowed limit of ${opts.maxRows} data rows.`,
    });
  }

  const rows: ParsedCsvRow[] = dataRecords.map((rec, idx) => {
    const values: Record<string, string> = {};
    for (let colIdx = 0; colIdx < headers.length; colIdx += 1) {
      values[headers[colIdx]] = rec.cells[colIdx] ?? '';
    }
    return {
      lineNumber: rec.lineNumber,
      rowNumber: idx + 1,
      cells: rec.cells,
      values,
    };
  });

  return {
    headers,
    rows,
    totalRows: rows.length,
    hadBom,
  };
}

/**
 * Convenience wrapper for JSON endpoints receiving UTF-8 `csvText` strings.
 */
export function parseCsvText(
  csvText: string,
  opts: ParseCsvBufferOptions,
): ParsedCsvResult {
  if (typeof csvText !== 'string') {
    throw new BadRequestException('CSV text must be a string.');
  }
  return parseCsvBuffer(Buffer.from(csvText, 'utf8'), opts);
}
