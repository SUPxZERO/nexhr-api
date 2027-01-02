import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Injectable,
  NotFoundException,
  Optional,
  Param,
  Patch,
  type PipeTransform,
  Post,
  Put,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import {
  AllowAuthenticated,
  CurrentTenant,
  CurrentUser,
  Public,
  RequirePermission,
} from '../../../common/decorators';
import { Action } from '../../../common/decorators/action.decorator';
import { parseListQuery } from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import {
  SPREADSHEET_FORMATS,
  SpreadsheetFormatQueryDto,
} from '../../../common/dto/spreadsheet-io.dto';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { StrictUuidPipe } from '../../../common/utils/uuid.util';
import { IntegrationsService } from '../services/integrations.service';
import { TelegramSelfLinkService } from '../services/sub-modules/telegram-self-link.service';
import {
  ApproveBiometricDeviceDto,
  BiometricDeviceResponseDto,
  BiometricDeviceWithProfileResponseDto,
  BiometricRawLogListEnvelopeDto,
  BulkActionResponseDto,
  BulkDeviceActionDto,
  CheckBiometricCommandDto,
  CommandSafetyCheckResponseDto,
  CreateBiometricDeviceDto,
  CreateDeviceEnrollmentDto,
  DeviceCommandResponseDto,
  EgressValidationResponseDto,
  EmployeeDeviceEnrollmentResponseDto,
  ExportDeviceRawLogsQueryDto,
  ExportDevicesQueryDto,
  ExportTelegramOutboxQueryDto,
  ImportDeviceEnrollmentsCsvDto,
  ImportDeviceEnrollmentsCsvResponseDto,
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
  TelegramLinkStatusResponseDto,
  TelegramLinkTokenResponseDto,
  TelegramOutboxListEnvelopeDto,
  TelegramTestDispatchResponseDto,
  TelegramUnlinkResponseDto,
  TelegramWebhookResponseDto,
  TelegramWebhookUpdateDto,
  UpdateBiometricDeviceDto,
  UpsertNbcFxRateDto,
  UpsertTelegramGroupConfigDto,
  ValidateWebhookTargetDto,
} from './dto/integrations.dto';

const STRICT_SERIAL_NUMBER_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

@Injectable()
export class StrictSerialNumberPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > 64 ||
      hasControlChars(value) ||
      value.includes('..') ||
      !STRICT_SERIAL_NUMBER_REGEX.test(value)
    ) {
      throw new BadRequestException({
        type: 'https://docs.nexhr.io/problems/invalid-parameter',
        title: 'Bad Request',
        detail:
          'serialNumber must be 1-64 alphanumeric/._:- characters without control characters or traversal.',
        errors: [
          {
            field: 'serialNumber',
            code: 'INVALID_SERIAL_NUMBER',
            message:
              'serialNumber must be 1-64 alphanumeric/._:- characters without control characters or traversal.',
          },
        ],
      });
    }
    return value;
  }
}

function requireTenantId(tenantId: string | null): string {
  const trimmed = tenantId?.trim();
  if (!trimmed) {
    throw new UnauthorizedException('Active tenant context is required');
  }
  return trimmed;
}

function requireActorUserId(userId: string | undefined): string {
  const trimmed = userId?.trim();
  if (!trimmed) {
    throw new UnauthorizedException('Authenticated user context is required');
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
  constructor(
    private readonly integrationsService: IntegrationsService,
    @Optional()
    private readonly telegramSelfLinkService?: TelegramSelfLinkService,
  ) {}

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

  @Get('devices/export')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({
    summary:
      'Export filtered tenant biometric devices as styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) — excludes raw secrets and tokens',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'format', required: false, enum: [...SPREADSHEET_FORMATS] })
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx) or UTF-8 BOM CSV export of biometric devices (zero raw secrets/fingerprints)',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid format, query parameters, or export row limit exceeded',
    type: ProblemDetailsDto,
  })
  async exportDevices(
    @CurrentTenant() tenantId: string | null,
    @Query() query: ExportDevicesQueryDto,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenantId(tenantId);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');
    const filter = {
      ...(query?.q !== undefined ? { q: query.q } : {}),
      ...(query?.status !== undefined ? { status: query.status } : {}),
      ...(query?.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query?.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
    };

    if (format === 'xlsx') {
      const xlsxBuffer = await this.integrationsService.exportDevicesXlsx(
        resolvedTenantId,
        filter,
      );
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: 'nexhr-biometric-devices',
        xlsxBuffer,
      });
      return;
    }

    const csvText = await this.integrationsService.exportDevicesCsv(
      resolvedTenantId,
      filter,
    );
    sendSpreadsheetResponse(res, {
      format: 'csv',
      filenameBase: 'nexhr-biometric-devices',
      csvText,
    });
  }

  @Post('devices')
  @RequirePermission('integrations:devices:write', 'TENANT', 'Sensitive')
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
    @CurrentUser('userId') actorUserId: string | undefined,
    @Body() dto: CreateBiometricDeviceDto,
  ) {
    return this.integrationsService.createDevice(
      requireTenantId(tenantId),
      {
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
      },
      actorUserId,
    );
  }

  @Post('devices/bulk-action')
  @HttpCode(HttpStatus.OK)
  @Action('integrations.devices.approve')
  @ApiOperation({
    summary:
      'Execute bulk APPROVE (enforcing Four-Eyes SoD), QUARANTINE, or SYNC_TIME action across up to 200 unique tenant biometric devices with WORM audit',
  })
  @ApiBody({ type: BulkDeviceActionDto })
  @ApiOkResponse({
    description: 'Canonical per-item bulk device action summary',
    type: BulkActionResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid or duplicate device UUIDs or unsupported action',
    type: ProblemDetailsDto,
  })
  bulkDeviceAction(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Body() dto: BulkDeviceActionDto,
  ): Promise<BulkActionResponseDto> {
    return this.integrationsService.bulkDeviceAction(
      requireTenantId(tenantId),
      {
        ids: dto.ids,
        action: dto.action,
        reason: dto.reason,
        soloOwnerOverride: dto.soloOwnerOverride,
        overrideReason: dto.overrideReason,
        stepUpMfaCode: dto.stepUpMfaCode,
      },
      actorUserId,
    );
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
  @ApiParam({ name: 'serialNumber', description: 'Device serial number', type: String })
  @ApiOkResponse({
    description: 'Biometric device and Timmy profile',
    type: BiometricDeviceWithProfileResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Malformed serialNumber parameter',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  async getDeviceBySerial(
    @CurrentTenant() tenantId: string | null,
    @Param('serialNumber', new StrictSerialNumberPipe()) serialNumber: string,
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
  @RequirePermission('integrations:devices:write', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Update a biometric device configuration' })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Biometric device updated',
    type: BiometricDeviceResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid device UUID or update payload',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  updateDevice(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() dto: UpdateBiometricDeviceDto,
  ) {
    return this.integrationsService.updateDevice(
      requireTenantId(tenantId),
      id,
      dto,
      actorUserId,
    );
  }

  @Post('devices/:id/approve')
  @Action('integrations.devices.approve')
  @ApiOperation({
    summary:
      'Approve and activate a pending/quarantined biometric device enforcing Four-Eyes SoD (or audited Solo-Owner Step-Up MFA override) and optionally pinning hwFingerprint and allowedCidrs',
  })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Biometric device approved and activated',
    type: BiometricDeviceResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid UUID, CIDR, fingerprint payload, or missing solo-owner override reason',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  approveDevice(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() dto?: ApproveBiometricDeviceDto,
  ) {
    return this.integrationsService.approveDevice(
      requireTenantId(tenantId),
      id,
      dto
        ? {
            hwFingerprint: dto.hwFingerprint,
            allowedCidrs: dto.allowedCidrs,
            soloOwnerOverride: dto.soloOwnerOverride,
            overrideReason: dto.overrideReason,
            stepUpMfaCode: dto.stepUpMfaCode,
          }
        : undefined,
      actorUserId,
    );
  }

  @Post('devices/:id/quarantine')
  @Action('integrations.devices.approve')
  @ApiOperation({
    summary:
      'Quarantine and deactivate a biometric device, blocking all WebSocket/TCP gateway handshakes',
  })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
  @ApiOkResponse({
    description: 'Biometric device quarantined',
    type: BiometricDeviceResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid device UUID or quarantine reason',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  quarantineDevice(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() dto?: QuarantineBiometricDeviceDto,
  ) {
    return this.integrationsService.quarantineDevice(
      requireTenantId(tenantId),
      id,
      dto?.reason,
      actorUserId,
    );
  }

  @Get('devices/:id/enrollments/import-template')
  @RequirePermission('integrations:devices:write', 'TENANT')
  @ApiOperation({
    summary:
      'Download 2-sheet Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) import template (employeeCode,deviceUserId,biometricMethod + biometricMethod dropdown + bilingual Instructions) for biometric device enrollments',
  })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'format', required: false, enum: [...SPREADSHEET_FORMATS] })
  @ApiOkResponse({
    description:
      '2-sheet Excel (.xlsx) workbook (Template with dropdown validation + bilingual EN/KH Instructions) or UTF-8 BOM CSV import template',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid device UUID or unsupported format parameter',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  async downloadDeviceEnrollmentImportTemplate(
    @CurrentTenant() tenantId: string | null,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Query() query: SpreadsheetFormatQueryDto,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenantId(tenantId);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');

    if (format === 'xlsx') {
      const xlsxBuffer =
        await this.integrationsService.getDeviceEnrollmentImportTemplateXlsx(
          resolvedTenantId,
          id,
        );
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: 'nexhr-device-enrollments-import-template',
        xlsxBuffer,
      });
      return;
    }

    const csvText =
      await this.integrationsService.getDeviceEnrollmentImportTemplateCsv(
        resolvedTenantId,
        id,
      );
    sendSpreadsheetResponse(res, {
      format: 'csv',
      filenameBase: 'nexhr-device-enrollments-import-template',
      csvText,
    });
  }

  @Post('devices/:id/enrollments/import')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('integrations:devices:import', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Import factory employee biometric device enrollments from Excel (.xlsx base64) or UTF-8 CSV with zip-bomb protection, dry-run preview, tenant employee validation, idempotent upsert, and WORM audit',
  })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
  @ApiBody({ type: ImportDeviceEnrollmentsCsvDto })
  @ApiOkResponse({
    description: 'Dry-run preview or committed biometric enrollment import summary',
    type: ImportDeviceEnrollmentsCsvResponseDto,
  })
  @ApiBadRequestResponse({
    description:
      'Invalid .xlsx/CSV payload, zip-safety violation, missing required headers, or row validation errors',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  importDeviceEnrollmentsCsv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() dto: ImportDeviceEnrollmentsCsvDto,
  ) {
    return this.integrationsService.importDeviceEnrollmentsCsv(
      requireTenantId(tenantId),
      id,
      {
        ...(dto.fileBase64 !== undefined ? { fileBase64: dto.fileBase64 } : {}),
        ...(dto.fileName !== undefined ? { fileName: dto.fileName } : {}),
        ...(dto.csvText !== undefined ? { csvText: dto.csvText } : {}),
        dryRun: dto.dryRun,
      },
      actorUserId,
    );
  }

  @Post('devices/:id/enrollments')
  @RequirePermission('integrations:devices:write', 'TENANT')
  @ApiOperation({
    summary: 'Register an employee biometric device enrollment',
  })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
  @ApiCreatedResponse({
    description: 'Employee device enrollment created',
    type: EmployeeDeviceEnrollmentResponseDto,
  })
  @ApiBadRequestResponse({
    description: 'Invalid enrollment payload or enrollId',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device or employee not found',
    type: ProblemDetailsDto,
  })
  createDeviceEnrollment(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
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
      actorUserId,
    );
  }

  @Post('devices/:id/sync-command')
  @RequirePermission('integrations:devices:write', 'TENANT')
  @ApiOperation({
    summary:
      'Queue a whitelisted biometric sync command (enforces factory-wipe blocklist and ACTIVE device gate)',
  })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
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
    @CurrentUser('userId') actorUserId: string | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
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
      actorUserId,
    );
  }

  @Get('devices/:id/raw-logs/export')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({
    summary:
      'Export filtered raw biometric attendance logs for a device as styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'format', required: false, enum: [...SPREADSHEET_FORMATS] })
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx) or UTF-8 BOM CSV export of device raw biometric logs',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({
    description:
      'Invalid device UUID, format, query parameters, or export limit exceeded',
    type: ProblemDetailsDto,
  })
  @ApiNotFoundResponse({
    description: 'Biometric device not found',
    type: ProblemDetailsDto,
  })
  async exportDeviceRawLogs(
    @CurrentTenant() tenantId: string | null,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Query() query: ExportDeviceRawLogsQueryDto,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenantId(tenantId);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');
    const filter = {
      ...(query?.q !== undefined ? { q: query.q } : {}),
      ...(query?.status !== undefined ? { status: query.status } : {}),
      ...(query?.dateFrom !== undefined ? { dateFrom: query.dateFrom } : {}),
      ...(query?.dateTo !== undefined ? { dateTo: query.dateTo } : {}),
      ...(query?.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query?.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
    };

    if (format === 'xlsx') {
      const xlsxBuffer =
        await this.integrationsService.exportDeviceRawLogsXlsx(
          resolvedTenantId,
          id,
          filter,
        );
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: 'nexhr-device-raw-logs',
        xlsxBuffer,
      });
      return;
    }

    const csvText = await this.integrationsService.exportDeviceRawLogsCsv(
      resolvedTenantId,
      id,
      filter,
    );
    sendSpreadsheetResponse(res, {
      format: 'csv',
      filenameBase: 'nexhr-device-raw-logs',
      csvText,
    });
  }

  @Get('devices/:id/raw-logs')
  @RequirePermission('integrations:devices:read', 'TENANT')
  @ApiOperation({ summary: 'List raw biometric logs for a device' })
  @ApiParam({
    name: 'id',
    description: 'Biometric device UUID',
    type: String,
    format: 'uuid',
  })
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
    @Param('id', new StrictUuidPipe('id')) id: string,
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
  @RequirePermission('integrations:telegram:write', 'TENANT', 'Sensitive')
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
    @CurrentUser('userId') actorUserId: string | undefined,
    @Body() dto: UpsertTelegramGroupConfigDto,
  ) {
    return this.integrationsService.upsertTelegramGroupConfig(
      {
        tenantId: requireTenantId(tenantId),
        botTokenEnc: dto.botToken ?? null,
        botUsername: dto.botUsername,
        hrGroupChatId: dto.hrGroupChatId ?? null,
        isEnabled: dto.isEnabled ?? true,
      },
      actorUserId,
    );
  }

  @Get('telegram/outbox/export')
  @RequirePermission('integrations:telegram:read', 'TENANT')
  @ApiOperation({
    summary:
      'Export filtered Telegram outbox delivery records as styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) — OTPs, bot tokens, JWTs & secrets redacted',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({ name: 'format', required: false, enum: [...SPREADSHEET_FORMATS] })
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx) or UTF-8 BOM CSV export of redacted Telegram outbox records',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid format, query parameters, or export row limit exceeded',
    type: ProblemDetailsDto,
  })
  async exportTelegramOutbox(
    @CurrentTenant() tenantId: string | null,
    @Query() query: ExportTelegramOutboxQueryDto,
    @Res() res: SpreadsheetHttpResponseLike,
  ): Promise<void> {
    const resolvedTenantId = requireTenantId(tenantId);
    const format = parseSpreadsheetFormat(query?.format, 'xlsx');
    const filter = {
      ...(query?.q !== undefined ? { q: query.q } : {}),
      ...(query?.status !== undefined ? { status: query.status } : {}),
      ...(query?.dateFrom !== undefined ? { dateFrom: query.dateFrom } : {}),
      ...(query?.dateTo !== undefined ? { dateTo: query.dateTo } : {}),
      ...(query?.sortBy !== undefined ? { sortBy: query.sortBy } : {}),
      ...(query?.sortDir !== undefined ? { sortDir: query.sortDir } : {}),
    };

    if (format === 'xlsx') {
      const xlsxBuffer =
        await this.integrationsService.exportTelegramOutboxXlsx(
          resolvedTenantId,
          filter,
        );
      sendSpreadsheetResponse(res, {
        format: 'xlsx',
        filenameBase: 'nexhr-telegram-outbox',
        xlsxBuffer,
      });
      return;
    }

    const csvText = await this.integrationsService.exportTelegramOutboxCsv(
      resolvedTenantId,
      filter,
    );
    sendSpreadsheetResponse(res, {
      format: 'csv',
      filenameBase: 'nexhr-telegram-outbox',
      csvText,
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

  @Post('telegram/link-token')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Generate a single-use 10-minute QR deep-link token so the authenticated user can self-link personal Telegram notifications',
  })
  @ApiCreatedResponse({
    description: 'Single-use Telegram QR deep link generated',
    type: TelegramLinkTokenResponseDto,
  })
  issueTelegramLinkToken(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
  ) {
    if (!this.telegramSelfLinkService) {
      throw new BadRequestException('Telegram self-link service is not available');
    }
    return this.telegramSelfLinkService.issueLinkToken(
      requireTenantId(tenantId),
      requireActorUserId(actorUserId),
    );
  }

  @Get('telegram/link-status')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Lightweight polling endpoint returning whether the authenticated user has linked their personal Telegram chat',
  })
  @ApiOkResponse({
    description: 'Personal Telegram link status',
    type: TelegramLinkStatusResponseDto,
  })
  getTelegramLinkStatus(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
  ) {
    if (!this.telegramSelfLinkService) {
      throw new BadRequestException('Telegram self-link service is not available');
    }
    return this.telegramSelfLinkService.getLinkStatus(
      requireTenantId(tenantId),
      requireActorUserId(actorUserId),
    );
  }

  @Delete('telegram/link')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Unlink the authenticated user personal Telegram chat ID and username with WORM audit',
  })
  @ApiOkResponse({
    description: 'Telegram account unlinked',
    type: TelegramUnlinkResponseDto,
  })
  unlinkTelegram(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser('userId') actorUserId: string | undefined,
  ) {
    if (!this.telegramSelfLinkService) {
      throw new BadRequestException('Telegram self-link service is not available');
    }
    return this.telegramSelfLinkService.unlinkTelegram(
      requireTenantId(tenantId),
      requireActorUserId(actorUserId),
    );
  }

  @Post('telegram/webhook')
  @Public()
  @HttpCode(HttpStatus.OK)
  @ApiHeader({
    name: 'X-Telegram-Bot-Api-Secret-Token',
    required: true,
    description: 'Telegram Bot API webhook secret token verified fail-closed',
  })
  @ApiOperation({
    summary:
      'Inbound Telegram Bot webhook handling QR /start u_<token> self-linking and signed low-risk 1-tap approval callbacks',
  })
  @ApiBody({ type: TelegramWebhookUpdateDto })
  @ApiOkResponse({
    description: 'Webhook update handled cleanly',
    type: TelegramWebhookResponseDto,
  })
  handleTelegramWebhook(
    @Headers('x-telegram-bot-api-secret-token') secretTokenHeader: string | undefined,
    @Body() update: TelegramWebhookUpdateDto,
  ) {
    if (!this.telegramSelfLinkService) {
      throw new BadRequestException('Telegram self-link service is not available');
    }
    return this.telegramSelfLinkService.handleWebhookUpdate(
      secretTokenHeader,
      update,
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
  @RequirePermission('integrations:fx:write', 'TENANT', 'Sensitive')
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
