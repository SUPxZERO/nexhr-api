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

export class TimmyV1Adapter implements IDeviceProtocolAdapter {
  readonly profile = 'TIMMY_V1' as const;
  readonly capabilities: AdapterCapabilities = Object.freeze({
    profile: 'TIMMY_V1',
    family: 'TIMMY_AIFACE',
    supportsFacePush: true,
    supportsBatchSendLog: true,
    maxEnrollDigits: 9,
  });

  parseInbound(payload: Record<string, unknown>): NormalizedInboundFrame {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return { kind: 'unknown', raw: {} };
    }
    const cmd = readStringCaseInsensitive(payload, ['cmd'])?.toLowerCase();
    const ret = readStringCaseInsensitive(payload, ['ret'])?.toLowerCase();
    const sn = readStringCaseInsensitive(payload, ['sn']) ?? '';

    if (cmd === 'reg') {
      const devinfo =
        payload.devinfo && typeof payload.devinfo === 'object'
          ? (payload.devinfo as Record<string, unknown>)
          : undefined;
      return {
        kind: 'reg',
        serialNumber: sn,
        modelName:
          (devinfo && readStringCaseInsensitive(devinfo, ['modelname'])) ??
          readStringCaseInsensitive(payload, ['modelname']),
        firmwareVersion:
          (devinfo && readStringCaseInsensitive(devinfo, ['firmware'])) ??
          readStringCaseInsensitive(payload, ['firmware']),
        raw: payload,
      };
    }

    if (cmd === 'sendlog') {
      const rawRecords = Array.isArray(payload.record)
        ? payload.record
        : payload.record && typeof payload.record === 'object'
          ? [payload.record]
          : [];
      const records: NormalizedPunchRecord[] = [];
      const limit = Math.min(rawRecords.length, MAX_SENDLOG_PARSE_LIMIT);
      for (let i = 0; i < limit; i += 1) {
        const item = rawRecords[i];
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const enrollId = parseIntOrUndefined(rec.enrollid);
        const deviceTime = readStringCaseInsensitive(rec, ['time']);
        if (
          !isValidEnrollId(enrollId, this.capabilities.maxEnrollDigits) ||
          !deviceTime
        ) {
          continue;
        }
        records.push({
          enrollId,
          deviceTime,
          verifyMode: parseIntOrUndefined(rec.mode),
          inoutFlag: parseIntOrUndefined(rec.inout),
          logIndex: parseIntOrUndefined(rec.event ?? payload.logindex),
          raw: rec,
        });
      }
      return {
        kind: 'sendlog',
        serialNumber: sn,
        count: parseIntOrUndefined(payload.count) ?? records.length,
        logIndex: parseIntOrUndefined(payload.logindex),
        records,
        raw: payload,
      };
    }

    if (ret === 'setuserinfo' || ret === 'deleteuser') {
      return {
        kind: 'command_ack',
        cmd: ret,
        serialNumber: sn || undefined,
        result: parseBooleanResult(payload.result),
        enrollId: parseIntOrUndefined(payload.enrollid),
        reason: readStringCaseInsensitive(payload, ['reason']),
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
