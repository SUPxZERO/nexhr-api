import { describe, expect, it, vi } from 'vitest';
import type { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type { SearchScopeTier } from '../interfaces/search.repository.interface';
import {
  PrismaSearchRepository,
  escapePostgresLikePattern,
} from './prisma-search.repository';

function createMockTx() {
  return {
    employee: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          employeeId: 'emp-1',
          employeeCode: 'EMP_001',
          fullNameEn: 'Sophea Chan',
          fullNameKh: 'ចាន់ សុភា',
          status: 'ACTIVE',
        },
      ]),
    },
    branch: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        { branchId: 'br-1', branchName: 'Phnom Penh 100%', isPilot: true },
      ]),
    },
    department: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          departmentId: 'dp-1',
          deptName: 'Production',
          costCenterCode: 'CC_01',
        },
      ]),
    },
    jobRequisition: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          jobId: 'job-1',
          jobTitle: 'QC Inspector',
          status: 'OPEN',
          headcount: 2,
        },
      ]),
    },
    candidateApplication: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          applicationId: 'abcdef12-3333-4333-8333-333333333333',
          jobId: 'job-1',
          stage: 'INTERVIEW',
          rankTier: 'A',
          compositeScore: 88.5,
          sourceChannel: 'TELEGRAM_BOT',
          jobRequisition: { jobTitle: 'QC Inspector' },
        },
      ]),
    },
    biometricDevice: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          deviceId: 'dev-1',
          serialNumber: 'TM-AI06F_01',
          modelName: 'Timmy AiFace',
          protocol: 'TIMMY_AIFACE_WS',
          deviceStatus: 'ACTIVE',
        },
      ]),
    },
    payrollCycle: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          cycleId: 'cyc-1',
          periodMonth: '2026-03',
          cycleCode: 'MAIN_01',
          cycleType: 'MONTHLY',
          cycleStatus: 'APPROVED',
        },
      ]),
    },
    knowledgeRuleSnapshot: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          snapshotId: 'snap-1',
          moduleKey: 'PAYROLL',
          versionTag: 'v2026_03',
          status: 'PUBLISHED',
          isStatutoryOverride: false,
        },
      ]),
    },
    wormAuditLog: {
      count: vi.fn().mockResolvedValue(1),
      findMany: vi.fn().mockResolvedValue([
        {
          auditId: 'aud-1',
          action: 'PAYROLL_APPROVED',
          entityType: 'PAYROLL_CYCLE',
          summaryEn: 'Approved cycle 2026-03',
          summaryKh: null,
          isStatutoryOverride: false,
          createdAt: new Date('2026-03-31T00:00:00.000Z'),
        },
      ]),
    },
  };
}

function createRepoWithMockTx() {
  const tx = createMockTx();
  const runInTenantTransaction = vi
    .fn()
    .mockImplementation(
      async (cb: (rawTx: unknown) => Promise<unknown>, _tenantId: string) =>
        cb(tx),
    );
  const prisma = { runInTenantTransaction } as unknown as TenantPrismaService;
  const repo = new PrismaSearchRepository(prisma);
  return { repo, tx, runInTenantTransaction };
}

describe('PrismaSearchRepository', () => {
  it('escapes PostgreSQL ILIKE wildcards (%, _, \\) while preserving Khmer and ASCII text', () => {
    expect(escapePostgresLikePattern('%%')).toBe('\\%\\%');
    expect(escapePostgresLikePattern('EMP_001')).toBe('EMP\\_001');
    expect(escapePostgresLikePattern('100% \\ _test')).toBe(
      '100\\% \\\\ \\_test',
    );
    expect(escapePostgresLikePattern('ចាន់ សុភា')).toBe('ចាន់ សុភា');
  });

  it('passes escaped ILIKE patterns and explicit tenantId inside runInTenantTransaction across all 8 entity types', async () => {
    const { repo, tx, runInTenantTransaction } = createRepoWithMockTx();
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const rawQuery = '100%_\\test';
    const expectedEscaped = '100\\%\\_\\\\test';

    const scope = {
      effectiveScope: 'TENANT' as const,
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
    };

    const groups = await repo.searchByTypes({
      tenantId,
      query: rawQuery,
      limitPerType: 99, // defensively clamped to 10
      targets: [
        { entityType: 'employees', scope },
        { entityType: 'branches', scope },
        { entityType: 'departments', scope },
        { entityType: 'jobs', scope },
        { entityType: 'devices', scope },
        { entityType: 'payroll_cycles', scope },
        { entityType: 'snapshots', scope },
        { entityType: 'audit_logs', scope },
      ],
    });

    expect(runInTenantTransaction).toHaveBeenCalledTimes(1);
    expect(runInTenantTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      tenantId,
    );
    expect(groups).toHaveLength(8);

    // Every findMany uses escapedQuery, explicit tenantId, clamped take: 10, and PII-safe select allowlists
    const empArgs = tx.employee.findMany.mock.calls[0][0];
    expect(empArgs.take).toBe(10);
    expect(empArgs.where.tenantId).toBe(tenantId);
    expect(empArgs.where.AND[1].OR).toEqual([
      { employeeCode: { contains: expectedEscaped, mode: 'insensitive' } },
      { fullNameEn: { contains: expectedEscaped, mode: 'insensitive' } },
      { fullNameKh: { contains: expectedEscaped, mode: 'insensitive' } },
    ]);
    expect(Object.keys(empArgs.select).sort()).toEqual([
      'employeeCode',
      'employeeId',
      'fullNameEn',
      'fullNameKh',
      'status',
    ]);
    expect(empArgs.select.nationalIdEnc).toBeUndefined();
    expect(empArgs.select.bankAccountEnc).toBeUndefined();
    expect(empArgs.select.opening6mWageHistory).toBeUndefined();
    expect(empArgs.select.contracts).toBeUndefined();

    const branchArgs = tx.branch.findMany.mock.calls[0][0];
    expect(branchArgs.where.tenantId).toBe(tenantId);
    expect(branchArgs.where.branchName.contains).toBe(expectedEscaped);
    expect(branchArgs.select.deviceIps).toBeUndefined();

    const deptArgs = tx.department.findMany.mock.calls[0][0];
    expect(deptArgs.where.tenantId).toBe(tenantId);
    expect(deptArgs.where.OR[0].deptName.contains).toBe(expectedEscaped);

    const jobArgs = tx.jobRequisition.findMany.mock.calls[0][0];
    expect(jobArgs.where.tenantId).toBe(tenantId);
    expect(jobArgs.where.jobTitle.contains).toBe(expectedEscaped);
    // Blind-mode guarantee: never joins or selects candidateApplications
    expect(Object.keys(jobArgs.select).sort()).toEqual([
      'headcount',
      'jobId',
      'jobTitle',
      'status',
    ]);
    expect(jobArgs.select.candidateApplications).toBeUndefined();

    const devArgs = tx.biometricDevice.findMany.mock.calls[0][0];
    expect(devArgs.where.tenantId).toBe(tenantId);
    expect(devArgs.where.OR[0].serialNumber.contains).toBe(expectedEscaped);
    expect(devArgs.select.hwFingerprint).toBeUndefined();
    expect(devArgs.select.secretHash).toBeUndefined();
    expect(devArgs.select.lastSeenIp).toBeUndefined();

    const payArgs = tx.payrollCycle.findMany.mock.calls[0][0];
    expect(payArgs.where.tenantId).toBe(tenantId);
    expect(payArgs.where.OR[0].periodMonth.contains).toBe(expectedEscaped);
    expect(payArgs.select.totalDisbursement).toBeUndefined();
    expect(payArgs.select.payslips).toBeUndefined();

    const snapArgs = tx.knowledgeRuleSnapshot.findMany.mock.calls[0][0];
    expect(snapArgs.where.tenantId).toBe(tenantId);
    expect(snapArgs.where.OR[0].versionTag.contains).toBe(expectedEscaped);
    expect(snapArgs.select.rulePayload).toBeUndefined();

    const audArgs = tx.wormAuditLog.findMany.mock.calls[0][0];
    expect(audArgs.where.tenantId).toBe(tenantId);
    expect(audArgs.where.OR[0].action.contains).toBe(expectedEscaped);
    expect(audArgs.select.beforeAfterJson).toBeUndefined();
    expect(audArgs.select.actorUserId).toBeUndefined();
  });

  it('enforces SELF, GROUP, and BRANCH data-scope filters on employees and jobs', async () => {
    const { repo, tx } = createRepoWithMockTx();
    const tenantId = '11111111-1111-4111-8111-111111111111';

    await repo.searchByTypes({
      tenantId,
      query: 'Sophea',
      limitPerType: 5,
      targets: [
        {
          entityType: 'employees',
          scope: {
            effectiveScope: 'SELF',
            actorUserId: 'user-self',
            actorEmployeeId: 'emp-self',
            actorBranchId: 'br-1',
            actorDepartmentId: 'dp-1',
          },
        },
        {
          entityType: 'jobs',
          scope: {
            effectiveScope: 'BRANCH',
            actorUserId: 'user-mgr',
            actorEmployeeId: 'emp-mgr',
            actorBranchId: 'br-1',
            actorDepartmentId: 'dp-1',
          },
        },
      ],
    });

    expect(tx.employee.findMany.mock.calls[0][0].where.AND[0]).toEqual({
      OR: [{ employeeId: 'emp-self' }, { userId: 'user-self' }],
    });
    expect(tx.jobRequisition.findMany.mock.calls[0][0].where).toMatchObject({
      tenantId,
      department: { tenantId, branchId: 'br-1' },
    });
  });

  it('fails closed on unrecognized effectiveScope or missing bindings without querying DB', async () => {
    const { repo, tx } = createRepoWithMockTx();
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const invalidScope = {
      effectiveScope: 'GLOBAL' as unknown as SearchScopeTier,
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
    };

    const groups = await repo.searchByTypes({
      tenantId,
      query: 'test',
      limitPerType: 5,
      targets: [
        { entityType: 'employees', scope: invalidScope },
        { entityType: 'branches', scope: invalidScope },
        { entityType: 'departments', scope: invalidScope },
        { entityType: 'jobs', scope: invalidScope },
        { entityType: 'devices', scope: invalidScope },
        { entityType: 'payroll_cycles', scope: invalidScope },
        { entityType: 'snapshots', scope: invalidScope },
        { entityType: 'audit_logs', scope: invalidScope },
      ],
    });

    expect(groups).toEqual([]);
    expect(tx.employee.findMany).not.toHaveBeenCalled();
    expect(tx.branch.findMany).not.toHaveBeenCalled();
    expect(tx.department.findMany).not.toHaveBeenCalled();
    expect(tx.jobRequisition.findMany).not.toHaveBeenCalled();
    expect(tx.biometricDevice.findMany).not.toHaveBeenCalled();
    expect(tx.payrollCycle.findMany).not.toHaveBeenCalled();
    expect(tx.knowledgeRuleSnapshot.findMany).not.toHaveBeenCalled();
    expect(tx.wormAuditLog.findMany).not.toHaveBeenCalled();
  });

  it('searches blind-safe candidates by ANON code or job/tier without selecting candidatePiiEnc or cvObjectKey', async () => {
    const { repo, tx } = createRepoWithMockTx();
    const tenantId = '11111111-1111-4111-8111-111111111111';
    const scope = {
      effectiveScope: 'TENANT' as const,
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
    };

    const groups = await repo.searchByTypes({
      tenantId,
      query: 'ANON-ABCDEF12',
      limitPerType: 5,
      targets: [{ entityType: 'candidates', scope }],
    });

    expect(groups).toHaveLength(1);
    expect(groups[0]).toEqual({
      entityType: 'candidates',
      totalEstimate: 1,
      items: [
        {
          id: 'abcdef12-3333-4333-8333-333333333333',
          title: 'ANON-ABCDEF12',
          subtitle: 'QC Inspector · INTERVIEW · 89 pts',
          badge: 'TIER_A',
        },
      ],
    });
    const candArgs = tx.candidateApplication.findMany.mock.calls[0][0];
    expect(candArgs.select.candidatePiiEnc).toBeUndefined();
    expect(candArgs.select.cvObjectKey).toBeUndefined();
    expect(candArgs.select.scrubbedText).toBeUndefined();
  });
});
