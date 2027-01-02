import { inflateRawSync } from 'node:zlib';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { describe, expect, it, vi } from 'vitest';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { BulkItemStatus } from '../../../common/dto/bulk-action.dto';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import {
  inspectZipSafety,
  parseSpreadsheetUpload,
} from '../../../common/utils/excel-workbook.util';
import type {
  BranchRecord,
  ContractWithPriorTenureRecord,
  DepartmentRecord,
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
  importOpeningBalancesSchema,
  listEmployeesQuerySchema,
  saveOpeningBalancesSchema,
  updateContractSchema,
  updateEmployeeSchema,
  updateTenantSchema,
} from '../api/dto/core-hr.dto';
import { CoreHrService } from './core-hr.service';
import {
  BiTemporalContractFdcService,
  computeFdcDurationMonths,
} from './sub-modules/bitemporal-contract-fdc.service';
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
const BRANCH_2_ID = '22222222-2222-4222-8222-222222222229';
const DEPT_ID = '33333333-3333-4333-8333-333333333333';
const EMP_ID = '44444444-4444-4444-8444-444444444444';
const ACTOR_ID = '55555555-5555-4555-8555-555555555555';
const CONTRACT_ID = '66666666-6666-4666-8666-666666666666';
const USER_ID = '77777777-7777-4777-8777-777777777777';

function makeBranch(overrides: Partial<BranchRecord> = {}): BranchRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    branchId: BRANCH_ID,
    tenantId: TENANT_ID,
    branchName: 'JL Enterprise PP',
    isPilot: true,
    radiusMeters: 150,
    deviceIps: [],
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
    departmentId: DEPT_ID,
    tenantId: TENANT_ID,
    branchId: BRANCH_ID,
    parentDeptId: null,
    deptName: 'Production',
    costCenterCode: 'CC-PRODUCTION',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createMockRepository(): ICoreHrRepository {
  return {
    findTenantById: vi.fn().mockResolvedValue({
      tenantId: TENANT_ID,
      companyName: 'JL Enterprise',
      khmerName: 'សិប្បកម្ម ជេអិល',
      taxId: null,
      domainSlug: 'jl-enterprise',
      status: 'ACTIVE',
      defaultCurrency: 'USD',
      retentionPolicyJson: null,
      brandingJson: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    }),
    updateTenant: vi.fn(),
    getTenantSummary: vi.fn(),
    listBranches: vi.fn().mockResolvedValue([makeBranch()]),
    findBranchById: vi.fn().mockResolvedValue(makeBranch()),
    createBranch: vi.fn(),
    updateBranch: vi.fn(),
    upsertBranch: vi.fn(),
    listDepartments: vi.fn().mockResolvedValue([makeDepartment()]),
    findDepartmentById: vi.fn().mockResolvedValue(makeDepartment()),
    createDepartment: vi.fn(),
    updateDepartment: vi.fn(),
    listCustomFieldDefinitions: vi.fn().mockResolvedValue([]),
    listEmployees: vi.fn().mockResolvedValue([]),
    findEmployeeById: vi.fn(),
    findEmployeeByCode: vi.fn(),
    createEmployee: vi.fn(),
    createEmployeeWithContractAtomic: vi.fn(),
    importEmployeesWithContractsAtomic: vi.fn(),
    updateEmployee: vi.fn(),
    upsertEmployee: vi.fn(),
    hasActiveTenantMembership: vi.fn().mockResolvedValue(true),
    findContractsWithPriorTenure: vi.fn().mockResolvedValue([]),
    listContractsByEmployeeIds: vi.fn().mockResolvedValue([]),
    findContractById: vi.fn(),
    createContract: vi.fn(),
    updateContract: vi.fn(),
    saveOpeningBalances: vi.fn(),
    importOpeningBalancesAtomic: vi.fn(),
    executeOffboardingBundle: vi.fn(),
    writeAuditLog: vi.fn().mockResolvedValue('99999999-9999-4999-8999-999999999991'),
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
    userId: USER_ID,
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
    opening6mWageHistory: [
      { period: '2025-12', grossWage: 500, currency: 'USD', workedDays: 26 },
    ],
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
  describe('FDC 24-month cap alerts, Art. 67/68 statutory guards & status normalization', () => {
    it('computes exact inclusive calendar-month durations', () => {
      expect(
        computeFdcDurationMonths(
          new Date('2026-01-01T00:00:00.000Z'),
          new Date('2026-12-31T00:00:00.000Z'),
        ),
      ).toBe(12);
      expect(
        computeFdcDurationMonths(
          new Date('2026-07-01T00:00:00.000Z'),
          new Date('2026-12-31T00:00:00.000Z'),
        ),
      ).toBe(6);
      expect(
        computeFdcDurationMonths(
          new Date('2025-01-01T00:00:00.000Z'),
          new Date('2026-12-31T00:00:00.000Z'),
        ),
      ).toBe(24);
    });

    it('returns null alert when cumulative FDC is under 21 months', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          { cumulativeFdcMonths: 12, priorCumulativeFdcMonths: 6 },
          fieldEncryption,
        ),
      ]);

      const evaluation = await service.evaluateFdcTenure(TENANT_ID, EMP_ID);
      expect(evaluation.totalCumulativeFdcMonths).toBe(18);
      expect(evaluation.remainingMonths).toBe(6);
      expect(evaluation.fdcCapAlert).toBeNull();
      expect(evaluation.tacitUdcConversionPending).toBe(false);
    });

    it('computes JL-008 as 23m WARN_90D_CAP without double-counting priorCumulativeFdcMonths', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          {
            contractId: 'a0000000-0000-4000-8000-000000000001',
            cumulativeFdcMonths: 2,
            priorCumulativeFdcMonths: 18,
            status: 'EXPIRED',
          },
          fieldEncryption,
        ),
        makeContract(
          {
            contractId: 'a0000000-0000-4000-8000-000000000002',
            cumulativeFdcMonths: 3,
            priorCumulativeFdcMonths: 18,
            status: 'RUNNING',
          },
          fieldEncryption,
        ),
      ]);

      const evaluation = await service.evaluateFdcTenure(TENANT_ID, EMP_ID);
      expect(evaluation.totalCumulativeFdcMonths).toBe(23);
      expect(evaluation.remainingMonths).toBe(1);
      expect(evaluation.fdcCapAlert).toBe('WARN_90D_CAP');
      expect(evaluation.tacitUdcConversionPending).toBe(false);
    });

    it('returns TACIT_UDC_CONVERSION_PENDING when cumulative FDC reaches 24 months', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          { cumulativeFdcMonths: 18, priorCumulativeFdcMonths: 6 },
          fieldEncryption,
        ),
      ]);

      const evaluation = await service.evaluateFdcTenure(TENANT_ID, EMP_ID);
      expect(evaluation.totalCumulativeFdcMonths).toBe(24);
      expect(evaluation.remainingMonths).toBe(0);
      expect(evaluation.fdcCapAlert).toBe('TACIT_UDC_CONVERSION_PENDING');
      expect(evaluation.tacitUdcConversionPending).toBe(true);
    });

    it('rejects FDC contract missing validTo and rejects probationMonths > 3 (Art. 67 & Art. 68)', async () => {
      const { service } = buildService();
      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '450.00',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: null,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '450.00',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          probationMonths: 4,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(
        createContractSchema.safeParse({
          contractType: 'FDC',
          baseSalary: '450',
          validFrom: '2026-01-01',
          validTo: null,
        }).success,
      ).toBe(false);

      expect(
        createContractSchema.safeParse({
          contractType: 'UDC',
          baseSalary: '450',
          validFrom: '2026-01-01',
          probationMonths: 5,
        }).success,
      ).toBe(false);
    });

    it('maps legacy ACTIVE contract status to RUNNING and rejects bogus statuses', async () => {
      const parsedActive = createContractSchema.safeParse({
        contractType: 'UDC',
        baseSalary: '500',
        validFrom: '2026-01-01',
        status: 'ACTIVE',
      });
      expect(parsedActive.success).toBe(true);
      if (parsedActive.success) {
        expect(parsedActive.data.status).toBe('RUNNING');
      }

      expect(
        updateContractSchema.safeParse({ status: 'BOGUS_STATUS' }).success,
      ).toBe(false);

      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          {
            validFrom: new Date('2026-01-01T00:00:00.000Z'),
            validTo: new Date('2026-12-31T00:00:00.000Z'),
            status: 'RUNNING',
          },
          fieldEncryption,
        ),
      ]);

      // Because legacy 'ACTIVE' maps to 'RUNNING', overlap check CANNOT be bypassed!
      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '500.00',
          validFrom: new Date('2026-06-01T00:00:00.000Z'),
          status: 'ACTIVE',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('computes cumulativeFdcMonths server-side ignoring spoofed client cumulativeFdcMonths: 0', async () => {
      const { service } = buildService();
      // Single 24m FDC attempting to spoof cumulativeFdcMonths: 0 must be blocked with 409!
      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '450.00',
          validFrom: new Date('2025-01-01T00:00:00.000Z'),
          validTo: new Date('2026-12-31T00:00:00.000Z'),
          cumulativeFdcMonths: 0,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('rejects contract when validFrom > validTo', async () => {
      const { service } = buildService();
      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '450.00',
          validFrom: new Date('2026-12-31'),
          validTo: new Date('2026-01-01'),
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects overlapping RUNNING contracts with 409 Conflict', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          {
            validFrom: new Date('2026-01-01'),
            validTo: new Date('2026-12-31'),
            cumulativeFdcMonths: 12,
            status: 'RUNNING',
          },
          fieldEncryption,
        ),
      ]);

      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '500.00',
          validFrom: new Date('2026-06-01'),
          validTo: new Date('2026-11-30'),
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('blocks FDC renewal >= 24m with 409 Conflict unless converted to UDC', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          {
            validFrom: new Date('2025-01-01'),
            validTo: new Date('2026-06-30'),
            cumulativeFdcMonths: 18,
            status: 'EXPIRED',
          },
          fieldEncryption,
        ),
      ]);

      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '520.00',
          validFrom: new Date('2026-07-01'),
          validTo: new Date('2026-12-31'),
          cumulativeFdcMonths: 0, // ignored in favor of server-computed 6m => 18+6=24m
        }),
      ).rejects.toThrow(ConflictException);

      let storedEnc = '';
      vi.mocked(repository.createContract).mockImplementation(async (input) => {
        storedEnc = input.baseSalaryEnc;
        return makeContract(
          {
            contractType: 'UDC',
            baseSalaryEnc: input.baseSalaryEnc,
            validFrom: input.validFrom,
            validTo: null,
            cumulativeFdcMonths: 0,
            tacitUdcConversionPending: false,
          },
          fieldEncryption,
        );
      });

      const converted = await service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'UDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: '520.00',
        validFrom: new Date('2026-07-01'),
        validTo: null,
      });

      expect(fieldEncryption.isEncrypted(storedEnc)).toBe(true);
      expect(converted.contractType).toBe('UDC');
      expect(converted.baseSalary).toBe('520.00');
    });
  });

  describe('SEC-02 TenantMembership verification', () => {
    it('rejects createEmployee when userId lacks active TenantMembership', async () => {
      const { service, repository } = buildService();
      vi.mocked(repository.hasActiveTenantMembership).mockResolvedValue(false);

      await expect(
        service.createEmployee({
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
          userId: USER_ID,
          employeeCode: 'EMP-0002',
          fullNameEn: 'Cross Tenant',
          fullNameKh: 'តេស្ត',
          hireDate: new Date('2026-01-01'),
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('AAD-bound PII encryption, legacy v1 compatibility & SEC-17 stripping', () => {
    it('encrypts nationalId and bankAccount with v2 AAD on createEmployee and decrypts legacy v1 seeded rows', async () => {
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

      const natEnc = capturedInput?.nationalIdEnc as string;
      const bankEnc = capturedInput?.bankAccountEnc as string;
      expect(natEnc.startsWith('v2:')).toBe(true);
      expect(bankEnc.startsWith('v2:')).toBe(true);
      expect(
        fieldEncryption.decrypt(
          natEnc,
          FieldEncryptionService.formatAad(
            TENANT_ID,
            'employees',
            'national_id_enc',
          ),
        ),
      ).toBe('0123456789');
      // Cross-column AAD transplantation must fail GCM auth tag verification
      expect(() =>
        fieldEncryption.decrypt(
          natEnc,
          FieldEncryptionService.formatAad(
            TENANT_ID,
            'employees',
            'bank_account_enc',
          ),
        ),
      ).toThrow();

      expect(created.nationalIdMasked).toBe('******6789');
      expect(created.bankAccountMasked).toBe('******1234');
      expect('nationalIdEnc' in created).toBe(false);
      expect('bankAccountEnc' in created).toBe(false);
    });

    it('decrypts legacy v1 seeded PII rows and safely handles malformed v1:a:b:c user input without 500', async () => {
      const { service, repository, fieldEncryption } = buildService();
      let capturedNat = '';
      vi.mocked(repository.createEmployee).mockImplementation(async (input) => {
        capturedNat = input.nationalIdEnc ?? '';
        return makeEmployee({
          nationalIdEnc: input.nationalIdEnc ?? null,
          // Seeded v1 envelope (no AAD)
          bankAccountEnc: fieldEncryption.encrypt('1112223334'),
        });
      });

      const created = await service.createEmployee({
        tenantId: TENANT_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        employeeCode: 'EMP-0099',
        fullNameEn: 'Spoof Check',
        fullNameKh: 'តេស្ត',
        nationalIdEnc: 'v1:not-base64-iv:not-tag:ct',
        hireDate: new Date('2026-01-01'),
      });

      expect(capturedNat.startsWith('v2:')).toBe(true);
      expect(created.bankAccountMasked).toBe('******3334');
    });

    it('strips opening6mWageHistory, devicePin, contract salary, and Sensitive/Personal customFields unless includeSensitive is true', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.listCustomFieldDefinitions).mockResolvedValue([
        {
          fieldDefId: 'cf-1',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'legacy_branch_code',
          labelEn: 'Legacy Branch Code',
          labelKh: 'កូដសាខាចាស់',
          dataType: 'STRING',
          validationJson: null,
          sensitivity: 'Basic',
          version: 1,
        },
        {
          fieldDefId: 'cf-2',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'fdc_24m_cap_flag',
          labelEn: 'FDC Flag',
          labelKh: 'សញ្ញា',
          dataType: 'STRING',
          validationJson: null,
          sensitivity: 'Personal',
          version: 1,
        },
        {
          fieldDefId: 'cf-3',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'tax_audit_pin',
          labelEn: 'Tax Audit PIN',
          labelKh: 'លេខសម្ងាត់',
          dataType: 'STRING',
          validationJson: null,
          sensitivity: 'Sensitive',
          version: 1,
        },
      ]);

      vi.mocked(repository.findEmployeeById).mockResolvedValue(
        makeEmployee({
          nationalIdEnc: fieldEncryption.encrypt('0987654321'),
          bankAccountEnc: fieldEncryption.encrypt('1112223334'),
          customFields: {
            legacy_branch_code: 'JL-PP-HQ',
            fdc_24m_cap_flag: 'WARN_90D_CAP',
            tax_audit_pin: '9999',
          },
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

      const stripped = await service.getEmployeeById(TENANT_ID, EMP_ID, {
        includeSensitive: false,
      });
      expect(stripped.activeContract?.baseSalary).toBeNull();
      expect('opening6mWageHistory' in stripped).toBe(false);
      expect('devicePin' in stripped).toBe(false);
      expect(stripped.customFields).toEqual({
        legacy_branch_code: 'JL-PP-HQ',
      });

      const full = await service.getEmployeeById(TENANT_ID, EMP_ID, {
        includeSensitive: true,
      });
      expect(full.nationalIdMasked).toBe('******4321');
      expect(full.bankAccountMasked).toBe('******3334');
      expect(full.activeContract?.baseSalary).toBe('750.50');
      expect(full.devicePin).toBe('1001');
      expect(full.opening6mWageHistory).toBeTruthy();
      expect(full.customFields).toEqual({
        legacy_branch_code: 'JL-PP-HQ',
        fdc_24m_cap_flag: 'WARN_90D_CAP',
        tax_audit_pin: '9999',
      });
      expect(full.fdcTenure.fdcCapAlert).toBe('WARN_90D_CAP');
    });

    it('validates customFields against tenant custom_field_definitions on create/update', async () => {
      const { service, repository } = buildService();
      vi.mocked(repository.listCustomFieldDefinitions).mockResolvedValue([
        {
          fieldDefId: 'cf-1',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'shirt_size',
          labelEn: 'Shirt Size',
          labelKh: 'ទំហំអាវ',
          dataType: 'ENUM',
          validationJson: { required: true, enumValues: ['S', 'M', 'L', 'XL'] },
          sensitivity: 'Basic',
          version: 1,
        },
      ]);

      // Rejects missing required custom field
      await expect(
        service.createEmployee({
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
          employeeCode: 'EMP-CF-1',
          fullNameEn: 'Test',
          fullNameKh: 'តេស្ត',
          hireDate: new Date('2026-01-01'),
          customFields: null,
        }),
      ).rejects.toThrow(BadRequestException);

      // Rejects invalid enum value or unknown key
      await expect(
        service.createEmployee({
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
          employeeCode: 'EMP-CF-2',
          fullNameEn: 'Test',
          fullNameKh: 'តេស្ត',
          hireDate: new Date('2026-01-01'),
          customFields: { shirt_size: 'XXL' },
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('attaches fdcAlert summary on listEmployees using a single batched contract query (no N+1)', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.listEmployees).mockResolvedValue([
        makeEmployee({ employeeId: EMP_ID }),
      ]);
      vi.mocked(repository.listContractsByEmployeeIds).mockResolvedValue([
        makeContract(
          {
            employeeId: EMP_ID,
            cumulativeFdcMonths: 5,
            priorCumulativeFdcMonths: 18,
          },
          fieldEncryption,
        ),
      ]);

      const list = await service.listEmployees(TENANT_ID, {});
      expect(repository.listContractsByEmployeeIds).toHaveBeenCalledTimes(1);
      expect(list[0].fdcAlert).toMatchObject({
        totalCumulativeFdcMonths: 23,
        remainingMonths: 1,
        fdcCapAlert: 'WARN_90D_CAP',
        tacitUdcConversionPending: false,
      });
    });
  });

  describe('Org hierarchy cycle guards, branch-dept ownership, Org Tree (PEO-08) & CSV import (PEO-05)', () => {
    it('blocks self-parenting and multi-hop ancestor cycles on Department.parentDeptId', async () => {
      const { service, repository } = buildService();
      const deptA = makeDepartment({
        departmentId: '30000000-0000-4000-8000-000000000001',
        parentDeptId: null,
      });
      const deptB = makeDepartment({
        departmentId: '30000000-0000-4000-8000-000000000002',
        parentDeptId: deptA.departmentId,
      });
      vi.mocked(repository.findDepartmentById).mockResolvedValue(deptA);
      vi.mocked(repository.listDepartments).mockResolvedValue([deptA, deptB]);

      // Self-parenting A -> A
      await expect(
        service.updateDepartment(TENANT_ID, deptA.departmentId, {
          parentDeptId: deptA.departmentId,
        }),
      ).rejects.toThrow(BadRequestException);

      // Multi-hop cycle A -> B -> A
      await expect(
        service.updateDepartment(TENANT_ID, deptA.departmentId, {
          parentDeptId: deptB.departmentId,
        }),
      ).rejects.toThrow(BadRequestException);

      // Moving parent deptA to BRANCH_2 while child deptB stays in BRANCH_ID must fail
      await expect(
        service.updateDepartment(TENANT_ID, deptA.departmentId, {
          branchId: BRANCH_2_ID,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('blocks cross-branch department assignment and Employee.managerId cycles', async () => {
      const { service, repository } = buildService();
      vi.mocked(repository.findDepartmentById).mockResolvedValue(
        makeDepartment({ branchId: BRANCH_2_ID }),
      );

      await expect(
        service.createEmployee({
          tenantId: TENANT_ID,
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
          employeeCode: 'EMP-XB',
          fullNameEn: 'Cross Branch',
          fullNameKh: 'តេស្ត',
          hireDate: new Date('2026-01-01'),
        }),
      ).rejects.toThrow(BadRequestException);

      // Manager cycle: empA -> empB -> empA
      vi.mocked(repository.findDepartmentById).mockResolvedValue(
        makeDepartment({ branchId: BRANCH_ID }),
      );
      const empA = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000001',
        managerId: null,
      });
      const empB = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000002',
        managerId: empA.employeeId,
      });
      vi.mocked(repository.findEmployeeById).mockImplementation(
        async (_t, id) =>
          id === empA.employeeId
            ? empA
            : id === empB.employeeId
              ? empB
              : null,
      );
      vi.mocked(repository.listEmployees).mockResolvedValue([empA, empB]);

      await expect(
        service.updateEmployee(TENANT_ID, empA.employeeId, {
          managerId: empA.employeeId,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.updateEmployee(TENANT_ID, empA.employeeId, {
          managerId: empB.employeeId,
        }),
      ).rejects.toThrow(BadRequestException);

      // Assigning a TERMINATED employee as manager must fail
      const exitedMgr = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000003',
        status: 'TERMINATED',
      });
      vi.mocked(repository.findEmployeeById).mockImplementation(
        async (_t, id) =>
          id === empA.employeeId
            ? empA
            : id === exitedMgr.employeeId
              ? exitedMgr
              : null,
      );
      await expect(
        service.updateEmployee(TENANT_ID, empA.employeeId, {
          managerId: exitedMgr.employeeId,
        }),
      ).rejects.toThrow(BadRequestException);

      // Bypassing atomic offboarding via PATCH status: 'TERMINATED' must fail
      await expect(
        service.updateEmployee(TENANT_ID, empA.employeeId, {
          status: 'TERMINATED',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('builds hierarchical OrgTree (PEO-08) with unfiltered tenant status summary counts', async () => {
      const { service, repository, fieldEncryption } = buildService();
      const mgr = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000010',
        employeeCode: 'JL-001',
        status: 'ACTIVE',
      });
      const report = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000011',
        employeeCode: 'JL-008',
        managerId: mgr.employeeId,
        status: 'PROBATION',
      });
      const exited = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000012',
        employeeCode: 'JL-030',
        status: 'TERMINATED',
      });
      vi.mocked(repository.listEmployees).mockResolvedValue([
        mgr,
        report,
        exited,
      ]);
      vi.mocked(repository.listContractsByEmployeeIds).mockResolvedValue([
        makeContract(
          {
            employeeId: report.employeeId,
            cumulativeFdcMonths: 5,
            priorCumulativeFdcMonths: 18,
          },
          fieldEncryption,
        ),
      ]);

      const tree = await service.getOrgTree(TENANT_ID, {
        effectiveScope: 'TENANT',
        actorUserId: ACTOR_ID,
        actorEmployeeId: null,
        actorBranchId: null,
        actorDepartmentId: null,
      });

      expect(tree.activeCount).toBe(1);
      expect(tree.probationCount).toBe(1);
      expect(tree.terminatedCount).toBe(1);
      expect(tree.fdcWarningCount).toBe(1);
      expect(tree.branches).toHaveLength(1);
      expect(tree.branches[0].departments[0].employees[0].employeeCode).toBe(
        'JL-001',
      );
      expect(
        tree.branches[0].departments[0].employees[0].directReports[0]
          .employeeCode,
      ).toBe('JL-008');
    });

    it('supports atomic initialContract on createEmployee', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(
        repository.createEmployeeWithContractAtomic,
      ).mockImplementation(async (input) => ({
        employee: makeEmployee({ employeeCode: input.employee.employeeCode }),
        contract: makeContract(
          {
            contractType: input.initialContract.contractType,
            cumulativeFdcMonths: input.initialContract.cumulativeFdcMonths ?? 0,
            baseSalaryEnc: input.initialContract.baseSalaryEnc,
          },
          fieldEncryption,
        ),
      }));

      const created = await service.createEmployee({
        tenantId: TENANT_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        employeeCode: 'JL-099',
        fullNameEn: 'Atomic Hire',
        fullNameKh: 'បុគ្គលិកថ្មី',
        hireDate: new Date('2026-01-01T00:00:00.000Z'),
        initialContract: {
          contractType: 'FDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: '480.00',
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
          validTo: new Date('2026-12-31T00:00:00.000Z'),
        },
      });

      expect(
        repository.createEmployeeWithContractAtomic,
      ).toHaveBeenCalledTimes(1);
      expect(created.fdcAlert?.totalCumulativeFdcMonths).toBe(12);
    });

    it('validates CSV preview on dryRun: true and atomically commits on dryRun: false (PEO-05)', async () => {
      const { service, repository } = buildService();
      const validCsv = [
        'employeeCode,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency',
        'JL-101,សុខ ដារ៉ា,Sok Dara,M,2026-01-01,JL-PP-HQ,CC-PRODUCTION,FDC,2026-01-01,2026-12-31,450.00,USD',
        'JL-102,ចាន់ សុភា,"Chan, Sophea",F,2026-02-01,JL Enterprise PP,Production,UDC,2026-02-01,,600,USD',
      ].join('\r\n');

      const preview = await service.importEmployeesCsv(
        TENANT_ID,
        { csvText: validCsv, dryRun: true },
        ACTOR_ID,
      );
      expect(preview.dryRun).toBe(true);
      expect(preview.valid).toBe(true);
      expect(preview.totalRows).toBe(2);
      expect(preview.createdCount).toBe(0);
      expect(preview.rows[0].computedFdcMonths).toBe(12);
      expect(preview.rows[1].fullNameEn).toBe('Chan, Sophea');
      expect(
        repository.importEmployeesWithContractsAtomic,
      ).not.toHaveBeenCalled();

      vi.mocked(
        repository.importEmployeesWithContractsAtomic,
      ).mockResolvedValue({
        createdCount: 2,
        auditId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        employees: [
          makeEmployee({ employeeCode: 'JL-101' }),
          makeEmployee({ employeeCode: 'JL-102' }),
        ],
      });

      const committed = await service.importEmployeesCsv(
        TENANT_ID,
        { csvText: validCsv, dryRun: false },
        ACTOR_ID,
      );
      expect(committed.dryRun).toBe(false);
      expect(committed.createdCount).toBe(2);
      expect(committed.auditId).toBe('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb');

      // Invalid CSV (24m FDC cap violation + missing FDC validTo) reports errors on dryRun and throws 400 on commit
      const invalidCsv = [
        'employeeCode,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency',
        'JL-201,សុខ,Sok,M,2025-01-01,JL-PP-HQ,CC-PRODUCTION,FDC,2025-01-01,2026-12-31,450,USD',
      ].join('\n');

      const badPreview = await service.importEmployeesCsv(
        TENANT_ID,
        { csvText: invalidCsv, dryRun: true },
        ACTOR_ID,
      );
      expect(badPreview.valid).toBe(false);
      expect(badPreview.invalidRows).toBe(1);

      await expect(
        service.importEmployeesCsv(
          TENANT_ID,
          { csvText: invalidCsv, dryRun: false },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Offboarding kill switch & WORM audit', () => {
    it('emits core-hr.employee.offboarded with auditId and forwards actorUserId', async () => {
      const { service, repository, eventEmitter } = buildService();
      vi.mocked(repository.findEmployeeById).mockResolvedValue(
        makeEmployee({
          employeeId: EMP_ID,
          hireDate: new Date('2026-01-01T00:00:00.000Z'),
          status: 'ACTIVE',
        }),
      );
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
      vi.mocked(repository.executeOffboardingBundle).mockResolvedValue(
        offboardResult,
      );

      const emitted: unknown[] = [];
      eventEmitter.on(EMPLOYEE_OFFBOARDED_EVENT, (payload) =>
        emitted.push(payload),
      );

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

    it('rejects offboarding with missing actor, invalid/pre-hire terminationDate, unknown or already TERMINATED employee', async () => {
      const { service, repository } = buildService();

      await expect(
        service.executeOffboardingBundle({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          terminationDate: new Date('2026-12-31T00:00:00.000Z'),
          departureReason: 'RESIGNATION',
          actorUserId: '   ',
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.executeOffboardingBundle({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          terminationDate: new Date('invalid'),
          departureReason: 'RESIGNATION',
          actorUserId: ACTOR_ID,
        }),
      ).rejects.toThrow(BadRequestException);

      vi.mocked(repository.findEmployeeById).mockResolvedValueOnce(null);
      await expect(
        service.executeOffboardingBundle({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          terminationDate: new Date('2026-12-31T00:00:00.000Z'),
          departureReason: 'RESIGNATION',
          actorUserId: ACTOR_ID,
        }),
      ).rejects.toThrow(NotFoundException);

      vi.mocked(repository.findEmployeeById).mockResolvedValueOnce(
        makeEmployee({ employeeId: EMP_ID, status: 'TERMINATED' }),
      );
      await expect(
        service.executeOffboardingBundle({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          terminationDate: new Date('2026-12-31T00:00:00.000Z'),
          departureReason: 'RESIGNATION',
          actorUserId: ACTOR_ID,
        }),
      ).rejects.toThrow(ConflictException);

      vi.mocked(repository.findEmployeeById).mockResolvedValueOnce(
        makeEmployee({
          employeeId: EMP_ID,
          hireDate: new Date('2026-06-01T00:00:00.000Z'),
          status: 'ACTIVE',
        }),
      );
      await expect(
        service.executeOffboardingBundle({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          terminationDate: new Date('2026-05-31T00:00:00.000Z'),
          departureReason: 'RESIGNATION',
          actorUserId: ACTOR_ID,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(repository.executeOffboardingBundle).not.toHaveBeenCalled();
    });
  });

  describe('Atomic opening balances batch import (H8) & employeeCode lookup', () => {
    it('rejects the entire batch before DB write if any item is invalid or has non-ISO dates', async () => {
      const { service, repository } = buildService();

      await expect(
        service.importOpeningBalances(
          TENANT_ID,
          [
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
          ],
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.importOpeningBalances(
          TENANT_ID,
          [
            {
              employeeId: EMP_ID,
              opening6mWageHistory: [],
              openingWorkedDaysInSemester: 80,
              openingLeaveBalances: [
                {
                  leaveTypeCode: 'AL',
                  balanceDays: 10,
                  asOfDate: '31/12/2026',
                },
              ],
            },
          ],
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(repository.importOpeningBalancesAtomic).not.toHaveBeenCalled();
    });

    it('resolves employeeCode lookup and throws NotFoundException for unknown employeeCode', async () => {
      const { service, repository } = buildService();
      vi.mocked(repository.findEmployeeByCode).mockResolvedValueOnce(null);

      await expect(
        service.importOpeningBalances(
          TENANT_ID,
          [
            {
              employeeCode: 'UNKNOWN-999',
              opening6mWageHistory: [],
              openingWorkedDaysInSemester: 50,
              openingLeaveBalances: [],
            },
          ],
          ACTOR_ID,
        ),
      ).rejects.toThrow(NotFoundException);

      vi.mocked(repository.findEmployeeByCode).mockResolvedValueOnce(
        makeEmployee({ employeeId: EMP_ID, employeeCode: 'JL-001' }),
      );
      vi.mocked(repository.importOpeningBalancesAtomic).mockResolvedValue({
        total: 1,
        succeeded: 1,
        failed: 0,
        auditId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        results: [{ employeeId: EMP_ID, employeeCode: 'JL-001', ok: true }],
      });

      const res = await service.importOpeningBalances(
        TENANT_ID,
        [
          {
            employeeCode: 'JL-001',
            opening6mWageHistory: [],
            openingWorkedDaysInSemester: 120,
            openingLeaveBalances: [],
          },
        ],
        ACTOR_ID,
      );

      expect(repository.importOpeningBalancesAtomic).toHaveBeenCalledWith(
        TENANT_ID,
        expect.arrayContaining([
          expect.objectContaining({
            employeeId: EMP_ID,
            employeeCode: 'JL-001',
            openingWorkedDaysInSemester: 120,
          }),
        ]),
        ACTOR_ID,
      );
      expect(res.auditId).toBe('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
      expect(
        importOpeningBalancesSchema.safeParse({
          items: [
            {
              employeeCode: 'JL-001',
              opening6mWageHistory: [],
              openingWorkedDaysInSemester: 100,
              openingLeaveBalances: [],
            },
          ],
        }).success,
      ).toBe(true);
    });
  });

  describe('ExtendedEmployeeAssetsService 16-Sprint Master Plan sync & strict DTO schemas', () => {
    it('matches AGILE_16_SPRINT_MASTER_PLAN.md phases for EXT-01..EXT-08 and ENG-02', () => {
      const { service } = buildService();
      const caps = service.listExtendedCapabilities();
      const phaseByCode = Object.fromEntries(
        caps.map((c) => [c.code, c.phase]),
      );
      expect(phaseByCode).toEqual({
        'EXT-01': 'R3',
        'EXT-02': 'R3',
        'EXT-03': 'R2',
        'EXT-04': 'R2',
        'EXT-05': 'R3',
        'EXT-06': 'R3',
        'EXT-07': 'R3',
        'EXT-08': 'R3',
        'ENG-02': 'R3',
      });
    });

    it('enforces ISO YYYY-MM-DD, devicePin /^[0-9]{1,9}$/, and strict status/residencyStatus enums', () => {
      expect(
        createEmployeeSchema.safeParse({
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
          employeeCode: 'E1',
          fullNameEn: 'Sok',
          fullNameKh: 'សុខ',
          hireDate: '2026-02-30', // invalid calendar date
        }).success,
      ).toBe(false);

      expect(
        updateEmployeeSchema.safeParse({ devicePin: 'ABC123' }).success,
      ).toBe(false);
      expect(
        updateEmployeeSchema.safeParse({ devicePin: '1234567890' }).success,
      ).toBe(false);
      expect(
        updateEmployeeSchema.safeParse({ devicePin: '10001' }).success,
      ).toBe(true);

      expect(
        updateEmployeeSchema.safeParse({ residencyStatus: 'ALIEN' }).success,
      ).toBe(false);
      expect(
        updateEmployeeSchema.safeParse({ status: 'UNKNOWN_STATE' }).success,
      ).toBe(false);
    });

    it('accepts optional latitude, longitude, and geofencePolygon on createBranchSchema', () => {
      const parsed = createBranchSchema.safeParse({
        branchName: 'Phnom Penh HQ',
        latitude: 11.5564,
        longitude: 104.9282,
        geofencePolygon: {
          type: 'Polygon',
          coordinates: [
            [
              [104.92, 11.55],
              [104.93, 11.55],
              [104.93, 11.56],
              [104.92, 11.56],
              [104.92, 11.55],
            ],
          ],
        },
      });
      expect(parsed.success).toBe(true);
    });

    it('rejects tenantId and actorUserId on all request & query Zod schemas', () => {
      expect(
        updateTenantSchema.safeParse({ tenantId: TENANT_ID, companyName: 'X' })
          .success,
      ).toBe(false);
      expect(
        createBranchSchema.safeParse({ tenantId: TENANT_ID, branchName: 'HQ' })
          .success,
      ).toBe(false);
      expect(
        createDepartmentSchema.safeParse({
          tenantId: TENANT_ID,
          deptName: 'Ops',
        }).success,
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
          validTo: '2026-12-31',
        }).success,
      ).toBe(false);
    });
  });

  describe('Wave-2 tenant branding guard, org-tree bilingual search, paginated envelope & rule snapshot override', () => {
    it('rejects low-contrast brandingJson with UnprocessableEntityException including exact contrast ratio', async () => {
      const { service, repository } = buildService();

      await expect(
        service.updateTenant(TENANT_ID, {
          brandingJson: {
            primaryHex: '#FFFF00',
            logoObjectKey: 'tenants/jl/logo.png',
          },
        }),
      ).rejects.toThrow(UnprocessableEntityException);

      try {
        await service.updateTenant(TENANT_ID, {
          brandingJson: { primaryHex: '#FFFF00' },
        });
      } catch (err) {
        expect(err).toBeInstanceOf(UnprocessableEntityException);
        expect((err as Error).message).toMatch(/\d+\.\d+:1/);
      }

      expect(repository.updateTenant).not.toHaveBeenCalled();

      vi.mocked(repository.updateTenant).mockResolvedValue({
        tenantId: TENANT_ID,
        companyName: 'JL Enterprise',
        khmerName: 'សិប្បកម្ម ជេអិល',
        taxId: null,
        domainSlug: 'jl-enterprise',
        status: 'ACTIVE',
        defaultCurrency: 'USD',
        retentionPolicyJson: null,
        brandingJson: {
          primaryHex: '#1E40AF',
          logoObjectKey: 'tenants/jl/logo.png',
        },
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      });

      const updated = await service.updateTenant(TENANT_ID, {
        brandingJson: {
          primaryHex: '#1e40af',
          logoObjectKey: 'tenants/jl/logo.png',
        },
      });
      expect(repository.updateTenant).toHaveBeenCalledWith(TENANT_ID, {
        brandingJson: {
          primaryHex: '#1E40AF',
          logoObjectKey: 'tenants/jl/logo.png',
        },
      });
      expect(updated.brandingJson).toEqual({
        primaryHex: '#1E40AF',
        logoObjectKey: 'tenants/jl/logo.png',
      });
    });

    it('filters getOrgTree by bilingual NFC query ?q= while preserving manager ancestors and unfiltered summary', async () => {
      const { service, repository } = buildService();
      const ceo = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000101',
        employeeCode: 'JL-001',
        fullNameEn: 'Boss Man',
        fullNameKh: 'ប្រធាន',
        managerId: null,
      });
      const dev = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000102',
        employeeCode: 'JL-002',
        fullNameEn: 'Sophea Chan',
        fullNameKh: 'សុភា ចាន់',
        managerId: ceo.employeeId,
      });
      const other = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000103',
        employeeCode: 'JL-003',
        fullNameEn: 'Dara Pich',
        fullNameKh: 'ដារ៉ា ពេជ្រ',
        managerId: null,
      });
      vi.mocked(repository.listEmployees).mockResolvedValue([ceo, dev, other]);

      const tree = await service.getOrgTree(
        TENANT_ID,
        {
          effectiveScope: 'TENANT',
          actorUserId: ACTOR_ID,
          actorEmployeeId: null,
          actorBranchId: null,
          actorDepartmentId: null,
        },
        'សុភា\u200B',
      );

      expect(tree.summary.totalCount).toBe(3);
      expect(tree.nodes).toHaveLength(1);
      expect(tree.nodes[0].employeeCode).toBe('JL-001');
      expect(tree.nodes[0].directReports.map((r) => r.employeeCode)).toEqual([
        'JL-002',
      ]);
    });

    it('returns ListEnvelope with pageInfo and facets from listEmployeesPage', async () => {
      const { service, repository } = buildService();
      vi.mocked(repository.listEmployees).mockResolvedValue([
        makeEmployee({
          employeeId: '40000000-0000-4000-8000-000000000201',
          employeeCode: 'JL-001',
          status: 'ACTIVE',
        }),
        makeEmployee({
          employeeId: '40000000-0000-4000-8000-000000000202',
          employeeCode: 'JL-002',
          status: 'PROBATION',
        }),
      ]);

      const page = await service.listEmployeesPage(TENANT_ID, {
        limit: 1,
        includeFacets: true,
      });
      expect(page.items).toHaveLength(1);
      expect(page.pageInfo).toEqual({
        nextCursor: null,
        hasNextPage: true,
        limit: 1,
        total: 2,
      });
      expect(page.facets?.status).toEqual([
        { value: 'ACTIVE', count: 1 },
        { value: 'PROBATION', count: 1 },
      ]);
    });

    it('keeps 24m FDC cap unless CORE_HR rule snapshot has isStatutoryOverride=true', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        makeContract(
          { cumulativeFdcMonths: 24, priorCumulativeFdcMonths: 0 },
          fieldEncryption,
        ),
      ]);

      const defaultEval = await service.evaluateFdcTenure(TENANT_ID, EMP_ID, {
        snapshotId: 'snap-1',
        moduleKey: 'CORE_HR',
        isStatutoryOverride: false,
        rulePayload: { maxCumulativeFdcMonths: 36 },
      });
      expect(defaultEval.maxAllowedMonths).toBe(24);
      expect(defaultEval.tacitUdcConversionPending).toBe(true);

      const overrideEval = await service.evaluateFdcTenure(TENANT_ID, EMP_ID, {
        snapshotId: 'snap-2',
        moduleKey: 'CORE_HR',
        isStatutoryOverride: true,
        rulePayload: { maxCumulativeFdcMonths: 36, warnMonths: 33 },
      });
      expect(overrideEval.maxAllowedMonths).toBe(36);
      expect(overrideEval.remainingMonths).toBe(12);
      expect(overrideEval.tacitUdcConversionPending).toBe(false);
    });
  });

  describe('Wave 3: CHR-02 Scoped Org-Tree KPI, CHR-03 Anti-Self-Offboarding, CHR-04 WORM/Masking, Exports, Templates & Bulk Actions', () => {
    it('CHR-02: computes getOrgTree summary KPI strictly over actor-scoped employees (BRANCH, GROUP, SELF)', async () => {
      const { service, repository, fieldEncryption } = buildService();
      const dept2Id = '33333333-3333-4333-8333-333333333339';
      vi.mocked(repository.listBranches).mockResolvedValue([
        makeBranch({ branchId: BRANCH_ID, branchName: 'HQ' }),
        makeBranch({ branchId: BRANCH_2_ID, branchName: 'Province' }),
      ]);
      vi.mocked(repository.listDepartments).mockResolvedValue([
        makeDepartment({ departmentId: DEPT_ID, branchId: BRANCH_ID }),
        makeDepartment({ departmentId: dept2Id, branchId: BRANCH_2_ID }),
      ]);

      const empBranch1 = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000301',
        employeeCode: 'HQ-01',
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        userId: ACTOR_ID,
        status: 'ACTIVE',
      });
      const empBranch2Active = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000302',
        employeeCode: 'PV-01',
        branchId: BRANCH_2_ID,
        departmentId: dept2Id,
        userId: USER_ID,
        status: 'PROBATION',
      });
      const empBranch2Term = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000303',
        employeeCode: 'PV-02',
        branchId: BRANCH_2_ID,
        departmentId: dept2Id,
        userId: null,
        status: 'TERMINATED',
      });

      vi.mocked(repository.listEmployees).mockResolvedValue([
        empBranch1,
        empBranch2Active,
        empBranch2Term,
      ]);
      vi.mocked(repository.listContractsByEmployeeIds).mockImplementation(
        async (_t, ids) =>
          ids.includes(empBranch2Active.employeeId)
            ? [
                makeContract(
                  {
                    employeeId: empBranch2Active.employeeId,
                    cumulativeFdcMonths: 23,
                  },
                  fieldEncryption,
                ),
              ]
            : [],
      );

      // BRANCH actor in BRANCH_ID must ONLY see 1 active employee (0 probation, 0 terminated, 0 fdcWarning!)
      const branchTree = await service.getOrgTree(TENANT_ID, {
        effectiveScope: 'BRANCH',
        actorUserId: ACTOR_ID,
        actorEmployeeId: empBranch1.employeeId,
        actorBranchId: BRANCH_ID,
        actorDepartmentId: DEPT_ID,
      });
      expect(branchTree.summary).toEqual({
        totalCount: 1,
        activeCount: 1,
        probationCount: 0,
        onLeaveCount: 0,
        suspendedCount: 0,
        terminatedCount: 0,
        fdcWarningCount: 0,
      });
      expect(branchTree.totalCount).toBe(1);
      expect(repository.listContractsByEmployeeIds).toHaveBeenCalledWith(
        TENANT_ID,
        [empBranch1.employeeId],
      );

      // GROUP actor in dept2Id must see ONLY dept2Id's 2 employees (1 probation, 1 terminated, 1 fdcWarning)
      const groupTree = await service.getOrgTree(TENANT_ID, {
        effectiveScope: 'GROUP',
        actorUserId: USER_ID,
        actorEmployeeId: empBranch2Active.employeeId,
        actorBranchId: BRANCH_2_ID,
        actorDepartmentId: dept2Id,
      });
      expect(groupTree.summary).toEqual({
        totalCount: 2,
        activeCount: 0,
        probationCount: 1,
        onLeaveCount: 0,
        suspendedCount: 0,
        terminatedCount: 1,
        fdcWarningCount: 1,
      });

      // SELF actor sees only self + direct reports
      const selfTree = await service.getOrgTree(TENANT_ID, {
        effectiveScope: 'SELF',
        actorUserId: ACTOR_ID,
        actorEmployeeId: empBranch1.employeeId,
        actorBranchId: BRANCH_ID,
        actorDepartmentId: DEPT_ID,
      });
      expect(selfTree.summary.totalCount).toBe(1);
      expect(selfTree.summary.activeCount).toBe(1);
    });

    it('CHR-03: blocks self-offboarding with 403 ForbiddenException and records WORM audit entry without mutating', async () => {
      const { service, repository, eventEmitter } = buildService();
      vi.mocked(repository.findEmployeeById).mockResolvedValue(
        makeEmployee({
          employeeId: EMP_ID,
          employeeCode: 'JL-SELF',
          userId: ACTOR_ID,
          status: 'ACTIVE',
        }),
      );

      const emitted: unknown[] = [];
      eventEmitter.on(EMPLOYEE_OFFBOARDED_EVENT, (p) => emitted.push(p));

      await expect(
        service.executeOffboardingBundle({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          terminationDate: new Date('2026-12-31T00:00:00.000Z'),
          departureReason: 'RESIGNATION',
          actorUserId: ACTOR_ID,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(repository.writeAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          actorUserId: ACTOR_ID,
          action: 'EMPLOYEE_SELF_OFFBOARD_DENIED',
          entityType: 'Employee',
          entityId: EMP_ID,
        }),
      );
      expect(repository.executeOffboardingBundle).not.toHaveBeenCalled();
      expect(emitted).toHaveLength(0);
    });

    it('CHR-04: writes WORM audit logs on create/update/saveOpeningBalancesView and returns real masked PII', async () => {
      const { service, repository, fieldEncryption } = buildService();
      const natAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employees',
        'national_id_enc',
      );
      const bankAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employees',
        'bank_account_enc',
      );
      const encryptedRow = makeEmployee({
        nationalIdEnc: fieldEncryption.encrypt('0123456789', natAad),
        bankAccountEnc: fieldEncryption.encrypt('0009994321', bankAad),
      });

      vi.mocked(repository.createEmployee).mockResolvedValue(encryptedRow);
      vi.mocked(repository.findEmployeeById).mockResolvedValue(encryptedRow);
      vi.mocked(repository.updateEmployee).mockResolvedValue({
        ...encryptedRow,
        fullNameEn: 'Sok Dara II',
      });
      vi.mocked(repository.saveOpeningBalances).mockResolvedValue(encryptedRow);

      await service.createEmployee({
        tenantId: TENANT_ID,
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        employeeCode: 'EMP-0001',
        fullNameEn: 'Sok Dara',
        fullNameKh: 'សុខ ដារ៉ា',
        nationalIdEnc: '0123456789',
        bankAccountEnc: '0009994321',
        hireDate: new Date('2026-01-01T00:00:00.000Z'),
        actorUserId: ACTOR_ID,
      });
      expect(repository.writeAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'EMPLOYEE_CREATED',
          actorUserId: ACTOR_ID,
          entityId: EMP_ID,
        }),
      );
      const createAuditPayload = JSON.stringify(
        vi.mocked(repository.writeAuditLog!).mock.calls[0][0].beforeAfterJson,
      );
      expect(createAuditPayload).not.toContain('0123456789');
      expect(createAuditPayload).not.toContain('0009994321');

      await service.updateEmployee(TENANT_ID, EMP_ID, {
        fullNameEn: 'Sok Dara II',
        actorUserId: ACTOR_ID,
      });
      expect(repository.writeAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'EMPLOYEE_UPDATED',
          actorUserId: ACTOR_ID,
          entityId: EMP_ID,
        }),
      );

      const savedView = await service.saveOpeningBalancesView(
        {
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          opening6mWageHistory: [],
          openingWorkedDaysInSemester: 78,
          openingLeaveBalances: [],
          actorUserId: ACTOR_ID,
        },
        { includeSensitive: true },
      );
      expect(savedView.nationalIdMasked).toBe('******6789');
      expect(savedView.bankAccountMasked).toBe('******4321');
      expect(repository.writeAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'OPENING_BALANCES_UPDATED',
          actorUserId: ACTOR_ID,
          entityId: EMP_ID,
        }),
      );
    });

    it('exports UTF-8 BOM CWE-1236-safe CSV and masks PII/salary unless includeSensitive is true', async () => {
      const { service, repository, fieldEncryption } = buildService();
      const natAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employees',
        'national_id_enc',
      );
      const bankAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employees',
        'bank_account_enc',
      );
      const salaryAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employment_contracts',
        'base_salary_enc',
      );

      vi.mocked(repository.listEmployees).mockResolvedValue([
        makeEmployee({
          employeeCode: 'JL-001',
          fullNameEn: '=HYPERLINK("http://evil","Click")',
          fullNameKh: 'សុខ ដារ៉ា',
          nssfId: 'NSSF-999',
          bankCode: 'ABA',
          nationalIdEnc: fieldEncryption.encrypt('0123456789', natAad),
          bankAccountEnc: fieldEncryption.encrypt('0009994321', bankAad),
        }),
      ]);
      vi.mocked(repository.listContractsByEmployeeIds).mockResolvedValue([
        makeContract(
          {
            baseSalaryEnc: fieldEncryption.encrypt('750.00', salaryAad),
            salaryCurrency: 'USD',
            cumulativeFdcMonths: 22,
          },
          fieldEncryption,
        ),
      ]);

      const maskedCsv = await service.exportEmployeesCsv(
        TENANT_ID,
        {},
        { includeSensitive: false },
      );
      expect(maskedCsv.startsWith(UTF8_BOM)).toBe(true);
      expect(maskedCsv).toContain("'=HYPERLINK");
      expect(maskedCsv).toContain('សុខ ដារ៉ា');
      expect(maskedCsv).not.toContain('750.00');
      expect(maskedCsv).not.toContain('NSSF-999');
      expect(maskedCsv).not.toContain('6789');
      expect(maskedCsv).not.toContain('4321');

      const authorizedCsv = await service.exportEmployeesCsv(
        TENANT_ID,
        {},
        { includeSensitive: true },
      );
      expect(authorizedCsv).toContain('750.00');
      expect(authorizedCsv).toContain('NSSF-999');
      expect(authorizedCsv).toContain('******6789');
      expect(authorizedCsv).toContain('******4321');
      expect(authorizedCsv).not.toContain('0123456789');
      expect(authorizedCsv).not.toContain('0009994321');
    });

    it('generates UTF-8 BOM import templates that round-trip cleanly through importEmployeesCsv dryRun and rejects malformed/oversized CSVs', async () => {
      const { service } = buildService();

      const empTemplate = service.getEmployeesImportTemplateCsv();
      expect(empTemplate.startsWith(UTF8_BOM)).toBe(true);
      const preview = await service.importEmployeesCsv(
        TENANT_ID,
        { csvText: empTemplate, dryRun: true },
        ACTOR_ID,
      );
      expect(preview.valid).toBe(true);
      expect(preview.totalRows).toBe(1);
      expect(preview.rows[0].fullNameKh).toBe('សុខ ដារ៉ា');

      const obTemplate = service.getOpeningBalancesTemplateCsv();
      expect(obTemplate.startsWith(UTF8_BOM)).toBe(true);
      expect(obTemplate).toContain(
        'employeeCode,openingWorkedDaysInSemester,priorCumulativeFdcMonths,priorFdcStartDate,priorFdcGrossWagesTotal,annualLeaveDays,leaveAsOfDate',
      );

      // Rejects prototype-pollution header & binary NUL bytes
      await expect(
        service.importEmployeesCsv(
          TENANT_ID,
          {
            csvText:
              'employeeCode,__proto__,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency\nE1,x,ក,A,M,2026-01-01,JL-PP-HQ,CC-PRODUCTION,UDC,2026-01-01,,500,USD',
            dryRun: true,
          },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.importEmployeesCsv(
          TENANT_ID,
          { csvText: `${empTemplate}\0`, dryRun: true },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      // Rejects scientific notation salary & invalid currency as clean dryRun row errors
      const badSalaryPreview = await service.importEmployeesCsv(
        TENANT_ID,
        {
          csvText: [
            'employeeCode,fullNameKh,fullNameEn,gender,hireDate,branchCode,departmentCode,contractType,validFrom,validTo,baseSalary,salaryCurrency',
            'JL-901,សុខ,Sok,M,2026-01-01,JL-PP-HQ,CC-PRODUCTION,UDC,2026-01-01,,1e50,=USD',
          ].join('\n'),
          dryRun: true,
        },
        ACTOR_ID,
      );
      expect(badSalaryPreview.valid).toBe(false);
      expect(badSalaryPreview.rows[0].errors.join(' ')).toContain('baseSalary');
      expect(badSalaryPreview.rows[0].errors.join(' ')).toContain(
        'salaryCurrency',
      );
    });

    it('bulkUpdateEmployees enforces per-item RBAC scope, cross-branch rejection, anti-self-termination, partial failures, and WORM audit', async () => {
      const { service, repository } = buildService();
      const deptBranch2 = makeDepartment({
        departmentId: '33333333-3333-4333-8333-333333333339',
        branchId: BRANCH_2_ID,
        deptName: 'Province Ops',
      });
      const deptGlobal = makeDepartment({
        departmentId: '33333333-3333-4333-8333-333333333338',
        branchId: null,
        deptName: 'Shared Services',
      });
      vi.mocked(repository.findBranchById).mockImplementation(async (_t, id) =>
        id === BRANCH_ID
          ? makeBranch({ branchId: BRANCH_ID })
          : id === BRANCH_2_ID
            ? makeBranch({ branchId: BRANCH_2_ID, branchName: 'Province' })
            : null,
      );
      vi.mocked(repository.findDepartmentById).mockImplementation(
        async (_t, id) =>
          id === DEPT_ID
            ? makeDepartment({ departmentId: DEPT_ID, branchId: BRANCH_ID })
            : id === deptBranch2.departmentId
              ? deptBranch2
              : id === deptGlobal.departmentId
                ? deptGlobal
                : null,
      );
      vi.mocked(repository.listDepartments).mockResolvedValue([
        makeDepartment({ departmentId: DEPT_ID, branchId: BRANCH_ID }),
        deptBranch2,
        deptGlobal,
      ]);

      const empInBranch = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000401',
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        userId: USER_ID,
        status: 'ACTIVE',
      });
      const empOutOfBranch = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000402',
        branchId: BRANCH_2_ID,
        departmentId: deptBranch2.departmentId,
        userId: null,
        status: 'ACTIVE',
      });
      const empSelf = makeEmployee({
        employeeId: '40000000-0000-4000-8000-000000000403',
        branchId: BRANCH_ID,
        departmentId: DEPT_ID,
        userId: ACTOR_ID,
        status: 'ACTIVE',
      });
      const missingId = '40000000-0000-4000-8000-000000000499';

      vi.mocked(repository.listEmployees).mockResolvedValue([
        empInBranch,
        empOutOfBranch,
        empSelf,
      ]);
      vi.mocked(repository.updateEmployee).mockImplementation(
        async (_t, id, data) => makeEmployee({ employeeId: id, ...data }),
      );

      // 1) BRANCH actor sneaking out-of-scope employee ID + missing ID gets partial result
      const partialRes = await service.bulkUpdateEmployees({
        tenantId: TENANT_ID,
        ids: [empInBranch.employeeId, empOutOfBranch.employeeId, missingId],
        action: 'CHANGE_STATUS',
        targetStatus: 'ON_LEAVE',
        reason: 'Holiday scheduling',
        rbac: {
          effectiveScope: 'BRANCH',
          actorUserId: ACTOR_ID,
          actorEmployeeId: empSelf.employeeId,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: DEPT_ID,
        },
      });
      expect(partialRes.total).toBe(3);
      expect(partialRes.succeeded).toBe(1);
      expect(partialRes.failed).toBe(2);
      expect(partialRes.results[0]).toMatchObject({
        id: empInBranch.employeeId,
        status: BulkItemStatus.SUCCEEDED,
        ok: true,
      });
      expect(partialRes.results[1]).toMatchObject({
        id: empOutOfBranch.employeeId,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'OUT_OF_SCOPE',
      });
      expect(partialRes.results[2]).toMatchObject({
        id: missingId,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'NOT_FOUND',
      });
      expect(repository.updateEmployee).toHaveBeenCalledTimes(1);
      expect(repository.updateEmployee).toHaveBeenCalledWith(
        TENANT_ID,
        empInBranch.employeeId,
        { status: 'ON_LEAVE' },
      );
      expect(repository.writeAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'EMPLOYEES_BULK_ACTION',
          actorUserId: ACTOR_ID,
        }),
      );

      // 2) Anti-self-termination & offboarding boundary on CHANGE_STATUS -> TERMINATED
      vi.mocked(repository.updateEmployee).mockClear();
      const termRes = await service.bulkUpdateEmployees({
        tenantId: TENANT_ID,
        ids: [empSelf.employeeId, empInBranch.employeeId],
        action: 'CHANGE_STATUS',
        targetStatus: 'TERMINATED',
        rbac: {
          effectiveScope: 'TENANT',
          actorUserId: ACTOR_ID,
          actorEmployeeId: empSelf.employeeId,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: DEPT_ID,
        },
      });
      expect(termRes.succeeded).toBe(0);
      expect(termRes.failed).toBe(2);
      expect(termRes.results[0].errorCode).toBe('SELF_TERMINATION_FORBIDDEN');
      expect(termRes.results[1].errorCode).toBe('OFFBOARDING_REQUIRED');
      expect(repository.updateEmployee).not.toHaveBeenCalled();

      // 3) BRANCH actor cannot transfer to another branch OR another branch's department
      await expect(
        service.bulkUpdateEmployees({
          tenantId: TENANT_ID,
          ids: [empInBranch.employeeId],
          action: 'TRANSFER_BRANCH',
          targetBranchId: BRANCH_2_ID,
          rbac: {
            effectiveScope: 'BRANCH',
            actorUserId: ACTOR_ID,
            actorEmployeeId: empSelf.employeeId,
            actorBranchId: BRANCH_ID,
            actorDepartmentId: DEPT_ID,
          },
        }),
      ).rejects.toThrow(ForbiddenException);

      await expect(
        service.bulkUpdateEmployees({
          tenantId: TENANT_ID,
          ids: [empInBranch.employeeId],
          action: 'TRANSFER_DEPARTMENT',
          targetDepartmentId: deptBranch2.departmentId,
          rbac: {
            effectiveScope: 'BRANCH',
            actorUserId: ACTOR_ID,
            actorEmployeeId: empSelf.employeeId,
            actorBranchId: BRANCH_ID,
            actorDepartmentId: DEPT_ID,
          },
        }),
      ).rejects.toThrow(ForbiddenException);

      // 4) TENANT actor transferring to BRANCH_2 fails per-item if dept belongs to BRANCH_ID, succeeds with compatible targetDepartmentId
      const mismatchTransfer = await service.bulkUpdateEmployees({
        tenantId: TENANT_ID,
        ids: [empInBranch.employeeId],
        action: 'TRANSFER_BRANCH',
        targetBranchId: BRANCH_2_ID,
        rbac: {
          effectiveScope: 'TENANT',
          actorUserId: ACTOR_ID,
          actorEmployeeId: empSelf.employeeId,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: DEPT_ID,
        },
      });
      expect(mismatchTransfer.results[0].errorCode).toBe(
        'DEPARTMENT_BRANCH_MISMATCH',
      );

      const okTransfer = await service.bulkUpdateEmployees({
        tenantId: TENANT_ID,
        ids: [empInBranch.employeeId],
        action: 'TRANSFER_BRANCH',
        targetBranchId: BRANCH_2_ID,
        targetDepartmentId: deptBranch2.departmentId,
        rbac: {
          effectiveScope: 'TENANT',
          actorUserId: ACTOR_ID,
          actorEmployeeId: empSelf.employeeId,
          actorBranchId: BRANCH_ID,
          actorDepartmentId: DEPT_ID,
        },
      });
      expect(okTransfer.succeeded).toBe(1);
      expect(repository.updateEmployee).toHaveBeenCalledWith(
        TENANT_ID,
        empInBranch.employeeId,
        {
          branchId: BRANCH_2_ID,
          departmentId: deptBranch2.departmentId,
        },
      );
    });
  });

  describe('Wave 11: Styled Excel (.xlsx) Exports, 2-Sheet Templates & Round-Trip .xlsx Employee Import', () => {
    function readZipXmlEntries(zipBuf: Buffer): Record<string, string> {
      const out: Record<string, string> = {};
      let eocdPos = -1;
      for (
        let pos = zipBuf.byteLength - 22;
        pos >= Math.max(0, zipBuf.byteLength - 22 - 65535);
        pos -= 1
      ) {
        if (zipBuf.readUInt32LE(pos) === 0x06054b50) {
          eocdPos = pos;
          break;
        }
      }
      if (eocdPos < 0) return out;
      const totalEntries = zipBuf.readUInt16LE(eocdPos + 10);
      const cdOffset = zipBuf.readUInt32LE(eocdPos + 16);
      let cursor = cdOffset;
      for (let i = 0; i < totalEntries; i += 1) {
        const method = zipBuf.readUInt16LE(cursor + 10);
        const compSize = zipBuf.readUInt32LE(cursor + 20);
        const nameLen = zipBuf.readUInt16LE(cursor + 28);
        const extraLen = zipBuf.readUInt16LE(cursor + 30);
        const commentLen = zipBuf.readUInt16LE(cursor + 32);
        const localOffset = zipBuf.readUInt32LE(cursor + 42);
        const name = zipBuf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
        cursor += 46 + nameLen + extraLen + commentLen;
        if (!name.endsWith('.xml')) continue;
        const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
        const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLen + localExtraLen;
        const slice = zipBuf.subarray(dataStart, dataStart + compSize);
        out[name] = (method === 8 ? inflateRawSync(slice) : slice).toString(
          'utf8',
        );
      }
      return out;
    }

    it('exports styled .xlsx employee directory with PK\\x03\\x04 magic bytes, strict PII/salary masking, Khmer Unicode & CWE-1236 neutralization', async () => {
      const { service, repository, fieldEncryption } = buildService();
      const natAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employees',
        'national_id_enc',
      );
      const bankAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employees',
        'bank_account_enc',
      );
      const salaryAad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'employment_contracts',
        'base_salary_enc',
      );

      vi.mocked(repository.listEmployees).mockResolvedValue([
        makeEmployee({
          employeeCode: 'JL-001',
          fullNameEn: '=HYPERLINK("http://evil","Click")',
          fullNameKh: 'សុខ ដារ៉ា',
          nssfId: 'NSSF-999',
          bankCode: 'ABA',
          nationalIdEnc: fieldEncryption.encrypt('0123456789', natAad),
          bankAccountEnc: fieldEncryption.encrypt('0009994321', bankAad),
        }),
      ]);
      vi.mocked(repository.listContractsByEmployeeIds).mockResolvedValue([
        makeContract(
          {
            baseSalaryEnc: fieldEncryption.encrypt('750.00', salaryAad),
            salaryCurrency: 'USD',
            cumulativeFdcMonths: 22,
          },
          fieldEncryption,
        ),
      ]);

      // 1) Masked .xlsx (includeSensitive: false)
      const maskedBuf = await service.exportEmployeesXlsx(
        TENANT_ID,
        {},
        { includeSensitive: false },
      );
      expect(maskedBuf.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );
      expect(inspectZipSafety(maskedBuf).entryCount).toBeGreaterThan(3);

      const maskedEntries = readZipXmlEntries(maskedBuf);
      const maskedDataXml = `${maskedEntries['xl/worksheets/sheet1.xml'] ?? ''}\n${maskedEntries['xl/sharedStrings.xml'] ?? ''}`;
      expect(maskedDataXml).not.toContain('750');
      expect(maskedDataXml).not.toContain('NSSF-999');
      expect(maskedDataXml).not.toContain('6789');
      expect(maskedDataXml).not.toContain('4321');
      expect(maskedDataXml).not.toContain('0123456789');
      expect(maskedDataXml).not.toContain('0009994321');

      const maskedParsed = await parseSpreadsheetUpload(
        { buffer: maskedBuf, fileName: 'employees-masked.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(maskedParsed.rows[0].values['Full Name (EN)']).toBe(
        '\'=HYPERLINK("http://evil","Click")',
      );
      expect(maskedParsed.rows[0].values['ឈ្មោះ (KH)']).toBe('សុខ ដារ៉ា');
      expect(maskedParsed.rows[0].values['Base Salary']).toBe('');
      expect(maskedParsed.rows[0].values['NSSF ID']).toBe('');

      // 2) Authorized .xlsx (includeSensitive: true)
      const authBuf = await service.exportEmployeesXlsx(
        TENANT_ID,
        {},
        { includeSensitive: true },
      );
      const authXmlMap = readZipXmlEntries(authBuf);
      expect(authXmlMap['xl/styles.xml']).toContain('$#,##0.00');
      const authAllXml = Object.values(authXmlMap).join('\n');
      expect(authAllXml).not.toContain('0123456789');
      expect(authAllXml).not.toContain('0009994321');

      const authParsed = await parseSpreadsheetUpload(
        { buffer: authBuf, fileName: 'employees-auth.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(authParsed.rows[0].values['Base Salary']).toBe('750');
      expect(authParsed.rows[0].values['Currency']).toBe('USD');
      expect(authParsed.rows[0].values['NSSF ID']).toBe('NSSF-999');
      expect(authParsed.rows[0].values['National ID (Masked)']).toBe(
        '******6789',
      );
      expect(authParsed.rows[0].values['Bank Account (Masked)']).toBe(
        '******4321',
      );
    });

    it('generates 2-sheet .xlsx employee & opening-balances templates (with dropdowns & bilingual EN+KH guide) and round-trips .xlsx employee import', async () => {
      const { service, repository } = buildService();

      // 1) Employee 2-sheet template
      const empTemplateBuf = await service.getEmployeesImportTemplateXlsx();
      expect(empTemplateBuf.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );
      const empSafety = inspectZipSafety(empTemplateBuf);
      expect(empSafety.entries).toEqual(
        expect.arrayContaining([
          'xl/worksheets/sheet1.xml',
          'xl/worksheets/sheet2.xml',
        ]),
      );

      const empXml = readZipXmlEntries(empTemplateBuf);
      expect(empXml['xl/workbook.xml']).toContain('Template');
      expect(empXml['xl/workbook.xml']).toContain('Instructions');
      expect(empXml['xl/worksheets/sheet1.xml']).toContain('<dataValidation');
      expect(empXml['xl/worksheets/sheet1.xml']).toContain('MALE,FEMALE,OTHER');
      expect(empXml['xl/worksheets/sheet1.xml']).toContain('FDC,UDC');
      expect(empXml['xl/worksheets/sheet1.xml']).toContain('USD,KHR');
      expect(empXml['xl/sharedStrings.xml']).toContain('ការពិពណ៌នា (ខ្មែរ)');

      const parsedInstructions = await parseSpreadsheetUpload(
        { buffer: empTemplateBuf, fileName: 'nexhr-employees-template.xlsx' },
        { maxRows: 50, sheetName: 'Instructions', headerRowNumber: 3 },
      );
      expect(parsedInstructions.headers).toContain('ការពិពណ៌នា (ខ្មែរ)');
      expect(parsedInstructions.totalRows).toBe(12);

      const parsedTemplate = await parseSpreadsheetUpload(
        { buffer: empTemplateBuf, fileName: 'nexhr-employees-template.xlsx' },
        { maxRows: 50 },
      );
      expect(parsedTemplate.headers).toHaveLength(12);
      expect(parsedTemplate.headers).toEqual([
        'employeeCode',
        'fullNameKh',
        'fullNameEn',
        'gender',
        'hireDate',
        'branchCode',
        'departmentCode',
        'contractType',
        'validFrom',
        'validTo',
        'baseSalary',
        'salaryCurrency',
      ]);

      // Round-trip: upload the 2-sheet .xlsx template straight into importEmployeesCsv (dryRun + atomic commit)
      const fileBase64 = empTemplateBuf.toString('base64');
      const dryRunResult = await service.importEmployeesCsv(
        TENANT_ID,
        {
          fileBase64,
          fileName: 'nexhr-employees-import-template.xlsx',
          dryRun: true,
        },
        ACTOR_ID,
      );
      expect(dryRunResult.dryRun).toBe(true);
      expect(dryRunResult.valid).toBe(true);
      expect(dryRunResult.totalRows).toBe(1);
      expect(dryRunResult.rows[0].employeeCode).toBe('EMP-0101');
      expect(dryRunResult.rows[0].fullNameKh).toBe('សុខ ដារ៉ា');
      expect(dryRunResult.rows[0].computedFdcMonths).toBe(11.55);
      expect(repository.importEmployeesWithContractsAtomic).not.toHaveBeenCalled();

      vi.mocked(
        repository.importEmployeesWithContractsAtomic,
      ).mockResolvedValue({
        createdCount: 1,
        auditId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        employees: [makeEmployee({ employeeCode: 'EMP-0101' })],
      });

      const commitResult = await service.importEmployeesCsv(
        TENANT_ID,
        {
          fileBase64,
          fileName: 'nexhr-employees-import-template.xlsx',
          dryRun: false,
        },
        ACTOR_ID,
      );
      expect(commitResult.dryRun).toBe(false);
      expect(commitResult.createdCount).toBe(1);
      expect(commitResult.auditId).toBe('cccccccc-cccc-4ccc-8ccc-cccccccccccc');

      // Security: rejects macro .xlsm and corrupt non-ZIP .xlsx payloads
      await expect(
        service.importEmployeesCsv(
          TENANT_ID,
          { fileBase64, fileName: 'macro.xlsm', dryRun: true },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.importEmployeesCsv(
          TENANT_ID,
          {
            fileBase64: Buffer.from('NOT-A-VALID-ZIP', 'utf8').toString(
              'base64',
            ),
            fileName: 'corrupt.xlsx',
            dryRun: true,
          },
          ACTOR_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      // 2) Opening balances 2-sheet template
      const obTemplateBuf = await service.getOpeningBalancesTemplateXlsx();
      expect(obTemplateBuf.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );
      expect(inspectZipSafety(obTemplateBuf).entries).toEqual(
        expect.arrayContaining([
          'xl/worksheets/sheet1.xml',
          'xl/worksheets/sheet2.xml',
        ]),
      );
      const obXml = readZipXmlEntries(obTemplateBuf);
      expect(obXml['xl/workbook.xml']).toContain('Template');
      expect(obXml['xl/workbook.xml']).toContain('Instructions');
      expect(obXml['xl/styles.xml']).toContain('$#,##0.00');
      expect(obXml['xl/sharedStrings.xml']).toContain('ការពិពណ៌នា (ខ្មែរ)');

      const parsedObInstructions = await parseSpreadsheetUpload(
        { buffer: obTemplateBuf, fileName: 'opening-balances.xlsx' },
        { maxRows: 50, sheetName: 'Instructions', headerRowNumber: 3 },
      );
      expect(parsedObInstructions.headers).toContain('ការពិពណ៌នា (ខ្មែរ)');
      expect(parsedObInstructions.totalRows).toBe(7);

      const parsedOb = await parseSpreadsheetUpload(
        { buffer: obTemplateBuf, fileName: 'opening-balances.xlsx' },
        { maxRows: 50 },
      );
      expect(parsedOb.headers).toEqual([
        'employeeCode',
        'openingWorkedDaysInSemester',
        'priorCumulativeFdcMonths',
        'priorFdcStartDate',
        'priorFdcGrossWagesTotal',
        'annualLeaveDays',
        'leaveAsOfDate',
      ]);
      expect(parsedOb.rows[0].values).toEqual({
        employeeCode: 'EMP-0001',
        openingWorkedDaysInSemester: '78',
        priorCumulativeFdcMonths: '6',
        priorFdcStartDate: '2025-07-01',
        priorFdcGrossWagesTotal: '2100',
        annualLeaveDays: '9',
        leaveAsOfDate: '2026-01-01',
      });
    });

    it('enforces 3-Pack PII stripping identically across listEmployees, listEmployeesPage, getEmployeeById, exportEmployeesCsv, and exportEmployeesXlsx', async () => {
      const { service, repository, fieldEncryption } = buildService();
      vi.mocked(repository.listCustomFieldDefinitions).mockResolvedValue([
        {
          fieldDefId: 'cf-b',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'work_desk',
          labelEn: 'Desk',
          labelKh: 'តុ',
          dataType: 'STRING',
          validationJson: null,
          sensitivity: 'Basic',
          version: 1,
        },
        {
          fieldDefId: 'cf-p',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'emergency_contact',
          labelEn: 'Emergency',
          labelKh: 'បន្ទាន់',
          dataType: 'STRING',
          validationJson: null,
          sensitivity: 'Personal',
          version: 1,
        },
        {
          fieldDefId: 'cf-s',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'bonus_band',
          labelEn: 'Bonus Band',
          labelKh: 'ប្រាក់រង្វាន់',
          dataType: 'STRING',
          validationJson: null,
          sensitivity: 'Sensitive',
          version: 1,
        },
      ]);

      const empRow = makeEmployee({
        nssfId: 'NSSF-999888',
        bankCode: 'ABA',
        nationalIdEnc: fieldEncryption.encrypt('0123456789'),
        bankAccountEnc: fieldEncryption.encrypt('0009994321'),
        devicePin: '7788',
        opening6mWageHistory: [{ month: '2026-01', gross: 850 }],
        customFields: {
          work_desk: 'B2-14',
          emergency_contact: '012-555-777',
          bonus_band: 'EXEC-TIER-A',
        },
      });
      const contractRow = makeContract(
        {
          baseSalaryEnc: fieldEncryption.encrypt(
            '850.00',
            FieldEncryptionService.formatAad(
              TENANT_ID,
              'employment_contracts',
              'base_salary_enc',
            ),
          ),
          salaryCurrency: 'USD',
          priorFdcGrossWagesTotal: 5100,
        },
        fieldEncryption,
      );

      vi.mocked(repository.listEmployees).mockResolvedValue([empRow]);
      repository.listEmployeesPage = vi.fn().mockResolvedValue({
        items: [empRow],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25, total: 1 },
      });
      vi.mocked(repository.findEmployeeById).mockResolvedValue(empRow);
      vi.mocked(repository.listContractsByEmployeeIds).mockResolvedValue([
        contractRow,
      ]);
      vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
        contractRow,
      ]);

      // 1) Pack 1 ONLY (BASIC_DIRECTORY): strips identity, banking, AND compensation on JSON + CSV + XLSX
      const basicClearance = {
        hasIdentityBankingPii: false,
        hasCompensationPayrollPii: false,
      };
      const basicPage = await service.listEmployeesPage(
        TENANT_ID,
        {},
        basicClearance,
      );
      expect(basicPage.items[0].nssfId).toBeNull();
      expect(basicPage.items[0].bankCode).toBeNull();
      expect(basicPage.items[0].nationalIdMasked).toBeNull();
      expect(basicPage.items[0].bankAccountMasked).toBeNull();
      expect(basicPage.items[0].customFields).toEqual({ work_desk: 'B2-14' });

      const basicDetail = await service.getEmployeeById(
        TENANT_ID,
        EMP_ID,
        basicClearance,
      );
      expect(basicDetail.nssfId).toBeNull();
      expect(basicDetail.bankCode).toBeNull();
      expect(basicDetail.nationalIdMasked).toBeNull();
      expect(basicDetail.bankAccountMasked).toBeNull();
      expect(basicDetail.activeContract?.baseSalary).toBeNull();
      expect(basicDetail.activeContract?.salaryCurrency).toBeNull();
      expect(basicDetail.activeContract?.priorFdcGrossWagesTotal).toBeNull();
      expect('baseSalaryEnc' in basicDetail.fdcTenure.contracts[0]).toBe(false);
      expect(basicDetail.fdcTenure.contracts[0].salaryCurrency).toBeNull();
      expect(
        basicDetail.fdcTenure.contracts[0].priorFdcGrossWagesTotal,
      ).toBeNull();
      expect('opening6mWageHistory' in basicDetail).toBe(false);
      expect('devicePin' in basicDetail).toBe(false);
      expect(basicDetail.customFields).toEqual({ work_desk: 'B2-14' });

      const basicCsv = await service.exportEmployeesCsv(
        TENANT_ID,
        {},
        basicClearance,
      );
      expect(basicCsv).not.toContain('NSSF-999888');
      expect(basicCsv).not.toContain('ABA');
      expect(basicCsv).not.toContain('6789');
      expect(basicCsv).not.toContain('4321');
      expect(basicCsv).not.toContain('850.00');
      expect(basicCsv).not.toContain(',USD,');

      const basicXlsx = await service.exportEmployeesXlsx(
        TENANT_ID,
        {},
        basicClearance,
      );
      const parsedBasicXlsx = await parseSpreadsheetUpload(
        { buffer: basicXlsx, fileName: 'basic.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(parsedBasicXlsx.rows[0].values['NSSF ID']).toBe('');
      expect(parsedBasicXlsx.rows[0].values['Bank Code']).toBe('');
      expect(parsedBasicXlsx.rows[0].values['National ID (Masked)']).toBe('');
      expect(parsedBasicXlsx.rows[0].values['Bank Account (Masked)']).toBe('');
      expect(parsedBasicXlsx.rows[0].values['Base Salary']).toBe('');
      expect(parsedBasicXlsx.rows[0].values['Currency']).toBe('');

      // 2) Pack 2 ONLY (IDENTITY_BANKING without COMPENSATION_PAYROLL): identity/banking present, salary STILL stripped
      const identityClearance = {
        hasIdentityBankingPii: true,
        hasCompensationPayrollPii: false,
      };
      const idDetail = await service.getEmployeeById(
        TENANT_ID,
        EMP_ID,
        identityClearance,
      );
      expect(idDetail.nssfId).toBe('NSSF-999888');
      expect(idDetail.bankCode).toBe('ABA');
      expect(idDetail.nationalIdMasked).toBe('******6789');
      expect(idDetail.bankAccountMasked).toBe('******4321');
      expect(idDetail.customFields).toEqual({
        work_desk: 'B2-14',
        emergency_contact: '012-555-777',
      });
      expect(idDetail.activeContract?.baseSalary).toBeNull();
      expect(idDetail.activeContract?.salaryCurrency).toBeNull();
      expect('opening6mWageHistory' in idDetail).toBe(false);
      expect('devicePin' in idDetail).toBe(false);

      const idXlsx = await service.exportEmployeesXlsx(
        TENANT_ID,
        {},
        identityClearance,
      );
      const parsedIdXlsx = await parseSpreadsheetUpload(
        { buffer: idXlsx, fileName: 'identity.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(parsedIdXlsx.rows[0].values['NSSF ID']).toBe('NSSF-999888');
      expect(parsedIdXlsx.rows[0].values['Bank Code']).toBe('ABA');
      expect(parsedIdXlsx.rows[0].values['National ID (Masked)']).toBe(
        '******6789',
      );
      expect(parsedIdXlsx.rows[0].values['Bank Account (Masked)']).toBe(
        '******4321',
      );
      expect(parsedIdXlsx.rows[0].values['Base Salary']).toBe('');
      expect(parsedIdXlsx.rows[0].values['Currency']).toBe('');

      // 3) Pack 3 ONLY (COMPENSATION_PAYROLL without IDENTITY_BANKING): salary present, identity/banking STILL stripped
      const compOnlyClearance = {
        hasIdentityBankingPii: false,
        hasCompensationPayrollPii: true,
      };
      const compDetail = await service.getEmployeeById(
        TENANT_ID,
        EMP_ID,
        compOnlyClearance,
      );
      expect(compDetail.nssfId).toBeNull();
      expect(compDetail.bankCode).toBeNull();
      expect(compDetail.nationalIdMasked).toBeNull();
      expect(compDetail.bankAccountMasked).toBeNull();
      expect(compDetail.activeContract?.baseSalary).toBe('850.00');
      expect(compDetail.activeContract?.salaryCurrency).toBe('USD');
      expect(compDetail.activeContract?.priorFdcGrossWagesTotal).toBe(5100);
      expect(compDetail.devicePin).toBe('7788');
      expect(compDetail.customFields).toEqual({
        work_desk: 'B2-14',
        bonus_band: 'EXEC-TIER-A',
      });
    });

    it('records WORM security audit on service-layer LAST_OWNER_LOCKOUT denial when repository has not already audited it', async () => {
      const { service, repository } = buildService();
      vi.mocked(repository.findEmployeeById).mockResolvedValue(
        makeEmployee({
          userId: '55555555-5555-4555-8555-555555555599',
        }),
      );
      vi.mocked(repository.executeOffboardingBundle).mockRejectedValue(
        new ConflictException(
          'LAST_OWNER_LOCKOUT: Cannot offboard the sole active OWNER of this tenant.',
        ),
      );

      await expect(
        service.executeOffboardingBundle({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          terminationDate: new Date('2026-12-31T00:00:00.000Z'),
          departureReason: 'RESIGNATION',
          actorUserId: ACTOR_ID,
        }),
      ).rejects.toThrow(/LAST_OWNER_LOCKOUT/);

      expect(repository.writeAuditLog).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          actorUserId: ACTOR_ID,
          action: 'EMPLOYEE_OFFBOARD_LAST_OWNER_DENIED',
          entityType: 'Employee',
          entityId: EMP_ID,
        }),
      );
    });
  });
});
