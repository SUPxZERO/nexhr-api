import { describe, expect, it, vi } from 'vitest';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import type {
  ContractWithPriorTenureRecord,
  EmployeeRecord,
  ICoreHrRepository,
  OffboardingBundleResult,
} from '../data-access/interfaces/core-hr.repository.interface';
import {
  createBranchSchema,
  createContractSchema,
  createDepartmentSchema,
  createEmployeeSchema,
  executeOffboardingBundleSchema,
  listEmployeesQuerySchema,
  saveOpeningBalancesSchema,
  updateTenantSchema,
} from '../api/dto/core-hr.dto';
import { CoreHrService } from './core-hr.service';
import { BiTemporalContractFdcService } from './sub-modules/bitemporal-contract-fdc.service';
import {
  EMPLOYEE_OFFBOARDED_EVENT,
  EmployeeLifecycleService,
} from './sub-modules/employee-lifecycle.service';
import { ExtendedEmployeeAssetsService } from './sub-modules/extended-employee-assets.service';
import { MigrationOpeningBalancesService } from './sub-modules/migration-opening-balances.service';
import { TenantOrgHierarchyService } from './sub-modules/tenant-org-hierarchy.service';

const TEST_PII_KEY = Buffer.alloc(32, 7).toString('base64');
const TEST_TG_KEY = Buffer.alloc(32, 9).toString('base64');

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const BRANCH_ID = '22222222-2222-4222-8222-222222222222';
const DEPT_ID = '33333333-3333-4333-8333-333333333333';
const EMP_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const CONTRACT_ID = '66666666-6666-4666-8666-666666666666';

function createMockRepository(): ICoreHrRepository {
  return {
    findTenantById: vi.fn(),
    updateTenant: vi.fn(),
    getTenantSummary: vi.fn(),
    listBranches: vi.fn(),
    findBranchById: vi.fn(),
    createBranch: vi.fn(),
    updateBranch: vi.fn(),
    upsertBranch: vi.fn(),
    listDepartments: vi.fn(),
    findDepartmentById: vi.fn(),
    createDepartment: vi.fn(),
    updateDepartment: vi.fn(),
    listEmployees: vi.fn(),
    findEmployeeById: vi.fn(),
    createEmployee: vi.fn(),
    updateEmployee: vi.fn(),
    upsertEmployee: vi.fn(),
    findContractsWithPriorTenure: vi.fn(),
    findContractById: vi.fn(),
    createContract: vi.fn(),
    updateContract: vi.fn(),
    saveOpeningBalances: vi.fn(),
    executeOffboardingBundle: vi.fn(),
  };
}

function makeContract(
  overrides: Partial<ContractWithPriorTenureRecord>,
  fieldEncryption: FieldEncryptionService,
): ContractWithPriorTenureRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    contractId: CONTRACT_ID,
    tenantId: TENANT_ID,
    employeeId: EMP_ID,
    contractType: 'FDC',
    payBasis: 'MONTHLY_FIXED',
    baseSalaryEnc: fieldEncryption.encrypt('450.00'),
    salaryCurrency: 'USD',
    validFrom: now,
    validTo: new Date('2026-12-31T00:00:00.000Z'),
    systemValidFrom: now,
    supersedesContractId: null,
    version: 1,
    cumulativeFdcMonths: 12,
    priorCumulativeFdcMonths: 0,
    priorFdcStartDate: null,
    priorFdcGrossWagesTotal: 0,
    probationMonths: 2,
    tacitUdcConversionPending: false,
    status: 'RUNNING',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeEmployee(overrides: Partial<EmployeeRecord> = {}): EmployeeRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    employeeId: EMP_ID,
    tenantId: TENANT_ID,
    branchId: BRANCH_ID,
    departmentId: DEPT_ID,
    managerId: null,
    userId: '77777777-7777-4777-8777-777777777777',
    employeeCode: 'EMP-0001',
    fullNameEn: 'Sok Dara',
    fullNameKh: 'សុខ ដារ៉ា',
    nationalIdEnc: null,
    nssfId: 'NSSF-100',
    bankCode: 'ABA',
    bankAccountEnc: null,
    dependentsCount: 0,
    residencyStatus: 'RESIDENT',
    enableSalaryTax: true,
    enableSeniority: true,
    payGroupId: null,
    devicePin: '1001',
    version: 1,
    hireDate: now,
    terminationDate: null,
    departureReason: null,
    status: 'ACTIVE',
    opening6mWageHistory: null,
    openingWorkedDaysInSemester: 0,
    openingLeaveBalances: null,
    customFields: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildService() {
  const repository = createMockRepository();
  const fieldEncryption = new FieldEncryptionService({
    piiKey: TEST_PII_KEY,
    telegramKey: TEST_TG_KEY,
  });
  const eventEmitter = new EventEmitter2();
  const tenantOrgHierarchy = new TenantOrgHierarchyService(repository);
  const biTemporalContractFdc = new BiTemporalContractFdcService(
    repository,
    fieldEncryption,
  );
  const employeeLifecycle = new EmployeeLifecycleService(
    repository,
    eventEmitter,
    fieldEncryption,
    biTemporalContractFdc,
  );
  const migrationOpeningBalances = new MigrationOpeningBalancesService(
    repository,
  );
  const extendedEmployeeAssets = new ExtendedEmployeeAssetsService();

  const service = new CoreHrService(
    tenantOrgHierarchy,
    employeeLifecycle,
    biTemporalContractFdc,
    migrationOpeningBalances,
    extendedEmployeeAssets,
  );

  return { service, repository, fieldEncryption, eventEmitter };
}

describe('CoreHrService', () => {
  describe('FDC 24-month cap alerts', () => {
    it('returns null alert when cumulative FDC is under 21 months', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract({ cumulativeFdcMonths: 12, priorCumulativeFdcMonths: 6 }, fieldEncryption),
      ]);

      const evaluation = await service.evaluateFdcTenure(TENANT_ID, EMP_ID);
      expect(evaluation.totalCumulativeFdcMonths).toBe(18);
      expect(evaluation.remainingMonths).toBe(6);
      expect(evaluation.fdcCapAlert).toBeNull();
      expect(evaluation.tacitUdcConversionPending).toBe(false);
    });

    it('returns WARN_90D_CAP when cumulative FDC is at 21 months', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract({ cumulativeFdcMonths: 15, priorCumulativeFdcMonths: 6 }, fieldEncryption),
      ]);

      const evaluation = await service.evaluateFdcTenure(TENANT_ID, EMP_ID);
      expect(evaluation.totalCumulativeFdcMonths).toBe(21);
      expect(evaluation.remainingMonths).toBe(3);
      expect(evaluation.fdcCapAlert).toBe('WARN_90D_CAP');
      expect(evaluation.tacitUdcConversionPending).toBe(false);
      expect(evaluation.alertThresholdDays).toBe(90);
    });

    it('returns TACIT_UDC_CONVERSION_PENDING when cumulative FDC reaches 24 months', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract({ cumulativeFdcMonths: 18, priorCumulativeFdcMonths: 6 }, fieldEncryption),
      ]);

      const evaluation = await service.evaluateFdcTenure(TENANT_ID, EMP_ID);
      expect(evaluation.totalCumulativeFdcMonths).toBe(24);
      expect(evaluation.remainingMonths).toBe(0);
      expect(evaluation.fdcCapAlert).toBe('TACIT_UDC_CONVERSION_PENDING');
      expect(evaluation.tacitUdcConversionPending).toBe(true);
    });
  });

  describe('PII & salary encryption/decryption', () => {
    it('encrypts nationalId and bankAccount on createEmployee and returns masked values', async () => {
      const { service, repository, fieldEncryption } = buildService();
      let capturedInput: Record<string, unknown> | undefined;

      vi.mocked(repository.createEmployee).mockImplementation(async (input) => {
        capturedInput = input as unknown as Record<string, unknown>;
        return makeEmployee({
          nationalIdEnc: input.nationalIdEnc ?? null,
          bankAccountEnc: input.bankAccountEnc ?? null,
        });
      });

      const created = await service.createEmployee({
        tenantId: TENANT_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        employeeCode: 'EMP-0001',
        fullNameEn: 'Sok Dara',
        fullNameKh: 'សុខ ដារ៉ា',
        nationalIdEnc: '0123456789',
        bankAccountEnc: '0009991234',
        hireDate: new Date('2026-01-01'),
      });

      expect(typeof capturedInput?.nationalIdEnc).toBe('string');
      expect(fieldEncryption.isEncrypted(capturedInput?.nationalIdEnc as string)).toBe(true);
      expect(fieldEncryption.isEncrypted(capturedInput?.bankAccountEnc as string)).toBe(true);
      expect(created.nationalIdMasked).toBe('******6789');
      expect(created.bankAccountMasked).toBe('******1234');
      expect('nationalIdEnc' in created).toBe(false);
      expect('bankAccountEnc' in created).toBe(false);
    });

    it('decrypts employee detail mask and active contract salary on getEmployeeById', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findEmployeeById).mockResolvedValue(
        makeEmployee({
          nationalIdEnc: fieldEncryption.encrypt('0987654321'),
          bankAccountEnc: fieldEncryption.encrypt('1112223334'),
        }),
      );
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          {
            baseSalaryEnc: fieldEncryption.encrypt('750.50'),
            cumulativeFdcMonths: 22,
          },
          fieldEncryption,
        ),
      ]);

      const detail = await service.getEmployeeById(TENANT_ID, EMP_ID);
      expect(detail.nationalIdMasked).toBe('******4321');
      expect(detail.bankAccountMasked).toBe('******3334');
      expect(detail.activeContract?.baseSalary).toBe('750.50');
      expect(detail.fdcTenure.fdcCapAlert).toBe('WARN_90D_CAP');
    });

    it('encrypts baseSalary on createContract and flags tacit UDC conversion at >=24m', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract({ cumulativeFdcMonths: 18 }, fieldEncryption),
      ]);

      let storedEnc = '';
      let storedTacit = false;
      vi.mocked(repository.createContract).mockImplementation(async (input) => {
        storedEnc = input.baseSalaryEnc;
        storedTacit = Boolean(input.tacitUdcConversionPending);
        return makeContract(
          {
            baseSalaryEnc: input.baseSalaryEnc,
            cumulativeFdcMonths: input.cumulativeFdcMonths ?? 0,
            tacitUdcConversionPending: Boolean(input.tacitUdcConversionPending),
          },
          fieldEncryption,
        );
      });

      const created = await service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'FDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: '520.00',
        validFrom: new Date('2026-07-01'),
        cumulativeFdcMonths: 6,
      });

      expect(fieldEncryption.isEncrypted(storedEnc)).toBe(true);
      expect(storedTacit).toBe(true);
      expect(created.baseSalary).toBe('520.00');
      expect(created.tacitUdcConversionPending).toBe(true);
    });
  });

  describe('Offboarding kill switch & WORM audit', () => {
    it('emits core-hr.employee.offboarded with auditId and forwards actorUserId', async () => {
      const { service, repository, eventEmitter } = buildService();
      const offboardResult: OffboardingBundleResult = {
        employeeId: EMP_ID,
        tenantId: TENANT_ID,
        status: 'TERMINATED',
        terminationDate: new Date('2026-12-31T00:00:00.000Z'),
        departureReason: 'RESIGNATION',
        contractsClosedCount: 1,
        userAccountDeactivated: true,
        biometricWipeQueued: true,
        auditId: '88888888-8888-4888-8888-888888888888',
      };
      vi.mocked(repository.executeOffboardingBundle).mockResolvedValue(offboardResult);

      const emitted: unknown[] = [];
      eventEmitter.on(EMPLOYEE_OFFBOARDED_EVENT, (payload) => emitted.push(payload));

      const result = await service.executeOffboardingBundle({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        terminationDate: new Date('2026-12-31T00:00:00.000Z'),
        departureReason: 'RESIGNATION',
        actorUserId: ACTOR_ID,
        reasonNote: 'Voluntary resignation',
      });

      expect(repository.executeOffboardingBundle).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: TENANT_ID, actorUserId: ACTOR_ID }),
      );
      expect(result.auditId).toBe(offboardResult.auditId);
      expect(emitted).toHaveLength(1);
      expect(emitted[0]).toMatchObject({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        departureReason: 'RESIGNATION',
        biometricWipeQueued: true,
        auditId: offboardResult.auditId,
      });
    });
  });

  describe('Opening balances batch import', () => {
    it('reports per-item success and validation failures', async () => {
      const { service, repository } = buildService();
      vi.mocked(repository.saveOpeningBalances).mockResolvedValue(makeEmployee());

      const res = await service.importOpeningBalances(TENANT_ID, [
        {
          employeeId: EMP_ID,
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: 120,
          openingLeaveBalances: [],
        },
        {
          employeeId: '99999999-9999-4999-8999-999999999999',
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: 200, // exceeds 156 cap
          openingLeaveBalances: [],
        },
      ]);

      expect(res.total).toBe(2);
      expect(res.succeeded).toBe(1);
      expect(res.failed).toBe(1);
      expect(res.results[0].ok).toBe(true);
      expect(res.results[1].ok).toBe(false);
    });
  });

  describe('Zero caller-supplied tenantId / actorUserId schemas', () => {
    it('rejects tenantId and actorUserId on all request & query Zod schemas', () => {
      expect(
        updateTenantSchema.safeParse({ tenantId: TENANT_ID, companyName: 'X' }).success,
      ).toBe(false);
      expect(
        createBranchSchema.safeParse({ tenantId: TENANT_ID, branchName: 'HQ' }).success,
      ).toBe(false);
      expect(
        createDepartmentSchema.safeParse({ tenantId: TENANT_ID, deptName: 'Ops' }).success,
      ).toBe(false);
      expect(
        listEmployeesQuerySchema.safeParse({ tenantId: TENANT_ID }).success,
      ).toBe(false);
      expect(
        createEmployeeSchema.safeParse({
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
          employeeCode: 'E1',
          fullNameEn: 'A',
          fullNameKh: 'ក',
          hireDate: '2026-01-01',
        }).success,
      ).toBe(false);
      expect(
        saveOpeningBalancesSchema.safeParse({
          tenantId: TENANT_ID,
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: 10,
          openingLeaveBalances: [],
        }).success,
      ).toBe(false);
      expect(
        executeOffboardingBundleSchema.safeParse({
          tenantId: TENANT_ID,
          actorUserId: ACTOR_ID,
          terminationDate: '2026-12-31',
          departureReason: 'RESIGNATION',
        }).success,
      ).toBe(false);
      expect(
        createContractSchema.safeParse({
          tenantId: TENANT_ID,
          contractType: 'FDC',
          baseSalary: '400',
          validFrom: '2026-01-01',
        }).success,
      ).toBe(false);
    });
  });
});
