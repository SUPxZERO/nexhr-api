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

const BLOCKED_COMMAND_SET = new Set<string>(BLOCKED_FACTORY_WIPE_COMMANDS);

export function assertOutboundCommandAllowed(cmd: string): string {
  const normalized = cmd.trim().toLowerCase();
  if (!normalized) {
    throw new Error('Outbound device command must not be empty');
  }
  if (BLOCKED_COMMAND_SET.has(normalized)) {
    throw new Error(
      `Factory-wipe command "${normalized}" is permanently blocked by gateway safety policy`,
    );
  }
  return normalized;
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
  logIndex?: number;
  records: NormalizedPunchRecord[];
  raw: Record<string, unknown>;
}

export interface NormalizedCommandAckFrame {
  kind: 'command_ack';
  cmd: 'setuserinfo' | 'deleteuser';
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

export interface OutboundDeleteUserCommand {
  cmd: 'deleteuser';
  enrollId: number;
  backupNum?: number;
}

export interface OutboundRawCommand {
  cmd: string;
  [key: string]: unknown;
}

export type OutboundDeviceCommand =
  | OutboundSetUserInfoCommand
  | OutboundDeleteUserCommand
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
  buildSendLogAck(count: number, logIndex?: number, now?: Date): Record<string, unknown>;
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
