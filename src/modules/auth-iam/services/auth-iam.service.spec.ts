import { randomUUID } from 'node:crypto';
import {
  ForbiddenException,
  UnauthorizedException,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { generateKeyPairSync } from 'node:crypto';
import { authenticator } from 'otplib';
import { beforeEach, describe, expect, it } from 'vitest';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import { ALLOW_AUTHENTICATED_KEY } from '../../../common/decorators';
import { CsrfGuard } from '../../../common/guards/csrf.guard';
import { RbacGuard } from '../../../common/guards/rbac.guard';
import type {
  ActiveUserRoleRecord,
  ActorEmployeeContext,
  BreakGlassLeaseInput,
  BreakGlassLeaseRecord,
  CreateUserSessionInput,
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
import { AuthIamService } from './auth-iam.service';
import { BreakGlassJitService } from './sub-modules/break-glass-jit.service';
import { DynamicRbacEngineService } from './sub-modules/dynamic-rbac-engine.service';
import { LeanNestAuthRtrService } from './sub-modules/lean-nest-auth-rtr.service';
import { WebAuthnPasskeyService } from './sub-modules/webauthn-passkey.service';

class InMemoryAuthRbacRepository implements IAuthRbacRepository {
  readonly users = new Map<string, UserAccountRecord>();
  readonly sessions = new Map<string, UserSessionRecord>();
  readonly memberships = new Map<string, UserMembershipSummary[]>();
  readonly userRoles = new Map<string, ActiveUserRoleRecord[]>();
  readonly roleGrants = new Map<string, RoleGrantRecord[]>();
  readonly securityEvents: SecurityEventInput[] = [];
  readonly permissionDenials: PermissionDenialInput[] = [];
  readonly leases = new Map<string, BreakGlassLeaseRecord>();
  readonly roles = new Map<string, RoleRecord>();
  readonly ephemeral = new Map<string, string>();
  readonly employeeContexts = new Map<string, ActorEmployeeContext>();
  readonly otpOutbox: Array<{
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
    return [...this.roles.values()].filter((r) => r.tenantId === tenantId);
  }

  async createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
  ): Promise<RoleRecord> {
    const role: RoleRecord = {
      roleId: randomUUID(),
      tenantId,
      roleName,
      permissionStrings,
      roleVersion: 1,
      isSystemDefault: false,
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
  ): Promise<BreakGlassLeaseRecord> {
    const existing = await this.findBreakGlassLeaseById(tenantId, leaseId);
    if (!existing) {
      throw new Error('Lease not found');
    }
    const updated: BreakGlassLeaseRecord = {
      ...existing,
      approverUserId,
      status: 'APPROVED',
    };
    this.leases.set(leaseId, updated);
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

  async updateUserTotpSecret(
    userId: string,
    totpSecretEnc: string,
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
  }): Promise<void> {
    this.otpOutbox.push(input);
  }

  async revokeSessionFamily(
    userId: string,
    _familyId?: string,
  ): Promise<void> {
    for (const session of this.sessions.values()) {
      if (session.userId === userId && session.revokedAt === null) {
        session.revokedAt = new Date();
      }
    }
  }

  async saveEphemeralEntry(
    key: string,
    value: string,
    _ttlSeconds: number,
  ): Promise<void> {
    this.ephemeral.set(key, value);
  }

  async consumeEphemeralEntry(key: string): Promise<string | null> {
    const val = this.ephemeral.get(key) ?? null;
    this.ephemeral.delete(key);
    return val;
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

describe('AuthIamService & Security Guards', () => {
  let repo: InMemoryAuthRbacRepository;
  let leanAuthRtr: LeanNestAuthRtrService;
  let webAuthn: WebAuthnPasskeyService;
  let dynamicRbac: DynamicRbacEngineService;
  let breakGlass: BreakGlassJitService;
  let fieldEncryption: FieldEncryptionService;
  let service: AuthIamService;

  const userPassword = 'StrongPassword123!';
  const tenantA = '00000000-0000-0000-0000-0000000000a1';
  const tenantB = '00000000-0000-0000-0000-0000000000b2';
  let seededUser: UserAccountRecord;

  beforeEach(async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    process.env.NODE_ENV = 'test';
    process.env.JWT_PRIVATE_KEY_PEM = Buffer.from(privateKey).toString('base64');
    process.env.JWT_PUBLIC_KEY_PEM = Buffer.from(publicKey).toString('base64');
    process.env.PII_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.TELEGRAM_BOT_SECRET_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

    repo = new InMemoryAuthRbacRepository();
    leanAuthRtr = new LeanNestAuthRtrService();
    webAuthn = new WebAuthnPasskeyService(repo);
    dynamicRbac = new DynamicRbacEngineService(repo, new RulePipelineRunner());
    breakGlass = new BreakGlassJitService(repo);
    fieldEncryption = new FieldEncryptionService();
    service = new AuthIamService(
      repo,
      leanAuthRtr,
      webAuthn,
      dynamicRbac,
      breakGlass,
      fieldEncryption,
    );

    seededUser = {
      userId: randomUUID(),
      email: 'owner@jl-enterprise.local',
      passwordHash: await leanAuthRtr.hashPassword(userPassword),
      tokenVersion: 1,
      mfaEnabled: false,
      totpSecretEnc: null,
      webauthnCredentialsJson: [],
      passkeySignCount: 0n,
      telegramChatId: '123456789',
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
    expect(await leanAuthRtr.verifyPassword('SecretPass!', 'scrypt$bad$hash')).toBe(
      false,
    );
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

  it('logs in, resolves default tenant membership, and detects RTR reuse attack', async () => {
    const first = await service.login(
      'OWNER@JL-ENTERPRISE.LOCAL',
      userPassword,
      { userAgent: 'Vitest', ipAddress: '127.0.0.1' },
    );
    expect(first.activeTenantId).toBe(tenantA);
    expect(first.memberships).toHaveLength(2);
    expect('passwordHash' in first.user).toBe(false);

    const rotated = await service.refresh(first.refreshToken);
    expect(rotated.sessionId).not.toBe(first.sessionId);
    expect(repo.sessions.get(first.sessionId)?.revokedAt).not.toBeNull();
    expect(repo.sessions.get(rotated.sessionId)?.revokedAt).toBeNull();

    // Replay the already-rotated refresh token -> RTR reuse attack!
    await expect(service.refresh(first.refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );

    // Entire session family revoked, tokenVersion incremented, WORM event logged
    expect(repo.sessions.get(rotated.sessionId)?.revokedAt).not.toBeNull();
    expect(repo.users.get(seededUser.userId)?.tokenVersion).toBe(2);
    expect(repo.securityEvents.some((e) => e.action === 'RTR_REUSE_DETECTED')).toBe(
      true,
    );
  });

  it('switches tenant only for active memberships and issues scoped RS256 token', async () => {
    const login = await service.login(seededUser.email, userPassword);
    const switched = await service.switchTenant(
      seededUser.userId,
      login.sessionId,
      tenantB,
    );
    expect(switched.activeTenantId).toBe(tenantB);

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

  it('enforces CSRF header match and origin check on cookie-authenticated mutations', () => {
    process.env.ALLOWED_ORIGINS = 'https://app.nexhr.local';
    const reflector = new Reflector();
    const guard = new CsrfGuard(reflector, leanAuthRtr);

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

    // Bearer-only API call -> allowed without CSRF
    expect(
      guard.canActivate(
        makeHttpContext({
          method: 'POST',
          cookies: {},
          headers: { authorization: 'Bearer some-jwt' },
        }),
      ),
    ).toBe(true);
  });

  it('evaluates 8-step RBAC: explicit !DENY wins and wildcards exclude Sensitive fields', async () => {
    const roleId = randomUUID();
    repo.userRoles.set(`${tenantA}:${seededUser.userId}`, [
      {
        userRoleId: randomUUID(),
        tenantId: tenantA,
        membershipId: randomUUID(),
        roleId,
        roleName: 'HR_ADMIN',
        roleVersion: 1,
        permissionStrings: ['*'],
        assignedAt: new Date(),
      },
    ]);
    repo.roleGrants.set(`${tenantA}:${roleId}`, [
      {
        grantId: 'g-allow-wild',
        tenantId: tenantA,
        roleId,
        effect: 'ALLOW',
        permissionTarget: 'payroll:*',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 1,
      },
      {
        grantId: 'g-deny-export',
        tenantId: tenantA,
        roleId,
        effect: 'DENY',
        permissionTarget: 'payroll:export',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 2,
      },
    ]);

    // Explicit !DENY overrides ALLOW wildcard
    const denied = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'payroll:export',
      requestedScope: 'TENANT',
    });
    expect(denied.allowed).toBe(false);
    expect(denied.decisionCode).toBe('DENIED_EXPLICIT_RULE');
    expect(repo.permissionDenials).toHaveLength(1);

    // Wildcard cannot access Sensitive fields
    const sensitiveDenied = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'payroll:salary',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });
    expect(sensitiveDenied.allowed).toBe(false);
    expect(sensitiveDenied.decisionCode).toBe('DENIED_SENSITIVE_WILDCARD');

    // Non-sensitive wildcard access allowed
    const allowed = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'payroll:summary',
      requestedScope: 'BRANCH',
      fieldSensitivity: 'Basic',
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.effectiveScope).toBe('TENANT');

    // Full wildcard *:* (seeded OWNER grant) matches multi-segment targets
    // while still refusing Sensitive fields and honoring explicit DENY
    const ownerRoleId = randomUUID();
    repo.userRoles.set(`${tenantA}:${seededUser.userId}`, [
      {
        userRoleId: randomUUID(),
        tenantId: tenantA,
        membershipId: randomUUID(),
        roleId: ownerRoleId,
        roleName: 'OWNER',
        roleVersion: 1,
        permissionStrings: ['*:*'],
        assignedAt: new Date(),
      },
    ]);
    repo.roleGrants.set(`${tenantA}:${ownerRoleId}`, [
      {
        grantId: 'g-owner-all',
        tenantId: tenantA,
        roleId: ownerRoleId,
        effect: 'ALLOW',
        permissionTarget: '*:*',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 1,
      },
      {
        grantId: 'g-owner-deny',
        tenantId: tenantA,
        roleId: ownerRoleId,
        effect: 'DENY',
        permissionTarget: 'core-hr:tenants:delete',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 2,
      },
    ]);

    const ownerRead = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'core-hr:tenants:read',
      requestedScope: 'TENANT',
    });
    expect(ownerRead.allowed).toBe(true);
    expect(ownerRead.effectiveScope).toBe('TENANT');

    const ownerSensitive = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'core-hr:employees:salary',
      requestedScope: 'TENANT',
      fieldSensitivity: 'Sensitive',
    });
    expect(ownerSensitive.allowed).toBe(false);
    expect(ownerSensitive.decisionCode).toBe('DENIED_SENSITIVE_WILDCARD');

    const ownerExplicitDeny = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'core-hr:tenants:delete',
      requestedScope: 'TENANT',
    });
    expect(ownerExplicitDeny.allowed).toBe(false);
    expect(ownerExplicitDeny.decisionCode).toBe('DENIED_EXPLICIT_RULE');
  });

  it('sets up and verifies TOTP using otplib@12 sync authenticator', async () => {
    const setup = await service.setupTotp(seededUser.userId);
    expect(setup.secret.length).toBeGreaterThan(10);
    expect(setup.otpauthUrl).toContain('otpauth://totp/');

    const validCode = authenticator.generate(setup.secret);
    const verified = await service.verifyAndEnableTotp(
      seededUser.userId,
      validCode,
    );
    expect(verified.enabled).toBe(true);
    expect(repo.users.get(seededUser.userId)?.mfaEnabled).toBe(true);

    // Login without TOTP fails when MFA is enabled
    await expect(
      service.login(seededUser.email, userPassword),
    ).rejects.toThrow(UnauthorizedException);

    // Re-running totp/setup while MFA is already enabled must be rejected
    await expect(service.setupTotp(seededUser.userId)).rejects.toThrow(
      ForbiddenException,
    );

    // Login with a fresh valid TOTP succeeds (note: reuse same code used in verify must fail!)
    expect(verified.enabled).toBe(true);
    await expect(
      service.login(seededUser.email, userPassword, {}, validCode),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('enforces deny-by-default in RbacGuard and attaches rbacContext', async () => {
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
    });
  });

  it('returns activeTenantId, roleKeys, permissions, and employeeId on login/me', async () => {
    const roleId = randomUUID();
    repo.userRoles.set(`${tenantA}:${seededUser.userId}`, [
      {
        userRoleId: randomUUID(),
        tenantId: tenantA,
        membershipId: randomUUID(),
        roleId,
        roleName: 'OWNER',
        roleVersion: 1,
        permissionStrings: ['*:*'],
        assignedAt: new Date(),
      },
    ]);
    repo.roleGrants.set(`${tenantA}:${roleId}`, [
      {
        grantId: 'g-owner',
        tenantId: tenantA,
        roleId,
        effect: 'ALLOW',
        permissionTarget: 'core-hr:employees:read',
        scopeTier: 'TENANT',
        conditionsJson: null,
        version: 1,
      },
    ]);
    repo.employeeContexts.set(`${tenantA}:${seededUser.userId}`, {
      employeeId: 'emp-owner-1',
      branchId: 'br-1',
      departmentId: 'dp-1',
    });

    const login = await service.login(seededUser.email, userPassword);
    expect(login.activeTenantId).toBe(tenantA);
    expect(login.roleKeys).toEqual(['OWNER']);
    expect(login.permissions).toContain('core-hr:employees:read');
    expect(login.employeeId).toBe('emp-owner-1');

    const me = await service.getMeByUserId(seededUser.userId, 1, tenantA);
    expect(me.activeTenantId).toBe(tenantA);
    expect(me.roleKeys).toEqual(['OWNER']);
    expect(me.permissions).toContain('core-hr:employees:read');
    expect(me.employeeId).toBe('emp-owner-1');
  });

  it('enqueues Telegram password reset OTP into outbox', async () => {
    const res = await service.requestTelegramPasswordReset(seededUser.email);
    expect(res.ok).toBe(true);
    expect(repo.otpOutbox).toHaveLength(1);
    expect(repo.otpOutbox[0].tenantId).toBe(tenantA);
    expect(repo.otpOutbox[0].chatId).toBe('123456789');
  });

  it('applies W3C §7.2 WebAuthn signCount==0 safe check and monotonic replay detection', () => {
    // Both 0 -> software authenticator without counter -> safe pass
    const zeroPass = webAuthn.verifyMonotonicSignCount({
      previousSignCount: 0,
      incomingSignCount: 0,
      deviceId: 'passkey-1',
      userId: seededUser.userId,
    });
    expect(zeroPass.accepted).toBe(true);
    expect(zeroPass.reason).toBe('OK_NO_COUNTER');

    // Strictly increasing -> pass
    const incPass = webAuthn.verifyMonotonicSignCount({
      previousSignCount: 5,
      incomingSignCount: 6,
      deviceId: 'passkey-1',
      userId: seededUser.userId,
    });
    expect(incPass.accepted).toBe(true);

    // Replay / regression -> reject
    const replay = webAuthn.verifyMonotonicSignCount({
      previousSignCount: 5,
      incomingSignCount: 5,
      deviceId: 'passkey-1',
      userId: seededUser.userId,
    });
    expect(replay.accepted).toBe(false);
    expect(replay.reason).toBe('SIGN_COUNT_REPLAY_DETECTED');
  });

  it('enforces dual-custody approval on break-glass JIT leases', async () => {
    const lease = await service.requestBreakGlassLease({
      tenantId: tenantA,
      requesterUserId: seededUser.userId,
      reason: 'Emergency payroll tax rate hotfix before cutoff',
      ttlMinutes: 60,
      grantedScopes: ['payroll:override'],
    });
    expect(lease.status).toBe('PENDING_APPROVAL');

    await expect(
      service.approveBreakGlassLease(tenantA, lease.leaseId, seededUser.userId),
    ).rejects.toThrow(ForbiddenException);

    const approverId = randomUUID();
    const approved = await service.approveBreakGlassLease(
      tenantA,
      lease.leaseId,
      approverId,
    );
    expect(approved.status).toBe('APPROVED');
    expect(approved.approverUserId).toBe(approverId);

    // Approved break-glass lease grants the scoped permission
    const bgEval = await dynamicRbac.evaluatePermission({
      tenantId: tenantA,
      userId: seededUser.userId,
      permissionTarget: 'payroll:override',
      requestedScope: 'TENANT',
    });
    expect(bgEval.allowed).toBe(true);
    expect(bgEval.decisionCode).toBe('ALLOWED_BREAK_GLASS');
    expect(bgEval.matchedBreakGlassLeaseIds).toContain(lease.leaseId);
  });
});
