import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../../../common/decorators';
import type { CoreHrService } from '../services/core-hr.service';
import { ContractsController } from './contracts.controller';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EMP_ID = '44444444-4444-4444-8444-444444444441';
const BRANCH_ID = '22222222-2222-4222-8222-222222222221';
const DEPT_ID = '33333333-3333-4333-8333-333333333331';
const USER_ID = '55555555-5555-4555-8555-555555555551';

const mockUser: AuthenticatedUser = {
  userId: USER_ID,
  email: 'hr@jl-enterprise.kh',
  tenantId: TENANT_ID,
  sessionId: '66666666-6666-4666-8666-666666666661',
  tokenVersion: 1,
  roleKeys: ['HR_ADMIN'],
};

describe('ContractsController — Wave 3 scope, UUID, limit & sorting hardening', () => {
  it('enforces fail-closed scope, UUID validation, limit validation, and null-last validTo sorting', async () => {
    const getEmployeeById = vi.fn().mockResolvedValue({
      employeeId: EMP_ID,
      userId: USER_ID,
      branchId: BRANCH_ID,
      departmentId: DEPT_ID,
    });
    const listContracts = vi.fn().mockResolvedValue([
      {
        contractId: '77777777-7777-4777-8777-777777777771',
        contractType: 'UDC',
        payBasis: 'MONTHLY_FIXED',
        status: 'RUNNING',
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: null,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        version: 1,
      },
      {
        contractId: '77777777-7777-4777-8777-777777777772',
        contractType: 'FDC',
        payBasis: 'MONTHLY_FIXED',
        status: 'EXPIRED',
        validFrom: new Date('2025-01-01T00:00:00.000Z'),
        validTo: new Date('2025-12-31T00:00:00.000Z'),
        createdAt: new Date('2025-01-01T00:00:00.000Z'),
        version: 1,
      },
    ]);
    const createContract = vi.fn();

    const controller = new ContractsController({
      getEmployeeById,
      listContracts,
      createContract,
    } as unknown as CoreHrService);

    await expect(
      controller.listContracts(TENANT_ID, mockUser, {}, 'not-a-uuid'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      controller.listContracts(
        TENANT_ID,
        mockUser,
        {},
        EMP_ID,
        undefined,
        undefined,
        undefined,
        '0',
      ),
    ).rejects.toThrow(BadRequestException);

    const sorted = await controller.listContracts(
      TENANT_ID,
      mockUser,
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

    // Always verifies employee belongs to tenant even on TENANT scope
    await controller.createContract(
      TENANT_ID,
      mockUser,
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
  });
});
