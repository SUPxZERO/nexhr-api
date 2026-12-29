import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import {
  inspectZipSafety,
  parseSpreadsheetUpload,
} from '../../common/utils/excel-workbook.util';
import {
  buildCsvBuffer,
  buildExcelBuffer,
  CSV_MIME_TYPE,
  DEFAULT_MAX_CSV_COLUMNS,
  DEFAULT_MAX_EXPORT_ROWS,
  escapeCsvCell,
  processReportExportsJob,
  UTF8_BOM,
  XLSX_MIME_TYPE,
} from './report-exports.processor';

const TEST_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT_ID = '99999999-9999-4999-8999-999999999999';

describe('report-exports.processor (EXP-01 UTF-8 BOM + CWE-1236 + Bounded Caps)', () => {
  it('prepends explicit UTF-8 BOM bytes (0xEF 0xBB 0xBF) for lossless Khmer Unicode in Excel', () => {
    const buf = buildCsvBuffer(
      ['employeeCode', 'fullNameKh', 'companyKh'],
      [
        {
          employeeCode: 'JL-001',
          fullNameKh: 'ចាន់ សុខា',
          companyKh: 'សិប្បកម្ម ជេអិល',
        },
      ],
    );

    expect(buf[0]).toBe(0xef);
    expect(buf[1]).toBe(0xbb);
    expect(buf[2]).toBe(0xbf);

    const text = buf.toString('utf8');
    expect(text.startsWith(UTF8_BOM)).toBe(true);
    expect(text).toContain('ចាន់ សុខា');
    expect(text).toContain('សិប្បកម្ម ជេអិល');
  });

  it('neutralizes direct and leading-whitespace CWE-1236 formula injection payloads', () => {
    // Leading whitespace bypasses (EXP-01)
    expect(escapeCsvCell(' =1+1')).toBe("' =1+1");
    expect(escapeCsvCell('   +SUM(A1:A5)')).toBe("'   +SUM(A1:A5)");
    expect(escapeCsvCell('  -2+3')).toBe("'  -2+3");
    expect(escapeCsvCell('  @SUM(1)')).toBe("'  @SUM(1)");

    // Leading control/tab/CR/LF and direct formula prefixes
    expect(escapeCsvCell('\t+1')).toBe("'\t+1");
    expect(escapeCsvCell('-2+3')).toBe("'-2+3");
    expect(escapeCsvCell('@SUM(1)')).toBe("'@SUM(1)");
    expect(escapeCsvCell('=1+1')).toBe("'=1+1");
    expect(escapeCsvCell('\r=1+1')).toBe(`"'\r=1+1"`);
    expect(escapeCsvCell('\n=1+1')).toBe(`"'\n=1+1"`);
    expect(escapeCsvCell(' =1+1,2')).toBe(`"' =1+1,2"`);

    const csv = buildCsvBuffer(
      ['=HEADER', 'payload'],
      [
        { '=HEADER': ' =1+1', payload: '\t+1' },
        { '=HEADER': '-2+3', payload: '@SUM(1)' },
      ],
    ).toString('utf8');

    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe("'=HEADER,payload");
    expect(lines[1]).toBe("' =1+1,'\t+1");
    expect(lines[2]).toBe("'-2+3,'@SUM(1)");
  });

  it('enforces bounded row and column caps with UnrecoverableError', async () => {
    const putObject = vi.fn();

    await expect(
      processReportExportsJob(
        {
          id: 'exp-over-rows',
          data: {
            tenantId: TEST_TENANT_ID,
            exportId: 'exp-cap-1',
            reportType: 'attendance',
            columns: ['name'],
            rows: [{ name: 'A' }, { name: 'B' }, { name: 'C' }],
            maxRows: 2,
          },
        },
        { putObject },
      ),
    ).rejects.toThrow(UnrecoverableError);

    expect(() =>
      buildCsvBuffer(
        Array.from({ length: DEFAULT_MAX_CSV_COLUMNS + 1 }, (_, i) => `c${i}`),
        [],
      ),
    ).toThrow(UnrecoverableError);

    expect(() =>
      buildCsvBuffer(
        ['name'],
        Array.from({ length: DEFAULT_MAX_EXPORT_ROWS + 1 }, () => ({
          name: 'x',
        })),
      ),
    ).toThrow(UnrecoverableError);

    expect(putObject).not.toHaveBeenCalled();
  });

  it('blocks prototype-pollution keys and does not leak Object.prototype properties', async () => {
    expect(() => buildCsvBuffer(['__proto__'], [{ name: 'x' }])).toThrow(
      UnrecoverableError,
    );
    expect(() => buildCsvBuffer(['constructor'], [{ name: 'x' }])).toThrow(
      UnrecoverableError,
    );

    const csv = buildCsvBuffer(['toString', 'name'], [{ name: 'Alice' }]).toString(
      'utf8',
    );
    expect(csv).toBe(`${UTF8_BOM}toString,name\r\n,Alice`);

    const poisonedPayload = JSON.parse(
      `{"tenantId":"${TEST_TENANT_ID}","exportId":"e1","reportType":"payroll","columns":["name"],"rows":[],"__proto__":{"isAdmin":true}}`,
    );
    await expect(
      processReportExportsJob(
        { id: 'exp-proto', data: poisonedPayload },
        { putObject: vi.fn() },
      ),
    ).rejects.toThrow(UnrecoverableError);
  });

  it('fails closed with UnrecoverableError on missing/malformed tenantId, traversal exportId, or cross-tenant objectKey', async () => {
    const putObject = vi.fn();

    for (const badTenant of [
      undefined,
      '',
      'not-a-uuid',
      ` ${TEST_TENANT_ID} `,
    ]) {
      await expect(
        processReportExportsJob(
          {
            id: 'exp-bad-tenant',
            data: {
              tenantId: badTenant as string,
              exportId: 'e-1',
              reportType: 'payroll',
              columns: ['name'],
              rows: [],
            },
          },
          { putObject },
        ),
      ).rejects.toThrow(UnrecoverableError);
    }

    await expect(
      processReportExportsJob(
        {
          id: 'exp-bad-id',
          data: {
            tenantId: TEST_TENANT_ID,
            exportId: '../secret',
            reportType: 'payroll',
            columns: ['name'],
            rows: [],
          },
        },
        { putObject },
      ),
    ).rejects.toThrow(UnrecoverableError);

    await expect(
      processReportExportsJob(
        {
          id: 'exp-cross',
          data: {
            tenantId: TEST_TENANT_ID,
            exportId: 'e-2',
            reportType: 'payroll',
            columns: ['name'],
            rows: [{ name: 'Eve' }],
            objectKey: `tenants/${OTHER_TENANT_ID}/exports/leak.csv`,
          },
        },
        { putObject },
      ),
    ).rejects.toThrow(UnrecoverableError);

    expect(putObject).not.toHaveBeenCalled();
  });

  it('defaults to executive styled Excel (.xlsx) with PK\\x03\\x04 magic bytes, Khmer fidelity, CWE-1236 safety, and totals row while supporting format="csv"', async () => {
    const uploaded: Array<{
      key: string;
      body: Buffer;
      contentType: string;
      tenantId: string;
    }> = [];
    const putObject = vi.fn(
      async (input: {
        key: string;
        body: Buffer;
        contentType: string;
        tenantId: string;
      }) => {
        uploaded.push(input);
        return { objectKey: input.key, sizeBytes: input.body.byteLength };
      },
    );

    // 1. Default format (omitted) -> .xlsx
    const xlsxRes = await processReportExportsJob(
      {
        id: 'exp-xlsx-1',
        data: {
          tenantId: TEST_TENANT_ID,
          exportId: 'rep-2026-12',
          reportType: 'payroll summary',
          title: 'NEXHR Monthly Summary / សង្ខេបប្រចាំខែ',
          periodLabel: '2026-12',
          columns: ['employeeCode', 'fullNameKh', 'amountUsd', 'toString'],
          columnDefs: [
            { key: 'employeeCode', header: 'Code', type: 'text' },
            { key: 'fullNameKh', header: 'ឈ្មោះខ្មែរ', type: 'text' },
            { key: 'amountUsd', header: 'Amount (USD)', type: 'currency_usd' },
            { key: 'toString', header: 'Safe Proto Check', type: 'text' },
          ],
          rows: [
            {
              employeeCode: ' =JL-001',
              fullNameKh: 'ចាន់ សុខា',
              amountUsd: 1250.5,
            },
            {
              employeeCode: '\t+JL-002',
              fullNameKh: 'សិប្បកម្ម ជេអិល',
              amountUsd: 749.5,
            },
          ],
          totalsRow: {
            employeeCode: 'TOTAL',
            amountUsd: 2000,
          },
        },
      },
      { putObject },
    );

    expect(xlsxRes.format).toBe('xlsx');
    expect(xlsxRes.contentType).toBe(XLSX_MIME_TYPE);
    expect(xlsxRes.objectKey).toBe(
      `tenants/${TEST_TENANT_ID}/exports/payroll_summary-rep-2026-12.xlsx`,
    );
    expect(xlsxRes.rowCount).toBe(2);
    expect(uploaded[0].contentType).toBe(XLSX_MIME_TYPE);
    expect(
      uploaded[0].body
        .subarray(0, 4)
        .equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
    ).toBe(true);
    expect(inspectZipSafety(uploaded[0].body).entryCount).toBeGreaterThan(3);

    const parsed = await parseSpreadsheetUpload(
      { buffer: uploaded[0].body, fileName: 'out.xlsx' },
      { maxRows: 50, headerRowNumber: 3 },
    );
    expect(parsed.rows[0].values['Code']).toBe("' =JL-001");
    expect(parsed.rows[0].values['ឈ្មោះខ្មែរ']).toBe('ចាន់ សុខា');
    expect(parsed.rows[0].values['Safe Proto Check']).toBe(''); // Object.prototype.toString NEVER leaked
    expect(parsed.rows[1].values['Code']).toBe("'\t+JL-002");
    const totalRow = parsed.rows.find((r) => r.values['Code'] === 'TOTAL');
    expect(totalRow?.values['Amount (USD)']).toBe('2000');

    // 2. Explicit format="csv" -> UTF-8 BOM CSV
    const csvRes = await processReportExportsJob(
      {
        id: 'exp-csv-1',
        data: {
          tenantId: TEST_TENANT_ID,
          exportId: 'rep-2026-12',
          reportType: 'payroll summary',
          format: 'csv',
          columns: ['employeeCode', 'fullNameKh'],
          rows: [{ employeeCode: 'JL-001', fullNameKh: 'ចាន់ សុខា' }],
        },
      },
      { putObject },
    );

    expect(csvRes.format).toBe('csv');
    expect(csvRes.contentType).toBe(CSV_MIME_TYPE);
    expect(csvRes.objectKey).toBe(
      `tenants/${TEST_TENANT_ID}/exports/payroll_summary-rep-2026-12.csv`,
    );
    expect(uploaded[1].body[0]).toBe(0xef);
    expect(uploaded[1].body[1]).toBe(0xbb);
    expect(uploaded[1].body[2]).toBe(0xbf);
    expect(uploaded[1].body.toString('utf8')).toContain('ចាន់ សុខា');

    // 3. Invalid format rejected fail-closed with UnrecoverableError
    await expect(
      processReportExportsJob(
        {
          id: 'exp-bad-fmt',
          data: {
            tenantId: TEST_TENANT_ID,
            exportId: 'rep-bad',
            reportType: 'payroll',
            format: 'xlsm' as never,
            columns: ['name'],
            rows: [],
          },
        },
        { putObject },
      ),
    ).rejects.toThrow(UnrecoverableError);
  });

  it('redacts Bearer tokens, JWTs, Telegram bot tokens, URL credentials, and secret columns across both .xlsx and .csv worker exports', async () => {
    const sampleRows = [
      {
        employeeEmail: 'dara@jl-enterprise.kh',
        note: 'Authorization: Bearer super_secret_token_999 and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig1234567890 via https://api.telegram.org/bot123456:ABCdef_99/sendMessage',
        botTokenEnc: 'v2:iv:tag:ciphertext',
        webhookSecret: 'whsec_live_12345',
      },
    ];
    const cols = ['employeeEmail', 'note', 'botTokenEnc', 'webhookSecret'];

    const xlsxBuf = await buildExcelBuffer(cols, sampleRows, {
      title: 'Audit Note Export',
    });
    const parsedXlsx = await parseSpreadsheetUpload(
      { buffer: xlsxBuf, fileName: 'audit.xlsx' },
      { maxRows: 20, headerRowNumber: 3 },
    );
    expect(parsedXlsx.rows[0].values.employeeEmail).toBe('dara@jl-enterprise.kh');
    expect(parsedXlsx.rows[0].values.note).toContain('Bearer [REDACTED]');
    expect(parsedXlsx.rows[0].values.note).toContain('[REDACTED_JWT]');
    expect(parsedXlsx.rows[0].values.note).toContain('bot[REDACTED]');
    expect(parsedXlsx.rows[0].values.note).not.toContain('super_secret_token_999');
    expect(parsedXlsx.rows[0].values.botTokenEnc).toBe('[REDACTED]');
    expect(parsedXlsx.rows[0].values.webhookSecret).toBe('[REDACTED]');

    const csvText = buildCsvBuffer(cols, sampleRows).toString('utf8');
    expect(csvText).toContain('dara@jl-enterprise.kh');
    expect(csvText).toContain('Bearer [REDACTED]');
    expect(csvText).toContain('[REDACTED_JWT]');
    expect(csvText).not.toContain('v2:iv:tag:ciphertext');
    expect(csvText).not.toContain('whsec_live_12345');
  });
});
