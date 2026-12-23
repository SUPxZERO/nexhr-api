export interface PayrollPdfGenerateJobData {
  tenantId: string;
  cycleId: string;
  employeeId: string;
  payslipSeq: number;
  objectKey?: string;
  locale?: 'km' | 'en' | 'km-en';
  payload?: Record<string, unknown>;
}

export interface TypstRendererPort {
  renderPayslipPdf(input: PayrollPdfGenerateJobData): Promise<Buffer>;
}

export interface ObjectStoragePort {
  putObject(input: {
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<{ objectKey: string; sizeBytes: number }>;
}

export interface PayslipRepositoryPort {
  updatePdfObjectKey(input: {
    tenantId: string;
    cycleId: string;
    payslipSeq: number;
    pdfObjectKey: string;
  }): Promise<void>;
}

export interface PayrollPdfGenerateResult {
  ok: true;
  queue: 'payroll-pdf-generate';
  jobId: string | undefined;
  cycleId: string;
  payslipSeq: number;
  pdfObjectKey: string;
  sizeBytes: number;
}

export async function processPayrollPdfGenerateJob(
  job: { id?: string; data: PayrollPdfGenerateJobData },
  deps: {
    renderer: TypstRendererPort;
    storage: ObjectStoragePort;
    payslips: PayslipRepositoryPort;
  },
): Promise<PayrollPdfGenerateResult> {
  const { tenantId, cycleId, payslipSeq } = job.data;
  const objectKey =
    job.data.objectKey ??
    `tenants/${tenantId}/payroll/${cycleId}/payslip-${payslipSeq}.pdf`;

  const pdfBuffer = await deps.renderer.renderPayslipPdf(job.data);
  const stored = await deps.storage.putObject({
    key: objectKey,
    body: pdfBuffer,
    contentType: 'application/pdf',
  });

  await deps.payslips.updatePdfObjectKey({
    tenantId,
    cycleId,
    payslipSeq,
    pdfObjectKey: stored.objectKey,
  });

  return {
    ok: true,
    queue: 'payroll-pdf-generate',
    jobId: job.id,
    cycleId,
    payslipSeq,
    pdfObjectKey: stored.objectKey,
    sizeBytes: stored.sizeBytes,
  };
}
