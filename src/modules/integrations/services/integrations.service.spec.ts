import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  inspectZipSafety,
  parseSpreadsheetUpload,
} from '../../../common/utils/excel-workbook.util';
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
    exportDevices: vi.fn().mockResolvedValue([]),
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
    createDevice: vi.fn().mockImplementation(async (tenantId, input) => ({
      deviceId: DEVICE_ID,
      tenantId,
      branchId: input.branchId,
      serialNumber: input.serialNumber,
      modelName: input.modelName ?? 'TM-AI06F',
      protocol: input.protocol ?? 'TIMMY_AIFACE_WS',
      deviceStatus: 'PENDING_APPROVAL',
      syncMode: input.syncMode ?? 'MANUAL_ON_DEMAND',
      fieldMapProfile: input.fieldMapProfile ?? 'TIMMY_V1',
      hwFingerprint: input.hwFingerprint ?? null,
      allowedCidrs: input.allowedCidrs ?? [],
      firmwareVersion: input.firmwareVersion ?? null,
      lastSeenIp: null,
      isActive: input.isActive ?? true,
    })),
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
    exportDeviceRawLogs: vi.fn().mockResolvedValue([]),
    listActiveEnrollmentsForEmployee: vi.fn().mockResolvedValue([]),
    listActiveEnrollmentsForDevice: vi.fn().mockResolvedValue([]),
    findEmployeeById: vi.fn().mockResolvedValue({
      employeeId: EMPLOYEE_ID,
      employeeCode: 'EMP-001',
      fullNameEn: 'Sokha Chan',
      fullNameKh: 'សុខា ចាន់',
      status: 'ACTIVE',
    }),
    findEmployeesByCodes: vi.fn().mockResolvedValue([]),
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
    upsertDeviceEnrollmentsBatch: vi
      .fn()
      .mockResolvedValue({ createdCount: 0, updatedCount: 0, skippedCount: 0 }),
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
    exportTelegramOutbox: vi.fn().mockResolvedValue([]),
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

  describe('Wave 6 Red-Team Hardening (SSRF, Prototype Bypass, Command Smuggling, Privilege Escalation, Crypto AAD)', () => {
    it.each([
      'https://2130706433/admin',
      'https://0177.0.0.1/admin',
      'https://0x7f000001/admin',
      'https://127.1/admin',
      'https://0177.0.0.1../admin',
      'https://2130706433../admin',
      'https://0x7f000001../admin',
      'https://sub.localhost/admin',
      'https://a.localdomain/admin',
      'https://metadata.goog/computeMetadata/v1/',
      'https://instance-data/latest/meta-data/',
      'https://[::ffff:0:127.0.0.1]/v4-translated',
      'https://[64:ff9b:1::127.0.0.1]/nat64-local',
      'https://192.88.99.1/6to4-relay',
      'https://hooks.example.com/a\r\nb',
      'file:///etc/passwd',
      'gopher://127.0.0.1:6379/',
      'ftp://hooks.example.com/file',
    ])('blocks Wave 6 red-team SSRF vector %s', (url) => {
      const { service } = createHarness();
      expect(service.validateWebhookTarget(url).allowed).toBe(false);
    });

    it('enforces redirect:error and DNS rebinding checks in safeFetch', async () => {
      const { egressFirewall } = createHarness();
      const mockFetch = vi.fn().mockResolvedValue(new Response('ok'));

      await egressFirewall.safeFetch(
        'https://hooks.example.com/nexhr',
        { method: 'POST', redirect: 'follow' },
        {
          lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
          fetchFn: mockFetch as unknown as typeof fetch,
          timeoutMs: 2500,
        },
      );
      expect(mockFetch).toHaveBeenCalledWith(
        'https://hooks.example.com/nexhr',
        expect.objectContaining({
          method: 'POST',
          redirect: 'error',
        }),
      );

      const blockedFetch = vi.fn();
      await expect(
        egressFirewall.safeFetch(
          'https://rebind.example.com/hook',
          { method: 'POST' },
          {
            lookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
            fetchFn: blockedFetch as unknown as typeof fetch,
          },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(blockedFetch).not.toHaveBeenCalled();
    });

    it('blocks prototype-property allowlist bypass ("constructor", "__proto__", "toString") and smuggled payloadRefJson commands', async () => {
      const knowledgePrepMock = {
        appendWormRecord: vi
          .fn()
          .mockResolvedValue({ entryId: 'worm-1', entryHash: 'abc' }),
      };
      const { service, repository, biometricAdapter } = createHarness(
        undefined,
        knowledgePrepMock,
      );

      for (const protoKey of [
        'constructor',
        '__proto__',
        'toString',
        'valueOf',
        'hasOwnProperty',
        'getnewlog\r\ninitsys',
      ]) {
        expect(
          service.checkBiometricCommandSafety(protoKey).allowed,
          `expected "${protoKey}" to be blocked`,
        ).toBe(false);
        await expect(
          service.queueDeviceSyncCommand(TENANT_ID, DEVICE_ID, {
            command: protoKey,
          }),
        ).rejects.toThrow(ForbiddenException);
      }

      // Smuggled destructive payloadRefJson.cmd rejected
      await expect(
        service.queueDeviceSyncCommand(TENANT_ID, DEVICE_ID, {
          command: 'getnewlog',
          payloadRefJson: { cmd: 'initsys' },
        }),
      ).rejects.toThrow(ForbiddenException);

      // Mismatched payloadRefJson.sn rejected
      await expect(
        service.queueDeviceSyncCommand(TENANT_ID, DEVICE_ID, {
          command: 'getnewlog',
          payloadRefJson: { cmd: 'getnewlog', sn: 'OTHER-DEVICE-SN' },
        }),
      ).rejects.toThrow(ForbiddenException);

      // PENDING_APPROVAL device blocked from receiving commands
      vi.mocked(repository.findDeviceById).mockResolvedValueOnce({
        deviceId: DEVICE_ID,
        tenantId: TENANT_ID,
        branchId: '44444444-4444-4444-8444-444444444444',
        serialNumber: 'TM-AI06F-0001',
        modelName: 'TM-AI06F',
        protocol: 'TIMMY_AIFACE_WS',
        deviceStatus: 'PENDING_APPROVAL',
        syncMode: 'MANUAL_ON_DEMAND',
        fieldMapProfile: 'TIMMY_V1',
        hwFingerprint: null,
        allowedCidrs: [],
        firmwareVersion: null,
        lastSeenIp: null,
        isActive: true,
      });
      await expect(
        service.queueDeviceSyncCommand(TENANT_ID, DEVICE_ID, {
          command: 'getnewlog',
        }),
      ).rejects.toThrow(ForbiddenException);

      // Constant-time hwFingerprint comparison
      expect(biometricAdapter.verifyHwFingerprint('fp-abc', 'fp-abc')).toBe(true);
      expect(biometricAdapter.verifyHwFingerprint('fp-abc', 'fp-xyz')).toBe(false);
      expect(biometricAdapter.verifyHwFingerprint(null, 'fp-abc')).toBe(false);

      // Valid command queues and records WORM audit
      const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      await service.queueDeviceSyncCommand(
        TENANT_ID,
        DEVICE_ID,
        { command: 'settime', payloadRefJson: { cmd: 'settime', sn: 'TM-AI06F-0001' } },
        actorId,
      );
      expect(knowledgePrepMock.appendWormRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'BIOMETRIC_DEVICE_COMMAND_QUEUED',
          entityId: DEVICE_ID,
          actorId,
        }),
      );
    });

    it('blocks device approval/quarantine privilege escalation via PATCH updateDevice and validates employee on enrollment', async () => {
      const knowledgePrepMock = {
        appendWormRecord: vi
          .fn()
          .mockResolvedValue({ entryId: 'worm-2', entryHash: 'def' }),
      };
      const { service, repository } = createHarness(undefined, knowledgePrepMock);
      const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

      // Cannot escalate PENDING_APPROVAL -> ACTIVE or set isActive=true via updateDevice
      vi.mocked(repository.findDeviceById).mockResolvedValueOnce({
        deviceId: DEVICE_ID,
        tenantId: TENANT_ID,
        branchId: '44444444-4444-4444-8444-444444444444',
        serialNumber: 'TM-AI06F-0001',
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
      });
      await expect(
        service.updateDevice(TENANT_ID, DEVICE_ID, { deviceStatus: 'ACTIVE' }, actorId),
      ).rejects.toThrow(ForbiddenException);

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
        service.updateDevice(TENANT_ID, DEVICE_ID, { isActive: true }, actorId),
      ).rejects.toThrow(ForbiddenException);

      // Enrollment rejects > 999_999_999, missing employee, and terminated employee
      await expect(
        service.createDeviceEnrollment(TENANT_ID, DEVICE_ID, {
          employeeId: EMPLOYEE_ID,
          enrollId: 1_000_000_000,
        }),
      ).rejects.toThrow(BadRequestException);

      vi.mocked(repository.findEmployeeById!).mockResolvedValueOnce(null);
      await expect(
        service.createDeviceEnrollment(TENANT_ID, DEVICE_ID, {
          employeeId: EMPLOYEE_ID,
          enrollId: 101,
        }),
      ).rejects.toThrow(NotFoundException);

      vi.mocked(repository.findEmployeeById!).mockResolvedValueOnce({
        employeeId: EMPLOYEE_ID,
        employeeCode: 'EMP-TERM',
        fullNameEn: 'Former Staff',
        fullNameKh: 'អតីតបុគ្គលិក',
        status: 'TERMINATED',
      });
      await expect(
        service.createDeviceEnrollment(TENANT_ID, DEVICE_ID, {
          employeeId: EMPLOYEE_ID,
          enrollId: 101,
        }),
      ).rejects.toThrow(BadRequestException);

      // Valid enrollment records WORM audit
      await service.createDeviceEnrollment(
        TENANT_ID,
        DEVICE_ID,
        { employeeId: EMPLOYEE_ID, enrollId: 101 },
        actorId,
      );
      expect(knowledgePrepMock.appendWormRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'BIOMETRIC_DEVICE_ENROLLMENT_CREATED',
          actorId,
        }),
      );
    });

    it('never trusts caller-supplied v1/v2 envelopes on upsertTelegramGroupConfig and upgrades legacy v1 rows on update', async () => {
      const knowledgePrepMock = {
        appendWormRecord: vi
          .fn()
          .mockResolvedValue({ entryId: 'worm-tg', entryHash: 'xyz' }),
      };
      const { service, repository, fieldEncryption } = createHarness(
        undefined,
        knowledgePrepMock,
      );
      const aad = FieldEncryptionService.formatAad(
        TENANT_ID,
        'telegram_bot_configs',
        'bot_token_enc',
      );
      const fakeV1FromCaller = 'v1:AAAA:BBBB:CCCC';

      await service.upsertTelegramGroupConfig(
        {
          tenantId: TENANT_ID,
          botTokenEnc: fakeV1FromCaller,
          botUsername: 'nexhr_bot',
          hrGroupChatId: '-1001234',
        },
        'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      );

      const savedArg = vi.mocked(repository.upsertTelegramGroupConfig).mock
        .calls[0][0];
      expect(savedArg.botTokenEnc).not.toBe(fakeV1FromCaller);
      expect(savedArg.botTokenEnc.startsWith('v2:')).toBe(true);
      expect(
        fieldEncryption.decryptTelegramTokenStrict(savedArg.botTokenEnc, aad),
      ).toBe(fakeV1FromCaller);

      // WORM audit logs ONLY masked token
      const wormCall = knowledgePrepMock.appendWormRecord.mock.calls[0][0];
      expect(JSON.stringify(wormCall)).not.toContain(fakeV1FromCaller);

      // Legacy v1 DB row is transparently upgraded to v2 on blank-token update
      const legacyV1 = fieldEncryption.encryptTelegramToken(
        '555555555:LEGACY_V1_BOT_TOKEN_1234',
      );
      expect(legacyV1.startsWith('v1:')).toBe(true);
      vi.mocked(repository.getTelegramGroupConfig).mockResolvedValueOnce({
        configId: '66666666-6666-4666-8666-666666666666',
        tenantId: TENANT_ID,
        botTokenEnc: legacyV1,
        botUsername: 'nexhr_bot',
        hrGroupChatId: '-1001234',
        isEnabled: true,
        updatedAt: new Date(),
      });
      await service.upsertTelegramGroupConfig({
        tenantId: TENANT_ID,
        botTokenEnc: '',
        botUsername: 'nexhr_bot',
        hrGroupChatId: '-1009999',
      });
      const upgradedArg = vi.mocked(repository.upsertTelegramGroupConfig).mock
        .calls[1][0];
      expect(upgradedArg.botTokenEnc.startsWith('v2:')).toBe(true);
      expect(
        fieldEncryption.decryptTelegramTokenStrict(upgradedArg.botTokenEnc, aad),
      ).toBe('555555555:LEGACY_V1_BOT_TOKEN_1234');
    });
  });

  describe('Wave 6 Perspective 2: CSV Exports, Enrollment CSV Import & Bulk Device Actions', () => {
    it('exports devices CSV with UTF-8 BOM, CWE-1236 neutralization, and ZERO raw secrets/fingerprints', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.exportDevices!).mockResolvedValueOnce([
        {
          deviceId: DEVICE_ID,
          tenantId: TENANT_ID,
          branchId: '44444444-4444-4444-8444-444444444444',
          serialNumber: 'TM-AI06F-0001',
          modelName: '=CMD|calc',
          protocol: 'TIMMY_AIFACE_WS',
          deviceStatus: 'ACTIVE',
          syncMode: 'MANUAL_ON_DEMAND',
          fieldMapProfile: 'TIMMY_V1',
          hwFingerprint: 'SUPER_SECRET_HW_FINGERPRINT_RAW',
          allowedCidrs: ['203.0.113.10/32'],
          firmwareVersion: ' +1.2.3',
          lastSeenIp: '203.0.113.10',
          lastHeartbeatAt: new Date('2026-12-24T00:00:00.000Z'),
          isActive: true,
        },
      ]);

      const csv = await service.exportDevicesCsv(TENANT_ID);
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain("'=CMD|calc");
      expect(csv).toContain("' +1.2.3");
      expect(csv).toContain(',true,');
      expect(csv).not.toContain('SUPER_SECRET_HW_FINGERPRINT_RAW');
    });

    it('exports device raw logs CSV and fails 404 for missing/cross-tenant device', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.exportDeviceRawLogs!).mockResolvedValueOnce([
        {
          rawLogId: 'raw-1',
          tenantId: TENANT_ID,
          deviceId: DEVICE_ID,
          deviceSn: '=TM-SN',
          enrollId: 101,
          deviceTime: new Date('2026-12-24T01:00:00.000Z'),
          verifyMode: 15,
          inoutFlag: 0,
          clockSuspect: false,
          mapStatus: 'MAPPED',
          receivedAt: new Date('2026-12-24T01:00:02.000Z'),
        },
      ]);

      const csv = await service.exportDeviceRawLogsCsv(TENANT_ID, DEVICE_ID);
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).toContain("'=TM-SN");

      vi.mocked(repository.findDeviceById).mockResolvedValueOnce(null);
      await expect(
        service.exportDeviceRawLogsCsv(TENANT_ID, DEVICE_ID),
      ).rejects.toThrow(NotFoundException);
    });

    it('exports Telegram outbox CSV with UTF-8 BOM, CWE-1236 neutralization, and OTP/token redaction', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.exportTelegramOutbox!).mockResolvedValueOnce([
        {
          outboxId: 'out-1',
          tenantId: TENANT_ID,
          chatId: '-100123456',
          messageType: 'TELEGRAM:LOGIN_OTP',
          payloadJson: { text: 'Your OTP is 987654' },
          dedupeKey: 'dk-otp',
          status: 'SENT',
          retryCount: 0,
          lastError:
            'Failed https://api.telegram.org/bot123456789:ABCDEFGH_SECRET_TOKEN_XYZ/sendMessage',
          createdAt: new Date('2026-12-24T01:00:00.000Z'),
          updatedAt: new Date('2026-12-24T01:00:01.000Z'),
        },
        {
          outboxId: 'out-2',
          tenantId: TENANT_ID,
          chatId: '-100123456',
          messageType: 'TELEGRAM:ALERT',
          payloadJson: { text: '=HYPERLINK("evil") verification code 445566' },
          dedupeKey: 'dk-alert',
          status: 'SENT',
          retryCount: 0,
          lastError: null,
          createdAt: new Date('2026-12-24T02:00:00.000Z'),
          updatedAt: new Date('2026-12-24T02:00:01.000Z'),
        },
      ]);

      const csv = await service.exportTelegramOutboxCsv(TENANT_ID);
      expect(csv.startsWith('\uFEFF')).toBe(true);
      expect(csv).not.toContain('987654');
      expect(csv).not.toContain('445566');
      expect(csv).not.toContain('ABCDEFGH_SECRET_TOKEN_XYZ');
      expect(csv).toContain('[REDACTED_OTP_MESSAGE]');
      expect(csv).toContain('[REDACTED_BOT_TOKEN]');
      expect(csv).toContain('[REDACTED_OTP]');
      expect(csv).toContain(`"'=HYPERLINK(""evil"") [REDACTED_OTP]"`);
    });

    it('redacts OTP codes, bot tokens, JWTs, and Bearer/webhook secrets in JSON listTelegramOutbox (payloadJson, dedupeKey, lastError)', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.listTelegramOutbox).mockResolvedValueOnce({
        items: [
          {
            outboxId: 'out-otp-1',
            tenantId: TENANT_ID,
            chatId: '-100123456',
            messageType: 'TELEGRAM:LOGIN_OTP',
            payloadJson: {
              channel: 'TELEGRAM',
              text: 'Your one-time code is 987654',
              nested: {
                code: '987654',
                notes: ['OTP 987654'],
              },
            },
            dedupeKey: 'otp:bot123456789:ABCDEFGH_SECRET_TOKEN_XYZ',
            status: 'SENT',
            retryCount: 0,
            lastError:
              'Failed https://api.telegram.org/bot123456789:ABCDEFGH_SECRET_TOKEN_XYZ/sendMessage',
            createdAt: new Date('2026-12-24T01:00:00.000Z'),
            updatedAt: new Date('2026-12-24T01:00:01.000Z'),
          },
          {
            outboxId: 'out-secret-2',
            tenantId: TENANT_ID,
            chatId: '-100123456',
            messageType: 'WEBHOOK:ALERT',
            payloadJson: {
              channel: 'WEBHOOK',
              text: 'verification code: 445566 Authorization: Bearer opaque_secret_token_9999',
              jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijk',
              signing: 'whsec_super_secret_key_123456',
            },
            dedupeKey: 'alert:otp 445566',
            status: 'FAILED',
            retryCount: 1,
            lastError: 'Bearer opaque_secret_token_9999 rejected',
            createdAt: new Date('2026-12-24T02:00:00.000Z'),
            updatedAt: new Date('2026-12-24T02:00:01.000Z'),
          },
        ],
        pageInfo: { nextCursor: null, hasNextPage: false, limit: 25 },
      });

      const res = await service.listTelegramOutbox(TENANT_ID);
      const serialized = JSON.stringify(res);

      expect(serialized).not.toContain('987654');
      expect(serialized).not.toContain('445566');
      expect(serialized).not.toContain('ABCDEFGH_SECRET_TOKEN_XYZ');
      expect(serialized).not.toContain('opaque_secret_token_9999');
      expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(serialized).not.toContain('whsec_super_secret_key_123456');

      expect(res.items[0].payloadJson).toEqual({
        channel: 'TELEGRAM',
        text: '[REDACTED_OTP_MESSAGE]',
        nested: {
          code: '[REDACTED_OTP_MESSAGE]',
          notes: ['[REDACTED_OTP_MESSAGE]'],
        },
      });
      expect(res.items[0].dedupeKey).toBe('otp:[REDACTED_BOT_TOKEN]');
      expect(res.items[0].lastError).toContain('[REDACTED_BOT_TOKEN]');

      expect(res.items[1].payloadJson).toEqual({
        channel: 'WEBHOOK',
        text: '[REDACTED_OTP] Authorization: Bearer [REDACTED]',
        jwt: '[REDACTED_JWT]',
        signing: '[REDACTED_SECRET]',
      });
      expect(res.items[1].dedupeKey).toBe('alert:[REDACTED_OTP]');
      expect(res.items[1].lastError).toBe('Bearer [REDACTED] rejected');
    });

    it('generates enrollment CSV template and supports dry-run preview, validation errors, idempotent commit, and WORM audit', async () => {
      const knowledgePrepMock = {
        appendWormRecord: vi.fn().mockResolvedValue({
          entryId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          entryHash: 'hash1',
        }),
      };
      const { service, repository } = createHarness(
        undefined,
        knowledgePrepMock,
      );
      const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

      // Template check
      const template = await service.getDeviceEnrollmentImportTemplateCsv(
        TENANT_ID,
        DEVICE_ID,
      );
      expect(template).toBe(
        '\uFEFFemployeeCode,deviceUserId,biometricMethod\r\nEMP-001,101,FACE',
      );

      // Dry-run with mixed CREATE, UPDATE, UNCHANGED, and INVALID rows
      vi.mocked(repository.findEmployeesByCodes!).mockResolvedValueOnce([
        {
          employeeId: '33333333-3333-4333-8333-333333333331',
          employeeCode: 'EMP-001',
          fullNameEn: 'Alice',
          fullNameKh: 'អាលីស',
          status: 'ACTIVE',
        },
        {
          employeeId: '33333333-3333-4333-8333-333333333332',
          employeeCode: 'EMP-002',
          fullNameEn: 'Bob',
          fullNameKh: 'បូប',
          status: 'ACTIVE',
        },
        {
          employeeId: '33333333-3333-4333-8333-333333333333',
          employeeCode: 'EMP-TERM',
          fullNameEn: 'Terminated',
          fullNameKh: 'ឈប់ធ្វើការ',
          status: 'TERMINATED',
        },
      ]);
      vi.mocked(repository.listActiveEnrollmentsForDevice!).mockResolvedValueOnce([
        {
          enrollmentId: 'enr-existing',
          tenantId: TENANT_ID,
          employeeId: '33333333-3333-4333-8333-333333333332',
          deviceId: DEVICE_ID,
          enrollId: 202,
          syncSource: 'CSV_IMPORT:FACE',
          version: 1,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
        },
      ]);

      const dryResult = await service.importDeviceEnrollmentsCsv(
        TENANT_ID,
        DEVICE_ID,
        {
          dryRun: true,
          csvText: [
            'employeeCode,deviceUserId,biometricMethod',
            'EMP-001,101,FACE',
            'EMP-002,202,FACE',
            'EMP-UNKNOWN,303,FINGERPRINT',
            'EMP-TERM,404,CARD',
          ].join('\n'),
        },
        actorId,
      );
      expect(dryResult.dryRun).toBe(true);
      expect(dryResult.valid).toBe(false);
      expect(dryResult.totalRows).toBe(4);
      expect(dryResult.validRows).toBe(2);
      expect(dryResult.invalidRows).toBe(2);
      expect(dryResult.rows[0].action).toBe('CREATE');
      expect(dryResult.rows[1].action).toBe('UNCHANGED');
      expect(dryResult.rows[2].action).toBe('INVALID');
      expect(dryResult.rows[3].action).toBe('INVALID');
      expect(repository.upsertDeviceEnrollmentsBatch).not.toHaveBeenCalled();
      expect(knowledgePrepMock.appendWormRecord).not.toHaveBeenCalled();

      // Non-dry-run with invalid row fails closed with 400
      vi.mocked(repository.findEmployeesByCodes!).mockResolvedValueOnce([]);
      vi.mocked(repository.listActiveEnrollmentsForDevice!).mockResolvedValueOnce([]);
      await expect(
        service.importDeviceEnrollmentsCsv(
          TENANT_ID,
          DEVICE_ID,
          {
            dryRun: false,
            csvText: 'employeeCode,deviceUserId,biometricMethod\nMISSING,101,FACE',
          },
          actorId,
        ),
      ).rejects.toThrow(BadRequestException);

      // Valid commit executes batch upsert + writes WORM audit
      vi.mocked(repository.findEmployeesByCodes!).mockResolvedValueOnce([
        {
          employeeId: '33333333-3333-4333-8333-333333333331',
          employeeCode: 'EMP-001',
          fullNameEn: 'Alice',
          fullNameKh: 'អាលីស',
          status: 'ACTIVE',
        },
      ]);
      vi.mocked(repository.listActiveEnrollmentsForDevice!).mockResolvedValueOnce([]);
      vi.mocked(repository.upsertDeviceEnrollmentsBatch!).mockResolvedValueOnce({
        createdCount: 1,
        updatedCount: 0,
        skippedCount: 0,
      });

      const committed = await service.importDeviceEnrollmentsCsv(
        TENANT_ID,
        DEVICE_ID,
        {
          dryRun: false,
          csvText: 'employeeCode,deviceUserId,biometricMethod\nEMP-001,101,FACE',
        },
        actorId,
      );
      expect(committed.valid).toBe(true);
      expect(committed.createdCount).toBe(1);
      expect(committed.auditId).toBe('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
      expect(knowledgePrepMock.appendWormRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'BIOMETRIC_ENROLLMENTS_CSV_IMPORTED',
          entityId: DEVICE_ID,
          actorId,
        }),
      );
    });

    it('executes bulkDeviceAction (APPROVE, QUARANTINE, SYNC_TIME) with partial-failure isolation, tenant ownership check, and WORM audit', async () => {
      const knowledgePrepMock = {
        appendWormRecord: vi
          .fn()
          .mockResolvedValue({ entryId: 'worm-bulk', entryHash: 'h' }),
      };
      const { service, repository } = createHarness(
        undefined,
        knowledgePrepMock,
      );
      const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
      const devActive = '22222222-2222-4222-8222-222222222221';
      const devPending = '22222222-2222-4222-8222-222222222222';
      const devMissing = '22222222-2222-4222-8222-222222222223';

      // Case-insensitive duplicates rejected fail-closed
      await expect(
        service.bulkDeviceAction(TENANT_ID, {
          ids: [
            '22222222-2222-4222-8222-22222222222a',
            '22222222-2222-4222-8222-22222222222A',
          ],
          action: 'APPROVE',
        }),
      ).rejects.toThrow(BadRequestException);

      // SYNC_TIME succeeds on ACTIVE, fails on PENDING_APPROVAL and missing/cross-tenant device
      vi.mocked(repository.findDeviceById)
        .mockResolvedValueOnce({
          deviceId: devActive,
          tenantId: TENANT_ID,
          branchId: '44444444-4444-4444-8444-444444444444',
          serialNumber: 'TM-ACTIVE-01',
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
        })
        .mockResolvedValueOnce({
          deviceId: devPending,
          tenantId: TENANT_ID,
          branchId: '44444444-4444-4444-8444-444444444444',
          serialNumber: 'TM-PENDING-02',
          modelName: 'TM-AI06F',
          protocol: 'TIMMY_AIFACE_WS',
          deviceStatus: 'PENDING_APPROVAL',
          syncMode: 'MANUAL_ON_DEMAND',
          fieldMapProfile: 'TIMMY_V1',
          hwFingerprint: null,
          allowedCidrs: [],
          firmwareVersion: null,
          lastSeenIp: null,
          isActive: true,
        })
        .mockResolvedValueOnce(null);

      const syncSummary = await service.bulkDeviceAction(
        TENANT_ID,
        {
          ids: [devActive, devPending, devMissing],
          action: 'SYNC_TIME',
          reason: 'NTP drift check',
        },
        actorId,
      );
      expect(syncSummary.total).toBe(3);
      expect(syncSummary.succeeded).toBe(1);
      expect(syncSummary.failed).toBe(2);
      expect(syncSummary.results[0]).toMatchObject({
        id: devActive,
        status: 'SUCCEEDED',
        ok: true,
      });
      expect(syncSummary.results[1]).toMatchObject({
        id: devPending,
        status: 'FAILED',
        errorCode: 'DEVICE_NOT_ACTIVE',
      });
      expect(syncSummary.results[2]).toMatchObject({
        id: devMissing,
        status: 'FAILED',
        errorCode: 'DEVICE_NOT_FOUND',
      });
      expect(knowledgePrepMock.appendWormRecord).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'BIOMETRIC_DEVICES_BULK_ACTION',
          actorId,
        }),
      );
    });
  });

  describe('Wave 11: Executive Excel (.xlsx) Exports, 2-Sheet Enrollment Template & .xlsx Upload Round-Trip', () => {
    const extractAllZipEntries = (
      zipBuf: Buffer,
    ): Array<{ name: string; content: string }> => {
      let eocd = -1;
      for (let i = zipBuf.byteLength - 22; i >= 0; i -= 1) {
        if (zipBuf.readUInt32LE(i) === 0x06054b50) {
          eocd = i;
          break;
        }
      }
      expect(eocd).toBeGreaterThan(0);
      const total = zipBuf.readUInt16LE(eocd + 10);
      const cdSize = zipBuf.readUInt32LE(eocd + 12);
      const cdOffset = zipBuf.readUInt32LE(eocd + 16);
      const out: Array<{ name: string; content: string }> = [];
      let cur = cdOffset;
      for (let i = 0; i < total && cur + 46 <= cdOffset + cdSize; i += 1) {
        const method = zipBuf.readUInt16LE(cur + 10);
        const compSize = zipBuf.readUInt32LE(cur + 20);
        const nameLen = zipBuf.readUInt16LE(cur + 28);
        const extraLen = zipBuf.readUInt16LE(cur + 30);
        const commentLen = zipBuf.readUInt16LE(cur + 32);
        const localOffset = zipBuf.readUInt32LE(cur + 42);
        const name = zipBuf.toString('utf8', cur + 46, cur + 46 + nameLen);
        const lNameLen = zipBuf.readUInt16LE(localOffset + 26);
        const lExtraLen = zipBuf.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + lNameLen + lExtraLen;
        const raw = zipBuf.subarray(dataStart, dataStart + compSize);
        const inflated = method === 8 ? inflateRawSync(raw) : raw;
        out.push({ name, content: inflated.toString('utf8') });
        cur += 46 + nameLen + extraLen + commentLen;
      }
      return out;
    };

    it('exports biometric devices .xlsx with PK\\x03\\x04 magic bytes, CWE-1236 neutralization, and ZERO raw secrets/fingerprints anywhere in inflated XML', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.exportDevices!).mockResolvedValueOnce([
        {
          deviceId: DEVICE_ID,
          tenantId: TENANT_ID,
          branchId: '44444444-4444-4444-8444-444444444444',
          serialNumber: 'TM-AI06F-0001',
          modelName: '=CMD|calc',
          protocol: 'TIMMY_AIFACE_WS',
          deviceStatus: 'ACTIVE',
          syncMode: 'MANUAL_ON_DEMAND',
          fieldMapProfile: 'TIMMY_V1',
          hwFingerprint: 'SUPER_SECRET_HW_FINGERPRINT_RAW',
          allowedCidrs: ['203.0.113.10/32'],
          firmwareVersion: ' +1.2.3',
          lastSeenIp: '203.0.113.10',
          lastHeartbeatAt: new Date('2026-12-24T00:00:00.000Z'),
          isActive: true,
        },
      ]);

      const xlsx = await service.exportDevicesXlsx(TENANT_ID);
      expect(xlsx.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      inspectZipSafety(xlsx);

      const parsed = await parseSpreadsheetUpload(
        { buffer: xlsx, fileName: 'nexhr-biometric-devices.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(parsed.rows).toHaveLength(1);
      expect(parsed.rows[0].values.Model).toBe("'=CMD|calc");
      expect(parsed.rows[0].values['Firmware Version']).toBe("' +1.2.3");
      expect(parsed.rows[0].values['HW Fingerprint Pinned']).toBe('true');

      const allXml = extractAllZipEntries(xlsx)
        .map((e) => e.content)
        .join('\n');
      expect(allXml).not.toContain('SUPER_SECRET_HW_FINGERPRINT_RAW');
    });

    it('exports device raw logs .xlsx with typed numeric enrollId and fails 404 for missing/cross-tenant device', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.exportDeviceRawLogs!).mockResolvedValueOnce([
        {
          rawLogId: 'raw-1',
          tenantId: TENANT_ID,
          deviceId: DEVICE_ID,
          deviceSn: '=TM-SN',
          enrollId: 101,
          deviceTime: new Date('2026-12-24T01:00:00.000Z'),
          verifyMode: 15,
          inoutFlag: 0,
          clockSuspect: false,
          mapStatus: 'MAPPED',
          receivedAt: new Date('2026-12-24T01:00:02.000Z'),
        },
      ]);

      const xlsx = await service.exportDeviceRawLogsXlsx(TENANT_ID, DEVICE_ID);
      expect(xlsx.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      inspectZipSafety(xlsx);

      const parsed = await parseSpreadsheetUpload(
        { buffer: xlsx, fileName: 'nexhr-device-raw-logs.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(parsed.rows).toHaveLength(1);
      expect(parsed.rows[0].values['Device Serial']).toBe("'=TM-SN");
      expect(parsed.rows[0].values['Enroll ID']).toBe('101');
      expect(parsed.rows[0].values['Map Status']).toBe('MAPPED');

      vi.mocked(repository.findDeviceById).mockResolvedValueOnce(null);
      await expect(
        service.exportDeviceRawLogsXlsx(TENANT_ID, DEVICE_ID),
      ).rejects.toThrow(NotFoundException);
    });

    it('exports Telegram outbox .xlsx preserving W6-RT-INT-01 OTP, bot token, JWT, Bearer & webhook secret redaction across ALL inflated XML', async () => {
      const { service, repository } = createHarness();
      vi.mocked(repository.exportTelegramOutbox!).mockResolvedValueOnce([
        {
          outboxId: 'out-1',
          tenantId: TENANT_ID,
          chatId: '-100123456',
          messageType: 'TELEGRAM:LOGIN_OTP',
          payloadJson: { text: 'Your OTP is 987654' },
          dedupeKey: 'otp:bot123456789:ABCDEFGH_SECRET_TOKEN_XYZ',
          status: 'SENT',
          retryCount: 0,
          lastError:
            'Failed https://api.telegram.org/bot123456789:ABCDEFGH_SECRET_TOKEN_XYZ/sendMessage',
          createdAt: new Date('2026-12-24T01:00:00.000Z'),
          updatedAt: new Date('2026-12-24T01:00:01.000Z'),
        },
        {
          outboxId: 'out-2',
          tenantId: TENANT_ID,
          chatId: '-100123456',
          messageType: 'WEBHOOK:ALERT',
          payloadJson: {
            text: '=HYPERLINK("evil") verification code 445566 Bearer opaque_secret_token_9999 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijk whsec_super_secret_key_123456',
          },
          dedupeKey: 'alert:otp 445566',
          status: 'FAILED',
          retryCount: 2,
          lastError: 'Bearer opaque_secret_token_9999 rejected',
          createdAt: new Date('2026-12-24T02:00:00.000Z'),
          updatedAt: new Date('2026-12-24T02:00:01.000Z'),
        },
      ]);

      const xlsx = await service.exportTelegramOutboxXlsx(TENANT_ID);
      expect(xlsx.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
      inspectZipSafety(xlsx);

      const parsed = await parseSpreadsheetUpload(
        { buffer: xlsx, fileName: 'nexhr-telegram-outbox.xlsx' },
        { maxRows: 50, headerRowNumber: 3 },
      );
      expect(parsed.rows).toHaveLength(2);
      expect(parsed.rows[0].values['Message Preview (Redacted)']).toBe(
        '[REDACTED_OTP_MESSAGE]',
      );
      expect(parsed.rows[0].values['Dedupe Key (Redacted)']).toBe(
        'otp:[REDACTED_BOT_TOKEN]',
      );
      expect(parsed.rows[0].values['Last Error (Redacted)']).toContain(
        '[REDACTED_BOT_TOKEN]',
      );
      expect(parsed.rows[1].values['Message Preview (Redacted)']).toContain(
        '\'=HYPERLINK("evil") [REDACTED_OTP]',
      );
      expect(parsed.rows[1].values['Message Preview (Redacted)']).toContain(
        'Bearer [REDACTED]',
      );
      expect(parsed.rows[1].values['Message Preview (Redacted)']).toContain(
        '[REDACTED_JWT]',
      );
      expect(parsed.rows[1].values['Message Preview (Redacted)']).toContain(
        '[REDACTED_SECRET]',
      );

      // Red-team check over EVERY inflated XML entry inside the .xlsx archive
      const allXml = extractAllZipEntries(xlsx)
        .map((e) => e.content)
        .join('\n');
      expect(allXml).not.toContain('987654');
      expect(allXml).not.toContain('445566');
      expect(allXml).not.toContain('ABCDEFGH_SECRET_TOKEN_XYZ');
      expect(allXml).not.toContain('opaque_secret_token_9999');
      expect(allXml).not.toContain('eyJhbGciOiJIUzI1NiJ9');
      expect(allXml).not.toContain('whsec_super_secret_key_123456');
    });

    it('generates 2-sheet enrollment .xlsx template (with biometricMethod dropdown + bilingual Instructions) and round-trips .xlsx upload through importDeviceEnrollmentsCsv', async () => {
      const knowledgePrepMock = {
        appendWormRecord: vi.fn().mockResolvedValue({
          entryId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee99',
          entryHash: 'hash-xlsx',
        }),
      };
      const { service, repository } = createHarness(
        undefined,
        knowledgePrepMock,
      );
      const actorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

      // 1. Download 2-sheet .xlsx template
      const templateXlsx = await service.getDeviceEnrollmentImportTemplateXlsx(
        TENANT_ID,
        DEVICE_ID,
      );
      expect(templateXlsx.subarray(0, 4)).toEqual(
        Buffer.from([0x50, 0x4b, 0x03, 0x04]),
      );
      const zipReport = inspectZipSafety(templateXlsx);
      expect(zipReport.entries).toEqual(
        expect.arrayContaining([
          'xl/worksheets/sheet1.xml',
          'xl/worksheets/sheet2.xml',
        ]),
      );

      // Verify biometricMethod Data Validation dropdown exists on Sheet 1 XML
      const entries = extractAllZipEntries(templateXlsx);
      const sheet1Xml =
        entries.find((e) => e.name === 'xl/worksheets/sheet1.xml')?.content ??
        '';
      expect(sheet1Xml).toContain('dataValidations');
      expect(sheet1Xml).toContain('FACE,FINGERPRINT,CARD,PIN,PALM');

      // Verify bilingual EN + KH Instructions sheet parses cleanly
      const instParsed = await parseSpreadsheetUpload(
        {
          buffer: templateXlsx,
          fileName: 'nexhr-device-enrollments-import-template.xlsx',
        },
        { maxRows: 50, sheetName: 'Instructions', headerRowNumber: 3 },
      );
      expect(instParsed.rows).toHaveLength(3);
      expect(instParsed.rows[0].values['Field Key']).toBe('employeeCode');
      expect(instParsed.rows[2].values['Field Key']).toBe('biometricMethod');
      expect(instParsed.rows[2].values['ការពិពណ៌នា (ខ្មែរ)']).toContain(
        'វិធីសាស្ត្រផ្ទៀងផ្ទាត់ជីវមាត្រ',
      );

      // 2. Round-trip the exact 2-sheet .xlsx template buffer into importDeviceEnrollmentsCsv (dryRun + commit)
      const fileBase64 = templateXlsx.toString('base64');
      vi.mocked(repository.findEmployeesByCodes!).mockResolvedValueOnce([
        {
          employeeId: '33333333-3333-4333-8333-333333333331',
          employeeCode: 'EMP-001',
          fullNameEn: 'Sokha Chan',
          fullNameKh: 'សុខា ចាន់',
          status: 'ACTIVE',
        },
      ]);
      vi.mocked(
        repository.listActiveEnrollmentsForDevice!,
      ).mockResolvedValueOnce([]);

      const dryRunRes = await service.importDeviceEnrollmentsCsv(
        TENANT_ID,
        DEVICE_ID,
        {
          fileBase64,
          fileName: 'nexhr-device-enrollments-import-template.xlsx',
          dryRun: true,
        },
        actorId,
      );
      expect(dryRunRes.dryRun).toBe(true);
      expect(dryRunRes.valid).toBe(true);
      expect(dryRunRes.totalRows).toBe(1);
      expect(dryRunRes.rows[0]).toMatchObject({
        employeeCode: 'EMP-001',
        deviceUserId: 101,
        biometricMethod: 'FACE',
        action: 'CREATE',
        valid: true,
      });

      vi.mocked(repository.findEmployeesByCodes!).mockResolvedValueOnce([
        {
          employeeId: '33333333-3333-4333-8333-333333333331',
          employeeCode: 'EMP-001',
          fullNameEn: 'Sokha Chan',
          fullNameKh: 'សុខា ចាន់',
          status: 'ACTIVE',
        },
      ]);
      vi.mocked(
        repository.listActiveEnrollmentsForDevice!,
      ).mockResolvedValueOnce([]);
      vi.mocked(repository.upsertDeviceEnrollmentsBatch!).mockResolvedValueOnce(
        {
          createdCount: 1,
          updatedCount: 0,
          skippedCount: 0,
        },
      );

      const commitRes = await service.importDeviceEnrollmentsCsv(
        TENANT_ID,
        DEVICE_ID,
        {
          fileBase64,
          fileName: 'nexhr-device-enrollments-import-template.xlsx',
          dryRun: false,
        },
        actorId,
      );
      expect(commitRes.valid).toBe(true);
      expect(commitRes.createdCount).toBe(1);
      expect(commitRes.auditId).toBe('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeee99');
      expect(repository.upsertDeviceEnrollmentsBatch).toHaveBeenCalledWith(
        TENANT_ID,
        DEVICE_ID,
        [
          {
            employeeId: '33333333-3333-4333-8333-333333333331',
            enrollId: 101,
            syncSource: 'CSV_IMPORT:FACE',
          },
        ],
      );

      // 3. Rejects macro-enabled .xlsm and corrupt non-ZIP .xlsx fail-closed
      await expect(
        service.importDeviceEnrollmentsCsv(TENANT_ID, DEVICE_ID, {
          fileBase64,
          fileName: 'macro-evil.xlsm',
          dryRun: true,
        }),
      ).rejects.toThrow(BadRequestException);

      await expect(
        service.importDeviceEnrollmentsCsv(TENANT_ID, DEVICE_ID, {
          fileBase64: Buffer.from('NOT_A_ZIP_ARCHIVE', 'utf8').toString(
            'base64',
          ),
          fileName: 'spoofed.xlsx',
          dryRun: true,
        }),
      ).rejects.toThrow(BadRequestException);

      // 4. Template download fails 404 for missing/cross-tenant device
      vi.mocked(repository.findDeviceById).mockResolvedValueOnce(null);
      await expect(
        service.getDeviceEnrollmentImportTemplateXlsx(TENANT_ID, DEVICE_ID),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
