import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { authenticator } from 'otplib';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALLOW_AUTHENTICATED_KEY } from '../../../common/decorators';
import { CsrfGuard } from '../../../common/guards/csrf.guard';
import { RbacGuard } from '../../../common/guards/rbac.guard';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import type {
  ActiveUserRoleRecord,
  ActorEmployeeContext,
  BreakGlassLeaseInput,
  BreakGlassLeaseRecord,
  CreateUserSessionInput,
  EphemeralEntrySnapshot,
  IAuthRbacRepository,
  PermissionDenialInput,
  RoleGrantInput,
  RoleGrantRecord,
  RoleRecord,
  SecurityEventInput,
  UserAccountRecord,
  UserMembershipSummary,
  UserSessionRecord,
} from '../data-access/interfaces/auth-rbac.repository.interface';
import {
  AuthIamService,
  BASE_LOCKOUT_MINUTES,
  MAX_FAILED_LOGIN_ATTEMPTS,
  type NotificationsQueueLike,
} from './auth-iam.service';
import { BreakGlassJitService } from './sub-modules/break-glass-jit.service';
import { DynamicRbacEngineService } from './sub-modules/dynamic-rbac-engine.service';
import { LeanNestAuthRtrService } from './sub-modules/lean-nest-auth-rtr.service';
import { WebAuthnPasskeyService } from './sub-modules/webauthn-passkey.service';

export class InMemoryAuthRbacRepository implements IAuthRbacRepository {
  readonly users = new Map<string, UserAccountRecord>();
  readonly sessions = new Map<string, UserSessionRecord>();
  readonly memberships = new Map<string, UserMembershipSummary[]>();
  readonly userRoles = new Map<string, ActiveUserRoleRecord[]>();
  readonly roleGrants = new Map<string, RoleGrantRecord[]>();
  readonly securityEvents: SecurityEventInput[] = [];
  readonly permissionDenials: PermissionDenialInput[] = [];
  readonly leases = new Map<string, BreakGlassLeaseRecord>();
  readonly roles = new Map<string, RoleRecord>();
  readonly ephemeral = new Map<string, { value: string; expiresAtMs: number }>();
  readonly employeeContexts = new Map<string, ActorEmployeeContext>();
  readonly otpOutbox: Array<{
    outboxId: string;
    tenantId: string;
    chatId: string;
    otp: string;
    dedupeKey: string;
    expiresInSeconds: number;
  }> = [];
  roleVersion = 1;

  async findActiveUserRoles(
    tenantId: string,
    userId: string,
  ): Promise<ActiveUserRoleRecord[]> {
    return this.userRoles.get(`${tenantId}:${userId}`) ?? [];
  }

  async findRoleGrants(
    tenantId: string,
    roleIds: string[],
  ): Promise<RoleGrantRecord[]> {
    const out: RoleGrantRecord[] = [];
    for (const roleId of roleIds) {
      const list = this.roleGrants.get(`${tenantId}:${roleId}`) ?? [];
      out.push(...list);
    }
    return out;
  }

  async listRoles(tenantId: string): Promise<RoleRecord[]> {
    return [...this.roles.values()]
      .filter((r) => r.tenantId === tenantId)
      .map((r) => ({
        ...r,
        grants: this.roleGrants.get(`${tenantId}:${r.roleId}`) ?? [],
      }));
  }

  async findRoleById(
    tenantId: string,
    roleId: string,
  ): Promise<RoleRecord | null> {
    const role = this.roles.get(roleId);
    if (!role || role.tenantId !== tenantId) {
      return null;
    }
    return {
      ...role,
      grants: this.roleGrants.get(`${tenantId}:${roleId}`) ?? [],
    };
  }

  async createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
  ): Promise<RoleRecord> {
    const roleId = randomUUID();
    const grants: RoleGrantRecord[] = permissionStrings.map((raw, idx) => {
      const isDeny = raw.startsWith('!');
      return {
        grantId: randomUUID(),
        tenantId,
        roleId,
        effect: isDeny ? 'DENY' : 'ALLOW',
        permissionTarget: isDeny ? raw.slice(1) : raw,
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: idx + 1,
      };
    });
    if (grants.length > 0) {
      this.roleGrants.set(`${tenantId}:${roleId}`, grants);
    }
    const role: RoleRecord = {
      roleId,
      tenantId,
      roleName,
      permissionStrings,
      roleVersion: 1,
      isSystemDefault: false,
      grants,
    };
    this.roles.set(role.roleId, role);
    return role;
  }

  async replaceRoleGrants(
    tenantId: string,
    roleId: string,
    grants: RoleGrantInput[],
  ): Promise<RoleGrantRecord[]> {
    const records: RoleGrantRecord[] = grants.map((g, idx) => ({
      grantId: randomUUID(),
      tenantId,
      roleId,
      effect: g.effect,
      permissionTarget: g.permissionTarget,
      scopeTier: g.scopeTier,
      conditionsJson: g.conditionsJson ?? null,
      version: idx + 1,
    }));
    this.roleGrants.set(`${tenantId}:${roleId}`, records);
    const existingRole = this.roles.get(roleId);
    if (existingRole && existingRole.tenantId === tenantId) {
      existingRole.permissionStrings = grants.map((g) =>
        g.effect === 'DENY' ? `!${g.permissionTarget}` : g.permissionTarget,
      );
    }
    return records;
  }

  async savePermissionDenial(input: PermissionDenialInput): Promise<void> {
    this.permissionDenials.push(input);
  }

  async logSecurityEvent(input: SecurityEventInput): Promise<void> {
    this.securityEvents.push(input);
  }

  async getTenantRoleVersion(_tenantId: string): Promise<number> {
    return this.roleVersion;
  }

  async incrementTenantRoleVersion(_tenantId: string): Promise<number> {
    this.roleVersion += 1;
    return this.roleVersion;
  }

  async listBreakGlassLeases(tenantId: string): Promise<BreakGlassLeaseRecord[]> {
    return [...this.leases.values()].filter((l) => l.tenantId === tenantId);
  }

  async findBreakGlassLeaseById(
    tenantId: string,
    leaseId: string,
  ): Promise<BreakGlassLeaseRecord | null> {
    const lease = this.leases.get(leaseId);
    return lease && lease.tenantId === tenantId ? lease : null;
  }

  async findActiveBreakGlassLeasesForUser(
    tenantId: string,
    userId: string,
    at: Date = new Date(),
  ): Promise<BreakGlassLeaseRecord[]> {
    return [...this.leases.values()].filter(
      (lease) =>
        lease.tenantId === tenantId &&
        lease.status === 'APPROVED' &&
        lease.requesterUserId === userId &&
        lease.expiresAt.getTime() > at.getTime(),
    );
  }

  async createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    const record: BreakGlassLeaseRecord = {
      leaseId: randomUUID(),
      ...input,
      createdAt: new Date(),
    };
    this.leases.set(record.leaseId, record);
    return record;
  }

  async approveBreakGlassLease(
    tenantId: string,
    leaseId: string,
    approverUserId: string,
    expiresAt?: Date,
  ): Promise<BreakGlassLeaseRecord> {
    const existing = await this.findBreakGlassLeaseById(tenantId, leaseId);
    if (!existing) {
      throw new Error('Lease not found');
    }
    const updated: BreakGlassLeaseRecord = {
      ...existing,
      approverUserId,
      status: 'APPROVED',
      expiresAt:
        expiresAt ?? new Date(Date.now() + existing.ttlMinutes * 60_000),
    };
    this.leases.set(leaseId, updated);
    this.securityEvents.push({
      tenantId,
      actorUserId: approverUserId,
      action: 'EMERGENCY_JIT_APPROVED',
      entityType: 'BREAK_GLASS_LEASE',
      entityId: leaseId,
      summaryEn: 'Break-glass lease approved',
      details: { leaseId, approverUserId },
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
      throw new Error('Lease not found');
    }
    const now = new Date();
    const updated: BreakGlassLeaseRecord = {
      ...existing,
      revokedByUserId: actorUserId,
      revokedAt: now,
      status: 'REVOKED',
      expiresAt: now,
    };
    this.leases.set(leaseId, updated);
    this.securityEvents.push({
      tenantId,
      actorUserId,
      action: 'EMERGENCY_JIT_REVOKED',
      entityType: 'BREAK_GLASS_LEASE',
      entityId: leaseId,
      summaryEn: 'Break-glass lease revoked',
      details: { leaseId, actorUserId, reason: reason ?? null },
    });
    return updated;
  }

  async listUserMemberships(userId: string): Promise<UserMembershipSummary[]> {
    return this.memberships.get(userId) ?? [];
  }

  async findUserAccountByEmail(
    email: string,
  ): Promise<UserAccountRecord | null> {
    for (const user of this.users.values()) {
      if (user.email === email.trim().toLowerCase()) {
        return user;
      }
    }
    return null;
  }

  async findUserAccountById(userId: string): Promise<UserAccountRecord | null> {
    return this.users.get(userId) ?? null;
  }

  async incrementUserTokenVersion(userId: string): Promise<number> {
    const user = this.users.get(userId);
    if (!user) return 0;
    user.tokenVersion += 1;
    return user.tokenVersion;
  }

  async recordFailedLoginAttempt(
    userId: string,
    failedLoginAttempts: number,
    lockedUntil: Date | null,
  ): Promise<void> {
    const user = this.users.get(userId);
    if (user) {
      user.failedLoginAttempts = failedLoginAttempts;
      user.lockedUntil = lockedUntil;
    }
  }

  async resetFailedLoginAttempts(userId: string): Promise<void> {
    const user = this.users.get(userId);
    if (user) {
      user.failedLoginAttempts = 0;
      user.lockedUntil = null;
    }
  }

  async updateUserTotpSecret(
    userId: string,
    totpSecretEnc: string | null,
    mfaEnabled: boolean,
  ): Promise<void> {
    const user = this.users.get(userId);
    if (user) {
      user.totpSecretEnc = totpSecretEnc;
      user.mfaEnabled = mfaEnabled;
    }
  }

  async updateUserWebAuthnCredentials(
    userId: string,
    credentialsJson: unknown,
    signCount: bigint,
  ): Promise<void> {
    const user = this.users.get(userId);
    if (user) {
      user.webauthnCredentialsJson = credentialsJson;
      user.passkeySignCount = signCount;
    }
  }

  async updateUserPasswordHash(
    userId: string,
    passwordHash: string,
  ): Promise<void> {
    const user = this.users.get(userId);
    if (user) {
      user.passwordHash = passwordHash;
      user.tokenVersion += 1;
    }
  }

  async createUserSession(
    input: CreateUserSessionInput,
  ): Promise<UserSessionRecord> {
    const session: UserSessionRecord = {
      sessionId: input.sessionId ?? randomUUID(),
      userId: input.userId,
      familyId: input.familyId ?? null,
      activeTenantId: input.activeTenantId,
      refreshTokenHash: input.refreshTokenHash,
      tokenVersion: input.tokenVersion,
      userAgent: input.userAgent,
      ipAddress: input.ipAddress,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: new Date(),
    };
    this.sessions.set(session.sessionId, session);
    return session;
  }

  async findSessionById(sessionId: string): Promise<UserSessionRecord | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async findActiveSessionById(
    sessionId: string,
  ): Promise<UserSessionRecord | null> {
    const session = this.sessions.get(sessionId);
    if (!session || session.revokedAt !== null) {
      return null;
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return session;
  }

  async updateSessionActiveTenant(
    sessionId: string,
    activeTenantId: string,
  ): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session && session.revokedAt === null) {
      session.activeTenantId = activeTenantId;
    }
  }

  async revokeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session && session.revokedAt === null) {
      session.revokedAt = new Date();
    }
  }

  async atomicRevokeSessionForRefresh(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session || session.revokedAt !== null) {
      return false;
    }
    session.revokedAt = new Date();
    return true;
  }

  async findActorEmployeeContext(
    tenantId: string,
    userId: string,
  ): Promise<ActorEmployeeContext | null> {
    return this.employeeContexts.get(`${tenantId}:${userId}`) ?? null;
  }

  async enqueueTelegramOtp(input: {
    tenantId: string;
    chatId: string;
    otp: string;
    dedupeKey: string;
    expiresInSeconds: number;
  }): Promise<{ outboxId: string }> {
    const outboxId = randomUUID();
    this.otpOutbox.push({ outboxId, ...input });
    return { outboxId };
  }

  async revokeSessionFamily(
    userId: string,
    familyId?: string | null,
  ): Promise<string[]> {
    const revokedIds: string[] = [];
    for (const session of this.sessions.values()) {
      if (
        session.userId === userId &&
        session.revokedAt === null &&
        (!familyId || session.familyId === familyId)
      ) {
        session.revokedAt = new Date();
        revokedIds.push(session.sessionId);
      }
    }
    return revokedIds;
  }

  async saveEphemeralEntry(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<void> {
    this.ephemeral.set(key, {
      value,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }

  async getEphemeralEntry(key: string): Promise<EphemeralEntrySnapshot | null> {
    const entry = this.ephemeral.get(key);
    if (!entry) {
      return null;
    }
    const remainingMs = entry.expiresAtMs - Date.now();
    if (remainingMs <= 0) {
      this.ephemeral.delete(key);
      return null;
    }
    return {
      value: entry.value,
      remainingTtlSeconds: Math.max(1, Math.ceil(remainingMs / 1000)),
    };
  }

  async deleteEphemeralEntry(key: string): Promise<void> {
    this.ephemeral.delete(key);
  }

  async consumeEphemeralEntry(key: string): Promise<string | null> {
    const entry = this.ephemeral.get(key);
    this.ephemeral.delete(key);
    if (!entry || entry.expiresAtMs <= Date.now()) {
      return null;
    }
    return entry.value;
  }
}

function makeHttpContext(request: Record<string, unknown>): ExecutionContext {
  return {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

describe('AuthIamService & Security Guards', { timeout: 30_000 }, () => {
  let repo: InMemoryAuthRbacRepository;
  let leanAuthRtr: LeanNestAuthRtrService;
  let webAuthn: WebAuthnPasskeyService;
  let dynamicRbac: DynamicRbacEngineService;
  let breakGlass: BreakGlassJitService;
  let fieldEncryption: FieldEncryptionService;
  let notificationsQueue: NotificationsQueueLike & {
    jobs: Array<{
      name: string;
      data: { tenantId: string; outboxId?: string; batchSize?: number };
      opts?: Record<string, unknown>;
    }>;
  };
  let service: AuthIamService;

  const userPassword = 'StrongPassword123!';
  const tenantA = '00000000-0000-0000-0000-0000000000a1';
  const tenantB = '00000000-0000-0000-0000-0000000000b2';
  let sharedPrivB64 = '';
  let sharedPubB64 = '';
  let prehashedUserPassword = '';
  let seededUser: UserAccountRecord;

  beforeAll(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    sharedPrivB64 = Buffer.from(privateKey).toString('base64');
    sharedPubB64 = Buffer.from(publicKey).toString('base64');
    process.env.NODE_ENV = 'test';
    process.env.JWT_PRIVATE_KEY_PEM = sharedPrivB64;
    process.env.JWT_PUBLIC_KEY_PEM = sharedPubB64;
    const bootstrapRtr = new LeanNestAuthRtrService();
    prehashedUserPassword = await bootstrapRtr.hashPassword(userPassword);
  });

  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.JWT_PRIVATE_KEY_PEM = sharedPrivB64;
    process.env.JWT_PUBLIC_KEY_PEM = sharedPubB64;
    process.env.PII_ENCRYPTION_KEY =
      '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.TELEGRAM_BOT_SECRET_KEY =
      'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

    repo = new InMemoryAuthRbacRepository();
    leanAuthRtr = new LeanNestAuthRtrService();
    webAuthn = new WebAuthnPasskeyService(repo);
    dynamicRbac = new DynamicRbacEngineService(repo, new RulePipelineRunner());
    breakGlass = new BreakGlassJitService(repo);
    fieldEncryption = new FieldEncryptionService();
    notificationsQueue = {
      jobs: [],
      async add(name, data, opts) {
        this.jobs.push({ name, data, opts });
        return { id: opts?.jobId ?? randomUUID() };
      },
    };
    service = new AuthIamService(
      repo,
      leanAuthRtr,
      webAuthn,
      dynamicRbac,
      breakGlass,
      fieldEncryption,
      notificationsQueue,
    );

    seededUser = {
      userId: randomUUID(),
      email: 'owner@jl-enterprise.local',
      passwordHash: prehashedUserPassword,
      tokenVersion: 1,
      mfaEnabled: false,
      totpSecretEnc: null,
      webauthnCredentialsJson: [],
      passkeySignCount: 0n,
      telegramChatId: '123456789',
      failedLoginAttempts: 0,
      lockedUntil: null,
      isSystemPrincipal: false,
      status: 'ACTIVE',
    };
    repo.users.set(seededUser.userId, seededUser);
    repo.memberships.set(seededUser.userId, [
      {
        membershipId: randomUUID(),
        tenantId: tenantA,
        companyName: 'JL Enterprise',
        khmerName: 'សិប្បកម្ម ជេអិល',
        domainSlug: 'jl-enterprise',
        isDefault: true,
        status: 'ACTIVE',
      },
      {
        membershipId: randomUUID(),
        tenantId: tenantB,
        companyName: 'JL Subsidiary',
        khmerName: null,
        domainSlug: 'jl-sub',
        isDefault: false,
        status: 'ACTIVE',
      },
    ]);
  });

  it('hashes and verifies passwords using Argon2id', async () => {
    const hash = await leanAuthRtr.hashPassword('SecretPass!');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await leanAuthRtr.verifyPassword('SecretPass!', hash)).toBe(true);
    expect(await leanAuthRtr.verifyPassword('WrongPass!', hash)).toBe(false);
    expect(
      await leanAuthRtr.verifyPassword('SecretPass!', 'scrypt$bad$hash'),
    ).toBe(false);
  });

  it('signs and verifies RS256 tokens and rejects tampered or expired tokens', async () => {
    expect(leanAuthRtr.getTokenPolicy().algorithm).toBe('RS256');
    const token = await leanAuthRtr.signToken(
      {
        sub: seededUser.userId,
        sid: 'sid-1',
        typ: 'access',
        tv: 1,
        tid: tenantA,
      },
      60,
    );
    const header = JSON.parse(
      Buffer.from(token.split('.')[0], 'base64url').toString('utf8'),
    ) as { alg: string };
    expect(header.alg).toBe('RS256');

    const verified = await leanAuthRtr.verifyToken(token);
    expect(verified?.sub).toBe(seededUser.userId);
    expect(verified?.tid).toBe(tenantA);

    const parts = token.split('.');
    const sigChars = parts[2].split('');
    sigChars[10] = sigChars[10] === 'A' ? 'B' : 'A';
    const tampered = `${parts[0]}.${parts[1]}.${sigChars.join('')}`;
    expect(await leanAuthRtr.verifyToken(tampered)).toBeNull();

    const expired = await leanAuthRtr.signToken(
      { sub: seededUser.userId, sid: 'sid-1', typ: 'access', tv: 1 },
      -10,
    );
    expect(await leanAuthRtr.verifyToken(expired)).toBeNull();
  });

  it('fails fast in production if RS256 PEM env vars are missing', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevPriv = process.env.JWT_PRIVATE_KEY_PEM;
    const prevPub = process.env.JWT_PUBLIC_KEY_PEM;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.JWT_PRIVATE_KEY_PEM;
      delete process.env.JWT_PUBLIC_KEY_PEM;
      expect(() => new LeanNestAuthRtrService()).toThrow(/JWT_PRIVATE_KEY_PEM/);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.JWT_PRIVATE_KEY_PEM = prevPriv;
      process.env.JWT_PUBLIC_KEY_PEM = prevPub;
    }
  });

  it('populates UserSession.familyId on login, preserves it across RTR rotations, and isolates RTR reuse revocation to that session family', async () => {
    // Device A login -> Family A
    const deviceA1 = await service.login(
      'OWNER@JL-ENTERPRISE.LOCAL',
      userPassword,
      { userAgent: 'Laptop Chrome', ipAddress: '127.0.0.1' },
    );
    // Device B login -> Independent Family B
    const deviceB1 = await service.login(seededUser.email, userPassword, {
      userAgent: 'Mobile Safari',
      ipAddress: '127.0.0.2',
    });

    const sessionA1 = repo.sessions.get(deviceA1.sessionId);
    const sessionB1 = repo.sessions.get(deviceB1.sessionId);
    expect(sessionA1?.familyId).toBeTruthy();
    expect(sessionB1?.familyId).toBeTruthy();
    expect(sessionA1?.familyId).not.toBe(sessionB1?.familyId);

    // Rotate Device A -> carries exact same familyId
    const deviceA2 = await service.refresh(deviceA1.refreshToken);
    expect(deviceA2.sessionId).not.toBe(deviceA1.sessionId);
    const sessionA2 = repo.sessions.get(deviceA2.sessionId);
    expect(sessionA2?.familyId).toBe(sessionA1?.familyId);
    expect(repo.sessions.get(deviceA1.sessionId)?.revokedAt).not.toBeNull();
    expect(sessionA2?.revokedAt).toBeNull();

    // Replay Device A's already-rotated refresh token -> RTR reuse attack on Family A!
    await expect(service.refresh(deviceA1.refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );

    // Family A is completely revoked (and marked revoked in fast session cache) + WORM logged
    expect(repo.sessions.get(deviceA2.sessionId)?.revokedAt).not.toBeNull();
    expect(await service.isSessionActive(deviceA2.sessionId)).toBe(false);
    expect(
      repo.securityEvents.some(
        (e) =>
          e.action === 'RTR_REUSE_DETECTED' &&
          e.details.familyId === sessionA1?.familyId,
      ),
    ).toBe(true);

    // Device B's independent session family remains active and unaffected!
    expect(repo.sessions.get(deviceB1.sessionId)?.revokedAt).toBeNull();
    expect(await service.isSessionActive(deviceB1.sessionId)).toBe(true);
    const deviceB2 = await service.refresh(deviceB1.refreshToken);
    expect(repo.sessions.get(deviceB2.sessionId)?.familyId).toBe(
      sessionB1?.familyId,
    );
  });

  it('enforces per-account exponential lockout (15m after 5 failures, 30m on 6th) across password & TOTP and resets on valid login', async () => {
    // Stub Argon2id CPU loop after dedicated Argon2id test so 15 consecutive lockout probes run deterministically in <20ms
    vi.spyOn(leanAuthRtr, 'verifyPassword').mockImplementation(
      async (candidate, storedHash) =>
        storedHash === prehashedUserPassword && candidate === userPassword,
    );

    // 4 consecutive wrong passwords -> not locked yet
    for (let i = 1; i < MAX_FAILED_LOGIN_ATTEMPTS; i += 1) {
      await expect(
        service.login(seededUser.email, 'WrongPassword!'),
      ).rejects.toThrow(UnauthorizedException);
      expect(seededUser.failedLoginAttempts).toBe(i);
      expect(seededUser.lockedUntil).toBeNull();
    }

    // 5th consecutive wrong password -> locks account for 15 minutes
    const beforeFifthMs = Date.now();
    await expect(
      service.login(seededUser.email, 'WrongPassword!'),
    ).rejects.toThrow(UnauthorizedException);

    expect(seededUser.failedLoginAttempts).toBe(5);
    expect(seededUser.lockedUntil).not.toBeNull();
    const lockDurationMin =
      ((seededUser.lockedUntil?.getTime() ?? 0) - beforeFifthMs) / 60_000;
    expect(lockDurationMin).toBeGreaterThanOrEqual(BASE_LOCKOUT_MINUTES - 0.5);
    expect(lockDurationMin).toBeLessThanOrEqual(BASE_LOCKOUT_MINUTES + 0.5);
    expect(
      repo.securityEvents.some((e) => e.action === 'ACCOUNT_LOCKED'),
    ).toBe(true);

    // Even the CORRECT password must be rejected while lockedUntil > now!
    await expect(
      service.login(seededUser.email, userPassword),
    ).rejects.toThrow(/temporarily locked/);

    // Simulate lock window expiring, followed by a 6th consecutive failure -> exponential 30m lock!
    seededUser.lockedUntil = new Date(Date.now() - 1000);
    const beforeSixthMs = Date.now();
    await expect(
      service.login(seededUser.email, 'WrongPasswordAgain!'),
    ).rejects.toThrow(UnauthorizedException);
    expect(seededUser.failedLoginAttempts).toBe(6);
    const secondLockDurationMin =
      ((seededUser.lockedUntil?.getTime() ?? 0) - beforeSixthMs) / 60_000;
    expect(secondLockDurationMin).toBeGreaterThanOrEqual(29.5);
    expect(secondLockDurationMin).toBeLessThanOrEqual(30.5);

    // Simulate lock expiry, followed by a VALID login -> resets failedLoginAttempts to 0!
    seededUser.lockedUntil = new Date(Date.now() - 1000);
    const session = await service.login(seededUser.email, userPassword);
    expect(session.user.email).toBe(seededUser.email);
    expect(seededUser.failedLoginAttempts).toBe(0);
    expect(seededUser.lockedUntil).toBeNull();

    // Enable MFA and verify TOTP failures also trigger lockout at 5 consecutive failures
    const setup = await service.setupTotp(seededUser.userId, userPassword);
    const enableCode = authenticator.generate(setup.secret);
    await service.verifyAndEnableTotp(seededUser.userId, enableCode);

    for (let i = 1; i <= MAX_FAILED_LOGIN_ATTEMPTS; i += 1) {
      await expect(
        service.login(seededUser.email, userPassword, {}, '000000'),
      ).rejects.toThrow(UnauthorizedException);
    }
    expect(seededUser.failedLoginAttempts).toBe(5);
    expect(seededUser.lockedUntil).not.toBeNull();
  });

  it('switches tenant only for active memberships and preserves session familyId', async () => {
    const login = await service.login(seededUser.email, userPassword);
    const loginFamilyId = repo.sessions.get(login.sessionId)?.familyId;
    const switched = await service.switchTenant(
      seededUser.userId,
      login.sessionId,
      tenantB,
    );
    expect(switched.activeTenantId).toBe(tenantB);
    expect(repo.sessions.get(switched.sessionId)?.familyId).toBe(loginFamilyId);

    const claims = await leanAuthRtr.verifyToken(switched.accessToken);
    expect(claims?.tid).toBe(tenantB);

    const unauthorizedTenant = '00000000-0000-0000-0000-0000000000ff';
    await expect(
      service.switchTenant(
        seededUser.userId,
        switched.sessionId,
        unauthorizedTenant,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('enforces CSRF header match and origin check (including trailing-slash origins) on cookie-authenticated mutations', () => {
    process.env.ALLOWED_ORIGINS = 'https://app.nexhr.local/';
    const reflector = new Reflector();
    const guard = new CsrfGuard(reflector, leanAuthRtr);

    expect(
      leanAuthRtr.validateCsrfOrigin({
        origin: 'https://app.nexhr.local',
        allowedOrigins: ['https://app.nexhr.local/'],
      }),
    ).toBe(true);

    // Missing CSRF header -> rejected
    expect(() =>
      guard.canActivate(
        makeHttpContext({
          method: 'POST',
          cookies: { nexhr_access: 'tok', nexhr_csrf: 'abc123' },
          headers: { origin: 'https://app.nexhr.local' },
        }),
      ),
    ).toThrow(ForbiddenException);

    // Bad origin -> rejected
    expect(() =>
      guard.canActivate(
        makeHttpContext({
          method: 'POST',
          cookies: { nexhr_access: 'tok', nexhr_csrf: 'abc123' },
          headers: {
            'x-csrf-token': 'abc123',
            origin: 'https://evil.example',
          },
        }),
      ),
    ).toThrow(ForbiddenException);

    // Valid CSRF token + origin -> allowed
    expect(
      guard.canActivate(
        makeHttpContext({
          method: 'POST',
          cookies: { nexhr_access: 'tok', nexhr_csrf: 'abc123' },
          headers: {
            'x-csrf-token': 'abc123',
            origin: 'https://app.nexhr.local',
          },
        }),
      ),
    ).toBe(true);
  });

  it('sets up, verifies, and disables TOTP MFA with step-up password + TOTP verification and WORM audit', async () => {
    // Rejects wrong step-up password on setup
    await expect(
      service.setupTotp(seededUser.userId, 'WrongCurrentPass!'),
    ).rejects.toThrow(UnauthorizedException);

    const setup = await service.setupTotp(seededUser.userId, userPassword);
    expect(setup.secret.length).toBeGreaterThan(10);
    expect(setup.otpauthUrl).toContain('otpauth://totp/');

    const validCode = authenticator.generate(setup.secret);
    const verified = await service.verifyAndEnableTotp(
      seededUser.userId,
      validCode,
    );
    expect(verified.enabled).toBe(true);
    expect(repo.users.get(seededUser.userId)?.mfaEnabled).toBe(true);

    // Re-running totp/setup while MFA is already enabled must be rejected
    await expect(service.setupTotp(seededUser.userId)).rejects.toThrow(
      ForbiddenException,
    );

    // Clear replay cache for test so we can generate a fresh step-up disable check cleanly
    (service as unknown as { usedTotpCodes: Map<string, number> }).usedTotpCodes.clear();
    const disableCode = authenticator.generate(setup.secret);

    // Wrong password on disable -> rejected
    await expect(
      service.disableTotp(
        seededUser.userId,
        'WrongPass!',
        disableCode,
        tenantA,
      ),
    ).rejects.toThrow(UnauthorizedException);
    expect(repo.users.get(seededUser.userId)?.mfaEnabled).toBe(true);

    // Valid step-up password + valid TOTP code -> disables MFA, clears secret, logs WORM audit
    const disabled = await service.disableTotp(
      seededUser.userId,
      userPassword,
      disableCode,
      tenantA,
    );
    expect(disabled).toEqual({ ok: true, enabled: false });
    expect(repo.users.get(seededUser.userId)?.mfaEnabled).toBe(false);
    expect(repo.users.get(seededUser.userId)?.totpSecretEnc).toBeNull();
    expect(
      repo.securityEvents.some((e) => e.action === 'TOTP_MFA_DISABLED'),
    ).toBe(true);
  });

  it('protects Telegram password reset OTP from single-request DoS (bounded <= 5 attempts) and dispatches onto NOTIFICATIONS_QUEUE', async () => {
    const res = await service.requestTelegramPasswordReset(seededUser.email);
    expect(res.ok).toBe(true);
    expect(repo.otpOutbox).toHaveLength(1);
    const realOtp = repo.otpOutbox[0].otp;

    // Verified BullMQ NOTIFICATIONS_QUEUE dispatch
    expect(notificationsQueue.jobs).toHaveLength(1);
    expect(notificationsQueue.jobs[0].name).toBe('telegram-password-reset-otp');
    expect(notificationsQueue.jobs[0].data).toEqual({
      tenantId: tenantA,
      outboxId: repo.otpOutbox[0].outboxId,
      batchSize: 1,
    });

    // Attacker sends 4 bogus confirm requests -> OTP MUST survive!
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expect(
        service.confirmTelegramPasswordReset(
          seededUser.email,
          '000000',
          'AttackerPass123!',
        ),
      ).rejects.toThrow(UnauthorizedException);
    }

    // Victim submits real OTP on 5th attempt -> SUCCEEDS!
    const newPass = 'VictimResetPass456!';
    const confirmed = await service.confirmTelegramPasswordReset(
      seededUser.email,
      realOtp,
      newPass,
    );
    expect(confirmed.ok).toBe(true);

    // Login with new password succeeds
    const session = await service.login(seededUser.email, newPass);
    expect(session.user.userId).toBe(seededUser.userId);

    // Request a second OTP and fail 5 times -> 5th failure invalidates the OTP!
    await service.requestTelegramPasswordReset(seededUser.email);
    const secondOtp = repo.otpOutbox[1].otp;
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(
        service.confirmTelegramPasswordReset(
          seededUser.email,
          '999999',
          'BruteForcePass123!',
        ),
      ).rejects.toThrow(UnauthorizedException);
    }

    // Even the real 2nd OTP is now rejected on attempt 6
    await expect(
      service.confirmTelegramPasswordReset(
        seededUser.email,
        secondOtp,
        'LateValidOtpPass123!',
      ),
    ).rejects.toThrow(/missing or expired/);
  });

  it('prevents email enumeration on WebAuthn login/options and supports scoped WebAuthn credential list & delete', async () => {
    // Unknown email returns valid 200 options with deterministic HMAC descriptor instead of 401!
    const unknownOpts1 = await service.createWebAuthnLoginOptions(
      'nonexistent@jl-enterprise.local',
    );
    const unknownOpts2 = await service.createWebAuthnLoginOptions(
      'nonexistent@jl-enterprise.local',
    );
    expect(typeof unknownOpts1.challenge).toBe('string');
    expect(unknownOpts1.allowCredentials).toHaveLength(1);
    // Deterministic across repeated probes for the same email
    expect(unknownOpts1.allowCredentials?.[0]?.id).toBe(
      unknownOpts2.allowCredentials?.[0]?.id,
    );

    // Seed two passkeys on seededUser and one on anotherUser
    const otherUserId = randomUUID();
    repo.users.set(otherUserId, {
      ...seededUser,
      userId: otherUserId,
      email: 'other@jl-enterprise.local',
      webauthnCredentialsJson: [
        {
          id: 'other-user-cred',
          publicKeyB64: 'cHVibGljLWtleS1vdGhlcg',
          counter: 1,
          deviceName: 'Other User Key',
          transports: ['usb'],
          createdAt: '2026-12-20T00:00:00.000Z',
          lastUsedAt: null,
        },
      ],
    });

    await repo.updateUserWebAuthnCredentials(
      seededUser.userId,
      [
        {
          id: 'cred-macbook-1',
          publicKeyB64: 'c2VjcmV0LXB1YmxpYy1rZXktYnl0ZXM',
          counter: 4,
          deviceName: 'MacBook Pro Touch ID',
          transports: ['internal', 'hybrid'],
          createdAt: '2026-12-21T08:00:00.000Z',
          lastUsedAt: '2026-12-24T01:00:00.000Z',
        },
        {
          id: 'cred-yubikey-2',
          publicKeyB64: 'YW5vdGhlci1wdWJsaWMta2V5',
          counter: 12,
          deviceName: 'YubiKey 5C NFC',
          transports: ['usb', 'nfc'],
          createdAt: '2026-12-22T09:00:00.000Z',
          lastUsedAt: null,
        },
      ],
      12n,
    );

    const list = await service.listWebAuthnCredentials(seededUser.userId);
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({
      credentialId: 'cred-macbook-1',
      deviceName: 'MacBook Pro Touch ID',
      transports: ['internal', 'hybrid'],
      createdAt: '2026-12-21T08:00:00.000Z',
      lastUsedAt: '2026-12-24T01:00:00.000Z',
    });
    expect('publicKeyB64' in list[0]).toBe(false);

    // Cross-user credential deletion attempt -> 404 NotFoundException (other user's passkey untouched!)
    await expect(
      service.deleteWebAuthnCredential(
        seededUser.userId,
        'other-user-cred',
        tenantA,
      ),
    ).rejects.toThrow(NotFoundException);
    expect(await service.listWebAuthnCredentials(otherUserId)).toHaveLength(1);

    // Own credential deletion -> succeeds & logs WORM audit
    const deleted = await service.deleteWebAuthnCredential(
      seededUser.userId,
      'cred-macbook-1',
      tenantA,
    );
    expect(deleted).toEqual({ ok: true });
    const remaining = await service.listWebAuthnCredentials(seededUser.userId);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].credentialId).toBe('cred-yubikey-2');
    expect(
      repo.securityEvents.some(
        (e) =>
          e.action === 'PASSKEY_REVOKED' && e.entityId === 'cred-macbook-1',
      ),
    ).toBe(true);
  });

  it('returns full RoleGrantResponseDto[] on listRoles, protects immutable OWNER grants, and enforces PRM-13 caller subset rules', async () => {
    const ownerRoleId = randomUUID();
    const hrRoleId = randomUUID();
    const customRoleId = randomUUID();

    repo.roles.set(ownerRoleId, {
      roleId: ownerRoleId,
      tenantId: tenantA,
      roleName: 'OWNER',
      permissionStrings: ['*:*'],
      roleVersion: 1,
      isSystemDefault: true,
    });
    repo.roleGrants.set(`${tenantA}:${ownerRoleId}`, [
      {
        grantId: randomUUID(),
        tenantId: tenantA,
        roleId: ownerRoleId,
        effect: 'ALLOW',
        permissionTarget: '*:*',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 1,
      },
    ]);

    repo.roles.set(hrRoleId, {
      roleId: hrRoleId,
      tenantId: tenantA,
      roleName: 'HR_DELEGATE',
      permissionStrings: [
        'core-hr:employees:read',
        'payroll:*',
        '!payroll:cycles:approve',
      ],
      roleVersion: 1,
      isSystemDefault: false,
    });
    repo.roleGrants.set(`${tenantA}:${hrRoleId}`, [
      {
        grantId: randomUUID(),
        tenantId: tenantA,
        roleId: hrRoleId,
        effect: 'ALLOW',
        permissionTarget: 'core-hr:employees:read',
        scopeTier: 'BRANCH',
        conditionsJson: { hourUtc: { gte: 8, lte: 17 } },
        version: 1,
      },
      {
        grantId: randomUUID(),
        tenantId: tenantA,
        roleId: hrRoleId,
        effect: 'ALLOW',
        permissionTarget: 'payroll:*',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 2,
      },
      {
        grantId: randomUUID(),
        tenantId: tenantA,
        roleId: hrRoleId,
        effect: 'DENY',
        permissionTarget: 'payroll:cycles:approve',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 3,
      },
    ]);

    repo.roles.set(customRoleId, {
      roleId: customRoleId,
      tenantId: tenantA,
      roleName: 'TEAM_SUPERVISOR',
      permissionStrings: [],
      roleVersion: 1,
      isSystemDefault: false,
    });

    // 1. listRoles includes full grants with scopeTier & conditionsJson
    const listed = await service.listRoles(tenantA);
    const listedHr = listed.find((r) => r.roleId === hrRoleId);
    expect(listedHr?.grants).toHaveLength(3);
    expect(listedHr?.grants[0].scopeTier).toBe('BRANCH');
    expect(listedHr?.grants[0].conditionsJson).toEqual({
      hourUtc: { gte: 8, lte: 17 },
    });

    // 2. Even OWNER cannot mutate system-default OWNER role grants!
    repo.userRoles.set(`${tenantA}:${seededUser.userId}`, [
      {
        userRoleId: randomUUID(),
        tenantId: tenantA,
        membershipId: randomUUID(),
        roleId: ownerRoleId,
        roleName: 'OWNER',
        roleVersion: 1,
        isSystemDefault: true,
        permissionStrings: ['*:*'],
        assignedAt: new Date(),
      },
    ]);
    await expect(
      service.replaceRoleGrants(
        tenantA,
        ownerRoleId,
        [
          {
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'SELF',
          },
        ],
        seededUser.userId,
      ),
    ).rejects.toThrow(ForbiddenException);

    // 3. PRM-13 checks for non-OWNER caller (`hrUserId` holding `HR_DELEGATE`)
    const hrUserId = randomUUID();
    repo.userRoles.set(`${tenantA}:${hrUserId}`, [
      {
        userRoleId: randomUUID(),
        tenantId: tenantA,
        membershipId: randomUUID(),
        roleId: hrRoleId,
        roleName: 'HR_DELEGATE',
        roleVersion: 1,
        permissionStrings: [],
        assignedAt: new Date(),
      },
    ]);

    // 3a. Non-OWNER cannot grant `*:*`
    await expect(
      service.replaceRoleGrants(
        tenantA,
        customRoleId,
        [{ effect: 'ALLOW', permissionTarget: '*:*', scopeTier: 'TENANT' }],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // 3b. Non-OWNER cannot escalate BRANCH -> TENANT, drop caller ABAC conditions, or supply non-allowlisted condition keys
    await expect(
      service.replaceRoleGrants(
        tenantA,
        customRoleId,
        [
          {
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'BRANCH',
            conditionsJson: { businessHoursOnly: true },
          },
        ],
        hrUserId,
      ),
    ).rejects.toThrow(/INVALID_CONDITION_RULE/);

    await expect(
      service.replaceRoleGrants(
        tenantA,
        customRoleId,
        [
          {
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'TENANT',
            conditionsJson: { hourUtc: { gte: 8, lte: 17 } },
          },
        ],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    await expect(
      service.replaceRoleGrants(
        tenantA,
        customRoleId,
        [
          {
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'BRANCH',
            conditionsJson: null,
          },
        ],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // 3c. Non-OWNER cannot grant explicitly denied target (`payroll:cycles:approve`) or wildcard spanning it without carrying the DENY
    await expect(
      service.replaceRoleGrants(
        tenantA,
        customRoleId,
        [
          {
            effect: 'ALLOW',
            permissionTarget: 'payroll:cycles:approve',
            scopeTier: 'TENANT',
          },
        ],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    await expect(
      service.replaceRoleGrants(
        tenantA,
        customRoleId,
        [
          {
            effect: 'ALLOW',
            permissionTarget: 'payroll:*',
            scopeTier: 'TENANT',
          },
        ],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // 3d. Non-OWNER holding only `payroll:*` wildcard cannot mint explicit Sensitive `payroll:exports:read`
    await expect(
      service.replaceRoleGrants(
        tenantA,
        customRoleId,
        [
          {
            effect: 'ALLOW',
            permissionTarget: 'payroll:exports:read',
            scopeTier: 'TENANT',
          },
        ],
        hrUserId,
      ),
    ).rejects.toThrow(/PRM-13/);

    // 3e. Non-OWNER CAN grant a valid subset (`SELF` <= `BRANCH` with matching conditions + non-Sensitive `payroll:cycles:read`)
    const validSubset = await service.replaceRoleGrants(
      tenantA,
      customRoleId,
      [
        {
          effect: 'ALLOW',
          permissionTarget: 'core-hr:employees:read',
          scopeTier: 'SELF',
          conditionsJson: { hourUtc: { gte: 8, lte: 17 } },
        },
        {
          effect: 'ALLOW',
          permissionTarget: 'payroll:cycles:read',
          scopeTier: 'BRANCH',
          conditionsJson: null,
        },
      ],
      hrUserId,
    );
    expect(validSubset).toHaveLength(2);
  });

  it('hardens Break-Glass JIT: forbids wildcards, enforces Step 4 sensitivity, mints approval-time TTL, filters expiry, and supports early revoke', async () => {
    // 1. Forbids wildcard scopes in break-glass requests
    await expect(
      service.requestBreakGlassLease({
        tenantId: tenantA,
        requesterUserId: seededUser.userId,
        reason: 'Attempted wildcard break-glass request',
        ttlMinutes: 60,
        grantedScopes: ['*:*'],
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.requestBreakGlassLease({
        tenantId: tenantA,
        requesterUserId: seededUser.userId,
        reason: 'Attempted namespace wildcard break-glass request',
        ttlMinutes: 60,
        grantedScopes: ['payroll:*'],
      }),
    ).rejects.toThrow(BadRequestException);

    // 2. Request explicit non-wildcard break-glass lease
    const lease = await service.requestBreakGlassLease({
      tenantId: tenantA,
      requesterUserId: seededUser.userId,
      reason: 'Emergency payroll tax rate hotfix before cutoff',
      ttlMinutes: 120,
      grantedScopes: ['payroll:cycles:approve'],
    });
    expect(lease.status).toBe('PENDING_APPROVAL');

    // Simulate aging before approval so we verify expiresAt is minted freshly at approval time!
    const staleRequestExpiry = new Date(Date.now() + 5 * 60_000);
    repo.leases.set(lease.leaseId, { ...lease, expiresAt: staleRequestExpiry });

    // Dual-custody self-approve blocked
    await expect(
      service.approveBreakGlassLease(tenantA, lease.leaseId, seededUser.userId),
    ).rejects.toThrow(ForbiddenException);

    const approverId = randomUUID();
    // Approver without OWNER or payroll:cycles:approve grant is blocked by PRM-13
    await expect(
      service.approveBreakGlassLease(tenantA, lease.leaseId, approverId),
    ).rejects.toThrow(/PRM-13/);

    repo.userRoles.set(`${tenantA}:${approverId}`, [
      {
        userRoleId: randomUUID(),
        tenantId: tenantA,
        membershipId: randomUUID(),
        roleId: randomUUID(),
        roleName: 'OWNER',
        roleVersion: 1,
        isSystemDefault: true,
        permissionStrings: ['*:*'],
        assignedAt: new Date(),
      },
    ]);
    const beforeApproveMs = Date.now();
    const approved = await service.approveBreakGlassLease(
      tenantA,
      lease.leaseId,
      approverId,
    );
    expect(approved.status).toBe('APPROVED');
    expect(approved.approverUserId).toBe(approverId);
    // Freshly minted 120m from approval time (NOT the stale 5m request timestamp!)
    const approvedMinutes =
      (approved.expiresAt.getTime() - beforeApproveMs) / 60_000;
    expect(approvedMinutes).toBeGreaterThanOrEqual(119.5);
    expect(approvedMinutes).toBeLessThanOrEqual(120.5);

    // Re-approving an already APPROVED lease throws ConflictException
    await expect(
      service.approveBreakGlassLease(tenantA, lease.leaseId, approverId),
    ).rejects.toThrow(ConflictException);

    // Approved explicit non-wildcard break-glass lease grants Sensitive target
    const bgEval = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'payroll:cycles:approve',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });
    expect(bgEval.allowed).toBe(true);
    expect(bgEval.decisionCode).toBe('ALLOWED_BREAK_GLASS');

    // 3. Defense-in-depth Step 4: even if a legacy wildcard break-glass lease exists in DB, Sensitive evaluation denies it!
    const legacyWildLeaseId = randomUUID();
    repo.leases.set(legacyWildLeaseId, {
      leaseId: legacyWildLeaseId,
      tenantId: tenantA,
      requesterUserId: seededUser.userId,
      approverUserId: approverId,
      reason: 'Legacy wildcard row',
      ttlMinutes: 60,
      grantedScopes: ['recruitment:*'],
      status: 'APPROVED',
      expiresAt: new Date(Date.now() + 30 * 60_000),
      createdAt: new Date(),
    });
    const wildSensitiveEval = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'recruitment:pii:unmask',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });
    expect(wildSensitiveEval.allowed).toBe(false);
    expect(wildSensitiveEval.decisionCode).toBe('DENIED_SENSITIVE_WILDCARD');

    // 4. Early revocation via revokeBreakGlassLease immediately terminates lease access & logs WORM audit
    const revoked = await service.revokeBreakGlassLease(
      tenantA,
      lease.leaseId,
      approverId,
      'Hotfix completed early',
    );
    expect(revoked.status).toBe('REVOKED');
    expect(revoked.revokedByUserId).toBe(approverId);
    expect(
      repo.securityEvents.some((e) => e.action === 'EMERGENCY_JIT_REVOKED'),
    ).toBe(true);

    // Revoking an already-revoked lease throws ConflictException
    await expect(
      service.revokeBreakGlassLease(tenantA, lease.leaseId, approverId),
    ).rejects.toThrow(ConflictException);

    // Access immediately denied after revoke
    const postRevokeEval = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'payroll:cycles:approve',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });
    expect(postRevokeEval.allowed).toBe(false);
    expect(postRevokeEval.decisionCode).toBe('DENIED_NO_MATCHING_GRANT');
  });

  it('enforces deny-by-default in RbacGuard and attaches rbacContext on @AllowAuthenticated()', async () => {
    const reflector = new Reflector();
    const guard = new RbacGuard(reflector, dynamicRbac, service);
    repo.employeeContexts.set(`${tenantA}:${seededUser.userId}`, {
      employeeId: 'emp-1',
      branchId: 'branch-1',
      departmentId: 'dept-1',
    });

    // Undecorated route -> denied!
    await expect(
      guard.canActivate(
        makeHttpContext({
          user: {
            userId: seededUser.userId,
            email: seededUser.email,
            tenantId: tenantA,
            roleKeys: ['OWNER'],
            tokenVersion: 1,
            sessionId: 'sid-1',
          },
        }),
      ),
    ).rejects.toThrow(ForbiddenException);

    // @AllowAuthenticated() route -> allowed and attaches rbacContext
    const handler = () => {};
    Reflect.defineMetadata(ALLOW_AUTHENTICATED_KEY, true, handler);
    const req: Record<string, unknown> = {
      user: {
        userId: seededUser.userId,
        email: seededUser.email,
        tenantId: tenantA,
        roleKeys: ['EMPLOYEE'],
        tokenVersion: 1,
        sessionId: 'sid-1',
      },
    };
    const ctx = {
      getHandler: () => handler,
      getClass: () => class Dummy {},
      switchToHttp: () => ({ getRequest: () => req }),
    } as unknown as ExecutionContext;
    expect(await guard.canActivate(ctx)).toBe(true);
    expect(req.rbacContext).toEqual({
      effectiveScope: 'SELF',
      actorUserId: seededUser.userId,
      actorEmployeeId: 'emp-1',
      actorBranchId: 'branch-1',
      actorDepartmentId: 'dept-1',
      hasSensitiveSalaryGrant: false,
      hasPiiUnmask: false,
      hasIdentityBankingPii: false,
      hasCompensationPayrollPii: false,
      scopeBindings: null,
    });
  });

  it('applies W3C §7.2 WebAuthn signCount==0 safe check and monotonic replay detection', () => {
    const zeroPass = webAuthn.verifyMonotonicSignCount({
      previousSignCount: 0,
      incomingSignCount: 0,
      deviceId: 'passkey-1',
      userId: seededUser.userId,
    });
    expect(zeroPass.accepted).toBe(true);
    expect(zeroPass.reason).toBe('OK_NO_COUNTER');

    const incPass = webAuthn.verifyMonotonicSignCount({
      previousSignCount: 5,
      incomingSignCount: 6,
      deviceId: 'passkey-1',
      userId: seededUser.userId,
    });
    expect(incPass.accepted).toBe(true);

    const replay = webAuthn.verifyMonotonicSignCount({
      previousSignCount: 5,
      incomingSignCount: 5,
      deviceId: 'passkey-1',
      userId: seededUser.userId,
    });
    expect(replay.accepted).toBe(false);
    expect(replay.reason).toBe('SIGN_COUNT_REPLAY_DETECTED');
  });

  it('includes kid/aud/nbf/jti in RS256 JWTs, rejects alg:none/HS256/wrong-kid/wrong-aud, and validates canonical hex in safeEqualHex', async () => {
    const token = await leanAuthRtr.signToken(
      { sub: seededUser.userId, sid: 'sid-strict', typ: 'access', tv: 1 },
      60,
    );
    const [rawHeader, rawPayload] = token.split('.');
    const header = JSON.parse(
      Buffer.from(rawHeader, 'base64url').toString('utf8'),
    ) as { alg: string; kid?: string; typ?: string };
    const payload = JSON.parse(
      Buffer.from(rawPayload, 'base64url').toString('utf8'),
    ) as { aud?: string; nbf?: number; jti?: string; iss?: string };

    expect(header.alg).toBe('RS256');
    expect(typeof header.kid).toBe('string');
    expect(header.kid!.length).toBeGreaterThanOrEqual(8);
    expect(payload.iss).toBe('nexhr-api');
    expect(payload.aud).toBe('nexhr-web');
    expect(typeof payload.nbf).toBe('number');
    expect(typeof payload.jti).toBe('string');

    // Reject alg: none
    const noneHeader = Buffer.from(
      JSON.stringify({ alg: 'none', typ: 'JWT' }),
    ).toString('base64url');
    expect(
      await leanAuthRtr.verifyToken(`${noneHeader}.${rawPayload}.`),
    ).toBeNull();

    // Reject alg: HS256
    const hsHeader = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    ).toString('base64url');
    expect(
      await leanAuthRtr.verifyToken(`${hsHeader}.${rawPayload}.fakeSig`),
    ).toBeNull();

    // Reject mismatched kid
    const wrongKidHeader = Buffer.from(
      JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'wrong-kid-0000' }),
    ).toString('base64url');
    expect(
      await leanAuthRtr.verifyToken(
        `${wrongKidHeader}.${rawPayload}.${token.split('.')[2]}`,
      ),
    ).toBeNull();

    // Reject wrong audience via env override
    const prevAud = process.env.JWT_AUDIENCE;
    try {
      process.env.JWT_AUDIENCE = 'other-audience';
      expect(await leanAuthRtr.verifyToken(token)).toBeNull();
    } finally {
      if (prevAud === undefined) {
        delete process.env.JWT_AUDIENCE;
      } else {
        process.env.JWT_AUDIENCE = prevAud;
      }
    }

    // safeEqualHex rejects empty, odd-length, and non-hex strings
    expect(leanAuthRtr.safeEqualHex('', '')).toBe(false);
    expect(leanAuthRtr.safeEqualHex('abc', 'abc')).toBe(false);
    expect(leanAuthRtr.safeEqualHex('zzzz', 'zzzz')).toBe(false);
    expect(leanAuthRtr.safeEqualHex('deadbeef', 'deadbeef')).toBe(true);
    expect(leanAuthRtr.safeEqualHex('deadbeef', 'deadbeee')).toBe(false);
  });

  it('never leaks inactive memberships, drops revoked tenant on refresh, rejects revoked switchTenant, and stores HMAC-hashed reset OTP', async () => {
    const inactiveTenant = '00000000-0000-0000-0000-0000000000c3';
    repo.memberships.set(seededUser.userId, [
      {
        membershipId: randomUUID(),
        tenantId: inactiveTenant,
        companyName: 'Suspended Co',
        khmerName: null,
        domainSlug: 'suspended-co',
        isDefault: true,
        status: 'SUSPENDED',
      },
      {
        membershipId: randomUUID(),
        tenantId: tenantA,
        companyName: 'JL Enterprise',
        khmerName: 'សិប្បកម្ម ជេអិល',
        domainSlug: 'jl-enterprise',
        isDefault: false,
        status: 'ACTIVE',
      },
    ]);

    // login selects active tenant and never returns suspended membership
    const login = await service.login(seededUser.email, userPassword);
    expect(login.activeTenantId).toBe(tenantA);
    expect(login.memberships.map((m) => m.tenantId)).toEqual([tenantA]);

    // getMeByUserId never returns suspended membership
    const me = await service.getMeByUserId(
      seededUser.userId,
      seededUser.tokenVersion,
      inactiveTenant,
    );
    expect(me.activeTenantId).toBe(tenantA);
    expect(me.memberships.map((m) => m.tenantId)).toEqual([tenantA]);

    // Suspend tenantA after login -> refresh drops activeTenantId to null and returns []
    repo.memberships.set(seededUser.userId, [
      {
        membershipId: randomUUID(),
        tenantId: tenantA,
        companyName: 'JL Enterprise',
        khmerName: null,
        domainSlug: 'jl-enterprise',
        isDefault: true,
        status: 'SUSPENDED',
      },
    ]);
    const refreshed = await service.refresh(login.refreshToken);
    expect(refreshed.activeTenantId).toBeNull();
    expect(refreshed.memberships).toEqual([]);

    // Restore tenantA & verify switchTenant rejects an already-revoked session
    repo.memberships.set(seededUser.userId, [
      {
        membershipId: randomUUID(),
        tenantId: tenantA,
        companyName: 'JL Enterprise',
        khmerName: null,
        domainSlug: 'jl-enterprise',
        isDefault: true,
        status: 'ACTIVE',
      },
      {
        membershipId: randomUUID(),
        tenantId: tenantB,
        companyName: 'JL Subsidiary',
        khmerName: null,
        domainSlug: 'jl-sub',
        isDefault: false,
        status: 'ACTIVE',
      },
    ]);
    await service.logout(refreshed.sessionId);
    await expect(
      service.switchTenant(seededUser.userId, refreshed.sessionId, tenantB),
    ).rejects.toThrow(UnauthorizedException);

    // Telegram password reset OTP is stored as keyed HMAC-SHA256 bound to userId (not unsalted SHA-256)
    await service.requestTelegramPasswordReset(seededUser.email);
    const issuedOtp = repo.otpOutbox[0].otp;
    const storedEntry = repo.ephemeral.get(`tg:reset:${seededUser.userId}`);
    expect(storedEntry).toBeDefined();
    const parsed = JSON.parse(storedEntry!.value) as { otpHash: string };
    expect(parsed.otpHash).not.toBe(issuedOtp);
    expect(parsed.otpHash).not.toBe(leanAuthRtr.hashOpaqueToken(issuedOtp));
    expect(parsed.otpHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('rejects switchTenant for suspended tenant or expired session and writes WORM TENANT_SWITCHED / TENANT_SWITCH_DENIED logs', async () => {
    const suspendedTenantId = '00000000-0000-0000-0000-0000000000d4';
    repo.memberships.set(seededUser.userId, [
      {
        membershipId: randomUUID(),
        tenantId: tenantA,
        companyName: 'JL Enterprise',
        khmerName: null,
        domainSlug: 'jl-enterprise',
        isDefault: true,
        status: 'ACTIVE',
        tenantStatus: 'ACTIVE',
      },
      {
        membershipId: randomUUID(),
        tenantId: tenantB,
        companyName: 'JL Subsidiary',
        khmerName: null,
        domainSlug: 'jl-sub',
        isDefault: false,
        status: 'ACTIVE',
        tenantStatus: 'ACTIVE',
      },
      {
        membershipId: randomUUID(),
        tenantId: suspendedTenantId,
        companyName: 'Suspended Tenant',
        khmerName: null,
        domainSlug: 'suspended-tenant',
        isDefault: false,
        status: 'ACTIVE',
        tenantStatus: 'SUSPENDED',
      },
    ]);

    const login = await service.login(seededUser.email, userPassword);

    // Suspended tenant (even if membership row says ACTIVE) must be rejected & WORM audited
    await expect(
      service.switchTenant(
        seededUser.userId,
        login.sessionId,
        suspendedTenantId,
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(
      repo.securityEvents.some(
        (e) =>
          e.action === 'TENANT_SWITCH_DENIED' &&
          e.details.requestedTenantId === suspendedTenantId,
      ),
    ).toBe(true);

    // Valid tenant switch rotates session atomically & writes WORM TENANT_SWITCHED log
    const switched = await service.switchTenant(
      seededUser.userId,
      login.sessionId,
      tenantB,
      { ipAddress: '10.0.0.5', userAgent: 'Chrome' },
    );
    expect(switched.activeTenantId).toBe(tenantB);
    expect(repo.sessions.get(login.sessionId)?.revokedAt).not.toBeNull();
    expect(
      repo.securityEvents.some(
        (e) =>
          e.action === 'TENANT_SWITCHED' &&
          e.tenantId === tenantB &&
          e.details.previousTenantId === tenantA &&
          e.details.newSessionId === switched.sessionId,
      ),
    ).toBe(true);

    // Expired session cannot switch tenants
    const switchedRecord = repo.sessions.get(switched.sessionId)!;
    switchedRecord.expiresAt = new Date(Date.now() - 10_000);
    await expect(
      service.switchTenant(seededUser.userId, switched.sessionId, tenantA),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('revokes entire session family on logout, blocks revoked tokens in getMe, and revokes ALL user sessions across devices on Telegram password reset', async () => {
    const devA1 = await service.login(seededUser.email, userPassword);
    const devA2 = await service.refresh(devA1.refreshToken);
    const devB1 = await service.login(seededUser.email, userPassword);

    // Create a sibling session in Family A to verify family-wide revocation on logout
    const familyA = repo.sessions.get(devA2.sessionId)!.familyId!;
    const siblingA = await repo.createUserSession({
      sessionId: randomUUID(),
      userId: seededUser.userId,
      familyId: familyA,
      activeTenantId: tenantA,
      refreshTokenHash: leanAuthRtr.hashOpaqueToken('sibling-rt'),
      tokenVersion: seededUser.tokenVersion,
      userAgent: null,
      ipAddress: null,
      expiresAt: new Date(Date.now() + 3600_000),
    });

    await service.logout(devA2.sessionId);
    expect(repo.sessions.get(devA2.sessionId)?.revokedAt).not.toBeNull();
    expect(repo.sessions.get(siblingA.sessionId)?.revokedAt).not.toBeNull();
    expect(await service.isSessionActive(siblingA.sessionId)).toBe(false);
    expect(repo.securityEvents.some((e) => e.action === 'USER_LOGOUT')).toBe(
      true,
    );

    // Revoked access token must be rejected by getMe(accessToken)
    await expect(service.getMe(devA2.accessToken)).rejects.toThrow(
      UnauthorizedException,
    );

    // Live Device B getMe never leaks secrets/hashes/TOTP seeds
    const me = await service.getMe(devB1.accessToken);
    expect('passwordHash' in me.user).toBe(false);
    expect('totpSecretEnc' in me.user).toBe(false);
    expect('webauthnCredentialsJson' in me.user).toBe(false);
    expect('telegramChatId' in me.user).toBe(false);

    // Start a second live device session before Telegram password reset
    const devC1 = await service.login(seededUser.email, userPassword);
    const prevTokenVersion = seededUser.tokenVersion;

    // Unknown user and missing-OTP user must produce identical error message (no enumeration oracle)
    let unknownErrMsg = '';
    try {
      await service.confirmTelegramPasswordReset(
        'unknown@jl-enterprise.local',
        '123456',
        'NewPassword123!',
      );
    } catch (err) {
      unknownErrMsg = (err as Error).message;
    }
    let noOtpErrMsg = '';
    try {
      await service.confirmTelegramPasswordReset(
        seededUser.email,
        '123456',
        'NewPassword123!',
      );
    } catch (err) {
      noOtpErrMsg = (err as Error).message;
    }
    expect(unknownErrMsg).toBe(noOtpErrMsg);

    // Confirm valid Telegram OTP -> revokes ALL existing sessions across ALL devices + bumps tokenVersion + WORM logs
    await service.requestTelegramPasswordReset(seededUser.email);
    const otp = repo.otpOutbox[0].otp;
    await service.confirmTelegramPasswordReset(
      seededUser.email,
      otp,
      'BrandNewStrongPass789!',
    );

    expect(seededUser.tokenVersion).toBeGreaterThan(prevTokenVersion);
    expect(repo.sessions.get(devB1.sessionId)?.revokedAt).not.toBeNull();
    expect(repo.sessions.get(devC1.sessionId)?.revokedAt).not.toBeNull();
    expect(await service.isSessionActive(devB1.sessionId)).toBe(false);
    expect(await service.isSessionActive(devC1.sessionId)).toBe(false);
    expect(
      repo.securityEvents.some(
        (e) =>
          e.action === 'PASSWORD_RESET_COMPLETED' &&
          Number(e.details.revokedSessionCount) >= 2,
      ),
    ).toBe(true);
  });

  it('encrypts TOTP secrets with AAD-bound v2 envelope, prevents re-verify when already enabled, and preserves pending TTL on wrong code', async () => {
    const setup = await service.setupTotp(seededUser.userId, userPassword);
    const pendingKey = `totp:pending:${seededUser.userId}`;
    const storedPending = repo.ephemeral.get(pendingKey)!;
    expect(fieldEncryption.isV2Encrypted(storedPending.value)).toBe(true);

    // Transplanting ciphertext to another userId fails AAD verification
    const wrongAad = FieldEncryptionService.formatAad(
      randomUUID(),
      'user_accounts',
      'totp_secret_enc',
    );
    expect(() =>
      fieldEncryption.decryptStrict(storedPending.value, wrongAad),
    ).toThrow();

    // Failing verifyAndEnableTotp must NOT extend the original pending TTL
    const fixedExpiry = Date.now() + 120_000;
    storedPending.expiresAtMs = fixedExpiry;
    await expect(
      service.verifyAndEnableTotp(seededUser.userId, '000000'),
    ).rejects.toThrow(UnauthorizedException);
    expect(repo.ephemeral.get(pendingKey)?.expiresAtMs).toBe(fixedExpiry);

    // Valid code enables MFA and logs TOTP_MFA_ENABLED
    const validCode = authenticator.generate(setup.secret);
    await expect(
      service.verifyAndEnableTotp(seededUser.userId, validCode),
    ).resolves.toEqual({ enabled: true });
    expect(
      repo.securityEvents.some((e) => e.action === 'TOTP_MFA_ENABLED'),
    ).toBe(true);

    // Re-calling verifyAndEnableTotp after MFA is enabled must be rejected
    await expect(
      service.verifyAndEnableTotp(seededUser.userId, validCode),
    ).rejects.toThrow(BadRequestException);
  });
});
