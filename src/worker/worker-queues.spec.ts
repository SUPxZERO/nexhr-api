import { EventEmitter } from 'node:events';
import { UnrecoverableError } from 'bullmq';
import { describe, expect, it, vi } from 'vitest';
import {
  buildBullmqWorkerOptions,
  BULLMQ_QUEUE_CONCURRENCY,
  BULLMQ_QUEUE_DEFAULT_JOB_OPTIONS,
  BULLMQ_QUEUE_SPECS,
  DEFAULT_WORKER_MAX_STALLED_COUNT,
  parseRedisConnectionOptions,
  routeQueueJob,
  WORKER_REMOVE_ON_COMPLETE,
  WORKER_REMOVE_ON_FAIL,
  type QueueProcessorRegistry,
} from './worker-queues';
import {
  assertSafeOutboundUrl,
  buildCsvBuffer,
  buildPayslipRenderInputFromSnapshot,
  computeOutboxBackoffMs,
  computeWebhookHmacSignature,
  computeWormMerkleRoot,
  evaluateBiometricFsmTransition,
  MAX_CV_TEXT_CHARS,
  MAX_REQUIRED_SKILLS,
  processAttendanceIngestJob,
  processCvEvalLocalJob,
  processMaintenanceWormJob,
  processNotificationsDispatchJob,
  processPayrollPdfGenerateJob,
  processReportExportsJob,
  redactSecrets,
  resolveTenantTelegramBotToken,
  scoreToRankTier,
  scrubOutboxPayload,
  CSV_MIME_TYPE,
  UTF8_BOM,
  XLSX_MIME_TYPE,
  verifyWormHashChain,
  type CvEvalSaveInput,
  type ExactKhrPayslipRenderInput,
  type LockedPayslipSnapshot,
  type WebhookDispatchInput,
} from './processors';
import {
  WORKER_LIVENESS_DRAINING_TTL_SECONDS,
  WORKER_LIVENESS_KEY,
  WORKER_LIVENESS_TTL_SECONDS,
  attachWorkerFailureHandlers,
  createGracefulWorkerShutdown,
  startWorkerLivenessHeartbeat,
  type StructuredWorkerFailureEvent,
} from '../worker.main';

const TEST_TENANT_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_TENANT_ID = '99999999-9999-4999-8999-999999999999';

const SAMPLE_LOCKED_PAYSLIP: LockedPayslipSnapshot = {
  tenantId: TEST_TENANT_ID,
  cycleId: '22222222-2222-4222-8222-222222222222',
  payslipSeq: 7,
  employeeId: '33333333-3333-4333-8333-333333333333',
  cycleStatus: 'LOCKED',
  payslipStatus: 'LOCKED',
  periodMonth: '2026-12',
  payDate: '2026-12-31',
  nbcUsdKhrRate: '4065',
  companyNameEn: 'JL Enterprise Co., Ltd.',
  companyNameKh: 'សិប្បកម្ម ជេអិល',
  employeeCode: 'JL-007',
  employeeNameEn: 'Sokha Chan',
  employeeNameKh: 'ចាន់ សុខា',
  departmentName: 'Production',
  positionTitle: 'Technician',
  contractType: 'UDC',
  grossPayKhr: '2032500',
  nssfContributions: {
    healthEmployerKhr: '52845',
    riskEmployerKhr: '16260',
    pensionEmployeeKhr: '40650',
  },
  gdtTosTaxKhr: '26625',
  fbtEmployerTaxKhr: '0',
  seniorityIndemnityKhr: '101625',
  fdcSeveranceKhr: '0',
  loanDeductionKhr: '50000',
  advanceDeductionKhr: '25000',
  netPayRoundedKhr: '1890200',
  lineItems: [
    {
      componentCode: 'BASIC_SALARY',
      phase: 'EARNING',
      qty: '1',
      amountKhr: '1626000',
    },
    {
      componentCode: 'DAY_OT',
      phase: 'EARNING',
      qty: '10',
      amountKhr: '243900',
    },
    {
      componentCode: 'NIGHT_OT',
      phase: 'EARNING',
      qty: '4',
      amountKhr: '100000',
    },
    {
      componentCode: 'ALLOWANCES',
      phase: 'EARNING',
      qty: '1',
      amountKhr: '62600',
    },
  ],
};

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
    const conn = parseRedisConnectionOptions(
      'rediss://default:s3cr3t@redis.internal:6380/2',
    ) as Record<string, unknown>;
    expect(conn.host).toBe('redis.internal');
    expect(conn.port).toBe(6380);
    expect(conn.username).toBe('default');
    expect(conn.password).toBe('s3cr3t');
    expect(conn.db).toBe(2);
    expect(conn.tls).toEqual({});
    expect(conn.maxRetriesPerRequest).toBeNull();
  });

  it('rejects invalid Redis protocol, db indexes, and ports in REDIS_URL', () => {
    expect(() => parseRedisConnectionOptions('http://localhost:6379')).toThrow(
      'Invalid Redis protocol',
    );
    expect(() => parseRedisConnectionOptions('redis://localhost:6379/abc')).toThrow(
      'Invalid Redis db index',
    );
    expect(() => parseRedisConnectionOptions('redis://localhost:6379/-1')).toThrow(
      'Invalid Redis db index',
    );
    expect(() => parseRedisConnectionOptions('redis://localhost:6379/16')).toThrow(
      'Invalid Redis db index',
    );
  });

  it('enforces bounded retries, exponential backoff, stalled caps, and retention limits across all 6 queues', () => {
    const conn = parseRedisConnectionOptions('redis://localhost:6379/0');
    expect((conn as Record<string, unknown>).connectTimeout).toBe(10_000);

    for (const spec of BULLMQ_QUEUE_SPECS) {
      const defaults = BULLMQ_QUEUE_DEFAULT_JOB_OPTIONS[spec.name];
      expect(defaults).toBe(spec.defaultJobOptions);
      expect(defaults.attempts).toBeGreaterThanOrEqual(3);
      expect(defaults.attempts).toBeLessThanOrEqual(5);
      expect(defaults.backoff).toEqual({ type: 'exponential', delay: 2000 });
      expect(defaults.removeOnComplete).toBe(500);
      expect(defaults.removeOnFail).toBe(1000);

      const workerOpts = buildBullmqWorkerOptions(spec, conn);
      expect(workerOpts.concurrency).toBe(spec.concurrency);
      expect(workerOpts.lockDuration).toBeGreaterThanOrEqual(30_000);
      expect(workerOpts.maxStalledCount).toBe(DEFAULT_WORKER_MAX_STALLED_COUNT);
      expect(workerOpts.removeOnComplete).toEqual(WORKER_REMOVE_ON_COMPLETE);
      expect(workerOpts.removeOnFail).toEqual(WORKER_REMOVE_ON_FAIL);
    }
  });

  it('routes jobs to the matching queue handler and rejects unknown queues', async () => {
    const registry: QueueProcessorRegistry = {
      'attendance-ingest': vi.fn(async () => ({ handled: 'attendance-ingest' })),
      'payroll-pdf-generate': vi.fn(async () => ({
        handled: 'payroll-pdf-generate',
      })),
      'cv-eval-local': vi.fn(async () => ({ handled: 'cv-eval-local' })),
      'report-exports': vi.fn(async () => ({ handled: 'report-exports' })),
      'notifications-dispatch': vi.fn(async () => ({
        handled: 'notifications-dispatch',
      })),
      'maintenance-worm': vi.fn(async () => ({ handled: 'maintenance-worm' })),
    };

    for (const spec of BULLMQ_QUEUE_SPECS) {
      const res = await routeQueueJob(
        spec.name,
        { id: 'j1', data: {} },
        registry,
      );
      expect(res).toEqual({ handled: spec.name });
      expect(registry[spec.name]).toHaveBeenCalledTimes(1);
    }

    await expect(
      routeQueueJob('non-existent-queue', { id: 'j2', data: {} }, registry),
    ).rejects.toThrow('Unknown BullMQ queue');
  });
});

describe('Worker Queue Processors', () => {
  describe('attendance-ingest (#244 S5-15)', () => {
    it('flags unknown enroll IDs as UNMAPPED_ENROLL_ID AND creates an AttendanceException row', async () => {
      const markRawLogStatus = vi.fn(async () => undefined);
      const createAttendanceException = vi.fn(async () => undefined);
      const createIdempotentPunch = vi.fn();

      const result = await processAttendanceIngestJob(
        {
          id: 'att-1',
          data: {
            tenantId: TEST_TENANT_ID,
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
          createAttendanceException,
          markRawLogStatus,
        },
      );

      expect(result.status).toBe('UNMAPPED_ENROLL_ID');
      expect(createIdempotentPunch).not.toHaveBeenCalled();
      expect(markRawLogStatus).toHaveBeenCalledWith(
        TEST_TENANT_ID,
        'raw-1',
        'UNMAPPED_ENROLL_ID',
        null,
        null,
      );
      expect(createAttendanceException).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TEST_TENANT_ID,
          employeeId: null,
          rawLogId: 'raw-1',
          exceptionType: 'UNMAPPED_ENROLL_ID',
          detailsJson: expect.objectContaining({
            deviceId: 'dev-1',
            deviceSn: 'SN-001',
            enrollId: 9999,
          }),
        }),
      );
    });

    it('resolves SavedDailySchedule, 120s debounce, FSM IN/OUT transitions, and upserts DailyAttendanceSummary', async () => {
      const upsertDailyAttendanceSummary = vi.fn(async () => undefined);
      const createIdempotentPunch = vi.fn(async () => ({
        punchId: 'punch-out-1',
        duplicate: false,
      }));
      const markRawLogStatus = vi.fn(async () => undefined);

      // Morning check-in at 01:00Z (08:00 Phnom Penh), evening check-out at 10:00Z (17:00 Phnom Penh)
      const checkInTime = new Date('2026-12-23T01:00:00.000Z');
      const result = await processAttendanceIngestJob(
        {
          id: 'att-out',
          data: {
            tenantId: TEST_TENANT_ID,
            rawLogId: 'raw-out',
            deviceId: 'dev-1',
            deviceSn: 'SN-001',
            enrollId: 101,
            deviceTime: '2026-12-23T10:00:00.000Z',
          },
        },
        {
          resolveEnrollment: async () => ({
            employeeId: 'emp-1',
            branchId: 'br-1',
            enrollmentId: 'enr-1',
          }),
          findDailySchedule: async () => ({
            dailySchedId: 'sched-daily-1',
            shiftId: 'shift-1',
            attendanceMode: 'FIXED_SHIFT',
            resolvedShiftSnap: { durationMinutes: 480 },
          }),
          listEmployeePunchesForContext: async () => ({
            latestPunch: {
              punchId: 'punch-in-1',
              punchedAt: checkInTime,
              fsmState: 'CHECKED_IN',
              debounced: false,
            },
            dayPunches: [
              {
                punchId: 'punch-in-1',
                punchedAt: checkInTime,
                fsmState: 'CHECKED_IN',
                debounced: false,
              },
            ],
          }),
          createIdempotentPunch,
          upsertDailyAttendanceSummary,
          markRawLogStatus,
        },
      );

      expect(result.status).toBe('MAPPED');
      expect(result.fsmState).toBe('CHECKED_OUT');
      expect(result.debounced).toBe(false);
      expect(createIdempotentPunch).toHaveBeenCalledWith(
        expect.objectContaining({
          shiftId: 'shift-1',
          dailySchedId: 'sched-daily-1',
          fsmState: 'CHECKED_OUT',
          debounced: false,
          overtimeMinutes: 60, // 540 worked - 480 shift
        }),
      );
      expect(upsertDailyAttendanceSummary).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TEST_TENANT_ID,
          employeeId: 'emp-1',
          attendanceMode: 'FIXED_SHIFT',
          scanCount: 2,
          presentDayFraction: '1.00',
          halfDayFlag: false,
          workedMinutes: 540,
          dayNormalMinutes: 480,
          dayOtMinutes: 60,
        }),
      );

      // Verify 120s debounce holds previous state without advancing FSM
      const debounced = evaluateBiometricFsmTransition({
        previousState: 'CHECKED_IN',
        previousPunchedAt: checkInTime,
        currentPunchedAt: new Date(checkInTime.getTime() + 45_000),
      });
      expect(debounced).toEqual({
        fsmState: 'CHECKED_IN',
        debounced: true,
        requiresCheckoutAutoReg: false,
      });
    });
  });

  describe('payroll-pdf-generate (#239 Finding #1)', () => {
    it('loads locked Payslip + LineItems + NBC FX rate, renders exact integer KHR amounts, uploads to tenants/{id}/payslips/..., and updates pdfObjectKey', async () => {
      const updatePdfObjectKey = vi.fn(async () => undefined);
      let capturedRenderInput: ExactKhrPayslipRenderInput | null = null;

      const result = await processPayrollPdfGenerateJob(
        {
          id: 'pdf-1',
          data: {
            tenantId: SAMPLE_LOCKED_PAYSLIP.tenantId,
            cycleId: SAMPLE_LOCKED_PAYSLIP.cycleId,
            employeeId: SAMPLE_LOCKED_PAYSLIP.employeeId,
            payslipSeq: 7,
          },
        },
        {
          renderer: {
            renderPayslipPdf: async (input) => {
              capturedRenderInput = input;
              return Buffer.from('%PDF-1.4 real-payslip');
            },
          },
          storage: {
            putObject: async ({ key, body }) => ({
              objectKey: key,
              sizeBytes: body.byteLength,
            }),
          },
          payslips: {
            findLockedPayslip: async () => SAMPLE_LOCKED_PAYSLIP,
            updatePdfObjectKey,
          },
        },
      );

      const expectedKey = `tenants/${SAMPLE_LOCKED_PAYSLIP.tenantId}/payslips/${SAMPLE_LOCKED_PAYSLIP.cycleId}/payslip-7.pdf`;
      expect(result.pdfObjectKey).toBe(expectedKey);
      expect(capturedRenderInput).not.toBeNull();
      expect(capturedRenderInput!.nbcFxRate).toBe(4065);
      expect(capturedRenderInput!.companyNameKh).toBe('សិប្បកម្ម ជេអិល');
      expect(capturedRenderInput!.employeeCode).toBe('JL-007');
      expect(capturedRenderInput!.baseSalaryKhr).toBe(1626000);
      expect(capturedRenderInput!.dayOtPayKhr).toBe(243900);
      expect(capturedRenderInput!.nightOtPayKhr).toBe(100000);
      expect(capturedRenderInput!.allowancesKhr).toBe(62600);
      expect(capturedRenderInput!.grossPayKhr).toBe(2032500);
      expect(capturedRenderInput!.gdtTosKhr).toBe(26625);
      expect(capturedRenderInput!.totalDeductionsKhr).toBe(
        40650 + 26625 + 50000 + 25000,
      );
      expect(capturedRenderInput!.netPayKhr).toBe(1890200);
      expect(updatePdfObjectKey).toHaveBeenCalledWith({
        tenantId: SAMPLE_LOCKED_PAYSLIP.tenantId,
        cycleId: SAMPLE_LOCKED_PAYSLIP.cycleId,
        payslipSeq: 7,
        pdfObjectKey: expectedKey,
      });
    });

    it('NEVER falls back to $0.00 or hardcoded 4100 FX when payslip is missing, unlocked, or FX rate is invalid', async () => {
      await expect(
        processPayrollPdfGenerateJob(
          {
            id: 'pdf-missing',
            data: {
              tenantId: SAMPLE_LOCKED_PAYSLIP.tenantId,
              cycleId: SAMPLE_LOCKED_PAYSLIP.cycleId,
              employeeId: SAMPLE_LOCKED_PAYSLIP.employeeId,
              payslipSeq: 99,
            },
          },
          {
            renderer: { renderPayslipPdf: vi.fn() },
            storage: { putObject: vi.fn() },
            payslips: {
              findLockedPayslip: async () => null,
              updatePdfObjectKey: vi.fn(),
            },
          },
        ),
      ).rejects.toThrow('Locked payslip not found');

      expect(() =>
        buildPayslipRenderInputFromSnapshot({
          ...SAMPLE_LOCKED_PAYSLIP,
          cycleStatus: 'DRAFT',
          payslipStatus: 'CALCULATED',
        }),
      ).toThrow('unlocked payroll cycle');

      for (const badFx of ['', '0', '-4100', 'NaN']) {
        expect(() =>
          buildPayslipRenderInputFromSnapshot({
            ...SAMPLE_LOCKED_PAYSLIP,
            nbcUsdKhrRate: badFx,
          }),
        ).toThrow(/FX rate/);
      }
    });
  });

  describe('cv-eval-local (#241 Finding #2)', () => {
    it('maps scoreToRankTier strictly to canonical RankTier (A | B | C | D) and computes real 3-signal hybrid scores', async () => {
      expect(scoreToRankTier(92, true)).toBe('A');
      expect(scoreToRankTier(70, true)).toBe('B');
      expect(scoreToRankTier(55, true)).toBe('C');
      expect(scoreToRankTier(40, true)).toBe('D');
      expect(scoreToRankTier(95, false)).toBe('D');

      const saveScore = vi.fn(async (_input: CvEvalSaveInput) => undefined);
      const result = await processCvEvalLocalJob(
        {
          id: 'cv-1',
          data: {
            tenantId: TEST_TENANT_ID,
            applicationId: 'app-1',
            jobId: 'job-1',
            requiredSkills: ['TypeScript', 'PostgreSQL', 'NestJS', 'Kubernetes'],
            cvText:
              'Experienced backend engineer with TypeScript, NestJS and PostgreSQL multi-tenant architecture.',
          },
        },
        {
          loadJobContext: async () => ({
            jobTitle: 'Senior Backend TypeScript Engineer',
            requiredSkills: ['TypeScript', 'PostgreSQL', 'NestJS', 'Kubernetes'],
            rubricWeights: {
              detWeight: 0.45,
              bm25Weight: 0.3,
              semanticWeight: 0.25,
            },
          }),
          saveScore,
        },
      );

      expect(result.score).toBe(75);
      expect(result.matchedSkills).toEqual([
        'TypeScript',
        'PostgreSQL',
        'NestJS',
      ]);
      expect(result.missingSkills).toEqual(['Kubernetes']);
      expect(['A', 'B', 'C', 'D']).toContain(result.rankTier);
      expect(result.detScore).toBeGreaterThan(0);
      expect(result.bm25Score).toBeGreaterThan(0);
      expect(result.semanticScore).toBeGreaterThan(0);
      expect(result.compositeScore).toBeGreaterThan(0);

      expect(saveScore).toHaveBeenCalledWith(
        expect.objectContaining({
          detScore: result.detScore,
          bm25Score: result.bm25Score,
          semanticScore: result.semanticScore,
          compositeScore: result.compositeScore,
          rankTier: result.rankTier,
          cvEmbedding: expect.any(Array),
        }),
      );
      expect(saveScore.mock.calls[0]?.[0]?.cvEmbedding).toHaveLength(
        384,
      );
    });
  });

  it('report-exports defaults to executive styled .xlsx (PK\\x03\\x04) and supports format="csv" with UTF-8 BOM + CWE-1236 neutralization and cross-tenant isolation', async () => {
    const csvBuf = buildCsvBuffer(
      ['name', 'note'],
      [
        { name: '=SUM(A1:A2)', note: 'សួស្តី' },
        { name: ' =1+1', note: '\t+1' },
      ],
    );
    expect(csvBuf[0]).toBe(0xef);
    expect(csvBuf[1]).toBe(0xbb);
    expect(csvBuf[2]).toBe(0xbf);
    const csv = csvBuf.toString('utf8');
    expect(csv.startsWith(UTF8_BOM)).toBe(true);
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain("' =1+1");
    expect(csv).toContain("'\t+1");
    expect(csv).toContain('សួស្តី');

    const putObject = vi.fn(
      async ({
        key,
        body,
      }: {
        key: string;
        body: Buffer;
        contentType: string;
        tenantId: string;
      }) => ({
        objectKey: key,
        sizeBytes: body.byteLength,
      }),
    );

    const xlsxResult = await processReportExportsJob(
      {
        id: 'exp-1',
        data: {
          tenantId: TEST_TENANT_ID,
          exportId: 'e-1',
          reportType: 'payroll summary',
          columns: ['name'],
          rows: [{ name: 'Alice' }],
        },
      },
      { putObject },
    );

    expect(xlsxResult.format).toBe('xlsx');
    expect(xlsxResult.contentType).toBe(XLSX_MIME_TYPE);
    expect(xlsxResult.objectKey).toBe(
      `tenants/${TEST_TENANT_ID}/exports/payroll_summary-e-1.xlsx`,
    );
    expect(putObject).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TEST_TENANT_ID,
        key: `tenants/${TEST_TENANT_ID}/exports/payroll_summary-e-1.xlsx`,
        contentType: XLSX_MIME_TYPE,
      }),
    );
    const uploadedXlsx = putObject.mock.calls[0]?.[0]?.body as Buffer;
    expect(
      uploadedXlsx.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
    ).toBe(true);
    expect(xlsxResult.rowCount).toBe(1);

    const csvResult = await processReportExportsJob(
      {
        id: 'exp-1-csv',
        data: {
          tenantId: TEST_TENANT_ID,
          exportId: 'e-1',
          reportType: 'payroll summary',
          format: 'csv',
          columns: ['name'],
          rows: [{ name: 'Alice' }],
        },
      },
      { putObject },
    );
    expect(csvResult.format).toBe('csv');
    expect(csvResult.contentType).toBe(CSV_MIME_TYPE);
    expect(csvResult.objectKey).toBe(
      `tenants/${TEST_TENANT_ID}/exports/payroll_summary-e-1.csv`,
    );

    await expect(
      processReportExportsJob(
        {
          id: 'exp-cross-tenant',
          data: {
            tenantId: TEST_TENANT_ID,
            exportId: 'e-2',
            reportType: 'payroll',
            columns: ['name'],
            rows: [{ name: 'Eve' }],
            objectKey: `tenants/${OTHER_TENANT_ID}/exports/stolen.xlsx`,
          },
        },
        { putObject },
      ),
    ).rejects.toThrow();
  });

  describe('notifications-dispatch (#240 #2, #241 #1, #6, #12)', () => {
    it('fails closed when FieldEncryptionService is missing for encrypted tenant botTokenEnc and falls back to platform token only when null', () => {
      expect(() =>
        resolveTenantTelegramBotToken({
          config: { botTokenEnc: 'v2:iv:tag:ct', isEnabled: true },
          decryptToken: null,
          platformBotToken: 'platform-bot-token',
        }),
      ).toThrow('FieldEncryptionService is required');

      // Disabled tenant bot config must NOT fall back to platform bot
      expect(
        resolveTenantTelegramBotToken({
          config: { botTokenEnc: 'v2:iv:tag:ct', isEnabled: false },
          decryptToken: () => 'decrypted-token',
          platformBotToken: 'platform-bot-token',
        }),
      ).toBeNull();

      // Null tenant config falls back to TELEGRAM_PLATFORM_BOT_TOKEN
      expect(
        resolveTenantTelegramBotToken({
          config: null,
          decryptToken: null,
          platformBotToken: 'platform-bot-token',
        }),
      ).toBe('platform-bot-token');
    });

    it('scrubs payloadJson.otp upon SENT and signs WEBHOOK deliveries with HMAC-SHA256 via DNS egress validation', async () => {
      expect(
        scrubOutboxPayload({
          otp: '482910',
          expiresInSeconds: 300,
          text: 'Your code is 482910',
        }),
      ).toEqual({
        expiresInSeconds: 300,
        text: 'Your code is [REDACTED]',
        otpRedacted: true,
      });

      const markSent = vi.fn(
        async (
          _tenantId: string,
          _outboxId: string,
          _scrubbed: Record<string, unknown>,
        ) => undefined,
      );
      const sendTelegramMessage = vi.fn(async () => undefined);
      const sendWebhook = vi.fn(
        async (_input: WebhookDispatchInput) => undefined,
      );
      const validateOutboundUrl = vi.fn(async () => ({ allowed: true }));

      const res = await processNotificationsDispatchJob(
        { id: 'ntf-ok', data: { tenantId: TEST_TENANT_ID } },
        {
          claimPendingOutbox: async () => [
            {
              outboxId: 'out-otp',
              tenantId: TEST_TENANT_ID,
              chatId: '998877',
              messageType: 'PASSWORD_RESET_OTP',
              payloadJson: { otp: '654321', expiresInSeconds: 300 },
              retryCount: 0,
            },
            {
              outboxId: 'out-hook',
              tenantId: TEST_TENANT_ID,
              chatId: 'https://hooks.example.com/payroll',
              messageType: 'WEBHOOK:PAYROLL_LOCKED',
              payloadJson: {
                channel: 'WEBHOOK',
                cycleId: 'cyc-1',
                webhookSecret: 'whsec_test_123',
              },
              retryCount: 0,
            },
          ],
          getBotToken: async () => '123456:ValidBotToken',
          validateOutboundUrl,
          markSent,
          markRetryOrFailed: vi.fn(),
          sendTelegramMessage,
          sendWebhook,
        },
      );

      expect(res.sent).toBe(2);
      expect(res.failed).toBe(0);
      expect(validateOutboundUrl).toHaveBeenCalledWith(
        'https://hooks.example.com/payroll',
      );

      // Verify OTP was sent to Telegram and then scrubbed before persisting SENT
      expect(sendTelegramMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          chatId: '998877',
          formattedText: expect.stringContaining('654321'),
        }),
      );
      const otpSavedPayload = markSent.mock.calls[0]![2];
      expect('otp' in otpSavedPayload).toBe(false);
      expect(otpSavedPayload.otpRedacted).toBe(true);

      // Verify webhook HMAC-SHA256 X-Nexhr-Signature-256 matches rawBody + timestamp
      const webhookArg = sendWebhook.mock.calls[0]![0];
      const ts = webhookArg.headers['X-Nexhr-Timestamp'];
      expect(webhookArg.headers['X-Nexhr-Signature-256']).toBe(
        computeWebhookHmacSignature('whsec_test_123', ts, webhookArg.rawBody),
      );
    });

    it('enforces SSRF guard, schedules delayed retry jobs for PENDING retries, and transitions exhausted retries to DEAD_LETTER', async () => {
      expect(() =>
        assertSafeOutboundUrl('http://api.telegram.org/sendMessage'),
      ).toThrow();
      expect(() =>
        assertSafeOutboundUrl('https://169.254.169.254/latest/meta-data'),
      ).toThrow();
      expect(() => assertSafeOutboundUrl('https://127.0.0.1/hook')).toThrow();
      expect(() => assertSafeOutboundUrl('https://[::1]/hook')).toThrow();
      expect(() => assertSafeOutboundUrl('https://[fe80::1]/hook')).toThrow();
      expect(() => assertSafeOutboundUrl('https://100.64.0.1/hook')).toThrow();
      expect(
        redactSecrets(
          'failed calling https://api.telegram.org/bot123456:ABCdef_99/sendMessage',
        ),
      ).toBe(
        'failed calling https://api.telegram.org/bot[REDACTED]/sendMessage',
      );
      expect(
        redactSecrets('Authorization: Bearer eyJhbGciOi.abc.def secret=shhh123'),
      ).toBe('Authorization: Bearer [REDACTED] secret=[REDACTED]');

      const markRetryOrFailed = vi.fn(async () => undefined);
      const scheduleRetryJob = vi.fn(async () => undefined);

      const res = await processNotificationsDispatchJob(
        { id: 'ntf-fail', data: { tenantId: TEST_TENANT_ID } },
        {
          claimPendingOutbox: async () => [
            {
              outboxId: 'out-retry',
              tenantId: TEST_TENANT_ID,
              chatId: '12345',
              messageType: 'PAYSLIP',
              payloadJson: { text: 'ready' },
              retryCount: 0,
              endpointUrl: 'https://127.0.0.1/ssrf',
            },
            {
              outboxId: 'out-dlq',
              tenantId: TEST_TENANT_ID,
              chatId: '12345',
              messageType: 'PAYSLIP',
              payloadJson: { text: 'exhausted' },
              retryCount: 4, // nextRetryCount = 5 -> DEAD_LETTER
              endpointUrl: 'https://127.0.0.1/ssrf',
            },
          ],
          markSent: vi.fn(async () => undefined),
          markRetryOrFailed,
          scheduleRetryJob,
          sendTelegramMessage: vi.fn(async () => undefined),
        },
      );

      expect(res.sent).toBe(0);
      expect(res.failed).toBe(2);
      expect(res.retriesScheduled).toBe(1);
      expect(res.deadLettered).toBe(1);

      expect(markRetryOrFailed).toHaveBeenNthCalledWith(
        1,
        TEST_TENANT_ID,
        'out-retry',
        1,
        expect.stringContaining('Blocked SSRF target host'),
        'PENDING',
        expect.any(Date),
      );
      expect(scheduleRetryJob).toHaveBeenCalledTimes(1);
      expect(scheduleRetryJob).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TEST_TENANT_ID,
          outboxId: 'out-retry',
          retryCount: 1,
          delayMs: computeOutboxBackoffMs(1),
        }),
      );

      expect(markRetryOrFailed).toHaveBeenNthCalledWith(
        2,
        TEST_TENANT_ID,
        'out-dlq',
        5,
        expect.stringContaining('Blocked SSRF target host'),
        'DEAD_LETTER',
        expect.any(Date),
      );
    });
  });

  describe('maintenance-worm, failure handlers & worker:liveness (#241 #15)', () => {
    it('detects broken SHA-256 hash chain links and writes signed Merkle checkpoint JSON to R2', async () => {
      const recordCheckpoint = vi.fn(async () => undefined);
      const uploadedObjects: Array<{ key: string; body: string }> = [];

      const res = await processMaintenanceWormJob(
        {
          id: 'worm-1',
          data: {
            tenantId: '11111111-1111-4111-8111-111111111111',
            anchorDate: '2026-12-24',
          },
        },
        {
          signingSecret: 'worm-test-signing-key',
          storage: {
            putObject: async ({ key, body }) => {
              uploadedObjects.push({ key, body: body.toString('utf8') });
              return { objectKey: key, sizeBytes: body.byteLength };
            },
          },
          listAuditChainRows: async () => [
            { auditId: 'a-1', tenantSeq: 1, prevHash: '0', rowHash: 'hash-1' },
            {
              auditId: 'a-2',
              tenantSeq: 2,
              prevHash: 'TAMPERED',
              rowHash: 'hash-2',
            },
          ],
          recordCheckpoint,
        },
      );

      expect(res.valid).toBe(false);
      expect(res.brokenAtAuditId).toBe('a-2');
      expect(res.merkleRoot).toBe(computeWormMerkleRoot(['hash-1', 'hash-2']));
      expect(res.anchorObjectKey).toBe(
        'tenants/11111111-1111-4111-8111-111111111111/worm-anchors/2026-12-24.json',
      );
      expect(uploadedObjects).toHaveLength(1);
      const parsedAnchor = JSON.parse(uploadedObjects[0].body) as Record<
        string,
        unknown
      >;
      expect(parsedAnchor).toMatchObject({
        schemaVersion: 1,
        tenantId: '11111111-1111-4111-8111-111111111111',
        anchorDate: '2026-12-24',
        valid: false,
        merkleRoot: res.merkleRoot,
        signatureHmacSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(recordCheckpoint).toHaveBeenCalledTimes(1);
    });

    it('attaches structured worker.on("failed") handlers with secret redaction and maintains Redis worker:liveness (EX 60)', async () => {
      const fakeWorker = Object.assign(new EventEmitter(), {
        name: 'notifications-dispatch',
      });
      const logs: StructuredWorkerFailureEvent[] = [];

      attachWorkerFailureHandlers(
        [fakeWorker as unknown as Parameters<typeof attachWorkerFailureHandlers>[0][number]],
        (entry) => logs.push(entry),
      );

      fakeWorker.emit(
        'failed',
        {
          id: 'job-99',
          name: 'outbox-retry',
          data: { tenantId: TEST_TENANT_ID },
          attemptsMade: 5,
          opts: { attempts: 5 },
        },
        new Error('POST https://api.telegram.org/bot999:SECRET_TOK/sendMessage 502'),
      );

      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        event: 'bullmq.job.failed',
        queue: 'notifications-dispatch',
        jobId: 'job-99',
        tenantId: TEST_TENANT_ID,
        exhausted: true,
        error: 'POST https://api.telegram.org/bot[REDACTED]/sendMessage 502',
      });

      const setMock = vi.fn(async () => 'OK');
      const quitMock = vi.fn(async () => 'OK');
      const liveness = await startWorkerLivenessHeartbeat(
        { set: setMock, quit: quitMock },
        ['attendance-ingest', 'payroll-pdf-generate'],
        60_000,
      );

      expect(setMock).toHaveBeenCalledWith(
        WORKER_LIVENESS_KEY,
        expect.stringContaining('"status":"alive"'),
        'EX',
        WORKER_LIVENESS_TTL_SECONDS,
      );
      await liveness.stop();
      expect(quitMock).toHaveBeenCalledTimes(1);
    });
  });

  describe('RLS canonical tenantId & poison payload guards (all 6 processors)', () => {
    it('rejects non-UUID tenantId across all 6 BullMQ processors', async () => {
      await expect(
        processAttendanceIngestJob(
          {
            id: 'bad-1',
            data: {
              tenantId: 'not-a-uuid',
              rawLogId: 'r1',
              deviceId: 'd1',
              deviceSn: 'sn1',
              enrollId: 1,
              deviceTime: '2026-12-23T08:00:00Z',
            },
          },
          {
            resolveEnrollment: vi.fn(),
            createIdempotentPunch: vi.fn(),
            markRawLogStatus: vi.fn(),
          },
        ),
      ).rejects.toThrow(/canonical UUID/i);

      await expect(
        processPayrollPdfGenerateJob(
          {
            id: 'bad-2',
            data: {
              tenantId: 'not-a-uuid',
              cycleId: 'c1',
              employeeId: 'e1',
              payslipSeq: 1,
            },
          },
          {
            renderer: { renderPayslipPdf: vi.fn() },
            storage: { putObject: vi.fn() },
            payslips: { findLockedPayslip: vi.fn(), updatePdfObjectKey: vi.fn() },
          },
        ),
      ).rejects.toThrow(/canonical UUID/i);

      await expect(
        processCvEvalLocalJob(
          {
            id: 'bad-3',
            data: {
              tenantId: 'not-a-uuid',
              applicationId: 'a1',
              jobId: 'j1',
              requiredSkills: [],
              cvText: 'text',
            },
          },
          { saveScore: vi.fn() },
        ),
      ).rejects.toThrow(/canonical UUID/i);

      await expect(
        processReportExportsJob(
          {
            id: 'bad-4',
            data: {
              tenantId: 'not-a-uuid',
              exportId: 'e1',
              reportType: 'payroll',
              columns: ['a'],
              rows: [],
            },
          },
          { putObject: vi.fn() },
        ),
      ).rejects.toThrow(/canonical UUID/i);

      await expect(
        processNotificationsDispatchJob(
          { id: 'bad-5', data: { tenantId: 'not-a-uuid' } },
          {
            claimPendingOutbox: vi.fn(),
            markSent: vi.fn(),
            markRetryOrFailed: vi.fn(),
            sendTelegramMessage: vi.fn(),
          },
        ),
      ).rejects.toThrow(/canonical UUID/i);

      await expect(
        processMaintenanceWormJob(
          { id: 'bad-6', data: { tenantId: 'not-a-uuid' } },
          { listAuditChainRows: vi.fn(), recordCheckpoint: vi.fn() },
        ),
      ).rejects.toThrow(/canonical UUID/i);
    });

    it('rejects malformed poison payloads cleanly', async () => {
      await expect(
        processAttendanceIngestJob(
          {
            id: 'poison-1',
            data: {
              tenantId: TEST_TENANT_ID,
              rawLogId: 'r1',
              deviceId: 'd1',
              deviceSn: 'sn1',
              enrollId: 1.5,
              deviceTime: '2026-12-23T08:00:00Z',
            },
          },
          {
            resolveEnrollment: vi.fn(),
            createIdempotentPunch: vi.fn(),
            markRawLogStatus: vi.fn(),
          },
        ),
      ).rejects.toThrow(/enrollId/);

      await expect(
        processPayrollPdfGenerateJob(
          {
            id: 'poison-2',
            data: {
              tenantId: TEST_TENANT_ID,
              cycleId: 'c1',
              employeeId: 'e1',
              payslipSeq: 0,
            },
          },
          {
            renderer: { renderPayslipPdf: vi.fn() },
            storage: { putObject: vi.fn() },
            payslips: { findLockedPayslip: vi.fn(), updatePdfObjectKey: vi.fn() },
          },
        ),
      ).rejects.toThrow(/payslipSeq/);

      await expect(
        processReportExportsJob(
          {
            id: 'poison-3',
            data: {
              tenantId: TEST_TENANT_ID,
              exportId: 'e1',
              reportType: 'payroll',
              columns: 'not-an-array' as unknown as string[],
              rows: [],
            },
          },
          { putObject: vi.fn() },
        ),
      ).rejects.toThrow(/columns/);
    });

    it('fails closed immediately with UnrecoverableError on missing, blank, or whitespace-padded tenantId across all 6 processors', async () => {
      const badTenants: unknown[] = [undefined, null, '', ` ${TEST_TENANT_ID} `];

      for (const badTenant of badTenants) {
        const tenantId = badTenant as string;
        await expect(
          processAttendanceIngestJob(
            {
              id: 'u-1',
              data: {
                tenantId,
                rawLogId: 'r1',
                deviceId: 'd1',
                deviceSn: 'sn1',
                enrollId: 1,
                deviceTime: '2026-12-23T08:00:00Z',
              },
            },
            {
              resolveEnrollment: vi.fn(),
              createIdempotentPunch: vi.fn(),
              markRawLogStatus: vi.fn(),
            },
          ),
        ).rejects.toThrow(UnrecoverableError);

        await expect(
          processPayrollPdfGenerateJob(
            {
              id: 'u-2',
              data: {
                tenantId,
                cycleId: SAMPLE_LOCKED_PAYSLIP.cycleId,
                employeeId: SAMPLE_LOCKED_PAYSLIP.employeeId,
                payslipSeq: 1,
              },
            },
            {
              renderer: { renderPayslipPdf: vi.fn() },
              storage: { putObject: vi.fn() },
              payslips: {
                findLockedPayslip: vi.fn(),
                updatePdfObjectKey: vi.fn(),
              },
            },
          ),
        ).rejects.toThrow(UnrecoverableError);

        await expect(
          processCvEvalLocalJob(
            {
              id: 'u-3',
              data: {
                tenantId,
                applicationId: 'a1',
                jobId: 'j1',
                requiredSkills: [],
                cvText: 'text',
              },
            },
            { saveScore: vi.fn() },
          ),
        ).rejects.toThrow(UnrecoverableError);

        await expect(
          processReportExportsJob(
            {
              id: 'u-4',
              data: {
                tenantId,
                exportId: 'e1',
                reportType: 'payroll',
                columns: ['a'],
                rows: [],
              },
            },
            { putObject: vi.fn() },
          ),
        ).rejects.toThrow(UnrecoverableError);

        await expect(
          processNotificationsDispatchJob(
            { id: 'u-5', data: { tenantId } },
            {
              claimPendingOutbox: vi.fn(),
              markSent: vi.fn(),
              markRetryOrFailed: vi.fn(),
              sendTelegramMessage: vi.fn(),
            },
          ),
        ).rejects.toThrow(UnrecoverableError);

        await expect(
          processMaintenanceWormJob(
            { id: 'u-6', data: { tenantId } },
            { listAuditChainRows: vi.fn(), recordCheckpoint: vi.fn() },
          ),
        ).rejects.toThrow(UnrecoverableError);
      }
    });
  });

  describe('Wave 5 Red-Team Hardening (RLS defense, SSRF, PII redaction, bounded caps, graceful drain)', () => {
    it('blocks VOIDED cycle with stale LOCKED payslip, cross-tenant/cross-employee snapshots, and invalid PDF magic bytes', async () => {
      expect(() =>
        buildPayslipRenderInputFromSnapshot({
          ...SAMPLE_LOCKED_PAYSLIP,
          cycleStatus: 'VOIDED',
          payslipStatus: 'LOCKED',
        }),
      ).toThrow(UnrecoverableError);

      // Invalid KHR salary field error must NOT echo raw salary value
      expect(() =>
        buildPayslipRenderInputFromSnapshot({
          ...SAMPLE_LOCKED_PAYSLIP,
          grossPayKhr: 'SECRET_SALARY_999999',
        }),
      ).toThrow(/Invalid KHR numeric amount/);
      try {
        buildPayslipRenderInputFromSnapshot({
          ...SAMPLE_LOCKED_PAYSLIP,
          grossPayKhr: 'SECRET_SALARY_999999',
        });
      } catch (err) {
        expect((err as Error).message).not.toContain('SECRET_SALARY_999999');
      }

      // Cross-tenant snapshot mismatch fails closed before rendering
      const renderMock = vi.fn();
      await expect(
        processPayrollPdfGenerateJob(
          {
            id: 'pdf-cross',
            data: {
              tenantId: TEST_TENANT_ID,
              cycleId: SAMPLE_LOCKED_PAYSLIP.cycleId,
              employeeId: SAMPLE_LOCKED_PAYSLIP.employeeId,
              payslipSeq: SAMPLE_LOCKED_PAYSLIP.payslipSeq,
            },
          },
          {
            renderer: { renderPayslipPdf: renderMock },
            storage: { putObject: vi.fn() },
            payslips: {
              findLockedPayslip: async () => ({
                ...SAMPLE_LOCKED_PAYSLIP,
                tenantId: OTHER_TENANT_ID,
              }),
              updatePdfObjectKey: vi.fn(),
            },
          },
        ),
      ).rejects.toThrow(UnrecoverableError);
      expect(renderMock).not.toHaveBeenCalled();

      // Corrupt non-PDF renderer output is rejected before storage write
      const putMock = vi.fn();
      await expect(
        processPayrollPdfGenerateJob(
          {
            id: 'pdf-bad-magic',
            data: {
              tenantId: TEST_TENANT_ID,
              cycleId: SAMPLE_LOCKED_PAYSLIP.cycleId,
              employeeId: SAMPLE_LOCKED_PAYSLIP.employeeId,
              payslipSeq: SAMPLE_LOCKED_PAYSLIP.payslipSeq,
            },
          },
          {
            renderer: {
              renderPayslipPdf: async () => Buffer.from('<html>not-a-pdf</html>'),
            },
            storage: { putObject: putMock },
            payslips: {
              findLockedPayslip: async () => SAMPLE_LOCKED_PAYSLIP,
              updatePdfObjectKey: vi.fn(),
            },
          },
        ),
      ).rejects.toThrow(/invalid PDF payload/i);
      expect(putMock).not.toHaveBeenCalled();
    });

    it('enforces CV text & skills size bounds, attendance negative enrollId/invalid deviceTime, and WORM anchorDate validation', async () => {
      await expect(
        processCvEvalLocalJob(
          {
            id: 'cv-oversized',
            data: {
              tenantId: TEST_TENANT_ID,
              applicationId: 'app-1',
              jobId: 'job-1',
              requiredSkills: ['TS'],
              cvText: 'a'.repeat(MAX_CV_TEXT_CHARS + 1),
            },
          },
          { saveScore: vi.fn() },
        ),
      ).rejects.toThrow(UnrecoverableError);

      await expect(
        processCvEvalLocalJob(
          {
            id: 'cv-too-many-skills',
            data: {
              tenantId: TEST_TENANT_ID,
              applicationId: 'app-1',
              jobId: 'job-1',
              requiredSkills: Array.from(
                { length: MAX_REQUIRED_SKILLS + 1 },
                (_, i) => `skill-${i}`,
              ),
              cvText: 'TS',
            },
          },
          { saveScore: vi.fn() },
        ),
      ).rejects.toThrow(UnrecoverableError);

      await expect(
        processAttendanceIngestJob(
          {
            id: 'att-neg-enroll',
            data: {
              tenantId: TEST_TENANT_ID,
              rawLogId: 'r1',
              deviceId: 'd1',
              deviceSn: 'sn1',
              enrollId: -5,
              deviceTime: '2026-12-23T08:00:00Z',
            },
          },
          {
            resolveEnrollment: vi.fn(),
            createIdempotentPunch: vi.fn(),
            markRawLogStatus: vi.fn(),
          },
        ),
      ).rejects.toThrow(UnrecoverableError);

      await expect(
        processAttendanceIngestJob(
          {
            id: 'att-bad-time',
            data: {
              tenantId: TEST_TENANT_ID,
              rawLogId: 'r1',
              deviceId: 'd1',
              deviceSn: 'sn1',
              enrollId: 10,
              deviceTime: 'not-a-timestamp',
            },
          },
          {
            resolveEnrollment: async () => ({
              employeeId: 'emp-1',
              branchId: 'br-1',
              enrollmentId: 'enr-1',
            }),
            createIdempotentPunch: vi.fn(),
            markRawLogStatus: vi.fn(),
          },
        ),
      ).rejects.toThrow(UnrecoverableError);

      await expect(
        processMaintenanceWormJob(
          {
            id: 'worm-bad-date',
            data: {
              tenantId: TEST_TENANT_ID,
              anchorDate: '2026-02-30',
            },
          },
          { listAuditChainRows: vi.fn(), recordCheckpoint: vi.fn() },
        ),
      ).rejects.toThrow(UnrecoverableError);

      expect(
        verifyWormHashChain([
          { auditId: 'a-0', tenantSeq: 1, prevHash: '0', rowHash: '' },
        ]),
      ).toMatchObject({ valid: false, brokenAtAuditId: 'a-0' });
    });

    it('blocks IPv4-mapped IPv6/internal SSRF, cross-tenant outbox rows, scrubs dead-letter OTPs, and redacts URL credentials/JWTs/PII', async () => {
      expect(() =>
        assertSafeOutboundUrl('https://[::ffff:127.0.0.1]/hook'),
      ).toThrow();
      expect(() => assertSafeOutboundUrl('https://[::]/hook')).toThrow();
      expect(() => assertSafeOutboundUrl('https://0.1.2.3/hook')).toThrow();
      expect(() => assertSafeOutboundUrl('https://redis/hook')).toThrow();
      expect(() => assertSafeOutboundUrl('https://postgres/hook')).toThrow();
      expect(() =>
        assertSafeOutboundUrl('https://user:pass@hooks.example.com/hook'),
      ).toThrow();
      expect(() =>
        assertSafeOutboundUrl('https://[fe90::1]/hook'),
      ).toThrow();

      const redacted = redactSecrets(
        'connect rediss://default:s3cr3t@redis.internal:6380 failed for alice@example.com gross_pay=5000000 otp=482910 eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123456',
      );
      expect(redacted).not.toContain('s3cr3t');
      expect(redacted).not.toContain('alice@example.com');
      expect(redacted).not.toContain('5000000');
      expect(redacted).not.toContain('482910');
      expect(redacted).not.toContain('signature123456');

      // Cross-tenant outbox row rejected immediately without dispatch
      const sendTelegram = vi.fn();
      await expect(
        processNotificationsDispatchJob(
          { id: 'ntf-cross', data: { tenantId: TEST_TENANT_ID } },
          {
            claimPendingOutbox: async () => [
              {
                outboxId: 'out-x',
                tenantId: OTHER_TENANT_ID,
                chatId: '999',
                messageType: 'PAYSLIP',
                payloadJson: { text: 'leaked' },
                retryCount: 0,
              },
            ],
            markSent: vi.fn(),
            markRetryOrFailed: vi.fn(),
            sendTelegramMessage: sendTelegram,
          },
        ),
      ).rejects.toThrow(UnrecoverableError);
      expect(sendTelegram).not.toHaveBeenCalled();

      // Dead-lettered OTP invokes scrubDeadLetterPayload and never leaks raw OTP in safeError
      const scrubDeadLetterPayload = vi.fn(
        async (
          _tenantId: string,
          _outboxId: string,
          _scrubbed: Record<string, unknown>,
        ) => undefined,
      );
      const markRetryOrFailed = vi.fn(
        async (
          _tenantId: string,
          _outboxId: string,
          _nextRetry: number,
          _safeError: string,
          _nextStatus: 'PENDING' | 'DEAD_LETTER',
          _nextAttemptAt: Date,
        ) => undefined,
      );
      await processNotificationsDispatchJob(
        { id: 'ntf-dlq-otp', data: { tenantId: TEST_TENANT_ID } },
        {
          claimPendingOutbox: async () => [
            {
              outboxId: 'out-otp-dlq',
              tenantId: TEST_TENANT_ID,
              chatId: '12345',
              messageType: 'PASSWORD_RESET_OTP',
              payloadJson: { otp: '778899', text: 'Code 778899' },
              retryCount: 4,
            },
          ],
          getBotToken: async () => '12345:Tok',
          markSent: vi.fn(),
          markRetryOrFailed,
          scrubDeadLetterPayload,
          sendTelegramMessage: async () => {
            throw new Error('Upstream rejected message containing 778899');
          },
        },
      );

      expect(markRetryOrFailed.mock.calls[0]?.[3]).not.toContain('778899');
      expect(scrubDeadLetterPayload).toHaveBeenCalledWith(
        TEST_TENANT_ID,
        'out-otp-dlq',
        expect.objectContaining({
          otpRedacted: true,
          text: 'Code [REDACTED]',
        }),
      );
      expect(
        'otp' in (scrubDeadLetterPayload.mock.calls[0]?.[2] ?? {}),
      ).toBe(false);
    });

    it('drops non-UUID tenantId in failure logs, logs stalled jobs, cleans liveness key on drain/stop, and gracefully drains on SIGTERM', async () => {
      const fakeWorker = Object.assign(new EventEmitter(), {
        name: 'payroll-pdf-generate',
      });
      const events: StructuredWorkerFailureEvent[] = [];

      attachWorkerFailureHandlers(
        [
          fakeWorker as unknown as Parameters<
            typeof attachWorkerFailureHandlers
          >[0][number],
        ],
        (entry) => events.push(entry),
      );

      fakeWorker.emit(
        'failed',
        {
          id: 'job-pii',
          name: 'render',
          data: { tenantId: 'alice.secret@company.com' },
          attemptsMade: 1,
          opts: { attempts: 3 },
        },
        new Error('gross_pay=4000000 failed'),
      );
      fakeWorker.emit('stalled', 'job-stalled-1');

      expect(events).toHaveLength(2);
      expect(events[0].tenantId).toBeNull();
      expect(events[0].error).not.toContain('4000000');
      expect(events[1]).toMatchObject({
        level: 'warn',
        event: 'bullmq.job.stalled',
        jobId: 'job-stalled-1',
      });

      // Liveness markDraining + stop delete key & quit Redis
      const setMock = vi.fn(async () => 'OK');
      const delMock = vi.fn(async () => 1);
      const quitMock = vi.fn(async () => 'OK');
      const liveness = await startWorkerLivenessHeartbeat(
        { set: setMock, del: delMock, quit: quitMock },
        ['attendance-ingest'],
        60_000,
      );

      const order: string[] = [];
      const closeWorker = vi.fn(async () => {
        order.push('worker.close');
      });
      const closeApp = vi.fn(async () => {
        order.push('app.close');
      });

      const shutdown = createGracefulWorkerShutdown({
        workers: [{ name: 'attendance-ingest', close: closeWorker }],
        liveness: {
          markDraining: async () => {
            order.push('liveness.markDraining');
            await liveness.markDraining();
          },
          stop: async () => {
            order.push('liveness.stop');
            await liveness.stop();
          },
        },
        app: { close: closeApp },
        drainTimeoutMs: 5_000,
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });

      // Duplicate signals are idempotent (drain executes once)
      const [code1, code2] = await Promise.all([
        shutdown('SIGTERM'),
        shutdown('SIGINT'),
      ]);
      expect(code1).toBe(0);
      expect(code2).toBe(0);
      expect(order).toEqual([
        'liveness.markDraining',
        'worker.close',
        'liveness.stop',
        'app.close',
      ]);
      expect(setMock).toHaveBeenLastCalledWith(
        WORKER_LIVENESS_KEY,
        expect.stringContaining('"status":"draining"'),
        'EX',
        WORKER_LIVENESS_DRAINING_TTL_SECONDS,
      );
      expect(delMock).toHaveBeenCalledWith(WORKER_LIVENESS_KEY);
      expect(quitMock).toHaveBeenCalledTimes(1);
      expect(closeWorker).toHaveBeenCalledTimes(1);
      expect(closeApp).toHaveBeenCalledTimes(1);

      // Hung worker triggers bounded timeout and force-close (exit code 1)
      const hungClose = vi.fn(async (force?: boolean) => {
        if (!force) {
          await new Promise(() => undefined); // hangs forever
        }
      });
      const timedOutShutdown = createGracefulWorkerShutdown({
        workers: [{ name: 'stuck-worker', close: hungClose }],
        liveness: { markDraining: vi.fn(async () => undefined), stop: vi.fn(async () => undefined) },
        app: { close: vi.fn(async () => undefined) },
        drainTimeoutMs: 25,
        logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
      });

      const timeoutCode = await timedOutShutdown('SIGTERM');
      expect(timeoutCode).toBe(1);
      expect(hungClose).toHaveBeenCalledWith(true);
    });
  });

  describe('DEF-M10-001: Overnight duty lookback & strict Art. 144 22:00-05:00 nightMinutes2205', () => {
    function makeIngestHarness(
      inPunch: { punchId: string; punchedAt: Date },
      requiredMinutes: number,
    ) {
      const upsertDailyAttendanceSummary = vi.fn(async () => undefined);
      const createIdempotentPunch = vi.fn(async () => ({
        punchId: 'punch-out',
        duplicate: false,
      }));
      const findDailySchedule = vi.fn(async () => ({
        dailySchedId: 'sched-1',
        shiftId: 'shift-overnight',
        attendanceMode: 'FIXED_SHIFT' as const,
        resolvedShiftSnap: { durationMinutes: requiredMinutes },
        isNight2205: true,
        dutyInstanceId: 'duty-1',
      }));
      const port = {
        resolveEnrollment: vi.fn(async () => ({
          employeeId: 'emp-1',
          branchId: 'br-1',
          enrollmentId: 'enr-1',
        })),
        findDailySchedule,
        listEmployeePunchesForContext: vi.fn(async () => ({
          latestPunch: {
            punchId: inPunch.punchId,
            punchedAt: inPunch.punchedAt,
            fsmState: 'CHECKED_IN' as const,
            debounced: false,
          },
          dayPunches: [
            {
              punchId: inPunch.punchId,
              punchedAt: inPunch.punchedAt,
              fsmState: 'CHECKED_IN' as const,
              debounced: false,
            },
          ],
        })),
        createIdempotentPunch,
        upsertDailyAttendanceSummary,
        createAttendanceException: vi.fn(async () => undefined),
        markRawLogStatus: vi.fn(async () => undefined),
      };
      return { port, findDailySchedule, createIdempotentPunch, upsertDailyAttendanceSummary };
    }

    it('computes 240m worked / 240m night for 22:30 ICT -> 02:30 ICT anchored to prior workDate', async () => {
      // 2026-12-01 22:30 ICT = 2026-12-01T15:30:00Z
      // 2026-12-02 02:30 ICT = 2026-12-01T19:30:00Z
      const h = makeIngestHarness(
        { punchId: 'p-in', punchedAt: new Date('2026-12-01T15:30:00.000Z') },
        240,
      );
      const res = await processAttendanceIngestJob(
        {
          id: 'job-ov-1',
          data: {
            tenantId: TEST_TENANT_ID,
            rawLogId: 'raw-ov-1',
            deviceId: 'dev-1',
            deviceSn: 'SN1',
            enrollId: 7,
            deviceTime: '2026-12-01T19:30:00.000Z',
          },
        },
        h.port,
      );

      expect(res.fsmState).toBe('CHECKED_OUT');
      expect(h.findDailySchedule).toHaveBeenCalledWith(
        TEST_TENANT_ID,
        'emp-1',
        new Date('2026-12-01T00:00:00.000Z'),
      );
      const summary = h.upsertDailyAttendanceSummary.mock.calls[0][0];
      expect(summary.workDate).toEqual(new Date('2026-12-01T00:00:00.000Z'));
      expect(summary.workedMinutes).toBe(240);
      expect(summary.night2205NormalMinutes + summary.nightOt2205Minutes).toBe(240);
      expect(h.createIdempotentPunch.mock.calls[0][0].nightMinutes2205).toBe(240);
    });

    it('computes 840m worked / 420m night (strictly 22:00-05:00) for 17:30 ICT -> 07:30 ICT', async () => {
      // 2026-12-01 17:30 ICT = 2026-12-01T10:30:00Z
      // 2026-12-02 07:30 ICT = 2026-12-02T00:30:00Z
      const h = makeIngestHarness(
        { punchId: 'p-in-14h', punchedAt: new Date('2026-12-01T10:30:00.000Z') },
        840,
      );
      const res = await processAttendanceIngestJob(
        {
          id: 'job-ov-2',
          data: {
            tenantId: TEST_TENANT_ID,
            rawLogId: 'raw-ov-2',
            deviceId: 'dev-1',
            deviceSn: 'SN1',
            enrollId: 7,
            deviceTime: '2026-12-02T00:30:00.000Z',
          },
        },
        h.port,
      );

      expect(res.fsmState).toBe('CHECKED_OUT');
      const summary = h.upsertDailyAttendanceSummary.mock.calls[0][0];
      expect(summary.workDate).toEqual(new Date('2026-12-01T00:00:00.000Z'));
      expect(summary.workedMinutes).toBe(840);
      expect(summary.night2205NormalMinutes + summary.nightOt2205Minutes).toBe(420);
      expect(h.createIdempotentPunch.mock.calls[0][0].nightMinutes2205).toBe(420);
    });

    it('computes 0m night for daytime 08:00 ICT -> 17:00 ICT', async () => {
      // 2026-12-01 08:00 ICT = 2026-12-01T01:00:00Z
      // 2026-12-01 17:00 ICT = 2026-12-01T10:00:00Z
      const h = makeIngestHarness(
        { punchId: 'p-in-day', punchedAt: new Date('2026-12-01T01:00:00.000Z') },
        540,
      );
      const res = await processAttendanceIngestJob(
        {
          id: 'job-day-1',
          data: {
            tenantId: TEST_TENANT_ID,
            rawLogId: 'raw-day-1',
            deviceId: 'dev-1',
            deviceSn: 'SN1',
            enrollId: 7,
            deviceTime: '2026-12-01T10:00:00.000Z',
          },
        },
        h.port,
      );

      expect(res.fsmState).toBe('CHECKED_OUT');
      const summary = h.upsertDailyAttendanceSummary.mock.calls[0][0];
      expect(summary.workedMinutes).toBe(540);
      expect(summary.night2205NormalMinutes + summary.nightOt2205Minutes).toBe(0);
      expect(h.createIdempotentPunch.mock.calls[0][0].nightMinutes2205).toBe(0);
    });
  });
});
