import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  AllowedReportEntity,
  AppendWormAuditEntryInput,
  ApprovalDelegationRecord,
  ApprovalPolicyRecord,
  ApprovalStageRecord,
  ChangeRequestRecord,
  CustomFieldDataType,
  CustomFieldDefinitionRecord,
  CustomFieldValidationRules,
  IDynamicConfigRepository,
  ReadOnlyReportQueryInput,
  ReadOnlyReportQueryResult,
  RuleSnapshotRecord,
  SaveCustomFieldDefinitionInput,
  SaveSnapshotAndDiffInput,
  SaveSnapshotAndDiffResult,
  SensitivityTier,
  StageModeValue,
  WorkflowDagRecord,
  WormAuditEntryRecord,
} from '../interfaces/dynamic-config.repository.interface';

interface PrismaDelegate {
  findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  findFirst(args: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  create(args: Record<string, unknown>): Promise<Record<string, unknown>>;
  upsert(args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

interface DynamicConfigTxClient {
  customFieldDefinition: PrismaDelegate;
  approvalPolicy: PrismaDelegate;
  approvalStage: PrismaDelegate;
  approvalDelegation: PrismaDelegate;
  changeRequest: PrismaDelegate;
  knowledgeRuleSnapshot: PrismaDelegate;
  wormAuditLog: PrismaDelegate;
  employee: PrismaDelegate;
  attendancePunch: PrismaDelegate;
  dailyAttendanceSummary: PrismaDelegate;
  leaveRequest: PrismaDelegate;
  payrollCycle: PrismaDelegate;
}

const REPORT_ENTITY_TO_DELEGATE: Record<
  AllowedReportEntity,
  keyof DynamicConfigTxClient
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
      frozenHash: String(row.frozenHash),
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
      prevHash: String(row.prevHash ?? ''),
      rowHash: String(row.rowHash ?? ''),
      createdAt: row.createdAt instanceof Date ? row.createdAt : new Date(String(row.createdAt)),
    };
  }
}
