import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBody,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ALL_PERMISSION_TARGETS,
  SYSTEM_ROLE_KEYS,
} from '../../../common/constants/permissions.catalog';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import { assertNoPrototypePollution } from '../../../common/utils/prototype-pollution.util';
import { StrictUuidPipe, assertUuid } from '../../../common/utils/uuid.util';
import type { BreakGlassLeaseRecord } from '../data-access/interfaces/auth-rbac.repository.interface';
import { AuthIamService } from '../services/auth-iam.service';
import { DynamicRbacEngineService } from '../services/sub-modules/dynamic-rbac-engine.service';
import {
  BreakGlassLeaseResponseDto,
  CreateBreakGlassRequestDto,
  CreateRoleRequestDto,
  RbacEvaluateRequestDto,
  RbacEvaluateResponseDto,
  ReplaceRoleGrantsRequestDto,
  RevokeBreakGlassRequestDto,
  RoleGrantResponseDto,
  RoleResponseDto,
  createBreakGlassSchema,
  createRoleSchema,
  rbacEvaluateSchema,
  replaceRoleGrantsSchema,
  revokeBreakGlassSchema,
} from './dto/auth-iam.dto';
import {
  ROLES_EXPORT_FILENAME_BASE,
  buildRolesGrantsExportCsv,
  buildRolesGrantsExportXlsx,
} from './dto/rbac-export.dto';

const CANONICAL_PERMISSION_TARGETS: ReadonlySet<string> = new Set(
  ALL_PERMISSION_TARGETS,
);

const RESERVED_SYSTEM_ROLE_NAMES: ReadonlySet<string> = new Set(
  SYSTEM_ROLE_KEYS.map((key) => key.toUpperCase()),
);

@ApiTags('rbac')
@Controller()
export class RbacController {
  constructor(
    private readonly authIamService: AuthIamService,
    @Optional()
    private readonly dynamicRbac?: DynamicRbacEngineService,
  ) {}

  @Get('roles')
  @RequirePermission('rbac:roles:read', 'TENANT')
  @ApiOperation({
    summary: 'List all roles and full role grants in the active tenant',
  })
  @ApiOkResponse({ type: [RoleResponseDto] })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:roles:read permission',
  })
  async listRoles(
    @CurrentTenant() tenantId: string | null,
  ): Promise<RoleResponseDto[]> {
    const resolvedTenantId = this.requireTenant(tenantId);
    return this.authIamService.listRoles(resolvedTenantId);
  }

  @Get('roles/export')
  @RequirePermission('rbac:roles:read', 'TENANT')
  @ApiOperation({
    summary:
      'Export all tenant roles and permission grants as executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiQuery({
    name: 'format',
    enum: [...SPREADSHEET_FORMATS],
    required: false,
    type: String,
    description:
      'Output format: executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (.csv fallback).',
  })
  @ApiProduces(XLSX_MIME_TYPE, CSV_MIME_TYPE)
  @ApiOkResponse({
    description:
      'Executive styled .xlsx workbook (default) or UTF-8 BOM CSV export of tenant roles and permission grants',
    content: {
      [XLSX_MIME_TYPE]: { schema: { type: 'string', format: 'binary' } },
      [CSV_MIME_TYPE]: { schema: { type: 'string' } },
    },
  })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid export format or export row limit exceeded',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:roles:read permission',
  })
  async exportRoles(
    @CurrentTenant() tenantId: string | null,
    @Res() res: SpreadsheetHttpResponseLike,
    @Query('format') format?: string,
  ): Promise<void> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');
    const roles = await this.authIamService.listRoles(resolvedTenantId);

    if (resolvedFormat === 'csv') {
      const csvText = buildRolesGrantsExportCsv(resolvedTenantId, roles);
      sendSpreadsheetResponse(res, {
        format: 'csv',
        filenameBase: ROLES_EXPORT_FILENAME_BASE,
        csvText,
      });
      return;
    }

    const xlsxBuffer = await buildRolesGrantsExportXlsx(
      resolvedTenantId,
      roles,
    );
    sendSpreadsheetResponse(res, {
      format: 'xlsx',
      filenameBase: ROLES_EXPORT_FILENAME_BASE,
      xlsxBuffer,
    });
  }

  @Post('roles')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('rbac:roles:write', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Create a role in the active tenant' })
  @ApiBody({ type: CreateRoleRequestDto })
  @ApiCreatedResponse({ type: RoleResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid role payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description:
      'Missing rbac:roles:write (Sensitive) permission, reserved system role name, or PRM-13 escalation blocked',
  })
  @ApiConflictResponse({
    type: ProblemDetailsDto,
    description: 'Role name already exists in the active tenant',
  })
  async createRole(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<RoleResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const parsed = createRoleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid role payload.');
    }
    const normalizedRoleName = parsed.data.roleName.trim();
    if (RESERVED_SYSTEM_ROLE_NAMES.has(normalizedRoleName.toUpperCase())) {
      throw new ForbiddenException(
        `Cannot create a custom role using reserved system role name ${normalizedRoleName.toUpperCase()}.`,
      );
    }
    const normalizedPermissionStrings = this.normalizeAndAssertPermissionStrings(
      parsed.data.permissionStrings,
    );
    const created = await this.authIamService.createRole(
      resolvedTenantId,
      normalizedRoleName,
      normalizedPermissionStrings,
      actor.userId,
    );
    const rbacEngine =
      this.dynamicRbac ?? this.authIamService.getSubModules?.()?.dynamicRbac;
    if (rbacEngine) {
      await rbacEngine.recordRoleCreatedAudit({
        tenantId: resolvedTenantId,
        actorUserId: actor.userId,
        roleId: created.roleId,
        roleName: created.roleName,
        permissionStrings: created.permissionStrings,
      });
    }
    return created;
  }

  @Put('roles/:id/grants')
  @RequirePermission('rbac:grants:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Replace all grants on a role, enforce PRM-13 subset rules, and bump role_ver',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Target role UUID',
  })
  @ApiBody({ type: ReplaceRoleGrantsRequestDto })
  @ApiOkResponse({ type: [RoleGrantResponseDto] })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid role UUID or role grants payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description:
      'Missing rbac:grants:write (Sensitive) permission, immutable OWNER role, or PRM-13 escalation violation',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Role not found',
  })
  async replaceRoleGrants(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) roleId: string,
    @Body() body: unknown,
  ): Promise<RoleGrantResponseDto[]> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedRoleId = assertUuid(roleId, 'id');
    const parsed = replaceRoleGrantsSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid role grants payload.');
    }
    assertNoPrototypePollution(parsed.data.grants, 'grants');
    this.assertCatalogPermissions(
      parsed.data.grants.map((g) => g.permissionTarget),
    );
    return this.authIamService.replaceRoleGrants(
      resolvedTenantId,
      validatedRoleId,
      parsed.data.grants,
      actor.userId,
    );
  }

  @Post('rbac/evaluate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:evaluate', 'TENANT')
  @ApiOperation({
    summary: 'Evaluate an RBAC permission decision with explanation',
  })
  @ApiBody({ type: RbacEvaluateRequestDto })
  @ApiOkResponse({ type: RbacEvaluateResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid RBAC evaluate payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:evaluate permission',
  })
  async evaluate(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<RbacEvaluateResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const parsed = rbacEvaluateSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid RBAC evaluate payload.');
    }
    return this.authIamService.explainPermission({
      tenantId: resolvedTenantId,
      userId: parsed.data.userId ?? actor.userId,
      permissionTarget: parsed.data.permissionTarget,
      requestedScope: parsed.data.requestedScope,
      fieldSensitivity: parsed.data.fieldSensitivity,
    });
  }

  @Get('rbac/break-glass')
  @RequirePermission('rbac:break-glass:read', 'TENANT')
  @ApiOperation({ summary: 'List break-glass JIT leases in the active tenant' })
  @ApiOkResponse({ type: [BreakGlassLeaseResponseDto] })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:break-glass:read permission',
  })
  async listBreakGlass(
    @CurrentTenant() tenantId: string | null,
  ): Promise<BreakGlassLeaseResponseDto[]> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const leases =
      await this.authIamService.listBreakGlassLeases(resolvedTenantId);
    return leases.map((lease) => this.toBreakGlassResponseDto(lease));
  }

  @Post('rbac/break-glass')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('rbac:break-glass:request', 'TENANT')
  @ApiOperation({ summary: 'Request an emergency break-glass JIT lease' })
  @ApiBody({ type: CreateBreakGlassRequestDto })
  @ApiCreatedResponse({ type: BreakGlassLeaseResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid break-glass request payload or wildcard scope forbidden',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:break-glass:request permission',
  })
  async requestBreakGlass(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ): Promise<BreakGlassLeaseResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const parsed = createBreakGlassSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid break-glass request payload.');
    }
    const lease = await this.authIamService.requestBreakGlassLease({
      tenantId: resolvedTenantId,
      requesterUserId: actor.userId,
      reason: parsed.data.reason,
      ttlMinutes: parsed.data.ttlMinutes,
      grantedScopes: parsed.data.grantedScopes,
    });
    return this.toBreakGlassResponseDto(lease);
  }

  @Post('rbac/break-glass/:id/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:break-glass:approve', 'TENANT', 'Sensitive')
  @ApiOperation({ summary: 'Approve a pending break-glass lease (dual-custody)' })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Break-glass lease UUID',
  })
  @ApiOkResponse({ type: BreakGlassLeaseResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid break-glass lease UUID or TTL bounds',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Dual-custody violation or missing rbac:break-glass:approve (Sensitive) permission',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease not found',
  })
  @ApiConflictResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease is not in PENDING_APPROVAL status or has expired',
  })
  async approveBreakGlass(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) leaseId: string,
  ): Promise<BreakGlassLeaseResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedLeaseId = assertUuid(leaseId, 'id');
    const lease = await this.authIamService.approveBreakGlassLease(
      resolvedTenantId,
      validatedLeaseId,
      actor.userId,
    );
    return this.toBreakGlassResponseDto(lease);
  }

  @Post('rbac/break-glass/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:break-glass:revoke', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Revoke an active or pending break-glass JIT lease immediately',
  })
  @ApiParam({
    name: 'id',
    type: String,
    format: 'uuid',
    description: 'Break-glass lease UUID',
  })
  @ApiBody({ type: RevokeBreakGlassRequestDto, required: false })
  @ApiOkResponse({ type: BreakGlassLeaseResponseDto })
  @ApiBadRequestResponse({
    type: ProblemDetailsDto,
    description: 'Invalid break-glass lease UUID or revoke payload',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Missing rbac:break-glass:revoke (Sensitive) permission',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease not found',
  })
  @ApiConflictResponse({
    type: ProblemDetailsDto,
    description: 'Break-glass lease is already revoked or expired',
  })
  async revokeBreakGlass(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) leaseId: string,
    @Body() body?: unknown,
  ): Promise<BreakGlassLeaseResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedLeaseId = assertUuid(leaseId, 'id');
    const parsed = revokeBreakGlassSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Invalid break-glass revoke payload.');
    }
    const lease = await this.authIamService.revokeBreakGlassLease(
      resolvedTenantId,
      validatedLeaseId,
      actor.userId,
      parsed.data.reason,
    );
    return this.toBreakGlassResponseDto(lease);
  }

  private toBreakGlassResponseDto(
    lease: BreakGlassLeaseRecord,
  ): BreakGlassLeaseResponseDto {
    return {
      leaseId: lease.leaseId,
      tenantId: lease.tenantId,
      requesterUserId: lease.requesterUserId,
      approverUserId: lease.approverUserId,
      revokedByUserId: lease.revokedByUserId ?? null,
      revokedAt: lease.revokedAt ? lease.revokedAt.toISOString() : null,
      reason: lease.reason,
      ttlMinutes: lease.ttlMinutes,
      grantedScopes: lease.grantedScopes,
      status: lease.status,
      expiresAt: lease.expiresAt.toISOString(),
      createdAt: lease.createdAt.toISOString(),
    };
  }

  private requireTenant(tenantId: string | null): string {
    if (!tenantId || !tenantId.trim()) {
      throw new ForbiddenException('Active tenant context is required.');
    }
    return tenantId.trim();
  }

  private requireActor(
    user: AuthenticatedUser | undefined,
  ): AuthenticatedUser {
    if (!user?.userId?.trim()) {
      throw new ForbiddenException('Authenticated actor context is required.');
    }
    return user;
  }

  private normalizeAndAssertPermissionStrings(
    permissionStrings: string[],
  ): string[] {
    const normalized: string[] = [];
    const seen = new Set<string>();
    const targets: string[] = [];

    for (const raw of permissionStrings) {
      const trimmed = raw.trim();
      const isDeny = trimmed.startsWith('!');
      const target = isDeny ? trimmed.slice(1).trim() : trimmed;
      targets.push(target);

      const canonical = isDeny ? `!${target}` : target;
      if (!seen.has(canonical)) {
        seen.add(canonical);
        normalized.push(canonical);
      }
    }

    this.assertCatalogPermissions(targets);
    return normalized;
  }

  private assertCatalogPermissions(permissionTargets: string[]): void {
    for (const target of permissionTargets) {
      const trimmed = target.trim();
      if (!trimmed || !CANONICAL_PERMISSION_TARGETS.has(trimmed)) {
        throw new BadRequestException(
          `Unknown permission target '${trimmed}'. Permissions must be defined in the canonical catalog.`,
        );
      }
    }
  }
}
