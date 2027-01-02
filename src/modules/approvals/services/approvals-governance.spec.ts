import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { authenticator } from 'otplib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BulkItemStatus } from '../../../common/dto/bulk-action.dto';
import { createUnitOfWork } from '../../../common/types/unit-of-work';
import { ApprovalRegistryService } from '../../../core/approvals';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import type {
  ActorApprovalIdentity,
  ApprovalWorkflowEntity,
  IApprovalsRepository,
  LockedWorkflowContext,
} from '../data-access/interfaces/approvals.repository.interface';
import {
  claimStepUpTotpCode,
  clearStepUpTotpReplayCacheForTest,
} from './approval-decision-guards.util';
import { ApprovalDelegationService } from './approval-delegation.service';
import { ApprovalEngineService } from './approval-engine.service';
import { ApprovalEnvelopeStagingService } from './approval-envelope-staging.service';
import { ApprovalPolicyService } from './approval-policy.service';
import { ApprovalSlaEscalationService } from './approval-sla-escalation.service';
import { ApproverFallbackResolverService } from './approver-fallback-resolver.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const MANAGER_ID = '33333333-3333-4333-8333-333333333333';
const DELEGATE_ID = '44444444-4444-4444-8444-444444444444';
const HR_ID = '55555555-5555-4555-8555-555555555551';
const OWNER_ID = '55555555-5555-4555-8555-555555555552';
const WF_ID = '66666666-6666-4666-8666-666666666666';
const EMP_ID = '88888888-8888-4888-8888-888888888888';
const BRANCH_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const DEPT_ID = 'bbbbbbbb-1111-4111-8111-111111111111';

const fieldEncryption = new FieldEncryptionService({
  piiKey: '1'.repeat(64),
  telegramKey: '2'.repeat(64),
});

function makeIdentity(
  userId: string,
  roles: string[],
  extra: Partial<ActorApprovalIdentity> = {},
): ActorApprovalIdentity {
  return {
    userId,
    roleNames: roles,
    roleIds: [],
    hasSystemDefaultOwner: roles.includes('OWNER'),
    employeeId: EMP_ID,
    branchId: BRANCH_ID,
    departmentId: DEPT_ID,
    mfaEnabled: false,
    totpSecretEnc: null,
    ...extra,
  };
}

describe('Approvals Governance — Telegram Boundary, Solo-Owner TOTP, Policy Studio, Delegations & SLA', () => {
  const uow = createUnitOfWork(TENANT_ID, { mockTx: true });

  beforeEach(() => {
    clearStepUpTotpReplayCacheForTest();
  });

  function setup() {
    let lockedCtx: Partial<LockedWorkflowContext> = {};
    const repo = {
      runInTransaction: vi.fn(async (_t: string, work: (u: typeof uow) => Promise<unknown>) => work(uow)),
      withLockedWorkflow: vi.fn(
        async (_t: string, _w: string, actorId: string, work: (ctx: LockedWorkflowContext) => Promise<unknown>) =>
          work({
            uow,
            instance: null,
            changeRequest: null,
            actionLogs: [],
            actorIdentity: makeIdentity(actorId, ['OWNER']),
            activeOwnerCount: 2,
            findActiveDelegations: vi.fn().mockResolvedValue([]),
            findPolicyByAction: vi.fn().mockResolvedValue(null),
            getUserIdentity: vi.fn(async (uid) => makeIdentity(uid, ['OWNER'])),
            persistDecisionAndWorm: vi.fn(async (inp) => ({
              instance: { ...(lockedCtx.instance as ApprovalWorkflowEntity), decision: inp.nextDecision, currentStage: inp.nextStage },
              actionLog: {
                actionLogId: 'al-1', tenantId: TENANT_ID, workflowId: inp.workflowId, stageOrder: inp.stageOrder,
                actorUserId: inp.actorUserId, onBehalfOfId: null, decision: inp.actionDecision,
                channel: inp.channel, comment: inp.comment ?? null, wormAuditId: 'w-1', decidedAt: new Date(),
              },
            })),
            updateChangeRequest: vi.fn(),
            ...lockedCtx,
          }),
      ),
      listActivePolicies: vi.fn().mockResolvedValue([]),
      findActivePoliciesForAction: vi.fn().mockResolvedValue([]),
      upsertPolicyVersioned: vi.fn(async (inp) => ({
        policyId: 'pol-v2', ...inp, validFrom: new Date(), validTo: null, version: 2, updatedAt: new Date(),
        updatedByUserId: inp.actorUserId, stages: [],
      })),
      markWorkflowInvalidated: vi.fn().mockResolvedValue(undefined),
      findActiveDelegations: vi.fn().mockResolvedValue([]),
      createDelegation: vi.fn(async (inp) => ({ delegationId: 'del-1', ...inp, isActive: true })),
      findEmployeeOrgTarget: vi.fn().mockResolvedValue(null),
      findActiveUsersByRole: vi.fn().mockResolvedValue([]),
      findActiveUserCandidate: vi.fn().mockResolvedValue(null),
      findUsersOnApprovedLeave: vi.fn().mockResolvedValue(new Set<string>()),
      appendWormAudit: vi.fn().mockResolvedValue('worm-1'),
      tryAcquireSchedulerLease: vi.fn().mockResolvedValue(true),
      listActiveTenantIds: vi.fn().mockResolvedValue([TENANT_ID]),
      findOverdueWorkflows: vi.fn().mockResolvedValue([]),
      markWorkflowEscalated: vi.fn(async (_t, wfId, meta) => ({
        workflowId: wfId, decision: 'ESCALATED', stepsSnapshot: meta.stepsSnapshot,
      })),
    };

    const registry = new ApprovalRegistryService();
    const fallback = new ApproverFallbackResolverService(repo as unknown as IApprovalsRepository);
    const staging = new ApprovalEnvelopeStagingService(
      repo as unknown as IApprovalsRepository, fallback, registry, fieldEncryption,
    );
    const engine = new ApprovalEngineService(
      repo as unknown as IApprovalsRepository, fallback, registry, staging, fieldEncryption,
    );
    const policyService = new ApprovalPolicyService(repo as unknown as IApprovalsRepository, fallback);
    const delegationService = new ApprovalDelegationService(repo as unknown as IApprovalsRepository);
    const slaService = new ApprovalSlaEscalationService(repo as unknown as IApprovalsRepository, fallback);

    return {
      repo, engine, policyService, delegationService, slaService,
      setLockedCtx: (next: Partial<LockedWorkflowContext>) => { lockedCtx = next; },
    };
  }

  it('enforces Telegram high-risk rejection, mandatory comment, Solo-Owner TOTP override, and bulk APPROVAL_TARGET_STALE', async () => {
    const { engine, setLockedCtx } = setup();
    const totpSecret = authenticator.generateSecret();
    const totpCode = authenticator.generate(totpSecret);
    const encSecret = fieldEncryption.encrypt(
      totpSecret,
      FieldEncryptionService.formatAad(OWNER_ID, 'user_accounts', 'totp_secret_enc'),
    );

    const payrollWf: ApprovalWorkflowEntity = {
      workflowId: WF_ID, tenantId: TENANT_ID, snapshotId: null, changeRequestId: null,
      actionKey: 'payroll.cycles.lock', policyId: 'pol-pay', policyVersion: 1,
      requesterId: OWNER_ID, subjectUserId: null, branchId: BRANCH_ID, departmentId: DEPT_ID,
      approverId: null, delegatedFromId: null, targetEntityType: 'PayrollCycle', targetEntityId: 'cyc-1',
      targetVersion: 2, payloadHash: 'b'.repeat(64), currentStage: 1, totalStages: 1,
      revisionTargetStage: null, soloOwnerOverride: false, decision: 'PENDING',
      dueAt: new Date(Date.now() - 3600_000), escalateAt: new Date(Date.now() - 3600_000),
      decidedAt: null, comment: null, createdAt: new Date(), updatedAt: new Date(),
      stepsSnapshot: {
        stages: [{
          stageId: 's1', stageOrder: 1, originalStageOrder: 1, mode: 'SEQ', quorum: 1,
          approverType: 'ROLE', approverRef: 'OWNER', allowTelegramTap: false, requireStepUpMfa: true,
          resolvedApproverUserIds: [OWNER_ID], fallbackTierUsed: 'PRIMARY', delegatedFromUserIds: [],
        }],
      },
    };

    setLockedCtx({ instance: payrollWf, actorIdentity: makeIdentity(HR_ID, ['OWNER']) });
    await expect(
      engine.decideWorkflow({
        tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: HR_ID, decision: 'APPROVED', channel: 'TELEGRAM',
      }),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      engine.decideWorkflow({
        tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: HR_ID, decision: 'REJECTED', comment: '   ',
      }),
    ).rejects.toThrow(BadRequestException);

    // Disabled MFA account with stale totpSecretEnc must be rejected even with a valid TOTP code
    setLockedCtx({
      instance: payrollWf,
      actorIdentity: makeIdentity(OWNER_ID, ['OWNER'], { mfaEnabled: false, totpSecretEnc: encSecret }),
      activeOwnerCount: 1,
    });
    await expect(
      engine.decideWorkflow({
        tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: OWNER_ID, decision: 'APPROVED',
        expectedTargetVersion: 2, soloOwnerOverride: true, overrideReason: 'MFA disabled bypass attempt',
        stepUpMfaCode: totpCode,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Enabled MFA + sole OWNER + valid TOTP succeeds on first use
    setLockedCtx({
      instance: payrollWf,
      actorIdentity: makeIdentity(OWNER_ID, ['OWNER'], { mfaEnabled: true, totpSecretEnc: encSecret }),
      activeOwnerCount: 1,
    });
    const soloRes = await engine.decideWorkflow({
      tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: OWNER_ID, decision: 'APPROVED',
      expectedTargetVersion: 2, soloOwnerOverride: true, overrideReason: 'Sole SME founder approving monthly run',
      stepUpMfaCode: totpCode,
    });
    expect(soloRes.decision).toBe('APPROVED');

    // Replaying the exact same TOTP code within the 90s replay window is rejected
    await expect(
      engine.decideWorkflow({
        tenantId: TENANT_ID, workflowId: WF_ID, actorUserId: OWNER_ID, decision: 'APPROVED',
        expectedTargetVersion: 2, soloOwnerOverride: true, overrideReason: 'Replayed TOTP code attempt',
        stepUpMfaCode: ` ${totpCode} `,
      }),
    ).rejects.toThrow(ForbiddenException);

    // Replay cache expires after 90s and isolates per user
    const t0 = 1_700_000_000_000;
    expect(claimStepUpTotpCode(OWNER_ID, '123456', t0)).toBe(true);
    expect(claimStepUpTotpCode(OWNER_ID, '123456', t0 + 89_999)).toBe(false);
    expect(claimStepUpTotpCode(HR_ID, '123456', t0 + 1_000)).toBe(true);
    expect(claimStepUpTotpCode(OWNER_ID, '123456', t0 + 90_000)).toBe(true);

    setLockedCtx({ instance: payrollWf, actorIdentity: makeIdentity(HR_ID, ['OWNER']) });
    const bulk = await engine.bulkDecide({
      tenantId: TENANT_ID, actorUserId: HR_ID,
      items: [{ id: WF_ID, expectedTargetVersion: 1 }], decision: 'APPROVED',
    });
    expect(bulk.results[0]).toMatchObject({
      id: WF_ID, status: BulkItemStatus.FAILED, errorCode: 'APPROVAL_TARGET_STALE',
    });
  });

  it('enforces Policy Studio anti-loop/floors, presets & dry-run simulator, Delegation guards, and leader-elected SLA escalation', async () => {
    const { repo, policyService, delegationService, slaService } = setup();

    // Anti-loop & statutory floors
    await expect(
      policyService.upsertPolicy(
        TENANT_ID, 'approvals.inbox.decide',
        { stages: [{ stageOrder: 1, mode: 'SEQ', quorum: 1, approverType: 'ROLE', approverRef: 'OWNER' }] },
        OWNER_ID,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      policyService.upsertPolicy(
        TENANT_ID, 'payroll.cycles.lock',
        { isActive: false, requireApproval: false, stages: [{ stageOrder: 1, mode: 'SEQ', quorum: 1, approverType: 'ROLE', approverRef: 'OWNER' }] },
        OWNER_ID,
      ),
    ).rejects.toThrow(ForbiddenException);

    // 1-click governance preset & dry-run simulator
    const presetRes = await policyService.applyGovernancePreset(TENANT_ID, 'lean_sme', OWNER_ID);
    expect(presetRes.preset).toBe('lean_sme');
    expect(presetRes.enabledActions).toContain('payroll.cycles.lock');
    expect(repo.appendWormAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'APPROVAL_PRESET_APPLIED' }));

    const simRes = await policyService.simulatePolicy(TENANT_ID, {
      actionKey: 'leave.requests.create', employeeId: EMP_ID, samplePayload: { totalDays: 5 },
    });
    expect(simRes.actionKey).toBe('leave.requests.create');

    // Delegation max 90d & non-delegable floors
    await expect(
      delegationService.createDelegation({
        tenantId: TENANT_ID, actorUserId: MANAGER_ID, toUserId: DELEGATE_ID, actionKeys: ['*'],
        validFrom: new Date('2026-01-01T00:00:00Z'), validTo: new Date('2026-06-01T00:00:00Z'), scopeTier: 'SELF',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      delegationService.createDelegation({
        tenantId: TENANT_ID, actorUserId: OWNER_ID, toUserId: DELEGATE_ID, actionKeys: ['payroll.cycles.lock'],
        validFrom: new Date('2026-01-01T00:00:00Z'), validTo: new Date('2026-01-10T00:00:00Z'), scopeTier: 'TENANT',
      }),
    ).rejects.toThrow(BadRequestException);

    // Leader-elected SLA escalation sweep
    repo.findOverdueWorkflows.mockResolvedValueOnce([{
      workflowId: WF_ID, tenantId: TENANT_ID, snapshotId: null, changeRequestId: null,
      actionKey: 'leave.requests.create', policyId: 'pol-1', policyVersion: 1,
      requesterId: MANAGER_ID, subjectUserId: null, branchId: BRANCH_ID, departmentId: DEPT_ID,
      approverId: null, delegatedFromId: null, targetEntityType: 'LeaveRequest', targetEntityId: 'lv-1',
      targetVersion: 1, payloadHash: 'a'.repeat(64), currentStage: 1, totalStages: 1,
      revisionTargetStage: null, soloOwnerOverride: false, decision: 'PENDING',
      dueAt: new Date(Date.now() - 3600_000), escalateAt: new Date(Date.now() - 3600_000),
      decidedAt: null, comment: null, createdAt: new Date(), updatedAt: new Date(),
      stepsSnapshot: {
        stages: [{
          stageId: 's1', stageOrder: 1, originalStageOrder: 1, mode: 'SEQ', quorum: 1,
          approverType: 'ROLE', approverRef: 'BRANCH_MANAGER', escalateToRef: 'HR_ADMIN',
          resolvedApproverUserIds: [MANAGER_ID], fallbackTierUsed: 'PRIMARY', delegatedFromUserIds: [],
        }],
      },
    }]);
    repo.findActiveUsersByRole.mockResolvedValueOnce([
      { userId: HR_ID, fullName: 'HR', roleNames: ['HR_ADMIN'], branchId: null, departmentId: null, isActive: true },
    ]);
    const scan = await slaService.scanAndEscalateOverdueWorkflows();
    expect(scan.acquiredLease).toBe(true);
    expect(scan.escalatedCount).toBe(1);
    expect(repo.markWorkflowEscalated).toHaveBeenCalledTimes(1);
  });
});
