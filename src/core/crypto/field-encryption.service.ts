import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const ENVELOPE_V1_PREFIX = 'v1:';
const ENVELOPE_V2_PREFIX = 'v2:';
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export interface DecryptFieldOptions {
  /** Reject legacy `v1:` envelopes (require AAD-bound `v2:` envelope). */
  readonly requireV2?: boolean;
  /** Allow returning non-envelope plaintext unchanged (default `true` for legacy migration). */
  readonly allowLegacyPlaintext?: boolean;
}

/**
 * Formats canonical AES-256-GCM Additional Authenticated Data (`tenantId:table:column`)
 * to prevent cross-tenant, cross-table, or cross-column ciphertext transplantation.
 */
export function buildFieldAad(
  tenantId: string,
  table: string,
  column: string,
): string {
  const t = tenantId.trim();
  const tbl = table.trim();
  const col = column.trim();
  if (!t || !tbl || !col) {
    throw new Error(
      'buildFieldAad requires non-empty tenantId, table, and column.',
    );
  }
  for (const part of [t, tbl, col]) {
    if (part.includes(':') || CONTROL_CHAR_RE.test(part)) {
      throw new Error(
        'buildFieldAad components must not contain ":" or control characters.',
      );
    }
  }
  return `${t}:${tbl}:${col}`;
}

function isCanonicalBase64(segment: string): boolean {
  return segment.length % 4 === 0 && STRICT_BASE64_RE.test(segment);
}

const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/;
const BASE64_KEY_RE = /^[A-Za-z0-9+/]{43}=$/;

/**
 * Constant-time string equality check that hashes both inputs with SHA-256
 * first so neither content nor length leaks via timing side channels.
 */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const hashA = createHash('sha256').update(a, 'utf8').digest();
  const hashB = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(hashA, hashB);
}

/**
 * Constant-time Buffer equality check. Returns false when byte lengths differ.
 */
export function timingSafeEqualBuffers(a: Buffer, b: Buffer): boolean {
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

function parseKeyFromEnv(envVarName: string, raw?: string): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new Error(
      `${envVarName} is required and must be a 32-byte key (base64 or hex).`,
    );
  }

  // Accept 64-char hex or strict canonical base64 encoding of exactly 32 bytes
  if (HEX_KEY_RE.test(value)) {
    return Buffer.from(value, 'hex');
  }

  if (BASE64_KEY_RE.test(value)) {
    const decoded = Buffer.from(value, 'base64');
    if (decoded.length === KEY_LENGTH_BYTES) {
      return decoded;
    }
  }

  const fallbackLen = Buffer.from(value, 'base64').length;
  throw new Error(
    `${envVarName} must decode to exactly ${KEY_LENGTH_BYTES} bytes using valid 64-char hex or canonical base64 (got ${fallbackLen}).`,
  );
}

@Injectable()
export class FieldEncryptionService {
  private readonly piiKey: Buffer;
  private readonly telegramKey: Buffer;

  static formatAad(tenantId: string, table: string, column: string): string {
    return buildFieldAad(tenantId, table, column);
  }

  constructor(
    @Optional()
    @Inject('FIELD_ENCRYPTION_OPTIONS')
    options?: { piiKey?: string; telegramKey?: string },
  ) {
    this.piiKey = parseKeyFromEnv(
      'PII_ENCRYPTION_KEY',
      options?.piiKey ?? process.env.PII_ENCRYPTION_KEY,
    );
    this.telegramKey = parseKeyFromEnv(
      'TELEGRAM_BOT_SECRET_KEY',
      options?.telegramKey ?? process.env.TELEGRAM_BOT_SECRET_KEY,
    );
    if (
      process.env.NODE_ENV === 'production' &&
      timingSafeEqualBuffers(this.piiKey, this.telegramKey)
    ) {
      throw new Error(
        'FATAL CRYPTO CONFIG: In NODE_ENV=production, PII_ENCRYPTION_KEY and TELEGRAM_BOT_SECRET_KEY must be distinct keys.',
      );
    }
  }

  /**
   * Returns true if the input matches a `v1:<iv>:<tag>:<ciphertext>` or
   * AAD-bound `v2:<iv>:<tag>:<ciphertext>` AES-256-GCM envelope.
   */
  isEncrypted(value: string): boolean {
    if (
      !value.startsWith(ENVELOPE_V1_PREFIX) &&
      !value.startsWith(ENVELOPE_V2_PREFIX)
    ) {
      return false;
    }
    const parts = value.split(':');
    return parts.length === 4 && parts[1].length > 0 && parts[2].length > 0;
  }

  /**
   * Returns true only when `value` is a `v2:` AAD-bound envelope.
   */
  isV2Encrypted(value: string): boolean {
    return value.startsWith(ENVELOPE_V2_PREFIX) && this.isEncrypted(value);
  }

  private hasEnvelopePrefix(value: string): boolean {
    return (
      value.startsWith(ENVELOPE_V1_PREFIX) ||
      value.startsWith(ENVELOPE_V2_PREFIX)
    );
  }

  /**
   * Encrypts PII with AES-256-GCM.
   * - When `aad` (e.g. `tenantId:table:column`) is supplied, binds GCM AAD and emits `v2:<iv>:<tag>:<ct>`.
   * - When `aad` is explicitly provided as empty/whitespace, fails closed instead of silently downgrading to `v1:`.
   * - When `aad` is `undefined`, emits legacy-compatible `v1:<iv>:<tag>:<ct>`.
   */
  encrypt(plaintext: string, aad?: string): string {
    return this.encryptWithKey(plaintext, this.piiKey, aad);
  }

  /**
   * Decrypts `v2:` (AAD-bound) and `v1:` (legacy/seeded) AES-256-GCM envelopes.
   * - Malformed `v1:` or `v2:` prefixed values ALWAYS fail closed (never silently returned as plaintext).
   * - If `value` has no envelope prefix and `allowLegacyPlaintext !== false`, returns `value` unchanged for legacy plaintext migration.
   * - `v2:` ciphertexts strictly require the exact matching `aad` (`tenantId:table:column`).
   */
  decrypt(
    value: string,
    aad?: string,
    options?: DecryptFieldOptions,
  ): string {
    if (!this.hasEnvelopePrefix(value)) {
      if (options?.allowLegacyPlaintext === false) {
        throw new Error(
          'Plaintext downgrade rejected: encrypted field envelope is required.',
        );
      }
      return value;
    }
    return this.decryptWithKey(value, this.piiKey, aad, options);
  }

  /**
   * Strictly decrypts an AAD-bound `v2:` PII envelope, rejecting both
   * `v1:` downgrade and plaintext fallback.
   */
  decryptStrict(value: string, aad: string): string {
    return this.decrypt(value, aad, {
      requireV2: true,
      allowLegacyPlaintext: false,
    });
  }

  encryptTelegramToken(plaintext: string, aad?: string): string {
    return this.encryptWithKey(plaintext, this.telegramKey, aad);
  }

  decryptTelegramToken(
    value: string,
    aad?: string,
    options?: DecryptFieldOptions,
  ): string {
    if (!this.hasEnvelopePrefix(value)) {
      if (options?.allowLegacyPlaintext === false) {
        throw new Error(
          'Plaintext downgrade rejected: encrypted telegram token envelope is required.',
        );
      }
      return value;
    }
    return this.decryptWithKey(value, this.telegramKey, aad, options);
  }

  /**
   * Strictly decrypts an AAD-bound `v2:` Telegram bot token envelope,
   * rejecting both `v1:` downgrade and plaintext fallback.
   */
  decryptTelegramTokenStrict(value: string, aad: string): string {
    return this.decryptTelegramToken(value, aad, {
      requireV2: true,
      allowLegacyPlaintext: false,
    });
  }

  private encryptWithKey(plaintext: string, key: Buffer, aad?: string): string {
    if (aad !== undefined && aad.trim().length === 0) {
      throw new Error(
        'AAD must be a non-empty string when provided; refusing to silently downgrade to unauthenticated v1 envelope.',
      );
    }

    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });

    const normalizedAad = aad !== undefined ? aad.trim() : undefined;
    if (normalizedAad) {
      cipher.setAAD(Buffer.from(normalizedAad, 'utf8'));
    }

    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    const prefix = normalizedAad ? ENVELOPE_V2_PREFIX : ENVELOPE_V1_PREFIX;
    return `${prefix}${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
  }

  private decryptWithKey(
    envelope: string,
    key: Buffer,
    aad?: string,
    options?: DecryptFieldOptions,
  ): string {
    const parts = envelope.split(':');
    const version = parts[0];
    if (parts.length !== 4 || (version !== 'v1' && version !== 'v2')) {
      throw new Error('Invalid encrypted field envelope format.');
    }

    if (
      !parts[1] ||
      !parts[2] ||
      !isCanonicalBase64(parts[1]) ||
      !isCanonicalBase64(parts[2]) ||
      !isCanonicalBase64(parts[3])
    ) {
      throw new Error('Invalid encrypted field envelope base64 encoding.');
    }

    if (version === 'v1' && options?.requireV2) {
      throw new Error(
        'Ciphertext downgrade rejected: v2 AAD-bound envelope is required.',
      );
    }

    const iv = Buffer.from(parts[1], 'base64');
    const authTag = Buffer.from(parts[2], 'base64');
    const ciphertext = Buffer.from(parts[3], 'base64');

    if (iv.length !== IV_LENGTH_BYTES) {
      throw new Error(`Invalid IV length: expected ${IV_LENGTH_BYTES} bytes.`);
    }
    if (authTag.length !== AUTH_TAG_LENGTH_BYTES) {
      throw new Error(
        `Invalid auth tag length: expected ${AUTH_TAG_LENGTH_BYTES} bytes.`,
      );
    }

    const decipher = createDecipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });

    if (version === 'v2') {
      const normalizedAad = aad?.trim();
      if (!normalizedAad) {
        throw new Error(
          'AAD is required to decrypt v2 encrypted field envelope.',
        );
      }
      decipher.setAAD(Buffer.from(normalizedAad, 'utf8'));
    }

    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }
}
