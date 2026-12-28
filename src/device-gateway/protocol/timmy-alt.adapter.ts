import {
  assertOutboundCommandAllowed,
  formatDeviceClock,
  isValidEnrollId,
  MAX_SENDLOG_PARSE_LIMIT,
  parseBooleanResult,
  parseIntOrUndefined,
  readStringCaseInsensitive,
  type AdapterCapabilities,
  type IDeviceProtocolAdapter,
  type NormalizedInboundFrame,
  type NormalizedPunchRecord,
  type OutboundDeleteUserCommand,
  type OutboundDeviceCommand,
  type OutboundSetUserInfoCommand,
} from './device-protocol.interface';

/**
 * Alternate Timmy firmware field-casing/envelope normalizer:
 * accepts snake_case/PascalCase variants (`Cmd`, `SN`, `records`, `enroll_id`, `timestamp`, `verify_mode`, `in_out`).
 */
export class TimmyAltAdapter implements IDeviceProtocolAdapter {
  readonly profile = 'TIMMY_ALT' as const;
  readonly capabilities: AdapterCapabilities = Object.freeze({
    profile: 'TIMMY_ALT',
    family: 'TIMMY_AIFACE',
    supportsFacePush: true,
    supportsBatchSendLog: true,
    maxEnrollDigits: 9,
  });

  parseInbound(payload: Record<string, unknown>): NormalizedInboundFrame {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { kind: 'unknown', raw: {} };
    }
    const cmd = readStringCaseInsensitive(payload, ['cmd', 'Cmd', 'command'])?.toLowerCase();
    const ret = readStringCaseInsensitive(payload, ['ret', 'Ret', 'response'])?.toLowerCase();
    const sn =
      readStringCaseInsensitive(payload, ['sn', 'SN', 'serial_number', 'serialNumber']) ?? '';

    if (cmd === 'reg' || cmd === 'register') {
      return {
        kind: 'reg',
        serialNumber: sn,
        modelName: readStringCaseInsensitive(payload, ['model_name', 'modelName', 'model']),
        firmwareVersion: readStringCaseInsensitive(payload, ['firmware_version', 'firmware']),
        raw: payload,
      };
    }

    if (cmd === 'sendlog' || cmd === 'send_log') {
      const candidate =
        payload.records ?? payload.Records ?? payload.record ?? payload.Record;
      const rawRecords = Array.isArray(candidate)
        ? candidate
        : candidate && typeof candidate === 'object'
          ? [candidate]
          : [];
      const records: NormalizedPunchRecord[] = [];
      const limit = Math.min(rawRecords.length, MAX_SENDLOG_PARSE_LIMIT);

      for (let i = 0; i < limit; i += 1) {
        const item = rawRecords[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const enrollId = parseIntOrUndefined(
          rec.enroll_id ?? rec.enrollId ?? rec.enrollid ?? rec.EnrollId,
        );
        const deviceTime = readStringCaseInsensitive(rec, [
          'timestamp',
          'time',
          'Timestamp',
          'Time',
        ]);
        if (
          !isValidEnrollId(enrollId, this.capabilities.maxEnrollDigits) ||
          !deviceTime
        ) {
          continue;
        }
        records.push({
          enrollId,
          deviceTime,
          verifyMode: parseIntOrUndefined(rec.verify_mode ?? rec.verifyMode ?? rec.mode),
          inoutFlag: parseIntOrUndefined(rec.in_out ?? rec.inoutFlag ?? rec.inout),
          logIndex: parseIntOrUndefined(
            rec.log_index ?? rec.logIndex ?? payload.log_index ?? payload.logindex,
          ),
          raw: rec,
        });
      }

      return {
        kind: 'sendlog',
        serialNumber: sn,
        count: parseIntOrUndefined(payload.count ?? payload.Count) ?? records.length,
        logIndex: parseIntOrUndefined(payload.log_index ?? payload.logindex),
        records,
        raw: payload,
      };
    }

    if (ret === 'setuserinfo' || ret === 'deleteuser') {
      return {
        kind: 'command_ack',
        cmd: ret,
        serialNumber: sn || undefined,
        result: parseBooleanResult(
          payload.result ?? payload.Result ?? payload.ok,
        ),
        enrollId: parseIntOrUndefined(payload.enroll_id ?? payload.enrollid),
        reason: readStringCaseInsensitive(payload, ['reason', 'error', 'message']),
        raw: payload,
      };
    }

    return { kind: 'unknown', raw: payload };
  }

  buildRegAck(_serialNumber: string, now: Date = new Date()): Record<string, unknown> {
    return {
      ret: 'reg',
      result: true,
      cloudtime: formatDeviceClock(now),
      nosenduser: true,
    };
  }

  buildSendLogAck(
    count: number,
    logIndex?: number,
    now: Date = new Date(),
  ): Record<string, unknown> {
    return {
      ret: 'sendlog',
      result: true,
      count,
      ...(logIndex !== undefined ? { logindex: logIndex } : {}),
      cloudtime: formatDeviceClock(now),
    };
  }

  encodeOutboundCommand(command: OutboundDeviceCommand): Record<string, unknown> {
    const safeCmd = assertOutboundCommandAllowed(command.cmd);
    if (safeCmd === 'setuserinfo') {
      const setCmd = command as OutboundSetUserInfoCommand;
      return {
        cmd: 'setuserinfo',
        enrollid: setCmd.enrollId,
        name: setCmd.name,
        backupnum: setCmd.backupNum ?? 50,
        admin: setCmd.admin ?? 0,
        ...(setCmd.record !== undefined ? { record: setCmd.record } : {}),
      };
    }
    if (safeCmd === 'deleteuser') {
      const delCmd = command as OutboundDeleteUserCommand;
      return {
        cmd: 'deleteuser',
        enrollid: delCmd.enrollId,
        backupnum: delCmd.backupNum ?? 12,
      };
    }
    return {
      ...command,
      cmd: safeCmd,
    };
  }
}
