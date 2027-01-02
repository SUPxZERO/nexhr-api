import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { authenticator } from 'otplib';
import { describe, expect, it, vi } from 'vitest';
import { BulkItemStatus } from '../../../../common/dto/bulk-action.dto';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import type { KnowledgePrepService } from '../../../../core/knowledge-prep/knowledge-prep.service';
import type {
  ApprovalWorkflowInstanceRecord,
  IDynamicConfigRepository,
  WorkflowDagRecord,
} from '../../data-access/interfaces/dynamic-config.repository.interface';
import {
  validateApprovalPolicyConditions,
  validateCambodiaStatutoryFloors,
} from './approval-condition-validator';
import { ApprovalWorkflowDagService } from './approval-workflow-dag.service';
import { SandboxRollbackGovernanceService } from './sandbox-rollback-governance.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REQUESTER_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '22222222-2222-4222-8222-333333333333';
const APPROVER_ID = '33333333-3333-4333-8333-333333333333';
const DELEGATE_ID = '44444444-4444-4444-8444-444444444444';
const WORKFLOW_ID = '55555555-5555-4555-8555-555555555555';
const POLICY_V1_ID = '99999999-9999-4999-8999-999999999901';
const BRANCH_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const DEPT_ID = 'bbbbbbbb-1111-4111-8111-111111111111';

function makeDag(overrides: Partial<WorkflowDagRecord> = {}): WorkflowDagRecord {
  return {
    policy: {
      policyId: POLICY_V1_ID,
      tenantId: TENANT_ID,
      actionKey: 'LEAVE_APPROVAL',
      requireApproval: true,
      allowTelegramTap: true,
      requireStepUpMfa: false,
      conditionsJson: { days: { gte: 3 } },
      priority: 10,
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validTo: null,
      version: 1,
    },
    stages: [
      {
        stageId: 'st-v1-1',
        tenantId: TENANT_ID,
        policyId: POLICY_V1_ID,
        stageOrder: 1,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'BRANCH_MANAGER',
        slaHours: 24,
        escalateToRef: 'HR_DIRECTOR',
        allowInlineEdit: false,
      },
      {
        stageId: 'st-v1-2',
        tenantId: TENANT_ID,
        policyId: POLICY_V1_ID,
        stageOrder: 2,
        mode: 'SEQ',
        quorum: 1,
        approverType: 'ROLE',
        approverRef: 'HR_DIRECTOR',
        slaHours: 48,
        escalateToRef: 'OWNER',
        allowInlineEdit: false,
      },
    ],
    activeDelegations: [],
    ...overrides,
  };
}

function makeInstance(
  overrides: Partial<ApprovalWorkflowInstanceRecord> = {},
): ApprovalWorkflowInstanceRecord {
  const dag = makeDag();
  return {
    workflowId: WORKFLOW_ID,
    tenantId: TENANT_ID,
    snapshotId: null,
    changeRequestId: null,
    actionKey: 'LEAVE_APPROVAL',
    policyId: POLICY_V1_ID,
    policyVersion: 1,
    requesterId: REQUESTER_ID,
    subjectUserId: null,
    branchId: BRANCH_ID,
    departmentId: DEPT_ID,
    approverId: null,
    delegatedFromId: null,
    targetEntityType: 'LEAVE_REQUEST',
    targetEntityId: '66666666-6666-4666-8666-666666666666',
    targetVersion: 2,
    payloadHash: 'a'.repeat(64),
    currentStage: 1,
    totalStages: 2,
    revisionTargetStage: null,
    soloOwnerOverride: false,
    stepsSnapshot: {
      actionKey: 'LEAVE_APPROVAL',
      policyId: POLICY_V1_ID,
      policyVersion: 1,
      branchId: BRANCH_ID,
      departmentId: DEPT_ID,
      stages: dag.stages,
    },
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

function createMocks() {
  const repo = {
    findWorkflowDag: vi.fn(),
    findActiveDelegations: vi.fn().mockResolvedValue([]),
    countActiveOwners: vi.fn().mockResolvedValue(2),
    upsertWorkflowPolicy: vi.fn(),
    listPendingApprovals: vi.fn(),
    findWorkflowInstanceById: vi.fn(),
    createWorkflowInstance: vi.fn(),
    countStageApprovals: vi.fn().mockResolvedValue(0),
    getStageVoteSummary: vi.fn().mockResolvedValue({
      distinctApprovalCount: 0,
      votedActorIds: [],
      votedOnBehalfOfIds: [],
    }),
    getActorApprovalContext: vi.fn().mockResolvedValue({
      roleNames: ['BRANCH_MANAGER'],
      roleIds: ['role-bm'],
      hasSystemDefaultOwner: false,
    }),
    getUserMfaState: vi.fn().mockResolvedValue(null),
    getUserOrgScope: vi.fn().mockResolvedValue({
      userId: REQUESTER_ID,
      employeeId: 'emp-1',
      branchId: BRANCH_ID,
      departmentId: DEPT_ID,
    }),
    recordWorkflowDecision: vi.fn().mockImplementation(async (input) => ({
      instance: makeInstance({
        decision: input.nextDecision,
        currentStage: input.nextStage,
        approverId: input.actorUserId,
        soloOwnerOverride: input.soloOwnerOverride ?? false,
      }),
      actionLog: {
        actionLogId: 'al-1',
        tenantId: TENANT_ID,
        workflowId: input.workflowId,
        stageOrder: input.stageOrder,
        actorUserId: input.actorUserId,
        onBehalfOfId: input.onBehalfOfId ?? null,
        decision: input.actionDecision,
        channel: input.channel ?? 'WEB',
        comment: input.comment ?? null,
        wormAuditId: input.wormAuditId ?? 'worm-1',
        decidedAt: new Date(),
      },
    })),
    appendWormAuditEntry: vi.fn().mockResolvedValue({ auditId: 'worm-sod' }),
    saveSnapshotAndDiff: vi.fn().mockImplementation(async (input) => ({
      changeRequest: {
        changeRequestId: 'cr-1',
        ...input,
        workflowId: null,
        effectiveFrom: input.validFrom,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      snapshot: {
        snapshotId: 'snap-1',
        ...input,
        version: input.baseVersion,
        createdAt: new Date(),
      },
    })),
  };

  const knowledgePrep = {
    appendWormRecord: vi.fn().mockResolvedValue({ entryId: 'worm-1' }),
    freezeSnapshot: vi.fn(),
  };

  const fieldEncryption = new FieldEncryptionService({
    piiKey: Buffer.alloc(32, 7).toString('base64'),
    telegramKey: Buffer.alloc(32, 9).toString('base64'),
  });

  return {
    repo,
    knowledgePrep,
    fieldEncryption,
    dagService: new ApprovalWorkflowDagService(
      repo as unknown as IDynamicConfigRepository,
      knowledgePrep as unknown as KnowledgePrepService,
      fieldEncryption,
    ),
    sandboxService: new SandboxRollbackGovernanceService(
      repo as unknown as IDynamicConfigRepository,
      knowledgePrep as unknown as KnowledgePrepService,
    ),
  };
}

describe('Phase 1 Wave 1B P0 Hardening — Dynamic Config & Approval Governance', () => {
  describe('1. In-flight stepsSnapshot immutability & policy condition validation', () => {
    it('freezes resolved policy stages into stepsSnapshot and populates 0009 metadata columns on createWorkflowInstance', async () => {
      const { repo, dagService } = createMocks();
      const dag = makeDag();
      repo.findWorkflowDag.mockResolvedValueOnce(dag);
      repo.createWorkflowInstance.mockImplementation(async (arg) => ({
        ...makeInstance(),
        ...arg,
      }));

      const created = await dagService.createWorkflowInstance({
        tenantId: TENANT_ID,
        actionKey: 'LEAVE_APPROVAL',
        requesterId: REQUESTER_ID,
        subjectUserId: SUBJECT_ID,
        targetEntityType: 'LEAVE_REQUEST',
        targetEntityId: '66666666-6666-4666-8666-666666666666',
        targetVersion: 1,
        payloadHash: 'b'.repeat(64),
        totalStages: 1,
      });

      expect(repo.createWorkflowInstance).toHaveBeenCalledWith(
        expect.objectContaining({
          actionKey: 'LEAVE_APPROVAL',
          policyId: POLICY_V1_ID,
          policyVersion: 1,
          subjectUserId: SUBJECT_ID,
          branchId: BRANCH_ID,
          departmentId: DEPT_ID,
          totalStages: 2,
          stepsSnapshot: expect.objectContaining({
            actionKey: 'LEAVE_APPROVAL',
            policyId: POLICY_V1_ID,
            policyVersion: 1,
            subjectUserId: SUBJECT_ID,
            branchId: BRANCH_ID,
            departmentId: DEPT_ID,
            stages: expect.arrayContaining([
              expect.objectContaining({
                stageOrder: 1,
                approverRef: 'BRANCH_MANAGER',
              }),
              expect.objectContaining({
                stageOrder: 2,
                approverRef: 'HR_DIRECTOR',
              }),
            ]),
          }),
        }),
      );
      expect(created.totalStages).toBe(2);
    });

    it('evaluates decideApproval strictly against frozen stepsSnapshot.stages even if live ApprovalPolicy changed, falling back ONLY when stepsSnapshot lacks stages', async () => {
      const { repo, dagService } = createMocks();
      const frozenInstance = makeInstance();
      repo.findWorkflowInstanceById.mockResolvedValueOnce(frozenInstance);
      // Even if live policy was mutated to require CFO instead of BRANCH_MANAGER,
      // findWorkflowDag MUST NOT be consulted for frozen instances.
      repo.findWorkflowDag.mockRejectedValue(
        new Error('Live ApprovalPolicy should not be read for frozen instance'),
      );

      const res = await dagService.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: APPROVER_ID,
        decision: 'APPROVE',
        actualTargetVersion: 2,
      });

      expect(repo.findWorkflowDag).not.toHaveBeenCalled();
      expect(repo.findActiveDelegations).toHaveBeenCalledWith(
        TENANT_ID,
        'LEAVE_APPROVAL',
      );
      expect(res.transition.allowed).toBe(true);
      expect(res.transition.nextState).toBe('PENDING');
      expect(res.transition.nextStageOrder).toBe(2);

      // Legacy pre-0009 row with stepsSnapshot = null falls back to live findWorkflowDag
      const legacyInstance = makeInstance({
        stepsSnapshot: null,
        totalStages: 1,
      });
      repo.findWorkflowInstanceById.mockResolvedValueOnce(legacyInstance);
      repo.findWorkflowDag.mockResolvedValueOnce(
        makeDag({ stages: [makeDag().stages[0]] }),
      );

      const legacyRes = await dagService.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: APPROVER_ID,
        decision: 'APPROVE',
        actualTargetVersion: 2,
      });

      expect(repo.findWorkflowDag).toHaveBeenCalledTimes(1);
      expect(legacyRes.transition.nextState).toBe('APPROVED');
    });

    it('validates ApprovalPolicy.conditionsJson against allowlisted keys & operators (400 INVALID_CONDITION_RULE)', async () => {
      const { repo, dagService } = createMocks();
      repo.upsertWorkflowPolicy.mockResolvedValue(makeDag());

      // Valid structured DSL and shorthand conditions pass
      expect(() =>
        validateApprovalPolicyConditions({
          all: [
            { field: 'days', op: 'gte', value: 3 },
            { field: 'leaveType', op: 'in', value: ['ANNUAL', 'UNPAID'] },
            { field: 'amountUsd', op: 'between', value: [100, 5000] },
          ],
        }),
      ).not.toThrow();

      await expect(
        dagService.upsertWorkflowPolicy({
          tenantId: TENANT_ID,
          actionKey: 'LEAVE_APPROVAL',
          requireApproval: true,
          conditionsJson: { days: { gte: 3 }, includesNight2205: true },
          stages: [
            {
              stageOrder: 1,
              mode: 'SEQ',
              quorum: 1,
              approverType: 'ROLE',
              approverRef: 'BRANCH_MANAGER',
            },
          ],
        }),
      ).resolves.toBeDefined();

      // Reject unknown field key
      await expect(
        dagService.upsertWorkflowPolicy({
          tenantId: TENANT_ID,
          actionKey: 'LEAVE_APPROVAL',
          requireApproval: true,
          conditionsJson: { sqlInjectionField: { eq: '1=1' } },
          stages: [
            {
              stageOrder: 1,
              mode: 'SEQ',
              quorum: 1,
              approverType: 'ROLE',
              approverRef: 'BRANCH_MANAGER',
            },
          ],
        }),
      ).rejects.toThrow(/INVALID_CONDITION_RULE/);

      // Reject unknown operator
      expect(() =>
        validateApprovalPolicyConditions({
          all: [{ field: 'days', op: '$where', value: 'true' }],
        }),
      ).toThrow(/INVALID_CONDITION_RULE/);

      // Reject inverted between range
      expect(() =>
        validateApprovalPolicyConditions({
          days: { between: [10, 2] },
        }),
      ).toThrow(/INVALID_CONDITION_RULE/);

      // Reject prototype pollution
      expect(() =>
        validateApprovalPolicyConditions(
          JSON.parse('{"__proto__":{"isAdmin":true}}') as Record<
            string,
            unknown
          >,
        ),
      ).toThrow(BadRequestException);
    });
  });

  describe('2. Proxy-Submission SoD, Solo-Owner Override, Bulk Version Lock & Idempotency-Key', () => {
    it('blocks proxy-submission subjectUserId from approving their own request (and blocks subject delegation) with WORM audit', async () => {
      const { repo, dagService } = createMocks();
      const proxyInstance = makeInstance({
        requesterId: REQUESTER_ID,
        subjectUserId: SUBJECT_ID,
      });
      repo.findWorkflowInstanceById.mockResolvedValue(proxyInstance);

      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: SUBJECT_ID.toUpperCase(),
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(repo.appendWormAuditEntry).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'APPROVAL_SOD_DENIED',
          workflowId: WORKFLOW_ID,
          beforeAfterJson: expect.objectContaining({
            requesterId: REQUESTER_ID,
            subjectUserId: SUBJECT_ID,
          }),
        }),
      );

      // Proxy subject cannot bypass SoD by delegating their role to DELEGATE_ID
      repo.getActorApprovalContext.mockImplementation(
        async (_t: string, uid: string) =>
          uid === SUBJECT_ID
            ? {
                roleNames: ['BRANCH_MANAGER'],
                roleIds: ['role-bm'],
                hasSystemDefaultOwner: false,
              }
            : {
                roleNames: ['EMPLOYEE'],
                roleIds: ['role-emp'],
                hasSystemDefaultOwner: false,
              },
      );
      repo.findActiveDelegations.mockResolvedValueOnce([
        {
          delegationId: 'del-proxy',
          tenantId: TENANT_ID,
          fromUserId: SUBJECT_ID,
          toUserId: DELEGATE_ID,
          actionKeys: ['LEAVE_APPROVAL'],
          validFrom: new Date('2025-01-01T00:00:00Z'),
          validTo: new Date('2030-01-01T00:00:00Z'),
          isActive: true,
        },
      ]);

      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: DELEGATE_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('permits soloOwnerOverride ONLY when system-default OWNER + Step-Up MFA + activeOwnerCount===1 + non-empty overrideReason', async () => {
      const { repo, dagService, knowledgePrep } = createMocks();
      const selfInstance = makeInstance({
        requesterId: REQUESTER_ID,
        totalStages: 1,
        stepsSnapshot: {
          actionKey: 'LEAVE_APPROVAL',
          stages: [makeDag().stages[0]],
        },
      });
      repo.findWorkflowInstanceById.mockResolvedValue(selfInstance);

      // (a) Missing overrideReason -> 400 + WORM SoD denial
      repo.getActorApprovalContext.mockResolvedValue({
        roleNames: ['OWNER'],
        roleIds: ['r-owner'],
        hasSystemDefaultOwner: true,
      });
      repo.countActiveOwners.mockResolvedValue(1);
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: '   ',
          stepUpVerified: true,
        }),
      ).rejects.toThrow(BadRequestException);

      // (b) Custom non-system OWNER role -> 403
      repo.getActorApprovalContext.mockResolvedValueOnce({
        roleNames: ['OWNER'],
        roleIds: ['r-custom-owner'],
        hasSystemDefaultOwner: false,
      });
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: 'Urgent SME approval',
          stepUpVerified: true,
        }),
      ).rejects.toThrow(ForbiddenException);

      // (c) Missing Step-Up MFA -> 403
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: 'Urgent SME approval',
          stepUpVerified: false,
        }),
      ).rejects.toThrow(ForbiddenException);

      // (d) More than 1 active OWNER in tenant -> 403
      repo.countActiveOwners.mockResolvedValueOnce(2);
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: 'Urgent SME approval',
          stepUpVerified: true,
        }),
      ).rejects.toThrow(ForbiddenException);

      // All 4 invariants satisfied -> succeeds, sets soloOwnerOverride=true, logs SOLO_OWNER_OVERRIDE WORM
      const ok = await dagService.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: REQUESTER_ID,
        decision: 'APPROVE',
        actualTargetVersion: 2,
        soloOwnerOverride: true,
        overrideReason: 'Sole founder approving emergency payroll adjustment',
        stepUpVerified: true,
      });

      expect(ok.transition.allowed).toBe(true);
      expect(ok.transition.nextState).toBe('APPROVED');
      expect(repo.recordWorkflowDecision).toHaveBeenCalledWith(
        expect.objectContaining({
          soloOwnerOverride: true,
          nextDecision: 'APPROVED',
        }),
      );
      expect(ok.persisted.instance.soloOwnerOverride).toBe(true);
      expect(knowledgePrep.appendWormRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'SOLO_OWNER_OVERRIDE',
          workflowId: WORKFLOW_ID,
          afterState: expect.objectContaining({
            soloOwnerOverride: true,
            overrideReason:
              'Sole founder approving emergency payroll adjustment',
          }),
        }),
      );
    });

    it('verifies HTTP stepUpMfaCode via AAD-decrypted otplib TOTP and enforces 90s replay protection on soloOwnerOverride', async () => {
      const { repo, knowledgePrep, fieldEncryption, dagService } = createMocks();
      const selfInstance = makeInstance({
        requesterId: REQUESTER_ID,
        subjectUserId: REQUESTER_ID,
        totalStages: 1,
        stepsSnapshot: {
          actionKey: 'LEAVE_APPROVAL',
          stages: [makeDag().stages[0]],
        },
      });
      repo.findWorkflowInstanceById.mockResolvedValue(selfInstance);
      repo.getActorApprovalContext.mockResolvedValue({
        roleNames: ['OWNER'],
        roleIds: ['r-owner'],
        hasSystemDefaultOwner: true,
      });
      repo.countActiveOwners.mockResolvedValue(1);

      const totpSecret = authenticator.generateSecret();
      const validAad = FieldEncryptionService.formatAad(
        REQUESTER_ID,
        'user_accounts',
        'totp_secret_enc',
      );
      const validTotpEnc = fieldEncryption.encrypt(totpSecret, validAad);
      const validCode = authenticator.generate(totpSecret);

      // 1) MFA disabled -> rejected with 403
      repo.getUserMfaState.mockResolvedValueOnce({
        mfaEnabled: false,
        totpSecretEnc: validTotpEnc,
      });
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: 'Emergency sole-owner approval',
          stepUpMfaCode: validCode,
        }),
      ).rejects.toThrow(/SOLO_OWNER_OVERRIDE_STEP_UP_REQUIRED/);

      // 2) Wrong AAD ciphertext -> rejected with 403
      const foreignAad = FieldEncryptionService.formatAad(
        APPROVER_ID,
        'user_accounts',
        'totp_secret_enc',
      );
      repo.getUserMfaState.mockResolvedValueOnce({
        mfaEnabled: true,
        totpSecretEnc: fieldEncryption.encrypt(totpSecret, foreignAad),
      });
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: 'Emergency sole-owner approval',
          stepUpMfaCode: validCode,
        }),
      ).rejects.toThrow(ForbiddenException);

      // 3) Invalid 6-digit code -> rejected with 403
      repo.getUserMfaState.mockResolvedValue({
        mfaEnabled: true,
        totpSecretEnc: validTotpEnc,
      });
      const wrongCode = validCode === '000000' ? '999999' : '000000';
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: 'Emergency sole-owner approval',
          stepUpMfaCode: wrongCode,
        }),
      ).rejects.toThrow(ForbiddenException);

      // 4) Valid AAD-decrypted TOTP code -> SUCCEEDS and writes SOLO_OWNER_OVERRIDE WORM
      const ok = await dagService.decideApproval({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actorUserId: REQUESTER_ID,
        decision: 'APPROVE',
        actualTargetVersion: 2,
        soloOwnerOverride: true,
        overrideReason: 'Emergency sole-owner approval via TOTP',
        stepUpMfaCode: validCode,
      });
      expect(ok.transition.allowed).toBe(true);
      expect(ok.persisted.instance.soloOwnerOverride).toBe(true);
      expect(knowledgePrep.appendWormRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'SOLO_OWNER_OVERRIDE',
          workflowId: WORKFLOW_ID,
        }),
      );

      // 5) Replaying the exact same TOTP code within 90s MUST fail closed (403)
      await expect(
        dagService.decideApproval({
          tenantId: TENANT_ID,
          workflowId: WORKFLOW_ID,
          actorUserId: REQUESTER_ID,
          decision: 'APPROVE',
          actualTargetVersion: 2,
          soloOwnerOverride: true,
          overrideReason: 'Replay attempt',
          stepUpMfaCode: validCode,
        }),
      ).rejects.toThrow(/SOLO_OWNER_OVERRIDE_STEP_UP_REQUIRED/);
    });

    it('rejects unversioned or stale items in bulkDecideApprovals with APPROVAL_TARGET_STALE without mutating rows', async () => {
      const { repo, dagService } = createMocks();
      const wf1 = '55555555-5555-4555-8555-555555555511';
      const wf2 = '55555555-5555-4555-8555-555555555512';
      repo.findWorkflowInstanceById.mockResolvedValue(
        makeInstance({ workflowId: wf1, targetVersion: 5 }),
      );

      // Missing expectedTargetVersions -> fails closed with APPROVAL_TARGET_STALE
      const missingVer = await dagService.bulkDecideApprovals({
        tenantId: TENANT_ID,
        actorUserId: APPROVER_ID,
        ids: [wf1],
        decision: 'APPROVE',
      });
      expect(missingVer.failed).toBe(1);
      expect(missingVer.results[0]).toMatchObject({
        id: wf1,
        status: BulkItemStatus.FAILED,
        errorCode: 'APPROVAL_TARGET_STALE',
      });
      expect(repo.recordWorkflowDecision).not.toHaveBeenCalled();

      // Mismatched version -> fails with APPROVAL_TARGET_STALE without mutating row
      const staleRes = await dagService.bulkDecideApprovals({
        tenantId: TENANT_ID,
        actorUserId: APPROVER_ID,
        ids: [wf1, wf2],
        expectedTargetVersions: { [wf1]: 4, [wf2]: 5 },
        decision: 'APPROVE',
      });
      expect(staleRes.results[0]).toMatchObject({
        id: wf1,
        status: BulkItemStatus.FAILED,
        errorCode: 'APPROVAL_TARGET_STALE',
      });
      expect(staleRes.results[1]).toMatchObject({
        id: wf2,
        status: BulkItemStatus.SUCCEEDED,
        ok: true,
      });
      expect(repo.recordWorkflowDecision).toHaveBeenCalledTimes(1);
    });
  });

  describe('3. Cambodia Labor Law Server-Side Statutory Floor Validation', () => {
    it('rejects below-floor ATTENDANCE_LEAVE, LEAVE_POLICY, and PAYROLL snapshots with 400 STATUTORY_FLOOR_VIOLATION unless explicitly overridden', async () => {
      const { repo, sandboxService } = createMocks();

      const baseDraft = {
        tenantId: TENANT_ID,
        entityType: 'statutory_policy',
        versionTag: 'v2-test',
        baseVersion: 1,
        currentPayload: {},
        summaryEn: 'Policy update',
        summaryKh: 'កែប្រែគោលការណ៍',
        validFrom: new Date('2026-06-01T00:00:00Z'),
        isStatutoryOverride: false,
        requestedById: REQUESTER_ID,
      };

      // Bad night window start/end
      await expect(
        sandboxService.runSandboxAndSaveSnapshot({
          ...baseDraft,
          moduleKey: 'ATTENDANCE_LEAVE',
          proposedPayload: {
            nightWindowStart: '23:00',
            nightWindowEnd: '04:00',
            dayOtMultiplier: 1.5,
            nightOtMultiplier: 2.0,
          },
        }),
      ).rejects.toThrow(/STATUTORY_FLOOR_VIOLATION/);

      // Below-floor day/night OT multipliers
      await expect(
        sandboxService.runSandboxAndSaveSnapshot({
          ...baseDraft,
          moduleKey: 'PAYROLL',
          proposedPayload: {
            overtime_multipliers: { day_ot: 1.25, night_ot_22_05: 1.8 },
          },
        }),
      ).rejects.toThrow(/STATUTORY_FLOOR_VIOLATION/);

      // Below-floor annual leave (< 18) and maternity leave (< 90)
      await expect(
        sandboxService.runSandboxAndSaveSnapshot({
          ...baseDraft,
          moduleKey: 'LEAVE_POLICY',
          proposedPayload: {
            annualLeaveDaysPerYear: 12,
            maternityDays: 60,
          },
        }),
      ).rejects.toThrow(/STATUTORY_FLOOR_VIOLATION/);

      expect(repo.saveSnapshotAndDiff).not.toHaveBeenCalled();

      // Compliant floors succeed without statutory override
      const compliant = await sandboxService.runSandboxAndSaveSnapshot({
        ...baseDraft,
        moduleKey: 'ATTENDANCE_LEAVE',
        proposedPayload: {
          nightWindowStart: '22:00',
          nightWindowEnd: '05:00',
          dayOtMultiplier: 1.5,
          nightOtMultiplier: 2.0,
          annualLeaveDaysPerYear: 18,
          maternityDays: 90,
        },
      });
      expect(compliant.persisted.snapshot.status).toBe('SANDBOXED');

      // Explicit isStatutoryOverride=true + non-empty overrideJustification permits governed waiver
      expect(() =>
        validateCambodiaStatutoryFloors(
          'LEAVE_POLICY',
          { annualLeaveDaysPerYear: 15, maternityDays: 75 },
          true,
          'MoLVT special collective bargaining waiver #2026-09',
        ),
      ).not.toThrow();

      const waived = await sandboxService.runSandboxAndSaveSnapshot({
        ...baseDraft,
        moduleKey: 'LEAVE_POLICY',
        proposedPayload: { annualLeaveDaysPerYear: 15, maternityDays: 90 },
        isStatutoryOverride: true,
        overrideJustification:
          'MoLVT approved enterprise waiver #2026-09 with union consent',
      });
      expect(waived.persisted.snapshot.isStatutoryOverride).toBe(true);
    });
  });
});
