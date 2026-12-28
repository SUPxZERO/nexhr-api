import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../../common/decorators';
import type { AttendanceLeaveService } from '../services/attendance-leave.service';
import { AttendanceController } from './attendance.controller';
import {
  enforceBranchScope,
  enforceEmployeeReadScope,
  enforceEmployeeWriteScope,
  enforceExceptionResolutionScope,
  inferRoleScopeTier,
} from './attendance-scope.util';

function buildServiceStub(
  overrides: Partial<Record<keyof AttendanceLeaveService, unknown>> = {},
) {
  return {
    resolveUserEmployeeScope: vi.fn().mockResolvedValue({
      employeeId: 'emp-mgr',
      branchId: 'branch-a',
      departmentId: 'dept-1',
    }),
    findEmployeeScopeTarget: vi.fn().mockResolvedValue(null),
    findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue(null),
    findLeaveRequestScopeTarget: vi.fn().mockResolvedValue(null),
    calculateNightAndSplitOt: vi.fn().mockReturnValue({}),
    generateBranchQrToken: vi.fn().mockReturnValue({ token: '123456' }),
    ...overrides,
  } as unknown as AttendanceLeaveService;
}

describe('W4 attendance-scope.util.ts & AttendanceController: fail-closed RBAC/IDOR', () => {
  const branchMgr: AuthenticatedUser = {
    userId: 'user-mgr',
    email: 'mgr@nexhr.test',
    tenantId: 't1',
    roleKeys: ['BRANCH_MANAGER'],
    tokenVersion: 1,
    sessionId: 'sess-1',
  };

  it('fails closed (SELF / 403) when user is undefined', async () => {
    const service = buildServiceStub();
    expect(inferRoleScopeTier(undefined)).toBe('SELF');

    await expect(
      enforceEmployeeReadScope(service, 't1', undefined),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      enforceEmployeeWriteScope(service, 't1', undefined, 'e1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      enforceBranchScope(service, 't1', undefined, 'b1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      enforceExceptionResolutionScope(service, 't1', undefined, 'ex-1'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks BRANCH manager IDOR when target employee is null/unresolvable on write', async () => {
    const service = buildServiceStub({
      findEmployeeScopeTarget: vi.fn().mockResolvedValue(null),
    });

    await expect(
      enforceEmployeeWriteScope(service, 't1', branchMgr, 'emp-unknown'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks BRANCH manager IDOR when resolving an exception with null or foreign branchId', async () => {
    const service = buildServiceStub({
      findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue({
        exceptionId: 'ex-1',
        employeeId: 'emp-other',
        branchId: null,
        departmentId: 'dept-2',
        managerId: null,
      }),
    });

    await expect(
      enforceExceptionResolutionScope(service, 't1', branchMgr, 'ex-1'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('blocks GROUP manager IDOR when resolving an exception from another branch', async () => {
    const groupMgr: AuthenticatedUser = {
      userId: 'user-grp',
      email: 'grp@nexhr.test',
      tenantId: 't1',
      roleKeys: ['DEPT_MANAGER'],
      tokenVersion: 1,
      sessionId: 'sess-2',
    };
    const service = buildServiceStub({
      findAttendanceExceptionScopeTarget: vi.fn().mockResolvedValue({
        exceptionId: 'ex-2',
        employeeId: 'emp-other',
        branchId: 'branch-b',
        departmentId: 'dept-1',
        managerId: 'emp-mgr',
      }),
    });

    await expect(
      enforceExceptionResolutionScope(service, 't1', groupMgr, 'ex-2'),
    ).rejects.toThrow(ForbiddenException);
  });

  it('requires tenant & actor on split-ot preview and rejects whitespace/colon branchId on qr-token', async () => {
    const controller = new AttendanceController(buildServiceStub());
    expect(() =>
      controller.previewSplitOt(null, branchMgr, {
        shiftStartAt: '2026-12-28T01:00:00.000Z',
        shiftEndAt: '2026-12-28T09:00:00.000Z',
        scheduledMinutes: 480,
      }),
    ).toThrow(ForbiddenException);

    expect(() =>
      controller.previewSplitOt('t1', undefined, {
        shiftStartAt: '2026-12-28T01:00:00.000Z',
        shiftEndAt: '2026-12-28T09:00:00.000Z',
        scheduledMinutes: 480,
      }),
    ).toThrow(ForbiddenException);

    await expect(
      controller.getQrToken('t1', branchMgr, '   '),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.getQrToken('t1', branchMgr, 'branch:injected'),
    ).rejects.toThrow(BadRequestException);
  });
});
