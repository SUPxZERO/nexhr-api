import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

/**
 * Runtime service profile controlling which environment variables are strictly
 * required at boot in `NODE_ENV=production`.
 */
export type ServiceProfile = 'api' | 'worker' | 'device-gateway';

/**
 * Known synthetic 32-byte (64-hex) dev-only keys shipped in `.env.example`.
 * In `NODE_ENV=production`, startup MUST fail fast if any secret matches one.
 */
export const SYNTHETIC_DEV_SECRET_HEXES: ReadonlySet<string> = new Set([
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
  '1111222233334444555566667777888899990000aaaabbbbccccddddeeeeffff',
  'aaaabbbbccccddddeeeeffff0000111122223333444455556666777788889999',
]);

const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /change_me/i,
  /<account_id>/i,
  /<[^>]+>/,
  /your[_-]?secret/i,
  /replace[_-]?me/i,
  /example\.com/i,
];

const DEV_DATABASE_PASSWORD_PATTERN = /nexhr_dev_password/i;
const LOCALHOST_HOST_PATTERN = /^(?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/i;
const KEY_LENGTH_BYTES = 32;
const MAX_TRUST_PROXY_HOPS = 10;
const MAX_JWT_META_LENGTH = 128;
const MIN_R2_MAX_OBJECT_BYTES = 1024;
const MAX_R2_MAX_OBJECT_BYTES = 104_857_600; // 100 MiB
const SAFE_JWT_KEY_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

let activeServiceProfile: ServiceProfile = 'api';

export function setActiveServiceProfile(profile: ServiceProfile): void {
  activeServiceProfile = profile;
}

export function getActiveServiceProfile(): ServiceProfile {
  return activeServiceProfile;
}

function isBlank(value: string | undefined): boolean {
  return !value || value.trim().length === 0;
}

function hasPlaceholderToken(value: string): boolean {
  return PLACEHOLDER_PATTERNS.some((pattern) => pattern.test(value));
}

function isLowEntropySecret(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (SYNTHETIC_DEV_SECRET_HEXES.has(normalized)) {
    return true;
  }
  // Reject repeated single-character secrets (e.g. "aaaa...").
  if (normalized.length > 0 && new Set(normalized).size <= 2) {
    return true;
  }
  return false;
}

/**
 * Decodes either a raw PEM (with escaped `\n`) or a base64-encoded PEM.
 */
function decodePemCandidate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const normalized = trimmed.includes('\\n')
    ? trimmed.replace(/\\n/g, '\n')
    : trimmed;
  if (normalized.includes('-----BEGIN ') && normalized.includes('-----END ')) {
    return normalized;
  }

  try {
    const decoded = Buffer.from(trimmed, 'base64').toString('utf8');
    if (decoded.includes('-----BEGIN ') && decoded.includes('-----END ')) {
      return decoded;
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Decodes a strict canonical 32-byte key (64 hex chars or 44-char padded base64)
 * aligned with `FieldEncryptionService`. Returns `null` if invalid.
 */
function decode32ByteKey(raw: string): Buffer | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }
  if (/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length === KEY_LENGTH_BYTES) {
      return decoded;
    }
  }
  return null;
}

function parseIntInRange(
  raw: string | undefined,
  field: string,
  min: number,
  max: number,
  ctx: z.RefinementCtx,
): void {
  if (isBlank(raw)) return;
  const trimmed = raw!.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [field],
      message: `${field} must be an integer between ${min} and ${max} (got "${trimmed}").`,
    });
    return;
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: [field],
      message: `${field} must be an integer between ${min} and ${max} (got "${trimmed}").`,
    });
  }
}

function parseUrlProtocol(raw: string): string | null {
  try {
    return new URL(raw).protocol;
  } catch {
    return null;
  }
}

function parseUrlHostname(raw: string): string | null {
  try {
    return new URL(raw).hostname;
  } catch {
    return null;
  }
}

const optionalString = z.preprocess(
  (value) => (typeof value === 'string' ? value : undefined),
  z.string().optional(),
);

export const baseEnvSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'test', 'production', 'staging'])
      .optional()
      .default('development'),
    LOG_LEVEL: optionalString,
    PORT: optionalString,
    TRUST_PROXY_HOPS: optionalString,
    CORS_ORIGIN: optionalString,
    ALLOWED_ORIGINS: optionalString,
    WEB_ORIGIN: optionalString,
    APP_ORIGIN: optionalString,
    API_ORIGIN: optionalString,
    API_BASE_URL: optionalString,
    API_PUBLIC_URL: optionalString,
    PUBLIC_API_URL: optionalString,
    API_URL: optionalString,
    COOKIE_DOMAIN: optionalString,
    ENABLE_SWAGGER: optionalString,
    RAILWAY_ENVIRONMENT: optionalString,
    RAILWAY_PUBLIC_DOMAIN: optionalString,
    SKIP_RLS_ROLE_CHECK: optionalString,

    // Database & Redis
    DATABASE_URL: optionalString,
    DIRECT_URL: optionalString,
    POSTGRES_APP_PASSWORD: optionalString,
    REDIS_URL: optionalString,

    // Cloudflare R2
    R2_ACCOUNT_ID: optionalString,
    R2_ENDPOINT: optionalString,
    R2_ACCESS_KEY_ID: optionalString,
    R2_SECRET_ACCESS_KEY: optionalString,
    R2_BUCKET_NAME: optionalString,
    R2_BUCKET: optionalString,
    R2_MAX_OBJECT_BYTES: optionalString,
    R2_PUBLIC_MAPS_URL: optionalString,
    LOCAL_R2_DIR: optionalString,
    STORAGE_LOCAL_DIR: optionalString,

    // Auth / JWT / WebAuthn
    JWT_ALGORITHM: optionalString,
    JWT_PRIVATE_KEY_PEM: optionalString,
    JWT_PUBLIC_KEY_PEM: optionalString,
    JWT_AUDIENCE: optionalString,
    JWT_KEY_ID: optionalString,
    JWT_ACCESS_TTL_SECONDS: optionalString,
    SESSION_RTR_TTL_DAYS: optionalString,
    WEBAUTHN_RP_ID: optionalString,
    WEBAUTHN_RP_NAME: optionalString,
    WEBAUTHN_ORIGIN: optionalString,
    WEBAUTHN_EXPECTED_ORIGINS: optionalString,
    TOTP_ISSUER: optionalString,

    // Crypto, HMAC, Webhook & TOTP secrets
    PII_ENCRYPTION_KEY: optionalString,
    TELEGRAM_BOT_SECRET_KEY: optionalString,
    APPROVAL_HMAC_SECRET: optionalString,
    QR_TOTP_SECRET: optionalString,
    WORM_ANCHOR_SIGNING_KEY: optionalString,
    WEBHOOK_SIGNING_SECRET: optionalString,

    // Notifications & Queues
    TELEGRAM_PLATFORM_BOT_TOKEN: optionalString,
    TELEGRAM_PLATFORM_BOT_USERNAME: optionalString,
    WEB_PUSH_SUBJECT: optionalString,
    MAINTENANCE_WORM_CRON: optionalString,

    // Local Document / OCR / CV Engine
    TYPST_BIN_PATH: optionalString,
    TYPST_BIN: optionalString,
    TYPST_FONT_PATHS: optionalString,
    TYPST_FONT_PATH: optionalString,
    TESSERACT_LANG_PATH: optionalString,
    ONNX_MODEL_PATH: optionalString,

    // Biometric Device Gateway
    DEVICE_GATEWAY_PORT: optionalString,
    DEVICE_ALLOWED_PINS: optionalString,
    DEVICE_ALLOWED_IPS: optionalString,
    DEVICE_TRUSTED_PROXIES: optionalString,
    TRUSTED_PROXY_CIDRS: optionalString,
    DEVICE_TRUST_PROXY: optionalString,
    DEVICE_SNAPSHOT_RETENTION_DAYS: optionalString,
    DEVICE_DELETE_ESCALATION_HOURS: optionalString,

    // Universal Approvals
    BACKDATE_EXTRA_STAGE_DAYS: optionalString,
  })
  .passthrough();

export type ValidatedEnv = z.infer<typeof baseEnvSchema>;

/**
 * Creates a Zod env schema bound to a specific service profile.
 * - In `development`/`test`, `.env.example` defaults and empty dev JWT PEMs are permitted.
 * - In `production`, missing, malformed, placeholder, or synthetic-dev secrets fail fast.
 */
export function createEnvSchema(profile: ServiceProfile = 'api') {
  return baseEnvSchema.superRefine((env, ctx) => {
    // Always validate numeric bounds across all environments so typos fail fast.
    parseIntInRange(env.PORT, 'PORT', 1, 65535, ctx);
    parseIntInRange(
      env.TRUST_PROXY_HOPS,
      'TRUST_PROXY_HOPS',
      0,
      MAX_TRUST_PROXY_HOPS,
      ctx,
    );
    parseIntInRange(
      env.DEVICE_GATEWAY_PORT,
      'DEVICE_GATEWAY_PORT',
      1,
      65535,
      ctx,
    );
    parseIntInRange(
      env.JWT_ACCESS_TTL_SECONDS,
      'JWT_ACCESS_TTL_SECONDS',
      60,
      86400,
      ctx,
    );
    parseIntInRange(
      env.SESSION_RTR_TTL_DAYS,
      'SESSION_RTR_TTL_DAYS',
      1,
      365,
      ctx,
    );
    parseIntInRange(
      env.R2_MAX_OBJECT_BYTES,
      'R2_MAX_OBJECT_BYTES',
      MIN_R2_MAX_OBJECT_BYTES,
      MAX_R2_MAX_OBJECT_BYTES,
      ctx,
    );

    if (env.JWT_AUDIENCE !== undefined && env.JWT_AUDIENCE !== '') {
      const audience = env.JWT_AUDIENCE.trim();
      if (
        audience.length === 0 ||
        audience.length > MAX_JWT_META_LENGTH ||
        hasControlOrWhitespace(audience)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_AUDIENCE'],
          message: `JWT_AUDIENCE must be a non-empty string up to ${MAX_JWT_META_LENGTH} characters without whitespace or control characters.`,
        });
      }
    }

    if (env.JWT_KEY_ID !== undefined && env.JWT_KEY_ID !== '') {
      const keyId = env.JWT_KEY_ID.trim();
      if (
        keyId.length === 0 ||
        keyId.length > MAX_JWT_META_LENGTH ||
        !SAFE_JWT_KEY_ID_PATTERN.test(keyId)
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_KEY_ID'],
          message: `JWT_KEY_ID must be 1..${MAX_JWT_META_LENGTH} characters matching [A-Za-z0-9._:-].`,
        });
      }
    }

    if (env.NODE_ENV !== 'production') {
      return;
    }

    const requireNonEmptyNonPlaceholder = (
      field: keyof ValidatedEnv,
      raw: string | undefined,
    ): string | null => {
      if (isBlank(raw)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${String(field)} is required in production.`,
        });
        return null;
      }
      const trimmed = raw!.trim();
      if (hasPlaceholderToken(trimmed)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${String(field)} contains a placeholder value in production.`,
        });
        return null;
      }
      return trimmed;
    };

    // --- Common required production configuration ---
    const databaseUrl = requireNonEmptyNonPlaceholder(
      'DATABASE_URL',
      env.DATABASE_URL,
    );
    if (databaseUrl) {
      const protocol = parseUrlProtocol(databaseUrl);
      if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message:
            'DATABASE_URL must be a valid postgres:// or postgresql:// URL in production.',
        });
      }
      if (DEV_DATABASE_PASSWORD_PATTERN.test(databaseUrl)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['DATABASE_URL'],
          message:
            'DATABASE_URL must not use the dev password "nexhr_dev_password" in production.',
        });
      }
    }

    const redisUrl = requireNonEmptyNonPlaceholder('REDIS_URL', env.REDIS_URL);
    if (redisUrl) {
      const protocol = parseUrlProtocol(redisUrl);
      if (protocol !== 'redis:' && protocol !== 'rediss:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['REDIS_URL'],
          message:
            'REDIS_URL must be a valid redis:// or rediss:// URL in production.',
        });
      }
    }

    const require32ByteKey = (
      field: 'PII_ENCRYPTION_KEY' | 'TELEGRAM_BOT_SECRET_KEY',
    ): Buffer | null => {
      const val = requireNonEmptyNonPlaceholder(field, env[field]);
      if (!val) return null;
      if (isLowEntropySecret(val)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${field} must not match a synthetic dev key or low-entropy pattern in production.`,
        });
        return null;
      }
      const decoded = decode32ByteKey(val);
      if (!decoded) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message: `${field} must be a canonical 32-byte key (64 hex chars or 44-char base64 matching ^[A-Za-z0-9+/]{43}=$) in production.`,
        });
        return null;
      }
      return decoded;
    };

    const piiKeyBuf = require32ByteKey('PII_ENCRYPTION_KEY');
    const telegramKeyBuf = require32ByteKey('TELEGRAM_BOT_SECRET_KEY');
    if (piiKeyBuf && telegramKeyBuf && timingSafeEqual(piiKeyBuf, telegramKeyBuf)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['TELEGRAM_BOT_SECRET_KEY'],
        message:
          'PII_ENCRYPTION_KEY and TELEGRAM_BOT_SECRET_KEY must be distinct 32-byte keys in production.',
      });
    }

    // --- Object Storage (API + Worker) ---
    if (profile === 'api' || profile === 'worker') {
      requireNonEmptyNonPlaceholder('R2_ACCOUNT_ID', env.R2_ACCOUNT_ID);
      const r2Endpoint = requireNonEmptyNonPlaceholder(
        'R2_ENDPOINT',
        env.R2_ENDPOINT,
      );
      if (r2Endpoint && parseUrlProtocol(r2Endpoint) !== 'https:') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['R2_ENDPOINT'],
          message: 'R2_ENDPOINT must be a valid https:// URL in production.',
        });
      }
      requireNonEmptyNonPlaceholder('R2_ACCESS_KEY_ID', env.R2_ACCESS_KEY_ID);
      requireNonEmptyNonPlaceholder(
        'R2_SECRET_ACCESS_KEY',
        env.R2_SECRET_ACCESS_KEY,
      );
      const bucket = env.R2_BUCKET_NAME?.trim() || env.R2_BUCKET?.trim();
      if (!bucket || hasPlaceholderToken(bucket)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['R2_BUCKET_NAME'],
          message:
            'R2_BUCKET_NAME (or R2_BUCKET) is required and must not be a placeholder in production.',
        });
      }
    }

    // --- API-specific production requirements ---
    if (profile === 'api') {
      const privRaw = requireNonEmptyNonPlaceholder(
        'JWT_PRIVATE_KEY_PEM',
        env.JWT_PRIVATE_KEY_PEM,
      );
      if (privRaw && !decodePemCandidate(privRaw)?.includes('PRIVATE KEY')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_PRIVATE_KEY_PEM'],
          message:
            'JWT_PRIVATE_KEY_PEM must be a valid PEM private key (raw or base64-encoded) in production.',
        });
      }

      const pubRaw = requireNonEmptyNonPlaceholder(
        'JWT_PUBLIC_KEY_PEM',
        env.JWT_PUBLIC_KEY_PEM,
      );
      if (pubRaw && !decodePemCandidate(pubRaw)?.includes('PUBLIC KEY')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['JWT_PUBLIC_KEY_PEM'],
          message:
            'JWT_PUBLIC_KEY_PEM must be a valid PEM public key (raw or base64-encoded) in production.',
        });
      }

      const requireMin32Secret = (
        field: 'APPROVAL_HMAC_SECRET' | 'QR_TOTP_SECRET',
      ) => {
        const val = requireNonEmptyNonPlaceholder(field, env[field]);
        if (!val) return;
        if (val.length < 32) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} must be at least 32 characters in production.`,
          });
        } else if (isLowEntropySecret(val)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: [field],
            message: `${field} must not match a synthetic dev key or low-entropy pattern in production.`,
          });
        }
      };

      requireMin32Secret('APPROVAL_HMAC_SECRET');
      requireMin32Secret('QR_TOTP_SECRET');

      const corsOrigin = requireNonEmptyNonPlaceholder(
        'CORS_ORIGIN',
        env.CORS_ORIGIN,
      );
      if (corsOrigin) {
        const origins = corsOrigin
          .split(',')
          .map((o) => o.trim())
          .filter(Boolean);
        if (origins.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['CORS_ORIGIN'],
            message:
              'CORS_ORIGIN must contain at least one explicit https:// origin in production.',
          });
        }
        for (const origin of origins) {
          if (origin === '*') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['CORS_ORIGIN'],
              message:
                'CORS_ORIGIN must not contain wildcard "*" when credentials are enabled in production.',
            });
            continue;
          }
          const protocol = parseUrlProtocol(origin);
          const hostname = parseUrlHostname(origin);
          if (protocol !== 'https:' || !hostname) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['CORS_ORIGIN'],
              message: `CORS_ORIGIN entry "${origin}" must be a valid https:// origin in production.`,
            });
          } else if (LOCALHOST_HOST_PATTERN.test(hostname)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['CORS_ORIGIN'],
              message: `CORS_ORIGIN entry "${origin}" must not point to localhost in production.`,
            });
          }
        }
      }

      const cookieDomain = requireNonEmptyNonPlaceholder(
        'COOKIE_DOMAIN',
        env.COOKIE_DOMAIN,
      );
      if (cookieDomain) {
        if (
          /\s/.test(cookieDomain) ||
          cookieDomain.includes('://') ||
          !/^\.?[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/.test(cookieDomain)
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['COOKIE_DOMAIN'],
            message:
              'COOKIE_DOMAIN must be a valid domain (e.g. ".nexhr.io") in production.',
          });
        }
      }
    }

    // --- Device Gateway-specific production requirements ---
    if (profile === 'device-gateway') {
      requireNonEmptyNonPlaceholder(
        'DEVICE_GATEWAY_PORT',
        env.DEVICE_GATEWAY_PORT ?? env.PORT,
      );
    }

    // Disallow disabling RLS role checks in production
    if (env.SKIP_RLS_ROLE_CHECK === 'true') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['SKIP_RLS_ROLE_CHECK'],
        message: 'SKIP_RLS_ROLE_CHECK must never be "true" in production.',
      });
    }
  });
}

/**
 * Validates environment variables for the given service profile and throws a
 * detailed error listing every invalid/missing variable on failure.
 */
export function validateEnv(
  rawEnv: Record<string, unknown>,
  profile: ServiceProfile = getActiveServiceProfile(),
): ValidatedEnv {
  const result = createEnvSchema(profile).safeParse(rawEnv);
  if (!result.success) {
    const details = result.error.issues
      .map((issue) => {
        const key = issue.path.length > 0 ? issue.path.join('.') : 'env';
        return `  - ${key}: ${issue.message}`;
      })
      .join('\n');
    throw new Error(
      `Invalid environment configuration for service profile "${profile}":\n${details}`,
    );
  }
  return result.data;
}

/**
 * Strictly parses `TRUST_PROXY_HOPS` as a finite integer in `[0, 10]`.
 * Rejects NaN, negative, fractional, or excessive hop counts.
 */
export function parseTrustProxyHops(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') {
    return 1;
  }
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `Invalid TRUST_PROXY_HOPS="${trimmed}": must be an integer between 0 and ${MAX_TRUST_PROXY_HOPS}.`,
    );
  }
  const parsed = Number(trimmed);
  if (
    !Number.isSafeInteger(parsed) ||
    parsed < 0 ||
    parsed > MAX_TRUST_PROXY_HOPS
  ) {
    throw new Error(
      `Invalid TRUST_PROXY_HOPS="${trimmed}": must be an integer between 0 and ${MAX_TRUST_PROXY_HOPS}.`,
    );
  }
  return parsed;
}
