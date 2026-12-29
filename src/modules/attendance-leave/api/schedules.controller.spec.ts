import 'reflect-metadata';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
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
import type { ShiftScheduleTemplateRecord } from '../data-access/interfaces/attendance.repository.interface';
import type { AttendanceLeaveService } from '../services/attendance-leave.service';
import {
  BulkDailyScheduleAssignmentDto,
  BulkUpsertDailySchedulesDto,
  bulkUpsertDailySchedulesSchema,
  doesShiftTemplateOverlapStatutoryNightWindow,
} from './dto/attendance-export-bulk.dto';
import { SchedulesController } from './schedules.controller';

const SWAGGER_MODEL_PROPERTIES_ARRAY = 'swagger/apiModelPropertiesArray';
const SWAGGER_MODEL_PROPERTIES = 'swagger/apiModelProperties';

describe('Wave 4: SchedulesController fail-closed, ATT-01/02/04 & Perspective 2 exports/bulk', () => {
  const TENANT_ID = '11111111-1111-4111-8111-111111111111';
  const BRANCH_A = '22222222-2222-4222-8222-222222222221';
  const BRANCH_B = '22222222-2222-4222-8222-222222222222';
  const EMP_A = '33333333-3333-4333-8333-333333333331';
  const EMP_B = '33333333-3333-4333-8333-333333333332';
  const SHIFT_DAY = '55555555-5555-4555-8555-555555555551';
  const SHIFT_NIGHT = '55555555-5555-4555-8555-555555555552';
  const SHIFT_FOREIGN = '55555555-5555-4555-8555-555555555553';
  const SHIFT_MISSING = '55555555-5555-4555-8555-555555555559';

  const dayTemplate: ShiftScheduleTemplateRecord = {
    shiftId: SHIFT_DAY,
    tenantId: TENANT_ID,
    branchId: BRANCH_A,
    shiftName: 'Morning Shift',
    startTime: '05:00',
    endTime: '13:00',
    endDayOffset: 0,
    durationMinutes: 480,
    crossesMidnight: false,
    breakMinutes: 60,
    breakPaid: false,
    graceMinutes: 15,
    roundingMinutes: 5,
    priority: 100,
    weeklyPatternJson: { mon: true },
  };

  const nightTemplate: ShiftScheduleTemplateRecord = {
    shiftId: SHIFT_NIGHT,
    tenantId: TENANT_ID,
    branchId: null, // tenant-wide default template
    shiftName: 'Night Shift Art.144',
    startTime: '22:00',
    endTime: '05:00',
    endDayOffset: 1,
    durationMinutes: 420,
    crossesMidnight: true,
    breakMinutes: 30,
    breakPaid: false,
    graceMinutes: 15,
    roundingMinutes: 5,
    priority: 100,
    weeklyPatternJson: { mon: true },
  };

  const foreignTemplate: ShiftScheduleTemplateRecord = {
    ...dayTemplate,
    shiftId: SHIFT_FOREIGN,
    branchId: BRANCH_B,
    shiftName: 'Branch B Shift',
  };

  function makeController(
    overrides: Partial<
      AttendanceLeaveService & {
        findShiftTemplateById?: (
          tenantId: string,
          shiftId: string,
        ) => Promise<ShiftScheduleTemplateRecord | null>;
      }
    > = {},
  ) {
    const svc = {
      listShiftTemplates: vi
        .fn()
        .mockResolvedValue([dayTemplate, nightTemplate]),
      findShiftTemplateById: vi.fn(async (_t: string, id: string) => {
        if (id === SHIFT_DAY) return dayTemplate;
        if (id === SHIFT_NIGHT) return nightTemplate;
        if (id === SHIFT_FOREIGN) return foreignTemplate;
        return null;
      }),
      createShiftTemplate: vi.fn().mockResolvedValue({ shiftId: SHIFT_DAY }),
      listDailySchedules: vi.fn().mockResolvedValue([]),
      upsertDailySchedule: vi.fn().mockResolvedValue({ dailySchedId: 'd1' }),
      resolveUserEmployeeScope: vi.fn().mockResolvedValue({
        employeeId: EMP_A,
        branchId: BRANCH_A,
        departmentId: 'dept-1',
      }),
      findEmployeeScopeTarget: vi.fn(async (_t: string, empId: string) => {
        if (empId === EMP_A) {
          return {
            employeeId: EMP_A,
            userId: 'u1',
            branchId: BRANCH_A,
            departmentId: 'dept-1',
            managerId: null,
          };
        }
        return {
          employeeId: empId,
          userId: 'u2',
          branchId: BRANCH_B,
          departmentId: 'dept-2',
          managerId: null,
        };
      }),
      ...overrides,
    } as unknown as AttendanceLeaveService;
    return { controller: new SchedulesController(svc), svc };
  }

  const branchUser: AuthenticatedUser = {
    userId: 'u-branch',
    tenantId: TENANT_ID,
    roleKeys: ['BRANCH_MANAGER'],
    email: 'bm@nexhr.test',
  } as AuthenticatedUser;

  const groupUser: AuthenticatedUser = {
    userId: 'u-group',
    tenantId: TENANT_ID,
    roleKeys: ['DEPT_MANAGER'],
    email: 'gm@nexhr.test',
  } as AuthenticatedUser;

  it('rejects POST /schedules/templates and POST /schedules/daily without actor userId', async () => {
    const { controller } = makeController();
    await expect(
      controller.createTemplate(TENANT_ID, undefined, {
        shiftName: 'Morning',
        weeklyPatternJson: {},
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.upsertDailySchedule(TENANT_ID, undefined, {
        employeeId: EMP_A,
        workDate: '2026-12-24T00:00:00.000Z',
        attendanceMode: 'FIXED_SHIFT',
        resolvedShiftSnap: {},
        isNight2205: false,
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects BRANCH-scoped actor creating tenant-wide shift template (branchId omitted)', async () => {
    const { controller } = makeController();
    await expect(
      controller.createTemplate(
        TENANT_ID,
        branchUser,
        {
          shiftName: 'Global Override',
          weeklyPatternJson: {},
        },
        { rbacContext: { effectiveScope: 'BRANCH', actorBranchId: BRANCH_A } },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('ATT-01: GET /schedules/daily forwards enforced branchId/departmentId/managerEmployeeId scope filters when employeeId is omitted', async () => {
    const { controller, svc } = makeController();

    await controller.listDailySchedules(
      TENANT_ID,
      branchUser,
      undefined,
      '2026-12-01',
      '2026-12-31',
      undefined,
      undefined,
      undefined,
      undefined,
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
        },
      },
    );
    expect(svc.listDailySchedules).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        employeeId: undefined,
        branchId: BRANCH_A,
      }),
    );

    await controller.listDailySchedules(
      TENANT_ID,
      groupUser,
      undefined,
      '2026-12-01',
      '2026-12-31',
      undefined,
      undefined,
      undefined,
      undefined,
      {
        rbacContext: {
          effectiveScope: 'GROUP',
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
          actorDepartmentId: 'dept-1',
        },
      },
    );
    expect(svc.listDailySchedules).toHaveBeenLastCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        branchId: BRANCH_A,
        departmentId: 'dept-1',
        managerEmployeeId: EMP_A,
      }),
    );
  });

  it('ATT-02: GET /schedules/templates enforces actor branch scope even when branchId query is omitted', async () => {
    const { controller, svc } = makeController();

    // Omitted branchId for BRANCH actor -> pinned to BRANCH_A (never leaks BRANCH_B)
    await controller.listTemplates(
      TENANT_ID,
      branchUser,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
        },
      },
    );
    expect(svc.listShiftTemplates).toHaveBeenCalledWith(
      TENANT_ID,
      BRANCH_A,
      expect.objectContaining({ includeTenantDefaults: true }),
    );

    // Foreign branchId rejected with 403
    await expect(
      controller.listTemplates(
        TENANT_ID,
        branchUser,
        BRANCH_B,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          rbacContext: {
            effectiveScope: 'BRANCH',
            actorEmployeeId: EMP_A,
            actorBranchId: BRANCH_A,
          },
        },
      ),
    ).rejects.toThrow(ForbiddenException);

    // Actor without assigned branch fails closed with 403
    const { controller: orphanCtrl } = makeController({
      resolveUserEmployeeScope: vi.fn().mockResolvedValue(null),
    });
    await expect(
      orphanCtrl.listTemplates(TENANT_ID, branchUser),
    ).rejects.toThrow(ForbiddenException);
  });

  it('ATT-04: validates UUID query params, strict calendar dates, sortDir, bounds limit to 200, and rejects inverted date bounds', async () => {
    const { controller, svc } = makeController();
    await expect(
      controller.listTemplates(TENANT_ID, branchUser, 'not-a-uuid'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listTemplates(
        TENANT_ID,
        branchUser,
        undefined,
        undefined,
        undefined,
        'sideways',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listTemplates(
        TENANT_ID,
        branchUser,
        undefined,
        undefined,
        undefined,
        undefined,
        '-10',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listDailySchedules(TENANT_ID, branchUser, 'bad-emp-id'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listDailySchedules(
        TENANT_ID,
        branchUser,
        undefined,
        '2026-02-31',
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listDailySchedules(
        TENANT_ID,
        branchUser,
        undefined,
        '2026-12-30',
        '2026-12-01',
      ),
    ).rejects.toThrow(BadRequestException);

    await controller.listTemplates(
      TENANT_ID,
      branchUser,
      BRANCH_A,
      undefined,
      undefined,
      undefined,
      '9999',
      { rbacContext: { effectiveScope: 'TENANT' } },
    );
    expect(svc.listShiftTemplates).toHaveBeenCalledWith(
      TENANT_ID,
      BRANCH_A,
      expect.objectContaining({ limit: 200 }),
    );
  });

  it('Perspective 2: exports shift templates, daily schedules, and daily import template as UTF-8 BOM CWE-1236-safe CSV', async () => {
    const { controller, svc } = makeController({
      listShiftTemplates: vi.fn().mockResolvedValue([
        { ...dayTemplate, shiftName: '=HYPERLINK("evil")' },
        {
          ...dayTemplate,
          shiftId: 'foreign-shift',
          tenantId: '99999999-9999-4999-8999-999999999999',
        },
      ]),
      listDailySchedules: vi.fn().mockResolvedValue([
        {
          dailySchedId: 'ds-1',
          tenantId: TENANT_ID,
          employeeId: EMP_A,
          shiftId: SHIFT_NIGHT,
          workDate: new Date('2026-12-28T00:00:00.000Z'),
          attendanceMode: 'FIXED_SHIFT',
          resolvedShiftSnap: { shiftName: 'Night Shift' },
          isNight2205: true,
          isLocked: false,
        },
      ]),
    });

    const templatesCsv = await controller.exportTemplates(
      TENANT_ID,
      branchUser,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
        },
      },
    );
    expect(templatesCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(templatesCsv).toContain("'=HYPERLINK");
    expect(templatesCsv).not.toContain('foreign-shift');
    expect(svc.listShiftTemplates).toHaveBeenCalledWith(
      TENANT_ID,
      BRANCH_A,
      expect.objectContaining({ forExport: true, includeTenantDefaults: true }),
    );

    const dailyCsv = await controller.exportDailySchedules(
      TENANT_ID,
      branchUser,
      undefined,
      '2026-12-01',
      '2026-12-31',
      undefined,
      undefined,
      undefined,
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
        },
      },
    );
    expect(dailyCsv.startsWith(UTF8_BOM)).toBe(true);
    expect(dailyCsv).toContain('ds-1');
    expect(dailyCsv).toContain('2026-12-28');
    expect(svc.listDailySchedules).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        branchId: BRANCH_A,
        forExport: true,
      }),
    );

    const importTemplateCsv = controller.downloadDailyImportTemplate(TENANT_ID);
    expect(importTemplateCsv.startsWith(UTF8_BOM)).toBe(true);
    const lines = importTemplateCsv.slice(1).split('\r\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe('employeeId,shiftTemplateId,workDate,branchId');

    expect(() => controller.downloadDailyImportTemplate(null)).toThrow(
      ForbiddenException,
    );

    // Verify security headers & permissions on all 3 CSV routes
    for (const methodName of [
      'exportTemplates',
      'exportDailySchedules',
      'downloadDailyImportTemplate',
    ] as const) {
      const headers =
        (Reflect.getMetadata(
          HEADERS_METADATA,
          SchedulesController.prototype[methodName],
        ) as Array<{ name: string; value: string }>) ?? [];
      const headerMap = new Map(headers.map((h) => [h.name, h.value]));
      expect(headerMap.get('Content-Type')).toBe('text/csv; charset=utf-8');
      expect(headerMap.get('Cache-Control')).toBe('no-store');
      expect(headerMap.get('X-Content-Type-Options')).toBe('nosniff');
      expect(headerMap.get('Content-Disposition')).toContain('attachment;');
    }

    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        SchedulesController.prototype.exportTemplates,
      ),
    ).toEqual({ target: 'schedules:templates:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        SchedulesController.prototype.exportDailySchedules,
      ),
    ).toEqual({ target: 'schedules:daily:read', scope: 'SELF' });
    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        SchedulesController.prototype.downloadDailyImportTemplate,
      ),
    ).toEqual({ target: 'schedules:daily:read', scope: 'SELF' });
  });

  it('Perspective 2: POST /schedules/daily/bulk-upsert enforces DTO bounds, Art. 144 22:00-05:00 night detection, and partial-failure scope isolation', async () => {
    // 1. Verify Swagger metadata has zero bare Object types
    for (const DtoClass of [
      BulkDailyScheduleAssignmentDto,
      BulkUpsertDailySchedulesDto,
    ]) {
      const propNames: string[] =
        Reflect.getMetadata(
          SWAGGER_MODEL_PROPERTIES_ARRAY,
          DtoClass.prototype,
        ) ?? [];
      expect(propNames.length).toBeGreaterThan(0);
      for (const rawKey of propNames) {
        const prop = rawKey.replace(/^:/, '');
        const meta = Reflect.getMetadata(
          SWAGGER_MODEL_PROPERTIES,
          DtoClass.prototype,
          prop,
        ) as Record<string, unknown>;
        expect(meta?.type).toBeDefined();
        expect(meta?.type).not.toBe(Object);
      }
    }

    // 2. Art. 144 strict 22:00-05:00 boundary check (05:00-06:00 is daytime)
    expect(doesShiftTemplateOverlapStatutoryNightWindow(dayTemplate)).toBe(false);
    expect(doesShiftTemplateOverlapStatutoryNightWindow(nightTemplate)).toBe(true);
    expect(
      doesShiftTemplateOverlapStatutoryNightWindow({
        startTime: '05:00',
        endTime: '06:00',
        crossesMidnight: false,
        durationMinutes: 60,
        endDayOffset: 0,
      }),
    ).toBe(false);

    // 3. DTO rejects impossible calendar dates, duplicates, and >200 items
    const badDate = plainToInstance(BulkUpsertDailySchedulesDto, {
      assignments: [
        {
          employeeId: EMP_A,
          shiftTemplateId: SHIFT_DAY,
          workDate: '2026-02-31',
        },
      ],
    });
    expect(validateSync(badDate).length).toBeGreaterThan(0);
    expect(bulkUpsertDailySchedulesSchema.safeParse(badDate).success).toBe(
      false,
    );

    expect(
      bulkUpsertDailySchedulesSchema.safeParse({
        assignments: [
          { employeeId: EMP_A, shiftTemplateId: SHIFT_DAY, workDate: '2026-12-28' },
          { employeeId: EMP_A, shiftTemplateId: SHIFT_NIGHT, workDate: '2026-12-28' },
        ],
      }).success,
    ).toBe(false);

    const over200 = Array.from({ length: 201 }, (_, idx) => ({
      employeeId: `33333333-3333-4333-8333-${String(idx).padStart(12, '0')}`,
      shiftTemplateId: SHIFT_DAY,
      workDate: '2026-12-28',
    }));
    expect(
      bulkUpsertDailySchedulesSchema.safeParse({ assignments: over200 })
        .success,
    ).toBe(false);

    // 4. Partial-failure scope & locked-schedule isolation
    const upsertMock = vi.fn(async (input) => {
      if (input.workDate.toISOString().startsWith('2026-12-30')) {
        throw new ConflictException(
          'Cannot modify a locked SavedDailySchedule snapshot.',
        );
      }
      return {
        dailySchedId: 'ok',
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        shiftId: input.shiftId ?? null,
        workDate: input.workDate,
        attendanceMode: input.attendanceMode,
        resolvedShiftSnap: input.resolvedShiftSnap,
        isNight2205: input.isNight2205,
        isLocked: false,
      };
    });

    const { controller } = makeController({
      upsertDailySchedule: upsertMock,
    });

    const res = await controller.bulkUpsertDailySchedules(
      TENANT_ID,
      branchUser,
      {
        assignments: [
          // 0: valid Branch A employee + Branch A morning shift (05:00-13:00 -> isNight2205: false)
          {
            employeeId: EMP_A,
            shiftTemplateId: SHIFT_DAY,
            workDate: '2026-12-28',
            branchId: BRANCH_A,
          },
          // 1: valid Branch A employee + tenant-wide night shift (22:00-05:00 -> isNight2205: true)
          {
            employeeId: EMP_A,
            shiftTemplateId: SHIFT_NIGHT,
            workDate: '2026-12-29',
          },
          // 2: foreign Branch B employee -> FORBIDDEN
          {
            employeeId: EMP_B,
            shiftTemplateId: SHIFT_DAY,
            workDate: '2026-12-28',
          },
          // 3: foreign Branch B shift template -> FORBIDDEN
          {
            employeeId: EMP_A,
            shiftTemplateId: SHIFT_FOREIGN,
            workDate: '2026-12-31',
          },
          // 4: nonexistent template -> SHIFT_TEMPLATE_NOT_FOUND
          {
            employeeId: EMP_A,
            shiftTemplateId: SHIFT_MISSING,
            workDate: '2026-12-27',
          },
          // 5: locked daily schedule -> SCHEDULE_LOCKED
          {
            employeeId: EMP_A,
            shiftTemplateId: SHIFT_DAY,
            workDate: '2026-12-30',
          },
        ],
      },
      {
        rbacContext: {
          effectiveScope: 'BRANCH',
          actorEmployeeId: EMP_A,
          actorBranchId: BRANCH_A,
        },
      },
    );

    expect(res.total).toBe(6);
    expect(res.succeeded).toBe(2);
    expect(res.failed).toBe(4);
    expect(res.results[0].status).toBe(BulkItemStatus.SUCCEEDED);
    expect(res.results[1].status).toBe(BulkItemStatus.SUCCEEDED);
    expect(res.results[2].errorCode).toBe('FORBIDDEN');
    expect(res.results[3].errorCode).toBe('FORBIDDEN');
    expect(res.results[4].errorCode).toBe('SHIFT_TEMPLATE_NOT_FOUND');
    expect(res.results[5].errorCode).toBe('SCHEDULE_LOCKED');

    expect(upsertMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        employeeId: EMP_A,
        shiftId: SHIFT_DAY,
        isNight2205: false,
      }),
    );
    expect(upsertMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        employeeId: EMP_A,
        shiftId: SHIFT_NIGHT,
        isNight2205: true,
      }),
    );

    expect(
      Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        SchedulesController.prototype.bulkUpsertDailySchedules,
      ),
    ).toEqual({ target: 'schedules:daily:write', scope: 'BRANCH' });
  });
});
