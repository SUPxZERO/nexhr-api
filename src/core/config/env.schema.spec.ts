import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  baseEnvSchema,
  getActiveServiceProfile,
  parseTrustProxyHops,
  setActiveServiceProfile,
  SYNTHETIC_DEV_SECRET_HEXES,
  validateEnv,
} from './env.schema';

const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});

function randomHex32(): string {
  return randomBytes(32).toString('hex');
}

function randomBase64(bytes = 32): string {
  return randomBytes(bytes).toString('base64');
}

function makeValidProdApiEnv(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  return {
    NODE_ENV: 'production',
    PORT: '4000',
    TRUST_PROXY_HOPS: '1',
    DATABASE_URL:
      'postgresql://nexhr_app:s3cr3tPr0dPass!@postgres.railway.internal:5432/nexhr_prod',
    REDIS_URL:
      'rediss://default:r3d1sPr0dPass!@redis.railway.internal:6379',
    PII_ENCRYPTION_KEY: randomHex32(),
    TELEGRAM_BOT_SECRET_KEY: randomBase64(32),
    APPROVAL_HMAC_SECRET: randomHex32(),
    QR_TOTP_SECRET: randomHex32(),
    JWT_PRIVATE_KEY_PEM: Buffer.from(privateKey).toString('base64'),
    JWT_PUBLIC_KEY_PEM: Buffer.from(publicKey).toString('base64'),
    R2_ACCOUNT_ID: 'acc9f8e7d6c5b4a3210987654321fedc',
    R2_ENDPOINT: 'https://acc9f8e7d6c5b4a3210987654321fedc.r2.cloudflarestorage.com',
    R2_ACCESS_KEY_ID: 'r2accesskeyprod123456789',
    R2_SECRET_ACCESS_KEY: 'r2secretaccesskeyprod987654321',
    R2_BUCKET_NAME: 'nexhr-prod-documents',
    CORS_ORIGIN: 'https://app.nexhr.io',
    COOKIE_DOMAIN: '.nexhr.io',
    ...overrides,
  };
}

describe('env.schema', () => {
  afterEach(() => {
    setActiveServiceProfile('api');
  });

  describe('development and test defaults', () => {
    it('allows empty env in test mode with default NODE_ENV fallback', () => {
      const parsed = validateEnv({ NODE_ENV: 'test' }, 'api');
      expect(parsed.NODE_ENV).toBe('test');
    });

    it('allows .env.example dev synthetic hex keys and empty JWT PEMs in development', () => {
      const [pii, telegram, approval, totp] = [...SYNTHETIC_DEV_SECRET_HEXES];
      const parsed = validateEnv(
        {
          NODE_ENV: 'development',
          PORT: '4000',
          TRUST_PROXY_HOPS: '1',
          DATABASE_URL:
            'postgresql://nexhr_app:nexhr_dev_password@localhost:5432/nexhr_dev',
          REDIS_URL: 'redis://localhost:6379',
          JWT_PRIVATE_KEY_PEM: '',
          JWT_PUBLIC_KEY_PEM: '',
          PII_ENCRYPTION_KEY: pii,
          TELEGRAM_BOT_SECRET_KEY: telegram,
          APPROVAL_HMAC_SECRET: approval,
          QR_TOTP_SECRET: totp,
          R2_ACCOUNT_ID: 'CHANGE_ME_CLOUDFLARE_ACCOUNT_ID',
          R2_ENDPOINT: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com',
          CORS_ORIGIN: 'http://localhost:3000',
          COOKIE_DOMAIN: '',
        },
        'api',
      );
      expect(parsed.NODE_ENV).toBe('development');
      expect(parsed.PORT).toBe('4000');
    });

    it('rejects malformed numeric vars even in development/test', () => {
      expect(() =>
        validateEnv({ NODE_ENV: 'test', PORT: '99999' }, 'api'),
      ).toThrow(/PORT/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '-1' }, 'api'),
      ).toThrow(/TRUST_PROXY_HOPS/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', TRUST_PROXY_HOPS: 'abc' }, 'api'),
      ).toThrow(/TRUST_PROXY_HOPS/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', TRUST_PROXY_HOPS: '25' }, 'api'),
      ).toThrow(/TRUST_PROXY_HOPS/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', DEVICE_GATEWAY_PORT: '0' }, 'device-gateway'),
      ).toThrow(/DEVICE_GATEWAY_PORT/);
    });

    it('validates JWT_AUDIENCE, JWT_KEY_ID, and R2_MAX_OBJECT_BYTES bounds across environments', () => {
      const valid = validateEnv(
        {
          NODE_ENV: 'test',
          JWT_AUDIENCE: 'nexhr-api',
          JWT_KEY_ID: 'nexhr-rs256-2026_01:v1',
          R2_MAX_OBJECT_BYTES: '10485760',
        },
        'api',
      );
      expect(valid.JWT_AUDIENCE).toBe('nexhr-api');
      expect(valid.JWT_KEY_ID).toBe('nexhr-rs256-2026_01:v1');
      expect(valid.R2_MAX_OBJECT_BYTES).toBe('10485760');

      // Empty strings are permitted for optional overrides (matching .env.example)
      expect(() =>
        validateEnv(
          {
            NODE_ENV: 'test',
            JWT_AUDIENCE: '',
            JWT_KEY_ID: '',
            R2_MAX_OBJECT_BYTES: '',
          },
          'api',
        ),
      ).not.toThrow();

      // JWT_AUDIENCE rejections
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_AUDIENCE: '   ' }, 'api'),
      ).toThrow(/JWT_AUDIENCE/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_AUDIENCE: 'nexhr web' }, 'api'),
      ).toThrow(/JWT_AUDIENCE/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_AUDIENCE: 'a'.repeat(129) }, 'api'),
      ).toThrow(/JWT_AUDIENCE/);

      // JWT_KEY_ID rejections
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_KEY_ID: '   ' }, 'api'),
      ).toThrow(/JWT_KEY_ID/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_KEY_ID: 'bad kid/1' }, 'api'),
      ).toThrow(/JWT_KEY_ID/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_KEY_ID: 'k'.repeat(129) }, 'api'),
      ).toThrow(/JWT_KEY_ID/);

      // R2_MAX_OBJECT_BYTES rejections
      expect(() =>
        validateEnv({ NODE_ENV: 'test', R2_MAX_OBJECT_BYTES: '1023' }, 'api'),
      ).toThrow(/R2_MAX_OBJECT_BYTES/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', R2_MAX_OBJECT_BYTES: '104857601' },
          'api',
        ),
      ).toThrow(/R2_MAX_OBJECT_BYTES/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', R2_MAX_OBJECT_BYTES: '10mb' }, 'api'),
      ).toThrow(/R2_MAX_OBJECT_BYTES/);
    });

    it('validates JWT TTLs, JWT_ALGORITHM, LOG_LEVEL, operational day/hour bounds, and font/seed path traversal', () => {
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_ACCESS_TTL_SECONDS: '59' }, 'api'),
      ).toThrow(/JWT_ACCESS_TTL_SECONDS/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', JWT_ACCESS_TTL_SECONDS: '86401' },
          'api',
        ),
      ).toThrow(/JWT_ACCESS_TTL_SECONDS/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', SESSION_RTR_TTL_DAYS: '0' }, 'api'),
      ).toThrow(/SESSION_RTR_TTL_DAYS/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', SESSION_RTR_TTL_DAYS: '366' }, 'api'),
      ).toThrow(/SESSION_RTR_TTL_DAYS/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', JWT_ALGORITHM: 'HS256' }, 'api'),
      ).toThrow(/JWT_ALGORITHM/);
      expect(() =>
        validateEnv({ NODE_ENV: 'test', LOG_LEVEL: 'noisy' }, 'api'),
      ).toThrow(/LOG_LEVEL/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', BACKDATE_EXTRA_STAGE_DAYS: '0' },
          'api',
        ),
      ).toThrow(/BACKDATE_EXTRA_STAGE_DAYS/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', DEVICE_SNAPSHOT_RETENTION_DAYS: '9999' },
          'api',
        ),
      ).toThrow(/DEVICE_SNAPSHOT_RETENTION_DAYS/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', DEVICE_DELETE_ESCALATION_HOURS: '0' },
          'api',
        ),
      ).toThrow(/DEVICE_DELETE_ESCALATION_HOURS/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', TYPST_FONT_PATHS: '/usr/share/fonts:../secrets' },
          'api',
        ),
      ).toThrow(/TYPST_FONT_PATHS/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', TYPST_FONT_PATH: '/usr/share/fonts\n--bad' },
          'api',
        ),
      ).toThrow(/TYPST_FONT_PATH/);
      expect(() =>
        validateEnv(
          { NODE_ENV: 'test', JL_SEED_V1_DIR: '../../outside' },
          'api',
        ),
      ).toThrow(/JL_SEED_V1_DIR/);
      expect(() =>
        validateEnv(
          {
            NODE_ENV: 'staging',
            RAILWAY_ENVIRONMENT: 'staging',
            SKIP_RLS_ROLE_CHECK: 'true',
          },
          'api',
        ),
      ).toThrow(/SKIP_RLS_ROLE_CHECK/);
    });

    it('maintains 100% env variable parity between baseEnvSchema and .env.example', () => {
      const examplePath = resolve(__dirname, '../../../.env.example');
      const exampleContent = readFileSync(examplePath, 'utf8');
      const exampleKeys = new Set<string>();
      for (const match of exampleContent.matchAll(/^(?:#\s*)?([A-Z][A-Z0-9_]+)=/gm)) {
        exampleKeys.add(match[1]);
      }

      const schemaKeys = new Set(Object.keys(baseEnvSchema.shape));
      const inSchemaNotExample = [...schemaKeys]
        .filter((k) => !exampleKeys.has(k))
        .sort();
      const inExampleNotSchema = [...exampleKeys]
        .filter((k) => !schemaKeys.has(k))
        .sort();

      expect(inSchemaNotExample).toEqual([]);
      expect(inExampleNotSchema).toEqual([]);
    });
  });

  describe('parseTrustProxyHops', () => {
    it('defaults to 1 when unset or empty', () => {
      expect(parseTrustProxyHops(undefined)).toBe(1);
      expect(parseTrustProxyHops('')).toBe(1);
      expect(parseTrustProxyHops('   ')).toBe(1);
    });

    it('accepts integers from 0 to 10', () => {
      expect(parseTrustProxyHops('0')).toBe(0);
      expect(parseTrustProxyHops('1')).toBe(1);
      expect(parseTrustProxyHops('10')).toBe(10);
    });

    it('rejects NaN, negative, fractional, and excessive hops', () => {
      expect(() => parseTrustProxyHops('NaN')).toThrow(/TRUST_PROXY_HOPS/);
      expect(() => parseTrustProxyHops('-2')).toThrow(/TRUST_PROXY_HOPS/);
      expect(() => parseTrustProxyHops('1.5')).toThrow(/TRUST_PROXY_HOPS/);
      expect(() => parseTrustProxyHops('11')).toThrow(/TRUST_PROXY_HOPS/);
      expect(() => parseTrustProxyHops('999')).toThrow(/TRUST_PROXY_HOPS/);
    });
  });

  describe('production fail-fast validation (api profile)', () => {
    it('accepts a valid production api configuration', () => {
      const env = makeValidProdApiEnv();
      expect(() => validateEnv(env, 'api')).not.toThrow();
    });

    it('accepts raw escaped-newline PEM keys in production', () => {
      const env = makeValidProdApiEnv({
        JWT_PRIVATE_KEY_PEM: privateKey.replace(/\n/g, '\\n'),
        JWT_PUBLIC_KEY_PEM: publicKey.replace(/\n/g, '\\n'),
      });
      expect(() => validateEnv(env, 'api')).not.toThrow();
    });

    it('fails fast when required secrets are missing in production', () => {
      const missingKeys = [
        'DATABASE_URL',
        'REDIS_URL',
        'JWT_PRIVATE_KEY_PEM',
        'JWT_PUBLIC_KEY_PEM',
        'PII_ENCRYPTION_KEY',
        'TELEGRAM_BOT_SECRET_KEY',
        'APPROVAL_HMAC_SECRET',
        'QR_TOTP_SECRET',
        'R2_ACCOUNT_ID',
        'R2_ENDPOINT',
        'R2_ACCESS_KEY_ID',
        'R2_SECRET_ACCESS_KEY',
        'R2_BUCKET_NAME',
        'CORS_ORIGIN',
        'COOKIE_DOMAIN',
      ];
      for (const key of missingKeys) {
        const env = makeValidProdApiEnv({ [key]: '' });
        expect(() => validateEnv(env, 'api')).toThrow(new RegExp(key));
      }
    });

    it('fails fast on .env.example synthetic dev hex strings in production', () => {
      const [pii, telegram, approval, totp] = [...SYNTHETIC_DEV_SECRET_HEXES];
      expect(() =>
        validateEnv(makeValidProdApiEnv({ PII_ENCRYPTION_KEY: pii }), 'api'),
      ).toThrow(/PII_ENCRYPTION_KEY/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ TELEGRAM_BOT_SECRET_KEY: telegram }),
          'api',
        ),
      ).toThrow(/TELEGRAM_BOT_SECRET_KEY/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ APPROVAL_HMAC_SECRET: approval }),
          'api',
        ),
      ).toThrow(/APPROVAL_HMAC_SECRET/);
      expect(() =>
        validateEnv(makeValidProdApiEnv({ QR_TOTP_SECRET: totp }), 'api'),
      ).toThrow(/QR_TOTP_SECRET/);
    });

    it('fails fast on CHANGE_ME / angle-bracket placeholders and dev DB password in production', () => {
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ R2_ACCOUNT_ID: 'CHANGE_ME_ACCOUNT_ID' }),
          'api',
        ),
      ).toThrow(/placeholder/i);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            R2_ENDPOINT: 'https://<ACCOUNT_ID>.r2.cloudflarestorage.com',
          }),
          'api',
        ),
      ).toThrow(/R2_ENDPOINT/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            DATABASE_URL:
              'postgresql://nexhr_app:nexhr_dev_password@db.internal:5432/nexhr',
          }),
          'api',
        ),
      ).toThrow(/nexhr_dev_password/);
    });

    it('fails fast on short or low-entropy secrets and invalid key encodings in production', () => {
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ PII_ENCRYPTION_KEY: 'too-short' }),
          'api',
        ),
      ).toThrow(/PII_ENCRYPTION_KEY/);
      const validB64 = randomBase64(32);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ PII_ENCRYPTION_KEY: `${validB64}!` }),
          'api',
        ),
      ).toThrow(/PII_ENCRYPTION_KEY/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            PII_ENCRYPTION_KEY: `${validB64.slice(0, 20)} ${validB64.slice(20)}`,
          }),
          'api',
        ),
      ).toThrow(/PII_ENCRYPTION_KEY/);
      const sharedHex = randomHex32();
      const sharedB64 = Buffer.from(sharedHex, 'hex').toString('base64');
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            PII_ENCRYPTION_KEY: sharedHex,
            TELEGRAM_BOT_SECRET_KEY: sharedHex,
          }),
          'api',
        ),
      ).toThrow(/distinct/i);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            PII_ENCRYPTION_KEY: sharedHex,
            TELEGRAM_BOT_SECRET_KEY: sharedB64,
          }),
          'api',
        ),
      ).toThrow(/distinct/i);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ APPROVAL_HMAC_SECRET: 'short' }),
          'api',
        ),
      ).toThrow(/APPROVAL_HMAC_SECRET/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ QR_TOTP_SECRET: 'a'.repeat(32) }),
          'api',
        ),
      ).toThrow(/QR_TOTP_SECRET/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ JWT_PRIVATE_KEY_PEM: 'not-a-pem' }),
          'api',
        ),
      ).toThrow(/JWT_PRIVATE_KEY_PEM/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ JWT_PUBLIC_KEY_PEM: 'not-a-pem' }),
          'api',
        ),
      ).toThrow(/JWT_PUBLIC_KEY_PEM/);
    });

    it('fails fast on wildcard, http, or localhost CORS_ORIGIN and invalid COOKIE_DOMAIN in production', () => {
      expect(() =>
        validateEnv(makeValidProdApiEnv({ CORS_ORIGIN: '*' }), 'api'),
      ).toThrow(/CORS_ORIGIN/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ CORS_ORIGIN: 'http://app.nexhr.io' }),
          'api',
        ),
      ).toThrow(/CORS_ORIGIN/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ CORS_ORIGIN: 'https://localhost:3000' }),
          'api',
        ),
      ).toThrow(/CORS_ORIGIN/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ COOKIE_DOMAIN: 'https://nexhr.io' }),
          'api',
        ),
      ).toThrow(/COOKIE_DOMAIN/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ SKIP_RLS_ROLE_CHECK: 'true' }),
          'api',
        ),
      ).toThrow(/SKIP_RLS_ROLE_CHECK/);
    });

    it('enforces APPROVAL_TOKEN_SECRET and optional signing/seed/migrator secrets fail-fast in production', () => {
      const [, , syntheticApproval] = [...SYNTHETIC_DEV_SECRET_HEXES];

      // Missing both APPROVAL_HMAC_SECRET and APPROVAL_TOKEN_SECRET -> fails
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            APPROVAL_HMAC_SECRET: '',
            APPROVAL_TOKEN_SECRET: '',
          }),
          'api',
        ),
      ).toThrow(/APPROVAL_HMAC_SECRET/);

      // Strong APPROVAL_TOKEN_SECRET as legacy fallback -> passes
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            APPROVAL_HMAC_SECRET: '',
            APPROVAL_TOKEN_SECRET: randomHex32(),
          }),
          'api',
        ),
      ).not.toThrow();

      // Weak / synthetic / placeholder APPROVAL_TOKEN_SECRET -> fails even when APPROVAL_HMAC_SECRET is set
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ APPROVAL_TOKEN_SECRET: 'too-short-secret' }),
          'api',
        ),
      ).toThrow(/APPROVAL_TOKEN_SECRET/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ APPROVAL_TOKEN_SECRET: syntheticApproval }),
          'api',
        ),
      ).toThrow(/APPROVAL_TOKEN_SECRET/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            APPROVAL_HMAC_SECRET: '',
            APPROVAL_TOKEN_SECRET: 'CHANGE_ME_APPROVAL_TOKEN_SECRET_123456',
          }),
          'api',
        ),
      ).toThrow(/APPROVAL_TOKEN_SECRET/);

      // Optional prod signing keys & seed/DB passwords must reject weak/dev values when provided
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            WORM_ANCHOR_SIGNING_KEY: 'nexhr-dev-worm-anchor-secret',
          }),
          'api',
        ),
      ).toThrow(/WORM_ANCHOR_SIGNING_KEY/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            WEBHOOK_SIGNING_SECRET: 'nexhr-dev-webhook-secret',
          }),
          'api',
        ),
      ).toThrow(/WEBHOOK_SIGNING_SECRET/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({ SEED_DEFAULT_PASSWORD: 'NexhrDev!2027' }),
          'api',
        ),
      ).toThrow(/SEED_DEFAULT_PASSWORD/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            POSTGRES_MIGRATOR_PASSWORD: 'nexhr_dev_password',
          }),
          'api',
        ),
      ).toThrow(/POSTGRES_MIGRATOR_PASSWORD/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            DIRECT_URL:
              'postgresql://postgres:nexhr_dev_password@db.internal:5432/nexhr',
          }),
          'api',
        ),
      ).toThrow(/DIRECT_URL/);
      expect(() =>
        validateEnv(
          makeValidProdApiEnv({
            R2_PUBLIC_MAPS_URL: 'http://maps.nexhr.io/cambodia.pmtiles',
          }),
          'api',
        ),
      ).toThrow(/R2_PUBLIC_MAPS_URL/);
    });
  });

  describe('service profiles (worker & device-gateway)', () => {
    it('validates worker profile without requiring CORS_ORIGIN, COOKIE_DOMAIN, or JWT PEMs', () => {
      const workerEnv = {
        NODE_ENV: 'production',
        DATABASE_URL:
          'postgresql://nexhr_app:s3cr3tPr0dPass!@postgres.railway.internal:5432/nexhr_prod',
        REDIS_URL: 'redis://default:r3d1sPr0dPass!@redis.railway.internal:6379',
        PII_ENCRYPTION_KEY: randomHex32(),
        TELEGRAM_BOT_SECRET_KEY: randomHex32(),
        R2_ACCOUNT_ID: 'acc9f8e7d6c5b4a3210987654321fedc',
        R2_ENDPOINT: 'https://acc9f8e7d6c5b4a3210987654321fedc.r2.cloudflarestorage.com',
        R2_ACCESS_KEY_ID: 'r2accesskeyprod123456789',
        R2_SECRET_ACCESS_KEY: 'r2secretaccesskeyprod987654321',
        R2_BUCKET: 'nexhr-prod-documents',
      };
      expect(() => validateEnv(workerEnv, 'worker')).not.toThrow();
    });

    it('validates device-gateway profile requiring DEVICE_GATEWAY_PORT (or PORT) in production', () => {
      const baseGatewayEnv = {
        NODE_ENV: 'production',
        DATABASE_URL:
          'postgresql://nexhr_app:s3cr3tPr0dPass!@postgres.railway.internal:5432/nexhr_prod',
        REDIS_URL: 'redis://default:r3d1sPr0dPass!@redis.railway.internal:6379',
        PII_ENCRYPTION_KEY: randomHex32(),
        TELEGRAM_BOT_SECRET_KEY: randomHex32(),
      };
      expect(() => validateEnv(baseGatewayEnv, 'device-gateway')).toThrow(
        /DEVICE_GATEWAY_PORT/,
      );
      expect(() =>
        validateEnv(
          { ...baseGatewayEnv, DEVICE_GATEWAY_PORT: '7788' },
          'device-gateway',
        ),
      ).not.toThrow();
    });

    it('tracks active service profile via getter/setter', () => {
      setActiveServiceProfile('worker');
      expect(getActiveServiceProfile()).toBe('worker');
      setActiveServiceProfile('api');
      expect(getActiveServiceProfile()).toBe('api');
    });
  });
});
