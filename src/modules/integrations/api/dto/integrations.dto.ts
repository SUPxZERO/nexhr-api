import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  registerDecorator,
  ValidateIf,
  ValidateNested,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';
import Decimal from 'decimal.js';
import {
  BulkActionResponseDto,
  BulkIdsRequestDto,
  BulkItemResultDto,
  BulkItemStatus,
} from '../../../../common/dto/bulk-action.dto';
import {
  createListEnvelopeDto,
  ListQueryDto,
  SortDirection,
} from '../../../../common/dto/list-query.dto';
import {
  ProblemDetailsDto,
  ProblemDetailsErrorDto,
} from '../../../../common/dto/problem-details.dto';
import {
  MAX_SPREADSHEET_BASE64_LENGTH,
  MAX_SPREADSHEET_CSV_TEXT_LENGTH,
  MAX_SPREADSHEET_FILENAME_LENGTH,
  SPREADSHEET_FORMATS,
  type SpreadsheetFormat,
} from '../../../../common/dto/spreadsheet-io.dto';
import { buildContentDispositionHeader } from '../../../../common/utils/csv-export.util';

export {
  BulkActionResponseDto,
  BulkItemResultDto,
  BulkItemStatus,
  ProblemDetailsDto,
  ProblemDetailsErrorDto,
};

export const DEVICES_EXPORT_CONTENT_DISPOSITION = buildContentDispositionHeader(
  'nexhr-biometric-devices.csv',
);
export const DEVICE_RAW_LOGS_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader('nexhr-device-raw-logs.csv');
export const TELEGRAM_OUTBOX_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader('nexhr-telegram-outbox.csv');
export const ENROLLMENTS_IMPORT_TEMPLATE_CONTENT_DISPOSITION =
  buildContentDispositionHeader('nexhr-device-enrollments-import-template.csv');

// ---------------------------------------------------------------------------
// Custom Validation Decorators (Strict Calendar Date, FX Rate, Prototype Keys)
// ---------------------------------------------------------------------------

const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const POSITIVE_DECIMAL_RATE_RE = /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/;
const STRICT_SERIAL_NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const NBC_MIN_RATE = new Decimal(3000);
const NBC_MAX_RATE = new Decimal(6000);
const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasForbiddenPrototypeKey(
  value: unknown,
  seen = new Set<object>(),
  depth = 0,
): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return false;
  }
  if (seen.has(value)) {
    return false;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenPrototypeKey(item, seen, depth + 1));
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return true;
    }
    if (
      hasForbiddenPrototypeKey(
        (value as Record<string, unknown>)[key],
        seen,
        depth + 1,
      )
    ) {
      return true;
    }
  }
  return false;
}

function IsValidCalendarDate(options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'isValidCalendarDate',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be a real calendar date in YYYY-MM-DD format`,
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'string') return false;
          const match = CALENDAR_DATE_RE.exec(value);
          if (!match) return false;
          const year = Number.parseInt(match[1], 10);
          const month = Number.parseInt(match[2], 10);
          const day = Number.parseInt(match[3], 10);
          if (year < 1990 || year > 2100) return false;
          const utc = new Date(Date.UTC(year, month - 1, day));
          return (
            utc.getUTCFullYear() === year &&
            utc.getUTCMonth() === month - 1 &&
            utc.getUTCDate() === day
          );
        },
      },
    });
  };
}

function IsPositiveNbcRate(options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'isPositiveNbcRate',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be a positive finite decimal between 3000 and 6000 (up to 6 decimal places)`,
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'string') return false;
          const trimmed = value.trim();
          if (!POSITIVE_DECIMAL_RATE_RE.test(trimmed)) return false;
          try {
            const dec = new Decimal(trimmed);
            return (
              dec.isFinite() &&
              dec.gt(0) &&
              dec.gte(NBC_MIN_RATE) &&
              dec.lte(NBC_MAX_RATE)
            );
          } catch {
            return false;
          }
        },
      },
    });
  };
}

function IsStrictSerialNumber(options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'isStrictSerialNumber',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must be 1-64 alphanumeric/._:- characters starting with alphanumeric and without ".." traversal`,
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          return (
            typeof value === 'string' &&
            STRICT_SERIAL_NUMBER_RE.test(value) &&
            !value.includes('..')
          );
        },
      },
    });
  };
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function NoControlChars(options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'noControlChars',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must not contain control characters`,
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          return typeof value === 'string' && !hasControlChars(value);
        },
      },
    });
  };
}

function NoPrototypeKeys(options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'noPrototypeKeys',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} must not contain __proto__, constructor, or prototype keys`,
        ...options,
      },
      validator: {
        validate(value: unknown): boolean {
          if (value === null || value === undefined) return true;
          return !hasForbiddenPrototypeKey(value);
        },
      },
    });
  };
}

function normalizeOptionalSpreadsheetFormat(value: unknown): unknown {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  return value;
}

function HasEnrollmentSpreadsheetPayload(options?: ValidationOptions) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'hasEnrollmentSpreadsheetPayload',
      target: object.constructor,
      propertyName,
      options: {
        message:
          'Either fileBase64 (.xlsx or .csv) or non-empty csvText must be provided',
        ...options,
      },
      validator: {
        validate(_value: unknown, args: ValidationArguments): boolean {
          const dto = args.object as {
            fileBase64?: unknown;
            csvText?: unknown;
          };
          const hasBase64 =
            typeof dto.fileBase64 === 'string' &&
            dto.fileBase64.trim().length > 0;
          const hasCsv =
            typeof dto.csvText === 'string' && dto.csvText.trim().length > 0;
          return hasBase64 || hasCsv;
        },
      },
    });
  };
}

// ---------------------------------------------------------------------------
// Canonical Layer-2 Enums (Zero @prisma/client imports in Layer 2)
// ---------------------------------------------------------------------------

/**
 * Legacy push-polling protocol is intentionally excluded from REST DTOs.
 */
export enum BiometricProtocolDtoEnum {
  TIMMY_AIFACE_WS = 'TIMMY_AIFACE_WS',
  TIMMY_AIFACE_HTTP = 'TIMMY_AIFACE_HTTP',
  TCP_RAW = 'TCP_RAW',
}

export enum DeviceSyncModeDtoEnum {
  AUTO_SYNC = 'AUTO_SYNC',
  MANUAL_ON_DEMAND = 'MANUAL_ON_DEMAND',
  READ_ONLY_PULL = 'READ_ONLY_PULL',
}

export enum DeviceStatusDtoEnum {
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  ACTIVE = 'ACTIVE',
  QUARANTINED = 'QUARANTINED',
  DECOMMISSIONED = 'DECOMMISSIONED',
}

export enum FieldMapProfileDtoEnum {
  TIMMY_V1 = 'TIMMY_V1',
  TIMMY_ALT = 'TIMMY_ALT',
  TM20 = 'TM20',
}

export enum SupportedBiometricModelDtoEnum {
  TM_AI06F = 'TM-AI06F',
  TM20 = 'TM20',
}

// ---------------------------------------------------------------------------
// Structured Nested Payload Schemas (Eliminates bare `type: Object` in OpenAPI)
// ---------------------------------------------------------------------------

export class DeviceCommandPayloadRefDto {
  [key: string]: unknown;

  @ApiPropertyOptional({
    type: String,
    description: 'Normalized Timmy command verb',
    example: 'setuserinfo',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  cmd?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Target device serial number',
    example: 'TM-AI06F-0001',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  sn?: string;

  @ApiPropertyOptional({
    type: Number,
    description: 'Device-local integer enroll ID',
    example: 101,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(999999999)
  enrollId?: number;

  @ApiPropertyOptional({
    type: String,
    description: 'Display name pushed to terminal',
    example: 'Sokha Chan',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @NoControlChars()
  name?: string;

  @ApiPropertyOptional({
    type: Number,
    description: 'Timmy credential slot (e.g. 50 for face, 12 for delete all)',
    example: 50,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(999)
  backupNum?: number;

  @ApiPropertyOptional({
    type: Number,
    description: 'Terminal privilege level (0 = user)',
    example: 0,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(99)
  admin?: number;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional credential reference or reason annotation',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  @NoControlChars()
  reason?: string;
}

export class TelegramOutboxPayloadDto {
  [key: string]: unknown;

  @ApiPropertyOptional({
    type: String,
    enum: ['TELEGRAM', 'SMS', 'EMAIL', 'WEBHOOK', 'WEB_PUSH'],
    example: 'TELEGRAM',
  })
  channel?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Message body text',
    example: 'NEXHR Telegram integration test message',
  })
  text?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Actor or system trigger identifier',
    example: 'system',
  })
  triggeredBy?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'ISO-8601 timestamp when queued',
    example: '2026-12-24T03:00:00.000Z',
  })
  queuedAt?: string;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Target HTTPS webhook URL when channel is WEBHOOK',
  })
  webhookUrl?: string | null;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'True once one-time OTP secrets have been scrubbed after delivery',
  })
  otpRedacted?: boolean;
}

// ---------------------------------------------------------------------------
// Request DTOs
// ---------------------------------------------------------------------------

export class CreateBiometricDeviceDto {
  @ApiProperty({
    type: String,
    description: 'Branch UUID where the device is installed',
  })
  @IsUUID()
  branchId!: string;

  @ApiProperty({
    type: String,
    description: 'Unique hardware serial number',
    example: 'TM-AI06F-0001',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @IsStrictSerialNumber()
  serialNumber!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Device hardware model',
    example: 'TM-AI06F',
    enum: SupportedBiometricModelDtoEnum,
    default: 'TM-AI06F',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  modelName?: string | null;

  @ApiPropertyOptional({
    type: String,
    enum: BiometricProtocolDtoEnum,
    description: 'Biometric transport protocol',
    example: BiometricProtocolDtoEnum.TIMMY_AIFACE_WS,
    default: BiometricProtocolDtoEnum.TIMMY_AIFACE_WS,
  })
  @IsOptional()
  @IsEnum(BiometricProtocolDtoEnum)
  protocol?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Device sync mode',
    example: DeviceSyncModeDtoEnum.MANUAL_ON_DEMAND,
    enum: DeviceSyncModeDtoEnum,
    default: DeviceSyncModeDtoEnum.MANUAL_ON_DEMAND,
  })
  @IsOptional()
  @IsEnum(DeviceSyncModeDtoEnum)
  syncMode?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Timmy JSON field map profile (includes TM20)',
    example: FieldMapProfileDtoEnum.TIMMY_V1,
    enum: FieldMapProfileDtoEnum,
    default: FieldMapProfileDtoEnum.TIMMY_V1,
  })
  @IsOptional()
  @IsEnum(FieldMapProfileDtoEnum)
  fieldMapProfile?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Pinned hardware fingerprint for WebSocket handshake authentication',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @NoControlChars()
  hwFingerprint?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'Optional per-device IPv4/IPv6 IP or CIDR allowlist',
    example: ['203.0.113.10/32'],
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  allowedCidrs?: string[];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Firmware version',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  firmwareVersion?: string | null;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateBiometricDeviceDto {
  @ApiPropertyOptional({ type: String, description: 'Branch UUID' })
  @IsOptional()
  @IsUUID()
  branchId?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Device hardware model',
    enum: SupportedBiometricModelDtoEnum,
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  modelName?: string | null;

  @ApiPropertyOptional({
    type: String,
    enum: BiometricProtocolDtoEnum,
    description: 'Biometric transport protocol',
  })
  @IsOptional()
  @IsEnum(BiometricProtocolDtoEnum)
  protocol?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Device lifecycle status',
    enum: DeviceStatusDtoEnum,
  })
  @IsOptional()
  @IsEnum(DeviceStatusDtoEnum)
  deviceStatus?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Device sync mode',
    enum: DeviceSyncModeDtoEnum,
  })
  @IsOptional()
  @IsEnum(DeviceSyncModeDtoEnum)
  syncMode?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Timmy JSON field map profile (includes TM20)',
    enum: FieldMapProfileDtoEnum,
  })
  @IsOptional()
  @IsEnum(FieldMapProfileDtoEnum)
  fieldMapProfile?: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Pinned hardware fingerprint for WebSocket handshake authentication',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @NoControlChars()
  hwFingerprint?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'Optional per-device IPv4/IPv6 IP or CIDR allowlist',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  allowedCidrs?: string[];

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Firmware version',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  firmwareVersion?: string | null;

  @ApiPropertyOptional({ type: Boolean, description: 'Active flag' })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ApproveBiometricDeviceDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Optional hardware fingerprint to pin while approving device',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @NoControlChars()
  hwFingerprint?: string | null;

  @ApiPropertyOptional({
    type: [String],
    description: 'Optional per-device IPv4/IPv6 CIDR allowlist to bind upon approval',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(64)
  @IsString({ each: true })
  @MaxLength(64, { each: true })
  allowedCidrs?: string[];

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Solo-Owner Four-Eyes override flag — ONLY permitted for sole active system-default OWNER tenants with verified Step-Up MFA and non-empty overrideReason.',
  })
  @IsOptional()
  @IsBoolean()
  soloOwnerOverride?: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description: 'Mandatory audit justification when soloOwnerOverride is true.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @NoControlChars()
  overrideReason?: string | null;

  @ApiPropertyOptional({
    type: String,
    example: '123456',
    description: '6-digit TOTP Step-Up MFA code required when soloOwnerOverride is true.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'stepUpMfaCode must be a 6-digit TOTP code',
  })
  stepUpMfaCode?: string;
}

export class QuarantineBiometricDeviceDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Optional security reason for quarantining the device',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @NoControlChars()
  reason?: string | null;
}

export class QueueDeviceSyncCommandDto {
  @ApiProperty({
    type: String,
    description: 'Whitelisted Timmy AiFace command name',
    example: 'getnewlog',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @NoControlChars()
  command!: string;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Optional command reference payload',
    type: DeviceCommandPayloadRefDto,
  })
  @IsOptional()
  @IsObject()
  @NoPrototypeKeys()
  @ValidateNested()
  @Type(() => DeviceCommandPayloadRefDto)
  payloadRefJson?: DeviceCommandPayloadRefDto | null;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional idempotency dedupe key',
  })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  @NoControlChars()
  dedupeKey?: string;
}

export class CreateDeviceEnrollmentDto {
  @ApiProperty({
    type: String,
    description: 'Employee UUID to enroll on the biometric device',
    example: '33333333-3333-4333-8333-333333333333',
  })
  @IsUUID()
  employeeId!: string;

  @ApiProperty({
    type: Number,
    description: 'Device-local positive integer enroll ID (1 to 999999999)',
    example: 101,
  })
  @IsInt()
  @Min(1)
  @Max(999999999)
  enrollId!: number;

  @ApiPropertyOptional({
    type: String,
    description: 'Enrollment source tag',
    example: 'MANUAL',
    default: 'MANUAL',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  @NoControlChars()
  syncSource?: string;
}

export class UpsertTelegramGroupConfigDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description:
      'Telegram bot token (AES-256-GCM encrypted at rest; omit or leave blank on update to retain existing token)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  @NoControlChars()
  botToken?: string | null;

  @ApiProperty({
    type: String,
    description: 'Bot username without leading @',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @Matches(/^[A-Za-z0-9_]+$/, {
    message: 'botUsername may only contain letters, numbers, and underscores',
  })
  botUsername!: string;

  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'HR group chat ID',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^(?:|-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/, {
    message: 'hrGroupChatId must be a numeric Telegram chat ID or @channel_username',
  })
  hrGroupChatId?: string | null;

  @ApiPropertyOptional({ type: Boolean, default: true })
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

export class SendTelegramTestMessageDto {
  @ApiPropertyOptional({
    nullable: true,
    type: String,
    description: 'Optional target chat ID (defaults to tenant hrGroupChatId)',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @Matches(/^(?:|-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/, {
    message: 'chatId must be a numeric Telegram chat ID or @channel_username',
  })
  chatId?: string | null;

  @ApiPropertyOptional({
    type: String,
    description: 'Optional test message body',
    example: 'NEXHR Telegram connectivity check',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  message?: string;
}

export class UpsertNbcFxRateDto {
  @ApiProperty({
    type: String,
    description: 'Effective date in YYYY-MM-DD format',
    example: '2026-12-23',
  })
  @IsString()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'effectiveDate must match YYYY-MM-DD format',
  })
  @IsValidCalendarDate()
  effectiveDate!: string;

  @ApiProperty({
    type: String,
    description: 'NBC official USD to KHR exchange rate within [3000, 6000]',
    example: '4085',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(32)
  @IsPositiveNbcRate()
  usdToKhr!: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Rate source label',
    example: 'NBC_DAILY_FX',
    default: 'MANUAL_PUBLISH',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  source?: string;
}

export class CheckBiometricCommandDto {
  @ApiProperty({
    type: String,
    description: 'Timmy AiFace WebSocket command name to validate',
    example: 'setuserinfo',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(64)
  @NoControlChars()
  command!: string;
}

export class ValidateWebhookTargetDto {
  @ApiProperty({
    type: String,
    description: 'Outbound webhook URL to check against egress SSRF policy',
    example: 'https://hooks.example.com/nexhr',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  @NoControlChars({ message: 'url must not contain control characters' })
  url!: string;
}

// ---------------------------------------------------------------------------
// Response DTOs (Explicit Typed 2xx OpenAPI Contracts)
// ---------------------------------------------------------------------------

export class BiometricTransportEndpointDto {
  @ApiProperty({ type: String, enum: ['WSS_443', 'WS_TCP_PROXY'] })
  scheme!: string;

  @ApiProperty({ type: String, enum: ['wss', 'ws'] })
  protocol!: string;

  @ApiProperty({ type: Number, example: 443 })
  port!: number;

  @ApiProperty({ type: String })
  description!: string;
}

export class IntegrationsModuleStatusResponseDto {
  @ApiProperty({ type: String, example: 'integrations' })
  module!: string;

  @ApiProperty({ type: [String], example: ['TM-AI06F', 'TM20'] })
  supportedModels!: string[];

  @ApiProperty({ type: [BiometricTransportEndpointDto] })
  transports!: BiometricTransportEndpointDto[];

  @ApiProperty({ type: [String] })
  blockedCommands!: string[];

  @ApiProperty({ type: [String] })
  blockedInternalHosts!: string[];

  @ApiProperty({ type: Number, example: 10000 })
  circuitBreakerWindowMs!: number;
}

export class BiometricDeviceResponseDto {
  @ApiProperty({ type: String })
  deviceId!: string;

  @ApiProperty({ type: String })
  tenantId!: string;

  @ApiProperty({ type: String })
  branchId!: string;

  @ApiProperty({ type: String })
  serialNumber!: string;

  @ApiProperty({ nullable: true, type: String })
  modelName!: string | null;

  @ApiProperty({ type: String, enum: BiometricProtocolDtoEnum })
  protocol!: string;

  @ApiProperty({ type: String, enum: DeviceStatusDtoEnum })
  deviceStatus!: string;

  @ApiProperty({ type: String, enum: DeviceSyncModeDtoEnum })
  syncMode!: string;

  @ApiProperty({ type: String, enum: FieldMapProfileDtoEnum })
  fieldMapProfile!: string;

  @ApiProperty({ nullable: true, type: String })
  hwFingerprint!: string | null;

  @ApiProperty({ type: [String] })
  allowedCidrs!: string[];

  @ApiProperty({ nullable: true, type: String })
  firmwareVersion!: string | null;

  @ApiProperty({ nullable: true, type: String })
  lastSeenIp!: string | null;

  @ApiPropertyOptional({ nullable: true, type: Date })
  lastHeartbeatAt?: Date | null;

  @ApiProperty({ type: Boolean })
  isActive!: boolean;
}

export class TimmyFieldMapProfileDto {
  @ApiProperty({ type: String, enum: FieldMapProfileDtoEnum })
  profile!: string;

  @ApiProperty({ type: [String], example: ['TM-AI06F', 'TM20'] })
  supportedModels!: string[];

  @ApiProperty({ type: String, example: 'WEBSOCKET_JSON' })
  transport!: string;

  @ApiProperty({ type: [BiometricTransportEndpointDto] })
  transports!: BiometricTransportEndpointDto[];

  @ApiProperty({ type: Number, example: 443 })
  defaultPort!: number;

  @ApiProperty({ type: Number, example: 7788 })
  tcpProxyPort!: number;

  @ApiProperty({ type: String, enum: ['enrollid', 'enroll_id'] })
  enrollIdField!: string;

  @ApiProperty({ type: String, enum: ['record', 'records'] })
  recordField!: string;

  @ApiProperty({ type: String, enum: ['time', 'timestamp'] })
  timestampField!: string;

  @ApiProperty({ type: String, enum: ['mode', 'verify_mode'] })
  modeField!: string;

  @ApiProperty({ type: Number, example: 50 })
  backupNumFace!: number;

  @ApiProperty({ type: Number, example: 12 })
  backupNumDeleteAll!: number;

  @ApiProperty({ type: String, example: 'sn' })
  serialField!: string;
}

export class BiometricDeviceWithProfileResponseDto extends BiometricDeviceResponseDto {
  @ApiProperty({ type: TimmyFieldMapProfileDto })
  timmyProfile!: TimmyFieldMapProfileDto;
}

export class CommandSafetyCheckResponseDto {
  @ApiProperty({ type: String })
  command!: string;

  @ApiProperty({ type: Boolean })
  allowed!: boolean;

  @ApiPropertyOptional({ type: String })
  reason?: string;
}

export class DeviceCommandResponseDto {
  @ApiProperty({ type: String })
  commandId!: string;

  @ApiProperty({ type: String })
  tenantId!: string;

  @ApiProperty({ type: String })
  deviceId!: string;

  @ApiProperty({ type: String })
  cmd!: string;

  @ApiProperty({ nullable: true, type: DeviceCommandPayloadRefDto })
  payloadRefJson!: DeviceCommandPayloadRefDto | null;

  @ApiProperty({ type: String })
  dedupeKey!: string;

  @ApiProperty({ type: String })
  status!: string;

  @ApiProperty({ type: Number })
  attempts!: number;

  @ApiProperty({ nullable: true, type: String })
  lastError!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class EmployeeDeviceEnrollmentResponseDto {
  @ApiProperty({ type: String })
  enrollmentId!: string;

  @ApiProperty({ type: String })
  tenantId!: string;

  @ApiProperty({ type: String })
  employeeId!: string;

  @ApiProperty({ type: String })
  deviceId!: string;

  @ApiProperty({ type: Number })
  enrollId!: number;

  @ApiProperty({ type: String })
  syncState!: string;

  @ApiProperty({ type: String })
  syncSource!: string;

  @ApiProperty({ nullable: true, type: String })
  lastPushedHash!: string | null;

  @ApiProperty({ nullable: true, type: Date })
  syncedAt!: Date | null;

  @ApiProperty({ nullable: true, type: Date })
  graceDeleteAt!: Date | null;

  @ApiProperty({ type: Number })
  version!: number;

  @ApiProperty({ type: Date })
  validFrom!: Date;

  @ApiProperty({ nullable: true, type: Date })
  validTo!: Date | null;
}

export class BiometricRawLogResponseDto {
  @ApiProperty({ type: String })
  rawLogId!: string;

  @ApiProperty({ type: String })
  tenantId!: string;

  @ApiProperty({ type: String })
  deviceId!: string;

  @ApiProperty({ type: String })
  deviceSn!: string;

  @ApiProperty({ type: Number })
  enrollId!: number;

  @ApiProperty({ type: Date })
  deviceTime!: Date;

  @ApiProperty({ nullable: true, type: Number })
  verifyMode!: number | null;

  @ApiProperty({ nullable: true, type: Number })
  inoutFlag!: number | null;

  @ApiProperty({ type: Boolean })
  clockSuspect!: boolean;

  @ApiProperty({ type: String })
  mapStatus!: string;

  @ApiProperty({ type: Date })
  receivedAt!: Date;
}

export class TelegramGroupConfigResponseDto {
  @ApiProperty({ type: String })
  configId!: string;

  @ApiProperty({ type: String })
  tenantId!: string;

  @ApiProperty({ type: String })
  botUsername!: string;

  @ApiProperty({ nullable: true, type: String })
  hrGroupChatId!: string | null;

  @ApiProperty({ type: Boolean })
  isEnabled!: boolean;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiProperty({ type: String })
  botTokenMasked!: string;
}

export class TelegramOutboxResponseDto {
  @ApiProperty({ type: String })
  outboxId!: string;

  @ApiProperty({ type: String })
  tenantId!: string;

  @ApiProperty({ type: String })
  chatId!: string;

  @ApiProperty({ type: String })
  messageType!: string;

  @ApiProperty({ type: TelegramOutboxPayloadDto })
  payloadJson!: TelegramOutboxPayloadDto;

  @ApiProperty({ type: String })
  dedupeKey!: string;

  @ApiProperty({ type: String })
  status!: string;

  @ApiProperty({ type: Number })
  retryCount!: number;

  @ApiProperty({ nullable: true, type: String })
  lastError!: string | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class TelegramTestDispatchResponseDto {
  @ApiProperty({ type: String })
  attemptId!: string;

  @ApiProperty({ type: String })
  tenantId!: string;

  @ApiProperty({
    type: String,
    enum: ['TELEGRAM', 'SMS', 'EMAIL', 'WEBHOOK', 'WEB_PUSH'],
  })
  channel!: string;

  @ApiProperty({ type: String })
  recipient!: string;

  @ApiProperty({
    type: String,
    enum: ['PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD_LETTER'],
  })
  status!: string;

  @ApiProperty({ type: Number })
  retryCount!: number;

  @ApiProperty({ nullable: true, type: String })
  lastError!: string | null;

  @ApiProperty({ type: Date })
  updatedAt!: Date;

  @ApiProperty({
    type: Boolean,
    description: 'True when enqueued to BullMQ notifications-dispatch worker',
  })
  dispatched!: boolean;
}

export class NbcFxRateResponseDto {
  @ApiProperty({ type: String, example: '2026-12-23' })
  effectiveDate!: string;

  @ApiProperty({ type: String, example: '4085' })
  usdToKhr!: string;

  @ApiProperty({ type: String, example: 'NBC_DAILY_FX' })
  source!: string;
}

export class NbcFxRateRecordResponseDto extends NbcFxRateResponseDto {
  @ApiProperty({ type: Date })
  fetchedAt!: Date;
}

export class ListDevicesQueryDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query matching serial, model, firmware, or IP.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @ApiPropertyOptional({
    enum: DeviceStatusDtoEnum,
    description: 'Filter by biometric device lifecycle status.',
  })
  @IsOptional()
  @IsEnum(DeviceStatusDtoEnum)
  status?: DeviceStatusDtoEnum;

  @ApiPropertyOptional({
    type: String,
    description:
      'Allowlisted sort field (createdAt, serialNumber, modelName, deviceStatus, protocol, isActive).',
    example: 'createdAt',
  })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  sortBy?: string;

  @ApiPropertyOptional({
    enum: SortDirection,
    default: SortDirection.DESC,
    description: 'Sort direction.',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;

  @ApiPropertyOptional({
    type: Number,
    minimum: 1,
    maximum: 200,
    description: 'Optional maximum number of devices to return.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ListDeviceRawLogsQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: ['PENDING', 'MAPPED', 'UNMAPPED_ENROLL_ID', 'POST_TERMINATION', 'DUPLICATE'],
    description: 'Filter raw logs by mapStatus.',
  })
  @IsOptional()
  @IsString()
  @IsIn(['PENDING', 'MAPPED', 'UNMAPPED_ENROLL_ID', 'POST_TERMINATION', 'DUPLICATE'])
  status?: string;
}

export class ListTelegramOutboxQueryDto extends ListQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: ['PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD_LETTER'],
    description: 'Filter outbox entries by delivery status.',
  })
  @IsOptional()
  @IsString()
  @IsIn(['PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD_LETTER'])
  status?: string;
}

export class BiometricRawLogListEnvelopeDto extends createListEnvelopeDto(
  BiometricRawLogResponseDto,
  'BiometricRawLogListEnvelope',
) {}

export class TelegramOutboxListEnvelopeDto extends createListEnvelopeDto(
  TelegramOutboxResponseDto,
  'TelegramOutboxListEnvelope',
) {}

export class EgressValidationResponseDto {
  @ApiProperty({ type: Boolean })
  allowed!: boolean;

  @ApiPropertyOptional({ type: String })
  hostname?: string;

  @ApiPropertyOptional({ type: String })
  reason?: string;

  @ApiPropertyOptional({ type: [String] })
  resolvedAddresses?: string[];
}

// ---------------------------------------------------------------------------
// Wave 6 Perspective 2 DTOs: Exports, Enrollment CSV Import & Bulk Device Actions
// ---------------------------------------------------------------------------

export class ExportDevicesQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }) => normalizeOptionalSpreadsheetFormat(value))
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;

  @ApiPropertyOptional({
    type: String,
    description: 'Bilingual search query matching serial, model, firmware, or IP.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @NoControlChars()
  q?: string;

  @ApiPropertyOptional({
    enum: DeviceStatusDtoEnum,
    description: 'Filter by biometric device lifecycle status.',
  })
  @IsOptional()
  @IsEnum(DeviceStatusDtoEnum)
  status?: DeviceStatusDtoEnum;

  @ApiPropertyOptional({
    type: String,
    enum: ['createdAt', 'serialNumber', 'modelName', 'deviceStatus', 'protocol', 'isActive'],
    description: 'Allowlisted sort field.',
    example: 'createdAt',
  })
  @IsOptional()
  @IsString()
  @IsIn(['createdAt', 'serialNumber', 'modelName', 'deviceStatus', 'protocol', 'isActive'])
  sortBy?: string;

  @ApiPropertyOptional({
    enum: SortDirection,
    default: SortDirection.DESC,
    description: 'Sort direction.',
  })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;
}

export class ExportDeviceRawLogsQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }) => normalizeOptionalSpreadsheetFormat(value))
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;

  @ApiPropertyOptional({ type: String, description: 'Search by serial number or enrollId.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @NoControlChars()
  q?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['PENDING', 'MAPPED', 'UNMAPPED_ENROLL_ID', 'POST_TERMINATION', 'DUPLICATE'],
    description: 'Filter raw logs by mapStatus.',
  })
  @IsOptional()
  @IsString()
  @IsIn(['PENDING', 'MAPPED', 'UNMAPPED_ENROLL_ID', 'POST_TERMINATION', 'DUPLICATE'])
  status?: string;

  @ApiPropertyOptional({ type: String, description: 'Inclusive lower receivedAt date (ISO-8601).' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  dateFrom?: string;

  @ApiPropertyOptional({ type: String, description: 'Inclusive upper receivedAt date (ISO-8601).' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  dateTo?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['receivedAt', 'deviceTime', 'enrollId', 'mapStatus', 'deviceSn'],
    description: 'Allowlisted sort field.',
  })
  @IsOptional()
  @IsString()
  @IsIn(['receivedAt', 'deviceTime', 'enrollId', 'mapStatus', 'deviceSn'])
  sortBy?: string;

  @ApiPropertyOptional({ enum: SortDirection, default: SortDirection.DESC })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;
}

export class ExportTelegramOutboxQueryDto {
  @ApiPropertyOptional({
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    default: 'xlsx',
    description:
      'Output spreadsheet format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
    example: 'xlsx',
  })
  @IsOptional()
  @Transform(({ value }) => normalizeOptionalSpreadsheetFormat(value))
  @IsIn(SPREADSHEET_FORMATS)
  format?: SpreadsheetFormat;

  @ApiPropertyOptional({ type: String, description: 'Search by chatId, messageType, dedupeKey, or error.' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  @NoControlChars()
  q?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD_LETTER'],
    description: 'Filter outbox entries by delivery status.',
  })
  @IsOptional()
  @IsString()
  @IsIn(['PENDING', 'SENDING', 'SENT', 'FAILED', 'DEAD_LETTER'])
  status?: string;

  @ApiPropertyOptional({ type: String, description: 'Inclusive lower createdAt date (ISO-8601).' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  dateFrom?: string;

  @ApiPropertyOptional({ type: String, description: 'Inclusive upper createdAt date (ISO-8601).' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @NoControlChars()
  dateTo?: string;

  @ApiPropertyOptional({
    type: String,
    enum: ['createdAt', 'updatedAt', 'status', 'messageType', 'chatId', 'retryCount'],
    description: 'Allowlisted sort field.',
  })
  @IsOptional()
  @IsString()
  @IsIn(['createdAt', 'updatedAt', 'status', 'messageType', 'chatId', 'retryCount'])
  sortBy?: string;

  @ApiPropertyOptional({ enum: SortDirection, default: SortDirection.DESC })
  @IsOptional()
  @IsEnum(SortDirection)
  sortDir?: SortDirection;
}

export enum BiometricEnrollmentMethodDtoEnum {
  FACE = 'FACE',
  FINGERPRINT = 'FINGERPRINT',
  CARD = 'CARD',
  PIN = 'PIN',
  PALM = 'PALM',
}

export enum DeviceEnrollmentImportRowActionDtoEnum {
  CREATE = 'CREATE',
  UPDATE = 'UPDATE',
  UNCHANGED = 'UNCHANGED',
  INVALID = 'INVALID',
}

export class ImportDeviceEnrollmentsCsvDto {
  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_BASE64_LENGTH,
    description:
      'Base64-encoded .xlsx (recommended) or .csv file payload (max 10 MB decoded / 14 MB base64) with required headers: employeeCode,deviceUserId,biometricMethod',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SPREADSHEET_BASE64_LENGTH)
  fileBase64?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_FILENAME_LENGTH,
    description:
      'Original uploaded filename (.xlsx or .csv) used for extension validation and format detection.',
    example: 'nexhr-device-enrollments-import-template.xlsx',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_SPREADSHEET_FILENAME_LENGTH)
  @NoControlChars()
  fileName?: string;

  @ApiPropertyOptional({
    type: String,
    maxLength: MAX_SPREADSHEET_CSV_TEXT_LENGTH,
    description:
      'UTF-8 CSV text fallback payload with required headers: employeeCode,deviceUserId,biometricMethod (optional when fileBase64 is supplied).',
    example: 'employeeCode,deviceUserId,biometricMethod\nEMP-001,101,FACE',
  })
  @ValidateIf(
    (o: ImportDeviceEnrollmentsCsvDto) =>
      !(typeof o.fileBase64 === 'string' && o.fileBase64.trim().length > 0) ||
      o.csvText !== undefined,
  )
  @IsString()
  @MaxLength(MAX_SPREADSHEET_CSV_TEXT_LENGTH)
  @HasEnrollmentSpreadsheetPayload()
  csvText?: string;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description: 'When true, validates and previews rows without modifying database state.',
  })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class DeviceEnrollmentImportRowPreviewDto {
  @ApiProperty({ type: Number, example: 1 })
  rowNumber!: number;

  @ApiProperty({ type: Number, example: 2 })
  lineNumber!: number;

  @ApiProperty({ type: String, example: 'EMP-001' })
  employeeCode!: string;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  resolvedEmployeeId!: string | null;

  @ApiPropertyOptional({ type: Number, nullable: true, example: 101 })
  deviceUserId!: number | null;

  @ApiProperty({ type: String, example: 'FACE' })
  biometricMethod!: string;

  @ApiProperty({
    enum: DeviceEnrollmentImportRowActionDtoEnum,
    enumName: 'DeviceEnrollmentImportRowActionDtoEnum',
    example: DeviceEnrollmentImportRowActionDtoEnum.CREATE,
  })
  action!: DeviceEnrollmentImportRowActionDtoEnum;

  @ApiProperty({ type: Boolean, example: true })
  valid!: boolean;

  @ApiProperty({ type: [String], example: [] })
  errors!: string[];
}

export class ImportDeviceEnrollmentsCsvResponseDto {
  @ApiProperty({ type: String, format: 'uuid' })
  deviceId!: string;

  @ApiProperty({ type: Boolean, example: false })
  dryRun!: boolean;

  @ApiProperty({ type: Boolean, example: true })
  valid!: boolean;

  @ApiProperty({ type: Number, example: 25 })
  totalRows!: number;

  @ApiProperty({ type: Number, example: 25 })
  validRows!: number;

  @ApiProperty({ type: Number, example: 0 })
  invalidRows!: number;

  @ApiProperty({ type: Number, example: 20 })
  createdCount!: number;

  @ApiProperty({ type: Number, example: 3 })
  updatedCount!: number;

  @ApiProperty({ type: Number, example: 2 })
  skippedCount!: number;

  @ApiPropertyOptional({ type: String, format: 'uuid', nullable: true })
  auditId!: string | null;

  @ApiProperty({ type: [DeviceEnrollmentImportRowPreviewDto] })
  rows!: DeviceEnrollmentImportRowPreviewDto[];
}

export enum BulkDeviceActionTypeDtoEnum {
  APPROVE = 'APPROVE',
  QUARANTINE = 'QUARANTINE',
  SYNC_TIME = 'SYNC_TIME',
}

export class BulkDeviceActionDto extends BulkIdsRequestDto {
  @ApiProperty({
    enum: BulkDeviceActionTypeDtoEnum,
    enumName: 'BulkDeviceActionTypeDtoEnum',
    description: 'Bulk lifecycle/sync action to apply to each selected biometric device.',
    example: BulkDeviceActionTypeDtoEnum.APPROVE,
  })
  @IsEnum(BulkDeviceActionTypeDtoEnum)
  action!: BulkDeviceActionTypeDtoEnum;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 255,
    description: 'Optional audit reason for quarantine, approval, or time sync.',
    example: 'Factory batch onboarding',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  @NoControlChars()
  reason?: string | null;

  @ApiPropertyOptional({
    type: Boolean,
    default: false,
    description:
      'Solo-Owner Four-Eyes override flag for bulk APPROVE — ONLY permitted for sole active system-default OWNER tenants with verified Step-Up MFA and non-empty overrideReason.',
  })
  @IsOptional()
  @IsBoolean()
  soloOwnerOverride?: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 500,
    description: 'Mandatory audit justification when soloOwnerOverride is true.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  @NoControlChars()
  overrideReason?: string | null;

  @ApiPropertyOptional({
    type: String,
    example: '123456',
    description: '6-digit TOTP Step-Up MFA code required when soloOwnerOverride is true.',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'stepUpMfaCode must be a 6-digit TOTP code',
  })
  stepUpMfaCode?: string;
}

export class TelegramLinkTokenResponseDto {
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description:
      'HyperPOS-style deep link URL for QR code scanning (null if tenant Telegram bot is not configured/enabled).',
    example: 'https://t.me/nexhr_approvals_bot?start=u_AbCdEf1234567890',
  })
  deepLinkUrl!: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'UTC ISO timestamp when the single-use QR link token expires (10 minutes TTL).',
    example: '2026-12-30T03:00:00.000Z',
  })
  expiresAt!: string;

  @ApiProperty({
    type: Boolean,
    description: 'Whether the active tenant has an enabled Telegram bot configured.',
    example: true,
  })
  botConfigured!: boolean;
}

export class TelegramLinkStatusResponseDto {
  @ApiProperty({
    type: Boolean,
    description: 'Whether the authenticated user has linked their personal Telegram chat.',
    example: true,
  })
  linked!: boolean;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Linked Telegram @username (without leading @) when available.',
    example: 'sokha_hr',
  })
  telegramUsername!: string | null;

  @ApiProperty({
    type: Boolean,
    description: 'Whether the active tenant has an enabled Telegram bot configured.',
    example: true,
  })
  botConfigured!: boolean;
}

export class TelegramUnlinkResponseDto {
  @ApiProperty({ type: Boolean, example: false })
  linked!: boolean;

  @ApiProperty({
    type: Boolean,
    description: 'True if an existing Telegram link was cleared.',
    example: true,
  })
  unlinked!: boolean;
}

export class TelegramWebhookActorDto {
  @ApiPropertyOptional({
    type: String,
    description: 'Telegram user/chat numeric ID (coerced safely from number or string).',
    example: '123456789',
  })
  @IsOptional()
  id?: string | number;

  @ApiPropertyOptional({ type: String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  username?: string;

  @ApiPropertyOptional({ type: String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  first_name?: string;

  @ApiPropertyOptional({ type: String, maxLength: 64 })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  last_name?: string;
}

export class TelegramWebhookDocumentDto {
  @ApiPropertyOptional({ type: String, maxLength: 256 })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  file_id?: string;

  @ApiPropertyOptional({ type: String, maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  file_unique_id?: string;

  @ApiPropertyOptional({ type: String, maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  file_name?: string;

  @ApiPropertyOptional({ type: String, maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  mime_type?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsInt()
  file_size?: number;
}

export class TelegramWebhookPhotoSizeDto {
  @ApiPropertyOptional({ type: String, maxLength: 256 })
  @IsOptional()
  @IsString()
  @MaxLength(256)
  file_id?: string;

  @ApiPropertyOptional({ type: String, maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  file_unique_id?: string;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsInt()
  width?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsInt()
  height?: number;

  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsInt()
  file_size?: number;
}

export class TelegramWebhookMessageDto {
  @ApiPropertyOptional({ type: String, maxLength: 4096 })
  @IsOptional()
  @IsString()
  @MaxLength(4096)
  text?: string;

  @ApiPropertyOptional({ type: String, maxLength: 1024 })
  @IsOptional()
  @IsString()
  @MaxLength(1024)
  caption?: string;

  @ApiPropertyOptional({ type: TelegramWebhookActorDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramWebhookActorDto)
  chat?: TelegramWebhookActorDto;

  @ApiPropertyOptional({ type: TelegramWebhookActorDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramWebhookActorDto)
  from?: TelegramWebhookActorDto;

  @ApiPropertyOptional({ type: TelegramWebhookDocumentDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramWebhookDocumentDto)
  document?: TelegramWebhookDocumentDto;

  @ApiPropertyOptional({ type: [TelegramWebhookPhotoSizeDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => TelegramWebhookPhotoSizeDto)
  photo?: TelegramWebhookPhotoSizeDto[];
}

export class TelegramWebhookCallbackQueryDto {
  @ApiPropertyOptional({ type: String, maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  id?: string;

  @ApiPropertyOptional({ type: String, maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  data?: string;

  @ApiPropertyOptional({ type: TelegramWebhookActorDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramWebhookActorDto)
  from?: TelegramWebhookActorDto;

  @ApiPropertyOptional({ type: TelegramWebhookMessageDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramWebhookMessageDto)
  message?: TelegramWebhookMessageDto;
}

export class TelegramWebhookUpdateDto {
  @ApiPropertyOptional({ type: Number })
  @IsOptional()
  @IsInt()
  update_id?: number;

  @ApiPropertyOptional({ type: TelegramWebhookMessageDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramWebhookMessageDto)
  message?: TelegramWebhookMessageDto;

  @ApiPropertyOptional({ type: TelegramWebhookCallbackQueryDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => TelegramWebhookCallbackQueryDto)
  callback_query?: TelegramWebhookCallbackQueryDto;
}

export class TelegramWebhookResponseDto {
  @ApiProperty({ type: Boolean, example: true })
  ok!: boolean;

  @ApiProperty({
    type: String,
    enum: [
      'START_LINK',
      'JOB_APPLY_START',
      'CV_ATTACHMENT_RECEIVED',
      'APPROVAL_CALLBACK',
      'IGNORED',
    ],
    example: 'START_LINK',
  })
  handled!:
    | 'START_LINK'
    | 'JOB_APPLY_START'
    | 'CV_ATTACHMENT_RECEIVED'
    | 'APPROVAL_CALLBACK'
    | 'IGNORED';

  @ApiPropertyOptional({ type: String })
  jobCode?: string | null;

  @ApiPropertyOptional({ type: String })
  fileId?: string;

  @ApiPropertyOptional({ type: Boolean })
  linked?: boolean;

  @ApiPropertyOptional({ type: Boolean })
  approved?: boolean;

  @ApiPropertyOptional({ type: String })
  workflowId?: string;

  @ApiPropertyOptional({ type: String })
  decision?: string;

  @ApiPropertyOptional({ type: String })
  code?: string;

  @ApiPropertyOptional({ type: String })
  replyText?: string;

  @ApiPropertyOptional({ type: String })
  callbackAnswer?: string;
}
