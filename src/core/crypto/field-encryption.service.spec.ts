import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { FieldEncryptionService } from './field-encryption.service';

describe('FieldEncryptionService', () => {
  const piiKey = randomBytes(32).toString('base64');
  const telegramKey = randomBytes(32).toString('base64');
  const service = new FieldEncryptionService({ piiKey, telegramKey });

  it('encrypts and decrypts PII values with v1:<iv>:<tag>:<ciphertext> format', () => {
    const plaintext = '123-456-7890-KH';
    const encrypted = service.encrypt(plaintext);

    expect(encrypted).toMatch(/^v1:[^:]+:[^:]+:[^:]*$/);
    expect(encrypted).not.toContain(plaintext);
    expect(service.isEncrypted(encrypted)).toBe(true);
    expect(service.decrypt(encrypted)).toBe(plaintext);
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

  it('uses a separate key for Telegram bot tokens', () => {
    const token = '123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11';
    const encryptedToken = service.encryptTelegramToken(token);

    expect(service.decryptTelegramToken(encryptedToken)).toBe(token);
    expect(() => service.decrypt(encryptedToken)).toThrow();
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
});
