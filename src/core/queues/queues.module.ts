import { Global, Logger, Module, OnModuleDestroy } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import {
  ATTENDANCE_INGEST_QUEUE,
  CORE_QUEUE_NAMES,
  CV_EVAL_QUEUE,
  LEGACY_CV_EVAL_LOCAL_SYMBOL,
  LEGACY_NOTIFICATIONS_DISPATCH_SYMBOL,
  MAINTENANCE_WORM_QUEUE,
  NOTIFICATIONS_QUEUE,
  PAYROLL_PDF_GENERATE_QUEUE,
  PAYSLIP_QUEUE_DISPATCHER,
  REPORT_EXPORTS_QUEUE,
  assertValidIdempotencyKey,
  assertValidQueueTenantId,
  buildTenantScopedJobId,
  getQueueDefaultJobOptions,
  parseCoreRedisConnection,
  type CoreQueueName,
  type PayslipQueueDispatcherPort,
} from './queues.tokens';

const queueLogger = new Logger('QueuesModule');
const ERROR_LOG_THROTTLE_MS = 30_000;
const lastErrorLogAt = new Map<CoreQueueName, number>();

function createManagedQueue(
  name: CoreQueueName,
  registry: Queue[],
): Queue {
  const defaultOpts = getQueueDefaultJobOptions(name);
  const queue = new Queue(name, {
    connection: parseCoreRedisConnection(),
    defaultJobOptions: {
      ...defaultOpts,
      ...(defaultOpts.backoff && typeof defaultOpts.backoff === 'object'
        ? { backoff: { ...defaultOpts.backoff } }
        : {}),
    },
  });
  queue.on('error', (err: Error) => {
    // Prevent unhandled EventEmitter errors when Redis is offline while preserving observability.
    const now = Date.now();
    const prev = lastErrorLogAt.get(name) ?? 0;
    if (now - prev >= ERROR_LOG_THROTTLE_MS) {
      lastErrorLogAt.set(name, now);
      queueLogger.warn(
        `BullMQ queue "${name}" connection error: ${err?.message ?? 'unknown error'}`,
      );
    }
  });
  registry.push(queue);
  return queue;
}

// eslint-disable-next-line no-control-regex
const CRON_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function assertValidCronPattern(pattern: string): string {
  const trimmed = pattern.trim();
  if (!trimmed || CRON_CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error('Invalid MAINTENANCE_WORM_CRON pattern.');
  }
  const fields = trimmed.split(/\s+/);
  if (fields.length < 5 || fields.length > 6) {
    throw new Error(
      `Invalid MAINTENANCE_WORM_CRON pattern "${trimmed}": expected 5 or 6 cron fields.`,
    );
  }
  return trimmed;
}

/**
 * Enqueues a tenant-scoped, idempotent BullMQ job enforcing both a validated
 * `tenantId` in payload and a deterministic `idempotencyKey`-derived `jobId`.
 */
export async function enqueueTenantJob<
  TData extends { tenantId: string } & Record<string, unknown>,
>(
  queue: Pick<Queue, 'add'>,
  queueName: CoreQueueName,
  jobName: string,
  data: TData,
  idempotencyKey: string,
  extraOpts?: Omit<JobsOptions, 'jobId'>,
): Promise<void> {
  const safeTenantId = assertValidQueueTenantId(data?.tenantId);
  const safeKey = assertValidIdempotencyKey(idempotencyKey);
  const safeJobName = jobName.trim();
  if (!safeJobName) {
    throw new Error('BullMQ job name must be non-empty.');
  }

  const defaultOpts = getQueueDefaultJobOptions(queueName);
  const jobId = buildTenantScopedJobId(queueName, safeTenantId, safeKey);
  await queue.add(
    safeJobName,
    { ...data, tenantId: safeTenantId },
    {
      ...defaultOpts,
      ...extraOpts,
      jobId,
    },
  );
}

/**
 * Registers a repeatable `maintenance-worm` job on the queue.
 */
export async function scheduleMaintenanceWormRepeatable(
  queue: Pick<Queue, 'add'>,
  tenantId: string,
  pattern = process.env.MAINTENANCE_WORM_CRON?.trim() || '0 * * * *',
): Promise<void> {
  const safeTenantId = assertValidQueueTenantId(tenantId);
  const safePattern = assertValidCronPattern(pattern);
  const defaultOpts = getQueueDefaultJobOptions(
    CORE_QUEUE_NAMES.MAINTENANCE_WORM,
  );
  await queue.add(
    'maintenance-worm-check',
    { tenantId: safeTenantId },
    {
      ...defaultOpts,
      repeat: { pattern: safePattern },
      jobId: `maintenance-worm:${safeTenantId}`,
    },
  );
}

export function createPayslipQueueDispatcher(
  queue: Pick<Queue, 'addBulk'>,
): PayslipQueueDispatcherPort {
  const payslipOpts = getQueueDefaultJobOptions(
    CORE_QUEUE_NAMES.PAYROLL_PDF_GENERATE,
  );
  return {
    async addBulk(jobs) {
      if (jobs.length === 0) return;
      const dedupedByJobId = new Map<
        string,
        {
          name: string;
          data: (typeof jobs)[number];
          opts: JobsOptions;
        }
      >();

      for (const data of jobs) {
        const safeTenantId = assertValidQueueTenantId(data?.tenantId);
        const safeCycleId = assertValidIdempotencyKey(data?.cycleId);
        const safeEmployeeId = assertValidIdempotencyKey(data?.employeeId);
        if (
          typeof data.payslipSeq !== 'number' ||
          !Number.isSafeInteger(data.payslipSeq) ||
          data.payslipSeq < 0
        ) {
          throw new Error(
            `Invalid payslipSeq "${String(data.payslipSeq)}": must be a non-negative integer.`,
          );
        }
        const jobId = `payslip:${safeTenantId}:${safeCycleId}:${data.payslipSeq}`;
        if (!dedupedByJobId.has(jobId)) {
          dedupedByJobId.set(jobId, {
            name: 'render-payslip',
            data: {
              ...data,
              tenantId: safeTenantId,
              cycleId: safeCycleId,
              employeeId: safeEmployeeId,
            },
            opts: {
              ...payslipOpts,
              jobId,
            },
          });
        }
      }

      await queue.addBulk([...dedupedByJobId.values()]);
    },
  };
}

const managedQueues: Queue[] = [];

/**
 * Global BullMQ producer module exporting all 6 hardened queues with
 * Master Spec §2.4 retry/backoff policies and bounded job retention.
 */
@Global()
@Module({
  providers: [
    {
      provide: ATTENDANCE_INGEST_QUEUE,
      useFactory: () =>
        createManagedQueue(CORE_QUEUE_NAMES.ATTENDANCE_INGEST, managedQueues),
    },
    {
      provide: PAYROLL_PDF_GENERATE_QUEUE,
      useFactory: () =>
        createManagedQueue(CORE_QUEUE_NAMES.PAYROLL_PDF_GENERATE, managedQueues),
    },
    {
      provide: CV_EVAL_QUEUE,
      useFactory: () =>
        createManagedQueue(CORE_QUEUE_NAMES.CV_EVAL_LOCAL, managedQueues),
    },
    {
      provide: REPORT_EXPORTS_QUEUE,
      useFactory: () =>
        createManagedQueue(CORE_QUEUE_NAMES.REPORT_EXPORTS, managedQueues),
    },
    {
      provide: NOTIFICATIONS_QUEUE,
      useFactory: () =>
        createManagedQueue(
          CORE_QUEUE_NAMES.NOTIFICATIONS_DISPATCH,
          managedQueues,
        ),
    },
    {
      provide: MAINTENANCE_WORM_QUEUE,
      useFactory: () =>
        createManagedQueue(CORE_QUEUE_NAMES.MAINTENANCE_WORM, managedQueues),
    },
    {
      provide: LEGACY_NOTIFICATIONS_DISPATCH_SYMBOL,
      useExisting: NOTIFICATIONS_QUEUE,
    },
    {
      provide: LEGACY_CV_EVAL_LOCAL_SYMBOL,
      useExisting: CV_EVAL_QUEUE,
    },
    {
      provide: PAYSLIP_QUEUE_DISPATCHER,
      inject: [PAYROLL_PDF_GENERATE_QUEUE],
      useFactory: (queue: Queue): PayslipQueueDispatcherPort =>
        createPayslipQueueDispatcher(queue),
    },
  ],
  exports: [
    ATTENDANCE_INGEST_QUEUE,
    PAYROLL_PDF_GENERATE_QUEUE,
    CV_EVAL_QUEUE,
    REPORT_EXPORTS_QUEUE,
    NOTIFICATIONS_QUEUE,
    MAINTENANCE_WORM_QUEUE,
    LEGACY_NOTIFICATIONS_DISPATCH_SYMBOL,
    LEGACY_CV_EVAL_LOCAL_SYMBOL,
    PAYSLIP_QUEUE_DISPATCHER,
  ],
})
export class QueuesModule implements OnModuleDestroy {
  private readonly logger = new Logger(QueuesModule.name);

  async onModuleDestroy(): Promise<void> {
    if (managedQueues.length === 0) return;
    const toClose = managedQueues.splice(0, managedQueues.length);
    const results = await Promise.allSettled(toClose.map((q) => q.close()));
    const failures = results.filter((r) => r.status === 'rejected').length;
    if (failures > 0) {
      this.logger.warn(`Closed BullMQ queues with ${failures} close error(s).`);
    }
  }
}
