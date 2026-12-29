import { UnrecoverableError } from 'bullmq';
import {
  buildUtf8BomCsv,
  DEFAULT_MAX_CSV_COLUMNS,
  DEFAULT_MAX_EXPORT_ROWS,
  HARD_MAX_EXPORT_ROWS,
  sanitizeCsvCell,
  UTF8_BOM,
} from '../../common/utils/csv-export.util';
import { FORBIDDEN_PROTOTYPE_KEYS } from '../../common/utils/prototype-pollution.util';
import { assertTenantKeyPrefix } from '../../core/storage/r2-storage.service';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
  assertNonEmptyString,
} from '../worker-queues';
import type { ObjectStoragePort } from './payroll-pdf-generate.processor';

export {
  DEFAULT_MAX_CSV_COLUMNS,
  DEFAULT_MAX_EXPORT_ROWS,
  HARD_MAX_EXPORT_ROWS,
  UTF8_BOM,
};

export interface ReportExportJobData {
  tenantId: string;
  exportId: string;
  reportType: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  objectKey?: string;
  maxRows?: number;
}

export interface ReportExportResult {
  ok: true;
  queue: 'report-exports';
  jobId: string | undefined;
  exportId: string;
  objectKey: string;
  rowCount: number;
  sizeBytes: number;
}

const SAFE_EXPORT_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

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
 * with CWE-1236 formula neutralization, Khmer Excel fidelity, prototype-safe column lookups,
 * and strict bounded row/column caps.
 */
export function buildCsvBuffer(
  columns: readonly string[],
  rows: ReadonlyArray<Record<string, unknown>>,
  opts?: { maxRows?: number },
): Buffer {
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

  const maxRows = opts?.maxRows ?? DEFAULT_MAX_EXPORT_ROWS;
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

  const matrixRows: unknown[][] = rows.map((row, idx) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new UnrecoverableError(
        `[report-exports] Invalid row at index ${idx}: expected a plain object.`,
      );
    }
    return columns.map((col) =>
      Object.prototype.hasOwnProperty.call(row, col) ? row[col] : '',
    );
  });

  try {
    const csv = buildUtf8BomCsv(columns, matrixRows, { maxRows });
    return Buffer.from(csv, 'utf8');
  } catch (err) {
    throw new UnrecoverableError(
      err instanceof Error ? err.message : String(err),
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

  const csvBuffer = buildCsvBuffer(columns, rows, { maxRows });
  const safeType =
    reportType.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'report';
  const rawObjectKey =
    typeof raw.objectKey === 'string' && raw.objectKey.trim().length > 0
      ? raw.objectKey
      : `tenants/${tenantId}/exports/${safeType}-${exportId}.csv`;

  let objectKey: string;
  try {
    objectKey = assertTenantKeyPrefix(tenantId, rawObjectKey);
  } catch (err) {
    throw new UnrecoverableError(
      err instanceof Error ? err.message : String(err),
    );
  }

  const stored = await storage.putObject({
    key: objectKey,
    body: csvBuffer,
    contentType: 'text/csv; charset=utf-8',
    tenantId,
  });

  return {
    ok: true,
    queue: 'report-exports',
    jobId: job.id,
    exportId,
    objectKey: stored.objectKey,
    rowCount: rows.length,
    sizeBytes: stored.sizeBytes,
  };
}
