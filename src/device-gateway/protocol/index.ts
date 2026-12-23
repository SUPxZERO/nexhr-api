import type {
  DeviceProtocolProfile,
  IDeviceProtocolAdapter,
} from './device-protocol.interface';
import { TimmyAltAdapter } from './timmy-alt.adapter';
import { TimmyV1Adapter } from './timmy-v1.adapter';
import { Tm20Adapter } from './tm20.adapter';

export * from './device-protocol.interface';
export * from './timmy-v1.adapter';
export * from './timmy-alt.adapter';
export * from './tm20.adapter';

const ADAPTER_INSTANCES: Readonly<Record<DeviceProtocolProfile, IDeviceProtocolAdapter>> =
  Object.freeze({
    TIMMY_V1: new TimmyV1Adapter(),
    TIMMY_ALT: new TimmyAltAdapter(),
    TM20: new Tm20Adapter(),
  });

export function getDeviceProtocolAdapter(
  profile?: string | null,
): IDeviceProtocolAdapter {
  const normalized = (profile ?? 'TIMMY_V1').trim().toUpperCase();
  if (normalized === 'TIMMY_ALT') return ADAPTER_INSTANCES.TIMMY_ALT;
  if (normalized === 'TM20') return ADAPTER_INSTANCES.TM20;
  return ADAPTER_INSTANCES.TIMMY_V1;
}
