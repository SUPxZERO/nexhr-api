import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { HEADERS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import {
  REQUIRE_PERMISSION_KEY,
  type AuthenticatedUser,
  type PermissionRequirement,
} from '../../../common/decorators';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import type { CoreHrService } from '../services/core-hr.service';
import { BranchesController } from './branches.controller';
import { ContractsController } from './contracts.controller';
import {
  canViewSensitiveSalary,
  resolveRbacContext,
} from './core-hr-context.util';
import { DepartmentsController } from './departments.controller';
import { TenantsController } from './tenants.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EMP_ID = '44444444-4444-4444-8444-444444444441';
const CONTRACT_ID = '77777777-7777-4777-8777-777777777771';
const BRANCH_ID = '22222222-2222-4222-8222-222222222221';
const BRANCH_2_ID = '22222222-2222-4222-8222-222222222222';
const DEPT_ID = '33333333-3333-4333-8333-333333333331';
const DEPT_2_ID = '33333333-3333-4333-8333-333333333332';
const USER_ID = '55555555-5555-4555-8555-555555555551';

const hrAdminUser: AuthenticatedUser = {
  userId: USER_ID,
  email: 'hr@jl-enterprise.kh',
  tenantId: TENANT_ID,
  sessionId: '66666666-6666-4666-8666-666666666661',
  tokenVersion: 1,
  roleKeys: ['HR_ADMIN'],
};

const customSalaryReviewerUser: AuthenticatedUser = {
  userId: USER_ID,
  email: 'auditor@jl-enterprise.kh',
  tenantId: TENANT_ID,
  sessionId: '66666666-6666-4666-8666-666666666662',
  tokenVersion: 1,
  roleKeys: ['CUSTOM_COMP_AUDITOR'],
};

describe('Core-HR Org, Tenants & Contracts Controllers — Wave 3 RBAC, UUID, Export & Audit Hardening', () => {
  describe('CHR-01 Dynamic RBAC canViewSensitiveSalary (zero hardcoded role-name fallbacks)', () => {
    it('allows custom role when rbacContext.hasSensitiveSalaryGrant === true', async () => {
      const rbac = resolveRbacContext(
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        customSalaryReviewerUser,
      );
      expect(canViewSensitiveSalary(rbac, customSalaryReviewerUser)).toBe(true);

      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      const listContracts = vi.fn().mockResolvedValue([]);
      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
      } as unknown as CoreHrService);

      await controller.listContracts(
        TENANT_ID,
        customSalaryReviewerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        EMP_ID,
      );

      expect(listContracts).toHaveBeenCalledWith(TENANT_ID, EMP_ID, {
        includeSalary: true,
      });
    });

    it('denies named HR_ADMIN / OWNER when hasSensitiveSalaryGrant is false or omitted (revoked grant)', async () => {
      const ownerUser: AuthenticatedUser = {
        ...hrAdminUser,
        roleKeys: ['OWNER', 'HR_ADMIN', 'PAYROLL_ADMIN', 'SUPER_ADMIN'],
      };

      const rbacFalse = resolveRbacContext(
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: false,
          },
        },
        ownerUser,
      );
      expect(canViewSensitiveSalary(rbacFalse, ownerUser)).toBe(false);

      const rbacOmitted = resolveRbacContext(
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
          },
        },
        ownerUser,
      );
      expect(canViewSensitiveSalary(rbacOmitted, ownerUser)).toBe(false);

      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      const listContracts = vi.fn().mockResolvedValue([]);
      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
      } as unknown as CoreHrService);

      await controller.listContracts(
        TENANT_ID,
        ownerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: false,
          },
        },
        EMP_ID,
      );

      expect(listContracts).toHaveBeenCalledWith(TENANT_ID, EMP_ID, {
        includeSalary: false,
      });
    });
  });

  describe('ContractsController — scope, UUID, limit, sorting, audit actor & CSV export', () => {
    it('enforces fail-closed scope, UUID validation, limit validation, null-last validTo sorting, and actorUserId forwarding', async () => {
      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      const listContracts = vi.fn().mockResolvedValue([
        {
          contractId: CONTRACT_ID,
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: null,
          salaryCurrency: null,
          status: 'RUNNING',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
          updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          version: 1,
        },
        {
          contractId: '77777777-7777-4777-8777-777777777772',
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: null,
          salaryCurrency: null,
          status: 'EXPIRED',
          validFrom: new Date('2025-01-01T00:00:00.000Z'),
          validTo: new Date('2025-12-31T00:00:00.000Z'),
          createdAt: new Date('2025-01-01T00:00:00.000Z'),
          updatedAt: new Date('2025-12-31T00:00:00.000Z'),
          version: 1,
        },
      ]);
      const createContract = vi.fn().mockResolvedValue({ contractId: CONTRACT_ID });
      const updateContract = vi.fn().mockResolvedValue({ contractId: CONTRACT_ID });

      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
        createContract,
        updateContract,
      } as unknown as CoreHrService);

      await expect(
        controller.listContracts(TENANT_ID, hrAdminUser, {}, 'not-a-uuid'),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.listContracts(
          TENANT_ID,
          hrAdminUser,
          {},
          EMP_ID,
          undefined,
          undefined,
          undefined,
          '0',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.listContracts(
          TENANT_ID,
          hrAdminUser,
          {},
          EMP_ID,
          undefined,
          undefined,
          undefined,
          '201',
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        controller.listContracts(
          TENANT_ID,
          hrAdminUser,
          {},
          EMP_ID,
          undefined,
          undefined,
          'sideways',
        ),
      ).rejects.toThrow(BadRequestException);

      const sorted = await controller.listContracts(
        TENANT_ID,
        hrAdminUser,
        { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
        EMP_ID,
        undefined,
        'validTo',
        'asc',
      );
      expect(sorted.map((c) => c.contractType)).toEqual(['FDC', 'UDC']);

      // Fails closed when user/rbacContext missing on createContract
      await expect(
        controller.createContract(TENANT_ID, undefined, {}, EMP_ID, {
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '500.00',
          validFrom: '2026-01-01',
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(createContract).not.toHaveBeenCalled();

      // Rejects impossible calendar date 2026-02-31
      await expect(
        controller.createContract(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          EMP_ID,
          {
            contractType: 'FDC',
            payBasis: 'MONTHLY_FIXED',
            baseSalary: '500.00',
            validFrom: '2026-01-01',
            validTo: '2026-02-31',
          },
        ),
      ).rejects.toThrow(BadRequestException);

      // Verifies employee belongs to tenant and forwards actorUserId on create & update
      await controller.createContract(
        TENANT_ID,
        hrAdminUser,
        { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
        EMP_ID,
        {
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '500.00',
          validFrom: '2026-01-01',
        },
      );
      expect(getEmployeeById).toHaveBeenCalledWith(TENANT_ID, EMP_ID, {
        includeSensitive: false,
      });
      expect(createContract).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          actorUserId: USER_ID,
        }),
      );

      await expect(
        controller.updateContract(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          EMP_ID,
          'bad-contract-uuid',
          { status: 'EXPIRED' },
        ),
      ).rejects.toThrow(BadRequestException);

      await controller.updateContract(
        TENANT_ID,
        hrAdminUser,
        { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
        EMP_ID,
        CONTRACT_ID,
        { status: 'EXPIRED' },
      );
      expect(updateContract).toHaveBeenCalledWith(
        TENANT_ID,
        EMP_ID,
        CONTRACT_ID,
        expect.objectContaining({
          status: 'EXPIRED',
          actorUserId: USER_ID,
        }),
      );
    });

    it('exports UTF-8 BOM CSV on GET /employees/:employeeId/contracts/export with strict salary masking & CWE-1236 neutralization', async () => {
      const getEmployeeById = vi.fn().mockResolvedValue({
        employeeId: EMP_ID,
        userId: USER_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
      });
      const listContracts = vi.fn().mockImplementation(
        async (_t: string, _e: string, opts?: { includeSalary?: boolean }) => [
          {
            contractId: CONTRACT_ID,
            tenantId: TENANT_ID,
            employeeId: EMP_ID,
            contractType: 'FDC',
            payBasis: 'MONTHLY_FIXED',
            baseSalary: opts?.includeSalary ? '=650.00' : null,
            salaryCurrency: opts?.includeSalary ? 'USD' : null,
            validFrom: new Date('2026-01-01T00:00:00.000Z'),
            validTo: new Date('2026-12-31T00:00:00.000Z'),
            systemValidFrom: new Date('2026-01-01T00:00:00.000Z'),
            supersedesContractId: null,
            version: 1,
            cumulativeFdcMonths: 12,
            priorCumulativeFdcMonths: 6,
            priorFdcStartDate: new Date('2025-07-01T00:00:00.000Z'),
            priorFdcGrossWagesTotal: opts?.includeSalary ? 3000 : null,
            probationMonths: 3,
            tacitUdcConversionPending: false,
            status: 'RUNNING',
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            updatedAt: new Date('2026-01-01T00:00:00.000Z'),
          },
        ],
      );

      const controller = new ContractsController({
        getEmployeeById,
        listContracts,
      } as unknown as CoreHrService);

      // Revoked HR_ADMIN without Sensitive grant -> salary columns MUST be blank
      const maskedCsv = await controller.exportContracts(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: false,
          },
        },
        EMP_ID,
      );
      expect(maskedCsv.startsWith(UTF8_BOM)).toBe(true);
      expect(maskedCsv).not.toContain('650.00');
      expect(maskedCsv).not.toContain('3000');

      // Custom role WITH Sensitive grant -> salary included and CWE-1236 formula escaped
      const unmaskedCsv = await controller.exportContracts(
        TENANT_ID,
        customSalaryReviewerUser,
        {
          rbacContext: {
            effectiveScope: 'TENANT',
            actorUserId: USER_ID,
            hasSensitiveSalaryGrant: true,
          },
        },
        EMP_ID,
      );
      expect(unmaskedCsv.startsWith(UTF8_BOM)).toBe(true);
      expect(unmaskedCsv).toContain("'=650.00");
      expect(unmaskedCsv).toContain(',USD,');
      expect(unmaskedCsv).toContain(',3000,');

      // Security headers & RBAC metadata parity
      const headers = Reflect.getMetadata(
        HEADERS_METADATA,
        ContractsController.prototype.exportContracts,
      ) as Array<{ name: string; value: string }>;
      expect(headers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'Content-Type',
            value: 'text/csv; charset=utf-8',
          }),
          expect.objectContaining({
            name: 'Cache-Control',
            value: 'no-store',
          }),
          expect.objectContaining({
            name: 'X-Content-Type-Options',
            value: 'nosniff',
          }),
        ]),
      );
      const exportPerm = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        ContractsController.prototype.exportContracts,
      ) as PermissionRequirement;
      const listPerm = Reflect.getMetadata(
        REQUIRE_PERMISSION_KEY,
        ContractsController.prototype.listContracts,
      ) as PermissionRequirement;
      expect(exportPerm).toEqual(listPerm);
    });
  });

  describe('BranchesController, DepartmentsController & TenantsController — UUID pipes, scope exports & audit actor', () => {
    it('exports scoped branches CSV with UTF-8 BOM + CWE-1236 neutralization and validates UUID on PATCH :id', async () => {
      const now = new Date('2026-01-01T00:00:00.000Z');
      const listBranches = vi.fn().mockResolvedValue([
        {
          branchId: BRANCH_ID,
          tenantId: TENANT_ID,
          branchName: '=CMD() Phnom Penh HQ សាខាភ្នំពេញ',
          isPilot: true,
          radiusMeters: 150,
          deviceIps: ['192.168.1.10'],
          latitude: 11.5564,
          longitude: 104.9282,
          geofencePolygon: null,
          createdAt: now,
          updatedAt: now,
        },
        {
          branchId: BRANCH_2_ID,
          tenantId: TENANT_ID,
          branchName: 'Prek Pnov Branch',
          isPilot: false,
          radiusMeters: 200,
          deviceIps: [],
          latitude: 11.65,
          longitude: 104.86,
          geofencePolygon: null,
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const createBranch = vi.fn().mockResolvedValue({ branchId: BRANCH_ID });
      const updateBranch = vi.fn().mockResolvedValue({ branchId: BRANCH_ID });

      const controller = new BranchesController({
        listBranches,
        createBranch,
        updateBranch,
      } as unknown as CoreHrService);

      // BRANCH scope sees only own branch in export
      const csv = await controller.exportBranches(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'BRANCH',
            actorUserId: USER_ID,
            actorBranchId: BRANCH_ID,
          },
        },
      );
      expect(csv.startsWith(UTF8_BOM)).toBe(true);
      expect(csv).toContain("'=CMD() Phnom Penh HQ សាខាភ្នំពេញ");
      expect(csv).not.toContain('Prek Pnov Branch');

      // Rejects invalid limit and invalid UUID on PATCH :id
      await expect(
        controller.listBranches(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          undefined,
          undefined,
          undefined,
          '0',
        ),
      ).rejects.toThrow(BadRequestException);

      expect(() =>
        controller.updateBranch(TENANT_ID, hrAdminUser, 'not-a-uuid', {
          branchName: 'HQ',
        }),
      ).toThrow(BadRequestException);

      // Forwards actorUserId on create & update
      await controller.createBranch(TENANT_ID, hrAdminUser, {
        branchName: 'HQ',
      });
      expect(createBranch).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          branchName: 'HQ',
          actorUserId: USER_ID,
        }),
      );

      await controller.updateBranch(TENANT_ID, hrAdminUser, BRANCH_ID, {
        branchName: 'HQ Main',
      });
      expect(updateBranch).toHaveBeenCalledWith(
        TENANT_ID,
        BRANCH_ID,
        expect.objectContaining({
          branchName: 'HQ Main',
          actorUserId: USER_ID,
        }),
      );

      // Verify export route path metadata & same permission as GET /branches
      expect(
        Reflect.getMetadata(
          PATH_METADATA,
          BranchesController.prototype.exportBranches,
        ),
      ).toBe('export');
      expect(
        Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          BranchesController.prototype.exportBranches,
        ),
      ).toEqual(
        Reflect.getMetadata(
          REQUIRE_PERMISSION_KEY,
          BranchesController.prototype.listBranches,
        ),
      );
    });

    it('exports scoped departments CSV, validates optional branchId/parentDeptId UUIDs, blocks cross-branch query, and forwards actorUserId', async () => {
      const now = new Date('2026-01-01T00:00:00.000Z');
      const listDepartments = vi.fn().mockResolvedValue([
        {
          departmentId: DEPT_ID,
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          parentDeptId: null,
          deptName: '+SUM(A1) Production ផលិតកម្ម',
          costCenterCode: 'CC-PROD',
          createdAt: now,
          updatedAt: now,
        },
        {
          departmentId: DEPT_2_ID,
          tenantId: TENANT_ID,
          branchId: BRANCH_2_ID,
          parentDeptId: null,
          deptName: 'Logistics',
          costCenterCode: 'CC-LOG',
          createdAt: now,
          updatedAt: now,
        },
      ]);
      const createDepartment = vi.fn().mockResolvedValue({ departmentId: DEPT_ID });
      const updateDepartment = vi.fn().mockResolvedValue({ departmentId: DEPT_ID });

      const controller = new DepartmentsController({
        listDepartments,
        createDepartment,
        updateDepartment,
      } as unknown as CoreHrService);

      // Malformed optional branchId UUID -> 400
      await expect(
        controller.listDepartments(
          TENANT_ID,
          hrAdminUser,
          { rbacContext: { effectiveScope: 'TENANT', actorUserId: USER_ID } },
          undefined,
          undefined,
          undefined,
          undefined,
          'not-a-uuid',
        ),
      ).rejects.toThrow(BadRequestException);

      // Cross-branch query under BRANCH scope -> 403
      await expect(
        controller.exportDepartments(
          TENANT_ID,
          hrAdminUser,
          {
            rbacContext: {
              effectiveScope: 'BRANCH',
              actorUserId: USER_ID,
              actorBranchId: BRANCH_ID,
            },
          },
          undefined,
          BRANCH_2_ID,
        ),
      ).rejects.toThrow(ForbiddenException);

      // GROUP scope exports only own department with CWE-1236 neutralization
      const csv = await controller.exportDepartments(
        TENANT_ID,
        hrAdminUser,
        {
          rbacContext: {
            effectiveScope: 'GROUP',
            actorUserId: USER_ID,
            actorDepartmentId: DEPT_ID,
          },
        },
      );
      expect(csv.startsWith(UTF8_BOM)).toBe(true);
      expect(csv).toContain("'+SUM(A1) Production ផលិតកម្ម");
      expect(csv).not.toContain('Logistics');

      // PATCH :id rejects malformed UUID
      expect(() =>
        controller.updateDepartment(TENANT_ID, hrAdminUser, 'bad-id', {
          deptName: 'Updated',
        }),
      ).toThrow(BadRequestException);

      await controller.createDepartment(TENANT_ID, hrAdminUser, {
        deptName: 'Engineering',
      });
      expect(createDepartment).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          deptName: 'Engineering',
          actorUserId: USER_ID,
        }),
      );

      await controller.updateDepartment(TENANT_ID, hrAdminUser, DEPT_ID, {
        deptName: 'Engineering QA',
      });
      expect(updateDepartment).toHaveBeenCalledWith(
        TENANT_ID,
        DEPT_ID,
        expect.objectContaining({
          deptName: 'Engineering QA',
          actorUserId: USER_ID,
        }),
      );
    });

    it('forwards actorUserId on TenantsController.updateCurrentTenant and fails closed without user', async () => {
      const updateTenant = vi.fn().mockResolvedValue({ tenantId: TENANT_ID });
      const controller = new TenantsController({
        updateTenant,
      } as unknown as CoreHrService);

      expect(() =>
        controller.updateCurrentTenant(TENANT_ID, undefined, {
          companyName: 'JL Enterprise',
        }),
      ).toThrow(ForbiddenException);

      await controller.updateCurrentTenant(TENANT_ID, hrAdminUser, {
        companyName: 'JL Enterprise Updated',
      });
      expect(updateTenant).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          companyName: 'JL Enterprise Updated',
          actorUserId: USER_ID,
        }),
      );
    });
  });
});

