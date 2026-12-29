import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { isValidUuid } from '../../../../common/utils/uuid.util';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActiveUserRoleRecord,
  ActorEmployeeContext,
  BreakGlassLeaseInput,
  BreakGlassLeaseRecord,
  BreakGlassLeaseStatus,
  CreateUserSessionInput,
  EphemeralEntrySnapshot,
  GrantEffectType,
  IAuthRbacRepository,
  PermissionDenialInput,
  RoleGrantInput,
  RoleGrantRecord,
  RoleRecord,
  ScopeTierType,
  SecurityEventInput,
  UserAccountRecord,
  UserMembershipSummary,
  UserSessionRecord,
} from '../interfaces/auth-rbac.repository.interface';

interface PrismaUserRoleRow {
  userRoleId: string;
  tenantId: string;
  membershipId: string;
  roleId: string;
  assignedAt: Date;
  role: {
    roleId: string;
    roleName: string;
    roleVersion: number;
    permissionStrings: string[];
  };
}

interface PrismaRoleRow {
  roleId: string;
  tenantId: string;
  roleName: string;
  permissionStrings: string[];
  roleVersion: number;
  isSystemDefault: boolean;
}

interface PrismaRoleGrantRow {
  grantId: string;
  tenantId: string;
  roleId: string;
  effect: GrantEffectType;
  permissionTarget: string;
  scopeTier: ScopeTierType;
  conditionsJson: unknown;
  version: number;
}

interface PrismaRoleVersionAgg {
  _max: {
    roleVersion: number | null;
  };
}

interface PrismaRoleFirstRow {
  roleId: string;
  roleVersion: number;
}

interface PrismaSchedulerLeaseRow {
  jobKey: string;
  holderId: string;
  leasedUntil: Date;
  payloadJson?: unknown;
  updatedAt: Date;
}

interface RawMembershipRow {
  membership_id: string;
  tenant_id: string;
  company_name: string;
  khmer_name: string | null;
  domain_slug: string;
  is_default: boolean;
  status: string;
}

interface AuthRbacTxClient {
  userRole: {
    findMany(args: {
      where: {
        tenantId: string;
        membership: {
          tenantId: string;
          userId: string;
          status: string;
        };
      };
      include: {
        role: {
          select: {
            roleId: true;
            roleName: true;
            roleVersion: true;
            permissionStrings: true;
          };
        };
      };
    }): Promise<PrismaUserRoleRow[]>;
  };
  roleGrant: {
    findMany(args: {
      where: {
        tenantId: string;
        roleId: { in: string[] };
      };
      orderBy: { version: 'asc' | 'desc' };
    }): Promise<PrismaRoleGrantRow[]>;
    deleteMany(args: {
      where: { tenantId: string; roleId: string };
    }): Promise<{ count: number }>;
    createMany(args: {
      data: Array<{
        tenantId: string;
        roleId: string;
        effect: GrantEffectType;
        permissionTarget: string;
        scopeTier: ScopeTierType;
        conditionsJson?: Record<string, unknown> | null;
        version: number;
      }>;
    }): Promise<{ count: number }>;
  };
  role: {
    findMany(args: {
      where: { tenantId: string };
      orderBy: { roleName: 'asc' };
    }): Promise<PrismaRoleRow[]>;
    findFirst(args: {
      where: { tenantId: string; roleId?: string };
      orderBy?: { roleVersion: 'desc' };
      select?: { roleId: true; roleVersion: true };
    }): Promise<PrismaRoleRow | PrismaRoleFirstRow | null>;
    create(args: {
      data: {
        tenantId: string;
        roleName: string;
        permissionStrings: string[];
        roleVersion: number;
      };
    }): Promise<PrismaRoleRow>;
    aggregate(args: {
      where: { tenantId: string };
      _max: { roleVersion: true };
    }): Promise<PrismaRoleVersionAgg>;
    update(args: {
      where: { tenantId_roleId: { tenantId: string; roleId: string } };
      data: { roleVersion?: number; permissionStrings?: string[] };
    }): Promise<PrismaRoleFirstRow>;
  };
  wormAuditLog: {
    create(args: {
      data: {
        tenantId: string;
        actorUserId: string;
        actorKind: string;
        action: string;
        entityType: string;
        entityId: string | null;
        summaryEn: string | null;
        beforeAfterJson: Record<string, unknown>;
        prevHash: string;
        rowHash: string;
      };
    }): Promise<unknown>;
  };
  employee: {
    findFirst(args: {
      where: {
        tenantId: string;
        userId: string;
      };
      select: {
        employeeId: true;
        branchId: true;
        departmentId: true;
      };
    }): Promise<{
      employeeId: string;
      branchId: string;
      departmentId: string;
    } | null>;
  };
  telegramOutbox: {
    create(args: {
      data: {
        tenantId: string;
        chatId: string;
        messageType: string;
        payloadJson: Record<string, unknown>;
        dedupeKey: string;
        status: 'PENDING';
      };
      select: {
        outboxId: true;
      };
    }): Promise<{ outboxId: string }>;
  };
}

const MAX_BREAK_GLASS_LIST_LIMIT = 200;
const MAX_ACTIVE_BREAK_GLASS_LIMIT = 50;

function toUuidOrNull(value: string | null | undefined): string | null {
  if (!isValidUuid(value)) {
    return null;
  }
  return value;
}

/**
 * Keeps keys <= 128 chars unchanged; hashes longer keys deterministically
 * so scheduler_leases VARCHAR(128) truncation cannot cause cross-key collisions.
 */
function normalizeEphemeralKey(key: string): string {
  if (key.length <= 128) {
    return key;
  }
  const digest = createHash('sha256').update(key).digest('hex');
  return `${key.slice(0, 63)}:${digest}`;
}

const USER_ACCOUNT_SELECT = {
  userId: true,
  email: true,
  passwordHash: true,
  tokenVersion: true,
  mfaEnabled: true,
  totpSecretEnc: true,
  webauthnCredentialsJson: true,
  passkeySignCount: true,
  telegramChatId: true,
  failedLoginAttempts: true,
  lockedUntil: true,
  isSystemPrincipal: true,
  status: true,
} as const;

const USER_SESSION_SELECT = {
  sessionId: true,
  userId: true,
  familyId: true,
  activeTenantId: true,
  refreshTokenHash: true,
  tokenVersion: true,
  userAgent: true,
  ipAddress: true,
  expiresAt: true,
  revokedAt: true,
  createdAt: true,
} as const;

interface StoredBreakGlassPayload {
  leaseId: string;
  tenantId: string;
  requesterUserId: string;
  approverUserId: string | null;
  revokedByUserId?: string | null;
  revokedAt?: string | null;
  revokeReason?: string | null;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  status: BreakGlassLeaseStatus;
  createdAt: string;
}

function extractEphemeralValue(
  holderId: string,
  payloadJson: unknown,
): string {
  if (
    payloadJson &&
    typeof payloadJson === 'object' &&
    !Array.isArray(payloadJson) &&
    typeof (payloadJson as { value?: unknown }).value === 'string'
  ) {
    return (payloadJson as { value: string }).value;
  }
  return holderId;
}

@Injectable()
export class PrismaAuthRbacRepository implements IAuthRbacRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async findActiveUserRoles(
    tenantId: string,
    userId: string,
  ): Promise<ActiveUserRoleRecord[]> {
    const validTenantId = toUuidOrNull(tenantId);
    const validUserId = toUuidOrNull(userId);
    if (!validTenantId || !validUserId) {
      return [];
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const rows = await tx.userRole.findMany({
        where: {
          tenantId: validTenantId,
          membership: {
            tenantId: validTenantId,
            userId: validUserId,
            status: 'ACTIVE',
          },
        },
        include: {
          role: {
            select: {
              roleId: true,
              roleName: true,
              roleVersion: true,
              permissionStrings: true,
            },
          },
        },
      });

      return rows.map((row) => ({
        userRoleId: row.userRoleId,
        tenantId: row.tenantId,
        membershipId: row.membershipId,
        roleId: row.roleId,
        roleName: row.role.roleName,
        roleVersion: row.role.roleVersion,
        permissionStrings: row.role.permissionStrings,
        assignedAt: row.assignedAt,
      }));
    }, validTenantId);
  }

  async findRoleGrants(
    tenantId: string,
    roleIds: string[],
  ): Promise<RoleGrantRecord[]> {
    if (roleIds.length === 0) {
      return [];
    }

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const rows = await tx.roleGrant.findMany({
        where: {
          tenantId,
          roleId: { in: roleIds },
        },
        orderBy: { version: 'desc' },
      });

      return rows.map((row) => this.mapRoleGrant(row));
    }, tenantId);
  }

  async listRoles(tenantId: string): Promise<RoleRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const roles = await tx.role.findMany({
        where: { tenantId },
        orderBy: { roleName: 'asc' },
      });
      if (roles.length === 0) {
        return [];
      }

      const grantRows = await tx.roleGrant.findMany({
        where: {
          tenantId,
          roleId: { in: roles.map((r) => r.roleId) },
        },
        orderBy: { version: 'asc' },
      });

      const grantsByRoleId = new Map<string, RoleGrantRecord[]>();
      for (const row of grantRows) {
        const mapped = this.mapRoleGrant(row);
        const bucket = grantsByRoleId.get(row.roleId);
        if (bucket) {
          bucket.push(mapped);
        } else {
          grantsByRoleId.set(row.roleId, [mapped]);
        }
      }

      return roles.map((role) => ({
        ...role,
        grants: grantsByRoleId.get(role.roleId) ?? [],
      }));
    }, tenantId);
  }

  async findRoleById(
    tenantId: string,
    roleId: string,
  ): Promise<RoleRecord | null> {
    const validTenantId = toUuidOrNull(tenantId);
    const validRoleId = toUuidOrNull(roleId);
    if (!validTenantId || !validRoleId) {
      return null;
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const role = (await tx.role.findFirst({
        where: { tenantId: validTenantId, roleId: validRoleId },
      })) as PrismaRoleRow | null;
      if (!role) {
        return null;
      }

      const grantRows = await tx.roleGrant.findMany({
        where: { tenantId: validTenantId, roleId: { in: [role.roleId] } },
        orderBy: { version: 'asc' },
      });

      return {
        ...role,
        grants: grantRows.map((row) => this.mapRoleGrant(row)),
      };
    }, validTenantId);
  }

  async createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
  ): Promise<RoleRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const created = await tx.role.create({
        data: {
          tenantId,
          roleName,
          permissionStrings,
          roleVersion: 1,
        },
      });

      if (permissionStrings.length > 0) {
        await tx.roleGrant.createMany({
          data: permissionStrings.map((rawPerm, idx) => {
            const isDeny = rawPerm.startsWith('!');
            const permissionTarget = isDeny ? rawPerm.slice(1) : rawPerm;
            return {
              tenantId,
              roleId: created.roleId,
              effect: isDeny ? 'DENY' : 'ALLOW',
              permissionTarget,
              scopeTier: 'TENANT',
              conditionsJson: null,
              version: idx + 1,
            };
          }),
        });
      }

      const grantRows =
        permissionStrings.length > 0
          ? await tx.roleGrant.findMany({
              where: { tenantId, roleId: { in: [created.roleId] } },
              orderBy: { version: 'asc' },
            })
          : [];

      return {
        ...created,
        grants: grantRows.map((row) => this.mapRoleGrant(row)),
      };
    }, tenantId);
  }

  async replaceRoleGrants(
    tenantId: string,
    roleId: string,
    grants: RoleGrantInput[],
  ): Promise<RoleGrantRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const existingRole = (await tx.role.findFirst({
        where: { tenantId, roleId },
      })) as PrismaRoleRow | null;
      if (!existingRole) {
        throw new Error(`Role ${roleId} not found for tenant.`);
      }

      await tx.roleGrant.deleteMany({ where: { tenantId, roleId } });

      if (grants.length > 0) {
        await tx.roleGrant.createMany({
          data: grants.map((g, idx) => ({
            tenantId,
            roleId,
            effect: g.effect,
            permissionTarget: g.permissionTarget,
            scopeTier: g.scopeTier,
            conditionsJson: g.conditionsJson ?? null,
            version: idx + 1,
          })),
        });
      }

      const syncedPermissionStrings = grants.map((g) =>
        g.effect === 'DENY' ? `!${g.permissionTarget}` : g.permissionTarget,
      );
      await tx.role.update({
        where: {
          tenantId_roleId: { tenantId, roleId: existingRole.roleId },
        },
        data: { permissionStrings: syncedPermissionStrings },
      });

      const rows = await tx.roleGrant.findMany({
        where: { tenantId, roleId: { in: [existingRole.roleId] } },
        orderBy: { version: 'asc' },
      });
      return rows.map((row) => this.mapRoleGrant(row));
    }, tenantId);
  }

  async savePermissionDenial(input: PermissionDenialInput): Promise<void> {
    await this.logSecurityEvent({
      tenantId: input.tenantId,
      actorUserId: input.userId,
      action: 'RBAC_DENY',
      entityType: 'PERMISSION_DENIAL',
      entityId: null,
      summaryEn: `RBAC denied ${input.permissionTarget} (${input.reason})`,
      details: {
        permissionTarget: input.permissionTarget,
        scopeTier: input.scopeTier,
        reason: input.reason,
        matchedGrantIds: input.matchedGrantIds,
        occurredAt: input.occurredAt.toISOString(),
      },
    });
  }

  async logSecurityEvent(input: SecurityEventInput): Promise<void> {
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const prevHash = '0'.repeat(64);
      const beforeAfterJson: Record<string, unknown> = {
        ...input.details,
        action: input.action,
        entityType: input.entityType,
      };
      const rowHash = createHash('sha256')
        .update(
          `${prevHash}|${input.tenantId}|${input.actorUserId}|${input.action}|${JSON.stringify(beforeAfterJson)}`,
        )
        .digest('hex');

      await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          action: input.action,
          entityType: input.entityType,
          entityId: toUuidOrNull(input.entityId),
          summaryEn: input.summaryEn.slice(0, 500),
          beforeAfterJson,
          prevHash,
          rowHash,
        },
      });
    }, input.tenantId);
  }

  async getTenantRoleVersion(tenantId: string): Promise<number> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const agg = await tx.role.aggregate({
        where: { tenantId },
        _max: { roleVersion: true },
      });
      return agg._max.roleVersion ?? 1;
    }, tenantId);
  }

  async incrementTenantRoleVersion(tenantId: string): Promise<number> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const latest = (await tx.role.findFirst({
        where: { tenantId },
        orderBy: { roleVersion: 'desc' },
        select: { roleId: true, roleVersion: true },
      })) as PrismaRoleFirstRow | null;

      if (!latest) {
        return 1;
      }

      const nextVersion = latest.roleVersion + 1;
      const updated = await tx.role.update({
        where: {
          tenantId_roleId: { tenantId, roleId: latest.roleId },
        },
        data: { roleVersion: nextVersion },
      });

      return updated.roleVersion;
    }, tenantId);
  }

  async listBreakGlassLeases(tenantId: string): Promise<BreakGlassLeaseRecord[]> {
    const validTenantId = toUuidOrNull(tenantId);
    if (!validTenantId) {
      return [];
    }
    const prefix = `break-glass:${validTenantId}:`;
    const rows = await this.tenantPrisma.schedulerLease.findMany({
      where: { jobKey: { startsWith: prefix } },
      orderBy: { updatedAt: 'desc' },
      take: MAX_BREAK_GLASS_LIST_LIMIT,
    });

    const results: BreakGlassLeaseRecord[] = [];
    for (const row of rows) {
      const parsed = this.parseBreakGlassRow(row);
      if (parsed && parsed.tenantId === validTenantId) {
        results.push(parsed);
      }
    }
    return results;
  }

  async findBreakGlassLeaseById(
    tenantId: string,
    leaseId: string,
  ): Promise<BreakGlassLeaseRecord | null> {
    const validTenantId = toUuidOrNull(tenantId);
    const trimmedLeaseId = leaseId.trim();
    if (!validTenantId || !trimmedLeaseId || trimmedLeaseId.includes(':')) {
      return null;
    }
    const jobKey = `break-glass:${validTenantId}:${trimmedLeaseId}`;
    const row = await this.tenantPrisma.schedulerLease.findUnique({
      where: { jobKey },
    });
    const parsed = row ? this.parseBreakGlassRow(row) : null;
    return parsed && parsed.tenantId === validTenantId ? parsed : null;
  }

  async findActiveBreakGlassLeasesForUser(
    tenantId: string,
    userId: string,
    at: Date = new Date(),
  ): Promise<BreakGlassLeaseRecord[]> {
    const validTenantId = toUuidOrNull(tenantId);
    if (!validTenantId) {
      return [];
    }
    const prefix = `break-glass:${validTenantId}:`;
    // Filter leasedUntil > at directly in SQL so historical/expired/revoked rows are never scanned
    const rows = await this.tenantPrisma.schedulerLease.findMany({
      where: {
        jobKey: { startsWith: prefix },
        leasedUntil: { gt: at },
        AND: [
          { NOT: { holderId: { startsWith: 'PENDING:' } } },
          { NOT: { holderId: { startsWith: 'REVOKED:' } } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take: MAX_ACTIVE_BREAK_GLASS_LIMIT,
    });

    const active: BreakGlassLeaseRecord[] = [];
    for (const row of rows) {
      const parsed = this.parseBreakGlassRow(row);
      if (
        parsed &&
        parsed.tenantId === validTenantId &&
        parsed.status === 'APPROVED' &&
        parsed.requesterUserId === userId &&
        parsed.expiresAt.getTime() > at.getTime()
      ) {
        active.push(parsed);
      }
    }
    return active;
  }

  async createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    const validTenantId = toUuidOrNull(input.tenantId);
    if (!validTenantId) {
      throw new Error('Break-glass lease requires a valid tenantId UUID.');
    }
    const leaseId = randomUUID();
    const createdAt = new Date();
    const jobKey = `break-glass:${validTenantId}:${leaseId}`;
    const payload: StoredBreakGlassPayload = {
      leaseId,
      tenantId: input.tenantId,
      requesterUserId: input.requesterUserId,
      approverUserId: input.approverUserId,
      reason: input.reason,
      ttlMinutes: input.ttlMinutes,
      grantedScopes: input.grantedScopes,
      status: input.status,
      createdAt: createdAt.toISOString(),
    };

    const holderId = (
      input.approverUserId ?? `PENDING:${input.requesterUserId}`
    ).slice(0, 128);

    await this.tenantPrisma.schedulerLease.upsert({
      where: { jobKey },
      create: {
        jobKey,
        holderId,
        leasedUntil: input.expiresAt,
        payloadJson: payload as unknown as object,
      },
      update: {
        holderId,
        leasedUntil: input.expiresAt,
        payloadJson: payload as unknown as object,
      },
    });

    await this.logSecurityEvent({
      tenantId: input.tenantId,
      actorUserId: input.approverUserId ?? input.requesterUserId,
      action:
        input.status === 'APPROVED'
          ? 'EMERGENCY_JIT_GRANT'
          : 'EMERGENCY_JIT_REQUEST',
      entityType: 'BREAK_GLASS_LEASE',
      entityId: leaseId,
      summaryEn: `Break-glass lease ${input.status} (${input.ttlMinutes}m)`,
      details: {
        ...payload,
        expiresAt: input.expiresAt.toISOString(),
      },
    });

    return {
      leaseId,
      tenantId: input.tenantId,
      requesterUserId: input.requesterUserId,
      approverUserId: input.approverUserId,
      reason: input.reason,
      ttlMinutes: input.ttlMinutes,
      grantedScopes: input.grantedScopes,
      status: input.status,
      expiresAt: input.expiresAt,
      createdAt,
    };
  }

  async approveBreakGlassLease(
    tenantId: string,
    leaseId: string,
    approverUserId: string,
    approvedExpiresAt?: Date,
  ): Promise<BreakGlassLeaseRecord> {
    const existing = await this.findBreakGlassLeaseById(tenantId, leaseId);
    if (!existing) {
      throw new Error(`Break-glass lease ${leaseId} not found.`);
    }

    const jobKey = `break-glass:${tenantId}:${leaseId}`;
    const expiresAt =
      approvedExpiresAt ??
      new Date(Date.now() + existing.ttlMinutes * 60_000);
    const updatedPayload: StoredBreakGlassPayload = {
      leaseId,
      tenantId,
      requesterUserId: existing.requesterUserId,
      approverUserId,
      reason: existing.reason,
      ttlMinutes: existing.ttlMinutes,
      grantedScopes: existing.grantedScopes,
      status: 'APPROVED',
      createdAt: existing.createdAt.toISOString(),
    };

    await this.tenantPrisma.schedulerLease.upsert({
      where: { jobKey },
      create: {
        jobKey,
        holderId: approverUserId.slice(0, 128),
        leasedUntil: expiresAt,
        payloadJson: updatedPayload as unknown as object,
      },
      update: {
        holderId: approverUserId.slice(0, 128),
        leasedUntil: expiresAt,
        payloadJson: updatedPayload as unknown as object,
      },
    });

    await this.logSecurityEvent({
      tenantId,
      actorUserId: approverUserId,
      action: 'EMERGENCY_JIT_APPROVED',
      entityType: 'BREAK_GLASS_LEASE',
      entityId: leaseId,
      summaryEn: `Break-glass lease approved by ${approverUserId}`,
      details: {
        leaseId,
        approverUserId,
        requesterUserId: existing.requesterUserId,
        grantedScopes: existing.grantedScopes,
        ttlMinutes: existing.ttlMinutes,
        expiresAt: expiresAt.toISOString(),
      },
    });

    return {
      leaseId,
      tenantId,
      requesterUserId: existing.requesterUserId,
      approverUserId,
      reason: existing.reason,
      ttlMinutes: existing.ttlMinutes,
      grantedScopes: existing.grantedScopes,
      status: 'APPROVED',
      expiresAt,
      createdAt: existing.createdAt,
    };
  }

  async revokeBreakGlassLease(
    tenantId: string,
    leaseId: string,
    actorUserId: string,
    reason?: string,
  ): Promise<BreakGlassLeaseRecord> {
    const existing = await this.findBreakGlassLeaseById(tenantId, leaseId);
    if (!existing) {
      throw new Error(`Break-glass lease ${leaseId} not found.`);
    }

    const revokedAt = new Date();
    const jobKey = `break-glass:${tenantId}:${leaseId}`;
    const updatedPayload: StoredBreakGlassPayload = {
      leaseId,
      tenantId,
      requesterUserId: existing.requesterUserId,
      approverUserId: existing.approverUserId,
      revokedByUserId: actorUserId,
      revokedAt: revokedAt.toISOString(),
      revokeReason: reason ?? null,
      reason: existing.reason,
      ttlMinutes: existing.ttlMinutes,
      grantedScopes: existing.grantedScopes,
      status: 'REVOKED',
      createdAt: existing.createdAt.toISOString(),
    };

    await this.tenantPrisma.schedulerLease.upsert({
      where: { jobKey },
      create: {
        jobKey,
        holderId: `REVOKED:${actorUserId}`.slice(0, 128),
        leasedUntil: revokedAt,
        payloadJson: updatedPayload as unknown as object,
      },
      update: {
        holderId: `REVOKED:${actorUserId}`.slice(0, 128),
        leasedUntil: revokedAt,
        payloadJson: updatedPayload as unknown as object,
      },
    });

    await this.logSecurityEvent({
      tenantId,
      actorUserId,
      action: 'EMERGENCY_JIT_REVOKED',
      entityType: 'BREAK_GLASS_LEASE',
      entityId: leaseId,
      summaryEn: `Break-glass lease revoked by ${actorUserId}`,
      details: {
        leaseId,
        actorUserId,
        requesterUserId: existing.requesterUserId,
        approverUserId: existing.approverUserId,
        grantedScopes: existing.grantedScopes,
        revokeReason: reason ?? null,
        revokedAt: revokedAt.toISOString(),
      },
    });

    return {
      leaseId,
      tenantId,
      requesterUserId: existing.requesterUserId,
      approverUserId: existing.approverUserId,
      revokedByUserId: actorUserId,
      revokedAt,
      reason: existing.reason,
      ttlMinutes: existing.ttlMinutes,
      grantedScopes: existing.grantedScopes,
      status: 'REVOKED',
      expiresAt: revokedAt,
      createdAt: existing.createdAt,
    };
  }

  async listUserMemberships(userId: string): Promise<UserMembershipSummary[]> {
    const validUserId = toUuidOrNull(userId);
    if (!validUserId) {
      return [];
    }
    const rows = await this.tenantPrisma.$queryRaw<RawMembershipRow[]>`
      SELECT * FROM list_user_memberships(${validUserId}::uuid)
    `;

    return rows.map((row) => ({
      membershipId: row.membership_id,
      tenantId: row.tenant_id,
      companyName: row.company_name,
      khmerName: row.khmer_name,
      domainSlug: row.domain_slug,
      isDefault: row.is_default,
      status: row.status,
    }));
  }

  async findUserAccountByEmail(
    email: string,
  ): Promise<UserAccountRecord | null> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const row = await this.tenantPrisma.userAccount.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: USER_ACCOUNT_SELECT,
    });
    return row ?? null;
  }

  async findUserAccountById(
    userId: string,
  ): Promise<UserAccountRecord | null> {
    const validUserId = toUuidOrNull(userId);
    if (!validUserId) {
      return null;
    }
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const row = await this.tenantPrisma.userAccount.findUnique({
      where: { userId: validUserId },
      select: USER_ACCOUNT_SELECT,
    });
    return row ?? null;
  }

  async incrementUserTokenVersion(userId: string): Promise<number> {
    const updated = await this.tenantPrisma.userAccount.update({
      where: { userId },
      data: { tokenVersion: { increment: 1 } },
      select: { tokenVersion: true },
    });
    return updated.tokenVersion;
  }

  async recordFailedLoginAttempt(
    userId: string,
    failedLoginAttempts: number,
    lockedUntil: Date | null,
  ): Promise<void> {
    await this.tenantPrisma.userAccount.update({
      where: { userId },
      data: {
        failedLoginAttempts,
        lockedUntil,
      },
    });
  }

  async resetFailedLoginAttempts(userId: string): Promise<void> {
    await this.tenantPrisma.userAccount.update({
      where: { userId },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
      },
    });
  }

  async updateUserTotpSecret(
    userId: string,
    totpSecretEnc: string | null,
    mfaEnabled: boolean,
  ): Promise<void> {
    await this.tenantPrisma.userAccount.update({
      where: { userId },
      data: { totpSecretEnc, mfaEnabled },
    });
  }

  async updateUserWebAuthnCredentials(
    userId: string,
    credentialsJson: unknown,
    signCount: bigint,
  ): Promise<void> {
    await this.tenantPrisma.userAccount.update({
      where: { userId },
      data: {
        webauthnCredentialsJson: credentialsJson as object,
        passkeySignCount: signCount,
      },
    });
  }

  async updateUserPasswordHash(
    userId: string,
    passwordHash: string,
  ): Promise<void> {
    await this.tenantPrisma.userAccount.update({
      where: { userId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });
  }

  async createUserSession(
    input: CreateUserSessionInput,
  ): Promise<UserSessionRecord> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const familyId = toUuidOrNull(input.familyId);
    return this.tenantPrisma.userSession.create({
      data: {
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        userId: input.userId,
        familyId,
        activeTenantId: input.activeTenantId,
        refreshTokenHash: input.refreshTokenHash,
        tokenVersion: input.tokenVersion,
        userAgent: input.userAgent,
        ipAddress: input.ipAddress,
        expiresAt: input.expiresAt,
      },
      select: USER_SESSION_SELECT,
    });
  }

  async findSessionById(sessionId: string): Promise<UserSessionRecord | null> {
    const validSessionId = toUuidOrNull(sessionId);
    if (!validSessionId) {
      return null;
    }
    // Global IAM table — intentionally does NOT filter revokedAt: null
    // so RTR reuse detection can detect already-rotated/revoked tokens.
    const row = await this.tenantPrisma.userSession.findUnique({
      where: { sessionId: validSessionId },
      select: USER_SESSION_SELECT,
    });
    return row ?? null;
  }

  async findActiveSessionById(
    sessionId: string,
  ): Promise<UserSessionRecord | null> {
    const validSessionId = toUuidOrNull(sessionId);
    if (!validSessionId) {
      return null;
    }
    const row = await this.tenantPrisma.userSession.findFirst({
      where: {
        sessionId: validSessionId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: USER_SESSION_SELECT,
    });
    return row ?? null;
  }

  async updateSessionActiveTenant(
    sessionId: string,
    activeTenantId: string,
  ): Promise<void> {
    const validSessionId = toUuidOrNull(sessionId);
    const validTenantId = toUuidOrNull(activeTenantId);
    if (!validSessionId || !validTenantId) {
      return;
    }
    await this.tenantPrisma.userSession.updateMany({
      where: { sessionId: validSessionId, revokedAt: null },
      data: { activeTenantId: validTenantId },
    });
  }

  async revokeSession(sessionId: string): Promise<void> {
    const validSessionId = toUuidOrNull(sessionId);
    if (!validSessionId) {
      return;
    }
    await this.tenantPrisma.userSession.updateMany({
      where: { sessionId: validSessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async atomicRevokeSessionForRefresh(sessionId: string): Promise<boolean> {
    const validSessionId = toUuidOrNull(sessionId);
    if (!validSessionId) {
      return false;
    }
    const rows = await this.tenantPrisma.$queryRaw<Array<{ session_id: string }>>`
      UPDATE user_sessions
      SET revoked_at = NOW()
      WHERE session_id = ${validSessionId}::uuid
        AND revoked_at IS NULL
      RETURNING session_id
    `;
    return rows.length > 0;
  }

  async findActorEmployeeContext(
    tenantId: string,
    userId: string,
  ): Promise<ActorEmployeeContext | null> {
    const validTenantId = toUuidOrNull(tenantId);
    const validUserId = toUuidOrNull(userId);
    if (!validTenantId || !validUserId) {
      return null;
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const emp = await tx.employee.findFirst({
        where: { tenantId: validTenantId, userId: validUserId },
        select: {
          employeeId: true,
          branchId: true,
          departmentId: true,
        },
      });
      return emp ?? null;
    }, validTenantId);
  }

  async enqueueTelegramOtp(input: {
    tenantId: string;
    chatId: string;
    otp: string;
    dedupeKey: string;
    expiresInSeconds: number;
  }): Promise<{ outboxId: string }> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const created = await tx.telegramOutbox.create({
        data: {
          tenantId: input.tenantId,
          chatId: input.chatId,
          messageType: 'PASSWORD_RESET_OTP',
          payloadJson: {
            otp: input.otp,
            expiresInSeconds: input.expiresInSeconds,
          },
          dedupeKey: input.dedupeKey.slice(0, 128),
          status: 'PENDING',
        },
        select: {
          outboxId: true,
        },
      });
      return { outboxId: created.outboxId };
    }, input.tenantId);
  }

  async revokeSessionFamily(
    userId: string,
    familyId?: string | null,
  ): Promise<string[]> {
    const validUserId = toUuidOrNull(userId);
    if (!validUserId) {
      return [];
    }
    const validFamilyId = toUuidOrNull(familyId);
    const whereClause = validFamilyId
      ? { userId: validUserId, familyId: validFamilyId, revokedAt: null }
      : { userId: validUserId, revokedAt: null };

    const activeRows = await this.tenantPrisma.userSession.findMany({
      where: whereClause,
      select: { sessionId: true },
    });

    await this.tenantPrisma.userSession.updateMany({
      where: whereClause,
      data: { revokedAt: new Date() },
    });

    return activeRows.map((r) => r.sessionId);
  }

  async saveEphemeralEntry(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<void> {
    if (!Number.isFinite(ttlSeconds) || ttlSeconds <= 0) {
      throw new Error('Ephemeral entry TTL must be a positive finite number.');
    }
    const jobKey = normalizeEphemeralKey(key);
    const holderId = value.slice(0, 128);
    const leasedUntil = new Date(Date.now() + ttlSeconds * 1000);
    const payloadJson = { value };
    await this.tenantPrisma.schedulerLease.upsert({
      where: { jobKey },
      create: {
        jobKey,
        holderId,
        leasedUntil,
        payloadJson,
      },
      update: {
        holderId,
        leasedUntil,
        payloadJson,
      },
    });
  }

  async getEphemeralEntry(key: string): Promise<EphemeralEntrySnapshot | null> {
    const jobKey = normalizeEphemeralKey(key);
    const row = await this.tenantPrisma.schedulerLease.findUnique({
      where: { jobKey },
    });
    if (!row) {
      return null;
    }

    const remainingMs = row.leasedUntil.getTime() - Date.now();
    if (remainingMs <= 0) {
      await this.tenantPrisma.schedulerLease
        .deleteMany({ where: { jobKey } })
        .catch(() => {});
      return null;
    }

    return {
      value: extractEphemeralValue(row.holderId, row.payloadJson),
      remainingTtlSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    };
  }

  async deleteEphemeralEntry(key: string): Promise<void> {
    const jobKey = normalizeEphemeralKey(key);
    await this.tenantPrisma.schedulerLease.deleteMany({
      where: { jobKey },
    });
  }

  async consumeEphemeralEntry(key: string): Promise<string | null> {
    const jobKey = normalizeEphemeralKey(key);
    // Atomic single-use consume via DELETE ... RETURNING
    const rows = await this.tenantPrisma.$queryRaw<
      Array<{
        holder_id: string;
        leased_until: Date;
        payload_json: unknown;
      }>
    >`
      DELETE FROM scheduler_leases
      WHERE job_key = ${jobKey}
      RETURNING holder_id, leased_until, payload_json
    `;
    const row = rows[0];
    if (!row) {
      return null;
    }
    const leasedUntil =
      row.leased_until instanceof Date
        ? row.leased_until
        : new Date(row.leased_until);
    if (leasedUntil.getTime() <= Date.now()) {
      return null;
    }
    return extractEphemeralValue(row.holder_id, row.payload_json);
  }

  private mapRoleGrant(row: PrismaRoleGrantRow): RoleGrantRecord {
    return {
      grantId: row.grantId,
      tenantId: row.tenantId,
      roleId: row.roleId,
      effect: row.effect,
      permissionTarget: row.permissionTarget,
      scopeTier: row.scopeTier,
      conditionsJson:
        row.conditionsJson !== null &&
        typeof row.conditionsJson === 'object' &&
        !Array.isArray(row.conditionsJson)
          ? (row.conditionsJson as Record<string, unknown>)
          : null,
      version: row.version,
    };
  }

  private parseBreakGlassRow(
    row: PrismaSchedulerLeaseRow,
  ): BreakGlassLeaseRecord | null {
    const parts = row.jobKey.split(':');
    if (parts.length < 3) {
      return null;
    }
    const tenantId = parts[1];
    const leaseId = parts.slice(2).join(':');
    const isPending = row.holderId.startsWith('PENDING:');
    const isRevoked = row.holderId.startsWith('REVOKED:');

    const payload =
      row.payloadJson &&
      typeof row.payloadJson === 'object' &&
      !Array.isArray(row.payloadJson)
        ? (row.payloadJson as Partial<StoredBreakGlassPayload>)
        : null;

    if (payload && typeof payload.requesterUserId === 'string') {
      const resolvedStatus: BreakGlassLeaseStatus =
        payload.status === 'REVOKED' || isRevoked
          ? 'REVOKED'
          : payload.status === 'APPROVED' || (!isPending && !isRevoked)
            ? 'APPROVED'
            : 'PENDING_APPROVAL';

      return {
        leaseId: payload.leaseId ?? leaseId,
        tenantId: payload.tenantId ?? tenantId,
        requesterUserId: payload.requesterUserId,
        approverUserId:
          payload.approverUserId ??
          (isPending || isRevoked ? null : row.holderId),
        revokedByUserId:
          payload.revokedByUserId ?? (isRevoked ? row.holderId.slice(8) : null),
        revokedAt: payload.revokedAt ? new Date(payload.revokedAt) : null,
        reason: payload.reason ?? '',
        ttlMinutes:
          typeof payload.ttlMinutes === 'number' ? payload.ttlMinutes : 60,
        grantedScopes: Array.isArray(payload.grantedScopes)
          ? payload.grantedScopes.filter((s): s is string => typeof s === 'string')
          : [],
        status: resolvedStatus,
        expiresAt: row.leasedUntil,
        createdAt: payload.createdAt ? new Date(payload.createdAt) : row.updatedAt,
      };
    }

    return {
      leaseId,
      tenantId,
      requesterUserId: isPending ? row.holderId.slice(8) : '',
      approverUserId: isPending || isRevoked ? null : row.holderId,
      revokedByUserId: isRevoked ? row.holderId.slice(8) : null,
      revokedAt: isRevoked ? row.leasedUntil : null,
      reason: '',
      ttlMinutes: 60,
      grantedScopes: [],
      status: isRevoked
        ? 'REVOKED'
        : isPending
          ? 'PENDING_APPROVAL'
          : 'APPROVED',
      expiresAt: row.leasedUntil,
      createdAt: row.updatedAt,
    };
  }
}
