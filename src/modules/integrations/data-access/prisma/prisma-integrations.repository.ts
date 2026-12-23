import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  BiometricDeviceRecord,
  CachedNbcRateRecord,
  DeliveryAttemptRecord,
  IIntegrationsRepository,
  LogDeliveryAttemptInput,
  TelegramGroupConfigRecord,
  UpsertTelegramGroupConfigInput,
} from '../interfaces/integrations.repository.interface';

interface IntegrationsTxClient {
  biometricDevice: {
    findUnique(args: {
      where: { serialNumber: string };
    }): Promise<BiometricDeviceRecord | null>;
  };
  telegramBotConfig: {
    upsert(args: {
      where: { tenantId: string };
      create: {
        tenantId: string;
        botTokenEnc: string;
        botUsername: string;
        hrGroupChatId: string | null;
        isEnabled: boolean;
      };
      update: {
        botTokenEnc: string;
        botUsername: string;
        hrGroupChatId: string | null;
        isEnabled: boolean;
      };
    }): Promise<{
      configId: string;
      tenantId: string;
      botUsername: string;
      hrGroupChatId: string | null;
      isEnabled: boolean;
      updatedAt: Date;
    }>;
  };
  telegramOutbox: {
    upsert(args: {
      where: {
        tenantId_dedupeKey: { tenantId: string; dedupeKey: string };
      };
      create: {
        tenantId: string;
        chatId: string;
        messageType: string;
        payloadJson: Record<string, unknown>;
        dedupeKey: string;
        status: string;
        retryCount: number;
        lastError: string | null;
      };
      update: {
        status: string;
        retryCount: number;
        lastError: string | null;
      };
    }): Promise<{
      outboxId: string;
      tenantId: string;
      chatId: string;
      status: string;
      retryCount: number;
      lastError: string | null;
      updatedAt: Date;
    }>;
  };
  statutoryParameterTable: {
    findFirst(args: {
      where: {
        paramKey: string;
        status: string;
        validFrom: { lte: Date };
        OR: Array<{ validTo: null } | { validTo: { gte: Date } }>;
      };
      orderBy: { validFrom: 'desc' };
    }): Promise<{
      valueJson: Record<string, unknown>;
      validFrom: Date;
      createdAt: Date;
    } | null>;
  };
}

@Injectable()
export class PrismaIntegrationsRepository implements IIntegrationsRepository {
  constructor(private readonly prisma: TenantPrismaService) {}

  async findDeviceBySerial(
    serialNumber: string,
  ): Promise<BiometricDeviceRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const device = await tx.biometricDevice.findUnique({
        where: { serialNumber },
      });
      if (!device) {
        return null;
      }
      return {
        deviceId: device.deviceId,
        tenantId: device.tenantId,
        branchId: device.branchId,
        serialNumber: device.serialNumber,
        modelName: device.modelName,
        protocol: String(device.protocol),
        deviceStatus: String(device.deviceStatus),
        syncMode: String(device.syncMode),
        fieldMapProfile: device.fieldMapProfile,
        hwFingerprint: device.hwFingerprint,
        firmwareVersion: device.firmwareVersion,
        lastSeenIp: device.lastSeenIp,
        isActive: device.isActive,
      };
    });
  }

  async upsertTelegramGroupConfig(
    input: UpsertTelegramGroupConfigInput,
  ): Promise<TelegramGroupConfigRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const isEnabled = input.isEnabled ?? true;
      const saved = await tx.telegramBotConfig.upsert({
        where: { tenantId: input.tenantId },
        create: {
          tenantId: input.tenantId,
          botTokenEnc: input.botTokenEnc,
          botUsername: input.botUsername,
          hrGroupChatId: input.hrGroupChatId,
          isEnabled,
        },
        update: {
          botTokenEnc: input.botTokenEnc,
          botUsername: input.botUsername,
          hrGroupChatId: input.hrGroupChatId,
          isEnabled,
        },
      });
      return {
        configId: saved.configId,
        tenantId: saved.tenantId,
        botUsername: saved.botUsername,
        hrGroupChatId: saved.hrGroupChatId,
        isEnabled: saved.isEnabled,
        updatedAt: saved.updatedAt,
      };
    }, input.tenantId);
  }

  async logDeliveryAttempt(
    input: LogDeliveryAttemptInput,
  ): Promise<DeliveryAttemptRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const retryCount = input.retryCount ?? 0;
      const lastError = input.lastError ?? null;
      const record = await tx.telegramOutbox.upsert({
        where: {
          tenantId_dedupeKey: {
            tenantId: input.tenantId,
            dedupeKey: input.dedupeKey,
          },
        },
        create: {
          tenantId: input.tenantId,
          chatId: input.recipient,
          messageType: `${input.channel}:${input.messageType}`,
          payloadJson: {
            channel: input.channel,
            ...input.payload,
          },
          dedupeKey: input.dedupeKey,
          status: input.status,
          retryCount,
          lastError,
        },
        update: {
          status: input.status,
          retryCount,
          lastError,
        },
      });
      return {
        attemptId: record.outboxId,
        tenantId: record.tenantId,
        channel: input.channel,
        recipient: record.chatId,
        status: input.status,
        retryCount: record.retryCount,
        lastError: record.lastError,
        updatedAt: record.updatedAt,
      };
    }, input.tenantId);
  }

  async getCachedNbcRate(
    effectiveDate: string,
  ): Promise<CachedNbcRateRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const targetDate = new Date(`${effectiveDate}T00:00:00.000Z`);
      const row = await tx.statutoryParameterTable.findFirst({
        where: {
          paramKey: 'NBC_USD_KHR_RATE',
          status: 'PUBLISHED',
          validFrom: { lte: targetDate },
          OR: [{ validTo: null }, { validTo: { gte: targetDate } }],
        },
        orderBy: { validFrom: 'desc' },
      });
      if (!row) {
        return null;
      }
      const value = row.valueJson ?? {};
      const usdToKhr =
        typeof value.usdToKhr === 'string' || typeof value.usdToKhr === 'number'
          ? String(value.usdToKhr)
          : '';
      if (!usdToKhr) {
        return null;
      }
      const source =
        typeof value.source === 'string' ? value.source : 'NBC_DAILY_FX';
      return {
        effectiveDate,
        usdToKhr,
        source,
        fetchedAt: row.createdAt,
      };
    });
  }
}
