import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { Worker, type ConnectionOptions } from 'bullmq';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { AppModule } from './app.module';
import { TenantPrismaService } from './core/prisma/tenant-prisma.service';
import {
  BULLMQ_QUEUE_CONCURRENCY,
  BULLMQ_QUEUE_SPECS,
  parseRedisConnectionOptions,
  routeQueueJob,
  type QueueProcessorRegistry,
} from './worker/worker-queues';
import {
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

function resolveOptionalService<T>(
  app: INestApplicationContext,
  token: string,
): T | null {
  try {
    return app.get<T>(token, { strict: false });
  } catch {
    return null;
  }
}

function createPrismaTxClient(tx: unknown): {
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
  telegramOutbox: {
    findMany: (args: unknown) => Promise<
      Array<{
        outboxId: string;
        tenantId: string;
        chatId: string;
        messageType: string;
        payloadJson: Record<string, unknown>;
        retryCount: number;
      }>
    >;
    update: (args: unknown) => Promise<unknown>;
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

export function buildWorkerProcessorRegistry(
  app: INestApplicationContext,
): QueueProcessorRegistry {
  const prisma = app.get(TenantPrismaService, { strict: false });
  const r2Service = resolveOptionalService<ObjectStoragePort>(
    app,
    'R2StorageService',
  );
  const typstService = resolveOptionalService<TypstRendererPort>(
    app,
    'TypstPayslipService',
  );
  const storage: ObjectStoragePort = r2Service ?? createLocalStorageFallback();
  const renderer: TypstRendererPort = typstService ?? {
    async renderPayslipPdf(input) {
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
          async saveScore(result) {
            console.log(
              `[worker:cv-eval-local] scored application=${result.applicationId} tenant=${result.tenantId} score=${result.score}`,
            );
          },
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
              return tx.telegramOutbox.findMany({
                where: {
                  tenantId,
                  ...(outboxId ? { outboxId } : {}),
                  status: 'PENDING',
                  nextAttemptAt: { lte: new Date() },
                },
                orderBy: { createdAt: 'asc' },
                take: limit,
                select: {
                  outboxId: true,
                  tenantId: true,
                  chatId: true,
                  messageType: true,
                  payloadJson: true,
                  retryCount: true,
                },
              });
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
            const response = await fetch(endpointUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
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
          async recordCheckpoint(checkpoint) {
            console.log(
              `[worker:maintenance-worm] tenant=${checkpoint.tenantId} valid=${String(checkpoint.valid)} checked=${checkpoint.checkedCount} brokenAt=${checkpoint.brokenAtAuditId ?? 'none'}`,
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
