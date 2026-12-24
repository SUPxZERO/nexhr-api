import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActiveEmployeeDeviceEnrollmentRecord,
  BiometricDeviceRecord,
  BiometricRawLogRecord,
  CachedNbcRateRecord,
  CreateBiometricDeviceInput,
  CreateEmployeeDeviceEnrollmentInput,
  DeliveryAttemptRecord,
  DeviceCommandRecord,
  EmployeeDeviceEnrollmentRecord,
  IIntegrationsRepository,
  LogDeliveryAttemptInput,
  QueueDeviceCommandInput,
  TelegramGroupConfigWithSecretRecord,
  TelegramOutboxRecord,
  UpdateBiometricDeviceInput,
  UpsertTelegramGroupConfigInput,
} from '../interfaces/integrations.repository.interface';

interface PrismaBiometricDeviceRow {
  deviceId: string;
  tenantId: string;
  branchId: string;
  serialNumber: string;
  modelName: string | null;
  protocol: unknown;
  deviceStatus: unknown;
  syncMode: unknown;
  fieldMapProfile: string;
  hwFingerprint: string | null;
  firmwareVersion: string | null;
  lastSeenIp: string | null;
  isActive: boolean;
}

interface ResolveDeviceTenantRow {
  device_id: string;
  tenant_id: string;
  branch_id: string;
  protocol: string;
  device_status: string;
  hw_fingerprint: string | null;
  field_map_profile: string;
  secret_hash: string | null;
  allowed_cidrs: string[] | null;
}

interface IntegrationsTxClient {
  biometricDevice: {
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: 'desc' };
    }): Promise<PrismaBiometricDeviceRow[]>;
    findFirst(args: {
      where: { tenantId: string; deviceId?: string; serialNumber?: string };
    }): Promise<PrismaBiometricDeviceRow | null>;
    create(args: {
      data: {
        tenantId: string;
        branchId: string;
        serialNumber: string;
        modelName: string | null;
        protocol: string;
        syncMode: string;
        fieldMapProfile: string;
        firmwareVersion: string | null;
        isActive: boolean;
      };
    }): Promise<PrismaBiometricDeviceRow>;
    update(args: {
      where: { deviceId: string };
      data: Record<string, unknown>;
    }): Promise<PrismaBiometricDeviceRow>;
  };
  deviceCommandQueue: {
    upsert(args: {
      where: { tenantId_dedupeKey: { tenantId: string; dedupeKey: string } };
      create: {
        tenantId: string;
        deviceId: string;
        cmd: string;
        payloadRefJson: Record<string, unknown> | null;
        dedupeKey: string;
        seqRef: string | null;
        syncJobId: string | null;
        enrollmentId: string | null;
        status: string;
      };
      update: Record<string, unknown>;
    }): Promise<{
      commandId: string;
      tenantId: string;
      deviceId: string;
      cmd: unknown;
      payloadRefJson: unknown;
      dedupeKey: string;
      status: string;
      attempts: number;
      lastError: string | null;
      createdAt: Date;
    }>;
  };
  biometricRawLog: {
    findMany(args: {
      where: { tenantId: string; deviceId: string };
      orderBy: { receivedAt: 'desc' };
      take: number;
    }): Promise<
      Array<{
        rawLogId: string;
        tenantId: string;
        deviceId: string;
        deviceSn: string;
        enrollId: number;
        deviceTime: Date;
        verifyMode: number | null;
        inoutFlag: number | null;
        clockSuspect: boolean;
        mapStatus: unknown;
        receivedAt: Date;
      }>
    >;
  };
  employeeDeviceEnrollment: {
    findMany(args: {
      where: {
        tenantId: string;
        employeeId: string;
        validTo: null;
        device: { isActive: boolean };
      };
      include: {
        device: {
          select: {
            serialNumber: true;
          };
        };
      };
    }): Promise<
      Array<{
        enrollmentId: string;
        tenantId: string;
        employeeId: string;
        deviceId: string;
        enrollId: number;
        device: { serialNumber: string };
      }>
    >;
    create(args: {
      data: {
        tenantId: string;
        employeeId: string;
        deviceId: string;
        enrollId: number;
        syncState: string;
        syncSource: string;
      };
    }): Promise<{
      enrollmentId: string;
      tenantId: string;
      employeeId: string;
      deviceId: string;
      enrollId: number;
      syncState: unknown;
      syncSource: string;
      lastPushedHash: string | null;
      syncedAt: Date | null;
      graceDeleteAt: Date | null;
      version: number;
      validFrom: Date;
      validTo: Date | null;
    }>;
  };
  telegramBotConfig: {
    findUnique(args: {
      where: { tenantId: string };
    }): Promise<{
      configId: string;
      tenantId: string;
      botTokenEnc: string;
      botUsername: string;
      hrGroupChatId: string | null;
      isEnabled: boolean;
      updatedAt: Date;
    } | null>;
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
      botTokenEnc: string;
      botUsername: string;
      hrGroupChatId: string | null;
      isEnabled: boolean;
      updatedAt: Date;
    }>;
  };
  telegramOutbox: {
    findMany(args: {
      where: { tenantId: string };
      orderBy: { createdAt: 'desc' };
      take: number;
    }): Promise<
      Array<{
        outboxId: string;
        tenantId: string;
        chatId: string;
        messageType: string;
        payloadJson: unknown;
        dedupeKey: string;
        status: unknown;
        retryCount: number;
        lastError: string | null;
        createdAt: Date;
        updatedAt: Date;
      }>
    >;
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
        tenantId: string;
        paramKey: string;
        status: string;
        validFrom: { lte: Date };
        OR: Array<{ validTo: null } | { validTo: { gte: Date } }>;
      };
      orderBy: { validFrom: 'desc' };
    }): Promise<{
      paramId: string;
      valueJson: Record<string, unknown>;
      validFrom: Date;
      createdAt: Date;
    } | null>;
    update(args: {
      where: { paramId: string };
      data: { valueJson: Record<string, unknown> };
    }): Promise<{
      paramId: string;
      valueJson: Record<string, unknown>;
      validFrom: Date;
      createdAt: Date;
    }>;
    create(args: {
      data: {
        tenantId: string;
        paramKey: string;
        valueJson: Record<string, unknown>;
        validFrom: Date;
        validTo: Date | null;
        status: string;
        version: number;
      };
    }): Promise<{
      paramId: string;
      valueJson: Record<string, unknown>;
      validFrom: Date;
      createdAt: Date;
    }>;
  };
}

function mapDevice(row: PrismaBiometricDeviceRow): BiometricDeviceRecord {
  return {
    deviceId: row.deviceId,
    tenantId: row.tenantId,
    branchId: row.branchId,
    serialNumber: row.serialNumber,
    modelName: row.modelName,
    protocol: String(row.protocol),
    deviceStatus: String(row.deviceStatus),
    syncMode: String(row.syncMode),
    fieldMapProfile: row.fieldMapProfile,
    hwFingerprint: row.hwFingerprint,
    firmwareVersion: row.firmwareVersion,
    lastSeenIp: row.lastSeenIp,
    isActive: row.isActive,
  };
}

@Injectable()
export class PrismaIntegrationsRepository implements IIntegrationsRepository {
  constructor(private readonly prisma: TenantPrismaService) {}

  async listDevices(tenantId: string): Promise<BiometricDeviceRecord[]> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const rows = await tx.biometricDevice.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map(mapDevice);
    }, tenantId);
  }

  async findDeviceById(
    tenantId: string,
    deviceId: string,
  ): Promise<BiometricDeviceRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const device = await tx.biometricDevice.findFirst({
        where: { tenantId, deviceId },
      });
      return device ? mapDevice(device) : null;
    }, tenantId);
  }

  async findDeviceBySerial(
    serialNumber: string,
    tenantId?: string,
  ): Promise<BiometricDeviceRecord | null> {
    if (tenantId) {
      return this.prisma.runInTenantTransaction(async (rawTx) => {
        const tx = rawTx as IntegrationsTxClient;
        const device = await tx.biometricDevice.findFirst({
          where: { tenantId, serialNumber },
        });
        return device ? mapDevice(device) : null;
      }, tenantId);
    }

    // Cross-tenant pre-auth resolution via SECURITY DEFINER SQL function
    const rows = await this.prisma.$queryRaw<ResolveDeviceTenantRow[]>`
      SELECT device_id, tenant_id, branch_id, protocol, device_status,
             hw_fingerprint, field_map_profile, secret_hash, allowed_cidrs
      FROM resolve_biometric_device_tenant(${serialNumber})
    `;
    const match = rows[0];
    if (!match) {
      return null;
    }
    return {
      deviceId: match.device_id,
      tenantId: match.tenant_id,
      branchId: match.branch_id,
      serialNumber,
      modelName: null,
      protocol: String(match.protocol),
      deviceStatus: String(match.device_status),
      syncMode: 'MANUAL_ON_DEMAND',
      fieldMapProfile: match.field_map_profile,
      hwFingerprint: match.hw_fingerprint,
      firmwareVersion: null,
      lastSeenIp: null,
      isActive: match.device_status === 'ACTIVE',
    };
  }

  async createDevice(
    tenantId: string,
    input: CreateBiometricDeviceInput,
  ): Promise<BiometricDeviceRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const created = await tx.biometricDevice.create({
        data: {
          tenantId,
          branchId: input.branchId,
          serialNumber: input.serialNumber,
          modelName: input.modelName ?? 'TM-AI06F',
          protocol: input.protocol ?? 'TIMMY_AIFACE_WS',
          syncMode: input.syncMode ?? 'MANUAL_ON_DEMAND',
          fieldMapProfile: input.fieldMapProfile ?? 'TIMMY_V1',
          firmwareVersion: input.firmwareVersion ?? null,
          isActive: input.isActive ?? true,
        },
      });
      return mapDevice(created);
    }, tenantId);
  }

  async updateDevice(
    tenantId: string,
    deviceId: string,
    input: UpdateBiometricDeviceInput,
  ): Promise<BiometricDeviceRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const existing = await tx.biometricDevice.findFirst({
        where: { tenantId, deviceId },
      });
      if (!existing) {
        return null;
      }
      const data: Record<string, unknown> = {};
      if (input.branchId !== undefined) data.branchId = input.branchId;
      if (input.modelName !== undefined) data.modelName = input.modelName;
      if (input.protocol !== undefined) data.protocol = input.protocol;
      if (input.deviceStatus !== undefined)
        data.deviceStatus = input.deviceStatus;
      if (input.syncMode !== undefined) data.syncMode = input.syncMode;
      if (input.fieldMapProfile !== undefined)
        data.fieldMapProfile = input.fieldMapProfile;
      if (input.firmwareVersion !== undefined)
        data.firmwareVersion = input.firmwareVersion;
      if (input.isActive !== undefined) data.isActive = input.isActive;

      const updated = await tx.biometricDevice.update({
        where: { deviceId },
        data,
      });
      return mapDevice(updated);
    }, tenantId);
  }

  async queueDeviceCommand(
    tenantId: string,
    input: QueueDeviceCommandInput,
  ): Promise<DeviceCommandRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const row = await tx.deviceCommandQueue.upsert({
        where: {
          tenantId_dedupeKey: { tenantId, dedupeKey: input.dedupeKey },
        },
        create: {
          tenantId,
          deviceId: input.deviceId,
          cmd: input.cmd,
          payloadRefJson: input.payloadRefJson ?? null,
          dedupeKey: input.dedupeKey,
          seqRef: input.seqRef ?? null,
          syncJobId: input.syncJobId ?? null,
          enrollmentId: input.enrollmentId ?? null,
          status: 'PENDING',
        },
        update: {},
      });
      return {
        commandId: row.commandId,
        tenantId: row.tenantId,
        deviceId: row.deviceId,
        cmd: String(row.cmd),
        payloadRefJson:
          (row.payloadRefJson as Record<string, unknown> | null) ?? null,
        dedupeKey: row.dedupeKey,
        status: row.status,
        attempts: row.attempts,
        lastError: row.lastError,
        createdAt: row.createdAt,
      };
    }, tenantId);
  }

  async listDeviceRawLogs(
    tenantId: string,
    deviceId: string,
    limit = 50,
  ): Promise<BiometricRawLogRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const rows = await tx.biometricRawLog.findMany({
        where: { tenantId, deviceId },
        orderBy: { receivedAt: 'desc' },
        take: safeLimit,
      });
      return rows.map((row) => ({
        rawLogId: row.rawLogId,
        tenantId: row.tenantId,
        deviceId: row.deviceId,
        deviceSn: row.deviceSn,
        enrollId: row.enrollId,
        deviceTime: row.deviceTime,
        verifyMode: row.verifyMode,
        inoutFlag: row.inoutFlag,
        clockSuspect: row.clockSuspect,
        mapStatus: String(row.mapStatus),
        receivedAt: row.receivedAt,
      }));
    }, tenantId);
  }

  async listActiveEnrollmentsForEmployee(
    tenantId: string,
    employeeId: string,
  ): Promise<ActiveEmployeeDeviceEnrollmentRecord[]> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const rows = await tx.employeeDeviceEnrollment.findMany({
        where: {
          tenantId,
          employeeId,
          validTo: null,
          device: { isActive: true },
        },
        include: {
          device: {
            select: { serialNumber: true },
          },
        },
      });
      return rows.map((row) => ({
        enrollmentId: row.enrollmentId,
        tenantId: row.tenantId,
        employeeId: row.employeeId,
        deviceId: row.deviceId,
        deviceSerialNumber: row.device.serialNumber,
        enrollId: row.enrollId,
      }));
    }, tenantId);
  }

  async createDeviceEnrollment(
    tenantId: string,
    input: CreateEmployeeDeviceEnrollmentInput,
  ): Promise<EmployeeDeviceEnrollmentRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const created = await tx.employeeDeviceEnrollment.create({
        data: {
          tenantId,
          employeeId: input.employeeId,
          deviceId: input.deviceId,
          enrollId: input.enrollId,
          syncState: 'PENDING_PUSH',
          syncSource: input.syncSource ?? 'MANUAL',
        },
      });
      return {
        enrollmentId: created.enrollmentId,
        tenantId: created.tenantId,
        employeeId: created.employeeId,
        deviceId: created.deviceId,
        enrollId: created.enrollId,
        syncState: String(created.syncState),
        syncSource: created.syncSource,
        lastPushedHash: created.lastPushedHash,
        syncedAt: created.syncedAt,
        graceDeleteAt: created.graceDeleteAt,
        version: created.version,
        validFrom: created.validFrom,
        validTo: created.validTo,
      };
    }, tenantId);
  }

  async getTelegramGroupConfig(
    tenantId: string,
  ): Promise<TelegramGroupConfigWithSecretRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const row = await tx.telegramBotConfig.findUnique({
        where: { tenantId },
      });
      if (!row) {
        return null;
      }
      return {
        configId: row.configId,
        tenantId: row.tenantId,
        botTokenEnc: row.botTokenEnc,
        botUsername: row.botUsername,
        hrGroupChatId: row.hrGroupChatId,
        isEnabled: row.isEnabled,
        updatedAt: row.updatedAt,
      };
    }, tenantId);
  }

  async upsertTelegramGroupConfig(
    input: UpsertTelegramGroupConfigInput,
  ): Promise<TelegramGroupConfigWithSecretRecord> {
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
        botTokenEnc: saved.botTokenEnc,
        botUsername: saved.botUsername,
        hrGroupChatId: saved.hrGroupChatId,
        isEnabled: saved.isEnabled,
        updatedAt: saved.updatedAt,
      };
    }, input.tenantId);
  }

  async listTelegramOutbox(
    tenantId: string,
    limit = 50,
  ): Promise<TelegramOutboxRecord[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 200);
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const rows = await tx.telegramOutbox.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
      });
      return rows.map((row) => ({
        outboxId: row.outboxId,
        tenantId: row.tenantId,
        chatId: row.chatId,
        messageType: row.messageType,
        payloadJson: (row.payloadJson as Record<string, unknown>) ?? {},
        dedupeKey: row.dedupeKey,
        status: String(row.status),
        retryCount: row.retryCount,
        lastError: row.lastError,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      }));
    }, tenantId);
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
    tenantId: string,
    effectiveDate: string,
  ): Promise<CachedNbcRateRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const targetDate = new Date(`${effectiveDate}T00:00:00.000Z`);
      const row = await tx.statutoryParameterTable.findFirst({
        where: {
          tenantId,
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
    }, tenantId);
  }

  async upsertNbcRate(
    tenantId: string,
    effectiveDate: string,
    usdToKhr: string,
    source: string,
  ): Promise<CachedNbcRateRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as IntegrationsTxClient;
      const startOfDay = new Date(`${effectiveDate}T00:00:00.000Z`);
      const endOfDay = new Date(`${effectiveDate}T23:59:59.999Z`);
      const existing = await tx.statutoryParameterTable.findFirst({
        where: {
          tenantId,
          paramKey: 'NBC_USD_KHR_RATE',
          status: 'PUBLISHED',
          validFrom: { lte: startOfDay },
          OR: [{ validTo: null }, { validTo: { gte: startOfDay } }],
        },
        orderBy: { validFrom: 'desc' },
      });

      const payload = { usdToKhr, source, effectiveDate };
      const saved = existing
        ? await tx.statutoryParameterTable.update({
            where: { paramId: existing.paramId },
            data: { valueJson: payload },
          })
        : await tx.statutoryParameterTable.create({
            data: {
              tenantId,
              paramKey: 'NBC_USD_KHR_RATE',
              valueJson: payload,
              validFrom: startOfDay,
              validTo: endOfDay,
              status: 'PUBLISHED',
              version: 1,
            },
          });

      return {
        effectiveDate,
        usdToKhr,
        source,
        fetchedAt: saved.createdAt,
      };
    }, tenantId);
  }
}
