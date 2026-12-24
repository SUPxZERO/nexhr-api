import type { ConnectionOptions, JobsOptions } from 'bullmq';

export const PAYSLIP_QUEUE_DISPATCHER = Symbol.for('PAYSLIP_QUEUE_DISPATCHER');
export const CV_EVAL_QUEUE = Symbol.for('CV_EVAL_QUEUE');
export const REPORT_EXPORTS_QUEUE = Symbol.for('REPORT_EXPORTS_QUEUE');
export const NOTIFICATIONS_QUEUE = Symbol.for('NOTIFICATIONS_QUEUE');
export const ATTENDANCE_INGEST_QUEUE = Symbol.for('ATTENDANCE_INGEST_QUEUE');
export const MAINTENANCE_WORM_QUEUE = Symbol.for('MAINTENANCE_WORM_QUEUE');

export const CORE_QUEUE_NAMES = Object.freeze({
  ATTENDANCE_INGEST: 'attendance-ingest',
  PAYROLL_PDF_GENERATE: 'payroll-pdf-generate',
  CV_EVAL_LOCAL: 'cv-eval-local',
  REPORT_EXPORTS: 'report-exports',
  NOTIFICATIONS_DISPATCH: 'notifications-dispatch',
  MAINTENANCE_WORM: 'maintenance-worm',
} as const);

/**
 * Applied to ALL 6 BullMQ queues to bound Redis memory usage.
 */
export const DEFAULT_BULLMQ_JOB_OPTIONS: Readonly<JobsOptions> = Object.freeze({
  removeOnComplete: 500,
  removeOnFail: 1000,
});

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
  const isTls = parsed.protocol === 'rediss:';
  const dbPath = parsed.pathname.replace(/^\//, '').trim();
  const db = dbPath.length > 0 ? Number.parseInt(dbPath, 10) : undefined;
  const port = parsed.port ? Number.parseInt(parsed.port, 10) : 6379;

  if (!Number.isFinite(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid Redis port in REDIS_URL: "${parsed.port}"`);
  }

  return {
    host: parsed.hostname || '127.0.0.1',
    port,
    ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
    ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
    ...(db !== undefined && Number.isFinite(db) ? { db } : {}),
    ...(isTls ? { tls: {} } : {}),
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    lazyConnect: true,
  };
}
