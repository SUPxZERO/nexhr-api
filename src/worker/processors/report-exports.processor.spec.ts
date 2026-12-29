import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import {
  buildCsvBuffer,
  DEFAULT_MAX_CSV_COLUMNS,
  DEFAULT_MAX_EXPORT_ROWS,
  escapeCsvCell,
  processReportExportsJob,
  UTF8_BOM,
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
});
