import { randomInt, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { authenticator } from 'otplib';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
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

export interface AuthSessionResult {
  user: SafeUserView;
  accessToken: string;
  refreshToken: string;
  csrfToken: string;
  sessionId: string;
  activeTenantId: string | null;
  memberships: UserMembershipSummary[];
}

export interface LoginMeta {
  userAgent?: string | null;
  ipAddress?: string | null;
}

const CHALLENGE_TTL_SECONDS = 300;
const PASSWORD_RESET_TTL_SECONDS = 600;

@Injectable()
export class AuthIamService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
    private readonly leanAuthRtr: LeanNestAuthRtrService,
    private readonly webAuthnPasskey: WebAuthnPasskeyService,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly breakGlassJit: BreakGlassJitService,
    @Optional()
    private readonly fieldEncryption?: FieldEncryptionService,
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
    totpCode?: string,
  ): Promise<AuthSessionResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const account =
      await this.authRbacRepo.findUserAccountByEmail(normalizedEmail);

    if (!account || account.status !== 'ACTIVE') {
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
      const totpOk = this.verifyTotpForAccount(account, totpCode);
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
      await this.handleRefreshTokenReuse(session.userId, session.activeTenantId, session.sessionId, payload.fid);
      throw new UnauthorizedException('Refresh token reuse detected.');
    }

    if (session.expiresAt.getTime() <= Date.now()) {
      await this.authRbacRepo.revokeSession(session.sessionId);
      throw new UnauthorizedException('Refresh token expired.');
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
    await this.authRbacRepo.revokeSession(sessionId);
  }

  async getMe(accessToken: string | undefined): Promise<{
    user: SafeUserView;
    memberships: UserMembershipSummary[];
  }> {
    if (!accessToken) {
      throw new UnauthorizedException('Authentication required.');
    }

    const payload = await this.leanAuthRtr.verifyToken(accessToken);
    if (!payload || payload.typ !== 'access') {
      throw new UnauthorizedException('Invalid or expired access token.');
    }

    return this.getMeByUserId(payload.sub, payload.tv);
  }

  async getMeByUserId(
    userId: string,
    expectedTokenVersion?: number,
  ): Promise<{
    user: SafeUserView;
    memberships: UserMembershipSummary[];
  }> {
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
    return { user: this.toSafeUser(account), memberships };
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
    await this.authRbacRepo.revokeSession(sessionId);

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

  // --- TOTP (otplib@12 sync authenticator) ---

  async setupTotp(userId: string): Promise<{
    secret: string;
    otpauthUrl: string;
  }> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE') {
      throw new UnauthorizedException('Account is inactive.');
    }

    const secret = authenticator.generateSecret();
    const issuer = process.env.TOTP_ISSUER ?? 'NEXHR';
    const otpauthUrl = authenticator.keyuri(account.email, issuer, secret);
    const storedSecret = this.fieldEncryption
      ? this.fieldEncryption.encrypt(secret)
      : secret;

    await this.authRbacRepo.updateUserTotpSecret(userId, storedSecret, false);
    return { secret, otpauthUrl };
  }

  async verifyAndEnableTotp(
    userId: string,
    code: string,
  ): Promise<{ enabled: boolean }> {
    const account = await this.authRbacRepo.findUserAccountById(userId);
    if (!account || account.status !== 'ACTIVE' || !account.totpSecretEnc) {
      throw new BadRequestException('TOTP setup has not been initiated.');
    }

    const verified = this.verifyTotpForAccount(account, code);
    if (!verified) {
      throw new UnauthorizedException('Invalid TOTP verification code.');
    }

    await this.authRbacRepo.updateUserTotpSecret(
      userId,
      account.totpSecretEnc,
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

  private async handleRefreshTokenReuse(
    userId: string,
    tenantId: string | null,
    sessionId: string,
    familyId?: string,
  ): Promise<void> {
    await this.authRbacRepo.revokeSessionFamily(userId, familyId);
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

  private verifyTotpForAccount(account: UserAccountRecord, code: string): boolean {
    if (!account.totpSecretEnc) {
      return false;
    }
    const secret = this.fieldEncryption
      ? this.fieldEncryption.decrypt(account.totpSecretEnc)
      : account.totpSecretEnc;
    return this.verifyTotpCode(secret, code);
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

    return {
      user: this.toSafeUser(account),
      accessToken,
      refreshToken,
      csrfToken,
      sessionId,
      activeTenantId,
      memberships,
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
