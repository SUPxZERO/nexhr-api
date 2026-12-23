import { Injectable } from '@nestjs/common';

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
  buildScheduledReportEnvelope(
    input: Omit<ScheduledReportPayload, 'asOfTime'>,
    now: Date = new Date(),
  ): ScheduledReportPayload {
    const hh = String(now.getUTCHours()).padStart(2, '0');
    const mm = String(now.getUTCMinutes()).padStart(2, '0');
    return {
      ...input,
      asOfTime: `${hh}:${mm} UTC`,
    };
  }

  resolveSupergroupMigration(
    chatId: string,
    migrateToChatId?: string | number | null,
  ): TelegramMigrationResult {
    if (migrateToChatId === undefined || migrateToChatId === null) {
      return { oldChatId: chatId, newChatId: chatId, migrated: false };
    }
    const normalizedNewId = String(migrateToChatId).trim();
    if (!normalizedNewId || normalizedNewId === chatId) {
      return { oldChatId: chatId, newChatId: chatId, migrated: false };
    }
    return {
      oldChatId: chatId,
      newChatId: normalizedNewId,
      migrated: true,
    };
  }

  assertTenantBotIsolation(
    expectedTenantId: string,
    messageTenantId: string,
  ): boolean {
    return expectedTenantId === messageTenantId;
  }
}
