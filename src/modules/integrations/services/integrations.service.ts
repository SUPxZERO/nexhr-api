import {
  BadRequestException,
  ForbiddenException,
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
import { KnowledgePrepService } from '../../../core/knowledge-prep/knowledge-prep.service';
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

const MAX_LIST_LIMIT = 200;
const DEFAULT_DEVICE_LIST_LIMIT = 100;
const SYSTEM_ACTOR_UUID = '00000000-0000-0000-0000-000000000000';
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clampListLimit(limit: number | undefined, fallback: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return fallback;
  }
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIST_LIMIT);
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
    @Optional()
    private readonly knowledgePrep?: KnowledgePrepService,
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
    const boundedQuery: ListDevicesQuery = {
      ...query,
      limit: clampListLimit(query?.limit, DEFAULT_DEVICE_LIST_LIMIT),
    };
    return this.integrationsRepository.listDevices(tenantId, boundedQuery);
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
    actorUserId?: string,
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
    await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_DEVICE_APPROVED',
      actorUserId,
      entityId: deviceId,
      summaryEn: `Approved biometric device ${updated.serialNumber}`,
      beforeState: null,
      afterState: {
        deviceId: updated.deviceId,
        serialNumber: updated.serialNumber,
        deviceStatus: updated.deviceStatus,
        isActive: updated.isActive,
        hwFingerprint: updated.hwFingerprint,
        allowedCidrs: updated.allowedCidrs ?? [],
      },
    });
    return updated;
  }

  async quarantineDevice(
    tenantId: string,
    deviceId: string,
    reason?: string | null,
    actorUserId?: string,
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
    const cleanReason = reason?.trim() || null;
    if (cleanReason) {
      this.logger.warn(
        `Biometric device ${deviceId} quarantined (tenant=${tenantId}): ${cleanReason}`,
      );
    }
    await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_DEVICE_QUARANTINED',
      actorUserId,
      entityId: deviceId,
      summaryEn: `Quarantined biometric device ${updated.serialNumber}${cleanReason ? `: ${cleanReason}` : ''}`,
      beforeState: null,
      afterState: {
        deviceId: updated.deviceId,
        serialNumber: updated.serialNumber,
        deviceStatus: updated.deviceStatus,
        isActive: updated.isActive,
        reason: cleanReason,
      },
    });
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
    if (
      device.deviceStatus === 'QUARANTINED' ||
      device.deviceStatus === 'DECOMMISSIONED' ||
      !device.isActive
    ) {
      throw new ForbiddenException(
        `Cannot dispatch command to biometric device "${deviceId}" with status "${device.deviceStatus}" (isActive=${String(device.isActive)})`,
      );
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
    const boundedQuery =
      query?.limit !== undefined
        ? { ...query, limit: clampListLimit(query.limit, 25) }
        : query;
    return this.integrationsRepository.listDeviceRawLogs(
      tenantId,
      deviceId,
      boundedQuery,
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
    const boundedQuery =
      query?.limit !== undefined
        ? { ...query, limit: clampListLimit(query.limit, 25) }
        : query;
    return this.integrationsRepository.listTelegramOutbox(
      tenantId,
      boundedQuery,
    );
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

  async upsertNbcRate(
    tenantId: string,
    effectiveDate: string,
    usdToKhr: string | number,
    source = 'MANUAL_PUBLISH',
    actorUserId?: string,
  ): Promise<CachedNbcRateRecord> {
    const validDate =
      this.smsEmailWebhookAdapter.validateEffectiveDate(effectiveDate);
    const validatedRate =
      this.smsEmailWebhookAdapter.validatePlausibleNbcRate(usdToKhr);
    const saved = await this.integrationsRepository.upsertNbcRate(
      tenantId,
      validDate,
      validatedRate,
      source,
    );
    await this.recordWormAuditSafe({
      tenantId,
      action: 'NBC_FX_RATE_UPDATED',
      actorUserId,
      entityId: null,
      summaryEn: `Published NBC USD/KHR rate ${validatedRate} effective ${validDate} (${source})`,
      beforeState: null,
      afterState: {
        effectiveDate: validDate,
        usdToKhr: validatedRate,
        source,
      },
    });
    return saved;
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

  private async recordWormAuditSafe(input: {
    tenantId: string;
    action: string;
    actorUserId?: string;
    entityId: string | null;
    summaryEn: string;
    beforeState: Record<string, unknown> | null;
    afterState: Record<string, unknown> | null;
  }): Promise<void> {
    if (!this.knowledgePrep) {
      return;
    }
    const isHumanActor =
      !!input.actorUserId && UUID_REGEX.test(input.actorUserId);
    const actorId = isHumanActor ? input.actorUserId! : SYSTEM_ACTOR_UUID;
    try {
      await this.knowledgePrep.appendWormRecord({
        tenantId: input.tenantId,
        moduleKey: 'integrations',
        snapshotId: '',
        action: input.action,
        actorId,
        actorKind: isHumanActor ? 'HUMAN' : 'SYSTEM',
        entityId: input.entityId,
        summaryEn: input.summaryEn,
        beforeState: input.beforeState,
        afterState: input.afterState,
      });
    } catch (err) {
      this.logger.warn(
        `WORM audit append failed for ${input.action} (tenant=${input.tenantId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private toHexDedupeKey(seed: string): string {
    return createHash('sha256').update(seed).digest('hex');
  }
}
