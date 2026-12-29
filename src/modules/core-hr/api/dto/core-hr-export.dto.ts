import {
  buildContentDispositionHeader,
  buildUtf8BomCsv,
} from '../../../../common/utils/csv-export.util';
import {
  buildStyledExcelWorkbook,
  type ExcelColumnDef,
  type ExcelColumnType,
} from '../../../../common/utils/excel-workbook.util';
import type {
  BranchRecord,
  DepartmentRecord,
} from '../../data-access/interfaces/core-hr.repository.interface';
import type { DecryptedContractView } from '../../services/sub-modules/bitemporal-contract-fdc.service';

export const BRANCHES_EXPORT_FILENAME_BASE = 'nexhr-branches';
export const BRANCHES_EXPORT_FILENAME = `${BRANCHES_EXPORT_FILENAME_BASE}.csv`;
export const BRANCHES_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(BRANCHES_EXPORT_FILENAME);

export const BRANCHES_EXPORT_CSV_HEADERS = [
  'branchId',
  'branchName',
  'isPilot',
  'radiusMeters',
  'latitude',
  'longitude',
  'deviceIps',
  'hasGeofencePolygon',
  'createdAt',
  'updatedAt',
] as const;

export const DEPARTMENTS_EXPORT_FILENAME_BASE = 'nexhr-departments';
export const DEPARTMENTS_EXPORT_FILENAME = `${DEPARTMENTS_EXPORT_FILENAME_BASE}.csv`;
export const DEPARTMENTS_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(DEPARTMENTS_EXPORT_FILENAME);

export const DEPARTMENTS_EXPORT_CSV_HEADERS = [
  'departmentId',
  'deptName',
  'costCenterCode',
  'branchId',
  'parentDeptId',
  'createdAt',
  'updatedAt',
] as const;

export const CONTRACTS_EXPORT_FILENAME_BASE = 'nexhr-employee-contracts';
export const CONTRACTS_EXPORT_FILENAME = `${CONTRACTS_EXPORT_FILENAME_BASE}.csv`;
export const CONTRACTS_EXPORT_CONTENT_DISPOSITION =
  buildContentDispositionHeader(CONTRACTS_EXPORT_FILENAME);

export const CONTRACTS_EXPORT_CSV_HEADERS = [
  'contractId',
  'employeeId',
  'contractType',
  'payBasis',
  'baseSalary',
  'salaryCurrency',
  'validFrom',
  'validTo',
  'version',
  'cumulativeFdcMonths',
  'priorCumulativeFdcMonths',
  'priorFdcStartDate',
  'priorFdcGrossWagesTotal',
  'probationMonths',
  'tacitUdcConversionPending',
  'status',
  'createdAt',
  'updatedAt',
] as const;

const BRANCHES_EXPORT_EXCEL_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'branchId', header: 'Branch ID', type: 'text' },
  { key: 'branchName', header: 'Branch Name', type: 'text' },
  { key: 'isPilot', header: 'Pilot Branch', align: 'center' },
  { key: 'radiusMeters', header: 'Geofence Radius (m)', type: 'integer' },
  { key: 'latitude', header: 'Latitude', align: 'right' },
  { key: 'longitude', header: 'Longitude', align: 'right' },
  { key: 'deviceIps', header: 'Device IPs', type: 'text' },
  { key: 'hasGeofencePolygon', header: 'Polygon Geofence', align: 'center' },
  { key: 'createdAt', header: 'Created At (UTC)', type: 'datetime' },
  { key: 'updatedAt', header: 'Updated At (UTC)', type: 'datetime' },
];

const DEPARTMENTS_EXPORT_EXCEL_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'departmentId', header: 'Department ID', type: 'text' },
  { key: 'deptName', header: 'Department Name', type: 'text' },
  { key: 'costCenterCode', header: 'Cost Center Code', type: 'text' },
  { key: 'branchId', header: 'Branch ID', type: 'text' },
  { key: 'parentDeptId', header: 'Parent Department ID', type: 'text' },
  { key: 'createdAt', header: 'Created At (UTC)', type: 'datetime' },
  { key: 'updatedAt', header: 'Updated At (UTC)', type: 'datetime' },
];

function formatExportTimestamp(value: Date | string | null | undefined): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return '';
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
  }
  return '';
}

function formatExportDate(value: Date | string | null | undefined): string {
  const iso = formatExportTimestamp(value);
  return iso ? iso.slice(0, 10) : '';
}

function resolveCurrencyColumnType(
  currencies: readonly (string | null | undefined)[],
  includeSalary: boolean,
): ExcelColumnType {
  if (!includeSalary) {
    return 'text';
  }
  const distinct = new Set(
    currencies
      .map((c) => (typeof c === 'string' ? c.trim().toUpperCase() : ''))
      .filter((c) => c.length > 0),
  );
  if (distinct.size === 1 && distinct.has('KHR')) {
    return 'currency_khr';
  }
  if (distinct.size <= 1 && (distinct.size === 0 || distinct.has('USD'))) {
    return 'currency_usd';
  }
  return 'decimal';
}

/**
 * Serializes visible tenant branches into a UTF-8 BOM, CWE-1236-safe RFC 4180 CSV.
 */
export function buildBranchesExportCsv(
  tenantId: string,
  branches: readonly BranchRecord[],
): string {
  const rows = branches
    .filter((branch) => branch.tenantId === tenantId)
    .map((branch) => [
      branch.branchId,
      branch.branchName,
      branch.isPilot ? 'true' : 'false',
      branch.radiusMeters,
      branch.latitude ?? '',
      branch.longitude ?? '',
      Array.isArray(branch.deviceIps) ? branch.deviceIps.join('; ') : '',
      branch.geofencePolygon !== null && branch.geofencePolygon !== undefined
        ? 'true'
        : 'false',
      formatExportTimestamp(branch.createdAt),
      formatExportTimestamp(branch.updatedAt),
    ]);

  return buildUtf8BomCsv(BRANCHES_EXPORT_CSV_HEADERS, rows);
}

/**
 * Serializes visible tenant branches into an executive styled Excel (`.xlsx`) workbook
 * with native numeric GPS geofence latitude/longitude/radius columns and CWE-1236 protection.
 */
export function buildBranchesExportXlsx(
  tenantId: string,
  branches: readonly BranchRecord[],
): Promise<Buffer> {
  const rows = branches
    .filter((branch) => branch.tenantId === tenantId)
    .map((branch) => ({
      branchId: branch.branchId,
      branchName: branch.branchName,
      isPilot: Boolean(branch.isPilot),
      radiusMeters: branch.radiusMeters,
      latitude:
        typeof branch.latitude === 'number' && Number.isFinite(branch.latitude)
          ? branch.latitude
          : '',
      longitude:
        typeof branch.longitude === 'number' &&
        Number.isFinite(branch.longitude)
          ? branch.longitude
          : '',
      deviceIps: Array.isArray(branch.deviceIps)
        ? branch.deviceIps.join('; ')
        : '',
      hasGeofencePolygon:
        branch.geofencePolygon !== null &&
        branch.geofencePolygon !== undefined,
      createdAt: formatExportTimestamp(branch.createdAt),
      updatedAt: formatExportTimestamp(branch.updatedAt),
    }));

  return buildStyledExcelWorkbook({
    sheetName: 'Branches',
    title: 'NEXHR Branches & Geofence Registry',
    subtitle: 'Tenant Branches, GPS Geofence Coordinates & Biometric Device IPs',
    columns: BRANCHES_EXPORT_EXCEL_COLUMNS,
    rows,
  });
}

/**
 * Serializes visible tenant departments into a UTF-8 BOM, CWE-1236-safe RFC 4180 CSV.
 */
export function buildDepartmentsExportCsv(
  tenantId: string,
  departments: readonly DepartmentRecord[],
): string {
  const rows = departments
    .filter((dept) => dept.tenantId === tenantId)
    .map((dept) => [
      dept.departmentId,
      dept.deptName,
      dept.costCenterCode ?? '',
      dept.branchId ?? '',
      dept.parentDeptId ?? '',
      formatExportTimestamp(dept.createdAt),
      formatExportTimestamp(dept.updatedAt),
    ]);

  return buildUtf8BomCsv(DEPARTMENTS_EXPORT_CSV_HEADERS, rows);
}

/**
 * Serializes visible tenant departments into an executive styled Excel (`.xlsx`) workbook.
 */
export function buildDepartmentsExportXlsx(
  tenantId: string,
  departments: readonly DepartmentRecord[],
): Promise<Buffer> {
  const rows = departments
    .filter((dept) => dept.tenantId === tenantId)
    .map((dept) => ({
      departmentId: dept.departmentId,
      deptName: dept.deptName,
      costCenterCode: dept.costCenterCode ?? '',
      branchId: dept.branchId ?? '',
      parentDeptId: dept.parentDeptId ?? '',
      createdAt: formatExportTimestamp(dept.createdAt),
      updatedAt: formatExportTimestamp(dept.updatedAt),
    }));

  return buildStyledExcelWorkbook({
    sheetName: 'Departments',
    title: 'NEXHR Departments & Cost Centers',
    subtitle: 'Organizational Department Hierarchy & Cost Center Codes',
    columns: DEPARTMENTS_EXPORT_EXCEL_COLUMNS,
    rows,
  });
}

/**
 * Serializes visible employee contracts into a UTF-8 BOM, CWE-1236-safe RFC 4180 CSV.
 * Sensitive salary columns are strictly blanked whenever `includeSalary !== true`.
 */
export function buildContractsExportCsv(
  tenantId: string,
  employeeId: string,
  contracts: readonly DecryptedContractView[],
  includeSalary: boolean,
): string {
  const rows = contracts
    .filter(
      (contract) =>
        contract.tenantId === tenantId && contract.employeeId === employeeId,
    )
    .map((contract) => [
      contract.contractId,
      contract.employeeId,
      contract.contractType,
      contract.payBasis,
      includeSalary ? (contract.baseSalary ?? '') : '',
      includeSalary ? (contract.salaryCurrency ?? '') : '',
      formatExportDate(contract.validFrom),
      formatExportDate(contract.validTo),
      contract.version,
      contract.cumulativeFdcMonths,
      contract.priorCumulativeFdcMonths,
      formatExportDate(contract.priorFdcStartDate),
      includeSalary ? (contract.priorFdcGrossWagesTotal ?? '') : '',
      contract.probationMonths,
      contract.tacitUdcConversionPending ? 'true' : 'false',
      contract.status,
      formatExportTimestamp(contract.createdAt),
      formatExportTimestamp(contract.updatedAt),
    ]);

  return buildUtf8BomCsv(CONTRACTS_EXPORT_CSV_HEADERS, rows);
}

/**
 * Serializes visible employee contracts into an executive styled Excel (`.xlsx`) workbook.
 * Applies USD (`$#,##0.00`) or KHR (`#,##0" ៛"`) currency formatting when `includeSalary === true`,
 * and strictly blanks/masks all compensation columns whenever `includeSalary !== true`.
 */
export function buildContractsExportXlsx(
  tenantId: string,
  employeeId: string,
  contracts: readonly DecryptedContractView[],
  includeSalary: boolean,
): Promise<Buffer> {
  const scopedContracts = contracts.filter(
    (contract) =>
      contract.tenantId === tenantId && contract.employeeId === employeeId,
  );
  const salaryColumnType = resolveCurrencyColumnType(
    scopedContracts.map((c) => c.salaryCurrency),
    includeSalary,
  );

  const columns: readonly ExcelColumnDef[] = [
    { key: 'contractId', header: 'Contract ID', type: 'text' },
    { key: 'employeeId', header: 'Employee ID', type: 'text' },
    { key: 'contractType', header: 'Contract Type', type: 'text', align: 'center' },
    { key: 'payBasis', header: 'Pay Basis', type: 'text' },
    { key: 'baseSalary', header: 'Base Salary', type: salaryColumnType },
    { key: 'salaryCurrency', header: 'Currency', type: 'text', align: 'center' },
    { key: 'validFrom', header: 'Valid From', type: 'date' },
    { key: 'validTo', header: 'Valid To', type: 'date' },
    { key: 'version', header: 'Version', type: 'integer' },
    { key: 'cumulativeFdcMonths', header: 'Cumulative FDC Months', type: 'decimal' },
    {
      key: 'priorCumulativeFdcMonths',
      header: 'Prior FDC Months',
      type: 'decimal',
    },
    { key: 'priorFdcStartDate', header: 'Prior FDC Start Date', type: 'date' },
    {
      key: 'priorFdcGrossWagesTotal',
      header: 'Prior FDC Gross Wages',
      type: salaryColumnType,
    },
    { key: 'probationMonths', header: 'Probation Months', type: 'integer' },
    {
      key: 'tacitUdcConversionPending',
      header: 'Tacit UDC Pending',
      align: 'center',
    },
    { key: 'status', header: 'Status', type: 'text', align: 'center' },
    { key: 'createdAt', header: 'Created At (UTC)', type: 'datetime' },
    { key: 'updatedAt', header: 'Updated At (UTC)', type: 'datetime' },
  ];

  const rows = scopedContracts.map((contract) => ({
    contractId: contract.contractId,
    employeeId: contract.employeeId,
    contractType: contract.contractType,
    payBasis: contract.payBasis,
    baseSalary: includeSalary ? (contract.baseSalary ?? '') : '',
    salaryCurrency: includeSalary ? (contract.salaryCurrency ?? '') : '',
    validFrom: formatExportDate(contract.validFrom),
    validTo: formatExportDate(contract.validTo),
    version: contract.version,
    cumulativeFdcMonths: contract.cumulativeFdcMonths,
    priorCumulativeFdcMonths: contract.priorCumulativeFdcMonths,
    priorFdcStartDate: formatExportDate(contract.priorFdcStartDate),
    priorFdcGrossWagesTotal: includeSalary
      ? (contract.priorFdcGrossWagesTotal ?? '')
      : '',
    probationMonths: contract.probationMonths,
    tacitUdcConversionPending: Boolean(contract.tacitUdcConversionPending),
    status: contract.status,
    createdAt: formatExportTimestamp(contract.createdAt),
    updatedAt: formatExportTimestamp(contract.updatedAt),
  }));

  return buildStyledExcelWorkbook({
    sheetName: 'Contracts',
    title: 'NEXHR Employee Contracts Register',
    subtitle: includeSalary
      ? 'Bi-Temporal UDC/FDC Contracts & Compensation History'
      : 'Bi-Temporal UDC/FDC Contracts (Compensation Masked)',
    columns,
    rows,
  });
}
