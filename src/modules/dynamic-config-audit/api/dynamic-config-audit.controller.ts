import {
  BadRequestException,
  Body,
  Controller,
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
  CustomFieldDefinitionResponseDto,
  CustomFieldValidationResponseDto,
  DecideApprovalDto,
  DecideApprovalResponseDto,
  EvaluateWorkflowDto,
  EvaluateWorkflowResponseDto,
  FrozenSnapshotResponseDto,
  PrepareRollbackDto,
  ReadOnlyReportQueryDto,
  ReadOnlyReportQueryResponseDto,
  RegisterCustomFieldDto,
  RuleSnapshotResponseDto,
  RunSandboxDraftDto,
  SandboxPreviewResponseDto,
  UpdateCustomFieldDto,
  UpsertWorkflowPolicyDto,
  ValidateCustomFieldPayloadDto,
  WorkflowDagResponseDto,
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
  @ApiOkResponse({
    type: [CustomFieldDefinitionResponseDto],
    description: 'Custom field definitions list',
  })
  listCustomFields(
    @CurrentTenant() tenantId: string | null,
    @Query('entityType') entityType?: string,
  ) {
    return this.service.listCustomFields(requireTenant(tenantId), entityType);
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
  @ApiOkResponse({
    type: [ApprovalWorkflowInstanceResponseDto],
    description: 'Pending approval workflow instances',
  })
  listPendingApprovals(@CurrentTenant() tenantId: string | null) {
    return this.service.listPendingApprovals(requireTenant(tenantId));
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
  @ApiOkResponse({
    type: [RuleSnapshotResponseDto],
    description: 'Rule snapshots list',
  })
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
}
