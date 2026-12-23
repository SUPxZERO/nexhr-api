import { Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';

export interface QueueSpec {
  name: string;
  concurrency: number;
  description: string;
}

export const BULLMQ_QUEUE_SPECS: readonly QueueSpec[] = [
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
] as const;

export async function processQueueJob(
  queueName: string,
  job: Job,
): Promise<{ ok: true; queue: string; jobId: string | undefined }> {
  // Queue handlers are wired to domain services as sprints progress.
  console.log(`[worker:${queueName}] processed job ${job.id ?? 'unknown'}`);
  return { ok: true, queue: queueName, jobId: job.id };
}

export async function bootstrapWorkers(): Promise<Worker[]> {
  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    lazyConnect: false,
  });

  const workers = BULLMQ_QUEUE_SPECS.map(
    (spec) =>
      new Worker(spec.name, (job) => processQueueJob(spec.name, job), {
        connection,
        concurrency: spec.concurrency,
      }),
  );

  const shutdown = async () => {
    await Promise.allSettled(workers.map((w) => w.close()));
    await connection.quit();
  };

  process.on('SIGINT', () => void shutdown().finally(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown().finally(() => process.exit(0)));

  console.log(
    `nexhr-worker started ${workers.length} BullMQ queues against ${redisUrl}`,
  );
  return workers;
}

if (require.main === module) {
  bootstrapWorkers().catch((err) => {
    console.error('Worker bootstrap failed:', err);
    process.exit(1);
  });
}
