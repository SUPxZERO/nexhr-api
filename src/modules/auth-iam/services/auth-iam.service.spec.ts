import { randomUUID } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it } from 'vitest';
import type {
  ActiveUserRoleRecord,
  BreakGlassLeaseInput,
  BreakGlassLeaseRecord,
  CreateUserSessionInput,
  IAuthRbacRepository,
  PermissionDenialInput,
  RoleGrantRecord,
  UserAccountRecord,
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

  async findActiveUserRoles(
    _tenantId: string,
    _userId: string,
  ): Promise<ActiveUserRoleRecord[]> {
    return [];
  }

  async findRoleGrants(
    _tenantId: string,
    _roleIds: string[],
  ): Promise<RoleGrantRecord[]> {
    return [];
  }

  async savePermissionDenial(_input: PermissionDenialInput): Promise<void> {}

  async getTenantRoleVersion(_tenantId: string): Promise<number> {
    return 1;
  }

  async incrementTenantRoleVersion(_tenantId: string): Promise<number> {
    return 2;
  }

  async createBreakGlassLease(
    input: BreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    return {
      leaseId: randomUUID(),
      ...input,
      createdAt: new Date(),
    };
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

  async revokeSession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session && session.revokedAt === null) {
      session.revokedAt = new Date();
    }
  }
}

describe('AuthIamService', () => {
  let repo: InMemoryAuthRbacRepository;
  let leanAuthRtr: LeanNestAuthRtrService;
  let service: AuthIamService;

  const userPassword = 'StrongPassword123!';
  let seededUser: UserAccountRecord;

  beforeEach(() => {
    process.env.JWT_SECRET = 'test-jwt-secret-for-vitest';
    repo = new InMemoryAuthRbacRepository();
    leanAuthRtr = new LeanNestAuthRtrService();
    const webAuthn = new WebAuthnPasskeyService();
    const dynamicRbac = new DynamicRbacEngineService(repo);
    const breakGlass = new BreakGlassJitService(repo);
    service = new AuthIamService(
      repo,
      leanAuthRtr,
      webAuthn,
      dynamicRbac,
      breakGlass,
    );

    seededUser = {
      userId: randomUUID(),
      email: 'owner@jl-enterprise.local',
      passwordHash: leanAuthRtr.hashPassword(userPassword),
      tokenVersion: 1,
      mfaEnabled: false,
      isSystemPrincipal: false,
      status: 'ACTIVE',
    };
    repo.users.set(seededUser.userId, seededUser);
  });

  it('hashes and verifies passwords safely with scrypt + timingSafeEqual', () => {
    const hash = leanAuthRtr.hashPassword('SecretPass!');
    expect(hash.startsWith('scrypt$')).toBe(true);
    expect(leanAuthRtr.verifyPassword('SecretPass!', hash)).toBe(true);
    expect(leanAuthRtr.verifyPassword('WrongPass!', hash)).toBe(false);
    expect(leanAuthRtr.verifyPassword('SecretPass!', 'malformed')).toBe(false);
  });

  it('signs and verifies HS256 tokens and rejects tampered or expired tokens', () => {
    const token = leanAuthRtr.signToken(
      { sub: seededUser.userId, sid: 'sid-1', typ: 'access', tv: 1 },
      60,
    );
    const verified = leanAuthRtr.verifyToken(token);
    expect(verified?.sub).toBe(seededUser.userId);
    expect(verified?.sid).toBe('sid-1');

    const tampered = `${token.slice(0, -1)}x`;
    expect(leanAuthRtr.verifyToken(tampered)).toBeNull();

    const expired = leanAuthRtr.signToken(
      { sub: seededUser.userId, sid: 'sid-1', typ: 'access', tv: 1 },
      -10,
    );
    expect(leanAuthRtr.verifyToken(expired)).toBeNull();
  });

  it('logs in with valid credentials and returns safe user + tokens + session', async () => {
    const result = await service.login(
      'OWNER@JL-ENTERPRISE.LOCAL',
      userPassword,
      { userAgent: 'Vitest', ipAddress: '127.0.0.1' },
    );

    expect(result.user.email).toBe(seededUser.email);
    expect('passwordHash' in result.user).toBe(false);
    expect(result.csrfToken.length).toBe(64);
    expect(repo.sessions.has(result.sessionId)).toBe(true);
  });

  it('rejects login with wrong password or unknown email', async () => {
    await expect(
      service.login(seededUser.email, 'wrong-password'),
    ).rejects.toThrow(UnauthorizedException);

    await expect(
      service.login('nobody@jl-enterprise.local', userPassword),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rotates refresh token and revokes the previous session', async () => {
    const first = await service.login(seededUser.email, userPassword);
    const rotated = await service.refresh(first.refreshToken);

    expect(rotated.sessionId).not.toBe(first.sessionId);
    expect(repo.sessions.get(first.sessionId)?.revokedAt).not.toBeNull();
    expect(repo.sessions.get(rotated.sessionId)?.revokedAt).toBeNull();

    await expect(service.refresh(first.refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('revokes session on logout so refresh fails afterwards', async () => {
    const session = await service.login(seededUser.email, userPassword);
    await service.logout(session.sessionId);

    expect(repo.sessions.get(session.sessionId)?.revokedAt).not.toBeNull();
    await expect(service.refresh(session.refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('returns current user for valid access token and rejects invalid tokens', async () => {
    const session = await service.login(seededUser.email, userPassword);
    const me = await service.getMe(session.accessToken);

    expect(me.user.userId).toBe(seededUser.userId);
    expect(me.user.email).toBe(seededUser.email);

    await expect(service.getMe(undefined)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(service.getMe(session.refreshToken)).rejects.toThrow(
      UnauthorizedException,
    );
  });
});
