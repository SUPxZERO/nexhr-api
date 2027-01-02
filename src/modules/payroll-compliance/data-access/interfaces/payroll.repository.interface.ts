import type { UnitOfWork } from '../../../../common/types/unit-of-work';

export const PAYROLL_REPOSITORY = Symbol('PAYROLL_REPOSITORY');

/**
 * Standardizes `opening6mWageHistory` parsing.
 * Supports canonical `[{ period, grossWageKhr }]` entries as well as legacy
 * scalar string/number arrays.
 */
export function parseOpening6mWageHistory(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const result: string[] = [];
  for (const item of raw) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      const entry = item as Record<string, unknown>;
      const wage = entry.grossWageKhr ?? entry.gross_wage_khr ?? entry.amountKhr;
      if (wage !== undefined && wage !== null && String(wage).trim() !== '') {
        result.push(String(wage));
      }
    } else if (typeof item === 'string' || typeof item === 'number') {
      const trimmed = String(item).trim();
      if (trimmed !== '') {
        result.push(trimmed);
      }
    }
  }
  return result;
}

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

export interface DynamicContractComponentFact {
  componentCode: string;
  rateOrAmount: string;
  currency: string;
}

export interface ApprovedPayrollAdjustmentFact {
  adjustmentId: string;
  componentCode: string;
  deltaAmountKhr: string;
  sourceType: string;
}

export interface PayrollEmployeeFact {
  employeeId: string;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  departmentName?: string;
  positionTitle?: string;
  contractId?: string | null;
  contractType: 'UDC' | 'FDC';
  residencyStatus: 'RESIDENT' | 'NON_RESIDENT';
  dependentsCount: number;
  enableSalaryTax: boolean;
  enableSeniority: boolean;
  baseSalaryAmount: string;
  fullContractBaseSalaryAmount?: string;
  salaryCurrency: 'USD' | 'KHR';
  prorationFactor?: string;
  activeServiceDays?: number;
  divisorDays?: number;
  divisorMode?: string;
  hireDate?: Date;
  terminationDate?: Date | null;
  departureReason?: string | null;
  isFdcExpiryInPeriod?: boolean;
  priorLockedNexhrFdcGrossKhr?: string;
  workedDaysInSemester: number;
  tenureMonths?: number;
  opening6mWageHistoryKhr: string[];
  priorFdcGrossWagesTotalKhr: string;
  currentFdcGrossWagesTotalKhr: string;
  fringeBenefitAmountKhr: string;
  loanDeductionKhr: string;
  advanceDeductionKhr: string;
  allowancesKhr: string;
  overtimePayKhr: string;
  bonusKhr: string;
  dayOtHours?: string;
  dayOtPayKhr?: string;
  nightOtHours?: string;
  nightOtPayKhr?: string;
  nightShiftDiffKhr?: string;
  holidayOtPayKhr?: string;
  unpaidLeaveDays?: string;
  unpaidLeaveDeductionKhr?: string;
  sickLeaveDeductionKhr?: string;
  unusedAnnualLeaveDays?: string;
  totalActiveAdvanceBalanceKhr?: string;
  dynamicComponentAssignments?: DynamicContractComponentFact[];
  metricValues?: Record<string, string>;
  approvedAdjustments?: ApprovedPayrollAdjustmentFact[];
  bankCode: string | null;
  bankAccountMasked: string | null;
  nssfId?: string | null;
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

export interface PayslipLineItemPersistRecord {
  payslipSeq: number;
  lineSeq: number;
  componentCode: string;
  componentVer: number;
  phase: 'EARNING' | 'STATUTORY' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';
  qty: string;
  rate: string;
  currency: string;
  amountNative: string;
  amountKhr: string;
  fxRate: string;
  explainText: string | null;
  adjustmentId?: string | null;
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
  lineItems?: PayslipLineItemPersistRecord[];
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
  journalPayload?: Record<string, unknown>;
  createdByUserId: string;
}

export interface EmployeeDisbursementAccountRecord {
  employeeId: string;
  employeeCode: string;
  bankCode: string | null;
  bankAccountEnc: string | null;
  bakongAccountId?: string | null;
}

export interface GlAccountMappingRecord {
  componentCode: string;
  debitAccount: string;
  creditAccount: string;
  costCenter: string | null;
}

export interface PayGroupRecord {
  payGroupId: string;
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  cycleType: string;
  divisorMode: string;
  defaultCurrency: string;
  mtdTaxTrueUp: boolean;
  minNetPayKhr: string;
  version: number;
  createdAt: Date;
}

export interface CreatePayGroupInput {
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  cycleType?: string;
  divisorMode?: string;
  defaultCurrency?: string;
  mtdTaxTrueUp?: boolean;
  minNetPayKhr?: string;
}

export interface PayrollComponentRecord {
  componentId: string;
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  phase: string;
  calcMode: string;
  formulaAst: string | null;
  dependsOnCodes: string[];
  currency: string;
  taxTreatment: string;
  nssfIncludable: boolean;
  seniorityBaseIncludable: boolean;
  shortfallPolicy: string;
  priorityOrder: number;
  isSystemLocked: boolean;
  isEnabled: boolean;
  visibleOnPayslip: boolean;
  version: number;
  status: string;
  createdAt: Date;
}

export interface CreatePayrollComponentInput {
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  phase: 'EARNING' | 'STATUTORY' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';
  calcMode:
    | 'FIXED'
    | 'RATE_X_METRIC'
    | 'PERCENT_OF'
    | 'TIERED_BRACKET'
    | 'FORMULA_AST'
    | 'STATUTORY_NSSF'
    | 'STATUTORY_TOS'
    | 'STATUTORY_PRAKAS443'
    | 'STATUTORY_FDC';
  formulaAst?: string | null;
  dependsOnCodes?: string[];
  currency?: string;
  taxTreatment?: 'TAXABLE_TOS' | 'FRINGE_BENEFIT_20PCT' | 'TAX_EXEMPT';
  nssfIncludable?: boolean;
  seniorityBaseIncludable?: boolean;
  shortfallPolicy?: 'CARRY_FORWARD' | 'PARTIAL' | 'WRITE_OFF_APPROVAL' | 'BLOCK';
  priorityOrder?: number;
  visibleOnPayslip?: boolean;
}

export interface PayrollCycleSummary {
  cycleId: string;
  tenantId: string;
  branchId: string | null;
  payGroupId: string | null;
  snapshotId: string;
  periodMonth: string;
  cycleCode: string;
  cycleType: string;
  payCycleDays: number;
  serviceStartDate: Date;
  serviceEndDate: Date;
  nbcUsdKhrRate: string;
  cycleStatus: string;
  totalDisbursement: string;
  preparerId: string;
  approverId: string | null;
  soloOwnerOverride?: boolean;
  glExportBatchId: string | null;
  lockedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  payslipCount?: number;
}

export interface CreatePayrollCycleInput {
  tenantId: string;
  branchId?: string | null;
  payGroupId?: string | null;
  snapshotId: string;
  periodMonth: string;
  cycleCode: string;
  cycleType?: string;
  payCycleDays?: number;
  serviceStartDate: Date;
  serviceEndDate: Date;
  nbcUsdKhrRate: string;
  preparerId: string;
}

export interface PayslipDetailRecord {
  payslipId: string;
  cycleId: string;
  payslipSeq: number;
  tenantId: string;
  companyNameEn: string | null;
  companyNameKh: string | null;
  employeeId: string;
  employeeUserId: string | null;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  branchId?: string | null;
  branchName?: string | null;
  departmentId?: string | null;
  departmentName: string | null;
  employeeManagerId?: string | null;
  positionTitle: string | null;
  contractType: string | null;
  nssfId: string | null;
  bankCode: string | null;
  bankAccountMasked: string | null;
  periodMonth: string;
  nbcUsdKhrRate: string;
  currency: string;
  grossPayKhr: string;
  nssfContributions: Record<string, unknown>;
  gdtTosTax: string;
  fbtEmployerTax: string;
  seniorityIndemnity: string;
  fdcSeverance: string;
  loanDeduction: string;
  advanceDeduction: string;
  netPay: string;
  netPayRoundedKhr: string;
  snapshotSetHash: string | null;
  status: string;
  pdfObjectKey: string | null;
  isReversed: boolean;
  lockedAt?: Date | null;
  createdAt: Date;
  lineItems: PayslipLineItemPersistRecord[];
}

export interface RuleTraceRecord {
  snapshotId: string;
  traceSeq: number;
  targetRecordId: string;
  factsSummary: Record<string, unknown>;
  filterVerdict: string;
  rankPosition: number | null;
  explainJson: Record<string, unknown>;
  executedAt: Date;
}

export interface ApproveCyclePersistInput {
  tenantId: string;
  cycleId: string;
  approverId: string;
  preparerId: string;
  summaryEn: string;
  soloOwnerOverride?: boolean;
  overrideReason?: string | null;
}

export interface SoloOwnerOverrideEligibilityRecord {
  isActiveSystemDefaultOwner: boolean;
  activeOwnerCount: number;
  mfaEnabled: boolean;
  totpSecretEnc: string | null;
}

export interface MarkCyclePaidPersistInput {
  tenantId: string;
  cycleId: string;
  paidByUserId: string;
  paymentReference?: string | null;
  paidNote?: string | null;
}

export interface MarkCyclePaidPersistResult {
  cycleId: string;
  cycleStatus: 'PAID';
  paidByUserId: string;
  paidAt: Date;
  totalDisbursementKhr: string;
  auditId: string;
}

export interface SaveFinalSettlementInput {
  tenantId: string;
  cycleId: string;
  snapshotId: string;
  nbcUsdKhrRate: string;
  employeeId: string;
  payslip: Omit<PayslipPersistRecord, 'payslipSeq'>;
  lineItems: Array<Omit<PayslipLineItemPersistRecord, 'payslipSeq'>>;
  trace: Omit<RuleTracePersistRecord, 'traceSeq'>;
  appliedAdvanceDeductionKhr: string;
}

export interface ActorEmployeeScopeRecord {
  employeeId: string;
  branchId: string | null;
  departmentId: string | null;
}

export interface PayrollCycleExportAggregate {
  cycleId: string;
  employeeCount: number;
  totalGrossKhr: string;
  totalNetKhr: string;
  totalTaxKhr: string;
  totalNssfKhr: string;
}

export interface ApproveCyclePersistResult {
  cycleId: string;
  cycleStatus: 'LOCKED';
  approverId: string;
  lockedAt: Date;
  auditId: string;
  lockedAttendanceSummaryCount?: number;
  lockedDailyScheduleCount?: number;
}

export interface CreateForwardPayrollAdjustmentInput {
  tenantId: string;
  employeeId: string;
  originCycleId: string;
  componentCode: string;
  deltaAmountKhr: string;
  sourceType: string;
  diffJson: Record<string, unknown>;
  actorUserId: string;
  targetCycleId?: string | null;
  approvalWorkflowId?: string | null;
  status?: 'PENDING' | 'APPROVED';
  summaryEn?: string;
}

export interface PayrollAdjustmentRecord {
  adjustmentId: string;
  tenantId: string;
  employeeId: string;
  originCycleId: string;
  targetCycleId: string | null;
  componentCode: string;
  deltaAmountKhr: string;
  sourceType: string;
  diffJson: Record<string, unknown>;
  status: string;
  approvalWorkflowId: string | null;
  createdAt: Date;
}

export interface RecordPayrollWormAuditInput {
  tenantId: string;
  actorUserId: string;
  action: string;
  entityType: string;
  entityId: string;
  summaryEn: string;
  beforeAfterJson: Record<string, unknown>;
}

export interface IPayrollRepository {
  findStatutorySnapshot(
    tenantId: string,
    asOfDate?: Date,
  ): Promise<StatutorySnapshotRecord | null>;

  findSnapshotById(
    tenantId: string,
    snapshotId: string,
  ): Promise<StatutorySnapshotRecord | null>;

  loadPayrollFacts(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    fxRateKhr?: string,
  ): Promise<PayrollEmployeeFact[]>;

  savePayrollRunAndTraces(
    input: SavePayrollRunInput,
  ): Promise<{ cycleId: string; savedPayslipCount: number; savedTraceCount: number; savedLineItemCount: number }>;

  upsertFinalSettlementPayslip(
    input: SaveFinalSettlementInput,
  ): Promise<{ cycleId: string; payslipSeq: number; totalDisbursementKhr: string }>;

  findPreviousCycleTotals(
    tenantId: string,
    periodMonth: string,
  ): Promise<PreviousCycleTotals | null>;

  recordBankExportArtifact(
    input: BankExportArtifactInput,
  ): Promise<{ artifactId: string; batchId: string }>;

  findEmployeeDisbursementAccounts(
    tenantId: string,
    employeeIds: string[],
  ): Promise<Map<string, EmployeeDisbursementAccountRecord>>;

  findGlAccountMappings(tenantId: string): Promise<GlAccountMappingRecord[]>;

  listPayGroups(tenantId: string): Promise<PayGroupRecord[]>;

  createPayGroup(input: CreatePayGroupInput): Promise<PayGroupRecord>;

  listComponents(tenantId: string): Promise<PayrollComponentRecord[]>;

  createComponent(input: CreatePayrollComponentInput): Promise<PayrollComponentRecord>;

  listCycles(tenantId: string): Promise<PayrollCycleSummary[]>;

  findCycleById(tenantId: string, cycleId: string): Promise<PayrollCycleSummary | null>;

  createCycle(input: CreatePayrollCycleInput): Promise<PayrollCycleSummary>;

  approveCycleAndAudit(
    input: ApproveCyclePersistInput,
  ): Promise<ApproveCyclePersistResult>;

  approveCycleAndAuditInUow?(
    uow: UnitOfWork,
    input: ApproveCyclePersistInput,
  ): Promise<ApproveCyclePersistResult>;

  findCycleByIdInUow?(
    uow: UnitOfWork,
    tenantId: string,
    cycleId: string,
  ): Promise<PayrollCycleSummary | null>;

  listPayslipsForCycleInUow?(
    uow: UnitOfWork,
    tenantId: string,
    cycleId: string,
  ): Promise<PayslipDetailRecord[]>;

  findPreviousCycleTotalsInUow?(
    uow: UnitOfWork,
    tenantId: string,
    periodMonth: string,
  ): Promise<PreviousCycleTotals | null>;

  createForwardPayrollAdjustmentInUow?(
    uow: UnitOfWork,
    input: CreateForwardPayrollAdjustmentInput,
  ): Promise<PayrollAdjustmentRecord>;

  recordWormAuditLogInUow?(
    uow: UnitOfWork,
    input: RecordPayrollWormAuditInput,
  ): Promise<{ auditId: string }>;

  markCyclePaidAndAudit(
    input: MarkCyclePaidPersistInput,
  ): Promise<MarkCyclePaidPersistResult>;

  listPayslipsForCycle(tenantId: string, cycleId: string): Promise<PayslipDetailRecord[]>;

  listPayslipsForUser(tenantId: string, userId: string): Promise<PayslipDetailRecord[]>;

  findPayslipDetail(tenantId: string, cycleId: string, payslipSeq: number): Promise<PayslipDetailRecord | null>;

  findPayslipTrace(
    tenantId: string,
    snapshotId: string | null,
    employeeId: string,
    cycleId?: string,
  ): Promise<RuleTraceRecord | null>;

  updatePayslipPdfKey(tenantId: string, cycleId: string, payslipSeq: number, pdfObjectKey: string): Promise<void>;

  resolveActorEmployeeScope?(
    tenantId: string,
    userId: string,
  ): Promise<ActorEmployeeScopeRecord | null>;

  getSoloOwnerOverrideEligibility?(
    tenantId: string,
    userId: string,
  ): Promise<SoloOwnerOverrideEligibilityRecord | null>;

  recordWormAuditLog?(
    input: RecordPayrollWormAuditInput,
  ): Promise<{ auditId: string }>;

  findCycleExportAggregates?(
    tenantId: string,
    cycleIds: string[],
  ): Promise<Map<string, PayrollCycleExportAggregate>>;
}
