import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  decodeCursor,
  encodeCursor,
} from '../../../../common/dto/list-query.dto';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../../common/utils/bilingual-search.util';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActorApprovalRoles,
  AllowedReportEntity,
  AppendWormAuditEntryInput,
  ApprovalActionLogRecord,
  ApprovalDecisionValue,
  ApprovalDelegationRecord,
  ApprovalPolicyRecord,
  ApprovalStageRecord,
  ApprovalWorkflowInstanceRecord,
  ChangeRequestRecord,
  CreateSavedFilterViewInput,
  CreateWorkflowInstanceInput,
  CustomFieldDataType,
  CustomFieldDefinitionRecord,
  CustomFieldValidationRules,
  ExportWormAuditLogsQuery,
  ExportWormAuditLogsRepositoryResult,
  FeatureFlagRecord,
  IDynamicConfigRepository,
  LayoutSurface,
  ListFilterSortQuery,
  ListWormAuditLogsQuery,
  LockedApprovalDecisionPort,
  PaginatedWormAuditLogsResult,
  ReadOnlyReportQueryInput,
  ReadOnlyReportQueryResult,
  RecordWorkflowDecisionInput,
  RecordWorkflowDecisionResult,
  ReportScopeContext,
  RoleLayoutPreferenceRecord,
  RuleModuleKeyValue,
  RuleSnapshotRecord,
  SaveCustomFieldDefinitionInput,
  SaveSnapshotAndDiffInput,
  SaveSnapshotAndDiffResult,
  SavedFilterViewRecord,
  SensitivityTier,
  StageModeValue,
  StageVoteSummary,
  UpdateCustomFieldDefinitionInput,
  UpdateSavedFilterViewInput,
  UpsertFeatureFlagInput,
  UpsertRoleLayoutPreferenceInput,
  UpsertWorkflowPolicyInput,
  UserOrgScopeRecord,
  WorkflowDagRecord,
  WormAuditEntryRecord,
  WormChainDbVerificationRow,
} from '../interfaces/dynamic-config.repository.interface';

const GENESIS_HASH = '0'.repeat(64);

const MODULE_DEFAULT_ENTITY_TYPE: Readonly<Record<RuleModuleKeyValue, string>> = {
  AUTH_RBAC: 'rbac_policy',
  ATTENDANCE_LEAVE: 'attendance_policy',
  PAYROLL: 'statutory_policy',
  PAY_COMPONENTS: 'payroll_component',
  RECRUITMENT: 'recruitment_rubric',
  APPROVAL_ROUTING: 'approval_policy',
  SCHEDULING: 'shift_schedule',
  LEAVE_POLICY: 'leave_policy',
  CUSTOM_FIELDS: 'custom_field_definition',
};

interface PrismaDelegate {
  findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  findFirst(
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  update(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  updateMany?(args: Record<string, unknown>): Promise<{ count: number }>;
  upsert(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  delete?(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  count(args: Record<string, unknown>): Promise<number>;
  groupBy?(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
}

interface DynamicConfigTxClient {
  customFieldDefinition: PrismaDelegate;
  approvalPolicy: PrismaDelegate;
  approvalStage: PrismaDelegate;
  approvalDelegation: PrismaDelegate;
  approvalWorkflowInstance: PrismaDelegate;
  approvalActionLog: PrismaDelegate;
  changeRequest: PrismaDelegate;
  knowledgeRuleSnapshot: PrismaDelegate;
  wormAuditLog: PrismaDelegate;
  tenantMembership: PrismaDelegate;
  employee: PrismaDelegate;
  attendancePunch: PrismaDelegate;
  dailyAttendanceSummary: PrismaDelegate;
  leaveRequest: PrismaDelegate;
  payrollCycle: PrismaDelegate;
  savedFilterView: PrismaDelegate;
  featureFlag: PrismaDelegate;
  roleLayoutPreference: PrismaDelegate;
  branch?: PrismaDelegate;
  role?: PrismaDelegate;
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
}

const REPORT_ENTITY_TO_DELEGATE: Record<
  AllowedReportEntity,
  Exclude<
    keyof DynamicConfigTxClient,
    | '$queryRaw'
    | 'tenantMembership'
    | 'savedFilterView'
    | 'featureFlag'
    | 'roleLayoutPreference'
  >
> = {
  employees: 'employee',
  attendance_punches: 'attendancePunch',
  daily_attendance_summaries: 'dailyAttendanceSummary',
  leave_requests: 'leaveRequest',
  payroll_cycles: 'payrollCycle',
  worm_audit_logs: 'wormAuditLog',
  change_requests: 'changeRequest',
  custom_field_definitions: 'customFieldDefinition',
};

function sanitizeReportValue(value: unknown): unknown {
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeReportValue(item));
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date) &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeReportValue(v);
    }
    return out;
  }
  return value;
}

const AUDIT_SORT_ALLOWLIST: Record<
  string,
  'tenantSeq' | 'createdAt' | 'action' | 'entityType' | 'actorUserId'
> = {
  tenantSeq: 'tenantSeq',
  createdAt: 'createdAt',
  action: 'action',
  entityType: 'entityType',
  actorUserId: 'actorUserId',
  actorId: 'actorUserId',
};

const AUDIT_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CUSTOM_FIELD_SORT_ALLOWLIST: Record<
  string,
  | 'entityType'
  | 'fieldKey'
  | 'labelEn'
  | 'labelKh'
  | 'dataType'
  | 'sensitivity'
  | 'createdAt'
> = {
  entityType: 'entityType',
  fieldKey: 'fieldKey',
  labelEn: 'labelEn',
  labelKh: 'labelKh',
  dataType: 'dataType',
  sensitivity: 'sensitivity',
  createdAt: 'createdAt',
};

const APPROVAL_SORT_ALLOWLIST: Record<
  string,
  | 'createdAt'
  | 'updatedAt'
  | 'dueAt'
  | 'targetEntityType'
  | 'decision'
  | 'currentStage'
> = {
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  dueAt: 'dueAt',
  targetEntityType: 'targetEntityType',
  decision: 'decision',
  currentStage: 'currentStage',
};

const SNAPSHOT_SORT_ALLOWLIST: Record<
  string,
  'createdAt' | 'validFrom' | 'versionTag' | 'moduleKey' | 'status' | 'version'
> = {
  createdAt: 'createdAt',
  validFrom: 'validFrom',
  versionTag: 'versionTag',
  moduleKey: 'moduleKey',
  status: 'status',
  version: 'version',
};

function parseDateBound(
  raw: string | undefined,
  endOfDay: boolean,
): Date | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const isoOnly = /^\d{4}-\d{2}-\d{2}$/.test(trimmed);
  const candidate = isoOnly
    ? `${trimmed}${endOfDay ? 'T23:59:59.999Z' : 'T00:00:00.000Z'}`
    : trimmed;
  const parsed = new Date(candidate);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

@Injectable()
export class PrismaDynamicConfigRepository implements IDynamicConfigRepository {
  constructor(private readonly prisma: TenantPrismaService) {}

  async listCustomFieldDefinitions(
    tenantId: string,
    entityType?: string,
    options?: ListFilterSortQuery,
  ): Promise<CustomFieldDefinitionRecord[]> {
    const q = normalizeBilingualQuery(options?.q);
    const sortDir = options?.sortDir === 'desc' ? 'desc' : 'asc';
    const orderBy = options?.sortBy
      ? [
          {
            [resolveSortField(
              options.sortBy,
              CUSTOM_FIELD_SORT_ALLOWLIST,
              'entityType',
            )]: sortDir,
          },
        ]
      : [{ entityType: 'asc' }, { fieldKey: 'asc' }];
    const take =
      options?.limit !== undefined
        ? Math.min(Math.max(1, options.limit), 200)
        : undefined;

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.customFieldDefinition.findMany({
        where: {
          tenantId,
          ...(entityType ? { entityType } : {}),
          ...(q
            ? {
                OR: [
                  { fieldKey: { contains: q, mode: 'insensitive' } },
                  { labelEn: { contains: q, mode: 'insensitive' } },
                  { labelKh: { contains: q, mode: 'insensitive' } },
                  { entityType: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        orderBy,
        ...(take !== undefined ? { take } : {}),
      });
      return rows.map((row) => this.mapCustomFieldDefinition(row));
    }, tenantId);
  }

  async findCustomFieldDefinitionById(
    tenantId: string,
    fieldDefId: string,
  ): Promise<CustomFieldDefinitionRecord | null> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const row = await client.customFieldDefinition.findFirst({
        where: { tenantId, fieldDefId },
      });
      return row ? this.mapCustomFieldDefinition(row) : null;
    }, tenantId);
  }

  async saveCustomFieldDefinition(
    input: SaveCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const row = await client.customFieldDefinition.upsert({
        where: {
          tenantId_entityType_fieldKey: {
            tenantId: input.tenantId,
            entityType: input.entityType,
            fieldKey: input.fieldKey,
          },
        },
        update: {
          labelEn: input.labelEn,
          labelKh: input.labelKh,
          dataType: input.dataType,
          validationJson: input.validationJson ?? null,
          sensitivity: input.sensitivity,
          version: { increment: 1 },
        },
        create: {
          tenantId: input.tenantId,
          entityType: input.entityType,
          fieldKey: input.fieldKey,
          labelEn: input.labelEn,
          labelKh: input.labelKh,
          dataType: input.dataType,
          validationJson: input.validationJson ?? null,
          sensitivity: input.sensitivity,
          version: input.version ?? 1,
        },
      });

      return this.mapCustomFieldDefinition(row);
    }, input.tenantId);
  }

  async updateCustomFieldDefinition(
    input: UpdateCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const existing = await client.customFieldDefinition.findFirst({
        where: { tenantId: input.tenantId, fieldDefId: input.fieldDefId },
        select: { fieldDefId: true },
      });
      if (!existing) {
        throw new NotFoundException(
          `Custom field definition "${input.fieldDefId}" not found.`,
        );
      }

      const data: Record<string, unknown> = {
        version: { increment: 1 },
      };
      if (input.labelEn !== undefined) data.labelEn = input.labelEn;
      if (input.labelKh !== undefined) data.labelKh = input.labelKh;
      if (input.dataType !== undefined) data.dataType = input.dataType;
      if (input.validationJson !== undefined) {
        data.validationJson = input.validationJson;
      }
      if (input.sensitivity !== undefined) data.sensitivity = input.sensitivity;

      const row = await client.customFieldDefinition.update({
        where: { fieldDefId: input.fieldDefId, tenantId: input.tenantId },
        data,
      });
      return this.mapCustomFieldDefinition(row);
    }, input.tenantId);
  }

  async findWorkflowDag(
    actionKey: string,
    tenantId?: string,
  ): Promise<WorkflowDagRecord | null> {
    if (!tenantId?.trim()) {
      throw new BadRequestException('Active tenant context is required.');
    }
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      return this.queryWorkflowDagInTx(client, actionKey, tenantId);
    }, tenantId);
  }

  async upsertWorkflowPolicy(
    input: UpsertWorkflowPolicyInput,
  ): Promise<WorkflowDagRecord> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const existing = await client.approvalPolicy.findFirst({
        where: {
          tenantId: input.tenantId,
          actionKey: input.actionKey,
        },
        orderBy: { priority: 'asc' },
      });

      let policyRow: Record<string, unknown>;
      if (existing) {
        policyRow = await client.approvalPolicy.update({
          where: {
            policyId: String(existing.policyId),
            tenantId: input.tenantId,
          },
          data: {
            requireApproval: input.requireApproval,
            allowTelegramTap: input.allowTelegramTap ?? false,
            requireStepUpMfa: input.requireStepUpMfa ?? false,
            conditionsJson: input.conditionsJson ?? null,
            priority: input.priority ?? Number(existing.priority),
            validFrom: input.validFrom ?? existing.validFrom,
            validTo: input.validTo ?? null,
            version: { increment: 1 },
          },
        });
        await client.approvalStage.deleteMany({
          where: {
            tenantId: input.tenantId,
            policyId: String(existing.policyId),
          },
        });
      } else {
        policyRow = await client.approvalPolicy.create({
          data: {
            tenantId: input.tenantId,
            actionKey: input.actionKey,
            requireApproval: input.requireApproval,
            allowTelegramTap: input.allowTelegramTap ?? false,
            requireStepUpMfa: input.requireStepUpMfa ?? false,
            conditionsJson: input.conditionsJson ?? null,
            priority: input.priority ?? 100,
            validFrom: input.validFrom ?? new Date(),
            validTo: input.validTo ?? null,
            version: 1,
          },
        });
      }

      const policy = this.mapApprovalPolicy(policyRow);
      const createdStages: ApprovalStageRecord[] = [];
      for (const stage of [...input.stages].sort(
        (a, b) => a.stageOrder - b.stageOrder,
      )) {
        const stageRow = await client.approvalStage.create({
          data: {
            tenantId: input.tenantId,
            policyId: policy.policyId,
            stageOrder: stage.stageOrder,
            mode: stage.mode,
            quorum: stage.quorum,
            approverType: stage.approverType,
            approverRef: stage.approverRef,
            slaHours: stage.slaHours ?? 24,
            escalateToRef: stage.escalateToRef ?? null,
            allowInlineEdit: stage.allowInlineEdit ?? false,
          },
        });
        createdStages.push(this.mapApprovalStage(stageRow));
      }

      return {
        policy,
        stages: createdStages,
        activeDelegations: [],
      };
    }, input.tenantId);
  }

  async listPendingApprovals(
    tenantId: string,
    options?: ListFilterSortQuery,
    scopeContext?: ReportScopeContext,
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    const q = normalizeBilingualQuery(options?.q);
    const sortDir = options?.sortDir === 'asc' ? 'asc' : 'desc';
    const sortField = resolveSortField(
      options?.sortBy,
      APPROVAL_SORT_ALLOWLIST,
      'createdAt',
    );
    const take =
      options?.limit !== undefined
        ? Math.min(Math.max(1, options.limit), 200)
        : undefined;

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      let scopeWhere: Record<string, unknown> | undefined;

      if (scopeContext && scopeContext.effectiveScope !== 'TENANT') {
        if (scopeContext.effectiveScope === 'SELF') {
          scopeWhere = { requesterId: scopeContext.actorUserId };
        } else if (scopeContext.effectiveScope === 'BRANCH') {
          if (!scopeContext.actorBranchId) {
            throw new ForbiddenException(
              'BRANCH scope approval listing requires an assigned employee branch.',
            );
          }
          const branchUserIds = await this.resolveApprovalScopedRequesterIdsInTx(
            client,
            tenantId,
            { branchId: scopeContext.actorBranchId },
          );
          if (branchUserIds.length === 0) {
            return [];
          }
          scopeWhere = { requesterId: { in: branchUserIds } };
        } else if (scopeContext.effectiveScope === 'GROUP') {
          if (!scopeContext.actorDepartmentId) {
            throw new ForbiddenException(
              'GROUP scope approval listing requires an assigned employee department.',
            );
          }
          const deptUserIds = await this.resolveApprovalScopedRequesterIdsInTx(
            client,
            tenantId,
            { departmentId: scopeContext.actorDepartmentId },
          );
          if (deptUserIds.length === 0) {
            return [];
          }
          scopeWhere = { requesterId: { in: deptUserIds } };
        }
      }

      const rows = await client.approvalWorkflowInstance.findMany({
        where: {
          tenantId,
          decision: { in: ['PENDING', 'ESCALATED'] },
          ...(scopeWhere ?? {}),
          ...(q
            ? {
                OR: [
                  { targetEntityType: { contains: q, mode: 'insensitive' } },
                  { targetEntityId: { contains: q, mode: 'insensitive' } },
                  { comment: { contains: q, mode: 'insensitive' } },
                ],
              }
            : {}),
        },
        orderBy: { [sortField]: sortDir },
        ...(take !== undefined ? { take } : {}),
      });

      const mapped = rows.map((row) => this.mapWorkflowInstance(row));
      if (!scopeContext || scopeContext.effectiveScope === 'TENANT') {
        return mapped;
      }

      // Defense-in-depth: if stepsSnapshot declares an explicit branchId/departmentId,
      // reject rows whose declared org scope disagrees with the caller's scope.
      if (scopeContext.effectiveScope === 'BRANCH' && scopeContext.actorBranchId) {
        const expectedBranch = scopeContext.actorBranchId.trim().toLowerCase();
        return mapped.filter((wf) => {
          const snapBranch = wf.stepsSnapshot?.branchId;
          return (
            typeof snapBranch !== 'string' ||
            snapBranch.trim().toLowerCase() === expectedBranch
          );
        });
      }
      if (
        scopeContext.effectiveScope === 'GROUP' &&
        scopeContext.actorDepartmentId
      ) {
        const expectedDept = scopeContext.actorDepartmentId.trim().toLowerCase();
        return mapped.filter((wf) => {
          const snapDept = wf.stepsSnapshot?.departmentId;
          return (
            typeof snapDept !== 'string' ||
            snapDept.trim().toLowerCase() === expectedDept
          );
        });
      }
      return mapped;
    }, tenantId);
  }

  async getUserOrgScope(
    tenantId: string,
    userId: string,
  ): Promise<UserOrgScopeRecord | null> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      return this.queryUserOrgScopeInTx(client, tenantId, userId);
    }, tenantId);
  }

  async findWorkflowInstanceById(
    tenantId: string,
    workflowId: string,
  ): Promise<ApprovalWorkflowInstanceRecord | null> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const row = await client.approvalWorkflowInstance.findFirst({
        where: { tenantId, workflowId },
      });
      return row ? this.mapWorkflowInstance(row) : null;
    }, tenantId);
  }

  async createWorkflowInstance(
    input: CreateWorkflowInstanceInput,
  ): Promise<ApprovalWorkflowInstanceRecord> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const row = await client.approvalWorkflowInstance.create({
        data: {
          tenantId: input.tenantId,
          snapshotId: input.snapshotId ?? null,
          changeRequestId: input.changeRequestId ?? null,
          requesterId: input.requesterId,
          targetEntityType: input.targetEntityType,
          targetEntityId: input.targetEntityId,
          targetVersion: input.targetVersion,
          payloadHash: input.payloadHash,
          currentStage: 1,
          totalStages: input.totalStages,
          stepsSnapshot: input.stepsSnapshot ?? null,
          decision: 'PENDING',
          dueAt: input.dueAt ?? null,
          escalateAt: input.escalateAt ?? null,
        },
      });
      return this.mapWorkflowInstance(row);
    }, input.tenantId);
  }

  async countStageApprovals(
    tenantId: string,
    workflowId: string,
    stageOrder: number,
  ): Promise<number> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.approvalActionLog.findMany({
        where: {
          tenantId,
          workflowId,
          stageOrder,
          decision: 'APPROVED',
        },
        distinct: ['actorUserId'],
        select: { actorUserId: true },
      });
      return rows.length;
    }, tenantId);
  }

  async getStageVoteSummary(
    tenantId: string,
    workflowId: string,
    stageOrder: number,
  ): Promise<StageVoteSummary> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      return this.queryStageVoteSummaryInTx(
        client,
        tenantId,
        workflowId,
        stageOrder,
      );
    }, tenantId);
  }

  async getActorApprovalContext(
    tenantId: string,
    userId: string,
  ): Promise<ActorApprovalRoles> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      return this.queryUserRolesInTx(client, tenantId, userId);
    }, tenantId);
  }

  async executeLockedApprovalDecision<T>(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    work: (port: LockedApprovalDecisionPort) => Promise<T>,
  ): Promise<T> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;

      await client.$queryRaw`
        SELECT workflow_id
          FROM approval_workflow_instances
         WHERE tenant_id = ${tenantId}::uuid
           AND workflow_id = ${workflowId}::uuid
         FOR UPDATE
      `;

      const instanceRow = await client.approvalWorkflowInstance.findFirst({
        where: { tenantId, workflowId },
      });
      const instance = instanceRow
        ? this.mapWorkflowInstance(instanceRow)
        : null;
      const actorRoles = await this.queryUserRolesInTx(
        client,
        tenantId,
        actorUserId,
      );

      const port: LockedApprovalDecisionPort = {
        instance,
        actorRoles,
        getStageVoteSummary: (stageOrder: number) =>
          this.queryStageVoteSummaryInTx(
            client,
            tenantId,
            workflowId,
            stageOrder,
          ),
        findWorkflowDag: (actionKey: string) =>
          this.queryWorkflowDagInTx(client, actionKey, tenantId),
        getUserRoles: (userId: string) =>
          this.queryUserRolesInTx(client, tenantId, userId),
        getRequesterOrgScope: (requesterId: string) =>
          this.queryUserOrgScopeInTx(client, tenantId, requesterId),
        persistDecisionAndWorm: async ({ worm, decision }) => {
          const wormRow = await client.wormAuditLog.create({
            data: {
              tenantId: worm.tenantId,
              actorUserId: worm.actorUserId,
              actorKind: worm.actorKind ?? 'HUMAN',
              snapshotId: worm.snapshotId ?? null,
              changeRequestId: worm.changeRequestId ?? null,
              workflowId: worm.workflowId ?? null,
              action: worm.action,
              entityType: worm.entityType,
              entityId: worm.entityId ?? null,
              isStatutoryOverride: worm.isStatutoryOverride ?? false,
              summaryEn: worm.summaryEn ?? null,
              summaryKh: worm.summaryKh ?? null,
              beforeAfterJson: worm.beforeAfterJson,
            },
          });

          const persisted = await this.persistWorkflowDecisionInTx(
            client,
            instance,
            {
              ...decision,
              wormAuditId: String(wormRow.auditId),
            },
          );
          return persisted;
        },
      };

      return work(port);
    }, tenantId);
  }

  async recordWorkflowDecision(
    input: RecordWorkflowDecisionInput,
  ): Promise<RecordWorkflowDecisionResult> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const existingRow = await client.approvalWorkflowInstance.findFirst({
        where: { tenantId: input.tenantId, workflowId: input.workflowId },
      });
      const existing = existingRow
        ? this.mapWorkflowInstance(existingRow)
        : null;
      return this.persistWorkflowDecisionInTx(client, existing, input);
    }, input.tenantId);
  }

  async listSnapshots(
    tenantId: string,
    moduleKey?: RuleModuleKeyValue,
    options?: ListFilterSortQuery,
  ): Promise<RuleSnapshotRecord[]> {
    const q = normalizeBilingualQuery(options?.q);
    const sortDir = options?.sortDir === 'asc' ? 'asc' : 'desc';
    const sortField = resolveSortField(
      options?.sortBy,
      SNAPSHOT_SORT_ALLOWLIST,
      'createdAt',
    );
    const take =
      options?.limit !== undefined
        ? Math.min(Math.max(1, options.limit), 200)
        : undefined;

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const [rows, changeRequests] = await Promise.all([
        client.knowledgeRuleSnapshot.findMany({
          where: {
            tenantId,
            ...(moduleKey ? { moduleKey } : {}),
            ...(q
              ? {
                  OR: [
                    { versionTag: { contains: q, mode: 'insensitive' } },
                    { status: { contains: q, mode: 'insensitive' } },
                  ],
                }
              : {}),
          },
          orderBy: { [sortField]: sortDir },
          ...(take !== undefined ? { take } : {}),
        }),
        client.changeRequest.findMany({
          where: { tenantId },
          orderBy: { createdAt: 'desc' },
          take: 500,
        }),
      ]);

      const crBySnapshotId = this.indexChangeRequestsBySnapshot(changeRequests);
      return rows.map((row) =>
        this.mapRuleSnapshot(row, crBySnapshotId.get(String(row.snapshotId))),
      );
    }, tenantId);
  }

  async findSnapshotById(
    tenantId: string,
    snapshotId: string,
  ): Promise<RuleSnapshotRecord | null> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const row = await client.knowledgeRuleSnapshot.findFirst({
        where: { tenantId, snapshotId },
      });
      if (!row) {
        return null;
      }
      const changeRequests = await client.changeRequest.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
      const crBySnapshotId = this.indexChangeRequestsBySnapshot(changeRequests);
      return this.mapRuleSnapshot(row, crBySnapshotId.get(snapshotId));
    }, tenantId);
  }

  async findRulePublishWorkflowsForSnapshot(
    tenantId: string,
    snapshotId: string,
    changeRequestId?: string | null,
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const targetIds = [
        snapshotId,
        ...(changeRequestId ? [changeRequestId] : []),
      ];
      const rows = await client.approvalWorkflowInstance.findMany({
        where: {
          tenantId,
          OR: [
            { snapshotId },
            { targetEntityId: { in: targetIds } },
            ...(changeRequestId ? [{ changeRequestId }] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
      });
      return rows
        .map((row) => this.mapWorkflowInstance(row))
        .filter(
          (wf) =>
            wf.targetEntityType === 'rule.publish' ||
            wf.stepsSnapshot?.actionKey === 'rule.publish',
        );
    }, tenantId);
  }

  async saveSnapshotAndDiff(
    input: SaveSnapshotAndDiffInput,
  ): Promise<SaveSnapshotAndDiffResult> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;

      const snapshotRow = await client.knowledgeRuleSnapshot.create({
        data: {
          tenantId: input.tenantId,
          moduleKey: input.moduleKey,
          versionTag: input.versionTag,
          rulePayload: input.rulePayload,
          validFrom: input.validFrom,
          validTo: input.validTo ?? null,
          frozenHash: input.frozenHash,
          isStatutoryOverride: input.isStatutoryOverride,
          status: input.status,
          supersedesId: input.supersedesId ?? null,
          revertOfId: input.revertOfId ?? null,
          sandboxDiffJson: input.diffJson,
          createdByUserId: input.requestedById,
          version: input.baseVersion,
        },
      });

      const snapshotId = String(snapshotRow.snapshotId);

      const changeRequestRow = await client.changeRequest.create({
        data: {
          tenantId: input.tenantId,
          entityType: input.entityType,
          entityId: input.entityId ?? snapshotId,
          baseVersion: input.baseVersion,
          proposedJson: input.proposedJson,
          diffJson: input.diffJson,
          impactJson: {
            ...(input.impactJson ?? {}),
            snapshotId,
            entityType: input.entityType,
          },
          summaryEn: input.summaryEn,
          summaryKh: input.summaryKh,
          effectiveFrom: input.validFrom,
          revertOfId: input.revertOfId ?? null,
          status: input.status,
          requestedById: input.requestedById,
        },
      });

      const changeRequest = this.mapChangeRequest(changeRequestRow);
      return {
        changeRequest,
        snapshot: this.mapRuleSnapshot(snapshotRow, {
          changeRequestId: changeRequest.changeRequestId,
          entityType: changeRequest.entityType,
        }),
      };
    }, input.tenantId);
  }

  async listWormAuditLogs(
    query: ListWormAuditLogsQuery,
  ): Promise<PaginatedWormAuditLogsResult> {
    const q = normalizeBilingualQuery(query.q);
    const fromDate = parseDateBound(query.dateFrom, false);
    const toDate = parseDateBound(query.dateTo, true);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const sortField = resolveSortField(
      query.sortBy,
      AUDIT_SORT_ALLOWLIST,
      'tenantSeq',
    );
    const limit = Math.min(Math.max(1, query.limit), 200);

    const baseWhere: Record<string, unknown> = {
      tenantId: query.tenantId,
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
      ...(fromDate || toDate
        ? {
            createdAt: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { action: { contains: q, mode: 'insensitive' } },
              { entityType: { contains: q, mode: 'insensitive' } },
              { summaryEn: { contains: q, mode: 'insensitive' } },
              { summaryKh: { contains: q, mode: 'insensitive' } },
              ...(AUDIT_UUID_RE.test(q)
                ? [{ entityId: { equals: q } }]
                : []),
            ],
          }
        : {}),
    };

    const decodedCursor = decodeCursor<{
      tenantSeq?: string;
      id?: string;
      sortBy?: string;
    }>(query.cursor);
    let cursorClause: Record<string, unknown> | undefined;
    if (
      sortField === 'tenantSeq' &&
      (!decodedCursor?.sortBy || decodedCursor.sortBy === 'tenantSeq') &&
      decodedCursor?.tenantSeq &&
      /^\d+$/.test(decodedCursor.tenantSeq)
    ) {
      const seqVal = BigInt(decodedCursor.tenantSeq);
      cursorClause =
        sortDir === 'asc'
          ? { tenantSeq: { gt: seqVal } }
          : { tenantSeq: { lt: seqVal } };
    }

    const where: Record<string, unknown> = cursorClause
      ? { AND: [baseWhere, cursorClause] }
      : baseWhere;

    const legacySkip =
      !cursorClause && query.page && query.page > 1
        ? (query.page - 1) * limit
        : 0;

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const [rows, total] = await Promise.all([
        client.wormAuditLog.findMany({
          where,
          orderBy:
            sortField === 'tenantSeq'
              ? { tenantSeq: sortDir }
              : [{ [sortField]: sortDir }, { tenantSeq: sortDir }],
          take: limit + 1,
          ...(legacySkip > 0 ? { skip: legacySkip } : {}),
        }),
        client.wormAuditLog.count({ where: baseWhere }),
      ]);

      const hasNextPage = rows.length > limit;
      const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
      const items = pageRows.map((row) => this.mapWormAuditEntry(row));
      const lastItem = items[items.length - 1];
      const nextCursor =
        hasNextPage && lastItem
          ? encodeCursor({
              tenantSeq: lastItem.tenantSeq,
              id: lastItem.auditId,
              sortBy: sortField,
            })
          : null;

      let facets: PaginatedWormAuditLogsResult['facets'];
      if (query.includeFacets) {
        const groupBy = client.wormAuditLog.groupBy;
        if (typeof groupBy === 'function') {
          const [actionGroups, entityGroups] = await Promise.all([
            groupBy.call(client.wormAuditLog, {
              by: ['action'],
              where: baseWhere,
              _count: { action: true },
            }),
            groupBy.call(client.wormAuditLog, {
              by: ['entityType'],
              where: baseWhere,
              _count: { entityType: true },
            }),
          ]);
          facets = {
            action: buildFacetBuckets(
              actionGroups.map((g) => ({
                value: String(g.action ?? ''),
                count: Number(
                  (g._count as Record<string, unknown> | undefined)?.action ??
                    0,
                ),
              })),
            ),
            entityType: buildFacetBuckets(
              entityGroups.map((g) => ({
                value: String(g.entityType ?? ''),
                count: Number(
                  (g._count as Record<string, unknown> | undefined)
                    ?.entityType ?? 0,
                ),
              })),
            ),
          };
        } else {
          facets = {
            action: buildFacetBuckets(
              items.map((item) => ({ value: item.action, count: 1 })),
            ),
            entityType: buildFacetBuckets(
              items.map((item) => ({ value: item.entityType, count: 1 })),
            ),
          };
        }
      }

      return {
        items,
        pageInfo: {
          nextCursor,
          hasNextPage,
          limit,
          total,
        },
        ...(facets ? { facets } : {}),
      };
    }, query.tenantId);
  }

  async listWormAuditLogsForExport(
    query: ExportWormAuditLogsQuery,
  ): Promise<ExportWormAuditLogsRepositoryResult> {
    const q = normalizeBilingualQuery(query.q);
    const fromDate = parseDateBound(query.dateFrom, false);
    const toDate = parseDateBound(query.dateTo, true);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const sortField = resolveSortField(
      query.sortBy,
      AUDIT_SORT_ALLOWLIST,
      'tenantSeq',
    );
    const boundedMaxRows = Math.min(Math.max(1, query.maxRows), 50_000);

    const where: Record<string, unknown> = {
      tenantId: query.tenantId,
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
      ...(fromDate || toDate
        ? {
            createdAt: {
              ...(fromDate ? { gte: fromDate } : {}),
              ...(toDate ? { lte: toDate } : {}),
            },
          }
        : {}),
      ...(q
        ? {
            OR: [
              { action: { contains: q, mode: 'insensitive' } },
              { entityType: { contains: q, mode: 'insensitive' } },
              { summaryEn: { contains: q, mode: 'insensitive' } },
              { summaryKh: { contains: q, mode: 'insensitive' } },
              ...(AUDIT_UUID_RE.test(q) ? [{ entityId: { equals: q } }] : []),
            ],
          }
        : {}),
    };

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const [rows, headRow] = await Promise.all([
        client.wormAuditLog.findMany({
          where,
          orderBy:
            sortField === 'tenantSeq'
              ? { tenantSeq: sortDir }
              : [{ [sortField]: sortDir }, { tenantSeq: sortDir }],
          take: boundedMaxRows + 1,
        }),
        client.wormAuditLog.findFirst({
          where: { tenantId: query.tenantId },
          orderBy: { tenantSeq: 'desc' },
          select: { rowHash: true },
        }),
      ]);

      const chainHeadHash =
        headRow?.rowHash != null && String(headRow.rowHash).trim().length > 0
          ? String(headRow.rowHash).trim()
          : GENESIS_HASH;

      return {
        items: rows.map((row) => this.mapWormAuditEntry(row)),
        chainHeadHash,
      };
    }, query.tenantId);
  }

  async listAllWormAuditLogsForVerify(
    tenantId: string,
  ): Promise<WormAuditEntryRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.wormAuditLog.findMany({
        where: { tenantId },
        orderBy: { tenantSeq: 'asc' },
      });
      return rows.map((row) => this.mapWormAuditEntry(row));
    }, tenantId);
  }

  async verifyWormAuditChainDb(
    tenantId: string,
  ): Promise<WormChainDbVerificationRow> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const [rows, headRow] = await Promise.all([
        client.$queryRaw<
          Array<{
            is_valid: boolean;
            total_rows: bigint | number | string;
            head_hash?: string | null;
            broken_audit_id: string | null;
            reason: string;
          }>
        >`SELECT * FROM verify_worm_audit_chain(${tenantId}::uuid)`,
        client.wormAuditLog.findFirst({
          where: { tenantId },
          orderBy: { tenantSeq: 'desc' },
          select: { rowHash: true },
        }),
      ]);

      const row = rows[0];
      if (!row) {
        return {
          isValid: false,
          totalRows: 0,
          headHash: null,
          brokenAuditId: null,
          reason: 'verify_worm_audit_chain returned no rows.',
        };
      }

      const isValid = Boolean(row.is_valid);
      const totalRows = Number(row.total_rows);
      const latestRowHash =
        row.head_hash != null
          ? String(row.head_hash).trim()
          : headRow?.rowHash != null
            ? String(headRow.rowHash).trim()
            : null;

      return {
        isValid,
        totalRows,
        headHash:
          totalRows === 0 && isValid ? GENESIS_HASH : (latestRowHash || null),
        brokenAuditId:
          row.broken_audit_id == null ? null : String(row.broken_audit_id),
        reason: String(row.reason),
      };
    }, tenantId);
  }

  async appendWormAuditEntry(
    input: AppendWormAuditEntryInput,
  ): Promise<WormAuditEntryRecord> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      // Append-only: worm_audit_logs enforces SHA-256 chaining and immutability via DB triggers.
      const row = await client.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: input.actorKind ?? 'HUMAN',
          snapshotId: input.snapshotId ?? null,
          changeRequestId: input.changeRequestId ?? null,
          workflowId: input.workflowId ?? null,
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId ?? null,
          isStatutoryOverride: input.isStatutoryOverride ?? false,
          summaryEn: input.summaryEn ?? null,
          summaryKh: input.summaryKh ?? null,
          beforeAfterJson: input.beforeAfterJson,
        },
      });

      return this.mapWormAuditEntry(row);
    }, input.tenantId);
  }

  async executeReadOnlyReportQuery(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReadOnlyReportQueryResult> {
    if (!Object.prototype.hasOwnProperty.call(REPORT_ENTITY_TO_DELEGATE, input.entity)) {
      throw new BadRequestException(
        `Report entity "${String(input.entity)}" is not allowlisted.`,
      );
    }
    const delegateKey = REPORT_ENTITY_TO_DELEGATE[input.entity];
    const select = input.selectFields.reduce<Record<string, boolean>>(
      (acc, field) => {
        if (
          field === '__proto__' ||
          field === 'constructor' ||
          field === 'prototype'
        ) {
          throw new BadRequestException(`Disallowed report field "${field}".`);
        }
        acc[field] = true;
        return acc;
      },
      {},
    );

    const boundedLimit = Math.min(Math.max(1, input.limit), 500);
    const boundedOffset = Math.max(0, input.offset);

    if (
      input.orderBy &&
      (input.orderBy.direction !== 'asc' &&
        input.orderBy.direction !== 'desc')
    ) {
      throw new BadRequestException('orderBy.direction must be asc or desc.');
    }
    if (
      input.orderBy &&
      (input.orderBy.field === '__proto__' ||
        input.orderBy.field === 'constructor' ||
        input.orderBy.field === 'prototype')
    ) {
      throw new BadRequestException(
        `Disallowed orderBy field "${input.orderBy.field}".`,
      );
    }

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const delegate = client[delegateKey];
      if (!delegate) {
        throw new BadRequestException(
          `Report entity "${String(input.entity)}" delegate is not available.`,
        );
      }

      const scopeWhere = await this.resolveReportScopeWhereInTx(
        client,
        input.tenantId,
        input.entity,
        input.scopeContext,
      );

      // Place tenantId STRICTLY AFTER validated filters and enforce scope via AND so caller
      // filters can never override tenantId or widen effectiveScope.
      const sanitizedFilters: Record<string, unknown> = {
        ...(input.filters ?? {}),
      };
      delete sanitizedFilters.tenantId;

      const where: Record<string, unknown> = {
        ...sanitizedFilters,
        ...(scopeWhere ? { AND: [scopeWhere] } : {}),
        tenantId: input.tenantId,
      };

      const rawRows = await delegate.findMany({
        where,
        select,
        ...(input.orderBy
          ? { orderBy: { [input.orderBy.field]: input.orderBy.direction } }
          : {}),
        take: boundedLimit,
        skip: boundedOffset,
      });

      const rows = rawRows.map(
        (row) => sanitizeReportValue(row) as Record<string, unknown>,
      );

      return {
        entity: input.entity,
        rows,
        limit: boundedLimit,
        offset: boundedOffset,
        returnedCount: rows.length,
      };
    }, input.tenantId);
  }

  async listSavedFilterViews(
    tenantId: string,
    userId: string,
    entityKey?: string,
  ): Promise<SavedFilterViewRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.savedFilterView.findMany({
        where: {
          tenantId,
          ...(entityKey ? { entityKey } : {}),
          OR: [{ ownerUserId: userId }, { isShared: true }],
        },
        orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
      });
      return rows.map((row) => this.mapSavedFilterView(row));
    }, tenantId);
  }

  async findSavedFilterViewById(
    tenantId: string,
    viewId: string,
  ): Promise<SavedFilterViewRecord | null> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const row = await client.savedFilterView.findFirst({
        where: { tenantId, viewId },
      });
      return row ? this.mapSavedFilterView(row) : null;
    }, tenantId);
  }

  async createSavedFilterView(
    input: CreateSavedFilterViewInput,
  ): Promise<SavedFilterViewRecord> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      if (input.isDefault && typeof client.savedFilterView.updateMany === 'function') {
        await client.savedFilterView.updateMany({
          where: {
            tenantId: input.tenantId,
            entityKey: input.entityKey,
            ...(input.isShared
              ? { isShared: true }
              : { ownerUserId: input.ownerUserId }),
            isDefault: true,
          },
          data: { isDefault: false },
        });
      }
      const row = await client.savedFilterView.create({
        data: {
          tenantId: input.tenantId,
          ownerUserId: input.ownerUserId,
          entityKey: input.entityKey,
          nameEn: input.nameEn,
          nameKh: input.nameKh,
          queryJson: input.queryJson,
          columnsJson: input.columnsJson ?? null,
          isShared: input.isShared ?? false,
          isDefault: input.isDefault ?? false,
        },
      });
      return this.mapSavedFilterView(row);
    }, input.tenantId);
  }

  async updateSavedFilterView(
    input: UpdateSavedFilterViewInput,
  ): Promise<SavedFilterViewRecord> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const current = await client.savedFilterView.findFirst({
        where: { tenantId: input.tenantId, viewId: input.viewId },
      });
      if (!current) {
        throw new NotFoundException(
          `Saved filter view "${input.viewId}" not found.`,
        );
      }

      const effectiveIsShared =
        input.isShared !== undefined ? input.isShared : Boolean(current.isShared);
      if (input.isDefault && typeof client.savedFilterView.updateMany === 'function') {
        await client.savedFilterView.updateMany({
          where: {
            tenantId: input.tenantId,
            entityKey: input.entityKey ?? String(current.entityKey),
            ...(effectiveIsShared
              ? { isShared: true }
              : { ownerUserId: String(current.ownerUserId) }),
            isDefault: true,
          },
          data: { isDefault: false },
        });
      }

      const data: Record<string, unknown> = {};
      if (input.entityKey !== undefined) data.entityKey = input.entityKey;
      if (input.nameEn !== undefined) data.nameEn = input.nameEn;
      if (input.nameKh !== undefined) data.nameKh = input.nameKh;
      if (input.queryJson !== undefined) data.queryJson = input.queryJson;
      if (input.columnsJson !== undefined) data.columnsJson = input.columnsJson;
      if (input.isShared !== undefined) data.isShared = input.isShared;
      if (input.isDefault !== undefined) data.isDefault = input.isDefault;

      const row = await client.savedFilterView.update({
        where: { viewId: input.viewId, tenantId: input.tenantId },
        data,
      });
      return this.mapSavedFilterView(row);
    }, input.tenantId);
  }

  async deleteSavedFilterView(
    tenantId: string,
    viewId: string,
  ): Promise<void> {
    await this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      await client.savedFilterView.deleteMany({
        where: { tenantId, viewId },
      });
    }, tenantId);
  }

  async listFeatureFlags(
    tenantId: string,
    branchId?: string,
  ): Promise<FeatureFlagRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.featureFlag.findMany({
        where: {
          tenantId,
          ...(branchId
            ? { OR: [{ branchId: null }, { branchId }] }
            : {}),
        },
        orderBy: [{ flagKey: 'asc' }, { branchId: 'asc' }],
      });
      return rows.map((row) => this.mapFeatureFlag(row));
    }, tenantId);
  }

  async upsertFeatureFlagWithAudit(
    input: UpsertFeatureFlagInput,
  ): Promise<FeatureFlagRecord> {
    const normalizedBranchId = input.branchId ?? null;
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;

      // Reject cross-tenant branchId references before creating/updating flag overrides.
      if (normalizedBranchId !== null && client.branch) {
        const branch = await client.branch.findFirst({
          where: { tenantId: input.tenantId, branchId: normalizedBranchId },
          select: { branchId: true },
        });
        if (!branch) {
          throw new NotFoundException(
            `Branch "${normalizedBranchId}" not found in active tenant.`,
          );
        }
      }

      const existing = await client.featureFlag.findFirst({
        where: {
          tenantId: input.tenantId,
          flagKey: input.flagKey,
          branchId: normalizedBranchId,
        },
      });

      const savedRow = existing
        ? await client.featureFlag.update({
            where: {
              flagId: String(existing.flagId),
              tenantId: input.tenantId,
            },
            data: {
              enabled: input.enabled,
              ...(input.configJson !== undefined
                ? { configJson: input.configJson }
                : {}),
              ...(input.description !== undefined
                ? { description: input.description }
                : {}),
            },
          })
        : await client.featureFlag.create({
            data: {
              tenantId: input.tenantId,
              branchId: normalizedBranchId,
              flagKey: input.flagKey,
              enabled: input.enabled,
              configJson: input.configJson ?? null,
              description: input.description ?? null,
            },
          });

      const saved = this.mapFeatureFlag(savedRow);
      await client.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          action: 'FEATURE_FLAG_UPDATED',
          entityType: 'FEATURE_FLAG',
          entityId: saved.flagId,
          isStatutoryOverride: false,
          summaryEn: `Feature flag "${saved.flagKey}" set to ${saved.enabled ? 'enabled' : 'disabled'}`,
          summaryKh: `Feature flag "${saved.flagKey}" ${saved.enabled ? 'បើក' : 'បិទ'}`,
          beforeAfterJson: {
            before: existing ? this.mapFeatureFlag(existing) : null,
            after: saved,
          },
        },
      });

      return saved;
    }, input.tenantId);
  }

  async findRoleLayoutPreferences(
    tenantId: string,
    surface: LayoutSurface,
    userId: string,
    roleIds: string[],
  ): Promise<RoleLayoutPreferenceRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const orClauses: Record<string, unknown>[] = [{ userId }];
      if (roleIds.length > 0) {
        orClauses.push({ roleId: { in: roleIds }, userId: null });
      }
      const rows = await client.roleLayoutPreference.findMany({
        where: {
          tenantId,
          surface,
          OR: orClauses,
        },
        orderBy: { updatedAt: 'asc' },
      });
      return rows.map((row) => this.mapRoleLayoutPreference(row));
    }, tenantId);
  }

  async upsertRoleLayoutPreference(
    input: UpsertRoleLayoutPreferenceInput,
  ): Promise<RoleLayoutPreferenceRecord> {
    const normalizedRoleId = input.roleId ?? null;
    const normalizedUserId = input.userId ?? null;
    if (
      (normalizedRoleId !== null && normalizedUserId !== null) ||
      (normalizedRoleId === null && normalizedUserId === null)
    ) {
      throw new BadRequestException(
        'RoleLayoutPreference requires exactly one of roleId or userId (mutually exclusive).',
      );
    }
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;

      if (normalizedRoleId !== null && client.role) {
        const role = await client.role.findFirst({
          where: { tenantId: input.tenantId, roleId: normalizedRoleId },
          select: { roleId: true },
        });
        if (!role) {
          throw new NotFoundException(
            `Role "${normalizedRoleId}" not found in active tenant.`,
          );
        }
      }

      const existing = await client.roleLayoutPreference.findFirst({
        where: {
          tenantId: input.tenantId,
          surface: input.surface,
          roleId: normalizedRoleId,
          userId: normalizedUserId,
        },
      });

      const savedRow = existing
        ? await client.roleLayoutPreference.update({
            where: {
              layoutId: String(existing.layoutId),
              tenantId: input.tenantId,
            },
            data: { layoutJson: input.layoutJson },
          })
        : await client.roleLayoutPreference.create({
            data: {
              tenantId: input.tenantId,
              surface: input.surface,
              roleId: normalizedRoleId,
              userId: normalizedUserId,
              layoutJson: input.layoutJson,
            },
          });

      return this.mapRoleLayoutPreference(savedRow);
    }, input.tenantId);
  }

  private async resolveReportScopeWhereInTx(
    client: DynamicConfigTxClient,
    tenantId: string,
    entity: AllowedReportEntity,
    scopeContext?: ReportScopeContext,
  ): Promise<Record<string, unknown> | null> {
    if (!scopeContext || scopeContext.effectiveScope === 'TENANT') {
      return null;
    }

    const {
      effectiveScope,
      actorUserId,
      actorEmployeeId,
      actorBranchId,
      actorDepartmentId,
    } = scopeContext;

    switch (entity) {
      case 'employees': {
        if (effectiveScope === 'BRANCH') {
          return { branchId: actorBranchId };
        }
        if (effectiveScope === 'GROUP') {
          return { departmentId: actorDepartmentId };
        }
        return actorEmployeeId
          ? { employeeId: actorEmployeeId }
          : { userId: actorUserId };
      }

      case 'attendance_punches': {
        if (effectiveScope === 'BRANCH') {
          return { branchId: actorBranchId };
        }
        if (effectiveScope === 'GROUP') {
          return { employee: { departmentId: actorDepartmentId } };
        }
        return { employeeId: actorEmployeeId };
      }

      case 'daily_attendance_summaries': {
        if (effectiveScope === 'SELF') {
          return { employeeId: actorEmployeeId };
        }
        const empRows = await client.employee.findMany({
          where: {
            tenantId,
            ...(effectiveScope === 'BRANCH'
              ? { branchId: actorBranchId }
              : { departmentId: actorDepartmentId }),
          },
          select: { employeeId: true },
        });
        return {
          employeeId: {
            in: empRows.map((row) => String(row.employeeId)),
          },
        };
      }

      case 'leave_requests': {
        if (effectiveScope === 'BRANCH') {
          return { employee: { branchId: actorBranchId } };
        }
        if (effectiveScope === 'GROUP') {
          return { employee: { departmentId: actorDepartmentId } };
        }
        return { employeeId: actorEmployeeId };
      }

      case 'payroll_cycles': {
        if (effectiveScope === 'BRANCH') {
          return { branchId: actorBranchId };
        }
        return { cycleId: '__DENY_INSUFFICIENT_SCOPE__' };
      }

      case 'worm_audit_logs': {
        if (effectiveScope === 'SELF') {
          return { actorUserId };
        }
        const userIds = await this.resolveScopedUserIdsInTx(
          client,
          tenantId,
          actorUserId,
          effectiveScope === 'BRANCH'
            ? { branchId: actorBranchId }
            : { departmentId: actorDepartmentId },
        );
        return { actorUserId: { in: userIds } };
      }

      case 'change_requests': {
        if (effectiveScope === 'SELF') {
          return { requestedById: actorUserId };
        }
        const userIds = await this.resolveScopedUserIdsInTx(
          client,
          tenantId,
          actorUserId,
          effectiveScope === 'BRANCH'
            ? { branchId: actorBranchId }
            : { departmentId: actorDepartmentId },
        );
        return { requestedById: { in: userIds } };
      }

      case 'custom_field_definitions': {
        return { sensitivity: 'Basic' };
      }
    }
  }

  private async resolveScopedUserIdsInTx(
    client: DynamicConfigTxClient,
    tenantId: string,
    actorUserId: string,
    filter: { branchId?: string | null; departmentId?: string | null },
  ): Promise<string[]> {
    const empRows = await client.employee.findMany({
      where: {
        tenantId,
        userId: { not: null },
        ...(filter.branchId !== undefined ? { branchId: filter.branchId } : {}),
        ...(filter.departmentId !== undefined
          ? { departmentId: filter.departmentId }
          : {}),
      },
      select: { userId: true },
    });
    const set = new Set<string>([actorUserId]);
    for (const row of empRows) {
      if (row.userId != null) {
        set.add(String(row.userId));
      }
    }
    return Array.from(set);
  }

  private async resolveApprovalScopedRequesterIdsInTx(
    client: DynamicConfigTxClient,
    tenantId: string,
    filter: { branchId?: string | null; departmentId?: string | null },
  ): Promise<string[]> {
    const empRows = await client.employee.findMany({
      where: {
        tenantId,
        userId: { not: null },
        ...(filter.branchId !== undefined ? { branchId: filter.branchId } : {}),
        ...(filter.departmentId !== undefined
          ? { departmentId: filter.departmentId }
          : {}),
      },
      select: { userId: true },
    });
    const set = new Set<string>();
    for (const row of empRows) {
      if (row.userId != null) {
        set.add(String(row.userId));
      }
    }
    return Array.from(set);
  }

  private async queryUserOrgScopeInTx(
    client: DynamicConfigTxClient,
    tenantId: string,
    userId: string,
  ): Promise<UserOrgScopeRecord | null> {
    if (!client.employee) {
      return null;
    }
    const emp = await client.employee.findFirst({
      where: { tenantId, userId },
      select: { employeeId: true, branchId: true, departmentId: true },
    });
    if (!emp) {
      return null;
    }
    return {
      userId,
      employeeId: emp.employeeId != null ? String(emp.employeeId) : null,
      branchId: emp.branchId != null ? String(emp.branchId) : null,
      departmentId: emp.departmentId != null ? String(emp.departmentId) : null,
    };
  }

  private async queryWorkflowDagInTx(
    client: DynamicConfigTxClient,
    actionKey: string,
    tenantId: string,
  ): Promise<WorkflowDagRecord | null> {
    const now = new Date();

    const policyRow = await client.approvalPolicy.findFirst({
      where: {
        tenantId,
        actionKey,
        validFrom: { lte: now },
        OR: [{ validTo: null }, { validTo: { gte: now } }],
      },
      orderBy: { priority: 'asc' },
    });

    if (!policyRow) {
      return null;
    }

    const policy = this.mapApprovalPolicy(policyRow);
    const stageRows = await client.approvalStage.findMany({
      where: {
        tenantId: policy.tenantId,
        policyId: policy.policyId,
      },
      orderBy: { stageOrder: 'asc' },
    });

    const delegationRows = await client.approvalDelegation.findMany({
      where: {
        tenantId: policy.tenantId,
        isActive: true,
        validFrom: { lte: now },
        validTo: { gte: now },
      },
    });

    const activeDelegations = delegationRows
      .map((row) => this.mapApprovalDelegation(row))
      .filter(
        (delegation) =>
          delegation.actionKeys.length === 0 ||
          delegation.actionKeys.includes(actionKey),
      );

    return {
      policy,
      stages: stageRows.map((row) => this.mapApprovalStage(row)),
      activeDelegations,
    };
  }

  private async queryStageVoteSummaryInTx(
    client: DynamicConfigTxClient,
    tenantId: string,
    workflowId: string,
    stageOrder: number,
  ): Promise<StageVoteSummary> {
    const rows = await client.approvalActionLog.findMany({
      where: {
        tenantId,
        workflowId,
        stageOrder,
      },
      select: {
        actorUserId: true,
        onBehalfOfId: true,
        decision: true,
      },
    });

    const approvedActors = new Set<string>();
    const votedActors = new Set<string>();
    const votedOnBehalfOf = new Set<string>();

    for (const row of rows) {
      if (String(row.decision) === 'APPROVED') {
        const actor = String(row.actorUserId);
        approvedActors.add(actor);
        votedActors.add(actor);
        if (row.onBehalfOfId != null) {
          votedOnBehalfOf.add(String(row.onBehalfOfId));
        }
      }
    }

    return {
      distinctApprovalCount: approvedActors.size,
      votedActorIds: Array.from(votedActors),
      votedOnBehalfOfIds: Array.from(votedOnBehalfOf),
    };
  }

  private async queryUserRolesInTx(
    client: DynamicConfigTxClient,
    tenantId: string,
    userId: string,
  ): Promise<ActorApprovalRoles> {
    const membership = await client.tenantMembership.findFirst({
      where: {
        tenantId,
        userId,
        status: 'ACTIVE',
      },
      include: {
        userRoles: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!membership || !Array.isArray(membership.userRoles)) {
      return { roleNames: [], roleIds: [] };
    }

    const roleNames = new Set<string>();
    const roleIds = new Set<string>();

    for (const ur of membership.userRoles as Array<Record<string, unknown>>) {
      if (ur.roleId != null) {
        roleIds.add(String(ur.roleId));
      }
      const roleObj = ur.role as Record<string, unknown> | undefined;
      if (roleObj?.roleName != null) {
        roleNames.add(String(roleObj.roleName));
      }
    }

    return {
      roleNames: Array.from(roleNames),
      roleIds: Array.from(roleIds),
    };
  }

  private async persistWorkflowDecisionInTx(
    client: DynamicConfigTxClient,
    existingInstance: ApprovalWorkflowInstanceRecord | null,
    input: RecordWorkflowDecisionInput,
  ): Promise<RecordWorkflowDecisionResult> {
    const isTerminal =
      input.nextDecision === 'APPROVED' ||
      input.nextDecision === 'REJECTED' ||
      input.nextDecision === 'CANCELLED' ||
      input.nextDecision === 'INVALIDATED';

    // Respect PostgreSQL chk_approval_four_eyes (approver_id IS NULL OR requester_id <> approver_id)
    // when the requester cancels their own workflow or triggers stale-version invalidation.
    const isRequesterSelfNonApproval =
      existingInstance !== null &&
      existingInstance.requesterId.trim().toLowerCase() ===
        input.actorUserId.trim().toLowerCase() &&
      (input.nextDecision === 'CANCELLED' ||
        input.nextDecision === 'INVALIDATED');

    const resolvedApproverId = isRequesterSelfNonApproval
      ? (existingInstance?.approverId ?? null)
      : input.actorUserId;

    const updatedRow = await client.approvalWorkflowInstance.update({
      where: { workflowId: input.workflowId, tenantId: input.tenantId },
      data: {
        approverId: resolvedApproverId,
        delegatedFromId: input.onBehalfOfId ?? null,
        currentStage: input.nextStage,
        decision: input.nextDecision,
        comment: input.comment ?? null,
        decidedAt: isTerminal ? new Date() : null,
      },
    });

    const logRow = await client.approvalActionLog.create({
      data: {
        tenantId: input.tenantId,
        workflowId: input.workflowId,
        stageOrder: input.stageOrder,
        actorUserId: input.actorUserId,
        onBehalfOfId: input.onBehalfOfId ?? null,
        decision: input.actionDecision,
        channel: input.channel ?? 'WEB',
        comment: input.comment ?? null,
        wormAuditId: input.wormAuditId ?? null,
      },
    });

    return {
      instance: this.mapWorkflowInstance(updatedRow),
      actionLog: this.mapActionLog(logRow),
    };
  }

  private indexChangeRequestsBySnapshot(
    rows: Record<string, unknown>[],
  ): Map<string, { changeRequestId: string; entityType: string }> {
    const map = new Map<
      string,
      { changeRequestId: string; entityType: string }
    >();
    for (const row of rows) {
      const crId = String(row.changeRequestId);
      const entityType = String(row.entityType);
      const impact = row.impactJson;
      if (impact && typeof impact === 'object' && !Array.isArray(impact)) {
        const snapId = (impact as Record<string, unknown>).snapshotId;
        if (typeof snapId === 'string' && !map.has(snapId)) {
          map.set(snapId, { changeRequestId: crId, entityType });
        }
      }
      if (typeof row.entityId === 'string' && !map.has(row.entityId)) {
        map.set(row.entityId, { changeRequestId: crId, entityType });
      }
    }
    return map;
  }

  private mapCustomFieldDefinition(
    row: Record<string, unknown>,
  ): CustomFieldDefinitionRecord {
    return {
      fieldDefId: String(row.fieldDefId),
      tenantId: String(row.tenantId),
      entityType: String(row.entityType),
      fieldKey: String(row.fieldKey),
      labelEn: String(row.labelEn),
      labelKh: String(row.labelKh),
      dataType: String(row.dataType) as CustomFieldDataType,
      validationJson:
        (row.validationJson as CustomFieldValidationRules | null) ?? null,
      sensitivity: String(row.sensitivity) as SensitivityTier,
      version: Number(row.version),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date(String(row.createdAt)),
    };
  }

  private mapApprovalPolicy(row: Record<string, unknown>): ApprovalPolicyRecord {
    return {
      policyId: String(row.policyId),
      tenantId: String(row.tenantId),
      actionKey: String(row.actionKey),
      requireApproval: Boolean(row.requireApproval),
      allowTelegramTap: Boolean(row.allowTelegramTap),
      requireStepUpMfa: Boolean(row.requireStepUpMfa),
      conditionsJson:
        (row.conditionsJson as Record<string, unknown> | null) ?? null,
      priority: Number(row.priority),
      validFrom:
        row.validFrom instanceof Date
          ? row.validFrom
          : new Date(String(row.validFrom)),
      validTo:
        row.validTo == null
          ? null
          : row.validTo instanceof Date
            ? row.validTo
            : new Date(String(row.validTo)),
      version: Number(row.version),
    };
  }

  private mapApprovalStage(row: Record<string, unknown>): ApprovalStageRecord {
    return {
      stageId: String(row.stageId),
      tenantId: String(row.tenantId),
      policyId: String(row.policyId),
      stageOrder: Number(row.stageOrder),
      mode: String(row.mode) as StageModeValue,
      quorum: Number(row.quorum),
      approverType: String(row.approverType),
      approverRef: String(row.approverRef),
      slaHours: Number(row.slaHours),
      escalateToRef:
        row.escalateToRef == null ? null : String(row.escalateToRef),
      allowInlineEdit: Boolean(row.allowInlineEdit),
    };
  }

  private mapApprovalDelegation(
    row: Record<string, unknown>,
  ): ApprovalDelegationRecord {
    return {
      delegationId: String(row.delegationId),
      tenantId: String(row.tenantId),
      fromUserId: String(row.fromUserId),
      toUserId: String(row.toUserId),
      actionKeys: Array.isArray(row.actionKeys)
        ? row.actionKeys.map((value) => String(value))
        : [],
      validFrom:
        row.validFrom instanceof Date
          ? row.validFrom
          : new Date(String(row.validFrom)),
      validTo:
        row.validTo instanceof Date
          ? row.validTo
          : new Date(String(row.validTo)),
      isActive: Boolean(row.isActive),
    };
  }

  private mapWorkflowInstance(
    row: Record<string, unknown>,
  ): ApprovalWorkflowInstanceRecord {
    return {
      workflowId: String(row.workflowId),
      tenantId: String(row.tenantId),
      snapshotId: row.snapshotId == null ? null : String(row.snapshotId),
      changeRequestId:
        row.changeRequestId == null ? null : String(row.changeRequestId),
      requesterId: String(row.requesterId),
      approverId: row.approverId == null ? null : String(row.approverId),
      delegatedFromId:
        row.delegatedFromId == null ? null : String(row.delegatedFromId),
      targetEntityType: String(row.targetEntityType),
      targetEntityId: String(row.targetEntityId),
      targetVersion: Number(row.targetVersion),
      payloadHash: String(row.payloadHash ?? '').trim(),
      currentStage: Number(row.currentStage),
      totalStages: Number(row.totalStages),
      stepsSnapshot:
        (row.stepsSnapshot as Record<string, unknown> | null) ?? null,
      decision: String(row.decision) as ApprovalDecisionValue,
      dueAt:
        row.dueAt == null
          ? null
          : row.dueAt instanceof Date
            ? row.dueAt
            : new Date(String(row.dueAt)),
      escalateAt:
        row.escalateAt == null
          ? null
          : row.escalateAt instanceof Date
            ? row.escalateAt
            : new Date(String(row.escalateAt)),
      decidedAt:
        row.decidedAt == null
          ? null
          : row.decidedAt instanceof Date
            ? row.decidedAt
            : new Date(String(row.decidedAt)),
      comment: row.comment == null ? null : String(row.comment),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date(String(row.createdAt)),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt
          : new Date(String(row.updatedAt)),
    };
  }

  private mapActionLog(row: Record<string, unknown>): ApprovalActionLogRecord {
    return {
      actionLogId: String(row.actionLogId),
      tenantId: String(row.tenantId),
      workflowId: String(row.workflowId),
      stageOrder: Number(row.stageOrder),
      actorUserId: String(row.actorUserId),
      onBehalfOfId:
        row.onBehalfOfId == null ? null : String(row.onBehalfOfId),
      decision: String(row.decision) as ApprovalDecisionValue,
      channel: String(row.channel),
      comment: row.comment == null ? null : String(row.comment),
      wormAuditId: row.wormAuditId == null ? null : String(row.wormAuditId),
      decidedAt:
        row.decidedAt instanceof Date
          ? row.decidedAt
          : new Date(String(row.decidedAt)),
    };
  }

  private mapChangeRequest(row: Record<string, unknown>): ChangeRequestRecord {
    return {
      changeRequestId: String(row.changeRequestId),
      tenantId: String(row.tenantId),
      entityType: String(row.entityType),
      entityId: row.entityId == null ? null : String(row.entityId),
      baseVersion: Number(row.baseVersion),
      proposedJson: (row.proposedJson as Record<string, unknown>) ?? {},
      diffJson: Array.isArray(row.diffJson) ? row.diffJson : [],
      impactJson: (row.impactJson as Record<string, unknown> | null) ?? null,
      summaryEn: String(row.summaryEn),
      summaryKh: String(row.summaryKh),
      effectiveFrom:
        row.effectiveFrom instanceof Date
          ? row.effectiveFrom
          : new Date(String(row.effectiveFrom)),
      revertOfId: row.revertOfId == null ? null : String(row.revertOfId),
      status: String(row.status) as ChangeRequestRecord['status'],
      workflowId: row.workflowId == null ? null : String(row.workflowId),
      requestedById: String(row.requestedById),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date(String(row.createdAt)),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt
          : new Date(String(row.updatedAt)),
    };
  }

  private mapRuleSnapshot(
    row: Record<string, unknown>,
    linkedCr?: { changeRequestId: string; entityType: string },
  ): RuleSnapshotRecord {
    const moduleKey = String(row.moduleKey) as RuleSnapshotRecord['moduleKey'];
    const entityType =
      linkedCr?.entityType ??
      (typeof row.entityType === 'string' && row.entityType.trim()
        ? row.entityType
        : (MODULE_DEFAULT_ENTITY_TYPE[moduleKey] ?? 'rule_snapshot'));

    return {
      snapshotId: String(row.snapshotId),
      tenantId: String(row.tenantId),
      moduleKey,
      entityType,
      versionTag: String(row.versionTag),
      rulePayload: (row.rulePayload as Record<string, unknown>) ?? {},
      validFrom:
        row.validFrom instanceof Date
          ? row.validFrom
          : new Date(String(row.validFrom)),
      validTo:
        row.validTo == null
          ? null
          : row.validTo instanceof Date
            ? row.validTo
            : new Date(String(row.validTo)),
      frozenHash: String(row.frozenHash).trim(),
      isStatutoryOverride: Boolean(row.isStatutoryOverride),
      status: String(row.status),
      supersedesId: row.supersedesId == null ? null : String(row.supersedesId),
      revertOfId: row.revertOfId == null ? null : String(row.revertOfId),
      sandboxDiffJson: Array.isArray(row.sandboxDiffJson)
        ? row.sandboxDiffJson
        : null,
      version: Number(row.version),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date(String(row.createdAt)),
      createdByUserId:
        row.createdByUserId == null ? null : String(row.createdByUserId),
      approvedByUserId:
        row.approvedByUserId == null ? null : String(row.approvedByUserId),
      approvalWorkflowId:
        row.approvalWorkflowId == null ? null : String(row.approvalWorkflowId),
      changeRequestId: linkedCr?.changeRequestId ?? null,
    };
  }

  private mapWormAuditEntry(
    row: Record<string, unknown>,
  ): WormAuditEntryRecord {
    return {
      auditId: String(row.auditId),
      tenantId: String(row.tenantId),
      tenantSeq: String(row.tenantSeq ?? '0'),
      actorUserId: String(row.actorUserId),
      actorKind: String(row.actorKind),
      snapshotId: row.snapshotId == null ? null : String(row.snapshotId),
      changeRequestId:
        row.changeRequestId == null ? null : String(row.changeRequestId),
      workflowId: row.workflowId == null ? null : String(row.workflowId),
      action: String(row.action),
      entityType: String(row.entityType),
      entityId: row.entityId == null ? null : String(row.entityId),
      isStatutoryOverride: Boolean(row.isStatutoryOverride),
      summaryEn: row.summaryEn == null ? null : String(row.summaryEn),
      summaryKh: row.summaryKh == null ? null : String(row.summaryKh),
      beforeAfterJson: (row.beforeAfterJson as Record<string, unknown>) ?? {},
      prevHash: String(row.prevHash ?? '').trim(),
      rowHash: String(row.rowHash ?? '').trim(),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date(String(row.createdAt)),
    };
  }

  private mapSavedFilterView(
    row: Record<string, unknown>,
  ): SavedFilterViewRecord {
    return {
      viewId: String(row.viewId),
      tenantId: String(row.tenantId),
      ownerUserId: String(row.ownerUserId),
      entityKey: String(row.entityKey),
      nameEn: String(row.nameEn),
      nameKh: String(row.nameKh),
      queryJson: (row.queryJson as Record<string, unknown>) ?? {},
      columnsJson:
        (row.columnsJson as Record<string, unknown> | unknown[] | null) ?? null,
      isShared: Boolean(row.isShared),
      isDefault: Boolean(row.isDefault),
      createdAt:
        row.createdAt instanceof Date
          ? row.createdAt
          : new Date(String(row.createdAt)),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt
          : new Date(String(row.updatedAt)),
    };
  }

  private mapFeatureFlag(row: Record<string, unknown>): FeatureFlagRecord {
    return {
      flagId: String(row.flagId),
      tenantId: String(row.tenantId),
      branchId: row.branchId == null ? null : String(row.branchId),
      flagKey: String(row.flagKey),
      enabled: Boolean(row.enabled),
      configJson: (row.configJson as Record<string, unknown> | null) ?? null,
      description: row.description == null ? null : String(row.description),
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt
          : new Date(String(row.updatedAt)),
    };
  }

  private mapRoleLayoutPreference(
    row: Record<string, unknown>,
  ): RoleLayoutPreferenceRecord {
    return {
      layoutId: String(row.layoutId),
      tenantId: String(row.tenantId),
      roleId: row.roleId == null ? null : String(row.roleId),
      userId: row.userId == null ? null : String(row.userId),
      surface: String(row.surface) as LayoutSurface,
      layoutJson: (row.layoutJson as Record<string, unknown>) ?? {},
      updatedAt:
        row.updatedAt instanceof Date
          ? row.updatedAt
          : new Date(String(row.updatedAt)),
    };
  }
}
