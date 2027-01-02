import { createHash, createHmac } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUnitOfWork } from '../../common/types/unit-of-work';
import { ApprovalRegistryService } from '../../core/approvals';
import type { ApprovalEngineService } from '../approvals/services/approval-engine.service';
import type {
  BiometricDeviceReviewDetailsRecord,
  IIntegrationsRepository,
} from './data-access/interfaces/integrations.repository.interface';
import { DeviceApprovalAdapterService } from './services/sub-modules/device-approval-adapter.service';
import { TelegramBotReportingService } from './services/sub-modules/telegram-bot-reporting.service';
import { TelegramSelfLinkService } from './services/sub-modules/telegram-self-link.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333';
const DEVICE_ID = '44444444-4444-4444-8444-444444444444';
const BRANCH_ID = '55555555-5555-4555-8555-555555555555';
const WORKFLOW_ID = '66666666-6666-4666-8666-666666666666';
const WEBHOOK_SECRET = 'nexhr-test-telegram-webhook-secret-token-2026';
const HMAC_SECRET = 'nexhr-test-approval-hmac-secret-at-least-32-chars!!';

function signTestApprovalToken(payload: Record<string, unknown>, secret = HMAC_SECRET): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function makeDevice(
  overrides: Partial<BiometricDeviceReviewDetailsRecord> = {},
): BiometricDeviceReviewDetailsRecord {
  return {
    deviceId: DEVICE_ID,
    tenantId: TENANT_ID,
    branchId: BRANCH_ID,
    branchName: 'Phnom Penh Factory',
    serialNumber: 'TM20-PP-001',
    modelName: 'TM20',
    protocol: 'TIMMY_AIFACE_WS',
    deviceStatus: 'PENDING_APPROVAL',
    syncMode: 'PUSH_AND_PULL',
    fieldMapProfile: 'TM20',
    hwFingerprint: null,
    allowedCidrs: [],
    firmwareVersion: 'v3.2.1',
    lastSeenIp: '203.0.113.42',
    lastHeartbeatAt: new Date('2026-12-30T01:00:00.000Z'),
    isActive: false,
    ...overrides,
  };
}

describe('BiometricDeviceApprovalAdapter & Telegram QR Self-Link / 1-Tap Webhook', () => {
  const origWebhookSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
  const origHmacSecret = process.env.APPROVAL_HMAC_SECRET;

  beforeEach(() => {
    process.env.TELEGRAM_WEBHOOK_SECRET = WEBHOOK_SECRET;
    process.env.APPROVAL_HMAC_SECRET = HMAC_SECRET;
  });

  afterEach(() => {
    if (origWebhookSecret === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET;
    else process.env.TELEGRAM_WEBHOOK_SECRET = origWebhookSecret;
    if (origHmacSecret === undefined) delete process.env.APPROVAL_HMAC_SECRET;
    else process.env.APPROVAL_HMAC_SECRET = origHmacSecret;
  });

  it('registers BiometricDeviceApprovalAdapter, returns review context with serial/branch/model/warnings, and activates or quarantines inside UOW', async () => {
    const registry = new ApprovalRegistryService();
    const activateDeviceInUow = vi.fn().mockResolvedValue(
      makeDevice({ deviceStatus: 'ACTIVE', isActive: true }),
    );
    const quarantineDeviceInUow = vi.fn().mockResolvedValue(
      makeDevice({ deviceStatus: 'QUARANTINED', isActive: false }),
    );

    const mockRepo: Partial<IIntegrationsRepository> = {
      findDeviceReviewDetailsInUow: vi.fn().mockResolvedValue(makeDevice()),
      activateDeviceInUow,
      quarantineDeviceInUow,
    };

    const adapterService = new DeviceApprovalAdapterService(
      mockRepo as IIntegrationsRepository,
      registry,
    );
    adapterService.onModuleInit();

    expect(registry.getEntityAdapterByActionId('integrations.devices.approve')).toBe(
      adapterService.adapter,
    );

    const uow = createUnitOfWork(TENANT_ID, {});
    const ctx = await adapterService.loadReviewContext(uow, TENANT_ID, DEVICE_ID, {
      hasIdentityBankingPii: false,
      hasCompensationPayrollPii: false,
    });
    expect(ctx.deepLinkPath).toBe('/settings?tab=integrations');
    expect(ctx.metrics?.find((m) => m.labelEn === 'Serial Number')?.value).toBe('TM20-PP-001');
    expect(ctx.metrics?.find((m) => m.labelEn === 'Branch')?.value).toBe('Phnom Penh Factory');
    expect(ctx.metrics?.find((m) => m.labelEn === 'Model / Profile')?.value).toContain('TM20');
    expect(ctx.warnings?.some((w) => w.includes('Hardware fingerprint is not pinned'))).toBe(true);

    const wf = {
      workflowId: WORKFLOW_ID,
      tenantId: TENANT_ID,
      actionKey: 'integrations.devices.approve',
      targetEntityType: 'BiometricDevice',
      targetEntityId: DEVICE_ID,
      targetVersion: 1,
      requesterId: OTHER_USER_ID,
      currentStage: 1,
      totalStages: 1,
      decision: 'APPROVED',
    };
    const meta = { actorUserId: USER_ID, channel: 'WEB', decidedAt: new Date() };

    const approvedRes = await adapterService.onFinalApproved(uow, wf, meta);
    expect(approvedRes.deviceStatus).toBe('ACTIVE');
    expect(approvedRes.isActive).toBe(true);
    expect(activateDeviceInUow).toHaveBeenCalledTimes(1);

    const rejectedRes = await adapterService.onRejected(uow, wf, {
      ...meta,
      comment: 'Unknown MAC address',
    });
    expect(rejectedRes.deviceStatus).toBe('QUARANTINED');
    expect(quarantineDeviceInUow).toHaveBeenCalledTimes(1);
  });

  it('issues QR deep-link token storing only SHA-256 hash, polls status, unlinks, and handles /start u_<token>', async () => {
    const saveUserTelegramLinkToken = vi.fn().mockResolvedValue(undefined);
    const consumeUserTelegramLinkToken = vi.fn().mockResolvedValue({
      status: 'LINKED',
      userId: USER_ID,
      telegramUsername: 'sokha_mgr',
    });
    const unlinkUserTelegram = vi.fn().mockResolvedValue({
      unlinked: true,
      previousChatId: '987654321',
    });

    const mockRepo: Partial<IIntegrationsRepository> = {
      saveUserTelegramLinkToken,
      getTelegramGroupConfig: vi.fn().mockResolvedValue({
        configId: 'cfg-1',
        tenantId: TENANT_ID,
        botTokenEnc: 'enc:tok',
        botUsername: '@nexhr_bot',
        hrGroupChatId: '-1001234',
        isEnabled: true,
        updatedAt: new Date(),
      }),
      getUserTelegramLinkStatus: vi.fn().mockResolvedValue({
        userId: USER_ID,
        telegramChatId: '987654321',
        telegramUsername: 'sokha_mgr',
        status: 'ACTIVE',
      }),
      unlinkUserTelegram,
      consumeUserTelegramLinkToken,
    };

    const reporting = new TelegramBotReportingService();
    const service = new TelegramSelfLinkService(
      mockRepo as IIntegrationsRepository,
      reporting,
    );

    const issued = await service.issueLinkToken(TENANT_ID, USER_ID);
    expect(issued.botConfigured).toBe(true);
    expect(issued.deepLinkUrl).toMatch(/^https:\/\/t\.me\/nexhr_bot\?start=u_[A-Za-z0-9_-]{32}$/);

    const rawToken = issued.deepLinkUrl!.split('?start=u_')[1];
    const expectedHash = createHash('sha256').update(rawToken, 'utf8').digest('hex');
    expect(saveUserTelegramLinkToken).toHaveBeenCalledWith(
      USER_ID,
      expectedHash,
      expect.any(Date),
    );

    const status = await service.getLinkStatus(TENANT_ID, USER_ID);
    expect(status).toEqual({
      linked: true,
      telegramUsername: 'sokha_mgr',
      botConfigured: true,
    });

    // Fail closed on bad webhook secret
    await expect(
      service.handleWebhookUpdate('wrong-secret', {
        message: { text: `/start u_${rawToken}`, chat: { id: 987654321 } },
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Valid secret links Telegram chat via SHA-256 hash without echoing raw token
    const linkedRes = await service.handleWebhookUpdate(WEBHOOK_SECRET, {
      message: {
        text: `/start u_${rawToken}`,
        chat: { id: 987654321, username: 'sokha_mgr' },
        from: { id: 987654321, username: 'sokha_mgr' },
      },
    });
    expect(linkedRes.handled).toBe('START_LINK');
    expect(linkedRes.linked).toBe(true);
    expect(linkedRes.replyText).not.toContain(rawToken);
    expect(consumeUserTelegramLinkToken).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenHash: expectedHash,
        chatId: '987654321',
        username: 'sokha_mgr',
      }),
    );

    const unlinked = await service.unlinkTelegram(TENANT_ID, USER_ID);
    expect(unlinked).toEqual({ linked: false, unlinked: true });
    expect(unlinkUserTelegram).toHaveBeenCalledWith(USER_ID, TENANT_ID);
  });

  it('approves signed low-risk 1-tap callback without PII leakage, blocks chatId mismatch, and rejects high-risk actions', async () => {
    const decideWorkflow = vi.fn().mockResolvedValue({
      workflowId: WORKFLOW_ID,
      decision: 'APPROVED',
      currentStage: 1,
      totalStages: 1,
      executed: true,
      executionSummary: {
        leaveRequestId: 'lr-1',
        days: 2,
        baseSalary: '1500', // Sensitive field that MUST be stripped!
        bankAccount: '001234567',
      },
    });

    const mockRepo: Partial<IIntegrationsRepository> = {
      findUserByTelegramChatId: vi.fn(async (chatId: string) => {
        if (chatId === '777001') {
          return {
            userId: USER_ID,
            status: 'ACTIVE',
            telegramChatId: '777001',
            telegramUsername: 'approver_ok',
            activeTenantIds: [TENANT_ID],
          };
        }
        if (chatId === '999002') {
          return {
            userId: OTHER_USER_ID,
            status: 'ACTIVE',
            telegramChatId: '999002',
            telegramUsername: 'impostor',
            activeTenantIds: [TENANT_ID],
          };
        }
        return null;
      }),
      findWorkflowTenantForTelegramCallback: vi.fn().mockResolvedValue({
        tenantId: TENANT_ID,
        workflowId: WORKFLOW_ID,
        actionKey: 'leave.requests.create',
        targetEntityType: 'LeaveRequest',
        targetEntityId: 'lr-1',
        targetVersion: 3,
        decision: 'PENDING',
        allowTelegramTap: true,
        requireStepUpMfa: false,
      }),
    };

    const service = new TelegramSelfLinkService(
      mockRepo as IIntegrationsRepository,
      new TelegramBotReportingService(),
      { decideWorkflow } as unknown as ApprovalEngineService,
    );

    const validToken = signTestApprovalToken({
      workflowId: WORKFLOW_ID,
      stageOrder: 1,
      approverUserId: USER_ID,
      targetVersion: 3,
      expiresAt: Date.now() + 300_000,
    });

    // 1. Valid low-risk 1-tap callback succeeds and strips Sensitive PII
    const okRes = await service.handleWebhookUpdate(WEBHOOK_SECRET, {
      callback_query: {
        id: 'cb-1',
        data: `appr:${validToken}`,
        from: { id: 777001 },
        message: { chat: { id: 777001 } },
      },
    });
    expect(okRes.approved).toBe(true);
    expect(okRes.decision).toBe('APPROVED');
    expect(okRes.summary).toEqual({ leaveRequestId: 'lr-1', days: 2 });
    expect(okRes.summary).not.toHaveProperty('baseSalary');
    expect(okRes.summary).not.toHaveProperty('bankAccount');
    expect(decideWorkflow).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      workflowId: WORKFLOW_ID,
      actorUserId: USER_ID,
      decision: 'APPROVED',
      expectedTargetVersion: 3,
      channel: 'TELEGRAM',
    });

    // 2. Chat ID mismatch (impostor tapping another approver's button) is blocked!
    decideWorkflow.mockClear();
    const mismatchRes = await service.handleWebhookUpdate(WEBHOOK_SECRET, {
      callback_query: {
        id: 'cb-2',
        data: `appr:${validToken}`,
        from: { id: 999002 },
        message: { chat: { id: 999002 } },
      },
    });
    expect(mismatchRes.approved).toBe(false);
    expect(mismatchRes.code).toBe('TELEGRAM_CHAT_MISMATCH');
    expect(decideWorkflow).not.toHaveBeenCalled();

    // 3. High-risk statutory action (payroll.cycles.lock) is strictly rejected on Telegram!
    (mockRepo.findWorkflowTenantForTelegramCallback as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      tenantId: TENANT_ID,
      workflowId: WORKFLOW_ID,
      actionKey: 'payroll.cycles.lock',
      targetEntityType: 'PayrollCycle',
      targetEntityId: 'cyc-1',
      targetVersion: 1,
      decision: 'PENDING',
      allowTelegramTap: true, // Even if misconfigured on policy, registry floor blocks it!
      requireStepUpMfa: true,
    });

    const highRiskRes = await service.handleWebhookUpdate(WEBHOOK_SECRET, {
      callback_query: {
        id: 'cb-3',
        data: `appr:${validToken}`,
        from: { id: 777001 },
        message: { chat: { id: 777001 } },
      },
    });
    expect(highRiskRes.approved).toBe(false);
    expect(highRiskRes.code).toBe('TELEGRAM_HIGH_RISK_FORBIDDEN');
    expect(decideWorkflow).not.toHaveBeenCalled();

    // 4. Tampered HMAC signature is rejected!
    const tamperedRes = await service.handleWebhookUpdate(WEBHOOK_SECRET, {
      callback_query: {
        id: 'cb-4',
        data: `appr:${validToken.slice(0, -4)}AAAA`,
        from: { id: 777001 },
        message: { chat: { id: 777001 } },
      },
    });
    expect(tamperedRes.approved).toBe(false);
    expect(tamperedRes.code).toBe('INVALID_OR_EXPIRED_TOKEN');
    expect(decideWorkflow).not.toHaveBeenCalled();
  });
});
