import {
  CallHandler,
  ExecutionContext,
  HttpStatus,
  Injectable,
  NestInterceptor,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';
import { from, mergeMap, Observable, of } from 'rxjs';
import { getActionNode } from '../../core/registry';
import { ApprovalEngineService } from '../../modules/approvals/services/approval-engine.service';
import { ACTION_KEY_META } from '../decorators/action.decorator';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const TENANT_ID_CLS_KEY = 'tenantId';

interface AuthenticatedRequestLike extends Request {
  user?: {
    userId?: string;
    tenantId?: string;
  };
}

function extractEntityId(
  params: Record<string, unknown> | undefined,
): string | null {
  if (!params || typeof params !== 'object') return null;
  for (const key of [
    'id',
    'contractId',
    'employeeId',
    'branchId',
    'departmentId',
    'fieldDefId',
    'flagKey',
    'deviceId',
    'cycleId',
    'jobId',
    'applicationId',
  ]) {
    const val = params[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

/**
 * Pattern B Universal Maker-Checker Approval Interceptor.
 *
 * - Reads `@Action(actionId)` metadata on mutating HTTP routes (`POST/PUT/PATCH/DELETE`).
 * - Strictly ignores `DIRECT_ONLY` anti-loop actions and Pattern A `NATIVE_WORKFLOW` actions
 *   (preventing double-interception on Leave, Payroll Lock, Device Approval, etc.).
 * - For `MAKER_CHECKER_ENVELOPE` routes, delegates to `ApprovalEngineService`:
 *   1) Runs V1 Field-Diff Sub-Action Routing (`salary`/`bank`/`identity` vs routine edits)
 *   2) Evaluates active `ApprovalPolicy` + `conditionsJson`
 *   3) Honors `ownerBypassOptional` for active system-default `OWNER` (+ WORM audit)
 *   4) If gated, stages a redacted + AAD-encrypted `ChangeRequest` + `ApprovalWorkflowInstance`
 *      and short-circuits with HTTP `202 Accepted` `{ status: 'PENDING_APPROVAL', ... }`.
 */
@Injectable()
export class UniversalApprovalInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    @Optional()
    private readonly approvalEngine?: ApprovalEngineService,
    @Optional()
    private readonly cls?: ClsService,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http' || !this.approvalEngine) {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<AuthenticatedRequestLike>();
    const response = http.getResponse<Response>();

    if (!request || !MUTATING_METHODS.has(request.method.toUpperCase())) {
      return next.handle();
    }

    const actionId = this.reflector.getAllAndOverride<string>(ACTION_KEY_META, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!actionId) {
      return next.handle();
    }

    const node = getActionNode(actionId);
    if (
      !node ||
      node.approval.mode === 'DIRECT_ONLY' ||
      node.approval.pattern !== 'MAKER_CHECKER_ENVELOPE'
    ) {
      return next.handle();
    }

    const tenantId =
      request.user?.tenantId ?? this.cls?.get<string>(TENANT_ID_CLS_KEY);
    const actorUserId = request.user?.userId;
    if (!tenantId || !actorUserId) {
      return next.handle();
    }

    const proposedPayload =
      request.body &&
      typeof request.body === 'object' &&
      !Array.isArray(request.body)
        ? (request.body as Record<string, unknown>)
        : {};

    const entityId = extractEntityId(
      request.params as Record<string, unknown> | undefined,
    );

    return from(
      this.approvalEngine.evaluateAndStageEnvelopeMutation({
        tenantId,
        actorUserId,
        baseActionId: node.actionId,
        entityId,
        method: request.method,
        proposedPayload,
      }),
    ).pipe(
      mergeMap((evaluation) => {
        if (evaluation.intercepted && evaluation.response) {
          response?.status(HttpStatus.ACCEPTED);
          return of(evaluation.response);
        }
        return next.handle();
      }),
    );
  }
}
