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

export interface RoleRecord {
  roleId: string;
  tenantId: string;
  roleName: string;
  permissionStrings: string[];
  roleVersion: number;
  isSystemDefault: boolean;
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

export interface RoleGrantInput {
  effect: GrantEffectType;
  permissionTarget: string;
  scopeTier: ScopeTierType;
  conditionsJson?: Record<string, unknown> | null;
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

export interface SecurityEventInput {
  tenantId: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  summaryEn: string;
  details: Record<string, unknown>;
}

export interface BreakGlassLeaseInput {
  tenantId: string;
  requesterUserId: string;
  approverUserId: string | null;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  status: 'PENDING_APPROVAL' | 'APPROVED';
  expiresAt: Date;
}

export interface BreakGlassLeaseRecord {
  leaseId: string;
  tenantId: string;
  requesterUserId: string;
  approverUserId: string | null;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  status: 'PENDING_APPROVAL' | 'APPROVED';
  expiresAt: Date;
  createdAt: Date;
}

export interface UserMembershipSummary {
  membershipId: string;
  tenantId: string;
  companyName: string;
  khmerName: string | null;
  domainSlug: string;
  isDefault: boolean;
  status: string;
}

export interface UserAccountRecord {
  userId: string;
  email: string;
  passwordHash: string;
  tokenVersion: number;
  mfaEnabled: boolean;
  totpSecretEnc: string | null;
  webauthnCredentialsJson: unknown;
  passkeySignCount: bigint;
  telegramChatId: string | null;
  isSystemPrincipal: boolean;
  status: string;
}

export interface UserSessionRecord {
  sessionId: string;
  userId: string;
  activeTenantId: string | null;
  refreshTokenHash: string;
  tokenVersion: number;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface CreateUserSessionInput {
  sessionId?: string;
  userId: string;
  activeTenantId: string | null;
  refreshTokenHash: string;
  tokenVersion: number;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: Date;
}

export interface ActorEmployeeContext {
  employeeId: string;
  branchId: string;
  departmentId: string;
}

export interface EphemeralChallengeRecord {
  key: string;
  value: string;
  expiresAt: Date;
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

  listRoles(tenantId: string): Promise<RoleRecord[]>;

  createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
  ): Promise<RoleRecord>;

  replaceRoleGrants(
    tenantId: string,
    roleId: string,
    grants: RoleGrantInput[],
  ): Promise<RoleGrantRecord[]>;

  savePermissionDenial(input: PermissionDenialInput): Promise<void>;

  logSecurityEvent(input: SecurityEventInput): Promise<void>;

  getTenantRoleVersion(tenantId: string): Promise<number>;

  incrementTenantRoleVersion(tenantId: string): Promise<number>;

  listBreakGlassLeases(tenantId: string): Promise<BreakGlassLeaseRecord[]>;

  findBreakGlassLeaseById(
    tenantId: string,
    leaseId: string,
  ): Promise<BreakGlassLeaseRecord | null>;

  findActiveBreakGlassLeasesForUser?(
    tenantId: string,
    userId: string,
    at?: Date,
  ): Promise<BreakGlassLeaseRecord[]>;

  createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord>;

  approveBreakGlassLease(
    tenantId: string,
    leaseId: string,
    approverUserId: string,
  ): Promise<BreakGlassLeaseRecord>;

  listUserMemberships(userId: string): Promise<UserMembershipSummary[]>;

  findUserAccountByEmail(email: string): Promise<UserAccountRecord | null>;

  findUserAccountById(userId: string): Promise<UserAccountRecord | null>;

  incrementUserTokenVersion(userId: string): Promise<number>;

  updateUserTotpSecret(
    userId: string,
    totpSecretEnc: string,
    mfaEnabled: boolean,
  ): Promise<void>;

  updateUserWebAuthnCredentials(
    userId: string,
    credentialsJson: unknown,
    signCount: bigint,
  ): Promise<void>;

  updateUserPasswordHash(userId: string, passwordHash: string): Promise<void>;

  createUserSession(input: CreateUserSessionInput): Promise<UserSessionRecord>;

  /**
   * Returns a session by ID WITHOUT filtering revokedAt: null so RTR reuse
   * detection can identify previously rotated or revoked tokens.
   */
  findSessionById(sessionId: string): Promise<UserSessionRecord | null>;

  findActiveSessionById(sessionId: string): Promise<UserSessionRecord | null>;

  updateSessionActiveTenant(
    sessionId: string,
    activeTenantId: string,
  ): Promise<void>;

  revokeSession(sessionId: string): Promise<void>;

  /**
   * Atomically revokes an active session matching the given sessionId (WHERE revoked_at IS NULL).
   * Returns true if this caller won the atomic rotation race, false if already revoked/rotated.
   */
  atomicRevokeSessionForRefresh?(sessionId: string): Promise<boolean>;

  revokeSessionFamily(userId: string, familyId?: string): Promise<void>;

  findActorEmployeeContext?(
    tenantId: string,
    userId: string,
  ): Promise<ActorEmployeeContext | null>;

  enqueueTelegramOtp?(input: {
    tenantId: string;
    chatId: string;
    otp: string;
    dedupeKey: string;
    expiresInSeconds: number;
  }): Promise<void>;

  saveEphemeralEntry(key: string, value: string, ttlSeconds: number): Promise<void>;

  consumeEphemeralEntry(key: string): Promise<string | null>;
}
