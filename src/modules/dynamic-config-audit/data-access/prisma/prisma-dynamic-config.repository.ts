import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  AllowedReportEntity,
  AppendWormAuditEntryInput,
  ApprovalActionLogRecord,
  ApprovalDecisionValue,
  ApprovalDelegationRecord,
  ApprovalPolicyRecord,
  ApprovalStageRecord,
  ApprovalWorkflowInstanceRecord,
  ChangeRequestRecord,
  CreateWorkflowInstanceInput,
  CustomFieldDataType,
  CustomFieldDefinitionRecord,
  CustomFieldValidationRules,
  IDynamicConfigRepository,
  ListWormAuditLogsQuery,
  PaginatedWormAuditLogsResult,
  ReadOnlyReportQueryInput,
  ReadOnlyReportQueryResult,
  RecordWorkflowDecisionInput,
  RecordWorkflowDecisionResult,
  RuleModuleKeyValue,
  RuleSnapshotRecord,
  SaveCustomFieldDefinitionInput,
  SaveSnapshotAndDiffInput,
  SaveSnapshotAndDiffResult,
  SensitivityTier,
  StageModeValue,
  UpdateCustomFieldDefinitionInput,
  UpsertWorkflowPolicyInput,
  WorkflowDagRecord,
  WormAuditEntryRecord,
  WormChainDbVerificationRow,
} from '../interfaces/dynamic-config.repository.interface';

interface PrismaDelegate {
  findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  findFirst(args: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  update(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  upsert(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  deleteMany(args: Record<string, unknown>): Promise<{ count: number }>;
  count(args: Record<string, unknown>): Promise<number>;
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
  employee: PrismaDelegate;
  attendancePunch: PrismaDelegate;
  dailyAttendanceSummary: PrismaDelegate;
  leaveRequest: PrismaDelegate;
  payrollCycle: PrismaDelegate;
  $queryRaw<T = unknown>(
    query: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
}

const REPORT_ENTITY_TO_DELEGATE: Record<
  AllowedReportEntity,
  Exclude<keyof DynamicConfigTxClient, '$queryRaw'>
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

@Injectable()
export class PrismaDynamicConfigRepository implements IDynamicConfigRepository {
  constructor(private readonly prisma: TenantPrismaService) {}

  async listCustomFieldDefinitions(
    tenantId: string,
    entityType?: string,
  ): Promise<CustomFieldDefinitionRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.customFieldDefinition.findMany({
        where: {
          tenantId,
          ...(entityType ? { entityType } : {}),
        },
        orderBy: [{ entityType: 'asc' }, { fieldKey: 'asc' }],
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
        where: { fieldDefId: input.fieldDefId },
        data,
      });
      return this.mapCustomFieldDefinition(row);
    }, input.tenantId);
  }

  async findWorkflowDag(
    actionKey: string,
    tenantId?: string,
  ): Promise<WorkflowDagRecord | null> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const now = new Date();

      const policyRow = await client.approvalPolicy.findFirst({
        where: {
          ...(tenantId ? { tenantId } : {}),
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
          where: { policyId: String(existing.policyId) },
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
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.approvalWorkflowInstance.findMany({
        where: {
          tenantId,
          decision: 'PENDING',
        },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((row) => this.mapWorkflowInstance(row));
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
      return client.approvalActionLog.count({
        where: {
          tenantId,
          workflowId,
          stageOrder,
          decision: 'APPROVED',
        },
      });
    }, tenantId);
  }

  async recordWorkflowDecision(
    input: RecordWorkflowDecisionInput,
  ): Promise<RecordWorkflowDecisionResult> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const isTerminal =
        input.nextDecision === 'APPROVED' ||
        input.nextDecision === 'REJECTED' ||
        input.nextDecision === 'CANCELLED' ||
        input.nextDecision === 'INVALIDATED';

      const updatedRow = await client.approvalWorkflowInstance.update({
        where: { workflowId: input.workflowId },
        data: {
          approverId: input.actorUserId,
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
    }, input.tenantId);
  }

  async listSnapshots(
    tenantId: string,
    moduleKey?: RuleModuleKeyValue,
  ): Promise<RuleSnapshotRecord[]> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const rows = await client.knowledgeRuleSnapshot.findMany({
        where: {
          tenantId,
          ...(moduleKey ? { moduleKey } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((row) => this.mapRuleSnapshot(row));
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
      return row ? this.mapRuleSnapshot(row) : null;
    }, tenantId);
  }

  async saveSnapshotAndDiff(
    input: SaveSnapshotAndDiffInput,
  ): Promise<SaveSnapshotAndDiffResult> {
    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;

      const changeRequestRow = await client.changeRequest.create({
        data: {
          tenantId: input.tenantId,
          entityType: input.entityType,
          entityId: input.entityId ?? null,
          baseVersion: input.baseVersion,
          proposedJson: input.proposedJson,
          diffJson: input.diffJson,
          impactJson: input.impactJson ?? null,
          summaryEn: input.summaryEn,
          summaryKh: input.summaryKh,
          effectiveFrom: input.validFrom,
          revertOfId: input.revertOfId ?? null,
          status: input.status,
          requestedById: input.requestedById,
        },
      });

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

      return {
        changeRequest: this.mapChangeRequest(changeRequestRow),
        snapshot: this.mapRuleSnapshot(snapshotRow),
      };
    }, input.tenantId);
  }

  async listWormAuditLogs(
    query: ListWormAuditLogsQuery,
  ): Promise<PaginatedWormAuditLogsResult> {
    const where: Record<string, unknown> = {
      tenantId: query.tenantId,
      ...(query.entityType ? { entityType: query.entityType } : {}),
      ...(query.action ? { action: query.action } : {}),
      ...(query.actorUserId ? { actorUserId: query.actorUserId } : {}),
    };
    const skip = (query.page - 1) * query.limit;

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const [rows, total] = await Promise.all([
        client.wormAuditLog.findMany({
          where,
          orderBy: { tenantSeq: 'desc' },
          take: query.limit,
          skip,
        }),
        client.wormAuditLog.count({ where }),
      ]);

      return {
        items: rows.map((row) => this.mapWormAuditEntry(row)),
        total,
        page: query.page,
        limit: query.limit,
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
      const rows = await client.$queryRaw<
        Array<{
          is_valid: boolean;
          total_rows: bigint | number | string;
          broken_audit_id: string | null;
          reason: string;
        }>
      >`SELECT * FROM verify_worm_audit_chain(${tenantId}::uuid)`;

      const row = rows[0];
      if (!row) {
        return {
          isValid: false,
          totalRows: 0,
          brokenAuditId: null,
          reason: 'verify_worm_audit_chain returned no rows.',
        };
      }

      return {
        isValid: Boolean(row.is_valid),
        totalRows: Number(row.total_rows),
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
    const delegateKey = REPORT_ENTITY_TO_DELEGATE[input.entity];
    const select = input.selectFields.reduce<Record<string, boolean>>(
      (acc, field) => {
        acc[field] = true;
        return acc;
      },
      {},
    );

    return this.prisma.runInTenantTransaction(async (tx: unknown) => {
      const client = tx as DynamicConfigTxClient;
      const delegate = client[delegateKey];
      const rows = await delegate.findMany({
        where: {
          tenantId: input.tenantId,
          ...(input.filters ?? {}),
        },
        select,
        ...(input.orderBy
          ? { orderBy: { [input.orderBy.field]: input.orderBy.direction } }
          : {}),
        take: input.limit,
        skip: input.offset,
      });

      return {
        entity: input.entity,
        rows,
        limit: input.limit,
        offset: input.offset,
        returnedCount: rows.length,
      };
    }, input.tenantId);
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
      validationJson: (row.validationJson as CustomFieldValidationRules | null) ?? null,
      sensitivity: String(row.sensitivity) as SensitivityTier,
      version: Number(row.version),
      createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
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
      conditionsJson: (row.conditionsJson as Record<string, unknown> | null) ?? null,
      priority: Number(row.priority),
      validFrom: row.validFrom instanceof Date ? row.validFrom : new Date(String(row.validFrom)),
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
      escalateToRef: row.escalateToRef == null ? null : String(row.escalateToRef),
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
      validFrom: row.validFrom instanceof Date ? row.validFrom : new Date(String(row.validFrom)),
      validTo: row.validTo instanceof Date ? row.validTo : new Date(String(row.validTo)),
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
      createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
      updatedAt: row.updatedAt instanceof Date ? row.updatedAt : new Date(String(row.updatedAt)),
    };
  }

  private mapRuleSnapshot(row: Record<string, unknown>): RuleSnapshotRecord {
    return {
      snapshotId: String(row.snapshotId),
      tenantId: String(row.tenantId),
      moduleKey: String(row.moduleKey) as RuleSnapshotRecord['moduleKey'],
      versionTag: String(row.versionTag),
      rulePayload: (row.rulePayload as Record<string, unknown>) ?? {},
      validFrom: row.validFrom instanceof Date ? row.validFrom : new Date(String(row.validFrom)),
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
      sandboxDiffJson: Array.isArray(row.sandboxDiffJson) ? row.sandboxDiffJson : null,
      version: Number(row.version),
      createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    };
  }

  private mapWormAuditEntry(row: Record<string, unknown>): WormAuditEntryRecord {
    return {
      auditId: String(row.auditId),
      tenantId: String(row.tenantId),
      tenantSeq: String(row.tenantSeq ?? '0'),
      actorUserId: String(row.actorUserId),
      actorKind: String(row.actorKind),
      snapshotId: row.snapshotId == null ? null : String(row.snapshotId),
      changeRequestId: row.changeRequestId == null ? null : String(row.changeRequestId),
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
      createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    };
  }
}
