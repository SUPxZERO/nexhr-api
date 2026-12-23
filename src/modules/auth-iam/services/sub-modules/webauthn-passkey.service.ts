import { Injectable } from '@nestjs/common';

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
  /**
   * Verifies monotonic signCount to prevent WebAuthn credential cloning/replay (ATT-44 / S153).
   */
  verifyMonotonicSignCount(
    input: PasskeyVerificationInput,
  ): PasskeyVerificationResult {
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

  revokeTrustedDevice(input: RevokeDeviceInput): RevokeDeviceResult {
    return {
      revoked: true,
      deviceId: input.deviceId,
      revokedAt: new Date().toISOString(),
      reason: input.reason,
    };
  }
}
