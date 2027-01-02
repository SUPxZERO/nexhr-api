import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { sanitizeTelegramApprovalSummary } from '../../../../core/approvals';
import { getActionNode } from '../../../../core/registry';
import { ApprovalEngineService } from '../../../approvals/services/approval-engine.service';
import {
  INTEGRATIONS_REPOSITORY,
  type IIntegrationsRepository,
} from '../../data-access/interfaces/integrations.repository.interface';
import { TelegramBotReportingService } from './telegram-bot-reporting.service';

const LINK_TOKEN_TTL_MS = 10 * 60_000;
const APPLY_SESSION_TTL_MS = 30 * 60_000;
const MAX_PENDING_APPLY_SESSIONS = 2000;
const MAX_TELEGRAM_CV_BYTES = 10 * 1024 * 1024; // 10 MB cap matching LOCAL_CV_PARSER_CONFIG
const TELEGRAM_BOT_API_HOST = 'api.telegram.org' as const;
const START_LINK_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?\s+u_([A-Za-z0-9_-]{16,60})$/;
const START_APPLY_COMMAND_RE = /^\/start(?:@[A-Za-z0-9_]+)?\s+apply_([A-Za-z0-9_-]{1,48})$/i;
const CAPTION_APPLY_JOB_RE = /\bapply_([A-Za-z0-9_-]{1,48})\b/i;
const CALLBACK_APPROVE_RE = /^appr:(?:(approve):)?([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;
const SAFE_TELEGRAM_FILE_ID_RE = /^[A-Za-z0-9_-]{8,256}$/;
const ALLOWED_TELEGRAM_CV_MIME_TYPES: ReadonlySet<string> = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'text/plain',
]);
const ALLOWED_TELEGRAM_CV_EXTENSIONS: ReadonlySet<string> = new Set([
  '.pdf',
  '.docx',
  '.doc',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.txt',
]);
const MIN_HMAC_SECRET_LENGTH = 32;

export const INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT =
  'integrations.telegram.cv-received' as const;

export interface TelegramCvReceivedEvent {
  readonly eventType: typeof INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT;
  readonly updateId: number | null;
  readonly chatId: string;
  readonly senderUsername: string | null;
  readonly senderDisplayName: string | null;
  readonly jobCode: string | null;
  readonly attachmentKind: 'DOCUMENT' | 'PHOTO';
  readonly telegramFileId: string;
  readonly telegramFileUniqueId: string | null;
  readonly fileName: string;
  readonly mimeType: string;
  readonly fileSizeBytes: number | null;
  readonly caption: string | null;
  readonly telegramApiHost: typeof TELEGRAM_BOT_API_HOST;
  readonly receivedAt: string;
}

export interface TelegramWebhookDocumentInput {
  file_id?: string;
  file_unique_id?: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
}

export interface TelegramWebhookPhotoSizeInput {
  file_id?: string;
  file_unique_id?: string;
  width?: number;
  height?: number;
  file_size?: number;
}

export interface TelegramLinkTokenResult {
  deepLinkUrl: string | null;
  expiresAt: string;
  botConfigured: boolean;
}

export interface TelegramLinkStatusResult {
  linked: boolean;
  telegramUsername: string | null;
  botConfigured: boolean;
}

export interface TelegramUnlinkResult {
  linked: false;
  unlinked: boolean;
}

export interface TelegramWebhookUpdateInput {
  update_id?: number;
  message?: {
    text?: string;
    caption?: string;
    chat?: { id?: number | string; username?: string };
    from?: {
      id?: number | string;
      username?: string;
      first_name?: string;
      last_name?: string;
    };
    document?: TelegramWebhookDocumentInput;
    photo?: TelegramWebhookPhotoSizeInput[];
  };
  callback_query?: {
    id?: string;
    data?: string;
    from?: { id?: number | string; username?: string };
    message?: { chat?: { id?: number | string; username?: string } };
  };
}

export interface TelegramWebhookHandledResult {
  ok: true;
  handled:
    | 'START_LINK'
    | 'JOB_APPLY_START'
    | 'CV_ATTACHMENT_RECEIVED'
    | 'APPROVAL_CALLBACK'
    | 'IGNORED';
  linked?: boolean;
  approved?: boolean;
  workflowId?: string;
  decision?: string;
  jobCode?: string | null;
  fileId?: string;
  code?: string;
  replyText?: string;
  callbackAnswer?: string;
  summary?: Record<string, unknown>;
}

interface SignedTelegramApprovalTokenPayload {
  workflowId: string;
  stageOrder: number;
  approverUserId: string;
  targetVersion: number;
  expiresAt: number;
  tenantId?: string;
  actionKey?: string;
}

function sha256Hex(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

function resolveApprovalHmacSecret(env: NodeJS.ProcessEnv = process.env): string {
  const secret = env.APPROVAL_HMAC_SECRET?.trim() || env.APPROVAL_TOKEN_SECRET?.trim() || '';
  if (!secret) {
    throw new ForbiddenException(
      'Approval HMAC secret is not configured; refusing to verify Telegram approval token.',
    );
  }
  if (env.NODE_ENV === 'production' && secret.length < MIN_HMAC_SECRET_LENGTH) {
    throw new ForbiddenException(
      `Approval HMAC secret must be at least ${MIN_HMAC_SECRET_LENGTH} characters in production.`,
    );
  }
  return secret;
}

function verifySignedTelegramApprovalToken(
  token: string,
  nowMs: number = Date.now(),
): SignedTelegramApprovalTokenPayload {
  const secret = resolveApprovalHmacSecret();
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new UnauthorizedException('Malformed Telegram approval token.');
  }
  const [encodedPayload, providedSig] = parts;
  const expectedSigBuf = createHmac('sha256', secret).update(encodedPayload).digest();
  let providedSigBuf: Buffer;
  try {
    providedSigBuf = Buffer.from(providedSig, 'base64url');
  } catch {
    throw new UnauthorizedException('Invalid Telegram approval token encoding.');
  }
  if (
    providedSigBuf.length !== expectedSigBuf.length ||
    !timingSafeEqual(providedSigBuf, expectedSigBuf)
  ) {
    throw new UnauthorizedException('Invalid Telegram approval token signature.');
  }

  let parsed: Partial<SignedTelegramApprovalTokenPayload>;
  try {
    parsed = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as Partial<SignedTelegramApprovalTokenPayload>;
  } catch {
    throw new UnauthorizedException('Invalid Telegram approval token payload.');
  }

  if (
    typeof parsed.workflowId !== 'string' ||
    typeof parsed.approverUserId !== 'string' ||
    typeof parsed.stageOrder !== 'number' ||
    typeof parsed.targetVersion !== 'number' ||
    typeof parsed.expiresAt !== 'number' ||
    !Number.isFinite(parsed.expiresAt)
  ) {
    throw new UnauthorizedException('Incomplete Telegram approval token payload.');
  }
  if (parsed.expiresAt <= nowMs) {
    throw new UnauthorizedException('Telegram approval token has expired.');
  }
  return parsed as SignedTelegramApprovalTokenPayload;
}

/**
 * HyperPOS-Style QR Telegram Self-Linking & Signed Low-Risk 1-Tap Approval
 * Webhook Service (D9).
 */
@Injectable()
export class TelegramSelfLinkService {
  private readonly pendingApplyJobByChatId = new Map<
    string,
    { jobCode: string; expiresAtMs: number }
  >();

  constructor(
    @Inject(INTEGRATIONS_REPOSITORY)
    private readonly integrationsRepo: IIntegrationsRepository,
    private readonly telegramReporting: TelegramBotReportingService,
    @Optional()
    private readonly approvalEngine?: ApprovalEngineService,
    @Optional()
    private readonly eventEmitter?: EventEmitter2,
  ) {}

  async issueLinkToken(tenantId: string, userId: string): Promise<TelegramLinkTokenResult> {
    if (typeof this.integrationsRepo.saveUserTelegramLinkToken !== 'function') {
      throw new BadRequestException('Telegram self-link persistence is not configured on repository.');
    }
    const rawToken = randomBytes(24).toString('base64url');
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(Date.now() + LINK_TOKEN_TTL_MS);

    await this.integrationsRepo.saveUserTelegramLinkToken(userId, tokenHash, expiresAt);

    const botConfig = await this.integrationsRepo.getTelegramGroupConfig(tenantId);
    const cleanBotUsername =
      botConfig?.isEnabled && botConfig.botUsername.trim().length > 0
        ? botConfig.botUsername.trim().replace(/^@+/, '')
        : null;

    return {
      deepLinkUrl: cleanBotUsername ? `https://t.me/${cleanBotUsername}?start=u_${rawToken}` : null,
      expiresAt: expiresAt.toISOString(),
      botConfigured: Boolean(cleanBotUsername),
    };
  }

  async getLinkStatus(tenantId: string, userId: string): Promise<TelegramLinkStatusResult> {
    const [userStatus, botConfig] = await Promise.all([
      typeof this.integrationsRepo.getUserTelegramLinkStatus === 'function'
        ? this.integrationsRepo.getUserTelegramLinkStatus(userId)
        : Promise.resolve(null),
      this.integrationsRepo.getTelegramGroupConfig(tenantId),
    ]);
    return {
      linked: Boolean(userStatus?.telegramChatId),
      telegramUsername: userStatus?.telegramUsername ?? null,
      botConfigured: Boolean(botConfig?.isEnabled && botConfig.botUsername.trim().length > 0),
    };
  }

  async unlinkTelegram(tenantId: string, userId: string): Promise<TelegramUnlinkResult> {
    if (typeof this.integrationsRepo.unlinkUserTelegram !== 'function') {
      throw new BadRequestException('Telegram unlink persistence is not configured on repository.');
    }
    const result = await this.integrationsRepo.unlinkUserTelegram(userId, tenantId);
    return { linked: false, unlinked: result.unlinked };
  }

  async handleWebhookUpdate(
    secretTokenHeader: string | undefined,
    update: TelegramWebhookUpdateInput,
  ): Promise<TelegramWebhookHandledResult> {
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim() ?? '';
    if (!this.telegramReporting.verifyWebhookSecretToken(expectedSecret, secretTokenHeader ?? '')) {
      throw new UnauthorizedException('Invalid or missing X-Telegram-Bot-Api-Secret-Token header.');
    }

    const messageText = update.message?.text?.trim();
    if (messageText && START_LINK_COMMAND_RE.test(messageText)) {
      return this.handleStartLinkMessage(messageText, update);
    }

    if (messageText && START_APPLY_COMMAND_RE.test(messageText)) {
      return this.handleJobApplyStartMessage(messageText, update);
    }

    if (
      update.message?.document ||
      (Array.isArray(update.message?.photo) && update.message.photo.length > 0)
    ) {
      return this.handleCvAttachmentMessage(update);
    }

    const callbackData = update.callback_query?.data?.trim();
    if (callbackData && CALLBACK_APPROVE_RE.test(callbackData)) {
      return this.handleApprovalCallback(callbackData, update);
    }

    return { ok: true, handled: 'IGNORED' };
  }

  private rememberPendingApplyJob(chatId: string, jobCode: string): void {
    const nowMs = Date.now();
    for (const [key, entry] of this.pendingApplyJobByChatId.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.pendingApplyJobByChatId.delete(key);
      }
    }
    if (this.pendingApplyJobByChatId.size >= MAX_PENDING_APPLY_SESSIONS) {
      const oldestKey = this.pendingApplyJobByChatId.keys().next().value;
      if (oldestKey !== undefined) {
        this.pendingApplyJobByChatId.delete(oldestKey);
      }
    }
    this.pendingApplyJobByChatId.set(chatId, {
      jobCode,
      expiresAtMs: nowMs + APPLY_SESSION_TTL_MS,
    });
  }

  private getPendingApplyJob(chatId: string): string | null {
    const entry = this.pendingApplyJobByChatId.get(chatId);
    if (!entry) return null;
    if (entry.expiresAtMs <= Date.now()) {
      this.pendingApplyJobByChatId.delete(chatId);
      return null;
    }
    return entry.jobCode;
  }

  private handleJobApplyStartMessage(
    messageText: string,
    update: TelegramWebhookUpdateInput,
  ): TelegramWebhookHandledResult {
    const match = START_APPLY_COMMAND_RE.exec(messageText);
    const rawChatId = update.message?.chat?.id ?? update.message?.from?.id;
    if (!match || rawChatId === undefined || rawChatId === null) {
      return {
        ok: true,
        handled: 'JOB_APPLY_START',
        jobCode: null,
        code: 'INVALID_APPLY_PAYLOAD',
        replyText:
          'Invalid job application link. Please scan the job QR code again. / តំណដាក់ពាក្យការងារមិនត្រឹមត្រូវ។',
      };
    }

    const chatId = String(rawChatId).trim();
    const jobCode = match[1].trim();
    this.rememberPendingApplyJob(chatId, jobCode);

    return {
      ok: true,
      handled: 'JOB_APPLY_START',
      jobCode,
      replyText:
        `Welcome! Please upload your CV as a PDF, DOCX, or clear photo here to apply for position ${jobCode}. / សូមផ្ញើឯកសារ CV របស់អ្នក (PDF, DOCX ឬរូបភាពច្បាស់) នៅទីនេះដើម្បីដាក់ពាក្យសម្រាប់តំណែង ${jobCode}។`,
    };
  }

  private handleCvAttachmentMessage(
    update: TelegramWebhookUpdateInput,
  ): TelegramWebhookHandledResult {
    const msg = update.message;
    const rawChatId = msg?.chat?.id ?? msg?.from?.id;
    if (!msg || rawChatId === undefined || rawChatId === null) {
      return {
        ok: true,
        handled: 'CV_ATTACHMENT_RECEIVED',
        code: 'MISSING_CHAT_CONTEXT',
        replyText:
          'Could not verify sender chat context. Please retry. / មិនអាចផ្ទៀងផ្ទាត់គណនីផ្ញើបានទេ។',
      };
    }

    const chatId = String(rawChatId).trim();
    const caption =
      typeof msg.caption === 'string' && msg.caption.trim().length > 0
        ? this.telegramReporting.capMessageLength(msg.caption.trim(), 1024)
        : null;
    const captionMatch = caption ? CAPTION_APPLY_JOB_RE.exec(caption) : null;
    const jobCode = captionMatch?.[1]?.trim() ?? this.getPendingApplyJob(chatId);

    const rawUsername = msg.from?.username ?? msg.chat?.username ?? null;
    const senderUsername = rawUsername
      ? rawUsername.trim().replace(/^@+/, '').slice(0, 64)
      : null;
    const displayNameParts = [msg.from?.first_name, msg.from?.last_name]
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      .map((p) => p.trim());
    const senderDisplayName =
      displayNameParts.length > 0
        ? displayNameParts.join(' ').slice(0, 128)
        : senderUsername;

    let attachmentKind: 'DOCUMENT' | 'PHOTO';
    let telegramFileId: string;
    let telegramFileUniqueId: string | null;
    let fileName: string;
    let mimeType: string;
    let fileSizeBytes: number | null;

    if (msg.document) {
      attachmentKind = 'DOCUMENT';
      const rawFileId = String(msg.document.file_id ?? '').trim();
      if (!SAFE_TELEGRAM_FILE_ID_RE.test(rawFileId)) {
        return {
          ok: true,
          handled: 'CV_ATTACHMENT_RECEIVED',
          jobCode,
          code: 'INVALID_FILE_ID',
          replyText:
            'Unsupported or malformed file attachment. / ឯកសារភ្ជាប់មិនត្រឹមត្រូវ។',
        };
      }
      const rawSize =
        typeof msg.document.file_size === 'number' &&
        Number.isFinite(msg.document.file_size)
          ? Math.trunc(msg.document.file_size)
          : null;
      if (rawSize !== null && (rawSize <= 0 || rawSize > MAX_TELEGRAM_CV_BYTES)) {
        return {
          ok: true,
          handled: 'CV_ATTACHMENT_RECEIVED',
          jobCode,
          code: 'CV_FILE_TOO_LARGE',
          replyText:
            'CV file must be 10 MB or smaller. / ឯកសារ CV ត្រូវមានទំហំតូចជាង ឬស្មើ 10 MB។',
        };
      }

      const rawName = (msg.document.file_name ?? 'telegram-cv.pdf')
        .split(/[\\/]/)
        .pop()!
        .replace(/[^a-zA-Z0-9._-]+/g, '_')
        .slice(0, 120);
      fileName = rawName || 'telegram-cv.pdf';
      const extDot = fileName.lastIndexOf('.');
      const ext = extDot >= 0 ? fileName.slice(extDot).toLowerCase() : '';
      const rawMime = String(msg.document.mime_type ?? '')
        .split(';')[0]
        .trim()
        .toLowerCase();

      if (
        (rawMime && !ALLOWED_TELEGRAM_CV_MIME_TYPES.has(rawMime)) ||
        (!rawMime && !ALLOWED_TELEGRAM_CV_EXTENSIONS.has(ext))
      ) {
        return {
          ok: true,
          handled: 'CV_ATTACHMENT_RECEIVED',
          jobCode,
          code: 'UNSUPPORTED_CV_FORMAT',
          replyText:
            'Please send your CV as PDF, DOCX, DOC, PNG, JPEG, or WebP. / សូមផ្ញើ CV ជាឯកសារ PDF, DOCX, PNG ឬ JPEG។',
        };
      }

      telegramFileId = rawFileId;
      telegramFileUniqueId =
        typeof msg.document.file_unique_id === 'string' &&
        msg.document.file_unique_id.trim().length > 0
          ? msg.document.file_unique_id.trim().slice(0, 128)
          : null;
      mimeType = rawMime || 'application/pdf';
      fileSizeBytes = rawSize;
    } else {
      attachmentKind = 'PHOTO';
      const photos = (msg.photo ?? []).filter(
        (p) =>
          typeof p?.file_id === 'string' &&
          SAFE_TELEGRAM_FILE_ID_RE.test(p.file_id.trim()),
      );
      if (photos.length === 0) {
        return {
          ok: true,
          handled: 'CV_ATTACHMENT_RECEIVED',
          jobCode,
          code: 'INVALID_PHOTO_ATTACHMENT',
          replyText:
            'Could not read CV photo attachment. Please resend as a clear image or PDF. / មិនអាចអានរូបភាព CV បានទេ។',
        };
      }
      // Pick the highest-resolution photo size within the 10 MB cap
      const sorted = [...photos].sort(
        (a, b) =>
          (b.file_size ?? (b.width ?? 0) * (b.height ?? 0)) -
          (a.file_size ?? (a.width ?? 0) * (a.height ?? 0)),
      );
      const selected =
        sorted.find(
          (p) =>
            p.file_size === undefined || p.file_size <= MAX_TELEGRAM_CV_BYTES,
        ) ?? null;
      if (!selected?.file_id) {
        return {
          ok: true,
          handled: 'CV_ATTACHMENT_RECEIVED',
          jobCode,
          code: 'CV_FILE_TOO_LARGE',
          replyText:
            'CV photo exceeds 10 MB cap. / រូបភាព CV ធំជាង 10 MB។',
        };
      }

      telegramFileId = selected.file_id.trim();
      telegramFileUniqueId =
        typeof selected.file_unique_id === 'string' &&
        selected.file_unique_id.trim().length > 0
          ? selected.file_unique_id.trim().slice(0, 128)
          : null;
      fileName = `telegram-cv-${telegramFileUniqueId ?? telegramFileId.slice(0, 12)}.jpg`;
      mimeType = 'image/jpeg';
      fileSizeBytes =
        typeof selected.file_size === 'number' &&
        Number.isFinite(selected.file_size)
          ? Math.trunc(selected.file_size)
          : null;
    }

    const eventPayload: TelegramCvReceivedEvent = {
      eventType: INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT,
      updateId:
        typeof update.update_id === 'number' && Number.isFinite(update.update_id)
          ? Math.trunc(update.update_id)
          : null,
      chatId,
      senderUsername,
      senderDisplayName,
      jobCode,
      attachmentKind,
      telegramFileId,
      telegramFileUniqueId,
      fileName,
      mimeType,
      fileSizeBytes,
      caption,
      telegramApiHost: TELEGRAM_BOT_API_HOST,
      receivedAt: new Date().toISOString(),
    };

    this.eventEmitter?.emit(
      INTEGRATIONS_TELEGRAM_CV_RECEIVED_EVENT,
      eventPayload,
    );

    const jobSuffixEn = jobCode ? ` for ${jobCode}` : '';
    const jobSuffixKh = jobCode ? ` សម្រាប់តំណែង ${jobCode}` : '';
    return {
      ok: true,
      handled: 'CV_ATTACHMENT_RECEIVED',
      jobCode,
      fileId: telegramFileId,
      replyText: `Thank you! Your CV (${fileName}) has been received${jobSuffixEn} and queued for blind screening. / សូមអរគុណ! ឯកសារ CV របស់អ្នក (${fileName}) ត្រូវបានទទួល${jobSuffixKh} ហើយកំពុងត្រូវបានវាយតម្លៃ។`,
    };
  }

  private async handleStartLinkMessage(
    messageText: string,
    update: TelegramWebhookUpdateInput,
  ): Promise<TelegramWebhookHandledResult> {
    const match = START_LINK_COMMAND_RE.exec(messageText);
    const rawChatId = update.message?.chat?.id ?? update.message?.from?.id;
    if (!match || rawChatId === undefined || rawChatId === null) {
      return {
        ok: true,
        handled: 'START_LINK',
        linked: false,
        code: 'INVALID_START_PAYLOAD',
        replyText: 'Invalid link command. Please scan the QR code in NEXHR again. / ពាក្យបញ្ជាភ្ជាប់មិនត្រឹមត្រូវ។',
      };
    }
    if (typeof this.integrationsRepo.consumeUserTelegramLinkToken !== 'function') {
      throw new BadRequestException('Telegram self-link token consumption is not configured on repository.');
    }

    const rawUsername = update.message?.from?.username ?? update.message?.chat?.username ?? null;
    const outcome = await this.integrationsRepo.consumeUserTelegramLinkToken({
      tokenHash: sha256Hex(match[1]),
      now: new Date(),
      chatId: String(rawChatId).trim(),
      username: rawUsername ? rawUsername.trim().replace(/^@+/, '').slice(0, 64) : null,
    });

    if (outcome.status === 'LINKED') {
      return {
        ok: true,
        handled: 'START_LINK',
        linked: true,
        replyText:
          'Your Telegram is now connected to NEXHR! / បានភ្ជាប់ Telegram ជាមួយ NEXHR ដោយជោគជ័យ!',
      };
    }
    if (outcome.status === 'CHAT_ALREADY_LINKED') {
      return {
        ok: true,
        handled: 'START_LINK',
        linked: false,
        code: 'CHAT_ALREADY_LINKED',
        replyText:
          'This Telegram account is already linked to another NEXHR user. / គណនី Telegram នេះត្រូវបានភ្ជាប់ជាមួយអ្នកប្រើផ្សេងរួចហើយ។',
      };
    }
    return {
      ok: true,
      handled: 'START_LINK',
      linked: false,
      code: 'LINK_TOKEN_EXPIRED',
      replyText:
        'This QR link has expired or was already used. Please scan a new QR code in NEXHR. / តំណ QR ផុតកំណត់ ឬត្រូវបានប្រើរួច។',
    };
  }

  private async handleApprovalCallback(
    callbackData: string,
    update: TelegramWebhookUpdateInput,
  ): Promise<TelegramWebhookHandledResult> {
    const match = CALLBACK_APPROVE_RE.exec(callbackData);
    const rawChatId = update.callback_query?.message?.chat?.id ?? update.callback_query?.from?.id;
    if (!match || rawChatId === undefined || rawChatId === null) {
      return {
        ok: true,
        handled: 'APPROVAL_CALLBACK',
        approved: false,
        code: 'INVALID_CALLBACK_DATA',
        callbackAnswer: 'Invalid approval action. Open NEXHR Web to continue. / សកម្មភាពមិនត្រឹមត្រូវ។',
      };
    }

    let payload: SignedTelegramApprovalTokenPayload;
    try {
      payload = verifySignedTelegramApprovalToken(match[2]);
    } catch {
      return {
        ok: true,
        handled: 'APPROVAL_CALLBACK',
        approved: false,
        code: 'INVALID_OR_EXPIRED_TOKEN',
        callbackAnswer: 'Approval button expired or invalid. Open NEXHR Web to review. / ប៊ូតុងអនុម័តផុតកំណត់ ឬមិនត្រឹមត្រូវ។',
      };
    }

    const chatId = String(rawChatId).trim();
    const linkedUser =
      typeof this.integrationsRepo.findUserByTelegramChatId === 'function'
        ? await this.integrationsRepo.findUserByTelegramChatId(chatId)
        : null;

    if (
      !linkedUser ||
      linkedUser.status !== 'ACTIVE' ||
      linkedUser.telegramChatId !== chatId ||
      linkedUser.userId.trim().toLowerCase() !== payload.approverUserId.trim().toLowerCase()
    ) {
      return {
        ok: true,
        handled: 'APPROVAL_CALLBACK',
        approved: false,
        code: 'TELEGRAM_CHAT_MISMATCH',
        callbackAnswer: 'Unauthorized Telegram account for this approval. / គណនី Telegram នេះមិនមានសិទ្ធិអនុម័តសំណើនេះទេ។',
      };
    }

    const candidateTenantIds = payload.tenantId
      ? linkedUser.activeTenantIds.filter((t) => t.toLowerCase() === payload.tenantId!.toLowerCase())
      : linkedUser.activeTenantIds;

    const workflow =
      typeof this.integrationsRepo.findWorkflowTenantForTelegramCallback === 'function'
        ? await this.integrationsRepo.findWorkflowTenantForTelegramCallback(payload.workflowId, candidateTenantIds)
        : null;

    if (!workflow) {
      return {
        ok: true,
        handled: 'APPROVAL_CALLBACK',
        approved: false,
        code: 'WORKFLOW_NOT_FOUND',
        callbackAnswer: 'Request not found or already closed. / រកមិនឃើញសំណើ ឬត្រូវបានបិទរួចហើយ។',
      };
    }

    const resolvedActionKey = workflow.actionKey ?? payload.actionKey ?? null;
    const actionNode = resolvedActionKey ? getActionNode(resolvedActionKey) : undefined;
    const isHighRiskOrDisallowed =
      !workflow.allowTelegramTap ||
      workflow.requireStepUpMfa ||
      actionNode?.approval.floor?.allowTelegramTap === false ||
      actionNode?.approval.floor?.stepUpMfa === true ||
      actionNode?.sensitivity === 'Sensitive';

    if (isHighRiskOrDisallowed) {
      return {
        ok: true,
        handled: 'APPROVAL_CALLBACK',
        approved: false,
        workflowId: workflow.workflowId,
        code: 'TELEGRAM_HIGH_RISK_FORBIDDEN',
        callbackAnswer: 'High-security approval requires NEXHR Web & MFA. / សំណើសុវត្ថិភាពខ្ពស់ត្រូវអនុម័តតាម NEXHR Web។',
      };
    }

    if (!this.approvalEngine) {
      throw new BadRequestException('ApprovalEngineService is not available to execute Telegram approval decision.');
    }

    const decided = await this.approvalEngine.decideWorkflow({
      tenantId: workflow.tenantId,
      workflowId: workflow.workflowId,
      actorUserId: linkedUser.userId,
      decision: 'APPROVED',
      expectedTargetVersion: payload.targetVersion,
      channel: 'TELEGRAM',
    });

    return {
      ok: true,
      handled: 'APPROVAL_CALLBACK',
      approved: true,
      workflowId: decided.workflowId,
      decision: decided.decision,
      callbackAnswer: 'Approved! / បានអនុម័តដោយជោគជ័យ!',
      summary: sanitizeTelegramApprovalSummary(decided.executionSummary ?? {}, actionNode),
    };
  }
}
