import { Prisma } from '@prisma/client';
import type {
  ActorApprovalIdentity,
  ApprovalWorkflowEntity,
  ApproverUserCandidate,
  EmployeeOrgTarget,
} from '../interfaces/approvals.repository.interface';
import {
  mapApprovalActionLogRow,
  mapApprovalWorkflowRow,
} from './prisma-approvals.mappers';
import type {
  ApprovalActionLogEntity,
  PersistDecisionInput,
} from '../interfaces/approvals.repository.interface';
import {
  appendWormAuditInTx,
  type ApprovalsTxClient,
} from './prisma-approvals-policy-delegation.helper';

export async function queryActorIdentityInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  userId: string,
): Promise<ActorApprovalIdentity> {
  const membership = await tx.tenantMembership.findFirst({
    where: { tenantId, userId, status: 'ACTIVE' },
    include: {
      user: { select: { mfaEnabled: true, totpSecretEnc: true } },
      userRoles: {
        include: {
          role: {
            select: { roleId: true, roleName: true, isSystemDefault: true },
          },
        },
      },
    },
  });
  const emp = await tx.employee.findFirst({
    where: { tenantId, userId },
    select: { employeeId: true, branchId: true, departmentId: true },
  });

  const roleNames: string[] = [];
  const roleIds: string[] = [];
  let hasSystemDefaultOwner = false;

  for (const ur of membership?.userRoles ?? []) {
    roleIds.push(ur.roleId);
    roleNames.push(ur.role.roleName);
    if (
      ur.role.isSystemDefault &&
      ur.role.roleName.trim().toUpperCase() === 'OWNER'
    ) {
      hasSystemDefaultOwner = true;
    }
  }

  return {
    userId,
    roleNames,
    roleIds,
    hasSystemDefaultOwner,
    employeeId: emp?.employeeId ?? null,
    branchId: emp?.branchId ?? null,
    departmentId: emp?.departmentId ?? null,
    mfaEnabled: Boolean(membership?.user.mfaEnabled),
    totpSecretEnc: membership?.user.totpSecretEnc ?? null,
  };
}

export async function countActiveOwnersInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
): Promise<number> {
  const rows = await tx.$queryRaw<
    Array<{ active_owner_count: number | bigint | string }>
  >`
    SELECT COUNT(DISTINCT tm.user_id)::int AS active_owner_count
      FROM tenant_memberships tm
      JOIN user_accounts ua ON ua.user_id = tm.user_id
      JOIN user_roles ur ON ur.membership_id = tm.membership_id AND ur.tenant_id = tm.tenant_id
      JOIN roles r ON r.role_id = ur.role_id AND r.tenant_id = tm.tenant_id
     WHERE tm.tenant_id = ${tenantId}::uuid
       AND tm.status = 'ACTIVE'
       AND ua.status = 'ACTIVE'
       AND r.is_system_default = true
       AND UPPER(BTRIM(r.role_name)) = 'OWNER'
  `;
  return Number(rows[0]?.active_owner_count ?? 0);
}

export async function queryEmployeeOrgTargetInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  lookup: { employeeId?: string | null; userId?: string | null },
): Promise<EmployeeOrgTarget | null> {
  if (!lookup.employeeId && !lookup.userId) return null;
  const emp = await tx.employee.findFirst({
    where: {
      tenantId,
      ...(lookup.employeeId
        ? { employeeId: lookup.employeeId }
        : { userId: lookup.userId }),
    },
    select: {
      employeeId: true,
      userId: true,
      fullNameEn: true,
      fullNameKh: true,
      branchId: true,
      departmentId: true,
      managerId: true,
      manager: {
        select: { userId: true, manager: { select: { userId: true } } },
      },
      department: { select: { defaultApproverRef: true } },
    },
  });
  if (!emp) return null;
  return {
    employeeId: emp.employeeId,
    userId: emp.userId,
    fullNameEn: emp.fullNameEn,
    fullNameKh: emp.fullNameKh,
    branchId: emp.branchId,
    departmentId: emp.departmentId,
    managerEmployeeId: emp.managerId,
    managerUserId: emp.manager?.userId ?? null,
    secondLineManagerUserId: emp.manager?.manager?.userId ?? null,
    departmentDefaultApproverRef: emp.department?.defaultApproverRef ?? null,
  };
}

export async function queryActiveUsersByRoleInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  roleName: string,
  options?: { branchId?: string | null; systemDefaultOnly?: boolean },
): Promise<ApproverUserCandidate[]> {
  const targetRoleUpper = roleName.trim().toUpperCase();
  const memberships = await tx.tenantMembership.findMany({
    where: {
      tenantId,
      status: 'ACTIVE',
      user: { status: 'ACTIVE' },
      userRoles: {
        some: {
          role: {
            roleName: { equals: targetRoleUpper, mode: 'insensitive' },
            ...(options?.systemDefaultOnly ? { isSystemDefault: true } : {}),
          },
        },
      },
    },
    include: {
      user: { select: { userId: true, email: true, status: true } },
      userRoles: { include: { role: { select: { roleName: true } } } },
    },
  });
  if (memberships.length === 0) return [];

  const userIds = memberships.map((m) => m.userId);
  const emps = await tx.employee.findMany({
    where: { tenantId, userId: { in: userIds } },
    select: {
      userId: true,
      fullNameEn: true,
      branchId: true,
      departmentId: true,
    },
  });
  const empByUser = new Map(emps.map((e) => [e.userId, e]));

  const candidates: ApproverUserCandidate[] = [];
  for (const m of memberships) {
    const emp = empByUser.get(m.userId);
    if (
      options?.branchId &&
      emp?.branchId &&
      emp.branchId.toLowerCase() !== options.branchId.toLowerCase()
    ) {
      continue;
    }
    candidates.push({
      userId: m.userId,
      fullName: emp?.fullNameEn ?? m.user.email,
      roleNames: m.userRoles.map((ur) => ur.role.roleName),
      branchId: emp?.branchId ?? null,
      departmentId: emp?.departmentId ?? null,
      isActive: true,
    });
  }
  return candidates;
}

export async function queryActiveUserCandidateInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  userId: string,
): Promise<ApproverUserCandidate | null> {
  const m = await tx.tenantMembership.findFirst({
    where: {
      tenantId,
      userId,
      status: 'ACTIVE',
      user: { status: 'ACTIVE' },
    },
    include: {
      user: { select: { email: true } },
      userRoles: { include: { role: { select: { roleName: true } } } },
    },
  });
  if (!m) return null;
  const emp = await tx.employee.findFirst({
    where: { tenantId, userId },
    select: { fullNameEn: true, branchId: true, departmentId: true },
  });
  return {
    userId: m.userId,
    fullName: emp?.fullNameEn ?? m.user.email,
    roleNames: m.userRoles.map((ur) => ur.role.roleName),
    branchId: emp?.branchId ?? null,
    departmentId: emp?.departmentId ?? null,
    isActive: true,
  };
}

export async function queryUsersOnApprovedLeaveInTx(
  tx: ApprovalsTxClient,
  tenantId: string,
  userIds: readonly string[],
  atDate: Date,
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const leaves = await tx.leaveRequest.findMany({
    where: {
      tenantId,
      status: 'APPROVED',
      startDate: { lte: atDate },
      endDate: { gte: atDate },
      employee: { userId: { in: [...userIds] } },
    },
    select: { employee: { select: { userId: true } } },
  });
  const out = new Set<string>();
  for (const row of leaves) {
    if (row.employee.userId) out.add(row.employee.userId.toLowerCase());
  }
  return out;
}

export async function markWorkflowEscalatedInTx(
  tx: ApprovalsTxClient,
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
  const wormAuditId = await appendWormAuditInTx(tx, {
    tenantId,
    actorUserId: meta.actorUserId,
    actorKind: 'SYSTEM',
    workflowId,
    action: 'APPROVAL_SLA_ESCALATED',
    entityType: 'APPROVAL_ROUTING',
    entityId: workflowId,
    summaryEn: meta.reason,
    beforeAfterJson: {
      workflowId,
      stageOrder: meta.stageOrder,
      escalatedToRef: meta.escalatedToRef,
      escalatedToUserIds: meta.escalatedToUserIds,
    },
  });

  const updated = await tx.approvalWorkflowInstance.update({
    where: { workflowId },
    data: {
      decision: 'ESCALATED',
      escalateAt: meta.nextEscalateAt,
      stepsSnapshot: meta.stepsSnapshot as Prisma.InputJsonValue,
      comment: meta.reason,
    },
  });

  await tx.approvalActionLog.create({
    data: {
      tenantId,
      workflowId,
      stageOrder: meta.stageOrder,
      actorUserId: meta.actorUserId,
      decision: 'ESCALATED',
      channel: 'SYSTEM',
      comment: meta.reason,
      wormAuditId,
    },
  });

  return mapApprovalWorkflowRow(updated as unknown as Record<string, unknown>);
}

export async function persistDecisionInTx(
  tx: ApprovalsTxClient,
  existing: ApprovalWorkflowEntity | null,
  input: PersistDecisionInput,
): Promise<{
  instance: ApprovalWorkflowEntity;
  actionLog: ApprovalActionLogEntity;
}> {
  const wormAuditId = await appendWormAuditInTx(tx, input.worm);
  const isTerminal =
    input.nextDecision === 'APPROVED' ||
    input.nextDecision === 'REJECTED' ||
    input.nextDecision === 'CANCELLED' ||
    input.nextDecision === 'INVALIDATED';

  const actorNorm = input.actorUserId.trim().toLowerCase();
  const isSelfNonApproval =
    existing !== null &&
    (existing.requesterId.trim().toLowerCase() === actorNorm ||
      (existing.subjectUserId != null &&
        existing.subjectUserId.trim().toLowerCase() === actorNorm)) &&
    (input.nextDecision === 'CANCELLED' ||
      input.nextDecision === 'INVALIDATED');

  const resolvedApproverId =
    isSelfNonApproval && input.soloOwnerOverride !== true
      ? (existing?.approverId ?? null)
      : input.actorUserId;

  const updated = await tx.approvalWorkflowInstance.update({
    where: { workflowId: input.workflowId },
    data: {
      approverId: resolvedApproverId,
      delegatedFromId: input.onBehalfOfId ?? null,
      currentStage: input.nextStage,
      decision: input.nextDecision,
      comment: input.comment ?? null,
      decidedAt: isTerminal ? new Date() : null,
      ...(input.revisionTargetStage !== undefined
        ? { revisionTargetStage: input.revisionTargetStage }
        : {}),
      ...(input.soloOwnerOverride === true ? { soloOwnerOverride: true } : {}),
      ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
      ...(input.escalateAt !== undefined
        ? { escalateAt: input.escalateAt }
        : {}),
      ...(input.stepsSnapshot !== undefined
        ? { stepsSnapshot: input.stepsSnapshot as Prisma.InputJsonValue }
        : {}),
    },
  });

  const logRow = await tx.approvalActionLog.create({
    data: {
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      stageOrder: input.stageOrder,
      actorUserId: input.actorUserId,
      onBehalfOfId: input.onBehalfOfId ?? null,
      decision: input.actionDecision,
      channel: input.channel,
      comment: input.comment ?? null,
      wormAuditId,
    },
  });

  return {
    instance: mapApprovalWorkflowRow(updated as unknown as Record<string, unknown>),
    actionLog: mapApprovalActionLogRow(logRow as unknown as Record<string, unknown>),
  };
}
