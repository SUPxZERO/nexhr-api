import { TimmyV1Adapter } from './timmy-v1.adapter';
import {
  isValidEnrollId,
  type AdapterCapabilities,
  type IDeviceProtocolAdapter,
  type NormalizedInboundFrame,
  type OutboundDeviceCommand,
} from './device-protocol.interface';

/**
 * Extensible TM20 adapter sharing Timmy WS JSON framing with TM20 capability metadata.
 */
export class Tm20Adapter implements IDeviceProtocolAdapter {
  private readonly delegate = new TimmyV1Adapter();

  readonly profile = 'TM20' as const;
  readonly capabilities: AdapterCapabilities = Object.freeze({
    profile: 'TM20',
    family: 'TIMMY_TM20',
    supportsFacePush: false,
    supportsBatchSendLog: true,
    maxEnrollDigits: 8,
  });

  parseInbound(payload: Record<string, unknown>): NormalizedInboundFrame {
    const parsed = this.delegate.parseInbound(payload);
    if (parsed.kind === 'sendlog') {
      return {
        ...parsed,
        records: parsed.records.filter((rec) =>
          isValidEnrollId(rec.enrollId, this.capabilities.maxEnrollDigits),
        ),
      };
    }
    return parsed;
  }

  buildRegAck(serialNumber: string, now: Date = new Date()): Record<string, unknown> {
    return {
      ...this.delegate.buildRegAck(serialNumber, now),
      protocol: this.profile,
      maxEnrollDigits: this.capabilities.maxEnrollDigits,
    };
  }

  buildSendLogAck(
    count: number,
    logIndex?: number,
    now: Date = new Date(),
  ): Record<string, unknown> {
    return this.delegate.buildSendLogAck(count, logIndex, now);
  }

  encodeOutboundCommand(command: OutboundDeviceCommand): Record<string, unknown> {
    return this.delegate.encodeOutboundCommand(command);
  }
}
