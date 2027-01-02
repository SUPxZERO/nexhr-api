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
import { authenticator } from 'otplib';
import {
  buildBulkActionResponse,
  type BulkActionResponseDto,
  type BulkItemResultDto,
  BulkItemStatus,
  MAX_BULK_ITEMS,
} from '../../../common/dto/bulk-action.dto';
import type { ListEnvelope } from '../../../common/dto/list-query.dto';
import {
  buildUtf8BomCsv,
  DEFAULT_MAX_EXPORT_ROWS,
} from '../../../common/utils/csv-export.util';
import {
  buildStyledExcelWorkbook,
  buildTwoSheetTemplateWorkbook,
  DEFAULT_MAX_XLSX_UPLOAD_BYTES,
  parseSpreadsheetUpload,
  type ExcelColumnDef,
  type TemplateColumnSpec,
} from '../../../common/utils/excel-workbook.util';
import { assertNoPrototypePollution } from '../../../common/utils/prototype-pollution.util';
import { assertUuidArray, isValidUuid } from '../../../common/utils/uuid.util';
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
  type ExportDeviceRawLogsQuery,
  type ExportDevicesQuery,
  type ExportTelegramOutboxQuery,
  type IIntegrationsRepository,
  type ListDeviceRawLogsQuery,
  type ListDevicesQuery,
  type ListTelegramOutboxQuery,
  type LogDeliveryAttemptInput,
  type TelegramGroupConfigRecord,
  type TelegramOutboxRecord,
  type UpdateBiometricDeviceInput,
  type UpsertDeviceEnrollmentItemInput,
  type UpsertTelegramGroupConfigInput,
} from '../data-access/interfaces/integrations.repository.interface';
import {
  BLOCKED_FACTORY_WIPE_COMMANDS,
  BiometricProtocolAdapterService,
  MAX_ENROLL_ID,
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
import {
  TELEGRAM_MAX_BOT_TOKEN_LENGTH,
  TelegramBotReportingService,
} from './sub-modules/telegram-bot-reporting.service';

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

export interface RecruitmentCandidateConvertedEvent {
  tenantId: string;
  applicationId: string;
  jobId: string;
  employeeId: string;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh?: string | null;
  branchId: string;
  departmentId?: string | null;
  contractId?: string | null;
  contractType?: string | null;
  defaultRoleId?: string | null;
  actorUserId?: string;
}

export interface OnboardingDeviceQueueResult {
  employeeId: string;
  branchId: string;
  enrolledDevices: number;
  queuedCommands: number;
  commands: DeviceCommandRecord[];
  errors: string[];
}

export interface TelegramTestDispatchResult extends DeliveryAttemptRecord {
  dispatched: boolean;
}

export type BulkDeviceActionValue = 'APPROVE' | 'QUARANTINE' | 'SYNC_TIME';

export type BiometricEnrollmentMethodValue =
  | 'FACE'
  | 'FINGERPRINT'
  | 'CARD'
  | 'PIN'
  | 'PALM';

export const ALLOWED_BIOMETRIC_METHODS = new Set<string>([
  'FACE',
  'FINGERPRINT',
  'CARD',
  'PIN',
  'PALM',
]);

export const MAX_ENROLLMENT_CSV_BYTES = 1_000_000;
export const MAX_ENROLLMENT_CSV_ROWS = 2_000;
const ENROLLMENT_CSV_REQUIRED_HEADERS = [
  'employeeCode',
  'deviceUserId',
  'biometricMethod',
] as const;

const DEVICES_EXPORT_HEADERS = [
  'deviceId',
  'branchId',
  'serialNumber',
  'modelName',
  'protocol',
  'deviceStatus',
  'syncMode',
  'fieldMapProfile',
  'hwFingerprintPinned',
  'allowedCidrs',
  'firmwareVersion',
  'lastSeenIp',
  'lastHeartbeatAt',
  'isActive',
] as const;

const RAW_LOGS_EXPORT_HEADERS = [
  'rawLogId',
  'deviceId',
  'deviceSn',
  'enrollId',
  'deviceTime',
  'verifyMode',
  'inoutFlag',
  'clockSuspect',
  'mapStatus',
  'receivedAt',
] as const;

const TELEGRAM_OUTBOX_EXPORT_HEADERS = [
  'outboxId',
  'chatId',
  'messageType',
  'status',
  'retryCount',
  'dedupeKey',
  'messagePreview',
  'lastError',
  'createdAt',
  'updatedAt',
] as const;

const DEVICES_EXPORT_XLSX_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'deviceId', header: 'Device ID', type: 'text' },
  { key: 'branchId', header: 'Branch ID', type: 'text' },
  { key: 'serialNumber', header: 'Serial Number', type: 'text' },
  { key: 'modelName', header: 'Model', type: 'text' },
  { key: 'protocol', header: 'Protocol', type: 'text', align: 'center' },
  { key: 'deviceStatus', header: 'Status', type: 'text', align: 'center' },
  { key: 'syncMode', header: 'Sync Mode', type: 'text', align: 'center' },
  { key: 'fieldMapProfile', header: 'Field Map Profile', type: 'text', align: 'center' },
  {
    key: 'hwFingerprintPinned',
    header: 'HW Fingerprint Pinned',
    type: 'text',
    align: 'center',
  },
  { key: 'allowedCidrs', header: 'Allowed CIDRs', type: 'text' },
  { key: 'firmwareVersion', header: 'Firmware Version', type: 'text' },
  { key: 'lastSeenIp', header: 'Last Seen IP', type: 'text' },
  { key: 'lastHeartbeatAt', header: 'Last Heartbeat', type: 'datetime' },
  { key: 'isActive', header: 'Active', type: 'text', align: 'center' },
];

const RAW_LOGS_EXPORT_XLSX_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'rawLogId', header: 'Raw Log ID', type: 'text' },
  { key: 'deviceId', header: 'Device ID', type: 'text' },
  { key: 'deviceSn', header: 'Device Serial', type: 'text' },
  { key: 'enrollId', header: 'Enroll ID', type: 'integer' },
  { key: 'deviceTime', header: 'Device Time', type: 'datetime' },
  { key: 'verifyMode', header: 'Verify Mode', type: 'integer' },
  { key: 'inoutFlag', header: 'In/Out Flag', type: 'integer' },
  { key: 'clockSuspect', header: 'Clock Suspect', type: 'text', align: 'center' },
  { key: 'mapStatus', header: 'Map Status', type: 'text', align: 'center' },
  { key: 'receivedAt', header: 'Received At', type: 'datetime' },
];

const TELEGRAM_OUTBOX_EXPORT_XLSX_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'outboxId', header: 'Outbox ID', type: 'text' },
  { key: 'chatId', header: 'Chat ID', type: 'text' },
  { key: 'messageType', header: 'Message Type', type: 'text' },
  { key: 'status', header: 'Delivery Status', type: 'text', align: 'center' },
  { key: 'retryCount', header: 'Retry Count', type: 'integer' },
  { key: 'dedupeKey', header: 'Dedupe Key (Redacted)', type: 'text' },
  { key: 'messagePreview', header: 'Message Preview (Redacted)', type: 'text' },
  { key: 'lastError', header: 'Last Error (Redacted)', type: 'text' },
  { key: 'createdAt', header: 'Created At', type: 'datetime' },
  { key: 'updatedAt', header: 'Updated At', type: 'datetime' },
];

const ENROLLMENT_TEMPLATE_COLUMNS: readonly TemplateColumnSpec[] = [
  {
    key: 'employeeCode',
    header: 'employeeCode',
    type: 'text',
    required: true,
    formatHint: 'Active employee code (<= 64 chars)',
    descriptionEn:
      'Existing active NEXHR employee code in this tenant (terminated employees are rejected).',
    descriptionKh:
      'លេខកូដបុគ្គលិកសកម្មដែលមានស្រាប់នៅក្នុងក្រុមហ៊ុន (មិនអនុញ្ញាតបុគ្គលិកដែលឈប់ធ្វើការទេ)។',
    example: 'EMP-001',
  },
  {
    key: 'deviceUserId',
    header: 'deviceUserId',
    type: 'integer',
    required: true,
    formatHint: 'Unique positive integer (1..999999999)',
    descriptionEn:
      'Unique numeric enroll ID assigned to this employee on the biometric terminal (Timmy TM-AI06F / TM20).',
    descriptionKh:
      'លេខសម្គាល់អ្នកប្រើប្រាស់លើម៉ាស៊ីនស្កេនជីវមាត្រ (ចំនួនគត់វិជ្ជមានពី ១ ដល់ ៩៩៩៩៩៩៩៩៩ មិនជាន់គ្នា)។',
    example: 101,
  },
  {
    key: 'biometricMethod',
    header: 'biometricMethod',
    type: 'text',
    align: 'center',
    required: true,
    formatHint: 'Dropdown enum',
    allowedValues: ['FACE', 'FINGERPRINT', 'CARD', 'PIN', 'PALM'],
    descriptionEn:
      'Primary biometric verification method enrolled on the factory terminal (FACE, FINGERPRINT, CARD, PIN, or PALM).',
    descriptionKh:
      'វិធីសាស្ត្រផ្ទៀងផ្ទាត់ជីវមាត្រលើម៉ាស៊ីនរោងចក្រ (FACE, FINGERPRINT, CARD, PIN, ឬ PALM)។',
    example: 'FACE',
  },
];

export interface DeviceEnrollmentImportRowPreview {
  rowNumber: number;
  lineNumber: number;
  employeeCode: string;
  resolvedEmployeeId: string | null;
  deviceUserId: number | null;
  biometricMethod: string;
  action: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'INVALID';
  valid: boolean;
  errors: string[];
}

export interface ImportDeviceEnrollmentsCsvResult {
  deviceId: string;
  dryRun: boolean;
  valid: boolean;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  auditId: string | null;
  rows: DeviceEnrollmentImportRowPreview[];
}

const FORMULA_PREFIX_RE = /^\s*[=+\-@]|^[\t\r\n]/;
const POSITIVE_INT_RE = /^[1-9]\d{0,8}$/;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function validateAllowedCidrsList(cidrs?: string[]): string[] | undefined {
  if (cidrs === undefined) return undefined;
  if (cidrs.length > 64) {
    throw new BadRequestException('allowedCidrs cannot exceed 64 entries');
  }
  const cleaned: string[] = [];
  for (const rawEntry of cidrs) {
    const trimmed = String(rawEntry ?? '').trim();
    if (!trimmed || hasControlChars(trimmed)) {
      throw new BadRequestException(
        'allowedCidrs entries must not be empty or contain control characters',
      );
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
const DEVICE_STEP_UP_TOTP_VERIFIER = authenticator.clone({ window: 1 });
const DEVICE_STEP_UP_TOTP_REPLAY_TTL_MS = 90_000;

export interface ApproveDeviceOptions {
  hwFingerprint?: string | null;
  allowedCidrs?: string[];
  soloOwnerOverride?: boolean;
  overrideReason?: string | null;
  stepUpMfaCode?: string | null;
  /** Internal/upstream Step-Up MFA flag (never populated from untrusted HTTP body). */
  stepUpMfaVerified?: boolean;
}

function clampListLimit(limit: number | undefined, fallback: number): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return fallback;
  }
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIST_LIMIT);
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);
  private readonly usedStepUpTotpCodes = new Map<string, number>();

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

  async createDevice(
    tenantId: string,
    input: CreateBiometricDeviceInput,
    actorUserId?: string,
  ): Promise<BiometricDeviceRecord> {
    const serialNumber = this.biometricAdapter.validateSerialNumber(
      input.serialNumber,
    );
    const hwFingerprint =
      input.hwFingerprint && input.hwFingerprint.trim().length > 0
        ? this.biometricAdapter.validateHwFingerprint(input.hwFingerprint)
        : null;
    const allowedCidrs = validateAllowedCidrsList(input.allowedCidrs);
    const created = await this.integrationsRepository.createDevice(tenantId, {
      ...input,
      serialNumber,
      hwFingerprint,
      ...(allowedCidrs !== undefined ? { allowedCidrs } : {}),
    });
    await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_DEVICE_CREATED',
      actorUserId,
      entityId: created.deviceId,
      summaryEn: `Registered biometric device ${created.serialNumber}`,
      beforeState: null,
      afterState: {
        deviceId: created.deviceId,
        branchId: created.branchId,
        serialNumber: created.serialNumber,
        deviceStatus: created.deviceStatus,
        protocol: created.protocol,
        hwFingerprintPinned: Boolean(created.hwFingerprint),
        allowedCidrs: created.allowedCidrs ?? [],
      },
    });
    return created;
  }

  async updateDevice(
    tenantId: string,
    deviceId: string,
    input: UpdateBiometricDeviceInput,
    actorUserId?: string,
  ): Promise<BiometricDeviceRecord> {
    const existing = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!existing) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    if (
      input.deviceStatus !== undefined &&
      input.deviceStatus !== existing.deviceStatus &&
      (input.deviceStatus === 'ACTIVE' || input.deviceStatus === 'QUARANTINED')
    ) {
      throw new ForbiddenException(
        'Device approval and quarantine transitions require the dedicated Sensitive approval endpoints (POST /integrations/devices/:id/approve or /quarantine).',
      );
    }
    if (input.isActive === true && existing.deviceStatus !== 'ACTIVE') {
      throw new ForbiddenException(
        `Cannot activate biometric device "${deviceId}" while deviceStatus is "${existing.deviceStatus}". Approve the device first.`,
      );
    }
    const hwFingerprint =
      input.hwFingerprint !== undefined
        ? input.hwFingerprint && input.hwFingerprint.trim().length > 0
          ? this.biometricAdapter.validateHwFingerprint(input.hwFingerprint)
          : null
        : undefined;
    const allowedCidrs = validateAllowedCidrsList(input.allowedCidrs);
    const updated = await this.integrationsRepository.updateDevice(
      tenantId,
      deviceId,
      {
        ...input,
        ...(hwFingerprint !== undefined ? { hwFingerprint } : {}),
        ...(allowedCidrs !== undefined ? { allowedCidrs } : {}),
      },
    );
    if (!updated) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_DEVICE_UPDATED',
      actorUserId,
      entityId: deviceId,
      summaryEn: `Updated biometric device ${updated.serialNumber}`,
      beforeState: {
        branchId: existing.branchId,
        deviceStatus: existing.deviceStatus,
        isActive: existing.isActive,
        firmwareVersion: existing.firmwareVersion,
        hwFingerprintPinned: Boolean(existing.hwFingerprint),
        allowedCidrs: existing.allowedCidrs ?? [],
      },
      afterState: {
        branchId: updated.branchId,
        deviceStatus: updated.deviceStatus,
        isActive: updated.isActive,
        firmwareVersion: updated.firmwareVersion,
        hwFingerprintPinned: Boolean(updated.hwFingerprint),
        allowedCidrs: updated.allowedCidrs ?? [],
      },
    });
    return updated;
  }

  private claimStepUpTotpCode(userId: string, code: string): boolean {
    const key = `${userId.trim().toLowerCase()}:${code.trim()}`;
    const now = Date.now();
    const existing = this.usedStepUpTotpCodes.get(key);
    if (existing !== undefined && existing > now) {
      return false;
    }
    this.usedStepUpTotpCodes.set(key, now + DEVICE_STEP_UP_TOTP_REPLAY_TTL_MS);
    if (this.usedStepUpTotpCodes.size > 5_000) {
      for (const [k, exp] of this.usedStepUpTotpCodes) {
        if (exp <= now) {
          this.usedStepUpTotpCodes.delete(k);
        }
      }
    }
    return true;
  }

  private verifyStepUpTotpForUser(
    userId: string,
    totpSecretEnc: string | null,
    mfaEnabled: boolean,
    stepUpMfaCode: string | null | undefined,
  ): boolean {
    const trimmedCode =
      typeof stepUpMfaCode === 'string' ? stepUpMfaCode.trim() : '';
    if (!mfaEnabled || !totpSecretEnc || !trimmedCode) {
      return false;
    }
    let secret: string;
    try {
      const aad = FieldEncryptionService.formatAad(
        userId,
        'user_accounts',
        'totp_secret_enc',
      );
      secret = this.fieldEncryption.decrypt(totpSecretEnc, aad);
    } catch {
      return false;
    }
    if (
      !secret ||
      !DEVICE_STEP_UP_TOTP_VERIFIER.verify({ token: trimmedCode, secret })
    ) {
      return false;
    }
    return this.claimStepUpTotpCode(userId, trimmedCode);
  }

  private async enforceDeviceApprovalFourEyesSod(params: {
    tenantId: string;
    device: BiometricDeviceRecord;
    actorUserId?: string;
    soloOwnerOverride?: boolean;
    overrideReason?: string | null;
    stepUpMfaCode?: string | null;
    stepUpMfaVerified?: boolean;
  }): Promise<{
    usedSoloOwnerOverride: boolean;
    creatorUserId: string | null;
    overrideReason: string | null;
  }> {
    const { tenantId, device, actorUserId } = params;
    const creatorUserId =
      device.createdByUserId ??
      (typeof this.integrationsRepository.findDeviceCreatorUserId === 'function'
        ? await this.integrationsRepository.findDeviceCreatorUserId(
            tenantId,
            device.deviceId,
          )
        : null);

    const normalizedCreator = creatorUserId?.trim().toLowerCase() ?? '';
    const normalizedActor = actorUserId?.trim().toLowerCase() ?? '';
    const isSelfApproval =
      normalizedCreator.length > 0 &&
      normalizedActor.length > 0 &&
      normalizedCreator === normalizedActor;

    if (!isSelfApproval) {
      return {
        usedSoloOwnerOverride: false,
        creatorUserId: creatorUserId ?? null,
        overrideReason: null,
      };
    }

    if (params.soloOwnerOverride !== true) {
      const detail =
        'Four-Eyes Segregation of Duties violation: the user who registered this biometric device cannot approve it.';
      await this.recordWormAuditSafe({
        tenantId,
        action: 'APPROVAL_SOD_DENIED',
        actorUserId,
        entityId: device.deviceId,
        summaryEn: `Four-Eyes SoD denied approval for biometric device ${device.serialNumber}: creator attempted self-approval`,
        beforeState: {
          deviceId: device.deviceId,
          serialNumber: device.serialNumber,
          deviceStatus: device.deviceStatus,
          creatorUserId,
        },
        afterState: {
          attemptedAction: 'BIOMETRIC_DEVICE_APPROVE',
          actorUserId: actorUserId ?? null,
          decision: 'DENIED_FOUR_EYES_SOD',
        },
      });
      throw new ForbiddenException({
        type: 'https://docs.nexhr.io/problems/approval-sod-denied',
        title: 'Four-Eyes Segregation of Duties Violation',
        message: detail,
        detail,
        code: 'APPROVAL_SOD_DENIED',
        deviceId: device.deviceId,
        creatorUserId,
        actorUserId,
      });
    }

    const trimmedReason = params.overrideReason?.trim() ?? '';
    if (!trimmedReason) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/solo-owner-override-reason-required',
        title: 'Solo-Owner Override Reason Required',
        message:
          'A non-empty overrideReason is required when approving a biometric device with soloOwnerOverride.',
        detail:
          'A non-empty overrideReason is required when approving a biometric device with soloOwnerOverride.',
        code: 'SOLO_OWNER_OVERRIDE_REASON_REQUIRED',
      });
    }

    const eligibility =
      actorUserId &&
      typeof this.integrationsRepository.getSoloOwnerOverrideEligibility ===
        'function'
        ? await this.integrationsRepository.getSoloOwnerOverrideEligibility(
            tenantId,
            actorUserId,
          )
        : null;

    const isSoleSystemOwner =
      eligibility !== null &&
      eligibility.isActiveSystemDefaultOwner === true &&
      eligibility.activeOwnerCount === 1;

    if (!isSoleSystemOwner) {
      const detail =
        'Solo-Owner override denied: caller must be the sole active system-default OWNER in this tenant (active OWNER count must equal 1).';
      await this.recordWormAuditSafe({
        tenantId,
        action: 'APPROVAL_SOD_DENIED',
        actorUserId,
        entityId: device.deviceId,
        summaryEn: `Solo-Owner override denied for biometric device ${device.serialNumber}: tenant has multiple owners or caller is not system OWNER`,
        beforeState: {
          deviceId: device.deviceId,
          serialNumber: device.serialNumber,
          deviceStatus: device.deviceStatus,
          creatorUserId,
        },
        afterState: {
          attemptedAction: 'BIOMETRIC_DEVICE_APPROVE_SOLO_OWNER_OVERRIDE',
          actorUserId: actorUserId ?? null,
          isActiveSystemDefaultOwner:
            eligibility?.isActiveSystemDefaultOwner ?? false,
          activeOwnerCount: eligibility?.activeOwnerCount ?? null,
          decision: 'DENIED_SOLO_OWNER_INELIGIBLE',
        },
      });
      throw new ForbiddenException({
        type: 'https://docs.nexhr.io/problems/approval-sod-denied',
        title: 'Solo-Owner Override Denied',
        message: detail,
        detail,
        code: 'APPROVAL_SOD_DENIED',
      });
    }

    const stepUpVerified =
      params.stepUpMfaVerified === true ||
      (Boolean(actorUserId) &&
        this.verifyStepUpTotpForUser(
          actorUserId!,
          eligibility.totpSecretEnc,
          eligibility.mfaEnabled,
          params.stepUpMfaCode,
        ));

    if (!stepUpVerified) {
      const detail =
        'Solo-Owner override denied: verified Step-Up MFA (valid TOTP code with MFA enabled) is required.';
      await this.recordWormAuditSafe({
        tenantId,
        action: 'APPROVAL_SOD_DENIED',
        actorUserId,
        entityId: device.deviceId,
        summaryEn: `Solo-Owner override denied for biometric device ${device.serialNumber}: Step-Up MFA verification failed`,
        beforeState: {
          deviceId: device.deviceId,
          serialNumber: device.serialNumber,
          deviceStatus: device.deviceStatus,
          creatorUserId,
        },
        afterState: {
          attemptedAction: 'BIOMETRIC_DEVICE_APPROVE_SOLO_OWNER_OVERRIDE',
          actorUserId: actorUserId ?? null,
          mfaEnabled: eligibility.mfaEnabled,
          decision: 'DENIED_STEP_UP_MFA_REQUIRED',
        },
      });
      throw new ForbiddenException({
        type: 'https://docs.nexhr.io/problems/step-up-mfa-required',
        title: 'Step-Up MFA Verification Required',
        message: detail,
        detail,
        code: 'STEP_UP_MFA_REQUIRED',
      });
    }

    return {
      usedSoloOwnerOverride: true,
      creatorUserId: creatorUserId ?? null,
      overrideReason: trimmedReason,
    };
  }

  async approveDevice(
    tenantId: string,
    deviceId: string,
    input?: ApproveDeviceOptions,
    actorUserId?: string,
  ): Promise<BiometricDeviceRecord> {
    const allowedCidrs = validateAllowedCidrsList(input?.allowedCidrs);
    const hwFingerprint =
      input?.hwFingerprint !== undefined
        ? input.hwFingerprint && input.hwFingerprint.trim().length > 0
          ? this.biometricAdapter.validateHwFingerprint(input.hwFingerprint)
          : null
        : undefined;

    const existing = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!existing) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    if (existing.deviceStatus === 'DECOMMISSIONED') {
      throw new ForbiddenException(
        `Decommissioned biometric device "${existing.serialNumber}" cannot be re-approved.`,
      );
    }

    const sodOutcome = await this.enforceDeviceApprovalFourEyesSod({
      tenantId,
      device: existing,
      actorUserId,
      soloOwnerOverride: input?.soloOwnerOverride,
      overrideReason: input?.overrideReason,
      stepUpMfaCode: input?.stepUpMfaCode,
      stepUpMfaVerified: input?.stepUpMfaVerified,
    });

    const patch: UpdateBiometricDeviceInput = {
      deviceStatus: 'ACTIVE',
      isActive: true,
      ...(hwFingerprint !== undefined ? { hwFingerprint } : {}),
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
      summaryEn: sodOutcome.usedSoloOwnerOverride
        ? `Approved biometric device ${updated.serialNumber} via Solo-Owner Step-Up MFA override`
        : `Approved biometric device ${updated.serialNumber}`,
      beforeState: {
        deviceStatus: existing.deviceStatus,
        isActive: existing.isActive,
      },
      afterState: {
        deviceId: updated.deviceId,
        serialNumber: updated.serialNumber,
        deviceStatus: updated.deviceStatus,
        isActive: updated.isActive,
        hwFingerprintPinned: Boolean(updated.hwFingerprint),
        allowedCidrs: updated.allowedCidrs ?? [],
        soloOwnerOverride: sodOutcome.usedSoloOwnerOverride,
      },
    });
    if (sodOutcome.usedSoloOwnerOverride) {
      await this.recordWormAuditSafe({
        tenantId,
        action: 'SOLO_OWNER_OVERRIDE',
        actorUserId,
        entityId: deviceId,
        summaryEn: `Solo-Owner Step-Up MFA override used to approve biometric device ${updated.serialNumber}: ${sodOutcome.overrideReason}`,
        beforeState: {
          deviceId: existing.deviceId,
          serialNumber: existing.serialNumber,
          deviceStatus: existing.deviceStatus,
          creatorUserId: sodOutcome.creatorUserId,
        },
        afterState: {
          deviceId: updated.deviceId,
          serialNumber: updated.serialNumber,
          deviceStatus: updated.deviceStatus,
          actorUserId: actorUserId ?? null,
          soloOwnerOverride: true,
          overrideReason: sodOutcome.overrideReason,
          activeOwnerCount: 1,
        },
      });
    }
    return updated;
  }

  async quarantineDevice(
    tenantId: string,
    deviceId: string,
    reason?: string | null,
    actorUserId?: string,
  ): Promise<BiometricDeviceRecord> {
    const cleanReason = reason?.trim() || null;
    if (cleanReason && (hasControlChars(cleanReason) || cleanReason.length > 255)) {
      throw new BadRequestException(
        'Quarantine reason must be <= 255 characters without control characters',
      );
    }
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
    const validSn = this.biometricAdapter.validateSerialNumber(serialNumber);
    return this.integrationsRepository.findDeviceBySerial(validSn, tenantId);
  }

  async queueDeviceSyncCommand(
    tenantId: string,
    deviceId: string,
    input: {
      command: string;
      payloadRefJson?: Record<string, unknown> | null;
      dedupeKey?: string;
    },
    actorUserId?: string,
  ): Promise<DeviceCommandRecord> {
    const mappedCmd = this.biometricAdapter.resolveSafeDeviceCommandType(
      input.command,
    );
    if (input.payloadRefJson !== undefined && input.payloadRefJson !== null) {
      assertNoPrototypePollution(input.payloadRefJson, 'payloadRefJson');
      if (
        typeof input.payloadRefJson.cmd === 'string' &&
        input.payloadRefJson.cmd.trim().length > 0
      ) {
        const embeddedCmd = this.biometricAdapter.resolveSafeDeviceCommandType(
          input.payloadRefJson.cmd,
        );
        if (embeddedCmd !== mappedCmd) {
          throw new ForbiddenException(
            `Embedded payloadRefJson.cmd "${input.payloadRefJson.cmd}" does not match requested command "${input.command}"`,
          );
        }
      }
    }
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    if (device.deviceStatus !== 'ACTIVE' || !device.isActive) {
      throw new ForbiddenException(
        `Cannot dispatch command to biometric device "${deviceId}" with status "${device.deviceStatus}" (isActive=${String(device.isActive)})`,
      );
    }
    if (
      input.payloadRefJson &&
      typeof input.payloadRefJson.sn === 'string' &&
      input.payloadRefJson.sn.trim().length > 0 &&
      input.payloadRefJson.sn.trim() !== device.serialNumber
    ) {
      throw new ForbiddenException(
        `Embedded payloadRefJson.sn does not match target device serialNumber "${device.serialNumber}"`,
      );
    }
    const dedupeKey = this.toHexDedupeKey(
      input.dedupeKey ??
        `${tenantId}:${deviceId}:${mappedCmd}:${randomUUID()}`,
    );
    const queued = await this.integrationsRepository.queueDeviceCommand(
      tenantId,
      {
        deviceId,
        cmd: mappedCmd,
        payloadRefJson: input.payloadRefJson ?? null,
        dedupeKey,
      },
    );
    await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_DEVICE_COMMAND_QUEUED',
      actorUserId,
      entityId: deviceId,
      summaryEn: `Queued ${mappedCmd} command on biometric device ${device.serialNumber}`,
      beforeState: null,
      afterState: {
        commandId: queued.commandId,
        deviceId,
        serialNumber: device.serialNumber,
        cmd: mappedCmd,
        dedupeKey: queued.dedupeKey,
      },
    });
    return queued;
  }

  async createDeviceEnrollment(
    tenantId: string,
    deviceId: string,
    input: Omit<CreateEmployeeDeviceEnrollmentInput, 'deviceId'>,
    actorUserId?: string,
  ): Promise<EmployeeDeviceEnrollmentRecord> {
    if (
      !Number.isInteger(input.enrollId) ||
      input.enrollId <= 0 ||
      input.enrollId > MAX_ENROLL_ID
    ) {
      throw new BadRequestException(
        `enrollId must be an integer between 1 and ${MAX_ENROLL_ID}`,
      );
    }
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    if (typeof this.integrationsRepository.findEmployeeById === 'function') {
      const employee = await this.integrationsRepository.findEmployeeById(
        tenantId,
        input.employeeId,
      );
      if (!employee) {
        throw new NotFoundException(
          `Employee "${input.employeeId}" not found in active tenant`,
        );
      }
      if (employee.status === 'TERMINATED') {
        throw new BadRequestException(
          `Cannot enroll terminated employee "${employee.employeeCode}" on a biometric device`,
        );
      }
    }
    const created = await this.integrationsRepository.createDeviceEnrollment(
      tenantId,
      {
        deviceId,
        employeeId: input.employeeId,
        enrollId: input.enrollId,
        syncSource: input.syncSource ?? 'MANUAL',
      },
    );
    await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_DEVICE_ENROLLMENT_CREATED',
      actorUserId,
      entityId: created.enrollmentId,
      summaryEn: `Enrolled employee ${created.employeeId} on device ${device.serialNumber} as enrollId=${created.enrollId}`,
      beforeState: null,
      afterState: {
        enrollmentId: created.enrollmentId,
        deviceId,
        serialNumber: device.serialNumber,
        employeeId: created.employeeId,
        enrollId: created.enrollId,
        syncSource: created.syncSource,
      },
    });
    return created;
  }

  private async fetchDevicesForExport(
    tenantId: string,
    query?: ExportDevicesQuery,
  ): Promise<BiometricDeviceRecord[]> {
    return typeof this.integrationsRepository.exportDevices === 'function'
      ? this.integrationsRepository.exportDevices(tenantId, {
          ...query,
          maxRows: DEFAULT_MAX_EXPORT_ROWS,
        })
      : this.integrationsRepository.listDevices(tenantId, {
          q: query?.q,
          status: query?.status,
          sortBy: query?.sortBy,
          sortDir: query?.sortDir,
        });
  }

  async exportDevicesCsv(
    tenantId: string,
    query?: ExportDevicesQuery,
  ): Promise<string> {
    const rows = await this.fetchDevicesForExport(tenantId, query);

    return buildUtf8BomCsv(
      DEVICES_EXPORT_HEADERS,
      rows.map((device) => [
        device.deviceId,
        device.branchId,
        device.serialNumber,
        device.modelName ?? '',
        device.protocol,
        device.deviceStatus,
        device.syncMode,
        device.fieldMapProfile,
        Boolean(device.hwFingerprint && device.hwFingerprint.trim().length > 0),
        (device.allowedCidrs ?? []).join(';'),
        device.firmwareVersion ?? '',
        device.lastSeenIp ?? '',
        device.lastHeartbeatAt ?? '',
        device.isActive,
      ]),
      { maxRows: DEFAULT_MAX_EXPORT_ROWS },
    );
  }

  async exportDevicesXlsx(
    tenantId: string,
    query?: ExportDevicesQuery,
  ): Promise<Buffer> {
    const rows = await this.fetchDevicesForExport(tenantId, query);

    return buildStyledExcelWorkbook({
      sheetName: 'Biometric Devices',
      title: 'NEXHR Biometric Devices Inventory',
      subtitle:
        'Filtered tenant biometric terminals (hardware fingerprints & secrets excluded)',
      columns: DEVICES_EXPORT_XLSX_COLUMNS,
      rows: rows.map((device) => ({
        deviceId: device.deviceId,
        branchId: device.branchId,
        serialNumber: device.serialNumber,
        modelName: device.modelName ?? '',
        protocol: device.protocol,
        deviceStatus: device.deviceStatus,
        syncMode: device.syncMode,
        fieldMapProfile: device.fieldMapProfile,
        hwFingerprintPinned: Boolean(
          device.hwFingerprint && device.hwFingerprint.trim().length > 0,
        ),
        allowedCidrs: (device.allowedCidrs ?? []).join('; '),
        firmwareVersion: device.firmwareVersion ?? '',
        lastSeenIp: device.lastSeenIp ?? '',
        lastHeartbeatAt: device.lastHeartbeatAt ?? '',
        isActive: device.isActive,
      })),
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  private async fetchDeviceRawLogsForExport(
    tenantId: string,
    deviceId: string,
    query?: ExportDeviceRawLogsQuery,
  ): Promise<{ device: BiometricDeviceRecord; rows: BiometricRawLogRecord[] }> {
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    const rows =
      typeof this.integrationsRepository.exportDeviceRawLogs === 'function'
        ? await this.integrationsRepository.exportDeviceRawLogs(
            tenantId,
            deviceId,
            {
              ...query,
              maxRows: DEFAULT_MAX_EXPORT_ROWS,
            },
          )
        : (
            await this.integrationsRepository.listDeviceRawLogs(
              tenantId,
              deviceId,
              {
                q: query?.q,
                status: query?.status,
                dateFrom: query?.dateFrom,
                dateTo: query?.dateTo,
                sortBy: query?.sortBy,
                sortDir: query?.sortDir,
                limit: 200,
              },
            )
          ).items;
    return { device, rows };
  }

  async exportDeviceRawLogsCsv(
    tenantId: string,
    deviceId: string,
    query?: ExportDeviceRawLogsQuery,
  ): Promise<string> {
    const { rows } = await this.fetchDeviceRawLogsForExport(
      tenantId,
      deviceId,
      query,
    );

    return buildUtf8BomCsv(
      RAW_LOGS_EXPORT_HEADERS,
      rows.map((row) => [
        row.rawLogId,
        row.deviceId,
        row.deviceSn,
        row.enrollId,
        row.deviceTime,
        row.verifyMode ?? '',
        row.inoutFlag ?? '',
        row.clockSuspect,
        row.mapStatus,
        row.receivedAt,
      ]),
      { maxRows: DEFAULT_MAX_EXPORT_ROWS },
    );
  }

  async exportDeviceRawLogsXlsx(
    tenantId: string,
    deviceId: string,
    query?: ExportDeviceRawLogsQuery,
  ): Promise<Buffer> {
    const { device, rows } = await this.fetchDeviceRawLogsForExport(
      tenantId,
      deviceId,
      query,
    );

    return buildStyledExcelWorkbook({
      sheetName: 'Device Raw Logs',
      title: `NEXHR Biometric Device Raw Logs — ${device.serialNumber}`,
      subtitle: `Terminal ${device.modelName ?? device.protocol} (${device.deviceStatus})`,
      columns: RAW_LOGS_EXPORT_XLSX_COLUMNS,
      rows: rows.map((row) => ({
        rawLogId: row.rawLogId,
        deviceId: row.deviceId,
        deviceSn: row.deviceSn,
        enrollId: row.enrollId,
        deviceTime: row.deviceTime,
        verifyMode: row.verifyMode ?? '',
        inoutFlag: row.inoutFlag ?? '',
        clockSuspect: row.clockSuspect,
        mapStatus: row.mapStatus,
        receivedAt: row.receivedAt,
      })),
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
  }

  async getDeviceEnrollmentImportTemplateCsv(
    tenantId: string,
    deviceId: string,
  ): Promise<string> {
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }
    return buildUtf8BomCsv(ENROLLMENT_CSV_REQUIRED_HEADERS, [
      ['EMP-001', '101', 'FACE'],
    ]);
  }

  async getDeviceEnrollmentImportTemplateXlsx(
    tenantId: string,
    deviceId: string,
  ): Promise<Buffer> {
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }

    return buildTwoSheetTemplateWorkbook({
      title: 'NEXHR Biometric Device Enrollment Import Template',
      titleKh: 'ទម្រង់នាំចូលការចុះឈ្មោះជីវមាត្របុគ្គលិកលើម៉ាស៊ីន',
      subtitle: `Device ${device.serialNumber} (${device.modelName ?? device.protocol}) — Fill employee rows starting on Row 2 of "Template" without renaming Row 1 headers.`,
      templateSheetName: 'Template',
      instructionsSheetName: 'Instructions',
      columns: ENROLLMENT_TEMPLATE_COLUMNS,
      sampleRows: [
        {
          employeeCode: 'EMP-001',
          deviceUserId: 101,
          biometricMethod: 'FACE',
        },
      ],
    });
  }

  async importDeviceEnrollmentsCsv(
    tenantId: string,
    deviceId: string,
    input: {
      fileBase64?: string;
      fileName?: string;
      csvText?: string;
      dryRun?: boolean;
    },
    actorUserId?: string,
  ): Promise<ImportDeviceEnrollmentsCsvResult> {
    const device = await this.integrationsRepository.findDeviceById(
      tenantId,
      deviceId,
    );
    if (!device) {
      throw new NotFoundException(`Biometric device "${deviceId}" not found`);
    }

    const dryRun = Boolean(input.dryRun);
    const hasBinaryUpload =
      typeof input.fileBase64 === 'string' && input.fileBase64.trim().length > 0;
    const parsed = await parseSpreadsheetUpload(
      {
        base64: input.fileBase64,
        fileName: input.fileName,
        csvText: input.csvText,
      },
      {
        maxBytes: hasBinaryUpload
          ? DEFAULT_MAX_XLSX_UPLOAD_BYTES
          : MAX_ENROLLMENT_CSV_BYTES,
        maxRows: MAX_ENROLLMENT_CSV_ROWS,
        maxColumns: 10,
        requiredHeaders: ENROLLMENT_CSV_REQUIRED_HEADERS,
      },
    );

    if (!dryRun && parsed.rows.length === 0) {
      throw new BadRequestException(
        'CSV payload contains no biometric enrollment rows to import.',
      );
    }

    const candidateCodes = new Set<string>();
    for (const row of parsed.rows) {
      const code = (row.values.employeeCode ?? '').trim();
      if (code) candidateCodes.add(code);
    }

    const [tenantEmployees, activeEnrollments] = await Promise.all([
      typeof this.integrationsRepository.findEmployeesByCodes === 'function'
        ? this.integrationsRepository.findEmployeesByCodes(
            tenantId,
            Array.from(candidateCodes),
          )
        : Promise.resolve([]),
      typeof this.integrationsRepository.listActiveEnrollmentsForDevice ===
      'function'
        ? this.integrationsRepository.listActiveEnrollmentsForDevice(
            tenantId,
            deviceId,
          )
        : Promise.resolve([]),
    ]);

    const employeeByCode = new Map(
      tenantEmployees.map((emp) => [emp.employeeCode.toLowerCase(), emp]),
    );
    const activeByEmployeeId = new Map(
      activeEnrollments.map((enr) => [enr.employeeId, enr]),
    );
    const activeByEnrollId = new Map(
      activeEnrollments.map((enr) => [enr.enrollId, enr]),
    );

    const seenCodes = new Set<string>();
    const seenUserIds = new Set<number>();
    const previews: DeviceEnrollmentImportRowPreview[] = [];
    const itemsToCommit: UpsertDeviceEnrollmentItemInput[] = [];

    for (const row of parsed.rows) {
      const errors: string[] = [];
      const employeeCode = (row.values.employeeCode ?? '').trim();
      const rawUserId = (row.values.deviceUserId ?? '').trim();
      const biometricMethod = (row.values.biometricMethod ?? '')
        .trim()
        .toUpperCase();

      if (!employeeCode) {
        errors.push('employeeCode is required.');
      } else if (employeeCode.length > 64 || hasControlChars(employeeCode)) {
        errors.push(
          'employeeCode must be <= 64 characters without control characters.',
        );
      } else if (FORMULA_PREFIX_RE.test(employeeCode)) {
        errors.push(
          'employeeCode cannot start with a formula-injection character (=, +, -, @).',
        );
      } else {
        const lowerCode = employeeCode.toLowerCase();
        if (seenCodes.has(lowerCode)) {
          errors.push(`Duplicate employeeCode "${employeeCode}" in CSV upload.`);
        } else {
          seenCodes.add(lowerCode);
        }
      }

      let deviceUserId: number | null = null;
      if (!rawUserId || !POSITIVE_INT_RE.test(rawUserId)) {
        errors.push(
          `deviceUserId "${rawUserId}" must be a positive integer between 1 and ${MAX_ENROLL_ID}.`,
        );
      } else {
        const parsedId = Number.parseInt(rawUserId, 10);
        if (
          !Number.isSafeInteger(parsedId) ||
          parsedId < 1 ||
          parsedId > MAX_ENROLL_ID
        ) {
          errors.push(
            `deviceUserId "${rawUserId}" must be between 1 and ${MAX_ENROLL_ID}.`,
          );
        } else {
          deviceUserId = parsedId;
          if (seenUserIds.has(parsedId)) {
            errors.push(
              `Duplicate deviceUserId "${parsedId}" in CSV upload.`,
            );
          } else {
            seenUserIds.add(parsedId);
          }
        }
      }

      if (!ALLOWED_BIOMETRIC_METHODS.has(biometricMethod)) {
        errors.push(
          `biometricMethod "${biometricMethod}" must be one of FACE, FINGERPRINT, CARD, PIN, PALM.`,
        );
      }

      const matchedEmployee = employeeCode
        ? employeeByCode.get(employeeCode.toLowerCase()) ?? null
        : null;
      if (employeeCode && !matchedEmployee) {
        errors.push(
          `Employee code "${employeeCode}" was not found in active tenant.`,
        );
      } else if (matchedEmployee && matchedEmployee.status === 'TERMINATED') {
        errors.push(
          `Employee "${employeeCode}" is TERMINATED and cannot be enrolled on a biometric device.`,
        );
      }

      const syncSource = `CSV_IMPORT:${biometricMethod}`;
      let action: DeviceEnrollmentImportRowPreview['action'] = 'INVALID';

      if (matchedEmployee && deviceUserId !== null) {
        const ownerOfEnrollId = activeByEnrollId.get(deviceUserId);
        if (
          ownerOfEnrollId &&
          ownerOfEnrollId.employeeId !== matchedEmployee.employeeId
        ) {
          errors.push(
            `deviceUserId ${deviceUserId} is already assigned to another active employee on this device.`,
          );
        }
      }

      const isValid = errors.length === 0 && matchedEmployee !== null && deviceUserId !== null;
      if (isValid && matchedEmployee && deviceUserId !== null) {
        const existing = activeByEmployeeId.get(matchedEmployee.employeeId);
        if (!existing) {
          action = 'CREATE';
        } else if (
          existing.enrollId === deviceUserId &&
          existing.syncSource === syncSource
        ) {
          action = 'UNCHANGED';
        } else {
          action = 'UPDATE';
        }
        itemsToCommit.push({
          employeeId: matchedEmployee.employeeId,
          enrollId: deviceUserId,
          syncSource,
        });
      }

      previews.push({
        rowNumber: row.rowNumber,
        lineNumber: row.lineNumber,
        employeeCode,
        resolvedEmployeeId: matchedEmployee?.employeeId ?? null,
        deviceUserId,
        biometricMethod,
        action,
        valid: isValid,
        errors,
      });
    }

    const validRows = previews.filter((r) => r.valid).length;
    const invalidRows = previews.length - validRows;
    const previewSkipped = previews.filter((r) => r.action === 'UNCHANGED').length;

    if (dryRun) {
      return {
        deviceId,
        dryRun: true,
        valid: invalidRows === 0,
        totalRows: previews.length,
        validRows,
        invalidRows,
        createdCount: 0,
        updatedCount: 0,
        skippedCount: previewSkipped,
        auditId: null,
        rows: previews,
      };
    }

    if (invalidRows > 0) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/csv-import-validation-failed',
        title: 'Biometric Enrollment CSV Validation Failed',
        detail: `Biometric enrollment CSV validation failed on ${invalidRows} of ${previews.length} row(s).`,
        errors: previews
          .filter((p) => !p.valid)
          .flatMap((p) =>
            p.errors.map((msg) => ({
              field: `row[${p.rowNumber}]`,
              code: 'CSV_ROW_INVALID',
              message: `Line ${p.lineNumber}: ${msg}`,
            })),
          ),
        rows: previews,
      });
    }

    let createdCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    if (typeof this.integrationsRepository.upsertDeviceEnrollmentsBatch === 'function') {
      const committed =
        await this.integrationsRepository.upsertDeviceEnrollmentsBatch(
          tenantId,
          deviceId,
          itemsToCommit,
        );
      createdCount = committed.createdCount;
      updatedCount = committed.updatedCount;
      skippedCount = committed.skippedCount;
    } else {
      for (const item of itemsToCommit) {
        await this.integrationsRepository.createDeviceEnrollment(tenantId, {
          deviceId,
          employeeId: item.employeeId,
          enrollId: item.enrollId,
          syncSource: item.syncSource,
        });
        createdCount += 1;
      }
    }

    const auditId = await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_ENROLLMENTS_CSV_IMPORTED',
      actorUserId,
      entityId: deviceId,
      summaryEn: `Imported ${itemsToCommit.length} biometric enrollment(s) to device ${device.serialNumber} (created=${createdCount}, updated=${updatedCount}, skipped=${skippedCount})`,
      beforeState: null,
      afterState: {
        deviceId,
        serialNumber: device.serialNumber,
        totalRows: previews.length,
        createdCount,
        updatedCount,
        skippedCount,
      },
    });

    return {
      deviceId,
      dryRun: false,
      valid: true,
      totalRows: previews.length,
      validRows,
      invalidRows: 0,
      createdCount,
      updatedCount,
      skippedCount,
      auditId,
      rows: previews,
    };
  }

  async bulkDeviceAction(
    tenantId: string,
    input: {
      ids: string[];
      action: BulkDeviceActionValue;
      reason?: string | null;
      soloOwnerOverride?: boolean;
      overrideReason?: string | null;
      stepUpMfaCode?: string | null;
      stepUpMfaVerified?: boolean;
    },
    actorUserId?: string,
  ): Promise<BulkActionResponseDto> {
    const validatedIds = assertUuidArray(input.ids, 'ids', {
      min: 1,
      max: MAX_BULK_ITEMS,
      unique: true,
    });
    if (
      input.action !== 'APPROVE' &&
      input.action !== 'QUARANTINE' &&
      input.action !== 'SYNC_TIME'
    ) {
      throw new BadRequestException(
        `Unsupported bulk device action "${String(input.action)}". Expected APPROVE, QUARANTINE, or SYNC_TIME.`,
      );
    }
    const cleanReason = input.reason?.trim() || null;
    if (cleanReason && (hasControlChars(cleanReason) || cleanReason.length > 255)) {
      throw new BadRequestException(
        'Bulk action reason must be <= 255 characters without control characters.',
      );
    }

    let batchStepUpVerified = input.stepUpMfaVerified === true;
    const results: BulkItemResultDto[] = [];
    for (const deviceId of validatedIds) {
      try {
        const device = await this.integrationsRepository.findDeviceById(
          tenantId,
          deviceId,
        );
        if (!device) {
          results.push({
            id: deviceId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'DEVICE_NOT_FOUND',
            message: `Biometric device "${deviceId}" not found in active tenant.`,
          });
          continue;
        }

        if (input.action === 'APPROVE') {
          if (device.deviceStatus === 'DECOMMISSIONED') {
            results.push({
              id: deviceId,
              status: BulkItemStatus.FAILED,
              ok: false,
              errorCode: 'DEVICE_DECOMMISSIONED',
              message: `Decommissioned device "${device.serialNumber}" cannot be re-approved.`,
            });
            continue;
          }
          const sodOutcome = await this.enforceDeviceApprovalFourEyesSod({
            tenantId,
            device,
            actorUserId,
            soloOwnerOverride: input.soloOwnerOverride,
            overrideReason: input.overrideReason ?? cleanReason,
            stepUpMfaCode: input.stepUpMfaCode,
            stepUpMfaVerified: batchStepUpVerified,
          });
          if (sodOutcome.usedSoloOwnerOverride) {
            batchStepUpVerified = true;
          }
          await this.integrationsRepository.updateDevice(tenantId, deviceId, {
            deviceStatus: 'ACTIVE',
            isActive: true,
          });
          if (sodOutcome.usedSoloOwnerOverride) {
            await this.recordWormAuditSafe({
              tenantId,
              action: 'SOLO_OWNER_OVERRIDE',
              actorUserId,
              entityId: deviceId,
              summaryEn: `Solo-Owner Step-Up MFA override used in bulk approve for biometric device ${device.serialNumber}: ${sodOutcome.overrideReason}`,
              beforeState: {
                deviceId: device.deviceId,
                serialNumber: device.serialNumber,
                deviceStatus: device.deviceStatus,
                creatorUserId: sodOutcome.creatorUserId,
              },
              afterState: {
                deviceId: device.deviceId,
                serialNumber: device.serialNumber,
                deviceStatus: 'ACTIVE',
                actorUserId: actorUserId ?? null,
                soloOwnerOverride: true,
                overrideReason: sodOutcome.overrideReason,
                activeOwnerCount: 1,
              },
            });
          }
          results.push({
            id: deviceId,
            status: BulkItemStatus.SUCCEEDED,
            ok: true,
            errorCode: null,
            message: null,
          });
          continue;
        }

        if (input.action === 'QUARANTINE') {
          await this.integrationsRepository.updateDevice(tenantId, deviceId, {
            deviceStatus: 'QUARANTINED',
            isActive: false,
          });
          results.push({
            id: deviceId,
            status: BulkItemStatus.SUCCEEDED,
            ok: true,
            errorCode: null,
            message: null,
          });
          continue;
        }

        // SYNC_TIME
        if (device.deviceStatus !== 'ACTIVE' || !device.isActive) {
          results.push({
            id: deviceId,
            status: BulkItemStatus.FAILED,
            ok: false,
            errorCode: 'DEVICE_NOT_ACTIVE',
            message: `Cannot queue SYNC_TIME for device "${device.serialNumber}" with status "${device.deviceStatus}".`,
          });
          continue;
        }

        const safeCmd =
          this.biometricAdapter.resolveSafeDeviceCommandType('settime');
        const dedupeKey = this.toHexDedupeKey(
          `bulk-sync-time:${tenantId}:${deviceId}:${randomUUID()}`,
        );
        await this.integrationsRepository.queueDeviceCommand(tenantId, {
          deviceId,
          cmd: safeCmd,
          payloadRefJson: {
            cmd: 'settime',
            sn: device.serialNumber,
            reason: cleanReason ?? 'BULK_SYNC_TIME',
          },
          dedupeKey,
        });
        results.push({
          id: deviceId,
          status: BulkItemStatus.SUCCEEDED,
          ok: true,
          errorCode: null,
          message: null,
        });
      } catch (err) {
        const respObj =
          err instanceof ForbiddenException || err instanceof BadRequestException
            ? (err.getResponse() as { code?: string } | string)
            : null;
        const explicitCode =
          respObj && typeof respObj === 'object' && typeof respObj.code === 'string'
            ? respObj.code
            : null;
        results.push({
          id: deviceId,
          status: BulkItemStatus.FAILED,
          ok: false,
          errorCode: explicitCode ?? 'DEVICE_BULK_ACTION_FAILED',
          message:
            err instanceof Error ? err.message : 'Bulk device action failed',
        });
      }
    }

    const summary = buildBulkActionResponse(results);
    await this.recordWormAuditSafe({
      tenantId,
      action: 'BIOMETRIC_DEVICES_BULK_ACTION',
      actorUserId,
      entityId: null,
      summaryEn: `Bulk biometric device action ${input.action}: ${summary.succeeded}/${summary.total} succeeded${cleanReason ? ` (${cleanReason})` : ''}`,
      beforeState: null,
      afterState: {
        action: input.action,
        reason: cleanReason,
        total: summary.total,
        succeeded: summary.succeeded,
        failed: summary.failed,
        deviceIds: validatedIds,
      },
    });
    return summary;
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

  /**
   * Event listener for hired candidate conversion: auto-enrolls the new hire
   * on every ACTIVE biometric terminal in their assigned branch and queues a
   * whitelisted Timmy AiFace `setuserinfo` command (mirror of `handleEmployeeOffboarded`).
   * Strictly non-fatal so employee creation never fails if a branch has no terminal.
   */
  @OnEvent('recruitment.candidate.converted')
  async handleRecruitmentCandidateConverted(
    event: RecruitmentCandidateConvertedEvent,
  ): Promise<OnboardingDeviceQueueResult> {
    const commands: DeviceCommandRecord[] = [];
    const errors: string[] = [];
    let enrolledDevices = 0;

    try {
      const tenantId = String(event?.tenantId ?? '').trim();
      const employeeId = String(event?.employeeId ?? '').trim();
      const branchId = String(event?.branchId ?? '').trim();
      if (!tenantId || !employeeId || !branchId) {
        return {
          employeeId,
          branchId,
          enrolledDevices: 0,
          queuedCommands: 0,
          commands: [],
          errors: ['Missing tenantId, employeeId, or branchId on conversion event'],
        };
      }

      const allDevices = await this.integrationsRepository.listDevices(tenantId);
      const branchActiveDevices = allDevices.filter(
        (d) =>
          d.branchId === branchId &&
          d.isActive &&
          d.deviceStatus === 'ACTIVE',
      );

      if (branchActiveDevices.length === 0) {
        return {
          employeeId,
          branchId,
          enrolledDevices: 0,
          queuedCommands: 0,
          commands: [],
          errors: [],
        };
      }

      const safeCmd =
        this.biometricAdapter.resolveSafeDeviceCommandType('setuserinfo');
      const safeName = Array.from(
        String(
          event.fullNameEn?.trim() || event.employeeCode?.trim() || 'New Hire',
        ),
      )
        .filter((ch) => {
          const code = ch.charCodeAt(0);
          return code > 0x1f && code !== 0x7f;
        })
        .join('')
        .slice(0, 64);

      for (const device of branchActiveDevices) {
        try {
          const existingEnrollments =
            typeof this.integrationsRepository.listActiveEnrollmentsForDevice ===
            'function'
              ? await this.integrationsRepository.listActiveEnrollmentsForDevice(
                  tenantId,
                  device.deviceId,
                )
              : [];

          const existingForEmployee = existingEnrollments.find(
            (e) => e.employeeId === employeeId,
          );

          let enrollId: number;
          let enrollmentId: string;

          if (existingForEmployee) {
            enrollId = existingForEmployee.enrollId;
            enrollmentId = existingForEmployee.enrollmentId;
          } else {
            let maxEnrollId = 0;
            for (const row of existingEnrollments) {
              if (
                Number.isInteger(row.enrollId) &&
                row.enrollId > maxEnrollId
              ) {
                maxEnrollId = row.enrollId;
              }
            }
            const nextEnrollId = Math.min(MAX_ENROLL_ID, maxEnrollId + 1);
            const created =
              await this.integrationsRepository.createDeviceEnrollment(
                tenantId,
                {
                  deviceId: device.deviceId,
                  employeeId,
                  enrollId: nextEnrollId,
                  syncSource: 'RECRUITMENT_AUTO_ONBOARD',
                },
              );
            enrollId = created.enrollId;
            enrollmentId = created.enrollmentId;
            enrolledDevices += 1;
          }

          const envelope = this.biometricAdapter.buildSafeCommandEnvelope({
            cmd: 'setuserinfo',
            sn: device.serialNumber,
            enrollid: enrollId,
            name: safeName,
          });

          const dedupeKey = this.toHexDedupeKey(
            `onboard:${tenantId}:${employeeId}:${device.deviceId}:${enrollId}`,
          );

          const command = await this.integrationsRepository.queueDeviceCommand(
            tenantId,
            {
              deviceId: device.deviceId,
              cmd: safeCmd,
              enrollmentId,
              payloadRefJson: {
                cmd: envelope.cmd,
                sn: envelope.sn,
                enrollid: envelope.enrollid,
                name: envelope.name,
                employeeCode: event.employeeCode,
                applicationId: event.applicationId,
                source: 'RECRUITMENT_AUTO_ONBOARD',
              },
              dedupeKey,
            },
          );
          commands.push(command);
        } catch (deviceErr) {
          const safeMsg = this.telegramReporting.redactBotToken(
            deviceErr instanceof Error ? deviceErr.message : String(deviceErr),
          );
          errors.push(`device=${device.serialNumber}: ${safeMsg}`);
          this.logger.warn(
            `Auto biometric enrollment skipped for employee=${employeeId} device=${device.serialNumber}: ${safeMsg}`,
          );
        }
      }

      if (commands.length > 0) {
        await this.recordWormAuditSafe({
          tenantId,
          action: 'BIOMETRIC_AUTO_ENROLLMENT_QUEUED',
          actorUserId: event.actorUserId,
          entityId: employeeId,
          summaryEn: `Auto-enrolled converted hire ${event.employeeCode} and queued ${commands.length} setuserinfo command(s) across ${branchActiveDevices.length} active branch device(s)`,
          beforeState: null,
          afterState: {
            employeeId,
            employeeCode: event.employeeCode,
            applicationId: event.applicationId,
            branchId,
            enrolledDevices,
            queuedCommands: commands.length,
          },
        });
      }

      return {
        employeeId,
        branchId,
        enrolledDevices,
        queuedCommands: commands.length,
        commands,
        errors,
      };
    } catch (err) {
      const safeMsg = this.telegramReporting.redactBotToken(
        err instanceof Error ? err.message : String(err),
      );
      this.logger.warn(
        `Non-fatal recruitment biometric auto-enrollment failure for employee=${event?.employeeId}: ${safeMsg}`,
      );
      return {
        employeeId: String(event?.employeeId ?? ''),
        branchId: String(event?.branchId ?? ''),
        enrolledDevices,
        queuedCommands: commands.length,
        commands,
        errors: [...errors, safeMsg],
      };
    }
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
    actorUserId?: string,
  ): Promise<MaskedTelegramGroupConfigRecord> {
    const rawToken = (input.botTokenEnc ?? '').trim();
    const aad = FieldEncryptionService.formatAad(
      input.tenantId,
      'telegram_bot_configs',
      'bot_token_enc',
    );

    let encryptedToken: string;
    if (rawToken.length > 0) {
      if (
        rawToken.length > TELEGRAM_MAX_BOT_TOKEN_LENGTH ||
        hasControlChars(rawToken)
      ) {
        throw new BadRequestException(
          `botToken must be 1-${TELEGRAM_MAX_BOT_TOKEN_LENGTH} characters without control characters`,
        );
      }
      // Always encrypt user-supplied botToken with v2 AAD — never accept pre-encrypted v1/v2 blobs from HTTP callers
      encryptedToken = this.fieldEncryption.encryptTelegramToken(rawToken, aad);
    } else {
      const existing = await this.integrationsRepository.getTelegramGroupConfig(
        input.tenantId,
      );
      if (!existing || !existing.botTokenEnc?.trim()) {
        throw new BadRequestException(
          'botToken is required when creating initial Telegram bot configuration',
        );
      }
      // Upgrade legacy v1/plaintext envelopes transparently to v2 AAD on update
      if (this.fieldEncryption.isV2Encrypted(existing.botTokenEnc)) {
        encryptedToken = existing.botTokenEnc;
      } else {
        const legacyPlain = this.fieldEncryption.decryptTelegramToken(
          existing.botTokenEnc,
          aad,
        );
        encryptedToken = this.fieldEncryption.encryptTelegramToken(
          legacyPlain,
          aad,
        );
      }
    }

    const saved = await this.integrationsRepository.upsertTelegramGroupConfig({
      tenantId: input.tenantId,
      botTokenEnc: encryptedToken,
      botUsername: input.botUsername,
      hrGroupChatId: input.hrGroupChatId,
      isEnabled: input.isEnabled,
    });
    const masked = this.toMaskedTelegramConfig(saved);
    await this.recordWormAuditSafe({
      tenantId: input.tenantId,
      action: 'TELEGRAM_CONFIG_UPDATED',
      actorUserId,
      entityId: masked.configId,
      summaryEn: `Updated Telegram bot config @${masked.botUsername} (enabled=${String(masked.isEnabled)})`,
      beforeState: null,
      afterState: {
        configId: masked.configId,
        botUsername: masked.botUsername,
        hrGroupChatId: masked.hrGroupChatId,
        isEnabled: masked.isEnabled,
        botTokenMasked: masked.botTokenMasked,
      },
    });
    return masked;
  }

  async listTelegramOutbox(
    tenantId: string,
    query?: ListTelegramOutboxQuery,
  ): Promise<ListEnvelope<TelegramOutboxRecord>> {
    const boundedQuery =
      query?.limit !== undefined
        ? { ...query, limit: clampListLimit(query.limit, 25) }
        : query;
    const envelope = await this.integrationsRepository.listTelegramOutbox(
      tenantId,
      boundedQuery,
    );
    return {
      ...envelope,
      items: envelope.items.map((item) => {
        const otpRedacted = item.payloadJson?.otpRedacted === true;
        return {
          ...item,
          dedupeKey: this.telegramReporting.redactSensitiveOutboxText(
            item.dedupeKey,
          ),
          payloadJson: this.redactOutboxPayloadObject(
            item.payloadJson,
            item.messageType,
            otpRedacted,
          ),
          lastError: item.lastError
            ? this.telegramReporting.redactSensitiveOutboxText(item.lastError)
            : null,
        };
      }),
    };
  }

  private redactOutboxPayloadObject(
    payload: Record<string, unknown>,
    messageType: string,
    otpRedacted: boolean,
  ): Record<string, unknown> {
    const SAFE_META_KEYS = new Set(['channel', 'queuedAt']);
    const redactValue = (
      value: unknown,
      key: string | null,
      depth: number,
    ): unknown => {
      if (depth > 8 || value === null || value === undefined) {
        return value;
      }
      if (typeof value === 'string') {
        if (key !== null && SAFE_META_KEYS.has(key)) {
          return this.telegramReporting.redactSensitiveOutboxText(value);
        }
        return this.telegramReporting.redactSensitiveOutboxText(
          value,
          messageType,
          otpRedacted,
        );
      }
      if (Array.isArray(value)) {
        return value.map((entry) => redactValue(entry, null, depth + 1));
      }
      if (typeof value === 'object') {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
            continue;
          }
          out[k] = redactValue(v, k, depth + 1);
        }
        return out;
      }
      return value;
    };

    const sanitized = redactValue(payload, null, 0);
    return sanitized && typeof sanitized === 'object' && !Array.isArray(sanitized)
      ? (sanitized as Record<string, unknown>)
      : {};
  }

  private async prepareRedactedTelegramOutboxExportRows(
    tenantId: string,
    query?: ExportTelegramOutboxQuery,
  ): Promise<
    Array<{
      outboxId: string;
      chatId: string;
      messageType: string;
      status: string;
      retryCount: number;
      dedupeKey: string;
      messagePreview: string;
      lastError: string;
      createdAt: Date;
      updatedAt: Date;
    }>
  > {
    const rows =
      typeof this.integrationsRepository.exportTelegramOutbox === 'function'
        ? await this.integrationsRepository.exportTelegramOutbox(tenantId, {
            ...query,
            maxRows: DEFAULT_MAX_EXPORT_ROWS,
          })
        : (
            await this.integrationsRepository.listTelegramOutbox(tenantId, {
              q: query?.q,
              status: query?.status,
              dateFrom: query?.dateFrom,
              dateTo: query?.dateTo,
              sortBy: query?.sortBy,
              sortDir: query?.sortDir,
              limit: 200,
            })
          ).items;

    return rows.map((row) => {
      const rawPreview =
        typeof row.payloadJson.text === 'string'
          ? row.payloadJson.text
          : typeof row.payloadJson.body === 'string'
            ? row.payloadJson.body
            : '';
      const redactedPreview = this.telegramReporting.capMessageLength(
        this.telegramReporting.redactSensitiveOutboxText(
          rawPreview,
          row.messageType,
          row.payloadJson.otpRedacted === true,
        ),
        500,
      );
      const redactedError = row.lastError
        ? this.telegramReporting.redactSensitiveOutboxText(row.lastError)
        : '';
      const redactedDedupe = this.telegramReporting.redactSensitiveOutboxText(
        row.dedupeKey,
      );
      return {
        outboxId: row.outboxId,
        chatId: row.chatId,
        messageType: row.messageType,
        status: row.status,
        retryCount: row.retryCount,
        dedupeKey: redactedDedupe,
        messagePreview: redactedPreview,
        lastError: redactedError,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
      };
    });
  }

  async exportTelegramOutboxCsv(
    tenantId: string,
    query?: ExportTelegramOutboxQuery,
  ): Promise<string> {
    const redactedRows = await this.prepareRedactedTelegramOutboxExportRows(
      tenantId,
      query,
    );

    return buildUtf8BomCsv(
      TELEGRAM_OUTBOX_EXPORT_HEADERS,
      redactedRows.map((row) => [
        row.outboxId,
        row.chatId,
        row.messageType,
        row.status,
        row.retryCount,
        row.dedupeKey,
        row.messagePreview,
        row.lastError,
        row.createdAt,
        row.updatedAt,
      ]),
      { maxRows: DEFAULT_MAX_EXPORT_ROWS },
    );
  }

  async exportTelegramOutboxXlsx(
    tenantId: string,
    query?: ExportTelegramOutboxQuery,
  ): Promise<Buffer> {
    const redactedRows = await this.prepareRedactedTelegramOutboxExportRows(
      tenantId,
      query,
    );

    return buildStyledExcelWorkbook({
      sheetName: 'Telegram Outbox',
      title: 'NEXHR Telegram Outbox Delivery Log',
      subtitle:
        'Filtered delivery log (OTP codes, bot tokens, JWTs & Bearer/webhook secrets redacted)',
      columns: TELEGRAM_OUTBOX_EXPORT_XLSX_COLUMNS,
      rows: redactedRows,
      maxRows: DEFAULT_MAX_EXPORT_ROWS,
    });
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
    const safeText = this.telegramReporting.capMessageLength(
      message?.trim() || 'NEXHR Telegram integration test message',
    );
    const attempt = await this.integrationsRepository.logDeliveryAttempt({
      tenantId,
      channel: 'TELEGRAM',
      recipient,
      messageType: 'TEST_MESSAGE',
      dedupeKey,
      status: 'PENDING',
      payload: {
        text: safeText,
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
        const safeErr = this.telegramReporting.redactBotToken(
          err instanceof Error ? err.message : String(err),
        );
        this.logger.warn(
          `BullMQ notifications-dispatch enqueue skipped: ${safeErr}`,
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
  }): Promise<string | null> {
    if (!this.knowledgePrep) {
      return null;
    }
    const isHumanActor =
      !!input.actorUserId && isValidUuid(input.actorUserId);
    const actorId = isHumanActor ? input.actorUserId! : SYSTEM_ACTOR_UUID;
    try {
      const entry = await this.knowledgePrep.appendWormRecord({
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
      return entry?.entryId ?? null;
    } catch (err) {
      this.logger.warn(
        `WORM audit append failed for ${input.action} (tenant=${input.tenantId}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  private toHexDedupeKey(seed: string): string {
    return createHash('sha256').update(seed).digest('hex');
  }
}
