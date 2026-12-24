import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext, Type } from '@nestjs/common';
import { Worker, type ConnectionOptions } from 'bullmq';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { AppModule } from './app.module';
import { TenantPrismaService } from './core/prisma/tenant-prisma.service';
import { R2StorageService } from './core/storage/r2-storage.service';
import { TypstPayslipService, type PayslipRenderInput } from './core/typst/typst-payslip.service';
import { FieldEncryptionService } from './core/crypto/field-encryption.service';
import {
  BULLMQ_QUEUE_CONCURRENCY,
  BULLMQ_QUEUE_SPECS,
  parseRedisConnectionOptions,
  routeQueueJob,
  type QueueProcessorRegistry,
} from './worker/worker-queues';
import {
  assertSafeOutboundUrl,
  processAttendanceIngestJob,
  processCvEvalLocalJob,
  processMaintenanceWormJob,
  processNotificationsDispatchJob,
  processPayrollPdfGenerateJob,
  processReportExportsJob,
  type AttendanceIngestJobData,
  type CvEvalLocalJobData,
  type MaintenanceWormJobData,
  type NotificationDispatchJobData,
  type ObjectStoragePort,
  type PayrollPdfGenerateJobData,
  type ReportExportJobData,
  type TelegramOutboxRow,
  type TypstRendererPort,
} from './worker/processors';

export {
  BULLMQ_QUEUE_CONCURRENCY,
  BULLMQ_QUEUE_SPECS,
  parseRedisConnectionOptions,
  routeQueueJob,
};

function createLocalStorageFallback(): ObjectStoragePort {
  const baseDir = resolve(process.env.STORAGE_LOCAL_DIR ?? '.nexhr-storage');
  return {
    async putObject({ key, body }) {
      const safeKey = key.replace(/\.\./g, '_').replace(/^\/+/, '');
      const fullPath = join(baseDir, safeKey);
      if (!fullPath.startsWith(baseDir)) {
        throw new Error(`Invalid storage object key: "${key}"`);
      }
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, body);
      return { objectKey: safeKey, sizeBytes: body.byteLength };
    },
  };
}

function resolveOptionalClass<T>(
  app: INestApplicationContext,
  token: Type<T>,
): T | null {
  try {
    return app.get<T>(token, { strict: false });
  } catch {
    return null;
  }
}

function wrapR2StorageService(r2: R2StorageService): ObjectStoragePort {
  return {
    async putObject({ key, body, contentType }) {
      const res = await r2.putObject(key, body, contentType);
      return { objectKey: res.key, sizeBytes: res.size };
    },
  };
}

function toPayslipRenderInput(data: PayrollPdfGenerateJobData): PayslipRenderInput {
  const p = (data.payload ?? {}) as Record<string, unknown>;
  const num = (k: string, fallback = 0): number => {
    const v = p[k];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const str = (k: string, fallback = ''): string => {
    const v = p[k];
    return typeof v === 'string' ? v : fallback;
  };

  return {
    companyNameKh: str('companyNameKh', 'NEXHR'),
    companyNameEn: str('companyNameEn', 'NEXHR'),
    employeeNameKh: str('employeeNameKh', data.employeeId),
    employeeNameEn: str('employeeNameEn', data.employeeId),
    employeeCode: str('employeeCode', data.employeeId),
    department: str('department', 'N/A'),
    position: str('position', 'N/A'),
    contractType: str('contractType', 'UDC'),
    payPeriod: str('payPeriod', data.cycleId),
    payDate: str('payDate', new Date().toISOString().slice(0, 10)),
    payslipSeq: data.payslipSeq,
    nbcFxRate: num('nbcFxRate', 4100),
    baseSalaryUsd: num('baseSalaryUsd'),
    dayOtHours: num('dayOtHours'),
    dayOtPayUsd: num('dayOtPayUsd'),
    nightOtHours: num('nightOtHours'),
    nightOtPayUsd: num('nightOtPayUsd'),
    allowancesUsd: num('allowancesUsd'),
    grossPayUsd: num('grossPayUsd'),
    grossPayKhr: num('grossPayKhr'),
    nssfHealthCareUsd: num('nssfHealthCareUsd'),
    nssfEmploymentInjuryUsd: num('nssfEmploymentInjuryUsd'),
    nssfPensionEmployeeUsd: num('nssfPensionEmployeeUsd'),
    gdtTosUsd: num('gdtTosUsd'),
    gdtTosKhr: num('gdtTosKhr'),
    prakas443FdcUsd: num('prakas443FdcUsd'),
    totalDeductionsUsd: num('totalDeductionsUsd'),
    totalDeductionsKhr: num('totalDeductionsKhr'),
    netPayUsd: num('netPayUsd'),
    netPayKhr: num('netPayKhr'),
  };
}

function wrapTypstPayslipService(typst: TypstPayslipService): TypstRendererPort {
  return {
    async renderPayslipPdf(input) {
      const rendered = await typst.renderPayslip(toPayslipRenderInput(input));
      return rendered.buffer;
    },
  };
}

function createPrismaTxClient(tx: unknown): {
  $queryRaw: <T = unknown>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<T>;
  employeeDeviceEnrollment: {
    findFirst: (args: unknown) => Promise<{
      enrollmentId: string;
      employeeId: string;
    } | null>;
  };
  employee: {
    findUnique: (args: unknown) => Promise<{ branchId: string } | null>;
  };
  attendancePunch: {
    findFirst: (args: unknown) => Promise<{ punchId: string } | null>;
    create: (args: unknown) => Promise<{ punchId: string }>;
  };
  biometricRawLog: {
    update: (args: unknown) => Promise<unknown>;
  };
  payslip: {
    update: (args: unknown) => Promise<unknown>;
  };
  candidateApplication: {
    update: (args: unknown) => Promise<unknown>;
  };
  telegramBotConfig: {
    findUnique: (args: unknown) => Promise<{ botTokenEnc: string; isActive: boolean } | null>;
  };
  telegramOutbox: {
    update: (args: unknown) => Promise<unknown>;
  };
  deviceCommandQueue: {
    findMany: (args: unknown) => Promise<
      Array<{ commandId: string; deviceId: string; createdAt: Date }>
    >;
  };
  knowledgeRuleSnapshot: {
    deleteMany: (args: unknown) => Promise<{ count: number }>;
  };
  wormAuditLog: {
    findMany: (args: unknown) => Promise<
      Array<{
        auditId: string;
        tenantSeq: bigint;
        prevHash: string;
        rowHash: string;
      }>
    >;
  };
} {
  return tx as ReturnType<typeof createPrismaTxClient>;
}

function scoreToRankTier(score: number): 'TIER_1' | 'TIER_2' | 'TIER_3' {
  if (score >= 80) return 'TIER_1';
  if (score >= 50) return 'TIER_2';
  return 'TIER_3';
}

export function buildWorkerProcessorRegistry(
  app: INestApplicationContext,
): QueueProcessorRegistry {
  const prisma = app.get(TenantPrismaService, { strict: false });
  const r2Service = resolveOptionalClass(app, R2StorageService);
  const typstService = resolveOptionalClass(app, TypstPayslipService);
  const cryptoService = resolveOptionalClass(app, FieldEncryptionService);

  const storage: ObjectStoragePort = r2Service
    ? wrapR2StorageService(r2Service)
    : createLocalStorageFallback();

  const renderer: TypstRendererPort = typstService
    ? wrapTypstPayslipService(typstService)
    : {
        async renderPayslipPdf(input) {
          if (process.env.NODE_ENV === 'production') {
            throw new Error(
              'FATAL WORKER DI: TypstPayslipService is missing in production.',
            );
          }
          const content = `%PDF-1.4\n% NEXHR Typst fallback payslip ${input.cycleId}:${input.payslipSeq}\n`;
          return Buffer.from(content, 'utf8');
        },
      };

  return {
    'attendance-ingest': (job) =>
      processAttendanceIngestJob(
        job as { id?: string; data: AttendanceIngestJobData },
        {
          resolveEnrollment: (tenantId, deviceId, enrollId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              const enrollment = await tx.employeeDeviceEnrollment.findFirst({
                where: {
                  tenantId,
                  deviceId,
                  enrollId,
                  validTo: null,
                },
                select: { enrollmentId: true, employeeId: true },
              });
              if (!enrollment) return null;
              const employee = await tx.employee.findUnique({
                where: { employeeId: enrollment.employeeId },
                select: { branchId: true },
              });
              if (!employee) return null;
              return {
                enrollmentId: enrollment.enrollmentId,
                employeeId: enrollment.employeeId,
                branchId: employee.branchId,
              };
            }, tenantId),
          createIdempotentPunch: (input) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              const existing = await tx.attendancePunch.findFirst({
                where: {
                  tenantId: input.tenantId,
                  OR: [
                    { idempotencyKey: input.idempotencyKey },
                    { rawLogId: input.rawLogId },
                  ],
                },
                select: { punchId: true },
              });
              if (existing) {
                return { punchId: existing.punchId, duplicate: true };
              }
              const created = await tx.attendancePunch.create({
                data: {
                  tenantId: input.tenantId,
                  employeeId: input.employeeId,
                  branchId: input.branchId,
                  deviceId: input.deviceId,
                  rawLogId: input.rawLogId,
                  punchedAt: input.punchedAt,
                  source: input.source,
                  idempotencyKey: input.idempotencyKey,
                },
                select: { punchId: true },
              });
              return { punchId: created.punchId, duplicate: false };
            }, input.tenantId),
          markRawLogStatus: (
            tenantId,
            rawLogId,
            status,
            mappedEmployeeId,
            mappedEnrollmentId,
          ) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              await tx.biometricRawLog.update({
                where: { rawLogId },
                data: {
                  mapStatus: status,
                  mappedEmployeeId: mappedEmployeeId ?? null,
                  mappedEnrollmentId: mappedEnrollmentId ?? null,
                },
              });
            }, tenantId),
        },
      ),

    'payroll-pdf-generate': (job) =>
      processPayrollPdfGenerateJob(
        job as { id?: string; data: PayrollPdfGenerateJobData },
        {
          renderer,
          storage,
          payslips: {
            updatePdfObjectKey: ({
              tenantId,
              cycleId,
              payslipSeq,
              pdfObjectKey,
            }) =>
              prisma.runInTenantTransaction(async (rawTx) => {
                const tx = createPrismaTxClient(rawTx);
                await tx.payslip.update({
                  where: {
                    cycleId_payslipSeq: { cycleId, payslipSeq },
                  },
                  data: { pdfObjectKey },
                });
              }, tenantId),
          },
        },
      ),

    'cv-eval-local': (job) =>
      processCvEvalLocalJob(
        job as { id?: string; data: CvEvalLocalJobData },
        {
          saveScore: (result) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              await tx.candidateApplication.update({
                where: { applicationId: result.applicationId },
                data: {
                  detScore: result.score,
                  compositeScore: result.score,
                  rankTier: scoreToRankTier(result.score),
                  stage: 'SCREENED',
                },
              });
              console.log(
                `[worker:cv-eval-local] persisted application=${result.applicationId} tenant=${result.tenantId} score=${result.score}`,
              );
            }, result.tenantId),
        },
      ),

    'report-exports': (job) =>
      processReportExportsJob(
        job as { id?: string; data: ReportExportJobData },
        storage,
      ),

    'notifications-dispatch': (job) =>
      processNotificationsDispatchJob(
        job as { id?: string; data: NotificationDispatchJobData },
        {
          claimPendingOutbox: (tenantId, limit, outboxId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              const rows = outboxId
                ? await tx.$queryRaw<
                    Array<{
                      outbox_id: string;
                      tenant_id: string;
                      chat_id: string;
                      message_type: string;
                      payload_json: Record<string, unknown>;
                      retry_count: number;
                    }>
                  >`SELECT outbox_id, tenant_id, chat_id, message_type, payload_json, retry_count
                    FROM telegram_outbox
                    WHERE tenant_id = ${tenantId}::uuid
                      AND outbox_id = ${outboxId}::uuid
                      AND status = 'PENDING'
                      AND next_attempt_at <= NOW()
                    ORDER BY created_at ASC
                    LIMIT ${limit}
                    FOR UPDATE SKIP LOCKED`
                : await tx.$queryRaw<
                    Array<{
                      outbox_id: string;
                      tenant_id: string;
                      chat_id: string;
                      message_type: string;
                      payload_json: Record<string, unknown>;
                      retry_count: number;
                    }>
                  >`SELECT outbox_id, tenant_id, chat_id, message_type, payload_json, retry_count
                    FROM telegram_outbox
                    WHERE tenant_id = ${tenantId}::uuid
                      AND status = 'PENDING'
                      AND next_attempt_at <= NOW()
                    ORDER BY created_at ASC
                    LIMIT ${limit}
                    FOR UPDATE SKIP LOCKED`;

              return rows.map(
                (r): TelegramOutboxRow => ({
                  outboxId: r.outbox_id,
                  tenantId: r.tenant_id,
                  chatId: r.chat_id,
                  messageType: r.message_type,
                  payloadJson: r.payload_json ?? {},
                  retryCount: Number(r.retry_count ?? 0),
                }),
              );
            }, tenantId),
          getBotToken: (tenantId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              const cfg = await tx.telegramBotConfig.findUnique({
                where: { tenantId },
                select: { botTokenEnc: true, isActive: true },
              });
              if (!cfg || !cfg.isActive || !cfg.botTokenEnc) {
                return null;
              }
              return cryptoService
                ? cryptoService.decryptTelegramToken(cfg.botTokenEnc)
                : cfg.botTokenEnc;
            }, tenantId),
          markSent: (tenantId, outboxId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              await tx.telegramOutbox.update({
                where: { outboxId },
                data: { status: 'SENT', lastError: null },
              });
            }, tenantId),
          markRetryOrFailed: (tenantId, outboxId, nextRetryCount, safeError) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              const backoffMs = Math.min(60_000 * 2 ** nextRetryCount, 3_600_000);
              const maxRetries = 5;
              await tx.telegramOutbox.update({
                where: { outboxId },
                data: {
                  status: nextRetryCount >= maxRetries ? 'FAILED' : 'PENDING',
                  retryCount: nextRetryCount,
                  nextAttemptAt: new Date(Date.now() + backoffMs),
                  lastError: safeError,
                },
              });
            }, tenantId),
          async sendTelegramMessage({ endpointUrl, chatId, messageType, payload }) {
            assertSafeOutboundUrl(endpointUrl);
            const response = await fetch(endpointUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              signal: AbortSignal.timeout(10_000),
              body: JSON.stringify({
                chat_id: chatId,
                text: String(payload.text ?? `[${messageType}]`),
              }),
            });
            if (!response.ok) {
              throw new Error(`Telegram HTTP ${response.status}`);
            }
          },
        },
      ),

    'maintenance-worm': (job) =>
      processMaintenanceWormJob(
        job as { id?: string; data: MaintenanceWormJobData },
        {
          verifyChainViaSql: (tenantId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              const rows = await tx.$queryRaw<
                Array<{
                  is_valid: boolean;
                  total_rows: bigint | number | string;
                  broken_audit_id: string | null;
                  reason: string | null;
                }>
              >`SELECT is_valid, total_rows, broken_audit_id, reason FROM verify_worm_audit_chain(${tenantId}::uuid)`;
              const row = rows[0];
              if (!row) {
                return { isValid: true, totalRows: 0, brokenAtAuditId: null };
              }
              return {
                isValid: Boolean(row.is_valid),
                totalRows: Number(row.total_rows ?? 0),
                brokenAtAuditId: row.broken_audit_id ?? null,
                reason: row.reason ?? undefined,
              };
            }, tenantId),
          listAuditChainRows: (tenantId, maxRows) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              return tx.wormAuditLog.findMany({
                where: { tenantId },
                orderBy: { tenantSeq: 'asc' },
                take: maxRows,
                select: {
                  auditId: true,
                  tenantSeq: true,
                  prevHash: true,
                  rowHash: true,
                },
              });
            }, tenantId),
          findOverdueDeleteUserCommands: (tenantId, olderThan) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              return tx.deviceCommandQueue.findMany({
                where: {
                  tenantId,
                  cmd: 'DELETE_USER',
                  status: { in: ['PENDING', 'IN_FLIGHT'] },
                  createdAt: { lt: olderThan },
                },
                select: {
                  commandId: true,
                  deviceId: true,
                  createdAt: true,
                },
                take: 100,
              });
            }, tenantId),
          pruneOldSnapshots: (tenantId, olderThan) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = createPrismaTxClient(rawTx);
              // Only prune mutable DRAFT rows older than 90 days; PUBLISHED/FROZEN are trigger-protected.
              const deleted = await tx.knowledgeRuleSnapshot.deleteMany({
                where: {
                  tenantId,
                  status: 'DRAFT',
                  createdAt: { lt: olderThan },
                },
              });
              return deleted.count;
            }, tenantId),
          async recordCheckpoint(checkpoint) {
            console.log(
              `[worker:maintenance-worm] tenant=${checkpoint.tenantId} valid=${String(checkpoint.valid)} checked=${checkpoint.checkedCount} brokenAt=${checkpoint.brokenAtAuditId ?? 'none'} overdueDeleteUser=${checkpoint.overdueDeleteUserCount ?? 0} prunedDraftSnapshots=${checkpoint.prunedSnapshotCount ?? 0}`,
            );
          },
        },
      ),
  };
}

export async function bootstrapWorkers(): Promise<{
  app: INestApplicationContext;
  workers: Worker[];
  connection: ConnectionOptions;
}> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });
  app.enableShutdownHooks();

  const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
  const connection = parseRedisConnectionOptions(redisUrl);
  const registry = buildWorkerProcessorRegistry(app);

  const workers = BULLMQ_QUEUE_SPECS.map(
    (spec) =>
      new Worker(
        spec.name,
        (job) =>
          routeQueueJob(
            spec.name,
            { id: job.id, name: job.name, data: job.data },
            registry,
          ),
        {
          connection,
          concurrency: spec.concurrency,
        },
      ),
  );

  const shutdown = async () => {
    await Promise.allSettled(workers.map((w) => w.close()));
    await app.close();
  };

  process.on('SIGINT', () => void shutdown().finally(() => process.exit(0)));
  process.on('SIGTERM', () => void shutdown().finally(() => process.exit(0)));

  console.log(
    `nexhr-worker started ${workers.length} BullMQ queues (explicit connection to ${(connection as { host?: string }).host}:${(connection as { port?: number }).port})`,
  );

  return { app, workers, connection };
}

if (require.main === module) {
  bootstrapWorkers().catch((err) => {
    console.error('Worker bootstrap failed:', err);
    process.exit(1);
  });
}
