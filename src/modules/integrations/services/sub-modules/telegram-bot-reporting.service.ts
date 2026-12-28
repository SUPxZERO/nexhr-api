import {
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
export const TELEGRAM_MAX_REPORT_LINES = 100;
export const TELEGRAM_REQUEST_TIMEOUT_MS = 10_000;
export const TELEGRAM_RATE_LIMIT_PER_SEC = 30;
export const TELEGRAM_GROUP_RATE_LIMIT_PER_MIN = 20;

const TELEGRAM_CHAT_ID_RE = /^(?:-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const TELEGRAM_NUMERIC_CHAT_ID_RE = /^-?\d{1,20}$/;
const TELEGRAM_BOT_TOKEN_RE = /(?<!\w)(?:bot)?\d{6,15}:[A-Za-z0-9_-]{20,}/g;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export interface ScheduledReportPayload {
  tenantId: string;
  chatId: string;
  reportType: string;
  asOfTime: string;
  skipOnHoliday: boolean;
  lines: string[];
}

export interface TelegramMigrationResult {
  oldChatId: string;
  newChatId: string;
  migrated: boolean;
}

@Injectable()
export class TelegramBotReportingService {
  constructor(
    @Optional()
    private readonly fieldEncryption?: FieldEncryptionService,
  ) {}

  /**
   * Validates a Telegram numeric chat ID (including negative group/supergroup IDs)
   * or public channel handle (`@username`).
   */
  validateChatId(rawChatId: string): string {
    const normalized = String(rawChatId ?? '').trim();
    if (!normalized || !TELEGRAM_CHAT_ID_RE.test(normalized)) {
      throw new UnprocessableEntityException(
        'Invalid Telegram chatId format. Expected a numeric chat ID or @channel_username.',
      );
    }
    return normalized;
  }

  /**
   * Escapes dynamic text for Telegram HTML parse mode to prevent markup injection.
   */
  escapeHtml(text: string): string {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  /**
   * Escapes dynamic text for Telegram MarkdownV2 parse mode.
   */
  escapeMarkdownV2(text: string): string {
    return String(text ?? '').replace(/([_*[\]()~`>#+\-=|{}.!\\])/g, '\\$1');
  }

  /**
   * Caps outbound Telegram text to the Bot API limit (4096 chars by default).
   */
  capMessageLength(
    text: string,
    maxLength: number = TELEGRAM_MAX_MESSAGE_LENGTH,
  ): string {
    const safeMax = Math.max(1, Math.min(maxLength, TELEGRAM_MAX_MESSAGE_LENGTH));
    const value = String(text ?? '');
    if (value.length <= safeMax) {
      return value;
    }
    return safeMax > 1 ? `${value.slice(0, safeMax - 1)}…` : value.slice(0, 1);
  }

  /**
   * Scrubs any raw Telegram bot token pattern from logs or error messages.
   */
  redactBotToken(input: string): string {
    return String(input ?? '').replace(TELEGRAM_BOT_TOKEN_RE, '[REDACTED_BOT_TOKEN]');
  }

  /**
   * Encrypts a Telegram bot token at rest using `TELEGRAM_BOT_SECRET_KEY` (AES-256-GCM, AAD-bound to tenantId).
   * Fails closed if `FieldEncryptionService` is unavailable.
   */
  encryptBotToken(tenantId: string, rawBotToken: string): string {
    const normalizedTenant = String(tenantId ?? '').trim();
    const trimmedToken = String(rawBotToken ?? '').trim();
    if (!normalizedTenant) {
      throw new UnprocessableEntityException(
        'tenantId is required to encrypt Telegram bot token.',
      );
    }
    if (!trimmedToken) {
      throw new UnprocessableEntityException(
        'Telegram bot token must not be empty.',
      );
    }
    if (!this.fieldEncryption) {
      throw new ServiceUnavailableException(
        'FieldEncryptionService (TELEGRAM_BOT_SECRET_KEY) is not configured; refusing to store plaintext bot token.',
      );
    }
    const aad = FieldEncryptionService.formatAad(
      normalizedTenant,
      'telegram_bot_configs',
      'bot_token_enc',
    );
    return this.fieldEncryption.encryptTelegramToken(trimmedToken, aad);
  }

  /**
   * Decrypts an AAD-bound encrypted Telegram bot token.
   * Never leaks the token or ciphertext in error messages.
   */
  decryptBotToken(tenantId: string, encryptedEnvelope: string): string {
    const normalizedTenant = String(tenantId ?? '').trim();
    const envelope = String(encryptedEnvelope ?? '').trim();
    if (!normalizedTenant || !envelope) {
      throw new UnprocessableEntityException(
        'tenantId and encrypted bot token envelope are required.',
      );
    }
    if (!this.fieldEncryption) {
      throw new ServiceUnavailableException(
        'FieldEncryptionService (TELEGRAM_BOT_SECRET_KEY) is not configured; cannot decrypt bot token.',
      );
    }
    if (!this.fieldEncryption.isEncrypted(envelope)) {
      throw new UnprocessableEntityException(
        'Refusing to use non-encrypted Telegram bot token.',
      );
    }
    const aad = FieldEncryptionService.formatAad(
      normalizedTenant,
      'telegram_bot_configs',
      'bot_token_enc',
    );
    try {
      return this.fieldEncryption.decryptTelegramToken(envelope, aad);
    } catch {
      throw new UnprocessableEntityException(
        'Failed to decrypt Telegram bot token envelope.',
      );
    }
  }

  buildScheduledReportEnvelope(
    input: Omit<ScheduledReportPayload, 'asOfTime'>,
    now: Date = new Date(),
  ): ScheduledReportPayload {
    const tenantId = String(input.tenantId ?? '').trim();
    if (!tenantId || hasControlChars(tenantId)) {
      throw new UnprocessableEntityException(
        'Invalid tenantId for scheduled Telegram report.',
      );
    }
    const chatId = this.validateChatId(input.chatId);
    const reportType = String(input.reportType ?? '').trim();
    if (
      !reportType ||
      reportType.length > 64 ||
      hasControlChars(reportType)
    ) {
      throw new UnprocessableEntityException(
        'Invalid reportType for scheduled Telegram report.',
      );
    }

    const boundedLines: string[] = [];
    let totalChars = 0;
    const sourceLines = Array.isArray(input.lines)
      ? input.lines.slice(0, TELEGRAM_MAX_REPORT_LINES)
      : [];
    for (const rawLine of sourceLines) {
      const sanitized = String(rawLine ?? '').split('\0').join('');
      const remaining = TELEGRAM_MAX_MESSAGE_LENGTH - totalChars;
      if (remaining <= 0) break;
      const clipped =
        sanitized.length <= remaining ? sanitized : sanitized.slice(0, remaining);
      boundedLines.push(clipped);
      totalChars += clipped.length + 1;
    }

    const hh = String(now.getUTCHours()).padStart(2, '0');
    const mm = String(now.getUTCMinutes()).padStart(2, '0');
    return {
      tenantId,
      chatId,
      reportType,
      skipOnHoliday: Boolean(input.skipOnHoliday),
      lines: boundedLines,
      asOfTime: `${hh}:${mm} UTC`,
    };
  }

  resolveSupergroupMigration(
    chatId: string,
    migrateToChatId?: string | number | null,
  ): TelegramMigrationResult {
    const normalizedOldId = this.validateChatId(chatId);
    if (migrateToChatId === undefined || migrateToChatId === null) {
      return {
        oldChatId: normalizedOldId,
        newChatId: normalizedOldId,
        migrated: false,
      };
    }
    const normalizedNewId = String(migrateToChatId).trim();
    if (!normalizedNewId || normalizedNewId === normalizedOldId) {
      return {
        oldChatId: normalizedOldId,
        newChatId: normalizedOldId,
        migrated: false,
      };
    }
    if (!TELEGRAM_NUMERIC_CHAT_ID_RE.test(normalizedNewId)) {
      throw new UnprocessableEntityException(
        'Invalid migrateToChatId format. Expected a numeric Telegram supergroup ID.',
      );
    }
    return {
      oldChatId: normalizedOldId,
      newChatId: normalizedNewId,
      migrated: true,
    };
  }

  assertTenantBotIsolation(
    expectedTenantId: string,
    messageTenantId: string,
  ): boolean {
    const expected = String(expectedTenantId ?? '').trim();
    const actual = String(messageTenantId ?? '').trim();
    if (!expected || !actual) {
      return false;
    }
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(actual, 'utf8');
    if (a.length !== b.length) {
      return false;
    }
    return timingSafeEqual(a, b);
  }
}
