import type { Prisma } from '@prisma/client';
import type { TenantPrismaService } from '../core/prisma/tenant-prisma.service';
import type {
  DeviceProtocolProfile,
  OutboundDeviceCommand,
} from './protocol/device-protocol.interface';
import type {
  IDeviceGatewayStore,
  PendingDeviceCommand,
  ResolvedDeviceContext,
  SavedRawLogResult,
  SaveRawLogInput,
} from './device-gateway.types';

export const STALE_IN_FLIGHT_COMMAND_TIMEOUT_MS = 60_000;
export const MAX_DEVICE_COMMAND_ATTEMPTS = 5;

function asPrismaTx(rawTx: unknown): Prisma.TransactionClient {
  return rawTx as Prisma.TransactionClient;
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
  const ref =
    payloadRefJson &&
    typeof payloadRefJson === 'object' &&
    !Array.isArray(payloadRefJson)
      ? (payloadRefJson as Record<string, unknown>)
      : {};
  const normalized = cmd.trim().toLowerCase();

  if (normalized === 'set_user_info' || normalized === 'setuserinfo') {
    return {
      cmd: 'setuserinfo',
      enrollId: Number(ref.enrollId ?? ref.enrollid ?? 0),
      name: String(ref.name ?? ''),
      backupNum: ref.backupNum !== undefined ? Number(ref.backupNum) : 50,
      admin: ref.admin !== undefined ? Number(ref.admin) : 0,
      ...(typeof ref.record === 'string' ? { record: ref.record } : {}),
    };
  }
  if (normalized === 'delete_user' || normalized === 'deleteuser') {
    return {
      cmd: 'deleteuser',
      enrollId: Number(ref.enrollId ?? ref.enrollid ?? 0),
      backupNum: ref.backupNum !== undefined ? Number(ref.backupNum) : 12,
    };
  }

  return {
    cmd: normalized,
    ...ref,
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

/**
 * Prisma-backed device gateway store enforcing RLS via TenantPrismaService.
 * Uses PostgreSQL `resolve_biometric_device_tenant(serial)` SECURITY DEFINER lookup
 * prior to entering tenant-scoped transactions.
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
    const rows = await this.prisma.$queryRaw<
      Array<{
        tenant_id: string;
        device_id: string;
        device_status: string | null;
        field_map_profile: string | null;
        hw_fingerprint: string | null;
        allowed_cidrs: string[] | null;
      }>
    >`SELECT tenant_id, device_id, device_status, field_map_profile, hw_fingerprint, allowed_cidrs FROM resolve_biometric_device_tenant(${serialNumber})`;

    const row = rows[0];
    if (!row) return null;

    return {
      tenantId: row.tenant_id,
      deviceId: row.device_id,
      serialNumber,
      deviceStatus: row.device_status,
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
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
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
            deviceSn: input.deviceSn,
            enrollId: input.enrollId,
            deviceTime: input.deviceTime,
            verifyMode: input.verifyMode ?? null,
            inoutFlag: input.inoutFlag ?? null,
            logIndex:
              input.logIndex !== undefined &&
              input.logIndex !== null &&
              Number.isSafeInteger(input.logIndex)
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
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      return requeueStaleInFlightInTx(tx, tenantId, deviceId, asOf);
    }, tenantId);
  }

  async fetchPendingCommands(
    tenantId: string,
    deviceId: string,
  ): Promise<PendingDeviceCommand[]> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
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
      if (rows.length > 0) {
        await tx.deviceCommandQueue.updateMany({
          where: {
            tenantId,
            deviceId,
            commandId: { in: rows.map((r) => r.commandId) },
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
      return rows.map((row) => ({
        commandId: row.commandId,
        tenantId: row.tenantId,
        deviceId: row.deviceId,
        command: mapPrismaCmdToOutbound(String(row.cmd), row.payloadRefJson),
      }));
    }, tenantId);
  }

  async recordCommandAck(input: {
    tenantId: string;
    commandId: string;
    success: boolean;
    reason?: string;
    ackedAt: Date;
  }): Promise<void> {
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
          lastError: input.success ? null : (input.reason ?? 'device_rejected'),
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
    await this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      await tx.biometricDevice.updateMany({
        where: {
          deviceId: input.deviceId,
          tenantId: input.tenantId,
        },
        data: {
          lastHeartbeatAt: new Date(),
          ...(input.remoteIp ? { lastSeenIp: input.remoteIp } : {}),
          ...(input.modelName ? { modelName: input.modelName } : {}),
          ...(input.firmwareVersion
            ? { firmwareVersion: input.firmwareVersion }
            : {}),
        },
      });
    }, input.tenantId);
  }
}
