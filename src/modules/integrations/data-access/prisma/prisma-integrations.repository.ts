import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import {
  BiometricProtocol,
  DeviceCommandType,
  DeviceStatus,
  DeviceSyncMode,
  EnrollmentSyncState,
  OutboxStatus,
  Prisma,
  RawLogMapStatus,
} from '@prisma/client';
import Decimal from 'decimal.js';
import {
  decodeCursor,
  encodeCursor,
  type ListEnvelope,
} from '../../../../common/dto/list-query.dto';
import {
  unwrapUnitOfWork,
  type UnitOfWork,
} from '../../../../common/types/unit-of-work';
import {
  buildFacetBuckets,
  normalizeBilingualQuery,
  resolveSortField,
} from '../../../../common/utils/bilingual-search.util';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  HARD_MAX_EXPORT_ROWS,
} from '../../../../common/utils/csv-export.util';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActivateDeviceInUowInput,
  ActiveEmployeeDeviceEnrollmentRecord,
  BiometricDeviceRecord,
  BiometricDeviceReviewDetailsRecord,
  BiometricRawLogRecord,
  CachedNbcRateRecord,
  ConsumeTelegramLinkTokenInput,
  ConsumeTelegramLinkTokenResult,
  CreateBiometricDeviceInput,
  CreateEmployeeDeviceEnrollmentInput,
  DeliveryAttemptRecord,
  DeviceActiveEnrollmentRecord,
  DeviceCommandRecord,
  DeviceSoloOwnerOverrideEligibilityRecord,
  EmployeeDeviceEnrollmentRecord,
  ExportDeviceRawLogsQuery,
  ExportDevicesQuery,
  ExportTelegramOutboxQuery,
  IIntegrationsRepository,
  ListDeviceRawLogsQuery,
  ListDevicesQuery,
  ListTelegramOutboxQuery,
  LogDeliveryAttemptInput,
  PersistTelegramGroupConfigInput,
  QuarantineDeviceInUowInput,
  QueueDeviceCommandInput,
  TelegramCallbackWorkflowLookup,
  TelegramGroupConfigWithSecretRecord,
  TelegramLinkedUserRecord,
  TelegramOutboxRecord,
  TenantEmployeeLookupRecord,
  UpdateBiometricDeviceInput,
  UpsertDeviceEnrollmentItemInput,
  UpsertDeviceEnrollmentsBatchResult,
  UserTelegramLinkStatusRecord,
} from '../interfaces/integrations.repository.interface';

const DEVICE_SORT_ALLOWLIST: Record<
  string,
  'createdAt' | 'serialNumber' | 'modelName' | 'deviceStatus' | 'protocol' | 'isActive'
> = {
  createdAt: 'createdAt',
  serialNumber: 'serialNumber',
  modelName: 'modelName',
  deviceStatus: 'deviceStatus',
  protocol: 'protocol',
  isActive: 'isActive',
};

const DEVICE_STATUS_VALUES = new Set<string>(Object.values(DeviceStatus));

const RAW_LOG_SORT_ALLOWLIST: Record<
  string,
  'receivedAt' | 'deviceTime' | 'enrollId' | 'mapStatus' | 'deviceSn'
> = {
  receivedAt: 'receivedAt',
  deviceTime: 'deviceTime',
  enrollId: 'enrollId',
  mapStatus: 'mapStatus',
  deviceSn: 'deviceSn',
};

const RAW_LOG_STATUS_VALUES = new Set<string>(Object.values(RawLogMapStatus));

const OUTBOX_SORT_ALLOWLIST: Record<
  string,
  'createdAt' | 'updatedAt' | 'status' | 'messageType' | 'chatId' | 'retryCount'
> = {
  createdAt: 'createdAt',
  updatedAt: 'updatedAt',
  status: 'status',
  messageType: 'messageType',
  chatId: 'chatId',
  retryCount: 'retryCount',
};

const OUTBOX_STATUS_VALUES = new Set<string>(Object.values(OutboxStatus));

const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_POSITIVE_DECIMAL_REGEX = /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/;
const SAFE_CURSOR_ID_REGEX = /^[A-Za-z0-9._-]+$/;
const MAX_CURSOR_RAW_LENGTH = 512;
const MAX_CURSOR_ID_LENGTH = 128;
const MAX_OUTBOX_RETRY_COUNT = 100;
const MAX_LAST_ERROR_LENGTH = 1000;
const MIN_CALENDAR_YEAR = 1990;
const MAX_CALENDAR_YEAR = 2100;

function isValidCalendarDateStr(raw: string): boolean {
  const match = ISO_DATE_ONLY_REGEX.exec(raw);
  if (!match) return false;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (year < MIN_CALENDAR_YEAR || year > MAX_CALENDAR_YEAR) return false;
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

function isValidCursorId(id: unknown): id is string {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= MAX_CURSOR_ID_LENGTH &&
    SAFE_CURSOR_ID_REGEX.test(id)
  );
}

function isValidPositiveDecimalRate(raw: string): boolean {
  if (!STRICT_POSITIVE_DECIMAL_REGEX.test(raw)) return false;
  try {
    const dec = new Decimal(raw);
    return dec.isFinite() && dec.gt(0);
  } catch {
    return false;
  }
}

function resolveExportTake(maxRows?: number): number {
  const cap =
    maxRows !== undefined && Number.isInteger(maxRows) && maxRows >= 1
      ? Math.min(maxRows, HARD_MAX_EXPORT_ROWS)
      : DEFAULT_MAX_EXPORT_ROWS;
  return cap + 1;
}

function parseDateBound(
  raw: string | undefined,
  bound: 'start' | 'end',
): Date | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (ISO_DATE_ONLY_REGEX.test(trimmed)) {
    if (!isValidCalendarDateStr(trimmed)) return undefined;
    const iso = `${trimmed}T${bound === 'start' ? '00:00:00.000' : '23:59:59.999'}Z`;
    const parsed = new Date(iso);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function serializeCursorValue(value: unknown): string | number {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number' || typeof value === 'string') return value;
  return String(value ?? '');
}

function parseCursorValue(
  raw: unknown,
  kind: 'date' | 'number' | 'string',
): Date | number | string | null {
  if (kind === 'date') {
    if (typeof raw !== 'string') return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (kind === 'number') {
    const n = typeof raw === 'number' ? raw : Number(raw);
    return Number.isFinite(n) ? n : null;
  }
  return typeof raw === 'string' ? raw : null;
}

interface ResolveDeviceTenantRow {
  device_id: string;
  tenant_id: string;
  branch_id: string;
  protocol: string;
  device_status: string;
  hw_fingerprint: string | null;
  field_map_profile: string;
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

  async listDevices(
    tenantId: string,
    query?: ListDevicesQuery,
  ): Promise<BiometricDeviceRecord[]> {
    const q = normalizeBilingualQuery(query?.q);
    const status = query?.status?.trim().toUpperCase();
    const sortField = resolveSortField(
      query?.sortBy,
      DEVICE_SORT_ALLOWLIST,
      'createdAt',
    );
    const sortDir = query?.sortDir === 'asc' ? 'asc' : 'desc';
    const safeLimit =
      query?.limit !== undefined && Number.isFinite(query.limit)
        ? Math.min(Math.max(Math.trunc(query.limit), 1), 200)
        : undefined;

    const where: Prisma.BiometricDeviceWhereInput = { tenantId };
    if (status && DEVICE_STATUS_VALUES.has(status)) {
      where.deviceStatus = status as DeviceStatus;
    }
    if (q) {
      where.OR = [
        { serialNumber: { contains: q, mode: 'insensitive' } },
        { modelName: { contains: q, mode: 'insensitive' } },
        { firmwareVersion: { contains: q, mode: 'insensitive' } },
        { lastSeenIp: { contains: q, mode: 'insensitive' } },
      ];
    }

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const rows = await tx.biometricDevice.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { deviceId: sortDir }],
        ...(safeLimit !== undefined ? { take: safeLimit } : {}),
      });
      return rows.map(mapDevice);
    }, tenantId);
  }

  async exportDevices(
    tenantId: string,
    query?: ExportDevicesQuery,
  ): Promise<BiometricDeviceRecord[]> {
    const q = normalizeBilingualQuery(query?.q);
    const status = query?.status?.trim().toUpperCase();
    const sortField = resolveSortField(
      query?.sortBy,
      DEVICE_SORT_ALLOWLIST,
      'createdAt',
    );
    const sortDir = query?.sortDir === 'asc' ? 'asc' : 'desc';
    const take = resolveExportTake(query?.maxRows);

    const where: Prisma.BiometricDeviceWhereInput = { tenantId };
    if (status && DEVICE_STATUS_VALUES.has(status)) {
      where.deviceStatus = status as DeviceStatus;
    }
    if (q) {
      where.OR = [
        { serialNumber: { contains: q, mode: 'insensitive' } },
        { modelName: { contains: q, mode: 'insensitive' } },
        { firmwareVersion: { contains: q, mode: 'insensitive' } },
        { lastSeenIp: { contains: q, mode: 'insensitive' } },
      ];
    }

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const rows = await tx.biometricDevice.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { deviceId: sortDir }],
        take,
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

  async findDeviceCreatorUserId(
    tenantId: string,
    deviceId: string,
  ): Promise<string | null> {
    const SYSTEM_ZERO_UUID = '00000000-0000-0000-0000-000000000000';
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);

      const creationAudit = await tx.wormAuditLog.findFirst({
        where: {
          tenantId,
          entityId: deviceId,
          actorKind: 'HUMAN',
          action: {
            in: ['BIOMETRIC_DEVICE_CREATED', 'BIOMETRIC_DEVICE_REGISTERED'],
          },
        },
        orderBy: { createdAt: 'asc' },
        select: { actorUserId: true },
      });
      if (
        creationAudit?.actorUserId &&
        creationAudit.actorUserId !== SYSTEM_ZERO_UUID
      ) {
        return creationAudit.actorUserId;
      }

      const earliestHumanAudit = await tx.wormAuditLog.findFirst({
        where: {
          tenantId,
          entityId: deviceId,
          actorKind: 'HUMAN',
        },
        orderBy: { createdAt: 'asc' },
        select: { actorUserId: true },
      });
      if (
        earliestHumanAudit?.actorUserId &&
        earliestHumanAudit.actorUserId !== SYSTEM_ZERO_UUID
      ) {
        return earliestHumanAudit.actorUserId;
      }

      const workflow = await tx.approvalWorkflowInstance.findFirst({
        where: {
          tenantId,
          targetEntityId: deviceId,
          targetEntityType: {
            in: ['BiometricDevice', 'integrations.devices.approve'],
          },
        },
        orderBy: { createdAt: 'asc' },
        select: { requesterId: true },
      });
      if (workflow?.requesterId && workflow.requesterId !== SYSTEM_ZERO_UUID) {
        return workflow.requesterId;
      }

      return null;
    }, tenantId);
  }

  async getSoloOwnerOverrideEligibility(
    tenantId: string,
    userId: string,
  ): Promise<DeviceSoloOwnerOverrideEligibilityRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const rows = await tx.$queryRaw<
        Array<{
          is_active_system_default_owner: boolean;
          active_owner_count: number | bigint | string;
          mfa_enabled: boolean;
          totp_secret_enc: string | null;
        }>
      >`
        SELECT
          EXISTS (
            SELECT 1
              FROM tenant_memberships tm
              JOIN user_roles ur
                ON ur.tenant_id = tm.tenant_id
               AND ur.membership_id = tm.membership_id
              JOIN roles r
                ON r.tenant_id = ur.tenant_id
               AND r.role_id = ur.role_id
              JOIN user_accounts ua
                ON ua.user_id = tm.user_id
             WHERE tm.tenant_id = ${tenantId}::uuid
               AND tm.user_id = ${userId}::uuid
               AND tm.status = 'ACTIVE'
               AND ua.status = 'ACTIVE'
               AND r.is_system_default = true
               AND UPPER(BTRIM(r.role_name)) = 'OWNER'
          ) AS is_active_system_default_owner,
          (
            SELECT COUNT(DISTINCT tm2.user_id)::int
              FROM tenant_memberships tm2
              JOIN user_roles ur2
                ON ur2.tenant_id = tm2.tenant_id
               AND ur2.membership_id = tm2.membership_id
              JOIN roles r2
                ON r2.tenant_id = ur2.tenant_id
               AND r2.role_id = ur2.role_id
              JOIN user_accounts ua2
                ON ua2.user_id = tm2.user_id
             WHERE tm2.tenant_id = ${tenantId}::uuid
               AND tm2.status = 'ACTIVE'
               AND ua2.status = 'ACTIVE'
               AND UPPER(BTRIM(r2.role_name)) = 'OWNER'
          ) AS active_owner_count,
          COALESCE(
            (SELECT ua3.mfa_enabled FROM user_accounts ua3 WHERE ua3.user_id = ${userId}::uuid AND ua3.status = 'ACTIVE'),
            false
          ) AS mfa_enabled,
          (
            SELECT ua4.totp_secret_enc FROM user_accounts ua4 WHERE ua4.user_id = ${userId}::uuid AND ua4.status = 'ACTIVE'
          ) AS totp_secret_enc
      `;
      const row = rows[0];
      if (!row) {
        return null;
      }
      return {
        isActiveSystemDefaultOwner: Boolean(row.is_active_system_default_owner),
        activeOwnerCount: Number(row.active_owner_count ?? 0),
        mfaEnabled: Boolean(row.mfa_enabled),
        totpSecretEnc: row.totp_secret_enc ? String(row.totp_secret_enc) : null,
      };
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

    // Cross-tenant pre-auth resolution via SECURITY DEFINER SQL function (secret_hash omitted)
    const rows = await this.prisma.$queryRaw<ResolveDeviceTenantRow[]>`
      SELECT device_id, tenant_id, branch_id, protocol, device_status,
             hw_fingerprint, field_map_profile, allowed_cidrs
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
        data.branch = {
          connect: {
            tenantId_branchId: { tenantId, branchId: input.branchId },
          },
        };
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
        where: { deviceId, tenantId },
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
    query?: ListDeviceRawLogsQuery,
  ): Promise<ListEnvelope<BiometricRawLogRecord>> {
    const safeLimit = Math.min(Math.max(Math.trunc(query?.limit ?? 25), 1), 200);
    const q = normalizeBilingualQuery(query?.q);
    const status = query?.status?.trim().toUpperCase();
    const dateFrom = parseDateBound(query?.dateFrom, 'start');
    const dateTo = parseDateBound(query?.dateTo, 'end');
    const sortField = resolveSortField(
      query?.sortBy,
      RAW_LOG_SORT_ALLOWLIST,
      'receivedAt',
    );
    const sortDir = query?.sortDir === 'asc' ? 'asc' : 'desc';

    const baseWhere: Prisma.BiometricRawLogWhereInput = { tenantId, deviceId };
    if (dateFrom || dateTo) {
      baseWhere.receivedAt = {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo ? { lte: dateTo } : {}),
      };
    }
    if (q) {
      const orConditions: Prisma.BiometricRawLogWhereInput[] = [
        { deviceSn: { contains: q, mode: 'insensitive' } },
      ];
      if (/^\d+$/.test(q)) {
        const parsedEnrollId = Number.parseInt(q, 10);
        if (Number.isSafeInteger(parsedEnrollId) && parsedEnrollId <= 2147483647) {
          orConditions.push({ enrollId: parsedEnrollId });
        }
      }
      baseWhere.OR = orConditions;
    }

    const filterWhere: Prisma.BiometricRawLogWhereInput = {
      ...baseWhere,
      ...(status && RAW_LOG_STATUS_VALUES.has(status)
        ? { mapStatus: status as RawLogMapStatus }
        : {}),
    };

    const andConditions: Prisma.BiometricRawLogWhereInput[] = [filterWhere];
    const safeCursor =
      typeof query?.cursor === 'string' &&
      query.cursor.length <= MAX_CURSOR_RAW_LENGTH
        ? query.cursor
        : undefined;
    const decoded = decodeCursor<{ id?: string; v?: string | number; s?: string }>(
      safeCursor,
    );
    if (
      decoded &&
      isValidCursorId(decoded.id) &&
      (!decoded.s || decoded.s === sortField)
    ) {
      const kind =
        sortField === 'receivedAt' || sortField === 'deviceTime'
          ? 'date'
          : sortField === 'enrollId'
            ? 'number'
            : 'string';
      const cursorVal = parseCursorValue(decoded.v, kind);
      if (cursorVal !== null) {
        const op = sortDir === 'asc' ? 'gt' : 'lt';
        andConditions.push({
          OR: [
            { [sortField]: { [op]: cursorVal } },
            { [sortField]: cursorVal, rawLogId: { [op]: decoded.id } },
          ],
        });
      }
    }

    const where: Prisma.BiometricRawLogWhereInput =
      andConditions.length === 1 ? filterWhere : { AND: andConditions };

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const rows = await tx.biometricRawLog.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { rawLogId: sortDir }],
        take: safeLimit + 1,
      });

      const hasNextPage = rows.length > safeLimit;
      const pageRows = hasNextPage ? rows.slice(0, safeLimit) : rows;
      const last = pageRows[pageRows.length - 1];
      const nextCursor =
        hasNextPage && last
          ? encodeCursor({
              id: last.rawLogId,
              v: serializeCursorValue(last[sortField]),
              s: sortField,
            })
          : null;

      let facets: ListEnvelope<BiometricRawLogRecord>['facets'];
      if (query?.includeFacets) {
        const grouped = await tx.biometricRawLog.groupBy({
          by: ['mapStatus'],
          where: baseWhere,
          _count: { _all: true },
        });
        facets = {
          status: buildFacetBuckets(
            grouped.map((g) => ({
              value: String(g.mapStatus),
              count: g._count._all,
            })),
          ),
        };
      }

      return {
        items: pageRows.map((row) => ({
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
        })),
        pageInfo: {
          nextCursor,
          hasNextPage,
          limit: safeLimit,
        },
        ...(facets !== undefined ? { facets } : {}),
      };
    }, tenantId);
  }

  async exportDeviceRawLogs(
    tenantId: string,
    deviceId: string,
    query?: ExportDeviceRawLogsQuery,
  ): Promise<BiometricRawLogRecord[]> {
    const q = normalizeBilingualQuery(query?.q);
    const status = query?.status?.trim().toUpperCase();
    const dateFrom = parseDateBound(query?.dateFrom, 'start');
    const dateTo = parseDateBound(query?.dateTo, 'end');
    const sortField = resolveSortField(
      query?.sortBy,
      RAW_LOG_SORT_ALLOWLIST,
      'receivedAt',
    );
    const sortDir = query?.sortDir === 'asc' ? 'asc' : 'desc';
    const take = resolveExportTake(query?.maxRows);

    const where: Prisma.BiometricRawLogWhereInput = { tenantId, deviceId };
    if (dateFrom || dateTo) {
      where.receivedAt = {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo ? { lte: dateTo } : {}),
      };
    }
    if (status && RAW_LOG_STATUS_VALUES.has(status)) {
      where.mapStatus = status as RawLogMapStatus;
    }
    if (q) {
      const orConditions: Prisma.BiometricRawLogWhereInput[] = [
        { deviceSn: { contains: q, mode: 'insensitive' } },
      ];
      if (/^\d+$/.test(q)) {
        const parsedEnrollId = Number.parseInt(q, 10);
        if (
          Number.isSafeInteger(parsedEnrollId) &&
          parsedEnrollId <= 2147483647
        ) {
          orConditions.push({ enrollId: parsedEnrollId });
        }
      }
      where.OR = orConditions;
    }

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const rows = await tx.biometricRawLog.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { rawLogId: sortDir }],
        take,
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
          device: { tenantId, isActive: true },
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

  async listActiveEnrollmentsForDevice(
    tenantId: string,
    deviceId: string,
  ): Promise<DeviceActiveEnrollmentRecord[]> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      return tx.employeeDeviceEnrollment.findMany({
        where: {
          tenantId,
          deviceId,
          validTo: null,
        },
        select: {
          enrollmentId: true,
          tenantId: true,
          employeeId: true,
          deviceId: true,
          enrollId: true,
          syncSource: true,
          version: true,
          validFrom: true,
        },
      });
    }, tenantId);
  }

  async findEmployeeById(
    tenantId: string,
    employeeId: string,
  ): Promise<TenantEmployeeLookupRecord | null> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const row = await tx.employee.findFirst({
        where: { tenantId, employeeId },
        select: {
          employeeId: true,
          employeeCode: true,
          fullNameEn: true,
          fullNameKh: true,
          status: true,
        },
      });
      return row ?? null;
    }, tenantId);
  }

  async findEmployeesByCodes(
    tenantId: string,
    employeeCodes: string[],
  ): Promise<TenantEmployeeLookupRecord[]> {
    const cleaned = Array.from(
      new Set(employeeCodes.map((c) => c.trim()).filter(Boolean)),
    );
    if (cleaned.length === 0) {
      return [];
    }
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      return tx.employee.findMany({
        where: {
          tenantId,
          employeeCode: { in: cleaned },
        },
        select: {
          employeeId: true,
          employeeCode: true,
          fullNameEn: true,
          fullNameKh: true,
          status: true,
        },
      });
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

  /**
   * Atomically and idempotently upserts biometric device enrollments inside a tenant transaction,
   * preserving bi-temporal history (`validTo > validFrom`) and honoring GiST exclusion constraints.
   */
  async upsertDeviceEnrollmentsBatch(
    tenantId: string,
    deviceId: string,
    items: UpsertDeviceEnrollmentItemInput[],
  ): Promise<UpsertDeviceEnrollmentsBatchResult> {
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const activeRows = await tx.employeeDeviceEnrollment.findMany({
        where: { tenantId, deviceId, validTo: null },
        select: {
          enrollmentId: true,
          employeeId: true,
          enrollId: true,
          syncSource: true,
          version: true,
          validFrom: true,
        },
      });

      const byEmployeeId = new Map(activeRows.map((r) => [r.employeeId, r]));
      const byEnrollId = new Map(activeRows.map((r) => [r.enrollId, r]));

      let createdCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;

      for (const item of items) {
        const existingOwner = byEnrollId.get(item.enrollId);
        if (existingOwner && existingOwner.employeeId !== item.employeeId) {
          throw new ConflictException(
            `Device enrollId ${item.enrollId} is already assigned to another active employee on device ${deviceId}.`,
          );
        }

        const existingForEmp = byEmployeeId.get(item.employeeId);
        if (existingForEmp) {
          if (existingForEmp.enrollId === item.enrollId) {
            if (existingForEmp.syncSource === item.syncSource) {
              skippedCount += 1;
              continue;
            }
            const updated = await tx.employeeDeviceEnrollment.update({
              where: {
                enrollmentId: existingForEmp.enrollmentId,
                tenantId,
              },
              data: {
                syncSource: item.syncSource,
                syncState: EnrollmentSyncState.PENDING_PUSH,
                version: existingForEmp.version + 1,
              },
            });
            byEmployeeId.set(item.employeeId, {
              ...existingForEmp,
              syncSource: updated.syncSource,
              version: updated.version,
            });
            updatedCount += 1;
            continue;
          }

          // Close prior active enrollment cleanly (validTo > validFrom) before opening new enrollId row
          const closeAt = new Date(
            Math.max(Date.now(), existingForEmp.validFrom.getTime() + 1),
          );
          await tx.employeeDeviceEnrollment.update({
            where: {
              enrollmentId: existingForEmp.enrollmentId,
              tenantId,
            },
            data: {
              validTo: closeAt,
            },
          });
          byEnrollId.delete(existingForEmp.enrollId);

          const recreated = await tx.employeeDeviceEnrollment.create({
            data: {
              tenantId,
              employeeId: item.employeeId,
              deviceId,
              enrollId: item.enrollId,
              syncState: EnrollmentSyncState.PENDING_PUSH,
              syncSource: item.syncSource,
              version: existingForEmp.version + 1,
              validFrom: closeAt,
            },
          });
          const nextEntry = {
            enrollmentId: recreated.enrollmentId,
            employeeId: recreated.employeeId,
            enrollId: recreated.enrollId,
            syncSource: recreated.syncSource,
            version: recreated.version,
            validFrom: recreated.validFrom,
          };
          byEmployeeId.set(item.employeeId, nextEntry);
          byEnrollId.set(item.enrollId, nextEntry);
          updatedCount += 1;
          continue;
        }

        const created = await tx.employeeDeviceEnrollment.create({
          data: {
            tenantId,
            employeeId: item.employeeId,
            deviceId,
            enrollId: item.enrollId,
            syncState: EnrollmentSyncState.PENDING_PUSH,
            syncSource: item.syncSource,
          },
        });
        const newEntry = {
          enrollmentId: created.enrollmentId,
          employeeId: created.employeeId,
          enrollId: created.enrollId,
          syncSource: created.syncSource,
          version: created.version,
          validFrom: created.validFrom,
        };
        byEmployeeId.set(item.employeeId, newEntry);
        byEnrollId.set(item.enrollId, newEntry);
        createdCount += 1;
      }

      return { createdCount, updatedCount, skippedCount };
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
    query?: ListTelegramOutboxQuery,
  ): Promise<ListEnvelope<TelegramOutboxRecord>> {
    const safeLimit = Math.min(Math.max(Math.trunc(query?.limit ?? 25), 1), 200);
    const q = normalizeBilingualQuery(query?.q);
    const status = query?.status?.trim().toUpperCase();
    const dateFrom = parseDateBound(query?.dateFrom, 'start');
    const dateTo = parseDateBound(query?.dateTo, 'end');
    const sortField = resolveSortField(
      query?.sortBy,
      OUTBOX_SORT_ALLOWLIST,
      'createdAt',
    );
    const sortDir = query?.sortDir === 'asc' ? 'asc' : 'desc';

    const baseWhere: Prisma.TelegramOutboxWhereInput = { tenantId };
    if (dateFrom || dateTo) {
      baseWhere.createdAt = {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo ? { lte: dateTo } : {}),
      };
    }
    if (q) {
      baseWhere.OR = [
        { chatId: { contains: q, mode: 'insensitive' } },
        { messageType: { contains: q, mode: 'insensitive' } },
        { dedupeKey: { contains: q, mode: 'insensitive' } },
        { lastError: { contains: q, mode: 'insensitive' } },
      ];
    }

    const filterWhere: Prisma.TelegramOutboxWhereInput = {
      ...baseWhere,
      ...(status && OUTBOX_STATUS_VALUES.has(status)
        ? { status: status as OutboxStatus }
        : {}),
    };

    const andConditions: Prisma.TelegramOutboxWhereInput[] = [filterWhere];
    const safeCursor =
      typeof query?.cursor === 'string' &&
      query.cursor.length <= MAX_CURSOR_RAW_LENGTH
        ? query.cursor
        : undefined;
    const decoded = decodeCursor<{ id?: string; v?: string | number; s?: string }>(
      safeCursor,
    );
    if (
      decoded &&
      isValidCursorId(decoded.id) &&
      (!decoded.s || decoded.s === sortField)
    ) {
      const kind =
        sortField === 'createdAt' || sortField === 'updatedAt'
          ? 'date'
          : sortField === 'retryCount'
            ? 'number'
            : 'string';
      const cursorVal = parseCursorValue(decoded.v, kind);
      if (cursorVal !== null) {
        const op = sortDir === 'asc' ? 'gt' : 'lt';
        andConditions.push({
          OR: [
            { [sortField]: { [op]: cursorVal } },
            { [sortField]: cursorVal, outboxId: { [op]: decoded.id } },
          ],
        });
      }
    }

    const where: Prisma.TelegramOutboxWhereInput =
      andConditions.length === 1 ? filterWhere : { AND: andConditions };

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const rows = await tx.telegramOutbox.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { outboxId: sortDir }],
        take: safeLimit + 1,
      });

      const hasNextPage = rows.length > safeLimit;
      const pageRows = hasNextPage ? rows.slice(0, safeLimit) : rows;
      const last = pageRows[pageRows.length - 1];
      const nextCursor =
        hasNextPage && last
          ? encodeCursor({
              id: last.outboxId,
              v: serializeCursorValue(last[sortField]),
              s: sortField,
            })
          : null;

      let facets: ListEnvelope<TelegramOutboxRecord>['facets'];
      if (query?.includeFacets) {
        const grouped = await tx.telegramOutbox.groupBy({
          by: ['status'],
          where: baseWhere,
          _count: { _all: true },
        });
        facets = {
          status: buildFacetBuckets(
            grouped.map((g) => ({
              value: String(g.status),
              count: g._count._all,
            })),
          ),
        };
      }

      return {
        items: pageRows.map((row) => ({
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
        })),
        pageInfo: {
          nextCursor,
          hasNextPage,
          limit: safeLimit,
        },
        ...(facets !== undefined ? { facets } : {}),
      };
    }, tenantId);
  }

  async exportTelegramOutbox(
    tenantId: string,
    query?: ExportTelegramOutboxQuery,
  ): Promise<TelegramOutboxRecord[]> {
    const q = normalizeBilingualQuery(query?.q);
    const status = query?.status?.trim().toUpperCase();
    const dateFrom = parseDateBound(query?.dateFrom, 'start');
    const dateTo = parseDateBound(query?.dateTo, 'end');
    const sortField = resolveSortField(
      query?.sortBy,
      OUTBOX_SORT_ALLOWLIST,
      'createdAt',
    );
    const sortDir = query?.sortDir === 'asc' ? 'asc' : 'desc';
    const take = resolveExportTake(query?.maxRows);

    const where: Prisma.TelegramOutboxWhereInput = { tenantId };
    if (dateFrom || dateTo) {
      where.createdAt = {
        ...(dateFrom ? { gte: dateFrom } : {}),
        ...(dateTo ? { lte: dateTo } : {}),
      };
    }
    if (status && OUTBOX_STATUS_VALUES.has(status)) {
      where.status = status as OutboxStatus;
    }
    if (q) {
      where.OR = [
        { chatId: { contains: q, mode: 'insensitive' } },
        { messageType: { contains: q, mode: 'insensitive' } },
        { dedupeKey: { contains: q, mode: 'insensitive' } },
        { lastError: { contains: q, mode: 'insensitive' } },
      ];
    }

    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const rows = await tx.telegramOutbox.findMany({
        where,
        orderBy: [{ [sortField]: sortDir }, { outboxId: sortDir }],
        take,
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
      const retryCount = Math.min(
        Math.max(Math.trunc(input.retryCount ?? 0), 0),
        MAX_OUTBOX_RETRY_COUNT,
      );
      const lastError =
        input.lastError !== undefined && input.lastError !== null
          ? String(input.lastError).slice(0, MAX_LAST_ERROR_LENGTH)
          : null;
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
    const trimmedDate = String(effectiveDate ?? '').trim();
    if (!isValidCalendarDateStr(trimmedDate)) {
      return null;
    }
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const targetDate = new Date(`${trimmedDate}T00:00:00.000Z`);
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
          ? String(value.usdToKhr).trim()
          : '';
      if (!usdToKhr || !isValidPositiveDecimalRate(usdToKhr)) {
        return null;
      }
      const source =
        typeof value.source === 'string' ? value.source : 'NBC_DAILY_FX';
      return {
        effectiveDate: trimmedDate,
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
    const trimmedDate = String(effectiveDate ?? '').trim();
    if (!isValidCalendarDateStr(trimmedDate)) {
      throw new Error(
        `Invalid NBC FX effectiveDate "${trimmedDate}". Expected a real YYYY-MM-DD calendar date.`,
      );
    }
    const trimmedRate = String(usdToKhr ?? '').trim();
    if (!isValidPositiveDecimalRate(trimmedRate)) {
      throw new Error(
        `Invalid NBC FX usdToKhr "${trimmedRate}". Expected a positive finite decimal (up to 6 decimal places).`,
      );
    }
    return this.prisma.runInTenantTransaction(async (rawTx) => {
      const tx = asPrismaTx(rawTx);
      const startOfDay = new Date(`${trimmedDate}T00:00:00.000Z`);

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
            where: { paramId: coveringRow.paramId, tenantId },
            data: {
              status: 'SUPERSEDED',
              validTo: startOfDay,
            },
          });
        } else {
          // Earlier open-ended (or overlapping) row: close its [validFrom, startOfDay) window, preserving historical valueJson
          await tx.statutoryParameterTable.update({
            where: { paramId: coveringRow.paramId, tenantId },
            data: {
              validTo: startOfDay,
            },
          });
        }
      }

      const payload: Prisma.InputJsonObject = {
        usdToKhr: trimmedRate,
        source,
        effectiveDate: trimmedDate,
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
        effectiveDate: trimmedDate,
        usdToKhr: trimmedRate,
        source,
        fetchedAt: created.createdAt,
      };
    }, tenantId);
  }

  async findDeviceReviewDetailsInUow(
    uow: UnitOfWork,
    tenantId: string,
    deviceId: string,
  ): Promise<BiometricDeviceReviewDetailsRecord | null> {
    const tx = unwrapUnitOfWork<Prisma.TransactionClient>(uow, tenantId);
    const device = await tx.biometricDevice.findFirst({
      where: { tenantId, deviceId },
      include: {
        branch: { select: { branchName: true } },
      },
    });
    if (!device) {
      return null;
    }
    return {
      ...mapDevice(device),
      branchName: device.branch?.branchName ?? null,
    };
  }

  async activateDeviceInUow(
    uow: UnitOfWork,
    input: ActivateDeviceInUowInput,
  ): Promise<BiometricDeviceRecord> {
    const tx = unwrapUnitOfWork<Prisma.TransactionClient>(uow, input.tenantId);
    const existing = await tx.biometricDevice.findFirst({
      where: { tenantId: input.tenantId, deviceId: input.deviceId },
    });
    if (!existing) {
      throw new NotFoundException(
        `Biometric device "${input.deviceId}" not found.`,
      );
    }

    const updated = await tx.biometricDevice.update({
      where: {
        tenantId_deviceId: {
          tenantId: input.tenantId,
          deviceId: input.deviceId,
        },
      },
      data: {
        deviceStatus: DeviceStatus.ACTIVE,
        isActive: true,
      },
    });

    await tx.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        workflowId: input.workflowId,
        action: 'BIOMETRIC_DEVICE_APPROVED',
        entityType: 'BiometricDevice',
        entityId: input.deviceId,
        isStatutoryOverride: false,
        summaryEn: `Biometric device ${updated.serialNumber} approved and activated via workflow ${input.workflowId}.`,
        beforeAfterJson: {
          before: {
            deviceStatus: String(existing.deviceStatus),
            isActive: existing.isActive,
          },
          after: {
            deviceStatus: String(updated.deviceStatus),
            isActive: updated.isActive,
            soloOwnerOverride: input.soloOwnerOverride === true,
            comment: input.comment ?? null,
          },
        } as Prisma.InputJsonValue,
      },
    });

    return mapDevice(updated);
  }

  async quarantineDeviceInUow(
    uow: UnitOfWork,
    input: QuarantineDeviceInUowInput,
  ): Promise<BiometricDeviceRecord> {
    const tx = unwrapUnitOfWork<Prisma.TransactionClient>(uow, input.tenantId);
    const existing = await tx.biometricDevice.findFirst({
      where: { tenantId: input.tenantId, deviceId: input.deviceId },
    });
    if (!existing) {
      throw new NotFoundException(
        `Biometric device "${input.deviceId}" not found.`,
      );
    }

    const updated = await tx.biometricDevice.update({
      where: {
        tenantId_deviceId: {
          tenantId: input.tenantId,
          deviceId: input.deviceId,
        },
      },
      data: {
        deviceStatus: DeviceStatus.QUARANTINED,
        isActive: false,
      },
    });

    await tx.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        workflowId: input.workflowId,
        action: 'BIOMETRIC_DEVICE_QUARANTINED',
        entityType: 'BiometricDevice',
        entityId: input.deviceId,
        isStatutoryOverride: false,
        summaryEn: `Biometric device ${updated.serialNumber} quarantined via approval rejection (${input.reason ?? 'no reason provided'}).`,
        beforeAfterJson: {
          before: {
            deviceStatus: String(existing.deviceStatus),
            isActive: existing.isActive,
          },
          after: {
            deviceStatus: String(updated.deviceStatus),
            isActive: updated.isActive,
            reason: input.reason ?? null,
          },
        } as Prisma.InputJsonValue,
      },
    });

    return mapDevice(updated);
  }

  async saveUserTelegramLinkToken(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void> {
    await this.prisma.userAccount.update({
      where: { userId },
      data: {
        telegramLinkTokenHash: tokenHash,
        telegramLinkExpiresAt: expiresAt,
      },
    });
  }

  async getUserTelegramLinkStatus(
    userId: string,
  ): Promise<UserTelegramLinkStatusRecord | null> {
    const row = await this.prisma.userAccount.findUnique({
      where: { userId },
      select: {
        userId: true,
        telegramChatId: true,
        telegramUsername: true,
        status: true,
      },
    });
    if (!row) {
      return null;
    }
    return {
      userId: row.userId,
      telegramChatId: row.telegramChatId,
      telegramUsername: row.telegramUsername,
      status: row.status,
    };
  }

  async unlinkUserTelegram(
    userId: string,
    tenantId: string,
  ): Promise<{ unlinked: boolean; previousChatId: string | null }> {
    const existing = await this.prisma.userAccount.findUnique({
      where: { userId },
      select: { telegramChatId: true, telegramUsername: true },
    });
    const hadLink = Boolean(existing?.telegramChatId);

    await this.prisma.userAccount.update({
      where: { userId },
      data: {
        telegramChatId: null,
        telegramUsername: null,
        telegramLinkTokenHash: null,
        telegramLinkExpiresAt: null,
      },
    });

    if (hadLink) {
      await this.prisma.runInTenantTransaction(async (rawTx) => {
        const tx = asPrismaTx(rawTx);
        await tx.wormAuditLog.create({
          data: {
            tenantId,
            actorUserId: userId,
            actorKind: 'HUMAN',
            action: 'TELEGRAM_SELF_UNLINKED',
            entityType: 'UserAccount',
            entityId: userId,
            isStatutoryOverride: false,
            summaryEn: 'User unlinked their personal Telegram account from NEXHR.',
            beforeAfterJson: {
              before: { linked: true, telegramUsername: existing?.telegramUsername ?? null },
              after: { linked: false, telegramUsername: null },
            } as Prisma.InputJsonValue,
          },
        });
      }, tenantId);
    }

    return {
      unlinked: hadLink,
      previousChatId: existing?.telegramChatId ?? null,
    };
  }

  async consumeUserTelegramLinkToken(
    input: ConsumeTelegramLinkTokenInput,
  ): Promise<ConsumeTelegramLinkTokenResult> {
    const candidate = await this.prisma.userAccount.findFirst({
      where: {
        telegramLinkTokenHash: input.tokenHash,
        telegramLinkExpiresAt: { gt: input.now },
        status: 'ACTIVE',
      },
      select: {
        userId: true,
        memberships: {
          where: { status: 'ACTIVE' },
          select: { tenantId: true },
          take: 1,
        },
      },
    });

    if (!candidate) {
      return { status: 'INVALID_OR_EXPIRED' };
    }

    const existingOwner = await this.prisma.userAccount.findUnique({
      where: { telegramChatId: input.chatId },
      select: { userId: true },
    });
    if (existingOwner && existingOwner.userId !== candidate.userId) {
      return { status: 'CHAT_ALREADY_LINKED' };
    }

    const updated = await this.prisma.userAccount.updateMany({
      where: {
        userId: candidate.userId,
        telegramLinkTokenHash: input.tokenHash,
        telegramLinkExpiresAt: { gt: input.now },
      },
      data: {
        telegramChatId: input.chatId,
        telegramUsername: input.username,
        telegramLinkTokenHash: null,
        telegramLinkExpiresAt: null,
      },
    });

    if (updated.count === 0) {
      return { status: 'INVALID_OR_EXPIRED' };
    }

    const primaryTenantId = candidate.memberships[0]?.tenantId;
    if (primaryTenantId) {
      try {
        await this.prisma.runInTenantTransaction(async (rawTx) => {
          const tx = asPrismaTx(rawTx);
          await tx.wormAuditLog.create({
            data: {
              tenantId: primaryTenantId,
              actorUserId: candidate.userId,
              actorKind: 'HUMAN',
              action: 'TELEGRAM_SELF_LINKED',
              entityType: 'UserAccount',
              entityId: candidate.userId,
              isStatutoryOverride: false,
              summaryEn: 'User linked their personal Telegram account via QR deep link.',
              beforeAfterJson: {
                linked: true,
                telegramUsername: input.username,
              } as Prisma.InputJsonValue,
            },
          });
        }, primaryTenantId);
      } catch {
        // Non-blocking audit fallback if tenant context is unavailable
      }
    }

    return {
      status: 'LINKED',
      userId: candidate.userId,
      telegramUsername: input.username,
    };
  }

  async findUserByTelegramChatId(
    chatId: string,
  ): Promise<TelegramLinkedUserRecord | null> {
    const row = await this.prisma.userAccount.findUnique({
      where: { telegramChatId: chatId },
      select: {
        userId: true,
        status: true,
        telegramChatId: true,
        telegramUsername: true,
        memberships: {
          where: { status: 'ACTIVE' },
          select: { tenantId: true },
        },
      },
    });
    if (!row || !row.telegramChatId) {
      return null;
    }
    return {
      userId: row.userId,
      status: row.status,
      telegramChatId: row.telegramChatId,
      telegramUsername: row.telegramUsername,
      activeTenantIds: row.memberships.map((m) => m.tenantId),
    };
  }

  async findWorkflowTenantForTelegramCallback(
    workflowId: string,
    candidateTenantIds: string[],
  ): Promise<TelegramCallbackWorkflowLookup | null> {
    const uniqueTenants = Array.from(
      new Set(candidateTenantIds.map((t) => t.trim()).filter(Boolean)),
    );
    for (const tenantId of uniqueTenants) {
      const found = await this.prisma.runInTenantTransaction(async (rawTx) => {
        const tx = asPrismaTx(rawTx);
        const wf = await tx.approvalWorkflowInstance.findFirst({
          where: { tenantId, workflowId },
          select: {
            tenantId: true,
            workflowId: true,
            actionKey: true,
            targetEntityType: true,
            targetEntityId: true,
            targetVersion: true,
            decision: true,
            approvalPolicy: {
              select: {
                actionKey: true,
                allowTelegramTap: true,
                requireStepUpMfa: true,
              },
            },
          },
        });
        if (!wf) {
          return null;
        }
        return {
          tenantId: wf.tenantId,
          workflowId: wf.workflowId,
          actionKey: wf.actionKey ?? wf.approvalPolicy?.actionKey ?? null,
          targetEntityType: wf.targetEntityType,
          targetEntityId: wf.targetEntityId,
          targetVersion: wf.targetVersion,
          decision: String(wf.decision),
          allowTelegramTap: wf.approvalPolicy?.allowTelegramTap === true,
          requireStepUpMfa: wf.approvalPolicy?.requireStepUpMfa === true,
        };
      }, tenantId);

      if (found) {
        return found;
      }
    }
    return null;
  }
}
