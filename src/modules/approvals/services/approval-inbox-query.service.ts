import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ApprovalRegistryService,
  rehydrateReviewDiff,
  type ActorPiiClearance,
  type ApprovalDiffItem,
  type ApprovalReviewContext,
  type SensitivePayloadBag,
} from '../../../core/approvals';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { getActionNode } from '../../../core/registry';
import {
  APPROVALS_REPOSITORY,
  type ApprovalActionLogEntity,
  type ApprovalDecisionStatus,
  type ApprovalInboxCounts,
  type ApprovalScopeTier,
  type ApprovalWorkflowEntity,
  type ApprovalsInboxTab,
  type IApprovalsRepository,
} from '../data-access/interfaces/approvals.repository.interface';
import {
  ApproverFallbackResolverService,
  type FrozenStageSnapshot,
} from './approver-fallback-resolver.service';

export interface ApprovalInboxItemView {
  readonly workflowId: string;
  readonly actionKey: string | null;
  readonly targetEntityType: string;
  readonly targetEntityId: string;
  readonly targetVersion: number;
  readonly requesterId: string;
  readonly subjectUserId: string | null;
  readonly branchId: string | null;
  readonly departmentId: string | null;
  readonly currentStage: number;
  readonly totalStages: number;
  readonly decision: ApprovalDecisionStatus;
  readonly dueAt: Date | null;
  readonly escalateAt: Date | null;
  readonly decidedAt: Date | null;
  readonly isOverdue: boolean;
  readonly canAct: boolean;
  readonly canViewUpcoming: boolean;
  readonly viewRole: string;
  readonly actedOnBehalfOfId: string | null;
  readonly labelEn: string;
  readonly labelKh: string;
  readonly comment: string | null;
  readonly createdAt: Date;
}

export interface ApprovalDetailView {
  readonly workflow: ApprovalWorkflowEntity;
  readonly stages: readonly FrozenStageSnapshot[];
  readonly actionLogs: readonly ApprovalActionLogEntity[];
  readonly reviewContext: ApprovalReviewContext;
  readonly canAct: boolean;
  readonly canViewUpcoming: boolean;
  readonly canRebase: boolean;
  readonly viewRole: string;
  readonly actedOnBehalfOfId: string | null;
  readonly changeRequest: {
    readonly changeRequestId: string;
    readonly actionKey: string | null;
    readonly operationType: string | null;
    readonly baseVersion: number;
    readonly status: string;
    readonly summaryEn: string;
    readonly summaryKh: string;
    readonly beforeJson: Record<string, unknown> | null;
    readonly proposedJson: Record<string, unknown>;
    readonly diffItems: readonly ApprovalDiffItem[];
    readonly executedAt: Date | null;
    readonly executionError: string | null;
  } | null;
}

const ACTIVE_DECISIONS: readonly ApprovalDecisionStatus[] = [
  'PENDING',
  'ESCALATED',
  'REVISION_REQUESTED',
];

const HISTORY_DECISIONS: readonly ApprovalDecisionStatus[] = [
  'APPROVED',
  'REJECTED',
  'CANCELLED',
  'INVALIDATED',
  'EXPIRED',
  'EDITED_AND_APPROVED',
];

@Injectable()
export class ApprovalInboxQueryService {
  constructor(
    @Inject(APPROVALS_REPOSITORY)
    private readonly repository: IApprovalsRepository,
    private readonly fallbackResolver: ApproverFallbackResolverService,
    @Optional()
    private readonly registry?: ApprovalRegistryService,
    @Optional()
    private readonly fieldEncryption?: FieldEncryptionService,
  ) {}

  async listInbox(params: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly scopeTier: ApprovalScopeTier;
    readonly tab: ApprovalsInboxTab;
    readonly q?: string;
    readonly actionKey?: string;
    readonly category?: string;
    readonly status?: string;
    readonly page: number;
    readonly limit: number;
  }): Promise<{
    items: ApprovalInboxItemView[];
    total: number;
    page: number;
    limit: number;
  }> {
    const [identity, delegations] = await Promise.all([
      this.repository.getActorIdentity(params.tenantId, params.actorUserId),
      this.repository.findActiveDelegations(params.tenantId, '*'),
    ]);

    const isTenantAdmin = params.scopeTier === 'TENANT';
    const decisionsFilter: readonly ApprovalDecisionStatus[] | undefined =
      params.tab === 'HISTORY'
        ? HISTORY_DECISIONS
        : params.tab === 'SUBMITTED_BY_ME'
          ? undefined
          : ACTIVE_DECISIONS;

    const inboxFilter = {
      decisions: decisionsFilter,
      requesterId:
        params.tab === 'SUBMITTED_BY_ME' ? params.actorUserId : undefined,
      actionKey: params.actionKey,
      ...(params.category ? { category: params.category } : {}),
      q: params.q,
      take: 400,
    };

    const rawRows = await this.repository.listTenantWorkflowsForInbox(
      params.tenantId,
      inboxFilter,
    );

    const nowMs = Date.now();
    const matched: ApprovalInboxItemView[] = [];

    for (const wf of rawRows) {
      if (params.status && wf.decision !== params.status) continue;
      const stages = this.fallbackResolver.extractStagesFromSnapshot(wf);
      const perms = this.fallbackResolver.computeActorViewPermissions({
        instance: wf,
        stages,
        actorIdentity: identity,
        activeDelegations: delegations,
        isTenantAdmin,
      });

      const include =
        params.tab === 'NEEDS_MY_ACTION'
          ? perms.canAct
          : params.tab === 'TEAM_UPCOMING'
            ? perms.canViewUpcoming
            : params.tab === 'SUBMITTED_BY_ME'
              ? perms.isRequester
              : perms.isRequester ||
                perms.canAct ||
                isTenantAdmin ||
                wf.approverId?.toLowerCase() ===
                  params.actorUserId.toLowerCase();

      if (!include) continue;

      const node = wf.actionKey ? getActionNode(wf.actionKey) : undefined;
      const isOverdue =
        (wf.decision === 'PENDING' || wf.decision === 'ESCALATED') &&
        Boolean(wf.dueAt && wf.dueAt.getTime() < nowMs);

      matched.push({
        workflowId: wf.workflowId,
        actionKey: wf.actionKey,
        targetEntityType: wf.targetEntityType,
        targetEntityId: wf.targetEntityId,
        targetVersion: wf.targetVersion,
        requesterId: wf.requesterId,
        subjectUserId: wf.subjectUserId,
        branchId: wf.branchId,
        departmentId: wf.departmentId,
        currentStage: wf.currentStage,
        totalStages: wf.totalStages,
        decision: wf.decision,
        dueAt: wf.dueAt,
        escalateAt: wf.escalateAt,
        decidedAt: wf.decidedAt,
        isOverdue,
        canAct: perms.canAct,
        canViewUpcoming: perms.canViewUpcoming,
        viewRole: perms.viewRole,
        actedOnBehalfOfId: perms.actedOnBehalfOfId,
        labelEn: node?.labelEn ?? wf.actionKey ?? wf.targetEntityType,
        labelKh: node?.labelKh ?? wf.actionKey ?? wf.targetEntityType,
        comment: wf.comment,
        createdAt: wf.createdAt,
      });
    }

    const total = matched.length;
    const start = (params.page - 1) * params.limit;
    const items = matched.slice(start, start + params.limit);

    return { items, total, page: params.page, limit: params.limit };
  }

  async getInboxCounts(params: {
    readonly tenantId: string;
    readonly actorUserId: string;
    readonly scopeTier: ApprovalScopeTier;
  }): Promise<ApprovalInboxCounts> {
    const [identity, delegations, activeRows] = await Promise.all([
      this.repository.getActorIdentity(params.tenantId, params.actorUserId),
      this.repository.findActiveDelegations(params.tenantId, '*'),
      this.repository.listTenantWorkflowsForInbox(params.tenantId, {
        decisions: ACTIVE_DECISIONS,
        take: 400,
      }),
    ]);

    const isTenantAdmin = params.scopeTier === 'TENANT';
    const nowMs = Date.now();
    let needsMyAction = 0;
    let submittedByMe = 0;
    let needsRevision = 0;
    let teamUpcoming = 0;
    let overdue = 0;

    for (const wf of activeRows) {
      const stages = this.fallbackResolver.extractStagesFromSnapshot(wf);
      const perms = this.fallbackResolver.computeActorViewPermissions({
        instance: wf,
        stages,
        actorIdentity: identity,
        activeDelegations: delegations,
        isTenantAdmin,
      });

      if (perms.canAct) {
        needsMyAction += 1;
        if (wf.dueAt && wf.dueAt.getTime() < nowMs) {
          overdue += 1;
        }
      }
      if (perms.canViewUpcoming) {
        teamUpcoming += 1;
      }
      if (perms.isRequester) {
        submittedByMe += 1;
        if (wf.decision === 'REVISION_REQUESTED') {
          needsRevision += 1;
        }
      }
    }

    return {
      needsMyAction,
      submittedByMe,
      needsRevision,
      teamUpcoming,
      overdue,
    };
  }

  async getDetailWithContext(params: {
    readonly tenantId: string;
    readonly workflowId: string;
    readonly actorUserId: string;
    readonly scopeTier: ApprovalScopeTier;
    readonly actorClearance: ActorPiiClearance;
  }): Promise<ApprovalDetailView> {
    return this.repository.runInTransaction(params.tenantId, async (uow) => {
      const details = await this.repository.findWorkflowWithDetails(
        params.tenantId,
        params.workflowId,
        uow,
      );
      if (!details) {
        throw new NotFoundException(
          `Approval workflow "${params.workflowId}" not found.`,
        );
      }

      const { instance, changeRequest, actionLogs } = details;
      const stages = this.fallbackResolver.extractStagesFromSnapshot(instance);
      const [identity, delegations] = await Promise.all([
        this.repository.getActorIdentity(
          params.tenantId,
          params.actorUserId,
          uow,
        ),
        this.repository.findActiveDelegations(
          params.tenantId,
          instance.actionKey ?? '*',
          uow,
        ),
      ]);

      const isTenantAdmin = params.scopeTier === 'TENANT';
      const perms = this.fallbackResolver.computeActorViewPermissions({
        instance,
        stages,
        actorIdentity: identity,
        activeDelegations: delegations,
        isTenantAdmin,
      });

      const isPastApprover = actionLogs.some(
        (l) => l.actorUserId.toLowerCase() === params.actorUserId.toLowerCase(),
      );

      if (
        !perms.canAct &&
        !perms.canViewUpcoming &&
        !perms.isRequester &&
        !isTenantAdmin &&
        !isPastApprover
      ) {
        throw new ForbiddenException(
          'Access denied: you are not authorized to inspect this approval workflow.',
        );
      }

      const actionKey = instance.actionKey ?? instance.targetEntityType;
      const node = getActionNode(actionKey);

      // Rehydrate ChangeRequest diff safely respecting ADM-15 PII clearance
      let rehydratedDiff: readonly ApprovalDiffItem[] = [];
      if (changeRequest) {
        const rawDiff = Array.isArray(changeRequest.diffJson)
          ? (changeRequest.diffJson as ApprovalDiffItem[])
          : [];
        let decryptedBag: SensitivePayloadBag | null = null;
        if (
          changeRequest.sensitivePayloadEnc &&
          this.fieldEncryption &&
          (params.actorClearance.hasIdentityBankingPii ||
            params.actorClearance.hasCompensationPayrollPii)
        ) {
          const aad = FieldEncryptionService.formatAad(
            params.tenantId,
            'change_requests',
            'sensitive_payload_enc',
          );
          const jsonStr = this.fieldEncryption.decryptStrict(
            changeRequest.sensitivePayloadEnc,
            aad,
          );
          decryptedBag = JSON.parse(jsonStr) as SensitivePayloadBag;
        }
        rehydratedDiff = rehydrateReviewDiff(
          rawDiff,
          decryptedBag,
          params.actorClearance,
          actionKey,
        );
      }

      let reviewContext: ApprovalReviewContext;
      const adapter = this.registry?.resolveEntityAdapter(
        instance.targetEntityType,
        instance.actionKey,
      );
      if (adapter) {
        reviewContext = await adapter.loadReviewContext(
          uow,
          params.tenantId,
          instance.targetEntityId,
          params.actorClearance,
        );
      } else {
        reviewContext = {
          titleEn: node?.labelEn ?? actionKey,
          titleKh: node?.labelKh ?? actionKey,
          summaryEn:
            changeRequest?.summaryEn ??
            node?.descriptionEn ??
            `Approval request for ${instance.targetEntityType}`,
          summaryKh:
            changeRequest?.summaryKh ??
            node?.descriptionKh ??
            `សំណើអនុម័តសម្រាប់ ${instance.targetEntityType}`,
          beforeAfterDiff: rehydratedDiff,
          deepLinkPath: node?.ui?.routePath ?? '/approvals',
        };
      }

      const canRebase =
        Boolean(changeRequest) &&
        (instance.decision === 'INVALIDATED' ||
          instance.decision === 'REVISION_REQUESTED') &&
        (perms.isRequester || isTenantAdmin);

      return {
        workflow: instance,
        stages,
        actionLogs,
        reviewContext,
        canAct: perms.canAct,
        canViewUpcoming: perms.canViewUpcoming,
        canRebase,
        viewRole: perms.viewRole,
        actedOnBehalfOfId: perms.actedOnBehalfOfId,
        changeRequest: changeRequest
          ? {
              changeRequestId: changeRequest.changeRequestId,
              actionKey: changeRequest.actionKey,
              operationType: changeRequest.operationType,
              baseVersion: changeRequest.baseVersion,
              status: changeRequest.status,
              summaryEn: changeRequest.summaryEn,
              summaryKh: changeRequest.summaryKh,
              beforeJson: changeRequest.beforeJson,
              proposedJson: changeRequest.proposedJson,
              diffItems: rehydratedDiff,
              executedAt: changeRequest.executedAt,
              executionError: changeRequest.executionError,
            }
          : null,
      };
    });
  }
}
