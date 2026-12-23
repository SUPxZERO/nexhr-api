import { Injectable } from '@nestjs/common';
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
}

export interface AntiSpoofingAssessment {
  distanceMeters: number;
  geofenceValid: boolean;
  riskScore: number;
  requiresHumanReview: boolean;
  signals: string[];
}

/**
 * Anti-Spoofing & Geofence sub-module.
 * Computes Haversine distance (pre-check before PostGIS ST_DWithin in Layer 4),
 * evaluates composite check-in risk score, and tracks pluggable iBeacon / selfie
 * review flags and 30s rotating TOTP QR cadence.
 */
@Injectable()
export class AntiSpoofingGeofenceService {
  readonly qrRotationSeconds =
    ATTENDANCE_INGEST_DEFAULTS.TOTP_QR_ROTATION_SECONDS;

  assessCheckIn(input: GeofenceCheckInput): AntiSpoofingAssessment {
    const radius =
      input.radiusMeters ??
      ATTENDANCE_INGEST_DEFAULTS.DEFAULT_GEOFENCE_RADIUS_METERS;
    const distanceMeters = this.haversineDistanceMeters(
      input.latitude,
      input.longitude,
      input.branchCenterLat,
      input.branchCenterLng,
    );

    const geofenceValid = distanceMeters <= radius || Boolean(input.beaconMatched);
    const signals: string[] = [];
    let riskScore = 0;

    if (!geofenceValid) {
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
