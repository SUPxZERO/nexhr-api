import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { HEADERS_METADATA } from '@nestjs/common/constants';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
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
import type { AttendanceLeaveService } from '../services/attendance-leave.service';
import { AttendanceController } from './attendance.controller';
import {
  authorizeLeaveCancelScope,
  enforceBranchReadScope,
  enforceBranchScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  enforceExceptionResolutionScope,
  parseDateBound,
  resolveEffectiveScope,
} from './attendance-scope.util';
import {
  BulkExceptionResolutionStatus,
  BulkResolveAttendanceExceptionsDto,
  bulkResolveAttendanceExceptionsSchema,
} from './dto/attendance-export-bulk.dto';

const SWAGGER_MODEL_PROPERTIES_ARRAY = 'swagger/apiModelPropertiesArray';
const SWAGGER_MODEL_PROPERTIES = 'swagger/apiModelProperties';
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

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const BRANCH_A = '22222222-2222-4222-8222-222222222221';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const EMP_A = '33333333-3333-4333-8333-333333333331';
const EX_1 = '44444444-4444-4444-8444-444444444441';
const EX_2 = '44444444-4444-4444-8444-444444444442';
const EX_3 = '44444444-4444-4444-8444-444444444443';
const EX_4 = '44444444-4444-4444-8444-444444444444';

function buildServiceStub(
  overrides: Partial<Record<keyof AttendanceLeaveService, unknown>> = {},
) {
  return {
    resolveUserEmployeeScope: vi.fn().mockResolvedValue({
      employeeId: 'emp-mgr',
      branchId: BRANCH_A,
      departmentId: 'dept-1',
    }),
    findEmployeeScopeTarget: vi.fn().mockResolvedValue(null),
    findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue(null),
    findLeaveRequestScopeTarget: vi.fn().mockResolvedValue(null),
    calculateNightAndSplitOt: vi.fn().mockReturnValue({}),
    generateBranchQrToken: vi.fn().mockReturnValue({ token: '123456' }),
    listPunches: vi.fn().mockResolvedValue({
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
    }),
    listSummaries: vi.fn().mockResolvedValue({
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
    }),
    listExceptions: vi.fn().mockResolvedValue({
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
    }),
    resolveAttendanceException: vi.fn().mockResolvedValue({
      exception: { exceptionId: EX_1, status: 'APPROVED' },
      summary: null,
      auditAction: 'ATTENDANCE_EXCEPTION_APPROVED',
    }),
    ...overrides,
  } as unknown as AttendanceLeaveService;
}

describe('W4 attendance-scope.util.ts & AttendanceController: fail-closed RBAC/IDOR', () => {
  const branchMgr: AuthenticatedUser = {
    userId: 'user-mgr',
    email: 'mgr@nexhr.test',
    tenantId: TENANT_ID,
    roleKeys: ['BRANCH_MANAGER'],
    tokenVersion: 1,
    sessionId: 'sess-1',
  };

  const tenantAdmin: AuthenticatedUser = {
    userId: 'user-admin',
    email: 'admin@nexhr.test',
    tenantId: TENANT_ID,
    roleKeys: ['HR_ADMIN'],
    tokenVersion: 1,
    sessionId: 'sess-admin',
  };

  it('fails closed (SELF / 403) when user is undefined or lacks rbacContext regardless of roleKeys', async () => {
    const service = buildServiceStub();
    expect(resolveEffectiveScope(undefined)).toBe('SELF');
    // Zero hardcoded role-name fallbacks: even OWNER/HR_ADMIN/BRANCH_MANAGER without rbacContext fails closed to SELF
    expect(
      resolveEffectiveScope({
        ...tenantAdmin,
        roleKeys: ['OWNER', 'SUPER_ADMIN', 'HR_ADMIN', 'BRANCH_MANAGER', 'DEPT_MANAGER'],
      }),
    ).toBe('SELF');

    await expect(
      enforceEmployeeReadScope(service, TENANT_ID, undefined),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      enforceEmployeeWriteScope(service, TENANT_ID, undefined, 'e1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      enforceBranchScope(service, TENANT_ID, undefined, BRANCH_A),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      enforceExceptionResolutionScope(service, TENANT_ID, undefined, EX_1),
    ).rejects.toThrow(ForbiddenException);

    // Owner/HR_ADMIN without rbacContext cannot read another employee's attendance
    await expect(
      enforceEmployeeReadScope(service, TENANT_ID, tenantAdmin, 'emp-other'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks BRANCH manager IDOR when target employee is null/unresolvable on write', async () => {
    const service = buildServiceStub({
      findEmployeeScopeTarget: vi.fn().mockResolvedValue(null),
    });

    await expect(
      enforceEmployeeWriteScope(
        service,
        TENANT_ID,
        branchMgr,
        'emp-unknown',
        undefined,
        {
          rbacContext: {
            effectiveScope: 'BRANCH',
            actorEmployeeId: 'emp-mgr',
            actorBranchId: BRANCH_A,
          },
        },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks BRANCH manager IDOR when resolving an exception with null or foreign branchId', async () => {
    const service = buildServiceStub({
      findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue({
        exceptionId: EX_1,
        employeeId: 'emp-other',
        branchId: null,
        departmentId: 'dept-2',
        managerId: null,
      }),
    });

    await expect(
      enforceExceptionResolutionScope(service, TENANT_ID, branchMgr, EX_1, {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: 'emp-mgr',
          actorBranchId: BRANCH_A,
        },
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks GROUP manager IDOR when resolving an exception from another branch', async () => {
    const groupMgr: AuthenticatedUser = {
      userId: 'user-grp',
      email: 'grp@nexhr.test',
      tenantId: TENANT_ID,
      roleKeys: ['DEPT_MANAGER'],
      tokenVersion: 1,
      sessionId: 'sess-2',
    };
    const service = buildServiceStub({
      findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue({
        exceptionId: EX_2,
        employeeId: 'emp-other',
        branchId: BRANCH_B,
        departmentId: 'dept-1',
        managerId: 'emp-mgr',
      }),
    });

    await expect(
      enforceExceptionResolutionScope(service, TENANT_ID, groupMgr, EX_2, {
        rbacContext: {
          effectiveScope: 'GROUP',
          actorEmployeeId: 'emp-mgr',
          actorBranchId: BRANCH_A,
          actorDepartmentId: 'dept-1',
        },
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces TEAM, DEPARTMENT, and multi-branch/multi-department scopeBindings strictly from rbacContext', async () => {
    const BRANCH_C = '22222222-2222-4222-8222-222222222223';
    const DEPT_1 = '55555555-5555-4555-8555-555555555501';
    const DEPT_2 = '55555555-5555-4555-8555-555555555502';
    const DEPT_3 = '55555555-5555-4555-8555-555555555503';
    const EMP_DIRECT = '33333333-3333-4333-8333-333333333332';
    const EMP_PEER = '33333333-3333-4333-8333-333333333333';

    const service = buildServiceStub({
      findEmployeeScopeTarget: vi.fn(async (_t: string, empId: string) => {
        if (empId === EMP_DIRECT) {
          return {
            employeeId: EMP_DIRECT,
            userId: 'u-dir',
            branchId: BRANCH_A,
            departmentId: DEPT_1,
            managerId: 'emp-mgr',
          };
        }
        if (empId === EMP_PEER) {
          return {
            employeeId: EMP_PEER,
            userId: 'u-peer',
            branchId: BRANCH_A,
            departmentId: DEPT_1,
            managerId: 'emp-other-mgr',
          };
        }
        return {
          employeeId: empId,
          userId: 'u-x',
          branchId: BRANCH_B,
          departmentId: DEPT_2,
          managerId: null,
        };
      }),
    });

    // TEAM scope: permits direct report, denies peer in same department, omits departmentId
    const teamReq = {
      rbacContext: {
        effectiveScope: 'TEAM' as const,
        actorEmployeeId: 'emp-mgr',
        actorBranchId: BRANCH_A,
        actorDepartmentId: DEPT_1,
      },
    };
    const teamFilter = await enforceEmployeeReadScope(
      service,
      TENANT_ID,
      branchMgr,
      undefined,
      undefined,
      teamReq,
    );
    expect(teamFilter.managerEmployeeId).toBe('emp-mgr');
    expect(teamFilter.departmentId).toBeUndefined();

    await expect(
      enforceEmployeeReadScope(
        service,
        TENANT_ID,
        branchMgr,
        EMP_DIRECT,
        undefined,
        teamReq,
      ),
    ).resolves.toMatchObject({ employeeId: EMP_DIRECT });
    await expect(
      enforceEmployeeReadScope(
        service,
        TENANT_ID,
        branchMgr,
        EMP_PEER,
        undefined,
        teamReq,
      ),
    ).rejects.toThrow(ForbiddenException);

    // DEPARTMENT scope with multi-department scopeBindings: forwards departmentIds and blocks unbound dept
    const deptReq = {
      rbacContext: {
        effectiveScope: 'DEPARTMENT' as const,
        actorEmployeeId: 'emp-mgr',
        actorBranchId: null,
        scopeBindings: { departmentIds: [DEPT_1, DEPT_2] },
      },
    };
    const controller = new AttendanceController(service);
    await controller.listPunches(TENANT_ID, branchMgr, {}, deptReq);
    expect(service.listPunches).toHaveBeenLastCalledWith(
      expect.objectContaining({
        departmentIds: [DEPT_1, DEPT_2],
      }),
    );

    // Employee in DEPT_3 rejected
    (
      service.findEmployeeScopeTarget as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce({
      employeeId: EMP_A,
      userId: 'u-3',
      branchId: BRANCH_A,
      departmentId: DEPT_3,
      managerId: null,
    });
    await expect(
      enforceEmployeeReadScope(
        service,
        TENANT_ID,
        branchMgr,
        EMP_A,
        undefined,
        deptReq,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Multi-branch scopeBindings: permits BRANCH_A & BRANCH_B, forwards branchIds, blocks BRANCH_C
    const multiBranchReq = {
      rbacContext: {
        effectiveScope: 'BRANCH' as const,
        actorEmployeeId: 'emp-mgr',
        scopeBindings: { branchIds: [BRANCH_A, BRANCH_B] },
      },
    };
    const branchRead = await enforceBranchReadScope(
      service,
      TENANT_ID,
      branchMgr,
      undefined,
      multiBranchReq,
    );
    expect(branchRead).toEqual({
      branchIds: [BRANCH_A, BRANCH_B],
      effectiveScope: 'BRANCH',
    });
    await expect(
      enforceBranchScope(service, TENANT_ID, branchMgr, BRANCH_B, multiBranchReq),
    ).resolves.toBeUndefined();
    await expect(
      enforceBranchScope(service, TENANT_ID, branchMgr, BRANCH_C, multiBranchReq),
    ).rejects.toThrow(ForbiddenException);
  });

  it('ATT-03: authorizeLeaveCancelScope respects Dynamic RBAC guardScope strictly without roleKey escalation', async () => {
    const service = buildServiceStub({
      resolveUserEmployeeScope: vi.fn().mockResolvedValue({
        employeeId: EMP_A,
        branchId: BRANCH_A,
        departmentId: 'dept-1',
      }),
      findLeaveRequestScopeTarget: vi.fn().mockResolvedValue({
        leaveId: 'lv-1',
        status: 'APPROVED',
        employeeId: 'emp-other',
        userId: 'user-other',
        branchId: BRANCH_B,
        departmentId: 'dept-2',
        managerId: null,
        requesterId: 'user-other',
      }),
    });

    // HR_ADMIN downgraded by Dynamic RBAC to SELF cannot cancel another employee's APPROVED leave
    await expect(
      authorizeLeaveCancelScope(service, TENANT_ID, tenantAdmin, 'lv-1', {
        rbacContext: { effectiveScope: 'SELF' },
      }),
    ).rejects.toThrow(ForbiddenException);

    // HR_ADMIN downgraded by Dynamic RBAC to BRANCH cannot cancel Branch B's leave
    await expect(
      authorizeLeaveCancelScope(service, TENANT_ID, tenantAdmin, 'lv-1', {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
        },
      }),
    ).rejects.toThrow(ForbiddenException);

    // HR_ADMIN downgraded to SELF cannot self-cancel their own APPROVED leave (Four-Eyes SoD)
    (
      service.findLeaveRequestScopeTarget as ReturnType<typeof vi.fn>
    ).mockResolvedValueOnce({
      leaveId: 'lv-own-approved',
      status: 'APPROVED',
      employeeId: EMP_A,
      userId: tenantAdmin.userId,
      branchId: BRANCH_A,
      departmentId: 'dept-1',
      managerId: null,
      requesterId: tenantAdmin.userId,
    });
    await expect(
      authorizeLeaveCancelScope(
        service,
        TENANT_ID,
        tenantAdmin,
        'lv-own-approved',
        { rbacContext: { effectiveScope: 'SELF' } },
      ),
    ).rejects.toThrow(ForbiddenException);

    // When Dynamic RBAC grants TENANT, cancellation is permitted
    const allowed = await authorizeLeaveCancelScope(
      service,
      TENANT_ID,
      tenantAdmin,
      'lv-1',
      { rbacContext: { effectiveScope: 'TENANT' } },
    );
    expect(allowed).toEqual({ allowApprovedCancel: true });
  });

  it('requires tenant & actor on split-ot preview and strictly validates UUID/dates on query & path params (COM-01, ATT-04)', async () => {
    const controller = new AttendanceController(buildServiceStub());

    expect(() =>
      controller.previewSplitOt(null, branchMgr, {
        shiftStartAt: '2026-12-28T01:00:00.000Z',
        shiftEndAt: '2026-12-28T09:00:00.000Z',
        scheduledMinutes: 480,
      }),
    ).toThrow(ForbiddenException);

    expect(() =>
      controller.previewSplitOt(TENANT_ID, undefined, {
        shiftStartAt: '2026-12-28T01:00:00.000Z',
        shiftEndAt: '2026-12-28T09:00:00.000Z',
        scheduledMinutes: 480,
      }),
    ).toThrow(ForbiddenException);

    // Impossible calendar date rejected on split-OT preview
    expect(() =>
      controller.previewSplitOt(TENANT_ID, branchMgr, {
        shiftStartAt: '2026-02-31T15:00:00.000Z',
        shiftEndAt: '2026-03-01T00:00:00.000Z',
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);

    // ATT-04: QR token requires valid UUID branchId
    await expect(
      controller.getQrToken(TENANT_ID, branchMgr, '   '),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.getQrToken(TENANT_ID, branchMgr, 'branch:injected'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.getQrToken(TENANT_ID, branchMgr, 'not-a-uuid'),
    ).rejects.toThrow(BadRequestException);

    const qrOk = await controller.getQrToken(TENANT_ID, branchMgr, BRANCH_A);
    expect(qrOk).toEqual({ token: '123456' });

    // ATT-04: UUID & strict calendar date validation on listPunches/listSummaries/listExceptions
    await expect(
      controller.listPunches(TENANT_ID, tenantAdmin, {
        employeeId: 'invalid-uuid',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listPunches(TENANT_ID, tenantAdmin, {
        dateFrom: '2026-02-31',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listSummaries(TENANT_ID, tenantAdmin, {
        branchId: 'not-a-uuid',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listSummaries(TENANT_ID, tenantAdmin, {
        dateFrom: '2026-12-20',
        dateTo: '2026-12-10',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listExceptions(TENANT_ID, tenantAdmin, {
        employeeId: 'bad-uuid',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listExceptions(TENANT_ID, tenantAdmin, {
        exceptionType: 'X'.repeat(65),
      }),
    ).rejects.toThrow(BadRequestException);

    // COM-01: resolveException rejects non-UUID exceptionId with 400 BadRequestException
    await expect(
      controller.resolveException(TENANT_ID, tenantAdmin, 'not-a-uuid', {
        action: 'APPROVE',
        resolutionNote: 'ok',
      }),
    ).rejects.toThrow(BadRequestException);

    // parseDateBound rejects impossible dates & malformed input
    expect(() => parseDateBound('2026-02-29', false, 'dateFrom')).toThrow(
      BadRequestException,
    );
    expect(() => parseDateBound('not-a-date', false, 'dateFrom')).toThrow(
      BadRequestException,
    );
  });

  it('Perspective 2: exports punches, summaries, and exceptions as UTF-8 BOM CWE-1236-safe CSV with security headers & pagination', async () => {
    const listPunchesMock = vi
      .fn()
      .mockResolvedValueOnce({
        items: [
          {
            punchId: 'p1',
            tenantId: TENANT_ID,
            employeeId: EMP_A,
            branchId: BRANCH_A,
            punchedAt: new Date('2026-12-24T01:00:00.000Z'),
            source: 'PWA',
            fsmState: 'CHECKED_IN',
            geofenceValid: true,
            debounced: false,
            overtimeMinutes: 0,
            nightMinutes2205: 0,
            riskScore: 0,
            clientRequestId: '=CMD|calc',
            idempotencyKey: 'idem-1',
          },
          {
            punchId: 'p-foreign',
            tenantId: '99999999-9999-4999-8999-999999999999',
            employeeId: EMP_A,
            branchId: BRANCH_A,
            punchedAt: new Date('2026-12-24T02:00:00.000Z'),
            source: 'PWA',
            fsmState: 'CHECKED_OUT',
            geofenceValid: true,
            debounced: false,
            overtimeMinutes: 0,
            nightMinutes2205: 0,
            riskScore: 0,
            clientRequestId: 'foreign-row',
            idempotencyKey: 'idem-foreign',
          },
        ],
        pageInfo: { nextCursor: 'cursor-2', hasNextPage: true, limit: 200 },
      })
      .mockResolvedValueOnce({
        items: [
          {
            punchId: 'p2',
            tenantId: TENANT_ID,
            employeeId: EMP_A,
            branchId: BRANCH_A,
            punchedAt: new Date('2026-12-24T10:00:00.000Z'),
            source: 'QR',
            fsmState: 'CHECKED_OUT',
            geofenceValid: true,
            debounced: false,
            overtimeMinutes: 60,
            nightMinutes2205: 0,
            riskScore: 0,
            clientRequestId: 'req-2',
            idempotencyKey: 'idem-2',
          },
        ],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
      });

    const listSummariesMock = vi.fn().mockResolvedValue({
      items: [
        {
          summaryId: 'sum-1',
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          employeeCode: 'JL-001',
          fullNameEn: 'Sokha Chan',
          fullNameKh: 'ចាន់ សុខា',
          workDate: new Date('2026-12-24T00:00:00.000Z'),
          version: 1,
          status: 'DRAFT',
          attendanceMode: 'FIXED_SHIFT',
          scanCount: 2,
          presentDayFraction: '1.00',
          halfDayFlag: false,
          absentDayFraction: '0.00',
          leaveDayFraction: '0.00',
          workedMinutes: 540,
          dayNormalMinutes: 480,
          night2205NormalMinutes: 0,
          dayOtMinutes: 60,
          nightOt2205Minutes: 0,
          lateMinutes: 0,
          earlyLeaveMinutes: 0,
        },
      ],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
    });

    const listExceptionsMock = vi.fn().mockResolvedValue({
      items: [
        {
          exceptionId: EX_1,
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          employeeCode: 'JL-001',
          fullNameEn: '+EVIL()',
          fullNameKh: 'ចាន់ សុខា',
          rawLogId: null,
          workDate: new Date('2026-12-24T00:00:00.000Z'),
          exceptionType: 'OUTSIDE_GEOFENCE',
          detailsJson: { riskScore: 55 },
          status: 'OPEN',
          createdAt: new Date('2026-12-24T01:05:00.000Z'),
        },
      ],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
    });

    const service = buildServiceStub({
      listPunches: listPunchesMock,
      listSummaries: listSummariesMock,
      listExceptions: listExceptionsMock,
    });
    const controller = new AttendanceController(service);

    const punchesCsvRes = createMockSpreadsheetRes();
    const punchesCsv = await controller.exportPunches(
      TENANT_ID,
      branchMgr,
      {
        dateFrom: '2026-12-01',
        dateTo: '2026-12-31',
        format: 'csv',
      },
      undefined,
      punchesCsvRes.res,
    );
    expect(typeof punchesCsv).toBe('string');
    const punchesCsvText = punchesCsv as string;
    expect(punchesCsvText.startsWith(UTF8_BOM)).toBe(true);
    expect(punchesCsvText).toContain("'=CMD|calc"); // CWE-1236 neutralized
    expect(punchesCsvText).toContain('p2'); // Paginated page 2 included
    expect(punchesCsvText).not.toContain('p-foreign'); // Cross-tenant stripped
    expect(punchesCsvRes.headers.get('content-type')).toBe(CSV_MIME_TYPE);
    expect(punchesCsvRes.headers.get('content-disposition')).toContain(
      'nexhr-attendance-punches.csv',
    );
    expect(punchesCsvRes.headers.get('cache-control')).toBe('no-store');
    expect(punchesCsvRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(listPunchesMock).toHaveBeenCalledTimes(2);
    expect(listPunchesMock).toHaveBeenCalledWith(
      expect.objectContaining({ branchId: BRANCH_A, includeFacets: false }),
    );

    const summariesCsvRes = createMockSpreadsheetRes();
    const summariesCsv = (await controller.exportSummaries(
      TENANT_ID,
      branchMgr,
      { format: 'csv' },
      undefined,
      summariesCsvRes.res,
    )) as string;
    expect(summariesCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(summariesCsv).toContain('ចាន់ សុខា');
    expect(summariesCsv).toContain('night2205NormalMinutes');
    expect(summariesCsvRes.headers.get('content-type')).toBe(CSV_MIME_TYPE);

    const exceptionsCsvRes = createMockSpreadsheetRes();
    const exceptionsCsv = (await controller.exportExceptions(
      TENANT_ID,
      branchMgr,
      { status: 'OPEN', format: 'csv' },
      undefined,
      exceptionsCsvRes.res,
    )) as string;
    expect(exceptionsCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(exceptionsCsv).toContain("'+EVIL()");
    expect(exceptionsCsv).toContain('OUTSIDE_GEOFENCE');
    expect(exceptionsCsvRes.headers.get('content-type')).toBe(CSV_MIME_TYPE);

    // Verify security headers, Swagger @ApiProduces & permissions on export routes
    for (const methodName of [
      'exportPunches',
      'exportSummaries',
      'exportExceptions',
    ] as const) {
      const headers =
        (Reflect.getMetadata(
          HEADERS_METADATA,
          AttendanceController.prototype[methodName],
        ) as Array<{ name: string; value: string }>) ?? [];
      const headerMap = new Map(headers.map((h) => [h.name, h.value]));
      expect(headerMap.get('Cache-Control')).toBe('no-store');
      expect(headerMap.get('X-Content-Type-Options')).toBe('nosniff');

      const produces =
        (Reflect.getMetadata(
          SWAGGER_API_PRODUCES,
          AttendanceController.prototype[methodName],
        ) as string[]) ?? [];
      expect(produces).toContain(XLSX_MIME_TYPE);
      expect(produces).toContain(CSV_MIME_TYPE);
    }

    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        AttendanceController.prototype.exportPunches,
      ),
    ).toEqual({ target: 'attendance:punches:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        AttendanceController.prototype.exportSummaries,
      ),
    ).toEqual({ target: 'attendance:summaries:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        AttendanceController.prototype.exportExceptions,
      ),
    ).toEqual({ target: 'attendance:exceptions:read', scope: 'BRANCH' });
  });

  it('Wave 11: exports punches, summaries (with exact decimal.js Totals Footer & Art. 144 22:00-05:00 hours), and exceptions as default styled .xlsx workbooks', async () => {
    const listPunchesMock = vi.fn().mockResolvedValue({
      items: [
        {
          punchId: 'p-xlsx-1',
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          branchId: BRANCH_A,
          punchedAt: new Date('2026-12-24T01:00:00.000Z'),
          source: 'PWA',
          fsmState: 'CHECKED_IN',
          geofenceValid: true,
          debounced: false,
          overtimeMinutes: 30,
          nightMinutes2205: 45,
          riskScore: 5,
          clientRequestId: ' =CMD()',
          idempotencyKey: 'idem-xlsx-1',
          latitude: 11.5564,
          longitude: 104.9282,
        },
        {
          punchId: 'p-foreign',
          tenantId: '99999999-9999-4999-8999-999999999999',
          employeeId: EMP_A,
          branchId: BRANCH_A,
          punchedAt: new Date('2026-12-24T02:00:00.000Z'),
          source: 'QR',
          fsmState: 'CHECKED_OUT',
          geofenceValid: true,
          debounced: false,
          overtimeMinutes: 0,
          nightMinutes2205: 0,
          riskScore: 0,
          clientRequestId: 'foreign',
          idempotencyKey: 'idem-foreign',
        },
      ],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
    });

    const listSummariesMock = vi.fn().mockResolvedValue({
      items: [
        {
          summaryId: 'sum-xlsx-1',
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          employeeCode: 'JL-001',
          fullNameEn: 'Sokha Chan',
          fullNameKh: 'ចាន់ សុខា',
          workDate: new Date('2026-12-24T00:00:00.000Z'),
          version: 1,
          status: 'APPROVED',
          attendanceMode: 'FIXED_SHIFT',
          scanCount: 2,
          presentDayFraction: '1.00',
          halfDayFlag: false,
          absentDayFraction: '0.00',
          leaveDayFraction: '0.00',
          workedMinutes: 630,
          dayNormalMinutes: 480,
          night2205NormalMinutes: 0,
          dayOtMinutes: 90,
          nightOt2205Minutes: 60,
          lateMinutes: 10,
          earlyLeaveMinutes: 0,
        },
        {
          summaryId: 'sum-xlsx-2',
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          employeeCode: 'JL-002',
          fullNameEn: 'Dara Kim',
          fullNameKh: 'គឹម តារា',
          workDate: new Date('2026-12-25T00:00:00.000Z'),
          version: 1,
          status: 'APPROVED',
          attendanceMode: 'CROSS_DAY_CONTINUOUS',
          scanCount: 2,
          presentDayFraction: '0.50',
          halfDayFlag: true,
          absentDayFraction: '0.50',
          leaveDayFraction: '0.00',
          workedMinutes: 495,
          dayNormalMinutes: 420,
          night2205NormalMinutes: 120,
          dayOtMinutes: 45,
          nightOt2205Minutes: 30,
          lateMinutes: 5,
          earlyLeaveMinutes: 15,
        },
      ],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
    });

    const listExceptionsMock = vi.fn().mockResolvedValue({
      items: [
        {
          exceptionId: EX_1,
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          employeeCode: 'JL-001',
          fullNameEn: '+EVIL()',
          fullNameKh: 'ចាន់ សុខា',
          rawLogId: null,
          workDate: new Date('2026-12-24T00:00:00.000Z'),
          exceptionType: 'OUTSIDE_GEOFENCE',
          detailsJson: { riskScore: 55 },
          status: 'OPEN',
          createdAt: new Date('2026-12-24T01:05:00.000Z'),
        },
      ],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 200 },
    });

    const service = buildServiceStub({
      listPunches: listPunchesMock,
      listSummaries: listSummariesMock,
      listExceptions: listExceptionsMock,
    });
    const controller = new AttendanceController(service);

    // 1. GET /attendance/punches/export (default .xlsx)
    const punchRes = createMockSpreadsheetRes();
    const punchBuf = (await controller.exportPunches(
      TENANT_ID,
      branchMgr,
      { dateFrom: '2026-12-01', dateTo: '2026-12-31' },
      undefined,
      punchRes.res,
    )) as Buffer;
    expect(Buffer.isBuffer(punchBuf)).toBe(true);
    expect(punchBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(inspectZipSafety(punchBuf).entryCount).toBeGreaterThan(3);
    expect(punchRes.headers.get('content-type')).toBe(XLSX_MIME_TYPE);
    expect(punchRes.headers.get('content-disposition')).toContain(
      'nexhr-attendance-punches.xlsx',
    );
    expect(punchRes.getBody()).toBe(punchBuf);

    const parsedPunches = await parseSpreadsheetUpload(
      { buffer: punchBuf, fileName: 'punches.xlsx' },
      { maxRows: 100, headerRowNumber: 3 },
    );
    expect(parsedPunches.totalRows).toBe(1);
    expect(parsedPunches.rows[0].values['Punch ID']).toBe('p-xlsx-1');
    expect(parsedPunches.rows[0].values['Verification Mode']).toBe('PWA');
    expect(parsedPunches.rows[0].values['GPS Latitude']).toBe('11.5564');
    expect(parsedPunches.rows[0].values['GPS Longitude']).toBe('104.9282');
    expect(parsedPunches.rows[0].values['Night 22:00–05:00 (min)']).toBe('45');
    expect(parsedPunches.rows[0].values['Client Request ID']).toBe("' =CMD()");

    // 2. GET /attendance/summaries/export (default .xlsx + exact decimal.js Totals Footer)
    const sumRes = createMockSpreadsheetRes();
    const sumBuf = (await controller.exportSummaries(
      TENANT_ID,
      branchMgr,
      {},
      undefined,
      sumRes.res,
    )) as Buffer;
    expect(Buffer.isBuffer(sumBuf)).toBe(true);
    expect(sumBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(sumRes.headers.get('content-type')).toBe(XLSX_MIME_TYPE);
    expect(sumRes.headers.get('content-disposition')).toContain(
      'nexhr-attendance-summaries.xlsx',
    );

    const parsedSummaries = await parseSpreadsheetUpload(
      { buffer: sumBuf, fileName: 'summaries.xlsx' },
      { maxRows: 100, headerRowNumber: 3 },
    );
    // 2 data rows + 1 totals footer row + 1 footer note row = 4 non-empty rows below header
    const dataRow1 = parsedSummaries.rows[0].values;
    const dataRow2 = parsedSummaries.rows[1].values;
    const totalsRow = parsedSummaries.rows[2].values;
    expect(dataRow1['ឈ្មោះ (ខ្មែរ)']).toBe('ចាន់ សុខា');
    expect(dataRow1['Regular Hours']).toBe('8');
    expect(dataRow1['Day OT Hours']).toBe('1.5');
    expect(dataRow1['Night OT 22:00–05:00 Hours']).toBe('1');
    expect(dataRow2['Regular Hours']).toBe('7');
    expect(dataRow2['Night 22:00–05:00 Hours']).toBe('2');
    expect(dataRow2['Day OT Hours']).toBe('0.75');
    expect(dataRow2['Night OT 22:00–05:00 Hours']).toBe('0.5');

    // Exact decimal.js totals footer verification
    expect(totalsRow['Summary ID']).toBe('TOTAL / សរុប');
    expect(totalsRow['Present Days']).toBe('1.5');
    expect(totalsRow['Regular Hours']).toBe('15');
    expect(totalsRow['Night 22:00–05:00 Hours']).toBe('2');
    expect(totalsRow['Day OT Hours']).toBe('2.25');
    expect(totalsRow['Night OT 22:00–05:00 Hours']).toBe('1.5');
    expect(totalsRow['Total Worked Hours']).toBe('18.75');
    expect(totalsRow['Late (min)']).toBe('15');
    expect(totalsRow['Early Leave (min)']).toBe('15');

    // 3. GET /attendance/exceptions/export (default .xlsx)
    const exRes = createMockSpreadsheetRes();
    const exBuf = (await controller.exportExceptions(
      TENANT_ID,
      branchMgr,
      { status: 'OPEN' },
      undefined,
      exRes.res,
    )) as Buffer;
    expect(Buffer.isBuffer(exBuf)).toBe(true);
    expect(exBuf.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect(exRes.headers.get('content-type')).toBe(XLSX_MIME_TYPE);
    expect(exRes.headers.get('content-disposition')).toContain(
      'nexhr-attendance-exceptions.xlsx',
    );
    const parsedExceptions = await parseSpreadsheetUpload(
      { buffer: exBuf, fileName: 'exceptions.xlsx' },
      { maxRows: 100, headerRowNumber: 3 },
    );
    expect(parsedExceptions.totalRows).toBe(1);
    expect(parsedExceptions.rows[0].values['Full Name (EN)']).toBe("'+EVIL()");
    expect(parsedExceptions.rows[0].values['ឈ្មោះ (ខ្មែរ)']).toBe('ចាន់ សុខា');
    expect(parsedExceptions.rows[0].values['Exception Type']).toBe(
      'OUTSIDE_GEOFENCE',
    );

    // 4. Rejects unsupported format parameter fail-closed with 400
    await expect(
      controller.exportPunches(TENANT_ID, branchMgr, { format: 'pdf' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.exportSummaries(TENANT_ID, branchMgr, { format: 'xls' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      controller.exportExceptions(TENANT_ID, branchMgr, { format: 'xlsm' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('Perspective 2: POST /attendance/exceptions/bulk-resolve enforces DTO bounds, zero bare Object metadata, and per-item RBAC partial-failure isolation', async () => {
    // 1. Verify Swagger metadata has zero bare Object types on BulkResolveAttendanceExceptionsDto
    const propNames: string[] =
      Reflect.getMetadata(
        SWAGGER_MODEL_PROPERTIES_ARRAY,
        BulkResolveAttendanceExceptionsDto.prototype,
      ) ?? [];
    expect(propNames.length).toBe(3);
    for (const rawKey of propNames) {
      const prop = rawKey.replace(/^:/, '');
      const meta = Reflect.getMetadata(
        SWAGGER_MODEL_PROPERTIES,
        BulkResolveAttendanceExceptionsDto.prototype,
        prop,
      ) as Record<string, unknown>;
      expect(meta?.type).toBeDefined();
      expect(meta?.type).not.toBe(Object);
    }

    // 2. DTO validation: reject case-insensitive duplicate UUIDs & > 200 items
    const dupDto = plainToInstance(BulkResolveAttendanceExceptionsDto, {
      ids: [EX_1.toLowerCase(), EX_1.toUpperCase()],
      resolutionStatus: BulkExceptionResolutionStatus.APPROVED,
      note: 'Dup check',
    });
    expect(validateSync(dupDto).length).toBeGreaterThan(0);
    expect(
      bulkResolveAttendanceExceptionsSchema.safeParse(dupDto).success,
    ).toBe(false);

    const overCap = Array.from(
      { length: 201 },
      (_, idx) =>
        `44444444-4444-4444-8444-${String(idx).padStart(12, '0')}`,
    );
    expect(
      bulkResolveAttendanceExceptionsSchema.safeParse({
        ids: overCap,
        resolutionStatus: BulkExceptionResolutionStatus.APPROVED,
        note: 'Too many',
      }).success,
    ).toBe(false);

    // 3. Partial-failure scope isolation for BRANCH manager
    const service = buildServiceStub({
      findAttendanceExceptionScopeTarget: vi.fn(
        async (_t: string, id: string) => {
          if (id === EX_1 || id === EX_3 || id === EX_4) {
            return {
              exceptionId: id,
              status: 'OPEN',
              employeeId: EMP_A,
              userId: 'emp-user-1',
              branchId: BRANCH_A,
              departmentId: 'dept-1',
              managerId: 'emp-mgr',
            };
          }
          return {
            exceptionId: id,
            status: 'OPEN',
            employeeId: 'emp-b',
            userId: 'emp-user-b',
            branchId: BRANCH_B, // foreign branch!
            departmentId: 'dept-2',
            managerId: null,
          };
        },
      ),
      resolveAttendanceException: vi.fn(async (input) => {
        if (input.exceptionId === EX_3) {
          throw new ConflictException(
            'Only OPEN attendance exceptions can be resolved.',
          );
        }
        if (input.exceptionId === EX_4) {
          throw new NotFoundException('Attendance exception not found.');
        }
        return {
          exception: { exceptionId: input.exceptionId, status: 'APPROVED' },
          summary: null,
          auditAction: 'ATTENDANCE_EXCEPTION_APPROVED',
        };
      }),
    });

    const controller = new AttendanceController(service);
    const res = await controller.bulkResolveExceptions(
      TENANT_ID,
      branchMgr,
      {
        ids: [EX_1, EX_2, EX_3, EX_4],
        resolutionStatus: BulkExceptionResolutionStatus.APPROVED,
        note: 'Verified shift logs',
      },
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: 'emp-mgr',
          actorBranchId: BRANCH_A,
        },
      },
    );

    expect(res.total).toBe(4);
    expect(res.succeeded).toBe(1);
    expect(res.failed).toBe(3);
    expect(res.results[0]).toEqual({
      id: EX_1,
      status: BulkItemStatus.SUCCEEDED,
      ok: true,
      errorCode: null,
      message: null,
    });
    expect(res.results[1]).toMatchObject({
      id: EX_2,
      status: BulkItemStatus.FAILED,
      ok: false,
      errorCode: 'FORBIDDEN',
    });
    expect(res.results[2]).toMatchObject({
      id: EX_3,
      status: BulkItemStatus.FAILED,
      ok: false,
      errorCode: 'CONFLICT',
    });
    expect(res.results[3]).toMatchObject({
      id: EX_4,
      status: BulkItemStatus.FAILED,
      ok: false,
      errorCode: 'NOT_FOUND',
    });
    // EX_2 was blocked before resolveAttendanceException was called
    expect(service.resolveAttendanceException).toHaveBeenCalledTimes(3);
    expect(service.resolveAttendanceException).not.toHaveBeenCalledWith(
      expect.objectContaining({ exceptionId: EX_2 }),
    );
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        AttendanceController.prototype.bulkResolveExceptions,
      ),
    ).toEqual({ target: 'attendance:exceptions:write', scope: 'BRANCH' });
  });

  it('fails closed with 400 Export Limit Exceeded when paginated export exceeds 10,000 rows, and isolates FOUR_EYES_VIOLATION in bulk-resolve', async () => {
    let pageCalls = 0;
    const hugePunchesService = buildServiceStub({
      listPunches: vi.fn(async ({ limit }: { limit?: number }) => {
        pageCalls += 1;
        const count = limit ?? 200;
        const items = Array.from({ length: count }, (_, idx) => ({
          punchId: `p-${pageCalls}-${idx}`,
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          branchId: BRANCH_A,
          punchedAt: new Date('2026-12-24T01:00:00.000Z'),
          source: 'PWA' as const,
          fsmState: 'CHECKED_IN' as const,
          geofenceValid: true,
          debounced: false,
          overtimeMinutes: 0,
          nightMinutes2205: 0,
          riskScore: 0,
          clientRequestId: null,
          idempotencyKey: `idem-${pageCalls}-${idx}`,
        }));
        return {
          items,
          pageInfo: {
            nextCursor: `cur-${pageCalls}`,
            hasNextPage: true,
            limit: count,
          },
        };
      }),
      findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue({
        exceptionId: EX_1,
        status: 'OPEN',
        employeeId: EMP_A,
        userId: branchMgr.userId,
        branchId: BRANCH_A,
        departmentId: 'dept-1',
        managerId: null,
      }),
      resolveAttendanceException: vi
        .fn()
        .mockRejectedValue(
          new ForbiddenException(
            'Four-Eyes Segregation of Duties violation: employees cannot resolve their own attendance exceptions.',
          ),
        ),
    });

    const controller = new AttendanceController(hugePunchesService);
    await expect(
      controller.exportPunches(TENANT_ID, tenantAdmin, {}),
    ).rejects.toThrow(BadRequestException);

    const bulkSod = await controller.bulkResolveExceptions(
      TENANT_ID,
      branchMgr,
      {
        ids: [EX_1],
        resolutionStatus: BulkExceptionResolutionStatus.REJECTED,
      },
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: 'emp-mgr',
          actorBranchId: BRANCH_A,
        },
      },
    );
    expect(bulkSod.total).toBe(1);
    expect(bulkSod.succeeded).toBe(0);
    expect(bulkSod.failed).toBe(1);
    expect(bulkSod.results[0].errorCode).toBe('FOUR_EYES_VIOLATION');
  });
});
