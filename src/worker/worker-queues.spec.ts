import { describe, expect, it, vi } from 'vitest';
import {
  BULLMQ_QUEUE_CONCURRENCY,
  BULLMQ_QUEUE_SPECS,
  parseRedisConnectionOptions,
  routeQueueJob,
  type QueueProcessorRegistry,
} from './worker-queues';
import {
  assertSafeOutboundUrl,
  buildCsvBuffer,
  processAttendanceIngestJob,
  processCvEvalLocalJob,
  processMaintenanceWormJob,
  processNotificationsDispatchJob,
  processPayrollPdfGenerateJob,
  processReportExportsJob,
  redactSecrets,
} from './processors';

describe('BullMQ Worker Queue Specs & Connection Parsing', () => {
  it('defines all 6 canonical queues with exact concurrencies', () => {
    expect(BULLMQ_QUEUE_SPECS).toHaveLength(6);
    expect(BULLMQ_QUEUE_CONCURRENCY).toEqual({
      'attendance-ingest': 20,
      'payroll-pdf-generate': 4,
      'cv-eval-local': 8,
      'report-exports': 2,
      'notifications-dispatch': 10,
      'maintenance-worm': 1,
    });
  });

  it('parses REDIS_URL into explicit BullMQ v5 connection options', () => {
    const conn = parseRedisConnectionOptions('rediss://default:s3cr3t@redis.internal:6380/2') as Record<string, unknown>;
    expect(conn.host).toBe('redis.internal');
    expect(conn.port).toBe(6380);
    expect(conn.username).toBe('default');
    expect(conn.password).toBe('s3cr3t');
    expect(conn.db).toBe(2);
    expect(conn.tls).toEqual({});
    expect(conn.maxRetriesPerRequest).toBeNull();
  });

  it('routes jobs to the matching queue handler and rejects unknown queues', async () => {
    const registry: QueueProcessorRegistry = {
      'attendance-ingest': vi.fn(async () => ({ handled: 'attendance-ingest' })),
      'payroll-pdf-generate': vi.fn(async () => ({ handled: 'payroll-pdf-generate' })),
      'cv-eval-local': vi.fn(async () => ({ handled: 'cv-eval-local' })),
      'report-exports': vi.fn(async () => ({ handled: 'report-exports' })),
      'notifications-dispatch': vi.fn(async () => ({ handled: 'notifications-dispatch' })),
      'maintenance-worm': vi.fn(async () => ({ handled: 'maintenance-worm' })),
    };

    for (const spec of BULLMQ_QUEUE_SPECS) {
      const res = await routeQueueJob(spec.name, { id: 'j1', data: {} }, registry);
      expect(res).toEqual({ handled: spec.name });
      expect(registry[spec.name]).toHaveBeenCalledTimes(1);
    }

    await expect(
      routeQueueJob('non-existent-queue', { id: 'j2', data: {} }, registry),
    ).rejects.toThrow('Unknown BullMQ queue');
  });
});

describe('Worker Queue Processors', () => {
  it('attendance-ingest flags unknown enroll IDs as UNMAPPED_ENROLL_ID', async () => {
    const markRawLogStatus = vi.fn(async () => undefined);
    const createIdempotentPunch = vi.fn();

    const result = await processAttendanceIngestJob(
      {
        id: 'att-1',
        data: {
          tenantId: 't-1',
          rawLogId: 'raw-1',
          deviceId: 'dev-1',
          deviceSn: 'SN-001',
          enrollId: 9999,
          deviceTime: '2026-12-23T08:00:00Z',
        },
      },
      {
        resolveEnrollment: vi.fn(async () => null),
        createIdempotentPunch,
        markRawLogStatus,
      },
    );

    expect(result.status).toBe('UNMAPPED_ENROLL_ID');
    expect(createIdempotentPunch).not.toHaveBeenCalled();
    expect(markRawLogStatus).toHaveBeenCalledWith(
      't-1',
      'raw-1',
      'UNMAPPED_ENROLL_ID',
      null,
      null,
    );
  });

  it('payroll-pdf-generate renders PDF, stores object, and updates Payslip.pdfObjectKey', async () => {
    const updatePdfObjectKey = vi.fn(async () => undefined);
    const result = await processPayrollPdfGenerateJob(
      {
        id: 'pdf-1',
        data: {
          tenantId: 't-1',
          cycleId: 'cyc-1',
          employeeId: 'emp-1',
          payslipSeq: 7,
        },
      },
      {
        renderer: { renderPayslipPdf: async () => Buffer.from('%PDF-1.4 mock') },
        storage: {
          putObject: async ({ key, body }) => ({
            objectKey: key,
            sizeBytes: body.byteLength,
          }),
        },
        payslips: { updatePdfObjectKey },
      },
    );

    expect(result.pdfObjectKey).toBe('tenants/t-1/payroll/cyc-1/payslip-7.pdf');
    expect(updatePdfObjectKey).toHaveBeenCalledWith({
      tenantId: 't-1',
      cycleId: 'cyc-1',
      payslipSeq: 7,
      pdfObjectKey: 'tenants/t-1/payroll/cyc-1/payslip-7.pdf',
    });
  });

  it('cv-eval-local scores deterministically without external LLM calls', async () => {
    const saveScore = vi.fn(async () => undefined);
    const result = await processCvEvalLocalJob(
      {
        id: 'cv-1',
        data: {
          tenantId: 't-1',
          applicationId: 'app-1',
          jobId: 'job-1',
          requiredSkills: ['TypeScript', 'PostgreSQL', 'NestJS', 'Kubernetes'],
          cvText: 'Experienced engineer with TypeScript, NestJS and PostgreSQL.',
        },
      },
      { saveScore },
    );

    expect(result.score).toBe(75);
    expect(result.matchedSkills).toEqual(['TypeScript', 'PostgreSQL', 'NestJS']);
    expect(result.missingSkills).toEqual(['Kubernetes']);
    expect(saveScore).toHaveBeenCalledTimes(1);
  });

  it('report-exports neutralizes CSV formula injection and stores object', async () => {
    const csv = buildCsvBuffer(['name', 'note'], [{ name: '=SUM(A1:A2)', note: 'សួស្តី' }]).toString('utf8');
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain('សួស្តី');

    const result = await processReportExportsJob(
      {
        id: 'exp-1',
        data: {
          tenantId: 't-1',
          exportId: 'e-1',
          reportType: 'payroll summary',
          columns: ['name'],
          rows: [{ name: 'Alice' }],
        },
      },
      {
        putObject: async ({ key, body }) => ({
          objectKey: key,
          sizeBytes: body.byteLength,
        }),
      },
    );

    expect(result.objectKey).toBe('tenants/t-1/exports/payroll_summary-e-1.csv');
    expect(result.rowCount).toBe(1);
  });

  it('notifications-dispatch enforces SSRF guard and redacts Telegram bot tokens', async () => {
    expect(() => assertSafeOutboundUrl('http://api.telegram.org/sendMessage')).toThrow();
    expect(() => assertSafeOutboundUrl('https://169.254.169.254/latest/meta-data')).toThrow();
    expect(() => assertSafeOutboundUrl('https://127.0.0.1/hook')).toThrow();
    expect(redactSecrets('failed calling https://api.telegram.org/bot123456:ABCdef_99/sendMessage')).toBe(
      'failed calling https://api.telegram.org/bot[REDACTED]/sendMessage',
    );

    const markRetryOrFailed = vi.fn(async () => undefined);
    const res = await processNotificationsDispatchJob(
      { id: 'ntf-1', data: { tenantId: 't-1' } },
      {
        claimPendingOutbox: async () => [
          {
            outboxId: 'out-1',
            tenantId: 't-1',
            chatId: '12345',
            messageType: 'PAYSLIP',
            payloadJson: { text: 'ready' },
            retryCount: 0,
            endpointUrl: 'https://127.0.0.1/ssrf',
          },
        ],
        markSent: vi.fn(async () => undefined),
        markRetryOrFailed,
        sendTelegramMessage: vi.fn(async () => undefined),
      },
    );

    expect(res.sent).toBe(0);
    expect(res.failed).toBe(1);
    expect(markRetryOrFailed).toHaveBeenCalledWith(
      't-1',
      'out-1',
      1,
      expect.stringContaining('Blocked SSRF target host'),
    );
  });

  it('maintenance-worm detects broken SHA-256 hash chain links', async () => {
    const recordCheckpoint = vi.fn(async () => undefined);
    const res = await processMaintenanceWormJob(
      { id: 'worm-1', data: { tenantId: 't-1' } },
      {
        listAuditChainRows: async () => [
          { auditId: 'a-1', tenantSeq: 1, prevHash: '0', rowHash: 'hash-1' },
          { auditId: 'a-2', tenantSeq: 2, prevHash: 'TAMPERED', rowHash: 'hash-2' },
        ],
        recordCheckpoint,
      },
    );

    expect(res.valid).toBe(false);
    expect(res.brokenAtAuditId).toBe('a-2');
    expect(recordCheckpoint).toHaveBeenCalledTimes(1);
  });
});
