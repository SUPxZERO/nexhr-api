import { Injectable, Optional } from '@nestjs/common';
import type { BulkActionResponseDto } from '../../../common/dto/bulk-action.dto';
import type { SpreadsheetFormat } from '../../../common/dto/spreadsheet-io.dto';
import type { KnowledgeSnapshot } from '../../../core/knowledge-prep/knowledge-prep.interfaces';
import type {
  AppendWormAuditEntryInput,
  ApprovalWorkflowInstanceRecord,
  CreateSavedFilterViewInput,
  CreateWorkflowInstanceInput,
  CustomFieldDefinitionRecord,
  ExportWormAuditLogsQuery,
  FeatureFlagRecord,
  LayoutSurface,
  ListFilterSortQuery,
  ListWormAuditLogsQuery,
  PaginatedWormAuditLogsResult,
  ReadOnlyReportQueryInput,
  ReadOnlyReportQueryResult,
  ReportScopeContext,
  RoleLayoutPreferenceRecord,
  RuleModuleKeyValue,
  RuleSnapshotRecord,
  SaveCustomFieldDefinitionInput,
  SavedFilterViewRecord,
  UpdateCustomFieldDefinitionInput,
  UpdateSavedFilterViewInput,
  UpsertFeatureFlagInput,
  UpsertWorkflowPolicyInput,
  WorkflowDagRecord,
  WormAuditEntryRecord,
} from '../data-access/interfaces/dynamic-config.repository.interface';
import {
  ApprovalWorkflowDagService,
  type BulkDecideApprovalsInput,
  type DecideApprovalInput,
  type DecideApprovalResult,
  type EvaluateStageTransitionInput,
  type StageTransitionResult,
} from './sub-modules/approval-workflow-dag.service';
import {
  JsonbZodCustomFieldsService,
  type CustomFieldValidationDefinitionInput,
  type CustomFieldValidationResult,
  type CustomFieldsSpreadsheetExportResult,
} from './sub-modules/jsonb-zod-custom-fields.service';
import {
  MetaConfigService,
  type MergedLayoutPreferenceResult,
  type ResetLayoutInput,
  type ResetLayoutResult,
  type UpsertLayoutInput,
} from './sub-modules/meta-config.service';
import {
  SandboxRollbackGovernanceService,
  type PrepareRollbackInput,
  type RunSandboxDraftInput,
  type SandboxPreviewResult,
  type SnapshotCsvExportResult,
  type SnapshotSpreadsheetExportResult,
} from './sub-modules/sandbox-rollback-governance.service';
import {
  WormAuditReportBuilderService,
  type ChainVerificationResult,
  type ReportCsvExportResult,
  type WormAuditLogsCsvExportResult,
  type WormAuditLogsSpreadsheetExportResult,
} from './sub-modules/worm-audit-report-builder.service';

@Injectable()
export class DynamicConfigAuditService {
  constructor(
    private readonly customFieldsService: JsonbZodCustomFieldsService,
    private readonly workflowDagService: ApprovalWorkflowDagService,
    private readonly sandboxService: SandboxRollbackGovernanceService,
    private readonly wormReportService: WormAuditReportBuilderService,
    @Optional()
    private readonly metaConfigService?: MetaConfigService,
  ) {}

  listCustomFields(
    tenantId: string,
    entityType?: string,
    options?: ListFilterSortQuery,
  ): Promise<CustomFieldDefinitionRecord[]> {
    return this.customFieldsService.listCustomFields(
      tenantId,
      entityType,
      options,
    );
  }

  exportCustomFields(
    tenantId: string,
    entityType?: string,
    options?: Omit<ListFilterSortQuery, 'limit'>,
    format: SpreadsheetFormat = 'xlsx',
  ): Promise<CustomFieldsSpreadsheetExportResult> {
    return this.customFieldsService.exportCustomFields(
      tenantId,
      entityType,
      options,
      format,
    );
  }

  exportCustomFieldsCsv(
    tenantId: string,
    entityType?: string,
    options?: Omit<ListFilterSortQuery, 'limit'>,
  ): Promise<string> {
    return this.customFieldsService.exportCustomFieldsCsv(
      tenantId,
      entityType,
      options,
    );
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
    options?: ListFilterSortQuery,
    scopeContext?: ReportScopeContext,
  ): Promise<ApprovalWorkflowInstanceRecord[]> {
    return this.workflowDagService.listPendingApprovals(
      tenantId,
      options,
      scopeContext,
    );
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

  bulkDecideApprovals(
    input: BulkDecideApprovalsInput,
  ): Promise<BulkActionResponseDto> {
    return this.workflowDagService.bulkDecideApprovals(input);
  }

  listSnapshots(
    tenantId: string,
    moduleKey?: RuleModuleKeyValue,
    options?: ListFilterSortQuery,
  ): Promise<RuleSnapshotRecord[]> {
    return this.sandboxService.listSnapshots(tenantId, moduleKey, options);
  }

  exportSnapshot(
    tenantId: string,
    snapshotId: string,
    format: SpreadsheetFormat = 'xlsx',
  ): Promise<SnapshotSpreadsheetExportResult> {
    return this.sandboxService.exportSnapshot(tenantId, snapshotId, format);
  }

  exportSnapshotCsv(
    tenantId: string,
    snapshotId: string,
  ): Promise<SnapshotCsvExportResult> {
    return this.sandboxService.exportSnapshotCsv(tenantId, snapshotId);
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

  exportWormAuditLogs(
    query: Omit<ExportWormAuditLogsQuery, 'maxRows'>,
    format: SpreadsheetFormat = 'xlsx',
  ): Promise<WormAuditLogsSpreadsheetExportResult> {
    return this.wormReportService.exportWormAuditLogs(query, format);
  }

  exportWormAuditLogsCsv(
    query: Omit<ExportWormAuditLogsQuery, 'maxRows'>,
  ): Promise<WormAuditLogsCsvExportResult> {
    return this.wormReportService.exportWormAuditLogsCsv(query);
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

  exportReport(
    input: ReadOnlyReportQueryInput,
    format: SpreadsheetFormat = 'xlsx',
  ): Promise<ReportCsvExportResult> {
    return this.wormReportService.exportReport(input, format);
  }

  exportReportCsv(
    input: ReadOnlyReportQueryInput,
  ): Promise<ReportCsvExportResult> {
    return this.wormReportService.exportReportCsv(input);
  }

  listSavedViews(
    tenantId: string,
    userId: string,
    entityKey?: string,
  ): Promise<SavedFilterViewRecord[]> {
    return this.requireMetaConfig().listSavedViews(tenantId, userId, entityKey);
  }

  createSavedView(
    input: CreateSavedFilterViewInput,
  ): Promise<SavedFilterViewRecord> {
    return this.requireMetaConfig().createSavedView(input);
  }

  updateSavedView(
    input: UpdateSavedFilterViewInput,
    actorUserId: string,
    actorRoleKeys: string[] = [],
  ): Promise<SavedFilterViewRecord> {
    return this.requireMetaConfig().updateSavedView(
      input,
      actorUserId,
      actorRoleKeys,
    );
  }

  deleteSavedView(
    tenantId: string,
    viewId: string,
    actorUserId: string,
    actorRoleKeys: string[] = [],
  ): Promise<{ deleted: true; viewId: string }> {
    return this.requireMetaConfig().deleteSavedView(
      tenantId,
      viewId,
      actorUserId,
      actorRoleKeys,
    );
  }

  listFeatureFlags(
    tenantId: string,
    branchId?: string,
  ): Promise<FeatureFlagRecord[]> {
    return this.requireMetaConfig().listFeatureFlags(tenantId, branchId);
  }

  upsertFeatureFlag(input: UpsertFeatureFlagInput): Promise<FeatureFlagRecord> {
    return this.requireMetaConfig().upsertFeatureFlag(input);
  }

  getLayoutPreference(
    tenantId: string,
    surface: LayoutSurface,
    userId: string,
  ): Promise<MergedLayoutPreferenceResult> {
    return this.requireMetaConfig().getLayoutPreference(
      tenantId,
      surface,
      userId,
    );
  }

  upsertLayoutPreference(
    input: UpsertLayoutInput,
  ): Promise<RoleLayoutPreferenceRecord> {
    return this.requireMetaConfig().upsertLayoutPreference(input);
  }

  deleteLayoutPreference(input: ResetLayoutInput): Promise<ResetLayoutResult> {
    return this.requireMetaConfig().deleteLayoutPreference(input);
  }

  private requireMetaConfig(): MetaConfigService {
    if (!this.metaConfigService) {
      throw new Error('MetaConfigService is not registered in DI container.');
    }
    return this.metaConfigService;
  }
}
