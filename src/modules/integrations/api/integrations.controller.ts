import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentTenant, CurrentUser } from '../../../common/decorators';
import { IntegrationsService } from '../services/integrations.service';
import {
  CheckBiometricCommandDto,
  CreateBiometricDeviceDto,
  QueueDeviceSyncCommandDto,
  SendTelegramTestMessageDto,
  UpdateBiometricDeviceDto,
  UpsertNbcFxRateDto,
  UpsertTelegramGroupConfigDto,
  ValidateWebhookTargetDto,
} from './dto/integrations.dto';

function requireTenantId(tenantId: string | null): string {
  if (!tenantId || !tenantId.trim()) {
    throw new UnauthorizedException('Active tenant context is required');
  }
  return tenantId;
}

@ApiTags('integrations')
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly integrationsService: IntegrationsService) {}

  @Get('status')
  @ApiOperation({ summary: 'Get integrations module status and policies' })
  @ApiResponse({ status: 200, description: 'Module status and active policies' })
  getStatus() {
    return this.integrationsService.getModuleStatus();
  }

  @Get('devices')
  @ApiOperation({ summary: 'List biometric devices for active tenant' })
  @ApiResponse({ status: 200, description: 'List of tenant biometric devices' })
  listDevices(@CurrentTenant() tenantId: string | null) {
    return this.integrationsService.listDevices(requireTenantId(tenantId));
  }

  @Post('devices')
  @ApiOperation({ summary: 'Register a new biometric device for active tenant' })
  @ApiResponse({ status: 201, description: 'Biometric device created' })
  createDevice(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: CreateBiometricDeviceDto,
  ) {
    return this.integrationsService.createDevice(requireTenantId(tenantId), {
      branchId: dto.branchId,
      serialNumber: dto.serialNumber,
      modelName: dto.modelName,
      protocol: dto.protocol,
      syncMode: dto.syncMode,
      fieldMapProfile: dto.fieldMapProfile,
      firmwareVersion: dto.firmwareVersion,
      isActive: dto.isActive,
    });
  }

  @Post('devices/command-safety-check')
  @ApiOperation({
    summary: 'Verify a Timmy AiFace WS command against the factory-wipe blocklist',
  })
  @ApiResponse({ status: 201, description: 'Command safety check result' })
  checkCommandSafety(@Body() dto: CheckBiometricCommandDto) {
    return this.integrationsService.checkBiometricCommandSafety(dto.command);
  }

  @Patch('devices/:id')
  @ApiOperation({ summary: 'Update a biometric device configuration' })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiResponse({ status: 200, description: 'Biometric device updated' })
  @ApiResponse({ status: 404, description: 'Biometric device not found' })
  updateDevice(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Body() dto: UpdateBiometricDeviceDto,
  ) {
    return this.integrationsService.updateDevice(
      requireTenantId(tenantId),
      id,
      dto,
    );
  }

  @Post('devices/:id/sync-command')
  @ApiOperation({
    summary: 'Queue a whitelisted biometric sync command (enforces factory-wipe blocklist)',
  })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiResponse({ status: 201, description: 'Command queued' })
  @ApiResponse({ status: 403, description: 'Command blocked by safety policy' })
  @ApiResponse({ status: 404, description: 'Biometric device not found' })
  queueSyncCommand(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Body() dto: QueueDeviceSyncCommandDto,
  ) {
    return this.integrationsService.queueDeviceSyncCommand(
      requireTenantId(tenantId),
      id,
      {
        command: dto.command,
        payloadRefJson: dto.payloadRefJson,
        dedupeKey: dto.dedupeKey,
      },
    );
  }

  @Get('devices/:id/raw-logs')
  @ApiOperation({ summary: 'List raw biometric logs for a device' })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiQuery({ name: 'limit', required: false, description: 'Max records (1-200)' })
  @ApiResponse({ status: 200, description: 'Raw biometric logs' })
  @ApiResponse({ status: 404, description: 'Biometric device not found' })
  listDeviceRawLogs(
    @CurrentTenant() tenantId: string | null,
    @Param('id') id: string,
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit ? Number.parseInt(limit, 10) : undefined;
    return this.integrationsService.listDeviceRawLogs(
      requireTenantId(tenantId),
      id,
      Number.isFinite(parsedLimit) ? parsedLimit : undefined,
    );
  }

  @Get('devices/:serialNumber')
  @ApiOperation({ summary: 'Lookup biometric device by serial number' })
  @ApiParam({ name: 'serialNumber', description: 'Device serial number' })
  @ApiResponse({ status: 200, description: 'Biometric device and Timmy profile' })
  @ApiResponse({ status: 404, description: 'Biometric device not found' })
  async getDeviceBySerial(
    @CurrentTenant() tenantId: string | null,
    @Param('serialNumber') serialNumber: string,
  ) {
    const device = await this.integrationsService.findDeviceBySerial(
      serialNumber,
      tenantId ?? undefined,
    );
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

  @Get('telegram/config')
  @ApiOperation({ summary: 'Get active tenant Telegram bot config (token masked)' })
  @ApiResponse({ status: 200, description: 'Masked Telegram configuration or null' })
  getTelegramConfig(@CurrentTenant() tenantId: string | null) {
    return this.integrationsService.getTelegramGroupConfig(
      requireTenantId(tenantId),
    );
  }

  @Put('telegram/config')
  @ApiOperation({ summary: 'Create or update tenant Telegram bot group config' })
  @ApiResponse({ status: 200, description: 'Saved config with masked token' })
  upsertTelegramConfig(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: UpsertTelegramGroupConfigDto,
  ) {
    return this.integrationsService.upsertTelegramGroupConfig({
      tenantId: requireTenantId(tenantId),
      botTokenEnc: dto.botToken,
      botUsername: dto.botUsername,
      hrGroupChatId: dto.hrGroupChatId ?? null,
      isEnabled: dto.isEnabled ?? true,
    });
  }

  @Get('telegram/outbox')
  @ApiOperation({ summary: 'List Telegram outbox delivery records for active tenant' })
  @ApiQuery({ name: 'limit', required: false, description: 'Max records (1-200)' })
  @ApiResponse({ status: 200, description: 'Telegram outbox entries' })
  listTelegramOutbox(
    @CurrentTenant() tenantId: string | null,
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit ? Number.parseInt(limit, 10) : undefined;
    return this.integrationsService.listTelegramOutbox(
      requireTenantId(tenantId),
      Number.isFinite(parsedLimit) ? parsedLimit : undefined,
    );
  }

  @Post('telegram/test')
  @ApiOperation({ summary: 'Queue a test message in telegram_outbox' })
  @ApiResponse({ status: 201, description: 'Test message queued' })
  @ApiResponse({ status: 400, description: 'Missing chat ID configuration' })
  sendTelegramTest(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Body() dto: SendTelegramTestMessageDto,
  ) {
    return this.integrationsService.queueTelegramTestMessage(
      requireTenantId(tenantId),
      actorUserId,
      dto.chatId,
      dto.message,
    );
  }

  @Get('fx/nbc')
  @ApiOperation({
    summary: 'Get published NBC USD/KHR official rate (fails closed with 422 if missing)',
  })
  @ApiQuery({
    name: 'date',
    required: false,
    description: 'Effective date (YYYY-MM-DD)',
  })
  @ApiResponse({ status: 200, description: 'Published NBC FX rate' })
  @ApiResponse({ status: 422, description: 'Missing or invalid NBC FX rate' })
  getNbcRate(
    @CurrentTenant() tenantId: string | null,
    @Query('date') date?: string,
  ) {
    const effectiveDate = date ?? new Date().toISOString().slice(0, 10);
    return this.integrationsService.getEffectiveNbcRate(
      requireTenantId(tenantId),
      effectiveDate,
    );
  }

  @Put('fx/nbc')
  @ApiOperation({ summary: 'Persist a validated positive NBC USD/KHR official rate' })
  @ApiResponse({ status: 200, description: 'Persisted NBC FX rate' })
  @ApiResponse({ status: 422, description: 'Rate must be a positive finite number' })
  upsertNbcRate(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: UpsertNbcFxRateDto,
  ) {
    return this.integrationsService.upsertNbcRate(
      requireTenantId(tenantId),
      dto.effectiveDate,
      dto.usdToKhr,
      dto.source ?? 'MANUAL_PUBLISH',
    );
  }

  @Post('egress/validate')
  @ApiOperation({ summary: 'Validate outbound webhook URL against Rule 8 SSRF policy' })
  @ApiResponse({ status: 201, description: 'Egress URL validation result' })
  validateEgress(@Body() dto: ValidateWebhookTargetDto) {
    return this.integrationsService.validateWebhookTarget(dto.url);
  }
}
