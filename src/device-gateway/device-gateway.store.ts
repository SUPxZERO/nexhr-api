import { Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { assertNoPrototypePollution } from '../common/utils/prototype-pollution.util';
import { isValidUuid } from '../common/utils/uuid.util';
import type { TenantPrismaService } from '../core/prisma/tenant-prisma.service';
import {
  assertOutboundCommandAllowed,
  isValidEnrollId,
  parseIntOrUndefined,
  sanitizeProtocolString,
  type DeviceProtocolProfile,
  type OutboundDeviceCommand,
} from './protocol/device-protocol.interface';
import type {
  DeviceQuarantineInput,
  DeviceSecurityAuditInput,
  IDeviceGatewayStore,
  PendingDeviceCommand,
  ResolvedDeviceContext,
  SavedRawLogResult,
  SaveRawLogInput,
} from './device-gateway.types';

export const STALE_IN_FLIGHT_COMMAND_TIMEOUT_MS = 60_000;
export const MAX_DEVICE_COMMAND_ATTEMPTS = 5;

const SAFE_SERIAL_NUMBER_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const storeLogger = new Logger('PrismaDeviceGatewayStore');

function asPrismaTx(rawTx: unknown): Prisma.TransactionClient {
  return rawTx as Prisma.TransactionClient;
}

function assertStoreUuid(value: unknown, fieldName: string): string {
  if (!isValidUuid(value)) {
    throw new Error(`Invalid ${fieldName}: must be a canonical UUID`);
  }
  return value;
}

function normalizeProfile(
  raw: string | null | undefined,
): DeviceProtocolProfile {
  const upper = (raw ?? 'TIMMY_V1').trim().toUpperCase();
  if (upper === 'TIMMY_ALT') return 'TIMMY_ALT';
  if (upper === 'TM20') return 'TM20';
  return 'TIMMY_V1';
}

function mapPrismaCmdToOutbound(
  cmd: string,
  payloadRefJson: unknown,
): OutboundDeviceCommand {
  if (payloadRefJson !== undefined && payloadRefJson !== null) {
    assertNoPrototypePollution(payloadRefJson, 'device_command_payload');
  }
  const ref =
    payloadRefJson &&
    typeof payloadRefJson === 'object' &&
    !Array.isArray(payloadRefJson)
      ? (payloadRefJson as Record<string, unknown>)
      : {};
  const safeCmd = assertOutboundCommandAllowed(cmd);

  if (safeCmd === 'setuserinfo') {
    const enrollId = parseIntOrUndefined(ref.enrollId ?? ref.enrollid) ?? 0;
    const backupNum = parseIntOrUndefined(ref.backupNum ?? ref.backupnum);
    const admin = parseIntOrUndefined(ref.admin);
    return {
      cmd: 'setuserinfo',
      enrollId,
      name: typeof ref.name === 'string' ? ref.name : '',
      ...(backupNum !== undefined ? { backupNum } : {}),
      ...(admin !== undefined ? { admin } : {}),
      ...(typeof ref.record === 'string' ? { record: ref.record } : {}),
    };
  }
  if (safeCmd === 'deleteuser') {
    const enrollId = parseIntOrUndefined(ref.enrollId ?? ref.enrollid) ?? 0;
    const backupNum = parseIntOrUndefined(ref.backupNum ?? ref.backupnum);
    return {
      cmd: 'deleteuser',
      enrollId,
      backupNum: backupNum ?? 12,
    };
  }
  if (safeCmd === 'getuserinfo') {
    const enrollId = parseIntOrUndefined(ref.enrollId ?? ref.enrollid) ?? 0;
    const backupNum = parseIntOrUndefined(ref.backupNum ?? ref.backupnum);
    return {
      cmd: 'getuserinfo',
      enrollId,
      ...(backupNum !== undefined ? { backupNum } : {}),
    };
  }
  if (safeCmd === 'getuserlist') {
    return {
      cmd: 'getuserlist',
      stn: typeof ref.stn === 'boolean' ? ref.stn : true,
    };
  }
  if (safeCmd === 'getnewlog') {
    return {
      cmd: 'getnewlog',
      stn: typeof ref.stn === 'boolean' ? ref.stn : true,
    };
  }
  if (safeCmd === 'getalllog') {
    return {
      cmd: 'getalllog',
      stn: typeof ref.stn === 'boolean' ? ref.stn : true,
      ...(typeof ref.from === 'string' ? { from: ref.from } : {}),
      ...(typeof ref.to === 'string' ? { to: ref.to } : {}),
    };
  }
  return {
    cmd: 'settime',
    ...(typeof ref.cloudTime === 'string'
      ? { cloudTime: ref.cloudTime }
      : typeof ref.cloudtime === 'string'
        ? { cloudTime: ref.cloudtime }
        : {}),
  };
}

async function requeueStaleInFlightInTx(
  tx: Prisma.TransactionClient,
  tenantId: string,
  deviceId: string,
  now: Date,
): Promise<number> {
  // Commands that exceeded max attempts while stale in IN_FLIGHT transition to FAILED
  await tx.deviceCommandQueue.updateMany({
    where: {
      tenantId,
      deviceId,
      status: 'IN_FLIGHT',
      nextRetryAt: { lte: now },
      attempts: { gte: MAX_DEVICE_COMMAND_ATTEMPTS },
    },
    data: {
      status: 'FAILED',
      lastError: 'stale_in_flight_max_attempts_exceeded',
    },
  });

  // Requeue remaining stale IN_FLIGHT (> 60s lease expired) commands back to PENDING
  const requeued = await tx.deviceCommandQueue.updateMany({
    where: {
      tenantId,
      deviceId,
      status: 'IN_FLIGHT',
      nextRetryAt: { lte: now },
      attempts: { lt: MAX_DEVICE_COMMAND_ATTEMPTS },
    },
    data: {
      status: 'PENDING',
    },
  });

  return requeued.count;
}

async function appendGatewayWormAuditInTx(
  tx: Prisma.TransactionClient,
  input: {
    tenantId: string;
    deviceId?: string | null;
    action: string;
    summaryEn: string;
    beforeState: Record<string, unknown> | null;
    afterState: Record<string, unknown> | null;
  },
): Promise<void> {
  const membership = await tx.tenantMembership?.findFirst({
    where: { tenantId: input.tenantId },
    orderBy: { createdAt: 'asc' },
    select: { userId: true },
  });
  if (!membership?.userId || !isValidUuid(membership.userId)) {
    storeLogger.warn(
      `Skipping WORM audit DB insert for ${input.action} (tenant=${input.tenantId}): no tenant actor user found`,
    );
    return;
  }

  await tx.wormAuditLog?.create({
    data: {
      tenantId: input.tenantId,
      actorUserId: membership.userId,
      actorKind: 'SYSTEM',
      action: input.action.slice(0, 128),
      entityType: 'device_gateway',
      entityId: input.deviceId && isValidUuid(input.deviceId) ? input.deviceId : null,
      summaryEn: sanitizeProtocolString(input.summaryEn, 500) ?? input.action,
      beforeAfterJson: {
        before: input.beforeState,
        after: input.afterState,
      } as Prisma.InputJsonValue,
    },
  });
}

/**
 * Prisma-backed device gateway store enforcing RLS via TenantPrismaService.
 * Uses PostgreSQL `resolve_biometric_device_tenant(serial)` SECURITY DEFINER lookup
 * prior to entering tenant-scoped transactions, and strictly validates canonical
 * UUIDs (`isValidUuid`) on every tenant DB operation.
 */
export class PrismaDeviceGatewayStore implements IDeviceGatewayStore {
  constructor(private readonly prisma: TenantPrismaService) {}

  async pingDatabase(): Promise<boolean> {
    await this.prisma.$queryRaw`SELECT 1`;
    return true;
  }

  async resolveBiometricDeviceTenant(
    serialNumber: string,
  ): Promise<ResolvedDeviceContext | null> {
    const cleanSerial = serialNumber.trim();
    if (!SAFE_SERIAL_NUMBER_RE.test(cleanSerial)) {
      return null;
    }

    const rows = await this.prisma.$queryRaw<
      Array<{
        tenant_id: string;
        device_id: string;
        device_status: string | null;
        field_map_profile: string | null;
        hw_fingerprint: string | null;
        allowed_cidrs: string[] | null;
        is_active?: boolean | null;
      }>
    >`SELECT tenant_id, device_id, device_status, field_map_profile, hw_fingerprint, allowed_cidrs, is_active FROM resolve_biometric_device_tenant(${cleanSerial})`;

    const row = rows[0];
    if (!row) return null;
    if (!isValidUuid(row.tenant_id) || !isValidUuid(row.device_id)) {
      storeLogger.warn(
        `Refusing malformed device resolution result for serial="${cleanSerial}" (non-UUID tenant_id or device_id)`,
      );
      return null;
    }

    return {
      tenantId: row.tenant_id,
      deviceId: row.device_id,
      serialNumber: cleanSerial,
      deviceStatus: row.device_status,
      isActive: row.is_active !== false,
      fieldMapProfile: normalizeProfile(row.field_map_profile),
      hwFingerprint: row.hw_fingerprint,
      allowedCidrs: row.allowed_cidrs,
    };
  }

  async hasActiveEnrollment(
    tenantId: string,
    deviceId: string,
    enrollId: number,
  ): Promise<boolean> {
    assertStoreUuid(tenantId, 'tenantId');
    assertStoreUuid(deviceId, 'deviceId');
    if (!isValidEnrollId(enrollId, 9)) {
      return false;
    }

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const found = await tx.employeeDeviceEnrollment.findFirst({
        where: {
          tenantId,
          deviceId,
          enrollId,
          validTo: null,
        },
        select: { enrollmentId: true },
      });
      return found !== null;
    }, tenantId);
  }

  async saveRawLog(input: SaveRawLogInput): Promise<SavedRawLogResult> {
    assertStoreUuid(input.tenantId, 'tenantId');
    assertStoreUuid(input.deviceId, 'deviceId');
    assertNoPrototypePollution(input.rawPayload, 'rawPayload');

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const activeDevice = await tx.biometricDevice.findFirst({
        where: {
          tenantId: input.tenantId,
          deviceId: input.deviceId,
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
        select: { deviceId: true },
      });
      if (!activeDevice) {
        throw new Error(
          `Refusing to persist raw log: device "${input.deviceId}" is not active or is quarantined`,
        );
      }

      const existing = await tx.biometricRawLog.findFirst({
        where: {
          tenantId: input.tenantId,
          dedupKey: input.dedupKey,
        },
        select: { rawLogId: true, mapStatus: true },
      });
      if (existing) {
        return {
          rawLogId: existing.rawLogId,
          duplicate: true,
          mapStatus: String(existing.mapStatus),
        };
      }
      try {
        const created = await tx.biometricRawLog.create({
          data: {
            tenantId: input.tenantId,
            deviceId: input.deviceId,
            deviceSn: sanitizeProtocolString(input.deviceSn, 64) ?? '',
            enrollId: input.enrollId,
            deviceTime: input.deviceTime,
            verifyMode: input.verifyMode ?? null,
            inoutFlag: input.inoutFlag ?? null,
            logIndex:
              input.logIndex !== undefined &&
              input.logIndex !== null &&
              Number.isSafeInteger(input.logIndex) &&
              input.logIndex >= 0
                ? BigInt(input.logIndex)
                : null,
            dedupKey: input.dedupKey,
            rawPayload: input.rawPayload as Prisma.InputJsonValue,
            mapStatus: input.mapStatus,
          },
          select: { rawLogId: true, mapStatus: true },
        });
        return {
          rawLogId: created.rawLogId,
          duplicate: false,
          mapStatus: String(created.mapStatus),
        };
      } catch (err) {
        const code =
          err && typeof err === 'object' && 'code' in err
            ? (err as { code?: unknown }).code
            : undefined;
        if (code === 'P2002') {
          const dup = await tx.biometricRawLog.findFirst({
            where: {
              tenantId: input.tenantId,
              dedupKey: input.dedupKey,
            },
            select: { rawLogId: true, mapStatus: true },
          });
          if (dup) {
            return {
              rawLogId: dup.rawLogId,
              duplicate: true,
              mapStatus: String(dup.mapStatus),
            };
          }
        }
        throw err;
      }
    }, input.tenantId);
  }

  async requeueStaleInFlightCommands(
    tenantId: string,
    deviceId: string,
    asOf: Date = new Date(),
  ): Promise<number> {
    assertStoreUuid(tenantId, 'tenantId');
    assertStoreUuid(deviceId, 'deviceId');

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      return requeueStaleInFlightInTx(tx, tenantId, deviceId, asOf);
    }, tenantId);
  }

  async fetchPendingCommands(
    tenantId: string,
    deviceId: string,
  ): Promise<PendingDeviceCommand[]> {
    assertStoreUuid(tenantId, 'tenantId');
    assertStoreUuid(deviceId, 'deviceId');

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const activeDevice = await tx.biometricDevice.findFirst({
        where: {
          tenantId,
          deviceId,
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
        select: { deviceId: true },
      });
      if (!activeDevice) {
        return [];
      }

      const now = new Date();
      await requeueStaleInFlightInTx(tx, tenantId, deviceId, now);

      const rows = await tx.deviceCommandQueue.findMany({
        where: {
          tenantId,
          deviceId,
          status: 'PENDING',
          nextRetryAt: { lte: now },
        },
        orderBy: { createdAt: 'asc' },
        take: 20,
        select: {
          commandId: true,
          tenantId: true,
          deviceId: true,
          cmd: true,
          payloadRefJson: true,
        },
      });

      const validCommands: PendingDeviceCommand[] = [];
      const validIds: string[] = [];

      for (const row of rows) {
        try {
          const mapped = mapPrismaCmdToOutbound(
            String(row.cmd),
            row.payloadRefJson,
          );
          validCommands.push({
            commandId: row.commandId,
            tenantId: row.tenantId,
            deviceId: row.deviceId,
            command: mapped,
          });
          validIds.push(row.commandId);
        } catch (err) {
          const reason =
            sanitizeProtocolString(
              err instanceof Error ? err.message : String(err),
              1000,
            ) ?? 'blocked_outbound_command';
          await tx.deviceCommandQueue.updateMany({
            where: {
              tenantId,
              deviceId,
              commandId: row.commandId,
              status: 'PENDING',
            },
            data: {
              status: 'FAILED',
              ackedAt: now,
              lastError: reason,
            },
          });
        }
      }

      if (validIds.length > 0) {
        await tx.deviceCommandQueue.updateMany({
          where: {
            tenantId,
            deviceId,
            commandId: { in: validIds },
            status: 'PENDING',
          },
          data: {
            status: 'IN_FLIGHT',
            attempts: { increment: 1 },
            nextRetryAt: new Date(
              now.getTime() + STALE_IN_FLIGHT_COMMAND_TIMEOUT_MS,
            ),
          },
        });
      }

      return validCommands;
    }, tenantId);
  }

  async recordCommandAck(input: {
    tenantId: string;
    commandId: string;
    success: boolean;
    reason?: string;
    ackedAt: Date;
  }): Promise<void> {
    assertStoreUuid(input.tenantId, 'tenantId');
    assertStoreUuid(input.commandId, 'commandId');
    const cleanReason = sanitizeProtocolString(input.reason, 1000);

    await this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      await tx.deviceCommandQueue.updateMany({
        where: {
          commandId: input.commandId,
          tenantId: input.tenantId,
        },
        data: {
          status: input.success ? 'ACKED' : 'FAILED',
          ackedAt: input.ackedAt,
          lastError: input.success ? null : (cleanReason ?? 'device_rejected'),
        },
      });
    }, input.tenantId);
  }

  async recordHeartbeat(input: {
    tenantId: string;
    deviceId: string;
    remoteIp?: string;
    modelName?: string;
    firmwareVersion?: string;
  }): Promise<void> {
    assertStoreUuid(input.tenantId, 'tenantId');
    assertStoreUuid(input.deviceId, 'deviceId');

    const cleanIp = sanitizeProtocolString(input.remoteIp, 64);
    const cleanModel = sanitizeProtocolString(input.modelName, 64);
    const cleanFirmware = sanitizeProtocolString(input.firmwareVersion, 64);

    await this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      await tx.biometricDevice.updateMany({
        where: {
          deviceId: input.deviceId,
          tenantId: input.tenantId,
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
        data: {
          lastHeartbeatAt: new Date(),
          ...(cleanIp ? { lastSeenIp: cleanIp } : {}),
          ...(cleanModel ? { modelName: cleanModel } : {}),
          ...(cleanFirmware ? { firmwareVersion: cleanFirmware } : {}),
        },
      });
    }, input.tenantId);
  }

  async quarantineDevice(input: DeviceQuarantineInput): Promise<void> {
    assertStoreUuid(input.tenantId, 'tenantId');
    assertStoreUuid(input.deviceId, 'deviceId');
    const cleanReason =
      sanitizeProtocolString(input.reason, 300) ?? 'gateway_security_violation';
    const cleanSerial = sanitizeProtocolString(input.serialNumber, 64) ?? '';
    const cleanIp = sanitizeProtocolString(input.remoteIp, 64);

    await this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      await tx.biometricDevice.updateMany({
        where: {
          tenantId: input.tenantId,
          deviceId: input.deviceId,
        },
        data: {
          deviceStatus: 'QUARANTINED',
          isActive: false,
        },
      });

      await appendGatewayWormAuditInTx(tx, {
        tenantId: input.tenantId,
        deviceId: input.deviceId,
        action: 'BIOMETRIC_DEVICE_QUARANTINED_BY_GATEWAY',
        summaryEn: `Gateway quarantined device ${cleanSerial}: ${cleanReason}`,
        beforeState: {
          deviceId: input.deviceId,
          serialNumber: cleanSerial,
          deviceStatus: 'ACTIVE',
          isActive: true,
        },
        afterState: {
          deviceId: input.deviceId,
          serialNumber: cleanSerial,
          deviceStatus: 'QUARANTINED',
          isActive: false,
          reason: cleanReason,
          ...(cleanIp ? { remoteIp: cleanIp } : {}),
        },
      });
    }, input.tenantId);
  }

  async recordSecurityAudit(input: DeviceSecurityAuditInput): Promise<void> {
    assertStoreUuid(input.tenantId, 'tenantId');
    if (input.deviceId !== undefined && input.deviceId !== null) {
      assertStoreUuid(input.deviceId, 'deviceId');
    }
    assertNoPrototypePollution(input.details, 'security_audit_details');
    const cleanSerial = sanitizeProtocolString(input.serialNumber, 64) ?? '';

    await this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      await appendGatewayWormAuditInTx(tx, {
        tenantId: input.tenantId,
        deviceId: input.deviceId ?? null,
        action: input.action,
        summaryEn: input.summaryEn,
        beforeState: null,
        afterState: {
          serialNumber: cleanSerial,
          ...input.details,
        },
      });
    }, input.tenantId);
  }
}
