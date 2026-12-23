import { Injectable } from '@nestjs/common';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const ENVELOPE_PREFIX = 'v1:';

function parseKeyFromEnv(envVarName: string, raw?: string): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new Error(`${envVarName} is required and must be a 32-byte key (base64 or hex).`);
  }

  // Accept 64-char hex or base64 encoding of exactly 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }

  const decoded = Buffer.from(value, 'base64');
  if (decoded.length === KEY_LENGTH_BYTES) {
    return decoded;
  }

  throw new Error(
    `${envVarName} must decode to exactly ${KEY_LENGTH_BYTES} bytes (got ${decoded.length}).`,
  );
}

@Injectable()
export class FieldEncryptionService {
  private readonly piiKey: Buffer;
  private readonly telegramKey: Buffer;

  constructor(options?: { piiKey?: string; telegramKey?: string }) {
    this.piiKey = parseKeyFromEnv(
      'PII_ENCRYPTION_KEY',
      options?.piiKey ?? process.env.PII_ENCRYPTION_KEY,
    );
    this.telegramKey = parseKeyFromEnv(
      'TELEGRAM_BOT_SECRET_KEY',
      options?.telegramKey ?? process.env.TELEGRAM_BOT_SECRET_KEY,
    );
  }

  /**
   * Returns true if the input matches the `v1:<iv>:<tag>:<ciphertext>` AES-256-GCM envelope.
   */
  isEncrypted(value: string): boolean {
    if (!value.startsWith(ENVELOPE_PREFIX)) return false;
    const parts = value.split(':');
    return parts.length === 4 && parts[1].length > 0 && parts[2].length > 0;
  }

  encrypt(plaintext: string): string {
    return this.encryptWithKey(plaintext, this.piiKey);
  }

  /**
   * Idempotent decrypt: if the value is not in `v1:<iv>:<tag>:<ciphertext>` format,
   * returns the input unchanged so legacy plaintext rows can be migrated safely.
   */
  decrypt(value: string): string {
    if (!this.isEncrypted(value)) return value;
    return this.decryptWithKey(value, this.piiKey);
  }

  encryptTelegramToken(plaintext: string): string {
    return this.encryptWithKey(plaintext, this.telegramKey);
  }

  decryptTelegramToken(value: string): string {
    if (!this.isEncrypted(value)) return value;
    return this.decryptWithKey(value, this.telegramKey);
  }

  private encryptWithKey(plaintext: string, key: Buffer): string {
    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();
    return `${ENVELOPE_PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
  }

  private decryptWithKey(envelope: string, key: Buffer): string {
    const parts = envelope.split(':');
    if (parts.length !== 4 || parts[0] !== 'v1') {
      throw new Error('Invalid encrypted field envelope format.');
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
    decipher.setAuthTag(authTag);

    const plaintext = Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }
}
