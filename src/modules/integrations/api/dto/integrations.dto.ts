import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateBiometricDeviceDto {
  @ApiProperty({ description: 'Branch UUID where the device is installed' })
  branchId!: string;

  @ApiProperty({
    description: 'Unique hardware serial number',
    example: 'TM-AI06F-0001',
  })
  serialNumber!: string;

  @ApiPropertyOptional({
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

  @ApiPropertyOptional({ nullable: true, description: 'Firmware version' })
  firmwareVersion?: string | null;

  @ApiPropertyOptional({ default: true })
  isActive?: boolean;
}

export class UpdateBiometricDeviceDto {
  @ApiPropertyOptional({ description: 'Branch UUID' })
  branchId?: string;

  @ApiPropertyOptional({ nullable: true, description: 'Device hardware model' })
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

  @ApiPropertyOptional({ nullable: true, description: 'Firmware version' })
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

export class UpsertTelegramGroupConfigDto {
  @ApiProperty({
    description:
      'Telegram bot token (plaintext input is AES-256-GCM encrypted at rest via FieldEncryptionService)',
  })
  botToken!: string;

  @ApiProperty({ description: 'Bot username without leading @' })
  botUsername!: string;

  @ApiPropertyOptional({ nullable: true, description: 'HR group chat ID' })
  hrGroupChatId?: string | null;

  @ApiPropertyOptional({ default: true })
  isEnabled?: boolean;
}

export class SendTelegramTestMessageDto {
  @ApiPropertyOptional({
    nullable: true,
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
