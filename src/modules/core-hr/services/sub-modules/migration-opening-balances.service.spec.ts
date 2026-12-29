import { BadRequestException, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { buildTwoSheetTemplateWorkbook } from '../../../../common/utils/excel-workbook.util';
import type {
  EmployeeRecord,
  ICoreHrRepository,
  SaveOpeningBalancesInput,
} from '../../data-access/interfaces/core-hr.repository.interface';
import {
  MigrationOpeningBalancesService,
  neutralizeCsvFormula,
} from './migration-opening-balances.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const EMP_ID_1 = '44444444-4444-4444-8444-444444444441';
const EMP_ID_2 = '44444444-4444-4444-8444-444444444442';

function makeMockRepo(): ICoreHrRepository {
  return {
    findEmployeeByCode: vi.fn(),
    saveOpeningBalances: vi.fn(async (input) => ({
      employeeId: input.employeeId,
      tenantId: input.tenantId,
      employeeCode: input.employeeCode ?? 'JL-001',
    } as EmployeeRecord)),
    importOpeningBalancesAtomic: vi.fn(
      async (_t: string, items: SaveOpeningBalancesInput[]) => ({
        total: items.length,
        succeeded: items.length,
        failed: 0,
        auditId: '99999999-9999-4999-8999-999999999999',
        results: items.map((i) => ({
          employeeId: i.employeeId,
          ...(i.employeeCode ? { employeeCode: i.employeeCode } : {}),
          ok: true,
        })),
      }),
    ),
    writeAuditLog: vi.fn().mockResolvedValue('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  } as unknown as ICoreHrRepository;
}

describe('MigrationOpeningBalancesService', () => {
  it('neutralizes CSV formula-injection prefixes', () => {
    expect(neutralizeCsvFormula('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(neutralizeCsvFormula('+1+1')).toBe("'+1+1");
    expect(neutralizeCsvFormula('-1+1')).toBe("'-1+1");
    expect(neutralizeCsvFormula('@cmd')).toBe("'@cmd");
    expect(neutralizeCsvFormula('\tcmd')).toBe("'\tcmd");
    expect(neutralizeCsvFormula('\rcmd')).toBe("'\rcmd");
    expect(neutralizeCsvFormula('AL')).toBe('AL');
  });

  it('rejects NaN, Infinity, and negative numbers in opening balance fields', async () => {
    const repo = makeMockRepo();
    const service = new MigrationOpeningBalancesService(repo);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: Number.NaN,
        openingLeaveBalances: [],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: Number.POSITIVE_INFINITY,
        openingLeaveBalances: [],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [
          { period: '2026-01', grossWage: -10, currency: 'USD', workedDays: 20 },
        ],
        openingWorkedDaysInSemester: 20,
        openingLeaveBalances: [],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [
          {
            period: '2026-01',
            grossWage: Number.POSITIVE_INFINITY,
            currency: 'USD',
            workedDays: 20,
          },
        ],
        openingWorkedDaysInSemester: 20,
        openingLeaveBalances: [],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 20,
        openingLeaveBalances: [
          { leaveTypeCode: 'AL', balanceDays: -1, asOfDate: '2026-01-01' },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 20,
        openingLeaveBalances: [
          { leaveTypeCode: 'AL', balanceDays: Number.NaN, asOfDate: '2026-01-01' },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects formula-injection leaveTypeCode and invalid calendar rollover date', async () => {
    const repo = makeMockRepo();
    const service = new MigrationOpeningBalancesService(repo);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 20,
        openingLeaveBalances: [
          { leaveTypeCode: '=CMD()', balanceDays: 5, asOfDate: '2026-01-01' },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 20,
        openingLeaveBalances: [
          { leaveTypeCode: 'AL', balanceDays: 5, asOfDate: '2026-02-31' },
        ],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('normalizes decimal precision via Decimal.js without mutating input', async () => {
    const repo = makeMockRepo();
    const service = new MigrationOpeningBalancesService(repo);

    await service.saveOpeningBalances({
      tenantId: TENANT_ID,
      employeeId: EMP_ID_1,
      opening6mWageHistory: [
        {
          period: '2026-01',
          grossWage: 450.126,
          currency: 'usd',
          workedDays: 25.555,
        },
      ],
      openingWorkedDaysInSemester: 120.005,
      openingLeaveBalances: [
        { leaveTypeCode: ' AL ', balanceDays: 12.345, asOfDate: '2026-01-01' },
      ],
      priorCumulativeFdcMonths: 6.129,
      priorFdcGrossWagesTotal: 1800.999,
    });

    expect(repo.saveOpeningBalances).toHaveBeenCalledWith(
      expect.objectContaining({
        openingWorkedDaysInSemester: 120.01,
        priorCumulativeFdcMonths: 6.13,
        priorFdcGrossWagesTotal: 1801,
        opening6mWageHistory: [
          {
            period: '2026-01',
            currency: 'USD',
            grossWage: 450.13,
            workedDays: 25.56,
          },
        ],
        openingLeaveBalances: [
          { leaveTypeCode: 'AL', balanceDays: 12.35, asOfDate: '2026-01-01' },
        ],
      }),
    );
  });

  it('rejects batches exceeding 500 items', async () => {
    const repo = makeMockRepo();
    const service = new MigrationOpeningBalancesService(repo);
    const items = Array.from({ length: 501 }, (_, idx) => ({
      employeeId: `44444444-4444-4444-8444-${String(idx).padStart(12, '0')}`,
      opening6mWageHistory: [],
      openingWorkedDaysInSemester: 10,
      openingLeaveBalances: [],
    }));

    await expect(
      service.importOpeningBalances(TENANT_ID, items, ACTOR_ID),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects duplicate resolved employeeId in the same batch', async () => {
    const repo = makeMockRepo();
    vi.mocked(repo.findEmployeeByCode).mockResolvedValue({
      employeeId: EMP_ID_1,
      tenantId: TENANT_ID,
      employeeCode: 'JL-001',
    } as EmployeeRecord);
    const service = new MigrationOpeningBalancesService(repo);

    await expect(
      service.importOpeningBalances(
        TENANT_ID,
        [
          {
            employeeId: EMP_ID_1,
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 10,
            openingLeaveBalances: [],
          },
          {
            employeeCode: 'JL-001',
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 20,
            openingLeaveBalances: [],
          },
        ],
        ACTOR_ID,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('throws NotFoundException when employeeCode is not found in active tenant', async () => {
    const repo = makeMockRepo();
    vi.mocked(repo.findEmployeeByCode).mockResolvedValue(null);
    const service = new MigrationOpeningBalancesService(repo);

    await expect(
      service.importOpeningBalances(
        TENANT_ID,
        [
          {
            employeeCode: 'MISSING-01',
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 10,
            openingLeaveBalances: [],
          },
        ],
        ACTOR_ID,
      ),
    ).rejects.toThrow(NotFoundException);
    expect(repo.findEmployeeByCode).toHaveBeenCalledWith(
      TENANT_ID,
      'MISSING-01',
    );
  });

  it('resolves employeeCode tenant-safely and commits atomically', async () => {
    const repo = makeMockRepo();
    vi.mocked(repo.findEmployeeByCode).mockResolvedValue({
      employeeId: EMP_ID_2,
      tenantId: TENANT_ID,
      employeeCode: 'JL-002',
    } as EmployeeRecord);
    const service = new MigrationOpeningBalancesService(repo);

    const res = await service.importOpeningBalances(
      TENANT_ID,
      [
        {
          employeeCode: ' JL-002 ',
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: 50,
          openingLeaveBalances: [],
        },
      ],
      ACTOR_ID,
    );

    expect(res.succeeded).toBe(1);
    expect(repo.importOpeningBalancesAtomic).toHaveBeenCalledWith(
      TENANT_ID,
      [
        expect.objectContaining({
          tenantId: TENANT_ID,
          employeeId: EMP_ID_2,
          employeeCode: 'JL-002',
          openingWorkedDaysInSemester: 50,
        }),
      ],
      ACTOR_ID,
    );
  });

  it('writes OPENING_BALANCES_UPDATED WORM audit log when actorUserId is provided and strips actorUserId from repo payload (CHR-04)', async () => {
    const repo = makeMockRepo();
    const service = new MigrationOpeningBalancesService(repo);

    await service.saveOpeningBalances({
      tenantId: TENANT_ID,
      employeeId: EMP_ID_1,
      opening6mWageHistory: [
        { period: '2025-12', grossWage: 500, currency: 'USD', workedDays: 26 },
      ],
      openingWorkedDaysInSemester: 78,
      openingLeaveBalances: [
        { leaveTypeCode: 'AL', balanceDays: 9, asOfDate: '2026-01-01' },
      ],
      actorUserId: ACTOR_ID,
    });

    const repoCallArg = vi.mocked(repo.saveOpeningBalances).mock.calls[0][0];
    expect('actorUserId' in repoCallArg).toBe(false);
    expect(repo.writeAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorUserId: ACTOR_ID,
        action: 'OPENING_BALANCES_UPDATED',
        entityType: 'Employee',
        entityId: EMP_ID_1,
      }),
    );
  });

  it('rejects duplicate (leaveTypeCode, year) entries and case-insensitive duplicate employeeId UUIDs', async () => {
    const repo = makeMockRepo();
    const service = new MigrationOpeningBalancesService(repo);

    await expect(
      service.saveOpeningBalances({
        tenantId: TENANT_ID,
        employeeId: EMP_ID_1,
        opening6mWageHistory: [],
        openingWorkedDaysInSemester: 50,
        openingLeaveBalances: [
          { leaveTypeCode: 'AL', balanceDays: 10, asOfDate: '2026-01-01' },
          { leaveTypeCode: 'al', balanceDays: 12, asOfDate: '2026-06-01' },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.importOpeningBalances(
        TENANT_ID,
        [
          {
            employeeId: EMP_ID_1.toLowerCase(),
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 10,
            openingLeaveBalances: [],
          },
          {
            employeeId: EMP_ID_1.toUpperCase(),
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 20,
            openingLeaveBalances: [],
          },
        ],
        ACTOR_ID,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  describe('Wave 11: Excel (.xlsx) & CSV Opening Balances Spreadsheet Import (dryRun & atomic commit)', () => {
    it('round-trips a real 2-sheet .xlsx workbook via fileBase64 for dryRun preview and atomic commit', async () => {
      const repo = makeMockRepo();
      vi.mocked(repo.findEmployeeByCode).mockImplementation(
        async (_t, code) =>
          code === 'EMP-0001'
            ? ({
                employeeId: EMP_ID_1,
                tenantId: TENANT_ID,
                employeeCode: 'EMP-0001',
              } as EmployeeRecord)
            : null,
      );
      const service = new MigrationOpeningBalancesService(repo);

      const xlsxBuf = await buildTwoSheetTemplateWorkbook({
        title: 'Opening Balances',
        columns: [
          {
            key: 'employeeCode',
            header: 'employeeCode',
            descriptionEn: 'Code',
            descriptionKh: 'កូដ',
          },
          {
            key: 'openingWorkedDaysInSemester',
            header: 'openingWorkedDaysInSemester',
            type: 'decimal',
            descriptionEn: 'Days',
            descriptionKh: 'ថ្ងៃ',
          },
          {
            key: 'priorCumulativeFdcMonths',
            header: 'priorCumulativeFdcMonths',
            type: 'decimal',
            descriptionEn: 'FDC Months',
            descriptionKh: 'ខែ',
          },
          {
            key: 'priorFdcStartDate',
            header: 'priorFdcStartDate',
            type: 'date',
            descriptionEn: 'Start',
            descriptionKh: 'ចាប់ផ្តើម',
          },
          {
            key: 'priorFdcGrossWagesTotal',
            header: 'priorFdcGrossWagesTotal',
            type: 'currency_usd',
            descriptionEn: 'Wages',
            descriptionKh: 'ប្រាក់ឈ្នួល',
          },
          {
            key: 'annualLeaveDays',
            header: 'annualLeaveDays',
            type: 'decimal',
            descriptionEn: 'AL',
            descriptionKh: 'ឈប់សម្រាក',
          },
          {
            key: 'leaveAsOfDate',
            header: 'leaveAsOfDate',
            type: 'date',
            descriptionEn: 'As Of',
            descriptionKh: 'គិតត្រឹម',
          },
        ],
        sampleRows: [
          {
            employeeCode: 'EMP-0001',
            openingWorkedDaysInSemester: 78,
            priorCumulativeFdcMonths: 6,
            priorFdcStartDate: '2025-07-01',
            priorFdcGrossWagesTotal: 2100,
            annualLeaveDays: 9,
            leaveAsOfDate: '2026-01-01',
          },
        ],
      });

      expect(xlsxBuf.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );

      // 1) Dry-run preview does not persist
      const preview = await service.importOpeningBalancesSpreadsheet(
        TENANT_ID,
        {
          fileBase64: xlsxBuf.toString('base64'),
          fileName: 'nexhr-opening-balances.xlsx',
          dryRun: true,
        },
        ACTOR_ID,
      );
      expect(preview).toEqual({
        dryRun: true,
        total: 1,
        succeeded: 1,
        failed: 0,
        auditId: null,
        results: [
          {
            employeeId: EMP_ID_1,
            employeeCode: 'EMP-0001',
            rowNumber: 2,
            ok: true,
          },
        ],
      });
      expect(repo.importOpeningBalancesAtomic).not.toHaveBeenCalled();

      // 2) Atomic commit writes exact parsed numeric, ISO date, and AL leave entries
      const committed = await service.importOpeningBalancesSpreadsheet(
        TENANT_ID,
        {
          fileBase64: xlsxBuf.toString('base64'),
          fileName: 'nexhr-opening-balances.xlsx',
          dryRun: false,
        },
        ACTOR_ID,
      );
      expect(committed.dryRun).toBe(false);
      expect(committed.succeeded).toBe(1);
      expect(committed.auditId).toBe('99999999-9999-4999-8999-999999999999');
      expect(repo.importOpeningBalancesAtomic).toHaveBeenCalledWith(
        TENANT_ID,
        [
          expect.objectContaining({
            tenantId: TENANT_ID,
            employeeId: EMP_ID_1,
            employeeCode: 'EMP-0001',
            openingWorkedDaysInSemester: 78,
            priorCumulativeFdcMonths: 6,
            priorFdcStartDate: new Date('2025-07-01T00:00:00.000Z'),
            priorFdcGrossWagesTotal: 2100,
            openingLeaveBalances: [
              {
                leaveTypeCode: 'AL',
                balanceDays: 9,
                asOfDate: '2026-01-01',
              },
            ],
          }),
        ],
        ACTOR_ID,
      );
    });

    it('supports legacy CSV fallback, reports row validation errors on dryRun, blocks invalid commit, and rejects .xlsm/corrupt uploads', async () => {
      const repo = makeMockRepo();
      vi.mocked(repo.findEmployeeByCode).mockImplementation(
        async (_t, code) =>
          code === 'EMP-0001'
            ? ({
                employeeId: EMP_ID_1,
                tenantId: TENANT_ID,
                employeeCode: 'EMP-0001',
              } as EmployeeRecord)
            : null,
      );
      const service = new MigrationOpeningBalancesService(repo);

      // Valid CSV commit
      const csvOk = await service.importOpeningBalancesSpreadsheet(
        TENANT_ID,
        {
          csvText:
            'employeeCode,openingWorkedDaysInSemester,annualLeaveDays,leaveAsOfDate\nEMP-0001,52,12.5,2026-01-01',
          dryRun: false,
        },
        ACTOR_ID,
      );
      expect(csvOk.succeeded).toBe(1);

      // Invalid rows (missing employee + missing leaveAsOfDate + formula employeeCode) -> dryRun reports errors, commit throws 400
      const badCsv = [
        'employeeCode,openingWorkedDaysInSemester,annualLeaveDays,leaveAsOfDate',
        'EMP-0001,200,10,',
        'MISSING-99,20,,',
        '=CMD(),10,,',
      ].join('\n');

      const badPreview = await service.importOpeningBalancesSpreadsheet(
        TENANT_ID,
        { csvText: badCsv, dryRun: true },
        ACTOR_ID,
      );
      expect(badPreview.dryRun).toBe(true);
      expect(badPreview.total).toBe(3);
      expect(badPreview.succeeded).toBe(0);
      expect(badPreview.failed).toBe(3);

      vi.mocked(repo.importOpeningBalancesAtomic).mockClear();
      await expect(
        service.importOpeningBalancesSpreadsheet(
          TENANT_ID,
          { csvText: badCsv, dryRun: false },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(repo.importOpeningBalancesAtomic).not.toHaveBeenCalled();

      // Rejects macro .xlsm and corrupt .xlsx
      await expect(
        service.importOpeningBalancesSpreadsheet(
          TENANT_ID,
          {
            fileBase64: Buffer.from('PK\x03\x04bad').toString('base64'),
            fileName: 'opening.xlsm',
            dryRun: true,
          },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.importOpeningBalancesSpreadsheet(
          TENANT_ID,
          {
            fileBase64: Buffer.from('NOT-ZIP').toString('base64'),
            fileName: 'corrupt.xlsx',
            dryRun: true,
          },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      // Also supports dryRun on structured items
      const itemsDryRun = await service.importOpeningBalances(
        TENANT_ID,
        [
          {
            employeeCode: 'EMP-0001',
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 40,
            openingLeaveBalances: [],
          },
          {
            employeeCode: 'UNKNOWN-1',
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 10,
            openingLeaveBalances: [],
          },
        ],
        ACTOR_ID,
        { dryRun: true },
      );
      expect(itemsDryRun.dryRun).toBe(true);
      expect(itemsDryRun.succeeded).toBe(1);
      expect(itemsDryRun.failed).toBe(1);
      expect(itemsDryRun.auditId).toBeNull();
      expect(repo.importOpeningBalancesAtomic).not.toHaveBeenCalled();
    });
  });
});
