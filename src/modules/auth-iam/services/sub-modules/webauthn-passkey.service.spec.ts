import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  loginRequestSchema,
  replaceRoleGrantsSchema,
  totpVerifySchema,
  webAuthnRegisterVerifySchema,
} from '../../api/dto/auth-iam.dto';
import {
  WebAuthnPasskeyService,
  type StoredPasskeyCredential,
} from './webauthn-passkey.service';

describe('WebAuthnPasskeyService & Auth DTO hardening', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.WEBAUTHN_RP_ID;
    delete process.env.WEBAUTHN_ORIGIN;
    delete process.env.WEBAUTHN_EXPECTED_ORIGINS;
    delete process.env.CORS_ORIGIN;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('rejects wildcard origins and mismatched RP IDs in production', () => {
    process.env.NODE_ENV = 'production';
    process.env.WEBAUTHN_RP_ID = 'nexhr.example.com';
    process.env.WEBAUTHN_ORIGIN = 'https://*.nexhr.example.com';
    expect(() => new WebAuthnPasskeyService()).toThrow(/Wildcard/i);

    process.env.WEBAUTHN_ORIGIN = 'https://evil.example.org';
    expect(() => new WebAuthnPasskeyService()).toThrow(/hostname must match/i);

    process.env.WEBAUTHN_ORIGIN = 'http://nexhr.example.com';
    expect(() => new WebAuthnPasskeyService()).toThrow(/HTTPS/i);

    process.env.WEBAUTHN_RP_ID = '127.0.0.1';
    process.env.WEBAUTHN_ORIGIN = 'https://127.0.0.1';
    expect(() => new WebAuthnPasskeyService()).toThrow(/production domain/i);

    process.env.WEBAUTHN_RP_ID = 'nexhr.example.com';
    process.env.WEBAUTHN_ORIGIN = 'https://app.nexhr.example.com';
    expect(() => new WebAuthnPasskeyService()).not.toThrow();
  });

  it('rejects negative, NaN, and regressing signCount values', () => {
    const svc = new WebAuthnPasskeyService();
    expect(
      svc.verifyMonotonicSignCount({
        previousSignCount: 0,
        incomingSignCount: -1,
        deviceId: 'cred-1',
        userId: 'user-1',
      }),
    ).toMatchObject({ accepted: false, reason: 'INVALID_SIGN_COUNT' });

    expect(
      svc.verifyMonotonicSignCount({
        previousSignCount: 5,
        incomingSignCount: Number.NaN,
        deviceId: 'cred-1',
        userId: 'user-1',
      }),
    ).toMatchObject({ accepted: false, reason: 'INVALID_SIGN_COUNT' });

    expect(
      svc.verifyMonotonicSignCount({
        previousSignCount: 10,
        incomingSignCount: 10,
        deviceId: 'cred-1',
        userId: 'user-1',
      }),
    ).toMatchObject({
      accepted: false,
      reason: 'SIGN_COUNT_REPLAY_DETECTED',
      nextSignCount: 10,
    });
  });

  it('returns safe verification failure without throwing on malformed assertions', async () => {
    const svc = new WebAuthnPasskeyService();
    const stored: StoredPasskeyCredential = {
      id: 'cred-abc',
      publicKeyB64: 'AAAA',
      counter: 3,
      createdAt: new Date().toISOString(),
    };

    const mismatch = await svc.verifyAuthentication(
      {
        id: 'other-cred',
        rawId: 'other-cred',
        type: 'public-key',
        response: {
          clientDataJSON: 'e30',
          authenticatorData: 'AAAA',
          signature: 'AAAA',
        },
        clientExtensionResults: {},
      },
      'challenge-123',
      stored,
      'user-1',
    );
    expect(mismatch).toEqual({
      verified: false,
      newCounter: 3,
      reason: 'WEBAUTHN_ASSERTION_INVALID',
    });

    const malformed = await svc.verifyAuthentication(
      {
        id: 'cred-abc',
        rawId: 'cred-abc',
        type: 'public-key',
        response: {
          clientDataJSON: 'not-valid-base64-json!!!',
          authenticatorData: 'AAAA',
          signature: 'AAAA',
        },
        clientExtensionResults: {},
      },
      'challenge-123',
      stored,
      'user-1',
    );
    expect(malformed).toEqual({
      verified: false,
      newCounter: 3,
      reason: 'WEBAUTHN_ASSERTION_INVALID',
    });
  });

  it('returns revoked: false when credential is missing or deviceId is empty', async () => {
    const svc = new WebAuthnPasskeyService();
    expect(
      await svc.revokeTrustedDevice({
        tenantId: '00000000-0000-0000-0000-000000000001',
        userId: '00000000-0000-0000-0000-000000000002',
        deviceId: '   ',
        reason: 'lost',
      }),
    ).toMatchObject({ revoked: false, reason: 'INVALID_DEVICE_ID' });

    expect(
      await svc.revokeTrustedDevice({
        tenantId: '00000000-0000-0000-0000-000000000001',
        userId: '00000000-0000-0000-0000-000000000002',
        deviceId: 'cred-missing',
        reason: 'lost',
      }),
    ).toMatchObject({ revoked: false, reason: 'CREDENTIAL_NOT_FOUND' });
  });

  it('enforces strict Zod schemas, numeric TOTP codes, and prototype-key rejection', () => {
    expect(
      loginRequestSchema.safeParse({
        email: 'a@b.com',
        password: 'pw',
        extraField: true,
      }).success,
    ).toBe(false);

    expect(totpVerifySchema.safeParse({ code: 'abcdef' }).success).toBe(false);
    expect(totpVerifySchema.safeParse({ code: '123456' }).success).toBe(true);

    expect(
      replaceRoleGrantsSchema.safeParse({
        grants: [
          {
            effect: 'ALLOW',
            permissionTarget: 'core-hr:employees:read',
            scopeTier: 'TENANT',
            conditionsJson: JSON.parse('{"__proto__":{"admin":true}}'),
          },
        ],
      }).success,
    ).toBe(false);

    expect(
      webAuthnRegisterVerifySchema.safeParse({
        response: {
          id: 'id-1',
          rawId: 'id-1',
          type: 'public-key',
          response: {
            clientDataJSON: 'a'.repeat(17_000),
            attestationObject: 'AAAA',
          },
        },
      }).success,
    ).toBe(false);

    // Reject control characters in deviceName & oversized passthrough payloads
    expect(
      webAuthnRegisterVerifySchema.safeParse({
        response: {
          id: 'id-1',
          rawId: 'id-1',
          type: 'public-key',
          response: {
            clientDataJSON: 'e30',
            attestationObject: 'AAAA',
          },
        },
        deviceName: 'MacBook\r\nInjected',
      }).success,
    ).toBe(false);

    expect(
      webAuthnRegisterVerifySchema.safeParse({
        response: {
          id: 'id-1',
          rawId: 'id-1',
          type: 'public-key',
          response: {
            clientDataJSON: 'e30',
            attestationObject: 'AAAA',
          },
          oversizedPassthroughField: 'x'.repeat(100_000),
        },
      }).success,
    ).toBe(false);
  });
});
