import { EventEmitter } from 'node:events';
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
  buildPayslipRenderInputFromSnapshot,
  computeOutboxBackoffMs,
  computeWebhookHmacSignature,
  computeWormMerkleRoot,
  evaluateBiometricFsmTransition,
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
  type CvEvalSaveInput,
  type ExactKhrPayslipRenderInput,
  type LockedPayslipSnapshot,
  type WebhookDispatchInput,
} from './processors';
import {
  WORKER_LIVENESS_KEY,
  WORKER_LIVENESS_TTL_SECONDS,
  attachWorkerFailureHandlers,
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

  it('rejects invalid Redis db indexes in REDIS_URL', () => {
    expect(() => parseRedisConnectionOptions('redis://localhost:6379/abc')).toThrow(
      'Invalid Redis db index',
    );
    expect(() => parseRedisConnectionOptions('redis://localhost:6379/-1')).toThrow(
      'Invalid Redis db index',
    );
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

  it('report-exports neutralizes CSV formula injection and stores object', async () => {
    const csv = buildCsvBuffer(
      ['name', 'note'],
      [{ name: '=SUM(A1:A2)', note: 'សួស្តី' }],
    ).toString('utf8');
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).toContain('សួស្តី');

    const putObject = vi.fn(async ({ key, body }: { key: string; body: Buffer }) => ({
      objectKey: key,
      sizeBytes: body.byteLength,
    }));

    const result = await processReportExportsJob(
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

    expect(result.objectKey).toBe(
      `tenants/${TEST_TENANT_ID}/exports/payroll_summary-e-1.csv`,
    );
    expect(putObject).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TEST_TENANT_ID,
        key: `tenants/${TEST_TENANT_ID}/exports/payroll_summary-e-1.csv`,
      }),
    );
    expect(result.rowCount).toBe(1);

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
            objectKey: `tenants/${OTHER_TENANT_ID}/exports/stolen.csv`,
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
  });
});
