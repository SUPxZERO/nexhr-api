import { Injectable } from '@nestjs/common';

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

export interface NbcRateFallbackResult {
  effectiveDate: string;
  usdToKhr: string;
  source: 'CACHE' | 'MANUAL_FALLBACK';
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
  resolveEffectiveNbcRate(
    effectiveDate: string,
    cachedRate: { usdToKhr: string; source: string } | null,
    manualFallbackRate = '4100',
  ): NbcRateFallbackResult {
    if (cachedRate && cachedRate.usdToKhr) {
      return {
        effectiveDate,
        usdToKhr: cachedRate.usdToKhr,
        source: 'CACHE',
      };
    }
    return {
      effectiveDate,
      usdToKhr: manualFallbackRate,
      source: 'MANUAL_FALLBACK',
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
