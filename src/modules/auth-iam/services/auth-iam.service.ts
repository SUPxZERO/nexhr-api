import { randomUUID } from 'node:crypto';
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
  type IAuthRbacRepository,
  type UserAccountRecord,
} from '../data-access/interfaces/auth-rbac.repository.interface';
import {
  BreakGlassJitService,
  MAX_BREAK_GLASS_TTL_MINUTES,
} from './sub-modules/break-glass-jit.service';
import {
  DynamicRbacEngineService,
  type PermissionEvaluationExplanation,
  type PermissionEvaluationRequest,
} from './sub-modules/dynamic-rbac-engine.service';
import { LeanNestAuthRtrService } from './sub-modules/lean-nest-auth-rtr.service';
import { WebAuthnPasskeyService } from './sub-modules/webauthn-passkey.service';

export interface AuthModuleStatusView {
  module: 'auth-iam';
  status: 'ok';
  subModules: string[];
  tokenAlgorithm: 'RS256' | 'EdDSA' | 'HS256';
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

export interface AuthSessionResult {
  user: SafeUserView;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  sessionId: string;
}

export interface LoginMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

@Injectable()
export class AuthIamService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
    private readonly webAuthnPasskey: WebAuthnPasskeyService,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly breakGlassJit: BreakGlassJitService,
  ) {}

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
  ): Promise<AuthSessionResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const account =
      await this.authRbacRepo.findUserAccountByEmail(normalizedEmail);

    if (
      !account ||
      account.status !== 'ACTIVE' ||
      !this.leanAuthRtr.verifyPassword(password, account.passwordHash)
    ) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    return this.issueSessionTokens(account, null, meta);
  }

  async refresh(
    refreshToken: string | undefined,
    meta: LoginMeta = {},
  ): Promise<AuthSessionResult> {
    if (!refreshToken) {
      throw new UnauthorizedException('Missing refresh token.');
    }

    const payload = this.leanAuthRtr.verifyToken(refreshToken);
    if (!payload || payload.typ !== 'refresh') {
      throw new UnauthorizedException('Invalid or expired refresh token.');
    }

    const session = await this.authRbacRepo.findActiveSessionById(payload.sid);
    if (!session || session.userId !== payload.sub) {
      throw new UnauthorizedException('Session is invalid or expired.');
    }

    const incomingHash = this.leanAuthRtr.hashOpaqueToken(refreshToken);
    if (
      session.tokenVersion !== payload.tv ||
      !this.leanAuthRtr.safeEqualHex(incomingHash, session.refreshTokenHash)
    ) {
      await this.authRbacRepo.revokeSession(session.sessionId);
      throw new UnauthorizedException('Refresh token reuse detected.');
    }

    const account = await this.authRbacRepo.findUserAccountById(session.userId);
    if (
      !account ||
      account.status !== 'ACTIVE' ||
      account.tokenVersion !== payload.tv
    ) {
      await this.authRbacRepo.revokeSession(session.sessionId);
      throw new UnauthorizedException('Account is inactive or token revoked.');
    }

    await this.authRbacRepo.revokeSession(session.sessionId);
    return this.issueSessionTokens(account, session.activeTenantId, meta);
  }

  async logout(sessionId?: string | null): Promise<void> {
    if (!sessionId) {
      return;
    }
    await this.authRbacRepo.revokeSession(sessionId);
  }

  async getMe(accessToken: string | undefined): Promise<{ user: SafeUserView }> {
    if (!accessToken) {
      throw new UnauthorizedException('Authentication required.');
    }

    const payload = this.leanAuthRtr.verifyToken(accessToken);
    if (!payload || payload.typ !== 'access') {
      throw new UnauthorizedException('Invalid or expired access token.');
    }

    const account = await this.authRbacRepo.findUserAccountById(payload.sub);
    if (
      !account ||
      account.status !== 'ACTIVE' ||
      account.tokenVersion !== payload.tv
    ) {
      throw new UnauthorizedException('Account is inactive or token revoked.');
    }

    return { user: this.toSafeUser(account) };
  }

  extractSessionIdFromToken(token: string | undefined): string | null {
    if (!token) {
      return null;
    }
    const payload = this.leanAuthRtr.verifyToken(token);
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

  async explainPermission(
    request: PermissionEvaluationRequest,
  ): Promise<PermissionEvaluationExplanation> {
    return this.dynamicRbac.evaluatePermission(request);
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

  private async issueSessionTokens(
    account: UserAccountRecord,
    activeTenantId: string | null,
    meta: LoginMeta,
  ): Promise<AuthSessionResult> {
    const policy = this.leanAuthRtr.getTokenPolicy();
    const sessionId = randomUUID();
    const refreshTtlSeconds = policy.refreshTtlDays * 24 * 60 * 60;
    const expiresAt = new Date(Date.now() + refreshTtlSeconds * 1000);

    const refreshToken = this.leanAuthRtr.signToken(
      {
        sub: account.userId,
        sid: sessionId,
        typ: 'refresh',
        tv: account.tokenVersion,
        tid: activeTenantId,
      },
      refreshTtlSeconds,
    );

    const accessToken = this.leanAuthRtr.signToken(
      {
        sub: account.userId,
        sid: sessionId,
        typ: 'access',
        tv: account.tokenVersion,
        email: account.email,
        tid: activeTenantId,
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

    return {
      user: this.toSafeUser(account),
      accessToken,
      refreshToken,
      csrfToken,
      sessionId,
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
