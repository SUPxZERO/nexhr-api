import { Injectable } from '@nestjs/common';
import {
  BiometricProtocol,
  DeviceCommandType,
  DeviceStatus,
  DeviceSyncMode,
  EnrollmentSyncState,
  OutboxStatus,
  Prisma,
} from '@prisma/client';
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
  PersistTelegramGroupConfigInput,
  QueueDeviceCommandInput,
  TelegramGroupConfigWithSecretRecord,
  TelegramOutboxRecord,
  UpdateBiometricDeviceInput,
} from '../interfaces/integrations.repository.interface';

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

function asPrismaTx(rawTx: unknown): Prisma.TransactionClient {
  return rawTx as Prisma.TransactionClient;
}

function mapDevice(row: {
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
  allowedCidrs?: string[] | null;
  firmwareVersion: string | null;
  lastSeenIp: string | null;
  lastHeartbeatAt?: Date | null;
  isActive: boolean;
}): BiometricDeviceRecord {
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
    allowedCidrs: row.allowedCidrs ?? [],
    firmwareVersion: row.firmwareVersion,
    lastSeenIp: row.lastSeenIp,
    lastHeartbeatAt: row.lastHeartbeatAt ?? null,
    isActive: row.isActive,
  };
}

@Injectable()
export class PrismaIntegrationsRepository implements IIntegrationsRepository {
  constructor(private readonly prisma: TenantPrismaService) {}

  async listDevices(tenantId: string): Promise<BiometricDeviceRecord[]> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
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
      const tx = asPrismaTx(rawTx);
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
        const tx = asPrismaTx(rawTx);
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
      allowedCidrs: match.allowed_cidrs ?? [],
      firmwareVersion: null,
      lastSeenIp: null,
      lastHeartbeatAt: null,
      isActive: match.device_status === 'ACTIVE',
    };
  }

  async createDevice(
    tenantId: string,
    input: CreateBiometricDeviceInput,
  ): Promise<BiometricDeviceRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const created = await tx.biometricDevice.create({
        data: {
          tenantId,
          branchId: input.branchId,
          serialNumber: input.serialNumber,
          modelName: input.modelName ?? 'TM-AI06F',
          protocol: (input.protocol ?? 'TIMMY_AIFACE_WS') as BiometricProtocol,
          syncMode: (input.syncMode ?? 'MANUAL_ON_DEMAND') as DeviceSyncMode,
          fieldMapProfile: input.fieldMapProfile ?? 'TIMMY_V1',
          hwFingerprint: input.hwFingerprint ?? null,
          allowedCidrs: input.allowedCidrs ?? [],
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
      const tx = asPrismaTx(rawTx);
      const existing = await tx.biometricDevice.findFirst({
        where: { tenantId, deviceId },
      });
      if (!existing) {
        return null;
      }
      const data: Prisma.BiometricDeviceUpdateInput = {};
      if (input.branchId !== undefined) {
        data.branch = { connect: { branchId: input.branchId } };
      }
      if (input.modelName !== undefined) data.modelName = input.modelName;
      if (input.protocol !== undefined) {
        data.protocol = input.protocol as BiometricProtocol;
      }
      if (input.deviceStatus !== undefined) {
        data.deviceStatus = input.deviceStatus as DeviceStatus;
      }
      if (input.syncMode !== undefined) {
        data.syncMode = input.syncMode as DeviceSyncMode;
      }
      if (input.fieldMapProfile !== undefined) {
        data.fieldMapProfile = input.fieldMapProfile;
      }
      if (input.hwFingerprint !== undefined) {
        data.hwFingerprint = input.hwFingerprint;
      }
      if (input.allowedCidrs !== undefined) {
        data.allowedCidrs = input.allowedCidrs;
      }
      if (input.firmwareVersion !== undefined) {
        data.firmwareVersion = input.firmwareVersion;
      }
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
      const tx = asPrismaTx(rawTx);
      const payloadValue = input.payloadRefJson
        ? (input.payloadRefJson as Prisma.InputJsonValue)
        : Prisma.DbNull;

      const row = await tx.deviceCommandQueue.upsert({
        where: {
          tenantId_dedupeKey: { tenantId, dedupeKey: input.dedupeKey },
        },
        create: {
          tenantId,
          deviceId: input.deviceId,
          cmd: input.cmd as DeviceCommandType,
          payloadRefJson: payloadValue,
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
          row.payloadRefJson &&
          typeof row.payloadRefJson === 'object' &&
          !Array.isArray(row.payloadRefJson)
            ? (row.payloadRefJson as Record<string, unknown>)
            : null,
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
      const tx = asPrismaTx(rawTx);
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
      const tx = asPrismaTx(rawTx);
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
      const tx = asPrismaTx(rawTx);
      const created = await tx.employeeDeviceEnrollment.create({
        data: {
          tenantId,
          employeeId: input.employeeId,
          deviceId: input.deviceId,
          enrollId: input.enrollId,
          syncState: EnrollmentSyncState.PENDING_PUSH,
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
      const tx = asPrismaTx(rawTx);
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
    input: PersistTelegramGroupConfigInput,
  ): Promise<TelegramGroupConfigWithSecretRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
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
      const tx = asPrismaTx(rawTx);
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
        payloadJson:
          row.payloadJson &&
          typeof row.payloadJson === 'object' &&
          !Array.isArray(row.payloadJson)
            ? (row.payloadJson as Record<string, unknown>)
            : {},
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
      const tx = asPrismaTx(rawTx);
      const retryCount = input.retryCount ?? 0;
      const lastError = input.lastError ?? null;
      const statusEnum = input.status as OutboxStatus;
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
          } as Prisma.InputJsonValue,
          dedupeKey: input.dedupeKey,
          status: statusEnum,
          retryCount,
          lastError,
        },
        update: {
          status: statusEnum,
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
      const tx = asPrismaTx(rawTx);
      const targetDate = new Date(`${effectiveDate}T00:00:00.000Z`);
      const row = await tx.statutoryParameterTable.findFirst({
        where: {
          tenantId,
          paramKey: 'NBC_USD_KHR_RATE',
          status: 'PUBLISHED',
          validFrom: { lte: targetDate },
          OR: [{ validTo: null }, { validTo: { gt: targetDate } }],
        },
        orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
      });
      if (!row) {
        return null;
      }
      const value =
        row.valueJson &&
        typeof row.valueJson === 'object' &&
        !Array.isArray(row.valueJson)
          ? (row.valueJson as Record<string, unknown>)
          : {};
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

  /**
   * Appends a new effective-dated NBC FX row and closes any prior open-ended/overlapping
   * `validTo` (or marks same-day revisions `SUPERSEDED`) WITHOUT mutating historical `valueJson` in place.
   */
  async upsertNbcRate(
    tenantId: string,
    effectiveDate: string,
    usdToKhr: string,
    source: string,
  ): Promise<CachedNbcRateRecord> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const startOfDay = new Date(`${effectiveDate}T00:00:00.000Z`);

      const [coveringRow, nextFutureRow] = await Promise.all([
        tx.statutoryParameterTable.findFirst({
          where: {
            tenantId,
            paramKey: 'NBC_USD_KHR_RATE',
            status: 'PUBLISHED',
            validFrom: { lte: startOfDay },
            OR: [{ validTo: null }, { validTo: { gt: startOfDay } }],
          },
          orderBy: [{ validFrom: 'desc' }, { version: 'desc' }],
        }),
        tx.statutoryParameterTable.findFirst({
          where: {
            tenantId,
            paramKey: 'NBC_USD_KHR_RATE',
            status: 'PUBLISHED',
            validFrom: { gt: startOfDay },
          },
          orderBy: { validFrom: 'asc' },
        }),
      ]);

      let nextVersion = 1;
      let supersedesId: string | null = null;
      const nextValidTo: Date | null = nextFutureRow
        ? nextFutureRow.validFrom
        : null;

      if (coveringRow) {
        nextVersion = coveringRow.version + 1;
        supersedesId = coveringRow.paramId;

        if (coveringRow.validFrom.getTime() === startOfDay.getTime()) {
          // Same effectiveDate re-published: retire prior row as SUPERSEDED without mutating valueJson
          await tx.statutoryParameterTable.update({
            where: { paramId: coveringRow.paramId },
            data: {
              status: 'SUPERSEDED',
              validTo: startOfDay,
            },
          });
        } else {
          // Earlier open-ended (or overlapping) row: close its [validFrom, startOfDay) window, preserving historical valueJson
          await tx.statutoryParameterTable.update({
            where: { paramId: coveringRow.paramId },
            data: {
              validTo: startOfDay,
            },
          });
        }
      }

      const payload: Prisma.InputJsonObject = {
        usdToKhr,
        source,
        effectiveDate,
      };

      const created = await tx.statutoryParameterTable.create({
        data: {
          tenantId,
          paramKey: 'NBC_USD_KHR_RATE',
          valueJson: payload,
          validFrom: startOfDay,
          validTo: nextValidTo,
          status: 'PUBLISHED',
          version: nextVersion,
          supersedesId,
        },
      });

      return {
        effectiveDate,
        usdToKhr,
        source,
        fetchedAt: created.createdAt,
      };
    }, tenantId);
  }
}
