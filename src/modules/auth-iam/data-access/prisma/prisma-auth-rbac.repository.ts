import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActiveUserRoleRecord,
  BreakGlassLeaseInput,
  BreakGlassLeaseRecord,
  CreateUserSessionInput,
  GrantEffectType,
  IAuthRbacRepository,
  PermissionDenialInput,
  RoleGrantRecord,
  ScopeTierType,
  UserAccountRecord,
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

interface AuthRbacTxClient {
  userRole: {
    findMany(args: {
      where: {
        tenantId: string;
        membership: {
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
  };
  role: {
    aggregate(args: {
      where: { tenantId: string };
      _max: { roleVersion: true };
    }): Promise<PrismaRoleVersionAgg>;
    findFirst(args: {
      where: { tenantId: string };
      orderBy: { roleVersion: 'desc' };
      select: { roleId: true; roleVersion: true };
    }): Promise<PrismaRoleFirstRow | null>;
    update(args: {
      where: { roleId: string };
      data: { roleVersion: number };
    }): Promise<PrismaRoleFirstRow>;
  };
  wormAuditLog: {
    create(args: {
      data: {
        tenantId: string;
        actorUserId: string;
        entityName: string;
        entityId: string;
        actionType: string;
        beforeJson: Record<string, unknown> | null;
        afterJson: Record<string, unknown>;
        prevHash: string;
        entryHash: string;
      };
    }): Promise<unknown>;
  };
  schedulerLease: {
    upsert(args: {
      where: { leaseKey: string };
      create: {
        leaseKey: string;
        ownerInstance: string;
        expiresAt: Date;
      };
      update: {
        ownerInstance: string;
        expiresAt: Date;
      };
    }): Promise<{ leaseKey: string; ownerInstance: string; expiresAt: Date }>;
  };
}

@Injectable()
export class PrismaAuthRbacRepository implements IAuthRbacRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async findActiveUserRoles(
    tenantId: string,
    userId: string,
  ): Promise<ActiveUserRoleRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const rows = await tx.userRole.findMany({
        where: {
          tenantId,
          membership: {
            userId,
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
    }, tenantId);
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

      return rows.map((row) => ({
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
      }));
    }, tenantId);
  }

  async savePermissionDenial(input: PermissionDenialInput): Promise<void> {
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const prevHash = '0'.repeat(64);
      const afterJson: Record<string, unknown> = {
        permissionTarget: input.permissionTarget,
        scopeTier: input.scopeTier,
        reason: input.reason,
        matchedGrantIds: input.matchedGrantIds,
        occurredAt: input.occurredAt.toISOString(),
      };
      const entryHash = createHash('sha256')
        .update(`${prevHash}|${input.tenantId}|${input.userId}|${JSON.stringify(afterJson)}`)
        .digest('hex');

      await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.userId,
          entityName: 'PERMISSION_DENIAL',
          entityId: input.permissionTarget,
          actionType: 'RBAC_DENY',
          beforeJson: null,
          afterJson,
          prevHash,
          entryHash,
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
      const latest = await tx.role.findFirst({
        where: { tenantId },
        orderBy: { roleVersion: 'desc' },
        select: { roleId: true, roleVersion: true },
      });

      if (!latest) {
        return 1;
      }

      const nextVersion = latest.roleVersion + 1;
      const updated = await tx.role.update({
        where: { roleId: latest.roleId },
        data: { roleVersion: nextVersion },
      });

      return updated.roleVersion;
    }, tenantId);
  }

  async createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    const leaseId = randomUUID();
    const createdAt = new Date();
    const leaseKey = `break-glass:${input.tenantId}:${leaseId}`;
    const ownerInstance = JSON.stringify({
      requesterUserId: input.requesterUserId,
      approverUserId: input.approverUserId,
      grantedScopes: input.grantedScopes,
    });

    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      await tx.schedulerLease.upsert({
        where: { leaseKey },
        create: {
          leaseKey,
          ownerInstance,
          expiresAt: input.expiresAt,
        },
        update: {
          ownerInstance,
          expiresAt: input.expiresAt,
        },
      });

      const prevHash = '0'.repeat(64);
      const afterJson: Record<string, unknown> = {
        leaseId,
        requesterUserId: input.requesterUserId,
        approverUserId: input.approverUserId,
        reason: input.reason,
        ttlMinutes: input.ttlMinutes,
        grantedScopes: input.grantedScopes,
        expiresAt: input.expiresAt.toISOString(),
      };
      const entryHash = createHash('sha256')
        .update(`${prevHash}|${input.tenantId}|${leaseId}|${JSON.stringify(afterJson)}`)
        .digest('hex');

      await tx.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.approverUserId,
          entityName: 'BREAK_GLASS_LEASE',
          entityId: leaseId,
          actionType: 'EMERGENCY_JIT_GRANT',
          beforeJson: null,
          afterJson,
          prevHash,
          entryHash,
        },
      });
    }, input.tenantId);

    return {
      leaseId,
      tenantId: input.tenantId,
      requesterUserId: input.requesterUserId,
      approverUserId: input.approverUserId,
      reason: input.reason,
      ttlMinutes: input.ttlMinutes,
      grantedScopes: input.grantedScopes,
      expiresAt: input.expiresAt,
      createdAt,
    };
  }

  async findUserAccountByEmail(
    email: string,
  ): Promise<UserAccountRecord | null> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const row = await this.tenantPrisma.userAccount.findUnique({
      where: { email: email.trim().toLowerCase() },
      select: {
        userId: true,
        email: true,
        passwordHash: true,
        tokenVersion: true,
        mfaEnabled: true,
        isSystemPrincipal: true,
        status: true,
      },
    });
    return row ?? null;
  }

  async findUserAccountById(
    userId: string,
  ): Promise<UserAccountRecord | null> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const row = await this.tenantPrisma.userAccount.findUnique({
      where: { userId },
      select: {
        userId: true,
        email: true,
        passwordHash: true,
        tokenVersion: true,
        mfaEnabled: true,
        isSystemPrincipal: true,
        status: true,
      },
    });
    return row ?? null;
  }

  async createUserSession(
    input: CreateUserSessionInput,
  ): Promise<UserSessionRecord> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    return this.tenantPrisma.userSession.create({
      data: {
        ...(input.sessionId ? { sessionId: input.sessionId } : {}),
        userId: input.userId,
        activeTenantId: input.activeTenantId,
        refreshTokenHash: input.refreshTokenHash,
        tokenVersion: input.tokenVersion,
        userAgent: input.userAgent,
        ipAddress: input.ipAddress,
        expiresAt: input.expiresAt,
      },
      select: {
        sessionId: true,
        userId: true,
        activeTenantId: true,
        refreshTokenHash: true,
        tokenVersion: true,
        userAgent: true,
        ipAddress: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
      },
    });
  }

  async findActiveSessionById(
    sessionId: string,
  ): Promise<UserSessionRecord | null> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const row = await this.tenantPrisma.userSession.findFirst({
      where: {
        sessionId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: {
        sessionId: true,
        userId: true,
        activeTenantId: true,
        refreshTokenHash: true,
        tokenVersion: true,
        userAgent: true,
        ipAddress: true,
        expiresAt: true,
        revokedAt: true,
        createdAt: true,
      },
    });
    return row ?? null;
  }

  async revokeSession(sessionId: string): Promise<void> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    await this.tenantPrisma.userSession.updateMany({
      where: { sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
