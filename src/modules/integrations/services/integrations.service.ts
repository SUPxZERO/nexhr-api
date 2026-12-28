import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { ListEnvelope } from '../../../common/dto/list-query.dto';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { NOTIFICATIONS_QUEUE } from '../../../core/queues/queues.tokens';
import {
  INTEGRATIONS_REPOSITORY,
  type BiometricDeviceRecord,
  type BiometricRawLogRecord,
  type CachedNbcRateRecord,
  type CreateBiometricDeviceInput,
  type CreateEmployeeDeviceEnrollmentInput,
  type DeliveryAttemptRecord,
  type DeviceCommandRecord,
  type EmployeeDeviceEnrollmentRecord,
  type IIntegrationsRepository,
  type ListDeviceRawLogsQuery,
  type ListDevicesQuery,
  type ListTelegramOutboxQuery,
  type LogDeliveryAttemptInput,
  type TelegramGroupConfigRecord,
  type TelegramOutboxRecord,
  type UpdateBiometricDeviceInput,
  type UpsertTelegramGroupConfigInput,
} from '../data-access/interfaces/integrations.repository.interface';
import {
  BLOCKED_FACTORY_WIPE_COMMANDS,
  BiometricProtocolAdapterService,
  type BiometricTransportEndpoint,
  type CommandSafetyCheckResult,
  type TimmyFieldMapProfile,
} from './sub-modules/biometric-protocol-adapter.service';
import {
  ResilienceEgressFirewallService,
  type EgressValidationResult,
} from './sub-modules/resilience-egress-firewall.service';
import {
  SmsEmailWebhookAdapterService,
  type NbcRateResult,
} from './sub-modules/sms-email-webhook-adapter.service';
import { TelegramBotReportingService } from './sub-modules/telegram-bot-reporting.service';

export const NOTIFICATIONS_DISPATCH_QUEUE = NOTIFICATIONS_QUEUE;

export interface NotificationsDispatchQueue {
  add(
    name: string,
    data: { tenantId: string; outboxId?: string; batchSize?: number },
    opts?: Record<string, unknown>,
  ): Promise<unknown>;
}

export interface MaskedTelegramGroupConfigRecord
  extends TelegramGroupConfigRecord {
  botTokenMasked: string;
}

export interface EmployeeOffboardedEvent {
  tenantId: string;
  employeeId: string;
  terminationDate?: Date | string;
  departureReason?: string;
  reason?: string;
  biometricWipeQueued?: boolean;
  auditId?: string;
}

export interface OffboardingDeviceQueueResult {
  employeeId: string;
  queuedCommands: number;
  commands: DeviceCommandRecord[];
}

export interface TelegramTestDispatchResult extends DeliveryAttemptRecord {
  dispatched: boolean;
}

function validateAllowedCidrsList(cidrs?: string[]): string[] | undefined {
  if (cidrs === undefined) return undefined;
  const cleaned: string[] = [];
  for (const rawEntry of cidrs) {
    const trimmed = String(rawEntry ?? '').trim();
    if (!trimmed) {
      throw new BadRequestException('allowedCidrs entries must not be empty');
    }
    if (trimmed.includes('/')) {
      const parts = trimmed.split('/');
      if (parts.length !== 2 || !/^\d+$/.test(parts[1])) {
        throw new BadRequestException(`Invalid CIDR notation "${trimmed}"`);
      }
      const version = isIP(parts[0]);
      const prefix = Number.parseInt(parts[1], 10);
      if (
        version === 0 ||
        (version === 4 && prefix > 32) ||
        (version === 6 && prefix > 128)
      ) {
        throw new BadRequestException(`Invalid CIDR notation "${trimmed}"`);
      }
    } else if (isIP(trimmed) === 0) {
      throw new BadRequestException(
        `Invalid IP or CIDR entry "${trimmed}" in allowedCidrs`,
      );
    }
    cleaned.push(trimmed);
  }
  return cleaned;
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);

  constructor(
    @Inject(INTEGRATIONS_REPOSITORY)
    private readonly integrationsRepository: IIntegrationsRepository,
    private readonly biometricAdapter: BiometricProtocolAdapterService,
    private readonly telegramReporting: TelegramBotReportingService,
    private readonly smsEmailWebhookAdapter: SmsEmailWebhookAdapterService,
    private readonly egressFirewall: ResilienceEgressFirewallService,
    private readonly fieldEncryption: FieldEncryptionService,
    @Optional()
    @Inject(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue?: NotificationsDispatchQueue,
  ) {}

  getModuleStatus(): {
    module: string;
    supportedModels: readonly string[];
    transports: readonly BiometricTransportEndpoint[];
    blockedCommands: readonly string[];
    blockedInternalHosts: readonly string[];
    circuitBreakerWindowMs: number;
  } {
    return {
      module: 'integrations',
      supportedModels: ['TM-AI06F', 'TM20'],
      transports: this.biometricAdapter.getSupportedTransports(),
      blockedCommands: BLOCKED_FACTORY_WIPE_COMMANDS,
      blockedInternalHosts: this.egressFirewall.getBlockedInternalHostnames(),
      circuitBreakerWindowMs:
        this.egressFirewall.getCircuitBreakerPolicy().windowMs,
    };
  }

  listDevices(
    tenantId: string,
    query?: ListDevicesQuery,
  ): Promise<BiometricDeviceRecord[]> {
    return this.integrationsRepository.listDevices(tenantId, query);
  }

  createDevice(
    tenantId: string,
    input: CreateBiometricDeviceInput,
  ): Promise<BiometricDeviceRecord> {
    const allowedCidrs = validateAllowedCidrsList(input.allowedCidrs);
    return this.integrationsRepository.createDevice(tenantId, {
      ...input,
      ...(allowedCidrs !== undefined ? { allowedCidrs } : {}),
    });
  }

  async updateDevice(
    tenantId: string,
    deviceId: string,
    input: UpdateBiometricDeviceInput,
  ): Promise<BiometricDeviceRecord> {
    const allowedCidrs = validateAllowedCidrsList(input.allowedCidrs);
    const updated = await this.integrationsRepository.updateDevice(
      tenantId,
      deviceId,
      {
        ...input,
        ...(allowedCidrs !== undefined ? { allowedCidrs } : {}),
      },
    );
    if (!updated) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    return updated;
  }

  async approveDevice(
    tenantId: string,
    deviceId: string,
    input?: { hwFingerprint?: string | null; allowedCidrs?: string[] },
  ): Promise<BiometricDeviceRecord> {
    const allowedCidrs = validateAllowedCidrsList(input?.allowedCidrs);
    const patch: UpdateBiometricDeviceInput = {
      deviceStatus: 'ACTIVE',
      isActive: true,
      ...(input?.hwFingerprint !== undefined
        ? { hwFingerprint: input.hwFingerprint?.trim() || null }
        : {}),
      ...(allowedCidrs !== undefined ? { allowedCidrs } : {}),
    };

    const updated = await this.integrationsRepository.updateDevice(
      tenantId,
      deviceId,
      patch,
    );
    if (!updated) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    return updated;
  }

  async quarantineDevice(
    tenantId: string,
    deviceId: string,
    reason?: string | null,
  ): Promise<BiometricDeviceRecord> {
    const updated = await this.integrationsRepository.updateDevice(
      tenantId,
      deviceId,
      {
        deviceStatus: 'QUARANTINED',
        isActive: false,
      },
    );
    if (!updated) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    if (reason?.trim()) {
      this.logger.warn(
        `Biometric device ${deviceId} quarantined (tenant=${tenantId}): ${reason.trim()}`,
      );
    }
    return updated;
  }

  findDeviceBySerial(
    serialNumber: string,
    tenantId?: string,
  ): Promise<BiometricDeviceRecord | null> {
    return this.integrationsRepository.findDeviceBySerial(
      serialNumber,
      tenantId,
    );
  }

  async queueDeviceSyncCommand(
    tenantId: string,
    deviceId: string,
    input: {
      command: string;
      payloadRefJson?: Record<string, unknown> | null;
      dedupeKey?: string;
    },
  ): Promise<DeviceCommandRecord> {
    const mappedCmd = this.biometricAdapter.resolveSafeDeviceCommandType(
      input.command,
    );
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    const dedupeKey = this.toHexDedupeKey(
      input.dedupeKey ??
        `${tenantId}:${deviceId}:${mappedCmd}:${randomUUID()}`,
    );
    return this.integrationsRepository.queueDeviceCommand(tenantId, {
      deviceId,
      cmd: mappedCmd,
      payloadRefJson: input.payloadRefJson ?? null,
      dedupeKey,
    });
  }

  async createDeviceEnrollment(
    tenantId: string,
    deviceId: string,
    input: Omit<CreateEmployeeDeviceEnrollmentInput, 'deviceId'>,
  ): Promise<EmployeeDeviceEnrollmentRecord> {
    if (!Number.isInteger(input.enrollId) || input.enrollId <= 0) {
      throw new BadRequestException('enrollId must be a positive integer');
    }
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    return this.integrationsRepository.createDeviceEnrollment(tenantId, {
      deviceId,
      employeeId: input.employeeId,
      enrollId: input.enrollId,
      syncSource: input.syncSource ?? 'MANUAL',
    });
  }

  async listDeviceRawLogs(
    tenantId: string,
    deviceId: string,
    query?: ListDeviceRawLogsQuery,
  ): Promise<ListEnvelope<BiometricRawLogRecord>> {
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    return this.integrationsRepository.listDeviceRawLogs(
      tenantId,
      deviceId,
      query,
    );
  }

  getTimmyProfile(profileName?: string | null): TimmyFieldMapProfile {
    return this.biometricAdapter.getProfile(profileName);
  }

  checkBiometricCommandSafety(command: string): CommandSafetyCheckResult {
    return this.biometricAdapter.checkCommandSafety(command);
  }

  /**
   * Event listener for employee offboarding: queues safe `deleteuser`
   * commands for every active biometric device enrollment.
   * Factory-wipe commands are strictly forbidden.
   */
  @OnEvent('core-hr.employee.offboarded')
  async handleEmployeeOffboarded(
    event: EmployeeOffboardedEvent,
  ): Promise<OffboardingDeviceQueueResult> {
    const enrollments =
      await this.integrationsRepository.listActiveEnrollmentsForEmployee(
        event.tenantId,
        event.employeeId,
      );

    const safeCmd =
      this.biometricAdapter.resolveSafeDeviceCommandType('deleteuser');
    const commands: DeviceCommandRecord[] = [];

    const resolvedReason =
      event.departureReason ?? event.reason ?? 'EMPLOYEE_OFFBOARDED';

    for (const enrollment of enrollments) {
      const dedupeKey = this.toHexDedupeKey(
        `offboard:${event.tenantId}:${event.employeeId}:${enrollment.deviceId}:${enrollment.enrollId}`,
      );
      const command = await this.integrationsRepository.queueDeviceCommand(
        event.tenantId,
        {
          deviceId: enrollment.deviceId,
          cmd: safeCmd,
          enrollmentId: enrollment.enrollmentId,
          payloadRefJson: {
            cmd: 'deleteuser',
            sn: enrollment.deviceSerialNumber,
            enrollid: enrollment.enrollId,
            backupnum: 12,
            backupNum: 12,
            reason: resolvedReason,
            departureReason: resolvedReason,
          },
          dedupeKey,
        },
      );
      commands.push(command);
    }

    this.logger.log(
      `Queued ${commands.length} deleteuser command(s) for offboarded employee ${event.employeeId}`,
    );

    return {
      employeeId: event.employeeId,
      queuedCommands: commands.length,
      commands,
    };
  }

  async getTelegramGroupConfig(
    tenantId: string,
  ): Promise<MaskedTelegramGroupConfigRecord | null> {
    const config =
      await this.integrationsRepository.getTelegramGroupConfig(tenantId);
    if (!config) {
      return null;
    }
    return this.toMaskedTelegramConfig(config);
  }

  async upsertTelegramGroupConfig(
    input: UpsertTelegramGroupConfigInput,
  ): Promise<MaskedTelegramGroupConfigRecord> {
    const rawToken = (input.botTokenEnc ?? '').trim();
    const aad = FieldEncryptionService.formatAad(
      input.tenantId,
      'telegram_bot_configs',
      'bot_token_enc',
    );

    let encryptedToken: string;
    if (rawToken.length > 0) {
      encryptedToken = this.fieldEncryption.isEncrypted(rawToken)
        ? rawToken
        : this.fieldEncryption.encryptTelegramToken(rawToken, aad);
    } else {
      const existing = await this.integrationsRepository.getTelegramGroupConfig(
        input.tenantId,
      );
      if (!existing || !existing.botTokenEnc?.trim()) {
        throw new BadRequestException(
          'botToken is required when creating initial Telegram bot configuration',
        );
      }
      encryptedToken = existing.botTokenEnc;
    }

    const saved = await this.integrationsRepository.upsertTelegramGroupConfig({
      tenantId: input.tenantId,
      botTokenEnc: encryptedToken,
      botUsername: input.botUsername,
      hrGroupChatId: input.hrGroupChatId,
      isEnabled: input.isEnabled,
    });
    return this.toMaskedTelegramConfig(saved);
  }

  listTelegramOutbox(
    tenantId: string,
    query?: ListTelegramOutboxQuery,
  ): Promise<ListEnvelope<TelegramOutboxRecord>> {
    return this.integrationsRepository.listTelegramOutbox(tenantId, query);
  }

  async queueTelegramTestMessage(
    tenantId: string,
    actorUserId: string | undefined,
    chatIdOverride?: string | null,
    message?: string,
  ): Promise<TelegramTestDispatchResult> {
    const config =
      await this.integrationsRepository.getTelegramGroupConfig(tenantId);
    const recipient = chatIdOverride?.trim() || config?.hrGroupChatId || null;
    if (!recipient) {
      throw new BadRequestException(
        'No chatId provided and tenant Telegram hrGroupChatId is not configured',
      );
    }
    const dedupeKey = `telegram-test:${tenantId}:${randomUUID()}`;
    const attempt = await this.integrationsRepository.logDeliveryAttempt({
      tenantId,
      channel: 'TELEGRAM',
      recipient,
      messageType: 'TEST_MESSAGE',
      dedupeKey,
      status: 'PENDING',
      payload: {
        text: message?.trim() || 'NEXHR Telegram integration test message',
        triggeredBy: actorUserId ?? 'system',
        queuedAt: new Date().toISOString(),
      },
    });

    let dispatched = false;
    if (this.notificationsQueue) {
      try {
        await this.notificationsQueue.add('notifications-dispatch', {
          tenantId,
          outboxId: attempt.attemptId,
          batchSize: 1,
        });
        dispatched = true;
      } catch (err) {
        this.logger.warn(
          `BullMQ notifications-dispatch enqueue skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return {
      ...attempt,
      dispatched,
    };
  }

  logDeliveryAttempt(
    input: LogDeliveryAttemptInput,
  ): Promise<DeliveryAttemptRecord> {
    return this.integrationsRepository.logDeliveryAttempt(input);
  }

  async getEffectiveNbcRate(
    tenantId: string,
    effectiveDate: string,
  ): Promise<NbcRateResult> {
    const validDate =
      this.smsEmailWebhookAdapter.validateEffectiveDate(effectiveDate);
    const cached = await this.integrationsRepository.getCachedNbcRate(
      tenantId,
      validDate,
    );
    return this.smsEmailWebhookAdapter.resolveEffectiveNbcRate(
      validDate,
      cached,
    );
  }

  upsertNbcRate(
    tenantId: string,
    effectiveDate: string,
    usdToKhr: string | number,
    source = 'MANUAL_PUBLISH',
  ): Promise<CachedNbcRateRecord> {
    const validDate =
      this.smsEmailWebhookAdapter.validateEffectiveDate(effectiveDate);
    const validatedRate =
      this.smsEmailWebhookAdapter.validatePlausibleNbcRate(usdToKhr);
    return this.integrationsRepository.upsertNbcRate(
      tenantId,
      validDate,
      validatedRate,
      source,
    );
  }

  validateWebhookTarget(url: string): EgressValidationResult {
    return this.egressFirewall.validateOutboundUrl(url);
  }

  validateWebhookTargetWithDns(url: string): Promise<EgressValidationResult> {
    return this.egressFirewall.validateOutboundUrlWithDns(url);
  }

  assertSafeWebhookTarget(url: string) {
    return this.egressFirewall.assertSafeOutboundUrl(url);
  }

  resolveTelegramMigration(chatId: string, migrateToChatId?: string | null) {
    return this.telegramReporting.resolveSupergroupMigration(
      chatId,
      migrateToChatId,
    );
  }

  private toMaskedTelegramConfig(config: {
    configId: string;
    tenantId: string;
    botTokenEnc: string;
    botUsername: string;
    hrGroupChatId: string | null;
    isEnabled: boolean;
    updatedAt: Date;
  }): MaskedTelegramGroupConfigRecord {
    let plaintext = '';
    try {
      const aad = FieldEncryptionService.formatAad(
        config.tenantId,
        'telegram_bot_configs',
        'bot_token_enc',
      );
      plaintext = this.fieldEncryption.decryptTelegramToken(
        config.botTokenEnc,
        aad,
      );
    } catch {
      plaintext = '';
    }
    return {
      configId: config.configId,
      tenantId: config.tenantId,
      botUsername: config.botUsername,
      hrGroupChatId: config.hrGroupChatId,
      isEnabled: config.isEnabled,
      updatedAt: config.updatedAt,
      botTokenMasked: this.maskSecret(plaintext),
    };
  }

  private maskSecret(value: string): string {
    if (!value || value.length <= 8) {
      return '****';
    }
    return `${value.slice(0, 4)}...${value.slice(-4)}`;
  }

  private toHexDedupeKey(seed: string): string {
    return createHash('sha256').update(seed).digest('hex');
  }
}
