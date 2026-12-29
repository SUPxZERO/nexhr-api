import {
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  FieldEncryptionService,
  timingSafeEqualStrings,
} from '../../../../core/crypto/field-encryption.service';
import { validateSsrfHostnameOrIp } from './resilience-egress-firewall.service';

export type OutboundMessageChannel = 'SMS' | 'EMAIL' | 'WEBHOOK' | 'WEB_PUSH';

export interface OutboundDispatchRequest {
  tenantId: string;
  channel: OutboundMessageChannel;
  recipient: string;
  subject?: string;
  body: string;
  dedupeKey: string;
  provider?: string;
}

export interface NbcRateResult {
  effectiveDate: string;
  usdToKhr: string;
  source: string;
}

export const NBC_USD_KHR_MIN_PLAUSIBLE = 3000;
export const NBC_USD_KHR_MAX_PLAUSIBLE = 6000;
const NBC_MIN_DECIMAL = new Decimal(NBC_USD_KHR_MIN_PLAUSIBLE);
const NBC_MAX_DECIMAL = new Decimal(NBC_USD_KHR_MAX_PLAUSIBLE);
export const NBC_MIN_VALID_YEAR = 1990;
export const NBC_MAX_VALID_YEAR = 2100;

export const WEBHOOK_MAX_SIGNATURE_AGE_SEC = 300;
export const WEBHOOK_MAX_SECRET_LENGTH = 512;
export const WEBHOOK_MAX_SIGN_BODY_LENGTH = 1_000_000;
export const MAX_EMAIL_SUBJECT_LENGTH = 255;
export const MAX_RECIPIENT_LENGTH = 320;
export const MAX_DISPATCH_BODY_LENGTH = 16_000;
export const MAX_DEDUPE_KEY_LENGTH = 128;
export const MAX_OUTBOX_RETRY_ATTEMPTS = 5;
export const OUTBOX_BASE_BACKOFF_MS = 1000;
export const OUTBOX_MAX_BACKOFF_MS = 60_000;

export const SUPPORTED_SMS_PROVIDERS = Object.freeze([
  'PLASGATE',
  'MEKONNET',
  'SMART',
  'CELLCARD',
  'TWILIO',
] as const);

export const SUPPORTED_EMAIL_PROVIDERS = Object.freeze([
  'RESEND',
  'SES',
  'SMTP',
] as const);

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const STRICT_POSITIVE_DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.\d{1,6})?$/;
const CRLF_OR_NULL_RE = /[\r\n\0]/;
const SIMPLE_EMAIL_RE = /^[^\s@<>,;:"'\\]+@[^\s@<>,;:"'\\]+\.[^\s@<>,;:"'\\]+$/;
const SHA256_SIG_RE = /^sha256=([0-9a-f]{64})$/i;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

@Injectable()
export class SmsEmailWebhookAdapterService {
  constructor(
    @Optional()
    private readonly fieldEncryption?: FieldEncryptionService,
  ) {}

  /**
   * Validates strict `YYYY-MM-DD` calendar date format (rejects malformed strings,
   * overflow dates like `2026-02-30`, and implausible outlier years outside [1990, 2100]).
   */
  validateEffectiveDate(rawDate: string): string {
    const trimmed = String(rawDate ?? '').trim();
    const match = ISO_DATE_ONLY_RE.exec(trimmed);
    if (!match) {
      throw new UnprocessableEntityException(
        `Invalid NBC FX effectiveDate "${trimmed}". Expected a valid calendar date in YYYY-MM-DD format.`,
      );
    }
    const year = Number.parseInt(match[1], 10);
    const month = Number.parseInt(match[2], 10);
    const day = Number.parseInt(match[3], 10);
    if (year < NBC_MIN_VALID_YEAR || year > NBC_MAX_VALID_YEAR) {
      throw new UnprocessableEntityException(
        `Invalid NBC FX effectiveDate "${trimmed}". Year must be between ${NBC_MIN_VALID_YEAR} and ${NBC_MAX_VALID_YEAR}.`,
      );
    }
    const utc = new Date(Date.UTC(year, month - 1, day));
    if (
      utc.getUTCFullYear() !== year ||
      utc.getUTCMonth() !== month - 1 ||
      utc.getUTCDate() !== day
    ) {
      throw new UnprocessableEntityException(
        `Invalid NBC FX effectiveDate "${trimmed}". Calendar date does not exist.`,
      );
    }
    return trimmed;
  }

  /**
   * Resolves the published NBC USD/KHR exchange rate for the requested date.
   * ZERO hardcoded fallback: missing, non-numeric, zero, negative, or implausible
   * (`< 3000` or `> 6000`) rates fail closed with RFC 9457 422 Unprocessable Entity.
   */
  resolveEffectiveNbcRate(
    effectiveDate: string,
    cachedRate: { usdToKhr: string; source: string } | null,
  ): NbcRateResult {
    const validDate = this.validateEffectiveDate(effectiveDate);
    if (!cachedRate) {
      throw new UnprocessableEntityException(
        `No published NBC USD/KHR exchange rate found for ${validDate}. Configure it via PUT /integrations/fx/nbc.`,
      );
    }
    const normalized = this.validatePlausibleNbcRate(cachedRate.usdToKhr);
    return {
      effectiveDate: validDate,
      usdToKhr: normalized,
      source: cachedRate.source || 'NBC_DAILY_FX',
    };
  }

  /**
   * Validates a positive finite decimal rate using exact `decimal.js` arithmetic.
   * Rejects `<= 0`, `NaN`, `Infinity`, scientific/hex notation, leading zeros, and > 6 decimals.
   */
  validatePositiveRate(rawRate: string | number): string {
    if (typeof rawRate === 'number' && !Number.isFinite(rawRate)) {
      throw new UnprocessableEntityException(
        `Invalid NBC USD/KHR exchange rate "${String(rawRate)}". Rate must be a positive finite decimal number.`,
      );
    }
    const raw = String(rawRate ?? '').trim();
    if (!raw || !STRICT_POSITIVE_DECIMAL_RE.test(raw)) {
      throw new UnprocessableEntityException(
        `Invalid NBC USD/KHR exchange rate "${raw}". Rate must be a positive finite decimal number (up to 6 decimal places).`,
      );
    }
    let dec: Decimal;
    try {
      dec = new Decimal(raw);
    } catch {
      throw new UnprocessableEntityException(
        `Invalid NBC USD/KHR exchange rate "${raw}". Rate must be a positive finite decimal number.`,
      );
    }
    if (!dec.isFinite() || dec.lte(0)) {
      throw new UnprocessableEntityException(
        `Invalid NBC USD/KHR exchange rate "${raw}". Rate must be a positive finite number.`,
      );
    }
    return raw;
  }

  /**
   * Validates positive finite KHR/USD exchange rate using exact `decimal.js`
   * AND enforces plausible statutory bounds `[3000, 6000]`.
   */
  validatePlausibleNbcRate(rawRate: string | number): string {
    const raw = this.validatePositiveRate(rawRate);
    const dec = new Decimal(raw);
    if (dec.lt(NBC_MIN_DECIMAL) || dec.gt(NBC_MAX_DECIMAL)) {
      throw new UnprocessableEntityException(
        `NBC USD/KHR exchange rate "${raw}" is outside plausible bounds [${NBC_USD_KHR_MIN_PLAUSIBLE}, ${NBC_USD_KHR_MAX_PLAUSIBLE}].`,
      );
    }
    return raw;
  }

  /**
   * Encrypts an outbound webhook signing secret at rest with AES-256-GCM (`v2:` AAD).
   * Fails closed if `FieldEncryptionService` is unavailable.
   */
  encryptWebhookSecret(tenantId: string, rawSecret: string): string {
    const normalizedTenant = String(tenantId ?? '').trim();
    const secret = String(rawSecret ?? '').trim();
    if (!normalizedTenant || hasControlChars(normalizedTenant)) {
      throw new UnprocessableEntityException(
        'tenantId is required to encrypt webhook secret.',
      );
    }
    if (
      !secret ||
      secret.length > WEBHOOK_MAX_SECRET_LENGTH ||
      hasControlChars(secret)
    ) {
      throw new UnprocessableEntityException(
        `Webhook signing secret must be 1-${WEBHOOK_MAX_SECRET_LENGTH} printable characters without control characters.`,
      );
    }
    if (!this.fieldEncryption) {
      throw new ServiceUnavailableException(
        'FieldEncryptionService is not configured; refusing to store plaintext webhook secret.',
      );
    }
    const aad = FieldEncryptionService.formatAad(
      normalizedTenant,
      'webhook_endpoints',
      'secret_enc',
    );
    return this.fieldEncryption.encrypt(secret, aad);
  }

  /**
   * Strictly decrypts an AAD-bound `v2:` webhook signing secret envelope.
   * Rejects `v1:` downgrades, plaintext, and cross-tenant ciphertexts without leaking secrets.
   */
  decryptWebhookSecret(tenantId: string, encryptedEnvelope: string): string {
    const normalizedTenant = String(tenantId ?? '').trim();
    const envelope = String(encryptedEnvelope ?? '').trim();
    if (!normalizedTenant || !envelope) {
      throw new UnprocessableEntityException(
        'tenantId and encrypted webhook secret envelope are required.',
      );
    }
    if (!this.fieldEncryption) {
      throw new ServiceUnavailableException(
        'FieldEncryptionService is not configured; cannot decrypt webhook secret.',
      );
    }
    if (!this.fieldEncryption.isV2Encrypted(envelope)) {
      throw new UnprocessableEntityException(
        'Refusing to use non-v2 or unencrypted webhook secret envelope.',
      );
    }
    const aad = FieldEncryptionService.formatAad(
      normalizedTenant,
      'webhook_endpoints',
      'secret_enc',
    );
    try {
      return this.fieldEncryption.decryptStrict(envelope, aad);
    } catch {
      throw new UnprocessableEntityException(
        'Failed to decrypt webhook secret envelope.',
      );
    }
  }

  /**
   * Masks a webhook secret so raw secret bytes are never emitted in API responses or logs.
   */
  maskWebhookSecret(secret: string): string {
    const trimmed = String(secret ?? '').trim();
    if (!trimmed || trimmed.length <= 8) {
      return '****';
    }
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
  }

  /**
   * Constant-time, length-leak-free secret comparison via SHA-256 + `timingSafeEqual`.
   */
  verifyWebhookSecretConstantTime(expected: string, provided: string): boolean {
    const a = String(expected ?? '').trim();
    const b = String(provided ?? '').trim();
    if (!a || !b) {
      return false;
    }
    return timingSafeEqualStrings(a, b);
  }

  /**
   * Signs an outbound webhook body with HMAC-SHA256 (`X-Nexhr-Signature-256: sha256=<hex>`).
   */
  signWebhookPayload(
    rawBody: string,
    secret: string,
    timestampSec: number = Math.floor(Date.now() / 1000),
  ): { signatureHeader: string; timestampHeader: string } {
    const trimmed = String(secret ?? '').trim();
    if (
      !trimmed ||
      trimmed.length > WEBHOOK_MAX_SECRET_LENGTH ||
      hasControlChars(trimmed)
    ) {
      throw new UnprocessableEntityException(
        'Webhook signing secret must be non-empty, bounded, and contain no control characters.',
      );
    }
    if (
      typeof rawBody !== 'string' ||
      rawBody.length > WEBHOOK_MAX_SIGN_BODY_LENGTH
    ) {
      throw new UnprocessableEntityException(
        `Webhook payload body exceeds maximum length of ${WEBHOOK_MAX_SIGN_BODY_LENGTH} characters.`,
      );
    }
    if (!Number.isInteger(timestampSec) || timestampSec <= 0) {
      throw new UnprocessableEntityException(
        'Webhook signing timestamp must be a positive integer epoch second.',
      );
    }
    const digest = createHmac('sha256', trimmed)
      .update(`${timestampSec}.${rawBody}`, 'utf8')
      .digest('hex');
    return {
      signatureHeader: `sha256=${digest}`,
      timestampHeader: String(timestampSec),
    };
  }

  /**
   * Verifies an HMAC-SHA256 webhook signature in constant time with replay-window enforcement.
   */
  verifyWebhookSignature(
    rawBody: string,
    secret: string,
    signatureHeader: string,
    timestampHeader: string,
    options?: { nowSec?: number; maxAgeSeconds?: number },
  ): boolean {
    const trimmedSecret = String(secret ?? '').trim();
    if (
      !trimmedSecret ||
      trimmedSecret.length > WEBHOOK_MAX_SECRET_LENGTH ||
      hasControlChars(trimmedSecret)
    ) {
      return false;
    }
    if (
      typeof rawBody !== 'string' ||
      rawBody.length > WEBHOOK_MAX_SIGN_BODY_LENGTH
    ) {
      return false;
    }
    const tsRaw = String(timestampHeader ?? '').trim();
    if (!/^\d+$/.test(tsRaw)) {
      return false;
    }
    const timestampSec = Number.parseInt(tsRaw, 10);
    if (!Number.isSafeInteger(timestampSec) || timestampSec <= 0) {
      return false;
    }

    const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
    const rawMaxAge = options?.maxAgeSeconds ?? WEBHOOK_MAX_SIGNATURE_AGE_SEC;
    const maxAgeSeconds = Number.isFinite(rawMaxAge)
      ? Math.min(Math.max(Math.trunc(rawMaxAge), 1), 3600)
      : WEBHOOK_MAX_SIGNATURE_AGE_SEC;
    if (Math.abs(nowSec - timestampSec) > maxAgeSeconds) {
      return false;
    }

    const match = SHA256_SIG_RE.exec(String(signatureHeader ?? '').trim());
    if (!match) {
      return false;
    }
    const expectedHex = createHmac('sha256', trimmedSecret)
      .update(`${timestampSec}.${rawBody}`, 'utf8')
      .digest('hex');
    const providedBuf = Buffer.from(match[1].toLowerCase(), 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (providedBuf.length !== expectedBuf.length) {
      return false;
    }
    return timingSafeEqual(providedBuf, expectedBuf);
  }

  /**
   * Computes bounded exponential backoff in milliseconds for outbox retries.
   */
  computeRetryBackoffMs(retryCount: number): number {
    const safeAttempt = Math.max(0, Math.min(Math.trunc(retryCount), 20));
    const delay = OUTBOX_BASE_BACKOFF_MS * 2 ** safeAttempt;
    return Math.min(delay, OUTBOX_MAX_BACKOFF_MS);
  }

  isRetryExhausted(retryCount: number): boolean {
    return Math.trunc(retryCount) >= MAX_OUTBOX_RETRY_ATTEMPTS;
  }

  normalizeDispatchPayload(
    request: OutboundDispatchRequest,
  ): Record<string, unknown> {
    const tenantId = String(request.tenantId ?? '').trim();
    if (!tenantId || hasControlChars(tenantId)) {
      throw new UnprocessableEntityException(
        'Outbound dispatch tenantId is required and must not contain control characters.',
      );
    }

    const dedupeKey = String(request.dedupeKey ?? '').trim();
    if (
      !dedupeKey ||
      dedupeKey.length > MAX_DEDUPE_KEY_LENGTH ||
      hasControlChars(dedupeKey)
    ) {
      throw new UnprocessableEntityException(
        `Outbound dispatch dedupeKey must be non-empty, <= ${MAX_DEDUPE_KEY_LENGTH} characters, and contain no control characters.`,
      );
    }

    const recipient = String(request.recipient ?? '').trim();
    if (
      !recipient ||
      recipient.length > MAX_RECIPIENT_LENGTH ||
      CRLF_OR_NULL_RE.test(recipient)
    ) {
      throw new UnprocessableEntityException(
        'Outbound dispatch recipient is invalid or contains prohibited control characters.',
      );
    }

    const body = String(request.body ?? '');
    if (body.length > MAX_DISPATCH_BODY_LENGTH) {
      throw new UnprocessableEntityException(
        `Outbound dispatch body exceeds maximum length of ${MAX_DISPATCH_BODY_LENGTH} characters.`,
      );
    }

    let subject: string | null = null;
    if (request.subject !== undefined && request.subject !== null) {
      const rawSubject = String(request.subject);
      if (CRLF_OR_NULL_RE.test(rawSubject)) {
        throw new UnprocessableEntityException(
          'Outbound dispatch subject must not contain CR, LF, or null characters.',
        );
      }
      const trimmedSubject = rawSubject.trim();
      if (trimmedSubject.length > MAX_EMAIL_SUBJECT_LENGTH) {
        throw new UnprocessableEntityException(
          `Outbound dispatch subject exceeds maximum length of ${MAX_EMAIL_SUBJECT_LENGTH} characters.`,
        );
      }
      subject = trimmedSubject;
    }

    if (request.channel === 'EMAIL' && !SIMPLE_EMAIL_RE.test(recipient)) {
      throw new UnprocessableEntityException(
        'Outbound EMAIL recipient must be a single valid email address.',
      );
    }

    if (request.channel === 'WEBHOOK') {
      if (hasControlChars(recipient)) {
        throw new UnprocessableEntityException(
          'Outbound WEBHOOK URL must not contain control characters.',
        );
      }
      let parsed: URL;
      try {
        parsed = new URL(recipient);
      } catch {
        throw new UnprocessableEntityException(
          'Outbound WEBHOOK recipient must be a valid URL.',
        );
      }
      if (parsed.username || parsed.password) {
        throw new UnprocessableEntityException(
          'Outbound WEBHOOK URL must not embed credentials.',
        );
      }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new UnprocessableEntityException(
          'Outbound WEBHOOK URL must use HTTPS (or HTTP in non-production).',
        );
      }
      if (
        process.env.NODE_ENV === 'production' &&
        parsed.protocol !== 'https:'
      ) {
        throw new UnprocessableEntityException(
          'Outbound WEBHOOK URL must use HTTPS in production.',
        );
      }
      const hostCheck = validateSsrfHostnameOrIp(parsed.hostname);
      if (!hostCheck.allowed) {
        throw new UnprocessableEntityException(
          hostCheck.reason ??
            'Outbound WEBHOOK URL targets a blocked private, loopback, or metadata host.',
        );
      }
    }

    const provider =
      request.provider !== undefined
        ? String(request.provider).trim()
        : 'DEFAULT';
    if (
      !provider ||
      provider.length > 64 ||
      hasControlChars(provider)
    ) {
      throw new UnprocessableEntityException(
        'Outbound dispatch provider is invalid.',
      );
    }

    return {
      channel: request.channel,
      recipient,
      subject,
      body,
      provider,
      dedupeKey,
    };
  }
}
