import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  FieldEncryptionService,
  buildFieldAad,
  timingSafeEqualBuffers,
  timingSafeEqualStrings,
} from './field-encryption.service';

describe('FieldEncryptionService', () => {
  const piiKey = randomBytes(32).toString('base64');
  const telegramKey = randomBytes(32).toString('base64');
  const service = new FieldEncryptionService({ piiKey, telegramKey });

  it('encrypts and decrypts PII values with v1:<iv>:<tag>:<ciphertext> format when AAD is omitted', () => {
    const plaintext = '123-456-7890-KH';
    const encrypted = service.encrypt(plaintext);

    expect(encrypted).toMatch(/^v1:[^:]+:[^:]+:[^:]*$/);
    expect(encrypted).not.toContain(plaintext);
    expect(service.isEncrypted(encrypted)).toBe(true);
    expect(service.decrypt(encrypted)).toBe(plaintext);
  });

  it('binds AES-256-GCM AAD (tenantId:table:column) in v2: envelope and blocks cross-column/cross-tenant transplant', () => {
    const aad = buildFieldAad('tenant-jl', 'employees', 'bank_account_enc');
    expect(aad).toBe('tenant-jl:employees:bank_account_enc');

    const secret = '001-234-567-ABA';
    const v2Cipher = service.encrypt(secret, aad);

    expect(v2Cipher).toMatch(/^v2:[^:]+:[^:]+:[^:]*$/);
    expect(service.isEncrypted(v2Cipher)).toBe(true);
    expect(service.decrypt(v2Cipher, aad)).toBe(secret);

    // Missing AAD on v2 envelope -> fails closed
    expect(() => service.decrypt(v2Cipher)).toThrow(/AAD is required/);

    // Cross-column transplant in same tenant -> fails GCM auth tag verification
    expect(() =>
      service.decrypt(
        v2Cipher,
        buildFieldAad('tenant-jl', 'employees', 'national_id_enc'),
      ),
    ).toThrow();

    // Cross-tenant transplant on same column -> fails GCM auth tag verification
    expect(() =>
      service.decrypt(
        v2Cipher,
        buildFieldAad('tenant-other', 'employees', 'bank_account_enc'),
      ),
    ).toThrow();
  });

  it('remains 100% backwards-compatible when decrypting existing seeded v1 ciphertexts even if caller passes AAD', () => {
    const seededV1 = service.encrypt('KH-NID-99887766');
    expect(seededV1.startsWith('v1:')).toBe(true);

    const aad = FieldEncryptionService.formatAad(
      'tenant-jl',
      'employees',
      'national_id_enc',
    );
    expect(service.decrypt(seededV1, aad)).toBe('KH-NID-99887766');
    expect(service.decrypt('legacy-plaintext', aad)).toBe('legacy-plaintext');
  });

  it('produces distinct IVs and ciphertexts for identical plaintexts', () => {
    const a = service.encrypt('same-secret');
    const b = service.encrypt('same-secret');
    expect(a).not.toBe(b);
    expect(service.decrypt(a)).toBe('same-secret');
    expect(service.decrypt(b)).toBe('same-secret');
  });

  it('returns plaintext unchanged on idempotent decrypt', () => {
    const legacyPlaintext = '012-345-678';
    expect(service.isEncrypted(legacyPlaintext)).toBe(false);
    expect(service.decrypt(legacyPlaintext)).toBe(legacyPlaintext);
    expect(service.decryptTelegramToken('legacy-bot-token')).toBe(
      'legacy-bot-token',
    );
  });

  it('uses a separate key for Telegram bot tokens (including v2 AAD binding)', () => {
    const token = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';
    const aad = buildFieldAad(
      'tenant-jl',
      'telegram_bot_configs',
      'bot_token_enc',
    );
    const encryptedToken = service.encryptTelegramToken(token, aad);

    expect(encryptedToken.startsWith('v2:')).toBe(true);
    expect(service.decryptTelegramToken(encryptedToken, aad)).toBe(token);
    expect(() => service.decrypt(encryptedToken, aad)).toThrow();
    expect(() =>
      service.decryptTelegramToken(
        encryptedToken,
        buildFieldAad('tenant-other', 'telegram_bot_configs', 'bot_token_enc'),
      ),
    ).toThrow();
  });

  it('fails closed on tampered ciphertext or auth tag', () => {
    const encrypted = service.encrypt('sensitive-salary-data');
    const [ver, iv, tag, ct] = encrypted.split(':');
    const tamperedTag = Buffer.from(tag, 'base64');
    tamperedTag[0] ^= 0xff;
    const tampered = `${ver}:${iv}:${tamperedTag.toString('base64')}:${ct}`;

    expect(() => service.decrypt(tampered)).toThrow();
  });

  it('supports 64-char hex keys and rejects invalid key lengths', () => {
    const hexService = new FieldEncryptionService({
      piiKey: randomBytes(32).toString('hex'),
      telegramKey: randomBytes(32).toString('hex'),
    });
    const cipher = hexService.encrypt('សុខា');
    expect(hexService.decrypt(cipher)).toBe('សុខា');

    expect(
      () =>
        new FieldEncryptionService({
          piiKey: Buffer.from('too-short').toString('base64'),
          telegramKey,
        }),
    ).toThrow(/32 bytes/);
  });

  it('provides timing-safe string/buffer comparison and rejects identical keys in production', () => {
    expect(timingSafeEqualStrings('secret-token', 'secret-token')).toBe(true);
    expect(timingSafeEqualStrings('secret-token', 'secret-tokeN')).toBe(false);
    expect(timingSafeEqualStrings('short', 'much-longer-string')).toBe(false);

    expect(
      timingSafeEqualBuffers(Buffer.from('abc'), Buffer.from('abc')),
    ).toBe(true);
    expect(
      timingSafeEqualBuffers(Buffer.from('abc'), Buffer.from('ab')),
    ).toBe(false);

    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const sameKey = randomBytes(32).toString('base64');
      expect(
        () =>
          new FieldEncryptionService({ piiKey: sameKey, telegramKey: sameKey }),
      ).toThrow(/distinct keys/);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }

    // Rejects non-canonical base64 with embedded invalid characters
    expect(
      () =>
        new FieldEncryptionService({
          piiKey: `${'A'.repeat(42)}!@`,
          telegramKey,
        }),
    ).toThrow(/32 bytes/);
  });

  it('prevents silent downgrade: rejects malformed v1/v2 envelopes, prefix downgrade tampering, empty AAD, and strict v2 violations', () => {
    const aad = buildFieldAad('tenant-jl', 'employees', 'national_id_enc');

    // Malformed v1: or v2: prefixed strings MUST fail closed (never silently returned as plaintext)
    expect(() => service.decrypt('v2:corrupted', aad)).toThrow(
      /Invalid encrypted field envelope format/,
    );
    expect(() => service.decrypt('v1:only-two-parts', aad)).toThrow(
      /Invalid encrypted field envelope format/,
    );
    expect(() => service.decrypt('v2:!!bad!!:AAAA:BBBB', aad)).toThrow(
      /base64/,
    );
    expect(() => service.decryptTelegramToken('v2:corrupted', aad)).toThrow(
      /Invalid encrypted field envelope format/,
    );

    // Explicitly passing empty/whitespace AAD on encrypt MUST fail closed (no silent v1 downgrade)
    expect(() => service.encrypt('secret', '')).toThrow(/silently downgrade/);
    expect(() => service.encrypt('secret', '   ')).toThrow(/silently downgrade/);
    expect(() => service.encryptTelegramToken('bot-token', '')).toThrow(
      /silently downgrade/,
    );

    // Mutating v2: envelope prefix to v1: MUST fail GCM authentication tag verification
    const v2Cipher = service.encrypt('KH-NID-123456', aad);
    expect(service.isV2Encrypted(v2Cipher)).toBe(true);
    const downgradedPrefix = `v1:${v2Cipher.slice(3)}`;
    expect(() => service.decrypt(downgradedPrefix, aad)).toThrow();
    expect(() => service.decrypt(downgradedPrefix)).toThrow();

    // decryptStrict & decryptTelegramTokenStrict enforce v2 + AAD (rejecting v1 and plaintext)
    expect(service.decryptStrict(v2Cipher, aad)).toBe('KH-NID-123456');
    const v1Cipher = service.encrypt('KH-NID-123456');
    expect(service.isV2Encrypted(v1Cipher)).toBe(false);
    expect(() => service.decryptStrict(v1Cipher, aad)).toThrow(
      /Ciphertext downgrade rejected/,
    );
    expect(() => service.decryptStrict('plain-nid', aad)).toThrow(
      /Plaintext downgrade rejected/,
    );

    const tgAad = buildFieldAad('tenant-jl', 'telegram_bot_configs', 'bot_token_enc');
    const v2Tg = service.encryptTelegramToken('123:XYZ', tgAad);
    const v1Tg = service.encryptTelegramToken('123:XYZ');
    expect(service.decryptTelegramTokenStrict(v2Tg, tgAad)).toBe('123:XYZ');
    expect(() => service.decryptTelegramTokenStrict(v1Tg, tgAad)).toThrow(
      /Ciphertext downgrade rejected/,
    );
    expect(() => service.decryptTelegramTokenStrict('plain', tgAad)).toThrow(
      /Plaintext downgrade rejected/,
    );

    // buildFieldAad rejects ":" delimiter collision and control chars
    expect(() => buildFieldAad('tenant:evil', 'employees', 'col')).toThrow(
      /must not contain ":"/,
    );
    expect(() => buildFieldAad('tenant-1', 'emp\nloyees', 'col')).toThrow(
      /control characters/,
    );
  });
});
