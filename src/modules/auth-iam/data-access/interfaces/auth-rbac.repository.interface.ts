export const AUTH_RBAC_REPOSITORY = Symbol('AUTH_RBAC_REPOSITORY');

export type GrantEffectType = 'ALLOW' | 'DENY';

export type ScopeTierType =
  | 'SELF'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'GROUP'
  | 'BRANCH'
  | 'TENANT';

export interface UserRoleScopeBindings {
  branchIds?: string[];
  departmentIds?: string[];
  includeSubDepts?: boolean;
}

export type FieldSensitivityTier = 'Basic' | 'Personal' | 'Sensitive';

export type BreakGlassLeaseStatus = 'PENDING_APPROVAL' | 'APPROVED' | 'REVOKED';

export interface ActiveUserRoleRecord {
  userRoleId: string;
  tenantId: string;
  membershipId: string;
  roleId: string;
  roleName: string;
  roleVersion: number;
  isSystemDefault?: boolean;
  permissionStrings: string[];
  scopeBindingsJson?: UserRoleScopeBindings | null;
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

export interface RoleRecord {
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
  assignedUserCount?: number;
  updatedAt?: Date;
  grants?: RoleGrantRecord[];
}

export interface CreateRoleMetadataOptions {
  displayNameKh?: string | null;
  descriptionEn?: string | null;
  descriptionKh?: string | null;
  landingRoute?: string | null;
  presetKey?: string | null;
  grants?: RoleGrantInput[];
}

export interface UpdateRoleMetadataInput {
  roleName?: string;
  displayNameKh?: string | null;
  descriptionEn?: string | null;
  descriptionKh?: string | null;
  landingRoute?: string | null;
  presetKey?: string | null;
  version?: number;
}

export interface AssignUserRoleEntryInput {
  roleId: string;
  scopeBindingsJson?: UserRoleScopeBindings | null;
}

export interface AssignedRoleSummaryRecord {
  userRoleId: string;
  roleId: string;
  roleName: string;
  displayNameKh: string | null;
  isSystemDefault: boolean;
  scopeBindingsJson: UserRoleScopeBindings | null;
  assignedAt: Date;
}

export interface TenantUserWithRolesRecord {
  membershipId: string;
  userId: string;
  email: string;
  status: string;
  mfaEnabled: boolean;
  employeeId: string | null;
  employeeCode: string | null;
  fullNameEn: string | null;
  fullNameKh: string | null;
  branchId: string | null;
  branchName: string | null;
  departmentId: string | null;
  deptName: string | null;
  roles: AssignedRoleSummaryRecord[];
}

export interface ListTenantUsersQuery {
  q?: string;
  roleId?: string;
  branchId?: string;
  page: number;
  limit: number;
}

export interface ListTenantUsersResult {
  items: TenantUserWithRolesRecord[];
  total: number;
  page: number;
  limit: number;
}

export interface ScopeBindingValidationResult {
  validBranchIds: string[];
  validDepartmentIds: string[];
  invalidBranchIds: string[];
  invalidDepartmentIds: string[];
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
  status: BreakGlassLeaseStatus;
  expiresAt: Date;
}

export interface BreakGlassLeaseRecord {
  leaseId: string;
  tenantId: string;
  requesterUserId: string;
  approverUserId: string | null;
  revokedByUserId?: string | null;
  revokedAt?: Date | null;
  reason: string;
  ttlMinutes: number;
  grantedScopes: string[];
  status: BreakGlassLeaseStatus;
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
  tenantStatus?: string;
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
  preferencesJson?: unknown;
  failedLoginAttempts?: number;
  lockedUntil?: Date | null;
  isSystemPrincipal: boolean;
  status: string;
}

export interface UserSessionRecord {
  sessionId: string;
  userId: string;
  familyId?: string | null;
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
  familyId?: string | null;
  activeTenantId: string | null;
  refreshTokenHash: string;
  tokenVersion: number;
  userAgent: string | null;
  ipAddress: string | null;
  expiresAt: Date;
}

export interface TenantBrandingSummaryRecord {
  tenantId: string;
  companyName: string;
  khmerName: string;
  brandingJson: unknown | null;
}

export interface ActorEmployeeContext {
  employeeId: string;
  branchId: string;
  departmentId: string;
}

export interface EphemeralEntrySnapshot {
  value: string;
  remainingTtlSeconds: number;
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

  findRoleById?(tenantId: string, roleId: string): Promise<RoleRecord | null>;

  createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
    options?: CreateRoleMetadataOptions,
  ): Promise<RoleRecord>;

  updateRoleMetadata?(
    tenantId: string,
    roleId: string,
    input: UpdateRoleMetadataInput,
  ): Promise<RoleRecord>;

  deleteRole?(tenantId: string, roleId: string): Promise<void>;

  countRoleAssignments?(tenantId: string, roleId: string): Promise<number>;

  countActiveOwners?(
    tenantId: string,
    excludeUserId?: string,
  ): Promise<number>;

  validateScopeBindingIds?(
    tenantId: string,
    branchIds: string[],
    departmentIds: string[],
  ): Promise<ScopeBindingValidationResult>;

  listTenantUsersWithRoles?(
    tenantId: string,
    query: ListTenantUsersQuery,
  ): Promise<ListTenantUsersResult>;

  assignUserRolesAtomic?(params: {
    tenantId: string;
    targetUserId: string;
    actorUserId: string;
    roles: AssignUserRoleEntryInput[];
  }): Promise<AssignedRoleSummaryRecord[]>;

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
    expiresAt?: Date,
  ): Promise<BreakGlassLeaseRecord>;

  revokeBreakGlassLease?(
    tenantId: string,
    leaseId: string,
    actorUserId: string,
    reason?: string,
  ): Promise<BreakGlassLeaseRecord>;

  listUserMemberships(userId: string): Promise<UserMembershipSummary[]>;

  findUserAccountByEmail(email: string): Promise<UserAccountRecord | null>;

  findUserAccountById(userId: string): Promise<UserAccountRecord | null>;

  incrementUserTokenVersion(userId: string): Promise<number>;

  recordFailedLoginAttempt?(
    userId: string,
    failedLoginAttempts: number,
    lockedUntil: Date | null,
  ): Promise<void>;

  resetFailedLoginAttempts?(userId: string): Promise<void>;

  updateUserTotpSecret(
    userId: string,
    totpSecretEnc: string | null,
    mfaEnabled: boolean,
  ): Promise<void>;

  updateUserWebAuthnCredentials(
    userId: string,
    credentialsJson: unknown,
    signCount: bigint,
  ): Promise<void>;

  updateUserPasswordHash(userId: string, passwordHash: string): Promise<void>;

  updateUserPreferences?(
    userId: string,
    preferencesJson: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;

  findTenantBrandingById?(
    tenantId: string,
  ): Promise<TenantBrandingSummaryRecord | null>;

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

  revokeSessionFamily(
    userId: string,
    familyId?: string | null,
  ): Promise<string[] | void>;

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
  }): Promise<{ outboxId?: string } | void>;

  saveEphemeralEntry(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<void>;

  getEphemeralEntry?(key: string): Promise<EphemeralEntrySnapshot | null>;

  deleteEphemeralEntry?(key: string): Promise<void>;

  consumeEphemeralEntry(key: string): Promise<string | null>;
}
