import {
  buildContentDispositionHeader,
  buildUtf8BomCsv,
} from '../../../../common/utils/csv-export.util';
import {
  buildStyledExcelWorkbook,
  type ExcelColumnDef,
} from '../../../../common/utils/excel-workbook.util';
import { FORBIDDEN_PROTOTYPE_KEYS } from '../../../../common/utils/prototype-pollution.util';
import type { RoleGrantRecord } from '../../data-access/interfaces/auth-rbac.repository.interface';
import type { RoleWithGrantsView } from '../../services/auth-iam.service';

export const ROLES_EXPORT_FILENAME_BASE = 'nexhr-roles-grants';
export const ROLES_EXPORT_FILENAME = `${ROLES_EXPORT_FILENAME_BASE}.csv`;
export const ROLES_EXPORT_XLSX_FILENAME = `${ROLES_EXPORT_FILENAME_BASE}.xlsx`;

export const ROLES_EXPORT_CONTENT_DISPOSITION = buildContentDispositionHeader(
  ROLES_EXPORT_FILENAME,
);

export const ROLES_EXPORT_CSV_HEADERS = [
  'roleKey',
  'roleName',
  'isSystemRole',
  'permissionTarget',
  'effect',
  'scopeTier',
  'abacConditionSummary',
  'updatedAt',
] as const;

const ROLES_EXPORT_EXCEL_COLUMNS: readonly ExcelColumnDef[] = [
  { key: 'roleKey', header: 'Role Key', type: 'text' },
  { key: 'roleName', header: 'Role Name', type: 'text' },
  { key: 'isSystemRole', header: 'System Role', align: 'center' },
  { key: 'permissionTarget', header: 'Permission Target', type: 'text' },
  { key: 'effect', header: 'Effect', type: 'text', align: 'center' },
  { key: 'scopeTier', header: 'Scope Tier', type: 'text', align: 'center' },
  { key: 'abacConditionSummary', header: 'ABAC Conditions', type: 'text' },
  { key: 'updatedAt', header: 'Updated At (UTC)', type: 'datetime' },
];

interface RolesGrantsExportRow {
  roleKey: string;
  roleName: string;
  isSystemRole: boolean;
  permissionTarget: string;
  effect: string;
  scopeTier: string;
  abacConditionSummary: string;
  updatedAt: string;
}

export interface RoleGrantExportSource extends RoleGrantRecord {
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

export interface RoleExportSource
  extends Omit<RoleWithGrantsView, 'grants' | 'updatedAt'> {
  grants: RoleGrantExportSource[];
  updatedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

export function formatRoleKey(roleName: string): string {
  return roleName.trim().toUpperCase().replace(/\s+/g, '_');
}

export function formatExportTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) {
      return '';
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
  }
  return '';
}

function sortJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sortJsonValue(item, depth + 1));
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      continue;
    }
    sorted[key] = sortJsonValue(
      (value as Record<string, unknown>)[key],
      depth + 1,
    );
  }
  return sorted;
}

export function summarizeAbacConditions(
  conditions: Record<string, unknown> | null | undefined,
): string {
  if (!conditions || typeof conditions !== 'object' || Array.isArray(conditions)) {
    return '';
  }
  const keys = Object.keys(conditions)
    .filter((key) => !FORBIDDEN_PROTOTYPE_KEYS.has(key))
    .sort();
  if (keys.length === 0) {
    return '';
  }

  return keys
    .map((key) => {
      const value = conditions[key];
      if (
        value === null ||
        typeof value === 'string' ||
        typeof value === 'number' ||
        typeof value === 'boolean'
      ) {
        return `${key}=${String(value)}`;
      }
      return `${key}=${JSON.stringify(sortJsonValue(value))}`;
    })
    .join('; ');
}

function buildRolesGrantsExportRows(
  tenantId: string,
  roles: readonly RoleExportSource[],
): RolesGrantsExportRow[] {
  const tenantRoles = roles
    .filter((role) => role.tenantId === tenantId)
    .slice()
    .sort((a, b) => a.roleName.localeCompare(b.roleName));

  const rows: RolesGrantsExportRow[] = [];

  for (const role of tenantRoles) {
    const roleKey = formatRoleKey(role.roleName);
    const isSystemRole = Boolean(role.isSystemDefault);
    const roleUpdatedAt = formatExportTimestamp(
      role.updatedAt ?? role.createdAt,
    );

    const structuredGrants = (Array.isArray(role.grants) ? role.grants : [])
      .filter((grant) => grant.tenantId === tenantId)
      .slice()
      .sort(
        (a, b) =>
          a.version - b.version ||
          a.permissionTarget.localeCompare(b.permissionTarget) ||
          a.effect.localeCompare(b.effect) ||
          a.scopeTier.localeCompare(b.scopeTier),
      );

    if (structuredGrants.length > 0) {
      for (const grant of structuredGrants) {
        const updatedAt =
          formatExportTimestamp(grant.updatedAt ?? grant.createdAt) ||
          roleUpdatedAt;
        rows.push({
          roleKey,
          roleName: role.roleName,
          isSystemRole,
          permissionTarget: grant.permissionTarget,
          effect: grant.effect,
          scopeTier: grant.scopeTier,
          abacConditionSummary: summarizeAbacConditions(grant.conditionsJson),
          updatedAt,
        });
      }
      continue;
    }

    const legacyPermissions = (
      Array.isArray(role.permissionStrings) ? role.permissionStrings : []
    )
      .map((raw) => raw.trim())
      .filter(Boolean);

    if (legacyPermissions.length > 0) {
      for (const raw of legacyPermissions) {
        const isDeny = raw.startsWith('!');
        const permissionTarget = isDeny ? raw.slice(1).trim() : raw;
        rows.push({
          roleKey,
          roleName: role.roleName,
          isSystemRole,
          permissionTarget,
          effect: isDeny ? 'DENY' : 'ALLOW',
          scopeTier: 'TENANT',
          abacConditionSummary: '',
          updatedAt: roleUpdatedAt,
        });
      }
      continue;
    }

    // Preserve roles that currently have zero grants so they are not silently omitted.
    rows.push({
      roleKey,
      roleName: role.roleName,
      isSystemRole,
      permissionTarget: '',
      effect: '',
      scopeTier: '',
      abacConditionSummary: '',
      updatedAt: roleUpdatedAt,
    });
  }

  return rows;
}

/**
 * Serializes tenant roles and permission grants into a UTF-8 BOM, CWE-1236-safe
 * RFC 4180 CSV string with defense-in-depth tenant filtering and deterministic sorting.
 */
export function buildRolesGrantsExportCsv(
  tenantId: string,
  roles: readonly RoleExportSource[],
): string {
  const rows = buildRolesGrantsExportRows(tenantId, roles).map((row) => [
    row.roleKey,
    row.roleName,
    row.isSystemRole ? 'true' : 'false',
    row.permissionTarget,
    row.effect,
    row.scopeTier,
    row.abacConditionSummary,
    row.updatedAt,
  ]);

  return buildUtf8BomCsv(ROLES_EXPORT_CSV_HEADERS, rows);
}

/**
 * Serializes tenant roles and permission grants into an executive styled Excel (`.xlsx`)
 * workbook with Nordic Pine headers, frozen header pane, AutoFilter, Khmer-safe widths,
 * and CWE-1236 formula neutralization.
 */
export function buildRolesGrantsExportXlsx(
  tenantId: string,
  roles: readonly RoleExportSource[],
): Promise<Buffer> {
  const rows = buildRolesGrantsExportRows(tenantId, roles).map((row) => ({
    ...row,
  }));

  return buildStyledExcelWorkbook({
    sheetName: 'Roles & Grants',
    title: 'NEXHR Roles & Permission Grants',
    subtitle: 'RBAC Roles, Permission Targets, Scope Tiers & ABAC Conditions',
    columns: ROLES_EXPORT_EXCEL_COLUMNS,
    rows,
  });
}
