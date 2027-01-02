import type { UnitOfWork } from '../../../../common/types/unit-of-work';

export const CORE_HR_REPOSITORY = Symbol('CORE_HR_REPOSITORY');
export const LAST_OWNER_AUDIT_RECORDED = Symbol('LAST_OWNER_AUDIT_RECORDED');

export const CONTRACT_TYPES = ['UDC', 'FDC'] as const;
export type ContractTypeValue = (typeof CONTRACT_TYPES)[number];

export const CONTRACT_STATUSES = [
  'RUNNING',
  'SUPERSEDED',
  'TERMINATED',
  'EXPIRED',
  'CANCELLED',
] as const;
export type ContractStatusValue = (typeof CONTRACT_STATUSES)[number];

export const EMPLOYEE_STATUSES = [
  'ACTIVE',
  'PROBATION',
  'ON_LEAVE',
  'SUSPENDED',
  'TERMINATED',
] as const;
export type EmployeeStatusValue = (typeof EMPLOYEE_STATUSES)[number];

export const BULK_EMPLOYEE_ACTIONS = [
  'CHANGE_STATUS',
  'TRANSFER_BRANCH',
  'TRANSFER_DEPARTMENT',
] as const;
export type BulkEmployeeActionValue = (typeof BULK_EMPLOYEE_ACTIONS)[number];

export const RESIDENCY_STATUSES = ['RESIDENT', 'NON_RESIDENT'] as const;
export type ResidencyStatusValue = (typeof RESIDENCY_STATUSES)[number];

export const FDC_ALERT_FILTERS = [
  'NONE',
  'WARN_90D_CAP',
  'TACIT_UDC_CONVERSION_PENDING',
] as const;
export type FdcAlertFilterValue = (typeof FDC_ALERT_FILTERS)[number];

export const EMPLOYEE_SORT_FIELDS = [
  'employeeCode',
  'hireDate',
  'fullNameEn',
  'fullNameKh',
  'status',
  'createdAt',
] as const;
export type EmployeeSortFieldValue = (typeof EMPLOYEE_SORT_FIELDS)[number];

export const PAY_BASES = [
  'MONTHLY_FIXED',
  'DAILY_RATE',
  'HOURLY_RATE',
  'PIECE_UNIT_RATE',
  'COMMISSION_KPI',
  'HYBRID',
] as const;
export type PayBasisValue = (typeof PAY_BASES)[number];

export const DEPARTURE_REASONS = [
  'RESIGNATION',
  'TERMINATION_CAUSE',
  'TERMINATION_NO_CAUSE',
  'FDC_EXPIRY',
  'RETIREMENT',
  'MUTUAL_AGREEMENT',
  'PROBATION_FAIL',
] as const;
export type DepartureReasonValue = (typeof DEPARTURE_REASONS)[number];

export type CoreHrCustomFieldSensitivity = 'Basic' | 'Personal' | 'Sensitive';

export type CoreHrCustomFieldDataType =
  | 'STRING'
  | 'NUMBER'
  | 'BOOLEAN'
  | 'DATE'
  | 'ENUM'
  | 'ARRAY';

export interface CoreHrCustomFieldValidationRules {
  required?: boolean;
  min?: number;
  max?: number;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  enumValues?: string[];
}

export interface CoreHrCustomFieldDefinitionRecord {
  fieldDefId: string;
  tenantId: string;
  entityType: string;
  fieldKey: string;
  labelEn: string;
  labelKh: string;
  dataType: CoreHrCustomFieldDataType | string;
  validationJson: CoreHrCustomFieldValidationRules | null;
  sensitivity: CoreHrCustomFieldSensitivity | string;
  version: number;
}

export interface TenantRecord {
  tenantId: string;
  companyName: string;
  khmerName: string;
  taxId: string | null;
  domainSlug: string;
  status: string;
  defaultCurrency: string;
  retentionPolicyJson: unknown | null;
  brandingJson: unknown | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WriteCoreHrAuditLogInput {
  tenantId: string;
  actorUserId: string;
  actorKind?: 'HUMAN' | 'SYSTEM';
  action: string;
  entityType: string;
  entityId?: string | null;
  summaryEn?: string | null;
  summaryKh?: string | null;
  beforeAfterJson: Record<string, unknown>;
}

export interface UpdateTenantInput {
  companyName?: string;
  khmerName?: string;
  taxId?: string | null;
  defaultCurrency?: string;
  retentionPolicyJson?: Record<string, unknown> | null;
  brandingJson?: Record<string, unknown> | null;
  actorUserId?: string;
}

export interface AuditEntrySummary {
  auditId: string;
  action: string;
  entityType: string;
  entityId: string | null;
  actorUserId: string;
  summaryEn: string | null;
  summaryKh: string | null;
  createdAt: Date;
}

export interface TenantSummaryRecord {
  tenantId: string;
  totalEmployees: number;
  activeEmployees: number;
  branchCount: number;
  departmentCount: number;
  pendingLeaveRequests: number;
  pendingLeaveCount: number;
  latestPayrollPeriod: string | null;
  latestPayrollNetKhr: number;
  activeJobsCount: number;
  openJobsCount: number;
  activeCandidatesCount: number;
  recentAuditEntries: AuditEntrySummary[];
}

export interface TenantOverrideSprawlRecord {
  totalBranches: number;
  branchesWithOverrides: number;
  totalDepartments: number;
  departmentsWithOverrides: number;
  policyOverrideCount: number;
  branchHolidayOverrideCount: number;
}

export interface BranchRecord {
  branchId: string;
  tenantId: string;
  branchName: string;
  isPilot: boolean;
  radiusMeters: number;
  deviceIps: string[];
  configJson?: Record<string, unknown> | null;
  latitude: number | null;
  longitude: number | null;
  geofencePolygon: Record<string, unknown> | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateBranchInput {
  tenantId: string;
  branchName: string;
  isPilot?: boolean;
  radiusMeters?: number;
  deviceIps?: string[];
  latitude?: number | null;
  longitude?: number | null;
  geofencePolygon?: Record<string, unknown> | null;
  actorUserId?: string;
}

export interface UpdateBranchInput {
  branchName?: string;
  isPilot?: boolean;
  radiusMeters?: number;
  deviceIps?: string[];
  latitude?: number | null;
  longitude?: number | null;
  geofencePolygon?: Record<string, unknown> | null;
  actorUserId?: string;
}

export interface UpsertBranchInput {
  branchId?: string;
  tenantId: string;
  branchName: string;
  isPilot?: boolean;
  radiusMeters?: number;
  deviceIps?: string[];
  latitude?: number | null;
  longitude?: number | null;
  geofencePolygon?: Record<string, unknown> | null;
}

export interface DepartmentRecord {
  departmentId: string;
  tenantId: string;
  branchId: string | null;
  parentDeptId: string | null;
  deptName: string;
  costCenterCode: string | null;
  defaultRoleId?: string | null;
  defaultApproverRef?: string | null;
  version?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateDepartmentInput {
  tenantId: string;
  branchId?: string | null;
  parentDeptId?: string | null;
  deptName: string;
  costCenterCode?: string | null;
  defaultRoleId?: string | null;
  defaultApproverRef?: string | null;
  actorUserId?: string;
}

export interface UpdateDepartmentInput {
  branchId?: string | null;
  parentDeptId?: string | null;
  deptName?: string;
  costCenterCode?: string | null;
  defaultRoleId?: string | null;
  defaultApproverRef?: string | null;
  actorUserId?: string;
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
  nationalIdEnc?: string | null;
  nssfId: string | null;
  bankCode: string | null;
  bankAccountEnc?: string | null;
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

export interface ListEmployeesQuery {
  branchId?: string;
  branchIds?: string[];
  departmentId?: string;
  departmentIds?: string[];
  includeSubDepts?: boolean;
  teamManagerEmployeeId?: string;
  employeeId?: string;
  employeeIds?: string[];
  userId?: string;
  status?: string;
  contractType?: ContractTypeValue;
  fdcAlert?: FdcAlertFilterValue;
  q?: string;
  search?: string;
  sortBy?: string;
  sortDir?: 'asc' | 'desc';
  cursor?: string;
  limit?: number;
  includeFacets?: boolean;
}

export interface FacetBucketRecord {
  value: string;
  count: number;
}

export interface ListEmployeesPageResult {
  items: EmployeeRecord[];
  pageInfo: {
    nextCursor: string | null;
    hasNextPage: boolean;
    limit: number;
    total: number;
  };
  facets?: {
    status: FacetBucketRecord[];
    branchId: FacetBucketRecord[];
    departmentId: FacetBucketRecord[];
    contractType?: FacetBucketRecord[];
    fdcAlert?: FacetBucketRecord[];
  };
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
  actorUserId?: string;
}

export interface UpdateEmployeeInput {
  branchId?: string;
  departmentId?: string;
  managerId?: string | null;
  userId?: string | null;
  fullNameEn?: string;
  fullNameKh?: string;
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
  status?: string;
  customFields?: Record<string, unknown> | null;
  actorUserId?: string;
}

export interface ContractWithPriorTenureRecord {
  contractId: string;
  tenantId: string;
  employeeId: string;
  contractType: ContractTypeValue;
  payBasis: PayBasisValue;
  baseSalaryEnc: string;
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

export interface CreateContractInput {
  tenantId: string;
  employeeId: string;
  contractType: ContractTypeValue;
  payBasis: PayBasisValue;
  baseSalaryEnc: string;
  salaryCurrency?: string;
  validFrom: Date;
  validTo?: Date | null;
  supersedesContractId?: string | null;
  cumulativeFdcMonths?: number;
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
  probationMonths?: number;
  tacitUdcConversionPending?: boolean;
  status?: ContractStatusValue;
}

export interface UpdateContractInput {
  contractType?: ContractTypeValue;
  payBasis?: PayBasisValue;
  baseSalaryEnc?: string;
  salaryCurrency?: string;
  validFrom?: Date;
  validTo?: Date | null;
  cumulativeFdcMonths?: number;
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
  probationMonths?: number;
  tacitUdcConversionPending?: boolean;
  status?: ContractStatusValue;
}

export interface CreateEmployeeWithContractAtomicInput {
  employee: UpsertEmployeeInput;
  initialContract: Omit<CreateContractInput, 'employeeId'>;
}

export interface CreateEmployeeWithContractAtomicResult {
  employee: EmployeeRecord;
  contract: ContractWithPriorTenureRecord;
}

export interface CsvImportAtomicRowInput {
  employee: UpsertEmployeeInput;
  contract: Omit<CreateContractInput, 'employeeId'>;
}

export interface ImportEmployeesAtomicResult {
  createdCount: number;
  auditId: string;
  employees: EmployeeRecord[];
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
  employeeCode?: string;
  opening6mWageHistory: OpeningWageHistoryEntry[];
  openingWorkedDaysInSemester: number;
  openingLeaveBalances: OpeningLeaveBalanceEntry[];
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
  actorUserId?: string;
}

export interface ImportOpeningBalancesAtomicResult {
  total: number;
  succeeded: number;
  failed: number;
  auditId: string;
  results: Array<{
    employeeId: string;
    employeeCode?: string;
    ok: boolean;
    error?: string;
  }>;
}

export interface OffboardingBundleInput {
  tenantId: string;
  employeeId: string;
  terminationDate: Date;
  departureReason: DepartureReasonValue;
  actorUserId: string;
  actorEmployeeId?: string | null;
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
  auditId: string;
}

export interface ICoreHrRepository {
  findTenantById(
    tenantId: string,
    uow?: UnitOfWork,
  ): Promise<TenantRecord | null>;
  updateTenant(
    tenantId: string,
    input: UpdateTenantInput,
    uow?: UnitOfWork,
  ): Promise<TenantRecord>;
  getTenantSummary(tenantId: string): Promise<TenantSummaryRecord>;
  getTenantOverrideSprawl?(tenantId: string): Promise<TenantOverrideSprawlRecord>;

  listBranches(tenantId: string): Promise<BranchRecord[]>;
  findBranchById(
    tenantId: string,
    branchId: string,
    uow?: UnitOfWork,
  ): Promise<BranchRecord | null>;
  createBranch(
    input: CreateBranchInput,
    uow?: UnitOfWork,
  ): Promise<BranchRecord>;
  updateBranch(
    tenantId: string,
    branchId: string,
    input: UpdateBranchInput,
    uow?: UnitOfWork,
  ): Promise<BranchRecord>;
  updateBranchConfig?(
    tenantId: string,
    branchId: string,
    configJson: Record<string, unknown> | null,
    uow?: UnitOfWork,
  ): Promise<BranchRecord>;
  upsertBranch(input: UpsertBranchInput): Promise<BranchRecord>;

  listDepartments(tenantId: string): Promise<DepartmentRecord[]>;
  findDepartmentById(
    tenantId: string,
    departmentId: string,
    uow?: UnitOfWork,
  ): Promise<DepartmentRecord | null>;
  createDepartment(
    input: CreateDepartmentInput,
    uow?: UnitOfWork,
  ): Promise<DepartmentRecord>;
  updateDepartment(
    tenantId: string,
    departmentId: string,
    input: UpdateDepartmentInput,
    uow?: UnitOfWork,
  ): Promise<DepartmentRecord>;
  roleExistsInTenant?(tenantId: string, roleId: string): Promise<boolean>;

  listCustomFieldDefinitions(
    tenantId: string,
    entityType?: string,
  ): Promise<CoreHrCustomFieldDefinitionRecord[]>;

  listEmployees(
    tenantId: string,
    query: ListEmployeesQuery,
  ): Promise<EmployeeRecord[]>;
  listEmployeesPage?(
    tenantId: string,
    query: ListEmployeesQuery,
  ): Promise<ListEmployeesPageResult>;
  findEmployeeById(
    tenantId: string,
    employeeId: string,
    uow?: UnitOfWork,
  ): Promise<EmployeeRecord | null>;
  findEmployeeByCode(
    tenantId: string,
    employeeCode: string,
  ): Promise<EmployeeRecord | null>;
  createEmployee(
    input: UpsertEmployeeInput,
    uow?: UnitOfWork,
  ): Promise<EmployeeRecord>;
  createEmployeeWithContractAtomic(
    input: CreateEmployeeWithContractAtomicInput,
  ): Promise<CreateEmployeeWithContractAtomicResult>;
  importEmployeesWithContractsAtomic(
    tenantId: string,
    rows: CsvImportAtomicRowInput[],
    actorUserId: string,
  ): Promise<ImportEmployeesAtomicResult>;
  updateEmployee(
    tenantId: string,
    employeeId: string,
    input: UpdateEmployeeInput,
    uow?: UnitOfWork,
  ): Promise<EmployeeRecord>;
  upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord>;

  hasActiveTenantMembership(tenantId: string, userId: string): Promise<boolean>;

  findContractsWithPriorTenure(
    tenantId: string,
    employeeId: string,
  ): Promise<ContractWithPriorTenureRecord[]>;
  listContractsByEmployeeIds(
    tenantId: string,
    employeeIds: string[],
  ): Promise<ContractWithPriorTenureRecord[]>;
  findContractById(
    tenantId: string,
    employeeId: string,
    contractId: string,
    uow?: UnitOfWork,
  ): Promise<ContractWithPriorTenureRecord | null>;
  findContractByIdOnly?(
    tenantId: string,
    contractId: string,
    uow?: UnitOfWork,
  ): Promise<ContractWithPriorTenureRecord | null>;
  createContract(
    input: CreateContractInput,
    uow?: UnitOfWork,
  ): Promise<ContractWithPriorTenureRecord>;
  updateContract(
    tenantId: string,
    employeeId: string,
    contractId: string,
    input: UpdateContractInput,
    uow?: UnitOfWork,
  ): Promise<ContractWithPriorTenureRecord>;

  saveOpeningBalances(input: SaveOpeningBalancesInput): Promise<EmployeeRecord>;
  importOpeningBalancesAtomic(
    tenantId: string,
    items: SaveOpeningBalancesInput[],
    actorUserId: string,
  ): Promise<ImportOpeningBalancesAtomicResult>;
  executeOffboardingBundle(
    input: OffboardingBundleInput,
    uow?: UnitOfWork,
  ): Promise<OffboardingBundleResult>;
  writeAuditLog?(
    entry: WriteCoreHrAuditLogInput,
    uow?: UnitOfWork,
  ): Promise<string>;
}
