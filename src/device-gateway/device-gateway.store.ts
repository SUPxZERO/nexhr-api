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

function normalizeProfile(raw: string | null | undefined): DeviceProtocolProfile {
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
    payloadRefJson && typeof payloadRefJson === 'object'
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

/**
 * Prisma-backed device gateway store enforcing RLS via TenantPrismaService.
 * Uses PostgreSQL `resolve_biometric_device_tenant(serial)` SECURITY DEFINER lookup
 * prior to entering tenant-scoped transactions.
 */
export class PrismaDeviceGatewayStore implements IDeviceGatewayStore {
  constructor(private readonly prisma: TenantPrismaService) {}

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
      const tx = rawTx as {
        employeeDeviceEnrollment: {
          findFirst: (args: unknown) => Promise<{ enrollmentId: string } | null>;
        };
      };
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
      const tx = rawTx as {
        biometricRawLog: {
          findFirst: (args: unknown) => Promise<{ rawLogId: string } | null>;
          create: (args: unknown) => Promise<{ rawLogId: string }>;
        };
      };
      const existing = await tx.biometricRawLog.findFirst({
        where: {
          tenantId: input.tenantId,
          dedupKey: input.dedupKey,
        },
        select: { rawLogId: true },
      });
      if (existing) {
        return { rawLogId: existing.rawLogId, duplicate: true };
      }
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
            input.logIndex !== undefined && input.logIndex !== null
              ? BigInt(input.logIndex)
              : null,
          dedupKey: input.dedupKey,
          rawPayload: input.rawPayload,
          mapStatus: input.mapStatus,
        },
        select: { rawLogId: true },
      });
      return { rawLogId: created.rawLogId, duplicate: false };
    }, input.tenantId);
  }

  async fetchPendingCommands(
    tenantId: string,
    deviceId: string,
  ): Promise<PendingDeviceCommand[]> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as {
        deviceCommandQueue: {
          findMany: (args: unknown) => Promise<
            Array<{
              commandId: string;
              tenantId: string;
              deviceId: string;
              cmd: string;
              payloadRefJson: unknown;
            }>
          >;
          updateMany: (args: unknown) => Promise<unknown>;
        };
      };
      const rows = await tx.deviceCommandQueue.findMany({
        where: {
          tenantId,
          deviceId,
          status: 'PENDING',
          nextRetryAt: { lte: new Date() },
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
            commandId: { in: rows.map((r) => r.commandId) },
            status: 'PENDING',
          },
          data: {
            status: 'IN_FLIGHT',
            attempts: { increment: 1 },
          },
        });
      }
      return rows.map((row) => ({
        commandId: row.commandId,
        tenantId: row.tenantId,
        deviceId: row.deviceId,
        command: mapPrismaCmdToOutbound(row.cmd, row.payloadRefJson),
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
      const tx = rawTx as {
        deviceCommandQueue: {
          update: (args: unknown) => Promise<unknown>;
        };
      };
      await tx.deviceCommandQueue.update({
        where: { commandId: input.commandId },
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
      const tx = rawTx as {
        biometricDevice: {
          update: (args: unknown) => Promise<unknown>;
        };
      };
      await tx.biometricDevice.update({
        where: { deviceId: input.deviceId },
        data: {
          lastHeartbeatAt: new Date(),
          ...(input.remoteIp ? { lastSeenIp: input.remoteIp } : {}),
          ...(input.modelName ? { modelName: input.modelName } : {}),
          ...(input.firmwareVersion ? { firmwareVersion: input.firmwareVersion } : {}),
        },
      });
    }, input.tenantId);
  }
}
