export const PAYROLL_REPOSITORY = Symbol('PAYROLL_REPOSITORY');

export interface StatutorySnapshotRecord {
  snapshotId: string;
  tenantId: string;
  moduleKey: string;
  versionTag: string;
  rulePayload: Record<string, unknown>;
  validFrom: Date;
  validTo: Date | null;
  frozenHash: string;
  isStatutoryOverride: boolean;
  status: string;
}

export interface PayrollEmployeeFact {
  employeeId: string;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  contractType: 'UDC' | 'FDC';
  residencyStatus: 'RESIDENT' | 'NON_RESIDENT';
  dependentsCount: number;
  enableSalaryTax: boolean;
  enableSeniority: boolean;
  baseSalaryAmount: string;
  salaryCurrency: 'USD' | 'KHR';
  workedDaysInSemester: number;
  opening6mWageHistoryKhr: string[];
  priorFdcGrossWagesTotalKhr: string;
  currentFdcGrossWagesTotalKhr: string;
  fringeBenefitAmountKhr: string;
  loanDeductionKhr: string;
  advanceDeductionKhr: string;
  allowancesKhr: string;
  overtimePayKhr: string;
  bonusKhr: string;
  bankCode: string | null;
  bankAccountMasked: string | null;
}

export interface PayslipPersistRecord {
  payslipSeq: number;
  employeeId: string;
  currency: string;
  grossPayEnc: string;
  nssfContributions: Record<string, unknown>;
  gdtTosTax: string;
  fbtEmployerTax: string;
  seniorityIndemnity: string;
  fdcSeverance: string;
  loanDeduction: string;
  advanceDeduction: string;
  netPay: string;
  netPayEnc: string | null;
  netPayRoundedKhr: string;
  snapshotSetHash: string;
  status: string;
}

export interface RuleTracePersistRecord {
  snapshotId: string;
  traceSeq: number;
  targetRecordId: string;
  factsSummary: Record<string, unknown>;
  filterVerdict: string;
  rankPosition: number | null;
  explainJson: Record<string, unknown>;
}

export interface SavePayrollRunInput {
  tenantId: string;
  cycleId: string;
  snapshotId: string;
  periodMonth: string;
  cycleCode: string;
  nbcUsdKhrRate: string;
  cycleStatus: 'DRAFT' | 'CALCULATED' | 'RECONCILED' | 'APPROVED' | 'LOCKED' | 'PAID' | 'VOIDED';
  totalDisbursement: string;
  preparerId: string;
  approverId?: string | null;
  payslips: PayslipPersistRecord[];
  traces: RuleTracePersistRecord[];
}

export interface PreviousCycleTotals {
  cycleId: string;
  periodMonth: string;
  cycleCode: string;
  totalDisbursement: string;
  payslipCount: number;
  totalGdtTosTax: string;
  totalSeniorityIndemnity: string;
  totalFdcSeverance: string;
}

export interface BankExportArtifactInput {
  tenantId: string;
  cycleId: string;
  exportType: 'NSSF_PORTAL' | 'GDT_ETAX' | 'BAKONG_KHQR' | 'BANK_CSV' | 'GL_JOURNAL';
  bankCode?: string;
  batchId: string;
  objectKey: string;
  recordCount: number;
  totalAmountKhr: string;
  sha256Checksum: string;
  createdByUserId: string;
}

export interface IPayrollRepository {
  findStatutorySnapshot(
    tenantId: string,
    asOfDate?: Date,
  ): Promise<StatutorySnapshotRecord | null>;

  loadPayrollFacts(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
  ): Promise<PayrollEmployeeFact[]>;

  savePayrollRunAndTraces(
    input: SavePayrollRunInput,
  ): Promise<{ cycleId: string; savedPayslipCount: number; savedTraceCount: number }>;

  findPreviousCycleTotals(
    tenantId: string,
    periodMonth: string,
  ): Promise<PreviousCycleTotals | null>;

  recordBankExportArtifact(
    input: BankExportArtifactInput,
  ): Promise<{ artifactId: string; batchId: string }>;
}
