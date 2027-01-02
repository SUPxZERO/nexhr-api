import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { ACTION_KEY_META } from '../../common/decorators/action.decorator';
import {
  REQUIRE_PERMISSION_KEY,
  type PermissionRequirement,
} from '../../common/decorators';
import { createUnitOfWork } from '../../common/types/unit-of-work';
import { ApprovalRegistryService } from '../../core/approvals';
import { DynamicConfigAuditController } from './api/dynamic-config-audit.controller';
import type {
  CustomFieldDefinitionRecord,
  FeatureFlagRecord,
  IDynamicConfigRepository,
  RuleSnapshotRecord,
} from './data-access/interfaces/dynamic-config.repository.interface';
import { PrismaDynamicConfigRepository } from './data-access/prisma/prisma-dynamic-config.repository';
import { ConfigApprovalAdaptersService } from './services/sub-modules/config-approval-adapters.service';
import { JsonbZodCustomFieldsService } from './services/sub-modules/jsonb-zod-custom-fields.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const SNAPSHOT_ID = '22222222-2222-4222-8222-222222222222';
const PRIOR_SNAPSHOT_ID = '33333333-3333-4333-8333-333333333333';
const WORKFLOW_ID = '44444444-4444-4444-8444-444444444444';
const CR_ID = '55555555-5555-4555-8555-555555555555';
const ACTOR_ID = '66666666-6666-4666-8666-666666666666';
const APPROVER_ID = '77777777-7777-4777-8777-777777777777';
const FIELD_DEF_ID = '88888888-8888-4888-8888-888888888888';
const FLAG_ID = '99999999-9999-4999-8999-999999999999';

function makeSnapshot(overrides: Partial<RuleSnapshotRecord> = {}): RuleSnapshotRecord {
  return {
    snapshotId: SNAPSHOT_ID,
    tenantId: TENANT_ID,
    moduleKey: 'PAYROLL',
    versionTag: 'v2027.01-tax-update',
    rulePayload: { tosThresholdKhr: 1600000 },
    validFrom: new Date('2027-01-01T00:00:00.000Z'),
    validTo: null,
    frozenHash: 'b'.repeat(64),
    isStatutoryOverride: true,
    status: 'SANDBOXED',
    supersedesId: null,
    revertOfId: null,
    sandboxDiffJson: [
      {
        type: 'CHANGE',
        path: ['tosThresholdKhr'],
        oldValue: 1500000,
        value: 1600000,
      },
    ],
    createdByUserId: ACTOR_ID,
    approvedByUserId: null,
    approvalWorkflowId: null,
    changeRequestId: CR_ID,
    entityType: 'statutory_policy',
    version: 2,
    createdAt: new Date('2026-12-29T00:00:00.000Z'),
    ...overrides,
  };
}

describe('ConfigApprovalAdaptersService & Transactional Snapshot/Config UOW Execution', () => {
  it('registers Pattern A snapshot freeze adapter and Pattern B custom-fields & feature-flags executors on ApprovalRegistryService', () => {
    const registry = new ApprovalRegistryService();
    const mockRepo = {} as IDynamicConfigRepository;
    const customFieldsService = new JsonbZodCustomFieldsService(mockRepo);
    const adapters = new ConfigApprovalAdaptersService(
      mockRepo,
      customFieldsService,
      registry,
    );
    adapters.onModuleInit();

    expect(registry.getEntityAdapterByActionId('config.snapshots.freeze')).toBe(
      adapters.snapshotFreezeAdapter,
    );
    expect(registry.getMutationExecutor('config.custom-fields.write')).toBe(
      adapters.customFieldWriteExecutor,
    );
    expect(registry.getMutationExecutor('config.feature-flags.update')).toBe(
      adapters.featureFlagUpdateExecutor,
    );

    // Verify controller metadata keeps RBAC intact while exposing ACTION_KEY_META
    const proto = DynamicConfigAuditController.prototype;
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.registerCustomField)).toBe(
      'config.custom-fields.write',
    );
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.updateCustomField)).toBe(
      'config.custom-fields.write',
    );
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.freezeSnapshot)).toBe(
      'config.snapshots.freeze',
    );
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.upsertFeatureFlag)).toBe(
      'config.feature-flags.update',
    );
    const flagPerm = Reflect.getMetadata(
      REQUIRE_PERMISSION_KEY,
      proto.upsertFeatureFlag,
    ) as PermissionRequirement;
    expect(flagPerm.target).toBe('config:write');
  });

  it('SnapshotFreezeApprovalAdapter returns statutory override warning + microdiff and freezes future-dated snapshot by capping prior validTo without premature superseding', async () => {
    const futureValidFrom = new Date(Date.now() + 14 * 86_400_000);
    const snapshotUpdate = vi.fn().mockImplementation(async (args: Record<string, unknown>) => ({
      snapshotId: SNAPSHOT_ID,
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      versionTag: 'v2027.01-tax-update',
      version: 2,
      status: 'PUBLISHED',
      frozenHash: 'b'.repeat(64),
      isStatutoryOverride: true,
      ...(args.data as Record<string, unknown>),
    }));
    const crUpdate = vi.fn().mockResolvedValue({});
    const wormCreate = vi.fn().mockResolvedValue({ auditId: 'audit-snap-1' });

    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ snapshot_id: SNAPSHOT_ID }]),
      knowledgeRuleSnapshot: {
        findFirst: vi.fn().mockResolvedValue({
          ...makeSnapshot({ validFrom: futureValidFrom }),
        }),
        findMany: vi.fn().mockResolvedValue([
          {
            snapshotId: PRIOR_SNAPSHOT_ID,
            validFrom: new Date(Date.now() - 30 * 86_400_000),
            validTo: null,
          },
        ]),
        update: snapshotUpdate,
      },
      changeRequest: {
        findMany: vi.fn().mockResolvedValue([]),
        findFirst: vi.fn().mockResolvedValue({ changeRequestId: CR_ID }),
        update: crUpdate,
      },
      wormAuditLog: { create: wormCreate },
    };

    const repo = new PrismaDynamicConfigRepository({} as never);
    const customFieldsService = new JsonbZodCustomFieldsService(repo);
    const adapters = new ConfigApprovalAdaptersService(repo, customFieldsService);
    const uow = createUnitOfWork(TENANT_ID, tx);

    const ctx = await adapters.loadSnapshotReviewContext(uow, TENANT_ID, SNAPSHOT_ID, {
      hasIdentityBankingPii: false,
      hasCompensationPayrollPii: false,
    });
    expect(ctx.deepLinkPath).toBe('/settings?tab=sandbox');
    expect(ctx.warnings?.some((w) => w.includes('STATUTORY OVERRIDE'))).toBe(true);
    expect(ctx.beforeAfterDiff).toEqual([
      { field: 'tosThresholdKhr', before: 1500000, after: 1600000 },
    ]);

    const wf = {
      workflowId: WORKFLOW_ID,
      tenantId: TENANT_ID,
      actionKey: 'config.snapshots.freeze',
      targetEntityType: 'KnowledgeRuleSnapshot',
      targetEntityId: SNAPSHOT_ID,
      targetVersion: 2,
      requesterId: ACTOR_ID,
      changeRequestId: CR_ID,
      currentStage: 1,
      totalStages: 1,
      decision: 'APPROVED',
    };
    const approved = await adapters.onSnapshotFreezeApproved(uow, wf, {
      actorUserId: APPROVER_ID,
      channel: 'WEB',
      decidedAt: new Date(),
    });

    expect(approved.status).toBe('PUBLISHED');
    expect(approved.cappedSnapshotIds).toEqual([PRIOR_SNAPSHOT_ID]);
    expect(approved.supersededSnapshotIds).toEqual([]);
    expect(snapshotUpdate).toHaveBeenCalledWith({
      where: { snapshotId: PRIOR_SNAPSHOT_ID, tenantId: TENANT_ID },
      data: { validTo: futureValidFrom },
    });
    expect(crUpdate).toHaveBeenCalledWith({
      where: { changeRequestId: CR_ID, tenantId: TENANT_ID },
      data: { status: 'PUBLISHED', workflowId: WORKFLOW_ID },
    });
    expect(wormCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'SNAPSHOT_FROZEN' }),
      }),
    );

    // Rejection marks linked ChangeRequest REJECTED and appends WORM audit
    await adapters.onSnapshotFreezeRejected(uow, wf, {
      actorUserId: APPROVER_ID,
      channel: 'WEB',
      comment: 'Needs finance review',
      decidedAt: new Date(),
    });
    expect(crUpdate).toHaveBeenCalledWith({
      where: { changeRequestId: CR_ID, tenantId: TENANT_ID },
      data: { status: 'REJECTED', workflowId: WORKFLOW_ID },
    });
  });

  it('Pattern B custom-fields.write executor handles CREATE & UPDATE cleanly inside UOW and invalidates Zod cache', async () => {
    const createdField: CustomFieldDefinitionRecord = {
      fieldDefId: FIELD_DEF_ID,
      tenantId: TENANT_ID,
      entityType: 'employees',
      fieldKey: 'uniform_size',
      labelEn: 'Uniform Size',
      labelKh: 'ទំហំឯកសណ្ឋាន',
      dataType: 'ENUM',
      validationJson: { enumValues: ['S', 'M', 'L'] },
      sensitivity: 'Basic',
      version: 1,
      createdAt: new Date('2026-12-30T00:00:00.000Z'),
    };
    const updatedField: CustomFieldDefinitionRecord = {
      ...createdField,
      labelEn: 'Factory Uniform Size',
      version: 2,
    };

    const mockRepo: Partial<IDynamicConfigRepository> = {
      findCustomFieldDefinitionByIdInUow: vi.fn().mockResolvedValue(createdField),
      saveCustomFieldDefinitionInUow: vi.fn().mockResolvedValue(createdField),
      updateCustomFieldDefinitionInUow: vi.fn().mockResolvedValue(updatedField),
    };
    const customFieldsService = new JsonbZodCustomFieldsService(
      mockRepo as IDynamicConfigRepository,
    );
    const invalidateSpy = vi.spyOn(customFieldsService, 'invalidateCache');
    const adapters = new ConfigApprovalAdaptersService(
      mockRepo as IDynamicConfigRepository,
      customFieldsService,
    );
    const uow = createUnitOfWork(TENANT_ID, {});

    // CREATE path (entityId = null)
    const beforeCreate = await adapters.customFieldWriteExecutor.loadBeforeSnapshot(
      uow,
      TENANT_ID,
      null,
    );
    expect(beforeCreate).toEqual({ version: 1, snapshot: null });

    const createRes = await adapters.customFieldWriteExecutor.execute(uow, TENANT_ID, {
      entityId: null,
      payload: {
        entityType: 'employees',
        fieldKey: 'uniform_size',
        labelEn: 'Uniform Size',
        labelKh: 'ទំហំឯកសណ្ឋាន',
        dataType: 'ENUM',
        validationJson: { enumValues: ['S', 'M', 'L'] },
        sensitivity: 'Basic',
      },
      actorUserId: ACTOR_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: CR_ID,
      workflowId: WORKFLOW_ID,
    });
    expect(createRes.entityId).toBe(FIELD_DEF_ID);
    expect(createRes.summary).toMatchObject({ operation: 'CREATE', fieldKey: 'uniform_size' });
    expect(invalidateSpy).toHaveBeenCalledWith(TENANT_ID);

    // UPDATE path (entityId = FIELD_DEF_ID)
    const beforeUpdate = await adapters.customFieldWriteExecutor.loadBeforeSnapshot(
      uow,
      TENANT_ID,
      FIELD_DEF_ID,
    );
    expect(beforeUpdate.version).toBe(1);
    expect(beforeUpdate.snapshot?.fieldKey).toBe('uniform_size');

    const updateRes = await adapters.customFieldWriteExecutor.execute(uow, TENANT_ID, {
      entityId: FIELD_DEF_ID,
      payload: { labelEn: 'Factory Uniform Size' },
      actorUserId: ACTOR_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: CR_ID,
      workflowId: WORKFLOW_ID,
    });
    expect(updateRes.summary).toMatchObject({ operation: 'UPDATE', version: 2 });
  });

  it('Pattern B feature-flags.update executor loads before snapshot and commits toggle inside UOW', async () => {
    const existingFlag: FeatureFlagRecord = {
      flagId: FLAG_ID,
      tenantId: TENANT_ID,
      branchId: null,
      flagKey: 'payroll.auto_lock',
      enabled: false,
      configJson: null,
      description: 'Auto lock flag',
      updatedAt: new Date('2026-12-29T00:00:00.000Z'),
    };
    const updatedFlag: FeatureFlagRecord = { ...existingFlag, enabled: true };

    const mockRepo: Partial<IDynamicConfigRepository> = {
      findFeatureFlagInUow: vi.fn().mockResolvedValue(existingFlag),
      upsertFeatureFlagWithAuditInUow: vi.fn().mockResolvedValue(updatedFlag),
    };
    const customFieldsService = new JsonbZodCustomFieldsService(
      mockRepo as IDynamicConfigRepository,
    );
    const adapters = new ConfigApprovalAdaptersService(
      mockRepo as IDynamicConfigRepository,
      customFieldsService,
    );
    const uow = createUnitOfWork(TENANT_ID, {});

    const before = await adapters.featureFlagUpdateExecutor.loadBeforeSnapshot(
      uow,
      TENANT_ID,
      'payroll.auto_lock',
    );
    expect(before.snapshot?.enabled).toBe(false);

    const execRes = await adapters.featureFlagUpdateExecutor.execute(uow, TENANT_ID, {
      entityId: 'payroll.auto_lock',
      payload: { enabled: true },
      actorUserId: ACTOR_ID,
      approverUserId: APPROVER_ID,
      changeRequestId: CR_ID,
      workflowId: WORKFLOW_ID,
    });
    expect(execRes).toEqual({
      entityId: FLAG_ID,
      summary: { flagKey: 'payroll.auto_lock', branchId: null, enabled: true },
    });
  });
});
