import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkItemStatus } from '../../../common/dto/bulk-action.dto';
import { UTF8_BOM } from '../../../common/utils/csv-export.util';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  inspectZipSafety,
  parseSpreadsheetUpload,
} from '../../../common/utils/excel-workbook.util';
import type { KnowledgePrepService } from '../../../core/knowledge-prep/knowledge-prep.service';
import type { DynamicRbacEngineService } from '../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import type {
  ApprovalWorkflowInstanceRecord,
  CustomFieldDefinitionRecord,
  CustomFieldValidationRules,
  IDynamicConfigRepository,
  LockedApprovalDecisionPort,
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
import {
  REPORT_ENTITY_DOMAIN_PERMISSION,
  WormAuditReportBuilderService,
  escapeCsvCell,
} from './sub-modules/worm-audit-report-builder.service';
import { MetaConfigService } from './sub-modules/meta-config.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REQUESTER_ID = '22222222-2222-4222-8222-222222222222';
const APPROVER_ID = '33333333-3333-4333-8333-333333333333';
const SECOND_APPROVER_ID = 'abababab-abab-4bab-8bab-abababababab';
const DELEGATE_ID = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
const SNAPSHOT_ID = '44444444-4444-4444-8444-444444444444';
const WORKFLOW_ID = '55555555-5555-4555-8555-555555555555';
const BRANCH_A_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const DEPT_A_ID = 'bbbbbbbb-1111-4111-8111-111111111111';
const EMP_A_ID = 'cccccccc-1111-4111-8111-111111111111';
const GENESIS = '0'.repeat(64);

type MockRepo = {
  [K in keyof Required<IDynamicConfigRepository>]: ReturnType<typeof vi.fn>;
};

function createMockRepository(
  knowledgePrepRef: () => ReturnType<typeof createMockKnowledgePrep>,
): MockRepo {
  const mock: MockRepo = {
    listCustomFieldDefinitions: vi.fn(),
    findCustomFieldDefinitionById: vi.fn(),
    saveCustomFieldDefinition: vi.fn(),
    updateCustomFieldDefinition: vi.fn(),
    findWorkflowDag: vi.fn(),
    findActiveDelegations: vi.fn().mockResolvedValue([]),
    countActiveOwners: vi.fn().mockResolvedValue(2),
    upsertWorkflowPolicy: vi.fn(),
    listPendingApprovals: vi.fn(),
    getUserOrgScope: vi.fn().mockResolvedValue({
      userId: REQUESTER_ID,
      employeeId: EMP_A_ID,
      branchId: BRANCH_A_ID,
      departmentId: DEPT_A_ID,
    }),
    findWorkflowInstanceById: vi.fn(),
    createWorkflowInstance: vi.fn(),
    countStageApprovals: vi.fn().mockResolvedValue(0),
    getStageVoteSummary: vi.fn().mockResolvedValue({
      distinctApprovalCount: 0,
      votedActorIds: [],
      votedOnBehalfOfIds: [],
    }),
    getActorApprovalContext: vi.fn().mockResolvedValue({
      roleNames: ['HR_DIRECTOR'],
      roleIds: [],
    }),
    getUserMfaState: vi.fn().mockResolvedValue(null),
    executeLockedApprovalDecision: vi.fn(),
    recordWorkflowDecision: vi.fn(),
    listSnapshots: vi.fn(),
    findSnapshotById: vi.fn(),
    findRulePublishWorkflowsForSnapshot: vi.fn().mockResolvedValue([]),
    saveSnapshotAndDiff: vi.fn(),
    listWormAuditLogs: vi.fn(),
    listWormAuditLogsForExport: vi.fn(),
    listAllWormAuditLogsForVerify: vi.fn(),
    verifyWormAuditChainDb: vi.fn(),
    appendWormAuditEntry: vi.fn(),
    executeReadOnlyReportQuery: vi.fn(),
    listSavedFilterViews: vi.fn(),
    findSavedFilterViewById: vi.fn(),
    createSavedFilterView: vi.fn(),
    updateSavedFilterView: vi.fn(),
    deleteSavedFilterView: vi.fn(),
    listFeatureFlags: vi.fn(),
    upsertFeatureFlagWithAudit: vi.fn(),
    findRoleLayoutPreferences: vi.fn(),
    upsertRoleLayoutPreference: vi.fn(),
    deleteRoleLayoutPreference: vi.fn(),
    findSnapshotByIdInUow: vi.fn(),
    freezeSnapshotInUow: vi.fn(),
    rejectSnapshotInUow: vi.fn(),
    findCustomFieldDefinitionByIdInUow: vi.fn(),
    saveCustomFieldDefinitionInUow: vi.fn(),
    updateCustomFieldDefinitionInUow: vi.fn(),
    findFeatureFlagInUow: vi.fn(),
    upsertFeatureFlagWithAuditInUow: vi.fn(),
  };

  mock.executeLockedApprovalDecision.mockImplementation(
    async (
      tenantId: string,
      workflowId: string,
      actorUserId: string,
      work: (port: LockedApprovalDecisionPort) => Promise<unknown>,
    ) => {
      const instance = await mock.findWorkflowInstanceById(
        tenantId,
        workflowId,
      );
      const actorRoles = await mock.getActorApprovalContext(
        tenantId,
        actorUserId,
      );

      const port: LockedApprovalDecisionPort = {
        instance,
        actorRoles,
        getStageVoteSummary: async (stageOrder: number) => {
          const summary = await mock.getStageVoteSummary(
            tenantId,
            workflowId,
            stageOrder,
          );
          if (summary) {
            return summary;
          }
          const count = await mock.countStageApprovals(
            tenantId,
            workflowId,
            stageOrder,
          );
          return {
            distinctApprovalCount: count ?? 0,
            votedActorIds: [],
            votedOnBehalfOfIds: [],
          };
        },
        findWorkflowDag: (actionKey: string) =>
          mock.findWorkflowDag(actionKey, tenantId),
        getUserRoles: (userId: string) =>
          mock.getActorApprovalContext(tenantId, userId),
        getRequesterOrgScope: (requesterId: string) =>
          mock.getUserOrgScope(tenantId, requesterId),
        persistDecisionAndWorm: async ({ worm, decision }) => {
          const kp = knowledgePrepRef();
          const wormEntry = await kp.appendWormRecord({
            tenantId: worm.tenantId,
            moduleKey: worm.entityType,
            snapshotId: worm.snapshotId ?? workflowId,
            workflowId: worm.workflowId,
            changeRequestId: worm.changeRequestId,
            action: worm.action,
            actorId: worm.actorUserId,
            beforeState:
              (worm.beforeAfterJson.before as Record<string, unknown> | null) ??
              null,
            afterState:
              (worm.beforeAfterJson.after as Record<string, unknown> | null) ??
              null,
          });
          return mock.recordWorkflowDecision({
            ...decision,
            wormAuditId: wormEntry.entryId,
          });
        },
      };

      return work(port);
    },
  );

  return mock;
}

function createMockKnowledgePrep(): {
  freezeSnapshot: ReturnType<typeof vi.fn>;
  appendWormRecord: ReturnType<typeof vi.fn>;
} {
  return {
    freezeSnapshot: vi.fn().mockResolvedValue({
      snapshotId: SNAPSHOT_ID,
      tenantId: TENANT_ID,
      moduleKey: 'PAYROLL',
      version: 2,
      stage: 'FREEZE',
      status: 'PUBLISHED',
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
      frozenHash: 'a'.repeat(64),
      payload: { rate: 1.5 },
      isStatutoryOverride: false,
      supersedesId: null,
      revertOfId: null,
      createdBy: REQUESTER_ID,
      approvedBy: APPROVER_ID,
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

function makeFieldDef(pattern: string): CustomFieldDefinitionRecord {
  return {
    fieldDefId: '88888888-8888-4888-8888-888888888888',
    tenantId: TENANT_ID,
    entityType: 'employees',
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

function makeWorkflowDag(
  overrides: Partial<WorkflowDagRecord> = {},
): WorkflowDagRecord {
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
    ...overrides,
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

describe('DynamicConfigAuditService (Layer 3 Business Logic Hardening)', () => {
  let repo: MockRepo;
  let knowledgePrep: ReturnType<typeof createMockKnowledgePrep>;
  let dynamicRbac: { evaluatePermission: ReturnType<typeof vi.fn> };
  let service: DynamicConfigAuditService;

  beforeEach(() => {
    knowledgePrep = createMockKnowledgePrep();
    repo = createMockRepository(() => knowledgePrep);
    dynamicRbac = {
      evaluatePermission: vi.fn().mockResolvedValue({
        allowed: true,
        effectiveScope: 'TENANT',
        roleVersion: 1,
        decisionCode: 'ALLOWED',
        matchedAllowGrantIds: ['g1'],
        matchedDenyGrantIds: [],
        evaluatedRoles: ['HR_ADMIN'],
      }),
    };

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
      dynamicRbac as unknown as DynamicRbacEngineService,
    );

    service = new DynamicConfigAuditService(
      customFields,
      workflowDag,
      sandbox,
      wormReport,
    );
  });

  describe('ReDoS protection, strict validationJson normalization, and tenant-scoped LRU cache', () => {
    it.each([
      '(a|aa)+$',
      '(a+)+',
      '(a*)*',
      '(\\w+)+',
      '([a-z]+)+',
      '(a+)*',
      '(a{1,5})+',
    ])('rejects unsafe ReDoS pattern %s', (pattern) => {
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
    });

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

    it('strictly rejects unknown validationJson keys and aliases maxLength->max / minLength->min', async () => {
      repo.saveCustomFieldDefinition.mockImplementation(async (arg) => ({
        fieldDefId: 'fd-1',
        ...arg,
        version: 1,
        createdAt: new Date(),
      }));

      const saved = await service.registerCustomField({
        tenantId: TENANT_ID,
        entityType: 'employees',
        fieldKey: 'legacy_code',
        labelEn: 'Legacy Code',
        labelKh: 'កូដចាស់',
        dataType: 'STRING',
        validationJson: { minLength: 2, maxLength: 8 },
        sensitivity: 'Basic',
      });
      expect(saved.validationJson).toEqual({ min: 2, max: 8 });

      await expect(
        service.registerCustomField({
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'bad_rules',
          labelEn: 'Bad',
          labelKh: 'មិនល្អ',
          dataType: 'STRING',
          validationJson: {
            bogusKey: true,
          } as unknown as CustomFieldValidationRules,
          sensitivity: 'Basic',
        }),
      ).rejects.toThrow(BadRequestException);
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

      expect(
        customFields.validatePayload(
          TENANT_ID,
          [makeFieldDef('^[A-Z]+$')],
          { badge_code: '123' },
        ).valid,
      ).toBe(false);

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

    it('rejects registration with an unsafe regex before persisting', async () => {
      await expect(
        service.registerCustomField({
          tenantId: TENANT_ID,
          entityType: 'employees',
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

  describe('Four-Eyes Approval DAG: Sybil Prevention, Stage Role/Delegation & CANCEL Auth', () => {
    it('blocks self-approval in evaluateStageTransition and decideApproval (case-insensitive UUID) and appends WORM SoD denial audit (DCA-01)', async () => {
      const evalRes = await service.evaluateStageTransition({
        actionKey: 'PAYROLL_RULE_CHANGE',
        tenantId: TENANT_ID,
        requesterId: REQUESTER_ID.toLowerCase(),
        actorUserId: REQUESTER_ID.toUpperCase(),
        currentStageOrder: 1,
        currentState: 'PENDING',
        decision: 'APPROVE',
        expectedTargetVersion: 1,
        actualTargetVersion: 1,
      });

      expect(evalRes.allowed).toBe(false);
      expect(evalRes.reason).toContain('Four-Eyes SoD violation');
      expect(repo.appendWormAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          action: 'APPROVAL_SOD_DENIED',
          entityType: 'APPROVAL_ROUTING',
        }),
      );

      repo.appendWormAuditEntry.mockClear();
      repo.findWorkflowInstanceById.mockResolvedValue(makeWorkflowInstance());
      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID.toUpperCase(),
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(repo.recordWorkflowDecision).not.toHaveBeenCalled();
      expect(knowledgePrep.appendWormRecord).not.toHaveBeenCalled();
      expect(repo.appendWormAuditEntry).toHaveBeenCalledTimes(1);
      expect(repo.appendWormAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          action: 'APPROVAL_SOD_DENIED',
        }),
      );
    });

    it('enforces BRANCH, GROUP, and SELF RBAC scope on listPendingApprovals, decideApproval, and evaluateStageTransition (DCA-01)', async () => {
      const otherBranchId = 'ffffffff-1111-4111-8111-111111111111';
      const otherDeptId = 'eeeeeeee-1111-4111-8111-111111111111';

      // BRANCH actor without actorBranchId fails closed on listPendingApprovals
      expect(() =>
        service.listPendingApprovals(TENANT_ID, {}, {
          effectiveScope: 'BRANCH',
          actorUserId: APPROVER_ID,
          actorEmployeeId: EMP_A_ID,
          actorBranchId: null,
          actorDepartmentId: null,
        }),
      ).toThrow(ForbiddenException);

      // GROUP actor without actorDepartmentId fails closed
      expect(() =>
        service.listPendingApprovals(TENANT_ID, {}, {
          effectiveScope: 'GROUP',
          actorUserId: APPROVER_ID,
          actorEmployeeId: EMP_A_ID,
          actorBranchId: BRANCH_A_ID,
          actorDepartmentId: null,
        }),
      ).toThrow(ForbiddenException);

      // BRANCH actor deciding cross-branch workflow -> ForbiddenException
      repo.findWorkflowInstanceById.mockResolvedValue(makeWorkflowInstance());
      repo.getUserOrgScope.mockResolvedValueOnce({
        userId: REQUESTER_ID,
        employeeId: EMP_A_ID,
        branchId: otherBranchId,
        departmentId: DEPT_A_ID,
      });
      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: APPROVER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          scopeContext: {
            effectiveScope: 'BRANCH',
            actorUserId: APPROVER_ID,
            actorEmployeeId: EMP_A_ID,
            actorBranchId: BRANCH_A_ID,
            actorDepartmentId: null,
          },
        }),
      ).rejects.toThrow(ForbiddenException);

      // GROUP actor evaluating cross-department requester -> ForbiddenException
      repo.getUserOrgScope.mockResolvedValueOnce({
        userId: REQUESTER_ID,
        employeeId: EMP_A_ID,
        branchId: BRANCH_A_ID,
        departmentId: otherDeptId,
      });
      await expect(
        service.evaluateStageTransition({
          actionKey: 'PAYROLL_RULE_CHANGE',
          tenantId: TENANT_ID,
          requesterId: REQUESTER_ID,
          actorUserId: APPROVER_ID,
          currentStageOrder: 1,
          currentState: 'PENDING',
          decision: 'APPROVE',
          expectedTargetVersion: 1,
          actualTargetVersion: 1,
          scopeContext: {
            effectiveScope: 'GROUP',
            actorUserId: APPROVER_ID,
            actorEmployeeId: EMP_A_ID,
            actorBranchId: BRANCH_A_ID,
            actorDepartmentId: DEPT_A_ID,
          },
        }),
      ).rejects.toThrow(ForbiddenException);

      // SELF scope cannot APPROVE
      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: APPROVER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          scopeContext: {
            effectiveScope: 'SELF',
            actorUserId: APPROVER_ID,
            actorEmployeeId: EMP_A_ID,
            actorBranchId: BRANCH_A_ID,
            actorDepartmentId: DEPT_A_ID,
          },
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('bulkDecideApprovals isolates per-item RBAC scope, Four-Eyes SoD (+ WORM audit), APPROVAL_TARGET_STALE, NOT_FOUND, and ALREADY_DECIDED errors', async () => {
      const wfOk = '55555555-5555-4555-8555-555555555501';
      const wfSod = '55555555-5555-4555-8555-555555555502';
      const wfCrossBranch = '55555555-5555-4555-8555-555555555503';
      const wfMissing = '55555555-5555-4555-8555-555555555504';
      const wfAlreadyApproved = '55555555-5555-4555-8555-555555555505';
      const wfStale = '55555555-5555-4555-8555-555555555506';
      const otherBranchRequester = '99999999-1111-4111-8111-111111111111';

      repo.findWorkflowDag.mockResolvedValue(makeWorkflowDag());
      repo.findWorkflowInstanceById.mockImplementation(
        async (_t: string, id: string) => {
          if (id === wfOk) {
            return makeWorkflowInstance({ workflowId: wfOk, targetVersion: 4 });
          }
          if (id === wfSod) {
            return makeWorkflowInstance({
              workflowId: wfSod,
              requesterId: APPROVER_ID.toUpperCase(),
            });
          }
          if (id === wfCrossBranch) {
            return makeWorkflowInstance({
              workflowId: wfCrossBranch,
              requesterId: otherBranchRequester,
            });
          }
          if (id === wfAlreadyApproved) {
            return makeWorkflowInstance({
              workflowId: wfAlreadyApproved,
              decision: 'APPROVED',
            });
          }
          if (id === wfStale) {
            return makeWorkflowInstance({
              workflowId: wfStale,
              targetVersion: 5,
            });
          }
          return null;
        },
      );
      repo.getUserOrgScope.mockImplementation(
        async (_t: string, uid: string) => {
          if (uid === otherBranchRequester) {
            return {
              userId: uid,
              employeeId: 'e-other',
              branchId: 'ffffffff-1111-4111-8111-111111111111',
              departmentId: DEPT_A_ID,
            };
          }
          return {
            userId: uid,
            employeeId: EMP_A_ID,
            branchId: BRANCH_A_ID,
            departmentId: DEPT_A_ID,
          };
        },
      );
      repo.recordWorkflowDecision.mockResolvedValue({
        instance: makeWorkflowInstance({
          workflowId: wfOk,
          decision: 'APPROVED',
        }),
        actionLog: {
          actionLogId: 'al-bulk',
          tenantId: TENANT_ID,
          workflowId: wfOk,
          stageOrder: 1,
          actorUserId: APPROVER_ID,
          onBehalfOfId: null,
          decision: 'APPROVED',
          channel: 'WEB',
          comment: 'Approved',
          wormAuditId: 'w-bulk',
          decidedAt: new Date(),
        },
      });

      const res = await service.bulkDecideApprovals({
        tenantId: TENANT_ID,
        actorUserId: APPROVER_ID,
        items: [
          { id: wfOk, expectedTargetVersion: 4 },
          { id: wfSod, expectedTargetVersion: 2 },
          { id: wfCrossBranch, expectedTargetVersion: 2 },
          { id: wfMissing, expectedTargetVersion: 1 },
          { id: wfAlreadyApproved, expectedTargetVersion: 2 },
          { id: wfStale, expectedTargetVersion: 3 },
        ],
        decision: 'APPROVE',
        comment: 'Batch decision',
        scopeContext: {
          effectiveScope: 'BRANCH',
          actorUserId: APPROVER_ID,
          actorEmployeeId: EMP_A_ID,
          actorBranchId: BRANCH_A_ID,
          actorDepartmentId: DEPT_A_ID,
        },
      });

      expect(res.total).toBe(6);
      expect(res.succeeded).toBe(1);
      expect(res.failed).toBe(5);
      expect(res.results[0]).toMatchObject({
        id: wfOk,
        status: BulkItemStatus.SUCCEEDED,
        ok: true,
      });
      expect(res.results[1]).toMatchObject({
        id: wfSod,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'FOUR_EYES_VIOLATION',
      });
      expect(res.results[2]).toMatchObject({
        id: wfCrossBranch,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'SCOPE_VIOLATION',
      });
      expect(res.results[3]).toMatchObject({
        id: wfMissing,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'NOT_FOUND',
      });
      expect(res.results[4]).toMatchObject({
        id: wfAlreadyApproved,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'ALREADY_DECIDED',
      });
      expect(res.results[5]).toMatchObject({
        id: wfStale,
        status: BulkItemStatus.FAILED,
        ok: false,
        errorCode: 'APPROVAL_TARGET_STALE',
      });
      expect(repo.appendWormAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          workflowId: wfSod,
          action: 'APPROVAL_SOD_DENIED',
        }),
      );
    });

    it('approves with an eligible distinct approver, persists action log, and appends WORM record', async () => {
      const instance = makeWorkflowInstance();
      repo.findWorkflowInstanceById.mockResolvedValue(instance);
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

    it('rejects duplicate votes by the same actorUserId on the same stage (Sybil defense)', async () => {
      const instance = makeWorkflowInstance();
      repo.findWorkflowInstanceById.mockResolvedValue(instance);
      repo.findWorkflowDag.mockResolvedValue(
        makeWorkflowDag({
          stages: [
            {
              stageId: 'stage-1',
              tenantId: TENANT_ID,
              policyId: '99999999-9999-4999-8999-999999999999',
              stageOrder: 1,
              mode: 'PAR_ALL',
              quorum: 2,
              approverType: 'ROLE',
              approverRef: 'HR_DIRECTOR',
              slaHours: 24,
              escalateToRef: null,
              allowInlineEdit: false,
            },
          ],
        }),
      );
      repo.getStageVoteSummary.mockResolvedValue({
        distinctApprovalCount: 1,
        votedActorIds: [APPROVER_ID],
        votedOnBehalfOfIds: [],
      });

      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: APPROVER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ConflictException);

      expect(repo.recordWorkflowDecision).not.toHaveBeenCalled();
    });

    it('rejects actors lacking currentStage.approverRef role, allows valid delegation, and blocks delegator+delegatee double-voting', async () => {
      const instance = makeWorkflowInstance();
      repo.findWorkflowInstanceById.mockResolvedValue(instance);
      const dagWithDelegation = makeWorkflowDag({
        stages: [
          {
            stageId: 'stage-1',
            tenantId: TENANT_ID,
            policyId: '99999999-9999-4999-8999-999999999999',
            stageOrder: 1,
            mode: 'PAR_ALL',
            quorum: 2,
            approverType: 'ROLE',
            approverRef: 'OWNER',
            slaHours: 24,
            escalateToRef: null,
            allowInlineEdit: false,
          },
        ],
        activeDelegations: [
          {
            delegationId: 'del-1',
            tenantId: TENANT_ID,
            fromUserId: APPROVER_ID,
            toUserId: DELEGATE_ID,
            actionKeys: ['PAYROLL_RULE_CHANGE'],
            validFrom: new Date('2025-01-01T00:00:00Z'),
            validTo: new Date('2027-12-31T00:00:00Z'),
            isActive: true,
          },
        ],
      });
      repo.findWorkflowDag.mockResolvedValue(dagWithDelegation);

      repo.getActorApprovalContext.mockImplementation(
        async (_t: string, uid: string) => {
          if (uid === APPROVER_ID) {
            return { roleNames: ['OWNER'], roleIds: [] };
          }
          return { roleNames: ['EMPLOYEE'], roleIds: [] };
        },
      );

      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: SECOND_APPROVER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ForbiddenException);

      repo.recordWorkflowDecision.mockResolvedValueOnce({
        instance: { ...instance, decision: 'PENDING' },
        actionLog: {
          actionLogId: 'log-del',
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          actorUserId: DELEGATE_ID,
          onBehalfOfId: APPROVER_ID,
          decision: 'APPROVED',
          channel: 'WEB',
          comment: null,
          wormAuditId: 'w1',
          decidedAt: new Date(),
        },
      });

      const delegatedRes = await service.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: DELEGATE_ID,
        decision: 'APPROVE',
        actualTargetVersion: 2,
      });
      expect(delegatedRes.transition.allowed).toBe(true);
      expect(delegatedRes.transition.actedOnBehalfOfId).toBe(APPROVER_ID);

      repo.getStageVoteSummary.mockResolvedValueOnce({
        distinctApprovalCount: 1,
        votedActorIds: [DELEGATE_ID],
        votedOnBehalfOfIds: [APPROVER_ID],
      });
      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: APPROVER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ConflictException);

      repo.getStageVoteSummary.mockResolvedValueOnce({
        distinctApprovalCount: 1,
        votedActorIds: [APPROVER_ID],
        votedOnBehalfOfIds: [],
      });
      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: DELEGATE_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('restricts CANCEL strictly to requesterId or OWNER/HR_ADMIN', async () => {
      const instance = makeWorkflowInstance();
      repo.findWorkflowInstanceById.mockResolvedValue(instance);

      repo.getActorApprovalContext.mockResolvedValueOnce({
        roleNames: ['BRANCH_MANAGER'],
        roleIds: [],
      });
      await expect(
        service.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: SECOND_APPROVER_ID,
          decision: 'CANCEL',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ForbiddenException);

      repo.getActorApprovalContext.mockResolvedValueOnce({
        roleNames: ['EMPLOYEE'],
        roleIds: [],
      });
      repo.recordWorkflowDecision.mockResolvedValueOnce({
        instance: { ...instance, decision: 'CANCELLED', approverId: null },
        actionLog: {
          actionLogId: 'log-cancel',
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          actorUserId: REQUESTER_ID,
          onBehalfOfId: null,
          decision: 'CANCELLED',
          channel: 'WEB',
          comment: 'Cancelled',
          wormAuditId: 'w2',
          decidedAt: new Date(),
        },
      });
      const selfCancel = await service.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: REQUESTER_ID,
        decision: 'CANCEL',
        actualTargetVersion: 2,
      });
      expect(selfCancel.transition.nextState).toBe('CANCELLED');

      repo.getActorApprovalContext.mockResolvedValueOnce({
        roleNames: ['HR_ADMIN'],
        roleIds: [],
      });
      repo.recordWorkflowDecision.mockResolvedValueOnce({
        instance: {
          ...instance,
          decision: 'CANCELLED',
          approverId: APPROVER_ID,
        },
        actionLog: {
          actionLogId: 'log-cancel-admin',
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          stageOrder: 1,
          actorUserId: APPROVER_ID,
          onBehalfOfId: null,
          decision: 'CANCELLED',
          channel: 'WEB',
          comment: 'Admin cancel',
          wormAuditId: 'w3',
          decidedAt: new Date(),
        },
      });
      const adminCancel = await service.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: APPROVER_ID,
        decision: 'CANCEL',
        actualTargetVersion: 2,
      });
      expect(adminCancel.transition.nextState).toBe('CANCELLED');
    });

    it('auto-invalidates stale approvals when targetVersion mismatches', async () => {
      const instance = makeWorkflowInstance({ targetVersion: 2 });
      repo.findWorkflowInstanceById.mockResolvedValue(instance);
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

  describe('microdiff sandbox, Snapshot Freeze SoD governance, and forward-only rollback', () => {
    it('computes microdiff changes and saves a sandboxed draft snapshot with entityType', async () => {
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
          entityType: input.entityType,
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
      expect(result.persisted.snapshot.entityType).toBe('payroll_rule');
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

    it('prepares a forward-only rollback referencing revertOfId and using stored snapshot rulePayload', async () => {
      repo.findSnapshotById.mockResolvedValue({
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        entityType: 'payroll_rule',
        versionTag: 'v1',
        rulePayload: { otRate: 1.5 },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'a'.repeat(64),
        isStatutoryOverride: false,
        status: 'PUBLISHED',
        supersedesId: null,
        revertOfId: null,
        sandboxDiffJson: [],
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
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
        rollbackTargetPayload: { otRate: 999.0 }, // spoofed payload must be ignored
        summaryEn: 'Rollback OT multiplier',
        summaryKh: 'ត្រឡប់អត្រាថែមម៉ោង',
        validFrom: new Date('2026-03-01T00:00:00Z'),
        requestedById: APPROVER_ID,
      });

      expect(result.hasChanges).toBe(true);
      expect(repo.saveSnapshotAndDiff).toHaveBeenCalledWith(
        expect.objectContaining({
          revertOfId: SNAPSHOT_ID,
          rulePayload: { otRate: 1.5 },
        }),
      );
      expect(repo.appendWormAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          action: 'SNAPSHOT_ROLLBACK_PREPARED',
          entityType: 'PAYROLL',
        }),
      );
    });

    it('rejects rollback targeting REJECTED/SANDBOXED snapshots, logs WORM on freeze SoD denial, and exports flattened UTF-8 BOM snapshot CSV', async () => {
      repo.findSnapshotById.mockResolvedValueOnce({
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        versionTag: 'v-draft',
        rulePayload: { otRate: 1.5 },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'a'.repeat(64),
        isStatutoryOverride: false,
        status: 'SANDBOXED',
        supersedesId: null,
        revertOfId: null,
        sandboxDiffJson: [],
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      await expect(
        service.prepareRollbackSnapshot({
          tenantId: TENANT_ID,
          moduleKey: 'PAYROLL',
          entityType: 'payroll_rule',
          targetSnapshotId: SNAPSHOT_ID,
          newVersionTag: 'v3-rb',
          baseVersion: 2,
          currentPayload: { otRate: 2.0 },
          rollbackTargetPayload: { otRate: 1.5 },
          summaryEn: 'Bad target',
          summaryKh: 'គោលដៅមិនត្រឹមត្រូវ',
          validFrom: new Date('2026-03-01T00:00:00Z'),
          requestedById: APPROVER_ID,
        }),
      ).rejects.toThrow(ConflictException);

      // Case-insensitive UUID self-freeze rejected + WORM SNAPSHOT_FREEZE_SOD_DENIED written
      repo.findSnapshotById.mockResolvedValueOnce({
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        entityType: 'statutory_policy',
        versionTag: 'v2-draft',
        rulePayload: { ot: { rate: '=2.0' }, label: '  +Formula' },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'd'.repeat(64),
        isStatutoryOverride: false,
        status: 'SANDBOXED',
        supersedesId: null,
        revertOfId: null,
        sandboxDiffJson: [],
        version: 2,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        createdByUserId: REQUESTER_ID.toLowerCase(),
      });
      // Workflow with approverId === null must NOT satisfy Four-Eyes SoD
      repo.findRulePublishWorkflowsForSnapshot.mockResolvedValueOnce([
        makeWorkflowInstance({
          targetEntityType: 'rule.publish',
          decision: 'APPROVED',
          approverId: null,
        }),
      ]);
      await expect(
        service.freezeSnapshotById(
          TENANT_ID,
          SNAPSHOT_ID,
          REQUESTER_ID.toUpperCase(),
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.appendWormAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          snapshotId: SNAPSHOT_ID,
          action: 'SNAPSHOT_FREEZE_SOD_DENIED',
        }),
      );

      // Snapshot CSV export flattens nested payload with UTF-8 BOM + CWE-1236 neutralization
      repo.findSnapshotById.mockResolvedValueOnce({
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        entityType: 'statutory_policy',
        versionTag: 'v2.0',
        rulePayload: { ot: { rate: '=2.0' }, label: '  +Formula' },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'd'.repeat(64),
        isStatutoryOverride: false,
        status: 'PUBLISHED',
        supersedesId: null,
        revertOfId: null,
        sandboxDiffJson: [],
        version: 2,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      const snapExport = await service.exportSnapshotCsv(TENANT_ID, SNAPSHOT_ID);
      expect(snapExport.csv.startsWith(UTF8_BOM)).toBe(true);
      expect(snapExport.frozenHash).toBe('d'.repeat(64));
      expect(snapExport.csv).toContain("ot.rate,'=2.0");
      expect(snapExport.csv).toContain("label,'  +Formula");

      repo.findSnapshotById.mockResolvedValueOnce(null);
      await expect(
        service.exportSnapshotCsv(TENANT_ID, SNAPSHOT_ID),
      ).rejects.toThrow(NotFoundException);
    });

    it('rejects rollback when targetSnapshotId does not exist or moduleKey mismatches', async () => {
      repo.findSnapshotById.mockResolvedValueOnce(null);
      await expect(
        service.prepareRollbackSnapshot({
          tenantId: TENANT_ID,
          moduleKey: 'PAYROLL',
          entityType: 'payroll_rule',
          targetSnapshotId: SNAPSHOT_ID,
          newVersionTag: 'v3-rollback',
          baseVersion: 2,
          currentPayload: { otRate: 2.0 },
          rollbackTargetPayload: { otRate: 1.5 },
          summaryEn: 'Missing target',
          summaryKh: 'បាត់គោលដៅ',
          validFrom: new Date('2026-03-01T00:00:00Z'),
          requestedById: APPROVER_ID,
        }),
      ).rejects.toThrow(/not found/i);

      repo.findSnapshotById.mockResolvedValueOnce({
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'LEAVE_POLICY',
        versionTag: 'v1',
        rulePayload: { days: 18 },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'a'.repeat(64),
        isStatutoryOverride: false,
        status: 'PUBLISHED',
        supersedesId: null,
        revertOfId: null,
        sandboxDiffJson: [],
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      });
      await expect(
        service.prepareRollbackSnapshot({
          tenantId: TENANT_ID,
          moduleKey: 'PAYROLL',
          entityType: 'payroll_rule',
          targetSnapshotId: SNAPSHOT_ID,
          newVersionTag: 'v3-rollback',
          baseVersion: 2,
          currentPayload: { otRate: 2.0 },
          rollbackTargetPayload: { otRate: 1.5 },
          summaryEn: 'Mismatch',
          summaryKh: 'ខុសគ្នា',
          validFrom: new Date('2026-03-01T00:00:00Z'),
          requestedById: APPROVER_ID,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('enforces Four-Eyes SoD on freezeSnapshotById unless an APPROVED rule.publish workflow exists, and promotes atomically', async () => {
      const source: RuleSnapshotRecord = {
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        entityType: 'statutory_policy',
        versionTag: 'v1',
        rulePayload: { rate: 1.5 },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash: 'd'.repeat(64),
        isStatutoryOverride: true,
        status: 'SANDBOXED',
        supersedesId: '00000000-0000-4000-8000-000000000001',
        revertOfId: '00000000-0000-4000-8000-000000000002',
        sandboxDiffJson: [],
        version: 1,
        createdAt: new Date('2026-01-01T00:00:00Z'),
        createdByUserId: REQUESTER_ID,
        changeRequestId: 'cr-100',
      };
      repo.findSnapshotById.mockResolvedValue(source);

      await expect(
        service.freezeSnapshotById(TENANT_ID, SNAPSHOT_ID, REQUESTER_ID),
      ).rejects.toThrow(ForbiddenException);
      expect(knowledgePrep.freezeSnapshot).not.toHaveBeenCalled();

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
        createdBy: REQUESTER_ID,
        frozenBy: APPROVER_ID,
        snapshotId: SNAPSHOT_ID,
        isStatutoryOverride: true,
        supersedesId: '00000000-0000-4000-8000-000000000001',
        revertOfId: '00000000-0000-4000-8000-000000000002',
        approvalWorkflowId: null,
        changeRequestId: 'cr-100',
        recordWormAudit: true,
      });

      repo.findRulePublishWorkflowsForSnapshot.mockResolvedValueOnce([
        makeWorkflowInstance({
          targetEntityType: 'rule.publish',
          stepsSnapshot: { actionKey: 'rule.publish' },
          decision: 'APPROVED',
          approverId: APPROVER_ID,
        }),
      ]);
      await expect(
        service.freezeSnapshotById(TENANT_ID, SNAPSHOT_ID, REQUESTER_ID),
      ).resolves.toBeDefined();

      repo.findSnapshotById.mockResolvedValueOnce({
        ...source,
        status: 'PUBLISHED',
      });
      await expect(
        service.freezeSnapshotById(TENANT_ID, SNAPSHOT_ID, APPROVER_ID),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('WORM SHA-256 chain verification (with real headHash)', () => {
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

    it('surfaces the latest rowHash as headHash from verifyWormAuditChainDb', async () => {
      const latestHash = 'e'.repeat(64);
      repo.verifyWormAuditChainDb.mockResolvedValue({
        isValid: true,
        totalRows: 2,
        headHash: latestHash,
        brokenAuditId: null,
        reason:
          'WORM SHA-256 chain intact (tenant_seq + prev_hash + recomputed row_hash verified)',
      });

      const result = await service.verifyTenantWormChain(TENANT_ID);

      expect(repo.verifyWormAuditChainDb).toHaveBeenCalledWith(TENANT_ID);
      expect(result).toEqual({
        valid: true,
        entryCount: 2,
        headHash: latestHash,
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
        headHash: null,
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

    it('detects sequence gaps and missing genesis entry in verifyChainLinks', () => {
      const h1 = '1'.repeat(64);
      const h2 = '2'.repeat(64);
      const gap = service.verifyWormChainLinks([
        makeAuditRow('1', 'audit-1', GENESIS, h1),
        makeAuditRow('3', 'audit-3', h1, h2),
      ]);
      expect(gap.valid).toBe(false);
      expect(gap.brokenAtId).toBe('audit-3');
      expect(gap.reason).toContain('Sequence gap');

      const missingGenesis = service.verifyWormChainLinks([
        makeAuditRow('2', 'audit-2', h1, h2),
      ]);
      expect(missingGenesis.valid).toBe(false);
      expect(missingGenesis.brokenAtId).toBe('audit-2');
      expect(missingGenesis.reason).toContain('Missing genesis');
    });

    it('fails closed on freezeSnapshotById when createdByUserId is missing and no APPROVED rule.publish workflow exists', async () => {
      repo.findSnapshotById.mockResolvedValueOnce({
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        versionTag: 'v-legacy',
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
        createdByUserId: null,
      });

      await expect(
        service.freezeSnapshotById(TENANT_ID, SNAPSHOT_ID, APPROVER_ID),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Allowlisted Report Builder: Domain RBAC, Filter Validation & BigInt Safety', () => {
    it('maps every allowlisted entity to its canonical domain read permission', () => {
      expect(REPORT_ENTITY_DOMAIN_PERMISSION).toMatchObject({
        employees: 'core-hr:employees:read',
        payroll_cycles: 'payroll:cycles:read',
        worm_audit_logs: 'audit:worm:read',
        leave_requests: 'leave:requests:read',
        attendance_punches: 'attendance:punches:read',
      });
    });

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

    it('enforces per-entity domain RBAC permissions and intersects caller effectiveScope', async () => {
      dynamicRbac.evaluatePermission.mockResolvedValueOnce({
        allowed: false,
        effectiveScope: null,
        roleVersion: 1,
        decisionCode: 'DENIED_EXPLICIT_RULE',
        matchedAllowGrantIds: [],
        matchedDenyGrantIds: ['deny-1'],
        evaluatedRoles: ['CUSTOM_AUDITOR'],
      });

      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'payroll_cycles',
          selectFields: ['cycleId', 'periodMonth'],
          limit: 10,
          offset: 0,
          scopeContext: {
            effectiveScope: 'TENANT',
            actorUserId: APPROVER_ID,
            actorEmployeeId: EMP_A_ID,
            actorBranchId: BRANCH_A_ID,
            actorDepartmentId: DEPT_A_ID,
          },
        }),
      ).rejects.toThrow(ForbiddenException);

      dynamicRbac.evaluatePermission.mockResolvedValueOnce({
        allowed: true,
        effectiveScope: 'BRANCH',
        roleVersion: 1,
        decisionCode: 'ALLOWED',
        matchedAllowGrantIds: ['allow-branch'],
        matchedDenyGrantIds: [],
        evaluatedRoles: ['BRANCH_MANAGER'],
      });
      repo.executeReadOnlyReportQuery.mockResolvedValueOnce({
        entity: 'employees',
        rows: [],
        limit: 10,
        offset: 0,
        returnedCount: 0,
      });

      await service.runReadOnlyReportQuery({
        tenantId: TENANT_ID,
        entity: 'employees',
        selectFields: ['employeeId', 'branchId'],
        limit: 10,
        offset: 0,
        scopeContext: {
          effectiveScope: 'TENANT',
          actorUserId: APPROVER_ID,
          actorEmployeeId: EMP_A_ID,
          actorBranchId: BRANCH_A_ID,
          actorDepartmentId: DEPT_A_ID,
        },
      });

      expect(dynamicRbac.evaluatePermission).toHaveBeenLastCalledWith(
        expect.objectContaining({
          tenantId: TENANT_ID,
          userId: APPROVER_ID,
          permissionTarget: 'core-hr:employees:read',
        }),
      );
      expect(repo.executeReadOnlyReportQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({
          scopeContext: expect.objectContaining({
            effectiveScope: 'BRANCH',
            actorBranchId: BRANCH_A_ID,
          }),
        }),
      );
    });

    it('validates filter value types against column schemas (400 BadRequestException instead of Prisma 500) and converts BigInt to string', async () => {
      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'employees',
          selectFields: ['employeeId'],
          filters: { branchId: 'not-a-uuid' },
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'employees',
          selectFields: ['employeeId'],
          filters: { hireDate: 'not-a-date' },
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'attendance_punches',
          selectFields: ['punchId'],
          filters: { riskScore: 'high' },
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'payroll_cycles',
          selectFields: ['cycleId'],
          filters: { cycleStatus: 'NOT_A_VALID_STATUS' },
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.runReadOnlyReportQuery({
          tenantId: TENANT_ID,
          entity: 'worm_audit_logs',
          selectFields: ['auditId'],
          filters: { isStatutoryOverride: null },
          limit: 10,
          offset: 0,
        }),
      ).rejects.toThrow(BadRequestException);

      repo.executeReadOnlyReportQuery.mockResolvedValueOnce({
        entity: 'worm_audit_logs',
        rows: [{ auditId: 'a1', tenantSeq: 7n }],
        limit: 10,
        offset: 0,
        returnedCount: 1,
      });
      const ok = await service.runReadOnlyReportQuery({
        tenantId: TENANT_ID,
        entity: 'worm_audit_logs',
        selectFields: ['auditId', 'tenantSeq'],
        filters: {
          tenantSeq: '7',
          isStatutoryOverride: true,
          createdAt: '2026-03-15',
        },
        limit: 10,
        offset: 0,
      });
      expect(ok.rows[0].tenantSeq).toBe('7');
      expect(repo.executeReadOnlyReportQuery).toHaveBeenLastCalledWith(
        expect.objectContaining({
          filters: {
            tenantSeq: 7n,
            isStatutoryOverride: true,
            createdAt: new Date('2026-03-15T00:00:00.000Z'),
          },
        }),
      );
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

    it('exports RFC 4180 CSV with formula-injection neutralization', async () => {
      repo.executeReadOnlyReportQuery.mockResolvedValue({
        entity: 'employees',
        rows: [
          {
            employeeId: EMP_A_ID,
            employeeCode: 'EMP-001',
            fullNameEn: '=cmd|\' /C calc\'!A0',
            fullNameKh: 'សុភា, "តេស្ត"',
            status: '+ACTIVE',
          },
          {
            employeeId: 'dddddddd-1111-4111-8111-111111111111',
            employeeCode: '-BAD',
            fullNameEn: '@SUM(A1:A2)',
            fullNameKh: 'ធម្មតា',
            status: 'ACTIVE',
          },
        ],
        limit: 50,
        offset: 0,
        returnedCount: 2,
      });

      const exported = await service.exportReportCsv({
        tenantId: TENANT_ID,
        entity: 'employees',
        selectFields: ['employeeCode', 'fullNameEn', 'fullNameKh', 'status'],
        limit: 50,
        offset: 0,
      });

      expect(exported.mimeType).toBe('text/csv; charset=utf-8');
      expect(exported.rowCount).toBe(2);
      expect(exported.filename).toMatch(/^employees_export_\d{8}\.csv$/);
      expect(exported.csv.startsWith(UTF8_BOM)).toBe(true);
      expect(exported.csv).toContain("'=cmd|' /C calc'!A0");
      expect(exported.csv).toContain("'+ACTIVE");
      expect(exported.csv).toContain("'-BAD");
      expect(exported.csv).toContain("'@SUM(A1:A2)");
      expect(exported.csv).toContain('"សុភា, ""តេស្ត"""');
      expect(escapeCsvCell('=1+1')).toBe("'=1+1");
      expect(escapeCsvCell('  =SUM(A1:A2)')).toBe("'  =SUM(A1:A2)");
      expect(escapeCsvCell('\n=1+1')).toBe("\"'\\n=1+1\"".replace('\\n', '\n'));
      expect(escapeCsvCell('+1')).toBe("'+1");
      expect(escapeCsvCell('-1')).toBe("'-1");
      expect(escapeCsvCell('-1')).toBe("'-1");
      expect(escapeCsvCell('@user')).toBe("'@user");
      expect(escapeCsvCell('\t=1+1')).toBe("'\t=1+1");
      expect(escapeCsvCell('\r=1+1')).toBe("\"'\\r=1+1\"".replace('\\r', '\r'));
    });

    it('exports WORM audit logs and custom fields as UTF-8 BOM CWE-1236 CSVs with chainHeadHash and row cap', async () => {
      const chainHead = 'c'.repeat(64);
      repo.listWormAuditLogsForExport.mockResolvedValueOnce({
        chainHeadHash: chainHead,
        items: [
          {
            auditId: 'a1',
            tenantId: TENANT_ID,
            tenantSeq: '5',
            actorUserId: APPROVER_ID,
            actorKind: 'HUMAN',
            snapshotId: null,
            changeRequestId: null,
            workflowId: null,
            action: 'SNAPSHOT_FROZEN',
            entityType: 'PAYROLL',
            entityId: SNAPSHOT_ID,
            isStatutoryOverride: true,
            summaryEn: '  =HYPERLINK("http://evil")',
            summaryKh: 'សង្ខេប',
            beforeAfterJson: {},
            prevHash: GENESIS,
            rowHash: chainHead,
            createdAt: new Date('2026-06-01T00:00:00Z'),
          },
        ],
      });

      const auditExport = await service.exportWormAuditLogsCsv({
        tenantId: TENANT_ID,
        action: 'SNAPSHOT_FROZEN',
      });
      expect(auditExport.chainHeadHash).toBe(chainHead);
      expect(auditExport.rowCount).toBe(1);
      expect(auditExport.csv.startsWith(UTF8_BOM)).toBe(true);
      expect(auditExport.csv).toContain(`"'  =HYPERLINK(""http://evil"")"`);
      expect(auditExport.csv).toContain('សង្ខេប');

      // Custom fields CSV export
      repo.listCustomFieldDefinitions.mockResolvedValueOnce([
        {
          fieldDefId: 'fd-1',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'shirt_size',
          labelEn: '  =Shirt',
          labelKh: 'ទំហំអាវ',
          dataType: 'STRING',
          validationJson: { required: true },
          sensitivity: 'Basic',
          version: 1,
          createdAt: new Date('2026-06-01T00:00:00Z'),
        },
      ]);
      const cfCsv = await service.exportCustomFieldsCsv(TENANT_ID, 'employees');
      expect(cfCsv.startsWith(UTF8_BOM)).toBe(true);
      expect(cfCsv).toContain("'  =Shirt");
      expect(cfCsv).toContain('ទំហំអាវ');
    });

    it('exports WORM audit logs, custom fields, snapshots, and dynamic reports as executive styled .xlsx workbooks (PK\\x03\\x04, CWE-1236 safe, Khmer intact) + csv fallback', async () => {
      const PK_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
      const chainHead = 'd'.repeat(64);
      const frozenHash = 'e'.repeat(64);

      // 1. WORM Audit Logs .xlsx + .csv
      repo.listWormAuditLogsForExport.mockResolvedValue({
        chainHeadHash: chainHead,
        items: [
          {
            auditId: 'a1',
            tenantId: TENANT_ID,
            tenantSeq: '42',
            actorUserId: APPROVER_ID,
            actorKind: 'HUMAN',
            snapshotId: null,
            changeRequestId: null,
            workflowId: null,
            action: 'SNAPSHOT_FROZEN',
            entityType: 'PAYROLL',
            entityId: SNAPSHOT_ID,
            isStatutoryOverride: true,
            summaryEn: '  =HYPERLINK("http://evil")',
            summaryKh: 'សង្ខេបការអនុម័ត',
            beforeAfterJson: {},
            prevHash: GENESIS,
            rowHash: chainHead,
            createdAt: new Date('2026-06-01T00:00:00Z'),
          },
        ],
      });

      const auditXlsx = await service.exportWormAuditLogs({
        tenantId: TENANT_ID,
        action: 'SNAPSHOT_FROZEN',
      });
      expect(auditXlsx.format).toBe('xlsx');
      expect(auditXlsx.mimeType).toBe(XLSX_MIME_TYPE);
      expect(auditXlsx.filename).toBe('nexhr-worm-audit-logs.xlsx');
      expect(auditXlsx.chainHeadHash).toBe(chainHead);
      expect(Buffer.isBuffer(auditXlsx.xlsxBuffer)).toBe(true);
      expect(auditXlsx.xlsxBuffer!.subarray(0, 4)).toEqual(PK_MAGIC);
      const auditZip = inspectZipSafety(auditXlsx.xlsxBuffer!);
      expect(auditZip.entries).toContain('xl/workbook.xml');
      const parsedAudit = await parseSpreadsheetUpload(
        { buffer: auditXlsx.xlsxBuffer!, fileName: auditXlsx.filename },
        { maxRows: 100, headerRowNumber: 3 },
      );
      // 1 data row + 1 executive footerNote row carrying the full SHA-256 chain head digest
      expect(parsedAudit.totalRows).toBe(2);
      expect(parsedAudit.rows[0].values['Seq #']).toBe('42');
      expect(parsedAudit.rows[0].values['Summary (EN)']).toBe(
        `'  =HYPERLINK("http://evil")`,
      );
      expect(parsedAudit.rows[0].values['សង្ខេប (KH)']).toBe('សង្ខេបការអនុម័ត');
      expect(parsedAudit.rows[0].values['Row SHA-256 Hash']).toBe(chainHead);
      expect(parsedAudit.rows[1].values['Seq #']).toContain(chainHead);

      const auditCsvFallback = await service.exportWormAuditLogs(
        { tenantId: TENANT_ID, action: 'SNAPSHOT_FROZEN' },
        'csv',
      );
      expect(auditCsvFallback.format).toBe('csv');
      expect(auditCsvFallback.mimeType).toBe(CSV_MIME_TYPE);
      expect(auditCsvFallback.csv?.startsWith(UTF8_BOM)).toBe(true);
      expect(auditCsvFallback.chainHeadHash).toBe(chainHead);

      // 2. Custom Fields .xlsx + .csv
      repo.listCustomFieldDefinitions.mockResolvedValue([
        {
          fieldDefId: 'fd-1',
          tenantId: TENANT_ID,
          entityType: 'employees',
          fieldKey: 'shirt_size',
          labelEn: '  =Shirt',
          labelKh: 'ទំហំអាវ',
          dataType: 'STRING',
          validationJson: { required: true },
          sensitivity: 'Basic',
          version: 3,
          createdAt: new Date('2026-06-01T00:00:00Z'),
        },
      ]);
      const cfXlsx = await service.exportCustomFields(TENANT_ID, 'employees');
      expect(cfXlsx.format).toBe('xlsx');
      expect(cfXlsx.mimeType).toBe(XLSX_MIME_TYPE);
      expect(cfXlsx.filename).toBe('nexhr-custom-fields.xlsx');
      expect(cfXlsx.xlsxBuffer!.subarray(0, 4)).toEqual(PK_MAGIC);
      expect(inspectZipSafety(cfXlsx.xlsxBuffer!).entryCount).toBeGreaterThan(3);
      const parsedCf = await parseSpreadsheetUpload(
        { buffer: cfXlsx.xlsxBuffer!, fileName: cfXlsx.filename },
        { maxRows: 100, headerRowNumber: 3 },
      );
      expect(parsedCf.totalRows).toBe(1);
      expect(parsedCf.rows[0].values['Label (EN)']).toBe("'  =Shirt");
      expect(parsedCf.rows[0].values['ស្លាក (KH)']).toBe('ទំហំអាវ');
      expect(parsedCf.rows[0].values['Version']).toBe('3');

      const cfCsvFallback = await service.exportCustomFields(
        TENANT_ID,
        'employees',
        {},
        'csv',
      );
      expect(cfCsvFallback.format).toBe('csv');
      expect(cfCsvFallback.csv?.startsWith(UTF8_BOM)).toBe(true);

      // 3. Knowledge Rule Snapshot .xlsx + .csv
      repo.findSnapshotById.mockResolvedValueOnce({
        snapshotId: SNAPSHOT_ID,
        tenantId: TENANT_ID,
        moduleKey: 'PAYROLL',
        entityType: 'payroll_rule',
        versionTag: 'v2026.1',
        rulePayload: {
          overtime: { nightWindow: '22:00-05:00', note: '=CMD()' },
          nssfRate: 0.02,
        },
        validFrom: new Date('2026-01-01T00:00:00Z'),
        validTo: null,
        frozenHash,
        isStatutoryOverride: false,
        status: 'PUBLISHED',
        supersedesId: null,
        revertOfId: null,
        sandboxDiffJson: null,
        version: 2,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      } satisfies RuleSnapshotRecord);

      const snapXlsx = await service.exportSnapshot(TENANT_ID, SNAPSHOT_ID);
      expect(snapXlsx.format).toBe('xlsx');
      expect(snapXlsx.mimeType).toBe(XLSX_MIME_TYPE);
      expect(snapXlsx.frozenHash).toBe(frozenHash);
      expect(snapXlsx.filename).toBe('nexhr-snapshot-payroll-v2026.1.xlsx');
      expect(snapXlsx.xlsxBuffer!.subarray(0, 4)).toEqual(PK_MAGIC);
      expect(inspectZipSafety(snapXlsx.xlsxBuffer!).entries).toContain(
        'xl/worksheets/sheet1.xml',
      );
      const parsedSnap = await parseSpreadsheetUpload(
        { buffer: snapXlsx.xlsxBuffer!, fileName: snapXlsx.filename },
        { maxRows: 100, headerRowNumber: 3 },
      );
      // 3 flattened policy entry rows + 1 executive footerNote row carrying the frozenHash digest
      expect(parsedSnap.totalRows).toBe(4);
      const noteRow = parsedSnap.rows.find(
        (r) => r.values['Policy Entry Key'] === 'overtime.note',
      );
      expect(noteRow?.values['Policy Entry Value']).toBe("'=CMD()");
      expect(noteRow?.values['Frozen SHA-256 Hash']).toBe(frozenHash);
      expect(parsedSnap.rows[3].values['Snapshot ID']).toContain(frozenHash);

      repo.findSnapshotById.mockResolvedValueOnce(null);
      await expect(
        service.exportSnapshot(TENANT_ID, SNAPSHOT_ID),
      ).rejects.toThrow(NotFoundException);

      // 4. Dynamic Report Builder POST /config/reports/export — .xlsx default (base64) + .csv fallback
      repo.executeReadOnlyReportQuery.mockResolvedValue({
        entity: 'employees',
        rows: [
          {
            employeeCode: '-BAD',
            fullNameEn: "=cmd|' /C calc'!A0",
            fullNameKh: 'សុភា តេស្ត',
            status: '+ACTIVE',
          },
          {
            employeeCode: 'EMP-002',
            fullNameEn: '@SUM(A1:A2)',
            fullNameKh: 'ធម្មតា',
            status: 'ACTIVE',
          },
        ],
        limit: 50,
        offset: 0,
        returnedCount: 2,
      });

      const reportXlsx = await service.exportReport({
        tenantId: TENANT_ID,
        entity: 'employees',
        selectFields: ['employeeCode', 'fullNameEn', 'fullNameKh', 'status'],
        limit: 50,
        offset: 0,
      });
      expect(reportXlsx.format).toBe('xlsx');
      expect(reportXlsx.mimeType).toBe(XLSX_MIME_TYPE);
      expect(reportXlsx.contentEncoding).toBe('base64');
      expect(reportXlsx.filename).toMatch(/^employees_export_\d{8}\.xlsx$/);
      expect(reportXlsx.rowCount).toBe(2);
      expect(reportXlsx.csv).toBe('');
      expect(typeof reportXlsx.contentBase64).toBe('string');

      const reportBuf = Buffer.from(reportXlsx.contentBase64!, 'base64');
      expect(reportBuf.subarray(0, 4)).toEqual(PK_MAGIC);
      expect(inspectZipSafety(reportBuf).entries).toContain('xl/styles.xml');
      const parsedReport = await parseSpreadsheetUpload(
        { buffer: reportBuf, fileName: reportXlsx.filename },
        { maxRows: 100, headerRowNumber: 3 },
      );
      expect(parsedReport.totalRows).toBe(2);
      expect(parsedReport.rows[0].values['Employee Code']).toBe("'-BAD");
      expect(parsedReport.rows[0].values['Full Name (EN)']).toBe(
        "'=cmd|' /C calc'!A0",
      );
      expect(parsedReport.rows[0].values['Full Name (KH)']).toBe('សុភា តេស្ត');
      expect(parsedReport.rows[0].values['Status']).toBe("'+ACTIVE");
      expect(parsedReport.rows[1].values['Full Name (EN)']).toBe("'@SUM(A1:A2)");

      const reportCsv = await service.exportReport(
        {
          tenantId: TENANT_ID,
          entity: 'employees',
          selectFields: ['employeeCode', 'fullNameEn', 'fullNameKh', 'status'],
          limit: 50,
          offset: 0,
        },
        'csv',
      );
      expect(reportCsv.format).toBe('csv');
      expect(reportCsv.mimeType).toBe(CSV_MIME_TYPE);
      expect(reportCsv.contentEncoding).toBe('utf-8');
      expect(reportCsv.contentBase64).toBeUndefined();
      expect(reportCsv.csv.startsWith(UTF8_BOM)).toBe(true);
    });
  });

  describe('MetaConfigService (SavedFilterView DCA-02, FeatureFlag, RoleLayoutPreference)', () => {
    let metaConfig: MetaConfigService;

    beforeEach(() => {
      metaConfig = new MetaConfigService(
        repo as unknown as IDynamicConfigRepository,
        dynamicRbac as unknown as DynamicRbacEngineService,
      );
    });

    it('enforces Dynamic RBAC (zero hardcoded role names) and private-only saved views for non-privileged users (DCA-02)', async () => {
      const denyAll = () =>
        Promise.resolve({
          allowed: false,
          effectiveScope: null,
          roleVersion: 1,
          decisionCode: 'DENIED_NO_MATCHING_GRANT' as const,
          matchedAllowGrantIds: [],
          matchedDenyGrantIds: [],
          evaluatedRoles: ['EMPLOYEE'],
        });

      const view = {
        viewId: '66666666-6666-4666-8666-666666666666',
        tenantId: TENANT_ID,
        ownerUserId: REQUESTER_ID,
        entityKey: 'employees',
        nameEn: 'My View',
        nameKh: 'ទិដ្ឋភាពរបស់ខ្ញុំ',
        queryJson: { status: 'ACTIVE' },
        columnsJson: null,
        isShared: false,
        isDefault: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      // Non-privileged employee CAN create a private view (isShared: false, isDefault: false)
      dynamicRbac.evaluatePermission.mockImplementation(denyAll);
      repo.createSavedFilterView.mockResolvedValueOnce(view);
      const createdPrivate = await metaConfig.createSavedView({
        tenantId: TENANT_ID,
        ownerUserId: REQUESTER_ID,
        entityKey: 'employees',
        nameEn: 'My View',
        nameKh: 'ទិដ្ឋភាពរបស់ខ្ញុំ',
        queryJson: { status: 'ACTIVE' },
      });
      expect(createdPrivate.isShared).toBe(false);
      expect(repo.createSavedFilterView).toHaveBeenCalledWith(
        expect.objectContaining({ isShared: false, isDefault: false }),
      );

      // Non-privileged employee CANNOT create shared or default views (DCA-02)
      await expect(
        metaConfig.createSavedView({
          tenantId: TENANT_ID,
          ownerUserId: REQUESTER_ID,
          entityKey: 'employees',
          nameEn: 'Tenant Default',
          nameKh: 'លំនាំដើម',
          queryJson: { status: 'ACTIVE' },
          isShared: true,
          isDefault: true,
        }),
      ).rejects.toThrow(ForbiddenException);

      // Non-privileged user CANNOT modify another user's private view even if actorRoleKeys claims ['OWNER', 'HR_ADMIN']!
      repo.findSavedFilterViewById.mockResolvedValue(view);
      await expect(
        metaConfig.updateSavedView(
          { tenantId: TENANT_ID, viewId: view.viewId, nameEn: 'Hacked' },
          SECOND_APPROVER_ID,
          ['OWNER', 'HR_ADMIN'],
        ),
      ).rejects.toThrow(ForbiddenException);

      // Private owner CANNOT escalate their own private view to isShared: true or isDefault: true without RBAC permission
      await expect(
        metaConfig.updateSavedView(
          { tenantId: TENANT_ID, viewId: view.viewId, isShared: true },
          REQUESTER_ID,
          ['EMPLOYEE'],
        ),
      ).rejects.toThrow(ForbiddenException);

      // Private owner CAN update their own private view (case-insensitive UUID)
      repo.updateSavedFilterView.mockResolvedValueOnce({
        ...view,
        nameEn: 'Updated',
      });
      const updated = await metaConfig.updateSavedView(
        { tenantId: TENANT_ID, viewId: view.viewId, nameEn: 'Updated' },
        REQUESTER_ID.toUpperCase(),
        ['EMPLOYEE'],
      );
      expect(updated.nameEn).toBe('Updated');

      // Demoted owner CANNOT delete a shared/default view once Dynamic RBAC permission is revoked
      repo.findSavedFilterViewById.mockResolvedValueOnce({
        ...view,
        isShared: true,
      });
      await expect(
        metaConfig.deleteSavedView(TENANT_ID, view.viewId, REQUESTER_ID, [
          'HR_ADMIN',
        ]),
      ).rejects.toThrow(ForbiddenException);

      // Custom role with Dynamic RBAC `config:views:write` CAN create shared/default views & delete views
      dynamicRbac.evaluatePermission.mockImplementation(
        async (req: { permissionTarget: string }) => ({
          allowed: req.permissionTarget === 'config:views:write',
          effectiveScope:
            req.permissionTarget === 'config:views:write' ? 'TENANT' : null,
          roleVersion: 1,
          decisionCode:
            req.permissionTarget === 'config:views:write'
              ? 'ALLOWED'
              : 'DENIED_NO_MATCHING_GRANT',
          matchedAllowGrantIds:
            req.permissionTarget === 'config:views:write' ? ['g-view'] : [],
          matchedDenyGrantIds: [],
          evaluatedRoles: ['CUSTOM_CONFIG_STEWARD'],
        }),
      );
      repo.createSavedFilterView.mockResolvedValueOnce({
        ...view,
        isShared: true,
        isDefault: true,
      });
      const sharedCreated = await metaConfig.createSavedView({
        tenantId: TENANT_ID,
        ownerUserId: APPROVER_ID,
        entityKey: 'employees',
        nameEn: 'Shared Default',
        nameKh: 'លំនាំដើមរួម',
        queryJson: {},
        isShared: true,
        isDefault: true,
      });
      expect(sharedCreated.isShared).toBe(true);

      repo.findSavedFilterViewById.mockResolvedValueOnce(view);
      repo.deleteSavedFilterView.mockResolvedValue(undefined);
      const deleted = await metaConfig.deleteSavedView(
        TENANT_ID,
        view.viewId,
        APPROVER_ID,
        ['CUSTOM_CONFIG_STEWARD'],
      );
      expect(deleted).toEqual({ deleted: true, viewId: view.viewId });

      // Explicit DENY on config:views:write fails closed immediately even if config:custom-fields:write is allowed
      dynamicRbac.evaluatePermission.mockImplementation(
        async (req: { permissionTarget: string }) => {
          if (req.permissionTarget === 'config:views:write') {
            return {
              allowed: false,
              effectiveScope: null,
              roleVersion: 1,
              decisionCode: 'DENIED_EXPLICIT_RULE',
              matchedAllowGrantIds: [],
              matchedDenyGrantIds: ['deny-views'],
              evaluatedRoles: ['HR_ADMIN'],
            };
          }
          return {
            allowed: true,
            effectiveScope: 'TENANT',
            roleVersion: 1,
            decisionCode: 'ALLOWED',
            matchedAllowGrantIds: ['g-cf'],
            matchedDenyGrantIds: [],
            evaluatedRoles: ['HR_ADMIN'],
          };
        },
      );
      await expect(
        metaConfig.createSavedView({
          tenantId: TENANT_ID,
          ownerUserId: APPROVER_ID,
          entityKey: 'employees',
          nameEn: 'Denied Shared',
          nameKh: 'បដិសេធ',
          queryJson: {},
          isShared: true,
        }),
      ).rejects.toThrow(ForbiddenException);

      // Fail closed when DynamicRbacEngineService is unavailable (no hardcoded role bypass)
      const metaNoRbac = new MetaConfigService(
        repo as unknown as IDynamicConfigRepository,
        undefined,
      );
      await expect(
        metaNoRbac.createSavedView({
          tenantId: TENANT_ID,
          ownerUserId: APPROVER_ID,
          entityKey: 'employees',
          nameEn: 'No RBAC Shared',
          nameKh: 'គ្មាន RBAC',
          queryJson: {},
          isShared: true,
        }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        metaNoRbac.upsertLayoutPreference({
          tenantId: TENANT_ID,
          surface: 'sidebar',
          actorUserId: APPROVER_ID,
          actorRoleKeys: ['OWNER'],
          roleId: '11111111-1111-4111-8111-111111111112',
          layoutJson: { collapsed: true },
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('merges RoleLayoutPreference as user > role > default and enforces config:write for roleId templates', async () => {
      repo.getActorApprovalContext.mockResolvedValue({
        roleIds: ['role-hr'],
        roleNames: ['HR_MANAGER'],
      });
      repo.findRoleLayoutPreferences.mockResolvedValue([
        {
          layoutId: 'l-role',
          tenantId: TENANT_ID,
          roleId: 'role-hr',
          userId: null,
          surface: 'sidebar',
          layoutJson: { collapsed: true, pinnedSections: ['payroll'] },
          updatedAt: new Date('2026-01-01T00:00:00Z'),
        },
        {
          layoutId: 'l-user',
          tenantId: TENANT_ID,
          roleId: null,
          userId: REQUESTER_ID,
          surface: 'sidebar',
          layoutJson: { collapsed: false },
          updatedAt: new Date('2026-01-02T00:00:00Z'),
        },
      ]);

      const merged = await metaConfig.getLayoutPreference(
        TENANT_ID,
        'sidebar',
        REQUESTER_ID,
      );
      expect(merged.source).toBe('user');
      expect(merged.layoutJson).toEqual({
        collapsed: false,
        pinnedSections: ['payroll'],
        hiddenItems: [],
        order: [],
      });

      dynamicRbac.evaluatePermission.mockResolvedValueOnce({
        allowed: false,
        effectiveScope: null,
        roleVersion: 1,
        decisionCode: 'DENY_NO_GRANT',
        matchedAllowGrantIds: [],
        matchedDenyGrantIds: [],
        evaluatedRoles: ['EMPLOYEE'],
      });
      await expect(
        metaConfig.upsertLayoutPreference({
          tenantId: TENANT_ID,
          surface: 'dashboard',
          actorUserId: REQUESTER_ID,
          roleId: 'role-hr',
          layoutJson: { columns: 2 },
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('delegates FeatureFlag upsert with audit to repository and applies branch override precedence on list', async () => {
      const flag = {
        flagId: 'flag-1',
        tenantId: TENANT_ID,
        branchId: BRANCH_A_ID,
        flagKey: 'payroll.auto_lock',
        enabled: true,
        configJson: { day: 25 },
        description: 'Auto lock payroll',
        updatedAt: new Date(),
      };
      repo.upsertFeatureFlagWithAudit.mockResolvedValue(flag);

      const saved = await metaConfig.upsertFeatureFlag({
        tenantId: TENANT_ID,
        branchId: BRANCH_A_ID,
        flagKey: 'payroll.auto_lock',
        enabled: true,
        configJson: { day: 25 },
        description: 'Auto lock payroll',
        actorUserId: APPROVER_ID,
      });
      expect(saved.enabled).toBe(true);
      expect(repo.upsertFeatureFlagWithAudit).toHaveBeenCalledTimes(1);

      repo.listFeatureFlags.mockResolvedValueOnce([
        { ...flag, flagId: 'flag-default', branchId: null, enabled: false },
        flag,
      ]);
      const effective = await metaConfig.listFeatureFlags(
        TENANT_ID,
        BRANCH_A_ID,
      );
      expect(effective).toHaveLength(1);
      expect(effective[0].enabled).toBe(true);
      expect(effective[0].branchId).toBe(BRANCH_A_ID);

      await expect(
        metaConfig.listFeatureFlags(TENANT_ID, 'not-a-uuid'),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects invalid layout surface and strips prototype keys from layoutJson', async () => {
      await expect(
        metaConfig.getLayoutPreference(
          TENANT_ID,
          'constructor' as 'sidebar',
          REQUESTER_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      repo.upsertRoleLayoutPreference.mockImplementationOnce(async (input) => ({
        layoutId: 'l-1',
        ...input,
        updatedAt: new Date(),
      }));
      const badLayout = JSON.parse(
        '{"collapsed":true,"__proto__":{"polluted":true},"nested":{"constructor":"bad"}}',
      ) as Record<string, unknown>;
      await metaConfig.upsertLayoutPreference({
        tenantId: TENANT_ID,
        surface: 'sidebar',
        actorUserId: REQUESTER_ID,
        layoutJson: badLayout,
      });
      const persisted = repo.upsertRoleLayoutPreference.mock.calls[0][0]
        .layoutJson as Record<string, unknown>;
      expect(Object.hasOwn(persisted, '__proto__')).toBe(false);
      expect(
        Object.hasOwn(persisted.nested as Record<string, unknown>, 'constructor'),
      ).toBe(false);
    });
  });
});
