import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
  ApiHeader,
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
import { BulkActionResponseDto } from '../../../common/dto/bulk-action.dto';
import { ProblemDetailsDto } from '../../../common/dto/problem-details.dto';
import type { RbacContext } from '../../../common/guards/rbac.guard';
import { StrictUuidPipe, assertUuid } from '../../../common/utils/uuid.util';
import type { ActorPiiClearance } from '../../../core/approvals';
import type { ApprovalScopeTier } from '../data-access/interfaces/approvals.repository.interface';
import { ApprovalDelegationService } from '../services/approval-delegation.service';
import { ApprovalEngineService } from '../services/approval-engine.service';
import { ApprovalInboxQueryService } from '../services/approval-inbox-query.service';
import { ApprovalPolicyService } from '../services/approval-policy.service';
import {
  ApprovalDelegationItemDto,
  ApprovalInboxCountsResponseDto,
  ApprovalInboxPageResponseDto,
  ApprovalWorkflowDetailResponseDto,
  ApplyGovernancePresetResponseDto,
  DecideWorkflowResponseDto,
  MergedApprovalPolicyItemDto,
  RebaseWorkflowResponseDto,
  SimulateApprovalPolicyResponseDto,
} from './dto/approvals-response.dto';
import {
  ApplyGovernancePresetDto,
  BulkDecideWorkflowDto,
  CreateApprovalDelegationDto,
  DecideWorkflowDto,
  INBOX_TABS,
  SimulateApprovalPolicyDto,
  UpsertApprovalPolicyDto,
  applyGovernancePresetBodySchema,
  bulkDecideWorkflowBodySchema,
  createDelegationBodySchema,
  decideWorkflowBodySchema,
  listApprovalsInboxQuerySchema,
  listDelegationsQuerySchema,
  simulatePolicyBodySchema,
  upsertApprovalPolicyBodySchema,
} from './dto/approvals.dto';

interface ApprovalsRequestEnvelope {
  rbacContext?: RbacContext & { stepUpVerified?: boolean };
  stepUpVerified?: boolean;
  idempotencyKey?: string;
  headers?: Record<string, string | string[] | undefined>;
}

const STEP_UP_MAX_AGE_MS = 10 * 60 * 1000;

function parseOrThrow<T>(schema: ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw new BadRequestException({
      message: 'Validation failed',
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

function requireTenant(tenantId: string | null): string {
  if (!tenantId?.trim()) {
    throw new BadRequestException('Active tenant context is required.');
  }
  return tenantId.trim();
}

function requireUserId(user: AuthenticatedUser | undefined): string {
  if (!user?.userId) {
    throw new UnauthorizedException('Authenticated user context is required.');
  }
  return user.userId;
}

function extractScopeTier(
  req: ApprovalsRequestEnvelope | undefined,
): ApprovalScopeTier {
  return (req?.rbacContext?.effectiveScope ?? 'SELF') as ApprovalScopeTier;
}

function extractPiiClearance(
  req: ApprovalsRequestEnvelope | undefined,
): ActorPiiClearance {
  return {
    hasIdentityBankingPii: Boolean(req?.rbacContext?.hasIdentityBankingPii),
    hasCompensationPayrollPii: Boolean(
      req?.rbacContext?.hasCompensationPayrollPii ||
        req?.rbacContext?.hasSensitiveSalaryGrant,
    ),
    hasPiiUnmask: Boolean(req?.rbacContext?.hasPiiUnmask),
    effectiveScope: req?.rbacContext?.effectiveScope,
  };
}

function extractIdempotencyKey(
  req: ApprovalsRequestEnvelope | undefined,
): string | undefined {
  if (typeof req?.idempotencyKey === 'string' && req.idempotencyKey.trim()) {
    return req.idempotencyKey.trim();
  }
  const raw = req?.headers?.['idempotency-key'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  const trimmed = typeof val === 'string' ? val.trim() : '';
  return trimmed || undefined;
}

function extractStepUpVerified(
  req: ApprovalsRequestEnvelope | undefined,
  user: AuthenticatedUser | undefined,
): boolean {
  if (req?.stepUpVerified === true || req?.rbacContext?.stepUpVerified === true) {
    return true;
  }
  const ext = user as
    | (AuthenticatedUser & {
        stepUpVerified?: boolean;
        mfaVerifiedAt?: number | string | Date;
      })
    | undefined;
  if (ext?.stepUpVerified === true) return true;
  if (ext?.mfaVerifiedAt != null) {
    const raw = ext.mfaVerifiedAt;
    const ms =
      raw instanceof Date
        ? raw.getTime()
        : typeof raw === 'number'
          ? raw < 1e12
            ? raw * 1000
            : raw
          : Date.parse(String(raw));
    const now = Date.now();
    if (Number.isFinite(ms) && now - ms <= STEP_UP_MAX_AGE_MS && ms <= now + 60_000) {
      return true;
    }
  }
  return false;
}

@ApiTags('approvals')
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
  description: 'Insufficient permissions or Four-Eyes SoD violation',
})
@Controller('approvals')
export class ApprovalsController {
  constructor(
    private readonly engine: ApprovalEngineService,
    private readonly inboxQuery: ApprovalInboxQueryService,
    private readonly policyService: ApprovalPolicyService,
    private readonly delegationService: ApprovalDelegationService,
  ) {}

  @Get('inbox')
  @RequirePermission('approvals:read', 'SELF')
  @ApiOperation({
    summary:
      'List unified Approval Center workflows by tab (NEEDS_MY_ACTION | SUBMITTED_BY_ME | TEAM_UPCOMING | HISTORY)',
  })
  @ApiQuery({ name: 'tab', required: false, enum: [...INBOX_TABS] })
  @ApiQuery({ name: 'q', required: false, type: String })
  @ApiQuery({ name: 'category', required: false, type: String })
  @ApiQuery({ name: 'actionKey', required: false, type: String })
  @ApiQuery({ name: 'status', required: false, type: String })
  @ApiQuery({ name: 'page', required: false, type: Number })
  @ApiQuery({ name: 'limit', required: false, type: Number })
  @ApiOkResponse({ type: ApprovalInboxPageResponseDto })
  listInbox(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Query() query: Record<string, unknown> = {},
  ) {
    const parsed = parseOrThrow(listApprovalsInboxQuerySchema, query);
    return this.inboxQuery.listInbox({
      tenantId: requireTenant(tenantId),
      actorUserId: requireUserId(user),
      scopeTier: extractScopeTier(req),
      tab: parsed.tab ?? 'NEEDS_MY_ACTION',
      q: parsed.q,
      category: parsed.category,
      actionKey: parsed.actionKey,
      status: parsed.status,
      page: parsed.page ?? 1,
      limit: parsed.limit ?? 25,
    });
  }

  @Get('counts')
  @RequirePermission('approvals:read', 'SELF')
  @ApiOperation({
    summary:
      'Lightweight unread badge counts for Approval Center (needsMyAction, submittedByMe, needsRevision, teamUpcoming, overdue)',
  })
  @ApiOkResponse({ type: ApprovalInboxCountsResponseDto })
  getInboxCounts(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
  ) {
    return this.inboxQuery.getInboxCounts({
      tenantId: requireTenant(tenantId),
      actorUserId: requireUserId(user),
      scopeTier: extractScopeTier(req),
    });
  }

  @Post('bulk-decide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approvals:decide', 'BRANCH')
  @ApiOperation({
    summary:
      'Bulk approve or reject up to 200 workflows with strict per-item expectedTargetVersion locking and Idempotency-Key support',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiBody({ type: BulkDecideWorkflowDto })
  @ApiOkResponse({ type: BulkActionResponseDto })
  bulkDecide(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Body() body: BulkDecideWorkflowDto,
  ) {
    const dto = parseOrThrow(bulkDecideWorkflowBodySchema, body);
    return this.engine.bulkDecide({
      tenantId: requireTenant(tenantId),
      actorUserId: requireUserId(user),
      items: dto.items,
      decision: dto.decision,
      comment: dto.comment,
      channel: dto.channel ?? 'WEB',
      idempotencyKey: extractIdempotencyKey(req),
    });
  }

  @Get('policies')
  @RequirePermission('config:read', 'TENANT')
  @ApiOperation({
    summary:
      'List all approvable FEATURE_REGISTRY actions merged with tenant active ApprovalPolicy rules',
  })
  @ApiOkResponse({ type: [MergedApprovalPolicyItemDto] })
  listPolicies(@CurrentTenant() tenantId: string | null) {
    return this.policyService.listAllPolicies(requireTenant(tenantId));
  }

  @Post('policies/preset')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('config:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Apply a 1-click governance preset (lean_sme | standard_growth | strict_audit) across approvable actions',
  })
  @ApiBody({ type: ApplyGovernancePresetDto })
  @ApiOkResponse({ type: ApplyGovernancePresetResponseDto })
  applyGovernancePreset(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Body() body: ApplyGovernancePresetDto,
  ) {
    const dto = parseOrThrow(applyGovernancePresetBodySchema, body);
    return this.policyService.applyGovernancePreset(
      requireTenant(tenantId),
      dto.preset,
      requireUserId(user),
    );
  }

  @Post('policies/simulate')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('config:read', 'TENANT')
  @ApiOperation({
    summary:
      'Dry-run simulate an approval policy for an employee showing resolved chain, active delegates, fallback tiers, and dedup warnings',
  })
  @ApiBody({ type: SimulateApprovalPolicyDto })
  @ApiOkResponse({ type: SimulateApprovalPolicyResponseDto })
  simulatePolicy(
    @CurrentTenant() tenantId: string | null,
    @Body() body: SimulateApprovalPolicyDto,
  ) {
    const dto = parseOrThrow(simulatePolicyBodySchema, body);
    return this.policyService.simulatePolicy(requireTenant(tenantId), {
      actionKey: dto.actionKey,
      employeeId: dto.employeeId ?? null,
      requesterUserId: dto.requesterUserId ?? null,
      samplePayload: dto.samplePayload,
    });
  }

  @Put('policies/:actionKey')
  @RequirePermission('config:write', 'TENANT', 'Sensitive')
  @ApiOperation({
    summary:
      'Create or immutably version an ApprovalPolicy for a canonical FEATURE_REGISTRY actionKey (enforces anti-loop & statutory floors)',
  })
  @ApiParam({ name: 'actionKey', example: 'leave.requests.create' })
  @ApiBody({ type: UpsertApprovalPolicyDto })
  @ApiOkResponse({ type: MergedApprovalPolicyItemDto })
  upsertPolicy(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Param('actionKey') actionKey: string,
    @Body() body: UpsertApprovalPolicyDto,
  ) {
    const dto = parseOrThrow(upsertApprovalPolicyBodySchema, body);
    return this.policyService.upsertPolicy(
      requireTenant(tenantId),
      actionKey,
      {
        ...dto,
        stages: dto.stages.map((s) => ({
          ...s,
          mode: s.mode ?? 'SEQ',
          quorum: s.quorum ?? 1,
        })),
      },
      requireUserId(user),
    );
  }

  @Get('delegations')
  @RequirePermission('approvals:read', 'SELF')
  @ApiOperation({
    summary:
      'List out-of-office approval delegations (self-scoped unless caller holds TENANT scope)',
  })
  @ApiQuery({ name: 'activeOnly', required: false, type: Boolean })
  @ApiOkResponse({ type: [ApprovalDelegationItemDto] })
  listDelegations(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Query() query: Record<string, unknown> = {},
  ) {
    const parsed = parseOrThrow(listDelegationsQuerySchema, query);
    return this.delegationService.listDelegations(
      requireTenant(tenantId),
      requireUserId(user),
      extractScopeTier(req),
      Boolean(parsed.activeOnly),
    );
  }

  @Post('delegations')
  @RequirePermission('approvals:delegations:write', 'SELF')
  @ApiOperation({
    summary:
      'Create an out-of-office approval delegation (max 90 days, max 1-hop, non-delegable floors enforced)',
  })
  @ApiBody({ type: CreateApprovalDelegationDto })
  @ApiCreatedResponse({ type: ApprovalDelegationItemDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  createDelegation(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Body() body: CreateApprovalDelegationDto,
  ) {
    const dto = parseOrThrow(createDelegationBodySchema, body);
    return this.delegationService.createDelegation({
      tenantId: requireTenant(tenantId),
      actorUserId: requireUserId(user),
      fromUserId: dto.fromUserId,
      toUserId: dto.toUserId,
      actionKeys: dto.actionKeys,
      validFrom: dto.validFrom,
      validTo: dto.validTo,
      scopeTier: extractScopeTier(req),
    });
  }

  @Delete('delegations/:id')
  @RequirePermission('approvals:delegations:write', 'SELF')
  @ApiOperation({ summary: 'Revoke an active out-of-office approval delegation' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ApprovalDelegationItemDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  revokeDelegation(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
  ) {
    const delegationId = assertUuid(id, 'id');
    return this.delegationService.revokeDelegation(
      requireTenant(tenantId),
      delegationId,
      requireUserId(user),
      extractScopeTier(req),
    );
  }

  @Get(':id')
  @RequirePermission('approvals:read', 'SELF')
  @ApiOperation({
    summary:
      'Get full approval workflow detail with domain review context, PII-gated diff, action timeline, and UPCOMING_VIEW_ONLY flags',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: ApprovalWorkflowDetailResponseDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  getDetail(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
  ) {
    const workflowId = assertUuid(id, 'id');
    return this.inboxQuery.getDetailWithContext({
      tenantId: requireTenant(tenantId),
      workflowId,
      actorUserId: requireUserId(user),
      scopeTier: extractScopeTier(req),
      actorClearance: extractPiiClearance(req),
    });
  }

  @Post(':id/decide')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('approvals:decide', 'BRANCH')
  @ApiOperation({
    summary:
      'Approve, reject, or request revision on a workflow with atomic single-tx domain execution, Four-Eyes SoD, Solo-Owner Step-Up MFA, and Idempotency-Key support',
  })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiBody({ type: DecideWorkflowDto })
  @ApiOkResponse({ type: DecideWorkflowResponseDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  decideWorkflow(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
    @Body() body: DecideWorkflowDto,
  ) {
    const workflowId = assertUuid(id, 'id');
    const dto = parseOrThrow(decideWorkflowBodySchema, body);
    return this.engine.decideWorkflow({
      tenantId: requireTenant(tenantId),
      workflowId,
      actorUserId: requireUserId(user),
      decision: dto.decision,
      expectedTargetVersion: dto.expectedTargetVersion,
      comment: dto.comment,
      revisionTargetStage: dto.revisionTargetStage,
      soloOwnerOverride: dto.soloOwnerOverride,
      overrideReason: dto.overrideReason,
      stepUpMfaCode: dto.stepUpMfaCode,
      stepUpVerified: extractStepUpVerified(req, user),
      idempotencyKey: extractIdempotencyKey(req),
      channel: dto.channel ?? 'WEB',
    });
  }

  @Post(':id/rebase')
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('approvals:read', 'SELF')
  @ApiOperation({
    summary:
      '1-click Rebase & Re-submit a stale/invalidated or revision-requested Maker-Checker ChangeRequest against live record state',
  })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiCreatedResponse({ type: RebaseWorkflowResponseDto })
  @ApiConflictResponse({ type: ProblemDetailsDto })
  @ApiNotFoundResponse({ type: ProblemDetailsDto })
  rebaseWorkflow(
    @CurrentTenant() tenantId: string | null,
    @CurrentUser() user: AuthenticatedUser | undefined,
    @Req() req: ApprovalsRequestEnvelope | undefined,
    @Param('id', new StrictUuidPipe('id')) id: string,
  ) {
    const workflowId = assertUuid(id, 'id');
    return this.engine.rebaseStaleChangeRequest(
      requireTenant(tenantId),
      workflowId,
      requireUserId(user),
      extractScopeTier(req) === 'TENANT',
    );
  }
}
