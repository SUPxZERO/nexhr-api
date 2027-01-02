import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type {
  ApprovalDelegationEntity,
  ApprovalPolicyEntity,
  CreateDelegationRepoInput,
  UpsertApprovalPolicyRepoInput,
  WormAuditInput,
} from '../interfaces/approvals.repository.interface';
import {
  mapApprovalDelegationRow,
  mapApprovalPolicyRow,
  mapApprovalStageRow,
} from './prisma-approvals.mappers';

export type ApprovalsTxClient = Prisma.TransactionClient;

export async function appendWormAuditInTx(
  tx: ApprovalsTxClient,
  input: WormAuditInput,
): Promise<string> {
  const row = await tx.wormAuditLog.create({
    data: {
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      actorKind: input.actorKind ?? 'HUMAN',
      snapshotId: input.snapshotId ?? null,
      changeRequestId: input.changeRequestId ?? null,
      workflowId: input.workflowId ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId ?? null,
      summaryEn: input.summaryEn ?? null,
      summaryKh: input.summaryKh ?? null,
      beforeAfterJson: input.beforeAfterJson as Prisma.InputJsonValue,
    },
    select: { auditId: true },
  });
  return row.auditId;
}

export async function queryActivePoliciesInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
): Promise<ApprovalPolicyEntity[]> {
  const now = new Date();
  const rows = await tx.approvalPolicy.findMany({
    where: {
      tenantId,
      validFrom: { lte: now },
      OR: [{ validTo: null }, { validTo: { gt: now } }],
    },
    include: { stages: { orderBy: { stageOrder: 'asc' } } },
    orderBy: [{ actionKey: 'asc' }, { priority: 'asc' }, { version: 'desc' }],
  });
  return rows.map((row) =>
    mapApprovalPolicyRow(
      row as unknown as Record<string, unknown>,
      row.stages.map((st) =>
        mapApprovalStageRow(st as unknown as Record<string, unknown>),
      ),
    ),
  );
}

export async function queryPoliciesForActionInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  actionKey: string,
): Promise<ApprovalPolicyEntity[]> {
  const now = new Date();
  const rows = await tx.approvalPolicy.findMany({
    where: {
      tenantId,
      actionKey,
      validFrom: { lte: now },
      OR: [{ validTo: null }, { validTo: { gt: now } }],
    },
    include: { stages: { orderBy: { stageOrder: 'asc' } } },
    orderBy: [{ priority: 'asc' }, { version: 'desc' }],
  });
  return rows.map((row) =>
    mapApprovalPolicyRow(
      row as unknown as Record<string, unknown>,
      row.stages.map((st) =>
        mapApprovalStageRow(st as unknown as Record<string, unknown>),
      ),
    ),
  );
}

export async function upsertPolicyVersionedInTx(
  tx: ApprovalsTxClient,
  input: UpsertApprovalPolicyRepoInput,
): Promise<ApprovalPolicyEntity> {
  const now = new Date();
  const newValidFrom = input.validFrom ?? now;

  const existing = await tx.approvalPolicy.findFirst({
    where: {
      tenantId: input.tenantId,
      actionKey: input.actionKey,
      OR: [{ validTo: null }, { validTo: { gt: now } }],
    },
    orderBy: [{ version: 'desc' }, { priority: 'asc' }],
  });

  const latestAny =
    existing ??
    (await tx.approvalPolicy.findFirst({
      where: { tenantId: input.tenantId, actionKey: input.actionKey },
      orderBy: { version: 'desc' },
    }));
  const nextVersion = latestAny ? latestAny.version + 1 : 1;

  let closedPriorValidTo: Date | null = null;
  if (existing) {
    closedPriorValidTo =
      newValidFrom.getTime() >= existing.validFrom.getTime()
        ? newValidFrom
        : existing.validFrom;
    await tx.approvalPolicy.update({
      where: { policyId: existing.policyId },
      data: { validTo: closedPriorValidTo },
    });
  }

  const createdPolicy = await tx.approvalPolicy.create({
    data: {
      tenantId: input.tenantId,
      actionKey: input.actionKey,
      nameEn: input.nameEn ?? existing?.nameEn ?? null,
      nameKh: input.nameKh ?? existing?.nameKh ?? null,
      requireApproval: input.requireApproval,
      isActive: input.isActive,
      isLockedFloor: input.isLockedFloor,
      ownerBypassOptional: input.ownerBypassOptional,
      allowTelegramTap: input.allowTelegramTap,
      requireStepUpMfa: input.requireStepUpMfa,
      conditionsJson:
        input.conditionsJson === undefined || input.conditionsJson === null
          ? Prisma.DbNull
          : (input.conditionsJson as Prisma.InputJsonValue),
      fallbackChainJson:
        input.fallbackChainJson === undefined ||
        input.fallbackChainJson === null
          ? Prisma.DbNull
          : (input.fallbackChainJson as unknown as Prisma.InputJsonValue),
      priority: input.priority ?? existing?.priority ?? 100,
      validFrom: newValidFrom,
      validTo: input.validTo ?? null,
      version: nextVersion,
      updatedByUserId: input.actorUserId,
    },
  });

  const sortedStages = [...input.stages].sort(
    (a, b) => a.stageOrder - b.stageOrder,
  );
  const createdStages = [];
  for (const stage of sortedStages) {
    const stRow = await tx.approvalStage.create({
      data: {
        tenantId: input.tenantId,
        policyId: createdPolicy.policyId,
        stageOrder: stage.stageOrder,
        mode: stage.mode,
        quorum: stage.quorum,
        approverType: stage.approverType,
        approverRef: stage.approverRef,
        labelEn: stage.labelEn ?? null,
        labelKh: stage.labelKh ?? null,
        onRevisionAction: stage.onRevisionAction ?? 'RESTART_STAGE_1',
        slaHours: stage.slaHours ?? 24,
        escalateToRef: stage.escalateToRef ?? null,
        allowInlineEdit: stage.allowInlineEdit ?? false,
      },
    });
    createdStages.push(
      mapApprovalStageRow(stRow as unknown as Record<string, unknown>),
    );
  }

  await appendWormAuditInTx(tx, {
    tenantId: input.tenantId,
    actorUserId: input.actorUserId,
    actorKind: 'HUMAN',
    action: existing ? 'APPROVAL_POLICY_UPDATED' : 'APPROVAL_POLICY_CREATED',
    entityType: 'APPROVAL_ROUTING',
    entityId: createdPolicy.policyId,
    summaryEn: existing
      ? `Versioned approval policy "${input.actionKey}" to v${nextVersion}`
      : `Created approval policy "${input.actionKey}" v${nextVersion}`,
    summaryKh: `បានកែប្រែច្បាប់អនុម័ត "${input.actionKey}" ជំនាន់ v${nextVersion}`,
    beforeAfterJson: {
      before: existing
        ? {
            policyId: existing.policyId,
            version: existing.version,
            isActive: existing.isActive,
            validTo: closedPriorValidTo?.toISOString() ?? null,
          }
        : null,
      after: {
        policyId: createdPolicy.policyId,
        actionKey: createdPolicy.actionKey,
        version: createdPolicy.version,
        isActive: createdPolicy.isActive,
        requireApproval: createdPolicy.requireApproval,
        stageCount: createdStages.length,
      },
    },
  });

  return mapApprovalPolicyRow(
    createdPolicy as unknown as Record<string, unknown>,
    createdStages,
  );
}

export async function queryActiveDelegationsInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  actionKey: string,
  now: Date,
): Promise<ApprovalDelegationEntity[]> {
  const rows = await tx.approvalDelegation.findMany({
    where: {
      tenantId,
      isActive: true,
      validFrom: { lte: now },
      validTo: { gte: now },
    },
    include: {
      fromUser: { select: { email: true } },
      toUser: { select: { email: true } },
    },
  });
  return rows
    .map((r) => mapApprovalDelegationRow(r as unknown as Record<string, unknown>))
    .filter(
      (d) =>
        d.actionKeys.length === 0 ||
        d.actionKeys.includes('*') ||
        actionKey === '*' ||
        d.actionKeys.includes(actionKey),
    );
}

export async function listDelegationsInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  filter?: { userId?: string; activeOnly?: boolean },
): Promise<ApprovalDelegationEntity[]> {
  const rows = await tx.approvalDelegation.findMany({
    where: {
      tenantId,
      ...(filter?.activeOnly ? { isActive: true } : {}),
      ...(filter?.userId
        ? { OR: [{ fromUserId: filter.userId }, { toUserId: filter.userId }] }
        : {}),
    },
    include: {
      fromUser: { select: { email: true } },
      toUser: { select: { email: true } },
    },
    orderBy: { validFrom: 'desc' },
  });
  return rows.map((r) =>
    mapApprovalDelegationRow(r as unknown as Record<string, unknown>),
  );
}

export async function createDelegationInTx(
  tx: ApprovalsTxClient,
  input: CreateDelegationRepoInput,
): Promise<ApprovalDelegationEntity> {
  const memberships = await tx.tenantMembership.findMany({
    where: {
      tenantId: input.tenantId,
      userId: { in: [input.fromUserId, input.toUserId] },
      status: 'ACTIVE',
    },
    select: { userId: true },
  });
  const activeSet = new Set(memberships.map((m) => m.userId));
  if (!activeSet.has(input.fromUserId)) {
    throw new BadRequestException(
      'Delegator does not hold an ACTIVE membership in this tenant.',
    );
  }
  if (!activeSet.has(input.toUserId)) {
    throw new BadRequestException(
      'Delegatee does not hold an ACTIVE membership in this tenant.',
    );
  }

  const chainedOverlap = await tx.approvalDelegation.findFirst({
    where: {
      tenantId: input.tenantId,
      isActive: true,
      validFrom: { lt: input.validTo },
      validTo: { gt: input.validFrom },
      OR: [{ toUserId: input.fromUserId }, { fromUserId: input.toUserId }],
    },
  });
  if (chainedOverlap) {
    throw new ConflictException(
      'DELEGATION_CHAIN_FORBIDDEN: Chained multi-hop delegations (> 1 hop) are prohibited during overlapping validity windows.',
    );
  }

  const created = await tx.approvalDelegation.create({
    data: {
      tenantId: input.tenantId,
      fromUserId: input.fromUserId,
      toUserId: input.toUserId,
      actionKeys: [...input.actionKeys],
      validFrom: input.validFrom,
      validTo: input.validTo,
      isActive: true,
    },
    include: {
      fromUser: { select: { email: true } },
      toUser: { select: { email: true } },
    },
  });

  await appendWormAuditInTx(tx, {
    tenantId: input.tenantId,
    actorUserId: input.actorUserId,
    actorKind: 'HUMAN',
    action: 'APPROVAL_DELEGATION_CREATED',
    entityType: 'APPROVAL_DELEGATION',
    entityId: created.delegationId,
    summaryEn: `Delegated approval authority from ${input.fromUserId} to ${input.toUserId}`,
    summaryKh: 'បានផ្ទេរសិទ្ធិអនុម័តបណ្ដោះអាសន្ន',
    beforeAfterJson: {
      delegationId: created.delegationId,
      fromUserId: input.fromUserId,
      toUserId: input.toUserId,
      actionKeys: input.actionKeys,
      validFrom: input.validFrom.toISOString(),
      validTo: input.validTo.toISOString(),
    },
  });

  return mapApprovalDelegationRow(created as unknown as Record<string, unknown>);
}

export async function revokeDelegationInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  delegationId: string,
  actorUserId: string,
  isTenantAdmin: boolean,
): Promise<ApprovalDelegationEntity> {
  const existing = await tx.approvalDelegation.findFirst({
    where: { tenantId, delegationId },
  });
  if (!existing) {
    throw new NotFoundException(`Delegation "${delegationId}" not found.`);
  }
  if (
    !isTenantAdmin &&
    existing.fromUserId.toLowerCase() !== actorUserId.toLowerCase()
  ) {
    throw new ForbiddenException(
      'Only the delegator or a TENANT-scoped admin may revoke this delegation.',
    );
  }

  const updated = await tx.approvalDelegation.update({
    where: { delegationId },
    data: { isActive: false },
  });

  await appendWormAuditInTx(tx, {
    tenantId,
    actorUserId,
    actorKind: 'HUMAN',
    action: 'APPROVAL_DELEGATION_REVOKED',
    entityType: 'APPROVAL_DELEGATION',
    entityId: delegationId,
    summaryEn: `Revoked approval delegation ${delegationId}`,
    beforeAfterJson: {
      delegationId,
      fromUserId: existing.fromUserId,
      toUserId: existing.toUserId,
    },
  });

  return mapApprovalDelegationRow(updated as unknown as Record<string, unknown>);
}
