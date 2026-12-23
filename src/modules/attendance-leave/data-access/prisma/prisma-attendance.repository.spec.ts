import { describe, expect, it, vi } from 'vitest';
import { PrismaAttendanceRepository } from './prisma-attendance.repository';

describe('PrismaAttendanceRepository SQL invariants (GiST, leave_balances, PostGIS, Four-Eyes)', () => {
  function createMockTenantPrisma(queryRawImpl: ReturnType<typeof vi.fn>) {
    const tx = {
      $queryRaw: queryRawImpl,
      leaveRequest: {
        findFirst: vi.fn(),
        update: vi.fn(),
      },
      employee: {
        findFirst: vi.fn(),
      },
      leaveType: {
        findUnique: vi.fn(),
      },
      wormAuditLog: {
        create: vi.fn(),
      },
    };
    return {
      tx,
      tenantPrisma: {
        runInTenantTransaction: vi.fn(
          async (cb: (t: unknown) => Promise<unknown>) => cb(tx),
        ),
      },
    };
  }

  it('uses inclusive [] tstzrange bound in GiST overlap query', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        leave_id: 'leave-1',
        leave_type: 'AL',
        start_date: '2026-12-25T00:00:00.000Z',
        end_date: '2026-12-26T00:00:00.000Z',
        status: 'APPROVED',
      },
    ]);
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const rows = await repo.findOverlappingLeaveGiST({
      tenantId: '00000000-0000-0000-0000-000000000001',
      employeeId: '00000000-0000-0000-0000-000000000002',
      startDate: new Date('2026-12-26T00:00:00.000Z'),
      endDate: new Date('2026-12-27T00:00:00.000Z'),
    });

    expect(rows).toHaveLength(1);
    const sqlText = (queryRaw.mock.calls[0][0] as TemplateStringsArray).join(
      ' ',
    );
    expect(sqlText).toContain("'[]'");
    expect(sqlText).not.toContain("'[)'");
  });

  it('computes remaining leave inline without referencing nonexistent remaining_days column in SET/WHERE', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        balance_id: 'bal-1',
        employee_id: 'emp-1',
        leave_type_id: 'lt-1',
        year: 2026,
        remaining_days: '16.00',
      },
    ]);
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const result = await repo.deductLeaveBalanceAtomic({
      tenantId: '00000000-0000-0000-0000-000000000001',
      employeeId: '00000000-0000-0000-0000-000000000002',
      leaveTypeId: '00000000-0000-0000-0000-000000000003',
      year: 2026,
      daysToDeduct: '2',
    });

    expect(result.remainingDays).toBe('16.00');
    const sqlText = (queryRaw.mock.calls[0][0] as TemplateStringsArray).join(
      ' ',
    );
    expect(sqlText).toContain(
      'opening_days + accrued_days + carried_days - used_days',
    );
    expect(sqlText).not.toContain('remaining_days =');
    expect(sqlText).not.toContain('remaining_days >=');
  });

  it('executes PostGIS ST_DWithin geofence query against branches.center_point', async () => {
    const queryRaw = vi.fn().mockResolvedValue([
      {
        branch_id: 'br-1',
        radius_meters: 150,
        distance_meters: 42.345,
        within_geofence: true,
      },
    ]);
    const { tenantPrisma } = createMockTenantPrisma(queryRaw);
    const repo = new PrismaAttendanceRepository(tenantPrisma as never);

    const res = await repo.checkBranchGeofencePostgis({
      tenantId: '00000000-0000-0000-0000-000000000001',
      branchId: '00000000-0000-0000-0000-000000000009',
      latitude: 11.5564,
      longitude: 104.9282,
    });

    expect(res?.withinGeofence).toBe(true);
    expect(res?.distanceMeters).toBe(42.35);
    const sqlText = (queryRaw.mock.calls[0][0] as TemplateStringsArray).join(
      ' ',
    );
    expect(sqlText).toContain('ST_DWithin');
    expect(sqlText).toContain('center_point');
  });

  it('rejects self-approval under Four-Eyes Segregation of Duties', async () => {
    const queryRaw = vi.fn();
    const { tenantPrisma, tx } = createMockTenantPrisma(queryRaw);
    tx.leaveRequest.findFirst.mockResolvedValue({
      leaveId: 'lv-1',
      tenantId: 't-1',
      employeeId: 'emp-1',
      status: 'PENDING',
      startDate: '2026-12-25T00:00:00.000Z',
      endDate: '2026-12-26T00:00:00.000Z',
      totalDays: '2',
    });
    tx.employee.findFirst.mockResolvedValue({ userId: 'user-self' });

    const repo = new PrismaAttendanceRepository(tenantPrisma as never);
    await expect(
      repo.approveLeaveRequestAtomic({
        tenantId: 't-1',
        leaveId: 'lv-1',
        approverUserId: 'user-self',
      }),
    ).rejects.toThrow('FOUR_EYES_VIOLATION');
  });
});
