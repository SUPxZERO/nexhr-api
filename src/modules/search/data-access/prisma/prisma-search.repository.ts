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

const DEFAULT_LIMIT_PER_TYPE = 5;
const MAX_LIMIT_PER_TYPE = 10;

/**
 * Escapes PostgreSQL `LIKE` / `ILIKE` metacharacters (`\`, `%`, `_`) so
 * user-supplied characters are matched literally inside Prisma's
 * `{ contains, mode: 'insensitive' }` predicates (which emit `ILIKE $1`
 * with PostgreSQL's default backslash escape character).
 *
 * Prevents `%` / `_` wildcard enumeration and catastrophic ILIKE backtracking DoS.
 */
export function escapePostgresLikePattern(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

function normalizeBinding(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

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
    if (targets.length === 0 || typeof query !== 'string' || query.length === 0) {
      return [];
    }

    const escapedQuery = escapePostgresLikePattern(query);
    const safeLimit =
      typeof limitPerType === 'number' && Number.isFinite(limitPerType)
        ? Math.min(Math.max(Math.trunc(limitPerType), 1), MAX_LIMIT_PER_TYPE)
        : DEFAULT_LIMIT_PER_TYPE;

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as SearchTx;
      const groups: SearchGroupRecord[] = [];

      for (const target of targets) {
        const group = await this.searchSingleType(
          tx,
          tenantId,
          escapedQuery,
          target.entityType,
          target.scope,
          safeLimit,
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
    escapedQuery: string,
    entityType: SearchAuthorizedTarget['entityType'],
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    switch (entityType) {
      case 'employees':
        return this.searchEmployees(tx, tenantId, escapedQuery, scope, limit);
      case 'branches':
        return this.searchBranches(tx, tenantId, escapedQuery, scope, limit);
      case 'departments':
        return this.searchDepartments(tx, tenantId, escapedQuery, scope, limit);
      case 'jobs':
        return this.searchJobs(tx, tenantId, escapedQuery, scope, limit);
      case 'candidates':
        return this.searchCandidates(tx, tenantId, escapedQuery, scope, limit);
      case 'devices':
        return this.searchDevices(tx, tenantId, escapedQuery, scope, limit);
      case 'payroll_cycles':
        return this.searchPayrollCycles(
          tx,
          tenantId,
          escapedQuery,
          scope,
          limit,
        );
      case 'snapshots':
        return this.searchSnapshots(tx, tenantId, escapedQuery, scope, limit);
      case 'audit_logs':
        return this.searchAuditLogs(tx, tenantId, escapedQuery, scope, limit);
      default:
        return null;
    }
  }

  private async searchEmployees(
    tx: SearchTx,
    tenantId: string,
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const scopeWhere: Prisma.EmployeeWhereInput = {};
    const actorEmployeeId = normalizeBinding(scope.actorEmployeeId);
    const actorUserId = normalizeBinding(scope.actorUserId);
    const actorDepartmentId = normalizeBinding(scope.actorDepartmentId);
    const actorBranchId = normalizeBinding(scope.actorBranchId);

    if (scope.effectiveScope === 'SELF') {
      const selfOr: Prisma.EmployeeWhereInput[] = [];
      if (actorEmployeeId) {
        selfOr.push({ employeeId: actorEmployeeId });
      }
      if (actorUserId) {
        selfOr.push({ userId: actorUserId });
      }
      if (selfOr.length === 0) {
        return null;
      }
      scopeWhere.OR = selfOr;
    } else if (scope.effectiveScope === 'GROUP') {
      if (!actorDepartmentId) {
        return null;
      }
      scopeWhere.departmentId = actorDepartmentId;
    } else if (scope.effectiveScope === 'BRANCH') {
      if (!actorBranchId) {
        return null;
      }
      scopeWhere.branchId = actorBranchId;
    } else if (scope.effectiveScope !== 'TENANT') {
      // Fail closed on any unrecognized scope tier
      return null;
    }

    const where: Prisma.EmployeeWhereInput = {
      tenantId,
      AND: [
        scopeWhere,
        {
          OR: [
            { employeeCode: { contains: escapedQuery, mode: 'insensitive' } },
            { fullNameEn: { contains: escapedQuery, mode: 'insensitive' } },
            { fullNameKh: { contains: escapedQuery, mode: 'insensitive' } },
          ],
        },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.employee.count({ where }),
      tx.employee.findMany({
        where,
        // Strictly omit Sensitive fields (nationalIdEnc, bankAccountEnc, opening6mWageHistory, contracts/salaries)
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
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const actorBranchId = normalizeBinding(scope.actorBranchId);
    if (scope.effectiveScope === 'BRANCH') {
      if (!actorBranchId) {
        return null;
      }
    } else if (scope.effectiveScope !== 'TENANT') {
      // Fail closed on SELF, GROUP, or any unrecognized scope tier
      return null;
    }

    const where: Prisma.BranchWhereInput = {
      tenantId,
      branchName: { contains: escapedQuery, mode: 'insensitive' },
      ...(scope.effectiveScope === 'BRANCH'
        ? { branchId: actorBranchId! }
        : {}),
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.branch.count({ where }),
      tx.branch.findMany({
        where,
        // Strictly omit internal network topology (deviceIps) & raw geofences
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
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const actorDepartmentId = normalizeBinding(scope.actorDepartmentId);
    const actorBranchId = normalizeBinding(scope.actorBranchId);

    if (scope.effectiveScope === 'GROUP') {
      if (!actorDepartmentId) {
        return null;
      }
    } else if (scope.effectiveScope === 'BRANCH') {
      if (!actorBranchId) {
        return null;
      }
    } else if (scope.effectiveScope !== 'TENANT') {
      // Fail closed on SELF or any unrecognized scope tier
      return null;
    }

    const where: Prisma.DepartmentWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'GROUP'
        ? { departmentId: actorDepartmentId! }
        : {}),
      ...(scope.effectiveScope === 'BRANCH'
        ? { branchId: actorBranchId! }
        : {}),
      OR: [
        { deptName: { contains: escapedQuery, mode: 'insensitive' } },
        { costCenterCode: { contains: escapedQuery, mode: 'insensitive' } },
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
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const actorDepartmentId = normalizeBinding(scope.actorDepartmentId);
    const actorBranchId = normalizeBinding(scope.actorBranchId);

    if (scope.effectiveScope === 'GROUP') {
      if (!actorDepartmentId) {
        return null;
      }
    } else if (scope.effectiveScope === 'BRANCH') {
      if (!actorBranchId) {
        return null;
      }
    } else if (scope.effectiveScope !== 'TENANT') {
      // Fail closed on SELF or any unrecognized scope tier
      return null;
    }

    const where: Prisma.JobRequisitionWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'GROUP'
        ? { departmentId: actorDepartmentId! }
        : {}),
      ...(scope.effectiveScope === 'BRANCH'
        ? { department: { tenantId, branchId: actorBranchId! } }
        : {}),
      jobTitle: { contains: escapedQuery, mode: 'insensitive' },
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

  private async searchCandidates(
    tx: SearchTx,
    tenantId: string,
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const actorDepartmentId = normalizeBinding(scope.actorDepartmentId);
    const actorBranchId = normalizeBinding(scope.actorBranchId);

    if (scope.effectiveScope === 'GROUP') {
      if (!actorDepartmentId) {
        return null;
      }
    } else if (scope.effectiveScope === 'BRANCH') {
      if (!actorBranchId) {
        return null;
      }
    } else if (scope.effectiveScope !== 'TENANT') {
      // Fail closed on SELF or any unrecognized scope tier
      return null;
    }

    const scopeWhere: Prisma.CandidateApplicationWhereInput =
      scope.effectiveScope === 'GROUP'
        ? { jobRequisition: { tenantId, departmentId: actorDepartmentId! } }
        : scope.effectiveScope === 'BRANCH'
          ? {
              jobRequisition: {
                tenantId,
                department: { tenantId, branchId: actorBranchId! },
              },
            }
          : {};

    // Unescape LIKE escapes for regex pattern inspection on ANON-XXXX / Tier queries
    const plainQuery = escapedQuery
      .replace(/\\_/g, '_')
      .replace(/\\%/g, '%')
      .replace(/\\\\/g, '\\')
      .trim();

    const anonPrefixMatch = /^anon[-_\s]?([0-9a-f]{2,8})$/i.exec(plainQuery);
    const tierMatch = /^(?:tier[\s_-]*)?([abcd])$/i.exec(plainQuery);

    const blindSelect = {
      // Strictly blind-safe columns ONLY — NEVER select candidatePiiEnc, cvObjectKey, or scrubbedText
      applicationId: true,
      jobId: true,
      stage: true,
      rankTier: true,
      compositeScore: true,
      sourceChannel: true,
      jobRequisition: {
        select: {
          jobTitle: true,
        },
      },
    } as const;

    if (anonPrefixMatch) {
      const hexPrefix = anonPrefixMatch[1].toLowerCase();
      const pool = await tx.candidateApplication.findMany({
        where: {
          tenantId,
          ...scopeWhere,
        },
        select: blindSelect,
        orderBy: [{ compositeScore: 'desc' }, { createdAt: 'desc' }],
        take: Math.max(limit * 20, 100),
      });
      const matched = pool.filter((row) =>
        row.applicationId.toLowerCase().startsWith(hexPrefix),
      );
      return {
        entityType: 'candidates',
        totalEstimate: matched.length,
        items: matched.slice(0, limit).map((row) => ({
          id: row.applicationId,
          title: `ANON-${row.applicationId.slice(0, 8).toUpperCase()}`,
          subtitle: [
            row.jobRequisition?.jobTitle,
            row.stage,
            row.compositeScore !== null && row.compositeScore !== undefined
              ? `${Number(row.compositeScore).toFixed(0)} pts`
              : null,
          ]
            .filter(Boolean)
            .join(' · '),
          badge: row.rankTier ? `TIER_${String(row.rankTier)}` : String(row.stage),
        })),
      };
    }

    const orClauses: Prisma.CandidateApplicationWhereInput[] = [
      {
        jobRequisition: {
          tenantId,
          jobTitle: { contains: escapedQuery, mode: 'insensitive' },
        },
      },
      { stage: { contains: escapedQuery, mode: 'insensitive' } },
      { sourceChannel: { contains: escapedQuery, mode: 'insensitive' } },
    ];
    if (tierMatch) {
      orClauses.push({
        rankTier: tierMatch[1].toUpperCase() as 'A' | 'B' | 'C' | 'D',
      });
    }

    const where: Prisma.CandidateApplicationWhereInput = {
      tenantId,
      AND: [scopeWhere, { OR: orClauses }],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.candidateApplication.count({ where }),
      tx.candidateApplication.findMany({
        where,
        select: blindSelect,
        orderBy: [{ compositeScore: 'desc' }, { createdAt: 'desc' }],
        take: limit,
      }),
    ]);

    return {
      entityType: 'candidates',
      totalEstimate,
      items: rows.map((row) => ({
        id: row.applicationId,
        title: `ANON-${row.applicationId.slice(0, 8).toUpperCase()}`,
        subtitle: [
          row.jobRequisition?.jobTitle,
          row.stage,
          row.compositeScore !== null && row.compositeScore !== undefined
            ? `${Number(row.compositeScore).toFixed(0)} pts`
            : null,
        ]
          .filter(Boolean)
          .join(' · '),
        badge: row.rankTier ? `TIER_${String(row.rankTier)}` : String(row.stage),
      })),
    };
  }

  private async searchDevices(
    tx: SearchTx,
    tenantId: string,
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const actorBranchId = normalizeBinding(scope.actorBranchId);

    if (scope.effectiveScope === 'BRANCH') {
      if (!actorBranchId) {
        return null;
      }
    } else if (scope.effectiveScope !== 'TENANT') {
      // Fail closed on SELF, GROUP, or any unrecognized scope tier
      return null;
    }

    const where: Prisma.BiometricDeviceWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'BRANCH'
        ? { branchId: actorBranchId! }
        : {}),
      OR: [
        { serialNumber: { contains: escapedQuery, mode: 'insensitive' } },
        { modelName: { contains: escapedQuery, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.biometricDevice.count({ where }),
      tx.biometricDevice.findMany({
        where,
        // Strictly omit Sensitive fields (hwFingerprint, secretHash, allowedCidrs, lastSeenIp)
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
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    const actorBranchId = normalizeBinding(scope.actorBranchId);

    if (scope.effectiveScope === 'BRANCH') {
      if (!actorBranchId) {
        return null;
      }
    } else if (scope.effectiveScope !== 'TENANT') {
      // Fail closed on SELF, GROUP, or any unrecognized scope tier
      return null;
    }

    const where: Prisma.PayrollCycleWhereInput = {
      tenantId,
      ...(scope.effectiveScope === 'BRANCH'
        ? { branchId: actorBranchId! }
        : {}),
      OR: [
        { periodMonth: { contains: escapedQuery, mode: 'insensitive' } },
        { cycleCode: { contains: escapedQuery, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.payrollCycle.count({ where }),
      tx.payrollCycle.findMany({
        where,
        // Strictly omit Sensitive field (totalDisbursement) and employee payslips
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
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope !== 'TENANT') {
      return null;
    }

    const where: Prisma.KnowledgeRuleSnapshotWhereInput = {
      tenantId,
      OR: [
        { versionTag: { contains: escapedQuery, mode: 'insensitive' } },
        { status: { contains: escapedQuery, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.knowledgeRuleSnapshot.count({ where }),
      tx.knowledgeRuleSnapshot.findMany({
        where,
        // Strictly omit rulePayload, sandboxDiffJson, frozenHash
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
    escapedQuery: string,
    scope: SearchScopeFilter,
    limit: number,
  ): Promise<SearchGroupRecord | null> {
    if (scope.effectiveScope !== 'TENANT') {
      return null;
    }

    const where: Prisma.WormAuditLogWhereInput = {
      tenantId,
      OR: [
        { action: { contains: escapedQuery, mode: 'insensitive' } },
        { entityType: { contains: escapedQuery, mode: 'insensitive' } },
        { summaryEn: { contains: escapedQuery, mode: 'insensitive' } },
        { summaryKh: { contains: escapedQuery, mode: 'insensitive' } },
      ],
    };

    const [totalEstimate, rows] = await Promise.all([
      tx.wormAuditLog.count({ where }),
      tx.wormAuditLog.findMany({
        where,
        // Strictly omit Sensitive field (beforeAfterJson), actorUserId, prevHash, rowHash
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
