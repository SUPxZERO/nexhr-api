import 'reflect-metadata';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { authenticator } from 'otplib';
import { IS_PUBLIC_KEY } from '../../../common/decorators';

const SWAGGER_DECORATORS = {
  API_RESPONSE: 'swagger/apiResponse',
  API_PARAMETERS: 'swagger/apiParameters',
  API_MODEL_PROPERTIES: 'swagger/apiModelProperties',
  API_MODEL_PROPERTIES_ARRAY: 'swagger/apiModelPropertiesArray',
} as const;
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import type {
  ActiveUserRoleRecord,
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
import { AuthIamService } from '../services/auth-iam.service';
import { BreakGlassJitService } from '../services/sub-modules/break-glass-jit.service';
import { DynamicRbacEngineService } from '../services/sub-modules/dynamic-rbac-engine.service';
import { LeanNestAuthRtrService } from '../services/sub-modules/lean-nest-auth-rtr.service';
import { WebAuthnPasskeyService } from '../services/sub-modules/webauthn-passkey.service';
import { AuthIamController } from './auth-iam.controller';
import * as AuthDtos from './dto/auth-iam.dto';
import {
  AuthMeUserResponseDto,
  BreakGlassLeaseResponseDto,
  CreateBreakGlassRequestDto,
  LoginRequestDto,
  MembershipSummaryDto,
  RbacEvaluateResponseDto,
  ReplaceRoleGrantsRequestDto,
  RoleGrantItemDto,
  RoleGrantResponseDto,
  RoleResponseDto,
  StrictWebAuthnCredentialIdPipe,
  SwitchTenantRequestDto,
  TelegramResetConfirmDto,
  TotpDisableRequestDto,
  TotpDisableResponseDto,
  TotpVerifyRequestDto,
  WebAuthnCreationOptionsResponseDto,
  WebAuthnCredentialSummaryDto,
  WebAuthnLoginVerifyRequestDto,
  WebAuthnRegisterVerifyRequestDto,
  WebAuthnRequestOptionsResponseDto,
  createBreakGlassSchema,
  loginRequestSchema,
  telegramResetConfirmSchema,
  totpDisableSchema,
  webAuthnLoginVerifySchema,
  webAuthnRegisterVerifySchema,
} from './dto/auth-iam.dto';
import { RbacController } from './rbac.controller';

class ControllerTestAuthRbacRepo implements IAuthRbacRepository {
  readonly users = new Map<string, UserAccountRecord>();
  readonly sessions = new Map<string, UserSessionRecord>();
  readonly roles = new Map<string, RoleRecord>();
  readonly roleGrants = new Map<string, RoleGrantRecord[]>();
  readonly userRoles = new Map<string, ActiveUserRoleRecord[]>();
  readonly leases = new Map<string, BreakGlassLeaseRecord>();
  readonly ephemeral = new Map<string, { value: string; expiresAtMs: number }>();
  readonly securityEvents: SecurityEventInput[] = [];
  roleVersion = 1;

  async findActiveUserRoles(tenantId: string, userId: string) {
    return this.userRoles.get(`${tenantId}:${userId}`) ?? [];
  }
  async findRoleGrants(tenantId: string, roleIds: string[]) {
    return roleIds.flatMap(
      (roleId) => this.roleGrants.get(`${tenantId}:${roleId}`) ?? [],
    );
  }
  async listRoles(tenantId: string) {
    return [...this.roles.values()]
      .filter((r) => r.tenantId === tenantId)
      .map((r) => ({
        ...r,
        grants: this.roleGrants.get(`${tenantId}:${r.roleId}`) ?? [],
      }));
  }
  async findRoleById(tenantId: string, roleId: string) {
    const r = this.roles.get(roleId);
    return r && r.tenantId === tenantId
      ? { ...r, grants: this.roleGrants.get(`${tenantId}:${roleId}`) ?? [] }
      : null;
  }
  async createRole(
    tenantId: string,
    roleName: string,
    permissionStrings: string[],
  ): Promise<RoleRecord> {
    const roleId = randomUUID();
    const role: RoleRecord = {
      roleId,
      tenantId,
      roleName,
      permissionStrings,
      roleVersion: 1,
      isSystemDefault: false,
      grants: [],
    };
    this.roles.set(roleId, role);
    return role;
  }
  async replaceRoleGrants(
    tenantId: string,
    roleId: string,
    grants: RoleGrantInput[],
  ) {
    const rows: RoleGrantRecord[] = grants.map((g, idx) => ({
      grantId: randomUUID(),
      tenantId,
      roleId,
      effect: g.effect,
      permissionTarget: g.permissionTarget,
      scopeTier: g.scopeTier,
      conditionsJson: g.conditionsJson ?? null,
      version: idx + 1,
    }));
    this.roleGrants.set(`${tenantId}:${roleId}`, rows);
    return rows;
  }
  async savePermissionDenial(_input: PermissionDenialInput) {}
  async logSecurityEvent(input: SecurityEventInput) {
    this.securityEvents.push(input);
  }
  async getTenantRoleVersion() {
    return this.roleVersion;
  }
  async incrementTenantRoleVersion() {
    this.roleVersion += 1;
    return this.roleVersion;
  }
  async listBreakGlassLeases(tenantId: string) {
    return [...this.leases.values()].filter((l) => l.tenantId === tenantId);
  }
  async findBreakGlassLeaseById(tenantId: string, leaseId: string) {
    const l = this.leases.get(leaseId);
    return l && l.tenantId === tenantId ? l : null;
  }
  async createBreakGlassLease(input: BreakGlassLeaseInput) {
    const rec: BreakGlassLeaseRecord = {
      leaseId: randomUUID(),
      ...input,
      createdAt: new Date(),
    };
    this.leases.set(rec.leaseId, rec);
    return rec;
  }
  async approveBreakGlassLease(
    tenantId: string,
    leaseId: string,
    approverUserId: string,
    expiresAt?: Date,
  ) {
    const existing = this.leases.get(leaseId)!;
    const updated: BreakGlassLeaseRecord = {
      ...existing,
      tenantId,
      approverUserId,
      status: 'APPROVED',
      expiresAt:
        expiresAt ?? new Date(Date.now() + existing.ttlMinutes * 60_000),
    };
    this.leases.set(leaseId, updated);
    return updated;
  }
  async revokeBreakGlassLease(
    tenantId: string,
    leaseId: string,
    actorUserId: string,
  ) {
    const existing = this.leases.get(leaseId)!;
    const now = new Date();
    const updated: BreakGlassLeaseRecord = {
      ...existing,
      tenantId,
      revokedByUserId: actorUserId,
      revokedAt: now,
      status: 'REVOKED',
      expiresAt: now,
    };
    this.leases.set(leaseId, updated);
    return updated;
  }
  async listUserMemberships(userId: string): Promise<UserMembershipSummary[]> {
    return [
      {
        membershipId: randomUUID(),
        tenantId: '00000000-0000-0000-0000-0000000000a1',
        companyName: 'JL Enterprise',
        khmerName: 'សិប្បកម្ម ជេអិល',
        domainSlug: 'jl-enterprise',
        isDefault: true,
        status: 'ACTIVE',
      },
    ].filter(() => this.users.has(userId));
  }
  async findUserAccountByEmail(email: string) {
    for (const u of this.users.values()) {
      if (u.email === email.trim().toLowerCase()) return u;
    }
    return null;
  }
  async findUserAccountById(userId: string) {
    return this.users.get(userId) ?? null;
  }
  async incrementUserTokenVersion(userId: string) {
    const u = this.users.get(userId);
    if (!u) return 0;
    u.tokenVersion += 1;
    return u.tokenVersion;
  }
  async updateUserTotpSecret(
    userId: string,
    totpSecretEnc: string | null,
    mfaEnabled: boolean,
  ) {
    const u = this.users.get(userId);
    if (u) {
      u.totpSecretEnc = totpSecretEnc;
      u.mfaEnabled = mfaEnabled;
    }
  }
  async updateUserWebAuthnCredentials(
    userId: string,
    credentialsJson: unknown,
    signCount: bigint,
  ) {
    const u = this.users.get(userId);
    if (u) {
      u.webauthnCredentialsJson = credentialsJson;
      u.passkeySignCount = signCount;
    }
  }
  async updateUserPasswordHash(userId: string, passwordHash: string) {
    const u = this.users.get(userId);
    if (u) u.passwordHash = passwordHash;
  }
  async createUserSession(input: CreateUserSessionInput) {
    const rec: UserSessionRecord = {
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
    this.sessions.set(rec.sessionId, rec);
    return rec;
  }
  async findSessionById(sessionId: string) {
    return this.sessions.get(sessionId) ?? null;
  }
  async findActiveSessionById(sessionId: string) {
    const s = this.sessions.get(sessionId);
    return s && s.revokedAt === null && s.expiresAt.getTime() > Date.now()
      ? s
      : null;
  }
  async updateSessionActiveTenant(sessionId: string, activeTenantId: string) {
    const s = this.sessions.get(sessionId);
    if (s) s.activeTenantId = activeTenantId;
  }
  async revokeSession(sessionId: string) {
    const s = this.sessions.get(sessionId);
    if (s) s.revokedAt = new Date();
  }
  async revokeSessionFamily(userId: string, familyId?: string | null) {
    const ids: string[] = [];
    for (const s of this.sessions.values()) {
      if (
        s.userId === userId &&
        s.revokedAt === null &&
        (!familyId || s.familyId === familyId)
      ) {
        s.revokedAt = new Date();
        ids.push(s.sessionId);
      }
    }
    return ids;
  }
  async saveEphemeralEntry(key: string, value: string, ttlSeconds: number) {
    this.ephemeral.set(key, {
      value,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    });
  }
  async getEphemeralEntry(key: string): Promise<EphemeralEntrySnapshot | null> {
    const e = this.ephemeral.get(key);
    if (!e || e.expiresAtMs <= Date.now()) return null;
    return {
      value: e.value,
      remainingTtlSeconds: Math.max(
        1,
        Math.ceil((e.expiresAtMs - Date.now()) / 1000),
      ),
    };
  }
  async deleteEphemeralEntry(key: string) {
    this.ephemeral.delete(key);
  }
  async consumeEphemeralEntry(key: string) {
    const e = this.ephemeral.get(key);
    this.ephemeral.delete(key);
    return e && e.expiresAtMs > Date.now() ? e.value : null;
  }
}

describe(
  'AuthIamController, RbacController & Strict OpenAPI 3.1 Metadata',
  { timeout: 20_000 },
  () => {
    let repo: ControllerTestAuthRbacRepo;
    let leanAuthRtr: LeanNestAuthRtrService;
    let service: AuthIamService;
    let authController: AuthIamController;
    let rbacController: RbacController;
    let userId: string;
    const tenantId = '00000000-0000-0000-0000-0000000000a1';
    const userPassword = 'StrongPassword123!';
    let sharedPrivB64 = '';
    let sharedPubB64 = '';
    let prehashedPassword = '';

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
      prehashedPassword =
        await new LeanNestAuthRtrService().hashPassword(userPassword);
    });

    beforeEach(() => {
      process.env.NODE_ENV = 'test';
      process.env.JWT_PRIVATE_KEY_PEM = sharedPrivB64;
      process.env.JWT_PUBLIC_KEY_PEM = sharedPubB64;
      process.env.PII_ENCRYPTION_KEY =
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      process.env.TELEGRAM_BOT_SECRET_KEY =
        'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

      repo = new ControllerTestAuthRbacRepo();
      leanAuthRtr = new LeanNestAuthRtrService();
      const webAuthn = new WebAuthnPasskeyService(repo);
      const dynamicRbac = new DynamicRbacEngineService(
        repo,
        new RulePipelineRunner(),
      );
      const breakGlass = new BreakGlassJitService(repo);
      const fieldEncryption = new FieldEncryptionService();
      service = new AuthIamService(
        repo,
        leanAuthRtr,
        webAuthn,
        dynamicRbac,
        breakGlass,
        fieldEncryption,
      );
      authController = new AuthIamController(service, leanAuthRtr);
      rbacController = new RbacController(service);

      userId = randomUUID();
      repo.users.set(userId, {
        userId,
        email: 'owner@jl-enterprise.local',
        passwordHash: prehashedPassword,
        tokenVersion: 1,
        mfaEnabled: false,
        totpSecretEnc: null,
        webauthnCredentialsJson: [],
        passkeySignCount: 0n,
        telegramChatId: '123456',
        failedLoginAttempts: 0,
        lockedUntil: null,
        isSystemPrincipal: false,
        status: 'ACTIVE',
      });
    });

    it('caps password & newPassword at 128 chars and forbids wildcards in Break-Glass Zod schemas', () => {
      const overlong = 'A'.repeat(129);
      expect(
        loginRequestSchema.safeParse({
          email: 'owner@jl-enterprise.local',
          password: overlong,
        }).success,
      ).toBe(false);

      expect(
        telegramResetConfirmSchema.safeParse({
          email: 'owner@jl-enterprise.local',
          otp: '123456',
          newPassword: overlong,
        }).success,
      ).toBe(false);

      expect(
        totpDisableSchema.safeParse({
          password: overlong,
          totpCode: '123456',
        }).success,
      ).toBe(false);

      expect(
        createBreakGlassSchema.safeParse({
          reason: 'Valid 10+ char emergency reason',
          ttlMinutes: 60,
          grantedScopes: ['payroll:*'],
        }).success,
      ).toBe(false);
    });

    it('accepts both wrapped { response } and top-level attestation/assertion fallbacks in WebAuthn verify schemas', () => {
      const rawAttestation = {
        id: 'cred-123',
        rawId: 'cred-123',
        type: 'public-key' as const,
        response: {
          clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uY3JlYXRlIn0',
          attestationObject: 'o2NmbXRkbm9uZWdhdHRTdG10oGhhdXRoRGF0YVjE',
        },
        clientExtensionResults: {},
      };

      const wrappedReg = webAuthnRegisterVerifySchema.safeParse({
        response: rawAttestation,
        deviceName: 'MacBook Touch ID',
      });
      expect(wrappedReg.success).toBe(true);
      if (wrappedReg.success) {
        expect(wrappedReg.data.response.id).toBe('cred-123');
        expect(wrappedReg.data.response.rawId).toBe('cred-123');
        expect(wrappedReg.data.deviceName).toBe('MacBook Touch ID');
      }

      const topLevelReg =
        webAuthnRegisterVerifySchema.safeParse(rawAttestation);
      expect(topLevelReg.success).toBe(true);
      if (topLevelReg.success) {
        expect(topLevelReg.data.response.id).toBe('cred-123');
        expect(topLevelReg.data.response.rawId).toBe('cred-123');
        expect(topLevelReg.data.response.response.clientDataJSON).toBe(
          rawAttestation.response.clientDataJSON,
        );
      }

      const rawAssertion = {
        id: 'cred-123',
        rawId: 'cred-123',
        type: 'public-key' as const,
        response: {
          clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
          authenticatorData: 'SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2M',
          signature: 'MEUCIQDf1xK7bL1t',
        },
        clientExtensionResults: {},
      };

      const wrappedLogin = webAuthnLoginVerifySchema.safeParse({
        email: 'owner@jl-enterprise.local',
        response: rawAssertion,
      });
      expect(wrappedLogin.success).toBe(true);

      const topLevelLogin = webAuthnLoginVerifySchema.safeParse({
        email: 'owner@jl-enterprise.local',
        ...rawAssertion,
      });
      expect(topLevelLogin.success).toBe(true);
      if (topLevelLogin.success) {
        expect(topLevelLogin.data.response.id).toBe('cred-123');
      }
    });

    it('clears stale auth/session-hint cookies on /auth/refresh CSRF 403 when nexhr_access is absent or expired, but preserves cookies when nexhr_access is valid', async () => {
      const clearedAbsent: string[] = [];
      await expect(
        authController.refresh(
          {
            cookies: { nexhr_has_session: '1' },
            headers: {},
          },
          {
            cookie: () => {},
            clearCookie: (name: string) => {
              clearedAbsent.push(name);
            },
          },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(clearedAbsent).toEqual([
        'nexhr_access',
        'nexhr_refresh',
        'nexhr_csrf',
        'nexhr_has_session',
      ]);

      const expiredAccess = await leanAuthRtr.signToken(
        { sub: userId, sid: 'sid-exp', typ: 'access', tv: 1 },
        -10,
      );
      const clearedExpired: string[] = [];
      await expect(
        authController.refresh(
          {
            cookies: {
              nexhr_access: expiredAccess,
              nexhr_csrf: 'cookie-csrf',
              nexhr_has_session: '1',
            },
            headers: { 'x-csrf-token': 'mismatched-csrf' },
          },
          {
            cookie: () => {},
            clearCookie: (name: string) => {
              clearedExpired.push(name);
            },
          },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(clearedExpired).toContain('nexhr_has_session');

      const validAccess = await leanAuthRtr.signToken(
        { sub: userId, sid: 'sid-live', typ: 'access', tv: 1 },
        900,
      );
      const clearedLive: string[] = [];
      await expect(
        authController.refresh(
          {
            cookies: {
              nexhr_access: validAccess,
              nexhr_csrf: 'cookie-csrf',
            },
            headers: {},
          },
          {
            cookie: () => {},
            clearCookie: (name: string) => {
              clearedLive.push(name);
            },
          },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(clearedLive).toHaveLength(0);
    });

    it('wires WebAuthn credential list/delete, TOTP disable, and Break-Glass revoke controller endpoints cleanly', async () => {
      const currentUser = {
        userId,
        email: 'owner@jl-enterprise.local',
        tenantId,
        roleKeys: ['OWNER'],
        tokenVersion: 1,
        sessionId: 'sid-1',
      };
      const secondAdmin = {
        userId: randomUUID(),
        email: 'admin2@jl-enterprise.local',
        tenantId,
        roleKeys: ['OWNER'],
        tokenVersion: 1,
        sessionId: 'sid-2',
      };
      repo.userRoles.set(`${tenantId}:${secondAdmin.userId}`, [
        {
          userRoleId: randomUUID(),
          tenantId,
          membershipId: randomUUID(),
          roleId: randomUUID(),
          roleName: 'OWNER',
          roleVersion: 1,
          isSystemDefault: true,
          permissionStrings: ['*:*'],
          assignedAt: new Date(),
        },
      ]);

      // WebAuthn credentials list & delete
      await repo.updateUserWebAuthnCredentials(
        userId,
        [
          {
            id: 'cred-passkey-1',
            publicKeyB64: 'c2VjcmV0',
            counter: 2,
            deviceName: 'iPhone 16 Passkey',
            transports: ['internal'],
            createdAt: '2026-12-24T00:00:00.000Z',
            lastUsedAt: null,
          },
        ],
        2n,
      );
      const creds = await authController.listWebAuthnCredentials(currentUser);
      expect(creds).toHaveLength(1);
      expect(creds[0].credentialId).toBe('cred-passkey-1');
      expect(creds[0].deviceName).toBe('iPhone 16 Passkey');

      const delRes = await authController.deleteWebAuthnCredential(
        currentUser,
        'cred-passkey-1',
      );
      expect(delRes.ok).toBe(true);
      await expect(
        authController.deleteWebAuthnCredential(currentUser, 'cred-passkey-1'),
      ).rejects.toThrow(NotFoundException);

      // TOTP setup -> verify -> disable via AuthIamController
      const setup = await authController.totpSetup(currentUser, {
        currentPassword: userPassword,
      });
      const setupCode = authenticator.generate(setup.secret);
      const enabled = await authController.totpVerify(currentUser, {
        code: setupCode,
      });
      expect(enabled.enabled).toBe(true);

      (
        service as unknown as { usedTotpCodes: Map<string, number> }
      ).usedTotpCodes.clear();
      const disableCode = authenticator.generate(setup.secret);
      const disabled = await authController.totpDisable(currentUser, {
        password: userPassword,
        totpCode: disableCode,
      });
      expect(disabled).toEqual({ ok: true, enabled: false });

      // Break-glass request -> approve -> revoke via RbacController
      const created = await rbacController.requestBreakGlass(
        tenantId,
        currentUser,
        {
          reason: 'Emergency year-end payroll tax table verification',
          ttlMinutes: 45,
          grantedScopes: ['payroll:cycles:approve'],
        },
      );
      expect(created.status).toBe('PENDING_APPROVAL');

      const approved = await rbacController.approveBreakGlass(
        tenantId,
        secondAdmin,
        created.leaseId,
      );
      expect(approved.status).toBe('APPROVED');

      const revoked = await rbacController.revokeBreakGlass(
        tenantId,
        secondAdmin,
        created.leaseId,
        { reason: 'Completed audit early' },
      );
      expect(revoked.status).toBe('REVOKED');
      expect(revoked.revokedByUserId).toBe(secondAdmin.userId);
    });

    it('attaches @Throttle(10/60s), typed @ApiOkResponse/@ApiBody WebAuthn DTOs, and ZERO bare type:Object DTO properties', () => {
      // 1. Verify @Throttle({ default: { limit: 10, ttl: 60000 } }) on critical auth routes
      for (const methodName of [
        'login',
        'totpVerify',
        'totpDisable',
        'telegramResetRequest',
        'telegramResetConfirm',
      ] as const) {
        const handler = AuthIamController.prototype[methodName];
        const limit = Reflect.getMetadata('THROTTLER:LIMITdefault', handler);
        const ttl = Reflect.getMetadata('THROTTLER:TTLdefault', handler);
        expect(limit).toBe(10);
        expect(ttl).toBe(60000);
      }

      // 2. Verify typed @ApiOkResponse DTOs on WebAuthn /options and /totp/disable
      const regOptsResp = Reflect.getMetadata(
        SWAGGER_DECORATORS.API_RESPONSE,
        AuthIamController.prototype.webAuthnRegisterOptions,
      ) as Record<string, { type?: unknown }>;
      expect(regOptsResp['200']?.type).toBe(WebAuthnCreationOptionsResponseDto);

      const loginOptsResp = Reflect.getMetadata(
        SWAGGER_DECORATORS.API_RESPONSE,
        AuthIamController.prototype.webAuthnLoginOptions,
      ) as Record<string, { type?: unknown }>;
      expect(loginOptsResp['200']?.type).toBe(
        WebAuthnRequestOptionsResponseDto,
      );

      const totpDisableResp = Reflect.getMetadata(
        SWAGGER_DECORATORS.API_RESPONSE,
        AuthIamController.prototype.totpDisable,
      ) as Record<string, { type?: unknown }>;
      expect(totpDisableResp['200']?.type).toBe(TotpDisableResponseDto);

      // 3. Verify typed @ApiBody DTOs on WebAuthn /verify and /totp/disable
      const regVerifyParams = Reflect.getMetadata(
        SWAGGER_DECORATORS.API_PARAMETERS,
        AuthIamController.prototype.webAuthnRegisterVerify,
      ) as Array<{ in?: string; type?: unknown }>;
      expect(
        regVerifyParams?.some(
          (p) => p.in === 'body' && p.type === WebAuthnRegisterVerifyRequestDto,
        ),
      ).toBe(true);

      const loginVerifyParams = Reflect.getMetadata(
        SWAGGER_DECORATORS.API_PARAMETERS,
        AuthIamController.prototype.webAuthnLoginVerify,
      ) as Array<{ in?: string; type?: unknown }>;
      expect(
        loginVerifyParams?.some(
          (p) => p.in === 'body' && p.type === WebAuthnLoginVerifyRequestDto,
        ),
      ).toBe(true);

      const totpDisableParams = Reflect.getMetadata(
        SWAGGER_DECORATORS.API_PARAMETERS,
        AuthIamController.prototype.totpDisable,
      ) as Array<{ in?: string; type?: unknown }>;
      expect(
        totpDisableParams?.some(
          (p) => p.in === 'body' && p.type === TotpDisableRequestDto,
        ),
      ).toBe(true);

      // 4. Verify ZERO bare `type: Object` fields and explicit `type: String` on all nullable DTO properties
      const dtoClasses = Object.entries(AuthDtos).filter(
        ([name, val]) => name.endsWith('Dto') && typeof val === 'function',
      ) as Array<[string, { prototype: object }]>;
      expect(dtoClasses.length).toBeGreaterThan(20);

      for (const [dtoName, DtoClass] of dtoClasses) {
        const rawProps: string[] =
          Reflect.getMetadata(
            SWAGGER_DECORATORS.API_MODEL_PROPERTIES_ARRAY,
            DtoClass.prototype,
          ) ?? [];
        for (const rawKey of rawProps) {
          const propName = rawKey.replace(/^:/, '');
          const meta = Reflect.getMetadata(
            SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
            DtoClass.prototype,
            propName,
          ) as {
            type?: unknown;
            nullable?: boolean;
            additionalProperties?: unknown;
          };
          expect(meta, `${dtoName}.${propName} missing Swagger meta`).toBeDefined();

          // Forbid bare `type: Object` or `type: 'object'` without `additionalProperties`
          if (meta.type === Object || meta.type === 'object') {
            expect(
              meta.additionalProperties,
              `${dtoName}.${propName} has bare type:Object without additionalProperties`,
            ).toBe(true);
          }

          // Any nullable property must explicitly specify `type` (never rely on reflect-metadata `Object` union!)
          if (meta.nullable === true) {
            expect(
              meta.type,
              `${dtoName}.${propName} is nullable:true without explicit type`,
            ).toBeDefined();
          }
        }
      }

      // Spot-check critical nullable & nested DTOs explicitly
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          RoleGrantItemDto.prototype,
          'conditionsJson',
        ),
      ).toMatchObject({
        type: 'object',
        additionalProperties: true,
        nullable: true,
      });
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          RoleResponseDto.prototype,
          'grants',
        ),
      ).toBeDefined();
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          WebAuthnCredentialSummaryDto.prototype,
          'deviceName',
        ),
      ).toMatchObject({ type: String, nullable: true });
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          WebAuthnCredentialSummaryDto.prototype,
          'lastUsedAt',
        ),
      ).toMatchObject({ type: String, nullable: true });
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          MembershipSummaryDto.prototype,
          'khmerName',
        ),
      ).toMatchObject({ type: String, nullable: true });
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          AuthMeUserResponseDto.prototype,
          'activeTenantId',
        ),
      ).toMatchObject({ type: String, nullable: true });
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          RbacEvaluateResponseDto.prototype,
          'effectiveScope',
        ),
      ).toMatchObject({ type: String, nullable: true });
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          BreakGlassLeaseResponseDto.prototype,
          'revokedByUserId',
        ),
      ).toMatchObject({ type: String, nullable: true });
      expect(
        Reflect.getMetadata(
          SWAGGER_DECORATORS.API_MODEL_PROPERTIES,
          RoleGrantResponseDto.prototype,
          'conditionsJson',
        ),
      ).toMatchObject({
        type: 'object',
        additionalProperties: true,
        nullable: true,
      });
    });

    it('throttles refresh, totpSetup, and switchTenant and rejects invalid credentialId lengths', async () => {
      expect(
        Reflect.getMetadata(
          'THROTTLER:LIMITdefault',
          AuthIamController.prototype.refresh,
        ),
      ).toBe(30);
      expect(
        Reflect.getMetadata(
          'THROTTLER:TTLdefault',
          AuthIamController.prototype.refresh,
        ),
      ).toBe(60000);
      expect(
        Reflect.getMetadata(
          'THROTTLER:LIMITdefault',
          AuthIamController.prototype.totpSetup,
        ),
      ).toBe(10);
      expect(
        Reflect.getMetadata(
          'THROTTLER:LIMITdefault',
          AuthIamController.prototype.switchTenant,
        ),
      ).toBe(20);

      const currentUser = {
        userId,
        email: 'owner@jl-enterprise.local',
        tenantId,
        roleKeys: ['OWNER'],
        tokenVersion: 1,
        sessionId: 'sid-1',
      };
      await expect(
        authController.deleteWebAuthnCredential(currentUser, '   '),
      ).rejects.toThrow(BadRequestException);
      await expect(
        authController.deleteWebAuthnCredential(currentUser, 'x'.repeat(513)),
      ).rejects.toThrow(BadRequestException);
      await expect(
        authController.deleteWebAuthnCredential(currentUser, '../escape'),
      ).rejects.toThrow(BadRequestException);
      await expect(
        authController.deleteWebAuthnCredential(currentUser, 'cred with space'),
      ).rejects.toThrow(BadRequestException);
      await expect(
        authController.deleteWebAuthnCredential(currentUser, 'cred\nline'),
      ).rejects.toThrow(BadRequestException);

      // StrictWebAuthnCredentialIdPipe returns RFC 9457 400 payload
      const credPipe = new StrictWebAuthnCredentialIdPipe();
      expect(credPipe.transform('valid-Cred_123')).toBe('valid-Cred_123');
      expect(() => credPipe.transform('<script>alert(1)</script>')).toThrow(
        BadRequestException,
      );

      // WebAuthn registration & credential deletion carry explicit @Throttle(10/60s)
      for (const methodName of [
        'webAuthnRegisterOptions',
        'webAuthnRegisterVerify',
        'deleteWebAuthnCredential',
      ] as const) {
        expect(
          Reflect.getMetadata(
            'THROTTLER:LIMITdefault',
            AuthIamController.prototype[methodName],
          ),
        ).toBe(10);
        expect(
          Reflect.getMetadata(
            'THROTTLER:TTLdefault',
            AuthIamController.prototype[methodName],
          ),
        ).toBe(60000);
      }
    });

    it('wires JWT_ACCESS_TTL_SECONDS, SESSION_RTR_TTL_DAYS, and COOKIE_DOMAIN from ConfigService into login cookies (zero hardcoded 900/30)', async () => {
      const cfg = new ConfigService({
        NODE_ENV: 'production',
        JWT_PRIVATE_KEY_PEM: sharedPrivB64,
        JWT_PUBLIC_KEY_PEM: sharedPubB64,
        JWT_ACCESS_TTL_SECONDS: '1200',
        SESSION_RTR_TTL_DAYS: '7',
        COOKIE_DOMAIN: '.nexhr.io',
      });
      const cfgRtr = new LeanNestAuthRtrService(cfg);
      const cfgService = new AuthIamService(
        repo,
        cfgRtr,
        new WebAuthnPasskeyService(repo),
        new DynamicRbacEngineService(repo, new RulePipelineRunner()),
        new BreakGlassJitService(repo),
        new FieldEncryptionService(),
      );
      const cfgController = new AuthIamController(cfgService, cfgRtr, cfg);

      const setCookies: Array<{
        name: string;
        value: string;
        options: Record<string, unknown>;
      }> = [];
      await cfgController.login(
        { email: 'owner@jl-enterprise.local', password: userPassword },
        { headers: { 'user-agent': 'Vitest' }, ip: '127.0.0.1' },
        {
          cookie: (name, value, options) => {
            setCookies.push({
              name,
              value,
              options: options as unknown as Record<string, unknown>,
            });
          },
          clearCookie: () => {},
        },
      );

      const byName = new Map(setCookies.map((c) => [c.name, c.options]));
      expect(byName.get('nexhr_access')).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        domain: '.nexhr.io',
        path: '/',
        maxAge: 1200 * 1000,
      });
      const expectedRefreshMs = 7 * 24 * 60 * 60 * 1000;
      expect(byName.get('nexhr_refresh')).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        domain: '.nexhr.io',
        path: '/api/v1/auth',
        maxAge: expectedRefreshMs,
      });
      expect(byName.get('nexhr_csrf')).toMatchObject({
        httpOnly: false,
        secure: true,
        sameSite: 'lax',
        domain: '.nexhr.io',
        path: '/',
        maxAge: expectedRefreshMs,
      });
      expect(byName.get('nexhr_has_session')).toMatchObject({
        httpOnly: true,
        secure: true,
        sameSite: 'lax',
        domain: '.nexhr.io',
        path: '/',
        maxAge: expectedRefreshMs,
      });
      expect(cfgController.getStatus().refreshTtlDays).toBe(7);
    });

    it('allows POST /auth/logout with an expired access token, revokes entire session family, clears all cookies, and blocks Logout CSRF', async () => {
      // Logout must be @Public() so expired access tokens do not 401 in JwtAuthGuard
      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, AuthIamController.prototype.logout),
      ).toBe(true);
      expect(
        Reflect.getMetadata(
          'THROTTLER:LIMITdefault',
          AuthIamController.prototype.logout,
        ),
      ).toBe(30);

      // Login and rotate once so session family has sibling sessions
      const initial = await service.login(
        'owner@jl-enterprise.local',
        userPassword,
      );
      const rotated = await service.refresh(initial.refreshToken);
      const expiredAccess = await leanAuthRtr.signToken(
        {
          sub: userId,
          sid: rotated.sessionId,
          typ: 'access',
          tv: 1,
          tid: tenantId,
        },
        -60,
      );

      // 1. Live cookie session without matching CSRF -> 403 Forbidden, session stays active & cookies untouched!
      const csrfFailCleared: string[] = [];
      await expect(
        authController.logout(
          undefined,
          {
            cookies: {
              nexhr_access: expiredAccess,
              nexhr_refresh: rotated.refreshToken,
              nexhr_csrf: rotated.csrfToken,
            },
            headers: { 'x-csrf-token': 'wrong-csrf' },
          },
          {
            cookie: () => {},
            clearCookie: (name) => csrfFailCleared.push(name),
          },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(csrfFailCleared).toHaveLength(0);
      expect(repo.sessions.get(rotated.sessionId)?.revokedAt).toBeNull();

      // 2. Expired access + valid refresh + matching CSRF (mixed-case header) -> revokes entire family & clears all 4 cookies!
      const clearedOnExpired: string[] = [];
      await authController.logout(
        undefined,
        {
          cookies: {
            nexhr_access: expiredAccess,
            nexhr_refresh: rotated.refreshToken,
            nexhr_csrf: rotated.csrfToken,
          },
          headers: { 'X-CSRF-Token': rotated.csrfToken },
        },
        {
          cookie: () => {},
          clearCookie: (name) => clearedOnExpired.push(name),
        },
      );
      expect(clearedOnExpired).toEqual([
        'nexhr_access',
        'nexhr_refresh',
        'nexhr_csrf',
        'nexhr_has_session',
      ]);
      expect(repo.sessions.get(rotated.sessionId)?.revokedAt).not.toBeNull();
      expect(await service.isSessionActive(rotated.sessionId)).toBe(false);

      // 3. Expired access ONLY (no refresh cookie) + valid CSRF -> verifies RS256 signature and revokes session!
      const login2 = await service.login(
        'owner@jl-enterprise.local',
        userPassword,
      );
      const expiredAccessOnly = await leanAuthRtr.signToken(
        { sub: userId, sid: login2.sessionId, typ: 'access', tv: 1 },
        -120,
      );
      const clearedExpiredOnly: string[] = [];
      await authController.logout(
        undefined,
        {
          cookies: {
            nexhr_access: expiredAccessOnly,
            nexhr_csrf: login2.csrfToken,
          },
          headers: { 'x-csrf-token': login2.csrfToken },
        },
        {
          cookie: () => {},
          clearCookie: (name) => clearedExpiredOnly.push(name),
        },
      );
      expect(repo.sessions.get(login2.sessionId)?.revokedAt).not.toBeNull();
      expect(clearedExpiredOnly).toHaveLength(4);

      // 4. Stale/dead cookies with no CSRF -> clears stale cookies cleanly without throwing
      const clearedStale: string[] = [];
      await authController.logout(
        undefined,
        {
          cookies: {
            nexhr_access: expiredAccessOnly,
            nexhr_has_session: '1',
          },
          headers: {},
        },
        {
          cookie: () => {},
          clearCookie: (name) => clearedStale.push(name),
        },
      );
      expect(clearedStale).toEqual([
        'nexhr_access',
        'nexhr_refresh',
        'nexhr_csrf',
        'nexhr_has_session',
      ]);
    });

    it('rejects whitespace-only CSRF tokens on /auth/refresh and enforces strict class-validator decorators across auth DTOs', async () => {
      const cleared: string[] = [];
      await expect(
        authController.refresh(
          {
            cookies: { nexhr_csrf: '   ', nexhr_has_session: '1' },
            headers: { 'X-CSRF-Token': '   ' },
          },
          {
            cookie: () => {},
            clearCookie: (name) => cleared.push(name),
          },
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(cleared).toContain('nexhr_csrf');

      // class-validator DTO enforcement checks
      const badLoginTotp = plainToInstance(LoginRequestDto, {
        email: 'owner@jl-enterprise.local',
        password: 'ValidPassword123!',
        totpCode: 'abcdef',
      });
      expect(await validate(badLoginTotp)).not.toHaveLength(0);

      const badSwitchUuid = plainToInstance(SwitchTenantRequestDto, {
        tenantId: 'not-a-uuid',
      });
      expect(await validate(badSwitchUuid)).not.toHaveLength(0);

      const badTotpVerify = plainToInstance(TotpVerifyRequestDto, {
        code: '12ab56',
      });
      expect(await validate(badTotpVerify)).not.toHaveLength(0);

      const badTotpDisable = plainToInstance(TotpDisableRequestDto, {
        password: 'ValidPassword123!',
        totpCode: 'notnum',
      });
      expect(await validate(badTotpDisable)).not.toHaveLength(0);

      const badResetOtp = plainToInstance(TelegramResetConfirmDto, {
        email: 'owner@jl-enterprise.local',
        otp: '12-34!',
        newPassword: 'StrongPassword123!',
      });
      expect(await validate(badResetOtp)).not.toHaveLength(0);

      const missingWebAuthnReg = plainToInstance(
        WebAuthnRegisterVerifyRequestDto,
        {},
      );
      expect(await validate(missingWebAuthnReg)).not.toHaveLength(0);

      const missingWebAuthnLogin = plainToInstance(
        WebAuthnLoginVerifyRequestDto,
        { email: 'owner@jl-enterprise.local' },
      );
      expect(await validate(missingWebAuthnLogin)).not.toHaveLength(0);

      const badNestedGrant = plainToInstance(ReplaceRoleGrantsRequestDto, {
        grants: [
          {
            effect: 'INVALID_EFFECT',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'TENANT',
          },
        ],
      });
      expect(await validate(badNestedGrant)).not.toHaveLength(0);

      const wildcardBreakGlass = plainToInstance(CreateBreakGlassRequestDto, {
        reason: 'Valid reason longer than 10 chars',
        ttlMinutes: 30,
        grantedScopes: ['payroll:*'],
      });
      expect(await validate(wildcardBreakGlass)).not.toHaveLength(0);
    });
  },
);
