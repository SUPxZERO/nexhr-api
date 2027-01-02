import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import { assertNoPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import {
  ApprovalRegistryService,
  type ActorPiiClearance,
  type ApprovalDecisionMeta,
  type ApprovalDiffItem,
  type ApprovalEntityAdapter,
  type ApprovalReviewContext,
  type ApprovalReviewMetric,
  type ApprovalWorkflowRef,
  type BeforeSnapshotResult,
  type MutationExecutionContext,
  type MutationExecutionResult,
  type MutationExecutor,
} from '../../../../core/approvals';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type CustomFieldDataType,
  type CustomFieldDefinitionRecord,
  type CustomFieldValidationRules,
  type IDynamicConfigRepository,
  type RuleSnapshotRecord,
  type SensitivityTier,
} from '../../data-access/interfaces/dynamic-config.repository.interface';
import {
  JsonbZodCustomFieldsService,
  assertSafeEntityType,
  assertSafeFieldKey,
  assertSafeRegexPattern,
  normalizeCustomFieldValidationRules,
} from './jsonb-zod-custom-fields.service';

const VALID_CUSTOM_FIELD_TYPES = new Set<CustomFieldDataType>([
  'STRING',
  'NUMBER',
  'BOOLEAN',
  'DATE',
  'ENUM',
  'ARRAY',
]);
const VALID_SENSITIVITY_TIERS = new Set<SensitivityTier>(['Basic', 'Personal', 'Sensitive']);

function mapSandboxMicrodiffToItems(rawDiff: unknown): readonly ApprovalDiffItem[] {
  if (!Array.isArray(rawDiff)) return [];
  const items: ApprovalDiffItem[] = [];
  for (const entry of rawDiff) {
    if (!entry || typeof entry !== 'object') continue;
    const d = entry as { type?: string; path?: Array<string | number>; oldValue?: unknown; value?: unknown };
    const field = Array.isArray(d.path) ? d.path.map((p) => String(p)).join('.') : 'root';
    items.push({
      field: field || 'root',
      before: d.type === 'CREATE' ? null : (d.oldValue ?? null),
      after: d.type === 'REMOVE' ? null : (d.value ?? null),
    });
  }
  return items;
}

/**
 * Pattern A Native Adapter (`config.snapshots.freeze`) and Pattern B
 * Maker-Checker `MutationExecutor`s (`config.custom-fields.write` covering both
 * create & update, and `config.feature-flags.update`).
 */
@Injectable()
export class ConfigApprovalAdaptersService implements OnModuleInit {
  readonly snapshotFreezeAdapter: ApprovalEntityAdapter<ApprovalReviewContext>;
  readonly customFieldWriteExecutor: MutationExecutor<Record<string, unknown>>;
  readonly featureFlagUpdateExecutor: MutationExecutor<Record<string, unknown>>;

  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
    private readonly customFieldsService: JsonbZodCustomFieldsService,
    @Optional()
    private readonly approvalRegistry?: ApprovalRegistryService,
  ) {
    this.snapshotFreezeAdapter = {
      entityType: 'KnowledgeRuleSnapshot',
      actionIds: ['config.snapshots.freeze'],
      loadReviewContext: (uow, tenantId, entityId, actorClearance) =>
        this.loadSnapshotReviewContext(uow, tenantId, entityId, actorClearance),
      onFinalApproved: (uow, wf, decisionMeta) =>
        this.onSnapshotFreezeApproved(uow, wf, decisionMeta),
      onRejected: (uow, wf, decisionMeta) =>
        this.onSnapshotFreezeRejected(uow, wf, decisionMeta),
    };
    this.customFieldWriteExecutor = {
      actionId: 'config.custom-fields.write',
      entityType: 'CustomFieldDefinition',
      loadBeforeSnapshot: (uow, tenantId, entityId) =>
        this.loadCustomFieldBeforeSnapshot(uow, tenantId, entityId),
      execute: (uow, tenantId, ctx) =>
        this.executeCustomFieldWrite(uow, tenantId, ctx),
    };
    this.featureFlagUpdateExecutor = {
      actionId: 'config.feature-flags.update',
      entityType: 'FeatureFlag',
      loadBeforeSnapshot: (uow, tenantId, entityId) =>
        this.loadFeatureFlagBeforeSnapshot(uow, tenantId, entityId),
      execute: (uow, tenantId, ctx) =>
        this.executeFeatureFlagUpdate(uow, tenantId, ctx),
    };
  }

  onModuleInit(): void {
    this.approvalRegistry?.registerEntityAdapter(this.snapshotFreezeAdapter);
    this.approvalRegistry?.registerMutationExecutor(this.customFieldWriteExecutor);
    this.approvalRegistry?.registerMutationExecutor(this.featureFlagUpdateExecutor);
  }

  async loadSnapshotReviewContext(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string,
    _actorClearance: ActorPiiClearance,
  ): Promise<ApprovalReviewContext> {
    const snapshot = await this.loadSnapshot(uow, tenantId, entityId);
    if (!snapshot) {
      throw new NotFoundException(`Snapshot "${entityId}" not found.`);
    }

    const diffItems = mapSandboxMicrodiffToItems(snapshot.sandboxDiffJson);
    const warnings: string[] = [];
    if (snapshot.isStatutoryOverride) {
      warnings.push(
        'STATUTORY OVERRIDE: This policy snapshot overrides Cambodian Labor Law / NSSF / GDT defaults. Verify legal justification before publishing.',
      );
    }
    if (snapshot.revertOfId) {
      warnings.push(`Forward-only rollback restoring snapshot ${snapshot.revertOfId}.`);
    }
    if (snapshot.status === 'PUBLISHED' || snapshot.status === 'FROZEN') {
      warnings.push(`Snapshot is already published (${snapshot.status}).`);
    }

    const validFromIso = snapshot.validFrom.toISOString().slice(0, 10);
    const metrics: ApprovalReviewMetric[] = [
      { labelEn: 'Policy Module', labelKh: 'ផ្នែកគោលនយោបាយ', value: snapshot.moduleKey, tone: 'info' },
      { labelEn: 'Version Tag', labelKh: 'ស្លាកកំណែ', value: `${snapshot.versionTag} (v${snapshot.version})`, tone: 'neutral' },
      { labelEn: 'Effective From', labelKh: 'មានប្រសិទ្ធភាពចាប់ពី', value: validFromIso, tone: 'neutral' },
      { labelEn: 'Changed Rule Entries', labelKh: 'ចំនួនចំណុចផ្លាស់ប្ដូរ', value: `${diffItems.length} changes`, tone: diffItems.length > 0 ? 'info' : 'warning' },
      { labelEn: 'Statutory Override', labelKh: 'ការកែសម្រួលលើសច្បាប់លំនាំដើម', value: snapshot.isStatutoryOverride ? 'Yes (High Risk)' : 'No', tone: snapshot.isStatutoryOverride ? 'danger' : 'success' },
    ];

    return {
      titleEn: `Publish Policy Snapshot — ${snapshot.moduleKey} (${snapshot.versionTag})`,
      titleKh: `ដាក់ឱ្យប្រើកំណែគោលនយោបាយ — ${snapshot.moduleKey} (${snapshot.versionTag})`,
      summaryEn: `Freeze and publish ${snapshot.moduleKey} policy snapshot "${snapshot.versionTag}" effective ${validFromIso} (${diffItems.length} diff entries).`,
      summaryKh: `ចាក់សោ និងដាក់ឱ្យប្រើគោលនយោបាយ ${snapshot.moduleKey} កំណែ "${snapshot.versionTag}" ចាប់ពីថ្ងៃ ${validFromIso} (${diffItems.length} ចំណុចផ្លាស់ប្ដូរ)។`,
      metrics,
      warnings,
      beforeAfterDiff: diffItems,
      deepLinkPath: '/settings?tab=sandbox',
    };
  }

  async onSnapshotFreezeApproved(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown>> {
    if (typeof this.repository.freezeSnapshotInUow !== 'function') {
      throw new BadRequestException('Dynamic config repository does not support freezeSnapshotInUow.');
    }
    const frozen = await this.repository.freezeSnapshotInUow(uow, {
      tenantId: wf.tenantId,
      snapshotId: wf.targetEntityId,
      actorUserId: decisionMeta.actorUserId,
      workflowId: wf.workflowId,
      changeRequestId: wf.changeRequestId ?? null,
    });
    return { ...frozen };
  }

  async onSnapshotFreezeRejected(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown>> {
    if (typeof this.repository.rejectSnapshotInUow === 'function') {
      await this.repository.rejectSnapshotInUow(uow, {
        tenantId: wf.tenantId,
        snapshotId: wf.targetEntityId,
        actorUserId: decisionMeta.actorUserId,
        workflowId: wf.workflowId,
        changeRequestId: wf.changeRequestId ?? null,
        comment: decisionMeta.comment ?? null,
      });
    }
    return { snapshotId: wf.targetEntityId, decision: 'REJECTED' };
  }

  async loadCustomFieldBeforeSnapshot(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string | null,
  ): Promise<BeforeSnapshotResult> {
    if (!entityId) return { version: 1, snapshot: null };
    const existing = await this.loadCustomField(uow, tenantId, entityId);
    if (!existing) return { version: 1, snapshot: null };
    return {
      version: existing.version,
      snapshot: {
        fieldDefId: existing.fieldDefId,
        entityType: existing.entityType,
        fieldKey: existing.fieldKey,
        labelEn: existing.labelEn,
        labelKh: existing.labelKh,
        dataType: existing.dataType,
        validationJson: existing.validationJson,
        sensitivity: existing.sensitivity,
        version: existing.version,
      },
    };
  }

  async executeCustomFieldWrite(
    uow: UnitOfWork,
    tenantId: string,
    ctx: MutationExecutionContext<Record<string, unknown>>,
  ): Promise<MutationExecutionResult> {
    const payload = ctx.payload ?? {};
    assertNoPrototypePollution(payload, 'customFieldPayload');

    const normalizedValidation = normalizeCustomFieldValidationRules(
      payload.validationJson as CustomFieldValidationRules | null | undefined,
    );
    if (normalizedValidation?.pattern) {
      assertSafeRegexPattern(normalizedValidation.pattern);
    }

    const rawSensitivity = payload.sensitivity as SensitivityTier | undefined;
    if (rawSensitivity !== undefined && !VALID_SENSITIVITY_TIERS.has(rawSensitivity)) {
      throw new BadRequestException(`Invalid custom field sensitivity "${String(rawSensitivity)}".`);
    }
    const rawDataType = payload.dataType as CustomFieldDataType | undefined;
    if (rawDataType !== undefined && !VALID_CUSTOM_FIELD_TYPES.has(rawDataType)) {
      throw new BadRequestException(`Invalid custom field dataType "${String(rawDataType)}".`);
    }

    let saved: CustomFieldDefinitionRecord;
    if (ctx.entityId) {
      if (typeof this.repository.updateCustomFieldDefinitionInUow !== 'function') {
        throw new BadRequestException('Dynamic config repository does not support updateCustomFieldDefinitionInUow.');
      }
      saved = await this.repository.updateCustomFieldDefinitionInUow(uow, {
        tenantId,
        fieldDefId: ctx.entityId,
        ...(typeof payload.labelEn === 'string' ? { labelEn: payload.labelEn.trim() } : {}),
        ...(typeof payload.labelKh === 'string' ? { labelKh: payload.labelKh.trim() } : {}),
        ...(rawDataType !== undefined ? { dataType: rawDataType } : {}),
        ...(normalizedValidation !== undefined ? { validationJson: normalizedValidation } : {}),
        ...(rawSensitivity !== undefined ? { sensitivity: rawSensitivity } : {}),
        actorUserId: ctx.approverUserId,
        workflowId: ctx.workflowId ?? null,
        changeRequestId: ctx.changeRequestId,
      });
    } else {
      if (typeof this.repository.saveCustomFieldDefinitionInUow !== 'function') {
        throw new BadRequestException('Dynamic config repository does not support saveCustomFieldDefinitionInUow.');
      }
      const entityType = assertSafeEntityType(String(payload.entityType ?? ''));
      const fieldKey = assertSafeFieldKey(String(payload.fieldKey ?? ''));
      const labelEn = String(payload.labelEn ?? '').trim();
      const labelKh = String(payload.labelKh ?? '').trim();
      if (!labelEn || !labelKh) {
        throw new BadRequestException('Custom field requires non-empty labelEn and labelKh.');
      }
      saved = await this.repository.saveCustomFieldDefinitionInUow(uow, {
        tenantId,
        entityType,
        fieldKey,
        labelEn,
        labelKh,
        dataType: rawDataType ?? 'STRING',
        validationJson: normalizedValidation ?? null,
        sensitivity: rawSensitivity ?? 'Personal',
        actorUserId: ctx.approverUserId,
        workflowId: ctx.workflowId ?? null,
        changeRequestId: ctx.changeRequestId,
      });
    }

    this.customFieldsService.invalidateCache(tenantId);
    return {
      entityId: saved.fieldDefId,
      summary: {
        operation: ctx.entityId ? 'UPDATE' : 'CREATE',
        entityType: saved.entityType,
        fieldKey: saved.fieldKey,
        version: saved.version,
      },
    };
  }

  async loadFeatureFlagBeforeSnapshot(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string | null,
  ): Promise<BeforeSnapshotResult> {
    if (!entityId || typeof this.repository.findFeatureFlagInUow !== 'function') {
      return { version: 1, snapshot: null };
    }
    const existing = await this.repository.findFeatureFlagInUow(uow, tenantId, entityId);
    if (!existing) return { version: 1, snapshot: null };
    return {
      version: 1,
      branchId: existing.branchId,
      snapshot: {
        flagId: existing.flagId,
        flagKey: existing.flagKey,
        branchId: existing.branchId,
        enabled: existing.enabled,
        configJson: existing.configJson,
        description: existing.description,
      },
    };
  }

  async executeFeatureFlagUpdate(
    uow: UnitOfWork,
    tenantId: string,
    ctx: MutationExecutionContext<Record<string, unknown>>,
  ): Promise<MutationExecutionResult> {
    const payload = ctx.payload ?? {};
    assertNoPrototypePollution(payload, 'featureFlagPayload');

    const flagKey = String(payload.flagKey ?? ctx.entityId ?? '').trim();
    if (!flagKey) {
      throw new BadRequestException('featureFlag update requires a non-empty flagKey.');
    }
    if (typeof payload.enabled !== 'boolean') {
      throw new BadRequestException('featureFlag update requires boolean enabled.');
    }
    if (typeof this.repository.upsertFeatureFlagWithAuditInUow !== 'function') {
      throw new BadRequestException('Dynamic config repository does not support upsertFeatureFlagWithAuditInUow.');
    }

    const saved = await this.repository.upsertFeatureFlagWithAuditInUow(uow, {
      tenantId,
      flagKey,
      branchId: typeof payload.branchId === 'string' && payload.branchId.trim() ? payload.branchId.trim() : null,
      enabled: payload.enabled,
      configJson: payload.configJson !== undefined ? (payload.configJson as Record<string, unknown> | null) : undefined,
      description: payload.description !== undefined ? (payload.description as string | null) : undefined,
      actorUserId: ctx.approverUserId,
      workflowId: ctx.workflowId ?? null,
      changeRequestId: ctx.changeRequestId,
    });

    return {
      entityId: saved.flagId,
      summary: { flagKey: saved.flagKey, branchId: saved.branchId, enabled: saved.enabled },
    };
  }

  private loadSnapshot(uow: UnitOfWork, tenantId: string, snapshotId: string): Promise<RuleSnapshotRecord | null> {
    return typeof this.repository.findSnapshotByIdInUow === 'function'
      ? this.repository.findSnapshotByIdInUow(uow, tenantId, snapshotId)
      : this.repository.findSnapshotById(tenantId, snapshotId);
  }

  private loadCustomField(uow: UnitOfWork, tenantId: string, fieldDefId: string): Promise<CustomFieldDefinitionRecord | null> {
    return typeof this.repository.findCustomFieldDefinitionByIdInUow === 'function'
      ? this.repository.findCustomFieldDefinitionByIdInUow(uow, tenantId, fieldDefId)
      : this.repository.findCustomFieldDefinitionById(tenantId, fieldDefId);
  }
}
