import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { NOTIFICATIONS_QUEUE } from '../../../core/queues/queues.tokens';
import type { IIntegrationsRepository } from '../data-access/interfaces/integrations.repository.interface';
import {
  IntegrationsService,
  NOTIFICATIONS_DISPATCH_QUEUE,
  type NotificationsDispatchQueue,
} from './integrations.service';
import {
  BLOCKED_FACTORY_WIPE_COMMANDS,
  BiometricProtocolAdapterService,
} from './sub-modules/biometric-protocol-adapter.service';
import { ResilienceEgressFirewallService } from './sub-modules/resilience-egress-firewall.service';
import { SmsEmailWebhookAdapterService } from './sub-modules/sms-email-webhook-adapter.service';
import { TelegramBotReportingService } from './sub-modules/telegram-bot-reporting.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const DEVICE_ID = '22222222-2222-4222-8222-222222222222';
const EMPLOYEE_ID = '33333333-3333-4333-8333-333333333333';

function createMockRepository(): IIntegrationsRepository {
  return {
    listDevices: vi.fn().mockResolvedValue([]),
    findDeviceById: vi.fn().mockResolvedValue({
      deviceId: DEVICE_ID,
      tenantId: TENANT_ID,
      branchId: '44444444-4444-4444-8444-444444444444',
      serialNumber: 'TM-AI06F-0001',
      modelName: 'TM-AI06F',
      protocol: 'TIMMY_AIFACE_WS',
      deviceStatus: 'ACTIVE',
      syncMode: 'MANUAL_ON_DEMAND',
      fieldMapProfile: 'TIMMY_V1',
      hwFingerprint: null,
      allowedCidrs: [],
      firmwareVersion: null,
      lastSeenIp: null,
      isActive: true,
    }),
    findDeviceBySerial: vi.fn().mockResolvedValue(null),
    createDevice: vi.fn(),
    updateDevice: vi.fn().mockImplementation(async (tenantId, deviceId, input) => ({
      deviceId,
      tenantId,
      branchId: '44444444-4444-4444-8444-444444444444',
      serialNumber: 'TM-AI06F-0001',
      modelName: input.modelName ?? 'TM-AI06F',
      protocol: input.protocol ?? 'TIMMY_AIFACE_WS',
      deviceStatus: input.deviceStatus ?? 'PENDING_APPROVAL',
      syncMode: input.syncMode ?? 'MANUAL_ON_DEMAND',
      fieldMapProfile: input.fieldMapProfile ?? 'TIMMY_V1',
      hwFingerprint: input.hwFingerprint ?? null,
      allowedCidrs: input.allowedCidrs ?? [],
      firmwareVersion: input.firmwareVersion ?? null,
      lastSeenIp: null,
      isActive: input.isActive ?? true,
    })),
    queueDeviceCommand: vi.fn().mockImplementation(async (tenantId, input) => ({
      commandId: '55555555-5555-4555-8555-555555555555',
      tenantId,
      deviceId: input.deviceId,
      cmd: input.cmd,
      payloadRefJson: input.payloadRefJson ?? null,
      dedupeKey: input.dedupeKey,
      status: 'PENDING',
      attempts: 0,
      lastError: null,
      createdAt: new Date(),
    })),
    listDeviceRawLogs: vi.fn().mockResolvedValue({
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
    }),
    listActiveEnrollmentsForEmployee: vi.fn().mockResolvedValue([]),
    createDeviceEnrollment: vi
      .fn()
      .mockImplementation(async (tenantId, input) => ({
        enrollmentId: '99999999-9999-4999-8999-999999999999',
        tenantId,
        employeeId: input.employeeId,
        deviceId: input.deviceId,
        enrollId: input.enrollId,
        syncState: 'PENDING_PUSH',
        syncSource: input.syncSource ?? 'MANUAL',
        lastPushedHash: null,
        syncedAt: null,
        graceDeleteAt: null,
        version: 1,
        validFrom: new Date(),
        validTo: null,
      })),
    getTelegramGroupConfig: vi.fn().mockResolvedValue(null),
    upsertTelegramGroupConfig: vi.fn().mockImplementation(async (input) => ({
      configId: '66666666-6666-4666-8666-666666666666',
      tenantId: input.tenantId,
      botTokenEnc: input.botTokenEnc,
      botUsername: input.botUsername,
      hrGroupChatId: input.hrGroupChatId,
      isEnabled: input.isEnabled ?? true,
      updatedAt: new Date(),
    })),
    listTelegramOutbox: vi.fn().mockResolvedValue({
      items: [],
      pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
    }),
    logDeliveryAttempt: vi.fn().mockImplementation(async (input) => ({
      attemptId: '77777777-7777-4777-8777-777777777777',
      tenantId: input.tenantId,
      channel: input.channel,
      recipient: input.recipient,
      status: input.status,
      retryCount: input.retryCount ?? 0,
      lastError: input.lastError ?? null,
      updatedAt: new Date(),
    })),
    getCachedNbcRate: vi.fn().mockResolvedValue(null),
    upsertNbcRate: vi
      .fn()
      .mockImplementation(
        async (_tenantId, effectiveDate, usdToKhr, source) => ({
          effectiveDate,
          usdToKhr,
          source,
          fetchedAt: new Date(),
        }),
      ),
  };
}

function createHarness(
  notificationsQueue?: NotificationsDispatchQueue,
  knowledgePrep?: { appendWormRecord: ReturnType<typeof vi.fn> },
) {
  const repository = createMockRepository();
  const biometricAdapter = new BiometricProtocolAdapterService();
  const telegramReporting = new TelegramBotReportingService();
  const smsEmailWebhookAdapter = new SmsEmailWebhookAdapterService();
  const egressFirewall = new ResilienceEgressFirewallService();
  const fieldEncryption = new FieldEncryptionService({
    piiKey: randomBytes(32).toString('hex'),
    telegramKey: randomBytes(32).toString('hex'),
  });
  const service = new IntegrationsService(
    repository,
    biometricAdapter,
    telegramReporting,
    smsEmailWebhookAdapter,
    egressFirewall,
    fieldEncryption,
    notificationsQueue,
    knowledgePrep as never,
  );
  return {
    service,
    repository,
    biometricAdapter,
    egressFirewall,
    fieldEncryption,
  };
}

describe('IntegrationsService', () => {
  it('binds canonical NOTIFICATIONS_QUEUE token from src/core/queues/queues.tokens.ts', () => {
    expect(NOTIFICATIONS_DISPATCH_QUEUE).toBe(NOTIFICATIONS_QUEUE);
    expect(NOTIFICATIONS_QUEUE).toBe(Symbol.for('NOTIFICATIONS_QUEUE'));
  });

  describe('NBC FX rate (YYYY-MM-DD, [3000, 6000] bounds, effective-dated non-destructive history)', () => {
    it('throws 422 UnprocessableEntityException when no published rate exists', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.getCachedNbcRate).mockResolvedValueOnce(null);

      await expect(
        service.getEffectiveNbcRate(TENANT_ID, '2026-12-23'),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it.each(['0', '-4050', '', 'not-a-number', '0.01', '2999.99', '6000.01'])(
      'throws 422 UnprocessableEntityException for invalid or out-of-bounds cached rate "%s"',
      async (badRate) => {
        const { service, repository } = createHarness();
        vi.mocked(repository.getCachedNbcRate).mockResolvedValueOnce({
          effectiveDate: '2026-12-23',
          usdToKhr: badRate,
          source: 'NBC_DAILY_FX',
          fetchedAt: new Date(),
        });

        await expect(
          service.getEffectiveNbcRate(TENANT_ID, '2026-12-23'),
        ).rejects.toThrow(UnprocessableEntityException);
      },
    );

    it.each(['2026/12/23', '23-12-2026', '2026-02-30', 'not-a-date'])(
      'rejects malformed or non-existent calendar effectiveDate "%s"',
      async (badDate) => {
        const { service } = createHarness();
        await expect(
          service.upsertNbcRate(TENANT_ID, badDate, '4085'),
        ).rejects.toThrow(UnprocessableEntityException);
        await expect(
          service.getEffectiveNbcRate(TENANT_ID, badDate),
        ).rejects.toThrow(UnprocessableEntityException);
      },
    );

    it('returns the published rate when valid and within [3000, 6000]', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.getCachedNbcRate).mockResolvedValueOnce({
        effectiveDate: '2026-12-23',
        usdToKhr: '4085',
        source: 'NBC_DAILY_FX',
        fetchedAt: new Date(),
      });

      const result = await service.getEffectiveNbcRate(TENANT_ID, '2026-12-23');
      expect(result).toEqual({
        effectiveDate: '2026-12-23',
        usdToKhr: '4085',
        source: 'NBC_DAILY_FX',
      });
    });

    it('rejects non-positive or implausible rates (< 3000 or > 6000) on upsertNbcRate', async () => {
      const { service } = createHarness();
      await expect(
        service.upsertNbcRate(TENANT_ID, '2026-12-23', '0'),
      ).rejects.toThrow(UnprocessableEntityException);
      await expect(
        service.upsertNbcRate(TENANT_ID, '2026-12-23', '2500'),
      ).rejects.toThrow(UnprocessableEntityException);
      await expect(
        service.upsertNbcRate(TENANT_ID, '2026-12-23', '6500'),
      ).rejects.toThrow(UnprocessableEntityException);
    });
  });

  describe('Rule 8 egress firewall & SSRF blocklist', () => {
    it.each([
      'http://hooks.example.com/nexhr',
      'https://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/admin',
      'https://10.0.0.5/internal',
      'https://172.16.1.10/api',
      'https://192.168.1.1/router',
      'https://[::1]/local',
      'https://[::ffff:127.0.0.1]/mapped',
      'https://[::ffff:8.8.8.8]/mapped-any',
      'https://[64:ff9b::127.0.0.1]/nat64',
      'https://[64:ff9b::8.8.8.8]/nat64-any',
      'https://[fe80::1]/link-local',
      'https://[febf::1]/link-local-high',
      'https://[fc00::1]/ula',
      'https://[fd12:3456::1]/ula-fd',
      'https://localhost/secret',
      'https://r2/bucket',
      'https://redis/0',
      'https://postgres/db',
      'https://api.internal/health',
      'https://service.railway.internal/rpc',
      'https://localhost./secret',
      'https://metadata.google.internal./computeMetadata/v1/',
      'https://metadata.azure.internal/metadata/instance',
      'https://service.railway.internal./rpc',
      'https://printer.local./status',
      'https://user:pass@public.example.com/hook',
      'https://[::127.0.0.1]/ipv4-compat',
      'https://[::7f00:1]/ipv4-compat-hex',
      'https://[2002:7f00:0001::]/6to4',
      'https://[2001::1]/teredo',
      'https://[100::1]/discard',
      'https://[fec0::1]/site-local',
      'https://192.0.0.1/ietf',
      'https://198.18.0.1/benchmark',
    ])('blocks forbidden outbound URL %s', (url) => {
      const { service } = createHarness();
      const result = service.validateWebhookTarget(url);
      expect(result.allowed).toBe(false);
    });

    it('blocks malformed DNS records, SSRF redirects, and clamps circuit breaker options', async () => {
      const { egressFirewall } = createHarness();

      const badDns = await egressFirewall.validateOutboundUrlWithDns(
        'https://weird.example.com/hook',
        async () => [{ address: 'not-an-ip', family: 4 }],
      );
      expect(badDns.allowed).toBe(false);

      const blockedRedirect = await egressFirewall.validateRedirectTarget(
        'https://public.example.com/hook',
        'https://127.0.0.1/admin',
        0,
        async () => [{ address: '93.184.216.34', family: 4 }],
      );
      expect(blockedRedirect.allowed).toBe(false);

      const tooManyHops = await egressFirewall.validateRedirectTarget(
        'https://public.example.com/hook',
        'https://public.example.com/next',
        5,
        async () => [{ address: '93.184.216.34', family: 4 }],
      );
      expect(tooManyHops.allowed).toBe(false);

      const clampedBreaker = egressFirewall.createCircuitBreaker(
        async () => 'ok',
        { timeout: 0, resetTimeout: 999_999, errorThresholdPercentage: 250 },
      );
      const opts = (
        clampedBreaker as unknown as {
          options: {
            timeout: number;
            resetTimeout: number;
            errorThresholdPercentage: number;
          };
        }
      ).options;
      expect(opts.timeout).toBe(500);
      expect(opts.resetTimeout).toBe(120_000);
      expect(opts.errorThresholdPercentage).toBe(100);
    });

    it('blocks DNS rebinding resolving to reserved IPv4/IPv6 ranges (SEC-18)', async () => {
      const { egressFirewall } = createHarness();

      for (const badAddr of [
        { address: '127.0.0.1', family: 4 },
        { address: '10.0.0.1', family: 4 },
        { address: '172.16.0.1', family: 4 },
        { address: '192.168.1.1', family: 4 },
        { address: '169.254.169.254', family: 4 },
        { address: 'fe80::1', family: 6 },
        { address: 'fc00::1', family: 6 },
        { address: '::ffff:127.0.0.1', family: 6 },
        { address: '64:ff9b::8.8.8.8', family: 6 },
      ]) {
        const res = await egressFirewall.validateOutboundUrlWithDns(
          'https://rebind.example.com/hook',
          async () => [badAddr],
        );
        expect(res.allowed).toBe(false);
        await expect(
          egressFirewall.assertSafeOutboundUrl(
            'https://rebind.example.com/hook',
            async () => [badAddr],
          ),
        ).rejects.toThrow(ForbiddenException);
      }

      const ok = await egressFirewall.assertSafeOutboundUrl(
        'https://public.example.com/hook',
        async () => [{ address: '93.184.216.34', family: 4 }],
      );
      expect(ok).toEqual({
        allowed: true,
        hostname: 'public.example.com',
        resolvedAddresses: ['93.184.216.34'],
      });
    });

    it('allows valid public https URLs and builds an SSRF-safe agent & opossum circuit breaker', async () => {
      const { egressFirewall } = createHarness();
      const url = 'https://hooks.example.com/nexhr';
      expect(egressFirewall.validateOutboundUrl(url)).toEqual({
        allowed: true,
        hostname: 'hooks.example.com',
      });
      expect(egressFirewall.createSsrfSafeAgent(url)).toBeDefined();
      const breaker = egressFirewall.createCircuitBreaker(
        async (x: number) => x * 2,
      );
      await expect(breaker.fire(21)).resolves.toBe(42);
    });
  });

  describe('Biometric adapter, TM20 profile, device approval/quarantine & blocklist', () => {
    it('models TM-AI06F and TM20 profiles with dual WSS :443 / TCP Proxy ws:// transports', () => {
      const { service } = createHarness();
      const status = service.getModuleStatus();
      expect(status.supportedModels).toEqual(['TM-AI06F', 'TM20']);
      expect(status.transports.map((t) => `${t.protocol}:${t.port}`)).toEqual([
        'wss:443',
        'ws:7788',
      ]);

      expect(service.getTimmyProfile('TIMMY_ALT').enrollIdField).toBe(
        'enroll_id',
      );
      expect(service.getTimmyProfile('TM20').profile).toBe('TM20');
    });

    it('approves PENDING_APPROVAL devices (with hwFingerprint & IPv4/IPv6 allowedCidrs) and quarantines compromised devices', async () => {
      const { service, repository } = createHarness();

      const approved = await service.approveDevice(TENANT_ID, DEVICE_ID, {
        hwFingerprint: 'sha256-hw-pin-001',
        allowedCidrs: ['203.0.113.10/32', '2001:db8:abcd::/48'],
      });
      expect(approved.deviceStatus).toBe('ACTIVE');
      expect(approved.isActive).toBe(true);
      expect(approved.hwFingerprint).toBe('sha256-hw-pin-001');
      expect(approved.allowedCidrs).toEqual([
        '203.0.113.10/32',
        '2001:db8:abcd::/48',
      ]);

      // Reject malformed CIDR on approveDevice
      await expect(
        service.approveDevice(TENANT_ID, DEVICE_ID, {
          allowedCidrs: ['999.999.999.999/99'],
        }),
      ).rejects.toThrow(BadRequestException);

      const quarantined = await service.quarantineDevice(
        TENANT_ID,
        DEVICE_ID,
        'Suspected tampered terminal',
      );
      expect(quarantined.deviceStatus).toBe('QUARANTINED');
      expect(quarantined.isActive).toBe(false);

      vi.mocked(repository.updateDevice).mockResolvedValueOnce(null);
      await expect(
        service.approveDevice(TENANT_ID, '00000000-0000-4000-8000-000000000000'),
      ).rejects.toThrow(NotFoundException);
    });

    it.each([...BLOCKED_FACTORY_WIPE_COMMANDS])(
      'blocks destructive command "%s" in safety check and sync queue',
      async (cmd) => {
        const { service } = createHarness();
        expect(service.checkBiometricCommandSafety(cmd).allowed).toBe(false);
        await expect(
          service.queueDeviceSyncCommand(TENANT_ID, DEVICE_ID, {
            command: cmd,
          }),
        ).rejects.toThrow(ForbiddenException);
      },
    );

    it('allows whitelisted safe commands like deleteuser and getnewlog', async () => {
      const { service, repository } = createHarness();
      expect(service.checkBiometricCommandSafety('deleteuser').allowed).toBe(
        true,
      );
      const queued = await service.queueDeviceSyncCommand(
        TENANT_ID,
        DEVICE_ID,
        { command: 'getnewlog' },
      );
      expect(queued.cmd).toBe('GET_NEW_LOG');
      expect(repository.queueDeviceCommand).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({ deviceId: DEVICE_ID, cmd: 'GET_NEW_LOG' }),
      );
    });

    it('rejects non-allowlisted / destructive variants, invalid envelopes, and commands to quarantined/inactive devices', async () => {
      const { service, repository, biometricAdapter } = createHarness();

      for (const cmd of ['factoryreset', 'wipeall', 'clearlog', 'unknowncmd']) {
        expect(service.checkBiometricCommandSafety(cmd).allowed).toBe(false);
      }

      expect(() =>
        biometricAdapter.buildSafeCommandEnvelope({
          cmd: 'getnewlog',
          sn: 'bad sn with spaces',
        }),
      ).toThrow(BadRequestException);
      expect(() =>
        biometricAdapter.buildSafeCommandEnvelope({
          cmd: 'getnewlog',
          sn: 'TM20-001',
          enrollid: -1,
        }),
      ).toThrow(BadRequestException);

      vi.mocked(repository.findDeviceById).mockResolvedValueOnce({
        deviceId: DEVICE_ID,
        tenantId: TENANT_ID,
        branchId: '44444444-4444-4444-8444-444444444444',
        serialNumber: 'TM-AI06F-0001',
        modelName: 'TM-AI06F',
        protocol: 'TIMMY_AIFACE_WS',
        deviceStatus: 'QUARANTINED',
        syncMode: 'MANUAL_ON_DEMAND',
        fieldMapProfile: 'TIMMY_V1',
        hwFingerprint: null,
        allowedCidrs: [],
        firmwareVersion: null,
        lastSeenIp: null,
        isActive: false,
      });

      await expect(
        service.queueDeviceSyncCommand(TENANT_ID, DEVICE_ID, {
          command: 'getnewlog',
        }),
      ).rejects.toThrow(ForbiddenException);
      expect(repository.queueDeviceCommand).not.toHaveBeenCalled();
    });

    it('records WORM audit logs for device approve, quarantine, and FX rate update', async () => {
      const knowledgePrepMock = {
        appendWormRecord: vi.fn().mockResolvedValue({ entryHash: 'abc' }),
      };
      const { service } = createHarness(undefined, knowledgePrepMock);
      const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

      await service.approveDevice(TENANT_ID, DEVICE_ID, {}, actorId);
      await service.quarantineDevice(TENANT_ID, DEVICE_ID, 'Tamper', actorId);
      await service.upsertNbcRate(
        TENANT_ID,
        '2026-12-23',
        '4085',
        'MANUAL_PUBLISH',
        actorId,
      );

      expect(knowledgePrepMock.appendWormRecord).toHaveBeenCalledTimes(3);
      expect(knowledgePrepMock.appendWormRecord).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          tenantId: TENANT_ID,
          moduleKey: 'integrations',
          action: 'BIOMETRIC_DEVICE_APPROVED',
          actorId,
          actorKind: 'HUMAN',
          entityId: DEVICE_ID,
        }),
      );
      expect(knowledgePrepMock.appendWormRecord).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          tenantId: TENANT_ID,
          moduleKey: 'integrations',
          action: 'BIOMETRIC_DEVICE_QUARANTINED',
          actorId,
          actorKind: 'HUMAN',
          entityId: DEVICE_ID,
        }),
      );
      expect(knowledgePrepMock.appendWormRecord).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          tenantId: TENANT_ID,
          moduleKey: 'integrations',
          action: 'NBC_FX_RATE_UPDATED',
          actorId,
          actorKind: 'HUMAN',
          entityId: null,
        }),
      );
    });
  });

  describe('Telegram token encryption, masking & blank-token update preservation', () => {
    it('encrypts plaintext botToken with AAD on upsert and returns only masked token', async () => {
      const { service, repository, fieldEncryption } = createHarness();
      const plaintextToken = '123456789:ABCDEFGH_SECRET_TOKEN_XYZ';
      const aad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'telegram_bot_configs',
        'bot_token_enc',
      );

      const saved = await service.upsertTelegramGroupConfig({
        tenantId: TENANT_ID,
        botTokenEnc: plaintextToken,
        botUsername: 'nexhr_test_bot',
        hrGroupChatId: '-1001234567890',
        isEnabled: true,
      });

      const persistedArg = vi.mocked(repository.upsertTelegramGroupConfig).mock
        .calls[0][0];
      expect(fieldEncryption.isEncrypted(persistedArg.botTokenEnc)).toBe(true);
      expect(persistedArg.botTokenEnc.startsWith('v2:')).toBe(true);
      expect(
        fieldEncryption.decryptTelegramToken(persistedArg.botTokenEnc, aad),
      ).toBe(plaintextToken);

      expect(saved.botTokenMasked).toBe('1234..._XYZ');
      expect('botTokenEnc' in saved).toBe(false);
    });

    it('keeps existing botTokenEnc when botToken is omitted/blank on update and rejects blank botToken on initial creation', async () => {
      const { service, repository, fieldEncryption } = createHarness();

      // Initial creation without botToken -> 400 BadRequestException
      vi.mocked(repository.getTelegramGroupConfig).mockResolvedValueOnce(null);
      await expect(
        service.upsertTelegramGroupConfig({
          tenantId: TENANT_ID,
          botTokenEnc: '',
          botUsername: 'nexhr_prod_bot',
          hrGroupChatId: '-100999',
          isEnabled: true,
        }),
      ).rejects.toThrow(BadRequestException);

      // Update with blank botToken -> retains existing encrypted token
      const existingEnc = fieldEncryption.encryptTelegramToken(
        '987654321:EXISTING_SECRET_9999',
        FieldEncryptionService.formatAad(
          TENANT_ID,
          'telegram_bot_configs',
          'bot_token_enc',
        ),
      );
      vi.mocked(repository.getTelegramGroupConfig).mockResolvedValueOnce({
        configId: '66666666-6666-4666-8666-666666666666',
        tenantId: TENANT_ID,
        botTokenEnc: existingEnc,
        botUsername: 'nexhr_prod_bot',
        hrGroupChatId: '-100999',
        isEnabled: true,
        updatedAt: new Date(),
      });

      const updated = await service.upsertTelegramGroupConfig({
        tenantId: TENANT_ID,
        botTokenEnc: '   ',
        botUsername: 'nexhr_prod_bot',
        hrGroupChatId: '-100888',
        isEnabled: false,
      });

      expect(
        vi.mocked(repository.upsertTelegramGroupConfig).mock.calls[0][0]
          .botTokenEnc,
      ).toBe(existingEnc);
      expect(updated.isEnabled).toBe(false);
      expect(updated.botTokenMasked).toBe('9876...9999');
    });
  });

  describe('Offboarding event listener & queue dispatch', () => {
    it('queues DELETE_USER (deleteuser) for each active device enrollment on offboarding', async () => {
      const { service, repository } = createHarness();
      vi.mocked(
        repository.listActiveEnrollmentsForEmployee,
      ).mockResolvedValueOnce([
        {
          enrollmentId: 'enroll-1',
          tenantId: TENANT_ID,
          employeeId: EMPLOYEE_ID,
          deviceId: DEVICE_ID,
          deviceSerialNumber: 'TM-AI06F-0001',
          enrollId: 101,
        },
        {
          enrollmentId: 'enroll-2',
          tenantId: TENANT_ID,
          employeeId: EMPLOYEE_ID,
          deviceId: '88888888-8888-4888-8888-888888888888',
          deviceSerialNumber: 'TM20-0002',
          enrollId: 202,
        },
      ]);

      const result = await service.handleEmployeeOffboarded({
        tenantId: TENANT_ID,
        employeeId: EMPLOYEE_ID,
        departureReason: 'RESIGNED',
      });

      expect(result.queuedCommands).toBe(2);
      expect(repository.queueDeviceCommand).toHaveBeenCalledTimes(2);
    });

    it('enqueues notifications-dispatch on queueTelegramTestMessage when queue is available', async () => {
      const queueMock: NotificationsDispatchQueue = {
        add: vi.fn().mockResolvedValue({ id: 'job-1' }),
      };
      const { service } = createHarness(queueMock);

      const res = await service.queueTelegramTestMessage(
        TENANT_ID,
        'user-1',
        '-1001234567890',
        'hello test',
      );

      expect(res.dispatched).toBe(true);
      expect(queueMock.add).toHaveBeenCalledWith('notifications-dispatch', {
        tenantId: TENANT_ID,
        outboxId: res.attemptId,
        batchSize: 1,
      });
    });
  });

  describe('ListEnvelope forwarding', () => {
    it('returns ListEnvelope for raw logs and telegram outbox and forwards additive device filters', async () => {
      const { service, repository } = createHarness();

      await service.listDevices(TENANT_ID, {
        q: 'TM-AI06F',
        status: 'ACTIVE',
        sortBy: 'serialNumber',
        sortDir: 'asc',
        limit: 10,
      });
      expect(repository.listDevices).toHaveBeenCalledWith(TENANT_ID, {
        q: 'TM-AI06F',
        status: 'ACTIVE',
        sortBy: 'serialNumber',
        sortDir: 'asc',
        limit: 10,
      });

      const rawLogs = await service.listDeviceRawLogs(TENANT_ID, DEVICE_ID, {
        q: '101',
        status: 'MAPPED',
        limit: 20,
        includeFacets: true,
      });
      expect(rawLogs).toEqual({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
      });
      expect(repository.listDeviceRawLogs).toHaveBeenCalledWith(
        TENANT_ID,
        DEVICE_ID,
        { q: '101', status: 'MAPPED', limit: 20, includeFacets: true },
      );

      const outbox = await service.listTelegramOutbox(TENANT_ID, {
        q: 'TEST',
        status: 'PENDING',
        limit: 15,
        includeFacets: true,
      });
      expect(outbox).toEqual({
        items: [],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
      });
      expect(repository.listTelegramOutbox).toHaveBeenCalledWith(TENANT_ID, {
        q: 'TEST',
        status: 'PENDING',
        limit: 15,
        includeFacets: true,
      });

      await service.listDevices(TENANT_ID, { limit: 5000 });
      expect(repository.listDevices).toHaveBeenLastCalledWith(TENANT_ID, {
        limit: 200,
      });
      await service.listDevices(TENANT_ID);
      expect(repository.listDevices).toHaveBeenLastCalledWith(TENANT_ID, {
        limit: 100,
      });
    });
  });
});
