import {
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import * as argon2 from 'argon2';
import {
  SignJWT,
  generateKeyPair,
  importPKCS8,
  importSPKI,
  jwtVerify,
  type CryptoKey,
} from 'jose';

export interface RtrCookiePolicy {
  httpOnly: boolean;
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
  algorithm: 'RS256';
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
  fid?: string;
  iat?: number;
  exp?: number;
}

const ACCESS_TTL_SECONDS = 900; // 15 minutes
const REFRESH_TTL_DAYS = 30;
const JWT_ISSUER = 'nexhr-api';

function decodePemFromEnv(rawValue: string | undefined): string | null {
  if (!rawValue) {
    return null;
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.includes('-----BEGIN ')) {
    return trimmed.replace(/\\n/g, '\n');
  }
  // Support base64-encoded PEM
  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8').trim();
    if (decoded.includes('-----BEGIN ')) {
      return decoded;
    }
  } catch {
    // Fall through
  }
  return null;
}

function parseCanonicalHttpOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed === 'null') {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

interface KeyPairHolder {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
}

@Injectable()
export class LeanNestAuthRtrService {
  private keyPairPromise: Promise<KeyPairHolder> | null = null;
  private cachedPrivEnv: string | undefined;
  private cachedPubEnv: string | undefined;

  constructor() {
    if (process.env.NODE_ENV === 'production') {
      const priv = decodePemFromEnv(process.env.JWT_PRIVATE_KEY_PEM);
      const pub = decodePemFromEnv(process.env.JWT_PUBLIC_KEY_PEM);
      if (!priv || !pub) {
        throw new Error(
          'FATAL: JWT_PRIVATE_KEY_PEM and JWT_PUBLIC_KEY_PEM are required in production (raw PEM with \\n or base64-encoded PEM).',
        );
      }
    }
  }

  private async getKeys(): Promise<KeyPairHolder> {
    const rawPriv = process.env.JWT_PRIVATE_KEY_PEM;
    const rawPub = process.env.JWT_PUBLIC_KEY_PEM;

    if (
      this.keyPairPromise &&
      this.cachedPrivEnv === rawPriv &&
      this.cachedPubEnv === rawPub
    ) {
      return this.keyPairPromise;
    }

    this.cachedPrivEnv = rawPriv;
    this.cachedPubEnv = rawPub;

    const privPem = decodePemFromEnv(rawPriv);
    const pubPem = decodePemFromEnv(rawPub);

    if (privPem && pubPem) {
      this.keyPairPromise = Promise.all([
        importPKCS8(privPem, 'RS256'),
        importSPKI(pubPem, 'RS256'),
      ]).then(([privateKey, publicKey]) => ({ privateKey, publicKey }));
      return this.keyPairPromise;
    }

    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'FATAL: JWT_PRIVATE_KEY_PEM and JWT_PUBLIC_KEY_PEM are required in production.',
      );
    }

    // Non-production ephemeral RS256 keypair (generated once per process)
    this.keyPairPromise = generateKeyPair('RS256', {
      modulusLength: 2048,
      extractable: true,
    });
    return this.keyPairPromise;
  }

  getCookiePolicy(isProduction: boolean, domain?: string): RtrCookiePolicy {
    const resolvedDomain = domain?.trim() || undefined;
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
      algorithm: 'RS256',
      accessTtlSeconds: ACCESS_TTL_SECONDS,
      refreshTtlDays: REFRESH_TTL_DAYS,
      sessionRotationEnabled: true,
    };
  }

  async hashPassword(password: string): Promise<string> {
    return argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 1,
    });
  }

  async verifyPassword(password: string, storedHash: string): Promise<boolean> {
    if (!storedHash || !storedHash.startsWith('$argon2id$')) {
      return false;
    }
    try {
      return await argon2.verify(storedHash, password);
    } catch {
      return false;
    }
  }

  async signToken(
    payload: Omit<AuthTokenPayload, 'iat' | 'exp'>,
    expiresInSeconds: number,
  ): Promise<string> {
    const { privateKey } = await this.getKeys();
    const nowSec = Math.floor(Date.now() / 1000);
    return new SignJWT({
      sid: payload.sid,
      typ: payload.typ,
      tv: payload.tv,
      ...(payload.email !== undefined ? { email: payload.email } : {}),
      ...(payload.tid !== undefined ? { tid: payload.tid } : {}),
      ...(payload.fid !== undefined ? { fid: payload.fid } : {}),
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(JWT_ISSUER)
      .setSubject(payload.sub)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + expiresInSeconds)
      .sign(privateKey);
  }

  async verifyToken(token: string): Promise<AuthTokenPayload | null> {
    if (!token || typeof token !== 'string') {
      return null;
    }
    try {
      const { publicKey } = await this.getKeys();
      const { payload } = await jwtVerify(token, publicKey, {
        algorithms: ['RS256'],
        issuer: JWT_ISSUER,
      });

      if (
        typeof payload.sub !== 'string' ||
        typeof payload.sid !== 'string' ||
        (payload.typ !== 'access' && payload.typ !== 'refresh') ||
        typeof payload.tv !== 'number'
      ) {
        return null;
      }

      return {
        sub: payload.sub,
        sid: payload.sid,
        typ: payload.typ,
        tv: payload.tv,
        email: typeof payload.email === 'string' ? payload.email : undefined,
        tid:
          typeof payload.tid === 'string' || payload.tid === null
            ? payload.tid
            : undefined,
        fid: typeof payload.fid === 'string' ? payload.fid : undefined,
        iat: typeof payload.iat === 'number' ? payload.iat : undefined,
        exp: typeof payload.exp === 'number' ? payload.exp : undefined,
      };
    } catch {
      return null;
    }
  }

  generateCsrfToken(): string {
    return randomBytes(32).toString('hex');
  }

  generateOpaqueToken(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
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

  safeEqualString(left: string, right: string): boolean {
    const leftBuf = Buffer.from(left, 'utf8');
    const rightBuf = Buffer.from(right, 'utf8');
    if (leftBuf.length !== rightBuf.length) {
      return false;
    }
    return timingSafeEqual(leftBuf, rightBuf);
  }

  validateCsrfOrigin(input: CsrfCheckInput): boolean {
    const rawCandidate = input.origin ?? input.referer;
    if (!rawCandidate) {
      return false;
    }
    const candidateOrigin = parseCanonicalHttpOrigin(rawCandidate);
    if (!candidateOrigin) {
      return false;
    }

    return input.allowedOrigins.some((allowed) => {
      const allowedOrigin = parseCanonicalHttpOrigin(allowed);
      return allowedOrigin !== null && candidateOrigin === allowedOrigin;
    });
  }
}
