import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class UpsertTelegramGroupConfigDto {
  @ApiProperty({ description: 'Tenant UUID' })
  tenantId!: string;

  @ApiProperty({ description: 'Encrypted Telegram bot token' })
  botTokenEnc!: string;

  @ApiProperty({ description: 'Bot username without leading @' })
  botUsername!: string;

  @ApiPropertyOptional({ nullable: true, description: 'HR group chat ID' })
  hrGroupChatId?: string | null;

  @ApiPropertyOptional({ default: true })
  isEnabled?: boolean;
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
