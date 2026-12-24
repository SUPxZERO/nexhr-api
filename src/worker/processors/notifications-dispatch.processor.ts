export interface NotificationDispatchJobData {
  tenantId: string;
  outboxId?: string;
  batchSize?: number;
}

export interface TelegramOutboxRow {
  outboxId: string;
  tenantId: string;
  chatId: string;
  messageType: string;
  payloadJson: Record<string, unknown>;
  retryCount: number;
  endpointUrl?: string;
}

export interface NotificationDispatchPort {
  claimPendingOutbox(
    tenantId: string,
    limit: number,
    outboxId?: string,
  ): Promise<TelegramOutboxRow[]>;
  getBotToken?(tenantId: string): Promise<string | null>;
  markSent(tenantId: string, outboxId: string): Promise<void>;
  markRetryOrFailed(
    tenantId: string,
    outboxId: string,
    nextRetryCount: number,
    safeError: string,
  ): Promise<void>;
  sendTelegramMessage(input: {
    endpointUrl: string;
    chatId: string;
    messageType: string;
    payload: Record<string, unknown>;
  }): Promise<void>;
}

export interface NotificationDispatchResult {
  ok: true;
  queue: 'notifications-dispatch';
  jobId: string | undefined;
  processed: number;
  sent: number;
  failed: number;
}

const TELEGRAM_TOKEN_RE = /bot\d+:[A-Za-z0-9_-]+/gi;
const DEFAULT_TELEGRAM_API_BASE = 'https://api.telegram.org';
const BLOCKED_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0|\[::1\]|172\.(1[6-9]|2\d|3[01])\.)/i;

/**
 * Redacts Telegram bot tokens from error messages and logs (OWASP A09 / CWE-532).
 */
export function redactSecrets(message: string): string {
  return message.replace(TELEGRAM_TOKEN_RE, 'bot[REDACTED]');
}

/**
 * SSRF guard for outbound webhook/Telegram dispatch (OWASP A01:2025).
 */
export function assertSafeOutboundUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:') {
    throw new Error(`Blocked non-HTTPS outbound URL scheme: "${parsed.protocol}"`);
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOST_RE.test(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error(`Blocked SSRF target host: "${host}"`);
  }
  return parsed;
}

export async function processNotificationsDispatchJob(
  job: { id?: string; data: NotificationDispatchJobData },
  port: NotificationDispatchPort,
): Promise<NotificationDispatchResult> {
  const { tenantId, outboxId } = job.data;
  const limit = Math.min(Math.max(1, job.data.batchSize ?? 25), 100);
  const rows = await port.claimPendingOutbox(tenantId, limit, outboxId);

  let sent = 0;
  let failed = 0;

  const cachedBotToken = port.getBotToken
    ? await port.getBotToken(tenantId)
    : null;

  for (const row of rows) {
    const endpointUrl =
      row.endpointUrl ??
      (cachedBotToken
        ? `${DEFAULT_TELEGRAM_API_BASE}/bot${cachedBotToken}/sendMessage`
        : '');
    try {
      if (!endpointUrl) {
        throw new Error('Telegram bot token is not configured for tenant.');
      }
      assertSafeOutboundUrl(endpointUrl);
      await port.sendTelegramMessage({
        endpointUrl,
        chatId: row.chatId,
        messageType: row.messageType,
        payload: row.payloadJson,
      });
      await port.markSent(row.tenantId, row.outboxId);
      sent += 1;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeError = redactSecrets(rawMsg).slice(0, 500);
      await port.markRetryOrFailed(
        row.tenantId,
        row.outboxId,
        row.retryCount + 1,
        safeError,
      );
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
  };
}
