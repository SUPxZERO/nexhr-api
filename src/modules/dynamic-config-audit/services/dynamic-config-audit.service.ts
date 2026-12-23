import { Injectable } from '@nestjs/common';
import type {
  AppendWormAuditEntryInput,
  CustomFieldDefinitionRecord,
  ReadOnlyReportQueryInput,
  ReadOnlyReportQueryResult,
  SaveCustomFieldDefinitionInput,
  WorkflowDagRecord,
  WormAuditEntryRecord,
} from '../data-access/interfaces/dynamic-config.repository.interface';
import {
  ApprovalWorkflowDagService,
  type EvaluateStageTransitionInput,
  type StageTransitionResult,
} from './sub-modules/approval-workflow-dag.service';
import {
  JsonbZodCustomFieldsService,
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

  registerCustomField(
    input: SaveCustomFieldDefinitionInput,
  ): Promise<CustomFieldDefinitionRecord> {
    return this.customFieldsService.registerCustomField(input);
  }

  validateCustomFieldPayload(
    definitions: CustomFieldDefinitionRecord[],
    payload: Record<string, unknown>,
    cacheKey?: string,
  ): CustomFieldValidationResult {
    return this.customFieldsService.validatePayload(
      definitions,
      payload,
      cacheKey,
    );
  }

  resolveWorkflowDag(
    actionKey: string,
    tenantId?: string,
  ): Promise<WorkflowDagRecord | null> {
    return this.workflowDagService.resolveWorkflowDag(actionKey, tenantId);
  }

  evaluateStageTransition(
    input: EvaluateStageTransitionInput,
  ): Promise<StageTransitionResult> {
    return this.workflowDagService.evaluateStageTransition(input);
  }

  runSandboxAndSaveSnapshot(
    input: RunSandboxDraftInput,
  ): Promise<SandboxPreviewResult> {
    return this.sandboxService.runSandboxAndSaveSnapshot(input);
  }

  prepareRollbackSnapshot(
    input: PrepareRollbackInput,
  ): Promise<SandboxPreviewResult> {
    return this.sandboxService.prepareRollbackSnapshot(input);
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
