import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  type MessageEvent,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  Sse,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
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
import { EMPTY, fromEvent, type Observable } from 'rxjs';
import { filter, map } from 'rxjs/operators';
import {
  ALL_PERMISSION_TARGETS,
  SYSTEM_ROLE_KEYS,
} from '../../../common/constants/permissions.catalog';
import {
  AllowAuthenticated,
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
import {
  MODULE_METADATA,
  ROLE_PRESETS,
  buildHierarchicalCatalogTree,
} from '../../../core/registry';
import type { BreakGlassLeaseRecord } from '../data-access/interfaces/auth-rbac.repository.interface';
import { AuthIamService } from '../services/auth-iam.service';
import {
  DynamicRbacEngineService,
  RBAC_UPDATED_EVENT,
  type RbacUpdatedEventPayload,
} from '../services/sub-modules/dynamic-rbac-engine.service';
import { RbacManagementService } from '../services/sub-modules/rbac-management.service';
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
import {
  AssignUserRolesRequestDto,
  AssignUserRolesResponseDto,
  CloneRoleRequestDto,
  DeleteRoleResponseDto,
  PaginatedTenantUsersResponseDto,
  RbacCatalogResponseDto,
  RbacSimulateRequestDto,
  RbacSimulateResponseDto,
  ResetRoleResponseDto,
  UpdateRoleRequestDto,
  assignUserRolesSchema,
  cloneRoleSchema,
  listRbacUsersQuerySchema,
  simulateRbacSchema,
  updateRoleSchema,
} from './dto/rbac-studio.dto';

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
    @Optional()
    private readonly rbacManagement?: RbacManagementService,
    @Optional()
    private readonly eventEmitter?: EventEmitter2,
  ) {}

  @Sse('rbac/events')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Subscribe to real-time tenant RBAC version invalidation events (SSE)',
  })
  @ApiOkResponse({
    description:
      'Server-Sent Events stream emitting rbac:updated when tenant roles or grants change',
  })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  @ApiForbiddenResponse({
    type: ProblemDetailsDto,
    description: 'Active tenant context is required',
  })
  streamRbacEvents(
    @CurrentTenant() tenantId: string | null,
  ): Observable<MessageEvent> {
    const resolvedTenantId = this.requireTenant(tenantId);
    if (!this.eventEmitter) {
      return EMPTY;
    }
    return fromEvent<RbacUpdatedEventPayload>(
      this.eventEmitter,
      RBAC_UPDATED_EVENT,
    ).pipe(
      filter((payload) => payload?.tenantId === resolvedTenantId),
      map(
        (payload): MessageEvent => ({
          type: 'rbac:updated',
          data: {
            type: 'rbac:updated',
            rbacVersion: payload.rbacVersion,
            updatedAt: payload.updatedAt,
          },
        }),
      ),
    );
  }

  @Get('rbac/catalog')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Return hierarchical FeatureRegistry permission catalog, presets, and 3-Pack PII tiers',
  })
  @ApiOkResponse({ type: RbacCatalogResponseDto })
  @ApiUnauthorizedResponse({
    type: ProblemDetailsDto,
    description: 'Authentication required',
  })
  getRbacCatalog(): RbacCatalogResponseDto {
    if (this.rbacManagement) {
      return this.rbacManagement.getCatalog();
    }
    return {
      modules: MODULE_METADATA,
      tree: buildHierarchicalCatalogTree(),
      presets: ROLE_PRESETS,
      piiTiers: ['BASIC_DIRECTORY', 'IDENTITY_BANKING', 'COMPENSATION_PAYROLL'],
    };
  }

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

  @Patch('roles/:id')
  @RequirePermission('rbac:roles:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Update role metadata (bilingual names, descriptions, landing route)',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Target role UUID' })
  @ApiBody({ type: UpdateRoleRequestDto })
  @ApiOkResponse({ type: RoleResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid role UUID or metadata payload' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:roles:write (Sensitive) or immutable OWNER rename blocked' })
  @ApiNotFoundResponse({ type: ProblemDetailsDto, description: 'Role not found' })
  @ApiConflictResponse({ type: ProblemDetailsDto, description: 'Role name conflict or optimistic concurrency version mismatch' })
  async updateRole(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) roleId: string,
    @Body() body: unknown,
  ): Promise<RoleResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedRoleId = assertUuid(roleId, 'id');
    const parsed = updateRoleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid role update payload.');
    }
    return this.requireRbacManagement().updateRole(
      resolvedTenantId,
      validatedRoleId,
      parsed.data,
      actor.userId,
    );
  }

  @Delete('roles/:id')
  @RequirePermission('rbac:roles:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Delete an unused custom role (blocks system roles and in-use roles)',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Target role UUID' })
  @ApiOkResponse({ type: DeleteRoleResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid role UUID' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:roles:write (Sensitive) or system role cannot be deleted' })
  @ApiNotFoundResponse({ type: ProblemDetailsDto, description: 'Role not found' })
  @ApiConflictResponse({ type: ProblemDetailsDto, description: 'ROLE_IN_USE: Role is currently assigned to active members' })
  async deleteRole(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) roleId: string,
  ): Promise<DeleteRoleResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedRoleId = assertUuid(roleId, 'id');
    return this.requireRbacManagement().deleteRole(
      resolvedTenantId,
      validatedRoleId,
      actor.userId,
    );
  }

  @Post('roles/:id/clone')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('rbac:roles:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Clone an existing role and its grants into a new custom role (PRM-13 enforced)',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Source role UUID' })
  @ApiBody({ type: CloneRoleRequestDto })
  @ApiCreatedResponse({ type: RoleResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid role UUID or clone payload' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:roles:write (Sensitive), reserved role name, or PRM-13 escalation blocked' })
  @ApiNotFoundResponse({ type: ProblemDetailsDto, description: 'Source role not found' })
  @ApiConflictResponse({ type: ProblemDetailsDto, description: 'Target role name already exists' })
  async cloneRole(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) roleId: string,
    @Body() body: unknown,
  ): Promise<RoleResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedRoleId = assertUuid(roleId, 'id');
    const parsed = cloneRoleSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid clone role payload.');
    }
    return this.requireRbacManagement().cloneRole(
      resolvedTenantId,
      validatedRoleId,
      parsed.data,
      actor.userId,
    );
  }

  @Post('roles/:id/reset-default')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:grants:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Reset a preset-backed role back to its canonical FeatureRegistry default grants',
  })
  @ApiParam({ name: 'id', type: String, format: 'uuid', description: 'Target role UUID' })
  @ApiOkResponse({ type: ResetRoleResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid role UUID or role has no built-in preset' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:grants:write (Sensitive), immutable OWNER, PRM-13, or SELF_RBAC_LOCKOUT' })
  @ApiNotFoundResponse({ type: ProblemDetailsDto, description: 'Role not found' })
  async resetRoleToDefault(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', new StrictUuidPipe('id')) roleId: string,
  ): Promise<ResetRoleResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedRoleId = assertUuid(roleId, 'id');
    return this.requireRbacManagement().resetRoleToDefault(
      resolvedTenantId,
      validatedRoleId,
      actor.userId,
    );
  }

  @Get('rbac/users')
  @RequirePermission('rbac:roles:read', 'TENANT')
  @ApiOperation({
    summary: 'List tenant members with their assigned roles and org scope bindings',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'roleId', required: false, type: String })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ type: PaginatedTenantUsersResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid query parameters' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:roles:read permission' })
  async listRbacUsers(
    @CurrentTenant() tenantId: string | null,
    @Query() query: Record<string, unknown>,
  ): Promise<PaginatedTenantUsersResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const parsed = listRbacUsersQuerySchema.safeParse(query ?? {});
    if (!parsed.success) {
      throw new BadRequestException('Invalid RBAC users query parameters.');
    }
    return this.requireRbacManagement().listTenantUsers(
      resolvedTenantId,
      parsed.data,
    );
  }

  @Put('rbac/users/:userId/roles')
  @RequirePermission('rbac:grants:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary: 'Atomically assign roles and per-user org scope bindings (PRM-13 & Last-Owner guarded)',
  })
  @ApiParam({ name: 'userId', type: String, format: 'uuid', description: 'Target user UUID' })
  @ApiBody({ type: AssignUserRolesRequestDto })
  @ApiOkResponse({ type: AssignUserRolesResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid userId, duplicate roleId, or invalid/cross-tenant scope binding IDs' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:grants:write (Sensitive), non-OWNER self-edit, or PRM-13 escalation blocked' })
  @ApiNotFoundResponse({ type: ProblemDetailsDto, description: 'Target user membership or role not found' })
  @ApiConflictResponse({ type: ProblemDetailsDto, description: 'LAST_OWNER_LOCKOUT: Cannot remove the last active OWNER' })
  async assignUserRoles(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('userId', new StrictUuidPipe('userId')) targetUserId: string,
    @Body() body: unknown,
  ): Promise<AssignUserRolesResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const actor = this.requireActor(user);
    const validatedUserId = assertUuid(targetUserId, 'userId');
    const parsed = assignUserRolesSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid user roles assignment payload.');
    }
    assertNoPrototypePollution(parsed.data, 'roles');
    return this.requireRbacManagement().assignUserRoles(
      resolvedTenantId,
      validatedUserId,
      parsed.data.roles,
      actor.userId,
    );
  }

  @Post('rbac/simulate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('rbac:evaluate', 'TENANT')
  @ApiOperation({
    summary: 'Simulate effective permissions, PII tiers, scopes, and visible navigation routes without mutating state',
  })
  @ApiBody({ type: RbacSimulateRequestDto })
  @ApiOkResponse({ type: RbacSimulateResponseDto })
  @ApiBadRequestResponse({ type: ProblemDetailsDto, description: 'Invalid simulate payload, unknown permission target, or invalid condition rule' })
  @ApiUnauthorizedResponse({ type: ProblemDetailsDto, description: 'Authentication required' })
  @ApiForbiddenResponse({ type: ProblemDetailsDto, description: 'Missing rbac:evaluate permission or prototype pollution detected' })
  @ApiNotFoundResponse({ type: ProblemDetailsDto, description: 'Target role not found' })
  async simulate(
    @CurrentTenant() tenantId: string | null,
    @Body() body: unknown,
  ): Promise<RbacSimulateResponseDto> {
    const resolvedTenantId = this.requireTenant(tenantId);
    const parsed = simulateRbacSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException('Invalid RBAC simulate payload.');
    }
    assertNoPrototypePollution(parsed.data, 'simulate');
    if (Array.isArray(parsed.data.draftGrants)) {
      this.assertCatalogPermissions(
        parsed.data.draftGrants.map((g) => g.permissionTarget),
      );
    }
    return this.requireRbacManagement().simulateAccess(
      resolvedTenantId,
      parsed.data,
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

  private requireRbacManagement(): RbacManagementService {
    if (!this.rbacManagement) {
      throw new BadRequestException(
        'RBAC management service is not available in this controller context.',
      );
    }
    return this.rbacManagement;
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
