import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ISearchRepository,
  SearchAuthorizedTarget,
  SearchGroupRecord,
  SearchScopeFilter,
} from '../interfaces/search.repository.interface';

type SearchTx = Prisma.TransactionClient;

@Injectable()
export class PrismaSearchRepository implements ISearchRepository {
  constructor(private readonly prisma: TenantPrismaService) {}

  async searchByTypes(params: {
    tenantId: string;
    query: string;
    targets: SearchAuthorizedTarget[];
    limitPerType: number;
  }): Promise<SearchGroupRecord[]> {
    const { tenantId, query, targets, limitPerType } = params;
    if (targets.length === 0) {
      return [];
    }

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as SearchTx;
      const groups: SearchGroupRecord[] = [];

      for (const target of targets) {
        const group = await this.searchSingleType(
          tx,
          tenantId,
          query,
          target.entityType,
          target.scope,
          limitPerType,
        );
        if (group && group.items.length > 0) {
          groups.push(group);
        }
      }

      return groups;
    }, tenantId);
  }

  private async searchSingleType(
    tx: SearchTx,
    tenantId: string,
    query: string,
    entityType: SearchAuthorizedTarget['entityType'],
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    switch (entityType) {
      case 'employees':
        return this.searchEmployees(tx, tenantId, query, scope, limit);
      case 'branches':
        return this.searchBranches(tx, tenantId, query, scope, limit);
      case 'departments':
        return this.searchDepartments(tx, tenantId, query, scope, limit);
      case 'jobs':
        return this.searchJobs(tx, tenantId, query, scope, limit);
      case 'devices':
        return this.searchDevices(tx, tenantId, query, scope, limit);
      case 'payroll_cycles':
        return this.searchPayrollCycles(tx, tenantId, query, scope, limit);
      case 'snapshots':
        return this.searchSnapshots(tx, tenantId, query, scope, limit);
      case 'audit_logs':
        return this.searchAuditLogs(tx, tenantId, query, scope, limit);
      default:
        return null;
    }
  }

  private async searchEmployees(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const scopeWhere: Prisma.EmployeeWhereInput = {};

    if (scope.effectiveScope === 'SELF') {
      const selfOr: Prisma.EmployeeWhereInput[] = [];
      if (scope.actorEmployeeId) {
        selfOr.push({ employeeId: scope.actorEmployeeId });
      }
      if (scope.actorUserId) {
        selfOr.push({ userId: scope.actorUserId });
      }
      if (selfOr.length === 0) {
        return null;
      }
      scopeWhere.OR = selfOr;
    } else if (scope.effectiveScope === 'GROUP') {
      if (!scope.actorDepartmentId) {
        return null;
      }
      scopeWhere.departmentId = scope.actorDepartmentId;
    } else if (scope.effectiveScope === 'BRANCH') {
      if (!scope.actorBranchId) {
        return null;
      }
      scopeWhere.branchId = scope.actorBranchId;
    }

    const where: Prisma.EmployeeWhereInput = {
      tenantId,
      AND: [
        scopeWhere,
        {
          OR: [
            { employeeCode: { contains: query, mode: 'insensitive' } },
            { fullNameEn: { contains: query, mode: 'insensitive' } },
            { fullNameKh: { contains: query, mode: 'insensitive' } },
          ],
        },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.employee.count({ where }),
      tx.employee.findMany({
        where,
        // Strictly omit Sensitive fields (nationalIdEnc, bankAccountEnc, opening6mWageHistory)
        select: {
          employeeId: true,
          employeeCode: true,
          fullNameEn: true,
          fullNameKh: true,
          status: true,
        },
        orderBy: [{ fullNameEn: 'asc' }, { employeeCode: 'asc' }],
        take: limit,
      }),
    ]);

    return {
      entityType: 'employees',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.employeeId,
        title: row.fullNameEn,
        subtitle:
          row.fullNameKh && row.fullNameKh !== row.fullNameEn
            ? `${row.employeeCode} · ${row.fullNameKh}`
            : row.employeeCode,
        badge: row.status,
      })),
    };
  }

  private async searchBranches(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope === 'SELF' || scope.effectiveScope === 'GROUP') {
      return null;
    }
    const where: Prisma.BranchWhereInput = {
      tenantId,
      branchName: { contains: query, mode: 'insensitive' },
      ...(scope.effectiveScope === 'BRANCH'
        ? scope.actorBranchId
          ? { branchId: scope.actorBranchId }
          : { branchId: '00000000-0000-0000-0000-000000000000' }
        : {}),
    };

    if (scope.effectiveScope === 'BRANCH' && !scope.actorBranchId) {
      return null;
    }

    const [totalEstimate, rows] = await Promise.all([
      tx.branch.count({ where }),
      tx.branch.findMany({
        where,
        select: {
          branchId: true,
          branchName: true,
          isPilot: true,
        },
        orderBy: { branchName: 'asc' },
        take: limit,
      }),
    ]);

    return {
      entityType: 'branches',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.branchId,
        title: row.branchName,
        badge: row.isPilot ? 'PILOT' : undefined,
      })),
    };
  }

  private async searchDepartments(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope === 'SELF') {
      return null;
    }
    if (scope.effectiveScope === 'GROUP' && !scope.actorDepartmentId) {
      return null;
    }
    if (scope.effectiveScope === 'BRANCH' && !scope.actorBranchId) {
      return null;
    }

    const where: Prisma.DepartmentWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'GROUP'
        ? { departmentId: scope.actorDepartmentId! }
        : {}),
      ...(scope.effectiveScope === 'BRANCH'
        ? { branchId: scope.actorBranchId! }
        : {}),
      OR: [
        { deptName: { contains: query, mode: 'insensitive' } },
        { costCenterCode: { contains: query, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.department.count({ where }),
      tx.department.findMany({
        where,
        select: {
          departmentId: true,
          deptName: true,
          costCenterCode: true,
        },
        orderBy: { deptName: 'asc' },
        take: limit,
      }),
    ]);

    return {
      entityType: 'departments',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.departmentId,
        title: row.deptName,
        subtitle: row.costCenterCode ?? undefined,
      })),
    };
  }

  private async searchJobs(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope === 'SELF') {
      return null;
    }
    if (scope.effectiveScope === 'GROUP' && !scope.actorDepartmentId) {
      return null;
    }
    if (scope.effectiveScope === 'BRANCH' && !scope.actorBranchId) {
      return null;
    }

    const where: Prisma.JobRequisitionWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'GROUP'
        ? { departmentId: scope.actorDepartmentId! }
        : {}),
      ...(scope.effectiveScope === 'BRANCH'
        ? { department: { branchId: scope.actorBranchId! } }
        : {}),
      jobTitle: { contains: query, mode: 'insensitive' },
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.jobRequisition.count({ where }),
      tx.jobRequisition.findMany({
        where,
        // Strictly job requisitions only — never include or unmask blind-screened candidates
        select: {
          jobId: true,
          jobTitle: true,
          status: true,
          headcount: true,
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    ]);

    return {
      entityType: 'jobs',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.jobId,
        title: row.jobTitle,
        subtitle: `Headcount: ${row.headcount}`,
        badge: String(row.status),
      })),
    };
  }

  private async searchDevices(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope === 'SELF' || scope.effectiveScope === 'GROUP') {
      return null;
    }
    if (scope.effectiveScope === 'BRANCH' && !scope.actorBranchId) {
      return null;
    }

    const where: Prisma.BiometricDeviceWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'BRANCH'
        ? { branchId: scope.actorBranchId! }
        : {}),
      OR: [
        { serialNumber: { contains: query, mode: 'insensitive' } },
        { modelName: { contains: query, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.biometricDevice.count({ where }),
      tx.biometricDevice.findMany({
        where,
        // Strictly omit Sensitive fields (hwFingerprint, secretHash)
        select: {
          deviceId: true,
          serialNumber: true,
          modelName: true,
          protocol: true,
          deviceStatus: true,
        },
        orderBy: { serialNumber: 'asc' },
        take: limit,
      }),
    ]);

    return {
      entityType: 'devices',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.deviceId,
        title: row.serialNumber,
        subtitle: [row.modelName, String(row.protocol)]
          .filter(Boolean)
          .join(' · '),
        badge: String(row.deviceStatus),
      })),
    };
  }

  private async searchPayrollCycles(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope === 'SELF' || scope.effectiveScope === 'GROUP') {
      return null;
    }
    if (scope.effectiveScope === 'BRANCH' && !scope.actorBranchId) {
      return null;
    }

    const where: Prisma.PayrollCycleWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'BRANCH'
        ? { branchId: scope.actorBranchId! }
        : {}),
      OR: [
        { periodMonth: { contains: query, mode: 'insensitive' } },
        { cycleCode: { contains: query, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.payrollCycle.count({ where }),
      tx.payrollCycle.findMany({
        where,
        // Strictly omit Sensitive field (totalDisbursement)
        select: {
          cycleId: true,
          periodMonth: true,
          cycleCode: true,
          cycleType: true,
          cycleStatus: true,
        },
        orderBy: [{ periodMonth: 'desc' }, { cycleCode: 'asc' }],
        take: limit,
      }),
    ]);

    return {
      entityType: 'payroll_cycles',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.cycleId,
        title: `${row.periodMonth} (${row.cycleCode})`,
        subtitle: String(row.cycleType),
        badge: String(row.cycleStatus),
      })),
    };
  }

  private async searchSnapshots(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope !== 'TENANT') {
      return null;
    }

    const where: Prisma.KnowledgeRuleSnapshotWhereInput = {
      tenantId,
      OR: [
        { versionTag: { contains: query, mode: 'insensitive' } },
        { status: { contains: query, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.knowledgeRuleSnapshot.count({ where }),
      tx.knowledgeRuleSnapshot.findMany({
        where,
        select: {
          snapshotId: true,
          moduleKey: true,
          versionTag: true,
          status: true,
          isStatutoryOverride: true,
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    ]);

    return {
      entityType: 'snapshots',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.snapshotId,
        title: row.versionTag,
        subtitle: row.isStatutoryOverride
          ? `${String(row.moduleKey)} · Statutory Override`
          : String(row.moduleKey),
        badge: row.status,
      })),
    };
  }

  private async searchAuditLogs(
    tx: SearchTx,
    tenantId: string,
    query: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope !== 'TENANT') {
      return null;
    }

    const where: Prisma.WormAuditLogWhereInput = {
      tenantId,
      OR: [
        { action: { contains: query, mode: 'insensitive' } },
        { entityType: { contains: query, mode: 'insensitive' } },
        { summaryEn: { contains: query, mode: 'insensitive' } },
        { summaryKh: { contains: query, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.wormAuditLog.count({ where }),
      tx.wormAuditLog.findMany({
        where,
        // Strictly omit Sensitive field (beforeAfterJson)
        select: {
          auditId: true,
          action: true,
          entityType: true,
          summaryEn: true,
          summaryKh: true,
          isStatutoryOverride: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: limit,
      }),
    ]);

    return {
      entityType: 'audit_logs',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.auditId,
        title: row.action,
        subtitle: row.summaryEn ?? row.summaryKh ?? row.entityType,
        badge: row.isStatutoryOverride ? 'STATUTORY' : row.entityType,
      })),
    };
  }
}
