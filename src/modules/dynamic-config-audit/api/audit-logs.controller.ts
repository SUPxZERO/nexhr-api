import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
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
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { DynamicConfigAuditService } from '../services/dynamic-config-audit.service';
import {
  AppendWormAuditDto,
  ChainVerificationResponseDto,
  PaginatedWormAuditLogsResponseDto,
  WormAuditEntryResponseDto,
  appendWormAuditSchema,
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
    summary: 'List paginated WORM audit logs for the current tenant',
  })
  @ApiQuery({ name: 'entityType', required: false, type: String })
  @ApiQuery({ name: 'action', required: false, type: String })
  @ApiQuery({ name: 'actorUserId', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number, example: 1 })
  @ApiQuery({ name: 'limit', required: false, type: Number, example: 50 })
  @ApiOkResponse({
    type: PaginatedWormAuditLogsResponseDto,
    description: 'Paginated WORM audit log entries',
  })
  listAuditLogs(
    @CurrentTenant() tenantId: string | null,
    @Query() query: Record<string, unknown>,
  ) {
    const parsed = parseOrThrow(listWormAuditLogsQuerySchema, query);
    return this.service.listWormAuditLogs({
      ...parsed,
      tenantId: requireTenant(tenantId),
      page: parsed.page ?? 1,
      limit: parsed.limit ?? 50,
    });
  }

  @Get('verify')
  @RequirePermission('audit:worm:read')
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
    @Body() body: unknown,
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
