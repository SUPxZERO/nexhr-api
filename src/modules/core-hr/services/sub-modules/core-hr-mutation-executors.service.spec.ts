import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { createUnitOfWork } from '../../../../common/types/unit-of-work';
import { ApprovalRegistryService } from '../../../../core/approvals';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import type { ICoreHrRepository } from '../../data-access/interfaces/core-hr.repository.interface';
import { CoreHrMutationExecutorsService } from './core-hr-mutation-executors.service';

const TENANT_ID = '00000000-0000-4000-8000-000000000001';
const EMP_ID = '00000000-0000-4000-8000-000000000010';
const CONTRACT_ID = '00000000-0000-4000-8000-000000000020';
const BRANCH_ID = '00000000-0000-4000-8000-000000000030';
const DEPT_ID = '00000000-0000-4000-8000-000000000040';
const REQUESTER_ID = '00000000-0000-4000-8000-000000000100';
const APPROVER_ID = '00000000-0000-4000-8000-000000000200';

function createCrypto(): FieldEncryptionService {
  return new FieldEncryptionService({
    piiKey: 'a'.repeat(64),
    telegramKey: 'b'.repeat(64),
  });
}

function createMockRepo(): ICoreHrRepository {
  return {
    findTenantById: vi.fn(),
    updateTenant: vi.fn(),
    listBranches: vi.fn(),
    findBranchById: vi.fn(),
    createBranch: vi.fn(),
    updateBranch: vi.fn(),
    listDepartments: vi.fn(),
    findDepartmentById: vi.fn(),
    createDepartment: vi.fn(),
    updateDepartment: vi.fn(),
    listEmployees: vi.fn(),
    findEmployeeById: vi.fn(),
    createEmployee: vi.fn(),
    updateEmployee: vi.fn(),
    listContracts: vi.fn(),
    findContractById: vi.fn(),
    findContractByIdOnly: vi.fn(),
    createContract: vi.fn(),
    updateContract: vi.fn(),
    executeOffboardingBundle: vi.fn(),
    listAssets: vi.fn(),
    createAsset: vi.fn(),
    returnAsset: vi.fn(),
    listDocuments: vi.fn(),
    createDocument: vi.fn(),
    listTransfers: vi.fn(),
    createTransfer: vi.fn(),
    listWarnings: vi.fn(),
    createWarning: vi.fn(),
    createOpeningBalancesAtomic: vi.fn(),
    writeAuditLog: vi.fn().mockResolvedValue({ auditId: 'worm-1' }),
  } as unknown as ICoreHrRepository;
}

describe('CoreHrMutationExecutorsService (Pattern B Maker-Checker)', () => {
  it('registers all core-hr Pattern B executors on ApprovalRegistryService in OnModuleInit', () => {
    const repo = createMockRepo();
    const crypto = createCrypto();
    const registry = new ApprovalRegistryService();
    const service = new CoreHrMutationExecutorsService(repo, crypto, registry);

    service.onModuleInit();

    expect(registry.listRegisteredExecutorActionIds()).toEqual([
      'core-hr.branches.create',
      'core-hr.contracts.create',
      'core-hr.contracts.salary.update',
      'core-hr.departments.write',
      'core-hr.employees.bank.update',
      'core-hr.employees.identity.update',
      'core-hr.employees.offboard',
      'core-hr.employees.update',
      'core-hr.tenant.update',
    ]);
  });

  it('commits approved contract salary update with v2 AAD encryption and zero plaintext in WORM audit', async () => {
    const repo = createMockRepo();
    const crypto = createCrypto();
    const registry = new ApprovalRegistryService();
    const service = new CoreHrMutationExecutorsService(repo, crypto, registry);
    service.onModuleInit();

    const oldSalaryEnc = crypto.encrypt(
      '650.00',
      FieldEncryptionService.formatAad(TENANT_ID, 'employment_contracts', 'base_salary_enc'),
    );
    vi.mocked(repo.findContractByIdOnly!).mockResolvedValue({
      contractId: CONTRACT_ID,
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      contractType: 'UDC',
      payBasis: 'MONTHLY_FIXED',
      baseSalaryEnc: oldSalaryEnc,
      salaryCurrency: 'USD',
      validFrom: new Date('2025-01-01'),
      validTo: null,
      status: 'ACTIVE',
      version: 2,
    } as never);
    vi.mocked(repo.findEmployeeById).mockResolvedValue({
      employeeId: EMP_ID,
      userId: '00000000-0000-4000-8000-000000000099',
      branchId: BRANCH_ID,
      departmentId: DEPT_ID,
      version: 1,
    } as never);
    vi.mocked(repo.updateContract).mockImplementation(async (_t, _e, _c, data) => ({
      contractId: CONTRACT_ID,
      tenantId: TENANT_ID,
      employeeId: EMP_ID,
      contractType: 'UDC',
      payBasis: 'MONTHLY_FIXED',
      baseSalaryEnc: data.baseSalaryEnc!,
      salaryCurrency: data.salaryCurrency ?? 'USD',
      validFrom: new Date('2025-01-01'),
      validTo: null,
      status: 'ACTIVE',
      version: 3,
    } as never));

    const executor = registry.requireMutationExecutor('core-hr.contracts.salary.update');
    const uow = createUnitOfWork(TENANT_ID, {});

    const before = await executor.loadBeforeSnapshot(uow, TENANT_ID, CONTRACT_ID);
    expect(before.version).toBe(2);
    expect(before.snapshot?.baseSalary).toBe('650.00');
    expect(before.branchId).toBe(BRANCH_ID);

    const res = await executor.execute(uow, TENANT_ID, {
      entityId: CONTRACT_ID,
      payload: { baseSalary: '925.50', salaryCurrency: 'usd' },
      actorUserId: REQUESTER_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: 'cr-sal-1',
      workflowId: 'wf-sal-1',
    });

    expect(res.entityId).toBe(CONTRACT_ID);
    const updateCall = vi.mocked(repo.updateContract).mock.calls[0];
    expect(updateCall[4]).toBe(uow);
    const savedEnc = updateCall[3].baseSalaryEnc!;
    expect(crypto.isV2Encrypted(savedEnc)).toBe(true);
    expect(
      crypto.decryptStrict(
        savedEnc,
        FieldEncryptionService.formatAad(TENANT_ID, 'employment_contracts', 'base_salary_enc'),
      ),
    ).toBe('925.50');

    // WORM audit must NEVER contain plaintext salary amount
    const auditPayload = JSON.stringify(vi.mocked(repo.writeAuditLog!).mock.calls[0][0]);
    expect(auditPayload).not.toContain('925.50');
    expect(auditPayload).toContain('CONTRACT_SALARY_APPROVED_UPDATED');

    // Invalid salary rejected
    await expect(
      executor.execute(uow, TENANT_ID, {
        entityId: CONTRACT_ID,
        payload: { baseSalary: '-100' },
        actorUserId: REQUESTER_ID,
        approverUserId: APPROVER_ID,
        changeRequestId: 'cr-sal-bad',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('commits approved bank and identity field updates with v2 AAD encryption inside UnitOfWork', async () => {
    const repo = createMockRepo();
    const crypto = createCrypto();
    const registry = new ApprovalRegistryService();
    const service = new CoreHrMutationExecutorsService(repo, crypto, registry);
    service.onModuleInit();

    vi.mocked(repo.updateEmployee).mockImplementation(async (_t, id, data) => ({
      employeeId: id,
      tenantId: TENANT_ID,
      employeeCode: 'EMP-001',
      bankCode: data.bankCode ?? 'ABA',
      status: 'ACTIVE',
    } as never));

    const uow = createUnitOfWork(TENANT_ID, {});

    // Bank executor
    const bankExec = registry.requireMutationExecutor('core-hr.employees.bank.update');
    await bankExec.execute(uow, TENANT_ID, {
      entityId: EMP_ID,
      payload: { bankCode: 'ABA', bankAccount: '000123456' },
      actorUserId: REQUESTER_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: 'cr-bank-1',
    });

    const bankCall = vi.mocked(repo.updateEmployee).mock.calls[0];
    expect(bankCall[3]).toBe(uow);
    expect(
      crypto.decryptStrict(
        bankCall[2].bankAccountEnc!,
        FieldEncryptionService.formatAad(TENANT_ID, 'employees', 'bank_account_enc'),
      ),
    ).toBe('000123456');

    // Identity executor (conditional helper)
    const identityExec = service.getEmployeeIdentityExecutor();
    expect(identityExec.actionId).toBe('core-hr.employees.identity.update');
    await identityExec.execute(uow, TENANT_ID, {
      entityId: EMP_ID,
      payload: { nationalId: '010998877', nssfId: 'NSSF-88', dependentsCount: 2 },
      actorUserId: REQUESTER_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: 'cr-id-1',
    });

    const idCall = vi.mocked(repo.updateEmployee).mock.calls[1];
    expect(idCall[3]).toBe(uow);
    expect(idCall[2].nssfId).toBe('NSSF-88');
    expect(idCall[2].dependentsCount).toBe(2);
    expect(
      crypto.decryptStrict(
        idCall[2].nationalIdEnc!,
        FieldEncryptionService.formatAad(TENANT_ID, 'employees', 'national_id_enc'),
      ),
    ).toBe('010998877');
  });

  it('commits approved offboarding inside uow and propagates LAST_OWNER_LOCKOUT', async () => {
    const repo = createMockRepo();
    const crypto = createCrypto();
    const registry = new ApprovalRegistryService();
    const service = new CoreHrMutationExecutorsService(repo, crypto, registry);
    service.onModuleInit();

    vi.mocked(repo.executeOffboardingBundle).mockResolvedValueOnce({
      employeeId: EMP_ID,
      status: 'TERMINATED',
      departureReason: 'RESIGNATION',
      contractsClosedCount: 1,
      userAccountDeactivated: true,
      auditId: 'worm-off-1',
    } as never);

    const uow = createUnitOfWork(TENANT_ID, {});
    const offExec = registry.requireMutationExecutor('core-hr.employees.offboard');
    const out = await offExec.execute(uow, TENANT_ID, {
      entityId: EMP_ID,
      payload: {
        terminationDate: '2026-07-31',
        departureReason: 'RESIGNATION',
        reasonNote: 'Approved exit',
      },
      actorUserId: REQUESTER_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: 'cr-off-1',
    });

    expect(out.entityId).toBe(EMP_ID);
    expect(out.summary?.status).toBe('TERMINATED');
    expect(vi.mocked(repo.executeOffboardingBundle).mock.calls[0][1]).toBe(uow);

    vi.mocked(repo.executeOffboardingBundle).mockRejectedValueOnce(
      new ConflictException('LAST_OWNER_LOCKOUT: cannot offboard sole tenant owner'),
    );
    await expect(
      offExec.execute(uow, TENANT_ID, {
        entityId: EMP_ID,
        payload: { terminationDate: '2026-07-31', departureReason: 'DISMISSAL' },
        actorUserId: REQUESTER_ID,
        approverUserId: APPROVER_ID,
        changeRequestId: 'cr-off-2',
      }),
    ).rejects.toThrow('LAST_OWNER_LOCKOUT');
  });

  it('commits approved branch & department create/update mutations inside UnitOfWork', async () => {
    const repo = createMockRepo();
    const crypto = createCrypto();
    const registry = new ApprovalRegistryService();
    const service = new CoreHrMutationExecutorsService(repo, crypto, registry);
    service.onModuleInit();

    vi.mocked(repo.createBranch).mockResolvedValue({
      branchId: BRANCH_ID,
      branchName: 'Siem Reap Hub',
    } as never);
    vi.mocked(repo.updateDepartment).mockResolvedValue({
      departmentId: DEPT_ID,
      deptName: 'Operations',
    } as never);

    const uow = createUnitOfWork(TENANT_ID, {});
    const branchRes = await registry
      .requireMutationExecutor('core-hr.branches.create')
      .execute(uow, TENANT_ID, {
        entityId: null,
        payload: { branchName: 'Siem Reap Hub', isPilot: true, radiusMeters: 200 },
        actorUserId: REQUESTER_ID,
        approverUserId: APPROVER_ID,
        changeRequestId: 'cr-br-1',
      });
    expect(branchRes.entityId).toBe(BRANCH_ID);
    expect(vi.mocked(repo.createBranch).mock.calls[0][1]).toBe(uow);

    const deptRes = await registry
      .requireMutationExecutor('core-hr.departments.write')
      .execute(uow, TENANT_ID, {
        entityId: DEPT_ID,
        payload: { deptName: 'Operations', defaultApproverRef: 'ROLE:HR_MGR' },
        actorUserId: REQUESTER_ID,
        approverUserId: APPROVER_ID,
        changeRequestId: 'cr-dept-1',
      });
    expect(deptRes.entityId).toBe(DEPT_ID);
    expect(vi.mocked(repo.updateDepartment).mock.calls[0][3]).toBe(uow);
  });
});
