import { createHmac } from 'node:crypto';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
} from '../worker-queues';

export interface NotificationDispatchJobData {
  tenantId: string;
  outboxId?: string;
  batchSize?: number;
}

export type OutboxRetryStatus = 'PENDING' | 'DEAD_LETTER';

export interface TelegramOutboxRow {
  outboxId: string;
  tenantId: string;
  chatId: string;
  messageType: string;
  payloadJson: Record<string, unknown>;
  retryCount: number;
  endpointUrl?: string;
}

export interface OutboundDnsValidationResult {
  allowed: boolean;
  reason?: string;
}

export interface ScheduleOutboxRetryInput {
  tenantId: string;
  outboxId: string;
  retryCount: number;
  delayMs: number;
  nextAttemptAt: Date;
}

export interface WebhookDispatchInput {
  endpointUrl: string;
  messageType: string;
  payload: Record<string, unknown>;
  rawBody: string;
  headers: Record<string, string>;
}

export interface NotificationDispatchPort {
  claimPendingOutbox(
    tenantId: string,
    limit: number,
    outboxId?: string,
  ): Promise<TelegramOutboxRow[]>;
  getBotToken?(tenantId: string): Promise<string | null>;
  validateOutboundUrl?(url: string): Promise<OutboundDnsValidationResult>;
  markSent(
    tenantId: string,
    outboxId: string,
    scrubbedPayloadJson: Record<string, unknown>,
  ): Promise<void>;
  markRetryOrFailed(
    tenantId: string,
    outboxId: string,
    nextRetryCount: number,
    safeError: string,
    nextStatus: OutboxRetryStatus,
    nextAttemptAt: Date,
  ): Promise<void>;
  scheduleRetryJob?(input: ScheduleOutboxRetryInput): Promise<void>;
  sendTelegramMessage(input: {
    endpointUrl: string;
    chatId: string;
    messageType: string;
    payload: Record<string, unknown>;
    formattedText: string;
  }): Promise<void>;
  sendWebhook?(input: WebhookDispatchInput): Promise<void>;
  resolveWebhookSigningSecret?(
    tenantId: string,
    payload: Record<string, unknown>,
  ): string;
}

export interface NotificationDispatchResult {
  ok: true;
  queue: 'notifications-dispatch';
  jobId: string | undefined;
  processed: number;
  sent: number;
  failed: number;
  deadLettered: number;
  retriesScheduled: number;
}

export const MAX_OUTBOX_RETRIES = 5;

const TELEGRAM_TOKEN_RE = /bot\d+:[A-Za-z0-9_-]+/gi;
const BEARER_TOKEN_RE = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_KV_RE = /\b(password|passwd|secret|webhookSecret|signingSecret|api[_-]?key|access[_-]?token|refresh[_-]?token)\s*([:=])\s*[^\s,;]+/gi;
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const BLOCKED_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[?::1\]?|\[?(fc|fd|fe80)[0-9a-f:]*\]?|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i;

/**
 * Redacts Telegram bot tokens, Bearer tokens, and secret key-value pairs from error messages and logs (OWASP A09 / CWE-532).
 */
export function redactSecrets(message: string): string {
  return message
    .replace(TELEGRAM_TOKEN_RE, 'bot[REDACTED]')
    .replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]')
    .replace(SECRET_KV_RE, '$1$2[REDACTED]');
}

/**
 * Static SSRF guard fallback when DNS-aware firewall port is not injected.
 */
export function assertSafeOutboundUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTPS outbound URL scheme: "${parsed.protocol}"`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_HOST_RE.test(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked SSRF target host: "${host}"`);
  }
  return parsed;
}

/**
 * Computes exponential backoff delay (1m -> 2m -> 4m -> ..., capped at 60m) for outbox retries.
 */
export function computeOutboxBackoffMs(nextRetryCount: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, nextRetryCount), 3_600_000);
}

/**
 * Resolves tenant Telegram bot token securely:
 * - Returns null if tenant explicitly disabled Telegram (`isEnabled === false`).
 * - Fails closed if tenant `botTokenEnc` is present while `decryptToken` (`FieldEncryptionService`) is missing.
 * - Falls back to `platformBotToken` (`TELEGRAM_PLATFORM_BOT_TOKEN`) ONLY when tenant `botTokenEnc` is null/empty.
 */
export function resolveTenantTelegramBotToken(input: {
  config: { botTokenEnc: string | null; isEnabled: boolean } | null;
  decryptToken?: ((ciphertext: string) => string) | null;
  platformBotToken?: string | null;
}): string | null {
  const { config, decryptToken, platformBotToken } = input;
  if (config && config.isEnabled === false) {
    return null;
  }
  const enc = config?.botTokenEnc?.trim() ?? '';
  if (enc.length > 0) {
    if (!decryptToken) {
      throw new Error(
        'FieldEncryptionService is required to decrypt tenant Telegram botTokenEnc.',
      );
    }
    return decryptToken(enc);
  }
  const fallback = platformBotToken?.trim() ?? '';
  return fallback.length > 0 ? fallback : null;
}

/**
 * Scrubs one-time secrets (`payloadJson.otp`) from outbox payloads immediately upon `SENT`.
 */
export function scrubOutboxPayload(
  payload: Record<string, unknown>,
): Record<string, unknown> {
  const scrubbed: Record<string, unknown> = { ...payload };
  const rawOtp =
    typeof scrubbed.otp === 'string' && scrubbed.otp.length > 0
      ? scrubbed.otp
      : null;

  if ('otp' in scrubbed) {
    delete scrubbed.otp;
    scrubbed.otpRedacted = true;
  }
  if ('webhookSecret' in scrubbed) {
    delete scrubbed.webhookSecret;
  }
  if ('signingSecret' in scrubbed) {
    delete scrubbed.signingSecret;
  }
  if (rawOtp && typeof scrubbed.text === 'string' && scrubbed.text.includes(rawOtp)) {
    scrubbed.text = scrubbed.text.split(rawOtp).join('[REDACTED]');
  }
  return scrubbed;
}

/**
 * Computes canonical HMAC-SHA256 webhook signature (`sha256=<hex>`) over `<timestamp>.<rawBody>`.
 */
export function computeWebhookHmacSignature(
  secret: string,
  timestampSec: number | string,
  rawBody: string,
): string {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new Error('Webhook HMAC signing secret must not be empty.');
  }
  const digest = createHmac('sha256', trimmed)
    .update(`${timestampSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `sha256=${digest}`;
}

export function formatTelegramMessageText(
  messageType: string,
  payload: Record<string, unknown>,
): string {
  if (typeof payload.text === 'string' && payload.text.trim().length > 0) {
    return payload.text;
  }
  if (typeof payload.otp === 'string' && payload.otp.trim().length > 0) {
    const ttl =
      typeof payload.expiresInSeconds === 'number'
        ? payload.expiresInSeconds
        : 300;
    return `NEXHR verification code: ${payload.otp.trim()} (expires in ${ttl}s)`;
  }
  if (typeof payload.body === 'string' && payload.body.trim().length > 0) {
    return payload.body;
  }
  return `[${messageType}]`;
}

function isWebhookOutboxRow(row: TelegramOutboxRow): boolean {
  const channel = String(row.payloadJson.channel ?? '').trim().toUpperCase();
  if (channel === 'WEBHOOK') return true;
  if (row.messageType.toUpperCase().startsWith('WEBHOOK:')) return true;
  if (typeof row.payloadJson.webhookUrl === 'string') return true;
  return false;
}

async function assertUrlAllowed(
  url: string,
  port: NotificationDispatchPort,
): Promise<void> {
  if (port.validateOutboundUrl) {
    const res = await port.validateOutboundUrl(url);
    if (!res.allowed) {
      throw new Error(
        res.reason ?? `Blocked SSRF target URL by egress firewall: "${url}"`,
      );
    }
    return;
  }
  assertSafeOutboundUrl(url);
}

export async function processNotificationsDispatchJob(
  job: { id?: string; data: NotificationDispatchJobData },
  port: NotificationDispatchPort,
): Promise<NotificationDispatchResult> {
  const raw = assertJobPayloadObject(job?.data, 'notifications-dispatch');
  const tenantId = assertCanonicalTenantId(raw.tenantId, 'notifications-dispatch');
  const outboxId =
    typeof raw.outboxId === 'string' && raw.outboxId.trim().length > 0
      ? raw.outboxId.trim()
      : undefined;
  const rawBatchSize = typeof raw.batchSize === 'number' && Number.isFinite(raw.batchSize) ? raw.batchSize : 25;
  const limit = Math.min(Math.max(1, Math.floor(rawBatchSize)), 100);
  const rows = await port.claimPendingOutbox(tenantId, limit, outboxId);

  let sent = 0;
  let failed = 0;
  let deadLettered = 0;
  let retriesScheduled = 0;

  let cachedBotToken: string | null | undefined;
  let botTokenLookupError: Error | null = null;

  const ensureBotToken = async (): Promise<string | null> => {
    if (botTokenLookupError) {
      throw botTokenLookupError;
    }
    if (cachedBotToken !== undefined) {
      return cachedBotToken;
    }
    try {
      cachedBotToken = port.getBotToken
        ? await port.getBotToken(tenantId)
        : null;
      return cachedBotToken;
    } catch (err) {
      botTokenLookupError =
        err instanceof Error ? err : new Error(String(err));
      throw botTokenLookupError;
    }
  };

  for (const row of rows) {
    try {
      if (isWebhookOutboxRow(row)) {
        const endpointUrl = String(
          row.endpointUrl ?? row.payloadJson.webhookUrl ?? row.chatId ?? '',
        ).trim();
        if (!endpointUrl) {
          throw new Error('Webhook endpoint URL is missing on outbox row.');
        }
        await assertUrlAllowed(endpointUrl, port);

        if (!port.sendWebhook) {
          throw new Error('Webhook transport handler is not configured.');
        }

        const secret = port.resolveWebhookSigningSecret
          ? port.resolveWebhookSigningSecret(row.tenantId, row.payloadJson)
          : String(
              row.payloadJson.webhookSecret ??
                row.payloadJson.signingSecret ??
                process.env.WEBHOOK_SIGNING_SECRET ??
                (process.env.NODE_ENV === 'production'
                  ? ''
                  : 'nexhr-dev-webhook-secret'),
            );
        const timestampSec = Math.floor(Date.now() / 1000);
        const sanitizedBodyPayload = scrubOutboxPayload(row.payloadJson);
        const rawBody = JSON.stringify({
          outboxId: row.outboxId,
          tenantId: row.tenantId,
          eventType: row.messageType,
          timestamp: timestampSec,
          data: sanitizedBodyPayload,
        });
        const signature = computeWebhookHmacSignature(
          secret,
          timestampSec,
          rawBody,
        );

        await port.sendWebhook({
          endpointUrl,
          messageType: row.messageType,
          payload: sanitizedBodyPayload,
          rawBody,
          headers: {
            'content-type': 'application/json',
            'X-Nexhr-Signature-256': signature,
            'X-Nexhr-Timestamp': String(timestampSec),
          },
        });
      } else {
        const token = row.endpointUrl ? null : await ensureBotToken();
        const endpointUrl =
          row.endpointUrl ??
          (token
            ? `${DEFAULT_TELEGRAM_API_BASE}/bot${token}/sendMessage`
            : '');
        if (!endpointUrl) {
          throw new Error('Telegram bot token is not configured for tenant.');
        }
        await assertUrlAllowed(endpointUrl, port);

        const formattedText = formatTelegramMessageText(
          row.messageType,
          row.payloadJson,
        );
        await port.sendTelegramMessage({
          endpointUrl,
          chatId: row.chatId,
          messageType: row.messageType,
          payload: row.payloadJson,
          formattedText,
        });
      }

      const scrubbedPayload = scrubOutboxPayload(row.payloadJson);
      await port.markSent(row.tenantId, row.outboxId, scrubbedPayload);
      sent += 1;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeError = redactSecrets(rawMsg).slice(0, 500);
      const nextRetryCount = row.retryCount + 1;
      const delayMs = computeOutboxBackoffMs(nextRetryCount);
      const nextAttemptAt = new Date(Date.now() + delayMs);
      const nextStatus: OutboxRetryStatus =
        nextRetryCount >= MAX_OUTBOX_RETRIES ? 'DEAD_LETTER' : 'PENDING';

      await port.markRetryOrFailed(
        row.tenantId,
        row.outboxId,
        nextRetryCount,
        safeError,
        nextStatus,
        nextAttemptAt,
      );

      if (nextStatus === 'DEAD_LETTER') {
        deadLettered += 1;
      } else if (port.scheduleRetryJob) {
        await port.scheduleRetryJob({
          tenantId: row.tenantId,
          outboxId: row.outboxId,
          retryCount: nextRetryCount,
          delayMs,
          nextAttemptAt,
        });
        retriesScheduled += 1;
      }
      failed += 1;
    }
  }

  return {
    ok: true,
    queue: 'notifications-dispatch',
    jobId: job.id,
    processed: rows.length,
    sent,
    failed,
    deadLettered,
    retriesScheduled,
  };
}
