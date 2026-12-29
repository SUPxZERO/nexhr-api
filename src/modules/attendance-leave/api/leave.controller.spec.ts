import 'reflect-metadata';
import { inflateRawSync } from 'node:zlib';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { HEADERS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { BulkItemStatus } from '../../../common/dto/bulk-action.dto';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  inspectZipSafety,
  parseSpreadsheetUpload,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import type { IAttendanceRepository } from '../data-access/interfaces/attendance.repository.interface';
import { AttendanceLeaveService } from '../services/attendance-leave.service';
import { AttendanceModeRegistry } from '../services/attendance-mode.registry';
import { AntiSpoofingGeofenceService } from '../services/sub-modules/anti-spoofing-geofence.service';
import { CrossMidnightSplitOtService } from '../services/sub-modules/cross-midnight-split-ot.service';
import { HolidayCalendarClashService } from '../services/sub-modules/holiday-calendar-clash.service';
import { MultiPunchFsmIngestService } from '../services/sub-modules/multi-punch-fsm-ingest.service';
import { PolicyInheritanceScheduleService } from '../services/sub-modules/policy-inheritance-schedule.service';
import { StatutoryLeaveGistService } from '../services/sub-modules/statutory-leave-gist.service';
import { LeaveController } from './leave.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222221';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const EMP_1 = '33333333-3333-4333-8333-333333333331';
const EMP_2 = '33333333-3333-4333-8333-333333333332';
const LEAVE_1 = '44444444-4444-4444-8444-444444444441';
const LEAVE_2 = '44444444-4444-4444-8444-444444444442';
const LEAVE_3 = '44444444-4444-4444-8444-444444444443';
const LEAVE_TYPE_AL = '55555555-5555-4555-8555-555555555551';
const USER_EMP = '66666666-6666-4666-8666-666666666661';
const USER_MGR = '66666666-6666-4666-8666-666666666662';
const USER_ADMIN = '66666666-6666-4666-8666-666666666663';
const SWAGGER_API_PRODUCES = 'swagger/apiProduces';

function createMockSpreadsheetRes() {
  const headers = new Map<string, string>();
  let sentBody: Buffer | string | undefined;
  const res: SpreadsheetHttpResponseLike = {
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
    },
    send(body: Buffer | string) {
      sentBody = body;
    },
  };
  return {
    res,
    headers,
    getBody: () => sentBody,
  };
}

/**
 * Extracts a single named XML entry from a ZIP (.xlsx) buffer using Node stdlib zlib
 * (zero direct `exceljs` import in modules).
 */
function readZipEntryUtf8(zipBuffer: Buffer, targetSuffix: string): string {
  const eocdSig = 0x06054b50;
  let eocdPos = -1;
  for (let i = zipBuffer.byteLength - 22; i >= 0; i -= 1) {
    if (zipBuffer.readUInt32LE(i) === eocdSig) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return '';
  const totalEntries = zipBuffer.readUInt16LE(eocdPos + 10);
  let cursor = zipBuffer.readUInt32LE(eocdPos + 16);
  for (let i = 0; i < totalEntries; i += 1) {
    const method = zipBuffer.readUInt16LE(cursor + 10);
    const compSize = zipBuffer.readUInt32LE(cursor + 20);
    const nameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localOffset = zipBuffer.readUInt32LE(cursor + 42);
    const name = zipBuffer.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    if (name.endsWith(targetSuffix)) {
      const localNameLen = zipBuffer.readUInt16LE(localOffset + 26);
      const localExtraLen = zipBuffer.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      const raw = zipBuffer.subarray(dataStart, dataStart + compSize);
      return (method === 8 ? inflateRawSync(raw) : raw).toString('utf8');
    }
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return '';
}

function makeUser(
  userId: string,
  roleKeys: string[],
): AuthenticatedUser {
  return {
    userId,
    tenantId: TENANT_ID,
    email: `${roleKeys[0]?.toLowerCase() ?? 'user'}@jl.kh`,
    roleKeys,
    tokenVersion: 1,
    sessionId: `sess-${userId}`,
  };
}

function buildRealServiceWithMockRepo(
  repoOverrides: Partial<IAttendanceRepository> = {},
) {
  const repo = {
    resolveUserEmployeeScope: vi.fn().mockResolvedValue({
      employeeId: EMP_1,
      branchId: BRANCH_A,
      departmentId: '77777777-7777-4777-8777-777777777771',
    }),
    findEmployeeScopeTarget: vi.fn().mockResolvedValue({
      employeeId: EMP_1,
      userId: USER_EMP,
      branchId: BRANCH_A,
      departmentId: '77777777-7777-4777-8777-777777777771',
      managerId: null,
    }),
    findLeaveRequestScopeTarget: vi.fn().mockResolvedValue(null),
    listLeaveTypes: vi.fn().mockResolvedValue([
      {
        leaveTypeId: LEAVE_TYPE_AL,
        tenantId: TENANT_ID,
        code: 'AL',
        nameEn: 'Annual Leave',
        nameKh: 'ច្បាប់ឈប់សម្រាកប្រចាំឆ្នាំ',
        isPaid: true,
        annualQuotaDays: '18.00',
        requiresDoc: false,
        isStatutory: true,
      },
    ]),
    listLeaveBalances: vi.fn().mockResolvedValue([
      {
        balanceId: '88888888-8888-4888-8888-888888888881',
        tenantId: TENANT_ID,
        employeeId: EMP_1,
        employeeCode: 'JL-001',
        employeeNameEn: '=Sokha Chan',
        employeeNameKh: 'ចាន់ សុខា',
        leaveTypeId: LEAVE_TYPE_AL,
        leaveTypeCode: 'AL',
        leaveTypeNameEn: 'Annual Leave',
        leaveTypeNameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
        year: 2026,
        openingDays: '18.00',
        accruedDays: '0.00',
        usedDays: '2.00',
        carriedDays: '1.00',
        remainingDays: '17.00',
      },
    ]),
    listLeaveRequests: vi.fn().mockResolvedValue({
      items: [
        {
          leaveId: LEAVE_1,
          tenantId: TENANT_ID,
          employeeId: EMP_1,
          leaveTypeId: LEAVE_TYPE_AL,
          leaveType: 'AL',
          startDate: new Date('2026-04-13T00:00:00.000Z'),
          endDate: new Date('2026-04-14T00:00:00.000Z'),
          totalDays: '2.00',
          sickMonthTier: null,
          status: 'PENDING',
          reason: '=HYPERLINK("http://evil")',
          createdAt: new Date('2026-04-01T00:00:00.000Z'),
        },
      ],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
    }),
    findHolidayCalendar: vi.fn().mockResolvedValue([
      {
        holidayId: '99999999-9999-4999-8999-999999999991',
        tenantId: TENANT_ID,
        officialKhDate: new Date('2026-04-14T00:00:00.000Z'),
        observedDate: new Date('2026-04-14T00:00:00.000Z'),
        holidayNameKh: 'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ',
        holidayNameEn: 'Khmer New Year Day 1',
        calendarMode: 'FOLLOW',
        clashRules: {
          clashCase: 'WEEKDAY_NORMAL',
          compensationAction: 'NONE',
        },
        year: 2026,
      },
    ]),
    importHolidaysAtomic: vi.fn().mockResolvedValue({
      createdCount: 1,
      updatedCount: 1,
      auditId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    }),
    approveLeaveRequestAtomic: vi.fn().mockResolvedValue({
      leave: { leaveId: LEAVE_1, status: 'APPROVED' },
      deductedRemainingDays: '16.00',
      auditAction: 'LEAVE_REQUEST_APPROVED',
    }),
    rejectLeaveRequestAtomic: vi.fn().mockResolvedValue({
      leaveId: LEAVE_1,
      status: 'REJECTED',
    }),
    recordLeaveBulkDecisionAudit: vi.fn().mockResolvedValue('audit-bulk-1'),
    ...repoOverrides,
  } as unknown as IAttendanceRepository;

  const modeRegistry = new AttendanceModeRegistry();
  const service = new AttendanceLeaveService(
    repo,
    modeRegistry,
    new PolicyInheritanceScheduleService(repo),
    new MultiPunchFsmIngestService(repo, modeRegistry),
    new AntiSpoofingGeofenceService(),
    new CrossMidnightSplitOtService(),
    new HolidayCalendarClashService(repo),
    new StatutoryLeaveGistService(repo),
  );
  return { controller: new LeaveController(service), service, repo };
}

describe('Wave 4 LeaveController hardening (P0 SELF leave/types, COM-01, ATT-04, Perspective 2 routes)', () => {
  it('allows SELF-scoped EMPLOYEE access on GET /leave/types (P0 Self-Service Leave backend half)', async () => {
    const perm = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      LeaveController.prototype.listLeaveTypes,
    );
    expect(perm).toEqual({
      target: 'leave:types:read',
      scope: 'SELF',
    });

    const { controller } = buildRealServiceWithMockRepo();
    const types = await controller.listLeaveTypes(TENANT_ID);
    expect(types).toHaveLength(1);
    expect(types[0].code).toBe('AL');
  });

  it('registers static routes BEFORE parameterized :id/:leaveId routes and sets strict security headers on all 4 CSV endpoints', () => {
    const methods = Object.getOwnPropertyNames(
      LeaveController.prototype,
    ).filter((name) => name !== 'constructor');

    const pathOrder = methods.map((m) =>
      Reflect.getMetadata(
        PATH_METADATA,
        LeaveController.prototype[m as keyof LeaveController] as object,
      ),
    );

    expect(pathOrder.indexOf('leave/requests/export')).toBeLessThan(
      pathOrder.indexOf('leave/requests/:id/approve'),
    );
    expect(pathOrder.indexOf('leave/requests/bulk-decide')).toBeLessThan(
      pathOrder.indexOf('leave/requests/:id/approve'),
    );
    expect(pathOrder.indexOf('leave/requests/bulk-decide')).toBeLessThan(
      pathOrder.indexOf('leave/requests/:leaveId/cancel'),
    );

    const spreadsheetMethods: Array<keyof LeaveController> = [
      'exportHolidays',
      'downloadHolidayImportTemplate',
      'exportLeaveBalances',
      'exportLeaveRequests',
    ];
    for (const methodName of spreadsheetMethods) {
      const headers = (Reflect.getMetadata(
        HEADERS_METADATA,
        LeaveController.prototype[methodName] as object,
      ) ?? []) as Array<{ name: string; value: string }>;
      const headerMap = new Map(
        headers.map((h) => [h.name.toLowerCase(), h.value]),
      );
      expect(headerMap.get('cache-control')).toBe('no-store');
      expect(headerMap.get('x-content-type-options')).toBe('nosniff');

      const produces =
        (Reflect.getMetadata(
          SWAGGER_API_PRODUCES,
          LeaveController.prototype[methodName] as object,
        ) as string[]) ?? [];
      expect(produces).toContain(XLSX_MIME_TYPE);
      expect(produces).toContain(CSV_MIME_TYPE);
    }

    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        LeaveController.prototype.exportLeaveRequests,
      ),
    ).toEqual({ target: 'leave:requests:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        LeaveController.prototype.exportLeaveBalances,
      ),
    ).toEqual({ target: 'leave:balances:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        LeaveController.prototype.exportHolidays,
      ),
    ).toEqual({ target: 'holidays:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        LeaveController.prototype.downloadHolidayImportTemplate,
      ),
    ).toEqual({ target: 'holidays:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        LeaveController.prototype.importHolidaysCsv,
      ),
    ).toEqual({ target: 'holidays:write', scope: 'TENANT' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        LeaveController.prototype.bulkDecideLeaveRequests,
      ),
    ).toEqual({ target: 'leave:requests:approve', scope: 'GROUP' });
  });

  it('COM-01 & ATT-04: rejects malformed UUID params and invalid query parameters with 400 BadRequestException', async () => {
    const { controller } = buildRealServiceWithMockRepo();
    const admin = makeUser(USER_ADMIN, ['HR_ADMIN']);

    // Malformed :id / :leaveId rejected in-handler (defense-in-depth alongside StrictUuidPipe)
    await expect(
      controller.approveLeaveRequest(TENANT_ID, admin, 'not-a-uuid', {}),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.rejectLeaveRequest(TENANT_ID, admin, '12345', {}),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.cancelLeaveRequest(TENANT_ID, admin, 'bad-leave-id', {}),
    ).rejects.toThrow(BadRequestException);

    // Invalid query parameters across holidays, leave types, balances, requests, entitlement
    expect(() =>
      controller.getHolidayCalendar(TENANT_ID, '2026.5'),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.getHolidayCalendar(TENANT_ID, '2026', undefined, 'bogusCol'),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.getHolidayCalendar(
        TENANT_ID,
        '2026',
        undefined,
        undefined,
        'sideways',
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.listLeaveTypes(
        TENANT_ID,
        undefined,
        undefined,
        undefined,
        '201',
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      controller.listLeaveTypes(TENANT_ID, 'x'.repeat(201)),
    ).toThrow(BadRequestException);

    await expect(
      controller.listLeaveRequests(TENANT_ID, admin, {
        dateFrom: '2026-02-31',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.listLeaveRequests(TENANT_ID, admin, {
        dateFrom: '2026-12-20',
        dateTo: '2026-12-01',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.listLeaveRequests(TENANT_ID, admin, {
        includeFacets: 'maybe',
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.listLeaveRequests(TENANT_ID, admin, {
        employeeId: ['dup-1', 'dup-2'],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('exports UTF-8 BOM CWE-1236-safe CSV (?format=csv fallback) for leave requests, leave balances, holidays, and holiday import-template', async () => {
    const { controller, repo } = buildRealServiceWithMockRepo();
    const selfEmp = makeUser(USER_EMP, ['EMPLOYEE']);

    // Leave requests export (SELF scope enforced to EMP_1; formula neutralized)
    const reqCsvRes = createMockSpreadsheetRes();
    const reqCsv = (await controller.exportLeaveRequests(
      TENANT_ID,
      selfEmp,
      { status: 'PENDING', format: 'csv' },
      { rbacContext: { effectiveScope: 'SELF', actorEmployeeId: EMP_1, actorBranchId: BRANCH_A } },
      reqCsvRes.res,
    )) as string;
    expect(reqCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(reqCsv).toContain("'=HYPERLINK(");
    expect(reqCsvRes.headers.get('content-type')).toBe(CSV_MIME_TYPE);
    expect(reqCsvRes.headers.get('content-disposition')).toContain(
      'nexhr-leave-requests.csv',
    );
    expect(repo.listLeaveRequests).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        employeeId: EMP_1,
        status: 'PENDING',
      }),
    );

    // SELF user cannot export another employee's leave requests
    await expect(
      controller.exportLeaveRequests(
        TENANT_ID,
        selfEmp,
        { employeeId: EMP_2 },
        { rbacContext: { effectiveScope: 'SELF', actorEmployeeId: EMP_1, actorBranchId: BRANCH_A } },
      ),
    ).rejects.toThrow(ForbiddenException);

    // Leave balances export (UTF-8 BOM + Khmer + CWE-1236 formula escaped)
    const balCsvRes = createMockSpreadsheetRes();
    const balCsv = (await controller.exportLeaveBalances(
      TENANT_ID,
      selfEmp,
      undefined,
      undefined,
      '2026',
      undefined,
      undefined,
      undefined,
      { rbacContext: { effectiveScope: 'SELF', actorEmployeeId: EMP_1, actorBranchId: BRANCH_A } },
      'csv',
      balCsvRes.res,
    )) as string;
    expect(balCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(balCsv).toContain("'=Sokha Chan");
    expect(balCsv).toContain('ចាន់ សុខា');
    expect(balCsv).toContain('17.00');
    expect(balCsvRes.headers.get('content-type')).toBe(CSV_MIME_TYPE);

    // Holidays export
    const holCsvRes = createMockSpreadsheetRes();
    const holCsv = (await controller.exportHolidays(
      TENANT_ID,
      '2026',
      undefined,
      undefined,
      undefined,
      'csv',
      holCsvRes.res,
    )) as string;
    expect(holCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(holCsv).toContain('Khmer New Year Day 1');
    expect(holCsv).toContain('ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ');
    expect(holCsvRes.headers.get('content-type')).toBe(CSV_MIME_TYPE);

    // Holiday import template round-trips into POST /holidays/import dry-run
    const templateCsvRes = createMockSpreadsheetRes();
    const templateCsv = (await controller.downloadHolidayImportTemplate(
      TENANT_ID,
      'csv',
      templateCsvRes.res,
    )) as string;
    expect(templateCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(templateCsv).toContain(
      'officialKhDate,holidayNameKh,holidayNameEn,calendarMode',
    );
    expect(templateCsv).toContain('2026-04-14');
    expect(templateCsvRes.headers.get('content-type')).toBe(CSV_MIME_TYPE);

    const admin = makeUser(USER_ADMIN, ['HR_ADMIN']);
    const dryRun = await controller.importHolidaysCsv(TENANT_ID, admin, {
      csvText: templateCsv,
      dryRun: true,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.valid).toBe(true);
    expect(dryRun.totalRows).toBe(1);
    expect(dryRun.rows[0].action).toBe('UPDATE');
  });

  it('Wave 11: exports leave requests, leave balances (decimal.js entitled/used/pending/available + Totals Footer), holidays, 2-sheet holiday template with dropdowns, and round-trips .xlsx holiday import', async () => {
    const { controller, repo } = buildRealServiceWithMockRepo({
      listLeaveBalances: vi.fn().mockResolvedValue([
        {
          balanceId: '88888888-8888-4888-8888-888888888881',
          tenantId: TENANT_ID,
          employeeId: EMP_1,
          employeeCode: 'JL-001',
          employeeNameEn: '=Sokha Chan',
          employeeNameKh: 'ចាន់ សុខា',
          leaveTypeId: LEAVE_TYPE_AL,
          leaveTypeCode: 'AL',
          leaveTypeNameEn: 'Annual Leave',
          leaveTypeNameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
          year: 2026,
          openingDays: '18.00',
          accruedDays: '0.50',
          usedDays: '2.25',
          carriedDays: '1.00',
          remainingDays: '17.25',
        },
        {
          balanceId: '88888888-8888-4888-8888-888888888882',
          tenantId: TENANT_ID,
          employeeId: EMP_2,
          employeeCode: 'JL-002',
          employeeNameEn: 'Dara Kim',
          employeeNameKh: 'គឹម តារា',
          leaveTypeId: LEAVE_TYPE_AL,
          leaveTypeCode: 'AL',
          leaveTypeNameEn: 'Annual Leave',
          leaveTypeNameKh: 'ច្បាប់ប្រចាំឆ្នាំ',
          year: 2026,
          openingDays: '10.00',
          accruedDays: '0.00',
          usedDays: '1.50',
          carriedDays: '0.00',
          remainingDays: '8.50',
        },
      ]),
    });
    const admin = makeUser(USER_ADMIN, ['HR_ADMIN']);

    // 1. GET /leave/requests/export (default .xlsx)
    const reqRes = createMockSpreadsheetRes();
    const reqBuf = (await controller.exportLeaveRequests(
      TENANT_ID,
      admin,
      { status: 'PENDING' },
      { rbacContext: { effectiveScope: 'TENANT' } },
      reqRes.res,
    )) as Buffer;
    expect(Buffer.isBuffer(reqBuf)).toBe(true);
    expect(reqBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(reqRes.headers.get('content-type')).toBe(XLSX_MIME_TYPE);
    expect(reqRes.headers.get('content-disposition')).toContain(
      'nexhr-leave-requests.xlsx',
    );
    const parsedReqs = await parseSpreadsheetUpload(
      { buffer: reqBuf, fileName: 'leave-requests.xlsx' },
      { maxRows: 100, headerRowNumber: 3 },
    );
    expect(parsedReqs.rows[0].values['Start Date']).toBe('2026-04-13');
    expect(parsedReqs.rows[0].values['End Date']).toBe('2026-04-14');
    expect(parsedReqs.rows[0].values['Total Days']).toBe('2');
    expect(parsedReqs.rows[0].values['Reason / មូលហេតុ']).toBe(
      '\'=HYPERLINK("http://evil")',
    );
    expect(parsedReqs.rows[1].values['Leave Request ID']).toBe('TOTAL / សរុប');
    expect(parsedReqs.rows[1].values['Total Days']).toBe('2');

    // 2. GET /leave/balances/export (default .xlsx + exact decimal.js Totals Footer)
    const balRes = createMockSpreadsheetRes();
    const balBuf = (await controller.exportLeaveBalances(
      TENANT_ID,
      admin,
      undefined,
      undefined,
      '2026',
      undefined,
      undefined,
      undefined,
      { rbacContext: { effectiveScope: 'TENANT' } },
      undefined,
      balRes.res,
    )) as Buffer;
    expect(Buffer.isBuffer(balBuf)).toBe(true);
    expect(balBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(balRes.headers.get('content-type')).toBe(XLSX_MIME_TYPE);
    expect(balRes.headers.get('content-disposition')).toContain(
      'nexhr-leave-balances.xlsx',
    );
    const parsedBals = await parseSpreadsheetUpload(
      { buffer: balBuf, fileName: 'leave-balances.xlsx' },
      { maxRows: 100, headerRowNumber: 3 },
    );
    // Row 1: entitled 19.5, used 2.25, pending 2 (from EMP_1 PENDING leave request), available 15.25
    expect(parsedBals.rows[0].values['Full Name (EN)']).toBe("'=Sokha Chan");
    expect(parsedBals.rows[0].values['ឈ្មោះ (ខ្មែរ)']).toBe('ចាន់ សុខា');
    expect(parsedBals.rows[0].values['Entitled Days']).toBe('19.5');
    expect(parsedBals.rows[0].values['Used Days']).toBe('2.25');
    expect(parsedBals.rows[0].values['Pending Days']).toBe('2');
    expect(parsedBals.rows[0].values['Available Days']).toBe('15.25');
    // Row 2: entitled 10, used 1.5, pending 0, available 8.5
    expect(parsedBals.rows[1].values['Entitled Days']).toBe('10');
    expect(parsedBals.rows[1].values['Used Days']).toBe('1.5');
    expect(parsedBals.rows[1].values['Pending Days']).toBe('0');
    expect(parsedBals.rows[1].values['Available Days']).toBe('8.5');
    // Exact decimal.js Totals Footer Row
    const balTotals = parsedBals.rows[2].values;
    expect(balTotals['Balance ID']).toBe('TOTAL / សរុប');
    expect(balTotals['Entitled Days']).toBe('29.5');
    expect(balTotals['Used Days']).toBe('3.75');
    expect(balTotals['Pending Days']).toBe('2');
    expect(balTotals['Available Days']).toBe('23.75');

    // 3. GET /holidays/export (default .xlsx)
    const holRes = createMockSpreadsheetRes();
    const holBuf = (await controller.exportHolidays(
      TENANT_ID,
      '2026',
      undefined,
      undefined,
      undefined,
      undefined,
      holRes.res,
    )) as Buffer;
    expect(Buffer.isBuffer(holBuf)).toBe(true);
    expect(holBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(holRes.headers.get('content-type')).toBe(XLSX_MIME_TYPE);
    expect(holRes.headers.get('content-disposition')).toContain(
      'nexhr-holidays.xlsx',
    );
    const parsedHols = await parseSpreadsheetUpload(
      { buffer: holBuf, fileName: 'holidays.xlsx' },
      { maxRows: 100, headerRowNumber: 3 },
    );
    expect(parsedHols.totalRows).toBe(1);
    expect(parsedHols.rows[0].values['Official KH Date']).toBe('2026-04-14');
    expect(parsedHols.rows[0].values['ឈ្មោះថ្ងៃឈប់សម្រាក (ខ្មែរ)']).toBe(
      'ពិធីបុណ្យចូលឆ្នាំថ្មីប្រពៃណីជាតិ',
    );

    // 4. GET /holidays/import-template (default 2-sheet .xlsx with dropdowns + KNY/Pchum Ben)
    const tplRes = createMockSpreadsheetRes();
    const tplBuf = (await controller.downloadHolidayImportTemplate(
      TENANT_ID,
      undefined,
      tplRes.res,
    )) as Buffer;
    expect(Buffer.isBuffer(tplBuf)).toBe(true);
    expect(tplBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(tplRes.headers.get('content-type')).toBe(XLSX_MIME_TYPE);
    expect(tplRes.headers.get('content-disposition')).toContain(
      'nexhr-holidays-import-template.xlsx',
    );

    const tplZip = inspectZipSafety(tplBuf);
    expect(
      tplZip.entries.some((e) => e.endsWith('worksheets/sheet1.xml')),
    ).toBe(true);
    expect(
      tplZip.entries.some((e) => e.endsWith('worksheets/sheet2.xml')),
    ).toBe(true);

    const sheet1Xml = readZipEntryUtf8(tplBuf, 'worksheets/sheet1.xml');
    expect(sheet1Xml).toContain('dataValidations');
    expect(sheet1Xml).toContain('PUBLIC_STATUTORY,ROYAL_OBSERVANCE,COMPANY_CUSTOM');
    expect(sheet1Xml).toContain('true,false');

    const tplSheet1 = await parseSpreadsheetUpload(
      { buffer: tplBuf, fileName: 'holidays-template.xlsx' },
      { maxRows: 50, sheetName: 'Template', headerRowNumber: 1 },
    );
    expect(tplSheet1.totalRows).toBe(2);
    expect(tplSheet1.rows[0].values.officialKhDate).toBe('2026-04-14');
    expect(tplSheet1.rows[0].values.holidayNameEn).toBe('Khmer New Year Day 1');
    expect(tplSheet1.rows[1].values.officialKhDate).toBe('2026-10-10');
    expect(tplSheet1.rows[1].values.holidayNameKh).toBe('ពិធីបុណ្យភ្ជុំបិណ្ឌ');

    const tplSheet2 = await parseSpreadsheetUpload(
      { buffer: tplBuf, fileName: 'holidays-template.xlsx' },
      { maxRows: 50, sheetName: 'Instructions', headerRowNumber: 3 },
    );
    expect(tplSheet2.totalRows).toBe(10);
    expect(
      tplSheet2.rows.some((r) => r.values['Field Key'] === 'holidayType'),
    ).toBe(true);
    expect(
      tplSheet2.rows.some((r) => r.values['Field Key'] === 'isRecurring'),
    ).toBe(true);

    // 5. POST /holidays/import round-trip using .xlsx fileBase64 (dry-run & commit)
    const xlsxBase64 = tplBuf.toString('base64');
    const xlsxDryRun = await controller.importHolidaysCsv(TENANT_ID, admin, {
      fileBase64: xlsxBase64,
      fileName: 'nexhr-holidays-import-template.xlsx',
      dryRun: true,
    });
    expect(xlsxDryRun.dryRun).toBe(true);
    expect(xlsxDryRun.valid).toBe(true);
    expect(xlsxDryRun.totalRows).toBe(2);
    expect(xlsxDryRun.rows[0].action).toBe('UPDATE');
    expect(xlsxDryRun.rows[1].action).toBe('CREATE');

    const xlsxCommit = await controller.importHolidaysCsv(TENANT_ID, admin, {
      fileBase64: xlsxBase64,
      fileName: 'nexhr-holidays-import-template.xlsx',
      dryRun: false,
    });
    expect(xlsxCommit.dryRun).toBe(false);
    expect(xlsxCommit.valid).toBe(true);
    expect(xlsxCommit.createdCount).toBe(1);
    expect(xlsxCommit.updatedCount).toBe(1);
    expect(repo.importHolidaysAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorUserId: USER_ADMIN,
        items: expect.arrayContaining([
          expect.objectContaining({
            holidayNameEn: 'Pchum Ben Day 1',
            clashRules: expect.objectContaining({
              holidayType: 'PUBLIC_STATUTORY',
              isRecurring: true,
            }),
          }),
        ]),
      }),
    );

    // Rejects macro-enabled .xlsm & corrupt non-ZIP .xlsx payloads fail-closed
    await expect(
      controller.importHolidaysCsv(TENANT_ID, admin, {
        fileBase64: xlsxBase64,
        fileName: 'macro-evil.xlsm',
        dryRun: true,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.importHolidaysCsv(TENANT_ID, admin, {
        fileBase64: Buffer.from('NOT-A-ZIP', 'utf8').toString('base64'),
        fileName: 'fake.xlsx',
        dryRun: true,
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.exportHolidays(TENANT_ID, '2026', undefined, undefined, undefined, 'pdf'),
    ).rejects.toThrow(BadRequestException);
  });

  it('POST /leave/requests/bulk-decide enforces per-item RBAC scope, Four-Eyes SoD, FSM validity, and case-insensitive unique UUIDs', async () => {
    const branchMgr = makeUser(USER_MGR, ['BRANCH_MANAGER']);
    const { controller, repo } = buildRealServiceWithMockRepo({
      findLeaveRequestScopeTarget: vi
        .fn()
        .mockImplementation(async (_t: string, leaveId: string) => {
          if (leaveId === LEAVE_1) {
            return {
              leaveId: LEAVE_1,
              status: 'PENDING',
              employeeId: EMP_1,
              userId: USER_EMP,
              branchId: BRANCH_A,
              departmentId: 'd1',
              managerId: null,
              requesterId: USER_EMP,
            };
          }
          if (leaveId === LEAVE_2) {
            return {
              leaveId: LEAVE_2,
              status: 'PENDING',
              employeeId: EMP_2,
              userId: 'user-other',
              branchId: BRANCH_B, // Different branch -> must FAIL FORBIDDEN_SCOPE!
              departmentId: 'd2',
              managerId: null,
              requesterId: 'user-other',
            };
          }
          return {
            leaveId: LEAVE_3,
            status: 'APPROVED',
            employeeId: EMP_1,
            userId: USER_MGR, // Same as approver -> Four-Eyes SoD violation!
            branchId: BRANCH_A,
            departmentId: 'd1',
            managerId: null,
            requesterId: USER_MGR,
          };
        }),
      approveLeaveRequestAtomic: vi
        .fn()
        .mockImplementation(async ({ leaveId }: { leaveId: string }) => {
          if (leaveId === LEAVE_3) {
            throw new Error(
              'FOUR_EYES_VIOLATION:Requester cannot approve their own leave request.',
            );
          }
          return {
            leave: { leaveId, status: 'APPROVED' },
            deductedRemainingDays: '16.00',
            auditAction: 'LEAVE_REQUEST_APPROVED',
          };
        }),
    });

    // Duplicate UUID differing only by case -> 400 BadRequestException
    await expect(
      controller.bulkDecideLeaveRequests(TENANT_ID, branchMgr, {
        ids: [LEAVE_1.toLowerCase(), LEAVE_1.toUpperCase()],
        decision: 'APPROVE',
      }),
    ).rejects.toThrow(BadRequestException);

    // Partial failure: LEAVE_1 succeeds, LEAVE_2 blocked by BRANCH scope, LEAVE_3 blocked by Four-Eyes SoD
    const bulkResult = await controller.bulkDecideLeaveRequests(
      TENANT_ID,
      branchMgr,
      {
        ids: [LEAVE_1, LEAVE_2, LEAVE_3],
        decision: 'APPROVE',
        reason: 'Batch review',
      },
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: 'mgr-emp-1',
          actorBranchId: BRANCH_A,
        },
      },
    );

    expect(bulkResult.total).toBe(3);
    expect(bulkResult.succeeded).toBe(1);
    expect(bulkResult.failed).toBe(2);
    expect(bulkResult.results[0]).toEqual({
      id: LEAVE_1,
      status: BulkItemStatus.SUCCEEDED,
      ok: true,
      errorCode: null,
      message: null,
    });
    expect(bulkResult.results[1].status).toBe(BulkItemStatus.FAILED);
    expect(bulkResult.results[1].errorCode).toBe('FORBIDDEN_SCOPE');
    expect(bulkResult.results[2].status).toBe(BulkItemStatus.FAILED);
    expect(bulkResult.results[2].errorCode).toBe('FOUR_EYES_SOD_VIOLATION');
    expect(repo.recordLeaveBulkDecisionAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        actorUserId: USER_MGR,
        decision: 'APPROVE',
        total: 3,
        succeeded: 1,
        failed: 2,
      }),
    );

    // Also verify FSM conflict on already-cancelled leave in bulk-decide
    (repo.approveLeaveRequestAtomic as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ConflictException('Leave request cannot transition from its current status.'),
    );
    const fsmRes = await controller.bulkDecideLeaveRequests(
      TENANT_ID,
      branchMgr,
      {
        ids: [LEAVE_1],
        decision: 'APPROVE',
      },
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: 'mgr-emp-1',
          actorBranchId: BRANCH_A,
        },
      },
    );
    expect(fsmRes.failed).toBe(1);
    expect(fsmRes.results[0].errorCode).toBe('INVALID_STATUS');
  });
});
