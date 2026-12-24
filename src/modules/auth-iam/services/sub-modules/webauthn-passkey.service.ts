import { Inject, Injectable, Optional } from '@nestjs/common';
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
  constructor(
    @Optional()
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo?: IAuthRbacRepository,
  ) {
    if (process.env.NODE_ENV === 'production') {
      this.getRpConfig();
    }
  }

  private getRpConfig(): { rpName: string; rpID: string; origins: string[] } {
    const rpName = process.env.WEBAUTHN_RP_NAME ?? 'NEXHR';
    const rpID = (process.env.WEBAUTHN_RP_ID ?? 'localhost').trim();
    const rawOrigins =
      process.env.WEBAUTHN_ORIGIN ??
      process.env.WEBAUTHN_EXPECTED_ORIGINS ??
      process.env.CORS_ORIGIN ??
      (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:3000');

    const origins = rawOrigins
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (process.env.NODE_ENV === 'production') {
      if (!rpID || rpID === 'localhost' || rpID.includes('localhost')) {
        throw new Error(
          'FATAL: WEBAUTHN_RP_ID must be set to a production domain (not localhost).',
        );
      }
      if (
        origins.length === 0 ||
        origins.some((o) => o.toLowerCase().includes('localhost'))
      ) {
        throw new Error(
          'FATAL: WEBAUTHN_ORIGIN / WEBAUTHN_EXPECTED_ORIGINS / CORS_ORIGIN must be configured without localhost in production.',
        );
      }
    }

    return { rpName, rpID, origins };
  }

  /**
   * W3C WebAuthn §7.2 monotonic signCount check:
   * - If both previous and incoming are 0, authenticator does not implement counters (safe pass).
   * - If previous > 0 and incoming <= previous, reject as possible cloned credential.
   */
  verifyMonotonicSignCount(
    input: PasskeyVerificationInput,
  ): PasskeyVerificationResult {
    if (input.previousSignCount === 0 && input.incomingSignCount === 0) {
      return {
        accepted: true,
        reason: 'OK_NO_COUNTER',
        nextSignCount: 0,
        deviceId: input.deviceId,
      };
    }

    if (
      input.previousSignCount > 0 &&
      input.incomingSignCount <= input.previousSignCount
    ) {
      return {
        accepted: false,
        reason: 'SIGN_COUNT_REPLAY_DETECTED',
        nextSignCount: input.previousSignCount,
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
    const { rpID, origins } = this.getRpConfig();
    const verification = await verifyRegistrationResponse({
      response,
      expectedChallenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      requireUserVerification: true,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return { verified: false };
    }

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;

    const trimmedName = deviceName?.trim().slice(0, 128) || null;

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
    const { rpID, origins } = this.getRpConfig();
    const credential: WebAuthnCredential = {
      id: storedCredential.id,
      publicKey: new Uint8Array(
        Buffer.from(storedCredential.publicKeyB64, 'base64url'),
      ),
      counter: storedCredential.counter,
      transports: storedCredential.transports,
    };

    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: origins,
      expectedRPID: rpID,
      credential,
      requireUserVerification: true,
    });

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

    if (this.authRbacRepo) {
      const account = await this.authRbacRepo.findUserAccountById(input.userId);
      if (account && Array.isArray(account.webauthnCredentialsJson)) {
        const existing =
          account.webauthnCredentialsJson as StoredPasskeyCredential[];
        const remaining = existing.filter((c) => c && c.id !== input.deviceId);
        if (remaining.length === existing.length) {
          return {
            revoked: false,
            deviceId: input.deviceId,
            revokedAt,
            reason: 'CREDENTIAL_NOT_FOUND',
          };
        }
        await this.authRbacRepo.updateUserWebAuthnCredentials(
          input.userId,
          remaining,
          account.passkeySignCount,
        );
      }
      if (input.tenantId) {
        await this.authRbacRepo.logSecurityEvent({
          tenantId: input.tenantId,
          actorUserId: input.userId,
          action: 'PASSKEY_REVOKED',
          entityType: 'WEBAUTHN_CREDENTIAL',
          entityId: input.deviceId,
          summaryEn: `Trusted passkey device revoked (${input.reason})`,
          details: {
            deviceId: input.deviceId,
            reason: input.reason,
            revokedAt,
          },
        });
      }
    }

    return {
      revoked: true,
      deviceId: input.deviceId,
      revokedAt,
      reason: input.reason,
    };
  }
}
