import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { IAuthRbacRepository } from '../../../auth-iam/data-access/interfaces/auth-rbac.repository.interface';
import { DynamicRbacEngineService } from '../../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import type {
  BranchRecord,
  DepartmentRecord,
  ICoreHrRepository,
  TenantRecord,
} from '../../data-access/interfaces/core-hr.repository.interface';
import { TenantOrgHierarchyService } from './tenant-org-hierarchy.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const BRANCH_1 = '22222222-2222-4222-8222-222222222221';
const BRANCH_2 = '22222222-2222-4222-8222-222222222222';
const DEPT_ROOT = '33333333-3333-4333-8333-333333333331';
const DEPT_MID = '33333333-3333-4333-8333-333333333332';
const DEPT_LEAF = '33333333-3333-4333-8333-333333333333';

function makeTenant(overrides: Partial<TenantRecord> = {}): TenantRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    tenantId: TENANT_ID,
    companyName: 'JL Enterprise',
    khmerName: 'សិប្បកម្ម ជេអិល',
    taxId: 'K001-12345',
    domainSlug: 'jl-enterprise',
    status: 'ACTIVE',
    defaultCurrency: 'USD',
    retentionPolicyJson: null,
    brandingJson: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeBranch(overrides: Partial<BranchRecord> = {}): BranchRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    branchId: BRANCH_1,
    tenantId: TENANT_ID,
    branchName: 'Phnom Penh HQ',
    isPilot: true,
    radiusMeters: 150,
    deviceIps: ['192.168.1.10'],
    latitude: 11.5564,
    longitude: 104.9282,
    geofencePolygon: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeDepartment(
  overrides: Partial<DepartmentRecord> = {},
): DepartmentRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    departmentId: DEPT_ROOT,
    tenantId: TENANT_ID,
    branchId: BRANCH_1,
    parentDeptId: null,
    deptName: 'Operations',
    costCenterCode: 'CC-OPS',
    defaultRoleId: null,
    defaultApproverRef: null,
    version: 1,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildService() {
  const repository = {
    findTenantById: vi.fn().mockResolvedValue(makeTenant()),
    updateTenant: vi.fn().mockResolvedValue(makeTenant({ companyName: 'JL Enterprise Updated' })),
    getTenantSummary: vi.fn(),
    listBranches: vi.fn().mockResolvedValue([makeBranch()]),
    findBranchById: vi.fn().mockImplementation(async (_t: string, id: string) =>
      id === BRANCH_1
        ? makeBranch({ branchId: BRANCH_1 })
        : id === BRANCH_2
          ? makeBranch({ branchId: BRANCH_2, branchName: 'Prek Pnov' })
          : null,
    ),
    createBranch: vi.fn().mockResolvedValue(makeBranch()),
    updateBranch: vi.fn().mockResolvedValue(makeBranch({ branchName: 'HQ Updated' })),
    upsertBranch: vi.fn().mockResolvedValue(makeBranch()),
    listDepartments: vi.fn().mockResolvedValue([]),
    findDepartmentById: vi.fn().mockResolvedValue(makeDepartment()),
    roleExistsInTenant: vi.fn().mockResolvedValue(true),
    createDepartment: vi.fn().mockResolvedValue(makeDepartment()),
    updateDepartment: vi.fn().mockResolvedValue(makeDepartment({ deptName: 'Operations QA' })),
    writeAuditLog: vi.fn().mockResolvedValue('audit-org-1'),
  } as unknown as ICoreHrRepository;

  const service = new TenantOrgHierarchyService(repository);
  return { service, repository };
}

describe('TenantOrgHierarchyService — Wave 3 geofence, hierarchy & WORM audit hardening', () => {
  it('enforces finite lat/lng/radius bounds, paired coordinates, closed GeoJSON polygon rings, and non-blank names', async () => {
    const { service, repository } = buildService();

    // Whitespace-only branchName rejected
    await expect(
      service.createBranch({ tenantId: TENANT_ID, branchName: '   ' }),
    ).rejects.toThrow(BadRequestException);

    // Out-of-range / non-finite radiusMeters rejected
    for (const badRadius of [0, 9, 50_001, 150.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        service.createBranch({
          tenantId: TENANT_ID,
          branchName: 'HQ',
          radiusMeters: badRadius,
        }),
      ).rejects.toThrow(BadRequestException);
    }

    // Out-of-range / non-finite coordinates rejected
    await expect(
      service.createBranch({
        tenantId: TENANT_ID,
        branchName: 'HQ',
        latitude: 91,
        longitude: 104.9,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createBranch({
        tenantId: TENANT_ID,
        branchName: 'HQ',
        latitude: 11.5,
        longitude: Number.NaN,
      }),
    ).rejects.toThrow(BadRequestException);

    // Unpaired latitude without longitude rejected on create
    await expect(
      service.createBranch({
        tenantId: TENANT_ID,
        branchName: 'HQ',
        latitude: 11.5564,
      }),
    ).rejects.toThrow(BadRequestException);

    // Unclosed GeoJSON polygon ring rejected before PostGIS
    await expect(
      service.createBranch({
        tenantId: TENANT_ID,
        branchName: 'HQ',
        geofencePolygon: {
          type: 'Polygon',
          coordinates: [
            [
              [104.92, 11.55],
              [104.93, 11.55],
              [104.93, 11.56],
              [104.92, 11.56],
            ],
          ],
        },
      }),
    ).rejects.toThrow(BadRequestException);

    // Partial latitude update on branch with existing longitude forwards BOTH coordinates atomically
    await service.updateBranch(TENANT_ID, BRANCH_1, {
      latitude: 11.6,
      actorUserId: ACTOR_ID,
    });
    expect(repository.updateBranch).toHaveBeenCalledWith(
      TENANT_ID,
      BRANCH_1,
      expect.objectContaining({
        latitude: 11.6,
        longitude: 104.9282,
      }),
    );
    // actorUserId stripped from repository payload
    const repoArg = vi.mocked(repository.updateBranch).mock.calls[0][2];
    expect('actorUserId' in repoArg).toBe(false);
  });

  it('blocks transitive descendant branch mismatch when moving an ancestor department across branches', async () => {
    const { service, repository } = buildService();
    const root = makeDepartment({
      departmentId: DEPT_ROOT,
      branchId: BRANCH_1,
      parentDeptId: null,
    });
    const mid = makeDepartment({
      departmentId: DEPT_MID,
      branchId: null, // tenant-wide intermediate department
      parentDeptId: DEPT_ROOT,
    });
    const leaf = makeDepartment({
      departmentId: DEPT_LEAF,
      branchId: BRANCH_1,
      parentDeptId: DEPT_MID,
    });

    vi.mocked(repository.findDepartmentById).mockResolvedValue(root);
    vi.mocked(repository.listDepartments).mockResolvedValue([root, mid, leaf]);

    await expect(
      service.updateDepartment(TENANT_ID, DEPT_ROOT, {
        branchId: BRANCH_2,
        actorUserId: ACTOR_ID,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(repository.updateDepartment).not.toHaveBeenCalled();
  });

  it('writes WORM audit logs for tenant update and branch/department create & update mutations (CHR-04)', async () => {
    const { service, repository } = buildService();

    await service.updateTenant(TENANT_ID, {
      companyName: 'JL Enterprise Updated',
      actorUserId: ACTOR_ID,
    });
    await service.createBranch({
      tenantId: TENANT_ID,
      branchName: 'Phnom Penh HQ',
      actorUserId: ACTOR_ID,
    });
    await service.updateBranch(TENANT_ID, BRANCH_1, {
      branchName: 'HQ Updated',
      actorUserId: ACTOR_ID,
    });
    await service.createDepartment({
      tenantId: TENANT_ID,
      branchId: BRANCH_1,
      deptName: 'Operations',
      actorUserId: ACTOR_ID,
    });
    await service.updateDepartment(TENANT_ID, DEPT_ROOT, {
      deptName: 'Operations QA',
      actorUserId: ACTOR_ID,
    });

    const actions = vi
      .mocked(repository.writeAuditLog!)
      .mock.calls.map((call) => call[0].action);
    expect(actions).toEqual([
      'TENANT_UPDATED',
      'BRANCH_CREATED',
      'BRANCH_UPDATED',
      'DEPARTMENT_CREATED',
      'DEPARTMENT_UPDATED',
    ]);
  });

  it('validates department defaultRoleId against active tenant and sanitizes defaultApproverRef on create & update', async () => {
    const ROLE_VALID = '88888888-8888-4888-8888-888888888881';
    const ROLE_FOREIGN = '88888888-8888-4888-8888-888888888899';
    const { service, repository } = buildService();

    vi.mocked(repository.roleExistsInTenant!).mockImplementation(
      async (_t, roleId) => roleId === ROLE_VALID,
    );
    vi.mocked(repository.createDepartment).mockResolvedValue(
      makeDepartment({
        defaultRoleId: ROLE_VALID,
        defaultApproverRef: 'ROLE:DEPT_HEAD',
      }),
    );
    vi.mocked(repository.updateDepartment).mockResolvedValue(
      makeDepartment({
        defaultRoleId: null,
        defaultApproverRef: 'USER:55555555-5555-4555-8555-555555555555',
        version: 2,
      }),
    );

    // Foreign/non-existent role rejected on create & update
    await expect(
      service.createDepartment({
        tenantId: TENANT_ID,
        branchId: BRANCH_1,
        deptName: 'Finance',
        defaultRoleId: ROLE_FOREIGN,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateDepartment(TENANT_ID, DEPT_ROOT, {
        defaultRoleId: ROLE_FOREIGN,
      }),
    ).rejects.toThrow(BadRequestException);

    // Control characters or >128 chars in defaultApproverRef rejected
    await expect(
      service.createDepartment({
        tenantId: TENANT_ID,
        branchId: BRANCH_1,
        deptName: 'Finance',
        defaultApproverRef: 'ROLE:HEAD\u0000INJECT',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.updateDepartment(TENANT_ID, DEPT_ROOT, {
        defaultApproverRef: 'A'.repeat(129),
      }),
    ).rejects.toThrow(BadRequestException);

    // Valid defaultRoleId + trimmed defaultApproverRef succeed and appear in WORM audit
    const created = await service.createDepartment({
      tenantId: TENANT_ID,
      branchId: BRANCH_1,
      deptName: 'Finance',
      defaultRoleId: ROLE_VALID,
      defaultApproverRef: '  ROLE:DEPT_HEAD  ',
      actorUserId: ACTOR_ID,
    });
    expect(created.defaultRoleId).toBe(ROLE_VALID);
    expect(repository.createDepartment).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultRoleId: ROLE_VALID,
        defaultApproverRef: 'ROLE:DEPT_HEAD',
      }),
    );

    await service.updateDepartment(TENANT_ID, DEPT_ROOT, {
      defaultRoleId: null,
      defaultApproverRef: 'USER:55555555-5555-4555-8555-555555555555',
      actorUserId: ACTOR_ID,
    });
    expect(repository.updateDepartment).toHaveBeenCalledWith(
      TENANT_ID,
      DEPT_ROOT,
      expect.objectContaining({
        defaultRoleId: null,
        defaultApproverRef: 'USER:55555555-5555-4555-8555-555555555555',
      }),
    );
    const auditCalls = vi.mocked(repository.writeAuditLog!).mock.calls;
    expect(auditCalls[0][0].beforeAfterJson).toMatchObject({
      after: expect.objectContaining({
        defaultRoleId: ROLE_VALID,
        defaultApproverRef: 'ROLE:DEPT_HEAD',
      }),
    });
  });

  it('rejects system-default OWNER role and enforces PRM-13 grant ceiling when assigning Department.defaultRoleId', async () => {
    const OWNER_ROLE_ID = '88888888-8888-4888-8888-888888888801';
    const HIGH_PRIV_ROLE_ID = '88888888-8888-4888-8888-888888888802';
    const STAFF_ROLE_ID = '88888888-8888-4888-8888-888888888803';
    const OWNER_ACTOR_ID = '55555555-5555-4555-8555-555555555501';
    const HR_ACTOR_ID = '55555555-5555-4555-8555-555555555502';

    const { repository } = buildService();
    const authRbacRepo = {
      findRoleById: vi.fn(async (_t: string, roleId: string) => {
        if (roleId === OWNER_ROLE_ID) {
          return {
            roleId: OWNER_ROLE_ID,
            tenantId: TENANT_ID,
            roleName: 'OWNER',
            isSystemDefault: true,
          };
        }
        if (roleId === HIGH_PRIV_ROLE_ID) {
          return {
            roleId: HIGH_PRIV_ROLE_ID,
            tenantId: TENANT_ID,
            roleName: 'FINANCE_APPROVER',
            isSystemDefault: false,
          };
        }
        if (roleId === STAFF_ROLE_ID) {
          return {
            roleId: STAFF_ROLE_ID,
            tenantId: TENANT_ID,
            roleName: 'EMPLOYEE',
            isSystemDefault: true,
          };
        }
        return null;
      }),
      findActiveUserRoles: vi.fn(async (_t: string, userId: string) => {
        if (userId === OWNER_ACTOR_ID) {
          return [
            {
              roleId: OWNER_ROLE_ID,
              roleName: 'OWNER',
              isSystemDefault: true,
            },
          ];
        }
        return [
          {
            roleId: 'role-hr-ops',
            roleName: 'HR_OPS',
            isSystemDefault: false,
          },
        ];
      }),
      findRoleGrants: vi.fn(async (_t: string, roleIds: string[]) => {
        if (roleIds.includes(HIGH_PRIV_ROLE_ID)) {
          return [
            {
              grantId: 'g-pay',
              roleId: HIGH_PRIV_ROLE_ID,
              effect: 'ALLOW' as const,
              permissionTarget: 'payroll:cycles:approve',
              scopeTier: 'TENANT' as const,
              conditionsJson: null,
            },
          ];
        }
        if (roleIds.includes(STAFF_ROLE_ID)) {
          return [
            {
              grantId: 'g-self',
              roleId: STAFF_ROLE_ID,
              effect: 'ALLOW' as const,
              permissionTarget: 'attendance:punches:read',
              scopeTier: 'SELF' as const,
              conditionsJson: null,
            },
          ];
        }
        // HR_OPS caller grants (does NOT hold payroll:cycles:approve)
        return [
          {
            grantId: 'g-hr-att',
            roleId: 'role-hr-ops',
            effect: 'ALLOW' as const,
            permissionTarget: 'attendance:punches:read',
            scopeTier: 'BRANCH' as const,
            conditionsJson: null,
          },
        ];
      }),
      logSecurityEvent: vi.fn().mockResolvedValue(undefined),
    } as unknown as IAuthRbacRepository;

    const dynamicRbac = new DynamicRbacEngineService(authRbacRepo);
    const service = new TenantOrgHierarchyService(
      repository,
      dynamicRbac,
      authRbacRepo,
    );

    // 1) System-default OWNER role MUST be rejected (403) even for an OWNER caller
    await expect(
      service.createDepartment({
        tenantId: TENANT_ID,
        branchId: BRANCH_1,
        deptName: 'Executive',
        defaultRoleId: OWNER_ROLE_ID,
        actorUserId: OWNER_ACTOR_ID,
      }),
    ).rejects.toThrow(/DEFAULT_ROLE_OWNER_FORBIDDEN/);

    await expect(
      service.updateDepartment(TENANT_ID, DEPT_ROOT, {
        defaultRoleId: OWNER_ROLE_ID,
        actorUserId: OWNER_ACTOR_ID,
      }),
    ).rejects.toThrow(ForbiddenException);

    // 2) Non-OWNER caller cannot bind a role with grants exceeding their own permissions (PRM-13)
    await expect(
      service.createDepartment({
        tenantId: TENANT_ID,
        branchId: BRANCH_1,
        deptName: 'Payroll',
        defaultRoleId: HIGH_PRIV_ROLE_ID,
        actorUserId: HR_ACTOR_ID,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(authRbacRepo.logSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'RBAC_PRIVILEGE_ESCALATION_BLOCKED',
        actorUserId: HR_ACTOR_ID,
      }),
    );

    // 3) Non-OWNER caller CAN bind a role within their own grant ceiling
    await expect(
      service.createDepartment({
        tenantId: TENANT_ID,
        branchId: BRANCH_1,
        deptName: 'Warehouse',
        defaultRoleId: STAFF_ROLE_ID,
        actorUserId: HR_ACTOR_ID,
      }),
    ).resolves.toBeDefined();

    // 4) System-default OWNER caller CAN bind any non-OWNER role regardless of grant ceiling
    await expect(
      service.updateDepartment(TENANT_ID, DEPT_ROOT, {
        defaultRoleId: HIGH_PRIV_ROLE_ID,
        actorUserId: OWNER_ACTOR_ID,
      }),
    ).resolves.toBeDefined();
  });
});
