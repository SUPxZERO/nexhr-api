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
    assertNoPrototypePollution(payload, 'timmy_alt_frame');

    const cmd = readStringCaseInsensitive(payload, [
      'cmd',
      'Cmd',
      'command',
    ])?.toLowerCase();
    const ret = readStringCaseInsensitive(payload, [
      'ret',
      'Ret',
      'response',
    ])?.toLowerCase();
    const sn =
      readStringCaseInsensitive(payload, [
        'sn',
        'SN',
        'serial_number',
        'serialNumber',
      ]) ?? '';

    if (cmd === 'reg' || cmd === 'register') {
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
          (devinfo &&
            readStringCaseInsensitive(devinfo, [
              'model_name',
              'modelName',
              'modelname',
              'model',
            ])) ??
            readStringCaseInsensitive(payload, [
              'model_name',
              'modelName',
              'modelname',
              'model',
            ]),
          64,
        ),
        firmwareVersion: sanitizeProtocolString(
          (devinfo &&
            readStringCaseInsensitive(devinfo, [
              'firmware_version',
              'firmwareVersion',
              'firmware',
            ])) ??
            readStringCaseInsensitive(payload, [
              'firmware_version',
              'firmwareVersion',
              'firmware',
            ]),
          64,
        ),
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
          verifyMode: parseNonNegativeIntOrUndefined(
            rec.verify_mode ?? rec.verifyMode ?? rec.mode,
          ),
          inoutFlag: parseNonNegativeIntOrUndefined(
            rec.in_out ?? rec.inoutFlag ?? rec.inout,
          ),
          logIndex: parseNonNegativeIntOrUndefined(
            rec.log_index ?? rec.logIndex ?? payload.log_index ?? payload.logindex,
          ),
          raw: rec,
        });
      }

      return {
        kind: 'sendlog',
        serialNumber: sn,
        count:
          parseNonNegativeIntOrUndefined(payload.count ?? payload.Count) ??
          records.length,
        rawRecordCount: rawRecords.length,
        logIndex: parseNonNegativeIntOrUndefined(
          payload.log_index ?? payload.logindex,
        ),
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
        result: parseBooleanResult(
          payload.result ?? payload.Result ?? payload.ok,
        ),
        enrollId: parseIntOrUndefined(
          payload.enroll_id ?? payload.enrollId ?? payload.enrollid,
        ),
        reason: sanitizeProtocolString(
          readStringCaseInsensitive(payload, ['reason', 'error', 'message']),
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
