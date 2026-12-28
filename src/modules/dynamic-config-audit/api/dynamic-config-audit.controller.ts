import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { ZodType } from 'zod';
import {
  AllowAuthenticated,
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import type { RbacContext } from '../../../common/guards/rbac.guard';
import type {
  ReportScopeContext,
  RuleModuleKeyValue,
} from '../data-access/interfaces/dynamic-config.repository.interface';
import { DynamicConfigAuditService } from '../services/dynamic-config-audit.service';
import {
  ApprovalWorkflowInstanceResponseDto,
  CreateSavedFilterViewDto,
  CustomFieldDefinitionResponseDto,
  CustomFieldValidationResponseDto,
  DecideApprovalDto,
  DecideApprovalResponseDto,
  DeleteSavedFilterViewResponseDto,
  EvaluateWorkflowDto,
  EvaluateWorkflowResponseDto,
  FeatureFlagResponseDto,
  FrozenSnapshotResponseDto,
  MergedLayoutPreferenceResponseDto,
  PrepareRollbackDto,
  ReadOnlyReportQueryDto,
  ReadOnlyReportQueryResponseDto,
  RegisterCustomFieldDto,
  ReportCsvExportResponseDto,
  RoleLayoutPreferenceResponseDto,
  RuleSnapshotResponseDto,
  RunSandboxDraftDto,
  SandboxPreviewResponseDto,
  SavedFilterViewResponseDto,
  UpdateCustomFieldDto,
  UpdateSavedFilterViewDto,
  UpsertFeatureFlagDto,
  UpsertRoleLayoutPreferenceDto,
  UpsertWorkflowPolicyDto,
  ValidateCustomFieldPayloadDto,
  WorkflowDagResponseDto,
  createSavedFilterViewSchema,
  decideApprovalSchema,
  evaluateWorkflowSchema,
  layoutSurfaceSchema,
  listFilterSortQuerySchema,
  prepareRollbackSchema,
  readOnlyReportQuerySchema,
  registerCustomFieldSchema,
  ruleModuleKeySchema,
  runSandboxDraftSchema,
  updateCustomFieldSchema,
  updateSavedFilterViewSchema,
  upsertFeatureFlagSchema,
  upsertRoleLayoutPreferenceSchema,
  upsertWorkflowPolicySchema,
  validateCustomFieldPayloadSchema,
} from './dto/dynamic-config-audit.dto';

interface RbacRequestEnvelope {
  rbacContext?: RbacContext;
}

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

const BRANCH_ID_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractReportScopeContext(
  req: RbacRequestEnvelope | undefined,
  user: AuthenticatedUser | undefined,
): ReportScopeContext {
  const actorUserId = req?.rbacContext?.actorUserId ?? requireUserId(user);
  return {
    effectiveScope: req?.rbacContext?.effectiveScope ?? 'SELF',
    actorUserId,
    actorEmployeeId: req?.rbacContext?.actorEmployeeId ?? null,
    actorBranchId: req?.rbacContext?.actorBranchId ?? null,
    actorDepartmentId: req?.rbacContext?.actorDepartmentId ?? null,
  };
}

@ApiTags('dynamic-config-audit')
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
@Controller('config')
export class DynamicConfigAuditController {
  constructor(private readonly service: DynamicConfigAuditService) {}

  @Get('custom-fields')
  @RequirePermission('config:custom-fields:read')
  @ApiOperation({ summary: 'List tenant custom field definitions' })
  @ApiQuery({ name: 'entityType', required: false })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    type: String,
    enum: ['asc', 'desc'],
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    type: [CustomFieldDefinitionResponseDto],
    description: 'Custom field definitions list',
  })
  listCustomFields(
    @CurrentTenant() tenantId: string | null,
    @Query('entityType') entityType?: string,
    @Query() query: Record<string, unknown> = {},
  ) {
    const options = parseOrThrow(listFilterSortQuerySchema, query);
    return this.service.listCustomFields(
      requireTenant(tenantId),
      entityType,
      options,
    );
  }

  @Post('custom-fields')
  @RequirePermission('config:custom-fields:write')
  @ApiOperation({
    summary: 'Register or update a dynamic JSONB custom field definition',
  })
  @ApiBody({ type: RegisterCustomFieldDto })
  @ApiCreatedResponse({
    type: CustomFieldDefinitionResponseDto,
    description: 'Custom field definition saved',
  })
  registerCustomField(
    @CurrentTenant() tenantId: string | null,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(registerCustomFieldSchema, body);
    return this.service.registerCustomField({
      ...dto,
      tenantId: requireTenant(tenantId),
    });
  }

  @Patch('custom-fields/:id')
  @RequirePermission('config:custom-fields:write')
  @ApiOperation({
    summary: 'Update an existing dynamic JSONB custom field definition',
  })
  @ApiParam({ name: 'id', description: 'Custom field definition UUID' })
  @ApiBody({ type: UpdateCustomFieldDto })
  @ApiOkResponse({
    type: CustomFieldDefinitionResponseDto,
    description: 'Custom field definition updated',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Custom field definition not found',
  })
  updateCustomField(
    @CurrentTenant() tenantId: string | null,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(updateCustomFieldSchema, body);
    return this.service.updateCustomField({
      ...dto,
      tenantId: requireTenant(tenantId),
      fieldDefId: id,
    });
  }

  @Post('custom-fields/validate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('config:custom-fields:read')
  @ApiOperation({
    summary:
      'Validate a JSONB payload against tenant-scoped compiled Zod custom field schemas',
  })
  @ApiBody({ type: ValidateCustomFieldPayloadDto })
  @ApiOkResponse({
    type: CustomFieldValidationResponseDto,
    description: 'Payload validation result',
  })
  validateCustomFieldPayload(
    @CurrentTenant() tenantId: string | null,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(validateCustomFieldPayloadSchema, body);
    return this.service.validateCustomFieldPayload(
      requireTenant(tenantId),
      dto.definitions,
      dto.payload,
    );
  }

  @Get('workflows/:actionKey')
  @RequirePermission('config:read')
  @ApiOperation({
    summary:
      'Resolve the active multi-stage approval workflow DAG for an actionKey',
  })
  @ApiParam({ name: 'actionKey', example: 'LEAVE_APPROVAL' })
  @ApiOkResponse({
    type: WorkflowDagResponseDto,
    description: 'Resolved workflow DAG',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Workflow DAG not found',
  })
  async getWorkflowDag(
    @CurrentTenant() tenantId: string | null,
    @Param('actionKey') actionKey: string,
  ) {
    const dag = await this.service.resolveWorkflowDag(
      actionKey,
      requireTenant(tenantId),
    );
    if (!dag) {
      throw new NotFoundException(
        `No active workflow DAG found for actionKey "${actionKey}".`,
      );
    }
    return dag;
  }

  @Put('workflows/:actionKey')
  @RequirePermission('config:write')
  @ApiOperation({
    summary: 'Create or replace an approval workflow policy and its stages',
  })
  @ApiParam({ name: 'actionKey', example: 'LEAVE_APPROVAL' })
  @ApiBody({ type: UpsertWorkflowPolicyDto })
  @ApiOkResponse({
    type: WorkflowDagResponseDto,
    description: 'Updated workflow DAG',
  })
  upsertWorkflowPolicy(
    @CurrentTenant() tenantId: string | null,
    @Param('actionKey') actionKey: string,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(upsertWorkflowPolicySchema, body);
    return this.service.upsertWorkflowPolicy({
      ...dto,
      tenantId: requireTenant(tenantId),
      actionKey,
    });
  }

  @Post('workflows/evaluate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approvals:decide', 'BRANCH')
  @ApiOperation({
    summary:
      'Evaluate an approval stage transition with Four-Eyes SoD and targetVersion checks',
  })
  @ApiBody({ type: EvaluateWorkflowDto })
  @ApiOkResponse({
    type: EvaluateWorkflowResponseDto,
    description:
      'Stage transition evaluation result (or persisted decision when workflowId is provided)',
  })
  evaluateWorkflow(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(evaluateWorkflowSchema, body);
    const activeTenantId = requireTenant(tenantId);
    const actorUserId = requireUserId(user);

    if (dto.workflowId) {
      return this.service.decideApproval({
        tenantId: activeTenantId,
        workflowId: dto.workflowId,
        actorUserId,
        decision: dto.decision,
        actualTargetVersion: dto.actualTargetVersion,
        comment: dto.comment,
      });
    }

    return this.service.evaluateStageTransition({
      ...dto,
      tenantId: activeTenantId,
      actorUserId,
    });
  }

  @Get('approvals/pending')
  @RequirePermission('approvals:read', 'BRANCH')
  @ApiOperation({
    summary: 'List pending approval workflow instances for the current tenant',
  })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    type: String,
    enum: ['asc', 'desc'],
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    type: [ApprovalWorkflowInstanceResponseDto],
    description: 'Pending approval workflow instances',
  })
  listPendingApprovals(
    @CurrentTenant() tenantId: string | null,
    @Query() query: Record<string, unknown> = {},
  ) {
    const options = parseOrThrow(listFilterSortQuerySchema, query);
    return this.service.listPendingApprovals(requireTenant(tenantId), options);
  }

  @Post('approvals/:id/decide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approvals:decide', 'BRANCH')
  @ApiOperation({
    summary:
      'Record a persisted approval decision enforcing Four-Eyes SoD, role eligibility, distinct quorum, and targetVersion checks',
  })
  @ApiParam({ name: 'id', description: 'Approval workflow instance UUID' })
  @ApiBody({ type: DecideApprovalDto })
  @ApiOkResponse({
    type: DecideApprovalResponseDto,
    description: 'Persisted decision and action log',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Approval workflow instance not found',
  })
  @ApiConflictResponse({
    type: ProblemDetailsDto,
    description: 'Duplicate stage vote rejected',
  })
  decideApproval(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(decideApprovalSchema, body);
    return this.service.decideApproval({
      tenantId: requireTenant(tenantId),
      workflowId: id,
      actorUserId: requireUserId(user),
      decision: dto.decision,
      actualTargetVersion: dto.actualTargetVersion,
      comment: dto.comment,
      channel: dto.channel,
    });
  }

  @Get('snapshots')
  @RequirePermission('config:snapshots:read')
  @ApiOperation({
    summary: 'List knowledge rule snapshots for the current tenant',
  })
  @ApiQuery({ name: 'moduleKey', required: false })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    type: String,
    enum: ['asc', 'desc'],
  })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({
    type: [RuleSnapshotResponseDto],
    description: 'Rule snapshots list',
  })
  listSnapshots(
    @CurrentTenant() tenantId: string | null,
    @Query('moduleKey') moduleKey?: string,
    @Query() query: Record<string, unknown> = {},
  ) {
    let parsedModuleKey: RuleModuleKeyValue | undefined;
    if (moduleKey !== undefined) {
      parsedModuleKey = parseOrThrow(ruleModuleKeySchema, moduleKey);
    }
    const options = parseOrThrow(listFilterSortQuerySchema, query);
    return this.service.listSnapshots(
      requireTenant(tenantId),
      parsedModuleKey,
      options,
    );
  }

  @Post('snapshots/sandbox')
  @RequirePermission('config:snapshots:write')
  @ApiOperation({
    summary:
      'Run microdiff Dry-Run Sandbox and persist ChangeRequest + KnowledgeRuleSnapshot',
  })
  @ApiBody({ type: RunSandboxDraftDto })
  @ApiCreatedResponse({
    type: SandboxPreviewResponseDto,
    description: 'Sandbox diff and draft snapshot persisted',
  })
  runSandbox(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(runSandboxDraftSchema, body);
    return this.service.runSandboxAndSaveSnapshot({
      ...dto,
      tenantId: requireTenant(tenantId),
      requestedById: requireUserId(user),
    });
  }

  @Post('snapshots/:id/freeze')
  @RequirePermission('config:snapshots:freeze', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Promote a SANDBOXED snapshot to PUBLISHED enforcing Four-Eyes SoD and superseding prior active snapshots',
  })
  @ApiParam({ name: 'id', description: 'Source snapshot UUID' })
  @ApiCreatedResponse({
    type: FrozenSnapshotResponseDto,
    description: 'Immutable frozen snapshot promoted to PUBLISHED',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Source snapshot not found',
  })
  @ApiConflictResponse({
    type: ProblemDetailsDto,
    description: 'Snapshot is already frozen/published or superseded',
  })
  freezeSnapshot(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.freezeSnapshotById(
      requireTenant(tenantId),
      id,
      requireUserId(user),
    );
  }

  @Post('snapshots/rollback')
  @RequirePermission('config:snapshots:write')
  @ApiOperation({
    summary:
      'Prepare a forward-only rollback snapshot referencing an earlier snapshot ID',
  })
  @ApiBody({ type: PrepareRollbackDto })
  @ApiCreatedResponse({
    type: SandboxPreviewResponseDto,
    description: 'Forward-only rollback snapshot created',
  })
  prepareRollback(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(prepareRollbackSchema, body);
    return this.service.prepareRollbackSnapshot({
      ...dto,
      tenantId: requireTenant(tenantId),
      requestedById: requireUserId(user),
    });
  }

  @Post('reports/query')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('reports:read', 'SELF')
  @ApiOperation({
    summary:
      'Execute an allowlisted RLS- and RBAC-scoped read-only dynamic report query',
  })
  @ApiBody({ type: ReadOnlyReportQueryDto })
  @ApiOkResponse({
    type: ReadOnlyReportQueryResponseDto,
    description: 'Allowlisted report rows',
  })
  runReportQuery(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: RbacRequestEnvelope | undefined,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(readOnlyReportQuerySchema, body);
    const scopeContext = extractReportScopeContext(req, user);
    return this.service.runReadOnlyReportQuery({
      ...dto,
      tenantId: requireTenant(tenantId),
      limit: dto.limit ?? 50,
      offset: dto.offset ?? 0,
      scopeContext,
    });
  }

  @Post('reports/export')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('reports:read', 'SELF')
  @ApiOperation({
    summary:
      'Export an allowlisted read-only dynamic report query as RFC 4180 CSV with formula-injection neutralization',
  })
  @ApiBody({ type: ReadOnlyReportQueryDto })
  @ApiOkResponse({
    type: ReportCsvExportResponseDto,
    description: 'RFC 4180 CSV export payload',
  })
  exportReportCsv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: RbacRequestEnvelope | undefined,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(readOnlyReportQuerySchema, body);
    const scopeContext = extractReportScopeContext(req, user);
    return this.service.exportReportCsv({
      ...dto,
      tenantId: requireTenant(tenantId),
      limit: dto.limit ?? 50,
      offset: dto.offset ?? 0,
      scopeContext,
    });
  }

  @Get('saved-views')
  @AllowAuthenticated()
  @ApiOperation({
    summary: 'List caller-owned and tenant-shared saved filter views',
  })
  @ApiQuery({ name: 'entityKey', required: false, type: String })
  @ApiOkResponse({
    type: [SavedFilterViewResponseDto],
    description: 'Saved filter views list',
  })
  listSavedViews(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Query('entityKey') entityKey?: string,
  ) {
    if (entityKey !== undefined && entityKey.length > 64) {
      throw new BadRequestException('entityKey must not exceed 64 characters.');
    }
    return this.service.listSavedViews(
      requireTenant(tenantId),
      requireUserId(user),
      entityKey,
    );
  }

  @Post('saved-views')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Create a saved filter view for the current user' })
  @ApiBody({ type: CreateSavedFilterViewDto })
  @ApiCreatedResponse({
    type: SavedFilterViewResponseDto,
    description: 'Saved filter view created',
  })
  createSavedView(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(createSavedFilterViewSchema, body);
    return this.service.createSavedView({
      ...dto,
      tenantId: requireTenant(tenantId),
      ownerUserId: requireUserId(user),
    });
  }

  @Patch('saved-views/:viewId')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Update a saved filter view (owner or admin)' })
  @ApiParam({ name: 'viewId', description: 'Saved filter view UUID' })
  @ApiBody({ type: UpdateSavedFilterViewDto })
  @ApiOkResponse({
    type: SavedFilterViewResponseDto,
    description: 'Saved filter view updated',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Saved filter view not found',
  })
  updateSavedView(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('viewId', ParseUUIDPipe) viewId: string,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(updateSavedFilterViewSchema, body);
    return this.service.updateSavedView(
      {
        ...dto,
        tenantId: requireTenant(tenantId),
        viewId,
      },
      requireUserId(user),
      user?.roleKeys ?? [],
    );
  }

  @Delete('saved-views/:viewId')
  @AllowAuthenticated()
  @ApiOperation({ summary: 'Delete a saved filter view (owner or admin)' })
  @ApiParam({ name: 'viewId', description: 'Saved filter view UUID' })
  @ApiOkResponse({
    type: DeleteSavedFilterViewResponseDto,
    description: 'Saved filter view deleted',
  })
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Saved filter view not found',
  })
  deleteSavedView(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('viewId', ParseUUIDPipe) viewId: string,
  ) {
    return this.service.deleteSavedView(
      requireTenant(tenantId),
      viewId,
      requireUserId(user),
      user?.roleKeys ?? [],
    );
  }

  @Get('feature-flags')
  @AllowAuthenticated()
  @ApiOperation({
    summary: 'List tenant feature flags with optional branch override scope',
  })
  @ApiQuery({ name: 'branchId', required: false, type: String })
  @ApiOkResponse({
    type: [FeatureFlagResponseDto],
    description: 'Feature flags list',
  })
  listFeatureFlags(
    @CurrentTenant() tenantId: string | null,
    @Query('branchId') branchId?: string,
  ) {
    if (branchId !== undefined && !BRANCH_ID_UUID_RE.test(branchId)) {
      throw new BadRequestException('branchId must be a valid UUID.');
    }
    return this.service.listFeatureFlags(requireTenant(tenantId), branchId);
  }

  @Put('feature-flags/:flagKey')
  @RequirePermission('config:write')
  @ApiOperation({
    summary:
      'Upsert a tenant or branch-override feature flag and write a WORM audit entry',
  })
  @ApiParam({ name: 'flagKey', example: 'payroll.auto_lock' })
  @ApiBody({ type: UpsertFeatureFlagDto })
  @ApiOkResponse({
    type: FeatureFlagResponseDto,
    description: 'Feature flag upserted',
  })
  upsertFeatureFlag(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('flagKey') flagKey: string,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(upsertFeatureFlagSchema, body);
    return this.service.upsertFeatureFlag({
      ...dto,
      tenantId: requireTenant(tenantId),
      flagKey,
      actorUserId: requireUserId(user),
    });
  }

  @Get('layouts/:surface')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Resolve merged layout preference (user > role > default) for sidebar or dashboard',
  })
  @ApiParam({
    name: 'surface',
    enum: ['sidebar', 'dashboard'],
    example: 'sidebar',
  })
  @ApiOkResponse({
    type: MergedLayoutPreferenceResponseDto,
    description: 'Merged layout preference',
  })
  getLayoutPreference(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('surface') surface: string,
  ) {
    const parsedSurface = parseOrThrow(layoutSurfaceSchema, surface);
    return this.service.getLayoutPreference(
      requireTenant(tenantId),
      parsedSurface,
      requireUserId(user),
    );
  }

  @Put('layouts/:surface')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Save own user layout preference, or a role layout template (requires config:write)',
  })
  @ApiParam({
    name: 'surface',
    enum: ['sidebar', 'dashboard'],
    example: 'sidebar',
  })
  @ApiBody({ type: UpsertRoleLayoutPreferenceDto })
  @ApiOkResponse({
    type: RoleLayoutPreferenceResponseDto,
    description: 'Layout preference saved',
  })
  upsertLayoutPreference(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('surface') surface: string,
    @Body() body: unknown,
  ) {
    const parsedSurface = parseOrThrow(layoutSurfaceSchema, surface);
    const dto = parseOrThrow(upsertRoleLayoutPreferenceSchema, body);
    return this.service.upsertLayoutPreference({
      tenantId: requireTenant(tenantId),
      surface: parsedSurface,
      actorUserId: requireUserId(user),
      actorRoleKeys: user?.roleKeys ?? [],
      roleId: dto.roleId ?? null,
      layoutJson: dto.layoutJson,
    });
  }
}
