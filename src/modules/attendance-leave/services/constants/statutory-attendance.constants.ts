/**
 * Cambodian Labor Law & NEXHR Statutory Attendance Constants.
 *
 * Strictly enforces Cambodian Labor Law Article 144 statutory night-work
 * window: 22:00 to 05:00 local time (Asia/Phnom_Penh, UTC+7).
 * Tenant overrides require Dry-Run Sandbox approval and WORM audit flagging.
 */

export const STATUTORY_NIGHT_WORK_WINDOW = {
  /** Start of statutory night-work window (22:00). */
  START_HOUR: 22,
  START_MINUTE: 0,
  START_TIME: '22:00',
  /** End of statutory night-work window (05:00) per Cambodia Labor Law Art. 144. */
  END_HOUR: 5,
  END_MINUTE: 0,
  END_TIME: '05:00',
  /** Minutes from midnight for 22:00 (1320). */
  START_MINUTE_OF_DAY: 22 * 60,
  /** Minutes from midnight for 05:00 (300). */
  END_MINUTE_OF_DAY: 5 * 60,
  /** Total duration of the statutory night window in minutes (7 hours = 420m). */
  WINDOW_DURATION_MINUTES: 7 * 60,
  /** Statutory reference timezone (no DST observed). */
  TIMEZONE: 'Asia/Phnom_Penh',
  /** Fixed UTC+7 offset in minutes (420). */
  TIMEZONE_OFFSET_MINUTES: 420,
  /** Cambodia does not observe Daylight Saving Time. */
  OBSERVES_DST: false,
  /** Statutory reference citation. */
  LEGAL_REFERENCE: 'Cambodia Labor Law Art. 144 (22:00-05:00)',
} as const;

export const STATUTORY_OT_MULTIPLIERS = {
  /** Normal night shift pay rate (130% = base + 30% Art. 144 differential). */
  NORMAL_NIGHT_SHIFT: 1.3,
  /** Standard weekday daytime overtime (150%). */
  WEEKDAY_DAY_OT: 1.5,
  /** Night overtime within 22:00-05:00 (200%). */
  NIGHT_OT: 2.0,
  /** Weekly rest-day overtime (200%). */
  REST_DAY_OT: 2.0,
  /** Public holiday overtime (200%). */
  PUBLIC_HOLIDAY_OT: 2.0,
  /** Default daily OT cap in minutes (2 hours). */
  DEFAULT_DAILY_OT_CAP_MINUTES: 120,
  /** Default weekly OT cap in minutes (10 hours). */
  DEFAULT_WEEKLY_OT_CAP_MINUTES: 600,
} as const;

export const ATTENDANCE_INGEST_DEFAULTS = {
  /** Duplicate punch debounce window in seconds (120s). */
  DEBOUNCE_WINDOW_SECONDS: 120,
  /** Hours before a missing check-out is flagged for auto-regularization. */
  MISSING_CHECKOUT_AUTO_REG_HOURS: 14,
  /** Default late grace period in minutes. */
  DEFAULT_GRACE_MINUTES: 15,
  /** Supported rounding increments in minutes. */
  ROUNDING_INCREMENTS: [1, 5, 10, 15] as const,
  /** Default max acceptable offline clock skew in seconds. */
  MAX_CLOCK_SKEW_SECONDS: 300,
  /** Default branch geofence radius in meters. */
  DEFAULT_GEOFENCE_RADIUS_METERS: 150,
  /** Rotating TOTP QR code validity period in seconds (15s anti-replay cadence). */
  TOTP_QR_ROTATION_SECONDS: 15,
  /** Maximum accepted offline Dexie punch queue age in hours (72h). */
  OFFLINE_SYNC_MAX_AGE_HOURS: 72,
  /** ATT-06 iBeacon proximity check is deferred out of R1. */
  IBEACON_ATT06_ENABLED_IN_R1: false,
  /** Default Asia/Phnom_Penh UTC offset in minutes (+7h, no DST). */
  TIMEZONE: 'Asia/Phnom_Penh',
  TIMEZONE_OFFSET_MINUTES: 420,
  OBSERVES_DST: false,
} as const;

export const N_SCAN_PRESENCE_DEFAULTS = {
  /** Minimum gap between scans to count as distinct presence punches. */
  MIN_GAP_MINUTES: 30,
  /** Minimum total span for a full day (1.0d). */
  FULL_DAY_THRESHOLD_MINUTES: 240,
  /** Minimum total span for a half day (0.5d). */
  HALF_DAY_THRESHOLD_MINUTES: 30,
} as const;

export const STATUTORY_LEAVE_DEFAULTS = {
  /** Annual leave accrual per year (Cambodia Labor Law Art. 166). */
  ANNUAL_LEAVE_DAYS_PER_YEAR: 18,
  /** Monthly annual leave accrual rate. */
  ANNUAL_LEAVE_DAYS_PER_MONTH: 1.5,
  /** Additional annual leave day granted every N years of seniority. */
  SENIORITY_BONUS_INTERVAL_YEARS: 3,
  /**
   * 3-tier MLVT sick leave employer pay percentages (Cambodia Labor Law / seed 3_TIER_MLVT):
   * - Month 1 (days 1-30): 100%
   * - Month 2-3 (days 31-90): 60%
   * - Month 4+ (days 91+): 0%
   */
  SICK_LEAVE_SLIDING_SCALE_PCT: {
    MONTH_1: 100,
    MONTH_2_TO_3: 60,
    MONTH_4_PLUS: 0,
  },
  SICK_LEAVE_TIER_MAX_DAYS: {
    TIER_1_MAX: 30,
    TIER_2_MAX: 90,
  },
  /** Statutory maternity leave duration in calendar days. */
  MATERNITY_LEAVE_DAYS: 90,
  /** Employer pay share during maternity leave (50%). */
  MATERNITY_EMPLOYER_PAY_PCT: 50,
  /** NSSF benefit share during maternity leave (70%). */
  MATERNITY_NSSF_PAY_PCT: 70,
  /** Daily nursing break entitlement in minutes for 1 year post-return. */
  NURSING_BREAK_MINUTES_PER_DAY: 60,
} as const;

export const ATTENDANCE_MODES = [
  'FIXED_SHIFT',
  'MULTI_SEGMENT_SPLIT',
  'CROSS_DAY_CONTINUOUS',
  'OPEN_FLEX_HOURS',
  'SINGLE_SCAN_PRESENCE',
  'N_SCAN_PRESENCE',
  'AUTO_MATCH_SHIFT_POOL',
  'EXEMPT_AUTO_PRESENT',
] as const;

export type AttendanceModeKey = (typeof ATTENDANCE_MODES)[number];
