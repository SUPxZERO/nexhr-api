import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../../common/decorators';
import type { AttendanceLeaveService } from '../services/attendance-leave.service';
import { SchedulesController } from './schedules.controller';

describe('Wave 4: SchedulesController fail-closed & validation checks', () => {
  const TENANT_ID = '11111111-1111-4111-8111-111111111111';
  const BRANCH_ID = '22222222-2222-4222-8222-222222222222';
  const EMP_ID = '33333333-3333-4333-8333-333333333333';

  function makeController(overrides: Partial<AttendanceLeaveService> = {}) {
    const svc = {
      listShiftTemplates: vi.fn().mockResolvedValue([]),
      createShiftTemplate: vi.fn().mockResolvedValue({ shiftId: 's1' }),
      listDailySchedules: vi.fn().mockResolvedValue([]),
      upsertDailySchedule: vi.fn().mockResolvedValue({ dailySchedId: 'd1' }),
      resolveUserEmployeeScope: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        branchId: BRANCH_ID,
        departmentId: null,
      }),
      findEmployeeScopeTarget: vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: 'u1',
        branchId: BRANCH_ID,
        departmentId: 'd1',
        managerId: null,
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
        employeeId: EMP_ID,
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
        { rbacContext: { effectiveScope: 'BRANCH', actorBranchId: BRANCH_ID } },
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('validates UUID query params, bounds limit to 200, and rejects inverted date bounds', async () => {
    const { controller, svc } = makeController();
    await expect(
      controller.listTemplates(TENANT_ID, branchUser, 'not-a-uuid'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listDailySchedules(TENANT_ID, branchUser, 'bad-emp-id'),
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
      BRANCH_ID,
      undefined,
      undefined,
      undefined,
      '9999',
      { rbacContext: { effectiveScope: 'TENANT' } },
    );
    expect(svc.listShiftTemplates).toHaveBeenCalledWith(
      TENANT_ID,
      BRANCH_ID,
      expect.objectContaining({ limit: 200 }),
    );
  });
});
