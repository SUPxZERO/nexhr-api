import { UnrecoverableError } from 'bullmq';
import Decimal from 'decimal.js';
import { isValidUuid } from '../../common/utils/uuid.util';
import { assertTenantKeyPrefix } from '../../core/storage/r2-storage.service';
import type { PayslipRenderInput } from '../../core/typst/typst-payslip.service';
import {
  assertCanonicalTenantId,
  assertJobPayloadObject,
  assertNonEmptyString,
} from '../worker-queues';

export interface PayrollPdfGenerateJobData {
  tenantId: string;
  cycleId: string;
  employeeId: string;
  payslipSeq: number;
  objectKey?: string;
  locale?: 'km' | 'en' | 'km-en';
}

export interface LockedPayslipLineSnapshot {
  componentCode: string;
  phase: 'EARNING' | 'STATUTORY' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';
  qty: string;
  amountKhr: string;
}

export interface LockedPayslipSnapshot {
  tenantId: string;
  cycleId: string;
  payslipSeq: number;
  employeeId: string;
  cycleStatus: string;
  payslipStatus: string;
  periodMonth: string;
  payDate: string;
  nbcUsdKhrRate: string;
  companyNameEn: string;
  companyNameKh: string;
  employeeCode: string;
  employeeNameEn: string;
  employeeNameKh: string;
  departmentName: string;
  positionTitle: string;
  contractType: string;
  grossPayKhr: string;
  nssfContributions: Record<string, unknown>;
  gdtTosTaxKhr: string;
  fbtEmployerTaxKhr: string;
  seniorityIndemnityKhr: string;
  fdcSeveranceKhr: string;
  loanDeductionKhr: string;
  advanceDeductionKhr: string;
  netPayRoundedKhr: string;
  lineItems: LockedPayslipLineSnapshot[];
}

export interface ExactKhrPayslipRenderInput extends PayslipRenderInput {
  readonly baseSalaryKhr: number;
  readonly dayOtPayKhr: number;
  readonly nightOtPayKhr: number;
  readonly allowancesKhr: number;
  readonly bonusUsd: number;
  readonly bonusKhr: number;
  readonly prakas443SeniorityUsd: number;
  readonly prakas443SeniorityKhr: number;
  readonly fdcSeveranceUsd: number;
  readonly fdcSeveranceKhr: number;
  readonly prakas443FdcKhr: number;
  readonly totalEarningsUsd: number;
  readonly totalEarningsKhr: number;
  readonly nssfHealthCareKhr: number;
  readonly nssfEmploymentInjuryKhr: number;
  readonly nssfPensionEmployeeKhr: number;
  readonly nssfPensionEmployerUsd: number;
  readonly nssfPensionEmployerKhr: number;
  readonly fbtEmployerUsd: number;
  readonly fbtEmployerKhr: number;
  readonly totalEmployerContribUsd: number;
  readonly totalEmployerContribKhr: number;
  readonly loanDeductionUsd: number;
  readonly loanDeductionKhr: number;
  readonly advanceDeductionUsd: number;
  readonly advanceDeductionKhr: number;
}

export interface TypstRendererPort {
  renderPayslipPdf(input: ExactKhrPayslipRenderInput): Promise<Buffer>;
}

export interface ObjectStoragePort {
  putObject(input: {
    key: string;
    body: Buffer;
    contentType: string;
    tenantId?: string;
  }): Promise<{ objectKey: string; sizeBytes: number }>;
}

export interface PayslipRepositoryPort {
  findLockedPayslip(input: {
    tenantId: string;
    cycleId: string;
    payslipSeq: number;
    employeeId?: string;
  }): Promise<LockedPayslipSnapshot | null>;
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

const LOCKED_PAYROLL_STATUSES = new Set(['LOCKED', 'PAID']);

function toExactIntKhrDecimal(raw: unknown): Decimal {
  const str = String(raw ?? '0').trim();
  if (!str) {
    return new Decimal(0);
  }
  let parsed: Decimal;
  try {
    parsed = new Decimal(str);
  } catch {
    throw new UnrecoverableError(
      '[payroll-pdf-generate] Invalid KHR numeric amount on locked payslip.',
    );
  }
  if (!parsed.isFinite()) {
    throw new UnrecoverableError(
      '[payroll-pdf-generate] Non-finite KHR numeric amount on locked payslip.',
    );
  }
  return parsed.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
}

/**
 * Maps a persisted locked Payslip + PayslipLineItems + PayrollCycle + Tenant + Employee
 * into exact integer KHR & USD display fields for Typst rendering.
 * Strictly fails closed when PayrollCycle or Payslip is unlocked or nbcUsdKhrRate is missing/non-positive
 * (NEVER falls back to $0.00 or hardcoded 4100/4050 FX).
 */
export function buildPayslipRenderInputFromSnapshot(
  snap: LockedPayslipSnapshot,
): ExactKhrPayslipRenderInput {
  if (
    !LOCKED_PAYROLL_STATUSES.has(snap.cycleStatus) ||
    !LOCKED_PAYROLL_STATUSES.has(snap.payslipStatus)
  ) {
    throw new UnrecoverableError(
      `Refusing to generate payslip PDF for unlocked payroll cycle ${snap.cycleId} (cycleStatus=${snap.cycleStatus}, payslipStatus=${snap.payslipStatus}).`,
    );
  }

  const rawFx = String(snap.nbcUsdKhrRate ?? '').trim();
  if (!rawFx) {
    throw new UnrecoverableError(
      `Missing NBC USD/KHR FX rate on PayrollCycle ${snap.cycleId}; refusing hardcoded fallback.`,
    );
  }
  let fxRate: Decimal;
  try {
    fxRate = new Decimal(rawFx);
  } catch {
    throw new UnrecoverableError(
      `Invalid NBC USD/KHR FX rate on PayrollCycle ${snap.cycleId}.`,
    );
  }
  if (!fxRate.isFinite() || fxRate.lte(0)) {
    throw new UnrecoverableError(
      `Non-positive NBC USD/KHR FX rate on PayrollCycle ${snap.cycleId}; refusing hardcoded fallback.`,
    );
  }

  const toUsd = (khr: Decimal): number =>
    Number(khr.div(fxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2));
  const toInt = (khr: Decimal): number => Number(khr.toFixed(0));

  const linesByCode = new Map<string, LockedPayslipLineSnapshot[]>();
  for (const li of snap.lineItems) {
    const existing = linesByCode.get(li.componentCode) ?? [];
    existing.push(li);
    linesByCode.set(li.componentCode, existing);
  }

  const sumCodeKhr = (code: string): Decimal =>
    (linesByCode.get(code) ?? []).reduce(
      (acc, item) => acc.plus(toExactIntKhrDecimal(item.amountKhr)),
      new Decimal(0),
    );

  const sumCodeQty = (code: string): number =>
    Number(
      (linesByCode.get(code) ?? [])
        .reduce((acc, item) => acc.plus(new Decimal(item.qty || '0')), new Decimal(0))
        .toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN)
        .toFixed(2),
    );

  const hasEarningLines = snap.lineItems.some((li) => li.phase === 'EARNING');
  const grossFromSnap = toExactIntKhrDecimal(snap.grossPayKhr);
  const earningLinesTotal = snap.lineItems
    .filter((li) => li.phase === 'EARNING')
    .reduce((acc, li) => acc.plus(toExactIntKhrDecimal(li.amountKhr)), new Decimal(0));

  const grossKhr =
    grossFromSnap.gt(0) || !hasEarningLines ? grossFromSnap : earningLinesTotal;

  const baseSalaryKhr = linesByCode.has('BASIC_SALARY')
    ? sumCodeKhr('BASIC_SALARY')
    : linesByCode.has('BASE_SALARY')
      ? sumCodeKhr('BASE_SALARY')
      : hasEarningLines
        ? new Decimal(0)
        : grossKhr;

  const dayOtPayKhr = linesByCode.has('DAY_OT')
    ? sumCodeKhr('DAY_OT')
    : sumCodeKhr('OVERTIME_PAY');
  const nightOtPayKhr = sumCodeKhr('NIGHT_OT');
  const bonusKhr = sumCodeKhr('BONUS');

  const primaryEarningCodes = new Set([
    'BASIC_SALARY',
    'BASE_SALARY',
    'DAY_OT',
    'OVERTIME_PAY',
    'HOLIDAY_OT',
    'NIGHT_OT',
    'NIGHT_SHIFT_DIFF',
    'BONUS',
    'PRAKAS_443_SENIORITY',
    'PRAKAS_443_TERMINATION_SENIORITY',
    'FDC_SEVERANCE_5PCT',
  ]);
  const allowancesKhr = snap.lineItems
    .filter(
      (li) => li.phase === 'EARNING' && !primaryEarningCodes.has(li.componentCode),
    )
    .reduce((acc, li) => acc.plus(toExactIntKhrDecimal(li.amountKhr)), new Decimal(0));

  const dayOtHours = linesByCode.has('DAY_OT')
    ? sumCodeQty('DAY_OT')
    : sumCodeQty('OVERTIME_PAY');
  const nightOtHours = sumCodeQty('NIGHT_OT');

  const nssf = snap.nssfContributions ?? {};
  const nssfHealthCareKhr = toExactIntKhrDecimal(nssf.healthEmployerKhr ?? '0');
  const nssfEmploymentInjuryKhr = toExactIntKhrDecimal(nssf.riskEmployerKhr ?? '0');
  const nssfPensionEmployerKhr = toExactIntKhrDecimal(
    nssf.pensionEmployerKhr ?? '0',
  );
  const nssfPensionEmployeeKhr = toExactIntKhrDecimal(
    nssf.pensionEmployeeKhr ?? '0',
  ).plus(toExactIntKhrDecimal(nssf.healthEmployeeKhr ?? '0'));
  const gdtTosKhr = toExactIntKhrDecimal(snap.gdtTosTaxKhr);
  const fbtEmployerKhr = toExactIntKhrDecimal(snap.fbtEmployerTaxKhr);
  const prakas443SeniorityKhr = toExactIntKhrDecimal(
    snap.seniorityIndemnityKhr,
  );
  const fdcSeveranceKhr = toExactIntKhrDecimal(snap.fdcSeveranceKhr);
  const prakas443FdcKhr = prakas443SeniorityKhr.plus(fdcSeveranceKhr);
  const totalEarningsKhr = grossKhr.plus(prakas443FdcKhr);
  const loanDeductionKhr = toExactIntKhrDecimal(snap.loanDeductionKhr);
  const advanceDeductionKhr = toExactIntKhrDecimal(snap.advanceDeductionKhr);

  const totalDeductionsKhr = nssfPensionEmployeeKhr
    .plus(gdtTosKhr)
    .plus(loanDeductionKhr)
    .plus(advanceDeductionKhr);

  const totalEmployerContribKhr = nssfEmploymentInjuryKhr
    .plus(nssfHealthCareKhr)
    .plus(nssfPensionEmployerKhr)
    .plus(fbtEmployerKhr);

  const netPayKhr = toExactIntKhrDecimal(snap.netPayRoundedKhr);

  return {
    companyNameKh: snap.companyNameKh || snap.companyNameEn,
    companyNameEn: snap.companyNameEn,
    employeeNameKh: snap.employeeNameKh || snap.employeeNameEn,
    employeeNameEn: snap.employeeNameEn,
    employeeCode: snap.employeeCode,
    department: snap.departmentName || 'N/A',
    position: snap.positionTitle || 'Staff',
    contractType: snap.contractType || 'UDC',
    payPeriod: snap.periodMonth,
    payDate: snap.payDate,
    payslipSeq: snap.payslipSeq,
    nbcFxRate: Number(fxRate.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2)),
    baseSalaryUsd: toUsd(baseSalaryKhr),
    baseSalaryKhr: toInt(baseSalaryKhr),
    dayOtHours,
    dayOtPayUsd: toUsd(dayOtPayKhr),
    dayOtPayKhr: toInt(dayOtPayKhr),
    nightOtHours,
    nightOtPayUsd: toUsd(nightOtPayKhr),
    nightOtPayKhr: toInt(nightOtPayKhr),
    allowancesUsd: toUsd(allowancesKhr),
    allowancesKhr: toInt(allowancesKhr),
    bonusUsd: toUsd(bonusKhr),
    bonusKhr: toInt(bonusKhr),
    prakas443SeniorityUsd: toUsd(prakas443SeniorityKhr),
    prakas443SeniorityKhr: toInt(prakas443SeniorityKhr),
    fdcSeveranceUsd: toUsd(fdcSeveranceKhr),
    fdcSeveranceKhr: toInt(fdcSeveranceKhr),
    prakas443FdcUsd: toUsd(prakas443FdcKhr),
    prakas443FdcKhr: toInt(prakas443FdcKhr),
    grossPayUsd: toUsd(grossKhr),
    grossPayKhr: toInt(grossKhr),
    totalEarningsUsd: toUsd(totalEarningsKhr),
    totalEarningsKhr: toInt(totalEarningsKhr),
    nssfHealthCareUsd: toUsd(nssfHealthCareKhr),
    nssfHealthCareKhr: toInt(nssfHealthCareKhr),
    nssfEmploymentInjuryUsd: toUsd(nssfEmploymentInjuryKhr),
    nssfEmploymentInjuryKhr: toInt(nssfEmploymentInjuryKhr),
    nssfPensionEmployerUsd: toUsd(nssfPensionEmployerKhr),
    nssfPensionEmployerKhr: toInt(nssfPensionEmployerKhr),
    nssfPensionEmployeeUsd: toUsd(nssfPensionEmployeeKhr),
    nssfPensionEmployeeKhr: toInt(nssfPensionEmployeeKhr),
    fbtEmployerUsd: toUsd(fbtEmployerKhr),
    fbtEmployerKhr: toInt(fbtEmployerKhr),
    totalEmployerContribUsd: toUsd(totalEmployerContribKhr),
    totalEmployerContribKhr: toInt(totalEmployerContribKhr),
    gdtTosUsd: toUsd(gdtTosKhr),
    gdtTosKhr: toInt(gdtTosKhr),
    loanDeductionUsd: toUsd(loanDeductionKhr),
    loanDeductionKhr: toInt(loanDeductionKhr),
    advanceDeductionUsd: toUsd(advanceDeductionKhr),
    advanceDeductionKhr: toInt(advanceDeductionKhr),
    totalDeductionsUsd: toUsd(totalDeductionsKhr),
    totalDeductionsKhr: toInt(totalDeductionsKhr),
    netPayUsd: toUsd(netPayKhr),
    netPayKhr: toInt(netPayKhr),
  };
}

export async function processPayrollPdfGenerateJob(
  job: { id?: string; data: PayrollPdfGenerateJobData },
  deps: {
    renderer: TypstRendererPort;
    storage: ObjectStoragePort;
    payslips: PayslipRepositoryPort;
  },
): Promise<PayrollPdfGenerateResult> {
  const raw = assertJobPayloadObject(job?.data, 'payroll-pdf-generate');
  const tenantId = assertCanonicalTenantId(raw.tenantId, 'payroll-pdf-generate');
  const cycleId = assertNonEmptyString(raw.cycleId, 'cycleId', 'payroll-pdf-generate');
  const employeeId = assertNonEmptyString(raw.employeeId, 'employeeId', 'payroll-pdf-generate');
  const payslipSeq = raw.payslipSeq;
  if (
    typeof payslipSeq !== 'number' ||
    !Number.isSafeInteger(payslipSeq) ||
    payslipSeq <= 0
  ) {
    throw new UnrecoverableError(
      '[payroll-pdf-generate] Invalid job payload: "payslipSeq" must be a positive integer.',
    );
  }
  const rawObjectKey =
    typeof raw.objectKey === 'string' && raw.objectKey.trim().length > 0
      ? raw.objectKey
      : `tenants/${tenantId}/payslips/${cycleId}/payslip-${payslipSeq}.pdf`;

  let objectKey: string;
  try {
    objectKey = assertTenantKeyPrefix(tenantId, rawObjectKey);
  } catch (err) {
    throw new UnrecoverableError(
      err instanceof Error ? err.message : String(err),
    );
  }

  const lockedPayslip = await deps.payslips.findLockedPayslip({
    tenantId,
    cycleId,
    payslipSeq,
    employeeId,
  });

  if (!lockedPayslip) {
    throw new Error(
      `Locked payslip not found for tenant=${tenantId} cycle=${cycleId} payslipSeq=${payslipSeq}.`,
    );
  }

  if (
    !isValidUuid(lockedPayslip.tenantId) ||
    lockedPayslip.tenantId.toLowerCase() !== tenantId ||
    lockedPayslip.cycleId !== cycleId ||
    lockedPayslip.payslipSeq !== payslipSeq ||
    lockedPayslip.employeeId !== employeeId
  ) {
    throw new UnrecoverableError(
      `[payroll-pdf-generate] Cross-tenant or employee ownership mismatch on payslip snapshot for cycle=${cycleId} payslipSeq=${payslipSeq}.`,
    );
  }

  const renderInput = buildPayslipRenderInputFromSnapshot(lockedPayslip);
  const pdfBuffer = await deps.renderer.renderPayslipPdf(renderInput);

  if (
    !Buffer.isBuffer(pdfBuffer) ||
    pdfBuffer.byteLength < 5 ||
    pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-'
  ) {
    throw new Error(
      `[payroll-pdf-generate] Renderer returned invalid PDF payload for cycle=${cycleId} payslipSeq=${payslipSeq}.`,
    );
  }

  const stored = await deps.storage.putObject({
    key: objectKey,
    body: pdfBuffer,
    contentType: 'application/pdf',
    tenantId,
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
