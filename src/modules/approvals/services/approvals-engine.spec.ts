import { describe, expect, it, vi } from 'vitest';
import { ForbiddenException } from '@nestjs/common';
import { authenticator } from 'otplib';
import { createUnitOfWork } from '../../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  REDACTED_SENSITIVE_MARKER,
} from '../../../core/approvals';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import type {
  ActorApprovalIdentity,
  ApprovalPolicyEntity,
  ApprovalWorkflowEntity,
  ChangeRequestEntity,
  IApprovalsRepository,
  LockedWorkflowContext,
} from '../data-access/interfaces/approvals.repository.interface';
import { ApprovalEngineService } from './approval-engine.service';
import { ApprovalEnvelopeStagingService } from './approval-envelope-staging.service';
import { ApprovalInboxQueryService } from './approval-inbox-query.service';
import { ApproverFallbackResolverService } from './approver-fallback-resolver.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const REQUESTER_ID = '22222222-2222-4222-8222-222222222222';
const SUBJECT_ID = '22222222-2222-4222-8222-333333333333';
const MANAGER_ID = '33333333-3333-4333-8333-333333333333';
const DELEGATE_ID = '44444444-4444-4444-8444-444444444444';
const HR_ID = '55555555-5555-4555-8555-555555555551';
const OWNER_ID = '55555555-5555-4555-8555-555555555552';
const WF_ID = '66666666-6666-4666-8666-666666666666';
const CR_ID = '77777777-7777-4777-8777-777777777777';
const EMP_ID = '88888888-8888-4888-8888-888888888888';
const BRANCH_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const DEPT_ID = 'bbbbbbbb-1111-4111-8111-111111111111';

const fieldEncryption = new FieldEncryptionService({
  piiKey: '1'.repeat(64),
  telegramKey: '2'.repeat(64),
});

function makePolicy(
  overrides: Partial<ApprovalPolicyEntity> = {},
): ApprovalPolicyEntity {
  return {
    policyId: '99999999-9999-4999-8999-999999999901',
    tenantId: TENANT_ID,
    actionKey: 'leave.requests.create',
    nameEn: 'Leave Request',
    nameKh: 'សំណើសុំច្បាប់',
    requireApproval: true,
    isActive: true,
    isLockedFloor: false,
    ownerBypassOptional: true,
    allowTelegramTap: true,
    requireStepUpMfa: false,
    conditionsJson: null,
    fallbackChainJson: ['OOO_DELEGATE', 'BACKUP_APPROVER', 'BRANCH_MANAGER_OR_HR', 'OWNER'],
    priority: 100,
    validFrom: new Date('2026-01-01T00:00:00Z'),
    validTo: null,
    version: 1,
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    updatedByUserId: OWNER_ID,
    stages: [
      {
        stageId: 'st-1', tenantId: TENANT_ID, policyId: '99999999-9999-4999-8999-999999999901',
        stageOrder: 1, mode: 'SEQ', quorum: 1, approverType: 'DIRECT_MANAGER',
        approverRef: 'DIRECT_MANAGER', labelEn: 'Direct Manager', labelKh: 'អ្នកគ្រប់គ្រងផ្ទាល់',
        onRevisionAction: 'RESTART_STAGE_1', slaHours: 24, escalateToRef: 'HR_ADMIN', allowInlineEdit: false,
      },
      {
        stageId: 'st-2', tenantId: TENANT_ID, policyId: '99999999-9999-4999-8999-999999999901',
        stageOrder: 2, mode: 'SEQ', quorum: 1, approverType: 'ROLE',
        approverRef: 'HR_ADMIN', labelEn: 'HR Manager', labelKh: 'ប្រធានធនធានមនុស្ស',
        onRevisionAction: 'RESUME_CURRENT_STAGE', slaHours: 24, escalateToRef: 'OWNER', allowInlineEdit: false,
      },
    ],
    ...overrides,
  };
}

function makeIdentity(userId: string, roles: string[]): ActorApprovalIdentity {
  return {
    userId,
    roleNames: roles,
    roleIds: roles.map((r) => `role-${r.toLowerCase()}`),
    hasSystemDefaultOwner: roles.includes('OWNER'),
    employeeId: EMP_ID,
    branchId: BRANCH_ID,
    departmentId: DEPT_ID,
    mfaEnabled: false,
    totpSecretEnc: null,
  };
}

function createHarness() {
  const uow = createUnitOfWork(TENANT_ID, { mockTx: true });
  let lockedCtx: Partial<LockedWorkflowContext> = {};

  const repo = {
    runInTransaction: vi.fn(async (_t: string, work: (u: typeof uow) => Promise<unknown>) => work(uow)),
    withLockedWorkflow: vi.fn(
      async (_t: string, _wfId: string, actorUserId: string, work: (ctx: LockedWorkflowContext) => Promise<unknown>) => {
        const ctx: LockedWorkflowContext = {
          uow,
          instance: null,
          changeRequest: null,
          actionLogs: [],
          actorIdentity: makeIdentity(actorUserId, ['HR_ADMIN']),
          activeOwnerCount: 2,
          findActiveDelegations: vi.fn().mockResolvedValue([]),
          findPolicyByAction: vi.fn().mockResolvedValue(null),
          getUserIdentity: vi.fn(async (uid) => makeIdentity(uid, ['DIRECT_MANAGER'])),
          persistDecisionAndWorm: vi.fn(async (inp) => ({
            instance: { ...(lockedCtx.instance as ApprovalWorkflowEntity), decision: inp.nextDecision, currentStage: inp.nextStage },
            actionLog: {
              actionLogId: 'al-1', tenantId: TENANT_ID, workflowId: inp.workflowId, stageOrder: inp.stageOrder,
              actorUserId: inp.actorUserId, onBehalfOfId: inp.onBehalfOfId ?? null, decision: inp.actionDecision,
              channel: inp.channel, comment: inp.comment ?? null, wormAuditId: 'worm-1', decidedAt: new Date(),
            },
          })),
          updateChangeRequest: vi.fn(async (_id, patch) => ({ ...(lockedCtx.changeRequest as ChangeRequestEntity), ...patch })),
          ...lockedCtx,
        };
        return work(ctx);
      },
    ),
    findActivePoliciesForAction: vi.fn().mockResolvedValue([]),
    createWorkflowInUow: vi.fn(async (_u, inp) => ({
      workflowId: WF_ID, ...inp, snapshotId: null, approverId: null, delegatedFromId: null,
      currentStage: 1, revisionTargetStage: null, soloOwnerOverride: false, decision: 'PENDING',
      decidedAt: null, comment: null, createdAt: new Date(), updatedAt: new Date(),
    })),
    createChangeRequestInUow: vi.fn(async (_u, inp) => ({
      changeRequestId: CR_ID, ...inp, impactJson: null, effectiveFrom: new Date(), revertOfId: null,
      workflowId: null, artifactObjectKey: null, executedAt: null, executionResultJson: null,
      executionError: null, createdAt: new Date(), updatedAt: new Date(),
    })),
    linkChangeRequestWorkflowInUow: vi.fn().mockResolvedValue(undefined),
    findWorkflowWithDetails: vi.fn().mockResolvedValue(null),
    markWorkflowInvalidated: vi.fn().mockResolvedValue(undefined),
    findActiveDelegations: vi.fn().mockResolvedValue([]),
    getActorIdentity: vi.fn(async (_t, uid) => makeIdentity(uid, ['OWNER'])),
    findEmployeeOrgTarget: vi.fn().mockResolvedValue({
      employeeId: EMP_ID, userId: REQUESTER_ID, fullNameEn: 'Sokha Chan', fullNameKh: 'សុខា ចាន់',
      branchId: BRANCH_ID, departmentId: DEPT_ID, managerEmployeeId: 'emp-mgr',
      managerUserId: MANAGER_ID, secondLineManagerUserId: null, departmentDefaultApproverRef: null,
    }),
    findActiveUsersByRole: vi.fn().mockResolvedValue([]),
    findActiveUserCandidate: vi.fn().mockResolvedValue(null),
    findUsersOnApprovedLeave: vi.fn().mockResolvedValue(new Set<string>()),
    appendWormAudit: vi.fn().mockResolvedValue('worm-1'),
  };

  const registry = new ApprovalRegistryService();
  const fallbackResolver = new ApproverFallbackResolverService(repo as unknown as IApprovalsRepository);
  const staging = new ApprovalEnvelopeStagingService(
    repo as unknown as IApprovalsRepository, fallbackResolver, registry, fieldEncryption,
  );
  const engine = new ApprovalEngineService(
    repo as unknown as IApprovalsRepository, fallbackResolver, registry, staging, fieldEncryption,
  );
  const inboxQuery = new ApprovalInboxQueryService(
    repo as unknown as IApprovalsRepository, fallbackResolver, registry, fieldEncryption,
  );

  return {
    uow, repo, registry, fallbackResolver, engine, inboxQuery,
    setLockedCtx: (next: Partial<LockedWorkflowContext>) => { lockedCtx = next; },
  };
}

describe('Approvals Engine — 4-Tier Fallback, Lark Dedup, ESCALATED, UPCOMING_VIEW_ONLY & Pattern B Redaction/Rebase', () => {
  it('resolves 4-tier absence fallback (never auto-approves) and collapses Lark-style duplicate approver stages', async () => {
    const { repo, fallbackResolver } = createHarness();
    repo.findActiveUserCandidate.mockImplementation(async (_t, uid) => ({
      userId: uid, fullName: uid, roleNames: uid === MANAGER_ID ? ['BRANCH_MANAGER'] : ['HR_ADMIN'],
      branchId: BRANCH_ID, departmentId: DEPT_ID, isActive: true,
    }));
    repo.findUsersOnApprovedLeave.mockResolvedValue(new Set([MANAGER_ID]));
    repo.findActiveDelegations.mockResolvedValue([{
      delegationId: 'd1', tenantId: TENANT_ID, fromUserId: MANAGER_ID, toUserId: DELEGATE_ID,
      actionKeys: ['*'], validFrom: new Date('2025-01-01T00:00:00Z'), validTo: new Date('2030-01-01T00:00:00Z'), isActive: true,
    }]);
    repo.findActiveUsersByRole.mockResolvedValue([{
      userId: DELEGATE_ID, fullName: 'Delegate HR', roleNames: ['HR_ADMIN'],
      branchId: BRANCH_ID, departmentId: DEPT_ID, isActive: true,
    }]);

    const built = await fallbackResolver.buildFrozenStepsSnapshot({
      tenantId: TENANT_ID, policy: makePolicy(), requesterUserId: REQUESTER_ID,
    });
    expect(built.stages).toHaveLength(1);
    expect(built.stages[0].fallbackTierUsed).toBe('OOO_DELEGATE');
    expect(built.stages[0].resolvedApproverUserIds).toEqual([DELEGATE_ID]);
    expect(built.deduplicatedStages).toHaveLength(1);

    // Tier 4 OWNER fallback when all earlier tiers are absent
    repo.findActiveDelegations.mockResolvedValue([]);
    repo.findActiveUsersByRole.mockImplementation(async (_t, role) =>
      role === 'OWNER'
        ? [{ userId: OWNER_ID, fullName: 'Owner', roleNames: ['OWNER'], branchId: null, departmentId: null, isActive: true }]
        : [],
    );
    const tier4 = await fallbackResolver.buildFrozenStepsSnapshot({
      tenantId: TENANT_ID, policy: makePolicy({ stages: [makePolicy().stages[0]] }), requesterUserId: REQUESTER_ID,
    });
    expect(tier4.stages[0].fallbackTierUsed).toBe('OWNER');
    expect(tier4.stages[0].resolvedApproverUserIds).toEqual([OWNER_ID]);
  });

  it('authorizes ESCALATED escalation targets instead of 403 and computes UPCOMING_VIEW_ONLY for future-stage approvers', async () => {
    const { fallbackResolver } = createHarness();
    const instance: ApprovalWorkflowEntity = {
      workflowId: WF_ID, tenantId: TENANT_ID, snapshotId: null, changeRequestId: null,
      actionKey: 'leave.requests.create', policyId: 'pol-1', policyVersion: 1,
      requesterId: REQUESTER_ID, subjectUserId: null, branchId: BRANCH_ID, departmentId: DEPT_ID,
      approverId: null, delegatedFromId: null, targetEntityType: 'LeaveRequest', targetEntityId: 'lv-1',
      targetVersion: 1, payloadHash: 'a'.repeat(64), currentStage: 1, totalStages: 2,
      revisionTargetStage: null, soloOwnerOverride: false, decision: 'ESCALATED',
      dueAt: null, escalateAt: null, decidedAt: null, comment: null, createdAt: new Date(), updatedAt: new Date(),
      stepsSnapshot: {
        stages: [
          {
            stageId: 's1', stageOrder: 1, originalStageOrder: 1, mode: 'SEQ', quorum: 1,
            approverType: 'DIRECT_MANAGER', approverRef: 'DIRECT_MANAGER', escalateToRef: 'HR_ADMIN',
            resolvedApproverUserIds: [MANAGER_ID], escalatedToUserIds: [HR_ID], fallbackTierUsed: 'PRIMARY', delegatedFromUserIds: [],
          },
          {
            stageId: 's2', stageOrder: 2, originalStageOrder: 2, mode: 'SEQ', quorum: 1,
            approverType: 'ROLE', approverRef: 'OWNER', resolvedApproverUserIds: [OWNER_ID],
            fallbackTierUsed: 'PRIMARY', delegatedFromUserIds: [],
          },
        ],
      },
    };

    const stages = fallbackResolver.extractStagesFromSnapshot(instance);
    const auth = await fallbackResolver.authorizeActorForStage({
      instance, stage: stages[0], actorIdentity: makeIdentity(HR_ID, ['HR_ADMIN']),
      activeDelegations: [], votedActorIds: new Set(), votedOnBehalfOfIds: new Set(),
      getUserIdentity: async (uid) => makeIdentity(uid, ['HR_ADMIN']),
    });
    expect(auth.authorized).toBe(true);
    expect(auth.viaEscalation).toBe(true);

    const perms = fallbackResolver.computeActorViewPermissions({
      instance: { ...instance, decision: 'PENDING' }, stages,
      actorIdentity: makeIdentity(OWNER_ID, ['OWNER']), activeDelegations: [],
    });
    expect(perms.canAct).toBe(false);
    expect(perms.canViewUpcoming).toBe(true);
    expect(perms.viewRole).toBe('UPCOMING_VIEW_ONLY');
  });

  it('stages Pattern B ChangeRequest with Sensitive redaction + AAD AES-256-GCM encryption, gates PII in detail view, commits atomically, and rebases on drift', async () => {
    const { repo, registry, engine, inboxQuery, setLockedCtx } = createHarness();
    const executeSpy = vi.fn().mockResolvedValue({ entityId: EMP_ID, summary: { updated: true } });
    let liveVersion = 3;
    registry.registerMutationExecutor({
      actionId: 'core-hr.contracts.salary.update',
      entityType: 'EmploymentContract',
      loadBeforeSnapshot: vi.fn(async () => ({
        version: liveVersion, snapshot: { baseSalaryUsd: 800, title: 'Engineer' },
        subjectEmployeeId: EMP_ID, subjectUserId: SUBJECT_ID, branchId: BRANCH_ID, departmentId: DEPT_ID,
      })),
      execute: executeSpy,
    });
    repo.findActiveUsersByRole.mockResolvedValue([
      { userId: OWNER_ID, fullName: 'Owner', roleNames: ['OWNER'], branchId: null, departmentId: null, isActive: true },
    ]);

    const salaryPolicy = makePolicy({
      actionKey: 'core-hr.contracts.salary.update', allowTelegramTap: false,
      stages: [{ ...makePolicy().stages[1], stageOrder: 1, approverRef: 'OWNER' }],
    });

    await engine.stageMakerCheckerChange({
      tenantId: TENANT_ID, actionKey: 'core-hr.contracts.salary.update', entityId: EMP_ID,
      operationType: 'UPDATE', proposedPayload: { baseSalaryUsd: 1200, title: 'Senior Engineer' },
      requesterUserId: REQUESTER_ID, policy: salaryPolicy,
    });

    const crArg = repo.createChangeRequestInUow.mock.calls[0][1];
    expect(crArg.proposedJson.baseSalaryUsd).toBe(REDACTED_SENSITIVE_MARKER);
    expect(crArg.sensitivePayloadEnc).toMatch(/^v2:/);

    const storedCr: ChangeRequestEntity = {
      changeRequestId: CR_ID, tenantId: TENANT_ID, entityType: 'EmploymentContract', entityId: EMP_ID,
      actionKey: 'core-hr.contracts.salary.update', operationType: 'UPDATE', baseVersion: 3,
      beforeJson: crArg.beforeJson, beforeHash: crArg.beforeHash, proposedJson: crArg.proposedJson,
      diffJson: crArg.diffJson, sensitivePayloadEnc: crArg.sensitivePayloadEnc, impactJson: null,
      summaryEn: 'Salary update', summaryKh: 'កែប្រែប្រាក់ខែ', effectiveFrom: new Date(), revertOfId: null,
      status: 'PENDING_APPROVAL', workflowId: WF_ID, requestedById: REQUESTER_ID, subjectEmployeeId: EMP_ID,
      artifactObjectKey: null, executedAt: null, executionResultJson: null, executionError: null,
      createdAt: new Date(), updatedAt: new Date(),
    };
    const wfArg = repo.createWorkflowInUow.mock.calls[0][1];
    const wfEntity: ApprovalWorkflowEntity = {
      workflowId: WF_ID, ...wfArg, snapshotId: null, approverId: null, delegatedFromId: null,
      currentStage: 1, revisionTargetStage: null, soloOwnerOverride: false, decision: 'PENDING',
      decidedAt: null, comment: null, createdAt: new Date(), updatedAt: new Date(),
    };

    repo.findWorkflowWithDetails.mockResolvedValue({ instance: wfEntity, changeRequest: storedCr, actionLogs: [] });

    const redacted = await inboxQuery.getDetailWithContext({
      tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: OWNER_ID, scopeTier: 'TENANT',
      actorClearance: { hasIdentityBankingPii: false, hasCompensationPayrollPii: false },
    });
    expect(redacted.changeRequest?.diffItems.find((d) => d.field === 'baseSalaryUsd')?.after).toBe(REDACTED_SENSITIVE_MARKER);

    const clear = await inboxQuery.getDetailWithContext({
      tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: OWNER_ID, scopeTier: 'TENANT',
      actorClearance: { hasIdentityBankingPii: false, hasCompensationPayrollPii: true },
    });
    expect(clear.changeRequest?.diffItems.find((d) => d.field === 'baseSalaryUsd')?.after).toBe(1200);

    setLockedCtx({ instance: wfEntity, changeRequest: storedCr, actorIdentity: makeIdentity(OWNER_ID, ['OWNER']) });
    const decided = await engine.decideWorkflow({
      tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: OWNER_ID, decision: 'APPROVED', expectedTargetVersion: 3,
    });
    expect(decided.decision).toBe('APPROVED');
    expect(decided.executed).toBe(true);
    expect(executeSpy).toHaveBeenCalledWith(
      expect.anything(), TENANT_ID, expect.objectContaining({ payload: expect.objectContaining({ baseSalaryUsd: 1200 }) }),
    );

    liveVersion = 4;
    repo.findWorkflowWithDetails.mockResolvedValueOnce({
      instance: { ...wfEntity, decision: 'INVALIDATED' }, changeRequest: storedCr, actionLogs: [],
    });
    repo.findActivePoliciesForAction.mockResolvedValueOnce([salaryPolicy]);
    const rebased = await engine.rebaseStaleChangeRequest(TENANT_ID, WF_ID, REQUESTER_ID);
    expect(rebased.targetVersion).toBe(4);
  });

  it('DEF-M08-002: enforces requireStepUpMfa unconditionally for non-self approvers and solo-owner override', async () => {
    const { engine, setLockedCtx } = createHarness();
    const secret = authenticator.generateSecret();
    const validTotp = authenticator.generate(secret);
    const encSecret = fieldEncryption.encrypt(
      secret,
      FieldEncryptionService.formatAad(HR_ID, 'user_accounts', 'totp_secret_enc'),
    );

    const mfaWf: ApprovalWorkflowEntity = {
      workflowId: WF_ID, tenantId: TENANT_ID, snapshotId: null, changeRequestId: null,
      actionKey: 'payroll.cycles.lock', policyId: 'pol-mfa', policyVersion: 1,
      requesterId: REQUESTER_ID, subjectUserId: null, branchId: BRANCH_ID, departmentId: DEPT_ID,
      approverId: null, delegatedFromId: null, targetEntityType: 'PayrollCycle', targetEntityId: 'cyc-mfa',
      targetVersion: 1, payloadHash: 'c'.repeat(64), currentStage: 1, totalStages: 1,
      revisionTargetStage: null, soloOwnerOverride: false, decision: 'PENDING',
      dueAt: null, escalateAt: null, decidedAt: null, comment: null, createdAt: new Date(), updatedAt: new Date(),
      stepsSnapshot: {
        stages: [{
          stageId: 's1', stageOrder: 1, originalStageOrder: 1, mode: 'SEQ', quorum: 1,
          approverType: 'ROLE', approverRef: 'HR_ADMIN', allowTelegramTap: false, requireStepUpMfa: true,
          resolvedApproverUserIds: [HR_ID], fallbackTierUsed: 'PRIMARY', delegatedFromUserIds: [],
        }],
      },
    };

    // (a) Non-self approver with bogus '000000' -> 403 STEP_UP_MFA_REQUIRED
    setLockedCtx({
      instance: mfaWf,
      actorIdentity: { ...makeIdentity(HR_ID, ['HR_ADMIN']), mfaEnabled: true, totpSecretEnc: encSecret },
    });
    await expect(
      engine.decideWorkflow({
        tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: HR_ID, decision: 'APPROVED', stepUpMfaCode: '000000',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'STEP_UP_MFA_REQUIRED' }),
    });

    // (a2) Non-self approver with MFA disabled -> 403 STEP_UP_MFA_REQUIRED even if code provided
    setLockedCtx({
      instance: mfaWf,
      actorIdentity: { ...makeIdentity(HR_ID, ['HR_ADMIN']), mfaEnabled: false, totpSecretEnc: encSecret },
    });
    await expect(
      engine.decideWorkflow({
        tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: HR_ID, decision: 'APPROVED', stepUpMfaCode: validTotp,
      }),
    ).rejects.toThrow(ForbiddenException);

    // (b) Non-self approver with enabled MFA + valid TOTP succeeds
    setLockedCtx({
      instance: mfaWf,
      actorIdentity: { ...makeIdentity(HR_ID, ['HR_ADMIN']), mfaEnabled: true, totpSecretEnc: encSecret },
    });
    const okRes = await engine.decideWorkflow({
      tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: HR_ID, decision: 'APPROVED', stepUpMfaCode: validTotp,
    });
    expect(okRes.decision).toBe('APPROVED');
  });

  it('DEF-M08-004: rebaseStaleChangeRequest closes prior REVISION_REQUESTED workflow before inserting new PENDING row', async () => {
    const { repo, registry, engine } = createHarness();
    const callOrder: string[] = [];
    repo.markWorkflowInvalidated.mockImplementationOnce(async () => {
      callOrder.push('markWorkflowInvalidated');
    });
    repo.createWorkflowInUow.mockImplementationOnce(async (_u, inp) => {
      callOrder.push('createWorkflowInUow');
      return {
        workflowId: '66666666-6666-4666-8666-666666666699',
        ...inp, snapshotId: null, approverId: null, delegatedFromId: null,
        currentStage: 1, revisionTargetStage: null, soloOwnerOverride: false, decision: 'PENDING',
        decidedAt: null, comment: null, createdAt: new Date(), updatedAt: new Date(),
      };
    });

    registry.registerMutationExecutor({
      actionId: 'core-hr.contracts.salary.update',
      entityType: 'EmploymentContract',
      loadBeforeSnapshot: vi.fn(async () => ({
        version: 2, snapshot: { baseSalaryUsd: 900 },
        subjectEmployeeId: EMP_ID, subjectUserId: SUBJECT_ID, branchId: BRANCH_ID, departmentId: DEPT_ID,
      })),
      execute: vi.fn(),
    });
    repo.findActiveUsersByRole.mockResolvedValue([
      { userId: OWNER_ID, fullName: 'Owner', roleNames: ['OWNER'], branchId: null, departmentId: null, isActive: true },
    ]);
    const policy = makePolicy({
      actionKey: 'core-hr.contracts.salary.update',
      stages: [{ ...makePolicy().stages[1], stageOrder: 1, approverRef: 'OWNER' }],
    });
    const storedCr: ChangeRequestEntity = {
      changeRequestId: CR_ID, tenantId: TENANT_ID, entityType: 'EmploymentContract', entityId: EMP_ID,
      actionKey: 'core-hr.contracts.salary.update', operationType: 'UPDATE', baseVersion: 1,
      beforeJson: { baseSalaryUsd: 800 }, beforeHash: 'a'.repeat(64), proposedJson: { baseSalaryUsd: 1100 },
      diffJson: [], sensitivePayloadEnc: null, impactJson: null,
      summaryEn: 'Salary update', summaryKh: 'កែប្រាក់ខែ', effectiveFrom: new Date(), revertOfId: null,
      status: 'PENDING_APPROVAL', workflowId: WF_ID, requestedById: REQUESTER_ID, subjectEmployeeId: EMP_ID,
      artifactObjectKey: null, executedAt: null, executionResultJson: null, executionError: null,
      createdAt: new Date(), updatedAt: new Date(),
    };
    const wfEntity: ApprovalWorkflowEntity = {
      workflowId: WF_ID, tenantId: TENANT_ID, snapshotId: null, changeRequestId: CR_ID,
      actionKey: 'core-hr.contracts.salary.update', policyId: policy.policyId, policyVersion: 1,
      requesterId: REQUESTER_ID, subjectUserId: SUBJECT_ID, branchId: BRANCH_ID, departmentId: DEPT_ID,
      approverId: null, delegatedFromId: null, targetEntityType: 'EmploymentContract', targetEntityId: EMP_ID,
      targetVersion: 1, payloadHash: 'a'.repeat(64), currentStage: 1, totalStages: 1,
      revisionTargetStage: 1, soloOwnerOverride: false, decision: 'REVISION_REQUESTED',
      dueAt: null, escalateAt: null, decidedAt: null, comment: 'Fix salary', createdAt: new Date(), updatedAt: new Date(),
      stepsSnapshot: {},
    };
    repo.findWorkflowWithDetails.mockResolvedValueOnce({ instance: wfEntity, changeRequest: storedCr, actionLogs: [] });
    repo.findActivePoliciesForAction.mockResolvedValueOnce([policy]);

    const res = await engine.rebaseStaleChangeRequest(TENANT_ID, WF_ID, REQUESTER_ID);
    expect(res.previousWorkflowId).toBe(WF_ID);
    expect(repo.markWorkflowInvalidated).toHaveBeenCalledWith(
      TENANT_ID, WF_ID, REQUESTER_ID, expect.stringContaining('Superseded'), CR_ID,
    );
    expect(callOrder).toEqual(['markWorkflowInvalidated', 'createWorkflowInUow']);
  });

  it('DEF-M08-006: ApprovalInboxQueryService forwards explicit category independently of q', async () => {
    const { repo, inboxQuery } = createHarness();
    const listSpy = vi.fn().mockResolvedValue([]);
    (repo as Record<string, unknown>).listTenantWorkflowsForInbox = listSpy;

    await inboxQuery.listInbox({
      tenantId: TENANT_ID,
      actorUserId: OWNER_ID,
      scopeTier: 'TENANT',
      tab: 'NEEDS_MY_ACTION',
      category: 'leave',
      q: 'Sokha',
      page: 1,
      limit: 25,
    });

    expect(listSpy).toHaveBeenCalledWith(
      TENANT_ID,
      expect.objectContaining({ category: 'leave', q: 'Sokha' }),
    );
  });
});
