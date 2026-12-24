import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import { createHmac } from 'node:crypto';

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

@Injectable()
export class SmsEmailWebhookAdapterService {
  /**
   * Validates strict `YYYY-MM-DD` calendar date format (rejects malformed strings and overflow dates like `2026-02-30`).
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

  validatePositiveRate(rawRate: string | number): string {
    const raw = String(rawRate ?? '').trim();
    const numeric = Number(raw);
    if (!raw || !Number.isFinite(numeric) || numeric <= 0) {
      throw new UnprocessableEntityException(
        `Invalid NBC USD/KHR exchange rate "${raw}". Rate must be a positive finite number.`,
      );
    }
    return raw;
  }

  /**
   * Validates positive finite KHR/USD exchange rate AND enforces plausible statutory bounds `[3000, 6000]`.
   */
  validatePlausibleNbcRate(rawRate: string | number): string {
    const raw = this.validatePositiveRate(rawRate);
    const numeric = Number(raw);
    if (
      numeric < NBC_USD_KHR_MIN_PLAUSIBLE ||
      numeric > NBC_USD_KHR_MAX_PLAUSIBLE
    ) {
      throw new UnprocessableEntityException(
        `NBC USD/KHR exchange rate "${raw}" is outside plausible bounds [${NBC_USD_KHR_MIN_PLAUSIBLE}, ${NBC_USD_KHR_MAX_PLAUSIBLE}].`,
      );
    }
    return raw;
  }

  /**
   * Signs an outbound webhook body with HMAC-SHA256 (`X-Nexhr-Signature-256: sha256=<hex>`).
   */
  signWebhookPayload(
    rawBody: string,
    secret: string,
    timestampSec: number = Math.floor(Date.now() / 1000),
  ): { signatureHeader: string; timestampHeader: string } {
    const trimmed = secret.trim();
    if (!trimmed) {
      throw new UnprocessableEntityException(
        'Webhook signing secret must not be empty.',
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

  normalizeDispatchPayload(
    request: OutboundDispatchRequest,
  ): Record<string, unknown> {
    return {
      channel: request.channel,
      recipient: request.recipient,
      subject: request.subject ?? null,
      body: request.body,
      provider: request.provider ?? 'DEFAULT',
      dedupeKey: request.dedupeKey,
    };
  }
}
