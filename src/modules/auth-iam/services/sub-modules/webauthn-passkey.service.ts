import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
  type WebAuthnCredential,
} from '@simplewebauthn/server';
import {
  AUTH_RBAC_REPOSITORY,
  type IAuthRbacRepository,
} from '../../data-access/interfaces/auth-rbac.repository.interface';

const MAX_UINT32 = 0xffffffff;
const WEBAUTHN_CEREMONY_TIMEOUT_MS = 60_000;
const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

export interface StoredPasskeyCredential {
  id: string;
  publicKeyB64: string;
  counter: number;
  deviceName?: string | null;
  transports?: AuthenticatorTransport[];
  deviceType?: string;
  backedUp?: boolean;
  createdAt: string;
  lastUsedAt?: string | null;
}

export interface PasskeyVerificationInput {
  previousSignCount: number;
  incomingSignCount: number;
  deviceId: string;
  userId: string;
}

export interface PasskeyVerificationResult {
  accepted: boolean;
  reason: string;
  nextSignCount: number;
  deviceId: string;
}

export interface RevokeDeviceInput {
  tenantId: string;
  userId: string;
  deviceId: string;
  reason: string;
}

export interface RevokeDeviceResult {
  revoked: boolean;
  deviceId: string;
  revokedAt: string;
  reason: string;
}

@Injectable()
export class WebAuthnPasskeyService {
  private readonly logger = new Logger(WebAuthnPasskeyService.name);

  constructor(
    @Optional()
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo?: IAuthRbacRepository,
  ) {
    if (process.env.NODE_ENV === 'production') {
      this.getRpConfig();
    }
  }

  private isLoopbackHost(hostname: string): boolean {
    const normalized = hostname.toLowerCase();
    return (
      LOOPBACK_HOSTNAMES.has(normalized) ||
      normalized.endsWith('.localhost') ||
      normalized === 'localhost'
    );
  }

  private getRpConfig(): { rpName: string; rpID: string; origins: string[] } {
    const isProd = process.env.NODE_ENV === 'production';
    const rpName = (process.env.WEBAUTHN_RP_NAME ?? 'NEXHR').trim() || 'NEXHR';
    const rpID = (process.env.WEBAUTHN_RP_ID ?? 'localhost').trim().toLowerCase();
    const rawOrigins =
      process.env.WEBAUTHN_ORIGIN ??
      process.env.WEBAUTHN_EXPECTED_ORIGINS ??
      process.env.CORS_ORIGIN ??
      (isProd ? '' : 'http://localhost:3000');

    const origins = rawOrigins
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (
      !rpID ||
      rpID.includes('*') ||
      rpID.includes('://') ||
      rpID.includes('/') ||
      rpID.includes(':') ||
      /\s/.test(rpID)
    ) {
      throw new Error(
        'FATAL: WEBAUTHN_RP_ID must be a valid bare hostname without wildcard, scheme, port, or path.',
      );
    }

    if (isProd && (this.isLoopbackHost(rpID) || rpID.endsWith('.local'))) {
      throw new Error(
        'FATAL: WEBAUTHN_RP_ID must be set to a production domain (not localhost/loopback/.local).',
      );
    }

    if (origins.length === 0) {
      throw new Error(
        'FATAL: WEBAUTHN_ORIGIN / WEBAUTHN_EXPECTED_ORIGINS / CORS_ORIGIN must be configured.',
      );
    }

    const validatedOrigins: string[] = [];
    for (const rawOrigin of origins) {
      if (rawOrigin.includes('*')) {
        throw new Error(
          'FATAL: Wildcard WebAuthn origins are strictly forbidden.',
        );
      }

      let parsed: URL;
      try {
        parsed = new URL(rawOrigin);
      } catch {
        throw new Error('FATAL: WEBAUTHN_ORIGIN contains an invalid URL.');
      }

      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error(
          'FATAL: WEBAUTHN_ORIGIN must use https (or http in non-production).',
        );
      }
      if (
        parsed.username ||
        parsed.password ||
        parsed.search ||
        parsed.hash ||
        (parsed.pathname !== '/' && parsed.pathname !== '')
      ) {
        throw new Error(
          'FATAL: WEBAUTHN_ORIGIN entries must be bare origins without credentials, path, query, or hash.',
        );
      }

      if (isProd) {
        if (parsed.protocol !== 'https:') {
          throw new Error(
            'FATAL: WEBAUTHN_ORIGIN must use HTTPS in production.',
          );
        }
        if (this.isLoopbackHost(parsed.hostname)) {
          throw new Error(
            'FATAL: WEBAUTHN_ORIGIN must not contain localhost/loopback hosts in production.',
          );
        }
        const host = parsed.hostname.toLowerCase();
        if (host !== rpID && !host.endsWith(`.${rpID}`)) {
          throw new Error(
            'FATAL: WEBAUTHN_ORIGIN hostname must match WEBAUTHN_RP_ID or be a subdomain of it.',
          );
        }
      }

      validatedOrigins.push(parsed.origin);
    }

    return { rpName, rpID, origins: validatedOrigins };
  }

  /**
   * W3C WebAuthn §7.2 monotonic signCount check:
   * - Reject negative, non-integer, or > uint32 max counters.
   * - If both previous and incoming are 0, authenticator does not implement counters (safe pass).
   * - If previous > 0 and incoming <= previous, reject as possible cloned credential.
   */
  verifyMonotonicSignCount(
    input: PasskeyVerificationInput,
  ): PasskeyVerificationResult {
    const safePrev =
      Number.isInteger(input.previousSignCount) &&
      input.previousSignCount >= 0 &&
      input.previousSignCount <= MAX_UINT32
        ? input.previousSignCount
        : -1;

    if (
      safePrev < 0 ||
      !Number.isInteger(input.incomingSignCount) ||
      input.incomingSignCount < 0 ||
      input.incomingSignCount > MAX_UINT32
    ) {
      return {
        accepted: false,
        reason: 'INVALID_SIGN_COUNT',
        nextSignCount: Math.max(0, safePrev),
        deviceId: input.deviceId,
      };
    }

    if (safePrev === 0 && input.incomingSignCount === 0) {
      return {
        accepted: true,
        reason: 'OK_NO_COUNTER',
        nextSignCount: 0,
        deviceId: input.deviceId,
      };
    }

    if (safePrev > 0 && input.incomingSignCount <= safePrev) {
      return {
        accepted: false,
        reason: 'SIGN_COUNT_REPLAY_DETECTED',
        nextSignCount: safePrev,
        deviceId: input.deviceId,
      };
    }

    return {
      accepted: true,
      reason: 'OK',
      nextSignCount: input.incomingSignCount,
      deviceId: input.deviceId,
    };
  }

  async createRegistrationOptions(
    userId: string,
    email: string,
    existingCredentials: StoredPasskeyCredential[],
  ) {
    const { rpName, rpID } = this.getRpConfig();
    return generateRegistrationOptions({
      rpName,
      rpID,
      userName: email,
      userID: new Uint8Array(Buffer.from(userId, 'utf8')),
      timeout: WEBAUTHN_CEREMONY_TIMEOUT_MS,
      attestationType: 'none',
      excludeCredentials: existingCredentials.map((cred) => ({
        id: cred.id,
        transports: cred.transports,
      })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
    });
  }

  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
    deviceName?: string,
  ): Promise<{
    verified: boolean;
    credential?: StoredPasskeyCredential;
  }> {
    if (!expectedChallenge || !expectedChallenge.trim()) {
      return { verified: false };
    }

    const { rpID, origins } = this.getRpConfig();
    let verification: Awaited<ReturnType<typeof verifyRegistrationResponse>>;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: origins,
        expectedRPID: rpID,
        requireUserVerification: true,
      });
    } catch {
      this.logger.warn('WebAuthn registration verification rejected.');
      return { verified: false };
    }

    if (!verification.verified || !verification.registrationInfo) {
      return { verified: false };
    }

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;

    const sanitizedName = deviceName
      ? [...deviceName]
          .filter((ch) => {
            const code = ch.charCodeAt(0);
            return code >= 0x20 && code !== 0x7f;
          })
          .join('')
          .trim()
          .slice(0, 128)
      : '';
    const trimmedName = sanitizedName || null;

    return {
      verified: true,
      credential: {
        id: credential.id,
        publicKeyB64: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        deviceName: trimmedName ?? credentialDeviceType ?? null,
        transports: credential.transports as AuthenticatorTransport[] | undefined,
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    };
  }

  async createAuthenticationOptions(
    allowedCredentials: Array<
      Pick<StoredPasskeyCredential, 'id' | 'transports'>
    >,
  ) {
    const { rpID } = this.getRpConfig();
    return generateAuthenticationOptions({
      rpID,
      timeout: WEBAUTHN_CEREMONY_TIMEOUT_MS,
      userVerification: 'required',
      allowCredentials: allowedCredentials.map((cred) => ({
        id: cred.id,
        transports: cred.transports,
      })),
    });
  }

  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallenge: string,
    storedCredential: StoredPasskeyCredential,
    userId: string,
  ): Promise<{
    verified: boolean;
    newCounter: number;
    reason: string;
  }> {
    if (
      !expectedChallenge ||
      !expectedChallenge.trim() ||
      !storedCredential.publicKeyB64 ||
      response.id !== storedCredential.id
    ) {
      return {
        verified: false,
        newCounter: storedCredential.counter,
        reason: 'WEBAUTHN_ASSERTION_INVALID',
      };
    }

    const { rpID, origins } = this.getRpConfig();
    const credential: WebAuthnCredential = {
      id: storedCredential.id,
      publicKey: new Uint8Array(
        Buffer.from(storedCredential.publicKeyB64, 'base64url'),
      ),
      counter: storedCredential.counter,
      transports: storedCredential.transports,
    };

    let verification: Awaited<ReturnType<typeof verifyAuthenticationResponse>>;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: origins,
        expectedRPID: rpID,
        credential,
        requireUserVerification: true,
      });
    } catch {
      this.logger.warn('WebAuthn authentication assertion rejected.');
      return {
        verified: false,
        newCounter: storedCredential.counter,
        reason: 'WEBAUTHN_ASSERTION_INVALID',
      };
    }

    if (!verification.verified) {
      return {
        verified: false,
        newCounter: storedCredential.counter,
        reason: 'WEBAUTHN_ASSERTION_INVALID',
      };
    }

    const signCountCheck = this.verifyMonotonicSignCount({
      previousSignCount: storedCredential.counter,
      incomingSignCount: verification.authenticationInfo.newCounter,
      deviceId: storedCredential.id,
      userId,
    });

    if (!signCountCheck.accepted) {
      return {
        verified: false,
        newCounter: storedCredential.counter,
        reason: signCountCheck.reason,
      };
    }

    return {
      verified: true,
      newCounter: signCountCheck.nextSignCount,
      reason: signCountCheck.reason,
    };
  }

  async revokeTrustedDevice(
    input: RevokeDeviceInput,
  ): Promise<RevokeDeviceResult> {
    const revokedAt = new Date().toISOString();
    const trimmedDeviceId = input.deviceId.trim();
    if (!trimmedDeviceId) {
      return {
        revoked: false,
        deviceId: input.deviceId,
        revokedAt,
        reason: 'INVALID_DEVICE_ID',
      };
    }

    if (!this.authRbacRepo) {
      return {
        revoked: false,
        deviceId: trimmedDeviceId,
        revokedAt,
        reason: 'CREDENTIAL_NOT_FOUND',
      };
    }

    const account = await this.authRbacRepo.findUserAccountById(input.userId);
    if (!account || !Array.isArray(account.webauthnCredentialsJson)) {
      return {
        revoked: false,
        deviceId: trimmedDeviceId,
        revokedAt,
        reason: 'CREDENTIAL_NOT_FOUND',
      };
    }

    const existing =
      account.webauthnCredentialsJson as StoredPasskeyCredential[];
    const remaining = existing.filter((c) => c && c.id !== trimmedDeviceId);
    if (remaining.length === existing.length) {
      return {
        revoked: false,
        deviceId: trimmedDeviceId,
        revokedAt,
        reason: 'CREDENTIAL_NOT_FOUND',
      };
    }

    await this.authRbacRepo.updateUserWebAuthnCredentials(
      input.userId,
      remaining,
      account.passkeySignCount,
    );

    if (input.tenantId) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId: input.tenantId,
        actorUserId: input.userId,
        action: 'PASSKEY_REVOKED',
        entityType: 'WEBAUTHN_CREDENTIAL',
        entityId: trimmedDeviceId,
        summaryEn: `Trusted passkey device revoked (${input.reason.slice(0, 200)})`,
        details: {
          deviceId: trimmedDeviceId,
          reason: input.reason.slice(0, 500),
          revokedAt,
        },
      });
    }

    return {
      revoked: true,
      deviceId: trimmedDeviceId,
      revokedAt,
      reason: input.reason,
    };
  }
}
