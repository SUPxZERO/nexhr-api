import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  APPROVALS_REPOSITORY,
  type IApprovalsRepository,
} from '../data-access/interfaces/approvals.repository.interface';
import { ApproverFallbackResolverService } from './approver-fallback-resolver.service';

const SLA_LEASE_JOB_KEY = 'approvals:sla-escalation';
const SLA_LEASE_TTL_MS = 55_000;
const SLA_SCAN_INTERVAL_MS = 60_000;
const MAX_OVERDUE_PER_TENANT = 50;

export interface SlaEscalationScanResult {
  readonly acquiredLease: boolean;
  readonly tenantsScanned: number;
  readonly escalatedCount: number;
  readonly escalatedWorkflowIds: readonly string[];
}

@Injectable()
export class ApprovalSlaEscalationService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ApprovalSlaEscalationService.name);
  private readonly holderId = `api-${process.pid}-${randomUUID().slice(0, 8)}`;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(APPROVALS_REPOSITORY)
    private readonly repository: IApprovalsRepository,
    private readonly fallbackResolver: ApproverFallbackResolverService,
  ) {}

  onModuleInit(): void {
    if (
      process.env.NODE_ENV === 'test' ||
      process.env.DISABLE_SLA_SCANNER === 'true'
    ) {
      return;
    }
    this.timer = setInterval(() => {
      void this.scanAndEscalateOverdueWorkflows().catch((err: unknown) => {
        this.logger.warn(
          `SLA escalation scan failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }, SLA_SCAN_INTERVAL_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /**
   * Leader-elected SLA escalation sweep across all active tenants.
   * Escalates overdue PENDING workflows to the next fallback tier — NEVER auto-approves.
   */
  async scanAndEscalateOverdueWorkflows(
    now: Date = new Date(),
  ): Promise<SlaEscalationScanResult> {
    const acquired = await this.repository.tryAcquireSchedulerLease(
      SLA_LEASE_JOB_KEY,
      this.holderId,
      SLA_LEASE_TTL_MS,
    );
    if (!acquired) {
      return {
        acquiredLease: false,
        tenantsScanned: 0,
        escalatedCount: 0,
        escalatedWorkflowIds: [],
      };
    }

    const tenantIds = await this.repository.listActiveTenantIds();
    const escalatedWorkflowIds: string[] = [];

    for (const tenantId of tenantIds) {
      const overdue = await this.repository.findOverdueWorkflows(
        tenantId,
        now,
        MAX_OVERDUE_PER_TENANT,
      );
      for (const wf of overdue) {
        const stages = this.fallbackResolver.extractStagesFromSnapshot(wf);
        const currentStage = stages.find(
          (s) => s.stageOrder === wf.currentStage,
        );
        if (!currentStage) continue;

        const excludedIds = new Set<string>([
          wf.requesterId.trim().toLowerCase(),
        ]);
        if (wf.subjectUserId) {
          excludedIds.add(wf.subjectUserId.trim().toLowerCase());
        }

        const escTarget = await this.fallbackResolver.resolveEscalationTargets({
          tenantId,
          stage: currentStage,
          excludedIds,
          branchId: wf.branchId,
          now,
        });

        const updatedStages = stages.map((st) =>
          st.stageOrder === currentStage.stageOrder
            ? {
                ...st,
                escalatedToRef: escTarget.escalatedToRef,
                escalatedToUserIds: escTarget.userIds,
              }
            : st,
        );

        const nextStepsSnapshot: Record<string, unknown> = {
          ...(wf.stepsSnapshot ?? {}),
          stages: updatedStages,
          lastEscalatedAt: now.toISOString(),
          escalatedToRef: escTarget.escalatedToRef,
        };

        const escalationActorId = escTarget.userIds[0] ?? wf.requesterId;
        const reason = `SLA breached at stage ${currentStage.stageOrder}; escalated to ${escTarget.escalatedToRef ?? 'OWNER'} (never auto-approved).`;

        await this.repository.markWorkflowEscalated(tenantId, wf.workflowId, {
          stageOrder: currentStage.stageOrder,
          actorUserId: escalationActorId,
          escalatedToRef: escTarget.escalatedToRef,
          escalatedToUserIds: escTarget.userIds,
          stepsSnapshot: nextStepsSnapshot,
          nextEscalateAt: new Date(
            now.getTime() + Math.max(1, currentStage.slaHours) * 3_600_000,
          ),
          reason,
        });

        escalatedWorkflowIds.push(wf.workflowId);
      }
    }

    return {
      acquiredLease: true,
      tenantsScanned: tenantIds.length,
      escalatedCount: escalatedWorkflowIds.length,
      escalatedWorkflowIds,
    };
  }
}
