import {
  UnrecoverableError,
  type ConnectionOptions,
  type JobsOptions,
  type KeepJobs,
  type WorkerOptions,
} from 'bullmq';
import { inspectPrototypePollution } from '../common/utils/prototype-pollution.util';
import { isValidUuid, UUID_REGEX } from '../common/utils/uuid.util';
import {
  CORE_QUEUE_NAMES,
  getQueueDefaultJobOptions,
  type CoreQueueName,
} from '../core/queues/queues.tokens';

export type BullmqQueueName = CoreQueueName;

export interface BullmqWorkerRuntimeOptions {
  readonly concurrency: number;
  readonly lockDuration: number;
  readonly maxStalledCount: number;
  readonly removeOnComplete: Readonly<KeepJobs>;
  readonly removeOnFail: Readonly<KeepJobs>;
}

export interface QueueSpec {
  readonly name: BullmqQueueName;
  readonly concurrency: number;
  readonly description: string;
  readonly defaultJobOptions: Readonly<JobsOptions>;
  readonly workerOptions: Readonly<BullmqWorkerRuntimeOptions>;
}

export const WORKER_REMOVE_ON_COMPLETE: Readonly<KeepJobs> = Object.freeze({
  count: 500,
  age: 86_400, // 24 hours
});

export const WORKER_REMOVE_ON_FAIL: Readonly<KeepJobs> = Object.freeze({
  count: 1000,
  age: 604_800, // 7 days
});

export const DEFAULT_WORKER_MAX_STALLED_COUNT = 2;

export const BULLMQ_QUEUE_SPECS: readonly QueueSpec[] = Object.freeze([
  Object.freeze({
    name: CORE_QUEUE_NAMES.ATTENDANCE_INGEST,
    concurrency: 20,
    description: 'Biometric & mobile attendance punch ingestion pipeline',
    defaultJobOptions: getQueueDefaultJobOptions(
      CORE_QUEUE_NAMES.ATTENDANCE_INGEST,
    ),
    workerOptions: Object.freeze({
      concurrency: 20,
      lockDuration: 30_000,
      maxStalledCount: DEFAULT_WORKER_MAX_STALLED_COUNT,
      removeOnComplete: WORKER_REMOVE_ON_COMPLETE,
      removeOnFail: WORKER_REMOVE_ON_FAIL,
    }),
  }),
  Object.freeze({
    name: CORE_QUEUE_NAMES.PAYROLL_PDF_GENERATE,
    concurrency: 4,
    description:
      'Typst Khmer/English payslip PDF rendering (uploaded to Cloudflare R2)',
    defaultJobOptions: getQueueDefaultJobOptions(
      CORE_QUEUE_NAMES.PAYROLL_PDF_GENERATE,
    ),
    workerOptions: Object.freeze({
      concurrency: 4,
      lockDuration: 120_000,
      maxStalledCount: DEFAULT_WORKER_MAX_STALLED_COUNT,
      removeOnComplete: WORKER_REMOVE_ON_COMPLETE,
      removeOnFail: WORKER_REMOVE_ON_FAIL,
    }),
  }),
  Object.freeze({
    name: CORE_QUEUE_NAMES.CV_EVAL_LOCAL,
    concurrency: 8,
    description: 'Local OCR & MiniLM semantic CV evaluation',
    defaultJobOptions: getQueueDefaultJobOptions(
      CORE_QUEUE_NAMES.CV_EVAL_LOCAL,
    ),
    workerOptions: Object.freeze({
      concurrency: 8,
      lockDuration: 120_000,
      maxStalledCount: DEFAULT_WORKER_MAX_STALLED_COUNT,
      removeOnComplete: WORKER_REMOVE_ON_COMPLETE,
      removeOnFail: WORKER_REMOVE_ON_FAIL,
    }),
  }),
  Object.freeze({
    name: CORE_QUEUE_NAMES.REPORT_EXPORTS,
    concurrency: 2,
    description: 'Large CSV/Excel compliance report exports',
    defaultJobOptions: getQueueDefaultJobOptions(
      CORE_QUEUE_NAMES.REPORT_EXPORTS,
    ),
    workerOptions: Object.freeze({
      concurrency: 2,
      lockDuration: 120_000,
      maxStalledCount: DEFAULT_WORKER_MAX_STALLED_COUNT,
      removeOnComplete: WORKER_REMOVE_ON_COMPLETE,
      removeOnFail: WORKER_REMOVE_ON_FAIL,
    }),
  }),
  Object.freeze({
    name: CORE_QUEUE_NAMES.NOTIFICATIONS_DISPATCH,
    concurrency: 10,
    description: 'Telegram Bot & Web Push notification delivery',
    defaultJobOptions: getQueueDefaultJobOptions(
      CORE_QUEUE_NAMES.NOTIFICATIONS_DISPATCH,
    ),
    workerOptions: Object.freeze({
      concurrency: 10,
      lockDuration: 30_000,
      maxStalledCount: DEFAULT_WORKER_MAX_STALLED_COUNT,
      removeOnComplete: WORKER_REMOVE_ON_COMPLETE,
      removeOnFail: WORKER_REMOVE_ON_FAIL,
    }),
  }),
  Object.freeze({
    name: CORE_QUEUE_NAMES.MAINTENANCE_WORM,
    concurrency: 1,
    description: 'WORM audit hash-chain verification & retention cleanup',
    defaultJobOptions: getQueueDefaultJobOptions(
      CORE_QUEUE_NAMES.MAINTENANCE_WORM,
    ),
    workerOptions: Object.freeze({
      concurrency: 1,
      lockDuration: 120_000,
      maxStalledCount: DEFAULT_WORKER_MAX_STALLED_COUNT,
      removeOnComplete: WORKER_REMOVE_ON_COMPLETE,
      removeOnFail: WORKER_REMOVE_ON_FAIL,
    }),
  }),
]);

export const BULLMQ_QUEUE_CONCURRENCY: Readonly<
  Record<BullmqQueueName, number>
> = Object.freeze(
  BULLMQ_QUEUE_SPECS.reduce(
    (acc, spec) => {
      acc[spec.name] = spec.concurrency;
      return acc;
    },
    {} as Record<BullmqQueueName, number>,
  ),
);

export const BULLMQ_QUEUE_DEFAULT_JOB_OPTIONS: Readonly<
  Record<BullmqQueueName, Readonly<JobsOptions>>
> = Object.freeze(
  BULLMQ_QUEUE_SPECS.reduce(
    (acc, spec) => {
      acc[spec.name] = spec.defaultJobOptions;
      return acc;
    },
    {} as Record<BullmqQueueName, Readonly<JobsOptions>>,
  ),
);

export const CANONICAL_UUID_RE = UUID_REGEX;

export function getWorkerQueueSpec(name: BullmqQueueName): QueueSpec {
  const found = BULLMQ_QUEUE_SPECS.find((spec) => spec.name === name);
  if (!found) {
    throw new UnrecoverableError(`Unknown BullMQ queue: "${name}"`);
  }
  return found;
}

/**
 * Builds hardened BullMQ v5 `WorkerOptions` enforcing bounded concurrency,
 * lock duration, stalled-job cap, and Redis retention limits (`noeviction` safety).
 */
export function buildBullmqWorkerOptions(
  spec: QueueSpec,
  connection: ConnectionOptions,
): WorkerOptions {
  return {
    connection,
    concurrency: spec.workerOptions.concurrency,
    lockDuration: spec.workerOptions.lockDuration,
    maxStalledCount: spec.workerOptions.maxStalledCount,
    removeOnComplete: { ...spec.workerOptions.removeOnComplete },
    removeOnFail: { ...spec.workerOptions.removeOnFail },
  };
}

/**
 * Validates that a job payload carries a strict canonical UUID `tenantId` (Wave 1 `isValidUuid`)
 * before any RLS-scoped DB transaction or tenant-prefixed object storage call runs.
 * Fails closed immediately with `UnrecoverableError` so malformed tenant jobs are never retried.
 */
export function assertCanonicalTenantId(
  tenantId: unknown,
  context: string,
): string {
  if (!isValidUuid(tenantId)) {
    throw new UnrecoverableError(
      `[${context}] Invalid job payload: tenantId must be a canonical UUID.`,
    );
  }
  return tenantId.toLowerCase();
}

/**
 * Validates a required canonical UUID field on a BullMQ job payload, failing closed
 * immediately with `UnrecoverableError`.
 */
export function assertCanonicalUuid(
  value: unknown,
  fieldName: string,
  context: string,
): string {
  if (!isValidUuid(value)) {
    throw new UnrecoverableError(
      `[${context}] Invalid job payload: "${fieldName}" must be a canonical UUID.`,
    );
  }
  return value.toLowerCase();
}

/**
 * Validates a required non-empty string field on a BullMQ job payload without null bytes.
 */
export function assertNonEmptyString(
  value: unknown,
  fieldName: string,
  context: string,
): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value.includes('\0')
  ) {
    throw new UnrecoverableError(
      `[${context}] Invalid job payload: "${fieldName}" must be a non-empty string.`,
    );
  }
  return value.trim();
}

/**
 * Validates that a BullMQ job payload is a non-null plain object free of
 * prototype-pollution keys (`__proto__`, `constructor`, `prototype`) and excessive depth.
 */
export function assertJobPayloadObject(
  data: unknown,
  context: string,
): Record<string, unknown> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new UnrecoverableError(
      `[${context}] Invalid job payload: expected an object.`,
    );
  }
  const pollution = inspectPrototypePollution(data);
  if (!pollution.safe) {
    throw new UnrecoverableError(
      `[${context}] Invalid job payload: rejected unsafe payload structure (${pollution.reason ?? 'PROTOTYPE_POLLUTION'}).`,
    );
  }
  return data as Record<string, unknown>;
}

/**
 * Parses REDIS_URL into explicit BullMQ v5 ConnectionOptions.
 * BullMQ v5 requires an explicit connection object rather than relying on implicit defaults.
 */
export function parseRedisConnectionOptions(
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
  if (
    dbPath.length > 0 &&
    (!/^\d+$/.test(dbPath) ||
      !Number.isSafeInteger(db) ||
      (db as number) < 0 ||
      (db as number) > 15)
  ) {
    throw new Error(`Invalid Redis db index in REDIS_URL: "${dbPath}"`);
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
  };
}

export type QueueProcessorFn<TData = unknown, TResult = unknown> = (job: {
  id?: string;
  name?: string;
  data: TData;
}) => Promise<TResult>;

export type QueueProcessorRegistry = Record<BullmqQueueName, QueueProcessorFn>;

export function isKnownQueueName(name: string): name is BullmqQueueName {
  return Object.prototype.hasOwnProperty.call(BULLMQ_QUEUE_CONCURRENCY, name);
}

/**
 * Routes a BullMQ job to the registered processor for its canonical queue name.
 */
export async function routeQueueJob(
  queueName: string,
  job: { id?: string; name?: string; data: unknown },
  registry: QueueProcessorRegistry,
): Promise<unknown> {
  if (!isKnownQueueName(queueName)) {
    throw new UnrecoverableError(`Unknown BullMQ queue: "${queueName}"`);
  }
  const handler = registry[queueName];
  return handler(job);
}
