import 'reflect-metadata';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { authenticator } from 'otplib';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRE_PERMISSION_KEY } from '../../common/decorators';
import { ACTION_KEY_META } from '../../common/decorators/action.decorator';
import { BulkItemStatus } from '../../common/dto/bulk-action.dto';
import { FieldEncryptionService } from '../../core/crypto/field-encryption.service';
import type { KnowledgePrepService } from '../../core/knowledge-prep/knowledge-prep.service';
import type { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';
import { IntegrationsController } from './api/integrations.controller';
import type {
  BiometricDeviceRecord,
  IIntegrationsRepository,
} from './data-access/interfaces/integrations.repository.interface';
import { PrismaIntegrationsRepository } from './data-access/prisma/prisma-integrations.repository';
import { IntegrationsService } from './services/integrations.service';
import { BiometricProtocolAdapterService } from './services/sub-modules/biometric-protocol-adapter.service';
import { ResilienceEgressFirewallService } from './services/sub-modules/resilience-egress-firewall.service';
import { SmsEmailWebhookAdapterService } from './services/sub-modules/sms-email-webhook-adapter.service';
import { TelegramBotReportingService } from './services/sub-modules/telegram-bot-reporting.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_1 = '22222222-2222-4222-8222-222222222221';
const DEVICE_2 = '22222222-2222-4222-8222-222222222222';
const CREATOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const PEER_APPROVER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TEST_PII_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_TG_KEY =
  'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function makeDevice(
  deviceId: string,
  overrides?: Partial<BiometricDeviceRecord>,
): BiometricDeviceRecord {
  return {
    deviceId,
    tenantId: TENANT_ID,
    branchId: '44444444-4444-4444-8444-444444444444',
    serialNumber: `TM-AI06F-${deviceId.slice(-4)}`,
    modelName: 'TM-AI06F',
    protocol: 'TIMMY_AIFACE_WS',
    deviceStatus: 'PENDING_APPROVAL',
    syncMode: 'MANUAL_ON_DEMAND',
    fieldMapProfile: 'TIMMY_V1',
    hwFingerprint: null,
    allowedCidrs: [],
    firmwareVersion: null,
    lastSeenIp: null,
    isActive: false,
    ...overrides,
  };
}

function buildHarness(
  repoOverrides?: Partial<IIntegrationsRepository>,
  appendWormRecord = vi.fn().mockResolvedValue({ entryId: 'worm-1', entryHash: 'h' }),
) {
  const encryption = new FieldEncryptionService({
    piiKey: TEST_PII_KEY,
    telegramKey: TEST_TG_KEY,
  });
  const repository: IIntegrationsRepository = {
    listDevices: vi.fn().mockResolvedValue([]),
    findDeviceById: vi.fn().mockResolvedValue(makeDevice(DEVICE_1)),
    findDeviceCreatorUserId: vi.fn().mockResolvedValue(CREATOR_ID),
    getSoloOwnerOverrideEligibility: vi.fn().mockResolvedValue(null),
    findDeviceBySerial: vi.fn().mockResolvedValue(null),
    createDevice: vi.fn(),
    updateDevice: vi.fn(async (tenantId, deviceId, patch) => ({
      ...makeDevice(deviceId),
      tenantId,
      deviceStatus: patch.deviceStatus ?? 'ACTIVE',
      isActive: patch.isActive ?? true,
    })),
    queueDeviceCommand: vi.fn(),
    listDeviceRawLogs: vi.fn(),
    listActiveEnrollmentsForEmployee: vi.fn().mockResolvedValue([]),
    createDeviceEnrollment: vi.fn(),
    getTelegramGroupConfig: vi.fn().mockResolvedValue(null),
    upsertTelegramGroupConfig: vi.fn(),
    listTelegramOutbox: vi.fn(),
    logDeliveryAttempt: vi.fn(),
    getCachedNbcRate: vi.fn().mockResolvedValue(null),
    upsertNbcRate: vi.fn(),
    ...repoOverrides,
  };

  const service = new IntegrationsService(
    repository,
    new BiometricProtocolAdapterService(),
    new TelegramBotReportingService(),
    new SmsEmailWebhookAdapterService(),
    new ResilienceEgressFirewallService(),
    encryption,
    undefined,
    { appendWormRecord } as unknown as KnowledgePrepService,
  );

  return { service, repository, encryption, appendWormRecord };
}

describe('Biometric Device Approval Four-Eyes SoD & Solo-Owner Override (Phase 1B)', () => {
  it('decorates approveDevice and bulkDeviceAction with @Action("integrations.devices.approve") and Sensitive ADM-15 metadata', () => {
    const proto = IntegrationsController.prototype;
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.approveDevice)).toBe(
      'integrations.devices.approve',
    );
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.bulkDeviceAction)).toBe(
      'integrations.devices.approve',
    );
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.approveDevice),
    ).toEqual({
      target: 'integrations:devices:approve',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
  });

  it('blocks self-approval on single approveDevice with 403 + APPROVAL_SOD_DENIED WORM log, and allows distinct peer approval', async () => {
    const { service, repository, appendWormRecord } = buildHarness();

    await expect(
      service.approveDevice(TENANT_ID, DEVICE_1, {}, CREATOR_ID.toUpperCase()),
    ).rejects.toThrow(ForbiddenException);
    expect(repository.updateDevice).not.toHaveBeenCalled();
    expect(appendWormRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        action: 'APPROVAL_SOD_DENIED',
        entityId: DEVICE_1,
      }),
    );

    const approved = await service.approveDevice(
      TENANT_ID,
      DEVICE_1,
      {},
      PEER_APPROVER_ID,
    );
    expect(approved.deviceStatus).toBe('ACTIVE');
    expect(repository.updateDevice).toHaveBeenCalledTimes(1);
  });

  it('allows audited soloOwnerOverride on approveDevice ONLY for sole active system OWNER with verified Step-Up MFA and reason', async () => {
    const { service, repository, encryption, appendWormRecord } = buildHarness();
    const secret = authenticator.generateSecret();
    const totpSecretEnc = encryption.encrypt(
      secret,
      FieldEncryptionService.formatAad(
        CREATOR_ID,
        'user_accounts',
        'totp_secret_enc',
      ),
    );
    const validCode = authenticator.generate(secret);

    await expect(
      service.approveDevice(
        TENANT_ID,
        DEVICE_1,
        { soloOwnerOverride: true, overrideReason: '', stepUpMfaCode: validCode },
        CREATOR_ID,
      ),
    ).rejects.toThrow(BadRequestException);

    vi.mocked(repository.getSoloOwnerOverrideEligibility!).mockResolvedValueOnce({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 2,
      mfaEnabled: true,
      totpSecretEnc,
    });
    await expect(
      service.approveDevice(
        TENANT_ID,
        DEVICE_1,
        {
          soloOwnerOverride: true,
          overrideReason: 'Emergency terminal activation',
          stepUpMfaCode: validCode,
        },
        CREATOR_ID,
      ),
    ).rejects.toThrow(ForbiddenException);

    vi.mocked(repository.getSoloOwnerOverrideEligibility!).mockResolvedValueOnce({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 1,
      mfaEnabled: true,
      totpSecretEnc,
    });
    await expect(
      service.approveDevice(
        TENANT_ID,
        DEVICE_1,
        {
          soloOwnerOverride: true,
          overrideReason: 'Emergency terminal activation',
          stepUpMfaCode: '999999',
        },
        CREATOR_ID,
      ),
    ).rejects.toThrow(ForbiddenException);

    vi.mocked(repository.getSoloOwnerOverrideEligibility!).mockResolvedValueOnce({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 1,
      mfaEnabled: true,
      totpSecretEnc,
    });
    const approved = await service.approveDevice(
      TENANT_ID,
      DEVICE_1,
      {
        soloOwnerOverride: true,
        overrideReason: 'Single-owner factory terminal onboarding',
        stepUpMfaCode: validCode,
      },
      CREATOR_ID,
    );
    expect(approved.deviceStatus).toBe('ACTIVE');
    expect(appendWormRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SOLO_OWNER_OVERRIDE',
        entityId: DEVICE_1,
      }),
    );
  });

  it('enforces per-device Four-Eyes SoD and soloOwnerOverride in bulkDeviceAction(APPROVE)', async () => {
    const { service, repository, encryption, appendWormRecord } = buildHarness({
      findDeviceById: vi.fn(async (_t, id) => makeDevice(id)),
      findDeviceCreatorUserId: vi.fn(async (_t, id) =>
        id === DEVICE_1 ? CREATOR_ID : PEER_APPROVER_ID,
      ),
    });

    const partial = await service.bulkDeviceAction(
      TENANT_ID,
      { ids: [DEVICE_1, DEVICE_2], action: 'APPROVE' },
      CREATOR_ID,
    );
    expect(partial.succeeded).toBe(1);
    expect(partial.failed).toBe(1);
    expect(partial.results[0]).toMatchObject({
      id: DEVICE_1,
      status: BulkItemStatus.FAILED,
      errorCode: 'APPROVAL_SOD_DENIED',
    });
    expect(partial.results[1]).toMatchObject({
      id: DEVICE_2,
      status: BulkItemStatus.SUCCEEDED,
      ok: true,
    });

    vi.mocked(repository.findDeviceCreatorUserId!).mockResolvedValue(CREATOR_ID);
    const secret = authenticator.generateSecret();
    const totpSecretEnc = encryption.encrypt(
      secret,
      FieldEncryptionService.formatAad(
        CREATOR_ID,
        'user_accounts',
        'totp_secret_enc',
      ),
    );
    const validCode = authenticator.generate(secret);
    vi.mocked(repository.getSoloOwnerOverrideEligibility!).mockResolvedValue({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 1,
      mfaEnabled: true,
      totpSecretEnc,
    });

    const bulkOverride = await service.bulkDeviceAction(
      TENANT_ID,
      {
        ids: [DEVICE_1, DEVICE_2],
        action: 'APPROVE',
        soloOwnerOverride: true,
        overrideReason: 'Sole owner batch activation',
        stepUpMfaCode: validCode,
      },
      CREATOR_ID,
    );
    expect(bulkOverride.succeeded).toBe(2);
    expect(bulkOverride.failed).toBe(0);
    expect(
      appendWormRecord.mock.calls.filter(
        ([arg]) => arg.action === 'SOLO_OWNER_OVERRIDE',
      ).length,
    ).toBe(2);
  });

  it('resolves device creator from WORM BIOMETRIC_DEVICE_CREATED audit in PrismaIntegrationsRepository', async () => {
    const mockTx = {
      wormAuditLog: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({ actorUserId: CREATOR_ID }),
      },
      approvalWorkflowInstance: {
        findFirst: vi.fn().mockResolvedValue(null),
      },
    };
    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (fn: (tx: unknown) => Promise<unknown>) => fn(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaIntegrationsRepository(tenantPrisma);
    const creator = await repo.findDeviceCreatorUserId(TENANT_ID, DEVICE_1);
    expect(creator).toBe(CREATOR_ID);
  });
});
