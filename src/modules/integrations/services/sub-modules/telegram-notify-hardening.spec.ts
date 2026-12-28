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
});
