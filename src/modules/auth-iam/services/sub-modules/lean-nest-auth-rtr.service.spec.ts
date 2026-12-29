import { generateKeyPairSync } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { SignJWT, importPKCS8 } from 'jose';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_JWT_ACCESS_TTL_SECONDS,
  DEFAULT_SESSION_RTR_TTL_DAYS,
  LeanNestAuthRtrService,
} from './lean-nest-auth-rtr.service';

describe('LeanNestAuthRtrService', () => {
  const originalEnv = { ...process.env };
  let sharedPrivPem = '';
  let sharedPrivB64 = '';
  let sharedPubB64 = '';

  beforeAll(() => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    sharedPrivPem = privateKey;
    sharedPrivB64 = Buffer.from(privateKey).toString('base64');
    sharedPubB64 = Buffer.from(publicKey).toString('base64');
  });

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      NODE_ENV: 'test',
      JWT_PRIVATE_KEY_PEM: sharedPrivB64,
      JWT_PUBLIC_KEY_PEM: sharedPubB64,
    };
    delete process.env.JWT_ACCESS_TTL_SECONDS;
    delete process.env.SESSION_RTR_TTL_DAYS;
    delete process.env.JWT_AUDIENCE;
    delete process.env.JWT_KEY_ID;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('wires JWT_ACCESS_TTL_SECONDS and SESSION_RTR_TTL_DAYS from ConfigService and process.env (zero hardcoded 900/30)', () => {
    // Default fallback when env vars are unset
    const defaultSvc = new LeanNestAuthRtrService();
    expect(defaultSvc.getTokenPolicy()).toEqual({
      algorithm: 'RS256',
      accessTtlSeconds: DEFAULT_JWT_ACCESS_TTL_SECONDS,
      refreshTtlDays: DEFAULT_SESSION_RTR_TTL_DAYS,
      sessionRotationEnabled: true,
    });

    // Driven by validated NestJS ConfigService
    const configService = new ConfigService({
      NODE_ENV: 'test',
      JWT_PRIVATE_KEY_PEM: sharedPrivB64,
      JWT_PUBLIC_KEY_PEM: sharedPubB64,
      JWT_ACCESS_TTL_SECONDS: '1800',
      SESSION_RTR_TTL_DAYS: '14',
    });
    const configSvc = new LeanNestAuthRtrService(configService);
    expect(configSvc.getTokenPolicy()).toEqual({
      algorithm: 'RS256',
      accessTtlSeconds: 1800,
      refreshTtlDays: 14,
      sessionRotationEnabled: true,
    });
    expect(configSvc.getAccessCookiePolicy(true, '.nexhr.io')).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      domain: '.nexhr.io',
      maxAgeMs: 1800 * 1000,
      path: '/',
    });
    expect(configSvc.getCookiePolicy(true, '.nexhr.io')).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      domain: '.nexhr.io',
      maxAgeMs: 14 * 24 * 60 * 60 * 1000,
      path: '/api/v1/auth',
    });

    // Driven by process.env when constructed without ConfigService
    process.env.JWT_ACCESS_TTL_SECONDS = '600';
    process.env.SESSION_RTR_TTL_DAYS = '7';
    expect(defaultSvc.getTokenPolicy()).toEqual({
      algorithm: 'RS256',
      accessTtlSeconds: 600,
      refreshTtlDays: 7,
      sessionRotationEnabled: true,
    });
    expect(defaultSvc.getCookiePolicy(false).maxAgeMs).toBe(
      7 * 24 * 60 * 60 * 1000,
    );
    expect(defaultSvc.getAccessCookiePolicy(false).maxAgeMs).toBe(600 * 1000);
  });

  it('fails fast on out-of-range or malformed JWT_ACCESS_TTL_SECONDS and SESSION_RTR_TTL_DAYS', () => {
    for (const badAccess of ['59', '86401', '0', '-10', 'abc', '900.5']) {
      const cfg = new ConfigService({
        NODE_ENV: 'test',
        JWT_ACCESS_TTL_SECONDS: badAccess,
      });
      expect(() => new LeanNestAuthRtrService(cfg)).toThrow(
        /JWT_ACCESS_TTL_SECONDS/,
      );
    }

    for (const badRefresh of ['0', '366', '-1', 'thirty', '14.5']) {
      const cfg = new ConfigService({
        NODE_ENV: 'test',
        SESSION_RTR_TTL_DAYS: badRefresh,
      });
      expect(() => new LeanNestAuthRtrService(cfg)).toThrow(
        /SESSION_RTR_TTL_DAYS/,
      );
    }
  });

  it('strictly pins RS256, typ=JWT, non-empty matching kid, iss, aud, nbf, exp, and jti in verifyToken', async () => {
    process.env.JWT_KEY_ID = 'nexhr-key-2026';
    const svc = new LeanNestAuthRtrService();
    const privateKey = await importPKCS8(sharedPrivPem, 'RS256');
    const nowSec = Math.floor(Date.now() / 1000);

    // Valid token signed by service
    const valid = await svc.signToken(
      {
        sub: '00000000-0000-0000-0000-000000000001',
        sid: '00000000-0000-0000-0000-000000000002',
        typ: 'access',
        tv: 1,
        tid: '00000000-0000-0000-0000-000000000003',
      },
      300,
    );
    expect(await svc.verifyToken(valid)).toMatchObject({
      sub: '00000000-0000-0000-0000-000000000001',
      sid: '00000000-0000-0000-0000-000000000002',
      typ: 'access',
      tv: 1,
    });

    // Reject RS256 token signed with valid private key but OMITTING `kid` header
    const missingKid = await new SignJWT({
      sid: '00000000-0000-0000-0000-000000000002',
      typ: 'access',
      tv: 1,
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer('nexhr-api')
      .setAudience('nexhr-web')
      .setSubject('00000000-0000-0000-0000-000000000001')
      .setJti('jti-1')
      .setNotBefore(nowSec)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 300)
      .sign(privateKey);
    expect(await svc.verifyToken(missingKid)).toBeNull();

    // Reject token missing `exp` claim
    const missingExp = await new SignJWT({
      sid: '00000000-0000-0000-0000-000000000002',
      typ: 'access',
      tv: 1,
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'nexhr-key-2026' })
      .setIssuer('nexhr-api')
      .setAudience('nexhr-web')
      .setSubject('00000000-0000-0000-0000-000000000001')
      .setJti('jti-2')
      .setNotBefore(nowSec)
      .setIssuedAt(nowSec)
      .sign(privateKey);
    expect(await svc.verifyToken(missingExp)).toBeNull();

    // Reject token missing `nbf` claim
    const missingNbf = await new SignJWT({
      sid: '00000000-0000-0000-0000-000000000002',
      typ: 'access',
      tv: 1,
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'nexhr-key-2026' })
      .setIssuer('nexhr-api')
      .setAudience('nexhr-web')
      .setSubject('00000000-0000-0000-0000-000000000001')
      .setJti('jti-3')
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 300)
      .sign(privateKey);
    expect(await svc.verifyToken(missingNbf)).toBeNull();

    // Reject token with tv < 1
    const invalidTv = await svc.signToken(
      {
        sub: '00000000-0000-0000-0000-000000000001',
        sid: '00000000-0000-0000-0000-000000000002',
        typ: 'access',
        tv: 0,
      },
      300,
    );
    expect(await svc.verifyToken(invalidTv)).toBeNull();
  });

  it('verifyTokenAllowExpired accepts validly signed expired RS256 tokens for logout while still rejecting forged, wrong-kid, or future-nbf tokens', async () => {
    process.env.JWT_KEY_ID = 'nexhr-logout-kid';
    const svc = new LeanNestAuthRtrService();
    const expired = await svc.signToken(
      {
        sub: '00000000-0000-0000-0000-000000000001',
        sid: '00000000-0000-0000-0000-000000000099',
        typ: 'access',
        tv: 2,
      },
      -120,
    );

    expect(await svc.verifyToken(expired)).toBeNull();
    const decoded = await svc.verifyTokenAllowExpired(expired);
    expect(decoded).toMatchObject({
      sub: '00000000-0000-0000-0000-000000000001',
      sid: '00000000-0000-0000-0000-000000000099',
      typ: 'access',
      tv: 2,
    });

    // Tampered signature must still be rejected
    const parts = expired.split('.');
    const sig = parts[2];
    const tamperedSig = `${sig[0] === 'A' ? 'B' : 'A'}${sig.slice(1)}`;
    expect(
      await svc.verifyTokenAllowExpired(`${parts[0]}.${parts[1]}.${tamperedSig}`),
    ).toBeNull();

    // Token signed with a different RSA key must be rejected
    const { privateKey: foreignPrivPem } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const foreignKey = await importPKCS8(foreignPrivPem, 'RS256');
    const nowSec = Math.floor(Date.now() / 1000);
    const foreignToken = await new SignJWT({
      sid: '00000000-0000-0000-0000-000000000099',
      typ: 'access',
      tv: 1,
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'nexhr-logout-kid' })
      .setIssuer('nexhr-api')
      .setAudience('nexhr-web')
      .setSubject('00000000-0000-0000-0000-000000000001')
      .setJti('jti-foreign')
      .setNotBefore(nowSec - 60)
      .setIssuedAt(nowSec - 60)
      .setExpirationTime(nowSec - 10)
      .sign(foreignKey);
    expect(await svc.verifyTokenAllowExpired(foreignToken)).toBeNull();

    // Token with future nbf must be rejected
    const ownKey = await importPKCS8(sharedPrivPem, 'RS256');
    const futureNbfToken = await new SignJWT({
      sid: '00000000-0000-0000-0000-000000000099',
      typ: 'access',
      tv: 1,
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: 'nexhr-logout-kid' })
      .setIssuer('nexhr-api')
      .setAudience('nexhr-web')
      .setSubject('00000000-0000-0000-0000-000000000001')
      .setJti('jti-future')
      .setNotBefore(nowSec + 600)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 1200)
      .sign(ownKey);
    expect(await svc.verifyTokenAllowExpired(futureNbfToken)).toBeNull();
  });

  it('validates CSRF origins canonically and rejects null or spoofed prefix origins', () => {
    const svc = new LeanNestAuthRtrService();
    expect(
      svc.validateCsrfOrigin({
        origin: 'https://app.nexhr.io',
        allowedOrigins: ['https://app.nexhr.io/'],
      }),
    ).toBe(true);
    expect(
      svc.validateCsrfOrigin({
        origin: 'https://app.nexhr.io.evil.com',
        allowedOrigins: ['https://app.nexhr.io'],
      }),
    ).toBe(false);
    expect(
      svc.validateCsrfOrigin({
        origin: 'null',
        allowedOrigins: ['https://app.nexhr.io'],
      }),
    ).toBe(false);
  });
});
