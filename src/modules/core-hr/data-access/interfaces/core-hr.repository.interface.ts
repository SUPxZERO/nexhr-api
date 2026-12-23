export const CORE_HR_REPOSITORY = Symbol('CORE_HR_REPOSITORY');

export type ContractTypeValue = 'UDC' | 'FDC';

export type PayBasisValue =
  | 'MONTHLY_FIXED'
  | 'DAILY_RATE'
  | 'HOURLY_RATE'
  | 'PIECE_UNIT_RATE'
  | 'COMMISSION_KPI'
  | 'HYBRID';

export type DepartureReasonValue =
  | 'RESIGNATION'
  | 'TERMINATION_CAUSE'
  | 'TERMINATION_NO_CAUSE'
  | 'FDC_EXPIRY'
  | 'RETIREMENT'
  | 'MUTUAL_AGREEMENT'
  | 'PROBATION_FAIL';

export interface TenantRecord {
  tenantId: string;
  companyName: string;
  khmerName: string;
  taxId: string | null;
  domainSlug: string;
  status: string;
  defaultCurrency: string;
  retentionPolicyJson: unknown | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BranchRecord {
  branchId: string;
  tenantId: string;
  branchName: string;
  isPilot: boolean;
  radiusMeters: number;
  deviceIps: string[];
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertBranchInput {
  branchId?: string;
  tenantId: string;
  branchName: string;
  isPilot?: boolean;
  radiusMeters?: number;
  deviceIps?: string[];
}

export interface EmployeeRecord {
  employeeId: string;
  tenantId: string;
  branchId: string;
  departmentId: string;
  managerId: string | null;
  userId: string | null;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  nssfId: string | null;
  bankCode: string | null;
  dependentsCount: number;
  residencyStatus: string;
  enableSalaryTax: boolean;
  enableSeniority: boolean;
  payGroupId: string | null;
  devicePin: string | null;
  version: number;
  hireDate: Date;
  terminationDate: Date | null;
  departureReason: DepartureReasonValue | null;
  status: string;
  opening6mWageHistory: unknown | null;
  openingWorkedDaysInSemester: number;
  openingLeaveBalances: unknown | null;
  customFields: unknown | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface UpsertEmployeeInput {
  employeeId?: string;
  tenantId: string;
  branchId: string;
  departmentId: string;
  managerId?: string | null;
  userId?: string | null;
  employeeCode: string;
  fullNameEn: string;
  fullNameKh: string;
  nationalIdEnc?: string | null;
  nssfId?: string | null;
  bankCode?: string | null;
  bankAccountEnc?: string | null;
  dependentsCount?: number;
  residencyStatus?: string;
  enableSalaryTax?: boolean;
  enableSeniority?: boolean;
  payGroupId?: string | null;
  devicePin?: string | null;
  hireDate: Date;
  status?: string;
  customFields?: Record<string, unknown> | null;
}

export interface ContractWithPriorTenureRecord {
  contractId: string;
  tenantId: string;
  employeeId: string;
  contractType: ContractTypeValue;
  payBasis: PayBasisValue;
  salaryCurrency: string;
  validFrom: Date;
  validTo: Date | null;
  systemValidFrom: Date;
  supersedesContractId: string | null;
  version: number;
  cumulativeFdcMonths: number;
  priorCumulativeFdcMonths: number;
  priorFdcStartDate: Date | null;
  priorFdcGrossWagesTotal: number;
  probationMonths: number;
  tacitUdcConversionPending: boolean;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface OpeningWageHistoryEntry {
  period: string;
  grossWage: number;
  currency: string;
  workedDays: number;
}

export interface OpeningLeaveBalanceEntry {
  leaveTypeCode: string;
  balanceDays: number;
  asOfDate: string;
}

export interface SaveOpeningBalancesInput {
  tenantId: string;
  employeeId: string;
  opening6mWageHistory: OpeningWageHistoryEntry[];
  openingWorkedDaysInSemester: number;
  openingLeaveBalances: OpeningLeaveBalanceEntry[];
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
}

export interface OffboardingBundleInput {
  tenantId: string;
  employeeId: string;
  terminationDate: Date;
  departureReason: DepartureReasonValue;
  actorUserId?: string;
  reasonNote?: string;
}

export interface OffboardingBundleResult {
  employeeId: string;
  tenantId: string;
  status: string;
  terminationDate: Date;
  departureReason: DepartureReasonValue;
  contractsClosedCount: number;
  userAccountDeactivated: boolean;
  biometricWipeQueued: boolean;
}

export interface ICoreHrRepository {
  findTenantById(tenantId: string): Promise<TenantRecord | null>;
  upsertBranch(input: UpsertBranchInput): Promise<BranchRecord>;
  upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord>;
  findContractsWithPriorTenure(
    tenantId: string,
    employeeId: string,
  ): Promise<ContractWithPriorTenureRecord[]>;
  saveOpeningBalances(input: SaveOpeningBalancesInput): Promise<EmployeeRecord>;
  executeOffboardingBundle(
    input: OffboardingBundleInput,
  ): Promise<OffboardingBundleResult>;
}
