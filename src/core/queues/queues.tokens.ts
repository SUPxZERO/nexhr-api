import type { ConnectionOptions, JobsOptions } from 'bullmq';

// Canonical Symbol.for(...) tokens across all 6 BullMQ queues + Payslip bulk dispatcher port
export const ATTENDANCE_INGEST_QUEUE = Symbol.for('ATTENDANCE_INGEST_QUEUE');
export const PAYROLL_PDF_GENERATE_QUEUE = Symbol.for(
  'PAYROLL_PDF_GENERATE_QUEUE',
);
export const PAYSLIP_QUEUE_DISPATCHER = Symbol.for('PAYSLIP_QUEUE_DISPATCHER');
export const CV_EVAL_QUEUE = Symbol.for('CV_EVAL_QUEUE');
export const REPORT_EXPORTS_QUEUE = Symbol.for('REPORT_EXPORTS_QUEUE');
export const NOTIFICATIONS_QUEUE = Symbol.for('NOTIFICATIONS_QUEUE');
export const MAINTENANCE_WORM_QUEUE = Symbol.for('MAINTENANCE_WORM_QUEUE');

// Backwards-compatible alias tokens so modules importing legacy names resolve identically
export const NOTIFICATIONS_DISPATCH_QUEUE = NOTIFICATIONS_QUEUE;
export const CV_EVAL_LOCAL_QUEUE = CV_EVAL_QUEUE;
export const PAYROLL_PDF_QUEUE = PAYROLL_PDF_GENERATE_QUEUE;

// Legacy Symbol.for(...) bridge tokens (also exported by QueuesModule via useExisting)
export const LEGACY_NOTIFICATIONS_DISPATCH_SYMBOL = Symbol.for(
  'NOTIFICATIONS_DISPATCH_QUEUE',
);
export const LEGACY_CV_EVAL_LOCAL_SYMBOL = Symbol.for('CV_EVAL_LOCAL_QUEUE');

export const CORE_QUEUE_NAMES = Object.freeze({
  ATTENDANCE_INGEST: 'attendance-ingest',
  PAYROLL_PDF_GENERATE: 'payroll-pdf-generate',
  CV_EVAL_LOCAL: 'cv-eval-local',
  REPORT_EXPORTS: 'report-exports',
  NOTIFICATIONS_DISPATCH: 'notifications-dispatch',
  MAINTENANCE_WORM: 'maintenance-worm',
} as const);

export type CoreQueueName =
  (typeof CORE_QUEUE_NAMES)[keyof typeof CORE_QUEUE_NAMES];

export const EXPONENTIAL_BACKOFF_2S = Object.freeze({
  type: 'exponential' as const,
  delay: 2000,
});

/**
 * Base BullMQ job retention & retry fallback applied when queue-specific options are not overridden.
 */
export const DEFAULT_BULLMQ_JOB_OPTIONS: Readonly<JobsOptions> = Object.freeze({
  attempts: 3,
  backoff: EXPONENTIAL_BACKOFF_2S,
  removeOnComplete: 500,
  removeOnFail: 1000,
});

/**
 * Master Spec §2.4 per-queue priority, attempts (3..5), exponential backoff (2000ms),
 * and bounded Redis retention (`noeviction` safety).
 */
export const QUEUE_DEFAULT_JOB_OPTIONS: Readonly<
  Record<CoreQueueName, Readonly<JobsOptions>>
> = Object.freeze({
  [CORE_QUEUE_NAMES.ATTENDANCE_INGEST]: Object.freeze({
    priority: 1,
    attempts: 5,
    backoff: EXPONENTIAL_BACKOFF_2S,
    removeOnComplete: 500,
    removeOnFail: 1000,
  }),
  [CORE_QUEUE_NAMES.PAYROLL_PDF_GENERATE]: Object.freeze({
    priority: 3,
    attempts: 3,
    backoff: EXPONENTIAL_BACKOFF_2S,
    removeOnComplete: 500,
    removeOnFail: 1000,
  }),
  [CORE_QUEUE_NAMES.CV_EVAL_LOCAL]: Object.freeze({
    priority: 3,
    attempts: 3,
    backoff: EXPONENTIAL_BACKOFF_2S,
    removeOnComplete: 500,
    removeOnFail: 1000,
  }),
  [CORE_QUEUE_NAMES.REPORT_EXPORTS]: Object.freeze({
    priority: 5,
    attempts: 3,
    backoff: EXPONENTIAL_BACKOFF_2S,
    removeOnComplete: 500,
    removeOnFail: 1000,
  }),
  [CORE_QUEUE_NAMES.NOTIFICATIONS_DISPATCH]: Object.freeze({
    priority: 3,
    attempts: 5,
    backoff: EXPONENTIAL_BACKOFF_2S,
    removeOnComplete: 500,
    removeOnFail: 1000,
  }),
  [CORE_QUEUE_NAMES.MAINTENANCE_WORM]: Object.freeze({
    priority: 10,
    attempts: 3,
    backoff: EXPONENTIAL_BACKOFF_2S,
    removeOnComplete: 500,
    removeOnFail: 1000,
  }),
});

export function getQueueDefaultJobOptions(
  queueName: CoreQueueName,
): Readonly<JobsOptions> {
  return QUEUE_DEFAULT_JOB_OPTIONS[queueName] ?? DEFAULT_BULLMQ_JOB_OPTIONS;
}

export interface PayslipQueueDispatcherPort {
  addBulk(
    jobs: Array<{
      tenantId: string;
      cycleId: string;
      employeeId: string;
      payslipSeq: number;
      objectKey?: string;
      [key: string]: unknown;
    }>,
  ): Promise<void>;
}

/**
 * Parses REDIS_URL into explicit BullMQ v5 ConnectionOptions.
 */
export function parseCoreRedisConnection(
  redisUrl: string = process.env.REDIS_URL ?? 'redis://localhost:6379',
): ConnectionOptions {
  const parsed = new URL(redisUrl);
  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error(
      `Invalid Redis protocol in REDIS_URL: "${parsed.protocol}" (expected redis: or rediss:)`,
    );
  }
  const isTls = parsed.protocol === 'rediss:';
  const dbPath = parsed.pathname.replace(/^\//, '').trim();
  const db = dbPath.length > 0 ? Number.parseInt(dbPath, 10) : undefined;
  if (db !== undefined && (!Number.isFinite(db) || db < 0)) {
    throw new Error(`Invalid Redis database index in REDIS_URL: "${dbPath}"`);
  }
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 6379;

  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid Redis port in REDIS_URL: "${parsed.port}"`);
  }

  return {
    host: parsed.hostname || '127.0.0.1',
    port,
    ...(parsed.username
      ? { username: decodeURIComponent(parsed.username) }
      : {}),
    ...(parsed.password
      ? { password: decodeURIComponent(parsed.password) }
      : {}),
    ...(db !== undefined ? { db } : {}),
    ...(isTls ? { tls: {} } : {}),
    connectTimeout: 10_000,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
  };
}
