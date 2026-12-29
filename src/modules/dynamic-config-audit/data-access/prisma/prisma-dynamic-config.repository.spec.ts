import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import { ApprovalWorkflowDagService } from '../../services/sub-modules/approval-workflow-dag.service';
import type {
  ApprovalWorkflowInstanceRecord,
  WorkflowDagRecord,
} from '../interfaces/dynamic-config.repository.interface';
import { PrismaDynamicConfigRepository } from './prisma-dynamic-config.repository';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REQUESTER_ID = '22222222-2222-4222-8222-222222222222';
const APPROVER_ID = '33333333-3333-4333-8333-333333333333';
const WORKFLOW_ID = '55555555-5555-4555-8555-555555555555';
const SNAPSHOT_ID = '44444444-4444-4444-8444-444444444444';
const BRANCH_A_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const DEPT_A_ID = 'bbbbbbbb-1111-4111-8111-111111111111';
const EMP_A_ID = 'cccccccc-1111-4111-8111-111111111111';

function makeInstance(): ApprovalWorkflowInstanceRecord {
  return {
    workflowId: WORKFLOW_ID,
    tenantId: TENANT_ID,
    snapshotId: SNAPSHOT_ID,
    changeRequestId: null,
    requesterId: REQUESTER_ID,
    approverId: null,
    delegatedFromId: null,
    targetEntityType: 'PAYROLL_RULE_CHANGE',
    targetEntityId: SNAPSHOT_ID,
    targetVersion: 2,
    payloadHash: 'c'.repeat(64),
    currentStage: 1,
    totalStages: 1,
    stepsSnapshot: { actionKey: 'PAYROLL_RULE_CHANGE' },
    decision: 'PENDING',
    dueAt: null,
    escalateAt: null,
    decidedAt: null,
    comment: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function makeDag(): WorkflowDagRecord {
  return {
    policy: {
      policyId: '99999999-9999-4999-8999-999999999999',
      tenantId: TENANT_ID,
      actionKey: 'PAYROLL_RULE_CHANGE',
      requireApproval: true,
      allowTelegramTap: false,
      requireStepUpMfa: false,
      conditionsJson: null,
      priority: 100,
      validFrom: new Date('2025-01-01T00:00:00Z'),
      validTo: null,
      version: 1,
    },
    stages: [
      {
        stageId: 'stage-1',
        tenantId: TENANT_ID,
        policyId: '99999999-9999-4999-8999-999999999999',
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_DIRECTOR',
        slaHours: 24,
        escalateToRef: 'CEO',
        allowInlineEdit: false,
      },
    ],
    activeDelegations: [],
  };
}

describe('PrismaDynamicConfigRepository (Layer 4 Data Access Hardening)', () => {
  it('executes decideApproval + WORM append inside one SELECT ... FOR UPDATE transaction, counts distinct actorUserId, and keeps approverId null on self-CANCEL', async () => {
    const txClient = {
      $queryRaw: vi.fn().mockResolvedValue([{ workflow_id: WORKFLOW_ID }]),
      approvalWorkflowInstance: {
        findFirst: vi.fn().mockResolvedValue(makeInstance()),
        update: vi
          .fn()
          .mockImplementation(async ({ data }: { data: object }) => ({
            ...makeInstance(),
            ...data,
          })),
      },
      tenantMembership: {
        findFirst: vi.fn().mockResolvedValue({
          userRoles: [{ roleId: 'r1', role: { roleName: 'HR_DIRECTOR' } }],
        }),
      },
      approvalActionLog: {
        findMany: vi.fn().mockResolvedValue([]),
        create: vi
          .fn()
          .mockImplementation(async ({ data }: { data: object }) => ({
            actionLogId: 'al-1',
            decidedAt: new Date(),
            ...data,
          })),
      },
      approvalPolicy: {
        findFirst: vi.fn().mockResolvedValue(makeDag().policy),
      },
      approvalStage: {
        findMany: vi.fn().mockResolvedValue(makeDag().stages),
      },
      approvalDelegation: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      wormAuditLog: {
        create: vi.fn().mockResolvedValue({
          auditId: 'worm-tx-1',
        }),
      },
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient),
      ),
    } as unknown as TenantPrismaService;

    const prismaRepo = new PrismaDynamicConfigRepository(tenantPrisma);
    const dagSvc = new ApprovalWorkflowDagService(
      prismaRepo,
      {} as unknown as KnowledgePrepService,
    );

    const decided = await dagSvc.decideApproval({
      tenantId: TENANT_ID,
      workflowId: WORKFLOW_ID,
      actorUserId: APPROVER_ID,
      decision: 'APPROVE',
      actualTargetVersion: 2,
    });

    expect(tenantPrisma.runInTenantTransaction).toHaveBeenCalledTimes(1);
    expect(txClient.$queryRaw).toHaveBeenCalledTimes(1);
    expect(txClient.wormAuditLog.create).toHaveBeenCalledTimes(1);
    expect(txClient.approvalActionLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ wormAuditId: 'worm-tx-1' }),
      }),
    );
    expect(decided.persisted.instance.decision).toBe('APPROVED');

    // Requester self-CANCEL must leave approverId null so chk_approval_four_eyes never trips
    await dagSvc.decideApproval({
      tenantId: TENANT_ID,
      workflowId: WORKFLOW_ID,
      actorUserId: REQUESTER_ID,
      decision: 'CANCEL',
      actualTargetVersion: 2,
    });
    expect(txClient.approvalWorkflowInstance.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          approverId: null,
          decision: 'CANCELLED',
        }),
      }),
    );

    // Distinct actorUserId counting in countStageApprovals
    txClient.approvalActionLog.findMany.mockResolvedValueOnce([
      { actorUserId: APPROVER_ID },
    ]);
    const count = await prismaRepo.countStageApprovals(
      TENANT_ID,
      WORKFLOW_ID,
      1,
    );
    expect(count).toBe(1);
    expect(txClient.approvalActionLog.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        distinct: ['actorUserId'],
      }),
    );
  });

  it('returns the latest rowHash as headHash in verifyWormAuditChainDb inside the same tenant transaction', async () => {
    const latestHash = '9'.repeat(64);
    const txClient = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          is_valid: true,
          total_rows: 3n,
          broken_audit_id: null,
          reason: 'intact',
        },
      ]),
      wormAuditLog: {
        findFirst: vi.fn().mockResolvedValue({ rowHash: `${latestHash}  ` }),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient),
      ),
    } as unknown as TenantPrismaService;

    const prismaRepo = new PrismaDynamicConfigRepository(tenantPrisma);
    const dbRes = await prismaRepo.verifyWormAuditChainDb(TENANT_ID);

    expect(tenantPrisma.runInTenantTransaction).toHaveBeenCalledTimes(1);
    expect(dbRes.isValid).toBe(true);
    expect(dbRes.totalRows).toBe(3);
    expect(dbRes.headHash).toBe(latestHash);
  });

  it('applies SELF/GROUP/BRANCH WHERE predicates, places tenantId after filters, and converts BigInt tenantSeq to string', async () => {
    const capturedFindManyArgs: Record<string, unknown>[] = [];
    const txClient = {
      employee: {
        findMany: vi.fn(async (args: Record<string, unknown>) => {
          capturedFindManyArgs.push(args);
          return [{ employeeId: EMP_A_ID, userId: REQUESTER_ID }];
        }),
      },
      wormAuditLog: {
        findMany: vi.fn(async (args: Record<string, unknown>) => {
          capturedFindManyArgs.push(args);
          return [
            {
              auditId: 'a1',
              tenantSeq: 42n,
              action: 'SNAPSHOT_FROZEN',
            },
          ];
        }),
      },
      leaveRequest: {
        findMany: vi.fn(async (args: Record<string, unknown>) => {
          capturedFindManyArgs.push(args);
          return [];
        }),
      },
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient),
      ),
    } as unknown as TenantPrismaService;

    const prismaRepo = new PrismaDynamicConfigRepository(tenantPrisma);

    const wormReport = await prismaRepo.executeReadOnlyReportQuery({
      tenantId: TENANT_ID,
      entity: 'worm_audit_logs',
      selectFields: ['auditId', 'tenantSeq', 'action'],
      filters: {
        action: 'SNAPSHOT_FROZEN',
        tenantId: '00000000-0000-4000-8000-000000000000',
      },
      limit: 10,
      offset: 0,
      scopeContext: {
        effectiveScope: 'SELF',
        actorUserId: REQUESTER_ID,
        actorEmployeeId: EMP_A_ID,
        actorBranchId: BRANCH_A_ID,
        actorDepartmentId: DEPT_A_ID,
      },
    });

    expect(wormReport.rows[0].tenantSeq).toBe('42');
    expect(() => JSON.stringify(wormReport)).not.toThrow();

    const wormWhere = capturedFindManyArgs[0].where as Record<string, unknown>;
    expect(wormWhere.tenantId).toBe(TENANT_ID);
    expect(Object.keys(wormWhere).at(-1)).toBe('tenantId');
    expect(wormWhere.AND).toEqual([{ actorUserId: REQUESTER_ID }]);

    await prismaRepo.executeReadOnlyReportQuery({
      tenantId: TENANT_ID,
      entity: 'leave_requests',
      selectFields: ['leaveId', 'status'],
      limit: 10,
      offset: 0,
      scopeContext: {
        effectiveScope: 'BRANCH',
        actorUserId: APPROVER_ID,
        actorEmployeeId: EMP_A_ID,
        actorBranchId: BRANCH_A_ID,
        actorDepartmentId: DEPT_A_ID,
      },
    });
    const leaveWhere = capturedFindManyArgs[1].where as Record<string, unknown>;
    expect(leaveWhere.AND).toEqual([
      { employee: { branchId: BRANCH_A_ID } },
    ]);

    await prismaRepo.executeReadOnlyReportQuery({
      tenantId: TENANT_ID,
      entity: 'employees',
      selectFields: ['employeeId'],
      limit: 10,
      offset: 0,
      scopeContext: {
        effectiveScope: 'GROUP',
        actorUserId: APPROVER_ID,
        actorEmployeeId: EMP_A_ID,
        actorBranchId: BRANCH_A_ID,
        actorDepartmentId: DEPT_A_ID,
      },
    });
    const empWhere = capturedFindManyArgs[2].where as Record<string, unknown>;
    expect(empWhere.AND).toEqual([{ departmentId: DEPT_A_ID }]);
  });

  it('returns ListEnvelope with keyset cursor and facets from listWormAuditLogs', async () => {
    const row1 = {
      auditId: '10000000-0000-4000-8000-000000000001',
      tenantId: TENANT_ID,
      tenantSeq: 12n,
      actorUserId: APPROVER_ID,
      actorKind: 'HUMAN',
      snapshotId: null,
      changeRequestId: null,
      workflowId: null,
      action: 'FEATURE_FLAG_UPDATED',
      entityType: 'FEATURE_FLAG',
      entityId: null,
      isStatutoryOverride: false,
      summaryEn: 'Updated flag',
      summaryKh: 'កែប្រែទង់',
      beforeAfterJson: {},
      prevHash: '0'.repeat(64),
      rowHash: 'a'.repeat(64),
      createdAt: new Date('2026-05-01T00:00:00Z'),
    };
    const row2 = {
      ...row1,
      auditId: '10000000-0000-4000-8000-000000000002',
      tenantSeq: 11n,
    };

    const txClient = {
      wormAuditLog: {
        findMany: vi.fn().mockResolvedValue([row1, row2]),
        count: vi.fn().mockResolvedValue(2),
        groupBy: vi
          .fn()
          .mockResolvedValueOnce([
            { action: 'FEATURE_FLAG_UPDATED', _count: { action: 2 } },
          ])
          .mockResolvedValueOnce([
            { entityType: 'FEATURE_FLAG', _count: { entityType: 2 } },
          ]),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient),
      ),
    } as unknown as TenantPrismaService;

    const prismaRepo = new PrismaDynamicConfigRepository(tenantPrisma);
    const res = await prismaRepo.listWormAuditLogs({
      tenantId: TENANT_ID,
      q: 'ទង់',
      limit: 1,
      includeFacets: true,
    });

    expect(res.items).toHaveLength(1);
    expect(res.pageInfo.hasNextPage).toBe(true);
    expect(res.pageInfo.nextCursor).toBeTruthy();
    expect(res.pageInfo.total).toBe(2);
    expect(res.facets?.action).toEqual([
      { value: 'FEATURE_FLAG_UPDATED', count: 2 },
    ]);
    expect(res.facets?.entityType).toEqual([
      { value: 'FEATURE_FLAG', count: 2 },
    ]);
  });

  it('writes a WORM audit entry inside upsertFeatureFlagWithAudit', async () => {
    const txClient = {
      featureFlag: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation(async ({ data }: { data: object }) => ({
          flagId: '90000000-0000-4000-8000-000000000001',
          updatedAt: new Date('2026-05-01T00:00:00Z'),
          ...data,
        })),
      },
      wormAuditLog: {
        create: vi.fn().mockResolvedValue({ auditId: 'worm-ff-1' }),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient),
      ),
    } as unknown as TenantPrismaService;

    const prismaRepo = new PrismaDynamicConfigRepository(tenantPrisma);
    const saved = await prismaRepo.upsertFeatureFlagWithAudit({
      tenantId: TENANT_ID,
      flagKey: 'ui.explorer_tabs',
      enabled: true,
      actorUserId: APPROVER_ID,
    });

    expect(saved.flagKey).toBe('ui.explorer_tabs');
    expect(saved.enabled).toBe(true);
    expect(txClient.wormAuditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          action: 'FEATURE_FLAG_UPDATED',
          entityType: 'FEATURE_FLAG',
          actorUserId: APPROVER_ID,
        }),
      }),
    );
  });

  it('rejects cross-tenant branchId on upsertFeatureFlagWithAudit and enforces roleId XOR userId on upsertRoleLayoutPreference', async () => {
    const txClient = {
      branch: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
      featureFlag: {
        findFirst: vi.fn(),
        create: vi.fn(),
      },
      wormAuditLog: {
        create: vi.fn(),
      },
      roleLayoutPreference: {
        findFirst: vi.fn(),
        create: vi.fn(),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient),
      ),
    } as unknown as TenantPrismaService;

    const prismaRepo = new PrismaDynamicConfigRepository(tenantPrisma);

    await expect(
      prismaRepo.upsertFeatureFlagWithAudit({
        tenantId: TENANT_ID,
        branchId: BRANCH_A_ID,
        flagKey: 'ui.explorer_tabs',
        enabled: true,
        actorUserId: APPROVER_ID,
      }),
    ).rejects.toThrow(/not found in active tenant/i);

    await expect(
      prismaRepo.upsertRoleLayoutPreference({
        tenantId: TENANT_ID,
        surface: 'sidebar',
        roleId: 'role-1',
        userId: REQUESTER_ID,
        layoutJson: {},
      }),
    ).rejects.toThrow(/mutually exclusive/i);

    await expect(
      prismaRepo.upsertRoleLayoutPreference({
        tenantId: TENANT_ID,
        surface: 'sidebar',
        roleId: null,
        userId: null,
        layoutJson: {},
      }),
    ).rejects.toThrow(/mutually exclusive/i);
  });

  it('scopes listPendingApprovals by BRANCH/GROUP/SELF and includes explicit tenantId in all update WHERE clauses (DCA-01 & tenant isolation)', async () => {
    const otherBranchId = 'ffffffff-1111-4111-8111-111111111111';
    const txClient = {
      employee: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ userId: REQUESTER_ID }]),
        findFirst: vi.fn().mockResolvedValue({
          employeeId: EMP_A_ID,
          branchId: BRANCH_A_ID,
          departmentId: DEPT_A_ID,
        }),
      },
      approvalWorkflowInstance: {
        findMany: vi.fn().mockResolvedValue([
          makeInstance(),
          {
            ...makeInstance(),
            workflowId: '55555555-5555-4555-8555-555555555599',
            stepsSnapshot: { branchId: otherBranchId },
          },
        ]),
      },
      customFieldDefinition: {
        findFirst: vi.fn().mockResolvedValue({ fieldDefId: 'fd-1' }),
        update: vi.fn().mockResolvedValue({
          fieldDefId: 'fd-1',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'shirt_size',
          labelEn: 'Updated',
          labelKh: 'កែប្រែ',
          dataType: 'STRING',
          validationJson: null,
          sensitivity: 'Basic',
          version: 2,
          createdAt: new Date(),
        }),
      },
      savedFilterView: {
        findFirst: vi.fn().mockResolvedValue({
          viewId: 'v-1',
          tenantId: TENANT_ID,
          ownerUserId: REQUESTER_ID,
          entityKey: 'employees',
          isShared: false,
        }),
        update: vi.fn().mockResolvedValue({
          viewId: 'v-1',
          tenantId: TENANT_ID,
          ownerUserId: REQUESTER_ID,
          entityKey: 'employees',
          nameEn: 'Updated',
          nameKh: 'កែប្រែ',
          queryJson: {},
          columnsJson: null,
          isShared: false,
          isDefault: false,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
      wormAuditLog: {
        findMany: vi.fn().mockResolvedValue([
          {
            auditId: '10000000-0000-4000-8000-000000000001',
            tenantId: TENANT_ID,
            tenantSeq: 1n,
            actorUserId: APPROVER_ID,
            actorKind: 'HUMAN',
            snapshotId: null,
            changeRequestId: null,
            workflowId: null,
            action: 'SNAPSHOT_FROZEN',
            entityType: 'PAYROLL',
            entityId: SNAPSHOT_ID,
            isStatutoryOverride: false,
            summaryEn: 'Frozen',
            summaryKh: 'បង្កក',
            beforeAfterJson: {},
            prevHash: '0'.repeat(64),
            rowHash: 'a'.repeat(64),
            createdAt: new Date('2026-05-01T00:00:00Z'),
          },
        ]),
        findFirst: vi.fn().mockResolvedValue({ rowHash: `${'b'.repeat(64)} ` }),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(txClient),
      ),
    } as unknown as TenantPrismaService;

    const prismaRepo = new PrismaDynamicConfigRepository(tenantPrisma);

    const branchScoped = await prismaRepo.listPendingApprovals(
      TENANT_ID,
      {},
      {
        effectiveScope: 'BRANCH',
        actorUserId: APPROVER_ID,
        actorEmployeeId: EMP_A_ID,
        actorBranchId: BRANCH_A_ID,
        actorDepartmentId: DEPT_A_ID,
      },
    );
    expect(txClient.employee.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT_ID,
          branchId: BRANCH_A_ID,
        }),
      }),
    );
    expect(txClient.approvalWorkflowInstance.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT_ID,
          requesterId: { in: [REQUESTER_ID] },
        }),
      }),
    );
    // Row with conflicting stepsSnapshot.branchId filtered out
    expect(branchScoped).toHaveLength(1);
    expect(branchScoped[0].workflowId).toBe(WORKFLOW_ID);

    // Explicit tenantId in update WHERE clauses
    await prismaRepo.updateCustomFieldDefinition({
      tenantId: TENANT_ID,
      fieldDefId: 'fd-1',
      labelEn: 'Updated',
    });
    expect(txClient.customFieldDefinition.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { fieldDefId: 'fd-1', tenantId: TENANT_ID },
      }),
    );

    await prismaRepo.updateSavedFilterView({
      tenantId: TENANT_ID,
      viewId: 'v-1',
      nameEn: 'Updated',
    });
    expect(txClient.savedFilterView.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { viewId: 'v-1', tenantId: TENANT_ID },
      }),
    );

    // findWorkflowDag fails closed without tenantId
    await expect(prismaRepo.findWorkflowDag('LEAVE_APPROVAL')).rejects.toThrow(
      /Active tenant context is required/i,
    );

    // listWormAuditLogsForExport returns filtered rows + trimmed chainHeadHash
    const exported = await prismaRepo.listWormAuditLogsForExport({
      tenantId: TENANT_ID,
      action: 'SNAPSHOT_FROZEN',
      maxRows: 10_000,
    });
    expect(exported.items).toHaveLength(1);
    expect(exported.chainHeadHash).toBe('b'.repeat(64));
  });
});
