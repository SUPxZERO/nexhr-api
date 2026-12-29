import type {
  DeviceProtocolProfile,
  OutboundDeviceCommand,
} from './protocol/device-protocol.interface';

export interface DeviceGatewayConfig {
  bindHost: string;
  port: number;
  pinnedDevices: ReadonlySet<string>;
  allowedIps: ReadonlySet<string>;
  trustedProxyCidrs?: ReadonlySet<string>;
  trustProxy?: boolean;
  maxPayloadBytes?: number;
  maxMessagesPerConnWindow?: number;
  maxMessagesPerIpWindow?: number;
  healthRateMaxPerIp?: number;
  quarantineOnFingerprintMismatch?: boolean;
  quarantineAfterFingerprintFailures?: number;
  shutdownDrainTimeoutMs?: number;
}

export interface ResolvedDeviceContext {
  tenantId: string;
  deviceId: string;
  serialNumber: string;
  fieldMapProfile: DeviceProtocolProfile;
  deviceStatus?: string | null;
  isActive?: boolean | null;
  hwFingerprint?: string | null;
  allowedCidrs?: string[] | null;
}

export interface SaveRawLogInput {
  tenantId: string;
  deviceId: string;
  deviceSn: string;
  enrollId: number;
  deviceTime: Date;
  verifyMode?: number | null;
  inoutFlag?: number | null;
  logIndex?: number | null;
  dedupKey: string;
  rawPayload: Record<string, unknown>;
  mapStatus: 'PENDING' | 'UNMAPPED_ENROLL_ID';
}

export interface SavedRawLogResult {
  rawLogId: string;
  duplicate: boolean;
  mapStatus?: string;
}

export interface PendingDeviceCommand {
  commandId: string;
  tenantId: string;
  deviceId: string;
  command: OutboundDeviceCommand;
}

export interface AttendanceIngestEnqueuePayload {
  tenantId: string;
  rawLogId: string;
  deviceId: string;
  deviceSn: string;
  enrollId: number;
  deviceTime: string;
  verifyMode?: number | null;
  inoutFlag?: number | null;
  source: 'DEVICE_WS';
}

export interface DeviceGatewayHealthChecks {
  checkDatabase?: () => Promise<boolean>;
  checkRedis?: () => Promise<boolean>;
}

export interface DeviceQuarantineInput {
  tenantId: string;
  deviceId: string;
  serialNumber: string;
  reason: string;
  remoteIp?: string;
}

export interface DeviceSecurityAuditInput {
  tenantId: string;
  deviceId?: string | null;
  serialNumber: string;
  action: string;
  summaryEn: string;
  details: Record<string, unknown>;
}

export interface IDeviceGatewayStore {
  /**
   * Resolves tenant & device metadata via `resolve_biometric_device_tenant(serial)`.
   */
  resolveBiometricDeviceTenant(
    serialNumber: string,
  ): Promise<ResolvedDeviceContext | null>;

  /**
   * Checks whether an enrollId has an active employee mapping on the device.
   */
  hasActiveEnrollment(
    tenantId: string,
    deviceId: string,
    enrollId: number,
  ): Promise<boolean>;

  /**
   * Durably stores a raw log BEFORE sending `ret: 'sendlog', result: true` ACK.
   */
  saveRawLog(input: SaveRawLogInput): Promise<SavedRawLogResult>;

  /**
   * Requeues commands stuck in `IN_FLIGHT` past the 60s ACK deadline.
   */
  requeueStaleInFlightCommands?(
    tenantId: string,
    deviceId: string,
    asOf?: Date,
  ): Promise<number>;

  /**
   * Fetches pending outbound commands (e.g., `setuserinfo`, `deleteuser`) for the device.
   */
  fetchPendingCommands(
    tenantId: string,
    deviceId: string,
  ): Promise<PendingDeviceCommand[]>;

  /**
   * Records ACK/NACK result for an outbound command.
   */
  recordCommandAck(input: {
    tenantId: string;
    commandId: string;
    success: boolean;
    reason?: string;
    ackedAt: Date;
  }): Promise<void>;

  /**
   * Updates device heartbeat timestamp & last seen IP (optional).
   */
  recordHeartbeat?(input: {
    tenantId: string;
    deviceId: string;
    remoteIp?: string;
    modelName?: string;
    firmwareVersion?: string;
  }): Promise<void>;

  /**
   * Quarantines a compromised/tampered device and records WORM audit trail.
   */
  quarantineDevice?(input: DeviceQuarantineInput): Promise<void>;

  /**
   * Appends a tenant-scoped WORM security audit entry for gateway rejections/anomalies.
   */
  recordSecurityAudit?(input: DeviceSecurityAuditInput): Promise<void>;

  /**
   * Lightweight PostgreSQL readiness probe (`SELECT 1`).
   */
  pingDatabase?(): Promise<boolean>;
}

export type AttendanceIngestEnqueuer = (
  payload: AttendanceIngestEnqueuePayload,
) => Promise<void>;
