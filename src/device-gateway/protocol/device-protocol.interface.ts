import { assertNoPrototypePollution } from '../../common/utils/prototype-pollution.util';

export type DeviceProtocolProfile = 'TIMMY_V1' | 'TIMMY_ALT' | 'TM20';

/**
 * Hard factory-wipe command blocklist.
 * These commands MUST NEVER be emitted by nexhr-device-gateway.
 */
export const BLOCKED_FACTORY_WIPE_COMMANDS = Object.freeze([
  'cleanlog',
  'initsys',
  'clearadmin',
  'cleanuser',
  'reboot',
] as const);

/**
 * Strict outbound command allowlist aligned with Prisma `DeviceCommandType`.
 * Any command outside this allowlist is rejected fail-closed.
 */
export const ALLOWED_OUTBOUND_COMMANDS = Object.freeze([
  'setuserinfo',
  'getuserinfo',
  'getuserlist',
  'deleteuser',
  'getnewlog',
  'getalllog',
  'settime',
] as const);

export type AllowedOutboundCommandName =
  (typeof ALLOWED_OUTBOUND_COMMANDS)[number];

const BLOCKED_COMMAND_SET = new Set<string>(BLOCKED_FACTORY_WIPE_COMMANDS);
const DESTRUCTIVE_COMMAND_PATTERN = /(wipe|reset|init|clean|format|reboot)/i;

const OUTBOUND_COMMAND_ALIASES: Readonly<
  Record<string, AllowedOutboundCommandName>
> = Object.freeze({
  setuserinfo: 'setuserinfo',
  set_user_info: 'setuserinfo',
  getuserinfo: 'getuserinfo',
  get_user_info: 'getuserinfo',
  getuserlist: 'getuserlist',
  get_user_list: 'getuserlist',
  deleteuser: 'deleteuser',
  delete_user: 'deleteuser',
  getnewlog: 'getnewlog',
  get_new_log: 'getnewlog',
  getalllog: 'getalllog',
  get_all_log: 'getalllog',
  settime: 'settime',
  set_time: 'settime',
});

export function normalizeAllowedCommandName(
  raw: string | undefined,
): AllowedOutboundCommandName | undefined {
  if (!raw) return undefined;
  const normalized = raw.trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(OUTBOUND_COMMAND_ALIASES, normalized)) {
    return undefined;
  }
  return OUTBOUND_COMMAND_ALIASES[normalized];
}

export function assertOutboundCommandAllowed(
  cmd: string,
): AllowedOutboundCommandName {
  const normalized = cmd.trim().toLowerCase();
  if (!normalized) {
    throw new Error('Outbound device command must not be empty');
  }
  if (
    BLOCKED_COMMAND_SET.has(normalized) ||
    DESTRUCTIVE_COMMAND_PATTERN.test(normalized)
  ) {
    throw new Error(
      `Factory-wipe command "${normalized}" is permanently blocked by gateway safety policy`,
    );
  }
  const canonical = normalizeAllowedCommandName(normalized);
  if (!canonical) {
    throw new Error(
      `Outbound device command "${normalized}" is not in the gateway command allowlist`,
    );
  }
  return canonical;
}

export function sanitizeProtocolString(
  value: string | undefined,
  maxLength = 64,
): string | undefined {
  if (!value) return undefined;
  let cleaned = '';
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0x20 && code !== 0x7f) {
      cleaned += value[i];
    }
  }
  const trimmed = cleaned.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed.slice(0, maxLength);
}

export interface NormalizedRegFrame {
  kind: 'reg';
  serialNumber: string;
  modelName?: string;
  firmwareVersion?: string;
  raw: Record<string, unknown>;
}

export interface NormalizedPunchRecord {
  enrollId: number;
  deviceTime: string;
  verifyMode?: number;
  inoutFlag?: number;
  logIndex?: number;
  raw: Record<string, unknown>;
}

export interface NormalizedSendLogFrame {
  kind: 'sendlog';
  serialNumber: string;
  count: number;
  rawRecordCount: number;
  logIndex?: number;
  records: NormalizedPunchRecord[];
  raw: Record<string, unknown>;
}

export interface NormalizedCommandAckFrame {
  kind: 'command_ack';
  cmd: AllowedOutboundCommandName;
  serialNumber?: string;
  result: boolean;
  enrollId?: number;
  reason?: string;
  raw: Record<string, unknown>;
}

export interface NormalizedUnknownFrame {
  kind: 'unknown';
  raw: Record<string, unknown>;
}

export type NormalizedInboundFrame =
  | NormalizedRegFrame
  | NormalizedSendLogFrame
  | NormalizedCommandAckFrame
  | NormalizedUnknownFrame;

export interface OutboundSetUserInfoCommand {
  cmd: 'setuserinfo';
  enrollId: number;
  name: string;
  backupNum?: number;
  admin?: number;
  record?: string;
}

export interface OutboundGetUserInfoCommand {
  cmd: 'getuserinfo';
  enrollId: number;
  backupNum?: number;
}

export interface OutboundGetUserListCommand {
  cmd: 'getuserlist';
  stn?: boolean;
}

export interface OutboundDeleteUserCommand {
  cmd: 'deleteuser';
  enrollId: number;
  backupNum?: number;
}

export interface OutboundGetNewLogCommand {
  cmd: 'getnewlog';
  stn?: boolean;
}

export interface OutboundGetAllLogCommand {
  cmd: 'getalllog';
  stn?: boolean;
  from?: string;
  to?: string;
}

export interface OutboundSetTimeCommand {
  cmd: 'settime';
  cloudTime?: string;
}

export interface OutboundRawCommand {
  cmd: string;
  [key: string]: unknown;
}

export type OutboundDeviceCommand =
  | OutboundSetUserInfoCommand
  | OutboundGetUserInfoCommand
  | OutboundGetUserListCommand
  | OutboundDeleteUserCommand
  | OutboundGetNewLogCommand
  | OutboundGetAllLogCommand
  | OutboundSetTimeCommand
  | OutboundRawCommand;

export interface AdapterCapabilities {
  readonly profile: DeviceProtocolProfile;
  readonly family: 'TIMMY_AIFACE' | 'TIMMY_TM20';
  readonly supportsFacePush: boolean;
  readonly supportsBatchSendLog: boolean;
  readonly maxEnrollDigits: number;
}

export interface IDeviceProtocolAdapter {
  readonly profile: DeviceProtocolProfile;
  readonly capabilities: AdapterCapabilities;
  parseInbound(payload: Record<string, unknown>): NormalizedInboundFrame;
  buildRegAck(serialNumber: string, now?: Date): Record<string, unknown>;
  buildSendLogAck(
    count: number,
    logIndex?: number,
    now?: Date,
  ): Record<string, unknown>;
  encodeOutboundCommand(command: OutboundDeviceCommand): Record<string, unknown>;
}

export function formatDeviceClock(date: Date = new Date()): string {
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${safeDate.getUTCFullYear()}-${pad(safeDate.getUTCMonth() + 1)}-${pad(safeDate.getUTCDate())} ${pad(safeDate.getUTCHours())}:${pad(safeDate.getUTCMinutes())}:${pad(safeDate.getUTCSeconds())}`;
}

export const MAX_SENDLOG_PARSE_LIMIT = 201;
const MIN_DEVICE_EPOCH_MS = Date.UTC(2020, 0, 1, 0, 0, 0);
const MAX_FUTURE_SKEW_MS = 24 * 60 * 60 * 1000;
const STRICT_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|[+-]\d{2}:\d{2})?)?$/;
const MAX_USER_NAME_LENGTH = 128;
const MAX_TEMPLATE_RECORD_LENGTH = 200 * 1024;

/**
 * Strictly parses a device timestamp string, rejecting impossible calendar dates
 * (e.g. 2026-02-31), NaN, pre-2020 timestamps, and dates >24h in the future.
 */
export function parseSafeDeviceTimestamp(
  raw: string,
  now: Date = new Date(),
): Date | null {
  const trimmed = raw.trim();
  const match = STRICT_DATETIME_RE.exec(trimmed);
  if (!match) return null;

  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const hour = match[4] !== undefined ? Number.parseInt(match[4], 10) : 0;
  const minute = match[5] !== undefined ? Number.parseInt(match[5], 10) : 0;
  const second = match[6] !== undefined ? Number.parseInt(match[6], 10) : 0;

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null;
  }

  // Verify calendar date does not roll over (e.g. Feb 31 -> Mar 3)
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null;
  }

  const normalizedIso = match[4]
    ? match[7]
      ? trimmed.replace(' ', 'T')
      : `${trimmed.replace(' ', 'T')}Z`
    : `${trimmed}T00:00:00Z`;
  const parsed = new Date(normalizedIso);
  const ms = parsed.getTime();
  if (Number.isNaN(ms)) return null;
  if (ms < MIN_DEVICE_EPOCH_MS) return null;
  if (ms > now.getTime() + MAX_FUTURE_SKEW_MS) return null;
  return parsed;
}

export function isValidEnrollId(
  enrollId: number | undefined,
  maxDigits = 9,
): enrollId is number {
  if (enrollId === undefined || !Number.isInteger(enrollId) || enrollId <= 0) {
    return false;
  }
  const maxVal = 10 ** maxDigits - 1;
  return enrollId <= maxVal;
}

export function parseBooleanResult(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    return lower === 'true' || lower === '1' || lower === 'ok';
  }
  return false;
}

export function parseIntOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Number.isInteger(value) ? value : undefined;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^-?\d+$/.test(trimmed)) {
      const parsed = Number.parseInt(trimmed, 10);
      if (Number.isSafeInteger(parsed)) return parsed;
    }
  }
  return undefined;
}

export function parseNonNegativeIntOrUndefined(
  value: unknown,
): number | undefined {
  const parsed = parseIntOrUndefined(value);
  if (parsed === undefined || parsed < 0) return undefined;
  return parsed;
}

export function readStringCaseInsensitive(
  obj: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
    const val = obj[key];
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  }
  const lowerEntries = new Map(
    Object.entries(obj).map(([k, v]) => [k.toLowerCase(), v]),
  );
  for (const key of keys) {
    const val = lowerEntries.get(key.toLowerCase());
    if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  }
  return undefined;
}

/**
 * Encodes an outbound command strictly against the 7-command allowlist and
 * device adapter capabilities (blocking factory wipes, invalid enrollIds,
 * prototype-pollution keys, arbitrary property smuggling, and TM20 face pushes).
 */
export function encodeSafeStandardOutboundCommand(
  command: OutboundDeviceCommand,
  capabilities: AdapterCapabilities,
): Record<string, unknown> {
  assertNoPrototypePollution(command, 'outbound_command');
  const safeCmd = assertOutboundCommandAllowed(command.cmd);

  if (safeCmd === 'setuserinfo') {
    const setCmd = command as OutboundSetUserInfoCommand;
    if (!isValidEnrollId(setCmd.enrollId, capabilities.maxEnrollDigits)) {
      throw new Error(
        `Invalid enrollId "${String(setCmd.enrollId)}" for profile ${capabilities.profile} (max ${capabilities.maxEnrollDigits} digits)`,
      );
    }
    const defaultBackupNum = capabilities.supportsFacePush ? 50 : 0;
    const backupNum =
      setCmd.backupNum !== undefined ? setCmd.backupNum : defaultBackupNum;
    if (!Number.isInteger(backupNum) || backupNum < 0 || backupNum > 99) {
      throw new Error(`Invalid backupNum "${String(backupNum)}"`);
    }
    if (!capabilities.supportsFacePush && backupNum === 50) {
      throw new Error(
        `Profile "${capabilities.profile}" does not support face template push (backupNum=50)`,
      );
    }
    const admin = setCmd.admin !== undefined ? setCmd.admin : 0;
    if (!Number.isInteger(admin) || (admin !== 0 && admin !== 1)) {
      throw new Error(`Invalid admin flag "${String(admin)}"`);
    }
    const cleanName =
      sanitizeProtocolString(setCmd.name, MAX_USER_NAME_LENGTH) ?? '';
    let recordField: { record?: string } = {};
    if (setCmd.record !== undefined) {
      if (
        typeof setCmd.record !== 'string' ||
        setCmd.record.length > MAX_TEMPLATE_RECORD_LENGTH
      ) {
        throw new Error('Invalid biometric template record payload');
      }
      recordField = { record: setCmd.record };
    }
    return {
      cmd: 'setuserinfo',
      enrollid: setCmd.enrollId,
      name: cleanName,
      backupnum: backupNum,
      admin,
      ...recordField,
    };
  }

  if (safeCmd === 'deleteuser') {
    const delCmd = command as OutboundDeleteUserCommand;
    if (!isValidEnrollId(delCmd.enrollId, capabilities.maxEnrollDigits)) {
      throw new Error(
        `Invalid enrollId "${String(delCmd.enrollId)}" for profile ${capabilities.profile} (max ${capabilities.maxEnrollDigits} digits)`,
      );
    }
    const backupNum = delCmd.backupNum !== undefined ? delCmd.backupNum : 12;
    if (!Number.isInteger(backupNum) || backupNum < 0 || backupNum > 99) {
      throw new Error(`Invalid backupNum "${String(backupNum)}"`);
    }
    return {
      cmd: 'deleteuser',
      enrollid: delCmd.enrollId,
      backupnum: backupNum,
    };
  }

  if (safeCmd === 'getuserinfo') {
    const getCmd = command as OutboundGetUserInfoCommand;
    if (!isValidEnrollId(getCmd.enrollId, capabilities.maxEnrollDigits)) {
      throw new Error(
        `Invalid enrollId "${String(getCmd.enrollId)}" for profile ${capabilities.profile} (max ${capabilities.maxEnrollDigits} digits)`,
      );
    }
    const defaultBackupNum = capabilities.supportsFacePush ? 50 : 0;
    const backupNum =
      getCmd.backupNum !== undefined ? getCmd.backupNum : defaultBackupNum;
    if (!Number.isInteger(backupNum) || backupNum < 0 || backupNum > 99) {
      throw new Error(`Invalid backupNum "${String(backupNum)}"`);
    }
    if (!capabilities.supportsFacePush && backupNum === 50) {
      throw new Error(
        `Profile "${capabilities.profile}" does not support face template pull (backupNum=50)`,
      );
    }
    return {
      cmd: 'getuserinfo',
      enrollid: getCmd.enrollId,
      backupnum: backupNum,
    };
  }

  if (safeCmd === 'getuserlist') {
    const listCmd = command as OutboundGetUserListCommand;
    return {
      cmd: 'getuserlist',
      stn: typeof listCmd.stn === 'boolean' ? listCmd.stn : true,
    };
  }

  if (safeCmd === 'getnewlog') {
    const logCmd = command as OutboundGetNewLogCommand;
    return {
      cmd: 'getnewlog',
      stn: typeof logCmd.stn === 'boolean' ? logCmd.stn : true,
    };
  }

  if (safeCmd === 'getalllog') {
    const allCmd = command as OutboundGetAllLogCommand;
    const from =
      typeof allCmd.from === 'string'
        ? sanitizeProtocolString(allCmd.from, 32)
        : undefined;
    const to =
      typeof allCmd.to === 'string'
        ? sanitizeProtocolString(allCmd.to, 32)
        : undefined;
    return {
      cmd: 'getalllog',
      stn: typeof allCmd.stn === 'boolean' ? allCmd.stn : true,
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
    };
  }

  // safeCmd === 'settime'
  const timeCmd = command as OutboundSetTimeCommand;
  const cleanCloudTime =
    typeof timeCmd.cloudTime === 'string'
      ? sanitizeProtocolString(timeCmd.cloudTime, 32)
      : undefined;
  return {
    cmd: 'settime',
    cloudtime: cleanCloudTime ?? formatDeviceClock(new Date()),
  };
}
