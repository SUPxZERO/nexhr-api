import { describe, expect, it } from 'vitest';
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
    expect(() => parseCoreRedisConnection('redis://localhost:99999')).toThrow(
      /Invalid URL|Invalid Redis port/,
    );
  });
});
