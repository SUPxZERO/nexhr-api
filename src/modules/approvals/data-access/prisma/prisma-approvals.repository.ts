import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  createUnitOfWork,
  unwrapUnitOfWork,
  type UnitOfWork,
} from '../../../../common/types/unit-of-work';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActorApprovalIdentity,
  ApprovalActionLogEntity,
  ApprovalDecisionStatus,
  ApprovalDelegationEntity,
  ApprovalPolicyEntity,
  ApprovalWorkflowEntity,
  ApproverUserCandidate,
  ChangeRequestEntity,
  CreateChangeRequestRecordInput,
  CreateDelegationRepoInput,
  CreateWorkflowRecordInput,
  EmployeeOrgTarget,
  IApprovalsRepository,
  LockedWorkflowContext,
  UpsertApprovalPolicyRepoInput,
  WormAuditInput,
} from '../interfaces/approvals.repository.interface';
import {
  mapApprovalActionLogRow,
  mapApprovalWorkflowRow,
  mapChangeRequestRow,
} from './prisma-approvals.mappers';
import {
  countActiveOwnersInTx,
  markWorkflowEscalatedInTx,
  persistDecisionInTx,
  queryActiveUserCandidateInTx,
  queryActiveUsersByRoleInTx,
  queryActorIdentityInTx,
  queryEmployeeOrgTargetInTx,
  queryUsersOnApprovedLeaveInTx,
} from './prisma-approvals-org.helper';
import {
  appendWormAuditInTx,
  createDelegationInTx,
  listDelegationsInTx,
  queryActiveDelegationsInTx,
  queryActivePoliciesInTx,
  queryPoliciesForActionInTx,
  revokeDelegationInTx,
  upsertPolicyVersionedInTx,
  type ApprovalsTxClient,
} from './prisma-approvals-policy-delegation.helper';

@Injectable()
export class PrismaApprovalsRepository implements IApprovalsRepository {
  constructor(private readonly prisma: TenantPrismaService) {}

  private withTx<T>(
    tenantId: string,
    uow: UnitOfWork | undefined,
    fn: (tx: ApprovalsTxClient) => Promise<T>,
  ): Promise<T> {
    if (uow) {
      return fn(unwrapUnitOfWork<ApprovalsTxClient>(uow, tenantId));
    }
    return this.prisma.runInTenantTransaction(
      (tx) => fn(tx as ApprovalsTxClient),
      tenantId,
    );
  }

  runInTransaction<T>(
    tenantId: string,
    work: (uow: UnitOfWork) => Promise<T>,
  ): Promise<T> {
    return this.prisma.runInTenantTransaction(
      (tx) => work(createUnitOfWork(tenantId, tx)),
      tenantId,
    );
  }

  withLockedWorkflow<T>(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    work: (ctx: LockedWorkflowContext) => Promise<T>,
  ): Promise<T> {
    return this.prisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as ApprovalsTxClient;
      const uow = createUnitOfWork(tenantId, tx);

      await tx.$queryRaw`
        SELECT workflow_id
          FROM approval_workflow_instances
         WHERE tenant_id = ${tenantId}::uuid
           AND workflow_id = ${workflowId}::uuid
         FOR UPDATE
      `;

      const row = await tx.approvalWorkflowInstance.findFirst({
        where: { tenantId, workflowId },
      });
      const instance = row
        ? mapApprovalWorkflowRow(row as unknown as Record<string, unknown>)
        : null;

      const crRow = instance?.changeRequestId
        ? await tx.changeRequest.findFirst({
            where: { tenantId, changeRequestId: instance.changeRequestId },
          })
        : null;
      const changeRequest = crRow
        ? mapChangeRequestRow(crRow as unknown as Record<string, unknown>)
        : null;

      const logRows = instance
        ? await tx.approvalActionLog.findMany({
            where: { tenantId, workflowId },
            orderBy: { decidedAt: 'asc' },
          })
        : [];
      const actionLogs = logRows.map((l) =>
        mapApprovalActionLogRow(l as unknown as Record<string, unknown>),
      );

      const actorIdentity = await queryActorIdentityInTx(
        tx,
        tenantId,
        actorUserId,
      );
      const activeOwnerCount = await countActiveOwnersInTx(tx, tenantId);

      const ctx: LockedWorkflowContext = {
        uow,
        instance,
        changeRequest,
        actionLogs,
        actorIdentity,
        activeOwnerCount,
        findActiveDelegations: (actionKey) =>
          queryActiveDelegationsInTx(tx, tenantId, actionKey, new Date()),
        findPolicyByAction: async (actionKey) => {
          const list = await queryPoliciesForActionInTx(tx, tenantId, actionKey);
          return list[0] ?? null;
        },
        getUserIdentity: (userId) =>
          queryActorIdentityInTx(tx, tenantId, userId),
        persistDecisionAndWorm: (input) =>
          persistDecisionInTx(tx, instance, input),
        updateChangeRequest: async (changeRequestId, patch) => {
          const updated = await tx.changeRequest.update({
            where: { changeRequestId },
            data: {
              ...(patch.status !== undefined ? { status: patch.status } : {}),
              ...(patch.workflowId !== undefined
                ? { workflowId: patch.workflowId }
                : {}),
              ...(patch.executedAt !== undefined
                ? { executedAt: patch.executedAt }
                : {}),
              ...(patch.executionResultJson !== undefined
                ? {
                    executionResultJson:
                      patch.executionResultJson as Prisma.InputJsonValue,
                  }
                : {}),
              ...(patch.executionError !== undefined
                ? { executionError: patch.executionError }
                : {}),
            },
          });
          return mapChangeRequestRow(
            updated as unknown as Record<string, unknown>,
          );
        },
      };

      return work(ctx);
    }, tenantId);
  }

  listActivePolicies(
    tenantId: string,
    uow?: UnitOfWork,
  ): Promise<ApprovalPolicyEntity[]> {
    return this.withTx(tenantId, uow, (tx) =>
      queryActivePoliciesInTx(tx, tenantId),
    );
  }

  findActivePoliciesForAction(
    tenantId: string,
    actionKey: string,
    uow?: UnitOfWork,
  ): Promise<ApprovalPolicyEntity[]> {
    return this.withTx(tenantId, uow, (tx) =>
      queryPoliciesForActionInTx(tx, tenantId, actionKey),
    );
  }

  upsertPolicyVersioned(
    input: UpsertApprovalPolicyRepoInput,
  ): Promise<ApprovalPolicyEntity> {
    return this.prisma.runInTenantTransaction(
      (tx) => upsertPolicyVersionedInTx(tx as ApprovalsTxClient, input),
      input.tenantId,
    );
  }

  async createWorkflowInUow(
    uow: UnitOfWork,
    input: CreateWorkflowRecordInput,
  ): Promise<ApprovalWorkflowEntity> {
    const tx = unwrapUnitOfWork<ApprovalsTxClient>(uow, input.tenantId);
    const row = await tx.approvalWorkflowInstance.create({
      data: {
        tenantId: input.tenantId,
        snapshotId: input.snapshotId ?? null,
        changeRequestId: input.changeRequestId ?? null,
        actionKey: input.actionKey,
        policyId: input.policyId ?? null,
        policyVersion: input.policyVersion ?? null,
        requesterId: input.requesterId,
        subjectUserId: input.subjectUserId ?? null,
        branchId: input.branchId ?? null,
        departmentId: input.departmentId ?? null,
        targetEntityType: input.targetEntityType,
        targetEntityId: input.targetEntityId,
        targetVersion: input.targetVersion,
        payloadHash: input.payloadHash,
        currentStage: 1,
        totalStages: input.totalStages,
        stepsSnapshot: input.stepsSnapshot as Prisma.InputJsonValue,
        decision: 'PENDING',
        dueAt: input.dueAt ?? null,
        escalateAt: input.escalateAt ?? null,
      },
    });
    return mapApprovalWorkflowRow(row as unknown as Record<string, unknown>);
  }

  async createChangeRequestInUow(
    uow: UnitOfWork,
    input: CreateChangeRequestRecordInput,
  ): Promise<ChangeRequestEntity> {
    const tx = unwrapUnitOfWork<ApprovalsTxClient>(uow, input.tenantId);
    const row = await tx.changeRequest.create({
      data: {
        tenantId: input.tenantId,
        entityType: input.entityType,
        entityId: input.entityId ?? null,
        actionKey: input.actionKey,
        operationType: input.operationType,
        baseVersion: input.baseVersion,
        beforeJson:
          input.beforeJson === null
            ? Prisma.DbNull
            : (input.beforeJson as Prisma.InputJsonValue),
        beforeHash: input.beforeHash,
        proposedJson: input.proposedJson as Prisma.InputJsonValue,
        diffJson: input.diffJson as Prisma.InputJsonValue,
        sensitivePayloadEnc: input.sensitivePayloadEnc,
        summaryEn: input.summaryEn.slice(0, 500),
        summaryKh: input.summaryKh.slice(0, 500),
        effectiveFrom: new Date(),
        status: input.status ?? 'PENDING_APPROVAL',
        requestedById: input.requestedById,
        subjectEmployeeId: input.subjectEmployeeId ?? null,
      },
    });
    return mapChangeRequestRow(row as unknown as Record<string, unknown>);
  }

  async linkChangeRequestWorkflowInUow(
    uow: UnitOfWork,
    tenantId: string,
    changeRequestId: string,
    workflowId: string,
  ): Promise<void> {
    const tx = unwrapUnitOfWork<ApprovalsTxClient>(uow, tenantId);
    await tx.changeRequest.update({
      where: { changeRequestId },
      data: { workflowId },
    });
  }

  findWorkflowWithDetails(
    tenantId: string,
    workflowId: string,
    uow?: UnitOfWork,
  ): Promise<{
    instance: ApprovalWorkflowEntity;
    changeRequest: ChangeRequestEntity | null;
    actionLogs: ApprovalActionLogEntity[];
  } | null> {
    return this.withTx(tenantId, uow, async (tx) => {
      const row = await tx.approvalWorkflowInstance.findFirst({
        where: { tenantId, workflowId },
        include: {
          actionLogs: { orderBy: { decidedAt: 'asc' } },
          changeRequest: true,
        },
      });
      if (!row) return null;
      return {
        instance: mapApprovalWorkflowRow(
          row as unknown as Record<string, unknown>,
        ),
        changeRequest: row.changeRequest
          ? mapChangeRequestRow(
              row.changeRequest as unknown as Record<string, unknown>,
            )
          : null,
        actionLogs: row.actionLogs.map((l) =>
          mapApprovalActionLogRow(l as unknown as Record<string, unknown>),
        ),
      };
    });
  }

  async markWorkflowInvalidated(
    tenantId: string,
    workflowId: string,
    actorUserId: string,
    reason: string,
    changeRequestId?: string | null,
  ): Promise<void> {
    await this.prisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as ApprovalsTxClient;
      await tx.approvalWorkflowInstance.update({
        where: { workflowId },
        data: { decision: 'INVALIDATED', decidedAt: new Date(), comment: reason },
      });
      if (changeRequestId) {
        await tx.changeRequest.update({
          where: { changeRequestId },
          data: { status: 'INVALIDATED' },
        });
      }
      await appendWormAuditInTx(tx, {
        tenantId,
        actorUserId,
        actorKind: 'HUMAN',
        workflowId,
        changeRequestId: changeRequestId ?? null,
        action: 'APPROVAL_INVALIDATED',
        entityType: 'APPROVAL_ROUTING',
        entityId: workflowId,
        summaryEn: reason,
        beforeAfterJson: { workflowId, reason },
      });
    }, tenantId);
  }

  listTenantWorkflowsForInbox(
    tenantId: string,
    filter: {
      decisions?: readonly ApprovalDecisionStatus[];
      requesterId?: string;
      actionKey?: string;
      category?: string;
      q?: string;
      take?: number;
    },
  ): Promise<ApprovalWorkflowEntity[]> {
    return this.prisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as ApprovalsTxClient;
      const q = filter.q?.trim();
      const rawCategory = filter.category?.trim();
      const category =
        rawCategory && rawCategory.toUpperCase() !== 'ALL'
          ? rawCategory
          : undefined;

      const andClauses: Prisma.ApprovalWorkflowInstanceWhereInput[] = [];

      if (category) {
        const catLower = category.toLowerCase();
        andClauses.push({
          OR: [
            { actionKey: { startsWith: `${catLower}.`, mode: 'insensitive' } },
            { actionKey: { startsWith: `${catLower}_`, mode: 'insensitive' } },
            { targetEntityType: { contains: category, mode: 'insensitive' } },
          ],
        });
      }

      if (q) {
        const matchedUserIds = new Set<string>();
        const matchedLeaveIds = new Set<string>();
        const txLookup = tx as unknown as {
          employee?: {
            findMany?(
              args: Prisma.EmployeeFindManyArgs,
            ): Promise<Array<{ userId?: string | null }>>;
          };
          userAccount?: {
            findMany?(
              args: Prisma.UserAccountFindManyArgs,
            ): Promise<Array<{ userId?: string | null }>>;
          };
          leaveRequest?: {
            findMany?(
              args: Prisma.LeaveRequestFindManyArgs,
            ): Promise<Array<{ leaveId?: string | null }>>;
          };
        };
        if (typeof txLookup.employee?.findMany === 'function') {
          const empMatches = await txLookup.employee.findMany({
            where: {
              tenantId,
              userId: { not: null },
              OR: [
                { employeeCode: { contains: q, mode: 'insensitive' } },
                { fullNameEn: { contains: q, mode: 'insensitive' } },
                { fullNameKh: { contains: q, mode: 'insensitive' } },
              ],
            },
            select: { userId: true },
            take: 100,
          });
          for (const emp of empMatches) {
            if (emp.userId) matchedUserIds.add(String(emp.userId));
          }
        }
        if (typeof txLookup.userAccount?.findMany === 'function') {
          const uaMatches = await txLookup.userAccount.findMany({
            where: {
              email: { contains: q, mode: 'insensitive' },
            },
            select: { userId: true },
            take: 100,
          });
          for (const ua of uaMatches) {
            if (ua.userId) matchedUserIds.add(String(ua.userId));
          }
        }
        if (typeof txLookup.leaveRequest?.findMany === 'function') {
          const leaveMatches = await txLookup.leaveRequest.findMany({
            where: {
              tenantId,
              employee: {
                is: {
                  tenantId,
                  OR: [
                    { employeeCode: { contains: q, mode: 'insensitive' } },
                    { fullNameEn: { contains: q, mode: 'insensitive' } },
                    { fullNameKh: { contains: q, mode: 'insensitive' } },
                  ],
                },
              },
            },
            select: { leaveId: true },
            take: 200,
          });
          for (const leave of leaveMatches) {
            if (leave.leaveId) matchedLeaveIds.add(String(leave.leaveId));
          }
        }
        const userIdList = Array.from(matchedUserIds);
        const leaveIdList = Array.from(matchedLeaveIds);

        andClauses.push({
          OR: [
            { actionKey: { contains: q, mode: 'insensitive' } },
            { targetEntityType: { contains: q, mode: 'insensitive' } },
            { targetEntityId: { contains: q, mode: 'insensitive' } },
            { comment: { contains: q, mode: 'insensitive' } },
            {
              changeRequest: {
                is: {
                  OR: [
                    { summaryEn: { contains: q, mode: 'insensitive' } },
                    { summaryKh: { contains: q, mode: 'insensitive' } },
                  ],
                },
              },
            },
            ...(userIdList.length > 0
              ? [
                  { requesterId: { in: userIdList } },
                  { subjectUserId: { in: userIdList } },
                ]
              : []),
            ...(leaveIdList.length > 0
              ? [
                  {
                    targetEntityType: 'LeaveRequest',
                    targetEntityId: { in: leaveIdList },
                  },
                ]
              : []),
          ],
        });
      }

      const rows = await tx.approvalWorkflowInstance.findMany({
        where: {
          tenantId,
          ...(filter.decisions && filter.decisions.length > 0
            ? { decision: { in: [...filter.decisions] } }
            : {}),
          ...(filter.requesterId ? { requesterId: filter.requesterId } : {}),
          ...(filter.actionKey ? { actionKey: filter.actionKey } : {}),
          ...(andClauses.length > 0 ? { AND: andClauses } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: Math.min(Math.max(1, filter.take ?? 200), 500),
      });
      return rows.map((r) =>
        mapApprovalWorkflowRow(r as unknown as Record<string, unknown>),
      );
    }, tenantId);
  }

  findActiveDelegations(
    tenantId: string,
    actionKey: string,
    uow?: UnitOfWork,
    now: Date = new Date(),
  ): Promise<ApprovalDelegationEntity[]> {
    return this.withTx(tenantId, uow, (tx) =>
      queryActiveDelegationsInTx(tx, tenantId, actionKey, now),
    );
  }

  listDelegations(
    tenantId: string,
    filter?: { userId?: string; activeOnly?: boolean },
  ): Promise<ApprovalDelegationEntity[]> {
    return this.prisma.runInTenantTransaction(
      (tx) => listDelegationsInTx(tx as ApprovalsTxClient, tenantId, filter),
      tenantId,
    );
  }

  createDelegation(
    input: CreateDelegationRepoInput,
  ): Promise<ApprovalDelegationEntity> {
    return this.prisma.runInTenantTransaction(
      (tx) => createDelegationInTx(tx as ApprovalsTxClient, input),
      input.tenantId,
    );
  }

  revokeDelegation(
    tenantId: string,
    delegationId: string,
    actorUserId: string,
    isTenantAdmin: boolean,
  ): Promise<ApprovalDelegationEntity> {
    return this.prisma.runInTenantTransaction(
      (tx) =>
        revokeDelegationInTx(
          tx as ApprovalsTxClient,
          tenantId,
          delegationId,
          actorUserId,
          isTenantAdmin,
        ),
      tenantId,
    );
  }

  getActorIdentity(
    tenantId: string,
    userId: string,
    uow?: UnitOfWork,
  ): Promise<ActorApprovalIdentity> {
    return this.withTx(tenantId, uow, (tx) =>
      queryActorIdentityInTx(tx, tenantId, userId),
    );
  }

  findEmployeeOrgTarget(
    tenantId: string,
    lookup: { employeeId?: string | null; userId?: string | null },
    uow?: UnitOfWork,
  ): Promise<EmployeeOrgTarget | null> {
    return this.withTx(tenantId, uow, (tx) =>
      queryEmployeeOrgTargetInTx(tx, tenantId, lookup),
    );
  }

  findActiveUsersByRole(
    tenantId: string,
    roleName: string,
    options?: { branchId?: string | null; systemDefaultOnly?: boolean },
    uow?: UnitOfWork,
  ): Promise<ApproverUserCandidate[]> {
    return this.withTx(tenantId, uow, (tx) =>
      queryActiveUsersByRoleInTx(tx, tenantId, roleName, options),
    );
  }

  findActiveUserCandidate(
    tenantId: string,
    userId: string,
    uow?: UnitOfWork,
  ): Promise<ApproverUserCandidate | null> {
    return this.withTx(tenantId, uow, (tx) =>
      queryActiveUserCandidateInTx(tx, tenantId, userId),
    );
  }

  findUsersOnApprovedLeave(
    tenantId: string,
    userIds: readonly string[],
    atDate: Date,
    uow?: UnitOfWork,
  ): Promise<Set<string>> {
    return this.withTx(tenantId, uow, (tx) =>
      queryUsersOnApprovedLeaveInTx(tx, tenantId, userIds, atDate),
    );
  }

  appendWormAudit(input: WormAuditInput, uow?: UnitOfWork): Promise<string> {
    return this.withTx(input.tenantId, uow, (tx) =>
      appendWormAuditInTx(tx, input),
    );
  }

  async tryAcquireSchedulerLease(
    jobKey: string,
    holderId: string,
    ttlMs: number,
  ): Promise<boolean> {
    const now = new Date();
    const leasedUntil = new Date(now.getTime() + ttlMs);
    const updated = await this.prisma.schedulerLease.updateMany({
      where: { jobKey, OR: [{ leasedUntil: { lte: now } }, { holderId }] },
      data: { holderId, leasedUntil },
    });
    if (updated.count > 0) return true;
    try {
      await this.prisma.schedulerLease.create({
        data: { jobKey, holderId, leasedUntil },
      });
      return true;
    } catch {
      return false;
    }
  }

  async listActiveTenantIds(): Promise<string[]> {
    const rows = await this.prisma.tenant.findMany({
      where: { status: 'ACTIVE' },
      select: { tenantId: true },
    });
    return rows.map((r) => r.tenantId);
  }

  findOverdueWorkflows(
    tenantId: string,
    now: Date,
    limit: number,
  ): Promise<ApprovalWorkflowEntity[]> {
    return this.prisma.runInTenantTransaction(async (txRaw) => {
      const tx = txRaw as ApprovalsTxClient;
      const rows = await tx.approvalWorkflowInstance.findMany({
        where: {
          tenantId,
          decision: 'PENDING',
          OR: [{ escalateAt: { lte: now } }, { dueAt: { lte: now } }],
        },
        orderBy: { createdAt: 'asc' },
        take: Math.min(Math.max(1, limit), 100),
      });
      return rows.map((r) =>
        mapApprovalWorkflowRow(r as unknown as Record<string, unknown>),
      );
    }, tenantId);
  }

  markWorkflowEscalated(
    tenantId: string,
    workflowId: string,
    meta: {
      stageOrder: number;
      actorUserId: string;
      escalatedToRef: string | null;
      escalatedToUserIds: readonly string[];
      stepsSnapshot: Record<string, unknown>;
      nextEscalateAt: Date | null;
      reason: string;
    },
  ): Promise<ApprovalWorkflowEntity> {
    return this.prisma.runInTenantTransaction(
      (tx) =>
        markWorkflowEscalatedInTx(
          tx as ApprovalsTxClient,
          tenantId,
          workflowId,
          meta,
        ),
      tenantId,
    );
  }
}
