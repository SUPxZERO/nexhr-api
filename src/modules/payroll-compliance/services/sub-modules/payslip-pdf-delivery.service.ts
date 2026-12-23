import { Injectable } from '@nestjs/common';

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
  status: 'QUEUED';
}

/**
 * Payslip PDF Delivery sub-module.
 * Prepares deterministic BullMQ `payroll-pdf-generate` (concurrency 4) jobs
 * targeting Typst rendering with Khmer shaping fonts.
 */
@Injectable()
export class PayslipPdfDeliveryService {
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
}
