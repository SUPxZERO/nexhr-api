import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  TypstPayslipService,
  type PayslipRenderInput,
  type PayslipRenderResult,
} from '../../../../core/typst/typst-payslip.service';
import { R2StorageService } from '../../../../core/storage/r2-storage.service';
import {
  PAYSLIP_QUEUE_DISPATCHER,
  type PayslipQueueDispatcherPort,
} from '../../../../core/queues/queues.tokens';

export { PAYSLIP_QUEUE_DISPATCHER };

export interface PayslipRenderJob {
  queue: 'payroll-pdf-generate';
  concurrencyLimit: 4;
  tenantId: string;
  cycleId: string;
  employeeId: string;
  payslipSeq: number;
  objectKey: string;
  renderer: 'TYPST';
  fonts: readonly ['Battambang', 'Noto Sans Khmer'];
  status: 'QUEUED' | 'DISPATCHED';
  [key: string]: unknown;
}

export type PayslipQueueDispatcher = PayslipQueueDispatcherPort;

/**
 * Payslip PDF Delivery sub-module.
 * - Prepares deterministic BullMQ `payroll-pdf-generate` (concurrency 4) jobs
 *   targeting Typst rendering with Khmer shaping fonts.
 * - Gracefully skips live queue dispatch when Redis/BullMQ is unavailable (e.g. unit tests).
 * - Streams frozen R2 PDFs once a payslip is LOCKED and `pdfObjectKey` exists.
 * - Renders Khmer-ready PDFs via `TypstPayslipService` and persists to `R2StorageService`.
 */
@Injectable()
export class PayslipPdfDeliveryService {
  private readonly logger = new Logger(PayslipPdfDeliveryService.name);

  constructor(
    @Optional() private readonly typstService?: TypstPayslipService,
    @Optional() private readonly storageService?: R2StorageService,
    @Optional() @Inject(PAYSLIP_QUEUE_DISPATCHER) private readonly queueDispatcher?: PayslipQueueDispatcher,
  ) {}

  buildRenderJob(
    tenantId: string,
    cycleId: string,
    employeeId: string,
    payslipSeq: number,
  ): PayslipRenderJob {
    return {
      queue: 'payroll-pdf-generate',
      concurrencyLimit: 4,
      tenantId,
      cycleId,
      employeeId,
      payslipSeq,
      objectKey: `tenants/${tenantId}/payroll/${cycleId}/payslip-${payslipSeq}.pdf`,
      renderer: 'TYPST',
      fonts: ['Battambang', 'Noto Sans Khmer'],
      status: 'QUEUED',
    };
  }

  enqueueBatch(
    tenantId: string,
    cycleId: string,
    items: Array<{ employeeId: string; payslipSeq: number }>,
  ): { queue: 'payroll-pdf-generate'; concurrency: 4; jobs: PayslipRenderJob[] } {
    const jobs = items.map((item) =>
      this.buildRenderJob(tenantId, cycleId, item.employeeId, item.payslipSeq),
    );
    return {
      queue: 'payroll-pdf-generate',
      concurrency: 4,
      jobs,
    };
  }

  async enqueueBatchSafe(
    tenantId: string,
    cycleId: string,
    items: Array<{ employeeId: string; payslipSeq: number }>,
  ): Promise<{ queue: 'payroll-pdf-generate'; concurrency: 4; jobs: PayslipRenderJob[]; dispatched: boolean }> {
    const batch = this.enqueueBatch(tenantId, cycleId, items);
    if (!this.queueDispatcher || batch.jobs.length === 0) {
      return { ...batch, dispatched: false };
    }
    try {
      await this.queueDispatcher.addBulk(batch.jobs);
      return {
        queue: batch.queue,
        concurrency: batch.concurrency,
        jobs: batch.jobs.map((job) => ({ ...job, status: 'DISPATCHED' as const })),
        dispatched: true,
      };
    } catch (err) {
      this.logger.warn(
        `BullMQ payroll-pdf-generate dispatch skipped (Redis unreachable?): ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ...batch, dispatched: false };
    }
  }

  /**
   * Attempts to fetch an already-rendered frozen PDF from R2 (or `.local-r2` fallback).
   * Returns `null` if storage is unconfigured or the object does not exist yet.
   */
  async tryFetchStoredPayslipPdf(
    tenantId: string,
    objectKey: string,
  ): Promise<Buffer | null> {
    if (!this.storageService) {
      return null;
    }
    try {
      const buf = await this.storageService.getObject(objectKey, tenantId);
      return buf && buf.byteLength > 0 ? buf : null;
    } catch {
      return null;
    }
  }

  async renderAndStorePayslipPdf(
    objectKey: string,
    input: PayslipRenderInput,
    tenantId?: string,
  ): Promise<PayslipRenderResult & { objectKey: string; stored: boolean }> {
    if (!this.typstService) {
      throw new Error('TypstPayslipService is not registered');
    }
    const rendered = await this.typstService.renderPayslip(input);
    let stored = false;
    if (this.storageService) {
      try {
        await this.storageService.putObject(
          objectKey,
          rendered.buffer,
          rendered.contentType,
          tenantId,
        );
        stored = true;
      } catch (err) {
        this.logger.warn(
          `R2 payslip upload skipped for ${objectKey}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return {
      ...rendered,
      objectKey,
      stored,
    };
  }
}
