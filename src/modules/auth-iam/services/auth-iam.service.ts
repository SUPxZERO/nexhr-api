import { randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import Redis from 'ioredis';
import { authenticator } from 'otplib';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
  type ActorEmployeeContext,
  type BreakGlassLeaseRecord,
  type IAuthRbacRepository,
  type RoleGrantInput,
  type RoleGrantRecord,
  type RoleRecord,
  type UserAccountRecord,
  type UserMembershipSummary,
} from '../data-access/interfaces/auth-rbac.repository.interface';
import {
  BreakGlassJitService,
  MAX_BREAK_GLASS_TTL_MINUTES,
  type RequestBreakGlassLeaseInput,
} from './sub-modules/break-glass-jit.service';
import {
  DynamicRbacEngineService,
  type PermissionEvaluationExplanation,
  type PermissionEvaluationRequest,
} from './sub-modules/dynamic-rbac-engine.service';
import { LeanNestAuthRtrService } from './sub-modules/lean-nest-auth-rtr.service';
import {
  WebAuthnPasskeyService,
  type StoredPasskeyCredential,
} from './sub-modules/webauthn-passkey.service';

export interface AuthModuleStatusView {
  module: 'auth-iam';
  status: 'ok';
  subModules: string[];
  tokenAlgorithm: 'RS256';
  refreshTtlDays: number;
  maxBreakGlassTtlMinutes: number;
}

export interface AuthenticatedIdentityView {
  authenticated: boolean;
  tenantId: string | null;
  userId: string | null;
  roleVersion: number | null;
  roles: Array<{ roleId: string; roleName: string; roleVersion: number }>;
}

export interface SafeUserView {
  userId: string;
  email: string;
  mfaEnabled: boolean;
  isSystemPrincipal: boolean;
  status: string;
}

export interface AuthContextFields {
  activeTenantId: string | null;
  roleKeys: string[];
  permissions: string[];
  employeeId: string | null;
}

export interface AuthSessionResult extends AuthContextFields {
  user: SafeUserView;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  sessionId: string;
  memberships: UserMembershipSummary[];
}

export interface AuthMeResult extends AuthContextFields {
  user: SafeUserView;
  memberships: UserMembershipSummary[];
}

export interface LoginMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

const CHALLENGE_TTL_SECONDS = 300;
const PASSWORD_RESET_TTL_SECONDS = 600;
const TOTP_PENDING_TTL_SECONDS = 600;
const TOTP_REPLAY_TTL_SECONDS = 60;
const SESSION_REVOKED_CACHE_TTL_SECONDS = 900; // Matches 15m access token TTL

// Pre-computed dummy Argon2id hash to equalize login timing for unknown emails.
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$c29tZXNhbHQxMjM0NTY3OA$RdescudvJCsgt3ub+b+dWRWJTmaaJObG';

@Injectable()
export class AuthIamService implements OnModuleDestroy {
  private redis: Redis | null = null;
  private redisAttempted = false;
  private readonly revokedSessionIds = new Map<string, number>();
  private readonly usedTotpCodes = new Map<string, number>();

  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
    private readonly webAuthnPasskey: WebAuthnPasskeyService,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly breakGlassJit: BreakGlassJitService,
    private readonly fieldEncryption: FieldEncryptionService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    if (this.redis) {
      await this.redis.quit().catch(() => {});
      this.redis = null;
    }
  }

  private getRedis(): Redis | null {
    if (this.redisAttempted) {
      return this.redis;
    }
    this.redisAttempted = true;
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl || process.env.NODE_ENV === 'test') {
      return null;
    }
    try {
      const client = new Redis(redisUrl, {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      client.on('error', () => {
        // Fallback cleanly to in-memory/DB on Redis errors
      });
      this.redis = client;
      return client;
    } catch {
      return null;
    }
  }

  getModuleStatus(): AuthModuleStatusView {
    const tokenPolicy = this.leanAuthRtr.getTokenPolicy();
    return {
      module: 'auth-iam',
      status: 'ok',
      subModules: [
        'lean-nest-auth-rtr',
        'webauthn-passkey',
        'dynamic-rbac-engine',
        'break-glass-jit',
      ],
      tokenAlgorithm: tokenPolicy.algorithm,
      refreshTtlDays: tokenPolicy.refreshTtlDays,
      maxBreakGlassTtlMinutes: MAX_BREAK_GLASS_TTL_MINUTES,
    };
  }

  async login(
    email: string,
    password: string,
    meta: LoginMeta = {},
    totpCode?: string,
  ): Promise<AuthSessionResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const account =
      await this.authRbacRepo.findUserAccountByEmail(normalizedEmail);

    if (!account || account.status !== 'ACTIVE') {
      // Constant-time-ish dummy Argon2id check to mitigate email enumeration
      await this.leanAuthRtr.verifyPassword(password, DUMMY_ARGON2_HASH);
      throw new UnauthorizedException('Invalid email or password.');
    }

    const passwordValid = await this.leanAuthRtr.verifyPassword(
      password,
      account.passwordHash,
    );
    if (!passwordValid) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (account.mfaEnabled) {
      if (!totpCode) {
        throw new UnauthorizedException('TOTP verification code required.');
      }
      const totpOk = await this.verifyTotpForAccountWithReplayGuard(
        account,
        totpCode,
      );
      if (!totpOk) {
        throw new UnauthorizedException('Invalid TOTP verification code.');
      }
    }

    const memberships = await this.authRbacRepo.listUserMemberships(
      account.userId,
    );
    const defaultMembership =
      memberships.find((m) => m.isDefault) ?? memberships[0] ?? null;

    return this.issueSessionTokens(
      account,
      defaultMembership?.tenantId ?? null,
      meta,
      memberships,
    );
  }

  async refresh(
    refreshToken: string | undefined,
    meta: LoginMeta = {},
  ): Promise<AuthSessionResult> {
    if (!refreshToken) {
      throw new UnauthorizedException('Missing refresh token.');
    }

    const payload = await this.leanAuthRtr.verifyToken(refreshToken);
    if (!payload || payload.typ !== 'refresh') {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }

    // Query session WITHOUT filtering revokedAt: null to detect RTR reuse attacks
    const session = await this.authRbacRepo.findSessionById(payload.sid);
    if (!session || session.userId !== payload.sub) {
      throw new UnauthorizedException('Session is invalid or expired.');
    }

    const incomingHash = this.leanAuthRtr.hashOpaqueToken(refreshToken);
    const isReusedOrMismatch =
      session.revokedAt !== null ||
      session.tokenVersion !== payload.tv ||
      !this.leanAuthRtr.safeEqualHex(incomingHash, session.refreshTokenHash);

    if (isReusedOrMismatch) {
      await this.handleRefreshTokenReuse(
        session.userId,
        session.activeTenantId,
        session.sessionId,
        payload.fid,
      );
      throw new UnauthorizedException('Refresh token reuse detected.');
    }

    if (session.expiresAt.getTime() <= Date.now()) {
      await this.revokeSessionAndCache(session.sessionId);
      throw new UnauthorizedException('Refresh token expired.');
    }

    const account = await this.authRbacRepo.findUserAccountById(session.userId);
    if (
      !account ||
      account.status !== 'ACTIVE' ||
      account.tokenVersion !== payload.tv
    ) {
      await this.revokeSessionAndCache(session.sessionId);
      throw new UnauthorizedException('Account is inactive or token revoked.');
    }

    // Atomic RTR rotation: ensure only one concurrent refresh can consume this session
    if (this.authRbacRepo.atomicRevokeSessionForRefresh) {
      const wonRace = await this.authRbacRepo.atomicRevokeSessionForRefresh(
        session.sessionId,
      );
      if (!wonRace) {
        await this.handleRefreshTokenReuse(
          session.userId,
          session.activeTenantId,
          session.sessionId,
          payload.fid,
        );
        throw new UnauthorizedException('Refresh token reuse detected.');
      }
      await this.markSessionRevokedInCache(session.sessionId);
    } else {
      await this.revokeSessionAndCache(session.sessionId);
    }

    const memberships = await this.authRbacRepo.listUserMemberships(
      account.userId,
    );
    return this.issueSessionTokens(
      account,
      session.activeTenantId,
      meta,
      memberships,
      payload.fid,
    );
  }

  async logout(sessionId?: string | null): Promise<void> {
    if (!sessionId) {
      return;
    }
    await this.revokeSessionAndCache(sessionId);
  }

  async isSessionActive(sessionId: string): Promise<boolean> {
    if (!sessionId) {
      return false;
    }

    // 1. Check fast revocation cache (local + Redis)
    const now = Date.now();
    const cachedExp = this.revokedSessionIds.get(sessionId);
    if (cachedExp !== undefined) {
      if (cachedExp > now) {
        return false;
      }
      this.revokedSessionIds.delete(sessionId);
    }

    const client = this.getRedis();
    if (client) {
      try {
        const revoked = await client.get(`auth:session:revoked:${sessionId}`);
        if (revoked !== null) {
          return false;
        }
      } catch {
        // Fall through to DB check
      }
    }

    // 2. Authoritative DB check
    const active = await this.authRbacRepo.findActiveSessionById(sessionId);
    if (!active) {
      await this.markSessionRevokedInCache(sessionId);
      return false;
    }
    return true;
  }

  async getMe(accessToken: string | undefined): Promise<AuthMeResult> {
    if (!accessToken) {
      throw new UnauthorizedException('Authentication required.');
    }

    const payload = await this.leanAuthRtr.verifyToken(accessToken);
    if (!payload || payload.typ !== 'access') {
      throw new UnauthorizedException('Invalid or expired access token.');
    }

    return this.getMeByUserId(payload.sub, payload.tv, payload.tid ?? null);
  }

  async getMeByUserId(
    userId: string,
    expectedTokenVersion?: number,
    preferredTenantId?: string | null,
  ): Promise<AuthMeResult> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (
      !account ||
      account.status !== 'ACTIVE' ||
      (expectedTokenVersion !== undefined &&
        account.tokenVersion !== expectedTokenVersion)
    ) {
      throw new UnauthorizedException('Account is inactive or token revoked.');
    }

    const memberships = await this.authRbacRepo.listUserMemberships(userId);
    const activeMembership =
      (preferredTenantId
        ? memberships.find(
            (m) => m.tenantId === preferredTenantId && m.status === 'ACTIVE',
          )
        : undefined) ??
      memberships.find((m) => m.isDefault && m.status === 'ACTIVE') ??
      memberships.find((m) => m.status === 'ACTIVE') ??
      memberships[0] ??
      null;

    const activeTenantId = activeMembership?.tenantId ?? null;
    const context = await this.buildAuthContextFields(activeTenantId, userId);

    return {
      user: this.toSafeUser(account),
      memberships,
      ...context,
    };
  }

  async switchTenant(
    userId: string,
    sessionId: string,
    targetTenantId: string,
    meta: LoginMeta = {},
  ): Promise<AuthSessionResult> {
    const memberships = await this.authRbacRepo.listUserMemberships(userId);
    const target = memberships.find(
      (m) => m.tenantId === targetTenantId && m.status === 'ACTIVE',
    );
    if (!target) {
      throw new ForbiddenException(
        'User does not have an active membership in the requested tenant.',
      );
    }

    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    await this.authRbacRepo.updateSessionActiveTenant(sessionId, targetTenantId);
    await this.revokeSessionAndCache(sessionId);

    return this.issueSessionTokens(account, targetTenantId, meta, memberships);
  }

  async validateAccessTokenAccount(
    userId: string,
    tokenVersion: number,
  ): Promise<UserAccountRecord | null> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (
      !account ||
      account.status !== 'ACTIVE' ||
      account.tokenVersion !== tokenVersion
    ) {
      return null;
    }
    return account;
  }

  async getUserRoleKeys(
    tenantId: string | null | undefined,
    userId: string,
  ): Promise<string[]> {
    if (!tenantId) {
      return [];
    }
    const roles = await this.authRbacRepo.findActiveUserRoles(tenantId, userId);
    return roles.map((r) => r.roleName);
  }

  async getActorEmployeeContext(
    tenantId: string | null | undefined,
    userId: string,
  ): Promise<ActorEmployeeContext | null> {
    if (!tenantId || !this.authRbacRepo.findActorEmployeeContext) {
      return null;
    }
    return this.authRbacRepo.findActorEmployeeContext(tenantId, userId);
  }

  async extractSessionIdFromToken(
    token: string | undefined,
  ): Promise<string | null> {
    if (!token) {
      return null;
    }
    const payload = await this.leanAuthRtr.verifyToken(token);
    return payload?.sid ?? null;
  }

  async getCurrentIdentity(
    tenantId?: string,
    userId?: string,
  ): Promise<AuthenticatedIdentityView> {
    if (!tenantId || !userId) {
      return {
        authenticated: false,
        tenantId: tenantId ?? null,
        userId: userId ?? null,
        roleVersion: null,
        roles: [],
      };
    }

    const [activeRoles, roleVersion] = await Promise.all([
      this.authRbacRepo.findActiveUserRoles(tenantId, userId),
      this.authRbacRepo.getTenantRoleVersion(tenantId),
    ]);

    return {
      authenticated: true,
      tenantId,
      userId,
      roleVersion,
      roles: activeRoles.map((r: ActiveUserRoleRecord) => ({
        roleId: r.roleId,
        roleName: r.roleName,
        roleVersion: r.roleVersion,
      })),
    };
  }

  // --- TOTP (otplib@12 sync authenticator with replay protection) ---

  async setupTotp(userId: string): Promise<{
    secret: string;
    otpauthUrl: string;
  }> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    // Never allow overwriting active MFA without step-up verification
    if (account.mfaEnabled) {
      throw new ForbiddenException(
        'MFA is already enabled. Complete step-up verification before reconfiguring TOTP.',
      );
    }

    const secret = authenticator.generateSecret();
    const issuer = process.env.TOTP_ISSUER ?? 'NEXHR';
    const otpauthUrl = authenticator.keyuri(account.email, issuer, secret);
    const encryptedSecret = this.fieldEncryption.encrypt(secret);

    // Store pending secret separately without mutating mfaEnabled / active totpSecretEnc
    await this.authRbacRepo.saveEphemeralEntry(
      `totp:pending:${userId}`,
      encryptedSecret,
      TOTP_PENDING_TTL_SECONDS,
    );
    return { secret, otpauthUrl };
  }

  async verifyAndEnableTotp(
    userId: string,
    code: string,
  ): Promise<{ enabled: boolean }> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const pendingEncrypted = await this.authRbacRepo.consumeEphemeralEntry(
      `totp:pending:${userId}`,
    );
    const candidateEncrypted = pendingEncrypted ?? account.totpSecretEnc;
    if (!candidateEncrypted) {
      throw new BadRequestException('TOTP setup has not been initiated.');
    }

    const secret = this.fieldEncryption.decrypt(candidateEncrypted);
    const verified = this.verifyTotpCode(secret, code);
    if (!verified) {
      // Restore pending secret on invalid code so the user can retry within TTL
      if (pendingEncrypted) {
        await this.authRbacRepo.saveEphemeralEntry(
          `totp:pending:${userId}`,
          pendingEncrypted,
          TOTP_PENDING_TTL_SECONDS,
        );
      }
      throw new UnauthorizedException('Invalid TOTP verification code.');
    }

    const fresh = await this.claimTotpCode(userId, code.trim());
    if (!fresh) {
      throw new UnauthorizedException('TOTP verification code was already used.');
    }

    await this.authRbacRepo.updateUserTotpSecret(
      userId,
      candidateEncrypted,
      true,
    );
    return { enabled: true };
  }

  verifyTotpCode(secret: string, code: string): boolean {
    if (!secret || !code) {
      return false;
    }
    return authenticator.verify({ token: code.trim(), secret });
  }

  // --- WebAuthn Passkeys (@simplewebauthn/server) ---

  async createWebAuthnRegistrationOptions(userId: string) {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const existing = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const options = await this.webAuthnPasskey.createRegistrationOptions(
      account.userId,
      account.email,
      existing,
    );

    await this.authRbacRepo.saveEphemeralEntry(
      `wa:reg:${userId}`,
      options.challenge,
      CHALLENGE_TTL_SECONDS,
    );
    return options;
  }

  async verifyWebAuthnRegistration(
    userId: string,
    response: RegistrationResponseJSON,
  ): Promise<{ verified: boolean; credentialId?: string }> {
    const expectedChallenge = await this.authRbacRepo.consumeEphemeralEntry(
      `wa:reg:${userId}`,
    );
    if (!expectedChallenge) {
      throw new BadRequestException('Registration challenge missing or expired.');
    }

    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const result = await this.webAuthnPasskey.verifyRegistration(
      response,
      expectedChallenge,
    );
    if (!result.verified || !result.credential) {
      throw new UnauthorizedException('WebAuthn registration verification failed.');
    }

    const existing = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const updated = [...existing, result.credential];
    await this.authRbacRepo.updateUserWebAuthnCredentials(
      userId,
      updated,
      BigInt(result.credential.counter),
    );

    return { verified: true, credentialId: result.credential.id };
  }

  async createWebAuthnLoginOptions(email: string) {
    const account = await this.authRbacRepo.findUserAccountByEmail(
      email.trim().toLowerCase(),
    );
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account not found or inactive.');
    }

    const credentials = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const options =
      await this.webAuthnPasskey.createAuthenticationOptions(credentials);

    await this.authRbacRepo.saveEphemeralEntry(
      `wa:auth:${account.userId}`,
      options.challenge,
      CHALLENGE_TTL_SECONDS,
    );
    return options;
  }

  async verifyWebAuthnLogin(
    email: string,
    response: AuthenticationResponseJSON,
    meta: LoginMeta = {},
  ): Promise<AuthSessionResult> {
    const account = await this.authRbacRepo.findUserAccountByEmail(
      email.trim().toLowerCase(),
    );
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account not found or inactive.');
    }

    const expectedChallenge = await this.authRbacRepo.consumeEphemeralEntry(
      `wa:auth:${account.userId}`,
    );
    if (!expectedChallenge) {
      throw new BadRequestException('Authentication challenge missing or expired.');
    }

    const credentials = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const matched = credentials.find((c) => c.id === response.id);
    if (!matched) {
      throw new UnauthorizedException('Unknown passkey credential.');
    }

    const result = await this.webAuthnPasskey.verifyAuthentication(
      response,
      expectedChallenge,
      matched,
      account.userId,
    );
    if (!result.verified) {
      throw new UnauthorizedException(`WebAuthn login failed: ${result.reason}`);
    }

    const nextCredentials = credentials.map((c) =>
      c.id === matched.id ? { ...c, counter: result.newCounter } : c,
    );
    await this.authRbacRepo.updateUserWebAuthnCredentials(
      account.userId,
      nextCredentials,
      BigInt(result.newCounter),
    );

    const memberships = await this.authRbacRepo.listUserMemberships(
      account.userId,
    );
    const defaultMembership =
      memberships.find((m) => m.isDefault) ?? memberships[0] ?? null;

    return this.issueSessionTokens(
      account,
      defaultMembership?.tenantId ?? null,
      meta,
      memberships,
    );
  }

  // --- Telegram Password Reset ---

  async requestTelegramPasswordReset(email: string): Promise<{ ok: boolean }> {
    const account = await this.authRbacRepo.findUserAccountByEmail(
      email.trim().toLowerCase(),
    );
    // Return uniform response to prevent email enumeration
    if (!account || account.status !== 'ACTIVE' || !account.telegramChatId) {
      return { ok: true };
    }

    const otp = String(randomInt(100000, 1000000));
    const otpHash = this.leanAuthRtr.hashOpaqueToken(otp);
    await this.authRbacRepo.saveEphemeralEntry(
      `tg:reset:${account.userId}`,
      otpHash,
      PASSWORD_RESET_TTL_SECONDS,
    );

    // Enqueue OTP delivery into telegram_outbox for the user's active tenant
    if (this.authRbacRepo.enqueueTelegramOtp) {
      const memberships = await this.authRbacRepo.listUserMemberships(
        account.userId,
      );
      const targetMembership =
        memberships.find((m) => m.isDefault && m.status === 'ACTIVE') ??
        memberships.find((m) => m.status === 'ACTIVE') ??
        null;
      if (targetMembership) {
        await this.authRbacRepo.enqueueTelegramOtp({
          tenantId: targetMembership.tenantId,
          chatId: account.telegramChatId,
          otp,
          dedupeKey: `pwreset:${account.userId}:${randomUUID()}`,
          expiresInSeconds: PASSWORD_RESET_TTL_SECONDS,
        });
      }
    }

    return { ok: true };
  }

  async confirmTelegramPasswordReset(
    email: string,
    otp: string,
    newPassword: string,
  ): Promise<{ ok: boolean }> {
    const account = await this.authRbacRepo.findUserAccountByEmail(
      email.trim().toLowerCase(),
    );
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Invalid reset code.');
    }

    const storedHash = await this.authRbacRepo.consumeEphemeralEntry(
      `tg:reset:${account.userId}`,
    );
    if (!storedHash) {
      throw new UnauthorizedException('Reset code missing or expired.');
    }

    const incomingHash = this.leanAuthRtr.hashOpaqueToken(otp.trim());
    if (!this.leanAuthRtr.safeEqualHex(incomingHash, storedHash)) {
      throw new UnauthorizedException('Invalid reset code.');
    }

    const passwordHash = await this.leanAuthRtr.hashPassword(newPassword);
    await this.authRbacRepo.updateUserPasswordHash(account.userId, passwordHash);
    await this.authRbacRepo.revokeSessionFamily(account.userId);
    return { ok: true };
  }

  // --- Roles / Grants / RBAC / Break-Glass ---

  async listRoles(tenantId: string): Promise<RoleRecord[]> {
    return this.authRbacRepo.listRoles(tenantId);
  }

  async createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
  ): Promise<RoleRecord> {
    const role = await this.authRbacRepo.createRole(
      tenantId,
      roleName,
      permissionStrings,
    );
    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    return role;
  }

  async replaceRoleGrants(
    tenantId: string,
    roleId: string,
    grants: RoleGrantInput[],
  ): Promise<RoleGrantRecord[]> {
    const updated = await this.authRbacRepo.replaceRoleGrants(
      tenantId,
      roleId,
      grants,
    );
    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    return updated;
  }

  async explainPermission(
    request: PermissionEvaluationRequest,
  ): Promise<PermissionEvaluationExplanation> {
    return this.dynamicRbac.evaluatePermission(request);
  }

  async listBreakGlassLeases(tenantId: string): Promise<BreakGlassLeaseRecord[]> {
    return this.breakGlassJit.listLeases(tenantId);
  }

  async requestBreakGlassLease(
    input: RequestBreakGlassLeaseInput,
  ): Promise<BreakGlassLeaseRecord> {
    return this.breakGlassJit.requestEmergencyLease(input);
  }

  async approveBreakGlassLease(
    tenantId: string,
    leaseId: string,
    approverUserId: string,
  ): Promise<BreakGlassLeaseRecord> {
    return this.breakGlassJit.approveEmergencyLease(
      tenantId,
      leaseId,
      approverUserId,
    );
  }

  getSubModules(): {
    leanAuthRtr: LeanNestAuthRtrService;
    webAuthnPasskey: WebAuthnPasskeyService;
    dynamicRbac: DynamicRbacEngineService;
    breakGlassJit: BreakGlassJitService;
  } {
    return {
      leanAuthRtr: this.leanAuthRtr,
      webAuthnPasskey: this.webAuthnPasskey,
      dynamicRbac: this.dynamicRbac,
      breakGlassJit: this.breakGlassJit,
    };
  }

  private async buildAuthContextFields(
    activeTenantId: string | null,
    userId: string,
  ): Promise<AuthContextFields> {
    if (!activeTenantId) {
      return {
        activeTenantId: null,
        roleKeys: [],
        permissions: [],
        employeeId: null,
      };
    }

    const [{ roleKeys, permissions }, actorCtx] = await Promise.all([
      this.dynamicRbac.getEffectivePermissions(activeTenantId, userId),
      this.getActorEmployeeContext(activeTenantId, userId),
    ]);

    return {
      activeTenantId,
      roleKeys,
      permissions,
      employeeId: actorCtx?.employeeId ?? null,
    };
  }

  private async revokeSessionAndCache(sessionId: string): Promise<void> {
    await this.authRbacRepo.revokeSession(sessionId);
    await this.markSessionRevokedInCache(sessionId);
  }

  private async markSessionRevokedInCache(sessionId: string): Promise<void> {
    const expiresAt = Date.now() + SESSION_REVOKED_CACHE_TTL_SECONDS * 1000;
    this.revokedSessionIds.set(sessionId, expiresAt);

    // Opportunistic prune so map stays bounded
    if (this.revokedSessionIds.size > 10_000) {
      const now = Date.now();
      for (const [k, exp] of this.revokedSessionIds) {
        if (exp <= now) {
          this.revokedSessionIds.delete(k);
        }
      }
    }

    const client = this.getRedis();
    if (client) {
      await client
        .set(
          `auth:session:revoked:${sessionId}`,
          '1',
          'EX',
          SESSION_REVOKED_CACHE_TTL_SECONDS,
        )
        .catch(() => {});
    }
  }

  private async claimTotpCode(userId: string, code: string): Promise<boolean> {
    const key = `totp:used:${userId}:${code}`;
    const client = this.getRedis();
    if (client) {
      try {
        const res = await client.set(
          key,
          '1',
          'EX',
          TOTP_REPLAY_TTL_SECONDS,
          'NX',
        );
        return res === 'OK';
      } catch {
        // Fall through to in-memory replay guard
      }
    }

    const now = Date.now();
    const existing = this.usedTotpCodes.get(key);
    if (existing !== undefined && existing > now) {
      return false;
    }
    this.usedTotpCodes.set(key, now + TOTP_REPLAY_TTL_SECONDS * 1000);
    return true;
  }

  private async verifyTotpForAccountWithReplayGuard(
    account: UserAccountRecord,
    code: string,
  ): Promise<boolean> {
    if (!account.totpSecretEnc) {
      return false;
    }
    const secret = this.fieldEncryption.decrypt(account.totpSecretEnc);
    if (!this.verifyTotpCode(secret, code)) {
      return false;
    }
    return this.claimTotpCode(account.userId, code.trim());
  }

  private async handleRefreshTokenReuse(
    userId: string,
    tenantId: string | null,
    sessionId: string,
    familyId?: string,
  ): Promise<void> {
    await this.authRbacRepo.revokeSessionFamily(userId, familyId);
    await this.markSessionRevokedInCache(sessionId);
    await this.authRbacRepo.incrementUserTokenVersion(userId);
    if (tenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId,
        actorUserId: userId,
        action: 'RTR_REUSE_DETECTED',
        entityType: 'USER_SESSION',
        entityId: sessionId,
        summaryEn:
          'Refresh token reuse detected; session family revoked and tokenVersion incremented.',
        details: {
          sessionId,
          familyId: familyId ?? null,
          userId,
        },
      });
    }
  }

  private parseStoredCredentials(raw: unknown): StoredPasskeyCredential[] {
    if (!Array.isArray(raw)) {
      return [];
    }
    return raw.filter(
      (item): item is StoredPasskeyCredential =>
        item !== null &&
        typeof item === 'object' &&
        typeof (item as { id?: unknown }).id === 'string' &&
        typeof (item as { publicKeyB64?: unknown }).publicKeyB64 === 'string',
    );
  }

  private async issueSessionTokens(
    account: UserAccountRecord,
    activeTenantId: string | null,
    meta: LoginMeta,
    memberships: UserMembershipSummary[],
    familyId?: string,
  ): Promise<AuthSessionResult> {
    const policy = this.leanAuthRtr.getTokenPolicy();
    const sessionId = randomUUID();
    const resolvedFamilyId = familyId ?? randomUUID();
    const refreshTtlSeconds = policy.refreshTtlDays * 24 * 60 * 60;
    const expiresAt = new Date(Date.now() + refreshTtlSeconds * 1000);

    const refreshToken = await this.leanAuthRtr.signToken(
      {
        sub: account.userId,
        sid: sessionId,
        typ: 'refresh',
        tv: account.tokenVersion,
        tid: activeTenantId,
        fid: resolvedFamilyId,
      },
      refreshTtlSeconds,
    );

    const accessToken = await this.leanAuthRtr.signToken(
      {
        sub: account.userId,
        sid: sessionId,
        typ: 'access',
        tv: account.tokenVersion,
        email: account.email,
        tid: activeTenantId,
        fid: resolvedFamilyId,
      },
      policy.accessTtlSeconds,
    );

    const csrfToken = this.leanAuthRtr.generateCsrfToken();

    await this.authRbacRepo.createUserSession({
      sessionId,
      userId: account.userId,
      activeTenantId,
      refreshTokenHash: this.leanAuthRtr.hashOpaqueToken(refreshToken),
      tokenVersion: account.tokenVersion,
      userAgent: meta.userAgent ?? null,
      ipAddress: meta.ipAddress ?? null,
      expiresAt,
    });

    const context = await this.buildAuthContextFields(
      activeTenantId,
      account.userId,
    );

    return {
      user: this.toSafeUser(account),
      accessToken,
      refreshToken,
      csrfToken,
      sessionId,
      memberships,
      ...context,
    };
  }

  private toSafeUser(account: UserAccountRecord): SafeUserView {
    return {
      userId: account.userId,
      email: account.email,
      mfaEnabled: account.mfaEnabled,
      isSystemPrincipal: account.isSystemPrincipal,
      status: account.status,
    };
  }
}
