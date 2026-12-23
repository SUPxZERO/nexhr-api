import {
  createHash,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';

export interface RtrCookiePolicy {
  httpOnly: true;
  secure: boolean;
  sameSite: 'lax';
  domain?: string;
  maxAgeMs: number;
  path: string;
}

export interface CsrfCheckInput {
  origin?: string;
  referer?: string;
  allowedOrigins: string[];
}

export interface TokenRotationDescriptor {
  algorithm: 'RS256' | 'EdDSA' | 'HS256';
  accessTtlSeconds: number;
  refreshTtlDays: number;
  sessionRotationEnabled: boolean;
}

export interface AuthTokenPayload {
  sub: string;
  sid: string;
  typ: 'access' | 'refresh';
  tv: number;
  email?: string;
  tid?: string | null;
  iat?: number;
  exp?: number;
}

const SCRYPT_KEY_LENGTH = 64;
const ACCESS_TTL_SECONDS = 900; // 15 minutes
const REFRESH_TTL_DAYS = 30;

@Injectable()
export class LeanNestAuthRtrService {
  private getJwtSecret(): string {
    return process.env.JWT_SECRET ?? 'dev-insecure-secret-change-me';
  }

  getCookiePolicy(isProduction: boolean, domain?: string): RtrCookiePolicy {
    const resolvedDomain = domain || undefined;
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      ...(resolvedDomain ? { domain: resolvedDomain } : {}),
      maxAgeMs: REFRESH_TTL_DAYS * 24 * 60 * 60 * 1000,
      path: '/api/v1/auth',
    };
  }

  getTokenPolicy(): TokenRotationDescriptor {
    return {
      algorithm: 'HS256',
      accessTtlSeconds: ACCESS_TTL_SECONDS,
      refreshTtlDays: REFRESH_TTL_DAYS,
      sessionRotationEnabled: true,
    };
  }

  hashPassword(password: string): string {
    const salt = randomBytes(16).toString('hex');
    const derived = scryptSync(password, salt, SCRYPT_KEY_LENGTH).toString(
      'hex',
    );
    return `scrypt$${salt}$${derived}`;
  }

  verifyPassword(password: string, storedHash: string): boolean {
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      return false;
    }

    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex) {
      return false;
    }

    try {
      const expected = Buffer.from(expectedHex, 'hex');
      const actual = scryptSync(password, salt, expected.length);
      if (actual.length !== expected.length) {
        return false;
      }
      return timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }

  signToken(
    payload: Omit<AuthTokenPayload, 'iat' | 'exp'>,
    expiresInSeconds: number,
  ): string {
    const nowSec = Math.floor(Date.now() / 1000);
    const fullPayload: AuthTokenPayload = {
      ...payload,
      iat: nowSec,
      exp: nowSec + expiresInSeconds,
    };

    const headerB64 = Buffer.from(
      JSON.stringify({ alg: 'HS256', typ: 'JWT' }),
    ).toString('base64url');
    const payloadB64 = Buffer.from(JSON.stringify(fullPayload)).toString(
      'base64url',
    );
    const signingInput = `${headerB64}.${payloadB64}`;
    const signatureB64 = createHmac('sha256', this.getJwtSecret())
      .update(signingInput)
      .digest('base64url');

    return `${signingInput}.${signatureB64}`;
  }

  verifyToken(token: string): AuthTokenPayload | null {
    const parts = token.split('.');
    if (parts.length !== 3) {
      return null;
    }

    const [headerB64, payloadB64, sigB64] = parts;
    if (!headerB64 || !payloadB64 || !sigB64) {
      return null;
    }

    try {
      const header = JSON.parse(
        Buffer.from(headerB64, 'base64url').toString('utf8'),
      ) as { alg?: unknown };
      if (header.alg !== 'HS256') {
        return null;
      }

      const signingInput = `${headerB64}.${payloadB64}`;
      const expectedSig = createHmac('sha256', this.getJwtSecret())
        .update(signingInput)
        .digest();
      const actualSig = Buffer.from(sigB64, 'base64url');
      if (
        actualSig.length !== expectedSig.length ||
        !timingSafeEqual(actualSig, expectedSig)
      ) {
        return null;
      }

      const payload = JSON.parse(
        Buffer.from(payloadB64, 'base64url').toString('utf8'),
      ) as AuthTokenPayload;

      if (
        typeof payload.sub !== 'string' ||
        typeof payload.sid !== 'string' ||
        (payload.typ !== 'access' && payload.typ !== 'refresh') ||
        typeof payload.tv !== 'number' ||
        typeof payload.exp !== 'number'
      ) {
        return null;
      }

      const nowSec = Math.floor(Date.now() / 1000);
      if (payload.exp <= nowSec) {
        return null;
      }

      return payload;
    } catch {
      return null;
    }
  }

  generateCsrfToken(): string {
    return randomBytes(32).toString('hex');
  }

  hashOpaqueToken(rawToken: string): string {
    return createHash('sha256').update(rawToken).digest('hex');
  }

  safeEqualHex(leftHex: string, rightHex: string): boolean {
    if (leftHex.length !== rightHex.length) {
      return false;
    }
    try {
      const left = Buffer.from(leftHex, 'hex');
      const right = Buffer.from(rightHex, 'hex');
      return left.length === right.length && timingSafeEqual(left, right);
    } catch {
      return false;
    }
  }

  validateCsrfOrigin(input: CsrfCheckInput): boolean {
    const candidate = input.origin ?? input.referer;
    if (!candidate) {
      return false;
    }

    return input.allowedOrigins.some(
      (allowed) => candidate === allowed || candidate.startsWith(`${allowed}/`),
    );
  }
}
