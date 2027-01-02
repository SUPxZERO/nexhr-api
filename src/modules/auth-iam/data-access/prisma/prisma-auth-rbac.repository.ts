import { createHash } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isValidUuid } from '../../../../common/utils/uuid.util';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  ActiveUserRoleRecord,
  ActorEmployeeContext,
  AssignUserRoleEntryInput,
  AssignedRoleSummaryRecord,
  BreakGlassLeaseInput,
  BreakGlassLeaseRecord,
  BreakGlassLeaseStatus,
  CreateRoleMetadataOptions,
  CreateUserSessionInput,
  EphemeralEntrySnapshot,
  GrantEffectType,
  IAuthRbacRepository,
  ListTenantUsersQuery,
  ListTenantUsersResult,
  PermissionDenialInput,
  RoleGrantInput,
  RoleGrantRecord,
  RoleRecord,
  ScopeBindingValidationResult,
  ScopeTierType,
  SecurityEventInput,
  TenantBrandingSummaryRecord,
  TenantUserWithRolesRecord,
  UpdateRoleMetadataInput,
  UserAccountRecord,
  UserMembershipSummary,
  UserRoleScopeBindings,
  UserSessionRecord,
} from '../interfaces/auth-rbac.repository.interface';

interface PrismaUserRoleRow {
  userRoleId: string;
  tenantId: string;
  membershipId: string;
  roleId: string;
  scopeBindingsJson?: unknown;
  assignedAt: Date;
  role: {
    roleId: string;
    roleName: string;
    displayNameKh?: string | null;
    roleVersion: number;
    isSystemDefault?: boolean;
    permissionStrings: string[];
  };
}

interface PrismaRoleRow {
  roleId: string;
  tenantId: string;
  roleName: string;
  displayNameKh?: string | null;
  descriptionEn?: string | null;
  descriptionKh?: string | null;
  landingRoute?: string | null;
  presetKey?: string | null;
  permissionStrings: string[];
  roleVersion: number;
  version?: number;
  isSystemDefault: boolean;
  updatedAt?: Date;
}

interface PrismaBreakGlassLeaseRow {
  leaseId: string;
  tenantId: string;
  requesterUserId: string;
  approverUserId: string | null;
  revokedByUserId: string | null;
  revokedAt: Date | null;
  revokeReason: string | null;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  status: BreakGlassLeaseStatus;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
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
  $queryRaw?<T = unknown>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T>;
  tenant?: {
    findUnique(args: {
      where: { tenantId: string };
      select: { rbacVersion: true };
    }): Promise<{ rbacVersion: number } | null>;
  };
  tenantMembership?: {
    findFirst(args: Record<string, unknown>): Promise<{
      membershipId: string;
      tenantId: string;
      userId: string;
      status: string;
    } | null>;
    findMany(args: Record<string, unknown>): Promise<
      Array<{
        membershipId: string;
        tenantId: string;
        userId: string;
        status: string;
        user: {
          userId: string;
          email: string;
          status: string;
          mfaEnabled: boolean;
        };
        userRoles: PrismaUserRoleRow[];
      }>
    >;
  };
  branch?: {
    findMany(args: {
      where: { tenantId: string; branchId: { in: string[] } };
      select: { branchId: true };
    }): Promise<Array<{ branchId: string }>>;
  };
  department?: {
    findMany(args: {
      where: { tenantId: string; departmentId: { in: string[] } };
      select: { departmentId: true };
    }): Promise<Array<{ departmentId: string }>>;
  };
  breakGlassLease?: {
    findMany(args: Record<string, unknown>): Promise<PrismaBreakGlassLeaseRow[]>;
    findFirst(args: Record<string, unknown>): Promise<PrismaBreakGlassLeaseRow | null>;
    create(args: Record<string, unknown>): Promise<PrismaBreakGlassLeaseRow>;
    update(args: Record<string, unknown>): Promise<PrismaBreakGlassLeaseRow>;
  };
  userRole: {
    findMany(args: Record<string, unknown>): Promise<PrismaUserRoleRow[]>;
    count?(args: Record<string, unknown>): Promise<number>;
    deleteMany?(args: Record<string, unknown>): Promise<{ count: number }>;
    createMany?(args: Record<string, unknown>): Promise<{ count: number }>;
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
      where: { tenantId: string; roleId?: { in: string[] } };
      orderBy?: { roleName: 'asc' };
    }): Promise<PrismaRoleRow[]>;
    findFirst(args: {
      where: { tenantId: string; roleId?: string; roleName?: string };
      orderBy?: { roleVersion: 'desc' };
      select?: { roleId: true; roleVersion: true };
    }): Promise<PrismaRoleRow | PrismaRoleFirstRow | null>;
    create(args: {
      data: {
        tenantId: string;
        roleName: string;
        displayNameKh?: string | null;
        descriptionEn?: string | null;
        descriptionKh?: string | null;
        landingRoute?: string | null;
        presetKey?: string | null;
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
      data: Record<string, unknown>;
    }): Promise<PrismaRoleRow | PrismaRoleFirstRow>;
    deleteMany?(args: {
      where: { tenantId: string; roleId: string };
    }): Promise<{ count: number }>;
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
    findMany?(args: Record<string, unknown>): Promise<
      Array<{
        employeeId: string;
        userId: string | null;
        employeeCode: string;
        fullNameEn: string;
        fullNameKh: string;
        branchId: string;
        departmentId: string;
        branch?: { branchName: string } | null;
        department?: { deptName: string } | null;
      }>
    >;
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
  preferencesJson: true,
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

function parseScopeBindingsJson(raw: unknown): UserRoleScopeBindings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  const branchIds = Array.isArray(rec.branchIds)
    ? rec.branchIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : undefined;
  const departmentIds = Array.isArray(rec.departmentIds)
    ? rec.departmentIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : undefined;
  const includeSubDepts = rec.includeSubDepts === true ? true : undefined;

  if (
    (!branchIds || branchIds.length === 0) &&
    (!departmentIds || departmentIds.length === 0) &&
    includeSubDepts === undefined
  ) {
    return null;
  }
  return {
    ...(branchIds && branchIds.length > 0 ? { branchIds } : {}),
    ...(departmentIds && departmentIds.length > 0 ? { departmentIds } : {}),
    ...(includeSubDepts ? { includeSubDepts } : {}),
  };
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
              isSystemDefault: true,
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
        isSystemDefault: Boolean(row.role.isSystemDefault),
        permissionStrings: row.role.permissionStrings,
        scopeBindingsJson: parseScopeBindingsJson(row.scopeBindingsJson),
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

      const assignedCountByRoleId = new Map<string, number>();
      if (tx.userRole?.findMany) {
        const assignmentRows = await tx.userRole.findMany({
          where: {
            tenantId,
            roleId: { in: roles.map((r) => r.roleId) },
            membership: { tenantId, status: 'ACTIVE' },
          },
          select: { roleId: true },
        });
        for (const a of assignmentRows) {
          assignedCountByRoleId.set(
            a.roleId,
            (assignedCountByRoleId.get(a.roleId) ?? 0) + 1,
          );
        }
      }

      return roles.map((role) => ({
        ...role,
        ...(assignedCountByRoleId.size > 0 ||
        typeof tx.userRole?.findMany === 'function'
          ? { assignedUserCount: assignedCountByRoleId.get(role.roleId) ?? 0 }
          : {}),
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
    options?: CreateRoleMetadataOptions,
  ): Promise<RoleRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const grantsToCreate: RoleGrantInput[] =
        options?.grants !== undefined
          ? options.grants
          : permissionStrings.map((rawPerm) => {
              const isDeny = rawPerm.startsWith('!');
              const permissionTarget = isDeny ? rawPerm.slice(1) : rawPerm;
              return {
                effect: isDeny ? 'DENY' : 'ALLOW',
                permissionTarget,
                scopeTier: 'TENANT',
                conditionsJson: null,
              };
            });

      const effectivePermissionStrings =
        options?.grants !== undefined
          ? grantsToCreate.map((g) =>
              g.effect === 'DENY'
                ? `!${g.permissionTarget}`
                : g.permissionTarget,
            )
          : permissionStrings;

      const created = await tx.role.create({
        data: {
          tenantId,
          roleName,
          ...(options?.displayNameKh !== undefined
            ? { displayNameKh: options.displayNameKh }
            : {}),
          ...(options?.descriptionEn !== undefined
            ? { descriptionEn: options.descriptionEn }
            : {}),
          ...(options?.descriptionKh !== undefined
            ? { descriptionKh: options.descriptionKh }
            : {}),
          ...(options?.landingRoute !== undefined
            ? { landingRoute: options.landingRoute }
            : {}),
          ...(options?.presetKey !== undefined
            ? { presetKey: options.presetKey }
            : {}),
          permissionStrings: effectivePermissionStrings,
          roleVersion: 1,
        },
      });

      if (grantsToCreate.length > 0) {
        await tx.roleGrant.createMany({
          data: grantsToCreate.map((g, idx) => ({
            tenantId,
            roleId: created.roleId,
            effect: g.effect,
            permissionTarget: g.permissionTarget,
            scopeTier: g.scopeTier,
            conditionsJson: g.conditionsJson ?? null,
            version: idx + 1,
          })),
        });
      }

      const grantRows =
        grantsToCreate.length > 0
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

  async updateRoleMetadata(
    tenantId: string,
    roleId: string,
    input: UpdateRoleMetadataInput,
  ): Promise<RoleRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const existing = (await tx.role.findFirst({
        where: { tenantId, roleId },
      })) as PrismaRoleRow | null;
      if (!existing) {
        throw new NotFoundException('Role not found in active tenant.');
      }

      const currentVersion = existing.version ?? 1;
      if (input.version !== undefined && input.version !== currentVersion) {
        throw new ConflictException(
          `ROLE_VERSION_CONFLICT: expected version ${input.version}, actual ${currentVersion}.`,
        );
      }

      const data: Record<string, unknown> = {
        version: currentVersion + 1,
      };
      if (input.roleName !== undefined) data.roleName = input.roleName;
      if (input.displayNameKh !== undefined) {
        data.displayNameKh = input.displayNameKh;
      }
      if (input.descriptionEn !== undefined) {
        data.descriptionEn = input.descriptionEn;
      }
      if (input.descriptionKh !== undefined) {
        data.descriptionKh = input.descriptionKh;
      }
      if (input.landingRoute !== undefined) {
        data.landingRoute = input.landingRoute;
      }
      if (input.presetKey !== undefined) {
        data.presetKey = input.presetKey;
      }

      const updated = (await tx.role.update({
        where: { tenantId_roleId: { tenantId, roleId } },
        data,
      })) as PrismaRoleRow;

      const grantRows = await tx.roleGrant.findMany({
        where: { tenantId, roleId: { in: [roleId] } },
        orderBy: { version: 'asc' },
      });

      return {
        ...updated,
        grants: grantRows.map((row) => this.mapRoleGrant(row)),
      };
    }, tenantId);
  }

  async deleteRole(tenantId: string, roleId: string): Promise<void> {
    await this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      if (!tx.role.deleteMany) {
        throw new Error('Role deletion is not supported on transaction client.');
      }
      await tx.role.deleteMany({
        where: { tenantId, roleId },
      });
    }, tenantId);
  }

  async countRoleAssignments(tenantId: string, roleId: string): Promise<number> {
    const validTenantId = toUuidOrNull(tenantId);
    const validRoleId = toUuidOrNull(roleId);
    if (!validTenantId || !validRoleId) {
      return 0;
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      if (tx.userRole.count) {
        return tx.userRole.count({
          where: {
            tenantId: validTenantId,
            roleId: validRoleId,
            membership: { tenantId: validTenantId, status: 'ACTIVE' },
          },
        });
      }
      const rows = await tx.userRole.findMany({
        where: {
          tenantId: validTenantId,
          roleId: validRoleId,
          membership: { tenantId: validTenantId, status: 'ACTIVE' },
        },
      });
      return rows.length;
    }, validTenantId);
  }

  async countActiveOwners(
    tenantId: string,
    excludeUserId?: string,
  ): Promise<number> {
    const validTenantId = toUuidOrNull(tenantId);
    if (!validTenantId) {
      return 0;
    }
    const validExclude = toUuidOrNull(excludeUserId);
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      if (tx.$queryRaw) {
        const rows = validExclude
          ? await tx.$queryRaw<Array<{ cnt: bigint | number }>>`
              SELECT COUNT(DISTINCT tm.user_id) AS cnt
                FROM tenant_memberships tm
                JOIN user_roles ur
                  ON ur.tenant_id = tm.tenant_id
                 AND ur.membership_id = tm.membership_id
                JOIN roles r
                  ON r.tenant_id = ur.tenant_id
                 AND r.role_id = ur.role_id
                JOIN user_accounts ua
                  ON ua.user_id = tm.user_id
               WHERE tm.tenant_id = ${validTenantId}::uuid
                 AND tm.status = 'ACTIVE'
                 AND ua.status = 'ACTIVE'
                 AND r.is_system_default = true
                 AND UPPER(BTRIM(r.role_name)) = 'OWNER'
                 AND tm.user_id <> ${validExclude}::uuid
            `
          : await tx.$queryRaw<Array<{ cnt: bigint | number }>>`
              SELECT COUNT(DISTINCT tm.user_id) AS cnt
                FROM tenant_memberships tm
                JOIN user_roles ur
                  ON ur.tenant_id = tm.tenant_id
                 AND ur.membership_id = tm.membership_id
                JOIN roles r
                  ON r.tenant_id = ur.tenant_id
                 AND r.role_id = ur.role_id
                JOIN user_accounts ua
                  ON ua.user_id = tm.user_id
               WHERE tm.tenant_id = ${validTenantId}::uuid
                 AND tm.status = 'ACTIVE'
                 AND ua.status = 'ACTIVE'
                 AND r.is_system_default = true
                 AND UPPER(BTRIM(r.role_name)) = 'OWNER'
            `;
        return Number(rows[0]?.cnt ?? 0);
      }
      return 0;
    }, validTenantId);
  }

  async validateScopeBindingIds(
    tenantId: string,
    branchIds: string[],
    departmentIds: string[],
  ): Promise<ScopeBindingValidationResult> {
    const uniqueBranchIds = Array.from(new Set(branchIds));
    const uniqueDepartmentIds = Array.from(new Set(departmentIds));

    if (uniqueBranchIds.length === 0 && uniqueDepartmentIds.length === 0) {
      return {
        validBranchIds: [],
        validDepartmentIds: [],
        invalidBranchIds: [],
        invalidDepartmentIds: [],
      };
    }

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const foundBranches =
        uniqueBranchIds.length > 0 && tx.branch
          ? await tx.branch.findMany({
              where: { tenantId, branchId: { in: uniqueBranchIds } },
              select: { branchId: true },
            })
          : [];
      const foundDepartments =
        uniqueDepartmentIds.length > 0 && tx.department
          ? await tx.department.findMany({
              where: { tenantId, departmentId: { in: uniqueDepartmentIds } },
              select: { departmentId: true },
            })
          : [];

      const validBranchSet = new Set(
        foundBranches.map((b) => b.branchId.toLowerCase()),
      );
      const validDeptSet = new Set(
        foundDepartments.map((d) => d.departmentId.toLowerCase()),
      );

      return {
        validBranchIds: uniqueBranchIds.filter((id) =>
          validBranchSet.has(id.toLowerCase()),
        ),
        invalidBranchIds: uniqueBranchIds.filter(
          (id) => !validBranchSet.has(id.toLowerCase()),
        ),
        validDepartmentIds: uniqueDepartmentIds.filter((id) =>
          validDeptSet.has(id.toLowerCase()),
        ),
        invalidDepartmentIds: uniqueDepartmentIds.filter(
          (id) => !validDeptSet.has(id.toLowerCase()),
        ),
      };
    }, tenantId);
  }

  async listTenantUsersWithRoles(
    tenantId: string,
    query: ListTenantUsersQuery,
  ): Promise<ListTenantUsersResult> {
    const validTenantId = toUuidOrNull(tenantId);
    if (!validTenantId) {
      return { items: [], total: 0, page: query.page, limit: query.limit };
    }

    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      if (!tx.tenantMembership?.findMany) {
        return { items: [], total: 0, page: query.page, limit: query.limit };
      }

      const memberships = await tx.tenantMembership.findMany({
        where: { tenantId: validTenantId },
        include: {
          user: {
            select: {
              userId: true,
              email: true,
              status: true,
              mfaEnabled: true,
            },
          },
          userRoles: {
            include: {
              role: {
                select: {
                  roleId: true,
                  roleName: true,
                  displayNameKh: true,
                  roleVersion: true,
                  isSystemDefault: true,
                  permissionStrings: true,
                },
              },
            },
            orderBy: { assignedAt: 'asc' },
          },
        },
        orderBy: { createdAt: 'asc' },
      });

      const userIds = memberships.map((m) => m.userId);
      const employees =
        userIds.length > 0 && tx.employee.findMany
          ? await tx.employee.findMany({
              where: { tenantId: validTenantId, userId: { in: userIds } },
              select: {
                employeeId: true,
                userId: true,
                employeeCode: true,
                fullNameEn: true,
                fullNameKh: true,
                branchId: true,
                departmentId: true,
                branch: { select: { branchName: true } },
                department: { select: { deptName: true } },
              },
            })
          : [];

      const empByUserId = new Map(
        employees
          .filter((e) => e.userId !== null)
          .map((e) => [e.userId!, e]),
      );

      let mapped: TenantUserWithRolesRecord[] = memberships.map((m) => {
        const emp = empByUserId.get(m.userId);
        return {
          membershipId: m.membershipId,
          userId: m.userId,
          email: m.user.email,
          status: m.status,
          mfaEnabled: m.user.mfaEnabled,
          employeeId: emp?.employeeId ?? null,
          employeeCode: emp?.employeeCode ?? null,
          fullNameEn: emp?.fullNameEn ?? null,
          fullNameKh: emp?.fullNameKh ?? null,
          branchId: emp?.branchId ?? null,
          branchName: emp?.branch?.branchName ?? null,
          departmentId: emp?.departmentId ?? null,
          deptName: emp?.department?.deptName ?? null,
          roles: m.userRoles.map((ur) => ({
            userRoleId: ur.userRoleId,
            roleId: ur.roleId,
            roleName: ur.role.roleName,
            displayNameKh: ur.role.displayNameKh ?? null,
            isSystemDefault: Boolean(ur.role.isSystemDefault),
            scopeBindingsJson: parseScopeBindingsJson(ur.scopeBindingsJson),
            assignedAt: ur.assignedAt,
          })),
        };
      });

      if (query.roleId) {
        const targetRoleId = query.roleId.toLowerCase();
        mapped = mapped.filter((u) =>
          u.roles.some((r) => r.roleId.toLowerCase() === targetRoleId),
        );
      }

      if (query.branchId) {
        const targetBranchId = query.branchId.toLowerCase();
        mapped = mapped.filter(
          (u) =>
            u.branchId?.toLowerCase() === targetBranchId ||
            u.roles.some((r) =>
              r.scopeBindingsJson?.branchIds?.some(
                (b) => b.toLowerCase() === targetBranchId,
              ),
            ),
        );
      }

      const needle = query.q?.trim().toLowerCase();
      if (needle) {
        mapped = mapped.filter(
          (u) =>
            u.email.toLowerCase().includes(needle) ||
            (u.fullNameEn?.toLowerCase().includes(needle) ?? false) ||
            (u.fullNameKh?.toLowerCase().includes(needle) ?? false) ||
            (u.employeeCode?.toLowerCase().includes(needle) ?? false),
        );
      }

      const total = mapped.length;
      const start = (query.page - 1) * query.limit;
      const items = mapped.slice(start, start + query.limit);

      return { items, total, page: query.page, limit: query.limit };
    }, validTenantId);
  }

  async assignUserRolesAtomic(params: {
    tenantId: string;
    targetUserId: string;
    actorUserId: string;
    roles: AssignUserRoleEntryInput[];
  }): Promise<AssignedRoleSummaryRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      if (!tx.tenantMembership?.findFirst || !tx.userRole.deleteMany || !tx.userRole.createMany) {
        throw new Error('UserRole mutation delegates are not available.');
      }

      // 1. Lock active OWNER memberships FOR UPDATE to serialize concurrent last-owner checks
      let lockedActiveOwnerUserIds: string[] = [];
      let ownerRoleId: string | null = null;
      if (tx.$queryRaw) {
        const ownerRows = await tx.$queryRaw<
          Array<{ user_id: string; role_id: string }>
        >`
          SELECT tm.user_id, r.role_id
            FROM tenant_memberships tm
            JOIN user_roles ur
              ON ur.tenant_id = tm.tenant_id
             AND ur.membership_id = tm.membership_id
            JOIN roles r
              ON r.tenant_id = ur.tenant_id
             AND r.role_id = ur.role_id
            JOIN user_accounts ua
              ON ua.user_id = tm.user_id
           WHERE tm.tenant_id = ${params.tenantId}::uuid
             AND tm.status = 'ACTIVE'
             AND ua.status = 'ACTIVE'
             AND r.is_system_default = true
             AND UPPER(BTRIM(r.role_name)) = 'OWNER'
             FOR UPDATE OF tm
        `;
        lockedActiveOwnerUserIds = Array.from(
          new Set(ownerRows.map((r) => r.user_id.toLowerCase())),
        );
        ownerRoleId = ownerRows[0]?.role_id ?? null;
      }

      // 2. Verify target user holds an active membership in this tenant
      const membership = await tx.tenantMembership.findFirst({
        where: {
          tenantId: params.tenantId,
          userId: params.targetUserId,
          status: 'ACTIVE',
        },
        select: {
          membershipId: true,
          tenantId: true,
          userId: true,
          status: true,
        },
      });
      if (!membership) {
        throw new NotFoundException(
          'Target user does not have an active membership in this tenant.',
        );
      }

      // 3. Enforce FOR UPDATE Last-Owner Lockout guard
      const targetNorm = params.targetUserId.toLowerCase();
      const targetCurrentlyOwner = lockedActiveOwnerUserIds.includes(targetNorm);
      const nextRetainsOwner =
        ownerRoleId !== null &&
        params.roles.some(
          (r) => r.roleId.toLowerCase() === ownerRoleId!.toLowerCase(),
        );
      if (targetCurrentlyOwner && !nextRetainsOwner) {
        const otherActiveOwners = lockedActiveOwnerUserIds.filter(
          (uid) => uid !== targetNorm,
        );
        if (otherActiveOwners.length < 1) {
          throw new ConflictException(
            'LAST_OWNER_LOCKOUT: Cannot remove the last active OWNER of this tenant.',
          );
        }
      }

      // 4. Replace UserRole assignments atomically
      const previousRoles = await tx.userRole.findMany({
        where: {
          tenantId: params.tenantId,
          membershipId: membership.membershipId,
        },
        select: { roleId: true, scopeBindingsJson: true },
      });

      await tx.userRole.deleteMany({
        where: {
          tenantId: params.tenantId,
          membershipId: membership.membershipId,
        },
      });

      if (params.roles.length > 0) {
        await tx.userRole.createMany({
          data: params.roles.map((r) => ({
            tenantId: params.tenantId,
            membershipId: membership.membershipId,
            roleId: r.roleId,
            ...(r.scopeBindingsJson
              ? { scopeBindingsJson: r.scopeBindingsJson as object }
              : {}),
          })),
        });
      }

      // 5. Append WORM audit entry in the same transaction
      const prevHash = '0'.repeat(64);
      const beforeAfterJson = {
        targetUserId: params.targetUserId,
        membershipId: membership.membershipId,
        before: previousRoles.map((r) => ({
          roleId: r.roleId,
          scopeBindingsJson: parseScopeBindingsJson(r.scopeBindingsJson),
        })),
        after: params.roles,
      };
      const rowHash = createHash('sha256')
        .update(
          `${prevHash}|${params.tenantId}|${params.actorUserId}|USER_ROLES_UPDATED|${JSON.stringify(beforeAfterJson)}`,
        )
        .digest('hex');

      await tx.wormAuditLog.create({
        data: {
          tenantId: params.tenantId,
          actorUserId: params.actorUserId,
          actorKind: 'HUMAN',
          action: 'USER_ROLES_UPDATED',
          entityType: 'USER_ROLE',
          entityId: toUuidOrNull(params.targetUserId),
          summaryEn: `Updated role assignments (${params.roles.length} role(s)) for user ${params.targetUserId}.`,
          beforeAfterJson,
          prevHash,
          rowHash,
        },
      });

      const updatedRows = await tx.userRole.findMany({
        where: {
          tenantId: params.tenantId,
          membershipId: membership.membershipId,
        },
        include: {
          role: {
            select: {
              roleId: true,
              roleName: true,
              displayNameKh: true,
              roleVersion: true,
              isSystemDefault: true,
              permissionStrings: true,
            },
          },
        },
        orderBy: { assignedAt: 'asc' },
      });

      return updatedRows.map((ur) => ({
        userRoleId: ur.userRoleId,
        roleId: ur.roleId,
        roleName: ur.role.roleName,
        displayNameKh: ur.role.displayNameKh ?? null,
        isSystemDefault: Boolean(ur.role.isSystemDefault),
        scopeBindingsJson: parseScopeBindingsJson(ur.scopeBindingsJson),
        assignedAt: ur.assignedAt,
      }));
    }, params.tenantId);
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
      if (tx.tenant?.findUnique) {
        const tenantRow = await tx.tenant.findUnique({
          where: { tenantId },
          select: { rbacVersion: true },
        });
        if (tenantRow && Number.isFinite(tenantRow.rbacVersion)) {
          return tenantRow.rbacVersion;
        }
      }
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
      // Atomic row-locked tenant rbac_version increment (Migration 0009)
      if (tx.$queryRaw) {
        const rows = await tx.$queryRaw<Array<{ rbac_version: number }>>`
          UPDATE tenants
             SET rbac_version = rbac_version + 1
           WHERE tenant_id = ${tenantId}::uuid
          RETURNING rbac_version
        `;
        if (rows[0] && Number.isFinite(Number(rows[0].rbac_version))) {
          return Number(rows[0].rbac_version);
        }
      }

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
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const rows = await tx.breakGlassLease!.findMany({
        where: { tenantId: validTenantId },
        orderBy: { createdAt: 'desc' },
        take: MAX_BREAK_GLASS_LIST_LIMIT,
      });
      return rows.map((row) => this.mapBreakGlassLeaseRow(row));
    }, validTenantId);
  }

  async findBreakGlassLeaseById(
    tenantId: string,
    leaseId: string,
  ): Promise<BreakGlassLeaseRecord | null> {
    const validTenantId = toUuidOrNull(tenantId);
    const validLeaseId = toUuidOrNull(leaseId);
    if (!validTenantId || !validLeaseId) {
      return null;
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const row = await tx.breakGlassLease!.findFirst({
        where: { tenantId: validTenantId, leaseId: validLeaseId },
      });
      return row && row.tenantId === validTenantId
        ? this.mapBreakGlassLeaseRow(row)
        : null;
    }, validTenantId);
  }

  async findActiveBreakGlassLeasesForUser(
    tenantId: string,
    userId: string,
    at: Date = new Date(),
  ): Promise<BreakGlassLeaseRecord[]> {
    const validTenantId = toUuidOrNull(tenantId);
    const validUserId = toUuidOrNull(userId);
    if (!validTenantId || !validUserId) {
      return [];
    }
    return this.tenantPrisma.runInTenantTransaction(async (rawTx) => {
      const tx = rawTx as AuthRbacTxClient;
      const rows = await tx.breakGlassLease!.findMany({
        where: {
          tenantId: validTenantId,
          requesterUserId: validUserId,
          status: 'APPROVED',
          expiresAt: { gt: at },
        },
        orderBy: { createdAt: 'desc' },
        take: MAX_ACTIVE_BREAK_GLASS_LIMIT,
      });
      return rows
        .filter(
          (row) =>
            row.tenantId === validTenantId &&
            row.requesterUserId === validUserId &&
            row.status === 'APPROVED' &&
            row.expiresAt.getTime() > at.getTime(),
        )
        .map((row) => this.mapBreakGlassLeaseRow(row));
    }, validTenantId);
  }

  async createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    const validTenantId = toUuidOrNull(input.tenantId);
    if (!validTenantId) {
      throw new Error('Break-glass lease requires a valid tenantId UUID.');
    }

    const created = await this.tenantPrisma.runInTenantTransaction(
      async (rawTx) => {
        const tx = rawTx as AuthRbacTxClient;
        const row = await tx.breakGlassLease!.create({
          data: {
            tenantId: validTenantId,
            requesterUserId: input.requesterUserId,
            approverUserId: input.approverUserId,
            reason: input.reason,
            ttlMinutes: input.ttlMinutes,
            grantedScopes: input.grantedScopes,
            status: input.status,
            expiresAt: input.expiresAt,
          },
        });
        return this.mapBreakGlassLeaseRow(row);
      },
      validTenantId,
    );

    await this.logSecurityEvent({
      tenantId: validTenantId,
      actorUserId: input.approverUserId ?? input.requesterUserId,
      action:
        input.status === 'APPROVED'
          ? 'EMERGENCY_JIT_GRANT'
          : 'EMERGENCY_JIT_REQUEST',
      entityType: 'BREAK_GLASS_LEASE',
      entityId: created.leaseId,
      summaryEn: `Break-glass lease ${input.status} (${input.ttlMinutes}m)`,
      details: {
        leaseId: created.leaseId,
        tenantId: created.tenantId,
        requesterUserId: created.requesterUserId,
        approverUserId: created.approverUserId,
        reason: created.reason,
        ttlMinutes: created.ttlMinutes,
        grantedScopes: created.grantedScopes,
        status: created.status,
        expiresAt: created.expiresAt.toISOString(),
      },
    });

    return created;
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

    const expiresAt =
      approvedExpiresAt ??
      new Date(Date.now() + existing.ttlMinutes * 60_000);

    const updated = await this.tenantPrisma.runInTenantTransaction(
      async (rawTx) => {
        const tx = rawTx as AuthRbacTxClient;
        const row = await tx.breakGlassLease!.update({
          where: { tenantId_leaseId: { tenantId, leaseId } },
          data: {
            approverUserId,
            status: 'APPROVED',
            expiresAt,
          },
        });
        return this.mapBreakGlassLeaseRow(row);
      },
      tenantId,
    );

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

    return updated;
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
    const updated = await this.tenantPrisma.runInTenantTransaction(
      async (rawTx) => {
        const tx = rawTx as AuthRbacTxClient;
        const row = await tx.breakGlassLease!.update({
          where: { tenantId_leaseId: { tenantId, leaseId } },
          data: {
            revokedByUserId: actorUserId,
            revokedAt,
            revokeReason: reason ?? null,
            status: 'REVOKED',
            expiresAt: revokedAt,
          },
        });
        return this.mapBreakGlassLeaseRow(row);
      },
      tenantId,
    );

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

    return updated;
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

  async updateUserPreferences(
    userId: string,
    preferencesJson: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    // Global IAM table (omits FORCE RLS per AGENTS.md)
    const updated = await this.tenantPrisma.userAccount.update({
      where: { userId },
      data: { preferencesJson: preferencesJson as object },
      select: { preferencesJson: true },
    });
    if (
      updated.preferencesJson &&
      typeof updated.preferencesJson === 'object' &&
      !Array.isArray(updated.preferencesJson)
    ) {
      return updated.preferencesJson as Record<string, unknown>;
    }
    return preferencesJson;
  }

  async findTenantBrandingById(
    tenantId: string,
  ): Promise<TenantBrandingSummaryRecord | null> {
    const validTenantId = toUuidOrNull(tenantId);
    if (!validTenantId) {
      return null;
    }
    // Global lookup table (tenants omits FORCE RLS per schema.prisma)
    const row = await this.tenantPrisma.tenant.findUnique({
      where: { tenantId: validTenantId },
      select: {
        tenantId: true,
        companyName: true,
        khmerName: true,
        brandingJson: true,
      },
    });
    if (!row) {
      return null;
    }
    return {
      tenantId: row.tenantId,
      companyName: row.companyName,
      khmerName: row.khmerName,
      brandingJson: row.brandingJson ?? null,
    };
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

  private mapBreakGlassLeaseRow(
    row: PrismaBreakGlassLeaseRow,
  ): BreakGlassLeaseRecord {
    return {
      leaseId: row.leaseId,
      tenantId: row.tenantId,
      requesterUserId: row.requesterUserId,
      approverUserId: row.approverUserId,
      revokedByUserId: row.revokedByUserId,
      revokedAt: row.revokedAt,
      reason: row.reason,
      ttlMinutes: row.ttlMinutes,
      grantedScopes: Array.isArray(row.grantedScopes)
        ? [...row.grantedScopes]
        : [],
      status: row.status,
      expiresAt: row.expiresAt,
      createdAt: row.createdAt,
    };
  }
}
