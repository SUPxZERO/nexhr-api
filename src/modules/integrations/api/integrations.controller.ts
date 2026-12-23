import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IntegrationsService } from '../services/integrations.service';
import {
  CheckBiometricCommandDto,
  UpsertTelegramGroupConfigDto,
  ValidateWebhookTargetDto,
} from './dto/integrations.dto';

@ApiTags('integrations')
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly integrationsService: IntegrationsService) {}

  @Get('status')
  @ApiOperation({ summary: 'Get integrations module status and policies' })
  getStatus() {
    return this.integrationsService.getModuleStatus();
  }

  @Get('devices/:serialNumber')
  @ApiOperation({ summary: 'Lookup biometric device by serial number' })
  async getDeviceBySerial(@Param('serialNumber') serialNumber: string) {
    const device =
      await this.integrationsService.findDeviceBySerial(serialNumber);
    if (!device) {
      throw new NotFoundException(
        `Biometric device with serial "${serialNumber}" not found`,
      );
    }
    return {
      ...device,
      timmyProfile: this.integrationsService.getTimmyProfile(
        device.fieldMapProfile,
      ),
    };
  }

  @Post('devices/command-safety-check')
  @ApiOperation({
    summary: 'Verify a Timmy AiFace WS command against the factory-wipe blocklist',
  })
  checkCommandSafety(@Body() dto: CheckBiometricCommandDto) {
    return this.integrationsService.checkBiometricCommandSafety(dto.command);
  }

  @Put('telegram/config')
  @ApiOperation({ summary: 'Create or update tenant Telegram bot group config' })
  upsertTelegramConfig(@Body() dto: UpsertTelegramGroupConfigDto) {
    return this.integrationsService.upsertTelegramGroupConfig({
      tenantId: dto.tenantId,
      botTokenEnc: dto.botTokenEnc,
      botUsername: dto.botUsername,
      hrGroupChatId: dto.hrGroupChatId ?? null,
      isEnabled: dto.isEnabled ?? true,
    });
  }

  @Get('fx/nbc')
  @ApiOperation({
    summary: 'Get cached NBC USD/KHR official rate with manual fallback',
  })
  getNbcRate(@Query('date') date?: string) {
    const effectiveDate = date ?? new Date().toISOString().slice(0, 10);
    return this.integrationsService.getEffectiveNbcRate(effectiveDate);
  }

  @Post('egress/validate')
  @ApiOperation({ summary: 'Validate outbound webhook URL against SSRF policy' })
  validateEgress(@Body() dto: ValidateWebhookTargetDto) {
    return this.integrationsService.validateWebhookTarget(dto.url);
  }
}
