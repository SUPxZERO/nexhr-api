import { describe, expect, it, vi } from 'vitest';
import {
  createPayslipQueueDispatcher,
  enqueueTenantJob,
  scheduleMaintenanceWormRepeatable,
} from './queues.module';
import {
  ATTENDANCE_INGEST_QUEUE,
  CORE_QUEUE_NAMES,
  CV_EVAL_LOCAL_QUEUE,
  CV_EVAL_QUEUE,
  MAINTENANCE_WORM_QUEUE,
  NOTIFICATIONS_DISPATCH_QUEUE,
  NOTIFICATIONS_QUEUE,
  PAYROLL_PDF_GENERATE_QUEUE,
  PAYROLL_PDF_QUEUE,
  PAYSLIP_QUEUE_DISPATCHER,
  QUEUE_DEFAULT_JOB_OPTIONS,
  REPORT_EXPORTS_QUEUE,
  assertValidIdempotencyKey,
  assertValidQueueTenantId,
  buildTenantScopedJobId,
  getQueueDefaultJobOptions,
  parseCoreRedisConnection,
} from './queues.tokens';

describe('BullMQ canonical queue tokens and Master Spec §2.4 retry matrix', () => {
  it('exports global Symbol.for tokens and backwards-compatible aliases across all 6 queues', () => {
    expect(ATTENDANCE_INGEST_QUEUE).toBe(Symbol.for('ATTENDANCE_INGEST_QUEUE'));
    expect(PAYROLL_PDF_GENERATE_QUEUE).toBe(
      Symbol.for('PAYROLL_PDF_GENERATE_QUEUE'),
    );
    expect(PAYSLIP_QUEUE_DISPATCHER).toBe(
      Symbol.for('PAYSLIP_QUEUE_DISPATCHER'),
    );
    expect(CV_EVAL_QUEUE).toBe(Symbol.for('CV_EVAL_QUEUE'));
    expect(REPORT_EXPORTS_QUEUE).toBe(Symbol.for('REPORT_EXPORTS_QUEUE'));
    expect(NOTIFICATIONS_QUEUE).toBe(Symbol.for('NOTIFICATIONS_QUEUE'));
    expect(MAINTENANCE_WORM_QUEUE).toBe(Symbol.for('MAINTENANCE_WORM_QUEUE'));

    expect(NOTIFICATIONS_DISPATCH_QUEUE).toBe(NOTIFICATIONS_QUEUE);
    expect(CV_EVAL_LOCAL_QUEUE).toBe(CV_EVAL_QUEUE);
    expect(PAYROLL_PDF_QUEUE).toBe(PAYROLL_PDF_GENERATE_QUEUE);
  });

  it('configures attempts (3..5), exponential backoff (2000ms), and bounded retention on all 6 queues', () => {
    const queueNames = Object.values(CORE_QUEUE_NAMES);
    expect(queueNames).toHaveLength(6);

    for (const name of queueNames) {
      const opts = getQueueDefaultJobOptions(name);
      expect(opts).toBe(QUEUE_DEFAULT_JOB_OPTIONS[name]);
      expect(opts.attempts).toBeGreaterThanOrEqual(3);
      expect(opts.attempts).toBeLessThanOrEqual(5);
      expect(opts.backoff).toEqual({ type: 'exponential', delay: 2000 });
      expect(opts.removeOnComplete).toBe(500);
      expect(opts.removeOnFail).toBe(1000);
      expect(typeof opts.priority).toBe('number');
    }
  });

  it('validates REDIS_URL protocol, port, and db index and sets connectTimeout', () => {
    const conn = parseCoreRedisConnection('rediss://user:pass@redis.internal:6380/2');
    expect(conn).toMatchObject({
      host: 'redis.internal',
      port: 6380,
      db: 2,
      connectTimeout: 10_000,
    });

    expect(() => parseCoreRedisConnection('http://localhost:6379')).toThrow(
      /Invalid Redis protocol/,
    );
    expect(() => parseCoreRedisConnection('redis://localhost:6379/-1')).toThrow(
      /Invalid Redis database index/,
    );
    expect(() => parseCoreRedisConnection('redis://localhost:6379/abc')).toThrow(
      /Invalid Redis database index/,
    );
    expect(() => parseCoreRedisConnection('redis://localhost:6379/2abc')).toThrow(
      /Invalid Redis database index/,
    );
    expect(() => parseCoreRedisConnection('redis://localhost:6379/16')).toThrow(
      /Invalid Redis database index/,
    );
    expect(() => parseCoreRedisConnection('redis://localhost:99999')).toThrow(
      /Invalid URL|Invalid Redis port/,
    );
  });

  it('enforces tenantId and idempotencyKey across queue helpers, repeatable WORM scheduling, and payslip bulk dispatch', async () => {
    expect(assertValidQueueTenantId('tenant-jl')).toBe('tenant-jl');
    expect(assertValidIdempotencyKey('req-12345')).toBe('req-12345');
    expect(
      buildTenantScopedJobId('report-exports', 'tenant-jl', 'exp-001'),
    ).toBe('report-exports:tenant-jl:exp-001');

    // Reject missing, blank, colon-injected, or whitespace tenantId / idempotencyKey
    expect(() => assertValidQueueTenantId('')).toThrow(/Invalid BullMQ tenantId/);
    expect(() => assertValidQueueTenantId('t1:spoof')).toThrow(
      /Invalid BullMQ tenantId/,
    );
    expect(() => assertValidIdempotencyKey('   ')).toThrow(
      /Invalid BullMQ idempotencyKey/,
    );
    expect(() => assertValidIdempotencyKey('a:b')).toThrow(
      /Invalid BullMQ idempotencyKey/,
    );

    const mockQueue = { add: vi.fn().mockResolvedValue(undefined) };
    await enqueueTenantJob(
      mockQueue,
      CORE_QUEUE_NAMES.REPORT_EXPORTS,
      'export-csv',
      { tenantId: 'tenant-jl', reportId: 'r1' },
      'idem-001',
    );
    expect(mockQueue.add).toHaveBeenCalledWith(
      'export-csv',
      { tenantId: 'tenant-jl', reportId: 'r1' },
      expect.objectContaining({
        jobId: 'report-exports:tenant-jl:idem-001',
        attempts: 3,
      }),
    );

    await expect(
      enqueueTenantJob(
        mockQueue,
        CORE_QUEUE_NAMES.REPORT_EXPORTS,
        'export-csv',
        { tenantId: '', reportId: 'r1' },
        'idem-001',
      ),
    ).rejects.toThrow(/Invalid BullMQ tenantId/);
    await expect(
      enqueueTenantJob(
        mockQueue,
        CORE_QUEUE_NAMES.REPORT_EXPORTS,
        'export-csv',
        { tenantId: 'tenant-jl', reportId: 'r1' },
        '',
      ),
    ).rejects.toThrow(/Invalid BullMQ idempotencyKey/);

    // scheduleMaintenanceWormRepeatable validates tenantId and cron pattern
    await scheduleMaintenanceWormRepeatable(mockQueue, 'tenant-jl', '0 * * * *');
    expect(mockQueue.add).toHaveBeenLastCalledWith(
      'maintenance-worm-check',
      { tenantId: 'tenant-jl' },
      expect.objectContaining({
        jobId: 'maintenance-worm:tenant-jl',
        repeat: { pattern: '0 * * * *' },
      }),
    );
    await expect(
      scheduleMaintenanceWormRepeatable(mockQueue, '', '0 * * * *'),
    ).rejects.toThrow(/Invalid BullMQ tenantId/);
    await expect(
      scheduleMaintenanceWormRepeatable(mockQueue, 'tenant-jl', 'bad-cron'),
    ).rejects.toThrow(/Invalid MAINTENANCE_WORM_CRON/);

    // createPayslipQueueDispatcher validates fields and deduplicates identical jobIds
    const addBulk = vi.fn().mockResolvedValue(undefined);
    const dispatcher = createPayslipQueueDispatcher({ addBulk });
    await dispatcher.addBulk([
      { tenantId: 't1', cycleId: 'c1', employeeId: 'e1', payslipSeq: 1 },
      { tenantId: 't1', cycleId: 'c1', employeeId: 'e1', payslipSeq: 1 },
    ]);
    expect(addBulk).toHaveBeenCalledTimes(1);
    expect(addBulk.mock.calls[0][0]).toHaveLength(1);
    expect(addBulk.mock.calls[0][0][0].opts.jobId).toBe('payslip:t1:c1:1');

    await expect(
      dispatcher.addBulk([
        { tenantId: '', cycleId: 'c1', employeeId: 'e1', payslipSeq: 1 },
      ]),
    ).rejects.toThrow(/Invalid BullMQ tenantId/);
    await expect(
      dispatcher.addBulk([
        { tenantId: 't1', cycleId: 'c1', employeeId: 'e1', payslipSeq: -1 },
      ]),
    ).rejects.toThrow(/Invalid payslipSeq/);
  });
});
