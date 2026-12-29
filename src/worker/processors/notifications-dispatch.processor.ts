import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { UnrecoverableError } from 'bullmq';
import { isValidUuid } from '../../common/utils/uuid.util';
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
  /**
   * Optional hook invoked when an outbox row reaches `DEAD_LETTER` to scrub one-time
   * secrets (`otp`, `webhookSecret`, `signingSecret`, etc.) from persisted `payloadJson`.
   */
  scrubDeadLetterPayload?(
    tenantId: string,
    outboxId: string,
    scrubbedPayloadJson: Record<string, unknown>,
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
const URL_CREDENTIALS_RE = /([a-z][a-z0-9+.-]*:\/\/)([^:@/\s]*):([^@/\s]+)@/gi;
const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const SECRET_KV_RE =
  /\b(password|passwd|secret|webhookSecret|signingSecret|api[_-]?key|access[_-]?token|refresh[_-]?token|bot[_-]?token|token|otp|cookie|private[_-]?key|encryption[_-]?key|client[_-]?secret|gross[_-]?pay|net[_-]?pay|salary|bank[_-]?account|national[_-]?id)\s*([:=])\s*[^\s,;]+/gi;
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const BLOCKED_INTERNAL_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata.aws.internal',
  'metadata.azure.internal',
  'postgres',
  'redis',
  'r2',
]);
const SCRUBBED_PAYLOAD_SECRET_KEYS = [
  'webhookSecret',
  'signingSecret',
  'botToken',
  'accessToken',
  'refreshToken',
  'password',
  'secret',
  'apiKey',
  'token',
] as const;

/**
 * Redacts Telegram bot tokens, Bearer tokens, URL basic-auth credentials, JWTs,
 * emails, and secret/salary/PII key-value pairs from error messages and logs (OWASP A09 / CWE-532).
 */
export function redactSecrets(message: string): string {
  return message
    .replace(TELEGRAM_TOKEN_RE, 'bot[REDACTED]')
    .replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]')
    .replace(URL_CREDENTIALS_RE, (_m, scheme: string, user: string) =>
      user ? `${scheme}[REDACTED]:[REDACTED]@` : `${scheme}:[REDACTED]@`,
    )
    .replace(JWT_TOKEN_RE, '[REDACTED_JWT]')
    .replace(SECRET_KV_RE, '$1$2[REDACTED]')
    .replace(EMAIL_RE, '[REDACTED_EMAIL]');
}

function isBlockedIpv4Address(ip: string): boolean {
  const octets = ip.split('.').map((part) => Number(part));
  if (
    octets.length !== 4 ||
    octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return true;
  }
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments 192.0.0.0/24
  if (a === 192 && b === 168) return true; // RFC 1918 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking 198.18.0.0/15
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function expandIpv6Groups(ip: string): number[] | null {
  const lower = ip.toLowerCase();
  let work = lower;
  const lastColon = work.lastIndexOf(':');
  if (lastColon !== -1 && work.includes('.')) {
    const ipv4Part = work.slice(lastColon + 1);
    if (isIP(ipv4Part) !== 4) return null;
    const octets = ipv4Part.split('.').map((part) => Number(part));
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = work.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing =
    halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;
  const full = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (full.length !== 8) return null;
  const groups = full.map((g) => Number.parseInt(g, 16));
  if (groups.some((n) => !Number.isInteger(n) || n < 0 || n > 0xffff)) {
    return null;
  }
  return groups;
}

function isBlockedIpv6Address(ip: string): boolean {
  const groups = expandIpv6Groups(ip);
  if (!groups) return true;
  const isAllZero = groups.every((g) => g === 0);
  const isLoopback =
    groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  if (isAllZero || isLoopback) return true;
  // Unique local fc00::/7, link-local fe80::/10, multicast ff00::/8
  if ((groups[0] & 0xfe00) === 0xfc00) return true;
  if ((groups[0] & 0xffc0) === 0xfe80) return true;
  if ((groups[0] & 0xff00) === 0xff00) return true;
  // IPv4-mapped ::ffff:a.b.c.d or IPv4-compatible ::a.b.c.d or NAT64 64:ff9b::/96
  const isIpv4Mapped =
    groups.slice(0, 5).every((g) => g === 0) &&
    (groups[5] === 0xffff || groups[5] === 0);
  const isNat64 =
    groups[0] === 0x0064 &&
    groups[1] === 0xff9b &&
    groups.slice(2, 6).every((g) => g === 0);
  if (isIpv4Mapped || isNat64) {
    const mappedIpv4 = [
      (groups[6] >> 8) & 0xff,
      groups[6] & 0xff,
      (groups[7] >> 8) & 0xff,
      groups[7] & 0xff,
    ].join('.');
    return isBlockedIpv4Address(mappedIpv4);
  }
  return false;
}

/**
 * Static SSRF guard fallback when DNS-aware firewall port is not injected.
 * Blocks non-HTTPS schemes, embedded credentials, IPv6 zone IDs, internal hostnames,
 * RFC1918/CGNAT/link-local/metadata/multicast IPv4, and loopback/ULA/link-local/IPv4-mapped IPv6.
 */
export function assertSafeOutboundUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error(
      `Blocked non-HTTPS outbound URL scheme: "${parsed.protocol}"`,
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      'Blocked SSRF target host: embedded URL credentials are forbidden.',
    );
  }
  const rawHost = parsed.hostname.toLowerCase();
  const host = (
    rawHost.startsWith('[') && rawHost.endsWith(']')
      ? rawHost.slice(1, -1)
      : rawHost
  ).replace(/\.+$/, '');

  if (
    !host ||
    host.includes('%') ||
    BLOCKED_INTERNAL_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error(`Blocked SSRF target host: "${host || rawHost}"`);
  }

  const ipVersion = isIP(host);
  if (ipVersion === 4 && isBlockedIpv4Address(host)) {
    throw new Error(`Blocked SSRF target host: "${host}"`);
  }
  if (ipVersion === 6 && isBlockedIpv6Address(host)) {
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
  for (const key of SCRUBBED_PAYLOAD_SECRET_KEYS) {
    if (key in scrubbed) {
      delete scrubbed[key];
    }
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
  const tenantId = assertCanonicalTenantId(
    raw.tenantId,
    'notifications-dispatch',
  );
  if (raw.outboxId !== undefined && typeof raw.outboxId !== 'string') {
    throw new UnrecoverableError(
      '[notifications-dispatch] Invalid job payload: "outboxId" must be a string when provided.',
    );
  }
  const outboxId =
    typeof raw.outboxId === 'string' && raw.outboxId.trim().length > 0
      ? raw.outboxId.trim()
      : undefined;
  const rawBatchSize =
    typeof raw.batchSize === 'number' && Number.isFinite(raw.batchSize)
      ? raw.batchSize
      : 25;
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
    if (!isValidUuid(row.tenantId) || row.tenantId.toLowerCase() !== tenantId) {
      throw new UnrecoverableError(
        `[notifications-dispatch] Cross-tenant outbox row rejected for outboxId=${row.outboxId}.`,
      );
    }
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
      await port.markSent(tenantId, row.outboxId, scrubbedPayload);
      sent += 1;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const rawOtp =
        typeof row.payloadJson.otp === 'string' && row.payloadJson.otp.length > 0
          ? row.payloadJson.otp
          : null;
      const otpScrubbedMsg =
        rawOtp && rawMsg.includes(rawOtp)
          ? rawMsg.split(rawOtp).join('[REDACTED]')
          : rawMsg;
      const safeError = redactSecrets(otpScrubbedMsg).slice(0, 500);
      const nextRetryCount = row.retryCount + 1;
      const delayMs = computeOutboxBackoffMs(nextRetryCount);
      const nextAttemptAt = new Date(Date.now() + delayMs);
      const nextStatus: OutboxRetryStatus =
        nextRetryCount >= MAX_OUTBOX_RETRIES ? 'DEAD_LETTER' : 'PENDING';

      await port.markRetryOrFailed(
        tenantId,
        row.outboxId,
        nextRetryCount,
        safeError,
        nextStatus,
        nextAttemptAt,
      );

      if (nextStatus === 'DEAD_LETTER') {
        if (port.scrubDeadLetterPayload) {
          await port.scrubDeadLetterPayload(
            tenantId,
            row.outboxId,
            scrubOutboxPayload(row.payloadJson),
          );
        }
        deadLettered += 1;
      } else if (port.scheduleRetryJob) {
        await port.scheduleRetryJob({
          tenantId,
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
