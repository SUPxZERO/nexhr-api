import type { ObjectStoragePort } from './payroll-pdf-generate.processor';

export interface ReportExportJobData {
  tenantId: string;
  exportId: string;
  reportType: string;
  columns: string[];
  rows: Array<Record<string, unknown>>;
  objectKey?: string;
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

const CSV_FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

/**
 * Neutralizes CSV formula injection (CWE-1236) and escapes RFC-4180 cells.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (CSV_FORMULA_PREFIX_RE.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvBuffer(
  columns: string[],
  rows: Array<Record<string, unknown>>,
): Buffer {
  const header = columns.map(escapeCsvCell).join(',');
  const lines = rows.map((row) =>
    columns.map((col) => escapeCsvCell(row[col])).join(','),
  );
  // Prefix UTF-8 BOM so Khmer Unicode renders cleanly in Excel.
  return Buffer.from(`\uFEFF${[header, ...lines].join('\r\n')}\r\n`, 'utf8');
}

export async function processReportExportsJob(
  job: { id?: string; data: ReportExportJobData },
  storage: ObjectStoragePort,
): Promise<ReportExportResult> {
  const { tenantId, exportId, reportType, columns, rows } = job.data;
  const csvBuffer = buildCsvBuffer(columns, rows);
  const safeType = reportType.replace(/[^a-zA-Z0-9_-]/g, '_');
  const objectKey =
    job.data.objectKey ??
    `tenants/${tenantId}/exports/${safeType}-${exportId}.csv`;

  const stored = await storage.putObject({
    key: objectKey,
    body: csvBuffer,
    contentType: 'text/csv; charset=utf-8',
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
