import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// ---------------------------------------------------------------------------
// RFC 9457 Problem Details (Error Response Schema)
// ---------------------------------------------------------------------------

export class ProblemDetailsErrorDto {
  @ApiPropertyOptional({ description: 'Field name associated with the error' })
  field?: string;

  @ApiPropertyOptional({ description: 'Machine-readable error code' })
  code?: string;

  @ApiProperty({ description: 'Human-readable validation or domain error message' })
  message!: string;
}

export class ProblemDetailsDto {
  @ApiProperty({
    description: 'URI reference identifying the problem type',
    example: 'https://docs.nexhr.io/problems/http-403',
  })
  type!: string;

  @ApiProperty({
    description: 'Short, human-readable summary of the problem type',
    example: 'FORBIDDEN',
  })
  title!: string;

  @ApiProperty({ description: 'HTTP status code', example: 403 })
  status!: number;

  @ApiProperty({
    description: 'Human-readable explanation specific to this occurrence',
    example: 'Access denied (DENY_NO_PERMISSION) for integrations:devices:write.',
  })
  detail!: string;

  @ApiProperty({
    description: 'Request URI identifying the specific occurrence',
    example: '/api/v1/integrations/devices',
  })
  instance!: string;

  @ApiPropertyOptional({
    description: 'Optional list of granular validation errors',
    type: [ProblemDetailsErrorDto],
  })
  errors?: ProblemDetailsErrorDto[];
}

// ---------------------------------------------------------------------------
// Request DTOs
// ---------------------------------------------------------------------------

export class CreateBiometricDeviceDto {
  @ApiProperty({ description: 'Branch UUID where the device is installed' })
  branchId!: string;

  @ApiProperty({
    description: 'Unique hardware serial number',
    example: 'TM-AI06F-0001',
  })
  serialNumber!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Device hardware model',
    example: 'TM-AI06F',
    enum: ['TM-AI06F', 'TM20'],
    default: 'TM-AI06F',
  })
  modelName?: string | null;

  @ApiPropertyOptional({
    description: 'Biometric transport protocol',
    example: 'TIMMY_AIFACE_WS',
    default: 'TIMMY_AIFACE_WS',
  })
  protocol?: string;

  @ApiPropertyOptional({
    description: 'Device sync mode',
    example: 'MANUAL_ON_DEMAND',
    enum: ['AUTO_SYNC', 'MANUAL_ON_DEMAND', 'READ_ONLY_PULL'],
    default: 'MANUAL_ON_DEMAND',
  })
  syncMode?: string;

  @ApiPropertyOptional({
    description: 'Timmy JSON field map profile',
    example: 'TIMMY_V1',
    enum: ['TIMMY_V1', 'TIMMY_ALT'],
    default: 'TIMMY_V1',
  })
  fieldMapProfile?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Firmware version',
  })
  firmwareVersion?: string | null;

  @ApiPropertyOptional({ default: true })
  isActive?: boolean;
}

export class UpdateBiometricDeviceDto {
  @ApiPropertyOptional({ description: 'Branch UUID' })
  branchId?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Device hardware model',
  })
  modelName?: string | null;

  @ApiPropertyOptional({ description: 'Biometric transport protocol' })
  protocol?: string;

  @ApiPropertyOptional({
    description: 'Device lifecycle status',
    enum: ['PENDING_APPROVAL', 'ACTIVE', 'QUARANTINED', 'DECOMMISSIONED'],
  })
  deviceStatus?: string;

  @ApiPropertyOptional({
    description: 'Device sync mode',
    enum: ['AUTO_SYNC', 'MANUAL_ON_DEMAND', 'READ_ONLY_PULL'],
  })
  syncMode?: string;

  @ApiPropertyOptional({
    description: 'Timmy JSON field map profile',
    enum: ['TIMMY_V1', 'TIMMY_ALT'],
  })
  fieldMapProfile?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Firmware version',
  })
  firmwareVersion?: string | null;

  @ApiPropertyOptional({ description: 'Active flag' })
  isActive?: boolean;
}

export class QueueDeviceSyncCommandDto {
  @ApiProperty({
    description: 'Whitelisted Timmy AiFace command name',
    example: 'getnewlog',
  })
  command!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Optional command reference payload',
    type: Object,
  })
  payloadRefJson?: Record<string, unknown> | null;

  @ApiPropertyOptional({ description: 'Optional idempotency dedupe key' })
  dedupeKey?: string;
}

export class CreateDeviceEnrollmentDto {
  @ApiProperty({
    description: 'Employee UUID to enroll on the biometric device',
    example: '33333333-3333-4333-8333-333333333333',
  })
  employeeId!: string;

  @ApiProperty({
    description: 'Device-local positive integer enroll ID',
    example: 101,
  })
  enrollId!: number;

  @ApiPropertyOptional({
    description: 'Enrollment source tag',
    example: 'MANUAL',
    default: 'MANUAL',
  })
  syncSource?: string;
}

export class UpsertTelegramGroupConfigDto {
  @ApiProperty({
    description:
      'Telegram bot token (plaintext input is AES-256-GCM encrypted at rest via FieldEncryptionService)',
  })
  botToken!: string;

  @ApiProperty({ description: 'Bot username without leading @' })
  botUsername!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'HR group chat ID',
  })
  hrGroupChatId?: string | null;

  @ApiPropertyOptional({ default: true })
  isEnabled?: boolean;
}

export class SendTelegramTestMessageDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Optional target chat ID (defaults to tenant hrGroupChatId)',
  })
  chatId?: string | null;

  @ApiPropertyOptional({
    description: 'Optional test message body',
    example: 'NEXHR Telegram connectivity check',
  })
  message?: string;
}

export class UpsertNbcFxRateDto {
  @ApiProperty({
    description: 'Effective date in YYYY-MM-DD format',
    example: '2026-12-23',
  })
  effectiveDate!: string;

  @ApiProperty({
    description: 'Positive NBC official USD to KHR exchange rate',
    example: '4085',
  })
  usdToKhr!: string;

  @ApiPropertyOptional({
    description: 'Rate source label',
    example: 'NBC_DAILY_FX',
    default: 'MANUAL_PUBLISH',
  })
  source?: string;
}

export class CheckBiometricCommandDto {
  @ApiProperty({
    description: 'Timmy AiFace WebSocket command name to validate',
    example: 'setuserinfo',
  })
  command!: string;
}

export class ValidateWebhookTargetDto {
  @ApiProperty({
    description: 'Outbound webhook URL to check against egress SSRF policy',
    example: 'https://hooks.example.com/nexhr',
  })
  url!: string;
}

// ---------------------------------------------------------------------------
// Response DTOs (Explicit Typed 2xx OpenAPI Contracts)
// ---------------------------------------------------------------------------

export class BiometricTransportEndpointDto {
  @ApiProperty({ enum: ['WSS_443', 'WS_TCP_PROXY'] })
  scheme!: string;

  @ApiProperty({ enum: ['wss', 'ws'] })
  protocol!: string;

  @ApiProperty({ example: 443 })
  port!: number;

  @ApiProperty()
  description!: string;
}

export class IntegrationsModuleStatusResponseDto {
  @ApiProperty({ example: 'integrations' })
  module!: string;

  @ApiProperty({ type: [String], example: ['TM-AI06F', 'TM20'] })
  supportedModels!: string[];

  @ApiProperty({ type: [BiometricTransportEndpointDto] })
  transports!: BiometricTransportEndpointDto[];

  @ApiProperty({ type: [String] })
  blockedCommands!: string[];

  @ApiProperty({ type: [String] })
  blockedInternalHosts!: string[];

  @ApiProperty({ example: 10000 })
  circuitBreakerWindowMs!: number;
}

export class BiometricDeviceResponseDto {
  @ApiProperty()
  deviceId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  branchId!: string;

  @ApiProperty()
  serialNumber!: string;

  @ApiProperty({ nullable: true, type: String })
  modelName!: string | null;

  @ApiProperty()
  protocol!: string;

  @ApiProperty()
  deviceStatus!: string;

  @ApiProperty()
  syncMode!: string;

  @ApiProperty()
  fieldMapProfile!: string;

  @ApiProperty({ nullable: true, type: String })
  hwFingerprint!: string | null;

  @ApiProperty({ nullable: true, type: String })
  firmwareVersion!: string | null;

  @ApiProperty({ nullable: true, type: String })
  lastSeenIp!: string | null;

  @ApiProperty()
  isActive!: boolean;
}

export class TimmyFieldMapProfileDto {
  @ApiProperty({ enum: ['TIMMY_V1', 'TIMMY_ALT'] })
  profile!: string;

  @ApiProperty({ type: [String], example: ['TM-AI06F', 'TM20'] })
  supportedModels!: string[];

  @ApiProperty({ example: 'WEBSOCKET_JSON' })
  transport!: string;

  @ApiProperty({ type: [BiometricTransportEndpointDto] })
  transports!: BiometricTransportEndpointDto[];

  @ApiProperty({ example: 443 })
  defaultPort!: number;

  @ApiProperty({ example: 7788 })
  tcpProxyPort!: number;

  @ApiProperty({ enum: ['enrollid', 'enroll_id'] })
  enrollIdField!: string;

  @ApiProperty({ enum: ['record', 'records'] })
  recordField!: string;

  @ApiProperty({ enum: ['time', 'timestamp'] })
  timestampField!: string;

  @ApiProperty({ enum: ['mode', 'verify_mode'] })
  modeField!: string;

  @ApiProperty({ example: 50 })
  backupNumFace!: number;

  @ApiProperty({ example: 12 })
  backupNumDeleteAll!: number;

  @ApiProperty({ example: 'sn' })
  serialField!: string;
}

export class BiometricDeviceWithProfileResponseDto extends BiometricDeviceResponseDto {
  @ApiProperty({ type: TimmyFieldMapProfileDto })
  timmyProfile!: TimmyFieldMapProfileDto;
}

export class CommandSafetyCheckResponseDto {
  @ApiProperty()
  command!: string;

  @ApiProperty()
  allowed!: boolean;

  @ApiPropertyOptional({ type: String })
  reason?: string;
}

export class DeviceCommandResponseDto {
  @ApiProperty()
  commandId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  deviceId!: string;

  @ApiProperty()
  cmd!: string;

  @ApiProperty({ nullable: true, type: Object })
  payloadRefJson!: Record<string, unknown> | null;

  @ApiProperty()
  dedupeKey!: string;

  @ApiProperty()
  status!: string;

  @ApiProperty()
  attempts!: number;

  @ApiProperty({ nullable: true, type: String })
  lastError!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class EmployeeDeviceEnrollmentResponseDto {
  @ApiProperty()
  enrollmentId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  employeeId!: string;

  @ApiProperty()
  deviceId!: string;

  @ApiProperty()
  enrollId!: number;

  @ApiProperty()
  syncState!: string;

  @ApiProperty()
  syncSource!: string;

  @ApiProperty({ nullable: true, type: String })
  lastPushedHash!: string | null;

  @ApiProperty({ nullable: true, type: Date })
  syncedAt!: Date | null;

  @ApiProperty({ nullable: true, type: Date })
  graceDeleteAt!: Date | null;

  @ApiProperty()
  version!: number;

  @ApiProperty({ type: Date })
  validFrom!: Date;

  @ApiProperty({ nullable: true, type: Date })
  validTo!: Date | null;
}

export class BiometricRawLogResponseDto {
  @ApiProperty()
  rawLogId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  deviceId!: string;

  @ApiProperty()
  deviceSn!: string;

  @ApiProperty()
  enrollId!: number;

  @ApiProperty({ type: Date })
  deviceTime!: Date;

  @ApiProperty({ nullable: true, type: Number })
  verifyMode!: number | null;

  @ApiProperty({ nullable: true, type: Number })
  inoutFlag!: number | null;

  @ApiProperty()
  clockSuspect!: boolean;

  @ApiProperty()
  mapStatus!: string;

  @ApiProperty({ type: Date })
  receivedAt!: Date;
}

export class TelegramGroupConfigResponseDto {
  @ApiProperty()
  configId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  botUsername!: string;

  @ApiProperty({ nullable: true, type: String })
  hrGroupChatId!: string | null;

  @ApiProperty()
  isEnabled!: boolean;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiProperty()
  botTokenMasked!: string;
}

export class TelegramOutboxResponseDto {
  @ApiProperty()
  outboxId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty()
  chatId!: string;

  @ApiProperty()
  messageType!: string;

  @ApiProperty({ type: Object })
  payloadJson!: Record<string, unknown>;

  @ApiProperty()
  dedupeKey!: string;

  @ApiProperty()
  status!: string;

  @ApiProperty()
  retryCount!: number;

  @ApiProperty({ nullable: true, type: String })
  lastError!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class TelegramTestDispatchResponseDto {
  @ApiProperty()
  attemptId!: string;

  @ApiProperty()
  tenantId!: string;

  @ApiProperty({ enum: ['TELEGRAM', 'SMS', 'EMAIL', 'WEBHOOK', 'WEB_PUSH'] })
  channel!: string;

  @ApiProperty()
  recipient!: string;

  @ApiProperty({ enum: ['PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD_LETTER'] })
  status!: string;

  @ApiProperty()
  retryCount!: number;

  @ApiProperty({ nullable: true, type: String })
  lastError!: string | null;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiProperty({
    description: 'True when enqueued to BullMQ notifications-dispatch worker',
  })
  dispatched!: boolean;
}

export class NbcFxRateResponseDto {
  @ApiProperty({ example: '2026-12-23' })
  effectiveDate!: string;

  @ApiProperty({ example: '4085' })
  usdToKhr!: string;

  @ApiProperty({ example: 'NBC_DAILY_FX' })
  source!: string;
}

export class NbcFxRateRecordResponseDto extends NbcFxRateResponseDto {
  @ApiProperty({ type: Date })
  fetchedAt!: Date;
}

export class EgressValidationResponseDto {
  @ApiProperty()
  allowed!: boolean;

  @ApiPropertyOptional({ type: String })
  hostname?: string;

  @ApiPropertyOptional({ type: String })
  reason?: string;

  @ApiPropertyOptional({ type: [String] })
  resolvedAddresses?: string[];
}
