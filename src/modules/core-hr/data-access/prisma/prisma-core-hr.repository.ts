import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  type Branch,
  type CustomFieldDefinition,
  type Department,
  type Employee,
  type EmploymentContract,
  type Tenant,
} from '@prisma/client';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import {
  decodeCursor,
  encodeCursor,
} from '../../../../common/dto/list-query.dto';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../../common/utils/bilingual-search.util';
import type {
  BranchRecord,
  ContractTypeValue,
  ContractWithPriorTenureRecord,
  CoreHrCustomFieldDefinitionRecord,
  CoreHrCustomFieldValidationRules,
  CreateBranchInput,
  CreateContractInput,
  CreateDepartmentInput,
  CreateEmployeeWithContractAtomicInput,
  CreateEmployeeWithContractAtomicResult,
  CsvImportAtomicRowInput,
  DepartmentRecord,
  DepartureReasonValue,
  EmployeeRecord,
  ICoreHrRepository,
  ImportEmployeesAtomicResult,
  ImportOpeningBalancesAtomicResult,
  ListEmployeesPageResult,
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
  WriteCoreHrAuditLogInput,
} from '../interfaces/core-hr.repository.interface';

const UUID_CURSOR_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseStrictIsoDate(value: string): Date | null {
  if (!ISO_DATE_RE.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

function toPrismaNullableJson(
  value: Record<string, unknown> | null | undefined,
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (value === undefined) return undefined;
  if (value === null) return Prisma.DbNull;
  return value as Prisma.InputJsonValue;
}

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
    brandingJson: row.brandingJson ?? null,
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

function mapCustomFieldDefinition(
  row: CustomFieldDefinition,
): CoreHrCustomFieldDefinitionRecord {
  return {
    fieldDefId: row.fieldDefId,
    tenantId: row.tenantId,
    entityType: row.entityType,
    fieldKey: row.fieldKey,
    labelEn: row.labelEn,
    labelKh: row.labelKh,
    dataType: row.dataType,
    validationJson:
      row.validationJson &&
      typeof row.validationJson === 'object' &&
      !Array.isArray(row.validationJson)
        ? (row.validationJson as CoreHrCustomFieldValidationRules)
        : null,
    sensitivity: row.sensitivity,
    version: row.version,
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
          retentionPolicyJson: toPrismaNullableJson(input.retentionPolicyJson),
          brandingJson: toPrismaNullableJson(input.brandingJson),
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
        pendingLeaveCount: pendingLeaveRequests,
        latestPayrollPeriod: latestCycle?.periodMonth ?? null,
        latestPayrollNetKhr,
        activeJobsCount,
        openJobsCount: activeJobsCount,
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
        where: { branchId, tenantId },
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
            where: { branchId: input.branchId, tenantId: input.tenantId },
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
        where: { departmentId, tenantId },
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

  async listCustomFieldDefinitions(
    tenantId: string,
    entityType = 'employees',
  ): Promise<CoreHrCustomFieldDefinitionRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const entityTypes =
        entityType === 'employees' || entityType === 'employee'
          ? ['employees', 'employee']
          : [entityType];
      const rows = await db.customFieldDefinition.findMany({
        where: {
          tenantId,
          entityType: { in: entityTypes },
        },
        orderBy: [{ fieldKey: 'asc' }],
      });
      return rows.map(mapCustomFieldDefinition);
    }, tenantId);
  }

  private buildEmployeeWhere(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: {
      excludeFacet?: 'status' | 'branchId' | 'departmentId' | 'contractType';
    },
  ): Prisma.EmployeeWhereInput {
    const where: Prisma.EmployeeWhereInput = { tenantId };
    if (query.branchId && options?.excludeFacet !== 'branchId') {
      where.branchId = query.branchId;
    }
    if (query.departmentId && options?.excludeFacet !== 'departmentId') {
      where.departmentId = query.departmentId;
    }
    if (query.employeeId && query.employeeIds !== undefined) {
      where.employeeId = query.employeeIds.includes(query.employeeId)
        ? query.employeeId
        : { in: [] };
    } else if (query.employeeId) {
      where.employeeId = query.employeeId;
    } else if (query.employeeIds !== undefined) {
      where.employeeId = { in: query.employeeIds };
    }
    if (query.userId) {
      where.userId = query.userId;
    }
    if (query.status && options?.excludeFacet !== 'status') {
      where.status = query.status;
    }
    if (query.contractType && options?.excludeFacet !== 'contractType') {
      where.contracts = {
        some: {
          tenantId,
          status: 'RUNNING',
          contractType: query.contractType,
        },
      };
    }
    const term = normalizeBilingualQuery(query.q ?? query.search);
    if (term) {
      where.OR = [
        { employeeCode: { contains: term, mode: 'insensitive' } },
        { fullNameEn: { contains: term, mode: 'insensitive' } },
        { fullNameKh: { contains: term, mode: 'insensitive' } },
        {
          userAccount: {
            email: { contains: term, mode: 'insensitive' },
          },
        },
      ];
    }
    return where;
  }

  async listEmployees(
    tenantId: string,
    query: ListEmployeesQuery,
  ): Promise<EmployeeRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const where = this.buildEmployeeWhere(tenantId, query);
      const rows = await db.employee.findMany({
        where,
        orderBy: [{ employeeCode: 'asc' }],
      });
      return rows.map(mapEmployee);
    }, tenantId);
  }

  async listEmployeesPage(
    tenantId: string,
    query: ListEmployeesQuery,
  ): Promise<ListEmployeesPageResult> {
    const EMPLOYEE_SORT_ALLOWLIST = {
      employeeCode: 'employeeCode',
      hireDate: 'hireDate',
      fullNameEn: 'fullNameEn',
      fullNameKh: 'fullNameKh',
      status: 'status',
      createdAt: 'createdAt',
    } as const;
    type EmployeeSortField =
      (typeof EMPLOYEE_SORT_ALLOWLIST)[keyof typeof EMPLOYEE_SORT_ALLOWLIST];

    const sortField: EmployeeSortField = resolveSortField(
      query.sortBy,
      EMPLOYEE_SORT_ALLOWLIST,
      'employeeCode',
    );
    const isDateSortField =
      sortField === 'hireDate' || sortField === 'createdAt';
    const sortDir: 'asc' | 'desc' = query.sortDir === 'desc' ? 'desc' : 'asc';
    const limit = Math.min(200, Math.max(1, query.limit ?? 25));

    const decoded = decodeCursor<{
      id?: string;
      sortBy?: string;
      sortValue?: string;
    }>(query.cursor);

    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const baseWhere = this.buildEmployeeWhere(tenantId, query);
      const whereWithCursor: Prisma.EmployeeWhereInput = { ...baseWhere };

      if (
        decoded &&
        typeof decoded.id === 'string' &&
        UUID_CURSOR_RE.test(decoded.id) &&
        typeof decoded.sortValue === 'string' &&
        decoded.sortValue.length <= 256 &&
        (!decoded.sortBy || decoded.sortBy === sortField)
      ) {
        const op = sortDir === 'asc' ? 'gt' : 'lt';
        const sortCursorValue = isDateSortField
          ? new Date(decoded.sortValue)
          : decoded.sortValue;
        const isValidSortValue =
          !isDateSortField ||
          !Number.isNaN((sortCursorValue as Date).getTime());

        if (isValidSortValue) {
          const cursorFilter: Prisma.EmployeeWhereInput = {
            OR: [
              { [sortField]: { [op]: sortCursorValue } },
              {
                [sortField]: sortCursorValue,
                employeeId: { [op]: decoded.id },
              },
            ],
          };
          whereWithCursor.AND = Array.isArray(baseWhere.AND)
            ? [...baseWhere.AND, cursorFilter]
            : baseWhere.AND
              ? [baseWhere.AND, cursorFilter]
              : [cursorFilter];
        }
      }

      const [rawRows, total] = await Promise.all([
        db.employee.findMany({
          where: whereWithCursor,
          orderBy: [{ [sortField]: sortDir }, { employeeId: sortDir }],
          take: limit + 1,
        }),
        db.employee.count({ where: baseWhere }),
      ]);

      const hasNextPage = rawRows.length > limit;
      const pageRows = hasNextPage ? rawRows.slice(0, limit) : rawRows;
      const lastRow =
        hasNextPage && pageRows.length > 0
          ? pageRows[pageRows.length - 1]
          : null;

      let nextCursor: string | null = null;
      if (lastRow) {
        const rawSortVal = lastRow[sortField];
        const sortValue =
          rawSortVal instanceof Date
            ? rawSortVal.toISOString()
            : String(rawSortVal ?? '');
        nextCursor = encodeCursor({
          id: lastRow.employeeId,
          sortBy: sortField,
          sortValue,
        });
      }

      let facets: ListEmployeesPageResult['facets'];
      if (query.includeFacets) {
        const [statusGroups, branchGroups, deptGroups, contractTypeGroups] =
          await Promise.all([
            db.employee.groupBy({
              by: ['status'],
              where: this.buildEmployeeWhere(tenantId, query, {
                excludeFacet: 'status',
              }),
              _count: { _all: true },
            }),
            db.employee.groupBy({
              by: ['branchId'],
              where: this.buildEmployeeWhere(tenantId, query, {
                excludeFacet: 'branchId',
              }),
              _count: { _all: true },
            }),
            db.employee.groupBy({
              by: ['departmentId'],
              where: this.buildEmployeeWhere(tenantId, query, {
                excludeFacet: 'departmentId',
              }),
              _count: { _all: true },
            }),
            db.employmentContract.groupBy({
              by: ['contractType'],
              where: {
                tenantId,
                status: 'RUNNING',
                employee: this.buildEmployeeWhere(tenantId, query, {
                  excludeFacet: 'contractType',
                }),
              },
              _count: { _all: true },
            }),
          ]);

        facets = {
          status: buildFacetBuckets(
            statusGroups.map((g) => ({
              value: g.status,
              count: g._count._all,
            })),
          ),
          branchId: buildFacetBuckets(
            branchGroups.map((g) => ({
              value: g.branchId,
              count: g._count._all,
            })),
          ),
          departmentId: buildFacetBuckets(
            deptGroups.map((g) => ({
              value: g.departmentId,
              count: g._count._all,
            })),
          ),
          contractType: buildFacetBuckets(
            contractTypeGroups.map((g) => ({
              value: g.contractType,
              count: g._count._all,
            })),
          ),
        };
      }

      return {
        items: pageRows.map(mapEmployee),
        pageInfo: {
          nextCursor,
          hasNextPage,
          limit,
          total,
        },
        ...(facets ? { facets } : {}),
      };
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

  async findEmployeeByCode(
    tenantId: string,
    employeeCode: string,
  ): Promise<EmployeeRecord | null> {
    const trimmed = employeeCode.trim();
    if (!trimmed) return null;
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employee.findFirst({
        where: {
          tenantId,
          employeeCode: { equals: trimmed, mode: 'insensitive' },
        },
      });
      return row ? mapEmployee(row) : null;
    }, tenantId);
  }

  private buildEmployeeCreateData(
    input: UpsertEmployeeInput,
  ): Prisma.EmployeeUncheckedCreateInput {
    return {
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
      customFields: toPrismaNullableJson(input.customFields),
    };
  }

  async createEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employee.create({
        data: this.buildEmployeeCreateData(input),
      });
      return mapEmployee(row);
    }, input.tenantId);
  }

  async createEmployeeWithContractAtomic(
    input: CreateEmployeeWithContractAtomicInput,
  ): Promise<CreateEmployeeWithContractAtomicResult> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const empRow = await db.employee.create({
        data: this.buildEmployeeCreateData(input.employee),
      });
      const contractRow = await db.employmentContract.create({
        data: {
          tenantId: input.initialContract.tenantId,
          employeeId: empRow.employeeId,
          contractType: input.initialContract.contractType,
          payBasis: input.initialContract.payBasis,
          baseSalaryEnc: input.initialContract.baseSalaryEnc,
          salaryCurrency: input.initialContract.salaryCurrency ?? 'USD',
          validFrom: input.initialContract.validFrom,
          validTo: input.initialContract.validTo ?? null,
          supersedesContractId: null,
          cumulativeFdcMonths: input.initialContract.cumulativeFdcMonths ?? 0,
          priorCumulativeFdcMonths:
            input.initialContract.priorCumulativeFdcMonths ?? 0,
          priorFdcStartDate: input.initialContract.priorFdcStartDate ?? null,
          priorFdcGrossWagesTotal:
            input.initialContract.priorFdcGrossWagesTotal ?? 0,
          probationMonths: input.initialContract.probationMonths ?? 3,
          tacitUdcConversionPending:
            input.initialContract.tacitUdcConversionPending ?? false,
          status: input.initialContract.status ?? 'RUNNING',
        },
      });
      return {
        employee: mapEmployee(empRow),
        contract: mapContract(contractRow),
      };
    }, input.employee.tenantId);
  }

  async importEmployeesWithContractsAtomic(
    tenantId: string,
    rows: CsvImportAtomicRowInput[],
    actorUserId: string,
  ): Promise<ImportEmployeesAtomicResult> {
    if (rows.length === 0) {
      throw new BadRequestException(
        'CSV employee import requires at least one valid row.',
      );
    }

    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const codes = rows.map((r) => r.employee.employeeCode.trim());
      const existing = await db.employee.findMany({
        where: {
          tenantId,
          OR: codes.map((code) => ({
            employeeCode: { equals: code, mode: 'insensitive' as const },
          })),
        },
        select: { employeeCode: true },
      });
      if (existing.length > 0) {
        const dupList = existing.map((e) => e.employeeCode).join(', ');
        throw new ConflictException(
          `Duplicate employeeCode(s) already exist in active tenant: ${dupList}`,
        );
      }

      const createdEmployees: EmployeeRecord[] = [];
      try {
        for (const item of rows) {
          const empRow = await db.employee.create({
            data: this.buildEmployeeCreateData(item.employee),
          });
          await db.employmentContract.create({
            data: {
              tenantId,
              employeeId: empRow.employeeId,
              contractType: item.contract.contractType,
              payBasis: item.contract.payBasis,
              baseSalaryEnc: item.contract.baseSalaryEnc,
              salaryCurrency: item.contract.salaryCurrency ?? 'USD',
              validFrom: item.contract.validFrom,
              validTo: item.contract.validTo ?? null,
              supersedesContractId: null,
              cumulativeFdcMonths: item.contract.cumulativeFdcMonths ?? 0,
              priorCumulativeFdcMonths:
                item.contract.priorCumulativeFdcMonths ?? 0,
              priorFdcStartDate: item.contract.priorFdcStartDate ?? null,
              priorFdcGrossWagesTotal:
                item.contract.priorFdcGrossWagesTotal ?? 0,
              probationMonths: item.contract.probationMonths ?? 3,
              tacitUdcConversionPending:
                item.contract.tacitUdcConversionPending ?? false,
              status: item.contract.status ?? 'RUNNING',
            },
          });
          createdEmployees.push(mapEmployee(empRow));
        }
      } catch (err) {
        if (
          err instanceof Prisma.PrismaClientKnownRequestError &&
          err.code === 'P2002'
        ) {
          throw new ConflictException(
            'One or more employee records in this CSV batch already exist in the active tenant.',
          );
        }
        throw err;
      }

      const audit = await db.wormAuditLog.create({
        data: {
          tenantId,
          actorUserId,
          actorKind: 'HUMAN',
          action: 'EMPLOYEES_CSV_IMPORTED',
          entityType: 'Employee',
          summaryEn: `Atomically imported ${createdEmployees.length} employee(s) with initial RUNNING contracts via CSV`,
          summaryKh: `បាននាំចូលបុគ្គលិក ${createdEmployees.length} នាក់ និងកិច្ចសន្យាដំបូងតាម CSV`,
          beforeAfterJson: {
            after: {
              createdCount: createdEmployees.length,
              employeeCodes: createdEmployees.map((e) => e.employeeCode),
            },
          } as Prisma.InputJsonValue,
        },
      });

      return {
        createdCount: createdEmployees.length,
        auditId: audit.auditId,
        employees: createdEmployees,
      };
    }, tenantId);
  }

  async updateEmployee(
    tenantId: string,
    employeeId: string,
    input: UpdateEmployeeInput,
  ): Promise<EmployeeRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employee.update({
        where: { employeeId, tenantId },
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
          customFields: toPrismaNullableJson(input.customFields),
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
        create: this.buildEmployeeCreateData(input),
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
          customFields: toPrismaNullableJson(input.customFields),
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

      // Atomically mark superseded contract BEFORE inserting new RUNNING contract
      // so Postgres GiST exclusion `exclude_overlapping_running_contracts` is satisfied.
      if (input.supersedesContractId) {
        const superseded = await db.employmentContract.updateMany({
          where: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            contractId: input.supersedesContractId,
          },
          data: {
            status: 'SUPERSEDED',
            version: { increment: 1 },
          },
        });
        if (superseded.count === 0) {
          throw new BadRequestException(
            `Superseded contract ${input.supersedesContractId} not found for employee ${input.employeeId}.`,
          );
        }
      }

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
    employeeId: string,
    contractId: string,
    input: UpdateContractInput,
  ): Promise<ContractWithPriorTenureRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const row = await db.employmentContract.update({
        where: { contractId, tenantId, employeeId },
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
      where: { employeeId: input.employeeId, tenantId: input.tenantId },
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
        const parsedDate = parseStrictIsoDate(entry.asOfDate);
        if (!parsedDate) {
          throw new BadRequestException(
            `Invalid calendar asOfDate "${entry.asOfDate}"; expected YYYY-MM-DD.`,
          );
        }
        if (
          typeof entry.balanceDays !== 'number' ||
          !Number.isFinite(entry.balanceDays) ||
          entry.balanceDays < 0
        ) {
          throw new BadRequestException(
            `balanceDays for "${entry.leaveTypeCode}" must be a finite non-negative number.`,
          );
        }
        const leaveTypeId = leaveTypeByCode.get(
          entry.leaveTypeCode.trim().toUpperCase(),
        );
        if (!leaveTypeId) {
          throw new BadRequestException(
            `Unknown leaveTypeCode "${entry.leaveTypeCode}" in tenant ${input.tenantId}.`,
          );
        }
        const year = parsedDate.getUTCFullYear();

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
      const targetContract =
        (await db.employmentContract.findFirst({
          where: {
            tenantId: input.tenantId,
            employeeId: input.employeeId,
            contractType: 'FDC',
          },
          orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
        })) ??
        (await db.employmentContract.findFirst({
          where: { tenantId: input.tenantId, employeeId: input.employeeId },
          orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
        }));

      if (targetContract) {
        await db.employmentContract.update({
          where: {
            contractId: targetContract.contractId,
            tenantId: input.tenantId,
          },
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
        results.push({
          employeeId: item.employeeId,
          ...(item.employeeCode ? { employeeCode: item.employeeCode } : {}),
          ok: true,
        });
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

      const existing = await db.employee.findFirst({
        where: { tenantId: input.tenantId, employeeId: input.employeeId },
      });
      if (!existing) {
        throw new NotFoundException(
          `Employee ${input.employeeId} not found in tenant ${input.tenantId}`,
        );
      }
      if (existing.status === 'TERMINATED') {
        throw new ConflictException(
          `Employee ${existing.employeeCode} is already TERMINATED.`,
        );
      }
      if (existing.userId && existing.userId === input.actorUserId) {
        throw new ForbiddenException(
          'Four-eyes control violation: actors cannot offboard their own linked employee record.',
        );
      }

      const employee = await db.employee.update({
        where: { employeeId: input.employeeId, tenantId: input.tenantId },
        data: {
          status: 'TERMINATED',
          terminationDate: input.terminationDate,
          departureReason: input.departureReason,
          version: { increment: 1 },
        },
      });

      // Detach direct reports so terminated employee no longer holds subordinate hierarchy
      await db.employee.updateMany({
        where: {
          tenantId: input.tenantId,
          managerId: input.employeeId,
        },
        data: {
          managerId: null,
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

      const closedEnrollments = await db.employeeDeviceEnrollment.updateMany({
        where: {
          tenantId: input.tenantId,
          employeeId: input.employeeId,
          validTo: null,
        },
        data: {
          syncState: 'PENDING_DELETE',
          validTo: new Date(),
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

      const biometricWipeQueued =
        Boolean(employee.devicePin) || closedEnrollments.count > 0;

      const beforeAfterJson = {
        after: {
          status: employee.status,
          terminationDate: input.terminationDate.toISOString(),
          departureReason: input.departureReason,
          contractsClosedCount: closedContracts.count,
          userAccountDeactivated,
          biometricWipeQueued,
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
        biometricWipeQueued,
        auditId: audit.auditId,
      };
    }, input.tenantId);
  }

  async writeAuditLog(entry: WriteCoreHrAuditLogInput): Promise<string> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as Prisma.TransactionClient;
      const audit = await db.wormAuditLog.create({
        data: {
          tenantId: entry.tenantId,
          actorUserId: entry.actorUserId,
          actorKind: entry.actorKind ?? 'HUMAN',
          action: entry.action,
          entityType: entry.entityType,
          entityId: entry.entityId ?? null,
          summaryEn: entry.summaryEn ?? null,
          summaryKh: entry.summaryKh ?? null,
          beforeAfterJson: entry.beforeAfterJson as Prisma.InputJsonValue,
        },
        select: { auditId: true },
      });
      return audit.auditId;
    }, entry.tenantId);
  }
}
