import { Injectable } from '@nestjs/common';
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

export interface StoredPasskeyCredential {
  id: string;
  publicKeyB64: string;
  counter: number;
  transports?: AuthenticatorTransport[];
  deviceType?: string;
  backedUp?: boolean;
  createdAt: string;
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
  private getRpConfig(): { rpName: string; rpID: string; origins: string[] } {
    const rpName = process.env.WEBAUTHN_RP_NAME ?? 'NEXHR';
    const rpID = process.env.WEBAUTHN_RP_ID ?? 'localhost';
    const rawOrigins =
      process.env.WEBAUTHN_EXPECTED_ORIGINS ??
      process.env.ALLOWED_ORIGINS ??
      'http://localhost:3000';
    const origins = rawOrigins
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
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
        userVerification: 'preferred',
      },
    });
  }

  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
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
      requireUserVerification: false,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return { verified: false };
    }

    const { credential, credentialDeviceType, credentialBackedUp } =
      verification.registrationInfo;

    return {
      verified: true,
      credential: {
        id: credential.id,
        publicKeyB64: Buffer.from(credential.publicKey).toString('base64url'),
        counter: credential.counter,
        transports: credential.transports as AuthenticatorTransport[] | undefined,
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
        createdAt: new Date().toISOString(),
      },
    };
  }

  async createAuthenticationOptions(
    allowedCredentials: StoredPasskeyCredential[],
  ) {
    const { rpID } = this.getRpConfig();
    return generateAuthenticationOptions({
      rpID,
      userVerification: 'preferred',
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
      requireUserVerification: false,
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

  revokeTrustedDevice(input: RevokeDeviceInput): RevokeDeviceResult {
    return {
      revoked: true,
      deviceId: input.deviceId,
      revokedAt: new Date().toISOString(),
      reason: input.reason,
    };
  }
}
