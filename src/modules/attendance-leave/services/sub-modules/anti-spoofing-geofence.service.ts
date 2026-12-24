import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ATTENDANCE_INGEST_DEFAULTS } from '../constants/statutory-attendance.constants';

export interface GeofenceCheckInput {
  latitude: number;
  longitude: number;
  branchCenterLat: number;
  branchCenterLng: number;
  radiusMeters?: number;
  accuracyMeters?: number | null;
  mockLocationDetected?: boolean;
  clockSkewSeconds?: number;
  hasSelfie?: boolean;
  beaconMatched?: boolean;
  ibeaconEnabled?: boolean;
  geofenceConfigured?: boolean;
  precomputedGeofenceValid?: boolean;
  precomputedDistanceMeters?: number;
}

export interface MissingGpsCheckInput {
  mockLocationDetected?: boolean;
  clockSkewSeconds?: number;
  hasSelfie?: boolean;
  skipClockSkewCheck?: boolean;
}

export interface AntiSpoofingAssessment {
  distanceMeters: number;
  geofenceValid: boolean;
  riskScore: number;
  requiresHumanReview: boolean;
  signals: string[];
}

export interface QrTotpTokenResult {
  branchId: string;
  token: string;
  rotationSeconds: number;
  periodStart: string;
  expiresAt: string;
  remainingSeconds: number;
}

const MIN_QR_TOTP_SECRET_BYTES = 32;
const MAX_LOCAL_NONCE_CACHE_SIZE = 10_000;

/**
 * Anti-Spoofing & Geofence sub-module.
 * Computes Haversine distance (pre-check before PostGIS ST_DWithin in Layer 4),
 * evaluates composite check-in risk score, flags MISSING_GPS on PWA punches,
 * defers ATT-06 iBeacon out of R1, and generates/verifies 15s rotating TOTP QR codes.
 */
@Injectable()
export class AntiSpoofingGeofenceService implements OnModuleInit {
  readonly qrRotationSeconds =
    ATTENDANCE_INGEST_DEFAULTS.TOTP_QR_ROTATION_SECONDS;
  readonly ibeaconEnabledInR1 =
    ATTENDANCE_INGEST_DEFAULTS.IBEACON_ATT06_ENABLED_IN_R1;

  /**
   * Local bounded TTL nonce fallback used only when a unit-test mock repository
   * omits `consumeQrStepNonce` (production executes atomic Redis `SET ... NX EX 60`).
   */
  private readonly localQrNonces = new Map<string, number>();

  onModuleInit(): void {
    // Fail-fast in production if QR_TOTP_SECRET is missing or weaker than 32 bytes.
    if (process.env.NODE_ENV === 'production') {
      this.getQrTotpSecret();
    }
  }

  private getQrTotpSecret(): string {
    const secret = process.env.QR_TOTP_SECRET;
    if (process.env.NODE_ENV === 'production') {
      if (
        !secret ||
        Buffer.byteLength(secret, 'utf8') < MIN_QR_TOTP_SECRET_BYTES
      ) {
        throw new Error(
          `QR_TOTP_SECRET must be set and at least ${MIN_QR_TOTP_SECRET_BYTES} bytes in production.`,
        );
      }
      return secret;
    }
    return secret || 'nexhr-dev-qr-totp-key';
  }

  private computeTotpForCounter(
    tenantId: string,
    branchId: string,
    counter: number,
  ): string {
    const secretRoot = this.getQrTotpSecret();
    const derivedKey = createHmac('sha256', secretRoot)
      .update(`${tenantId}:${branchId}`)
      .digest();

    const counterBuf = Buffer.alloc(8);
    counterBuf.writeBigUInt64BE(BigInt(counter), 0);

    const hmac = createHmac('sha1', derivedKey).update(counterBuf).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const binary =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);
    return String(binary % 1_000_000).padStart(6, '0');
  }

  assessCheckIn(input: GeofenceCheckInput): AntiSpoofingAssessment {
    const radius =
      input.radiusMeters ??
      ATTENDANCE_INGEST_DEFAULTS.DEFAULT_GEOFENCE_RADIUS_METERS;
    const distanceMeters =
      input.precomputedDistanceMeters ??
      this.haversineDistanceMeters(
        input.latitude,
        input.longitude,
        input.branchCenterLat,
        input.branchCenterLng,
      );

    const effectiveBeaconMatch =
      Boolean(input.beaconMatched) &&
      (Boolean(input.ibeaconEnabled) || this.ibeaconEnabledInR1);
    const geofenceValid =
      input.precomputedGeofenceValid !== undefined
        ? input.precomputedGeofenceValid || effectiveBeaconMatch
        : distanceMeters <= radius || effectiveBeaconMatch;
    const signals: string[] = [];
    let riskScore = 0;

    if (input.geofenceConfigured === false) {
      riskScore += 15;
      signals.push('UNCONFIGURED_GEOFENCE');
    } else if (!geofenceValid) {
      riskScore += 45;
      signals.push('OUTSIDE_GEOFENCE');
    }
    if (input.mockLocationDetected) {
      riskScore += 50;
      signals.push('MOCK_LOCATION_FLAG');
    }
    if (input.accuracyMeters && input.accuracyMeters > 100) {
      riskScore += 15;
      signals.push('LOW_GPS_ACCURACY');
    }
    if (
      Math.abs(input.clockSkewSeconds ?? 0) >
      ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS
    ) {
      riskScore += 20;
      signals.push('EXCESSIVE_CLOCK_SKEW');
    }
    if (!input.hasSelfie && riskScore > 0) {
      riskScore += 10;
      signals.push('MISSING_SELFIE_ON_ELEVATED_RISK');
    }

    const cappedScore = Math.min(100, riskScore);
    return {
      distanceMeters: Math.round(distanceMeters * 100) / 100,
      geofenceValid,
      riskScore: cappedScore,
      requiresHumanReview: cappedScore >= 40,
      signals,
    };
  }

  /**
   * Evaluates a PWA punch omitted device GPS coordinates (S5-01).
   * Enforces geofenceValid=false, riskScore >= 45, requiresHumanReview=true, and MISSING_GPS signal.
   */
  assessMissingGpsPwa(input: MissingGpsCheckInput = {}): AntiSpoofingAssessment {
    const signals: string[] = ['MISSING_GPS'];
    let riskScore = 45;

    if (input.mockLocationDetected) {
      riskScore += 50;
      signals.push('MOCK_LOCATION_FLAG');
    }
    if (
      !input.skipClockSkewCheck &&
      Math.abs(input.clockSkewSeconds ?? 0) >
        ATTENDANCE_INGEST_DEFAULTS.MAX_CLOCK_SKEW_SECONDS
    ) {
      riskScore += 20;
      signals.push('EXCESSIVE_CLOCK_SKEW');
    }
    if (!input.hasSelfie) {
      riskScore += 10;
      signals.push('MISSING_SELFIE_ON_ELEVATED_RISK');
    }

    return {
      distanceMeters: 0,
      geofenceValid: false,
      riskScore: Math.min(100, riskScore),
      requiresHumanReview: true,
      signals,
    };
  }

  /**
   * Generates a 6-digit RFC 6238-style TOTP QR token rotating every 15 seconds.
   */
  generateQrToken(
    tenantId: string,
    branchId: string,
    now: Date = new Date(),
  ): QrTotpTokenResult {
    const stepSeconds = this.qrRotationSeconds;
    const nowSec = Math.floor(now.getTime() / 1000);
    const counter = Math.floor(nowSec / stepSeconds);
    const periodStartSec = counter * stepSeconds;
    const expiresAtSec = periodStartSec + stepSeconds;

    const token = this.computeTotpForCounter(tenantId, branchId, counter);

    return {
      branchId,
      token,
      rotationSeconds: stepSeconds,
      periodStart: new Date(periodStartSec * 1000).toISOString(),
      expiresAt: new Date(expiresAtSec * 1000).toISOString(),
      remainingSeconds: Math.max(1, expiresAtSec - nowSec),
    };
  }

  /**
   * Matches a 6-digit QR TOTP token strictly against `serverReceivedAt` (±1 step = ±15s)
   * using constant-time comparison, returning the matched stepCounter or null.
   */
  matchQrTokenCounter(
    tenantId: string,
    branchId: string,
    token: string,
    serverReceivedAt: Date = new Date(),
    windowSteps = 1,
  ): number | null {
    if (!/^\d{6}$/.test(token)) {
      return null;
    }
    const nowSec = Math.floor(serverReceivedAt.getTime() / 1000);
    const currentCounter = Math.floor(nowSec / this.qrRotationSeconds);
    const providedBuf = Buffer.from(token, 'utf8');

    const deltas: number[] = [0];
    for (let step = 1; step <= windowSteps; step += 1) {
      deltas.push(-step, step);
    }

    for (const delta of deltas) {
      const candidateCounter = currentCounter + delta;
      const candidate = this.computeTotpForCounter(
        tenantId,
        branchId,
        candidateCounter,
      );
      const candidateBuf = Buffer.from(candidate, 'utf8');
      if (
        candidateBuf.length === providedBuf.length &&
        timingSafeEqual(candidateBuf, providedBuf)
      ) {
        return candidateCounter;
      }
    }
    return null;
  }

  /**
   * Validates a 6-digit QR TOTP token strictly against `serverReceivedAt` (±1 step = ±15s).
   */
  verifyQrToken(
    tenantId: string,
    branchId: string,
    token: string,
    serverReceivedAt: Date = new Date(),
    windowSteps = 1,
  ): boolean {
    return (
      this.matchQrTokenCounter(
        tenantId,
        branchId,
        token,
        serverReceivedAt,
        windowSteps,
      ) !== null
    );
  }

  /**
   * In-memory atomic NX step-nonce consumer fallback when Layer 4 Redis consumer is omitted in tests.
   */
  consumeLocalStepNonce(
    tenantId: string,
    branchId: string,
    employeeId: string,
    stepCounter: number,
    ttlSeconds = 60,
    nowMs: number = Date.now(),
  ): boolean {
    if (this.localQrNonces.size >= MAX_LOCAL_NONCE_CACHE_SIZE) {
      for (const [k, exp] of this.localQrNonces) {
        if (exp <= nowMs) {
          this.localQrNonces.delete(k);
        }
      }
    }
    const key = `qr:nonce:${tenantId}:${branchId}:${employeeId}:${stepCounter}`;
    const existingExpiry = this.localQrNonces.get(key);
    if (existingExpiry !== undefined && existingExpiry > nowMs) {
      return false;
    }
    this.localQrNonces.set(key, nowMs + ttlSeconds * 1000);
    return true;
  }

  private haversineDistanceMeters(
    lat1: number,
    lon1: number,
    lat2: number,
    lon2: number,
  ): number {
    const earthRadiusMeters = 6371000;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) *
        Math.cos(toRad(lat2)) *
        Math.sin(dLon / 2) *
        Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return earthRadiusMeters * c;
  }
}
