import { describe, expect, it } from 'vitest';
import {
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  TELEGRAM_MAX_MESSAGE_LENGTH,
  TelegramBotReportingService,
} from './telegram-bot-reporting.service';
import {
  MAX_OUTBOX_RETRY_ATTEMPTS,
  SmsEmailWebhookAdapterService,
} from './sms-email-webhook-adapter.service';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const KEY_PII = 'a'.repeat(64);
const KEY_TG = 'b'.repeat(64);

describe('TelegramBotReportingService hardening', () => {
  it('encrypts and decrypts bot tokens using TELEGRAM_BOT_SECRET_KEY with tenant AAD', () => {
    const cryptoSvc = new FieldEncryptionService({
      piiKey: KEY_PII,
      telegramKey: KEY_TG,
    });
    const svc = new TelegramBotReportingService(cryptoSvc);
    const rawToken = '123456789:ABCDefghIJKLmnopQRSTuvwxYZ123456789';

    const encrypted = svc.encryptBotToken(TENANT_A, rawToken);
    expect(encrypted).not.toContain(rawToken);
    expect(cryptoSvc.isEncrypted(encrypted)).toBe(true);
    expect(svc.decryptBotToken(TENANT_A, encrypted)).toBe(rawToken);

    // Cross-tenant decryption MUST fail without leaking secret
    expect(() => svc.decryptBotToken(TENANT_B, encrypted)).toThrow(
      UnprocessableEntityException,
    );
    expect(() => svc.decryptBotToken(TENANT_A, rawToken)).toThrow(
      /non-encrypted/,
    );
    // Legacy v1 downgrade envelope MUST fail closed
    const v1Encrypted = cryptoSvc.encryptTelegramToken(rawToken);
    expect(v1Encrypted.startsWith('v1:')).toBe(true);
    expect(() => svc.decryptBotToken(TENANT_A, v1Encrypted)).toThrow(
      /v2 AAD/,
    );
  });

  it('verifies Telegram webhook secret tokens in constant time and redacts OTP/JWT/Bearer/bot tokens', () => {
    const svc = new TelegramBotReportingService();
    expect(svc.verifyWebhookSecretToken('secret-token-123', 'secret-token-123')).toBe(true);
    expect(svc.verifyWebhookSecretToken('secret-token-123', 'short')).toBe(false);
    expect(svc.verifyWebhookSecretToken('', '')).toBe(false);

    expect(
      svc.redactSensitiveOutboxText(
        'Your verification code: 482910 for login. Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghijk',
      ),
    ).toBe('Your [REDACTED_OTP] for login. Bearer [REDACTED_JWT]');
    expect(
      svc.redactSensitiveOutboxText('Authorization: Bearer opaque_secret_token_9999'),
    ).toBe('Authorization: Bearer [REDACTED]');
    expect(
      svc.redactSensitiveOutboxText('លេខកូដផ្ទៀងផ្ទាត់ 918273'),
    ).toBe('[REDACTED_OTP]');
    expect(
      svc.redactSensitiveOutboxText('Any body with 123456', 'TELEGRAM:LOGIN_OTP'),
    ).toBe('[REDACTED_OTP_MESSAGE]');
    expect(
      svc.redactSensitiveOutboxText('Already scrubbed', 'TELEGRAM:INFO', true),
    ).toBe('[REDACTED_OTP_MESSAGE]');
    expect(svc.maskBotToken('123456789:ABCDEFGH_SECRET')).toBe('1234...CRET');
    expect(svc.maskBotToken('short')).toBe('****');
  });

  it('fails closed if FieldEncryptionService is missing', () => {
    const svc = new TelegramBotReportingService();
    expect(() =>
      svc.encryptBotToken(TENANT_A, '123456789:ABCDefghIJKLmnopQRSTuvwxYZ'),
    ).toThrow(ServiceUnavailableException);
  });

  it('rejects empty tenant IDs in assertTenantBotIsolation and escapes HTML/Markdown', () => {
    const svc = new TelegramBotReportingService();
    expect(svc.assertTenantBotIsolation('', '')).toBe(false);
    expect(svc.assertTenantBotIsolation('  ', '  ')).toBe(false);
    expect(svc.assertTenantBotIsolation(TENANT_A, TENANT_A)).toBe(true);
    expect(svc.assertTenantBotIsolation(TENANT_A, TENANT_B)).toBe(false);

    expect(svc.escapeHtml('<script>alert("x")</script> & ok')).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; ok',
    );
    expect(svc.escapeMarkdownV2('hello_world*bold*!')).toBe(
      'hello\\_world\\*bold\\*\\!',
    );
    expect(
      svc.redactBotToken('failed url https://api.telegram.org/bot123456789:ABCDefghIJKLmnopQRSTuvwxYZ/sendMessage'),
    ).not.toContain('ABCDefghIJKLmnopQRSTuvwxYZ');
  });

  it('validates chatId and caps scheduled report length', () => {
    const svc = new TelegramBotReportingService();
    expect(() => svc.validateChatId('')).toThrow(UnprocessableEntityException);
    expect(() => svc.validateChatId('bad\r\nid')).toThrow(
      UnprocessableEntityException,
    );
    expect(svc.validateChatId('-1001234567890')).toBe('-1001234567890');
    expect(svc.validateChatId('@nexhr_hr_alerts')).toBe('@nexhr_hr_alerts');

    const envelope = svc.buildScheduledReportEnvelope({
      tenantId: TENANT_A,
      chatId: '-1001234567890',
      reportType: 'DAILY_ATTENDANCE',
      skipOnHoliday: true,
      lines: Array.from({ length: 120 }, () => 'x'.repeat(100)),
    });
    const totalLength = envelope.lines.reduce((sum, l) => sum + l.length + 1, 0);
    expect(envelope.lines.length).toBeLessThanOrEqual(100);
    expect(totalLength).toBeLessThanOrEqual(TELEGRAM_MAX_MESSAGE_LENGTH + 1);
  });
});

describe('SmsEmailWebhookAdapterService hardening', () => {
  const svc = new SmsEmailWebhookAdapterService();

  it('signs and verifies HMAC-SHA256 webhooks in constant time with replay protection', () => {
    const secret = 'whsec_test_secret_123';
    const body = JSON.stringify({ event: 'payroll.approved' });
    const now = 1_700_000_000;
    const { signatureHeader, timestampHeader } = svc.signWebhookPayload(
      body,
      secret,
      now,
    );

    expect(
      svc.verifyWebhookSignature(body, secret, signatureHeader, timestampHeader, {
        nowSec: now + 30,
      }),
    ).toBe(true);
    // Tampered body
    expect(
      svc.verifyWebhookSignature(
        body + ' ',
        secret,
        signatureHeader,
        timestampHeader,
        { nowSec: now + 30 },
      ),
    ).toBe(false);
    // Expired replay window
    expect(
      svc.verifyWebhookSignature(body, secret, signatureHeader, timestampHeader, {
        nowSec: now + 600,
      }),
    ).toBe(false);
    // Invalid timestamp on signing
    expect(() => svc.signWebhookPayload(body, secret, Number.NaN)).toThrow(
      UnprocessableEntityException,
    );
  });

  it('rejects non-decimal/scientific/hex FX rates and impossible dates', () => {
    expect(() => svc.validateEffectiveDate('2026-02-31')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => svc.validatePositiveRate('0')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => svc.validatePositiveRate('-4085')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => svc.validatePositiveRate('0x1000')).toThrow(
      UnprocessableEntityException,
    );
    expect(() => svc.validatePositiveRate('4.085e3')).toThrow(
      UnprocessableEntityException,
    );
    expect(svc.validatePlausibleNbcRate('4085.25')).toBe('4085.25');
  });

  it('blocks CRLF header injection in EMAIL and non-HTTPS webhooks in production', () => {
    expect(() =>
      svc.normalizeDispatchPayload({
        tenantId: TENANT_A,
        channel: 'EMAIL',
        recipient: 'hr@example.com',
        subject: 'Payroll\r\nBcc: attacker@evil.com',
        body: 'hi',
        dedupeKey: 'dk-1',
      }),
    ).toThrow(UnprocessableEntityException);

    expect(() =>
      svc.normalizeDispatchPayload({
        tenantId: TENANT_A,
        channel: 'EMAIL',
        recipient: 'hr@example.com, attacker@evil.com',
        subject: 'Payroll',
        body: 'hi',
        dedupeKey: 'dk-2',
      }),
    ).toThrow(UnprocessableEntityException);

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() =>
        svc.normalizeDispatchPayload({
          tenantId: TENANT_A,
          channel: 'WEBHOOK',
          recipient: 'http://hooks.example.com/nexhr',
          body: '{}',
          dedupeKey: 'dk-3',
        }),
      ).toThrow(/HTTPS/);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    expect(svc.isRetryExhausted(MAX_OUTBOX_RETRY_ATTEMPTS)).toBe(true);
    expect(svc.computeRetryBackoffMs(10)).toBe(60_000);
  });

  it('encrypts/decrypts webhook secrets with v2 AAD, masks secrets, compares in constant time, and blocks SSRF webhook targets', () => {
    const cryptoSvc = new FieldEncryptionService({
      piiKey: KEY_PII,
      telegramKey: KEY_TG,
    });
    const svcWithCrypto = new SmsEmailWebhookAdapterService(cryptoSvc);
    const rawSecret = 'whsec_prod_signing_secret_9988';

    const enc = svcWithCrypto.encryptWebhookSecret(TENANT_A, rawSecret);
    expect(enc.startsWith('v2:')).toBe(true);
    expect(svcWithCrypto.decryptWebhookSecret(TENANT_A, enc)).toBe(rawSecret);
    expect(() => svcWithCrypto.decryptWebhookSecret(TENANT_B, enc)).toThrow(
      UnprocessableEntityException,
    );
    const v1 = cryptoSvc.encrypt(rawSecret);
    expect(() => svcWithCrypto.decryptWebhookSecret(TENANT_A, v1)).toThrow(
      UnprocessableEntityException,
    );
    expect(svcWithCrypto.maskWebhookSecret(rawSecret)).toBe('whse...9988');
    expect(svcWithCrypto.verifyWebhookSecretConstantTime(rawSecret, rawSecret)).toBe(true);
    expect(svcWithCrypto.verifyWebhookSecretConstantTime(rawSecret, 'short')).toBe(false);

    // Fail closed without FieldEncryptionService
    const svcNoCrypto = new SmsEmailWebhookAdapterService();
    expect(() =>
      svcNoCrypto.encryptWebhookSecret(TENANT_A, rawSecret),
    ).toThrow(ServiceUnavailableException);

    // Leading zeros, NaN, Infinity, outlier years rejected
    for (const badRate of ['004085', Number.NaN, Number.POSITIVE_INFINITY, '999999999']) {
      expect(() => svc.validatePlausibleNbcRate(badRate)).toThrow(
        UnprocessableEntityException,
      );
    }
    expect(() => svc.validateEffectiveDate('1800-01-01')).toThrow(
      UnprocessableEntityException,
    );

    // Private/loopback/metadata/non-canonical/reserved IPv4 & IPv6 webhook targets blocked with full egress firewall parity
    for (const ssrfUrl of [
      'https://169.254.169.254/latest/meta-data/',
      'https://127.0.0.1/admin',
      'https://sub.localhost/hook',
      'https://metadata.goog/computeMetadata/v1/',
      'https://0x7f000001./hook',
      'https://0177.0.0.1./hook',
      'https://2130706433./hook',
      'https://0x7f000001../hook',
      'https://192.0.0.1/hook',
      'https://192.88.99.1/hook',
      'https://198.18.0.1/hook',
      'https://[::127.0.0.1]/hook',
      'https://[::ffff:0:127.0.0.1]/hook',
      'https://[64:ff9b:1::127.0.0.1]/hook',
      'https://[100::1]/hook',
      'https://[2001::1]/hook',
      'https://[2002:7f00:0001::]/hook',
      'https://[fec0::1]/hook',
      'https://[ff02::1]/hook',
    ]) {
      expect(
        () =>
          svc.normalizeDispatchPayload({
            tenantId: TENANT_A,
            channel: 'WEBHOOK',
            recipient: ssrfUrl,
            body: '{}',
            dedupeKey: 'dk-ssrf',
          }),
        `expected ${ssrfUrl} to be blocked`,
      ).toThrow(UnprocessableEntityException);
    }
  });
});
