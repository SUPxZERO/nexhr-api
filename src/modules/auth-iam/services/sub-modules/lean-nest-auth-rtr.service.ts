import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import {
  SignJWT,
  compactVerify,
  decodeProtectedHeader,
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

export const DEFAULT_JWT_ACCESS_TTL_SECONDS = 900; // 15 minutes
export const DEFAULT_SESSION_RTR_TTL_DAYS = 30;
const MIN_JWT_ACCESS_TTL_SECONDS = 60;
const MAX_JWT_ACCESS_TTL_SECONDS = 86_400;
const MIN_SESSION_RTR_TTL_DAYS = 1;
const MAX_SESSION_RTR_TTL_DAYS = 365;
const JWT_ISSUER = 'nexhr-api';
const DEFAULT_JWT_AUDIENCE = 'nexhr-web';
const JWT_CLOCK_TOLERANCE_SECONDS = 5;
const HEX_PATTERN = /^[0-9a-fA-F]+$/;
const INTEGER_PATTERN = /^\d+$/;

function parseBoundedPositiveInt(
  rawValue: string | undefined,
  envVarName: string,
  defaultValue: number,
  min: number,
  max: number,
): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return defaultValue;
  }
  const trimmed = rawValue.trim();
  if (!INTEGER_PATTERN.test(trimmed)) {
    throw new Error(
      `Invalid ${envVarName}="${trimmed}": must be an integer between ${min} and ${max}.`,
    );
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `Invalid ${envVarName}="${trimmed}": must be an integer between ${min} and ${max}.`,
    );
  }
  return parsed;
}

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

function extractValidatedPayloadClaims(
  payload: Record<string, unknown>,
): AuthTokenPayload | null {
  const sub = typeof payload.sub === 'string' ? payload.sub.trim() : '';
  const sid = typeof payload.sid === 'string' ? payload.sid.trim() : '';
  if (
    !sub ||
    !sid ||
    (payload.typ !== 'access' && payload.typ !== 'refresh') ||
    typeof payload.tv !== 'number' ||
    !Number.isInteger(payload.tv) ||
    payload.tv < 1
  ) {
    return null;
  }

  return {
    sub,
    sid,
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
}

interface KeyPairHolder {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  kid: string;
}

@Injectable()
export class LeanNestAuthRtrService {
  private keyPairPromise: Promise<KeyPairHolder> | null = null;
  private cachedPrivEnv: string | undefined;
  private cachedPubEnv: string | undefined;
  private cachedKeyIdEnv: string | undefined;

  constructor(@Optional() private readonly configService?: ConfigService) {
    // Fail fast on malformed TTL configuration even when constructed outside ConfigModule.
    this.resolveAccessTtlSeconds();
    this.resolveRefreshTtlDays();

    if (this.getConfigValue('NODE_ENV') === 'production') {
      const priv = decodePemFromEnv(this.getConfigValue('JWT_PRIVATE_KEY_PEM'));
      const pub = decodePemFromEnv(this.getConfigValue('JWT_PUBLIC_KEY_PEM'));
      if (!priv || !pub) {
        throw new Error(
          'FATAL: JWT_PRIVATE_KEY_PEM and JWT_PUBLIC_KEY_PEM are required in production (raw PEM with \\n or base64-encoded PEM).',
        );
      }
    }
  }

  private getConfigValue(key: string): string | undefined {
    const fromConfig = this.configService?.get<string | number>(key);
    if (
      fromConfig !== undefined &&
      fromConfig !== null &&
      String(fromConfig).trim() !== ''
    ) {
      return String(fromConfig);
    }
    return process.env[key];
  }

  private resolveJwtAudience(): string {
    return this.getConfigValue('JWT_AUDIENCE')?.trim() || DEFAULT_JWT_AUDIENCE;
  }

  private deriveKeyId(material: string): string {
    return (
      this.getConfigValue('JWT_KEY_ID')?.trim() ||
      createHash('sha256').update(material).digest('hex').slice(0, 16)
    );
  }

  resolveAccessTtlSeconds(): number {
    return parseBoundedPositiveInt(
      this.getConfigValue('JWT_ACCESS_TTL_SECONDS'),
      'JWT_ACCESS_TTL_SECONDS',
      DEFAULT_JWT_ACCESS_TTL_SECONDS,
      MIN_JWT_ACCESS_TTL_SECONDS,
      MAX_JWT_ACCESS_TTL_SECONDS,
    );
  }

  resolveRefreshTtlDays(): number {
    return parseBoundedPositiveInt(
      this.getConfigValue('SESSION_RTR_TTL_DAYS'),
      'SESSION_RTR_TTL_DAYS',
      DEFAULT_SESSION_RTR_TTL_DAYS,
      MIN_SESSION_RTR_TTL_DAYS,
      MAX_SESSION_RTR_TTL_DAYS,
    );
  }

  private async getKeys(): Promise<KeyPairHolder> {
    const rawPriv = this.getConfigValue('JWT_PRIVATE_KEY_PEM');
    const rawPub = this.getConfigValue('JWT_PUBLIC_KEY_PEM');
    const rawKeyId = this.getConfigValue('JWT_KEY_ID');

    if (
      this.keyPairPromise &&
      this.cachedPrivEnv === rawPriv &&
      this.cachedPubEnv === rawPub &&
      this.cachedKeyIdEnv === rawKeyId
    ) {
      return this.keyPairPromise;
    }

    this.cachedPrivEnv = rawPriv;
    this.cachedPubEnv = rawPub;
    this.cachedKeyIdEnv = rawKeyId;

    const privPem = decodePemFromEnv(rawPriv);
    const pubPem = decodePemFromEnv(rawPub);

    if (privPem && pubPem) {
      const kid = this.deriveKeyId(pubPem);
      this.keyPairPromise = Promise.all([
        importPKCS8(privPem, 'RS256'),
        importSPKI(pubPem, 'RS256'),
      ])
        .then(([privateKey, publicKey]) => ({ privateKey, publicKey, kid }))
        .catch((err) => {
          this.keyPairPromise = null;
          throw err;
        });
      return this.keyPairPromise;
    }

    if (this.getConfigValue('NODE_ENV') === 'production') {
      throw new Error(
        'FATAL: JWT_PRIVATE_KEY_PEM and JWT_PUBLIC_KEY_PEM are required in production.',
      );
    }

    // Non-production ephemeral RS256 keypair (generated once per process)
    this.keyPairPromise = generateKeyPair('RS256', {
      modulusLength: 2048,
      extractable: true,
    }).then(({ privateKey, publicKey }) => ({
      privateKey,
      publicKey,
      kid: rawKeyId?.trim() || `dev-${randomBytes(6).toString('hex')}`,
    }));
    return this.keyPairPromise;
  }

  getCookiePolicy(isProduction: boolean, domain?: string): RtrCookiePolicy {
    const resolvedDomain = domain?.trim() || undefined;
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      ...(resolvedDomain ? { domain: resolvedDomain } : {}),
      maxAgeMs: this.resolveRefreshTtlDays() * 24 * 60 * 60 * 1000,
      path: '/api/v1/auth',
    };
  }

  getAccessCookiePolicy(
    isProduction: boolean,
    domain?: string,
  ): RtrCookiePolicy {
    const resolvedDomain = domain?.trim() || undefined;
    return {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      ...(resolvedDomain ? { domain: resolvedDomain } : {}),
      maxAgeMs: this.resolveAccessTtlSeconds() * 1000,
      path: '/',
    };
  }

  getTokenPolicy(): TokenRotationDescriptor {
    return {
      algorithm: 'RS256',
      accessTtlSeconds: this.resolveAccessTtlSeconds(),
      refreshTtlDays: this.resolveRefreshTtlDays(),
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
    if (
      typeof password !== 'string' ||
      typeof storedHash !== 'string' ||
      !storedHash.startsWith('$argon2id$')
    ) {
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
    const { privateKey, kid } = await this.getKeys();
    const nowSec = Math.floor(Date.now() / 1000);
    return new SignJWT({
      sid: payload.sid,
      typ: payload.typ,
      tv: payload.tv,
      ...(payload.email !== undefined ? { email: payload.email } : {}),
      ...(payload.tid !== undefined ? { tid: payload.tid } : {}),
      ...(payload.fid !== undefined ? { fid: payload.fid } : {}),
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid })
      .setIssuer(JWT_ISSUER)
      .setAudience(this.resolveJwtAudience())
      .setSubject(payload.sub)
      .setJti(randomUUID())
      .setNotBefore(nowSec)
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + expiresInSeconds)
      .sign(privateKey);
  }

  async verifyToken(token: string): Promise<AuthTokenPayload | null> {
    if (!token || typeof token !== 'string') {
      return null;
    }
    try {
      const { publicKey, kid } = await this.getKeys();
      const header = decodeProtectedHeader(token);
      if (
        header.alg !== 'RS256' ||
        header.typ !== 'JWT' ||
        typeof header.kid !== 'string' ||
        header.kid.length === 0 ||
        !this.safeEqualString(header.kid, kid)
      ) {
        return null;
      }

      const { payload } = await jwtVerify(token, publicKey, {
        algorithms: ['RS256'],
        issuer: JWT_ISSUER,
        audience: this.resolveJwtAudience(),
        clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
        requiredClaims: ['sub', 'iat', 'nbf', 'exp', 'jti'],
      });

      return extractValidatedPayloadClaims(
        payload as unknown as Record<string, unknown>,
      );
    } catch {
      return null;
    }
  }

  /**
   * Cryptographically verifies RS256 signature, `typ`, `kid`, `iss`, `aud`,
   * `nbf`, `iat`, `exp` presence, and `jti` while allowing expired `exp`.
   * Exclusively for `POST /auth/logout` so an expired access token can still
   * safely identify its session family for server-side revocation.
   */
  async verifyTokenAllowExpired(
    token: string,
  ): Promise<AuthTokenPayload | null> {
    const live = await this.verifyToken(token);
    if (live) {
      return live;
    }
    if (!token || typeof token !== 'string') {
      return null;
    }
    try {
      const { publicKey, kid } = await this.getKeys();
      const header = decodeProtectedHeader(token);
      if (
        header.alg !== 'RS256' ||
        header.typ !== 'JWT' ||
        typeof header.kid !== 'string' ||
        header.kid.length === 0 ||
        !this.safeEqualString(header.kid, kid)
      ) {
        return null;
      }

      const verified = await compactVerify(token, publicKey, {
        algorithms: ['RS256'],
      });
      const decoded = JSON.parse(
        Buffer.from(verified.payload).toString('utf8'),
      ) as unknown;
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
        return null;
      }

      const claims = decoded as Record<string, unknown>;
      const expectedAud = this.resolveJwtAudience();
      const audMatches =
        claims.aud === expectedAud ||
        (Array.isArray(claims.aud) && claims.aud.includes(expectedAud));

      const nowSec = Math.floor(Date.now() / 1000);
      if (
        claims.iss !== JWT_ISSUER ||
        !audMatches ||
        typeof claims.jti !== 'string' ||
        claims.jti.trim().length === 0 ||
        typeof claims.iat !== 'number' ||
        typeof claims.nbf !== 'number' ||
        typeof claims.exp !== 'number' ||
        claims.nbf > nowSec + JWT_CLOCK_TOLERANCE_SECONDS
      ) {
        return null;
      }

      return extractValidatedPayloadClaims(claims);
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
    if (
      leftHex.length === 0 ||
      leftHex.length % 2 !== 0 ||
      leftHex.length !== rightHex.length ||
      !HEX_PATTERN.test(leftHex) ||
      !HEX_PATTERN.test(rightHex)
    ) {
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
