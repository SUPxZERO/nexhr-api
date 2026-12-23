import type { ConnectionOptions } from 'bullmq';

export type BullmqQueueName =
  | 'attendance-ingest'
  | 'payroll-pdf-generate'
  | 'cv-eval-local'
  | 'report-exports'
  | 'notifications-dispatch'
  | 'maintenance-worm';

export interface QueueSpec {
  readonly name: BullmqQueueName;
  readonly concurrency: number;
  readonly description: string;
}

export const BULLMQ_QUEUE_SPECS: readonly QueueSpec[] = Object.freeze([
  {
    name: 'attendance-ingest',
    concurrency: 20,
    description: 'Biometric & mobile attendance punch ingestion pipeline',
  },
  {
    name: 'payroll-pdf-generate',
    concurrency: 4,
    description: 'Typst Khmer/English payslip PDF rendering (uploaded to Cloudflare R2)',
  },
  {
    name: 'cv-eval-local',
    concurrency: 8,
    description: 'Local OCR & MiniLM semantic CV evaluation',
  },
  {
    name: 'report-exports',
    concurrency: 2,
    description: 'Large CSV/Excel compliance report exports',
  },
  {
    name: 'notifications-dispatch',
    concurrency: 10,
    description: 'Telegram Bot & Web Push notification delivery',
  },
  {
    name: 'maintenance-worm',
    concurrency: 1,
    description: 'WORM audit hash-chain verification & retention cleanup',
  },
]);

export const BULLMQ_QUEUE_CONCURRENCY: Readonly<Record<BullmqQueueName, number>> =
  Object.freeze(
    BULLMQ_QUEUE_SPECS.reduce(
      (acc, spec) => {
        acc[spec.name] = spec.concurrency;
        return acc;
      },
      {} as Record<BullmqQueueName, number>,
    ),
  );

/**
 * Parses REDIS_URL into explicit BullMQ v5 ConnectionOptions.
 * BullMQ v5 requires an explicit connection object rather than relying on implicit defaults.
 */
export function parseRedisConnectionOptions(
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
    throw new Error(`Unknown BullMQ queue: "${queueName}"`);
  }
  const handler = registry[queueName];
  return handler(job);
}
