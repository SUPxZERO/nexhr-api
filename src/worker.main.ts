import 'reflect-metadata';
import { Logger, type INestApplicationContext, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  AttendanceMode,
  FsmState,
  OutboxStatus,
  Prisma,
  PunchSource,
  RankTier,
  RawLogMapStatus,
} from '@prisma/client';
import { Queue, Worker, type ConnectionOptions } from 'bullmq';
import Redis from 'ioredis';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { AppModule } from './app.module';
import {
  setActiveServiceProfile,
  validateEnv,
} from './core/config/env.schema';
import {
  buildFieldAad,
  FieldEncryptionService,
} from './core/crypto/field-encryption.service';
import { TenantPrismaService } from './core/prisma/tenant-prisma.service';
import {
  CORE_QUEUE_NAMES,
  getQueueDefaultJobOptions,
  NOTIFICATIONS_QUEUE,
} from './core/queues/queues.tokens';
import {
  assertTenantKeyPrefix,
  R2StorageService,
} from './core/storage/r2-storage.service';
import { TypstPayslipService } from './core/typst/typst-payslip.service';
import { ResilienceEgressFirewallService } from './modules/integrations/services/sub-modules/resilience-egress-firewall.service';
import type { AttendanceModeKey } from './modules/attendance-leave/services/constants/statutory-attendance.constants';
import {
  BULLMQ_QUEUE_CONCURRENCY,
  BULLMQ_QUEUE_SPECS,
  CANONICAL_UUID_RE,
  parseRedisConnectionOptions,
  routeQueueJob,
  type QueueProcessorRegistry,
} from './worker/worker-queues';
import {
  assertSafeOutboundUrl,
  getCambodiaWorkDayUtcBounds,
  processAttendanceIngestJob,
  processCvEvalLocalJob,
  processMaintenanceWormJob,
  processNotificationsDispatchJob,
  processPayrollPdfGenerateJob,
  processReportExportsJob,
  redactSecrets,
  resolveTenantTelegramBotToken,
  scoreToRankTier,
  type AttendanceIngestJobData,
  type CvEvalLocalJobData,
  type LockedPayslipSnapshot,
  type MaintenanceWormJobData,
  type NotificationDispatchJobData,
  type ObjectStoragePort,
  type PayrollPdfGenerateJobData,
  type PriorPunchSnapshot,
  type ReportExportJobData,
  type TelegramOutboxRow,
  type TypstRendererPort,
  type WorkerFsmState,
} from './worker/processors';

export {
  BULLMQ_QUEUE_CONCURRENCY,
  BULLMQ_QUEUE_SPECS,
  parseRedisConnectionOptions,
  routeQueueJob,
  scoreToRankTier,
};

export const WORKER_LIVENESS_KEY = 'worker:liveness';
export const WORKER_LIVENESS_TTL_SECONDS = 60;
export const WORKER_LIVENESS_INTERVAL_MS = 20_000;

const workerLogger = new Logger('Worker');

export interface StructuredWorkerFailureEvent {
  level: 'error';
  event: 'bullmq.job.failed' | 'bullmq.worker.error';
  service: 'nexhr-worker';
  queue: string;
  jobId: string | null;
  jobName: string | null;
  tenantId: string | null;
  attemptsMade: number;
  maxAttempts: number;
  exhausted: boolean;
  error: string;
  timestamp: string;
}

export interface RedisLivenessClient {
  set(
    key: string,
    value: string,
    expiryMode: 'EX',
    ttlSeconds: number,
  ): Promise<unknown>;
  quit?(): Promise<unknown>;
}

function asPrismaTx(rawTx: unknown): Prisma.TransactionClient {
  return rawTx as Prisma.TransactionClient;
}

function extractTenantIdFromJobData(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const tenantId = (data as Record<string, unknown>).tenantId;
  if (typeof tenantId !== 'string') return null;
  const trimmed = tenantId.trim();
  if (!trimmed) return null;
  return CANONICAL_UUID_RE.test(trimmed) ? trimmed.toLowerCase() : redactSecrets(trimmed).slice(0, 64);
}

/**
 * Attaches structured `failed` and `error` listeners across all BullMQ workers
 * with secret redaction so failed notification/webhook jobs never leak credentials.
 */
export function attachWorkerFailureHandlers(
  workers: ReadonlyArray<Pick<Worker, 'name' | 'on'>>,
  emit: (payload: StructuredWorkerFailureEvent) => void = (payload) =>
    workerLogger.error(JSON.stringify(payload)),
): void {
  for (const worker of workers) {
    worker.on('failed', (job, err) => {
      const attemptsMade = job?.attemptsMade ?? 0;
      const maxAttempts = job?.opts?.attempts ?? 1;
      emit({
        level: 'error',
        event: 'bullmq.job.failed',
        service: 'nexhr-worker',
        queue: worker.name,
        jobId: job?.id ?? null,
        jobName: job?.name ?? null,
        tenantId: extractTenantIdFromJobData(job?.data),
        attemptsMade,
        maxAttempts,
        exhausted: attemptsMade >= maxAttempts,
        error: redactSecrets(err?.message ?? String(err)).slice(0, 500),
        timestamp: new Date().toISOString(),
      });
    });

    worker.on('error', (err) => {
      emit({
        level: 'error',
        event: 'bullmq.worker.error',
        service: 'nexhr-worker',
        queue: worker.name,
        jobId: null,
        jobName: null,
        tenantId: null,
        attemptsMade: 0,
        maxAttempts: 0,
        exhausted: false,
        error: redactSecrets(err?.message ?? String(err)).slice(0, 500),
        timestamp: new Date().toISOString(),
      });
    });
  }
}

/**
 * Maintains the periodic Redis worker liveness key (`worker:liveness`, `EX 60`).
 */
export async function startWorkerLivenessHeartbeat(
  redisClient: RedisLivenessClient,
  queueNames: readonly string[],
  intervalMs = WORKER_LIVENESS_INTERVAL_MS,
): Promise<{ stop: () => Promise<void> }> {
  const writeHeartbeat = async () => {
    const payload = JSON.stringify({
      status: 'alive',
      service: 'nexhr-worker',
      pid: process.pid,
      queues: queueNames,
      updatedAt: new Date().toISOString(),
    });
    await redisClient.set(
      WORKER_LIVENESS_KEY,
      payload,
      'EX',
      WORKER_LIVENESS_TTL_SECONDS,
    );
  };

  await writeHeartbeat();

  const timer = setInterval(() => {
    void writeHeartbeat().catch((err) => {
      workerLogger.error(
        JSON.stringify({
          level: 'error',
          event: 'worker.liveness.write_failed',
          service: 'nexhr-worker',
          error: redactSecrets(
            err instanceof Error ? err.message : String(err),
          ),
          timestamp: new Date().toISOString(),
        }),
      );
    });
  }, intervalMs);
  timer.unref?.();

  return {
    async stop() {
      clearInterval(timer);
      if (redisClient.quit) {
        await redisClient.quit().catch(() => undefined);
      }
    },
  };
}

function createLocalStorageFallback(): ObjectStoragePort {
  const baseDir = resolve(process.env.STORAGE_LOCAL_DIR ?? '.nexhr-storage');
  return {
    async putObject({ key, body, tenantId }) {
      const safeKey = tenantId
        ? assertTenantKeyPrefix(tenantId, key)
        : key.replace(/\.\./g, '_').replace(/^\/+/, '');
      const fullPath = resolve(join(baseDir, safeKey));
      const rel = relative(baseDir, fullPath);
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
        throw new Error(`Invalid storage object key: "${key}"`);
      }
      await mkdir(dirname(fullPath), { recursive: true });
      await writeFile(fullPath, body);
      return { objectKey: safeKey, sizeBytes: body.byteLength };
    },
  };
}

function resolveOptionalToken<T>(
  app: INestApplicationContext,
  token: Type<T> | symbol | string,
): T | null {
  try {
    return app.get<T>(token, { strict: false });
  } catch {
    return null;
  }
}

function wrapR2StorageService(r2: R2StorageService): ObjectStoragePort {
  return {
    async putObject({ key, body, contentType, tenantId }) {
      const res = await r2.putObject(key, body, contentType, tenantId);
      return { objectKey: res.key, sizeBytes: res.size };
    },
  };
}

function wrapTypstPayslipService(typst: TypstPayslipService): TypstRendererPort {
  return {
    async renderPayslipPdf(renderInput) {
      const rendered = await typst.renderPayslip(renderInput);
      return rendered.buffer;
    },
  };
}

function decryptGrossPayStrict(
  cryptoService: FieldEncryptionService | null,
  tenantId: string,
  grossPayEnc: string,
): string {
  const trimmed = grossPayEnc.trim();
  const looksEncrypted = trimmed.startsWith('v1:') || trimmed.startsWith('v2:');
  if (looksEncrypted && !cryptoService) {
    throw new Error(
      'FieldEncryptionService is required to decrypt locked Payslip.grossPayEnc.',
    );
  }
  if (!cryptoService) {
    return trimmed;
  }
  return cryptoService.decrypt(
    trimmed,
    buildFieldAad(tenantId, 'payslips', 'gross_pay_enc'),
  );
}

export function buildWorkerProcessorRegistry(
  app: INestApplicationContext,
): QueueProcessorRegistry {
  const prisma = app.get(TenantPrismaService, { strict: false });
  const r2Service = resolveOptionalToken(app, R2StorageService);
  const typstService = resolveOptionalToken(app, TypstPayslipService);
  const cryptoService = resolveOptionalToken(app, FieldEncryptionService);
  const egressFirewall = resolveOptionalToken(
    app,
    ResilienceEgressFirewallService,
  );
  const notificationsQueue = resolveOptionalToken<Queue>(
    app,
    NOTIFICATIONS_QUEUE,
  );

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
          const content = `%PDF-1.4\n% NEXHR Typst fallback payslip ${input.employeeCode}:${input.payPeriod}:${input.payslipSeq} net=${input.netPayKhr} KHR\n`;
          return Buffer.from(content, 'utf8');
        },
      };

  const webhookDispatcher = async (input: {
    endpointUrl: string;
    rawBody: string;
    headers: Record<string, string>;
  }): Promise<void> => {
    const response = await fetch(input.endpointUrl, {
      method: 'POST',
      headers: input.headers,
      signal: AbortSignal.timeout(10_000),
      body: input.rawBody,
    });
    if (!response.ok) {
      throw new Error(`Webhook HTTP ${response.status}`);
    }
  };

  const webhookBreaker = egressFirewall
    ? egressFirewall.createCircuitBreaker(webhookDispatcher)
    : null;

  return {
    'attendance-ingest': (job) =>
      processAttendanceIngestJob(
        job as { id?: string; data: AttendanceIngestJobData },
        {
          resolveEnrollment: (tenantId, deviceId, enrollId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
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

          findDailySchedule: (tenantId, employeeId, workDate) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              const sched = await tx.savedDailySchedule.findUnique({
                where: {
                  tenantId_employeeId_workDate: {
                    tenantId,
                    employeeId,
                    workDate,
                  },
                },
                select: {
                  dailySchedId: true,
                  shiftId: true,
                  attendanceMode: true,
                  resolvedShiftSnap: true,
                  isNight2205: true,
                  dutyInstanceId: true,
                },
              });
              if (!sched) return null;
              return {
                dailySchedId: sched.dailySchedId,
                shiftId: sched.shiftId,
                attendanceMode: sched.attendanceMode as AttendanceModeKey,
                resolvedShiftSnap:
                  sched.resolvedShiftSnap &&
                  typeof sched.resolvedShiftSnap === 'object' &&
                  !Array.isArray(sched.resolvedShiftSnap)
                    ? (sched.resolvedShiftSnap as Record<string, unknown>)
                    : null,
                isNight2205: sched.isNight2205,
                dutyInstanceId: sched.dutyInstanceId,
              };
            }, tenantId),

          listEmployeePunchesForContext: (
            tenantId,
            employeeId,
            workDate,
            currentPunchedAt,
          ) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              const { startUtc, endUtc } = getCambodiaWorkDayUtcBounds(workDate);

              const [latestRow, dayRows] = await Promise.all([
                tx.attendancePunch.findFirst({
                  where: {
                    tenantId,
                    employeeId,
                    punchedAt: { lte: currentPunchedAt },
                  },
                  orderBy: { punchedAt: 'desc' },
                  select: {
                    punchId: true,
                    punchedAt: true,
                    fsmState: true,
                    debounced: true,
                  },
                }),
                tx.attendancePunch.findMany({
                  where: {
                    tenantId,
                    employeeId,
                    punchedAt: { gte: startUtc, lt: endUtc },
                  },
                  orderBy: { punchedAt: 'asc' },
                  select: {
                    punchId: true,
                    punchedAt: true,
                    fsmState: true,
                    debounced: true,
                  },
                }),
              ]);

              const mapPunch = (row: {
                punchId: string;
                punchedAt: Date;
                fsmState: FsmState | null;
                debounced: boolean;
              }): PriorPunchSnapshot => ({
                punchId: row.punchId,
                punchedAt: row.punchedAt,
                fsmState: (row.fsmState as WorkerFsmState | null) ?? null,
                debounced: row.debounced,
              });

              return {
                latestPunch: latestRow ? mapPunch(latestRow) : null,
                dayPunches: dayRows.map(mapPunch),
              };
            }, tenantId),

          createIdempotentPunch: (input) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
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
                  shiftId: input.shiftId ?? null,
                  dailySchedId: input.dailySchedId ?? null,
                  punchedAt: input.punchedAt,
                  source: input.source as PunchSource,
                  fsmState: input.fsmState ? (input.fsmState as FsmState) : null,
                  debounced: input.debounced ?? false,
                  clockSkewSeconds: input.clockSkewSeconds ?? 0,
                  overtimeMinutes: input.overtimeMinutes ?? 0,
                  nightMinutes2205: input.nightMinutes2205 ?? 0,
                  idempotencyKey: input.idempotencyKey,
                },
                select: { punchId: true },
              });
              return { punchId: created.punchId, duplicate: false };
            }, input.tenantId),

          upsertDailyAttendanceSummary: (input) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              const latestSummary = await tx.dailyAttendanceSummary.findFirst({
                where: {
                  tenantId: input.tenantId,
                  employeeId: input.employeeId,
                  workDate: input.workDate,
                },
                orderBy: { version: 'desc' },
                select: { version: true, status: true },
              });

              const targetVersion =
                latestSummary && latestSummary.status === 'LOCKED'
                  ? latestSummary.version + 1
                  : (latestSummary?.version ?? 1);

              const anomaliesVal = input.anomaliesJson
                ? (input.anomaliesJson as Prisma.InputJsonValue)
                : Prisma.DbNull;

              await tx.dailyAttendanceSummary.upsert({
                where: {
                  tenantId_employeeId_workDate_version: {
                    tenantId: input.tenantId,
                    employeeId: input.employeeId,
                    workDate: input.workDate,
                    version: targetVersion,
                  },
                },
                create: {
                  tenantId: input.tenantId,
                  employeeId: input.employeeId,
                  workDate: input.workDate,
                  version: targetVersion,
                  status: 'DRAFT',
                  attendanceMode: input.attendanceMode as AttendanceMode,
                  dutyInstanceId: input.dutyInstanceId ?? null,
                  scanCount: input.scanCount,
                  presentDayFraction: input.presentDayFraction,
                  halfDayFlag: input.halfDayFlag,
                  workedMinutes: input.workedMinutes,
                  dayNormalMinutes: input.dayNormalMinutes,
                  night2205NormalMinutes: input.night2205NormalMinutes,
                  dayOtMinutes: input.dayOtMinutes,
                  nightOt2205Minutes: input.nightOt2205Minutes,
                  anomaliesJson: anomaliesVal,
                },
                update: {
                  attendanceMode: input.attendanceMode as AttendanceMode,
                  dutyInstanceId: input.dutyInstanceId ?? null,
                  scanCount: input.scanCount,
                  presentDayFraction: input.presentDayFraction,
                  halfDayFlag: input.halfDayFlag,
                  workedMinutes: input.workedMinutes,
                  dayNormalMinutes: input.dayNormalMinutes,
                  night2205NormalMinutes: input.night2205NormalMinutes,
                  dayOtMinutes: input.dayOtMinutes,
                  nightOt2205Minutes: input.nightOt2205Minutes,
                  anomaliesJson: anomaliesVal,
                },
              });
            }, input.tenantId),

          createAttendanceException: (input) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              if (input.rawLogId) {
                const existing = await tx.attendanceException.findFirst({
                  where: {
                    tenantId: input.tenantId,
                    rawLogId: input.rawLogId,
                    exceptionType: input.exceptionType,
                  },
                  select: { exceptionId: true },
                });
                if (existing) return;
              }
              await tx.attendanceException.create({
                data: {
                  tenantId: input.tenantId,
                  employeeId: input.employeeId,
                  rawLogId: input.rawLogId,
                  workDate: input.workDate,
                  exceptionType: input.exceptionType,
                  detailsJson: input.detailsJson as Prisma.InputJsonValue,
                  status: 'OPEN',
                },
              });
            }, input.tenantId),

          markRawLogStatus: (
            tenantId,
            rawLogId,
            status,
            mappedEmployeeId,
            mappedEnrollmentId,
          ) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              await tx.biometricRawLog.update({
                where: { rawLogId },
                data: {
                  mapStatus: status as RawLogMapStatus,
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
            findLockedPayslip: ({ tenantId, cycleId, payslipSeq }) =>
              prisma.runInTenantTransaction(
                async (rawTx): Promise<LockedPayslipSnapshot | null> => {
                  const tx = asPrismaTx(rawTx);
                  const row = await tx.payslip.findFirst({
                    where: { tenantId, cycleId, payslipSeq },
                    include: {
                      lineItems: {
                        orderBy: { lineSeq: 'asc' },
                      },
                      payrollCycle: {
                        select: {
                          cycleStatus: true,
                          periodMonth: true,
                          nbcUsdKhrRate: true,
                          lockedAt: true,
                          serviceEndDate: true,
                        },
                      },
                      tenant: {
                        select: {
                          companyName: true,
                          khmerName: true,
                        },
                      },
                      employee: {
                        select: {
                          employeeCode: true,
                          fullNameEn: true,
                          fullNameKh: true,
                          customFields: true,
                          department: {
                            select: { deptName: true },
                          },
                          contracts: {
                            orderBy: { validFrom: 'desc' },
                            take: 1,
                            select: { contractType: true },
                          },
                        },
                      },
                    },
                  });

                  if (!row) return null;

                  const customFields =
                    row.employee.customFields &&
                    typeof row.employee.customFields === 'object' &&
                    !Array.isArray(row.employee.customFields)
                      ? (row.employee.customFields as Record<string, unknown>)
                      : {};
                  const positionTitle =
                    typeof customFields.positionTitle === 'string' &&
                    customFields.positionTitle.trim().length > 0
                      ? customFields.positionTitle.trim()
                      : 'Staff';

                  const payDateSource =
                    row.payrollCycle.lockedAt ?? row.payrollCycle.serviceEndDate;
                  const payDate = payDateSource.toISOString().slice(0, 10);

                  const grossPayKhr = decryptGrossPayStrict(
                    cryptoService,
                    tenantId,
                    row.grossPayEnc,
                  );

                  const nssfObj =
                    row.nssfContributions &&
                    typeof row.nssfContributions === 'object' &&
                    !Array.isArray(row.nssfContributions)
                      ? (row.nssfContributions as Record<string, unknown>)
                      : {};

                  return {
                    tenantId: row.tenantId,
                    cycleId: row.cycleId,
                    payslipSeq: row.payslipSeq,
                    employeeId: row.employeeId,
                    cycleStatus: String(row.payrollCycle.cycleStatus),
                    payslipStatus: row.status,
                    periodMonth: row.payrollCycle.periodMonth,
                    payDate,
                    nbcUsdKhrRate: row.payrollCycle.nbcUsdKhrRate.toString(),
                    companyNameEn: row.tenant.companyName,
                    companyNameKh:
                      row.tenant.khmerName || row.tenant.companyName,
                    employeeCode: row.employee.employeeCode,
                    employeeNameEn: row.employee.fullNameEn,
                    employeeNameKh:
                      row.employee.fullNameKh || row.employee.fullNameEn,
                    departmentName: row.employee.department?.deptName ?? 'N/A',
                    positionTitle,
                    contractType: String(
                      row.employee.contracts[0]?.contractType ?? 'UDC',
                    ),
                    grossPayKhr,
                    nssfContributions: nssfObj,
                    gdtTosTaxKhr: row.gdtTosTax.toString(),
                    fbtEmployerTaxKhr: row.fbtEmployerTax.toString(),
                    seniorityIndemnityKhr: row.seniorityIndemnity.toString(),
                    fdcSeveranceKhr: row.fdcSeverance.toString(),
                    loanDeductionKhr: row.loanDeduction.toString(),
                    advanceDeductionKhr: row.advanceDeduction.toString(),
                    netPayRoundedKhr: row.netPayRoundedKhr.toString(),
                    lineItems: row.lineItems.map((li) => ({
                      componentCode: li.componentCode,
                      phase: li.phase,
                      qty: li.qty.toString(),
                      amountKhr: li.amountKhr.toString(),
                    })),
                  };
                },
                tenantId,
              ),
            updatePdfObjectKey: ({
              tenantId,
              cycleId,
              payslipSeq,
              pdfObjectKey,
            }) =>
              prisma.runInTenantTransaction(async (rawTx) => {
                const tx = asPrismaTx(rawTx);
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
          loadJobContext: (tenantId, jobId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              const jobReq = await tx.jobRequisition.findFirst({
                where: { tenantId, jobId },
                select: {
                  jobTitle: true,
                  requiredSkills: true,
                  rubricWeights: true,
                },
              });
              return jobReq;
            }, tenantId),
          saveScore: (result) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              const canonicalTier: RankTier = scoreToRankTier(
                result.compositeScore,
                result.knockoutPassed,
              );
              await tx.candidateApplication.update({
                where: { applicationId: result.applicationId },
                data: {
                  detScore: result.detScore,
                  bm25Score: result.bm25Score,
                  semanticScore: result.semanticScore,
                  compositeScore: result.compositeScore,
                  rankTier: canonicalTier,
                  knockoutPassed: result.knockoutPassed,
                  stage: 'SCREENED',
                },
              });

              if (
                result.cvEmbedding.length === 384 &&
                result.cvEmbedding.every((v) => Number.isFinite(v))
              ) {
                const vectorLiteral = `[${result.cvEmbedding.map((v) => Number(v).toFixed(6)).join(',')}]`;
                await tx.$executeRaw`
                  UPDATE candidate_applications
                     SET cv_embedding = ${vectorLiteral}::vector(384)
                   WHERE tenant_id = ${result.tenantId}::uuid
                     AND application_id = ${result.applicationId}::uuid
                `;
              }

              new Logger('Worker:cv-eval-local').log(
                `persisted application=${result.applicationId} tenant=${result.tenantId} composite=${result.compositeScore} tier=${canonicalTier}`,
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
              const tx = asPrismaTx(rawTx);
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
              const tx = asPrismaTx(rawTx);
              const cfg = await tx.telegramBotConfig.findUnique({
                where: { tenantId },
                select: { botTokenEnc: true, isEnabled: true },
              });
              return resolveTenantTelegramBotToken({
                config: cfg,
                decryptToken: cryptoService
                  ? (cipher) =>
                      cryptoService.decryptTelegramToken(
                        cipher,
                        buildFieldAad(
                          tenantId,
                          'telegram_bot_configs',
                          'bot_token_enc',
                        ),
                      )
                  : null,
                platformBotToken: process.env.TELEGRAM_PLATFORM_BOT_TOKEN ?? null,
              });
            }, tenantId),

          validateOutboundUrl: async (url) => {
            if (egressFirewall) {
              const checked = await egressFirewall.validateOutboundUrlWithDns(url);
              return { allowed: checked.allowed, reason: checked.reason };
            }
            assertSafeOutboundUrl(url);
            return { allowed: true };
          },

          markSent: (tenantId, outboxId, scrubbedPayloadJson) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              await tx.telegramOutbox.update({
                where: { outboxId },
                data: {
                  status: OutboxStatus.SENT,
                  lastError: null,
                  payloadJson: scrubbedPayloadJson as Prisma.InputJsonValue,
                },
              });
            }, tenantId),

          markRetryOrFailed: (
            tenantId,
            outboxId,
            nextRetryCount,
            safeError,
            nextStatus,
            nextAttemptAt,
          ) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
              await tx.telegramOutbox.update({
                where: { outboxId },
                data: {
                  status:
                    nextStatus === 'DEAD_LETTER'
                      ? OutboxStatus.DEAD_LETTER
                      : OutboxStatus.PENDING,
                  retryCount: nextRetryCount,
                  nextAttemptAt,
                  lastError: safeError,
                },
              });
            }, tenantId),

          scheduleRetryJob: async ({
            tenantId,
            outboxId,
            retryCount,
            delayMs,
          }) => {
            if (!notificationsQueue) return;
            const opts = getQueueDefaultJobOptions(
              CORE_QUEUE_NAMES.NOTIFICATIONS_DISPATCH,
            );
            await notificationsQueue.add(
              'outbox-retry',
              { tenantId, outboxId, batchSize: 1 },
              {
                ...opts,
                delay: delayMs,
                jobId: `outbox-retry:${outboxId}:attempt-${retryCount}`,
              },
            );
          },

          async sendTelegramMessage({ endpointUrl, chatId, formattedText }) {
            const response = await fetch(endpointUrl, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              signal: AbortSignal.timeout(10_000),
              body: JSON.stringify({
                chat_id: chatId,
                text: formattedText,
              }),
            });
            if (!response.ok) {
              throw new Error(`Telegram HTTP ${response.status}`);
            }
          },

          async sendWebhook({ endpointUrl, rawBody, headers }) {
            if (webhookBreaker) {
              await webhookBreaker.fire({ endpointUrl, rawBody, headers });
            } else {
              await webhookDispatcher({ endpointUrl, rawBody, headers });
            }
          },
        },
      ),

    'maintenance-worm': (job) =>
      processMaintenanceWormJob(
        job as { id?: string; data: MaintenanceWormJobData },
        {
          storage,
          verifyChainViaSql: (tenantId) =>
            prisma.runInTenantTransaction(async (rawTx) => {
              const tx = asPrismaTx(rawTx);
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
              const tx = asPrismaTx(rawTx);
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
              const tx = asPrismaTx(rawTx);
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
              const tx = asPrismaTx(rawTx);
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
            new Logger('Worker:maintenance-worm').log(
              `tenant=${checkpoint.tenantId} valid=${String(checkpoint.valid)} checked=${checkpoint.checkedCount} merkleRoot=${checkpoint.merkleRoot} anchor=${checkpoint.anchorObjectKey ?? 'none'} brokenAt=${checkpoint.brokenAtAuditId ?? 'none'} overdueDeleteUser=${checkpoint.overdueDeleteUserCount ?? 0} prunedDraftSnapshots=${checkpoint.prunedSnapshotCount ?? 0}`,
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
  setActiveServiceProfile('worker');
  validateEnv(process.env, 'worker');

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

  attachWorkerFailureHandlers(workers);

  const livenessRedis = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: false,
  });
  livenessRedis.on('error', (err) => {
    workerLogger.warn(
      `Redis liveness client error: ${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 200)}`,
    );
  });
  const liveness = await startWorkerLivenessHeartbeat(
    livenessRedis,
    BULLMQ_QUEUE_SPECS.map((s) => s.name),
  );

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    workerLogger.log(`Received ${signal}; draining ${workers.length} BullMQ workers...`);
    try {
      await Promise.allSettled(workers.map((w) => w.close()));
      await liveness.stop();
      await app.close();
      workerLogger.log('nexhr-worker shutdown complete.');
    } catch (err) {
      workerLogger.error(
        `Error during worker shutdown: ${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500)}`,
      );
    }
  };

  process.once('SIGINT', () => void shutdown('SIGINT').finally(() => process.exit(0)));
  process.once('SIGTERM', () => void shutdown('SIGTERM').finally(() => process.exit(0)));

  workerLogger.log(
    `nexhr-worker started ${workers.length} BullMQ queues with Redis liveness key "${WORKER_LIVENESS_KEY}" (EX ${WORKER_LIVENESS_TTL_SECONDS}s) on ${(connection as { host?: string }).host}:${(connection as { port?: number }).port}`,
  );

  return { app, workers, connection };
}

if (require.main === module) {
  bootstrapWorkers().catch((err) => {
    workerLogger.error(
      `Worker bootstrap failed: ${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500)}`,
    );
    process.exit(1);
  });
}
