import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
} from '../../../common/decorators';
import { parseListQuery } from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { IntegrationsService } from '../services/integrations.service';
import {
  ApproveBiometricDeviceDto,
  BiometricDeviceResponseDto,
  BiometricDeviceWithProfileResponseDto,
  BiometricRawLogListEnvelopeDto,
  CheckBiometricCommandDto,
  CommandSafetyCheckResponseDto,
  CreateBiometricDeviceDto,
  CreateDeviceEnrollmentDto,
  DeviceCommandResponseDto,
  EgressValidationResponseDto,
  EmployeeDeviceEnrollmentResponseDto,
  IntegrationsModuleStatusResponseDto,
  ListDeviceRawLogsQueryDto,
  ListDevicesQueryDto,
  ListTelegramOutboxQueryDto,
  NbcFxRateRecordResponseDto,
  NbcFxRateResponseDto,
  QuarantineBiometricDeviceDto,
  QueueDeviceSyncCommandDto,
  SendTelegramTestMessageDto,
  TelegramGroupConfigResponseDto,
  TelegramOutboxListEnvelopeDto,
  TelegramTestDispatchResponseDto,
  UpdateBiometricDeviceDto,
  UpsertNbcFxRateDto,
  UpsertTelegramGroupConfigDto,
  ValidateWebhookTargetDto,
} from './dto/integrations.dto';

function requireTenantId(tenantId: string | null): string {
  const trimmed = tenantId?.trim();
  if (!trimmed) {
    throw new UnauthorizedException('Active tenant context is required');
  }
  return trimmed;
}

@ApiTags('integrations')
@ApiUnauthorizedResponse({
  description: 'Authentication or active tenant context required',
  type: ProblemDetailsDto,
})
@ApiForbiddenResponse({
  description: 'Insufficient RBAC permission or policy violation',
  type: ProblemDetailsDto,
})
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly integrationsService: IntegrationsService) {}

  @Get('status')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({ summary: 'Get integrations module status and policies' })
  @ApiOkResponse({
    description: 'Module status and active policies',
    type: IntegrationsModuleStatusResponseDto,
  })
  getStatus() {
    return this.integrationsService.getModuleStatus();
  }

  @Get('devices')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({ summary: 'List biometric devices for active tenant' })
  @ApiOkResponse({
    description: 'List of tenant biometric devices',
    type: BiometricDeviceResponseDto,
    isArray: true,
  })
  listDevices(
    @CurrentTenant() tenantId: string | null,
    @Query() query?: ListDevicesQueryDto,
  ) {
    return this.integrationsService.listDevices(requireTenantId(tenantId), {
      ...(query?.q !== undefined ? { q: query.q } : {}),
      ...(query?.status !== undefined ? { status: query.status } : {}),
      ...(query?.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query?.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
      ...(query?.limit !== undefined ? { limit: query.limit } : {}),
    });
  }

  @Post('devices')
  @RequirePermission('integrations:devices:write', 'TENANT')
  @ApiOperation({ summary: 'Register a new biometric device for active tenant' })
  @ApiCreatedResponse({
    description: 'Biometric device created',
    type: BiometricDeviceResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid device payload',
    type: ProblemDetailsDto,
  })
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
      hwFingerprint: dto.hwFingerprint,
      allowedCidrs: dto.allowedCidrs,
      firmwareVersion: dto.firmwareVersion,
      isActive: dto.isActive,
    });
  }

  @Post('devices/command-safety-check')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({
    summary: 'Verify a Timmy AiFace WS command against the factory-wipe blocklist',
  })
  @ApiCreatedResponse({
    description: 'Command safety check result',
    type: CommandSafetyCheckResponseDto,
  })
  checkCommandSafety(@Body() dto: CheckBiometricCommandDto) {
    return this.integrationsService.checkBiometricCommandSafety(dto.command);
  }

  @Get('devices/by-serial/:serialNumber')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({ summary: 'Lookup biometric device by serial number' })
  @ApiParam({ name: 'serialNumber', description: 'Device serial number' })
  @ApiOkResponse({
    description: 'Biometric device and Timmy profile',
    type: BiometricDeviceWithProfileResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  async getDeviceBySerial(
    @CurrentTenant() tenantId: string | null,
    @Param('serialNumber') serialNumber: string,
  ) {
    const device = await this.integrationsService.findDeviceBySerial(
      serialNumber,
      requireTenantId(tenantId),
    );
    if (!device) {
      throw new NotFoundException(
        `Biometric device with serial "${serialNumber}" not found`,
      );
    }
    return {
      ...device,
      allowedCidrs: device.allowedCidrs ?? [],
      timmyProfile: this.integrationsService.getTimmyProfile(
        device.fieldMapProfile,
      ),
    };
  }

  @Patch('devices/:id')
  @RequirePermission('integrations:devices:write', 'TENANT')
  @ApiOperation({ summary: 'Update a biometric device configuration' })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiOkResponse({
    description: 'Biometric device updated',
    type: BiometricDeviceResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  updateDevice(
    @CurrentTenant() tenantId: string | null,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateBiometricDeviceDto,
  ) {
    return this.integrationsService.updateDevice(
      requireTenantId(tenantId),
      id,
      dto,
    );
  }

  @Post('devices/:id/approve')
  @RequirePermission('integrations:devices:approve', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Approve and activate a pending/quarantined biometric device (optionally pinning hwFingerprint and allowedCidrs)',
  })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiOkResponse({
    description: 'Biometric device approved and activated',
    type: BiometricDeviceResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid CIDR or fingerprint payload',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  approveDevice(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto?: ApproveBiometricDeviceDto,
  ) {
    return this.integrationsService.approveDevice(
      requireTenantId(tenantId),
      id,
      dto,
      actorUserId,
    );
  }

  @Post('devices/:id/quarantine')
  @RequirePermission('integrations:devices:approve', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Quarantine and deactivate a biometric device, blocking all WebSocket/TCP gateway handshakes',
  })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiOkResponse({
    description: 'Biometric device quarantined',
    type: BiometricDeviceResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  quarantineDevice(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto?: QuarantineBiometricDeviceDto,
  ) {
    return this.integrationsService.quarantineDevice(
      requireTenantId(tenantId),
      id,
      dto?.reason,
      actorUserId,
    );
  }

  @Post('devices/:id/enrollments')
  @RequirePermission('integrations:devices:write', 'TENANT')
  @ApiOperation({
    summary: 'Register an employee biometric device enrollment',
  })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiCreatedResponse({
    description: 'Employee device enrollment created',
    type: EmployeeDeviceEnrollmentResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid enrollment payload or enrollId',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  createDeviceEnrollment(
    @CurrentTenant() tenantId: string | null,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateDeviceEnrollmentDto,
  ) {
    return this.integrationsService.createDeviceEnrollment(
      requireTenantId(tenantId),
      id,
      {
        employeeId: dto.employeeId,
        enrollId: dto.enrollId,
        syncSource: dto.syncSource,
      },
    );
  }

  @Post('devices/:id/sync-command')
  @RequirePermission('integrations:devices:write', 'TENANT')
  @ApiOperation({
    summary:
      'Queue a whitelisted biometric sync command (enforces factory-wipe blocklist)',
  })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiCreatedResponse({
    description: 'Command queued',
    type: DeviceCommandResponseDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  queueSyncCommand(
    @CurrentTenant() tenantId: string | null,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: QueueDeviceSyncCommandDto,
  ) {
    return this.integrationsService.queueDeviceSyncCommand(
      requireTenantId(tenantId),
      id,
      {
        command: dto.command,
        payloadRefJson: dto.payloadRefJson ?? null,
        dedupeKey: dto.dedupeKey,
      },
    );
  }

  @Get('devices/:id/raw-logs')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({ summary: 'List raw biometric logs for a device' })
  @ApiParam({ name: 'id', description: 'Biometric device UUID' })
  @ApiOkResponse({
    description: 'Paginated raw biometric logs envelope',
    type: BiometricRawLogListEnvelopeDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  listDeviceRawLogs(
    @CurrentTenant() tenantId: string | null,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query?: ListDeviceRawLogsQueryDto,
  ) {
    const raw = (query ?? {}) as unknown as Record<string, unknown>;
    const parsed = parseListQuery(raw);
    const status =
      typeof raw.status === 'string' && raw.status.trim().length > 0
        ? raw.status.trim()
        : undefined;
    return this.integrationsService.listDeviceRawLogs(
      requireTenantId(tenantId),
      id,
      {
        ...parsed,
        ...(status !== undefined ? { status } : {}),
      },
    );
  }

  @Get('telegram/config')
  @RequirePermission('integrations:telegram:read', 'TENANT')
  @ApiOperation({
    summary: 'Get active tenant Telegram bot config (token masked)',
  })
  @ApiOkResponse({
    description: 'Masked Telegram configuration (null if not configured)',
    type: TelegramGroupConfigResponseDto,
  })
  getTelegramConfig(@CurrentTenant() tenantId: string | null) {
    return this.integrationsService.getTelegramGroupConfig(
      requireTenantId(tenantId),
    );
  }

  @Put('telegram/config')
  @RequirePermission('integrations:telegram:write', 'TENANT')
  @ApiOperation({
    summary:
      'Create or update tenant Telegram bot group config (omitting botToken retains existing encrypted token)',
  })
  @ApiOkResponse({
    description: 'Saved config with masked token',
    type: TelegramGroupConfigResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Missing botToken on initial creation or invalid payload',
    type: ProblemDetailsDto,
  })
  upsertTelegramConfig(
    @CurrentTenant() tenantId: string | null,
    @Body() dto: UpsertTelegramGroupConfigDto,
  ) {
    return this.integrationsService.upsertTelegramGroupConfig({
      tenantId: requireTenantId(tenantId),
      botTokenEnc: dto.botToken ?? null,
      botUsername: dto.botUsername,
      hrGroupChatId: dto.hrGroupChatId ?? null,
      isEnabled: dto.isEnabled ?? true,
    });
  }

  @Get('telegram/outbox')
  @RequirePermission('integrations:telegram:read', 'TENANT')
  @ApiOperation({
    summary: 'List Telegram outbox delivery records for active tenant',
  })
  @ApiOkResponse({
    description: 'Paginated Telegram outbox envelope',
    type: TelegramOutboxListEnvelopeDto,
  })
  listTelegramOutbox(
    @CurrentTenant() tenantId: string | null,
    @Query() query?: ListTelegramOutboxQueryDto,
  ) {
    const raw = (query ?? {}) as unknown as Record<string, unknown>;
    const parsed = parseListQuery(raw);
    const status =
      typeof raw.status === 'string' && raw.status.trim().length > 0
        ? raw.status.trim()
        : undefined;
    return this.integrationsService.listTelegramOutbox(
      requireTenantId(tenantId),
      {
        ...parsed,
        ...(status !== undefined ? { status } : {}),
      },
    );
  }

  @Post('telegram/test')
  @RequirePermission('integrations:telegram:write', 'TENANT')
  @ApiOperation({
    summary:
      'Queue a test message in telegram_outbox and enqueue notifications-dispatch when available',
  })
  @ApiCreatedResponse({
    description: 'Test message queued',
    type: TelegramTestDispatchResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Missing chat ID configuration',
    type: ProblemDetailsDto,
  })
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
  @RequirePermission('integrations:fx:read', 'TENANT')
  @ApiOperation({
    summary:
      'Get published NBC USD/KHR official rate (fails closed with 422 if missing or out of bounds)',
  })
  @ApiQuery({
    name: 'date',
    required: false,
    description: 'Effective date (YYYY-MM-DD)',
  })
  @ApiOkResponse({
    description: 'Published NBC FX rate',
    type: NbcFxRateResponseDto,
  })
  @ApiUnprocessableEntityResponse({
    description: 'Missing, malformed date, or out-of-bounds NBC FX rate',
    type: ProblemDetailsDto,
  })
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
  @RequirePermission('integrations:fx:write', 'TENANT')
  @ApiOperation({
    summary:
      'Persist a validated NBC USD/KHR official rate ([3000, 6000]) and close prior open-ended validity window',
  })
  @ApiOkResponse({
    description: 'Persisted NBC FX rate',
    type: NbcFxRateRecordResponseDto,
  })
  @ApiUnprocessableEntityResponse({
    description:
      'Invalid effectiveDate (YYYY-MM-DD) or rate outside plausible [3000, 6000] bounds',
    type: ProblemDetailsDto,
  })
  upsertNbcRate(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Body() dto: UpsertNbcFxRateDto,
  ) {
    return this.integrationsService.upsertNbcRate(
      requireTenantId(tenantId),
      dto.effectiveDate,
      dto.usdToKhr,
      dto.source ?? 'MANUAL_PUBLISH',
      actorUserId,
    );
  }

  @Post('egress/validate')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({
    summary:
      'Validate outbound webhook URL against Rule 8 SSRF policy with DNS rebinding protection',
  })
  @ApiCreatedResponse({
    description: 'Egress URL validation result',
    type: EgressValidationResponseDto,
  })
  validateEgress(@Body() dto: ValidateWebhookTargetDto) {
    return this.integrationsService.validateWebhookTargetWithDns(dto.url);
  }
}
