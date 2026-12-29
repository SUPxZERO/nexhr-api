import {
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  FieldEncryptionService,
  timingSafeEqualStrings,
} from '../../../../core/crypto/field-encryption.service';

export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
export const TELEGRAM_MAX_REPORT_LINES = 100;
export const TELEGRAM_REQUEST_TIMEOUT_MS = 10_000;
export const TELEGRAM_RATE_LIMIT_PER_SEC = 30;
export const TELEGRAM_GROUP_RATE_LIMIT_PER_MIN = 20;
export const TELEGRAM_MAX_BOT_TOKEN_LENGTH = 256;

const TELEGRAM_CHAT_ID_RE = /^(?:-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const TELEGRAM_NUMERIC_CHAT_ID_RE = /^-?\d{1,20}$/;
const TELEGRAM_BOT_TOKEN_RE = /(?<!\w)(?:bot)?\d{6,15}:[A-Za-z0-9_-]{20,}/g;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const GENERIC_SECRET_RE =
  /\b(?:whsec|sk_live|sk_test|pk_live|api[_-]?key|webhook[_-]?secret|bot[_-]?token)[_:= -]{1,4}[A-Za-z0-9._~+/=-]{8,}/gi;
const INLINE_OTP_RE =
  /\b(?:otp|one[- ]?time\s*(?:code|password)|verification\s*code|passcode|mfa\s*code|security\s*code|pin\s*code)[\s:=#-]{0,6}\d{4,8}\b/gi;
const KHMER_OTP_RE = /(?:លេខកូដ(?:ផ្ទៀងផ្ទាត់|សម្ងាត់)?)[\s:=#-]{0,6}\d{4,8}\b/g;
const OTP_MESSAGE_TYPE_RE =
  /(?:^|[:_-])(OTP|MFA|VERIFY|VERIFICATION|PASSCODE|PASSWORD_RESET|LOGIN_CODE)(?:$|[:_-])/i;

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
   * Scrubs bot tokens, JWTs, Bearer/API secrets, and OTP / verification codes
   * from outbox messages or error diagnostics before API responses or CSV export.
   */
  redactSensitiveOutboxText(
    input: string,
    messageType?: string | null,
    otpRedacted?: boolean,
  ): string {
    const raw = String(input ?? '');
    if (
      otpRedacted === true ||
      (typeof messageType === 'string' && OTP_MESSAGE_TYPE_RE.test(messageType))
    ) {
      return '[REDACTED_OTP_MESSAGE]';
    }
    return raw
      .replace(TELEGRAM_BOT_TOKEN_RE, '[REDACTED_BOT_TOKEN]')
      .replace(JWT_TOKEN_RE, '[REDACTED_JWT]')
      .replace(BEARER_TOKEN_RE, 'Bearer [REDACTED]')
      .replace(GENERIC_SECRET_RE, '[REDACTED_SECRET]')
      .replace(INLINE_OTP_RE, '[REDACTED_OTP]')
      .replace(KHMER_OTP_RE, '[REDACTED_OTP]');
  }

  /**
   * Masks a bot token so plaintext secret material is never returned in API responses or logs.
   */
  maskBotToken(rawToken: string): string {
    const trimmed = String(rawToken ?? '').trim();
    if (!trimmed || trimmed.length <= 8) {
      return '****';
    }
    return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
  }

  /**
   * Encrypts a Telegram bot token at rest using `TELEGRAM_BOT_SECRET_KEY` (AES-256-GCM, v2 AAD-bound to tenantId).
   * Fails closed if `FieldEncryptionService` is unavailable.
   */
  encryptBotToken(tenantId: string, rawBotToken: string): string {
    const normalizedTenant = String(tenantId ?? '').trim();
    const trimmedToken = String(rawBotToken ?? '').trim();
    if (!normalizedTenant || hasControlChars(normalizedTenant)) {
      throw new UnprocessableEntityException(
        'tenantId is required to encrypt Telegram bot token.',
      );
    }
    if (
      !trimmedToken ||
      trimmedToken.length > TELEGRAM_MAX_BOT_TOKEN_LENGTH ||
      hasControlChars(trimmedToken)
    ) {
      throw new UnprocessableEntityException(
        `Telegram bot token must be 1-${TELEGRAM_MAX_BOT_TOKEN_LENGTH} characters without control characters.`,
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
   * Strictly decrypts an AAD-bound `v2:` encrypted Telegram bot token.
   * Rejects plaintext and legacy `v1:` downgrade envelopes; never leaks secrets in errors.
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
    if (!this.fieldEncryption.isV2Encrypted(envelope)) {
      throw new UnprocessableEntityException(
        'Refusing to use legacy v1 Telegram bot token envelope; v2 AAD encryption is required.',
      );
    }
    const aad = FieldEncryptionService.formatAad(
      normalizedTenant,
      'telegram_bot_configs',
      'bot_token_enc',
    );
    try {
      return this.fieldEncryption.decryptTelegramTokenStrict(envelope, aad);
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
    return timingSafeEqualStrings(expected, actual);
  }

  /**
   * Constant-time, length-leak-free verification for Telegram `X-Telegram-Bot-Api-Secret-Token`.
   */
  verifyWebhookSecretToken(
    expectedSecret: string,
    providedSecret: string,
  ): boolean {
    const expected = String(expectedSecret ?? '').trim();
    const provided = String(providedSecret ?? '').trim();
    if (!expected || !provided) {
      return false;
    }
    return timingSafeEqualStrings(expected, provided);
  }
}
