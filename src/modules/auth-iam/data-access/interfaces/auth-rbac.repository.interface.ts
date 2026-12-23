export const AUTH_RBAC_REPOSITORY = Symbol('AUTH_RBAC_REPOSITORY');

export type GrantEffectType = 'ALLOW' | 'DENY';

export type ScopeTierType = 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';

export type FieldSensitivityTier = 'Basic' | 'Personal' | 'Sensitive';

export interface ActiveUserRoleRecord {
  userRoleId: string;
  tenantId: string;
  membershipId: string;
  roleId: string;
  roleName: string;
  roleVersion: number;
  permissionStrings: string[];
  assignedAt: Date;
}

export interface RoleGrantRecord {
  grantId: string;
  tenantId: string;
  roleId: string;
  effect: GrantEffectType;
  permissionTarget: string;
  scopeTier: ScopeTierType;
  conditionsJson: Record<string, unknown> | null;
  version: number;
}

export interface PermissionDenialInput {
  tenantId: string;
  userId: string;
  permissionTarget: string;
  scopeTier: ScopeTierType;
  reason: string;
  matchedGrantIds: string[];
  occurredAt: Date;
}

export interface BreakGlassLeaseInput {
  tenantId: string;
  requesterUserId: string;
  approverUserId: string;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  expiresAt: Date;
}

export interface BreakGlassLeaseRecord {
  leaseId: string;
  tenantId: string;
  requesterUserId: string;
  approverUserId: string;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  expiresAt: Date;
  createdAt: Date;
}

export interface IAuthRbacRepository {
  findActiveUserRoles(
    tenantId: string,
    userId: string,
  ): Promise<ActiveUserRoleRecord[]>;

  findRoleGrants(
    tenantId: string,
    roleIds: string[],
  ): Promise<RoleGrantRecord[]>;

  savePermissionDenial(input: PermissionDenialInput): Promise<void>;

  getTenantRoleVersion(tenantId: string): Promise<number>;

  incrementTenantRoleVersion(tenantId: string): Promise<number>;

  createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord>;
}
