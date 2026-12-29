import {
  buildContentDispositionHeader,
  buildUtf8BomCsv,
} from '../../../../common/utils/csv-export.util';
import type {
  BranchRecord,
  DepartmentRecord,
} from '../../data-access/interfaces/core-hr.repository.interface';
import type { DecryptedContractView } from '../../services/sub-modules/bitemporal-contract-fdc.service';

export const BRANCHES_EXPORT_FILENAME = 'nexhr-branches.csv';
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

export const DEPARTMENTS_EXPORT_FILENAME = 'nexhr-departments.csv';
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

export const CONTRACTS_EXPORT_FILENAME = 'nexhr-employee-contracts.csv';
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
