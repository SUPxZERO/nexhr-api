import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { timingSafeEqualStrings } from '../../../../core/crypto/field-encryption.service';
import type { DeviceCommandTypeValue } from '../../data-access/interfaces/integrations.repository.interface';

export type TimmyFieldMapProfileName = 'TIMMY_V1' | 'TIMMY_ALT' | 'TM20';
export type SupportedBiometricModel = 'TM-AI06F' | 'TM20';
export type BiometricTransportScheme = 'WSS_443' | 'WS_TCP_PROXY';

export const SERIAL_NUMBER_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
export const HW_FINGERPRINT_REGEX = /^[\x21-\x7e]{1,128}$/;
export const MAX_ENROLL_ID = 999_999_999;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Hard blocklist of destructive / factory-wipe Timmy AiFace JSON WebSocket commands.
 * These commands MUST NEVER be emitted by nexhr-api or nexhr-device-gateway.
 */
export const BLOCKED_FACTORY_WIPE_COMMANDS = Object.freeze([
  'initsys',
  'cleanadmin',
  'cleanuser',
  'cleanlog',
  'reboot',
] as const);

export type BlockedBiometricCommand =
  (typeof BLOCKED_FACTORY_WIPE_COMMANDS)[number];

export interface BiometricTransportEndpoint {
  readonly scheme: BiometricTransportScheme;
  readonly protocol: 'wss' | 'ws';
  readonly port: number;
  readonly description: string;
}

export const RULE_8_BIOMETRIC_TRANSPORTS: readonly BiometricTransportEndpoint[] =
  Object.freeze([
    Object.freeze({
      scheme: 'WSS_443',
      protocol: 'wss',
      port: 443,
      description:
        'Railway TLS edge WSS (:443) for firmware supporting TLS WebSocket',
    }),
    Object.freeze({
      scheme: 'WS_TCP_PROXY',
      protocol: 'ws',
      port: 7788,
      description:
        'Railway TCP Proxy plaintext ws:// for legacy firmware without TLS',
    }),
  ]);

export interface TimmyFieldMapProfile {
  readonly profile: TimmyFieldMapProfileName;
  readonly supportedModels: readonly SupportedBiometricModel[];
  readonly transport: 'WEBSOCKET_JSON';
  readonly transports: readonly BiometricTransportEndpoint[];
  readonly defaultPort: 443;
  readonly tcpProxyPort: 7788;
  readonly enrollIdField: 'enrollid' | 'enroll_id';
  readonly recordField: 'record' | 'records';
  readonly timestampField: 'time' | 'timestamp';
  readonly modeField: 'mode' | 'verify_mode';
  readonly backupNumFace: 50;
  readonly backupNumDeleteAll: 12;
  readonly serialField: 'sn';
}

export const TIMMY_FIELD_MAP_PROFILES: Readonly<
  Record<TimmyFieldMapProfileName, TimmyFieldMapProfile>
> = Object.freeze({
  TIMMY_V1: Object.freeze({
    profile: 'TIMMY_V1',
    supportedModels: Object.freeze(['TM-AI06F', 'TM20'] as const),
    transport: 'WEBSOCKET_JSON',
    transports: RULE_8_BIOMETRIC_TRANSPORTS,
    defaultPort: 443,
    tcpProxyPort: 7788,
    enrollIdField: 'enrollid',
    recordField: 'record',
    timestampField: 'time',
    modeField: 'mode',
    backupNumFace: 50,
    backupNumDeleteAll: 12,
    serialField: 'sn',
  }),
  TIMMY_ALT: Object.freeze({
    profile: 'TIMMY_ALT',
    supportedModels: Object.freeze(['TM-AI06F', 'TM20'] as const),
    transport: 'WEBSOCKET_JSON',
    transports: RULE_8_BIOMETRIC_TRANSPORTS,
    defaultPort: 443,
    tcpProxyPort: 7788,
    enrollIdField: 'enroll_id',
    recordField: 'records',
    timestampField: 'timestamp',
    modeField: 'verify_mode',
    backupNumFace: 50,
    backupNumDeleteAll: 12,
    serialField: 'sn',
  }),
  TM20: Object.freeze({
    profile: 'TM20',
    supportedModels: Object.freeze(['TM-AI06F', 'TM20'] as const),
    transport: 'WEBSOCKET_JSON',
    transports: RULE_8_BIOMETRIC_TRANSPORTS,
    defaultPort: 443,
    tcpProxyPort: 7788,
    enrollIdField: 'enrollid',
    recordField: 'record',
    timestampField: 'time',
    modeField: 'mode',
    backupNumFace: 50,
    backupNumDeleteAll: 12,
    serialField: 'sn',
  }),
});

const SAFE_COMMAND_TO_ENUM: ReadonlyMap<string, DeviceCommandTypeValue> =
  new Map<string, DeviceCommandTypeValue>([
    ['setuserinfo', 'SET_USER_INFO'],
    ['set_user_info', 'SET_USER_INFO'],
    ['getuserinfo', 'GET_USER_INFO'],
    ['get_user_info', 'GET_USER_INFO'],
    ['getuserlist', 'GET_USER_LIST'],
    ['get_user_list', 'GET_USER_LIST'],
    ['deleteuser', 'DELETE_USER'],
    ['delete_user', 'DELETE_USER'],
    ['getnewlog', 'GET_NEW_LOG'],
    ['get_new_log', 'GET_NEW_LOG'],
    ['getalllog', 'GET_ALL_LOG'],
    ['get_all_log', 'GET_ALL_LOG'],
    ['settime', 'SET_TIME'],
    ['set_time', 'SET_TIME'],
  ]);

export interface TimmyCommandEnvelope {
  cmd: string;
  sn: string;
  enrollid?: number;
  name?: string;
  backupnum?: number;
  record?: string;
}

export interface CommandSafetyCheckResult {
  command: string;
  allowed: boolean;
  reason?: string;
}

@Injectable()
export class BiometricProtocolAdapterService {
  private readonly blockedSet = new Set<string>(BLOCKED_FACTORY_WIPE_COMMANDS);

  getProfile(profileName: string | null | undefined): TimmyFieldMapProfile {
    const normalized = (profileName ?? 'TIMMY_V1').trim().toUpperCase();
    if (normalized === 'TIMMY_ALT') {
      return TIMMY_FIELD_MAP_PROFILES.TIMMY_ALT;
    }
    if (normalized === 'TM20') {
      return TIMMY_FIELD_MAP_PROFILES.TM20;
    }
    return TIMMY_FIELD_MAP_PROFILES.TIMMY_V1;
  }

  getSupportedTransports(): readonly BiometricTransportEndpoint[] {
    return RULE_8_BIOMETRIC_TRANSPORTS;
  }

  validateSerialNumber(raw: string): string {
    if (typeof raw !== 'string') {
      throw new BadRequestException(
        'Device serial number (sn) must be a string',
      );
    }
    const sn = raw.trim();
    if (
      !sn ||
      sn.length > 64 ||
      hasControlChars(sn) ||
      sn.includes('..') ||
      !SERIAL_NUMBER_REGEX.test(sn)
    ) {
      throw new BadRequestException(
        'Device serial number (sn) must be 1-64 alphanumeric/._:- characters without control characters or path traversal',
      );
    }
    return sn;
  }

  validateHwFingerprint(raw: string): string {
    if (typeof raw !== 'string') {
      throw new BadRequestException('hwFingerprint must be a string');
    }
    const fp = raw.trim();
    if (
      !fp ||
      fp.length > 128 ||
      hasControlChars(fp) ||
      !HW_FINGERPRINT_REGEX.test(fp)
    ) {
      throw new BadRequestException(
        'hwFingerprint must be 1-128 printable ASCII characters without spaces or control characters',
      );
    }
    return fp;
  }

  /**
   * Constant-time hardware fingerprint comparison (SHA-256 + timingSafeEqual).
   */
  verifyHwFingerprint(
    expected: string | null | undefined,
    provided: string | null | undefined,
  ): boolean {
    const exp = typeof expected === 'string' ? expected.trim() : '';
    const got = typeof provided === 'string' ? provided.trim() : '';
    if (!exp || !got) {
      return false;
    }
    return timingSafeEqualStrings(exp, got);
  }

  checkCommandSafety(command: string): CommandSafetyCheckResult {
    if (typeof command !== 'string') {
      return {
        command: '',
        allowed: false,
        reason: 'Command name must be a non-empty string',
      };
    }
    if (hasControlChars(command)) {
      return {
        command: command.trim(),
        allowed: false,
        reason: 'Command name must not contain control characters',
      };
    }
    const normalized = command.trim().toLowerCase();
    if (!normalized) {
      return {
        command,
        allowed: false,
        reason: 'Command name must not be empty',
      };
    }
    if (this.blockedSet.has(normalized)) {
      return {
        command: normalized,
        allowed: false,
        reason: `Command "${normalized}" is permanently blocked by factory-wipe safety policy`,
      };
    }
    if (
      /(wipe|reset|init|clean|format|reboot|factory|erase|destroy|clear|shutdown)/i.test(
        normalized,
      )
    ) {
      return {
        command: normalized,
        allowed: false,
        reason: `Command "${normalized}" matches destructive factory-wipe safety blocklist`,
      };
    }
    if (!SAFE_COMMAND_TO_ENUM.has(normalized)) {
      return {
        command: normalized,
        allowed: false,
        reason: `Command "${normalized}" is not in the whitelisted biometric command allowlist`,
      };
    }
    return {
      command: normalized,
      allowed: true,
    };
  }

  assertCommandAllowed(command: string): void {
    const result = this.checkCommandSafety(command);
    if (!result.allowed) {
      throw new ForbiddenException(
        result.reason ?? `Blocked biometric command: ${command}`,
      );
    }
  }

  resolveSafeDeviceCommandType(command: string): DeviceCommandTypeValue {
    this.assertCommandAllowed(command);
    const normalized = command.trim().toLowerCase();
    const mapped = SAFE_COMMAND_TO_ENUM.get(normalized);
    if (!mapped) {
      throw new ForbiddenException(
        `Command "${normalized}" is not in the whitelisted biometric command allowlist`,
      );
    }
    return mapped;
  }

  buildSafeCommandEnvelope(
    envelope: TimmyCommandEnvelope,
  ): TimmyCommandEnvelope {
    this.assertCommandAllowed(envelope.cmd);
    const sn = this.validateSerialNumber(envelope.sn);
    if (
      envelope.enrollid !== undefined &&
      (!Number.isInteger(envelope.enrollid) ||
        envelope.enrollid <= 0 ||
        envelope.enrollid > MAX_ENROLL_ID)
    ) {
      throw new BadRequestException(
        `enrollid must be an integer between 1 and ${MAX_ENROLL_ID}`,
      );
    }
    return {
      ...envelope,
      sn,
      cmd: envelope.cmd.trim().toLowerCase(),
    };
  }
}
