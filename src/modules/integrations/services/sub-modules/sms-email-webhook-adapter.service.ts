import { Injectable, UnprocessableEntityException } from '@nestjs/common';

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

@Injectable()
export class SmsEmailWebhookAdapterService {
  /**
   * Resolves the published NBC USD/KHR exchange rate for the requested date.
   * ZERO hardcoded fallback: missing, non-numeric, zero, or negative rates
   * fail closed with RFC 9457 422 Unprocessable Entity.
   */
  resolveEffectiveNbcRate(
    effectiveDate: string,
    cachedRate: { usdToKhr: string; source: string } | null,
  ): NbcRateResult {
    if (!cachedRate) {
      throw new UnprocessableEntityException(
        `No published NBC USD/KHR exchange rate found for ${effectiveDate}. Configure it via PUT /integrations/fx/nbc.`,
      );
    }
    const normalized = this.validatePositiveRate(cachedRate.usdToKhr);
    return {
      effectiveDate,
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
