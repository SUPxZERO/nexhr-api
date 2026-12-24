import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import type { IIntegrationsRepository } from '../data-access/interfaces/integrations.repository.interface';
import {
  IntegrationsService,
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
      firmwareVersion: null,
      lastSeenIp: null,
      isActive: true,
    }),
    findDeviceBySerial: vi.fn().mockResolvedValue(null),
    createDevice: vi.fn(),
    updateDevice: vi.fn(),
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
    listDeviceRawLogs: vi.fn().mockResolvedValue([]),
    listActiveEnrollmentsForEmployee: vi.fn().mockResolvedValue([]),
    createDeviceEnrollment: vi.fn().mockImplementation(async (tenantId, input) => ({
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
    listTelegramOutbox: vi.fn().mockResolvedValue([]),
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
      .mockImplementation(async (_tenantId, effectiveDate, usdToKhr, source) => ({
        effectiveDate,
        usdToKhr,
        source,
        fetchedAt: new Date(),
      })),
  };
}

function createHarness(notificationsQueue?: NotificationsDispatchQueue) {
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
  describe('NBC FX rate (zero hardcoded fallback)', () => {
    it('throws 422 UnprocessableEntityException when no published rate exists', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.getCachedNbcRate).mockResolvedValueOnce(null);

      await expect(
        service.getEffectiveNbcRate(TENANT_ID, '2026-12-23'),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it.each(['0', '-4050', '', 'not-a-number'])(
      'throws 422 UnprocessableEntityException for invalid cached rate "%s"',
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

    it('returns the published rate when valid and positive', async () => {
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

    it('rejects non-positive rate on upsertNbcRate', () => {
      const { service } = createHarness();
      expect(() =>
        service.upsertNbcRate(TENANT_ID, '2026-12-23', '0'),
      ).toThrow(UnprocessableEntityException);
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
    ])('blocks forbidden outbound URL %s', (url) => {
      const { service } = createHarness();
      const result = service.validateWebhookTarget(url);
      expect(result.allowed).toBe(false);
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

      const failedDns = await egressFirewall.validateOutboundUrlWithDns(
        'https://missing.example.com/hook',
        async () => {
          throw new Error('ENOTFOUND');
        },
      );
      expect(failedDns.allowed).toBe(false);
    });

    it('allows valid public https URLs and builds an SSRF-safe agent', () => {
      const { egressFirewall } = createHarness();
      const url = 'https://hooks.example.com/nexhr';
      expect(egressFirewall.validateOutboundUrl(url)).toEqual({
        allowed: true,
        hostname: 'hooks.example.com',
      });
      const agent = egressFirewall.createSsrfSafeAgent(url);
      expect(agent).toBeDefined();
    });

    it('wraps async actions in an opossum circuit breaker', async () => {
      const { egressFirewall } = createHarness();
      const breaker = egressFirewall.createCircuitBreaker(
        async (x: number) => x * 2,
      );
      await expect(breaker.fire(21)).resolves.toBe(42);
    });
  });

  describe('Biometric adapter & factory-wipe command blocklist', () => {
    it('models TM-AI06F and TM20 with dual WSS :443 / TCP Proxy ws:// transports', () => {
      const { service } = createHarness();
      const status = service.getModuleStatus();
      expect(status.supportedModels).toEqual(['TM-AI06F', 'TM20']);
      expect(status.transports.map((t) => `${t.protocol}:${t.port}`)).toEqual([
        'wss:443',
        'ws:7788',
      ]);

      const profile = service.getTimmyProfile('TIMMY_ALT');
      expect(profile.enrollIdField).toBe('enroll_id');
      expect(profile.defaultPort).toBe(443);
      expect(profile.tcpProxyPort).toBe(7788);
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
  });

  describe('Telegram token encryption and masking', () => {
    it('encrypts plaintext botToken on upsert and returns only masked token', async () => {
      const { service, repository, fieldEncryption } = createHarness();
      const plaintextToken = '123456789:ABCDEFGH_SECRET_TOKEN_XYZ';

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
      expect(persistedArg.botTokenEnc).not.toBe(plaintextToken);
      expect(
        fieldEncryption.decryptTelegramToken(persistedArg.botTokenEnc),
      ).toBe(plaintextToken);

      expect(saved.botTokenMasked).toBe('1234..._XYZ');
      expect('botTokenEnc' in saved).toBe(false);
    });

    it('masks stored encrypted token on GET', async () => {
      const { service, repository, fieldEncryption } = createHarness();
      const plaintextToken = '987654321:MY_REAL_BOT_SECRET_9999';
      vi.mocked(repository.getTelegramGroupConfig).mockResolvedValueOnce({
        configId: '66666666-6666-4666-8666-666666666666',
        tenantId: TENANT_ID,
        botTokenEnc: fieldEncryption.encryptTelegramToken(plaintextToken),
        botUsername: 'nexhr_prod_bot',
        hrGroupChatId: '-100999999999',
        isEnabled: true,
        updatedAt: new Date(),
      });

      const config = await service.getTelegramGroupConfig(TENANT_ID);
      expect(config?.botTokenMasked).toBe('9876...9999');
      expect(config && 'botTokenEnc' in config).toBe(false);
    });
  });

  describe('Offboarding event listener', () => {
    it('queues DELETE_USER (deleteuser) for each active device enrollment on offboarding', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.listActiveEnrollmentsForEmployee).mockResolvedValueOnce([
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
      for (const call of vi.mocked(repository.queueDeviceCommand).mock.calls) {
        expect(call[0]).toBe(TENANT_ID);
        expect(call[1].cmd).toBe('DELETE_USER');
        expect(call[1].dedupeKey).toMatch(/^[0-9a-f]{64}$/);
        expect(call[1].payloadRefJson).toEqual(
          expect.objectContaining({
            cmd: 'deleteuser',
            backupnum: 12,
            backupNum: 12,
            reason: 'RESIGNED',
            departureReason: 'RESIGNED',
          }),
        );
      }
    });
  });

  describe('Device enrollments & Telegram notifications-dispatch queue (C7)', () => {
    it('creates an employee biometric device enrollment when device exists', async () => {
      const { service, repository } = createHarness();
      const enrollment = await service.createDeviceEnrollment(
        TENANT_ID,
        DEVICE_ID,
        { employeeId: EMPLOYEE_ID, enrollId: 101 },
      );

      expect(enrollment.deviceId).toBe(DEVICE_ID);
      expect(enrollment.employeeId).toBe(EMPLOYEE_ID);
      expect(enrollment.enrollId).toBe(101);
      expect(repository.createDeviceEnrollment).toHaveBeenCalledWith(
        TENANT_ID,
        expect.objectContaining({
          deviceId: DEVICE_ID,
          employeeId: EMPLOYEE_ID,
          enrollId: 101,
          syncSource: 'MANUAL',
        }),
      );
    });

    it('rejects invalid enrollId or unknown device on createDeviceEnrollment', async () => {
      const { service, repository } = createHarness();
      await expect(
        service.createDeviceEnrollment(TENANT_ID, DEVICE_ID, {
          employeeId: EMPLOYEE_ID,
          enrollId: 0,
        }),
      ).rejects.toThrow(BadRequestException);

      vi.mocked(repository.findDeviceById).mockResolvedValueOnce(null);
      await expect(
        service.createDeviceEnrollment(TENANT_ID, DEVICE_ID, {
          employeeId: EMPLOYEE_ID,
          enrollId: 101,
        }),
      ).rejects.toThrow(NotFoundException);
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

    it('returns dispatched=false gracefully when queue is absent', async () => {
      const { service } = createHarness();
      const res = await service.queueTelegramTestMessage(
        TENANT_ID,
        'user-1',
        '-1001234567890',
        'hello test',
      );
      expect(res.dispatched).toBe(false);
    });
  });
});
