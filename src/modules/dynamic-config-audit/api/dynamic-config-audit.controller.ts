import {
  BadRequestException,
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
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { ZodType } from 'zod';
import {
  CurrentTenant,
  CurrentUser,
  RequirePermission,
  type AuthenticatedUser,
} from '../../../common/decorators';
import type { RuleModuleKeyValue } from '../data-access/interfaces/dynamic-config.repository.interface';
import { DynamicConfigAuditService } from '../services/dynamic-config-audit.service';
import {
  DecideApprovalDto,
  EvaluateWorkflowDto,
  PrepareRollbackDto,
  ReadOnlyReportQueryDto,
  RegisterCustomFieldDto,
  RunSandboxDraftDto,
  UpdateCustomFieldDto,
  UpsertWorkflowPolicyDto,
  ValidateCustomFieldPayloadDto,
  decideApprovalSchema,
  evaluateWorkflowSchema,
  prepareRollbackSchema,
  readOnlyReportQuerySchema,
  registerCustomFieldSchema,
  ruleModuleKeySchema,
  runSandboxDraftSchema,
  updateCustomFieldSchema,
  upsertWorkflowPolicySchema,
  validateCustomFieldPayloadSchema,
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

@ApiTags('dynamic-config-audit')
@ApiBearerAuth()
@Controller('config')
export class DynamicConfigAuditController {
  constructor(private readonly service: DynamicConfigAuditService) {}

  @Get('custom-fields')
  @RequirePermission('config:read')
  @ApiOperation({ summary: 'List tenant custom field definitions' })
  @ApiQuery({ name: 'entityType', required: false })
  @ApiResponse({ status: 200, description: 'Custom field definitions list' })
  listCustomFields(
    @CurrentTenant() tenantId: string | null,
    @Query('entityType') entityType?: string,
  ) {
    return this.service.listCustomFields(requireTenant(tenantId), entityType);
  }

  @Post('custom-fields')
  @RequirePermission('config:write')
  @ApiOperation({ summary: 'Register or update a dynamic JSONB custom field definition' })
  @ApiBody({ type: RegisterCustomFieldDto })
  @ApiResponse({ status: 201, description: 'Custom field definition saved' })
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
  @RequirePermission('config:write')
  @ApiOperation({ summary: 'Update an existing dynamic JSONB custom field definition' })
  @ApiParam({ name: 'id', description: 'Custom field definition UUID' })
  @ApiBody({ type: UpdateCustomFieldDto })
  @ApiResponse({ status: 200, description: 'Custom field definition updated' })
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
  @RequirePermission('config:read')
  @ApiOperation({ summary: 'Validate a JSONB payload against compiled Zod custom field schemas' })
  @ApiBody({ type: ValidateCustomFieldPayloadDto })
  @ApiResponse({ status: 200, description: 'Payload validation result' })
  validateCustomFieldPayload(@Body() body: unknown) {
    const dto = parseOrThrow(validateCustomFieldPayloadSchema, body);
    return this.service.validateCustomFieldPayload(
      dto.definitions,
      dto.payload,
      dto.cacheKey,
    );
  }

  @Get('workflows/:actionKey')
  @RequirePermission('config:read')
  @ApiOperation({ summary: 'Resolve the active multi-stage approval workflow DAG for an actionKey' })
  @ApiParam({ name: 'actionKey', example: 'LEAVE_APPROVAL' })
  @ApiResponse({ status: 200, description: 'Resolved workflow DAG' })
  @ApiResponse({ status: 404, description: 'Workflow DAG not found' })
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
  @ApiOperation({ summary: 'Create or replace an approval workflow policy and its stages' })
  @ApiParam({ name: 'actionKey', example: 'LEAVE_APPROVAL' })
  @ApiBody({ type: UpsertWorkflowPolicyDto })
  @ApiResponse({ status: 200, description: 'Updated workflow DAG' })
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
  @RequirePermission('config:write')
  @ApiOperation({ summary: 'Evaluate an approval stage transition with Four-Eyes SoD and targetVersion checks' })
  @ApiBody({ type: EvaluateWorkflowDto })
  @ApiResponse({ status: 200, description: 'Stage transition evaluation result' })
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
  @RequirePermission('approvals:read')
  @ApiOperation({ summary: 'List pending approval workflow instances for the current tenant' })
  @ApiResponse({ status: 200, description: 'Pending approval workflow instances' })
  listPendingApprovals(@CurrentTenant() tenantId: string | null) {
    return this.service.listPendingApprovals(requireTenant(tenantId));
  }

  @Post('approvals/:id/decide')
  @RequirePermission('approvals:write')
  @ApiOperation({ summary: 'Record a persisted approval decision enforcing Four-Eyes SoD and targetVersion checks' })
  @ApiParam({ name: 'id', description: 'Approval workflow instance UUID' })
  @ApiBody({ type: DecideApprovalDto })
  @ApiResponse({ status: 200, description: 'Persisted decision and action log' })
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
  @RequirePermission('config:read')
  @ApiOperation({ summary: 'List knowledge rule snapshots for the current tenant' })
  @ApiQuery({ name: 'moduleKey', required: false })
  @ApiResponse({ status: 200, description: 'Rule snapshots list' })
  listSnapshots(
    @CurrentTenant() tenantId: string | null,
    @Query('moduleKey') moduleKey?: string,
  ) {
    let parsedModuleKey: RuleModuleKeyValue | undefined;
    if (moduleKey !== undefined) {
      parsedModuleKey = parseOrThrow(ruleModuleKeySchema, moduleKey);
    }
    return this.service.listSnapshots(requireTenant(tenantId), parsedModuleKey);
  }

  @Post('snapshots/sandbox')
  @RequirePermission('config:write')
  @ApiOperation({ summary: 'Run microdiff Dry-Run Sandbox and persist ChangeRequest + KnowledgeRuleSnapshot' })
  @ApiBody({ type: RunSandboxDraftDto })
  @ApiResponse({ status: 201, description: 'Sandbox diff and draft snapshot persisted' })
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
  @RequirePermission('config:write')
  @ApiOperation({ summary: 'Freeze a snapshot with immutable canonical SHA-256 via KnowledgePrepService' })
  @ApiParam({ name: 'id', description: 'Source snapshot UUID' })
  @ApiResponse({ status: 201, description: 'Immutable frozen snapshot minted' })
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
  @RequirePermission('config:write')
  @ApiOperation({ summary: 'Prepare a forward-only rollback snapshot referencing an earlier snapshot ID' })
  @ApiBody({ type: PrepareRollbackDto })
  @ApiResponse({ status: 201, description: 'Forward-only rollback snapshot created' })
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
  @RequirePermission('reports:read')
  @ApiOperation({ summary: 'Execute an allowlisted RLS-scoped read-only dynamic report query' })
  @ApiBody({ type: ReadOnlyReportQueryDto })
  @ApiResponse({ status: 200, description: 'Allowlisted report rows' })
  runReportQuery(
    @CurrentTenant() tenantId: string | null,
    @Body() body: unknown,
  ) {
    const dto = parseOrThrow(readOnlyReportQuerySchema, body);
    return this.service.runReadOnlyReportQuery({
      ...dto,
      tenantId: requireTenant(tenantId),
      limit: dto.limit ?? 50,
      offset: dto.offset ?? 0,
    });
  }
}
