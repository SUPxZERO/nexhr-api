import { Inject, Injectable } from '@nestjs/common';
import {
  INTEGRATIONS_REPOSITORY,
  type BiometricDeviceRecord,
  type DeliveryAttemptRecord,
  type IIntegrationsRepository,
  type LogDeliveryAttemptInput,
  type TelegramGroupConfigRecord,
  type UpsertTelegramGroupConfigInput,
} from '../data-access/interfaces/integrations.repository.interface';
import {
  BLOCKED_FACTORY_WIPE_COMMANDS,
  BiometricProtocolAdapterService,
  type CommandSafetyCheckResult,
  type TimmyFieldMapProfile,
} from './sub-modules/biometric-protocol-adapter.service';
import {
  ResilienceEgressFirewallService,
  type EgressValidationResult,
} from './sub-modules/resilience-egress-firewall.service';
import {
  SmsEmailWebhookAdapterService,
  type NbcRateFallbackResult,
} from './sub-modules/sms-email-webhook-adapter.service';
import { TelegramBotReportingService } from './sub-modules/telegram-bot-reporting.service';

@Injectable()
export class IntegrationsService {
  constructor(
    @Inject(INTEGRATIONS_REPOSITORY)
    private readonly integrationsRepository: IIntegrationsRepository,
    private readonly biometricAdapter: BiometricProtocolAdapterService,
    private readonly telegramReporting: TelegramBotReportingService,
    private readonly smsEmailWebhookAdapter: SmsEmailWebhookAdapterService,
    private readonly egressFirewall: ResilienceEgressFirewallService,
  ) {}

  getModuleStatus(): {
    module: string;
    transport: string;
    blockedCommands: readonly string[];
    circuitBreakerWindowMs: number;
  } {
    return {
      module: 'integrations',
      transport: 'TIMMY_AIFACE_WS_7788',
      blockedCommands: BLOCKED_FACTORY_WIPE_COMMANDS,
      circuitBreakerWindowMs:
        this.egressFirewall.getCircuitBreakerPolicy().windowMs,
    };
  }

  findDeviceBySerial(
    serialNumber: string,
  ): Promise<BiometricDeviceRecord | null> {
    return this.integrationsRepository.findDeviceBySerial(serialNumber);
  }

  getTimmyProfile(profileName?: string | null): TimmyFieldMapProfile {
    return this.biometricAdapter.getProfile(profileName);
  }

  checkBiometricCommandSafety(command: string): CommandSafetyCheckResult {
    return this.biometricAdapter.checkCommandSafety(command);
  }

  upsertTelegramGroupConfig(
    input: UpsertTelegramGroupConfigInput,
  ): Promise<TelegramGroupConfigRecord> {
    return this.integrationsRepository.upsertTelegramGroupConfig(input);
  }

  logDeliveryAttempt(
    input: LogDeliveryAttemptInput,
  ): Promise<DeliveryAttemptRecord> {
    return this.integrationsRepository.logDeliveryAttempt(input);
  }

  async getEffectiveNbcRate(
    effectiveDate: string,
  ): Promise<NbcRateFallbackResult> {
    const cached =
      await this.integrationsRepository.getCachedNbcRate(effectiveDate);
    return this.smsEmailWebhookAdapter.resolveEffectiveNbcRate(
      effectiveDate,
      cached,
    );
  }

  validateWebhookTarget(url: string): EgressValidationResult {
    return this.egressFirewall.validateOutboundUrl(url);
  }

  resolveTelegramMigration(chatId: string, migrateToChatId?: string | null) {
    return this.telegramReporting.resolveSupergroupMigration(
      chatId,
      migrateToChatId,
    );
  }
}
