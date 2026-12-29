import { assertNoPrototypePollution } from '../../common/utils/prototype-pollution.util';
import {
  encodeSafeStandardOutboundCommand,
  formatDeviceClock,
  isValidEnrollId,
  MAX_SENDLOG_PARSE_LIMIT,
  normalizeAllowedCommandName,
  parseBooleanResult,
  parseIntOrUndefined,
  parseNonNegativeIntOrUndefined,
  readStringCaseInsensitive,
  sanitizeProtocolString,
  type AdapterCapabilities,
  type IDeviceProtocolAdapter,
  type NormalizedInboundFrame,
  type NormalizedPunchRecord,
  type OutboundDeviceCommand,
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
    assertNoPrototypePollution(payload, 'timmy_v1_frame');

    const cmd = readStringCaseInsensitive(payload, ['cmd'])?.toLowerCase();
    const ret = readStringCaseInsensitive(payload, ['ret'])?.toLowerCase();
    const sn = readStringCaseInsensitive(payload, ['sn']) ?? '';

    if (cmd === 'reg') {
      const devinfo =
        payload.devinfo &&
        typeof payload.devinfo === 'object' &&
        !Array.isArray(payload.devinfo)
          ? (payload.devinfo as Record<string, unknown>)
          : undefined;
      return {
        kind: 'reg',
        serialNumber: sn,
        modelName: sanitizeProtocolString(
          (devinfo && readStringCaseInsensitive(devinfo, ['modelname'])) ??
            readStringCaseInsensitive(payload, ['modelname']),
          64,
        ),
        firmwareVersion: sanitizeProtocolString(
          (devinfo && readStringCaseInsensitive(devinfo, ['firmware'])) ??
            readStringCaseInsensitive(payload, ['firmware']),
          64,
        ),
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
          verifyMode: parseNonNegativeIntOrUndefined(rec.mode),
          inoutFlag: parseNonNegativeIntOrUndefined(rec.inout),
          logIndex: parseNonNegativeIntOrUndefined(
            rec.event ?? payload.logindex,
          ),
          raw: rec,
        });
      }
      return {
        kind: 'sendlog',
        serialNumber: sn,
        count: parseNonNegativeIntOrUndefined(payload.count) ?? records.length,
        rawRecordCount: rawRecords.length,
        logIndex: parseNonNegativeIntOrUndefined(payload.logindex),
        records,
        raw: payload,
      };
    }

    const ackCmd = normalizeAllowedCommandName(ret);
    if (ackCmd) {
      return {
        kind: 'command_ack',
        cmd: ackCmd,
        serialNumber: sn || undefined,
        result: parseBooleanResult(payload.result),
        enrollId: parseIntOrUndefined(payload.enrollid),
        reason: sanitizeProtocolString(
          readStringCaseInsensitive(payload, ['reason']),
          500,
        ),
        raw: payload,
      };
    }

    return { kind: 'unknown', raw: payload };
  }

  buildRegAck(
    _serialNumber: string,
    now: Date = new Date(),
  ): Record<string, unknown> {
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

  encodeOutboundCommand(
    command: OutboundDeviceCommand,
  ): Record<string, unknown> {
    return encodeSafeStandardOutboundCommand(command, this.capabilities);
  }
}
