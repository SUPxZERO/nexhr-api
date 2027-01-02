import { buildFallbackPdfBuffer } from './typst-preview.util';

export interface PayslipRenderInput {
  readonly companyNameKh: string;
  readonly companyNameEn: string;
  readonly employeeNameKh: string;
  readonly employeeNameEn: string;
  readonly employeeCode: string;
  readonly department: string;
  readonly position: string;
  readonly contractType: string;
  readonly payPeriod: string;
  readonly payDate: string;
  readonly payslipSeq: number;
  readonly nbcFxRate: number;

  // Section 1: Earnings & Statutory Additions (exact KHR authoritative)
  readonly baseSalaryUsd: number;
  readonly baseSalaryKhr?: number;
  readonly dayOtHours: number;
  readonly dayOtPayUsd: number;
  readonly dayOtPayKhr?: number;
  readonly nightOtHours: number;
  readonly nightOtPayUsd: number;
  readonly nightOtPayKhr?: number;
  readonly allowancesUsd: number;
  readonly allowancesKhr?: number;
  readonly bonusUsd?: number;
  readonly bonusKhr?: number;
  readonly prakas443SeniorityUsd?: number;
  readonly prakas443SeniorityKhr?: number;
  readonly fdcSeveranceUsd?: number;
  readonly fdcSeveranceKhr?: number;
  readonly prakas443FdcUsd: number;
  readonly grossPayUsd: number;
  readonly grossPayKhr: number;
  readonly totalEarningsUsd?: number;
  readonly totalEarningsKhr?: number;

  // Section 2: Employee Deductions (exact KHR authoritative)
  readonly nssfPensionEmployeeUsd: number;
  readonly nssfPensionEmployeeKhr?: number;
  readonly gdtTosUsd: number;
  readonly gdtTosKhr: number;
  readonly loanDeductionUsd?: number;
  readonly loanDeductionKhr?: number;
  readonly advanceDeductionUsd?: number;
  readonly advanceDeductionKhr?: number;
  readonly totalDeductionsUsd: number;
  readonly totalDeductionsKhr: number;

  // Section 3: Employer Statutory Contributions (non-deducted from employee net pay)
  readonly nssfEmploymentInjuryUsd: number;
  readonly nssfEmploymentInjuryKhr?: number;
  readonly nssfHealthCareUsd: number;
  readonly nssfHealthCareKhr?: number;
  readonly nssfPensionEmployerUsd?: number;
  readonly nssfPensionEmployerKhr?: number;
  readonly fbtEmployerUsd?: number;
  readonly fbtEmployerKhr?: number;
  readonly totalEmployerContribUsd?: number;
  readonly totalEmployerContribKhr?: number;

  // Net Pay
  readonly netPayUsd: number;
  readonly netPayKhr: number;
}

export interface NormalizedPayslipRenderInput {
  readonly companyNameKh: string;
  readonly companyNameEn: string;
  readonly employeeNameKh: string;
  readonly employeeNameEn: string;
  readonly employeeCode: string;
  readonly department: string;
  readonly position: string;
  readonly contractType: string;
  readonly payPeriod: string;
  readonly payDate: string;
  readonly payslipSeq: number;
  readonly nbcFxRate: number;

  readonly baseSalaryUsd: number;
  readonly baseSalaryKhr: number;
  readonly dayOtHours: number;
  readonly dayOtPayUsd: number;
  readonly dayOtPayKhr: number;
  readonly nightOtHours: number;
  readonly nightOtPayUsd: number;
  readonly nightOtPayKhr: number;
  readonly allowancesUsd: number;
  readonly allowancesKhr: number;
  readonly bonusUsd: number;
  readonly bonusKhr: number;
  readonly prakas443SeniorityUsd: number;
  readonly prakas443SeniorityKhr: number;
  readonly fdcSeveranceUsd: number;
  readonly fdcSeveranceKhr: number;
  readonly grossPayUsd: number;
  readonly grossPayKhr: number;
  readonly totalEarningsUsd: number;
  readonly totalEarningsKhr: number;

  readonly nssfPensionEmployeeUsd: number;
  readonly nssfPensionEmployeeKhr: number;
  readonly gdtTosUsd: number;
  readonly gdtTosKhr: number;
  readonly loanDeductionUsd: number;
  readonly loanDeductionKhr: number;
  readonly advanceDeductionUsd: number;
  readonly advanceDeductionKhr: number;
  readonly totalDeductionsUsd: number;
  readonly totalDeductionsKhr: number;

  readonly nssfEmploymentInjuryUsd: number;
  readonly nssfEmploymentInjuryKhr: number;
  readonly nssfHealthCareUsd: number;
  readonly nssfHealthCareKhr: number;
  readonly nssfPensionEmployerUsd: number;
  readonly nssfPensionEmployerKhr: number;
  readonly fbtEmployerUsd: number;
  readonly fbtEmployerKhr: number;
  readonly totalEmployerContribUsd: number;
  readonly totalEmployerContribKhr: number;

  readonly netPayUsd: number;
  readonly netPayKhr: number;
}

const MAX_TEXT_FIELD_LEN = 240;
// eslint-disable-next-line no-control-regex
const UNSAFE_CONTROL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

function cleanTextField(value: unknown, maxLen = MAX_TEXT_FIELD_LEN): string {
  if (typeof value !== 'string') {
    return value == null ? '' : String(value).replace(UNSAFE_CONTROL_RE, '').slice(0, maxLen);
  }
  return value.replace(UNSAFE_CONTROL_RE, '').slice(0, maxLen);
}

function finiteNum(value: number | undefined, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Normalizes a `PayslipRenderInput` so exact integer KHR values are NEVER
 * overwritten or back-multiplied from rounded USD values.
 */
export function normalizePayslipRenderInput(
  input: PayslipRenderInput,
): NormalizedPayslipRenderInput {
  const fx = Number.isFinite(input.nbcFxRate) && input.nbcFxRate > 0 ? input.nbcFxRate : 1;
  const exactKhr = (khr: number | undefined, usdFallback: number): number =>
    typeof khr === 'number' && Number.isFinite(khr)
      ? Math.round(khr)
      : Math.round(finiteNum(usdFallback) * fx);
  const exactUsd = (usd: number | undefined, khrVal: number): number =>
    typeof usd === 'number' && Number.isFinite(usd)
      ? Number(usd.toFixed(2))
      : Number((khrVal / fx).toFixed(2));

  const baseSalaryUsd = finiteNum(input.baseSalaryUsd);
  const baseSalaryKhr = exactKhr(input.baseSalaryKhr, baseSalaryUsd);
  const dayOtHours = finiteNum(input.dayOtHours);
  const dayOtPayUsd = finiteNum(input.dayOtPayUsd);
  const dayOtPayKhr = exactKhr(input.dayOtPayKhr, dayOtPayUsd);
  const nightOtHours = finiteNum(input.nightOtHours);
  const nightOtPayUsd = finiteNum(input.nightOtPayUsd);
  const nightOtPayKhr = exactKhr(input.nightOtPayKhr, nightOtPayUsd);
  const allowancesUsd = finiteNum(input.allowancesUsd);
  const allowancesKhr = exactKhr(input.allowancesKhr, allowancesUsd);
  const bonusKhr = exactKhr(input.bonusKhr, finiteNum(input.bonusUsd));
  const bonusUsd = exactUsd(input.bonusUsd, bonusKhr);

  const hasSplitSeniorityFdc =
    input.prakas443SeniorityKhr !== undefined ||
    input.fdcSeveranceKhr !== undefined ||
    input.prakas443SeniorityUsd !== undefined ||
    input.fdcSeveranceUsd !== undefined;

  const prakas443SeniorityUsd = hasSplitSeniorityFdc
    ? finiteNum(input.prakas443SeniorityUsd)
    : finiteNum(input.prakas443FdcUsd);
  const prakas443SeniorityKhr = exactKhr(input.prakas443SeniorityKhr, prakas443SeniorityUsd);
  const fdcSeveranceUsd = finiteNum(input.fdcSeveranceUsd);
  const fdcSeveranceKhr = exactKhr(input.fdcSeveranceKhr, fdcSeveranceUsd);

  const grossPayUsd = finiteNum(input.grossPayUsd);
  const grossPayKhr = Math.round(finiteNum(input.grossPayKhr));
  const totalEarningsKhr =
    typeof input.totalEarningsKhr === 'number' && Number.isFinite(input.totalEarningsKhr)
      ? Math.round(input.totalEarningsKhr)
      : grossPayKhr + prakas443SeniorityKhr + fdcSeveranceKhr;
  const totalEarningsUsd = exactUsd(input.totalEarningsUsd, totalEarningsKhr);

  const nssfPensionEmployeeUsd = finiteNum(input.nssfPensionEmployeeUsd);
  const nssfPensionEmployeeKhr = exactKhr(input.nssfPensionEmployeeKhr, nssfPensionEmployeeUsd);
  const gdtTosUsd = finiteNum(input.gdtTosUsd);
  const gdtTosKhr = Math.round(finiteNum(input.gdtTosKhr));
  const loanDeductionKhr = exactKhr(input.loanDeductionKhr, finiteNum(input.loanDeductionUsd));
  const loanDeductionUsd = exactUsd(input.loanDeductionUsd, loanDeductionKhr);
  const advanceDeductionKhr = exactKhr(input.advanceDeductionKhr, finiteNum(input.advanceDeductionUsd));
  const advanceDeductionUsd = exactUsd(input.advanceDeductionUsd, advanceDeductionKhr);
  const totalDeductionsUsd = finiteNum(input.totalDeductionsUsd);
  const totalDeductionsKhr = Math.round(finiteNum(input.totalDeductionsKhr));

  const nssfEmploymentInjuryUsd = finiteNum(input.nssfEmploymentInjuryUsd);
  const nssfEmploymentInjuryKhr = exactKhr(input.nssfEmploymentInjuryKhr, nssfEmploymentInjuryUsd);
  const nssfHealthCareUsd = finiteNum(input.nssfHealthCareUsd);
  const nssfHealthCareKhr = exactKhr(input.nssfHealthCareKhr, nssfHealthCareUsd);
  const nssfPensionEmployerKhr =
    typeof input.nssfPensionEmployerKhr === 'number' && Number.isFinite(input.nssfPensionEmployerKhr)
      ? Math.round(input.nssfPensionEmployerKhr)
      : input.nssfPensionEmployerUsd !== undefined && Number.isFinite(input.nssfPensionEmployerUsd)
        ? Math.round(input.nssfPensionEmployerUsd * fx)
        : nssfPensionEmployeeKhr;
  const nssfPensionEmployerUsd = exactUsd(input.nssfPensionEmployerUsd, nssfPensionEmployerKhr);
  const fbtEmployerKhr = exactKhr(input.fbtEmployerKhr, finiteNum(input.fbtEmployerUsd));
  const fbtEmployerUsd = exactUsd(input.fbtEmployerUsd, fbtEmployerKhr);

  const totalEmployerContribKhr =
    typeof input.totalEmployerContribKhr === 'number' && Number.isFinite(input.totalEmployerContribKhr)
      ? Math.round(input.totalEmployerContribKhr)
      : nssfEmploymentInjuryKhr + nssfHealthCareKhr + nssfPensionEmployerKhr + fbtEmployerKhr;
  const totalEmployerContribUsd = exactUsd(input.totalEmployerContribUsd, totalEmployerContribKhr);

  return {
    companyNameKh: cleanTextField(input.companyNameKh),
    companyNameEn: cleanTextField(input.companyNameEn),
    employeeNameKh: cleanTextField(input.employeeNameKh),
    employeeNameEn: cleanTextField(input.employeeNameEn),
    employeeCode: cleanTextField(input.employeeCode, 64),
    department: cleanTextField(input.department, 128),
    position: cleanTextField(input.position, 128),
    contractType: cleanTextField(input.contractType, 64),
    payPeriod: cleanTextField(input.payPeriod, 32),
    payDate: cleanTextField(input.payDate, 32),
    payslipSeq: Math.max(0, Math.round(finiteNum(input.payslipSeq))),
    nbcFxRate: fx,
    baseSalaryUsd, baseSalaryKhr, dayOtHours, dayOtPayUsd, dayOtPayKhr,
    nightOtHours, nightOtPayUsd, nightOtPayKhr, allowancesUsd, allowancesKhr,
    bonusUsd, bonusKhr,
    prakas443SeniorityUsd: exactUsd(prakas443SeniorityUsd, prakas443SeniorityKhr),
    prakas443SeniorityKhr,
    fdcSeveranceUsd: exactUsd(fdcSeveranceUsd, fdcSeveranceKhr),
    fdcSeveranceKhr,
    grossPayUsd, grossPayKhr, totalEarningsUsd, totalEarningsKhr,
    nssfPensionEmployeeUsd, nssfPensionEmployeeKhr, gdtTosUsd, gdtTosKhr,
    loanDeductionUsd, loanDeductionKhr, advanceDeductionUsd, advanceDeductionKhr,
    totalDeductionsUsd, totalDeductionsKhr,
    nssfEmploymentInjuryUsd, nssfEmploymentInjuryKhr, nssfHealthCareUsd, nssfHealthCareKhr,
    nssfPensionEmployerUsd, nssfPensionEmployerKhr, fbtEmployerUsd, fbtEmployerKhr,
    totalEmployerContribUsd, totalEmployerContribKhr,
    netPayUsd: finiteNum(input.netPayUsd),
    netPayKhr: Math.round(finiteNum(input.netPayKhr)),
  };
}

export function buildMinimalPayslipFallbackPdf(data: NormalizedPayslipRenderInput): Buffer {
  return buildFallbackPdfBuffer([
    `NEXHR PAYSLIP (fallback-dev-pdf - Typst binary absent)`,
    `Company: ${data.companyNameEn}`,
    `Period: ${data.payPeriod} | Seq: #${data.payslipSeq} | Pay Date: ${data.payDate}`,
    `Employee: ${data.employeeNameEn} (${data.employeeCode})`,
    `Dept/Pos: ${data.department} / ${data.position} [${data.contractType}]`,
    `NBC FX Rate: 1 USD = ${data.nbcFxRate} KHR`,
    `--- 1. Earnings & Statutory Additions ---`,
    `Base Salary: $${data.baseSalaryUsd.toFixed(2)} (${data.baseSalaryKhr} KHR)`,
    `Day OT (05:00-22:00): ${data.dayOtHours}h = $${data.dayOtPayUsd.toFixed(2)} (${data.dayOtPayKhr} KHR)`,
    `Night OT (22:00-05:00): ${data.nightOtHours}h = $${data.nightOtPayUsd.toFixed(2)} (${data.nightOtPayKhr} KHR)`,
    `Bonus & Allowances: $${(data.allowancesUsd + data.bonusUsd).toFixed(2)} (${data.allowancesKhr + data.bonusKhr} KHR)`,
    `Prakas 443 Seniority: $${data.prakas443SeniorityUsd.toFixed(2)} (${data.prakas443SeniorityKhr} KHR) | FDC 5%: $${data.fdcSeveranceUsd.toFixed(2)} (${data.fdcSeveranceKhr} KHR)`,
    `Gross Pay: $${data.grossPayUsd.toFixed(2)} (${data.grossPayKhr} KHR) | Total Additions: $${data.totalEarningsUsd.toFixed(2)} (${data.totalEarningsKhr} KHR)`,
    `--- 2. Employee Deductions ---`,
    `NSSF Pension (EE 2.0%): $${data.nssfPensionEmployeeUsd.toFixed(2)} (${data.nssfPensionEmployeeKhr} KHR) | GDT ToS: $${data.gdtTosUsd.toFixed(2)} (${data.gdtTosKhr} KHR)`,
    `Loans: $${data.loanDeductionUsd.toFixed(2)} (${data.loanDeductionKhr} KHR) | Advances: $${data.advanceDeductionUsd.toFixed(2)} (${data.advanceDeductionKhr} KHR)`,
    `Total Employee Deductions: $${data.totalDeductionsUsd.toFixed(2)} (${data.totalDeductionsKhr} KHR)`,
    `--- 3. Employer Statutory Contributions ---`,
    `NSSF Injury (ER 0.8%): ${data.nssfEmploymentInjuryKhr} KHR | Health (ER 2.6%): ${data.nssfHealthCareKhr} KHR | Pension (ER 2.0%): ${data.nssfPensionEmployerKhr} KHR | FBT (ER 20%): ${data.fbtEmployerKhr} KHR`,
    `NET PAY: $${data.netPayUsd.toFixed(2)} | ${data.netPayKhr} KHR`,
  ]);
}
