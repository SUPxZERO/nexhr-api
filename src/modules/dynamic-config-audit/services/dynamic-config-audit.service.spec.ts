import { BadRequestException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgePrepService } from '../../../core/knowledge-prep/knowledge-prep.service';
import {
  appendWormAuditSchema,
  validateCustomFieldPayloadSchema,
} from '../api/dto/dynamic-config-audit.dto';
import type {
  ApprovalWorkflowInstanceRecord,
  CustomFieldDefinitionRecord,
  IDynamicConfigRepository,
  RuleSnapshotRecord,
  WorkflowDagRecord,
  WormAuditEntryRecord,
} from '../data-access/interfaces/dynamic-config.repository.interface';
import { DynamicConfigAuditService } from './dynamic-config-audit.service';
import { ApprovalWorkflowDagService } from './sub-modules/approval-workflow-dag.service';
import {
  JsonbZodCustomFieldsService,
  assertSafeRegexPattern,
} from './sub-modules/jsonb-zod-custom-fields.service';
import { SandboxRollbackGovernanceService } from './sub-modules/sandbox-rollback-governance.service';
import { WormAuditReportBuilderService } from './sub-modules/worm-audit-report-builder.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REQUESTER_ID = '22222222-2222-4222-8222-222222222222';
const APPROVER_ID = '33333333-3333-4333-8333-333333333333';
const SNAPSHOT_ID = '44444444-4444-4444-8444-444444444444';
const WORKFLOW_ID = '55555555-5555-4555-8555-555555555555';
const GENESIS = '0'.repeat(64);

function createMockRepository(): Record<
  keyof IDynamicConfigRepository,
  ReturnType<typeof vi.fn>
> {
  return {
    listCustomFieldDefinitions: vi.fn(),
    findCustomFieldDefinitionById: vi.fn(),
    saveCustomFieldDefinition: vi.fn(),
    updateCustomFieldDefinition: vi.fn(),
    findWorkflowDag: vi.fn(),
    upsertWorkflowPolicy: vi.fn(),
    listPendingApprovals: vi.fn(),
    findWorkflowInstanceById: vi.fn(),
    createWorkflowInstance: vi.fn(),
    countStageApprovals: vi.fn(),
    recordWorkflowDecision: vi.fn(),
    listSnapshots: vi.fn(),
    findSnapshotById: vi.fn(),
    saveSnapshotAndDiff: vi.fn(),
    listWormAuditLogs: vi.fn(),
    listAllWormAuditLogsForVerify: vi.fn(),
    verifyWormAuditChainDb: vi.fn(),
    appendWormAuditEntry: vi.fn(),
    executeReadOnlyReportQuery: vi.fn(),
  };
}

function createMockKnowledgePrep(): {
  freezeSnapshot: ReturnType<typeof vi.fn>;
  appendWormRecord: ReturnType<typeof vi.fn>;
} {
  return {
    freezeSnapshot: vi.fn().mockResolvedValue({
      snapshotId: '66666666-6666-4666-8666-666666666666',
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      version: 2,
      stage: 'FREEZE',
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
      frozenHash: 'a'.repeat(64),
      payload: { rate: 1.5 },
      createdBy: APPROVER_ID,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    }),
    appendWormRecord: vi.fn().mockResolvedValue({
      entryId: '77777777-7777-4777-8777-777777777777',
      tenantId: TENANT_ID,
      moduleKey: 'APPROVAL_ROUTING',
      snapshotId: SNAPSHOT_ID,
      action: 'APPROVAL_APPROVED',
      actorId: APPROVER_ID,
      beforeState: null,
      afterState: null,
      prevHash: GENESIS,
      entryHash: 'b'.repeat(64),
      recordedAt: new Date('2026-01-01T00:00:00Z'),
    }),
  };
}

function makeFieldDef(
  pattern: string,
): CustomFieldDefinitionRecord {
  return {
    fieldDefId: '88888888-8888-4888-8888-888888888888',
    tenantId: TENANT_ID,
    entityType: 'employee',
    fieldKey: 'badge_code',
    labelEn: 'Badge Code',
    labelKh: 'កូដកាត',
    dataType: 'STRING',
    validationJson: { required: true, pattern },
    sensitivity: 'Basic',
    version: 1,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function makeWorkflowDag(): WorkflowDagRecord {
  return {
    policy: {
      policyId: '99999999-9999-4999-8999-999999999999',
      tenantId: TENANT_ID,
      actionKey: 'PAYROLL_RULE_CHANGE',
      requireApproval: true,
      allowTelegramTap: false,
      requireStepUpMfa: false,
      conditionsJson: null,
      priority: 100,
      validFrom: new Date('2025-01-01T00:00:00Z'),
      validTo: null,
      version: 1,
    },
    stages: [
      {
        stageId: 'stage-1',
        tenantId: TENANT_ID,
        policyId: '99999999-9999-4999-8999-999999999999',
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_DIRECTOR',
        slaHours: 24,
        escalateToRef: 'CEO',
        allowInlineEdit: false,
      },
    ],
    activeDelegations: [],
  };
}

function makeWorkflowInstance(
  overrides: Partial<ApprovalWorkflowInstanceRecord> = {},
): ApprovalWorkflowInstanceRecord {
  return {
    workflowId: WORKFLOW_ID,
    tenantId: TENANT_ID,
    snapshotId: SNAPSHOT_ID,
    changeRequestId: null,
    requesterId: REQUESTER_ID,
    approverId: null,
    delegatedFromId: null,
    targetEntityType: 'PAYROLL_RULE_CHANGE',
    targetEntityId: SNAPSHOT_ID,
    targetVersion: 2,
    payloadHash: 'c'.repeat(64),
    currentStage: 1,
    totalStages: 1,
    stepsSnapshot: { actionKey: 'PAYROLL_RULE_CHANGE' },
    decision: 'PENDING',
    dueAt: null,
    escalateAt: null,
    decidedAt: null,
    comment: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('DynamicConfigAuditService', () => {
  let repo: ReturnType<typeof createMockRepository>;
  let knowledgePrep: ReturnType<typeof createMockKnowledgePrep>;
  let service: DynamicConfigAuditService;

  beforeEach(() => {
    repo = createMockRepository();
    knowledgePrep = createMockKnowledgePrep();

    const customFields = new JsonbZodCustomFieldsService(
      repo as unknown as IDynamicConfigRepository,
    );
    const workflowDag = new ApprovalWorkflowDagService(
      repo as unknown as IDynamicConfigRepository,
      knowledgePrep as unknown as KnowledgePrepService,
    );
    const sandbox = new SandboxRollbackGovernanceService(
      repo as unknown as IDynamicConfigRepository,
      knowledgePrep as unknown as KnowledgePrepService,
    );
    const wormReport = new WormAuditReportBuilderService(
      repo as unknown as IDynamicConfigRepository,
    );

    service = new DynamicConfigAuditService(
      customFields,
      workflowDag,
      sandbox,
      wormReport,
    );
  });

  describe('ReDoS protection and tenant-scoped LRU cache in custom fields', () => {
    it.each([
      '(a|aa)+$',
      '(a+)+',
      '(a*)*',
      '(\\w+)+',
      '([a-z]+)+',
      '(a+)*',
      '(a{1,5})+',
    ])(
      'rejects unsafe ReDoS pattern %s',
      (pattern) => {
        expect(() => assertSafeRegexPattern(pattern)).toThrow(
          BadRequestException,
        );
        expect(() =>
          service.validateCustomFieldPayload(
            TENANT_ID,
            [makeFieldDef(pattern)],
            { badge_code: 'aaaaaaaaaa!' },
          ),
        ).toThrow(BadRequestException);
      },
    );

    it('rejects overly long regex patterns (> 200 chars)', () => {
      const longPattern = `^${'a'.repeat(200)}$`;
      expect(() => assertSafeRegexPattern(longPattern)).toThrow(
        BadRequestException,
      );
    });

    it('rejects backreferences and malformed syntax', () => {
      expect(() => assertSafeRegexPattern('(a)\\1')).toThrow(
        BadRequestException,
      );
      expect(() => assertSafeRegexPattern('[unclosed')).toThrow(
        BadRequestException,
      );
    });

    it('accepts safe bounded regex patterns and validates payloads', () => {
      const result = service.validateCustomFieldPayload(
        TENANT_ID,
        [makeFieldDef('^[A-Z]{2,4}-\\d{3}$')],
        { badge_code: 'HR-042' },
      );
      expect(result.valid).toBe(true);
      expect(result.data).toEqual({ badge_code: 'HR-042' });
    });

    it('isolates compiled field cache per tenant and caps LRU at 500 entries', () => {
      const customFields = new JsonbZodCustomFieldsService(
        repo as unknown as IDynamicConfigRepository,
      );
      const otherTenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

      const resA = customFields.validatePayload(
        TENANT_ID,
        [makeFieldDef('^[A-Z]+$')],
        { badge_code: 'ABC' },
      );
      const resB = customFields.validatePayload(
        otherTenantId,
        [makeFieldDef('^\\d+$')],
        { badge_code: '123' },
      );
      expect(resA.valid).toBe(true);
      expect(resB.valid).toBe(true);
      expect(customFields.getCompiledCacheSize()).toBe(2);

      // Re-validate tenant A to ensure tenant B did not poison tenant A's cache
      expect(
        customFields.validatePayload(
          TENANT_ID,
          [makeFieldDef('^[A-Z]+$')],
          { badge_code: '123' },
        ).valid,
      ).toBe(false);

      // Populate 550 distinct entries and verify strict LRU bound at 500
      for (let i = 0; i < 550; i += 1) {
        const def: CustomFieldDefinitionRecord = {
          ...makeFieldDef('^[a-z]+$'),
          fieldKey: `field_${i}`,
        };
        customFields.validatePayload(TENANT_ID, [def], {
          [`field_${i}`]: 'ok',
        });
      }
      expect(customFields.getCompiledCacheSize()).toBe(500);
    });

    it('strips tenantId and cacheKey from validateCustomFieldPayloadSchema', () => {
      const parsed = validateCustomFieldPayloadSchema.parse({
        definitions: [
          {
            fieldDefId: '88888888-8888-4888-8888-888888888888',
            tenantId: TENANT_ID,
            entityType: 'employee',
            fieldKey: 'badge_code',
            labelEn: 'Badge Code',
            labelKh: 'កូដកាត',
            dataType: 'STRING',
            validationJson: { required: true },
            sensitivity: 'Basic',
            version: 1,
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
        payload: { badge_code: 'HR-001' },
        cacheKey: 'poisoned-key',
      });
      expect('cacheKey' in parsed).toBe(false);
      expect('tenantId' in parsed.definitions[0]).toBe(false);
    });

    it('strips actorKind from appendWormAuditSchema', () => {
      const parsed = appendWormAuditSchema.parse({
        actorKind: 'SYSTEM',
        action: 'MANUAL_NOTE',
        entityType: 'config',
        beforeAfterJson: { ok: true },
      });
      expect('actorKind' in parsed).toBe(false);
    });

    it('rejects registration with an unsafe regex before persisting', async () => {
      await expect(
        service.registerCustomField({
          tenantId: TENANT_ID,
          entityType: 'employee',
          fieldKey: 'bad_field',
          labelEn: 'Bad Field',
          labelKh: 'វាលមិនត្រឹមត្រូវ',
          dataType: 'STRING',
          validationJson: { pattern: '(a+)+$' },
          sensitivity: 'Basic',
        }),
      ).rejects.toThrow(BadRequestException);
      expect(repo.saveCustomFieldDefinition).not.toHaveBeenCalled();
    });
  });

  describe('Four-Eyes SoD and persisted approval DAG execution', () => {
    it('blocks self-approval in evaluateStageTransition', async () => {
      const result = await service.evaluateStageTransition({
        actionKey: 'PAYROLL_RULE_CHANGE',
        tenantId: TENANT_ID,
        requesterId: REQUESTER_ID,
        actorUserId: REQUESTER_ID,
        currentStageOrder: 1,
        currentState: 'PENDING',
        decision: 'APPROVE',
        expectedTargetVersion: 1,
        actualTargetVersion: 1,
      });

      expect(result.allowed).toBe(false);
      expect(result.reason).toContain('Four-Eyes SoD violation');
    });

    it('rejects self-approval in decideApproval without writing action log', async () => {
      repo.findWorkflowInstanceById.mockResolvedValue(makeWorkflowInstance());
      repo.countStageApprovals.mockResolvedValue(0);

      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(BadRequestException);

      expect(repo.recordWorkflowDecision).not.toHaveBeenCalled();
      expect(knowledgePrep.appendWormRecord).not.toHaveBeenCalled();
    });

    it('approves with a distinct approver, persists action log, and appends WORM record', async () => {
      const instance = makeWorkflowInstance();
      repo.findWorkflowInstanceById.mockResolvedValue(instance);
      repo.countStageApprovals.mockResolvedValue(0);
      repo.findWorkflowDag.mockResolvedValue(makeWorkflowDag());
      repo.recordWorkflowDecision.mockResolvedValue({
        instance: { ...instance, decision: 'APPROVED', approverId: APPROVER_ID },
        actionLog: {
          actionLogId: 'log-1',
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          actorUserId: APPROVER_ID,
          onBehalfOfId: null,
          decision: 'APPROVED',
          channel: 'WEB',
          comment: 'Looks good',
          wormAuditId: '77777777-7777-4777-8777-777777777777',
          decidedAt: new Date(),
        },
      });

      const result = await service.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: APPROVER_ID,
        decision: 'APPROVE',
        actualTargetVersion: 2,
        comment: 'Looks good',
      });

      expect(result.transition.allowed).toBe(true);
      expect(result.transition.nextState).toBe('APPROVED');
      expect(knowledgePrep.appendWormRecord).toHaveBeenCalledTimes(1);
      expect(repo.recordWorkflowDecision).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowId: WORKFLOW_ID,
          actorUserId: APPROVER_ID,
          nextDecision: 'APPROVED',
          actionDecision: 'APPROVED',
        }),
      );
    });

    it('auto-invalidates stale approvals when targetVersion mismatches', async () => {
      const instance = makeWorkflowInstance({ targetVersion: 2 });
      repo.findWorkflowInstanceById.mockResolvedValue(instance);
      repo.countStageApprovals.mockResolvedValue(0);
      repo.recordWorkflowDecision.mockResolvedValue({
        instance: { ...instance, decision: 'INVALIDATED' },
        actionLog: {
          actionLogId: 'log-2',
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          actorUserId: APPROVER_ID,
          onBehalfOfId: null,
          decision: 'INVALIDATED',
          channel: 'WEB',
          comment: 'stale',
          wormAuditId: '77777777-7777-4777-8777-777777777777',
          decidedAt: new Date(),
        },
      });

      const result = await service.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: APPROVER_ID,
        decision: 'APPROVE',
        actualTargetVersion: 3,
      });

      expect(result.transition.allowed).toBe(false);
      expect(result.transition.nextState).toBe('INVALIDATED');
      expect(repo.recordWorkflowDecision).toHaveBeenCalledWith(
        expect.objectContaining({
          nextDecision: 'INVALIDATED',
          actionDecision: 'INVALIDATED',
        }),
      );
    });
  });

  describe('microdiff sandbox, freezeSnapshot, and forward-only rollback', () => {
    it('computes microdiff changes and saves a sandboxed draft snapshot', async () => {
      repo.saveSnapshotAndDiff.mockImplementation(async (input) => ({
        changeRequest: {
          changeRequestId: 'cr-1',
          ...input,
          status: input.status,
          workflowId: null,
          effectiveFrom: input.validFrom,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        snapshot: {
          snapshotId: SNAPSHOT_ID,
          ...input,
          version: input.baseVersion,
          createdAt: new Date(),
        },
      }));

      const result = await service.runSandboxAndSaveSnapshot({
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        entityType: 'payroll_rule',
        versionTag: 'v2-draft',
        baseVersion: 1,
        currentPayload: { otRate: 1.5, nightBonus: 1.3 },
        proposedPayload: { otRate: 2.0, nightBonus: 1.3, holidayBonus: 2.0 },
        summaryEn: 'Adjust OT multiplier',
        summaryKh: 'កែប្រែអត្រាថែមម៉ោង',
        validFrom: new Date('2026-02-01T00:00:00Z'),
        isStatutoryOverride: false,
        requestedById: REQUESTER_ID,
      });

      expect(result.hasChanges).toBe(true);
      expect(result.diff).toHaveLength(2);
      expect(result.frozenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(repo.saveSnapshotAndDiff).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'SANDBOXED', revertOfId: null }),
      );
    });

    it('requires overrideJustification when isStatutoryOverride is true', async () => {
      await expect(
        service.runSandboxAndSaveSnapshot({
          tenantId: TENANT_ID,
          moduleKey: 'PAYROLL',
          entityType: 'payroll_rule',
          versionTag: 'v3-override',
          baseVersion: 2,
          currentPayload: { otRate: 1.5 },
          proposedPayload: { otRate: 1.2 },
          summaryEn: 'Override',
          summaryKh: 'បដិសេធ',
          validFrom: new Date('2026-02-01T00:00:00Z'),
          isStatutoryOverride: true,
          overrideJustification: '   ',
          requestedById: REQUESTER_ID,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('prepares a forward-only rollback referencing revertOfId', async () => {
      repo.saveSnapshotAndDiff.mockImplementation(async (input) => ({
        changeRequest: {
          changeRequestId: 'cr-rb',
          ...input,
          status: input.status,
          workflowId: null,
          effectiveFrom: input.validFrom,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        snapshot: {
          snapshotId: 'rb-snap-1',
          ...input,
          version: input.baseVersion,
          createdAt: new Date(),
        },
      }));

      const result = await service.prepareRollbackSnapshot({
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        entityType: 'payroll_rule',
        targetSnapshotId: SNAPSHOT_ID,
        newVersionTag: 'v3-rollback',
        baseVersion: 2,
        currentPayload: { otRate: 2.0 },
        rollbackTargetPayload: { otRate: 1.5 },
        summaryEn: 'Rollback OT multiplier',
        summaryKh: 'ត្រឡប់អត្រាថែមម៉ោង',
        validFrom: new Date('2026-03-01T00:00:00Z'),
        requestedById: APPROVER_ID,
      });

      expect(result.hasChanges).toBe(true);
      expect(repo.saveSnapshotAndDiff).toHaveBeenCalledWith(
        expect.objectContaining({ revertOfId: SNAPSHOT_ID }),
      );
    });

    it('freezes a snapshot via KnowledgePrepService and appends a WORM record', async () => {
      const source: RuleSnapshotRecord = {
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        versionTag: 'v1',
        rulePayload: { rate: 1.5 },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'd'.repeat(64),
        isStatutoryOverride: false,
        status: 'SANDBOXED',
        supersedesId: null,
        revertOfId: null,
        sandboxDiffJson: [],
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      };
      repo.findSnapshotById.mockResolvedValue(source);

      const frozen = await service.freezeSnapshotById(
        TENANT_ID,
        SNAPSHOT_ID,
        APPROVER_ID,
      );

      expect(frozen.frozenHash).toBe('a'.repeat(64));
      expect(knowledgePrep.freezeSnapshot).toHaveBeenCalledWith({
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        payload: { rate: 1.5 },
        validFrom: source.validFrom,
        validTo: null,
        createdBy: APPROVER_ID,
      });
      expect(knowledgePrep.appendWormRecord).toHaveBeenCalledTimes(1);
    });
  });

  describe('WORM SHA-256 chain verification', () => {
    function makeAuditRow(
      seq: string,
      auditId: string,
      prevHash: string,
      rowHash: string,
    ): WormAuditEntryRecord {
      return {
        auditId,
        tenantId: TENANT_ID,
        tenantSeq: seq,
        actorUserId: APPROVER_ID,
        actorKind: 'HUMAN',
        snapshotId: null,
        changeRequestId: null,
        workflowId: null,
        action: 'TEST',
        entityType: 'config',
        entityId: null,
        isStatutoryOverride: false,
        summaryEn: null,
        summaryKh: null,
        beforeAfterJson: {},
        prevHash,
        rowHash,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      };
    }

    it('delegates verifyTenantWormChain to verify_worm_audit_chain DB function', async () => {
      repo.verifyWormAuditChainDb.mockResolvedValue({
        isValid: true,
        totalRows: 2,
        brokenAuditId: null,
        reason:
          'WORM SHA-256 chain intact (tenant_seq + prev_hash + recomputed row_hash verified)',
      });

      const result = await service.verifyTenantWormChain(TENANT_ID);

      expect(repo.verifyWormAuditChainDb).toHaveBeenCalledWith(TENANT_ID);
      expect(result).toEqual({
        valid: true,
        entryCount: 2,
        headHash: null,
        brokenAtId: null,
        reason:
          'WORM SHA-256 chain intact (tenant_seq + prev_hash + recomputed row_hash verified)',
      });
    });

    it('returns genesis headHash when DB verification reports empty chain', async () => {
      repo.verifyWormAuditChainDb.mockResolvedValue({
        isValid: true,
        totalRows: 0,
        brokenAuditId: null,
        reason:
          'WORM SHA-256 chain intact (tenant_seq + prev_hash + recomputed row_hash verified)',
      });

      const result = await service.verifyTenantWormChain(TENANT_ID);

      expect(result.valid).toBe(true);
      expect(result.entryCount).toBe(0);
      expect(result.headHash).toBe(GENESIS);
    });

    it('surfaces row_hash tamper detected by PostgreSQL verify_worm_audit_chain', async () => {
      repo.verifyWormAuditChainDb.mockResolvedValue({
        isValid: false,
        totalRows: 2,
        brokenAuditId: 'audit-2',
        reason: 'row_hash tamper detected at audit_id=audit-2',
      });

      const result = await service.verifyTenantWormChain(TENANT_ID);

      expect(result.valid).toBe(false);
      expect(result.brokenAtId).toBe('audit-2');
      expect(result.reason).toContain('row_hash tamper detected');
    });

    it('detects tampered chain links in verifyChainLinks utility', () => {
      const h1 = '1'.repeat(64);
      const h2 = '2'.repeat(64);
      const result = service.verifyWormChainLinks([
        makeAuditRow('1', 'audit-1', GENESIS, h1),
        makeAuditRow('2', 'audit-2', 'f'.repeat(64), h2),
      ]);

      expect(result.valid).toBe(false);
      expect(result.brokenAtId).toBe('audit-2');
    });

    it('detects tampered genesis entry when tenantSeq is 1', () => {
      const result = service.verifyWormChainLinks([
        makeAuditRow('1', 'audit-1', 'e'.repeat(64), '1'.repeat(64)),
      ]);

      expect(result.valid).toBe(false);
      expect(result.brokenAtId).toBe('audit-1');
    });
  });

  describe('Allowlisted read-only report builder', () => {
    it('executes allowlisted queries and caps limit at 500', async () => {
      repo.executeReadOnlyReportQuery.mockResolvedValue({
        entity: 'employees',
        rows: [{ employeeId: 'e1', fullNameEn: 'Sokha' }],
        limit: 500,
        offset: 0,
        returnedCount: 1,
      });

      const result = await service.runReadOnlyReportQuery({
        tenantId: TENANT_ID,
        entity: 'employees',
        selectFields: ['employeeId', 'fullNameEn'],
        filters: { status: 'ACTIVE' },
        orderBy: { field: 'createdAt', direction: 'desc' },
        limit: 9999,
        offset: -5,
      });

      expect(result.returnedCount).toBe(1);
      expect(repo.executeReadOnlyReportQuery).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 500, offset: 0 }),
      );
    });

    it('keeps auditId allowlisted on worm_audit_logs reports', async () => {
      repo.executeReadOnlyReportQuery.mockResolvedValue({
        entity: 'worm_audit_logs',
        rows: [{ auditId: 'a1', action: 'CONFIG_UPDATE' }],
        limit: 10,
        offset: 0,
        returnedCount: 1,
      });

      const result = await service.runReadOnlyReportQuery({
        tenantId: TENANT_ID,
        entity: 'worm_audit_logs',
        selectFields: ['auditId', 'action'],
        limit: 10,
        offset: 0,
      });

      expect(result.returnedCount).toBe(1);
    });

    it('rejects disallowed selectFields, filters, and orderBy fields with allowed fields list', async () => {
      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'employees',
          selectFields: ['employeeId', 'passwordHash'],
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(/Allowed fields:.*employeeId.*fullNameEn/);

      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'employees',
          selectFields: ['employeeId'],
          filters: { nationalIdCiphertext: 'secret' },
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(/Allowed fields:.*employeeId.*status/);

      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'employees',
          selectFields: ['employeeId'],
          orderBy: { field: 'baseSalaryUsd', direction: 'desc' },
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(/Allowed fields:.*createdAt.*employeeId/);
    });
  });
});
