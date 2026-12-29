import { UnrecoverableError } from 'bullmq';
import type { SpreadsheetFormat } from '../../common/dto/spreadsheet-io.dto';
import {
  buildUtf8BomCsv,
  DEFAULT_MAX_CSV_COLUMNS,
  DEFAULT_MAX_EXPORT_ROWS,
  HARD_MAX_EXPORT_ROWS,
  sanitizeCsvCell,
  UTF8_BOM,
} from '../../common/utils/csv-export.util';
import {
  buildStyledExcelWorkbook,
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  type ExcelColumnDef,
} from '../../common/utils/excel-workbook.util';
import { FORBIDDEN_PROTOTYPE_KEYS } from '../../common/utils/prototype-pollution.util';
import { assertTenantKeyPrefix } from '../../core/storage/r2-storage.service';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
  assertNonEmptyString,
} from '../worker-queues';
import { redactSecrets } from './notifications-dispatch.processor';
import type { ObjectStoragePort } from './payroll-pdf-generate.processor';

export {
  CSV_MIME_TYPE,
  DEFAULT_MAX_CSV_COLUMNS,
  DEFAULT_MAX_EXPORT_ROWS,
  HARD_MAX_EXPORT_ROWS,
  UTF8_BOM,
  XLSX_MIME_TYPE,
};

export interface ReportExportJobData {
  tenantId: string;
  exportId: string;
  reportType: string;
  columns: string[];
  columnDefs?: ExcelColumnDef[];
  rows: Array<Record<string, unknown>>;
  /** Output format: executive styled Excel (`.xlsx`, default) or UTF-8 BOM CSV (`.csv`). */
  format?: SpreadsheetFormat;
  title?: string;
  subtitle?: string;
  periodLabel?: string;
  totalsRow?: Record<string, string | number>;
  objectKey?: string;
  maxRows?: number;
}

export interface ReportExportResult {
  ok: true;
  queue: 'report-exports';
  jobId: string | undefined;
  exportId: string;
  format: SpreadsheetFormat;
  contentType: string;
  objectKey: string;
  rowCount: number;
  sizeBytes: number;
}

const SAFE_EXPORT_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

/** Hard credential / token patterns scrubbed from report export string cells (OWASP A09 / CWE-532). */
const CELL_TELEGRAM_TOKEN_RE = /bot\d+:[A-Za-z0-9_-]+/gi;
const CELL_BEARER_TOKEN_RE = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const CELL_JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const CELL_URL_CREDS_RE =
  /([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]*):([^@/\s]+)@/gi;
const CELL_SECRET_KV_RE =
  /\b(password|passwd|secret|webhookSecret|signingSecret|api[_-]?key|access[_-]?token|refresh[_-]?token|bot[_-]?token|private[_-]?key|encryption[_-]?key|client[_-]?secret)\s*([:=])\s*[^\s,;]+/gi;

const SENSITIVE_SECRET_COLUMN_RE =
  /(?:^|[_-])(?:password(?:[_-]?hash)?|passwd|secret|webhook[_-]?secret|signing[_-]?secret|api[_-]?key|access[_-]?token|refresh[_-]?token|bot[_-]?token(?:[_-]?enc)?|private[_-]?key|encryption[_-]?key|client[_-]?secret|otp)(?:$|[_-])/i;

function sanitizeReportCellSecret(colKey: string, value: unknown): unknown {
  if (value === null || value === undefined) {
    return '';
  }
  const compactKey = colKey.replace(/[^a-zA-Z0-9_-]/g, '');
  if (SENSITIVE_SECRET_COLUMN_RE.test(compactKey)) {
    return '[REDACTED]';
  }
  if (typeof value !== 'string') {
    return value;
  }
  return value
    .replace(CELL_TELEGRAM_TOKEN_RE, 'bot[REDACTED]')
    .replace(CELL_BEARER_TOKEN_RE, 'Bearer [REDACTED]')
    .replace(CELL_JWT_TOKEN_RE, '[REDACTED_JWT]')
    .replace(CELL_URL_CREDS_RE, (_m, scheme: string, user: string) =>
      user ? `${scheme}[REDACTED]:[REDACTED]@` : `${scheme}:[REDACTED]@`,
    )
    .replace(CELL_SECRET_KV_RE, '$1$2[REDACTED]');
}

function parseWorkerExportFormat(raw: unknown): SpreadsheetFormat {
  if (raw === undefined || raw === null) {
    return 'xlsx';
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized.length === 0) {
      return 'xlsx';
    }
    if (normalized === 'xlsx' || normalized === 'csv') {
      return normalized;
    }
  }
  throw new UnrecoverableError(
    '[report-exports] Invalid job payload: "format" must be "xlsx" or "csv".',
  );
}

function validateReportColumnsAndRows(
  columns: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
  maxRows: number,
): void {
  if (columns.length === 0) {
    throw new UnrecoverableError(
      '[report-exports] Invalid job payload: "columns" must be a non-empty string array.',
    );
  }
  if (columns.length > DEFAULT_MAX_CSV_COLUMNS) {
    throw new UnrecoverableError(
      `[report-exports] Export exceeds maximum allowed column count of ${DEFAULT_MAX_CSV_COLUMNS}.`,
    );
  }
  for (const col of columns) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(col)) {
      throw new UnrecoverableError(
        `[report-exports] Forbidden column name "${col}" rejected.`,
      );
    }
  }

  if (
    !Number.isInteger(maxRows) ||
    maxRows < 1 ||
    maxRows > HARD_MAX_EXPORT_ROWS
  ) {
    throw new UnrecoverableError(
      `[report-exports] Invalid maxRows bound: must be an integer between 1 and ${HARD_MAX_EXPORT_ROWS}.`,
    );
  }
  if (rows.length > maxRows) {
    throw new UnrecoverableError(
      `[report-exports] Export exceeds maximum allowed limit of ${maxRows} rows.`,
    );
  }
  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new UnrecoverableError(
        `[report-exports] Invalid row at index ${idx}: expected a plain object.`,
      );
    }
  }
}

/**
 * Delegates directly to Wave 1 canonical `sanitizeCsvCell` so every cell neutralizes
 * CWE-1236 formula injection (including leading whitespace/tabs/CR/LF payloads like
 * `" =1+1"`, `"\t+1"`, `"-2+3"`, `"@SUM(1)"`) and applies RFC 4180 escaping.
 */
export function escapeCsvCell(value: unknown): string {
  return sanitizeCsvCell(value);
}

/**
 * Builds a UTF-8 BOM (`\uFEFF`) RFC 4180 CSV `Buffer` via Wave 1 canonical `buildUtf8BomCsv`
 * with CWE-1236 formula neutralization, secret redaction, Khmer Excel fidelity,
 * prototype-safe column lookups, and strict bounded row/column caps.
 */
export function buildCsvBuffer(
  columns: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
  opts?: { maxRows?: number },
): Buffer {
  const maxRows = opts?.maxRows ?? DEFAULT_MAX_EXPORT_ROWS;
  validateReportColumnsAndRows(columns, rows, maxRows);

  const matrixRows: unknown[][] = rows.map((row) =>
    columns.map((col) =>
      Object.prototype.hasOwnProperty.call(row, col)
        ? sanitizeReportCellSecret(col, row[col])
        : '',
    ),
  );

  try {
    const csv = buildUtf8BomCsv(columns, matrixRows, { maxRows });
    return Buffer.from(csv, 'utf8');
  } catch (err) {
    throw new UnrecoverableError(
      redactSecrets(err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Builds an executive styled Excel (`.xlsx`) workbook `Buffer` via Wave 10 canonical
 * `buildStyledExcelWorkbook` with Nordic Pine header styling, Khmer-safe font & widths,
 * CWE-1236 formula neutralization, secret redaction, prototype-safe column lookups,
 * optional accounting totals footer row, and strict bounded row/column caps.
 */
export async function buildExcelBuffer(
  columns: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
  opts?: {
    maxRows?: number;
    sheetName?: string;
    title?: string;
    subtitle?: string;
    periodLabel?: string;
    columnDefs?: readonly ExcelColumnDef[];
    totalsRow?: Record<string, string | number>;
  },
): Promise<Buffer> {
  const maxRows = opts?.maxRows ?? DEFAULT_MAX_EXPORT_ROWS;
  validateReportColumnsAndRows(columns, rows, maxRows);

  const defByKey = new Map<string, ExcelColumnDef>();
  if (Array.isArray(opts?.columnDefs)) {
    for (const def of opts.columnDefs) {
      if (
        def &&
        typeof def.key === 'string' &&
        !FORBIDDEN_PROTOTYPE_KEYS.has(def.key)
      ) {
        defByKey.set(def.key, def);
      }
    }
  }

  const resolvedColumns: ExcelColumnDef[] = columns.map((col) => {
    const custom = defByKey.get(col);
    return custom
      ? {
          key: col,
          header: custom.header || col,
          width: custom.width,
          type: custom.type,
          align: custom.align,
        }
      : { key: col, header: col };
  });

  const safeRows: Array<Record<string, unknown>> = rows.map((row) => {
    const out: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const col of columns) {
      out[col] = Object.prototype.hasOwnProperty.call(row, col)
        ? sanitizeReportCellSecret(col, row[col])
        : '';
    }
    return out;
  });

  let safeTotalsRow: Record<string, string | number> | undefined;
  if (opts?.totalsRow && typeof opts.totalsRow === 'object') {
    safeTotalsRow = Object.create(null) as Record<string, string | number>;
    for (const col of columns) {
      if (Object.prototype.hasOwnProperty.call(opts.totalsRow, col)) {
        const val = sanitizeReportCellSecret(col, opts.totalsRow[col]);
        if (typeof val === 'number' || typeof val === 'string') {
          safeTotalsRow[col] = val;
        }
      }
    }
  }

  try {
    return await buildStyledExcelWorkbook({
      sheetName: opts?.sheetName ?? 'Report Export',
      title: opts?.title ?? 'NEXHR Enterprise Report Export',
      subtitle: opts?.subtitle,
      periodLabel: opts?.periodLabel,
      columns: resolvedColumns,
      rows: safeRows,
      totalsRow: safeTotalsRow,
      maxRows,
    });
  } catch (err) {
    throw new UnrecoverableError(
      redactSecrets(err instanceof Error ? err.message : String(err)),
    );
  }
}

export async function processReportExportsJob(
  job: { id?: string; data: ReportExportJobData },
  storage: ObjectStoragePort,
): Promise<ReportExportResult> {
  const raw = assertJobPayloadObject(job?.data, 'report-exports');
  const tenantId = assertCanonicalTenantId(raw.tenantId, 'report-exports');
  const exportId = assertNonEmptyString(
    raw.exportId,
    'exportId',
    'report-exports',
  );
  if (!SAFE_EXPORT_ID_RE.test(exportId) || exportId.includes('..')) {
    throw new UnrecoverableError(
      '[report-exports] Invalid job payload: "exportId" contains disallowed path or control characters.',
    );
  }
  const reportType = assertNonEmptyString(
    raw.reportType,
    'reportType',
    'report-exports',
  );
  const format = parseWorkerExportFormat(raw.format);

  if (
    !Array.isArray(raw.columns) ||
    raw.columns.length === 0 ||
    !raw.columns.every((c) => typeof c === 'string' && c.trim().length > 0)
  ) {
    throw new UnrecoverableError(
      '[report-exports] Invalid job payload: "columns" must be a non-empty string array.',
    );
  }
  if (!Array.isArray(raw.rows)) {
    throw new UnrecoverableError(
      '[report-exports] Invalid job payload: "rows" must be an array.',
    );
  }
  const maxRows =
    raw.maxRows === undefined
      ? DEFAULT_MAX_EXPORT_ROWS
      : typeof raw.maxRows === 'number'
        ? raw.maxRows
        : Number.NaN;

  const columns = raw.columns;
  const rows = raw.rows as Array<Record<string, unknown>>;

  const ext = format === 'csv' ? 'csv' : 'xlsx';
  const contentType = format === 'csv' ? CSV_MIME_TYPE : XLSX_MIME_TYPE;

  const payloadBuffer =
    format === 'csv'
      ? buildCsvBuffer(columns, rows, { maxRows })
      : await buildExcelBuffer(columns, rows, {
          maxRows,
          sheetName: reportType.slice(0, 31),
          title:
            typeof raw.title === 'string' && raw.title.trim().length > 0
              ? raw.title.trim()
              : `NEXHR Report Export — ${reportType}`,
          subtitle:
            typeof raw.subtitle === 'string' && raw.subtitle.trim().length > 0
              ? raw.subtitle.trim()
              : undefined,
          periodLabel:
            typeof raw.periodLabel === 'string' &&
            raw.periodLabel.trim().length > 0
              ? raw.periodLabel.trim()
              : undefined,
          columnDefs: Array.isArray(raw.columnDefs)
            ? (raw.columnDefs as ExcelColumnDef[])
            : undefined,
          totalsRow:
            raw.totalsRow &&
            typeof raw.totalsRow === 'object' &&
            !Array.isArray(raw.totalsRow)
              ? (raw.totalsRow as Record<string, string | number>)
              : undefined,
        });

  const safeType =
    reportType.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'report';
  const rawObjectKey =
    typeof raw.objectKey === 'string' && raw.objectKey.trim().length > 0
      ? raw.objectKey
      : `tenants/${tenantId}/exports/${safeType}-${exportId}.${ext}`;

  let objectKey: string;
  try {
    objectKey = assertTenantKeyPrefix(tenantId, rawObjectKey);
  } catch (err) {
    throw new UnrecoverableError(
      redactSecrets(err instanceof Error ? err.message : String(err)),
    );
  }

  const stored = await storage.putObject({
    key: objectKey,
    body: payloadBuffer,
    contentType,
    tenantId,
  });

  return {
    ok: true,
    queue: 'report-exports',
    jobId: job.id,
    exportId,
    format,
    contentType,
    objectKey: stored.objectKey,
    rowCount: rows.length,
    sizeBytes: stored.sizeBytes,
  };
}
