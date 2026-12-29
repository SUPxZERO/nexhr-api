import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';

const SWAGGER_MODEL_PROPERTIES_ARRAY = 'swagger/apiModelPropertiesArray';
const SWAGGER_MODEL_PROPERTIES = 'swagger/apiModelProperties';
import { validateSync } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRE_PERMISSION_KEY } from '../../../../common/decorators';
import { ProblemDetailsDto as CanonicalProblemDetailsDto } from '../../../../common/dto/problem-details.dto';
import { AttendanceLeaveService } from '../../services/attendance-leave.service';
import { AttendanceController } from '../attendance.controller';
import { LeaveController } from '../leave.controller';
import { SchedulesController } from '../schedules.controller';
import * as AllAttendanceDtos from './attendance-leave.dto';
import {
  AttendanceExceptionResponseDto,
  BulkDecideLeaveRequestsDto,
  CreateHolidayDto,
  CreateLeaveRequestDto,
  CreateShiftTemplateDto,
  DailyAttendanceSummaryResponseDto,
  ImportHolidaysCsvDto,
  OfflinePunchSyncBatchDto,
  PUNCH_SOURCES,
  ProblemDetailsDto,
  ResolveAttendanceExceptionDto,
  SplitOtPreviewDto,
  bulkDecideLeaveRequestsSchema,
  createHolidaySchema,
  createLeaveRequestSchema,
  createShiftTemplateSchema,
  hasPrototypePollutionKey,
  importHolidaysCsvSchema,
  isValidStrictIsoDate,
  offlinePunchSyncBatchSchema,
  splitOtPreviewSchema,
} from './attendance-leave.dto';

describe('attendance-leave API DTO, OpenAPI 3.1 schema, class-validator & RBAC scope hardening', () => {
  it('uses canonical ProblemDetailsDto without duplicate local declaration', () => {
    expect(ProblemDetailsDto).toBe(CanonicalProblemDetailsDto);
  });

  it('excludes legacy ADMS from REST DTO PUNCH_SOURCES', () => {
    expect((PUNCH_SOURCES as readonly string[]).includes('ADMS')).toBe(false);
    expect(PUNCH_SOURCES).toContain('DEVICE_WS');
    expect(PUNCH_SOURCES).toContain('QR');
    expect(PUNCH_SOURCES).toContain('PWA');
  });

  it('declares @RequirePermission on every route across all 3 controllers (38 routes)', () => {
    const controllers = [
      AttendanceController,
      SchedulesController,
      LeaveController,
    ];
    let routeCount = 0;

    for (const Ctrl of controllers) {
      const proto = Ctrl.prototype as unknown as Record<string, unknown>;
      const methods = Object.getOwnPropertyNames(proto).filter(
        (name) => name !== 'constructor' && typeof proto[name] === 'function',
      );
      for (const method of methods) {
        const perm = Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          proto[method] as object,
        );
        expect(
          perm,
          `${Ctrl.name}.${method} missing @RequirePermission`,
        ).toBeTruthy();
        routeCount += 1;
      }
    }

    expect(routeCount).toBe(38);

    const qrPerm = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      AttendanceController.prototype.getQrToken,
    );
    expect(qrPerm).toEqual({
      target: 'attendance:qr:issue',
      scope: 'BRANCH',
    });

    const resolvePerm = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      AttendanceController.prototype.resolveException,
    );
    expect(resolvePerm).toEqual({
      target: 'attendance:exceptions:write',
      scope: 'BRANCH',
    });

    const cancelPerm = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      LeaveController.prototype.cancelLeaveRequest,
    );
    expect(cancelPerm).toEqual({
      target: 'leave:requests:write',
      scope: 'SELF',
    });
  });

  it('emits 0 bare type: object properties across all AttendanceLeave DTO classes and includes employee names on summaries & exceptions', () => {
    const dtoClasses = Object.entries(AllAttendanceDtos).filter(
      ([name, val]) =>
        typeof val === 'function' &&
        name.endsWith('Dto') &&
        name !== 'ProblemDetailsDto' &&
        name !== 'ProblemDetailsErrorDto',
    ) as Array<[string, { prototype: object }]>;

    expect(dtoClasses.length).toBeGreaterThanOrEqual(20);

    const bareObjectFields: string[] = [];
    for (const [className, DtoClass] of dtoClasses) {
      const propNames: string[] =
        Reflect.getMetadata(
          SWAGGER_MODEL_PROPERTIES_ARRAY,
          DtoClass.prototype,
        ) ?? [];

      expect(
        propNames.length,
        `${className} should declare @ApiProperty/@ApiPropertyOptional metadata`,
      ).toBeGreaterThan(0);

      for (const rawKey of propNames) {
        const propName = rawKey.replace(/^:/, '');
        const meta = Reflect.getMetadata(
          SWAGGER_MODEL_PROPERTIES,
          DtoClass.prototype,
          propName,
        ) as Record<string, unknown> | undefined;

        expect(meta, `${className}.${propName} missing Swagger metadata`).toBeDefined();

        // Bare Object check: neither type: Object without additionalProperties nor implicit Object design:type
        if (
          (meta?.type === Object || meta?.type === 'object') &&
          !meta?.additionalProperties &&
          !meta?.properties
        ) {
          bareObjectFields.push(`${className}.${propName}`);
        }
        if (meta?.type === undefined) {
          bareObjectFields.push(`${className}.${propName}(undefined-type)`);
        }
      }
    }

    expect(bareObjectFields).toEqual([]);

    const summaryFields: string[] =
      Reflect.getMetadata(
        SWAGGER_MODEL_PROPERTIES_ARRAY,
        DailyAttendanceSummaryResponseDto.prototype,
      ) ?? [];
    expect(summaryFields).toContain(':employeeCode');
    expect(summaryFields).toContain(':fullNameEn');
    expect(summaryFields).toContain(':fullNameKh');

    const exceptionFields: string[] =
      Reflect.getMetadata(
        SWAGGER_MODEL_PROPERTIES_ARRAY,
        AttendanceExceptionResponseDto.prototype,
      ) ?? [];
    expect(exceptionFields).toContain(':employeeCode');
    expect(exceptionFields).toContain(':fullNameEn');
    expect(exceptionFields).toContain(':fullNameKh');
  });

  it('enforces 48h (2880m) SplitOtPreviewDto cap in both class-validator and Zod', () => {
    const valid = plainToInstance(SplitOtPreviewDto, {
      shiftStartAt: '2026-12-23T00:00:00.000Z',
      shiftEndAt: '2026-12-25T00:00:00.000Z', // exact 48h = 2880m
      scheduledMinutes: 480,
    });
    expect(validateSync(valid)).toHaveLength(0);
    expect(splitOtPreviewSchema.safeParse(valid).success).toBe(true);

    const multiCenturyDoS = plainToInstance(SplitOtPreviewDto, {
      shiftStartAt: '2026-12-23T00:00:00.000Z',
      shiftEndAt: '2426-12-23T00:00:00.000Z',
      scheduledMinutes: 480,
    });
    expect(validateSync(multiCenturyDoS).length).toBeGreaterThan(0);
    expect(splitOtPreviewSchema.safeParse(multiCenturyDoS).success).toBe(false);

    const over48h = plainToInstance(SplitOtPreviewDto, {
      shiftStartAt: '2026-12-23T00:00:00.000Z',
      shiftEndAt: '2026-12-25T00:01:00.000Z', // 2881m
      scheduledMinutes: 480,
    });
    expect(validateSync(over48h).length).toBeGreaterThan(0);
    expect(splitOtPreviewSchema.safeParse(over48h).success).toBe(false);
  });

  it('enforces @ArrayMaxSize(200) on OfflinePunchSyncBatchDto', () => {
    const makeItem = (idx: number) => ({
      employeeId: '00000000-0000-4000-8000-000000000001',
      branchId: '00000000-0000-4000-8000-000000000002',
      punchedAt: '2026-12-24T01:00:00.000Z',
      source: 'PWA' as const,
      clientRequestId: `req-${idx}`,
    });

    const tooMany = plainToInstance(OfflinePunchSyncBatchDto, {
      punches: Array.from({ length: 201 }, (_, i) => makeItem(i)),
    });
    expect(validateSync(tooMany).length).toBeGreaterThan(0);
    expect(offlinePunchSyncBatchSchema.safeParse(tooMany).success).toBe(false);

    const atLimit = plainToInstance(OfflinePunchSyncBatchDto, {
      punches: Array.from({ length: 200 }, (_, i) => makeItem(i)),
    });
    expect(validateSync(atLimit)).toHaveLength(0);
    expect(offlinePunchSyncBatchSchema.safeParse(atLimit).success).toBe(true);
  });

  it('enforces totalDays > 0 and endDate >= startDate on CreateLeaveRequestDto and validates ResolveAttendanceExceptionDto', () => {
    const negativeDays = plainToInstance(CreateLeaveRequestDto, {
      employeeId: '00000000-0000-4000-8000-000000000001',
      leaveType: 'AL',
      startDate: '2026-12-25T00:00:00.000Z',
      endDate: '2026-12-26T00:00:00.000Z',
      totalDays: '-5',
    });
    expect(validateSync(negativeDays).length).toBeGreaterThan(0);
    expect(createLeaveRequestSchema.safeParse(negativeDays).success).toBe(
      false,
    );

    const zeroDays = plainToInstance(CreateLeaveRequestDto, {
      employeeId: '00000000-0000-4000-8000-000000000001',
      leaveType: 'AL',
      startDate: '2026-12-25T00:00:00.000Z',
      endDate: '2026-12-25T00:00:00.000Z',
      totalDays: '0.00',
    });
    expect(validateSync(zeroDays).length).toBeGreaterThan(0);
    expect(createLeaveRequestSchema.safeParse(zeroDays).success).toBe(false);

    const invertedDates = plainToInstance(CreateLeaveRequestDto, {
      employeeId: '00000000-0000-4000-8000-000000000001',
      leaveType: 'AL',
      startDate: '2026-12-27T00:00:00.000Z',
      endDate: '2026-12-25T00:00:00.000Z',
      totalDays: '1.00',
    });
    expect(validateSync(invertedDates).length).toBeGreaterThan(0);
    expect(createLeaveRequestSchema.safeParse(invertedDates).success).toBe(
      false,
    );

    const validHalfDay = plainToInstance(CreateLeaveRequestDto, {
      employeeId: '00000000-0000-4000-8000-000000000001',
      leaveType: 'AL',
      startDate: '2026-12-25T00:00:00.000Z',
      endDate: '2026-12-25T12:00:00.000Z',
      totalDays: '0.50',
    });
    expect(validateSync(validHalfDay)).toHaveLength(0);
    expect(createLeaveRequestSchema.safeParse(validHalfDay).success).toBe(true);

    const invalidResolve = plainToInstance(ResolveAttendanceExceptionDto, {
      action: 'IGNORE',
      resolutionNote: '',
    });
    expect(validateSync(invalidResolve).length).toBeGreaterThan(0);
  });

  it('enforces BRANCH and GROUP scope in LeaveController on list, approve, reject, and cancel', async () => {
    const LV_BRANCH_B = '44444444-4444-4444-8444-444444444401';
    const LV_OTHER_DEPT = '44444444-4444-4444-8444-444444444402';
    const LV_SELF_PENDING = '44444444-4444-4444-8444-444444444403';
    const LV_SELF_APPROVED = '44444444-4444-4444-8444-444444444404';

    const mockService = {
      resolveUserEmployeeScope: vi.fn().mockResolvedValue({
        employeeId: 'mgr-emp-1',
        branchId: 'branch-A',
        departmentId: 'dept-1',
      }),
      findLeaveRequestScopeTarget: vi.fn().mockResolvedValue({
        leaveId: LV_BRANCH_B,
        status: 'PENDING',
        employeeId: 'emp-branch-b',
        userId: 'user-b',
        branchId: 'branch-B',
        departmentId: 'dept-2',
        managerId: null,
        requesterId: 'user-b',
      }),
      listLeaveRequests: vi.fn().mockResolvedValue({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
      }),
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
      approveLeaveRequest: vi.fn(),
      rejectLeaveRequest: vi.fn(),
      cancelLeaveRequest: vi.fn().mockResolvedValue({
        leave: { leaveId: LV_SELF_PENDING, status: 'CANCELLED' },
        refundedRemainingDays: null,
        auditAction: 'LEAVE_REQUEST_CANCELLED',
      }),
      calculateNightAndSplitOt: vi.fn(),
    } as unknown as AttendanceLeaveService;

    const leaveCtrl = new LeaveController(mockService);
    const branchManagerUser = {
      userId: 'mgr-user-1',
      tenantId: 'tenant-1',
      email: 'mgr@jl.kh',
      roleKeys: ['BRANCH_MANAGER'],
      tokenVersion: 1,
      sessionId: 'sess-mgr-1',
    };

    // List enforces branchId='branch-A' and forwards legacy fromDate/toDate aliases
    await leaveCtrl.listLeaveRequests('tenant-1', branchManagerUser, {
      fromDate: '2026-12-01',
      toDate: '2026-12-31',
      includeFacets: 'true',
      limit: '10',
    });
    expect(mockService.listLeaveRequests).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        branchId: 'branch-A',
        dateFrom: new Date('2026-12-01T00:00:00.000Z'),
        dateTo: new Date('2026-12-31T23:59:59.999Z'),
        includeFacets: true,
        limit: 10,
      }),
    );

    // Branch A manager blocked from approving or rejecting Branch B leave
    await expect(
      leaveCtrl.approveLeaveRequest(
        'tenant-1',
        branchManagerUser,
        LV_BRANCH_B,
        { comment: 'ok' },
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      leaveCtrl.rejectLeaveRequest(
        'tenant-1',
        branchManagerUser,
        LV_BRANCH_B,
        { comment: 'no' },
      ),
    ).rejects.toThrow(ForbiddenException);

    // GROUP manager blocked when target employee is in another department and not a direct report
    const groupLeadUser = {
      userId: 'lead-user-1',
      tenantId: 'tenant-1',
      email: 'lead@jl.kh',
      roleKeys: ['TEAM_LEAD'],
      tokenVersion: 1,
      sessionId: 'sess-lead-1',
    };
    (mockService.findLeaveRequestScopeTarget as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      leaveId: LV_OTHER_DEPT,
      status: 'PENDING',
      employeeId: 'emp-other-dept',
      userId: 'user-c',
      branchId: 'branch-A',
      departmentId: 'dept-99',
      managerId: 'someone-else',
      requesterId: 'user-c',
    });

    await expect(
      leaveCtrl.approveLeaveRequest(
        'tenant-1',
        groupLeadUser,
        LV_OTHER_DEPT,
        {},
        { rbacContext: { effectiveScope: 'GROUP' } },
      ),
    ).rejects.toThrow(ForbiddenException);

    // Employee can self-cancel PENDING leave, but cannot self-cancel APPROVED leave
    const selfUser = {
      userId: 'emp-user-1',
      tenantId: 'tenant-1',
      email: 'emp@jl.kh',
      roleKeys: ['EMPLOYEE'],
      tokenVersion: 1,
      sessionId: 'sess-emp-1',
    };
    (mockService.resolveUserEmployeeScope as ReturnType<typeof vi.fn>).mockResolvedValue({
      employeeId: 'emp-1',
      branchId: 'branch-A',
      departmentId: 'dept-1',
    });
    (mockService.findLeaveRequestScopeTarget as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      leaveId: LV_SELF_PENDING,
      status: 'PENDING',
      employeeId: 'emp-1',
      userId: 'emp-user-1',
      branchId: 'branch-A',
      departmentId: 'dept-1',
      managerId: null,
      requesterId: 'emp-user-1',
    });

    const cancelRes = await leaveCtrl.cancelLeaveRequest(
      'tenant-1',
      selfUser,
      LV_SELF_PENDING,
      { reason: 'Changed plans' },
    );
    expect(cancelRes.auditAction).toBe('LEAVE_REQUEST_CANCELLED');

    (mockService.findLeaveRequestScopeTarget as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      leaveId: LV_SELF_APPROVED,
      status: 'APPROVED',
      employeeId: 'emp-1',
      userId: 'emp-user-1',
      branchId: 'branch-A',
      departmentId: 'dept-1',
      managerId: null,
      requesterId: 'emp-user-1',
    });
    await expect(
      leaveCtrl.cancelLeaveRequest('tenant-1', selfUser, LV_SELF_APPROVED, {
        reason: 'Try self-refund',
      }),
    ).rejects.toThrow(ForbiddenException);

    // AttendanceController previewSplitOt rejects >48h payloads with 400 BadRequestException
    const attCtrl = new AttendanceController(mockService);
    expect(() =>
      attCtrl.previewSplitOt('tenant-1', branchManagerUser, {
        shiftStartAt: '2026-12-23T00:00:00.000Z',
        shiftEndAt: '2030-12-23T00:00:00.000Z',
        scheduledMinutes: 480,
      }),
    ).toThrow(BadRequestException);

    // AttendanceController forwards legacy aliases & bilingual q to ListEnvelope service methods
    await attCtrl.listPunches('tenant-1', branchManagerUser, {
      fromDate: '2026-12-01',
      toDate: '2026-12-02',
      q: '  សុភា\u200B  ',
      includeFacets: 'true',
    });
    expect(mockService.listPunches).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 'tenant-1',
        branchId: 'branch-A',
        q: 'សុភា',
        dateFrom: new Date('2026-12-01T00:00:00.000Z'),
        dateTo: new Date('2026-12-02T23:59:59.999Z'),
        includeFacets: true,
      }),
    );
  });

  it('rejects impossible ISO calendar dates (e.g. 2026-02-31) in both Zod and class-validator', () => {
    expect(isValidStrictIsoDate('2026-02-31')).toBe(false);
    expect(isValidStrictIsoDate('2026-02-29')).toBe(false);
    expect(isValidStrictIsoDate('2024-02-29')).toBe(true);
    expect(isValidStrictIsoDate('2026-04-31T00:00:00.000Z')).toBe(false);
    expect(isValidStrictIsoDate('2026-12-25T24:00:00.000Z')).toBe(false);
    expect(isValidStrictIsoDate('2026-12-25T00:00:00.000Z')).toBe(true);

    const invalidHoliday = plainToInstance(CreateHolidayDto, {
      officialKhDate: '2026-02-31',
      holidayNameKh: 'តេស្ត',
      holidayNameEn: 'Test',
    });
    expect(validateSync(invalidHoliday).length).toBeGreaterThan(0);
    expect(createHolidaySchema.safeParse(invalidHoliday).success).toBe(false);

    const invalidLeave = plainToInstance(CreateLeaveRequestDto, {
      employeeId: '00000000-0000-4000-8000-000000000001',
      leaveType: 'AL',
      startDate: '2026-02-31T00:00:00.000Z',
      endDate: '2026-03-01T00:00:00.000Z',
      totalDays: '1.00',
    });
    expect(validateSync(invalidLeave).length).toBeGreaterThan(0);
    expect(createLeaveRequestSchema.safeParse(invalidLeave).success).toBe(false);
  });

  it('rejects prototype-pollution keys on JSON object DTO fields', () => {
    const poisoned = JSON.parse('{"__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >;
    expect(hasPrototypePollutionKey(poisoned)).toBe(true);
    expect(hasPrototypePollutionKey({ mon: true, tue: false })).toBe(false);

    const badShift = Object.assign(new CreateShiftTemplateDto(), {
      shiftName: 'Night',
      weeklyPatternJson: poisoned,
    });
    expect(validateSync(badShift).length).toBeGreaterThan(0);
    expect(
      createShiftTemplateSchema.safeParse({
        shiftName: 'Night',
        weeklyPatternJson: poisoned,
      }).success,
    ).toBe(false);
  });

  it('validates year, UUID, status, and yearsOfService query parameters in LeaveController', async () => {
    const mockService = {
      getHolidayCalendar: vi.fn().mockResolvedValue([]),
      listLeaveBalances: vi.fn().mockResolvedValue([]),
      listLeaveRequests: vi.fn().mockResolvedValue({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
      }),
      estimateAnnualLeaveEntitlement: vi.fn().mockReturnValue({}),
      resolveUserEmployeeScope: vi.fn(),
    } as unknown as AttendanceLeaveService;
    const ctrl = new LeaveController(mockService);
    const tenantAdmin = {
      userId: 'admin-1',
      tenantId: 'tenant-1',
      email: 'admin@jl.kh',
      roleKeys: ['HR_ADMIN'],
      tokenVersion: 1,
      sessionId: 'sess-1',
    };

    expect(() => ctrl.getHolidayCalendar('tenant-1', 'abc')).toThrow(
      BadRequestException,
    );
    expect(() => ctrl.getHolidayCalendar('tenant-1', '9999')).toThrow(
      BadRequestException,
    );
    await expect(
      ctrl.listLeaveBalances('tenant-1', tenantAdmin, 'not-a-uuid'),
    ).rejects.toThrow(BadRequestException);
    await expect(
      ctrl.listLeaveRequests('tenant-1', tenantAdmin, {
        status: 'BOGUS_STATUS',
      }),
    ).rejects.toThrow(BadRequestException);
    expect(() => ctrl.estimateLeaveEntitlement('-2')).toThrow(
      BadRequestException,
    );
    expect(() => ctrl.estimateLeaveEntitlement('NaN')).toThrow(
      BadRequestException,
    );
  });

  it('validates ImportHolidaysCsvDto (.xlsx fileBase64 + legacy csvText) and BulkDecideLeaveRequestsDto bounds and case-insensitive UUID uniqueness', () => {
    const validImport = plainToInstance(ImportHolidaysCsvDto, {
      csvText:
        'officialKhDate,holidayNameKh,holidayNameEn\n2026-04-14,ចូលឆ្នាំ,Khmer New Year',
      dryRun: true,
    });
    expect(validateSync(validImport)).toHaveLength(0);
    expect(importHolidaysCsvSchema.safeParse(validImport).success).toBe(true);

    const validXlsxImport = plainToInstance(ImportHolidaysCsvDto, {
      fileBase64: Buffer.from('PK\x03\x04mock', 'binary').toString('base64'),
      fileName: 'nexhr-holidays-import-template.xlsx',
      dryRun: true,
    });
    expect(validateSync(validXlsxImport)).toHaveLength(0);
    expect(importHolidaysCsvSchema.safeParse(validXlsxImport).success).toBe(
      true,
    );

    const emptyPayload = plainToInstance(ImportHolidaysCsvDto, {
      dryRun: true,
    });
    expect(validateSync(emptyPayload).length).toBeGreaterThan(0);
    expect(importHolidaysCsvSchema.safeParse(emptyPayload).success).toBe(false);

    const blankBase64 = plainToInstance(ImportHolidaysCsvDto, {
      fileBase64: '   ',
      fileName: 'holidays.xlsx',
    });
    expect(validateSync(blankBase64).length).toBeGreaterThan(0);
    expect(importHolidaysCsvSchema.safeParse(blankBase64).success).toBe(false);

    const emptyImport = plainToInstance(ImportHolidaysCsvDto, { csvText: '' });
    expect(validateSync(emptyImport).length).toBeGreaterThan(0);
    expect(importHolidaysCsvSchema.safeParse(emptyImport).success).toBe(false);

    const uuidA = '44444444-4444-4444-8444-444444444441';
    const dupCaseBulk = plainToInstance(BulkDecideLeaveRequestsDto, {
      ids: [uuidA.toLowerCase(), uuidA.toUpperCase()],
      decision: 'APPROVE',
    });
    expect(validateSync(dupCaseBulk).length).toBeGreaterThan(0);
    expect(bulkDecideLeaveRequestsSchema.safeParse(dupCaseBulk).success).toBe(
      false,
    );

    const tooManyBulk = plainToInstance(BulkDecideLeaveRequestsDto, {
      ids: Array.from(
        { length: 201 },
        (_, i) =>
          `44444444-4444-4444-8444-${String(i + 1).padStart(12, '0')}`,
      ),
      decision: 'REJECT',
    });
    expect(validateSync(tooManyBulk).length).toBeGreaterThan(0);
    expect(bulkDecideLeaveRequestsSchema.safeParse(tooManyBulk).success).toBe(
      false,
    );

    const allSevenRestDays = plainToInstance(CreateHolidayDto, {
      officialKhDate: '2026-04-14',
      holidayNameKh: 'តេស្ត',
      holidayNameEn: 'Test',
      weekendRestDayIndexes: [0, 1, 2, 3, 4, 5, 6],
    });
    expect(validateSync(allSevenRestDays).length).toBeGreaterThan(0);
    expect(createHolidaySchema.safeParse(allSevenRestDays).success).toBe(false);
  });
});
