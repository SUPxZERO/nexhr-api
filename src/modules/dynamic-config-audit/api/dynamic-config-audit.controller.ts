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
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  SetMetadata,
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
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiProduces,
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
import {
  ACTION_KEY_META,
  Action,
} from '../../../common/decorators/action.decorator';
import { BulkActionResponseDto } from '../../../common/dto/bulk-action.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import { SPREADSHEET_FORMATS } from '../../../common/dto/spreadsheet-io.dto';
import type { RbacContext } from '../../../common/guards/rbac.guard';
import {
  CSV_MIME_TYPE,
  XLSX_MIME_TYPE,
  parseSpreadsheetFormat,
  sendSpreadsheetResponse,
  type SpreadsheetHttpResponseLike,
} from '../../../common/utils/excel-workbook.util';
import {
  OptionalUuidPipe,
  StrictUuidPipe,
  assertUuid,
  parseOptionalUuid,
} from '../../../common/utils/uuid.util';
import type {
  ReportScopeContext,
  RuleModuleKeyValue,
} from '../data-access/interfaces/dynamic-config.repository.interface';
import { DynamicConfigAuditService } from '../services/dynamic-config-audit.service';
import {
  ApprovalWorkflowInstanceResponseDto,
  BulkDecideApprovalsDto,
  CreateSavedFilterViewDto,
  CustomFieldDefinitionResponseDto,
  CustomFieldValidationResponseDto,
  DecideApprovalDto,
  DecideApprovalResponseDto,
  DeleteRoleLayoutPreferenceResponseDto,
  DeleteSavedFilterViewResponseDto,
  EvaluateWorkflowDto,
  EvaluateWorkflowResponseDto,
  ExportReportRequestDto,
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
  bulkDecideApprovalsSchema,
  createSavedFilterViewSchema,
  decideApprovalSchema,
  evaluateWorkflowSchema,
  exportCustomFieldsQuerySchema,
  exportReportQuerySchema,
  exportSnapshotQuerySchema,
  layoutSurfaceSchema,
  listCustomFieldsQuerySchema,
  listFilterSortQuerySchema,
  listSnapshotsQuerySchema,
  prepareRollbackSchema,
  readOnlyReportQuerySchema,
  registerCustomFieldSchema,
  runSandboxDraftSchema,
  updateCustomFieldSchema,
  updateSavedFilterViewSchema,
  upsertFeatureFlagSchema,
  upsertRoleLayoutPreferenceSchema,
  upsertWorkflowPolicySchema,
  validateCustomFieldPayloadSchema,
} from './dto/dynamic-config-audit.dto';

interface RbacRequestEnvelope {
  rbacContext?: RbacContext & { stepUpVerified?: boolean };
  stepUpVerified?: boolean;
  idempotencyKey?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const STEP_UP_MAX_AGE_MS = 10 * 60 * 1000;

function extractStepUpVerified(
  req: RbacRequestEnvelope | undefined,
  user: AuthenticatedUser | undefined,
): boolean {
  if (req?.stepUpVerified === true || req?.rbacContext?.stepUpVerified === true) {
    return true;
  }
  const extendedUser = user as
    | (AuthenticatedUser & {
        stepUpVerified?: boolean;
        mfaVerifiedAt?: number | string | Date;
      })
    | undefined;
  if (extendedUser?.stepUpVerified === true) {
    return true;
  }
  if (extendedUser?.mfaVerifiedAt !== undefined && extendedUser.mfaVerifiedAt !== null) {
    const raw = extendedUser.mfaVerifiedAt;
    const verifiedMs =
      raw instanceof Date
        ? raw.getTime()
        : typeof raw === 'number'
          ? raw < 1e12
            ? raw * 1000
            : raw
          : Date.parse(String(raw));
    const nowMs = Date.now();
    if (
      Number.isFinite(verifiedMs) &&
      nowMs - verifiedMs <= STEP_UP_MAX_AGE_MS &&
      verifiedMs <= nowMs + 60_000
    ) {
      return true;
    }
  }
  return false;
}

function extractIdempotencyKey(
  req: RbacRequestEnvelope | undefined,
): string | undefined {
  if (typeof req?.idempotencyKey === 'string' && req.idempotencyKey.trim()) {
    return req.idempotencyKey.trim();
  }
  const raw = req?.headers?.['idempotency-key'];
  const value = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || undefined;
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

function extractScopeContext(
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
    const parsed = parseOrThrow(listCustomFieldsQuerySchema, {
      ...query,
      ...(entityType !== undefined ? { entityType } : {}),
    });
    const { entityType: parsedEntityType, ...options } = parsed;
    return this.service.listCustomFields(
      requireTenant(tenantId),
      parsedEntityType,
      options,
    );
  }

  @Get('custom-fields/export')
  @RequirePermission('config:custom-fields:read')
  @ApiOperation({
    summary:
      'Export tenant custom field definitions as executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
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
  @ApiQuery({ name: 'entityType', required: false, type: String })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'sortBy', required: false, type: String })
  @ApiQuery({
    name: 'sortDir',
    required: false,
    type: String,
    enum: ['asc', 'desc'],
  })
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv) export of custom field definitions',
    headers: {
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
  async exportCustomFields(
    @CurrentTenant() tenantId: string | null,
    @Query('entityType') entityType?: string,
    @Query('format') format?: string,
    @Query() query: Record<string, unknown> = {},
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string | void> {
    const parsed = parseOrThrow(exportCustomFieldsQuerySchema, {
      ...query,
      ...(entityType !== undefined ? { entityType } : {}),
      ...(format !== undefined ? { format } : {}),
    });
    const {
      entityType: parsedEntityType,
      format: parsedFormat,
      ...options
    } = parsed;
    const resolvedFormat = parseSpreadsheetFormat(parsedFormat, 'xlsx');
    const exported = await this.service.exportCustomFields(
      requireTenant(tenantId),
      parsedEntityType,
      options,
      resolvedFormat,
    );

    if (res) {
      sendSpreadsheetResponse(res, {
        format: resolvedFormat,
        filenameBase: exported.filenameBase,
        xlsxBuffer: exported.xlsxBuffer,
        csvText: exported.csv,
      });
      return;
    }

    return resolvedFormat === 'xlsx'
      ? (exported.xlsxBuffer ?? Buffer.alloc(0))
      : (exported.csv ?? '');
  }

  @Post('custom-fields')
  @Action('config.custom-fields.write')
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
    @Body() body: RegisterCustomFieldDto,
  ) {
    const dto = parseOrThrow(registerCustomFieldSchema, body);
    return this.service.registerCustomField({
      ...dto,
      tenantId: requireTenant(tenantId),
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
    @Body() body: ValidateCustomFieldPayloadDto,
  ) {
    const dto = parseOrThrow(validateCustomFieldPayloadSchema, body);
    return this.service.validateCustomFieldPayload(
      requireTenant(tenantId),
      dto.definitions,
      dto.payload,
    );
  }

  @Patch('custom-fields/:id')
  @Action('config.custom-fields.write')
  @ApiOperation({
    summary: 'Update an existing dynamic JSONB custom field definition',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Custom field definition UUID',
  })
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
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: UpdateCustomFieldDto,
  ) {
    const validatedId = assertUuid(id, 'id');
    const dto = parseOrThrow(updateCustomFieldSchema, body);
    return this.service.updateCustomField({
      ...dto,
      tenantId: requireTenant(tenantId),
      fieldDefId: validatedId,
    });
  }

  @Post('workflows/evaluate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approvals:decide', 'BRANCH')
  @ApiOperation({
    summary:
      'Evaluate an approval stage transition with RBAC scope, Four-Eyes SoD, and targetVersion checks',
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
    @Req() req: RbacRequestEnvelope | undefined,
    @Body() body: EvaluateWorkflowDto,
  ) {
    const dto = parseOrThrow(evaluateWorkflowSchema, body);
    const activeTenantId = requireTenant(tenantId);
    const actorUserId = requireUserId(user);
    const scopeContext = extractScopeContext(req, user);

    if (dto.workflowId) {
      return this.service.decideApproval({
        tenantId: activeTenantId,
        workflowId: dto.workflowId,
        actorUserId,
        decision: dto.decision,
        actualTargetVersion: dto.actualTargetVersion,
        comment: dto.comment,
        scopeContext,
      });
    }

    return this.service.evaluateStageTransition({
      ...dto,
      tenantId: activeTenantId,
      actorUserId,
      scopeContext,
    });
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
  @RequirePermission('config:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Create or version an approval workflow policy and its stages immutably with WORM audit',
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
    @Body() body: UpsertWorkflowPolicyDto,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const dto = parseOrThrow(upsertWorkflowPolicySchema, body);
    return this.service.upsertWorkflowPolicy({
      ...dto,
      tenantId: requireTenant(tenantId),
      actionKey,
      ...(user?.userId ? { actorUserId: user.userId } : {}),
    });
  }

  @Get('approvals/pending')
  @RequirePermission('approvals:read', 'BRANCH')
  @ApiOperation({
    summary:
      'List pending approval workflow instances scoped to the caller RBAC scope (BRANCH/GROUP/TENANT)',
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
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req?: RbacRequestEnvelope,
    @Query() query: Record<string, unknown> = {},
  ) {
    const options = parseOrThrow(listFilterSortQuerySchema, query);
    const scopeContext = extractScopeContext(req, user);
    return this.service.listPendingApprovals(
      requireTenant(tenantId),
      options,
      scopeContext,
    );
  }

  @Post('approvals/bulk-decide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approvals:decide', 'BRANCH')
  @ApiOperation({
    summary:
      'Bulk approve or reject up to 200 unique pending approval workflows with per-item optimistic targetVersion locking, RBAC scope, Four-Eyes SoD, Idempotency-Key support, and WORM audit',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Optional idempotency key (<= 128 chars) preventing duplicate bulk approval decisions on retry.',
  })
  @ApiBody({ type: BulkDecideApprovalsDto })
  @ApiOkResponse({
    type: BulkActionResponseDto,
    description: 'Canonical per-item bulk approval decision summary',
  })
  bulkDecideApprovals(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: RbacRequestEnvelope | undefined,
    @Body() body: BulkDecideApprovalsDto,
  ): Promise<BulkActionResponseDto> {
    const dto = parseOrThrow(bulkDecideApprovalsSchema, body);
    const scopeContext = extractScopeContext(req, user);
    const idempotencyKey = extractIdempotencyKey(req);
    return this.service.bulkDecideApprovals({
      tenantId: requireTenant(tenantId),
      actorUserId: requireUserId(user),
      ids: dto.ids,
      items: dto.items,
      expectedTargetVersions: dto.expectedTargetVersions,
      decision: dto.decision,
      comment: dto.comment ?? null,
      channel: dto.channel ?? 'WEB',
      ...(idempotencyKey ? { idempotencyKey } : {}),
      scopeContext,
    });
  }

  @Post('approvals/:id/decide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approvals:decide', 'BRANCH')
  @ApiOperation({
    summary:
      'Record a persisted approval decision enforcing RBAC scope, Four-Eyes SoD (including proxy subjectUserId & solo-owner override), role eligibility, distinct quorum, Idempotency-Key, and targetVersion checks',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: false,
    description:
      'Optional idempotency key (<= 128 chars) preventing duplicate approval decisions on retry.',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Approval workflow instance UUID',
  })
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
    description: 'Duplicate stage vote or idempotency conflict rejected',
  })
  decideApproval(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: RbacRequestEnvelope | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: DecideApprovalDto,
  ) {
    const validatedId = assertUuid(id, 'id');
    const dto = parseOrThrow(decideApprovalSchema, body);
    const scopeContext = extractScopeContext(req, user);
    const idempotencyKey = extractIdempotencyKey(req);
    const stepUpVerified = extractStepUpVerified(req, user);
    return this.service.decideApproval({
      tenantId: requireTenant(tenantId),
      workflowId: validatedId,
      actorUserId: requireUserId(user),
      decision: dto.decision,
      actualTargetVersion: dto.actualTargetVersion,
      comment: dto.comment,
      channel: dto.channel,
      ...(dto.soloOwnerOverride !== undefined
        ? { soloOwnerOverride: dto.soloOwnerOverride }
        : {}),
      ...(dto.overrideReason !== undefined
        ? { overrideReason: dto.overrideReason }
        : {}),
      ...(dto.stepUpMfaCode ? { stepUpMfaCode: dto.stepUpMfaCode } : {}),
      ...(stepUpVerified ? { stepUpVerified: true } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      scopeContext,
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
    const parsed = parseOrThrow(listSnapshotsQuerySchema, {
      ...query,
      ...(moduleKey !== undefined ? { moduleKey } : {}),
    });
    const { moduleKey: parsedModuleKey, ...options } = parsed;
    return this.service.listSnapshots(
      requireTenant(tenantId),
      parsedModuleKey as RuleModuleKeyValue | undefined,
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
    @Body() body: RunSandboxDraftDto,
  ) {
    const dto = parseOrThrow(runSandboxDraftSchema, body);
    return this.service.runSandboxAndSaveSnapshot({
      ...dto,
      tenantId: requireTenant(tenantId),
      requestedById: requireUserId(user),
    });
  }

  @Post('snapshots/rollback')
  @RequirePermission('config:snapshots:rollback', 'TENANT', 'Sensitive')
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
    @Body() body: PrepareRollbackDto,
  ) {
    const dto = parseOrThrow(prepareRollbackSchema, body);
    return this.service.prepareRollbackSnapshot({
      ...dto,
      tenantId: requireTenant(tenantId),
      requestedById: requireUserId(user),
    });
  }

  @Get('snapshots/:id/export')
  @RequirePermission('config:snapshots:read')
  @ApiOperation({
    summary:
      'Export a single knowledge rule snapshot and its flattened policy entries as executive styled Excel (.xlsx, default) or UTF-8 BOM CSV (?format=csv)',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Knowledge rule snapshot UUID',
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
  @ApiOkResponse({
    description:
      'Executive styled Excel (.xlsx, default) or UTF-8 BOM CWE-1236-safe CSV (?format=csv) export of snapshot policy entries',
    headers: {
      'Content-Disposition': {
        description: 'Sanitized attachment filename header',
        schema: { type: 'string' },
      },
      'X-Snapshot-Frozen-Hash': {
        description: 'SHA-256 frozenHash digest of the exported snapshot',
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
  @ApiNotFoundResponse({
    type: ProblemDetailsDto,
    description: 'Snapshot not found',
  })
  async exportSnapshot(
    @CurrentTenant() tenantId: string | null,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Query('format') format?: string,
    @Query() query: Record<string, unknown> = {},
    @Res() res?: SpreadsheetHttpResponseLike,
  ): Promise<Buffer | string | void> {
    const validatedId = assertUuid(id, 'id');
    const parsedQuery = parseOrThrow(exportSnapshotQuerySchema, {
      ...query,
      ...(format !== undefined ? { format } : {}),
    });
    const resolvedFormat = parseSpreadsheetFormat(parsedQuery.format, 'xlsx');
    const exported = await this.service.exportSnapshot(
      requireTenant(tenantId),
      validatedId,
      resolvedFormat,
    );

    if (res) {
      sendSpreadsheetResponse(res, {
        format: resolvedFormat,
        filenameBase: exported.filenameBase,
        xlsxBuffer: exported.xlsxBuffer,
        csvText: exported.csv,
        extraHeaders: {
          'X-Snapshot-Frozen-Hash': exported.frozenHash,
        },
      });
      return;
    }

    return resolvedFormat === 'xlsx'
      ? (exported.xlsxBuffer ?? Buffer.alloc(0))
      : (exported.csv ?? '');
  }

  @Post('snapshots/:id/freeze')
  @Action('config.snapshots.freeze')
  @ApiOperation({
    summary:
      'Promote a SANDBOXED snapshot to PUBLISHED enforcing Four-Eyes SoD and superseding prior active snapshots',
  })
  @ApiParam({
    name: 'id',
    format: 'uuid',
    description: 'Source snapshot UUID',
  })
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
    @Param('id', new StrictUuidPipe('id')) id: string,
  ) {
    const validatedId = assertUuid(id, 'id');
    return this.service.freezeSnapshotById(
      requireTenant(tenantId),
      validatedId,
      requireUserId(user),
    );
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
    @Body() body: ReadOnlyReportQueryDto,
  ) {
    const dto = parseOrThrow(readOnlyReportQuerySchema, body);
    const scopeContext = extractScopeContext(req, user);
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
      'Export an allowlisted read-only dynamic report query as executive styled Excel (.xlsx, default via contentBase64) or UTF-8 BOM RFC 4180 CSV (format="csv") with CWE-1236 neutralization',
  })
  @ApiBody({ type: ExportReportRequestDto })
  @ApiOkResponse({
    type: ReportCsvExportResponseDto,
    description:
      'Executive Excel (.xlsx base64 default) or UTF-8 BOM RFC 4180 CSV export payload',
  })
  exportReportCsv(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: RbacRequestEnvelope | undefined,
    @Body() body: ExportReportRequestDto,
  ) {
    const dto = parseOrThrow(exportReportQuerySchema, body);
    const { format, ...queryInput } = dto;
    const resolvedFormat = parseSpreadsheetFormat(format, 'xlsx');
    const scopeContext = extractScopeContext(req, user);
    return this.service.exportReport(
      {
        ...queryInput,
        tenantId: requireTenant(tenantId),
        limit: queryInput.limit ?? 50,
        offset: queryInput.offset ?? 0,
        scopeContext,
      },
      resolvedFormat,
    );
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
  @ApiOperation({
    summary:
      'Create a saved filter view (private for any authenticated user; shared/default requires Dynamic RBAC config write permission)',
  })
  @ApiBody({ type: CreateSavedFilterViewDto })
  @ApiCreatedResponse({
    type: SavedFilterViewResponseDto,
    description: 'Saved filter view created',
  })
  createSavedView(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: CreateSavedFilterViewDto,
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
  @ApiOperation({
    summary:
      'Update a saved filter view (private view owner, or Dynamic RBAC config write permission for shared/default or cross-owner views)',
  })
  @ApiParam({
    name: 'viewId',
    format: 'uuid',
    description: 'Saved filter view UUID',
  })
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
    @Param('viewId', new StrictUuidPipe('viewId')) viewId: string,
    @Body() body: UpdateSavedFilterViewDto,
  ) {
    const validatedViewId = assertUuid(viewId, 'viewId');
    const dto = parseOrThrow(updateSavedFilterViewSchema, body);
    return this.service.updateSavedView(
      {
        ...dto,
        tenantId: requireTenant(tenantId),
        viewId: validatedViewId,
      },
      requireUserId(user),
      user?.roleKeys ?? [],
    );
  }

  @Delete('saved-views/:viewId')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Delete a saved filter view (private view owner, or Dynamic RBAC config write permission for shared/default or cross-owner views)',
  })
  @ApiParam({
    name: 'viewId',
    format: 'uuid',
    description: 'Saved filter view UUID',
  })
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
    @Param('viewId', new StrictUuidPipe('viewId')) viewId: string,
  ) {
    const validatedViewId = assertUuid(viewId, 'viewId');
    return this.service.deleteSavedView(
      requireTenant(tenantId),
      validatedViewId,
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
    @Query('branchId', new OptionalUuidPipe('branchId')) branchId?: string,
  ) {
    const validatedBranchId = parseOptionalUuid(branchId, 'branchId');
    return this.service.listFeatureFlags(
      requireTenant(tenantId),
      validatedBranchId,
    );
  }

  @Put('feature-flags/:flagKey')
  @RequirePermission('config:write')
  @SetMetadata(ACTION_KEY_META, 'config.feature-flags.update')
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
    @Body() body: UpsertFeatureFlagDto,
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
      'Save own user layout preference (blocked when role template isLocked=true), or save/lock a role layout template (requires config:write)',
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
    @Body() body: UpsertRoleLayoutPreferenceDto,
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
      ...(dto.isLocked !== undefined ? { isLocked: dto.isLocked } : {}),
    });
  }

  @Delete('layouts/:surface')
  @AllowAuthenticated()
  @ApiOperation({
    summary:
      'Reset own personal layout override (or a role layout override with ?roleId= requiring config:write) back to inherited default',
  })
  @ApiParam({
    name: 'surface',
    enum: ['sidebar', 'dashboard'],
    example: 'sidebar',
  })
  @ApiQuery({ name: 'roleId', required: false, type: String, format: 'uuid' })
  @ApiOkResponse({
    type: DeleteRoleLayoutPreferenceResponseDto,
    description: 'Layout override reset to inherited default',
  })
  deleteLayoutPreference(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('surface') surface: string,
    @Query('roleId', new OptionalUuidPipe('roleId')) roleId?: string,
  ) {
    const parsedSurface = parseOrThrow(layoutSurfaceSchema, surface);
    const validatedRoleId = parseOptionalUuid(roleId, 'roleId');
    return this.service.deleteLayoutPreference({
      tenantId: requireTenant(tenantId),
      surface: parsedSurface,
      actorUserId: requireUserId(user),
      roleId: validatedRoleId ?? null,
    });
  }
}
