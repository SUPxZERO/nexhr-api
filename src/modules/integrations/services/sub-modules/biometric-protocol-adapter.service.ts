import { ForbiddenException, Injectable } from '@nestjs/common';

export type TimmyFieldMapProfileName = 'TIMMY_V1' | 'TIMMY_ALT';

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

export interface TimmyFieldMapProfile {
  readonly profile: TimmyFieldMapProfileName;
  readonly transport: 'WEBSOCKET_JSON';
  readonly defaultPort: 7788;
  readonly bindAddress: '10.8.0.1';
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
    transport: 'WEBSOCKET_JSON',
    defaultPort: 7788,
    bindAddress: '10.8.0.1',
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
    transport: 'WEBSOCKET_JSON',
    defaultPort: 7788,
    bindAddress: '10.8.0.1',
    enrollIdField: 'enroll_id',
    recordField: 'records',
    timestampField: 'timestamp',
    modeField: 'verify_mode',
    backupNumFace: 50,
    backupNumDeleteAll: 12,
    serialField: 'sn',
  }),
});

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

  getProfile(
    profileName: string | null | undefined,
  ): TimmyFieldMapProfile {
    if (profileName === 'TIMMY_ALT') {
      return TIMMY_FIELD_MAP_PROFILES.TIMMY_ALT;
    }
    return TIMMY_FIELD_MAP_PROFILES.TIMMY_V1;
  }

  checkCommandSafety(command: string): CommandSafetyCheckResult {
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

  buildSafeCommandEnvelope(envelope: TimmyCommandEnvelope): TimmyCommandEnvelope {
    this.assertCommandAllowed(envelope.cmd);
    return {
      ...envelope,
      cmd: envelope.cmd.trim().toLowerCase(),
    };
  }
}
