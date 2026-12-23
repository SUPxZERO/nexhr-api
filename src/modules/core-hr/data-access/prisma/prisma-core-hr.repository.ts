import { Injectable } from '@nestjs/common';
import type {
  Branch,
  Employee,
  EmploymentContract,
  Prisma,
  Tenant,
} from '@prisma/client';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  BranchRecord,
  ContractTypeValue,
  ContractWithPriorTenureRecord,
  DepartureReasonValue,
  EmployeeRecord,
  ICoreHrRepository,
  OffboardingBundleInput,
  OffboardingBundleResult,
  PayBasisValue,
  SaveOpeningBalancesInput,
  TenantRecord,
  UpsertBranchInput,
  UpsertEmployeeInput,
} from '../interfaces/core-hr.repository.interface';

function mapTenant(row: Tenant): TenantRecord {
  return {
    tenantId: row.tenantId,
    companyName: row.companyName,
    khmerName: row.khmerName,
    taxId: row.taxId,
    domainSlug: row.domainSlug,
    status: row.status,
    defaultCurrency: row.defaultCurrency,
    retentionPolicyJson: row.retentionPolicyJson,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapBranch(row: Branch): BranchRecord {
  return {
    branchId: row.branchId,
    tenantId: row.tenantId,
    branchName: row.branchName,
    isPilot: row.isPilot,
    radiusMeters: row.radiusMeters,
    deviceIps: row.deviceIps,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapEmployee(row: Employee): EmployeeRecord {
  return {
    employeeId: row.employeeId,
    tenantId: row.tenantId,
    branchId: row.branchId,
    departmentId: row.departmentId,
    managerId: row.managerId,
    userId: row.userId,
    employeeCode: row.employeeCode,
    fullNameEn: row.fullNameEn,
    fullNameKh: row.fullNameKh,
    nssfId: row.nssfId,
    bankCode: row.bankCode,
    dependentsCount: row.dependentsCount,
    residencyStatus: row.residencyStatus,
    enableSalaryTax: row.enableSalaryTax,
    enableSeniority: row.enableSeniority,
    payGroupId: row.payGroupId,
    devicePin: row.devicePin,
    version: row.version,
    hireDate: row.hireDate,
    terminationDate: row.terminationDate,
    departureReason: row.departureReason as DepartureReasonValue | null,
    status: row.status,
    opening6mWageHistory: row.opening6mWageHistory,
    openingWorkedDaysInSemester: row.openingWorkedDaysInSemester,
    openingLeaveBalances: row.openingLeaveBalances,
    customFields: row.customFields,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapContract(row: EmploymentContract): ContractWithPriorTenureRecord {
  return {
    contractId: row.contractId,
    tenantId: row.tenantId,
    employeeId: row.employeeId,
    contractType: row.contractType as ContractTypeValue,
    payBasis: row.payBasis as PayBasisValue,
    salaryCurrency: row.salaryCurrency,
    validFrom: row.validFrom,
    validTo: row.validTo,
    systemValidFrom: row.systemValidFrom,
    supersedesContractId: row.supersedesContractId,
    version: row.version,
    cumulativeFdcMonths: Number(row.cumulativeFdcMonths),
    priorCumulativeFdcMonths: Number(row.priorCumulativeFdcMonths),
    priorFdcStartDate: row.priorFdcStartDate,
    priorFdcGrossWagesTotal: Number(row.priorFdcGrossWagesTotal),
    probationMonths: row.probationMonths,
    tacitUdcConversionPending: row.tacitUdcConversionPending,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

@Injectable()
export class PrismaCoreHrRepository implements ICoreHrRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async findTenantById(tenantId: string): Promise<TenantRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.tenant.findUnique({ where: { tenantId } });
      return row ? mapTenant(row) : null;
    }, tenantId);
  }

  async upsertBranch(input: UpsertBranchInput): Promise<BranchRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = input.branchId
        ? await db.branch.upsert({
            where: { branchId: input.branchId },
            create: {
              branchId: input.branchId,
              tenantId: input.tenantId,
              branchName: input.branchName,
              isPilot: input.isPilot ?? false,
              radiusMeters: input.radiusMeters ?? 150,
              deviceIps: input.deviceIps ?? [],
            },
            update: {
              branchName: input.branchName,
              isPilot: input.isPilot,
              radiusMeters: input.radiusMeters,
              deviceIps: input.deviceIps,
            },
          })
        : await db.branch.create({
            data: {
              tenantId: input.tenantId,
              branchName: input.branchName,
              isPilot: input.isPilot ?? false,
              radiusMeters: input.radiusMeters ?? 150,
              deviceIps: input.deviceIps ?? [],
            },
          });
      return mapBranch(row);
    }, input.tenantId);
  }

  async upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employee.upsert({
        where: {
          tenantId_employeeCode: {
            tenantId: input.tenantId,
            employeeCode: input.employeeCode,
          },
        },
        create: {
          employeeId: input.employeeId,
          tenantId: input.tenantId,
          branchId: input.branchId,
          departmentId: input.departmentId,
          managerId: input.managerId ?? null,
          userId: input.userId ?? null,
          employeeCode: input.employeeCode,
          fullNameEn: input.fullNameEn,
          fullNameKh: input.fullNameKh,
          nationalIdEnc: input.nationalIdEnc ?? null,
          nssfId: input.nssfId ?? null,
          bankCode: input.bankCode ?? null,
          bankAccountEnc: input.bankAccountEnc ?? null,
          dependentsCount: input.dependentsCount ?? 0,
          residencyStatus: input.residencyStatus ?? 'RESIDENT',
          enableSalaryTax: input.enableSalaryTax ?? true,
          enableSeniority: input.enableSeniority ?? true,
          payGroupId: input.payGroupId ?? null,
          devicePin: input.devicePin ?? null,
          hireDate: input.hireDate,
          status: input.status ?? 'ACTIVE',
          customFields: input.customFields
            ? (input.customFields as Prisma.InputJsonValue)
            : undefined,
        },
        update: {
          branchId: input.branchId,
          departmentId: input.departmentId,
          managerId: input.managerId,
          userId: input.userId,
          fullNameEn: input.fullNameEn,
          fullNameKh: input.fullNameKh,
          nationalIdEnc: input.nationalIdEnc,
          nssfId: input.nssfId,
          bankCode: input.bankCode,
          bankAccountEnc: input.bankAccountEnc,
          dependentsCount: input.dependentsCount,
          residencyStatus: input.residencyStatus,
          enableSalaryTax: input.enableSalaryTax,
          enableSeniority: input.enableSeniority,
          payGroupId: input.payGroupId,
          devicePin: input.devicePin,
          status: input.status,
          version: { increment: 1 },
          customFields: input.customFields
            ? (input.customFields as Prisma.InputJsonValue)
            : undefined,
        },
      });
      return mapEmployee(row);
    }, input.tenantId);
  }

  async findContractsWithPriorTenure(
    tenantId: string,
    employeeId: string,
  ): Promise<ContractWithPriorTenureRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const rows = await db.employmentContract.findMany({
        where: { tenantId, employeeId },
        orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
      });
      return rows.map(mapContract);
    }, tenantId);
  }

  async saveOpeningBalances(
    input: SaveOpeningBalancesInput,
  ): Promise<EmployeeRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const updated = await db.employee.update({
        where: { employeeId: input.employeeId },
        data: {
          opening6mWageHistory:
            input.opening6mWageHistory as unknown as Prisma.InputJsonValue,
          openingWorkedDaysInSemester: input.openingWorkedDaysInSemester,
          openingLeaveBalances:
            input.openingLeaveBalances as unknown as Prisma.InputJsonValue,
          version: { increment: 1 },
        },
      });

      if (
        input.priorCumulativeFdcMonths !== undefined ||
        input.priorFdcGrossWagesTotal !== undefined ||
        input.priorFdcStartDate !== undefined
      ) {
        const latestContract = await db.employmentContract.findFirst({
          where: { tenantId: input.tenantId, employeeId: input.employeeId },
          orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
        });
        if (latestContract) {
          await db.employmentContract.update({
            where: { contractId: latestContract.contractId },
            data: {
              priorCumulativeFdcMonths: input.priorCumulativeFdcMonths,
              priorFdcStartDate: input.priorFdcStartDate,
              priorFdcGrossWagesTotal: input.priorFdcGrossWagesTotal,
              version: { increment: 1 },
            },
          });
        }
      }

      return mapEmployee(updated);
    }, input.tenantId);
  }

  async executeOffboardingBundle(
    input: OffboardingBundleInput,
  ): Promise<OffboardingBundleResult> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;

      const employee = await db.employee.update({
        where: { employeeId: input.employeeId },
        data: {
          status: 'TERMINATED',
          terminationDate: input.terminationDate,
          departureReason: input.departureReason,
          version: { increment: 1 },
        },
      });

      const closedContracts = await db.employmentContract.updateMany({
        where: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          status: 'RUNNING',
        },
        data: {
          status: 'TERMINATED',
          validTo: input.terminationDate,
        },
      });

      let userAccountDeactivated = false;
      if (employee.userId) {
        await db.userAccount.update({
          where: { userId: employee.userId },
          data: {
            status: 'SUSPENDED',
            tokenVersion: { increment: 1 },
          },
        });
        userAccountDeactivated = true;
      }

      return {
        employeeId: employee.employeeId,
        tenantId: input.tenantId,
        status: employee.status,
        terminationDate: input.terminationDate,
        departureReason: input.departureReason,
        contractsClosedCount: closedContracts.count,
        userAccountDeactivated,
        biometricWipeQueued: Boolean(employee.devicePin),
      };
    }, input.tenantId);
  }
}
