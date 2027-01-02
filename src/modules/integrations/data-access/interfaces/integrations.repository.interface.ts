import type { ListEnvelope } from '../../../../common/dto/list-query.dto';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';

export const INTEGRATIONS_REPOSITORY = Symbol('INTEGRATIONS_REPOSITORY');

export interface ListDevicesQuery {
  q?: string;
  status?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  limit?: number;
}

export interface ExportDevicesQuery {
  q?: string;
  status?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  maxRows?: number;
}

export interface ListDeviceRawLogsQuery {
  q?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface ExportDeviceRawLogsQuery {
  q?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  maxRows?: number;
}

export interface ListTelegramOutboxQuery {
  q?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface ExportTelegramOutboxQuery {
  q?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  maxRows?: number;
}

export type IntegrationDeliveryChannel =
  | 'TELEGRAM'
  | 'SMS'
  | 'EMAIL'
  | 'WEBHOOK'
  | 'WEB_PUSH';

export type IntegrationDeliveryStatus =
  | 'PENDING'
  | 'SENDING'
  | 'SENT'
  | 'FAILED'
  | 'DEAD_LETTER';

export type DeviceCommandTypeValue =
  | 'SET_USER_INFO'
  | 'GET_USER_INFO'
  | 'GET_USER_LIST'
  | 'DELETE_USER'
  | 'GET_NEW_LOG'
  | 'GET_ALL_LOG'
  | 'SET_TIME';

export interface BiometricDeviceRecord {
  deviceId: string;
  tenantId: string;
  branchId: string;
  serialNumber: string;
  modelName: string | null;
  protocol: string;
  deviceStatus: string;
  syncMode: string;
  fieldMapProfile: string;
  hwFingerprint: string | null;
  allowedCidrs?: string[];
  firmwareVersion: string | null;
  lastSeenIp: string | null;
  lastHeartbeatAt?: Date | null;
  isActive: boolean;
  createdByUserId?: string | null;
}

export interface DeviceSoloOwnerOverrideEligibilityRecord {
  isActiveSystemDefaultOwner: boolean;
  activeOwnerCount: number;
  mfaEnabled: boolean;
  totpSecretEnc: string | null;
}

export interface CreateBiometricDeviceInput {
  branchId: string;
  serialNumber: string;
  modelName?: string | null;
  protocol?: string;
  syncMode?: string;
  fieldMapProfile?: string;
  hwFingerprint?: string | null;
  allowedCidrs?: string[];
  firmwareVersion?: string | null;
  isActive?: boolean;
}

export interface UpdateBiometricDeviceInput {
  branchId?: string;
  modelName?: string | null;
  protocol?: string;
  deviceStatus?: string;
  syncMode?: string;
  fieldMapProfile?: string;
  hwFingerprint?: string | null;
  allowedCidrs?: string[];
  firmwareVersion?: string | null;
  isActive?: boolean;
}

export interface QueueDeviceCommandInput {
  deviceId: string;
  cmd: DeviceCommandTypeValue;
  payloadRefJson?: Record<string, unknown> | null;
  dedupeKey: string;
  seqRef?: string | null;
  syncJobId?: string | null;
  enrollmentId?: string | null;
}

export interface DeviceCommandRecord {
  commandId: string;
  tenantId: string;
  deviceId: string;
  cmd: string;
  payloadRefJson: Record<string, unknown> | null;
  dedupeKey: string;
  status: string;
  attempts: number;
  lastError: string | null;
  createdAt: Date;
}

export interface BiometricRawLogRecord {
  rawLogId: string;
  tenantId: string;
  deviceId: string;
  deviceSn: string;
  enrollId: number;
  deviceTime: Date;
  verifyMode: number | null;
  inoutFlag: number | null;
  clockSuspect: boolean;
  mapStatus: string;
  receivedAt: Date;
}

export interface ActiveEmployeeDeviceEnrollmentRecord {
  enrollmentId: string;
  tenantId: string;
  employeeId: string;
  deviceId: string;
  deviceSerialNumber: string;
  enrollId: number;
}

export interface CreateEmployeeDeviceEnrollmentInput {
  deviceId: string;
  employeeId: string;
  enrollId: number;
  syncSource?: string;
}

export interface EmployeeDeviceEnrollmentRecord {
  enrollmentId: string;
  tenantId: string;
  employeeId: string;
  deviceId: string;
  enrollId: number;
  syncState: string;
  syncSource: string;
  lastPushedHash: string | null;
  syncedAt: Date | null;
  graceDeleteAt: Date | null;
  version: number;
  validFrom: Date;
  validTo: Date | null;
}

export interface TenantEmployeeLookupRecord {
  employeeId: string;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  status: string;
}

export interface DeviceActiveEnrollmentRecord {
  enrollmentId: string;
  tenantId: string;
  employeeId: string;
  deviceId: string;
  enrollId: number;
  syncSource: string;
  version: number;
  validFrom: Date;
}

export interface UpsertDeviceEnrollmentItemInput {
  employeeId: string;
  enrollId: number;
  syncSource: string;
}

export interface UpsertDeviceEnrollmentsBatchResult {
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
}

export interface UpsertTelegramGroupConfigInput {
  tenantId: string;
  botTokenEnc?: string | null;
  botUsername: string;
  hrGroupChatId: string | null;
  isEnabled?: boolean;
}

export interface PersistTelegramGroupConfigInput {
  tenantId: string;
  botTokenEnc: string;
  botUsername: string;
  hrGroupChatId: string | null;
  isEnabled?: boolean;
}

export interface TelegramGroupConfigRecord {
  configId: string;
  tenantId: string;
  botUsername: string;
  hrGroupChatId: string | null;
  isEnabled: boolean;
  updatedAt: Date;
}

export interface TelegramGroupConfigWithSecretRecord
  extends TelegramGroupConfigRecord {
  botTokenEnc: string;
}

export interface TelegramOutboxRecord {
  outboxId: string;
  tenantId: string;
  chatId: string;
  messageType: string;
  payloadJson: Record<string, unknown>;
  dedupeKey: string;
  status: string;
  retryCount: number;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface LogDeliveryAttemptInput {
  tenantId: string;
  channel: IntegrationDeliveryChannel;
  recipient: string;
  messageType: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  status: IntegrationDeliveryStatus;
  retryCount?: number;
  lastError?: string | null;
}

export interface DeliveryAttemptRecord {
  attemptId: string;
  tenantId: string;
  channel: IntegrationDeliveryChannel;
  recipient: string;
  status: IntegrationDeliveryStatus;
  retryCount: number;
  lastError: string | null;
  updatedAt: Date;
}

export interface CachedNbcRateRecord {
  effectiveDate: string;
  usdToKhr: string;
  source: string;
  fetchedAt: Date;
}

export interface BiometricDeviceReviewDetailsRecord extends BiometricDeviceRecord {
  branchName: string | null;
}

export interface ActivateDeviceInUowInput {
  tenantId: string;
  deviceId: string;
  actorUserId: string;
  workflowId: string;
  comment?: string | null;
  soloOwnerOverride?: boolean;
}

export interface QuarantineDeviceInUowInput {
  tenantId: string;
  deviceId: string;
  actorUserId: string;
  workflowId: string;
  reason?: string | null;
}

export interface UserTelegramLinkStatusRecord {
  userId: string;
  telegramChatId: string | null;
  telegramUsername: string | null;
  status: string;
}

export interface ConsumeTelegramLinkTokenInput {
  tokenHash: string;
  now: Date;
  chatId: string;
  username: string | null;
}

export interface ConsumeTelegramLinkTokenResult {
  status: 'LINKED' | 'INVALID_OR_EXPIRED' | 'CHAT_ALREADY_LINKED';
  userId?: string;
  telegramUsername?: string | null;
}

export interface TelegramLinkedUserRecord {
  userId: string;
  status: string;
  telegramChatId: string;
  telegramUsername: string | null;
  activeTenantIds: string[];
}

export interface TelegramCallbackWorkflowLookup {
  tenantId: string;
  workflowId: string;
  actionKey: string | null;
  targetEntityType: string;
  targetEntityId: string;
  targetVersion: number;
  decision: string;
  allowTelegramTap: boolean;
  requireStepUpMfa: boolean;
}

export interface IIntegrationsRepository {
  listDevices(
    tenantId: string,
    query?: ListDevicesQuery,
  ): Promise<BiometricDeviceRecord[]>;
  exportDevices?(
    tenantId: string,
    query?: ExportDevicesQuery,
  ): Promise<BiometricDeviceRecord[]>;
  findDeviceById(
    tenantId: string,
    deviceId: string,
  ): Promise<BiometricDeviceRecord | null>;
  findDeviceCreatorUserId?(
    tenantId: string,
    deviceId: string,
  ): Promise<string | null>;
  getSoloOwnerOverrideEligibility?(
    tenantId: string,
    userId: string,
  ): Promise<DeviceSoloOwnerOverrideEligibilityRecord | null>;
  findDeviceBySerial(
    serialNumber: string,
    tenantId?: string,
  ): Promise<BiometricDeviceRecord | null>;
  createDevice(
    tenantId: string,
    input: CreateBiometricDeviceInput,
  ): Promise<BiometricDeviceRecord>;
  updateDevice(
    tenantId: string,
    deviceId: string,
    input: UpdateBiometricDeviceInput,
  ): Promise<BiometricDeviceRecord | null>;
  queueDeviceCommand(
    tenantId: string,
    input: QueueDeviceCommandInput,
  ): Promise<DeviceCommandRecord>;
  listDeviceRawLogs(
    tenantId: string,
    deviceId: string,
    query?: ListDeviceRawLogsQuery,
  ): Promise<ListEnvelope<BiometricRawLogRecord>>;
  exportDeviceRawLogs?(
    tenantId: string,
    deviceId: string,
    query?: ExportDeviceRawLogsQuery,
  ): Promise<BiometricRawLogRecord[]>;
  listActiveEnrollmentsForEmployee(
    tenantId: string,
    employeeId: string,
  ): Promise<ActiveEmployeeDeviceEnrollmentRecord[]>;
  listActiveEnrollmentsForDevice?(
    tenantId: string,
    deviceId: string,
  ): Promise<DeviceActiveEnrollmentRecord[]>;
  findEmployeeById?(
    tenantId: string,
    employeeId: string,
  ): Promise<TenantEmployeeLookupRecord | null>;
  findEmployeesByCodes?(
    tenantId: string,
    employeeCodes: string[],
  ): Promise<TenantEmployeeLookupRecord[]>;
  createDeviceEnrollment(
    tenantId: string,
    input: CreateEmployeeDeviceEnrollmentInput,
  ): Promise<EmployeeDeviceEnrollmentRecord>;
  upsertDeviceEnrollmentsBatch?(
    tenantId: string,
    deviceId: string,
    items: UpsertDeviceEnrollmentItemInput[],
  ): Promise<UpsertDeviceEnrollmentsBatchResult>;
  getTelegramGroupConfig(
    tenantId: string,
  ): Promise<TelegramGroupConfigWithSecretRecord | null>;
  upsertTelegramGroupConfig(
    input: PersistTelegramGroupConfigInput,
  ): Promise<TelegramGroupConfigWithSecretRecord>;
  listTelegramOutbox(
    tenantId: string,
    query?: ListTelegramOutboxQuery,
  ): Promise<ListEnvelope<TelegramOutboxRecord>>;
  exportTelegramOutbox?(
    tenantId: string,
    query?: ExportTelegramOutboxQuery,
  ): Promise<TelegramOutboxRecord[]>;
  logDeliveryAttempt(
    input: LogDeliveryAttemptInput,
  ): Promise<DeliveryAttemptRecord>;
  getCachedNbcRate(
    tenantId: string,
    effectiveDate: string,
  ): Promise<CachedNbcRateRecord | null>;
  upsertNbcRate(
    tenantId: string,
    effectiveDate: string,
    usdToKhr: string,
    source: string,
  ): Promise<CachedNbcRateRecord>;
  findDeviceReviewDetailsInUow?(
    uow: UnitOfWork,
    tenantId: string,
    deviceId: string,
  ): Promise<BiometricDeviceReviewDetailsRecord | null>;
  activateDeviceInUow?(
    uow: UnitOfWork,
    input: ActivateDeviceInUowInput,
  ): Promise<BiometricDeviceRecord>;
  quarantineDeviceInUow?(
    uow: UnitOfWork,
    input: QuarantineDeviceInUowInput,
  ): Promise<BiometricDeviceRecord>;
  saveUserTelegramLinkToken?(
    userId: string,
    tokenHash: string,
    expiresAt: Date,
  ): Promise<void>;
  getUserTelegramLinkStatus?(
    userId: string,
  ): Promise<UserTelegramLinkStatusRecord | null>;
  unlinkUserTelegram?(
    userId: string,
    tenantId: string,
  ): Promise<{ unlinked: boolean; previousChatId: string | null }>;
  consumeUserTelegramLinkToken?(
    input: ConsumeTelegramLinkTokenInput,
  ): Promise<ConsumeTelegramLinkTokenResult>;
  findUserByTelegramChatId?(
    chatId: string,
  ): Promise<TelegramLinkedUserRecord | null>;
  findWorkflowTenantForTelegramCallback?(
    workflowId: string,
    candidateTenantIds: string[],
  ): Promise<TelegramCallbackWorkflowLookup | null>;
}
