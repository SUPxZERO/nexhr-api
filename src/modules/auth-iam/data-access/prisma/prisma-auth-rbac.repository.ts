import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActiveUserRoleRecord,
  ActorEmployeeContext,
  BreakGlassLeaseInput,
  BreakGlassLeaseRecord,
  CreateUserSessionInput,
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
    }): Promise<unknown>;
  };
  schedulerLease: {
    findMany(args: {
      where: { jobKey: { startsWith: string } };
      orderBy: { updatedAt: 'desc' };
    }): Promise<PrismaSchedulerLeaseRow[]>;
    findUnique(args: {
      where: { jobKey: string };
    }): Promise<PrismaSchedulerLeaseRow | null>;
    upsert(args: {
      where: { jobKey: string };
      create: {
        jobKey: string;
        holderId: string;
        leasedUntil: Date;
        payloadJson?: Record<string, unknown> | null;
      };
      update: {
        holderId: string;
        leasedUntil: Date;
        payloadJson?: Record<string, unknown> | null;
      };
    }): Promise<PrismaSchedulerLeaseRow>;
    deleteMany(args: {
      where: { jobKey: string };
    }): Promise<{ count: number }>;
  };
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function toUuidOrNull(value: string | null | undefined): string | null {
  if (!value || !UUID_REGEX.test(value)) {
    return null;
  }
  return value;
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
  isSystemPrincipal: true,
  status: true,
} as const;

const USER_SESSION_SELECT = {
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
} as const;

interface StoredBreakGlassPayload {
  leaseId: string;
  tenantId: string;
  requesterUserId: string;
  approverUserId: string | null;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  status: 'PENDING_APPROVAL' | 'APPROVED';
  createdAt: string;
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

      return rows.map((row) => this.mapRoleGrant(row));
    }, tenantId);
  }

  async listRoles(tenantId: string): Promise<RoleRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      return tx.role.findMany({
        where: { tenantId },
        orderBy: { roleName: 'asc' },
      });
    }, tenantId);
  }

  async createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
  ): Promise<RoleRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      return tx.role.create({
        data: {
          tenantId,
          roleName,
          permissionStrings,
          roleVersion: 1,
        },
      });
    }, tenantId);
  }

  async replaceRoleGrants(
    tenantId: string,
    roleId: string,
    grants: RoleGrantInput[],
  ): Promise<RoleGrantRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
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

      const rows = await tx.roleGrant.findMany({
        where: { tenantId, roleId: { in: [roleId] } },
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

  async listBreakGlassLeases(tenantId: string): Promise<BreakGlassLeaseRecord[]> {
    const prefix = `break-glass:${tenantId}:`;
    const rows = await this.tenantPrisma.schedulerLease.findMany({
      where: { jobKey: { startsWith: prefix } },
      orderBy: { updatedAt: 'desc' },
    });

    const results: BreakGlassLeaseRecord[] = [];
    for (const row of rows) {
      const parsed = this.parseBreakGlassRow(row);
      if (parsed) {
        results.push(parsed);
      }
    }
    return results;
  }

  async findBreakGlassLeaseById(
    tenantId: string,
    leaseId: string,
  ): Promise<BreakGlassLeaseRecord | null> {
    const jobKey = `break-glass:${tenantId}:${leaseId}`;
    const row = await this.tenantPrisma.schedulerLease.findUnique({
      where: { jobKey },
    });
    return row ? this.parseBreakGlassRow(row) : null;
  }

  async findActiveBreakGlassLeasesForUser(
    tenantId: string,
    userId: string,
    at: Date = new Date(),
  ): Promise<BreakGlassLeaseRecord[]> {
    const leases = await this.listBreakGlassLeases(tenantId);
    return leases.filter(
      (lease) =>
        lease.status === 'APPROVED' &&
        lease.requesterUserId === userId &&
        lease.expiresAt.getTime() > at.getTime(),
    );
  }

  async createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    const leaseId = randomUUID();
    const createdAt = new Date();
    const jobKey = `break-glass:${input.tenantId}:${leaseId}`;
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
  ): Promise<BreakGlassLeaseRecord> {
    const existing = await this.findBreakGlassLeaseById(tenantId, leaseId);
    const jobKey = `break-glass:${tenantId}:${leaseId}`;
    const expiresAt = existing?.expiresAt ?? new Date(Date.now() + 60 * 60_000);
    const updatedPayload: StoredBreakGlassPayload = {
      leaseId,
      tenantId,
      requesterUserId: existing?.requesterUserId ?? '',
      approverUserId,
      reason: existing?.reason ?? '',
      ttlMinutes: existing?.ttlMinutes ?? 60,
      grantedScopes: existing?.grantedScopes ?? [],
      status: 'APPROVED',
      createdAt: (existing?.createdAt ?? new Date()).toISOString(),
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
        requesterUserId: existing?.requesterUserId ?? null,
        grantedScopes: existing?.grantedScopes ?? [],
        expiresAt: expiresAt.toISOString(),
      },
    });

    return {
      leaseId,
      tenantId,
      requesterUserId: existing?.requesterUserId ?? '',
      approverUserId,
      reason: existing?.reason ?? '',
      ttlMinutes: existing?.ttlMinutes ?? 60,
      grantedScopes: existing?.grantedScopes ?? [],
      status: 'APPROVED',
      expiresAt,
      createdAt: existing?.createdAt ?? new Date(),
    };
  }

  async listUserMemberships(userId: string): Promise<UserMembershipSummary[]> {
    const rows = await this.tenantPrisma.$queryRaw<RawMembershipRow[]>`
      SELECT * FROM list_user_memberships(${userId}::uuid)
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
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const row = await this.tenantPrisma.userAccount.findUnique({
      where: { userId },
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

  async updateUserTotpSecret(
    userId: string,
    totpSecretEnc: string,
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
      select: USER_SESSION_SELECT,
    });
  }

  async findSessionById(sessionId: string): Promise<UserSessionRecord | null> {
    // Global IAM table — intentionally does NOT filter revokedAt: null
    // so RTR reuse detection can detect already-rotated/revoked tokens.
    const row = await this.tenantPrisma.userSession.findUnique({
      where: { sessionId },
      select: USER_SESSION_SELECT,
    });
    return row ?? null;
  }

  async findActiveSessionById(
    sessionId: string,
  ): Promise<UserSessionRecord | null> {
    const row = await this.tenantPrisma.userSession.findFirst({
      where: {
        sessionId,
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
    await this.tenantPrisma.userSession.updateMany({
      where: { sessionId, revokedAt: null },
      data: { activeTenantId },
    });
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.tenantPrisma.userSession.updateMany({
      where: { sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async atomicRevokeSessionForRefresh(sessionId: string): Promise<boolean> {
    const rows = await this.tenantPrisma.$queryRaw<Array<{ session_id: string }>>`
      UPDATE user_sessions
      SET revoked_at = NOW()
      WHERE session_id = ${sessionId}::uuid
        AND revoked_at IS NULL
      RETURNING session_id
    `;
    return rows.length > 0;
  }

  async findActorEmployeeContext(
    tenantId: string,
    userId: string,
  ): Promise<ActorEmployeeContext | null> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const emp = await tx.employee.findFirst({
        where: { tenantId, userId },
        select: {
          employeeId: true,
          branchId: true,
          departmentId: true,
        },
      });
      return emp ?? null;
    }, tenantId);
  }

  async enqueueTelegramOtp(input: {
    tenantId: string;
    chatId: string;
    otp: string;
    dedupeKey: string;
    expiresInSeconds: number;
  }): Promise<void> {
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      await tx.telegramOutbox.create({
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
      });
    }, input.tenantId);
  }

  async revokeSessionFamily(
    userId: string,
    _familyId?: string,
  ): Promise<void> {
    // UserSession schema has no familyId column; revoke all active sessions for the user.
    await this.tenantPrisma.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async saveEphemeralEntry(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<void> {
    const leasedUntil = new Date(Date.now() + ttlSeconds * 1000);
    await this.tenantPrisma.schedulerLease.upsert({
      where: { jobKey: key.slice(0, 128) },
      create: {
        jobKey: key.slice(0, 128),
        holderId: value.slice(0, 128),
        leasedUntil,
      },
      update: {
        holderId: value.slice(0, 128),
        leasedUntil,
      },
    });
  }

  async consumeEphemeralEntry(key: string): Promise<string | null> {
    const jobKey = key.slice(0, 128);
    // Atomic single-use consume via DELETE ... RETURNING
    const rows = await this.tenantPrisma.$queryRaw<
      Array<{ holder_id: string; leased_until: Date }>
    >`
      DELETE FROM scheduler_leases
      WHERE job_key = ${jobKey}
      RETURNING holder_id, leased_until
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
    return row.holder_id;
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

    const payload =
      row.payloadJson &&
      typeof row.payloadJson === 'object' &&
      !Array.isArray(row.payloadJson)
        ? (row.payloadJson as Partial<StoredBreakGlassPayload>)
        : null;

    if (payload && typeof payload.requesterUserId === 'string') {
      return {
        leaseId: payload.leaseId ?? leaseId,
        tenantId: payload.tenantId ?? tenantId,
        requesterUserId: payload.requesterUserId,
        approverUserId:
          payload.approverUserId ?? (isPending ? null : row.holderId),
        reason: payload.reason ?? '',
        ttlMinutes:
          typeof payload.ttlMinutes === 'number' ? payload.ttlMinutes : 60,
        grantedScopes: Array.isArray(payload.grantedScopes)
          ? payload.grantedScopes.filter((s): s is string => typeof s === 'string')
          : [],
        status:
          payload.status === 'APPROVED' || !isPending
            ? 'APPROVED'
            : 'PENDING_APPROVAL',
        expiresAt: row.leasedUntil,
        createdAt: payload.createdAt ? new Date(payload.createdAt) : row.updatedAt,
      };
    }

    return {
      leaseId,
      tenantId,
      requesterUserId: isPending ? row.holderId.slice(8) : '',
      approverUserId: isPending ? null : row.holderId,
      reason: '',
      ttlMinutes: 60,
      grantedScopes: [],
      status: isPending ? 'PENDING_APPROVAL' : 'APPROVED',
      expiresAt: row.leasedUntil,
      createdAt: row.updatedAt,
    };
  }
}
