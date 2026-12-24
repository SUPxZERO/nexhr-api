import { Injectable } from '@nestjs/common';
import type { KnowledgeSnapshot } from '../../../core/knowledge-prep/knowledge-prep.interfaces';
import type {
  AppendWormAuditEntryInput,
  ApprovalWorkflowInstanceRecord,
  CreateWorkflowInstanceInput,
  CustomFieldDefinitionRecord,
  ListWormAuditLogsQuery,
  PaginatedWormAuditLogsResult,
  ReadOnlyReportQueryInput,
  ReadOnlyReportQueryResult,
  RuleModuleKeyValue,
  RuleSnapshotRecord,
  SaveCustomFieldDefinitionInput,
  UpdateCustomFieldDefinitionInput,
  UpsertWorkflowPolicyInput,
  WorkflowDagRecord,
  WormAuditEntryRecord,
} from '../data-access/interfaces/dynamic-config.repository.interface';
import {
  ApprovalWorkflowDagService,
  type DecideApprovalInput,
  type DecideApprovalResult,
  type EvaluateStageTransitionInput,
  type StageTransitionResult,
} from './sub-modules/approval-workflow-dag.service';
import {
  JsonbZodCustomFieldsService,
  type CustomFieldValidationDefinitionInput,
  type CustomFieldValidationResult,
} from './sub-modules/jsonb-zod-custom-fields.service';
import {
  SandboxRollbackGovernanceService,
  type PrepareRollbackInput,
  type RunSandboxDraftInput,
  type SandboxPreviewResult,
} from './sub-modules/sandbox-rollback-governance.service';
import {
  WormAuditReportBuilderService,
  type ChainVerificationResult,
} from './sub-modules/worm-audit-report-builder.service';

@Injectable()
export class DynamicConfigAuditService {
  constructor(
    private readonly customFieldsService: JsonbZodCustomFieldsService,
    private readonly workflowDagService: ApprovalWorkflowDagService,
    private readonly sandboxService: SandboxRollbackGovernanceService,
    private readonly wormReportService: WormAuditReportBuilderService,
  ) {}

  listCustomFields(
    tenantId: string,
    entityType?: string,
  ): Promise<CustomFieldDefinitionRecord[]> {
    return this.customFieldsService.listCustomFields(tenantId, entityType);
  }

  registerCustomField(
    input: SaveCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    return this.customFieldsService.registerCustomField(input);
  }

  updateCustomField(
    input: UpdateCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    return this.customFieldsService.updateCustomField(input);
  }

  validateCustomFieldPayload(
    tenantId: string,
    definitions: CustomFieldValidationDefinitionInput[],
    payload: Record<string, unknown>,
  ): CustomFieldValidationResult {
    return this.customFieldsService.validatePayload(
      tenantId,
      definitions,
      payload,
    );
  }

  resolveWorkflowDag(
    actionKey: string,
    tenantId?: string,
  ): Promise<WorkflowDagRecord | null> {
    return this.workflowDagService.resolveWorkflowDag(actionKey, tenantId);
  }

  upsertWorkflowPolicy(
    input: UpsertWorkflowPolicyInput,
  ): Promise<WorkflowDagRecord> {
    return this.workflowDagService.upsertWorkflowPolicy(input);
  }

  listPendingApprovals(
    tenantId: string,
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    return this.workflowDagService.listPendingApprovals(tenantId);
  }

  createWorkflowInstance(
    input: CreateWorkflowInstanceInput,
  ): Promise<ApprovalWorkflowInstanceRecord> {
    return this.workflowDagService.createWorkflowInstance(input);
  }

  evaluateStageTransition(
    input: EvaluateStageTransitionInput,
  ): Promise<StageTransitionResult> {
    return this.workflowDagService.evaluateStageTransition(input);
  }

  decideApproval(input: DecideApprovalInput): Promise<DecideApprovalResult> {
    return this.workflowDagService.decideApproval(input);
  }

  listSnapshots(
    tenantId: string,
    moduleKey?: RuleModuleKeyValue,
  ): Promise<RuleSnapshotRecord[]> {
    return this.sandboxService.listSnapshots(tenantId, moduleKey);
  }

  runSandboxAndSaveSnapshot(
    input: RunSandboxDraftInput,
  ): Promise<SandboxPreviewResult> {
    return this.sandboxService.runSandboxAndSaveSnapshot(input);
  }

  freezeSnapshotById(
    tenantId: string,
    snapshotId: string,
    actorUserId: string,
  ): Promise<KnowledgeSnapshot<Record<string, unknown>>> {
    return this.sandboxService.freezeSnapshotById(
      tenantId,
      snapshotId,
      actorUserId,
    );
  }

  prepareRollbackSnapshot(
    input: PrepareRollbackInput,
  ): Promise<SandboxPreviewResult> {
    return this.sandboxService.prepareRollbackSnapshot(input);
  }

  listWormAuditLogs(
    query: ListWormAuditLogsQuery,
  ): Promise<PaginatedWormAuditLogsResult> {
    return this.wormReportService.listAuditLogs(query);
  }

  verifyTenantWormChain(tenantId: string): Promise<ChainVerificationResult> {
    return this.wormReportService.verifyTenantWormChain(tenantId);
  }

  appendWormAuditEntry(
    input: AppendWormAuditEntryInput,
  ): Promise<WormAuditEntryRecord> {
    return this.wormReportService.appendAuditEntry(input);
  }

  verifyWormChainLinks(
    entries: WormAuditEntryRecord[],
  ): ChainVerificationResult {
    return this.wormReportService.verifyChainLinks(entries);
  }

  runReadOnlyReportQuery(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReadOnlyReportQueryResult> {
    return this.wormReportService.runReportQuery(input);
  }
}
