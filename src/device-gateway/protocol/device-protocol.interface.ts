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
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

export function parseIntOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number.parseInt(value.trim(), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function readStringCaseInsensitive(
  obj: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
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
