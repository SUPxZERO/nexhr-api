import { Injectable, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  type Branch,
  type Department,
  type Employee,
  type EmploymentContract,
  type Tenant,
} from '@prisma/client';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  BranchRecord,
  ContractTypeValue,
  ContractWithPriorTenureRecord,
  CreateBranchInput,
  CreateContractInput,
  CreateDepartmentInput,
  DepartmentRecord,
  DepartureReasonValue,
  EmployeeRecord,
  ICoreHrRepository,
  ImportOpeningBalancesAtomicResult,
  ListEmployeesQuery,
  OffboardingBundleInput,
  OffboardingBundleResult,
  PayBasisValue,
  SaveOpeningBalancesInput,
  TenantRecord,
  TenantSummaryRecord,
  UpdateBranchInput,
  UpdateContractInput,
  UpdateDepartmentInput,
  UpdateEmployeeInput,
  UpdateTenantInput,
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

interface BranchGeoProjection {
  branchId: string;
  latitude: number | null;
  longitude: number | null;
  geofencePolygon: Record<string, unknown> | null;
}

function mapBranch(
  row: Branch,
  geo?: Partial<BranchGeoProjection> | null,
): BranchRecord {
  return {
    branchId: row.branchId,
    tenantId: row.tenantId,
    branchName: row.branchName,
    isPilot: row.isPilot,
    radiusMeters: row.radiusMeters,
    deviceIps: row.deviceIps,
    latitude:
      geo?.latitude === undefined || geo?.latitude === null
        ? null
        : Number(geo.latitude),
    longitude:
      geo?.longitude === undefined || geo?.longitude === null
        ? null
        : Number(geo.longitude),
    geofencePolygon: geo?.geofencePolygon ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapDepartment(row: Department): DepartmentRecord {
  return {
    departmentId: row.departmentId,
    tenantId: row.tenantId,
    branchId: row.branchId,
    parentDeptId: row.parentDeptId,
    deptName: row.deptName,
    costCenterCode: row.costCenterCode,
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
    nationalIdEnc: row.nationalIdEnc,
    nssfId: row.nssfId,
    bankCode: row.bankCode,
    bankAccountEnc: row.bankAccountEnc,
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
    baseSalaryEnc: row.baseSalaryEnc,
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

  async updateTenant(
    tenantId: string,
    input: UpdateTenantInput,
  ): Promise<TenantRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.tenant.update({
        where: { tenantId },
        data: {
          companyName: input.companyName,
          khmerName: input.khmerName,
          taxId: input.taxId,
          defaultCurrency: input.defaultCurrency,
          retentionPolicyJson:
            input.retentionPolicyJson === undefined
              ? undefined
              : input.retentionPolicyJson === null
                ? undefined
                : (input.retentionPolicyJson as Prisma.InputJsonValue),
        },
      });
      return mapTenant(row);
    }, tenantId);
  }

  async getTenantSummary(tenantId: string): Promise<TenantSummaryRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const [
        totalEmployees,
        activeEmployees,
        branchCount,
        departmentCount,
        pendingLeaveRequests,
        latestCycle,
        activeJobsCount,
        activeCandidatesCount,
        recentAudits,
      ] = await Promise.all([
        db.employee.count({ where: { tenantId } }),
        db.employee.count({ where: { tenantId, status: 'ACTIVE' } }),
        db.branch.count({ where: { tenantId } }),
        db.department.count({ where: { tenantId } }),
        db.leaveRequest.count({ where: { tenantId, status: 'PENDING' } }),
        db.payrollCycle.findFirst({
          where: { tenantId },
          orderBy: [{ createdAt: 'desc' }],
          select: { cycleId: true, periodMonth: true },
        }),
        db.jobRequisition.count({ where: { tenantId, status: 'OPEN' } }),
        db.candidateApplication.count({
          where: {
            tenantId,
            stage: { notIn: ['REJECTED', 'WITHDRAWN', 'HIRED'] },
          },
        }),
        db.wormAuditLog.findMany({
          where: { tenantId },
          orderBy: [{ createdAt: 'desc' }],
          take: 10,
          select: {
            auditId: true,
            action: true,
            entityType: true,
            entityId: true,
            actorUserId: true,
            summaryEn: true,
            summaryKh: true,
            createdAt: true,
          },
        }),
      ]);

      let latestPayrollNetKhr = 0;
      if (latestCycle) {
        const agg = await db.payslip.aggregate({
          where: {
            tenantId,
            cycleId: latestCycle.cycleId,
            isReversed: false,
          },
          _sum: { netPayRoundedKhr: true },
        });
        latestPayrollNetKhr = Number(agg._sum.netPayRoundedKhr ?? 0);
      }

      return {
        tenantId,
        totalEmployees,
        activeEmployees,
        branchCount,
        departmentCount,
        pendingLeaveRequests,
        latestPayrollPeriod: latestCycle?.periodMonth ?? null,
        latestPayrollNetKhr,
        activeJobsCount,
        activeCandidatesCount,
        recentAuditEntries: recentAudits,
      };
    }, tenantId);
  }

  private async applyBranchGeoUpdate(
    db: Prisma.TransactionClient,
    tenantId: string,
    branchId: string,
    input: {
      latitude?: number | null;
      longitude?: number | null;
      geofencePolygon?: Record<string, unknown> | null;
    },
  ): Promise<void> {
    if (input.latitude !== undefined || input.longitude !== undefined) {
      if (
        typeof input.latitude === 'number' &&
        typeof input.longitude === 'number'
      ) {
        await db.$executeRaw`
          UPDATE branches
          SET center_point = ST_SetSRID(ST_MakePoint(${input.longitude}, ${input.latitude}), 4326)::geography
          WHERE branch_id = ${branchId}::uuid AND tenant_id = ${tenantId}::uuid
        `;
      } else if (input.latitude === null || input.longitude === null) {
        await db.$executeRaw`
          UPDATE branches
          SET center_point = NULL
          WHERE branch_id = ${branchId}::uuid AND tenant_id = ${tenantId}::uuid
        `;
      }
    }

    if (input.geofencePolygon !== undefined) {
      if (input.geofencePolygon === null) {
        await db.$executeRaw`
          UPDATE branches
          SET geofence_polygon = NULL
          WHERE branch_id = ${branchId}::uuid AND tenant_id = ${tenantId}::uuid
        `;
      } else {
        const geoJson = JSON.stringify(input.geofencePolygon);
        await db.$executeRaw`
          UPDATE branches
          SET geofence_polygon = ST_SetSRID(ST_GeomFromGeoJSON(${geoJson}), 4326)
          WHERE branch_id = ${branchId}::uuid AND tenant_id = ${tenantId}::uuid
        `;
      }
    }
  }

  private async fetchBranchGeoMap(
    db: Prisma.TransactionClient,
    tenantId: string,
    branchId?: string,
  ): Promise<Map<string, BranchGeoProjection>> {
    const rows = branchId
      ? await db.$queryRaw<BranchGeoProjection[]>`
          SELECT
            branch_id AS "branchId",
            ST_Y(center_point::geometry) AS "latitude",
            ST_X(center_point::geometry) AS "longitude",
            CASE
              WHEN geofence_polygon IS NOT NULL
                THEN ST_AsGeoJSON(geofence_polygon)::jsonb
              ELSE NULL
            END AS "geofencePolygon"
          FROM branches
          WHERE tenant_id = ${tenantId}::uuid AND branch_id = ${branchId}::uuid
        `
      : await db.$queryRaw<BranchGeoProjection[]>`
          SELECT
            branch_id AS "branchId",
            ST_Y(center_point::geometry) AS "latitude",
            ST_X(center_point::geometry) AS "longitude",
            CASE
              WHEN geofence_polygon IS NOT NULL
                THEN ST_AsGeoJSON(geofence_polygon)::jsonb
              ELSE NULL
            END AS "geofencePolygon"
          FROM branches
          WHERE tenant_id = ${tenantId}::uuid
        `;

    const map = new Map<string, BranchGeoProjection>();
    for (const r of rows) {
      map.set(r.branchId, r);
    }
    return map;
  }

  async listBranches(tenantId: string): Promise<BranchRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const [rows, geoMap] = await Promise.all([
        db.branch.findMany({
          where: { tenantId },
          orderBy: [{ createdAt: 'asc' }],
        }),
        this.fetchBranchGeoMap(db, tenantId),
      ]);
      return rows.map((row) => mapBranch(row, geoMap.get(row.branchId)));
    }, tenantId);
  }

  async findBranchById(
    tenantId: string,
    branchId: string,
  ): Promise<BranchRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.branch.findFirst({
        where: { tenantId, branchId },
      });
      if (!row) return null;
      const geoMap = await this.fetchBranchGeoMap(db, tenantId, branchId);
      return mapBranch(row, geoMap.get(row.branchId));
    }, tenantId);
  }

  async createBranch(input: CreateBranchInput): Promise<BranchRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.branch.create({
        data: {
          tenantId: input.tenantId,
          branchName: input.branchName,
          isPilot: input.isPilot ?? false,
          radiusMeters: input.radiusMeters ?? 150,
          deviceIps: input.deviceIps ?? [],
        },
      });
      await this.applyBranchGeoUpdate(db, input.tenantId, row.branchId, input);
      const geoMap = await this.fetchBranchGeoMap(
        db,
        input.tenantId,
        row.branchId,
      );
      return mapBranch(row, geoMap.get(row.branchId));
    }, input.tenantId);
  }

  async updateBranch(
    tenantId: string,
    branchId: string,
    input: UpdateBranchInput,
  ): Promise<BranchRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.branch.update({
        where: { branchId },
        data: {
          branchName: input.branchName,
          isPilot: input.isPilot,
          radiusMeters: input.radiusMeters,
          deviceIps: input.deviceIps,
        },
      });
      await this.applyBranchGeoUpdate(db, tenantId, row.branchId, input);
      const geoMap = await this.fetchBranchGeoMap(db, tenantId, row.branchId);
      return mapBranch(row, geoMap.get(row.branchId));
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
      await this.applyBranchGeoUpdate(db, input.tenantId, row.branchId, input);
      const geoMap = await this.fetchBranchGeoMap(
        db,
        input.tenantId,
        row.branchId,
      );
      return mapBranch(row, geoMap.get(row.branchId));
    }, input.tenantId);
  }

  async listDepartments(tenantId: string): Promise<DepartmentRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const rows = await db.department.findMany({
        where: { tenantId },
        orderBy: [{ createdAt: 'asc' }],
      });
      return rows.map(mapDepartment);
    }, tenantId);
  }

  async findDepartmentById(
    tenantId: string,
    departmentId: string,
  ): Promise<DepartmentRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.department.findFirst({
        where: { tenantId, departmentId },
      });
      return row ? mapDepartment(row) : null;
    }, tenantId);
  }

  async createDepartment(
    input: CreateDepartmentInput,
  ): Promise<DepartmentRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.department.create({
        data: {
          tenantId: input.tenantId,
          branchId: input.branchId ?? null,
          parentDeptId: input.parentDeptId ?? null,
          deptName: input.deptName,
          costCenterCode: input.costCenterCode ?? null,
        },
      });
      return mapDepartment(row);
    }, input.tenantId);
  }

  async updateDepartment(
    tenantId: string,
    departmentId: string,
    input: UpdateDepartmentInput,
  ): Promise<DepartmentRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.department.update({
        where: { departmentId },
        data: {
          branchId: input.branchId,
          parentDeptId: input.parentDeptId,
          deptName: input.deptName,
          costCenterCode: input.costCenterCode,
        },
      });
      return mapDepartment(row);
    }, tenantId);
  }

  async listEmployees(
    tenantId: string,
    query: ListEmployeesQuery,
  ): Promise<EmployeeRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const where: Prisma.EmployeeWhereInput = { tenantId };
      if (query.branchId) {
        where.branchId = query.branchId;
      }
      if (query.departmentId) {
        where.departmentId = query.departmentId;
      }
      if (query.employeeId) {
        where.employeeId = query.employeeId;
      }
      if (query.userId) {
        where.userId = query.userId;
      }
      if (query.status) {
        where.status = query.status;
      }
      if (query.search && query.search.trim().length > 0) {
        const term = query.search.trim();
        where.OR = [
          { employeeCode: { contains: term, mode: 'insensitive' } },
          { fullNameEn: { contains: term, mode: 'insensitive' } },
          { fullNameKh: { contains: term, mode: 'insensitive' } },
        ];
      }
      const rows = await db.employee.findMany({
        where,
        orderBy: [{ employeeCode: 'asc' }],
      });
      return rows.map(mapEmployee);
    }, tenantId);
  }

  async findEmployeeById(
    tenantId: string,
    employeeId: string,
  ): Promise<EmployeeRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employee.findFirst({
        where: { tenantId, employeeId },
      });
      return row ? mapEmployee(row) : null;
    }, tenantId);
  }

  async createEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employee.create({
        data: {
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
      });
      return mapEmployee(row);
    }, input.tenantId);
  }

  async updateEmployee(
    tenantId: string,
    employeeId: string,
    input: UpdateEmployeeInput,
  ): Promise<EmployeeRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employee.update({
        where: { employeeId },
        data: {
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
          customFields:
            input.customFields === undefined
              ? undefined
              : input.customFields === null
                ? undefined
                : (input.customFields as Prisma.InputJsonValue),
        },
      });
      return mapEmployee(row);
    }, tenantId);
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

  async hasActiveTenantMembership(
    tenantId: string,
    userId: string,
  ): Promise<boolean> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const membership = await db.tenantMembership.findFirst({
        where: { tenantId, userId, status: 'ACTIVE' },
        select: { membershipId: true },
      });
      return Boolean(membership);
    }, tenantId);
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

  async listContractsByEmployeeIds(
    tenantId: string,
    employeeIds: string[],
  ): Promise<ContractWithPriorTenureRecord[]> {
    if (employeeIds.length === 0) {
      return [];
    }
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const rows = await db.employmentContract.findMany({
        where: { tenantId, employeeId: { in: employeeIds } },
        orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
      });
      return rows.map(mapContract);
    }, tenantId);
  }

  async findContractById(
    tenantId: string,
    employeeId: string,
    contractId: string,
  ): Promise<ContractWithPriorTenureRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employmentContract.findFirst({
        where: { tenantId, employeeId, contractId },
      });
      return row ? mapContract(row) : null;
    }, tenantId);
  }

  async createContract(
    input: CreateContractInput,
  ): Promise<ContractWithPriorTenureRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employmentContract.create({
        data: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          contractType: input.contractType,
          payBasis: input.payBasis,
          baseSalaryEnc: input.baseSalaryEnc,
          salaryCurrency: input.salaryCurrency ?? 'USD',
          validFrom: input.validFrom,
          validTo: input.validTo ?? null,
          supersedesContractId: input.supersedesContractId ?? null,
          cumulativeFdcMonths: input.cumulativeFdcMonths ?? 0,
          priorCumulativeFdcMonths: input.priorCumulativeFdcMonths ?? 0,
          priorFdcStartDate: input.priorFdcStartDate ?? null,
          priorFdcGrossWagesTotal: input.priorFdcGrossWagesTotal ?? 0,
          probationMonths: input.probationMonths ?? 3,
          tacitUdcConversionPending: input.tacitUdcConversionPending ?? false,
          status: input.status ?? 'RUNNING',
        },
      });
      return mapContract(row);
    }, input.tenantId);
  }

  async updateContract(
    tenantId: string,
    _employeeId: string,
    contractId: string,
    input: UpdateContractInput,
  ): Promise<ContractWithPriorTenureRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employmentContract.update({
        where: { contractId },
        data: {
          contractType: input.contractType,
          payBasis: input.payBasis,
          baseSalaryEnc: input.baseSalaryEnc,
          salaryCurrency: input.salaryCurrency,
          validFrom: input.validFrom,
          validTo: input.validTo,
          cumulativeFdcMonths: input.cumulativeFdcMonths,
          priorCumulativeFdcMonths: input.priorCumulativeFdcMonths,
          priorFdcStartDate: input.priorFdcStartDate,
          priorFdcGrossWagesTotal: input.priorFdcGrossWagesTotal,
          probationMonths: input.probationMonths,
          tacitUdcConversionPending: input.tacitUdcConversionPending,
          status: input.status,
          version: { increment: 1 },
        },
      });
      return mapContract(row);
    }, tenantId);
  }

  private async applyOpeningBalancesInTx(
    db: Prisma.TransactionClient,
    input: SaveOpeningBalancesInput,
  ): Promise<Employee> {
    const existing = await db.employee.findFirst({
      where: { tenantId: input.tenantId, employeeId: input.employeeId },
      select: { employeeId: true },
    });
    if (!existing) {
      throw new NotFoundException(
        `Employee ${input.employeeId} not found in tenant ${input.tenantId}`,
      );
    }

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

    if (input.openingLeaveBalances.length > 0) {
      const leaveTypes = await db.leaveType.findMany({
        where: { tenantId: input.tenantId },
        select: { leaveTypeId: true, code: true },
      });
      const leaveTypeByCode = new Map(
        leaveTypes.map((lt) => [lt.code.toUpperCase(), lt.leaveTypeId]),
      );

      for (const entry of input.openingLeaveBalances) {
        const leaveTypeId = leaveTypeByCode.get(
          entry.leaveTypeCode.toUpperCase(),
        );
        if (!leaveTypeId) continue;
        const parsedYear = new Date(entry.asOfDate).getUTCFullYear();
        const year = Number.isFinite(parsedYear)
          ? parsedYear
          : new Date().getUTCFullYear();

        await db.leaveBalance.upsert({
          where: {
            tenantId_employeeId_leaveTypeId_year: {
              tenantId: input.tenantId,
              employeeId: input.employeeId,
              leaveTypeId,
              year,
            },
          },
          create: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            leaveTypeId,
            year,
            openingDays: entry.balanceDays,
          },
          update: {
            openingDays: entry.balanceDays,
          },
        });
      }
    }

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

    return updated;
  }

  async saveOpeningBalances(
    input: SaveOpeningBalancesInput,
  ): Promise<EmployeeRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const updated = await this.applyOpeningBalancesInTx(db, input);
      return mapEmployee(updated);
    }, input.tenantId);
  }

  async importOpeningBalancesAtomic(
    tenantId: string,
    items: SaveOpeningBalancesInput[],
    actorUserId: string,
  ): Promise<ImportOpeningBalancesAtomicResult> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const results: ImportOpeningBalancesAtomicResult['results'] = [];

      for (const item of items) {
        await this.applyOpeningBalancesInTx(db, {
          ...item,
          tenantId,
        });
        results.push({ employeeId: item.employeeId, ok: true });
      }

      const audit = await db.wormAuditLog.create({
        data: {
          tenantId,
          actorUserId,
          actorKind: 'HUMAN',
          action: 'OPENING_BALANCES_IMPORTED',
          entityType: 'Employee',
          summaryEn: `Atomically imported opening balances for ${items.length} employee(s)`,
          summaryKh: `បាននាំចូលសមតុល្យបើកសម្រាប់បុគ្គលិក ${items.length} នាក់`,
          beforeAfterJson: {
            after: {
              total: items.length,
              employeeIds: items.map((item) => item.employeeId),
            },
          } as Prisma.InputJsonValue,
        },
      });

      return {
        total: items.length,
        succeeded: items.length,
        failed: 0,
        auditId: audit.auditId,
        results,
      };
    }, tenantId);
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
        // SEC-02: Revoke ONLY the (tenantId, userId) membership + sessions first.
        await db.tenantMembership.updateMany({
          where: {
            tenantId: input.tenantId,
            userId: employee.userId,
          },
          data: {
            status: 'REVOKED',
          },
        });

        await db.userSession.updateMany({
          where: {
            userId: employee.userId,
            activeTenantId: input.tenantId,
            revokedAt: null,
          },
          data: {
            revokedAt: new Date(),
          },
        });

        const remainingActiveMemberships = await db.tenantMembership.count({
          where: {
            userId: employee.userId,
            tenantId: { not: input.tenantId },
            status: 'ACTIVE',
          },
        });

        // Suspend global UserAccount + revoke WebAuthn/Telegram ONLY if 0 other ACTIVE memberships remain.
        if (remainingActiveMemberships === 0) {
          await db.userAccount.update({
            where: { userId: employee.userId },
            data: {
              status: 'SUSPENDED',
              tokenVersion: { increment: 1 },
              webauthnCredentialsJson: Prisma.DbNull,
              passkeySignCount: BigInt(0),
              telegramChatId: null,
              telegramLinkTokenHash: null,
            },
          });

          await db.userSession.updateMany({
            where: {
              userId: employee.userId,
              revokedAt: null,
            },
            data: {
              revokedAt: new Date(),
            },
          });

          userAccountDeactivated = true;
        }
      }

      const beforeAfterJson = {
        after: {
          status: employee.status,
          terminationDate: input.terminationDate.toISOString(),
          departureReason: input.departureReason,
          contractsClosedCount: closedContracts.count,
          userAccountDeactivated,
          biometricWipeQueued: Boolean(employee.devicePin),
          reasonNote: input.reasonNote ?? null,
        },
      };

      // DB trigger owns tenant_seq, prev_hash, and row_hash chain computation.
      const audit = await db.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          action: 'EMPLOYEE_OFFBOARDED',
          entityType: 'Employee',
          entityId: employee.employeeId,
          summaryEn: `Offboarded employee ${employee.employeeCode} (${input.departureReason})`,
          summaryKh: `បានបញ្ចប់កិច្ចសន្យាបុគ្គលិក ${employee.employeeCode}`,
          beforeAfterJson: beforeAfterJson as Prisma.InputJsonValue,
        },
      });

      return {
        employeeId: employee.employeeId,
        tenantId: input.tenantId,
        status: employee.status,
        terminationDate: input.terminationDate,
        departureReason: input.departureReason,
        contractsClosedCount: closedContracts.count,
        userAccountDeactivated,
        biometricWipeQueued: Boolean(employee.devicePin),
        auditId: audit.auditId,
      };
    }, input.tenantId);
  }
}
