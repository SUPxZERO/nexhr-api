import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { ZodType } from 'zod';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { parseListQuery } from '../../../common/dto/list-query.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { DynamicConfigAuditService } from '../services/dynamic-config-audit.service';
import {
  AppendWormAuditDto,
  ChainVerificationResponseDto,
  PaginatedWormAuditLogsResponseDto,
  WormAuditEntryResponseDto,
  appendWormAuditSchema,
  exportWormAuditLogsQuerySchema,
  listWormAuditLogsQuerySchema,
} from './dto/dynamic-config-audit.dto';

function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new BadRequestException({
      message: 'Validation failed',
      errors: result.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return result.data;
}

function requireTenant(tenantId: string | null): string {
  if (!tenantId) {
    throw new BadRequestException('Active tenant context is required.');
  }
  return tenantId;
}

function requireUserId(user: AuthenticatedUser | undefined): string {
  if (!user?.userId) {
    throw new UnauthorizedException('Authenticated user context is required.');
  }
  return user.userId;
}

@ApiTags('audit-logs')
@ApiBearerAuth()
@ApiCookieAuth('cookieAuth')
@ApiBadRequestResponse({
  type: ProblemDetailsDto,
  description: 'Invalid request parameters or body',
})
@ApiUnauthorizedResponse({
  type: ProblemDetailsDto,
  description: 'Authentication required',
})
@ApiForbiddenResponse({
  type: ProblemDetailsDto,
  description: 'Insufficient permissions',
})
@Controller('audit-logs')
export class AuditLogsController {
  constructor(private readonly service: DynamicConfigAuditService) {}

  @Get()
  @RequirePermission('audit:worm:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'List WORM audit logs for the current tenant using ListEnvelope keyset pagination',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  @ApiQuery({ name: 'entityType', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'actorUserId', required: false, type: String })
  @ApiQuery({
    name: 'actorId',
    required: false,
    type: String,
    description: 'Alias for actorUserId filter.',
  })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    type: String,
    enum: ['tenantSeq', 'createdAt', 'action', 'entityType', 'actorUserId'],
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    type: String,
    enum: ['asc', 'desc'],
  })
  @ApiQuery({ name: 'cursor', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 25 })
  @ApiQuery({ name: 'includeFacets', required: false, type: Boolean })
  @ApiOkResponse({
    type: PaginatedWormAuditLogsResponseDto,
    description: 'ListEnvelope of WORM audit log entries',
  })
  listAuditLogs(
    @CurrentTenant() tenantId: string | null,
    @Query() query: Record<string, unknown>,
  ) {
    const parsedFilters = parseOrThrow(listWormAuditLogsQuerySchema, query);
    const listQuery = parseListQuery(query);
    const resolvedActorUserId =
      parsedFilters.actorUserId ?? parsedFilters.actorId;
    return this.service.listWormAuditLogs({
      tenantId: requireTenant(tenantId),
      ...(listQuery.q !== undefined ? { q: listQuery.q } : {}),
      ...(listQuery.dateFrom !== undefined
        ? { dateFrom: listQuery.dateFrom }
        : {}),
      ...(listQuery.dateTo !== undefined ? { dateTo: listQuery.dateTo } : {}),
      ...(parsedFilters.entityType !== undefined
        ? { entityType: parsedFilters.entityType }
        : {}),
      ...(parsedFilters.action !== undefined
        ? { action: parsedFilters.action }
        : {}),
      ...(resolvedActorUserId !== undefined
        ? { actorUserId: resolvedActorUserId }
        : {}),
      ...(listQuery.sortBy !== undefined ? { sortBy: listQuery.sortBy } : {}),
      sortDir: listQuery.sortDir,
      ...(listQuery.cursor !== undefined ? { cursor: listQuery.cursor } : {}),
      ...(parsedFilters.page !== undefined ? { page: parsedFilters.page } : {}),
      limit: listQuery.limit,
      includeFacets: listQuery.includeFacets,
    });
  }

  @Get('export')
  @RequirePermission('audit:worm:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Export filtered tenant WORM audit logs as executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv) with X-WORM-Chain-Head digest header',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiQuery({
    name: 'format',
    required: false,
    type: String,
    enum: [...SPREADSHEET_FORMATS],
    description:
      'Output format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'dateFrom', required: false, type: String })
  @ApiQuery({ name: 'dateTo', required: false, type: String })
  @ApiQuery({ name: 'entityType', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'actorUserId', required: false, type: String })
  @ApiQuery({
    name: 'actorId',
    required: false,
    type: String,
    description: 'Alias for actorUserId filter.',
  })
  @ApiQuery({
    name: 'sortBy',
    required: false,
    type: String,
    enum: ['tenantSeq', 'createdAt', 'action', 'entityType', 'actorUserId'],
  })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    type: String,
    enum: ['asc', 'desc'],
  })
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv) export of WORM audit logs with X-WORM-Chain-Head digest header',
    headers: {
      'X-WORM-Chain-Head': {
        description:
          'Latest SHA-256 rowHash of the tenant WORM audit chain (or 64-zero genesis hash when empty)',
        schema: { type: 'string' },
      },
      'Content-Disposition': {
        description: 'Sanitized attachment filename header',
        schema: { type: 'string' },
      },
    },
    content: {
      [XLSX_MIME_TYPE]: {
        schema: { type: 'string', format: 'binary' },
      },
      [CSV_MIME_TYPE]: {
        schema: { type: 'string' },
      },
    },
  })
  async exportAuditLogs(
    @CurrentTenant() tenantId: string | null,
    @Query('format') format?: string,
    @Query() query: Record<string, unknown> = {},
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string | void> {
    const parsedFilters = parseOrThrow(exportWormAuditLogsQuerySchema, {
      ...query,
      ...(format !== undefined ? { format } : {}),
    });
    const resolvedFormat = parseSpreadsheetFormat(parsedFilters.format, 'xlsx');
    const listQuery = parseListQuery(query);
    const resolvedActorUserId =
      parsedFilters.actorUserId ?? parsedFilters.actorId;
    const exported = await this.service.exportWormAuditLogs(
      {
        tenantId: requireTenant(tenantId),
        ...(listQuery.q !== undefined ? { q: listQuery.q } : {}),
        ...(listQuery.dateFrom !== undefined
          ? { dateFrom: listQuery.dateFrom }
          : {}),
        ...(listQuery.dateTo !== undefined ? { dateTo: listQuery.dateTo } : {}),
        ...(parsedFilters.entityType !== undefined
          ? { entityType: parsedFilters.entityType }
          : {}),
        ...(parsedFilters.action !== undefined
          ? { action: parsedFilters.action }
          : {}),
        ...(resolvedActorUserId !== undefined
          ? { actorUserId: resolvedActorUserId }
          : {}),
        ...(listQuery.sortBy !== undefined ? { sortBy: listQuery.sortBy } : {}),
        sortDir: listQuery.sortDir,
      },
      resolvedFormat,
    );

    if (res) {
      sendSpreadsheetResponse(res, {
        format: resolvedFormat,
        filenameBase: exported.filenameBase,
        xlsxBuffer: exported.xlsxBuffer,
        csvText: exported.csv,
        extraHeaders: {
          'X-WORM-Chain-Head': exported.chainHeadHash,
        },
      });
      return;
    }

    return resolvedFormat === 'xlsx'
      ? (exported.xlsxBuffer ?? Buffer.alloc(0))
      : (exported.csv ?? '');
  }

  @Get('verify')
  @RequirePermission('audit:worm:read', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Verify tenant SHA-256 WORM audit hash chain from genesis to head via PostgreSQL',
  })
  @ApiOkResponse({
    type: ChainVerificationResponseDto,
    description: 'Database-recomputed WORM SHA-256 chain verification result',
  })
  verifyWormChain(@CurrentTenant() tenantId: string | null) {
    return this.service.verifyTenantWormChain(requireTenant(tenantId));
  }

  @Post()
  @RequirePermission('audit:worm:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Append an immutable SHA-256-chained WORM audit entry (actorKind forced to HUMAN)',
  })
  @ApiBody({ type: AppendWormAuditDto })
  @ApiCreatedResponse({
    type: WormAuditEntryResponseDto,
    description: 'WORM audit entry appended',
  })
  appendWormAudit(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: AppendWormAuditDto,
  ) {
    const dto = parseOrThrow(appendWormAuditSchema, body);
    return this.service.appendWormAuditEntry({
      ...dto,
      tenantId: requireTenant(tenantId),
      actorUserId: requireUserId(user),
      // Prevent REST callers from spoofing SYSTEM or BOT actorKind
      actorKind: 'HUMAN',
    });
  }
}
