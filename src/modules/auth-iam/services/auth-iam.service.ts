import { createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  Optional,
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
  CORE_QUEUE_NAMES,
  NOTIFICATIONS_QUEUE,
  getQueueDefaultJobOptions,
} from '../../../core/queues/queues.tokens';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
  type ActorEmployeeContext,
  type BreakGlassLeaseRecord,
  type IAuthRbacRepository,
  type RoleGrantInput,
  type RoleGrantRecord,
  type RoleRecord,
  type ScopeTierType,
  type UserAccountRecord,
  type UserMembershipSummary,
  type UserRoleScopeBindings,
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
import { RbacSafetyGuardService } from './sub-modules/rbac-safety-guard.service';
import {
  UserPreferencesBrandingService,
  buildTenantBrandingHydration,
  normalizeUserPreferences,
  type ResolvedUserPreferences,
  type TenantBrandingHydrationView,
  type UserPreferencesPatch,
} from './sub-modules/user-preferences-branding.service';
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
  scopeByTarget?: Record<string, ScopeTierType>;
  scopeBindings?: UserRoleScopeBindings | null;
  piiTiers?: {
    identityBanking: boolean;
    compensationPayroll: boolean;
  };
  rbacVersion?: number;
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
  preferences: ResolvedUserPreferences;
  tenantBranding: TenantBrandingHydrationView | null;
}

export interface LoginMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

export interface WebAuthnCredentialSummaryView {
  credentialId: string;
  deviceName: string | null;
  transports: string[];
  createdAt: string;
  lastUsedAt: string | null;
}

export interface RoleWithGrantsView extends RoleRecord {
  grants: RoleGrantRecord[];
}

export interface NotificationsQueueLike {
  add(
    name: string,
    data: { tenantId: string; outboxId?: string; batchSize?: number },
    opts?: Record<string, unknown>,
  ): Promise<unknown>;
}

interface StoredTelegramResetOtpState {
  otpHash: string;
  attempts: number;
}

const CHALLENGE_TTL_SECONDS = 300;
const PASSWORD_RESET_TTL_SECONDS = 600;
const MAX_PASSWORD_RESET_OTP_ATTEMPTS = 5;
const TOTP_PENDING_TTL_SECONDS = 600;
const TOTP_REPLAY_TTL_SECONDS = 90; // Covers full RFC 6238 ±1 step (90s) replay window
const RESET_CODE_INVALID_MESSAGE =
  'Reset code is invalid, missing or expired.';

const totpVerifier = authenticator.clone({ window: 1 });

export const MAX_FAILED_LOGIN_ATTEMPTS = 5;
export const BASE_LOCKOUT_MINUTES = 15;
export const MAX_LOCKOUT_MINUTES = 240;

// Pre-computed canonical 32-byte-digest Argon2id hash (m=65536,t=3,p=1) to
// equalize login timing for unknown/inactive/locked emails.
const DUMMY_ARGON2_HASH =
  '$argon2id$v=19$m=65536,t=3,p=1$CrUvHf4uZgfAkKpt+zIDYA$CDaOxi2UKK0ScV+Eol4pb4+S8SxIG6sGnxiYyM1qxXk';

function deriveDomainSeparatedSecret(): string {
  const baseSecret =
    process.env.PII_ENCRYPTION_KEY?.trim() ||
    process.env.TELEGRAM_BOT_SECRET_KEY?.trim() ||
    randomBytes(32).toString('hex');
  return createHmac('sha256', baseSecret)
    .update('nexhr:auth-iam:enum-and-otp-hmac:v1')
    .digest('hex');
}

@Injectable()
export class AuthIamService implements OnModuleDestroy {
  private redis: Redis | null = null;
  private redisAttempted = false;
  private readonly revokedSessionIds = new Map<string, number>();
  private readonly usedTotpCodes = new Map<string, number>();
  private readonly enumMaskSecret = deriveDomainSeparatedSecret();

  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
    private readonly webAuthnPasskey: WebAuthnPasskeyService,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly breakGlassJit: BreakGlassJitService,
    private readonly fieldEncryption: FieldEncryptionService,
    @Optional()
    @Inject(NOTIFICATIONS_QUEUE)
    private readonly notificationsQueue?: NotificationsQueueLike,
    @Optional()
    private readonly rbacSafetyGuard?: RbacSafetyGuardService,
    @Optional()
    private readonly userPreferencesBranding?: UserPreferencesBrandingService,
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

  computeLockoutUntil(
    failedAttempts: number,
    nowMs = Date.now(),
  ): Date | null {
    if (failedAttempts < MAX_FAILED_LOGIN_ATTEMPTS) {
      return null;
    }
    const exponent = Math.min(failedAttempts - MAX_FAILED_LOGIN_ATTEMPTS, 4);
    const lockoutMinutes = Math.min(
      BASE_LOCKOUT_MINUTES * 2 ** exponent,
      MAX_LOCKOUT_MINUTES,
    );
    return new Date(nowMs + lockoutMinutes * 60_000);
  }

  private isAccountLocked(account: UserAccountRecord, nowMs = Date.now()): boolean {
    return Boolean(
      account.lockedUntil && account.lockedUntil.getTime() > nowMs,
    );
  }

  private async recordAccountLoginFailure(
    account: UserAccountRecord,
    reason: 'INVALID_PASSWORD' | 'INVALID_TOTP' | 'INVALID_PASSKEY',
  ): Promise<{ failedLoginAttempts: number; lockedUntil: Date | null }> {
    const nextAttempts = (account.failedLoginAttempts ?? 0) + 1;
    const lockedUntil = this.computeLockoutUntil(nextAttempts);

    account.failedLoginAttempts = nextAttempts;
    account.lockedUntil = lockedUntil;

    if (this.authRbacRepo.recordFailedLoginAttempt) {
      await this.authRbacRepo.recordFailedLoginAttempt(
        account.userId,
        nextAttempts,
        lockedUntil,
      );
    }

    if (lockedUntil) {
      const tenantId = await this.resolveDefaultTenantId(account.userId);
      if (tenantId) {
        await this.authRbacRepo.logSecurityEvent({
          tenantId,
          actorUserId: account.userId,
          action: 'ACCOUNT_LOCKED',
          entityType: 'USER_ACCOUNT',
          entityId: account.userId,
          summaryEn: `User account temporarily locked after ${nextAttempts} consecutive failed ${reason} attempts.`,
          details: {
            userId: account.userId,
            reason,
            failedLoginAttempts: nextAttempts,
            lockedUntil: lockedUntil.toISOString(),
          },
        });
      }
    }

    return { failedLoginAttempts: nextAttempts, lockedUntil };
  }

  private async resetAccountLoginFailures(
    account: UserAccountRecord,
  ): Promise<void> {
    if ((account.failedLoginAttempts ?? 0) === 0 && !account.lockedUntil) {
      return;
    }
    account.failedLoginAttempts = 0;
    account.lockedUntil = null;
    if (this.authRbacRepo.resetFailedLoginAttempts) {
      await this.authRbacRepo.resetFailedLoginAttempts(account.userId);
    }
  }

  private filterActiveMemberships(
    memberships: UserMembershipSummary[],
  ): UserMembershipSummary[] {
    return memberships.filter(
      (m) =>
        m.status === 'ACTIVE' &&
        (m.tenantStatus === undefined || m.tenantStatus === 'ACTIVE'),
    );
  }

  private buildTotpAad(userId: string): string {
    return FieldEncryptionService.formatAad(
      userId,
      'user_accounts',
      'totp_secret_enc',
    );
  }

  private getSessionRevokedCacheTtlSeconds(): number {
    return Math.max(60, this.leanAuthRtr.getTokenPolicy().accessTtlSeconds);
  }

  private hashResetOtp(userId: string, otp: string): string {
    return createHmac('sha256', this.enumMaskSecret)
      .update(`tg:reset:${userId}:${otp}`)
      .digest('hex');
  }

  private async resolveDefaultTenantId(
    userId: string,
    preferredTenantId?: string | null,
  ): Promise<string | null> {
    if (preferredTenantId) {
      return preferredTenantId;
    }
    const activeMemberships = this.filterActiveMemberships(
      await this.authRbacRepo.listUserMemberships(userId),
    );
    const active =
      activeMemberships.find((m) => m.isDefault) ??
      activeMemberships[0] ??
      null;
    return active?.tenantId ?? null;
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

    if (this.isAccountLocked(account)) {
      await this.leanAuthRtr.verifyPassword(password, DUMMY_ARGON2_HASH);
      throw new UnauthorizedException(
        'Account is temporarily locked due to multiple failed login attempts.',
      );
    }

    const passwordValid = await this.leanAuthRtr.verifyPassword(
      password,
      account.passwordHash,
    );
    if (!passwordValid) {
      await this.recordAccountLoginFailure(account, 'INVALID_PASSWORD');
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
        await this.recordAccountLoginFailure(account, 'INVALID_TOTP');
        throw new UnauthorizedException('Invalid TOTP verification code.');
      }
    }

    await this.resetAccountLoginFailures(account);

    const memberships = this.filterActiveMemberships(
      await this.authRbacRepo.listUserMemberships(account.userId),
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

    const resolvedFamilyId = session.familyId ?? payload.fid;
    const incomingHash = this.leanAuthRtr.hashOpaqueToken(refreshToken);
    const isReusedOrMismatch =
      session.revokedAt !== null ||
      session.tokenVersion !== payload.tv ||
      Boolean(session.familyId && payload.fid && session.familyId !== payload.fid) ||
      !this.leanAuthRtr.safeEqualHex(incomingHash, session.refreshTokenHash);

    if (isReusedOrMismatch) {
      await this.handleRefreshTokenReuse(
        session.userId,
        session.activeTenantId,
        session.sessionId,
        resolvedFamilyId ?? undefined,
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
          resolvedFamilyId ?? undefined,
        );
        throw new UnauthorizedException('Refresh token reuse detected.');
      }
      await this.markSessionRevokedInCache(session.sessionId);
    } else {
      await this.revokeSessionAndCache(session.sessionId);
    }

    const activeMemberships = this.filterActiveMemberships(
      await this.authRbacRepo.listUserMemberships(account.userId),
    );
    const nextTenantId =
      session.activeTenantId &&
      activeMemberships.some((m) => m.tenantId === session.activeTenantId)
        ? session.activeTenantId
        : (activeMemberships.find((m) => m.isDefault)?.tenantId ??
          activeMemberships[0]?.tenantId ??
          null);
    return this.issueSessionTokens(
      account,
      nextTenantId,
      meta,
      activeMemberships,
      resolvedFamilyId ?? undefined,
    );
  }

  async logout(sessionId?: string | null): Promise<void> {
    if (!sessionId) {
      return;
    }

    const session = await this.authRbacRepo.findSessionById(sessionId);
    if (!session) {
      await this.revokeSessionAndCache(sessionId);
      return;
    }

    const revokedIds: string[] = [];
    if (session.familyId) {
      const familyRevoked = await this.authRbacRepo.revokeSessionFamily(
        session.userId,
        session.familyId,
      );
      if (Array.isArray(familyRevoked)) {
        revokedIds.push(...familyRevoked);
      }
      if (session.revokedAt === null && !revokedIds.includes(sessionId)) {
        await this.authRbacRepo.revokeSession(sessionId);
        revokedIds.push(sessionId);
      }
      await this.markSessionRevokedInCache(sessionId);
      for (const sid of revokedIds) {
        await this.markSessionRevokedInCache(sid);
      }
    } else {
      await this.revokeSessionAndCache(sessionId);
      revokedIds.push(sessionId);
    }

    const auditTenantId =
      session.activeTenantId ??
      (await this.resolveDefaultTenantId(session.userId));
    if (auditTenantId) {
      await this.authRbacRepo
        .logSecurityEvent({
          tenantId: auditTenantId,
          actorUserId: session.userId,
          action: 'USER_LOGOUT',
          entityType: 'USER_SESSION',
          entityId: session.sessionId,
          summaryEn: session.familyId
            ? 'User logged out; session family revoked.'
            : 'User logged out; active session revoked.',
          details: {
            sessionId: session.sessionId,
            familyId: session.familyId ?? null,
            revokedSessionCount: revokedIds.length,
          },
        })
        .catch(() => {
          // Never block logout cookie clearing if audit logging encounters transient error
        });
    }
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

    const sessionActive = await this.isSessionActive(payload.sid);
    if (!sessionActive) {
      throw new UnauthorizedException('Session has been revoked or expired.');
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

    const memberships = this.filterActiveMemberships(
      await this.authRbacRepo.listUserMemberships(userId),
    );
    const activeMembership =
      (preferredTenantId
        ? memberships.find((m) => m.tenantId === preferredTenantId)
        : undefined) ??
      memberships.find((m) => m.isDefault) ??
      memberships[0] ??
      null;

    const activeTenantId = activeMembership?.tenantId ?? null;
    const [context, tenantBranding] = await Promise.all([
      this.buildAuthContextFields(activeTenantId, userId),
      this.resolveTenantBrandingForMe(activeTenantId),
    ]);

    return {
      user: this.toSafeUser(account),
      memberships,
      preferences: normalizeUserPreferences(account.preferencesJson),
      tenantBranding,
      ...context,
    };
  }

  private async resolveTenantBrandingForMe(
    tenantId: string | null,
  ): Promise<TenantBrandingHydrationView | null> {
    if (!tenantId) {
      return null;
    }
    if (this.userPreferencesBranding) {
      return this.userPreferencesBranding.resolveTenantBranding(tenantId);
    }
    if (typeof this.authRbacRepo.findTenantBrandingById === 'function') {
      const tenant = await this.authRbacRepo.findTenantBrandingById(tenantId);
      return tenant ? buildTenantBrandingHydration(tenant) : null;
    }
    return null;
  }

  async getUserPreferences(userId: string): Promise<ResolvedUserPreferences> {
    if (this.userPreferencesBranding) {
      return this.userPreferencesBranding.getUserPreferences(userId);
    }
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive or not found.');
    }
    return normalizeUserPreferences(account.preferencesJson);
  }

  async updateUserPreferences(
    userId: string,
    patch: UserPreferencesPatch,
  ): Promise<ResolvedUserPreferences> {
    if (this.userPreferencesBranding) {
      return this.userPreferencesBranding.updateUserPreferences(userId, patch);
    }
    const fallback = new UserPreferencesBrandingService(this.authRbacRepo);
    return fallback.updateUserPreferences(userId, patch);
  }

  async switchTenant(
    userId: string,
    sessionId: string,
    targetTenantId: string,
    meta: LoginMeta = {},
  ): Promise<AuthSessionResult> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const existingSession = await this.authRbacRepo.findSessionById(sessionId);
    if (
      !existingSession ||
      existingSession.userId !== userId ||
      existingSession.revokedAt !== null ||
      existingSession.tokenVersion !== account.tokenVersion
    ) {
      throw new UnauthorizedException('Session is invalid or revoked.');
    }

    if (existingSession.expiresAt.getTime() <= Date.now()) {
      await this.revokeSessionAndCache(sessionId);
      throw new UnauthorizedException('Session is invalid or expired.');
    }

    const memberships = this.filterActiveMemberships(
      await this.authRbacRepo.listUserMemberships(userId),
    );
    const target = memberships.find((m) => m.tenantId === targetTenantId);
    if (!target) {
      if (existingSession.activeTenantId) {
        await this.authRbacRepo
          .logSecurityEvent({
            tenantId: existingSession.activeTenantId,
            actorUserId: userId,
            action: 'TENANT_SWITCH_DENIED',
            entityType: 'USER_SESSION',
            entityId: sessionId,
            summaryEn:
              'Tenant switch denied: user does not hold an active membership in target tenant.',
            details: {
              userId,
              sessionId,
              previousTenantId: existingSession.activeTenantId,
              requestedTenantId: targetTenantId,
              ipAddress: meta.ipAddress ?? null,
              userAgent: meta.userAgent ?? null,
            },
          })
          .catch(() => {});
      }
      throw new ForbiddenException(
        'User does not have an active membership in the requested tenant.',
      );
    }

    if (this.authRbacRepo.atomicRevokeSessionForRefresh) {
      const wonRace =
        await this.authRbacRepo.atomicRevokeSessionForRefresh(sessionId);
      if (!wonRace) {
        throw new UnauthorizedException('Session has already been rotated.');
      }
      await this.markSessionRevokedInCache(sessionId);
    } else {
      await this.authRbacRepo.updateSessionActiveTenant(
        sessionId,
        targetTenantId,
      );
      await this.revokeSessionAndCache(sessionId);
    }

    const nextSession = await this.issueSessionTokens(
      account,
      targetTenantId,
      meta,
      memberships,
      existingSession.familyId ?? undefined,
    );

    await this.authRbacRepo.logSecurityEvent({
      tenantId: targetTenantId,
      actorUserId: userId,
      action: 'TENANT_SWITCHED',
      entityType: 'USER_SESSION',
      entityId: nextSession.sessionId,
      summaryEn: `User switched active tenant to ${targetTenantId}.`,
      details: {
        userId,
        previousTenantId: existingSession.activeTenantId,
        targetTenantId,
        previousSessionId: sessionId,
        newSessionId: nextSession.sessionId,
        familyId: existingSession.familyId ?? null,
        ipAddress: meta.ipAddress ?? null,
        userAgent: meta.userAgent ?? null,
      },
    });

    return nextSession;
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
    options?: { allowExpired?: boolean },
  ): Promise<string | null> {
    if (!token) {
      return null;
    }
    const payload = options?.allowExpired
      ? await this.leanAuthRtr.verifyTokenAllowExpired(token)
      : await this.leanAuthRtr.verifyToken(token);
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

  async setupTotp(
    userId: string,
    currentPassword?: string,
  ): Promise<{
    secret: string;
    otpauthUrl: string;
  }> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    if (this.isAccountLocked(account)) {
      throw new UnauthorizedException(
        'Account is temporarily locked due to multiple failed login attempts.',
      );
    }

    // Never allow overwriting active MFA without disabling via step-up first
    if (account.mfaEnabled) {
      throw new ForbiddenException(
        'MFA is already enabled. Complete step-up verification before reconfiguring TOTP.',
      );
    }

    if (currentPassword !== undefined) {
      const validPassword = await this.leanAuthRtr.verifyPassword(
        currentPassword,
        account.passwordHash,
      );
      if (!validPassword) {
        await this.recordAccountLoginFailure(account, 'INVALID_PASSWORD');
        throw new UnauthorizedException('Invalid current password.');
      }
    }

    const secret = authenticator.generateSecret();
    const issuer = process.env.TOTP_ISSUER ?? 'NEXHR';
    const otpauthUrl = authenticator.keyuri(account.email, issuer, secret);
    const encryptedSecret = this.fieldEncryption.encrypt(
      secret,
      this.buildTotpAad(userId),
    );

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

    if (this.isAccountLocked(account)) {
      throw new UnauthorizedException(
        'Account is temporarily locked due to multiple failed login attempts.',
      );
    }

    if (account.mfaEnabled) {
      throw new BadRequestException('TOTP MFA is already enabled.');
    }

    const pendingKey = `totp:pending:${userId}`;
    let pendingEncrypted: string | null = null;
    let usedReadWithoutConsume = false;
    if (this.authRbacRepo.getEphemeralEntry) {
      const snapshot = await this.authRbacRepo.getEphemeralEntry(pendingKey);
      pendingEncrypted = snapshot?.value ?? null;
      usedReadWithoutConsume = true;
    } else {
      pendingEncrypted =
        await this.authRbacRepo.consumeEphemeralEntry(pendingKey);
    }

    const candidateEncrypted = pendingEncrypted ?? account.totpSecretEnc;
    if (!candidateEncrypted) {
      throw new BadRequestException('TOTP setup has not been initiated.');
    }

    const secret = this.fieldEncryption.decrypt(
      candidateEncrypted,
      this.buildTotpAad(userId),
    );
    const verified = this.verifyTotpCode(secret, code);
    if (!verified) {
      // Only restore if fallback repo lacked getEphemeralEntry; otherwise leave
      // original pending TTL untouched so attackers cannot extend expiry!
      if (pendingEncrypted && !usedReadWithoutConsume) {
        await this.authRbacRepo.saveEphemeralEntry(
          pendingKey,
          pendingEncrypted,
          TOTP_PENDING_TTL_SECONDS,
        );
      }
      await this.recordAccountLoginFailure(account, 'INVALID_TOTP');
      throw new UnauthorizedException('Invalid TOTP verification code.');
    }

    const fresh = await this.claimTotpCode(userId, code.trim());
    if (!fresh) {
      throw new UnauthorizedException('TOTP verification code was already used.');
    }

    if (usedReadWithoutConsume && pendingEncrypted) {
      const consumed =
        await this.authRbacRepo.consumeEphemeralEntry(pendingKey);
      if (!consumed) {
        throw new BadRequestException('TOTP setup expired or already completed.');
      }
    }

    await this.resetAccountLoginFailures(account);
    await this.authRbacRepo.updateUserTotpSecret(
      userId,
      candidateEncrypted,
      true,
    );

    const resolvedTenantId = await this.resolveDefaultTenantId(userId);
    if (resolvedTenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: resolvedTenantId,
        actorUserId: userId,
        action: 'TOTP_MFA_ENABLED',
        entityType: 'USER_ACCOUNT',
        entityId: userId,
        summaryEn: 'TOTP MFA verified and enabled for user account.',
        details: {
          userId,
          mfaEnabled: true,
        },
      });
    }

    return { enabled: true };
  }

  async disableTotp(
    userId: string,
    password: string,
    totpCode: string,
    activeTenantId?: string | null,
  ): Promise<{ ok: boolean; enabled: boolean }> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    if (this.isAccountLocked(account)) {
      await this.leanAuthRtr.verifyPassword(password, DUMMY_ARGON2_HASH);
      throw new UnauthorizedException(
        'Account is temporarily locked due to multiple failed login attempts.',
      );
    }

    if (!account.mfaEnabled || !account.totpSecretEnc) {
      throw new BadRequestException('TOTP MFA is not currently enabled.');
    }

    const passwordValid = await this.leanAuthRtr.verifyPassword(
      password,
      account.passwordHash,
    );
    if (!passwordValid) {
      await this.recordAccountLoginFailure(account, 'INVALID_PASSWORD');
      throw new UnauthorizedException(
        'Invalid password or TOTP verification code.',
      );
    }

    const totpValid = await this.verifyTotpForAccountWithReplayGuard(
      account,
      totpCode,
    );
    if (!totpValid) {
      await this.recordAccountLoginFailure(account, 'INVALID_TOTP');
      throw new UnauthorizedException(
        'Invalid password or TOTP verification code.',
      );
    }

    await this.resetAccountLoginFailures(account);
    await this.authRbacRepo.updateUserTotpSecret(userId, null, false);
    if (this.authRbacRepo.deleteEphemeralEntry) {
      await this.authRbacRepo
        .deleteEphemeralEntry(`totp:pending:${userId}`)
        .catch(() => {});
    } else {
      await this.authRbacRepo
        .consumeEphemeralEntry(`totp:pending:${userId}`)
        .catch(() => {});
    }

    const resolvedTenantId = await this.resolveDefaultTenantId(
      userId,
      activeTenantId,
    );
    if (resolvedTenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: resolvedTenantId,
        actorUserId: userId,
        action: 'TOTP_MFA_DISABLED',
        entityType: 'USER_ACCOUNT',
        entityId: userId,
        summaryEn:
          'TOTP MFA disabled after step-up password and TOTP code verification.',
        details: {
          userId,
          mfaEnabled: false,
        },
      });
    }

    return { ok: true, enabled: false };
  }

  verifyTotpCode(secret: string, code: string): boolean {
    if (!secret || !code) {
      return false;
    }
    return totpVerifier.verify({ token: code.trim(), secret });
  }

  // --- WebAuthn Passkeys (@simplewebauthn/server) ---

  async listWebAuthnCredentials(
    userId: string,
  ): Promise<WebAuthnCredentialSummaryView[]> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const stored = this.parseStoredCredentials(account.webauthnCredentialsJson);
    return stored.map((cred) => ({
      credentialId: cred.id,
      deviceName: cred.deviceName ?? cred.deviceType ?? null,
      transports: Array.isArray(cred.transports) ? [...cred.transports] : [],
      createdAt: cred.createdAt,
      lastUsedAt: cred.lastUsedAt ?? null,
    }));
  }

  async deleteWebAuthnCredential(
    userId: string,
    credentialId: string,
    activeTenantId?: string | null,
  ): Promise<{ ok: boolean }> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const trimmedId = credentialId.trim();
    if (!trimmedId) {
      throw new BadRequestException('Credential ID is required.');
    }

    const existing = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const remaining = existing.filter((cred) => cred.id !== trimmedId);
    if (remaining.length === existing.length) {
      throw new NotFoundException('Passkey credential not found.');
    }

    await this.authRbacRepo.updateUserWebAuthnCredentials(
      userId,
      remaining,
      account.passkeySignCount,
    );

    const resolvedTenantId = await this.resolveDefaultTenantId(
      userId,
      activeTenantId,
    );
    if (resolvedTenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: resolvedTenantId,
        actorUserId: userId,
        action: 'PASSKEY_REVOKED',
        entityType: 'WEBAUTHN_CREDENTIAL',
        entityId: trimmedId,
        summaryEn: 'User deleted enrolled WebAuthn passkey credential.',
        details: {
          userId,
          credentialId: trimmedId,
          remainingCredentialsCount: remaining.length,
        },
      });
    }

    return { ok: true };
  }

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
    deviceName?: string,
  ): Promise<{ verified: boolean; credentialId?: string }> {
    const expectedChallenge = await this.authRbacRepo.consumeEphemeralEntry(
      `wa:reg:${userId}`,
    );
    if (!expectedChallenge) {
      throw new BadRequestException(
        'Registration challenge missing or expired.',
      );
    }

    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const result = await this.webAuthnPasskey.verifyRegistration(
      response,
      expectedChallenge,
      deviceName,
    );
    if (!result.verified || !result.credential) {
      throw new UnauthorizedException(
        'WebAuthn registration verification failed.',
      );
    }

    const existing = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const updated = [
      ...existing.filter((c) => c.id !== result.credential!.id),
      result.credential,
    ];
    await this.authRbacRepo.updateUserWebAuthnCredentials(
      userId,
      updated,
      BigInt(result.credential.counter),
    );

    const resolvedTenantId = await this.resolveDefaultTenantId(userId);
    if (resolvedTenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: resolvedTenantId,
        actorUserId: userId,
        action: 'PASSKEY_REGISTERED',
        entityType: 'WEBAUTHN_CREDENTIAL',
        entityId: result.credential.id,
        summaryEn: 'User enrolled a new WebAuthn passkey credential.',
        details: {
          userId,
          credentialId: result.credential.id,
          deviceName: result.credential.deviceName ?? null,
          totalCredentialsCount: updated.length,
        },
      });
    }

    return { verified: true, credentialId: result.credential.id };
  }

  private deriveMaskCredentialDescriptor(normalizedEmail: string): {
    id: string;
    transports: Array<'internal' | 'hybrid'>;
  } {
    const pseudoId = createHmac('sha256', this.enumMaskSecret)
      .update(`wa:enum-mask:${normalizedEmail}`)
      .digest('base64url');
    return {
      id: pseudoId,
      transports: ['internal', 'hybrid'],
    };
  }

  async createWebAuthnLoginOptions(email: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const account =
      await this.authRbacRepo.findUserAccountByEmail(normalizedEmail);

    // Prevent email & passkey enumeration: return indistinguishable challenge options
    // with deterministic HMAC-derived descriptor when account is unknown/inactive or has 0 passkeys.
    if (!account || account.status !== 'ACTIVE') {
      const maskedDescriptor =
        this.deriveMaskCredentialDescriptor(normalizedEmail);
      const options = await this.webAuthnPasskey.createAuthenticationOptions([
        maskedDescriptor,
      ]);
      const anonEmailHash = this.leanAuthRtr
        .hashOpaqueToken(normalizedEmail)
        .slice(0, 32);
      await this.authRbacRepo.saveEphemeralEntry(
        `wa:auth:anon:${anonEmailHash}`,
        options.challenge,
        CHALLENGE_TTL_SECONDS,
      );
      return options;
    }

    const credentials = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const descriptors =
      credentials.length > 0
        ? credentials
        : [this.deriveMaskCredentialDescriptor(normalizedEmail)];
    const options =
      await this.webAuthnPasskey.createAuthenticationOptions(descriptors);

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
    const normalizedEmail = email.trim().toLowerCase();
    const account =
      await this.authRbacRepo.findUserAccountByEmail(normalizedEmail);
    if (!account || account.status !== 'ACTIVE') {
      const anonEmailHash = this.leanAuthRtr
        .hashOpaqueToken(normalizedEmail)
        .slice(0, 32);
      await this.authRbacRepo
        .consumeEphemeralEntry(`wa:auth:anon:${anonEmailHash}`)
        .catch(() => {});
      throw new UnauthorizedException('WebAuthn authentication failed.');
    }

    if (this.isAccountLocked(account)) {
      throw new UnauthorizedException(
        'Account is temporarily locked due to multiple failed login attempts.',
      );
    }

    const expectedChallenge = await this.authRbacRepo.consumeEphemeralEntry(
      `wa:auth:${account.userId}`,
    );
    if (!expectedChallenge) {
      throw new BadRequestException(
        'Authentication challenge missing or expired.',
      );
    }

    const credentials = this.parseStoredCredentials(
      account.webauthnCredentialsJson,
    );
    const matched = credentials.find((c) => c.id === response.id);
    if (!matched) {
      await this.recordAccountLoginFailure(account, 'INVALID_PASSKEY');
      throw new UnauthorizedException('WebAuthn authentication failed.');
    }

    const result = await this.webAuthnPasskey.verifyAuthentication(
      response,
      expectedChallenge,
      matched,
      account.userId,
    );
    if (!result.verified) {
      await this.recordAccountLoginFailure(account, 'INVALID_PASSKEY');
      if (result.reason === 'SIGN_COUNT_REPLAY_DETECTED') {
        const alertTenantId = await this.resolveDefaultTenantId(account.userId);
        if (alertTenantId) {
          await this.authRbacRepo.logSecurityEvent({
            tenantId: alertTenantId,
            actorUserId: account.userId,
            action: 'PASSKEY_CLONE_SUSPECTED',
            entityType: 'WEBAUTHN_CREDENTIAL',
            entityId: matched.id,
            summaryEn:
              'WebAuthn monotonic signCount replay detected; authenticator cloning suspected.',
            details: {
              userId: account.userId,
              credentialId: matched.id,
              previousCounter: matched.counter,
              reason: result.reason,
              ipAddress: meta.ipAddress ?? null,
              userAgent: meta.userAgent ?? null,
            },
          });
        }
      }
      throw new UnauthorizedException(`WebAuthn login failed: ${result.reason}`);
    }

    const nowIso = new Date().toISOString();
    const nextCredentials = credentials.map((c) =>
      c.id === matched.id
        ? { ...c, counter: result.newCounter, lastUsedAt: nowIso }
        : c,
    );
    await this.authRbacRepo.updateUserWebAuthnCredentials(
      account.userId,
      nextCredentials,
      BigInt(result.newCounter),
    );
    await this.resetAccountLoginFailures(account);

    const memberships = this.filterActiveMemberships(
      await this.authRbacRepo.listUserMemberships(account.userId),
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
    const otpHash = this.hashResetOtp(account.userId, otp);
    const initialState: StoredTelegramResetOtpState = {
      otpHash,
      attempts: 0,
    };
    await this.authRbacRepo.saveEphemeralEntry(
      `tg:reset:${account.userId}`,
      JSON.stringify(initialState),
      PASSWORD_RESET_TTL_SECONDS,
    );

    // Enqueue OTP delivery into telegram_outbox and dispatch onto canonical NOTIFICATIONS_QUEUE
    if (this.authRbacRepo.enqueueTelegramOtp) {
      const memberships = await this.authRbacRepo.listUserMemberships(
        account.userId,
      );
      const targetMembership =
        memberships.find((m) => m.isDefault && m.status === 'ACTIVE') ??
        memberships.find((m) => m.status === 'ACTIVE') ??
        null;
      if (targetMembership) {
        const outboxResult = await this.authRbacRepo.enqueueTelegramOtp({
          tenantId: targetMembership.tenantId,
          chatId: account.telegramChatId,
          otp,
          dedupeKey: `pwreset:${account.userId}:${randomUUID()}`,
          expiresInSeconds: PASSWORD_RESET_TTL_SECONDS,
        });

        if (this.notificationsQueue) {
          const jobOpts = getQueueDefaultJobOptions(
            CORE_QUEUE_NAMES.NOTIFICATIONS_DISPATCH,
          );
          const outboxId =
            outboxResult && typeof outboxResult.outboxId === 'string'
              ? outboxResult.outboxId
              : undefined;
          await this.notificationsQueue
            .add(
              'telegram-password-reset-otp',
              {
                tenantId: targetMembership.tenantId,
                ...(outboxId ? { outboxId } : {}),
                batchSize: 1,
              },
              {
                ...jobOpts,
                ...(outboxId ? { jobId: `tg-outbox:${outboxId}` } : {}),
              },
            )
            .catch(() => {
              // Durable telegram_outbox row remains PENDING if Redis queue is momentarily offline
            });
        }
      }
    }

    return { ok: true };
  }

  private parseStoredOtpState(raw: string): StoredTelegramResetOtpState {
    try {
      const parsed = JSON.parse(raw) as Partial<StoredTelegramResetOtpState>;
      if (parsed && typeof parsed.otpHash === 'string') {
        return {
          otpHash: parsed.otpHash,
          attempts:
            typeof parsed.attempts === 'number' && parsed.attempts >= 0
              ? parsed.attempts
              : 0,
        };
      }
    } catch {
      // Backwards-compatible fallback for plain hex OTP hashes
    }
    return { otpHash: raw, attempts: 0 };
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
      throw new UnauthorizedException(RESET_CODE_INVALID_MESSAGE);
    }

    const key = `tg:reset:${account.userId}`;

    // Read WITHOUT deleting first so an attacker cannot destroy an active OTP with 1 bogus request!
    let storedRaw: string | null = null;
    let remainingTtlSeconds = PASSWORD_RESET_TTL_SECONDS;
    if (this.authRbacRepo.getEphemeralEntry) {
      const snapshot = await this.authRbacRepo.getEphemeralEntry(key);
      if (!snapshot) {
        throw new UnauthorizedException(RESET_CODE_INVALID_MESSAGE);
      }
      storedRaw = snapshot.value;
      remainingTtlSeconds = snapshot.remainingTtlSeconds;
    } else {
      storedRaw = await this.authRbacRepo.consumeEphemeralEntry(key);
      if (!storedRaw) {
        throw new UnauthorizedException(RESET_CODE_INVALID_MESSAGE);
      }
    }

    const state = this.parseStoredOtpState(storedRaw);
    if (state.attempts >= MAX_PASSWORD_RESET_OTP_ATTEMPTS) {
      if (this.authRbacRepo.deleteEphemeralEntry) {
        await this.authRbacRepo.deleteEphemeralEntry(key);
      } else {
        await this.authRbacRepo.consumeEphemeralEntry(key);
      }
      throw new UnauthorizedException(RESET_CODE_INVALID_MESSAGE);
    }

    const incomingHash = this.hashResetOtp(account.userId, otp.trim());
    if (!this.leanAuthRtr.safeEqualHex(incomingHash, state.otpHash)) {
      const nextAttempts = state.attempts + 1;
      if (nextAttempts >= MAX_PASSWORD_RESET_OTP_ATTEMPTS) {
        if (this.authRbacRepo.deleteEphemeralEntry) {
          await this.authRbacRepo.deleteEphemeralEntry(key);
        } else {
          await this.authRbacRepo.consumeEphemeralEntry(key);
        }
      } else {
        await this.authRbacRepo.saveEphemeralEntry(
          key,
          JSON.stringify({
            otpHash: state.otpHash,
            attempts: nextAttempts,
          } satisfies StoredTelegramResetOtpState),
          remainingTtlSeconds,
        );
      }
      throw new UnauthorizedException(RESET_CODE_INVALID_MESSAGE);
    }

    // Valid OTP matched within <= 5 attempts: atomically consume single-use entry
    if (this.authRbacRepo.getEphemeralEntry) {
      const consumed = await this.authRbacRepo.consumeEphemeralEntry(key);
      if (!consumed) {
        throw new UnauthorizedException(RESET_CODE_INVALID_MESSAGE);
      }
    }

    const passwordHash = await this.leanAuthRtr.hashPassword(newPassword);
    await this.authRbacRepo.updateUserPasswordHash(
      account.userId,
      passwordHash,
    );
    await this.resetAccountLoginFailures(account);
    const revokedIds = await this.authRbacRepo.revokeSessionFamily(
      account.userId,
    );
    const revokedCount = Array.isArray(revokedIds) ? revokedIds.length : 0;
    if (Array.isArray(revokedIds)) {
      for (const sid of revokedIds) {
        await this.markSessionRevokedInCache(sid);
      }
    }

    const auditTenantId = await this.resolveDefaultTenantId(account.userId);
    if (auditTenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: auditTenantId,
        actorUserId: account.userId,
        action: 'PASSWORD_RESET_COMPLETED',
        entityType: 'USER_ACCOUNT',
        entityId: account.userId,
        summaryEn: `Password reset via Telegram OTP completed; ${revokedCount} active session(s) revoked.`,
        details: {
          userId: account.userId,
          revokedSessionCount: revokedCount,
        },
      });
    }

    return { ok: true };
  }

  // --- Roles / Grants / RBAC / Break-Glass ---

  async listRoles(tenantId: string): Promise<RoleWithGrantsView[]> {
    const roles = await this.authRbacRepo.listRoles(tenantId);
    const missingGrantRoleIds = roles
      .filter((r) => !Array.isArray(r.grants))
      .map((r) => r.roleId);

    const fetchedGrantsByRole = new Map<string, RoleGrantRecord[]>();
    if (missingGrantRoleIds.length > 0) {
      const grantRows = await this.authRbacRepo.findRoleGrants(
        tenantId,
        missingGrantRoleIds,
      );
      for (const grant of grantRows) {
        const list = fetchedGrantsByRole.get(grant.roleId);
        if (list) {
          list.push(grant);
        } else {
          fetchedGrantsByRole.set(grant.roleId, [grant]);
        }
      }
    }

    return roles.map((role) => ({
      ...role,
      grants: Array.isArray(role.grants)
        ? role.grants
        : (fetchedGrantsByRole.get(role.roleId) ?? []),
    }));
  }

  async createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
    actorUserId?: string,
  ): Promise<RoleWithGrantsView> {
    const trimmedName = roleName.trim();
    if (trimmedName.toUpperCase() === 'OWNER') {
      throw new ForbiddenException(
        'Cannot create a custom role using reserved system role name OWNER.',
      );
    }

    if (actorUserId && permissionStrings.length > 0) {
      const requestedGrants: RoleGrantInput[] = permissionStrings.map((raw) => {
        const isDeny = raw.startsWith('!');
        return {
          effect: isDeny ? 'DENY' : 'ALLOW',
          permissionTarget: isDeny ? raw.slice(1) : raw,
          scopeTier: 'TENANT',
          conditionsJson: null,
        };
      });
      await this.dynamicRbac.assertCallerCanAssignGrants(
        tenantId,
        actorUserId,
        requestedGrants,
      );
    }

    const role = await this.authRbacRepo.createRole(
      tenantId,
      trimmedName,
      permissionStrings,
    );
    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);

    const grants = Array.isArray(role.grants)
      ? role.grants
      : await this.authRbacRepo.findRoleGrants(tenantId, [role.roleId]);

    return {
      ...role,
      grants,
    };
  }

  async replaceRoleGrants(
    tenantId: string,
    roleId: string,
    grants: RoleGrantInput[],
    actorUserId?: string,
  ): Promise<RoleGrantRecord[]> {
    const targetRole = this.authRbacRepo.findRoleById
      ? await this.authRbacRepo.findRoleById(tenantId, roleId)
      : ((await this.authRbacRepo.listRoles(tenantId)).find(
          (r) => r.roleId === roleId,
        ) ?? null);

    if (!targetRole) {
      throw new NotFoundException('Role not found in active tenant.');
    }

    if (
      targetRole.isSystemDefault &&
      targetRole.roleName.trim().toUpperCase() === 'OWNER'
    ) {
      throw new ForbiddenException(
        'System default OWNER role grants are immutable and cannot be modified.',
      );
    }

    if (actorUserId) {
      await this.dynamicRbac.assertCallerCanAssignGrants(
        tenantId,
        actorUserId,
        grants,
      );

      const callerRoles = await this.authRbacRepo.findActiveUserRoles(
        tenantId,
        actorUserId,
      );
      const callerGrants = await this.authRbacRepo.findRoleGrants(
        tenantId,
        callerRoles.map((r) => r.roleId),
      );
      const safetyGuard =
        this.rbacSafetyGuard ?? new RbacSafetyGuardService(this.authRbacRepo);
      safetyGuard.assertNotSelfStrippingRbac({
        callerRoles,
        callerGrants,
        targetRoleId: roleId,
        nextGrants: grants,
      });
    }

    const updated = await this.authRbacRepo.replaceRoleGrants(
      tenantId,
      roleId,
      grants,
    );
    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);

    if (actorUserId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId,
        actorUserId,
        action: 'ROLE_GRANTS_REPLACED',
        entityType: 'ROLE',
        entityId: roleId,
        summaryEn: `Replaced ${updated.length} grant(s) on role ${targetRole.roleName}.`,
        details: {
          roleId,
          roleName: targetRole.roleName,
          grantCount: updated.length,
        },
      });
    }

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
    const approved = await this.breakGlassJit.approveEmergencyLease(
      tenantId,
      leaseId,
      approverUserId,
    );
    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    return approved;
  }

  async revokeBreakGlassLease(
    tenantId: string,
    leaseId: string,
    actorUserId: string,
    reason?: string,
  ): Promise<BreakGlassLeaseRecord> {
    const revoked = await this.breakGlassJit.revokeEmergencyLease(
      tenantId,
      leaseId,
      actorUserId,
      reason,
    );
    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    return revoked;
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
        scopeByTarget: {},
        scopeBindings: null,
        piiTiers: {
          identityBanking: false,
          compensationPayroll: false,
        },
        rbacVersion: 0,
        employeeId: null,
      };
    }

    const [accessSnapshot, actorCtx] = await Promise.all([
      typeof this.dynamicRbac.getEffectiveAccessSnapshot === 'function'
        ? this.dynamicRbac.getEffectiveAccessSnapshot(activeTenantId, userId)
        : this.dynamicRbac
            .getEffectivePermissions(activeTenantId, userId)
            .then((base) => ({
              ...base,
              scopeByTarget: {} as Record<string, ScopeTierType>,
              scopeBindings: null as UserRoleScopeBindings | null,
              piiTiers: { identityBanking: false, compensationPayroll: false },
              rbacVersion: 1,
            })),
      this.getActorEmployeeContext(activeTenantId, userId),
    ]);

    return {
      activeTenantId,
      roleKeys: accessSnapshot.roleKeys,
      permissions: accessSnapshot.permissions,
      scopeByTarget: accessSnapshot.scopeByTarget,
      scopeBindings: accessSnapshot.scopeBindings,
      piiTiers: accessSnapshot.piiTiers,
      rbacVersion: accessSnapshot.rbacVersion,
      employeeId: actorCtx?.employeeId ?? null,
    };
  }

  private async revokeSessionAndCache(sessionId: string): Promise<void> {
    await this.authRbacRepo.revokeSession(sessionId);
    await this.markSessionRevokedInCache(sessionId);
  }

  private async markSessionRevokedInCache(sessionId: string): Promise<void> {
    const ttlSeconds = this.getSessionRevokedCacheTtlSeconds();
    const expiresAt = Date.now() + ttlSeconds * 1000;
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
        .set(`auth:session:revoked:${sessionId}`, '1', 'EX', ttlSeconds)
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
    if (this.usedTotpCodes.size > 5_000) {
      for (const [k, exp] of this.usedTotpCodes) {
        if (exp <= now) {
          this.usedTotpCodes.delete(k);
        }
      }
    }
    return true;
  }

  private async verifyTotpForAccountWithReplayGuard(
    account: UserAccountRecord,
    code: string,
  ): Promise<boolean> {
    if (!account.totpSecretEnc) {
      return false;
    }
    const secret = this.fieldEncryption.decrypt(
      account.totpSecretEnc,
      this.buildTotpAad(account.userId),
    );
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
    const revokedIds = await this.authRbacRepo.revokeSessionFamily(
      userId,
      familyId,
    );
    await this.markSessionRevokedInCache(sessionId);
    if (Array.isArray(revokedIds)) {
      for (const sid of revokedIds) {
        await this.markSessionRevokedInCache(sid);
      }
    }

    // Only increment global account tokenVersion when legacy session had no familyId;
    // when familyId is tracked, family-scoped revocation isolates the compromised family
    // without terminating independent sessions on the user's other devices.
    if (!familyId) {
      await this.authRbacRepo.incrementUserTokenVersion(userId);
    }

    const auditTenantId =
      tenantId ?? (await this.resolveDefaultTenantId(userId));
    if (auditTenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: auditTenantId,
        actorUserId: userId,
        action: 'RTR_REUSE_DETECTED',
        entityType: 'USER_SESSION',
        entityId: sessionId,
        summaryEn: familyId
          ? 'Refresh token reuse detected; session family revoked.'
          : 'Refresh token reuse detected; all user sessions revoked and tokenVersion incremented.',
        details: {
          sessionId,
          familyId: familyId ?? null,
          revokedScope: familyId ? 'FAMILY' : 'ALL_USER_SESSIONS',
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
      familyId: resolvedFamilyId,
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
