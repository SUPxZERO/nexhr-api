import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import { PrismaApprovalsRepository } from './prisma-approvals.repository';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const HR_USER_ID = '22222222-2222-4222-8222-222222222222';
const LEAVE_ID_JL002 = '33333333-3333-4333-8333-333333333332';
const LEAVE_ID_JL003 = '33333333-3333-4333-8333-333333333333';
const WORKFLOW_ID_JL002 = '44444444-4444-4444-8444-444444444432';
const WORKFLOW_ID_JL003 = '44444444-4444-4444-8444-444444444433';

function makeSeededLeaveWorkflowRow(workflowId: string, leaveId: string) {
  const now = new Date('2026-12-08T09:00:00.000Z');
  return {
    workflowId,
    tenantId: TENANT_ID,
    snapshotId: null,
    changeRequestId: null,
    actionKey: 'leave.requests.create',
    policyId: null,
    policyVersion: 1,
    requesterId: HR_USER_ID,
    subjectUserId: null,
    branchId: null,
    departmentId: null,
    approverId: null,
    delegatedFromId: null,
    targetEntityType: 'LeaveRequest',
    targetEntityId: leaveId,
    targetVersion: 1,
    payloadHash: 'a'.repeat(64),
    currentStage: 1,
    totalStages: 1,
    revisionTargetStage: null,
    soloOwnerOverride: false,
    stepsSnapshot: null,
    decision: 'PENDING',
    dueAt: now,
    escalateAt: null,
    decidedAt: null,
    comment: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe('PrismaApprovalsRepository.listTenantWorkflowsForInbox (DEF-M08-006)', () => {
  it('traverses LeaveRequest -> Employee (employeeCode/fullNameEn/fullNameKh) so q="JL-002" matches seeded leave workflows with null subjectUserId', async () => {
    const employeeFindMany = vi.fn().mockResolvedValue([]);
    const userAccountFindMany = vi.fn().mockResolvedValue([]);
    const leaveRequestFindMany = vi
      .fn()
      .mockResolvedValue([{ leaveId: LEAVE_ID_JL002 }]);
    const workflowFindMany = vi
      .fn()
      .mockResolvedValue([
        makeSeededLeaveWorkflowRow(WORKFLOW_ID_JL002, LEAVE_ID_JL002),
      ]);

    const tx = {
      employee: { findMany: employeeFindMany },
      userAccount: { findMany: userAccountFindMany },
      leaveRequest: { findMany: leaveRequestFindMany },
      approvalWorkflowInstance: { findMany: workflowFindMany },
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaApprovalsRepository(tenantPrisma);
    const result = await repo.listTenantWorkflowsForInbox(TENANT_ID, {
      q: 'JL-002',
    });

    expect(leaveRequestFindMany).toHaveBeenCalledWith({
      where: {
        tenantId: TENANT_ID,
        employee: {
          is: {
            tenantId: TENANT_ID,
            OR: [
              { employeeCode: { contains: 'JL-002', mode: 'insensitive' } },
              { fullNameEn: { contains: 'JL-002', mode: 'insensitive' } },
              { fullNameKh: { contains: 'JL-002', mode: 'insensitive' } },
            ],
          },
        },
      },
      select: { leaveId: true },
      take: 200,
    });

    expect(workflowFindMany).toHaveBeenCalledTimes(1);
    const wfWhere = workflowFindMany.mock.calls[0]?.[0]?.where as {
      tenantId: string;
      AND?: Array<{ OR?: Array<Record<string, unknown>> }>;
    };
    expect(wfWhere.tenantId).toBe(TENANT_ID);
    const qOr = wfWhere.AND?.[0]?.OR ?? [];
    expect(qOr).toContainEqual({
      targetEntityType: 'LeaveRequest',
      targetEntityId: { in: [LEAVE_ID_JL002] },
    });

    expect(result).toHaveLength(1);
    expect(result[0]?.workflowId).toBe(WORKFLOW_ID_JL002);
    expect(result[0]?.targetEntityType).toBe('LeaveRequest');
    expect(result[0]?.targetEntityId).toBe(LEAVE_ID_JL002);
    expect(result[0]?.subjectUserId).toBeNull();
  });

  it('matches Khmer employee name and JL-003 leave requests and omits LeaveRequest IN clause when no leave matches', async () => {
    const leaveRequestFindMany = vi
      .fn()
      .mockResolvedValueOnce([{ leaveId: LEAVE_ID_JL003 }])
      .mockResolvedValueOnce([]);
    const workflowFindMany = vi
      .fn()
      .mockResolvedValueOnce([
        makeSeededLeaveWorkflowRow(WORKFLOW_ID_JL003, LEAVE_ID_JL003),
      ])
      .mockResolvedValueOnce([]);

    const tx = {
      employee: { findMany: vi.fn().mockResolvedValue([]) },
      userAccount: { findMany: vi.fn().mockResolvedValue([]) },
      leaveRequest: { findMany: leaveRequestFindMany },
      approvalWorkflowInstance: { findMany: workflowFindMany },
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaApprovalsRepository(tenantPrisma);

    // Search matching JL-003 via Khmer/code
    const res1 = await repo.listTenantWorkflowsForInbox(TENANT_ID, {
      q: 'JL-003',
    });
    expect(res1).toHaveLength(1);
    expect(res1[0]?.targetEntityId).toBe(LEAVE_ID_JL003);

    // Search with zero leaveRequest matches omits empty LeaveRequest IN clause
    const res2 = await repo.listTenantWorkflowsForInbox(TENANT_ID, {
      q: 'NO-MATCH-999',
    });
    expect(res2).toEqual([]);
    const wfWhere2 = workflowFindMany.mock.calls[1]?.[0]?.where as {
      AND?: Array<{ OR?: Array<Record<string, unknown>> }>;
    };
    const qOr2 = wfWhere2.AND?.[0]?.OR ?? [];
    expect(
      qOr2.some(
        (clause) =>
          clause.targetEntityType === 'LeaveRequest' &&
          clause.targetEntityId !== undefined,
      ),
    ).toBe(false);
  });

  it('skips LeaveRequest lookup when q is blank', async () => {
    const leaveRequestFindMany = vi.fn();
    const workflowFindMany = vi.fn().mockResolvedValue([]);
    const tx = {
      leaveRequest: { findMany: leaveRequestFindMany },
      approvalWorkflowInstance: { findMany: workflowFindMany },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (client: unknown) => Promise<unknown>) => fn(tx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaApprovalsRepository(tenantPrisma);
    await repo.listTenantWorkflowsForInbox(TENANT_ID, { q: '   ' });

    expect(leaveRequestFindMany).not.toHaveBeenCalled();
    expect(workflowFindMany).toHaveBeenCalledTimes(1);
  });
});
