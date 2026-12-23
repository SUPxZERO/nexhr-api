export const INTEGRATIONS_REPOSITORY = Symbol('INTEGRATIONS_REPOSITORY');

export type IntegrationDeliveryChannel =
  | 'TELEGRAM'
  | 'SMS'
  | 'EMAIL'
  | 'WEBHOOK'
  | 'WEB_PUSH';

export type IntegrationDeliveryStatus =
  | 'PENDING'
  | 'SENT'
  | 'FAILED'
  | 'RETRYING';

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
  firmwareVersion: string | null;
  lastSeenIp: string | null;
  isActive: boolean;
}

export interface UpsertTelegramGroupConfigInput {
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

export interface IIntegrationsRepository {
  findDeviceBySerial(serialNumber: string): Promise<BiometricDeviceRecord | null>;
  upsertTelegramGroupConfig(
    input: UpsertTelegramGroupConfigInput,
  ): Promise<TelegramGroupConfigRecord>;
  logDeliveryAttempt(
    input: LogDeliveryAttemptInput,
  ): Promise<DeliveryAttemptRecord>;
  getCachedNbcRate(effectiveDate: string): Promise<CachedNbcRateRecord | null>;
}
