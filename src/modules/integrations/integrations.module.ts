import { Module } from '@nestjs/common';
import { IntegrationsController } from './api/integrations.controller';
import { INTEGRATIONS_REPOSITORY } from './data-access/interfaces/integrations.repository.interface';
import { PrismaIntegrationsRepository } from './data-access/prisma/prisma-integrations.repository';
import { IntegrationsService } from './services/integrations.service';
import { BiometricProtocolAdapterService } from './services/sub-modules/biometric-protocol-adapter.service';
import { DeviceApprovalAdapterService } from './services/sub-modules/device-approval-adapter.service';
import { ResilienceEgressFirewallService } from './services/sub-modules/resilience-egress-firewall.service';
import { SmsEmailWebhookAdapterService } from './services/sub-modules/sms-email-webhook-adapter.service';
import { TelegramBotReportingService } from './services/sub-modules/telegram-bot-reporting.service';
import { TelegramSelfLinkService } from './services/sub-modules/telegram-self-link.service';

@Module({
  controllers: [IntegrationsController],
  providers: [
    IntegrationsService,
    BiometricProtocolAdapterService,
    DeviceApprovalAdapterService,
    TelegramBotReportingService,
    TelegramSelfLinkService,
    SmsEmailWebhookAdapterService,
    ResilienceEgressFirewallService,
    {
      provide: INTEGRATIONS_REPOSITORY,
      useClass: PrismaIntegrationsRepository,
    },
  ],
  exports: [
    IntegrationsService,
    BiometricProtocolAdapterService,
    DeviceApprovalAdapterService,
    TelegramBotReportingService,
    TelegramSelfLinkService,
    SmsEmailWebhookAdapterService,
    ResilienceEgressFirewallService,
    INTEGRATIONS_REPOSITORY,
  ],
})
export class IntegrationsModule {}
