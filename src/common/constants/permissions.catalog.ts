import {
  FEATURE_REGISTRY,
  getPiiTierForPermissionTarget,
  type PiiPrivacyTier,
} from '../../core/registry';
import type {
  GrantEffectType,
  ScopeTierType,
} from '../../modules/auth-iam/data-access/interfaces/auth-rbac.repository.interface';

export interface RoleDefaultGrantDef {
  readonly effect: GrantEffectType;
  readonly permissionTarget: string;
  readonly scopeTier: ScopeTierType;
}

export const SYSTEM_ROLE_KEYS = [
  'OWNER',
  'HR_ADMIN',
  'BRANCH_MANAGER',
  'EMPLOYEE',
] as const;

export type SystemRoleKey = (typeof SYSTEM_ROLE_KEYS)[number];

/**
 * Legacy duplicate/orphan permission targets preserved strictly for backward
 * compatibility with existing RoleGrant rows and unit tests.
 * `FEATURE_REGISTRY` itself uses only clean canonical non-orphan targets.
 */
export const DEPRECATED_PERMISSION_ALIASES: Readonly<Record<string, string>> = {
  'attendance:schedules:read': 'schedules:templates:read',
  'attendance:schedules:write': 'schedules:templates:write',
  'attendance:holidays:read': 'holidays:read',
  'attendance:holidays:write': 'holidays:write',
  'approvals:write': 'config:write',
  'audit:read': 'audit:worm:read',
  'audit:write': 'audit:worm:write',
};

/**
 * Canonical NEXHR colon-segmented permission catalog — backward compatible with
 * `prisma/seed-jl-v1.ts` `ROLE_DEFS` and enriched with split granular targets
 * and 3-Pack PII tiers derived from `src/core/registry/FEATURE_REGISTRY`.
 */
export const PERMISSIONS = {
  ALL: '*:*',

  // Auth & Self-Security (M0)
  AUTH_DASHBOARD_READ: 'auth:dashboard:read',
  AUTH_SESSION_MANAGE: 'auth:session:manage',
  AUTH_PASSKEYS_MANAGE: 'auth:passkeys:manage',
  AUTH_MFA_TOTP: 'auth:mfa:totp',

  // Core HR (M2)
  CORE_HR_ALL: 'core-hr:*',
  CORE_HR_TENANTS_READ: 'core-hr:tenants:read',
  CORE_HR_TENANTS_WRITE: 'core-hr:tenants:write',
  CORE_HR_TEMPLATES_READ: 'core-hr:templates:read',
  CORE_HR_TEMPLATES_WRITE: 'core-hr:templates:write',
  CORE_HR_EMPLOYEES_READ: 'core-hr:employees:read',
  CORE_HR_EMPLOYEES_CREATE: 'core-hr:employees:create',
  CORE_HR_EMPLOYEES_WRITE: 'core-hr:employees:write',
  CORE_HR_EMPLOYEES_BULK_UPDATE: 'core-hr:employees:bulk-update',
  CORE_HR_EMPLOYEES_EXPORT: 'core-hr:employees:export',
  CORE_HR_EMPLOYEES_IMPORT: 'core-hr:employees:import',
  CORE_HR_EMPLOYEES_ORG_TREE_READ: 'core-hr:employees:org-tree:read',
  CORE_HR_EMPLOYEES_OPENING_BALANCES_WRITE:
    'core-hr:employees:opening-balances:write',
  CORE_HR_EMPLOYEES_OFFBOARD: 'core-hr:employees:offboard',
  CORE_HR_PII_IDENTITY_READ: 'core-hr:pii:identity:read',
  CORE_HR_PII_IDENTITY_WRITE: 'core-hr:pii:identity:write',
  CORE_HR_PII_BANK_READ: 'core-hr:pii:bank:read',
  CORE_HR_PII_BANK_WRITE: 'core-hr:pii:bank:write',
  CORE_HR_SALARY_READ: 'core-hr:salary:read',
  CORE_HR_SALARY_WRITE: 'core-hr:salary:write',
  CORE_HR_CONTRACTS_READ: 'core-hr:contracts:read',
  CORE_HR_CONTRACTS_WRITE: 'core-hr:contracts:write',
  CORE_HR_CONTRACTS_EXPORT: 'core-hr:contracts:export',
  CORE_HR_ADVANCES_READ: 'core-hr:advances:read',
  CORE_HR_ADVANCES_WRITE: 'core-hr:advances:write',
  CORE_HR_BRANCHES_READ: 'core-hr:branches:read',
  CORE_HR_BRANCHES_WRITE: 'core-hr:branches:write',
  CORE_HR_BRANCHES_EXPORT: 'core-hr:branches:export',
  CORE_HR_DEPARTMENTS_READ: 'core-hr:departments:read',
  CORE_HR_DEPARTMENTS_WRITE: 'core-hr:departments:write',

  // Attendance & Schedules (M3)
  ATTENDANCE_ALL: 'attendance:*',
  ATTENDANCE_MODES_READ: 'attendance:modes:read',
  ATTENDANCE_QR_ISSUE: 'attendance:qr:issue',
  ATTENDANCE_OT_PREVIEW: 'attendance:ot:preview',
  ATTENDANCE_OT_REQUEST: 'attendance:ot:request',
  ATTENDANCE_PUNCHES_READ: 'attendance:punches:read',
  ATTENDANCE_PUNCHES_WRITE: 'attendance:punches:write',
  ATTENDANCE_PUNCHES_EXPORT: 'attendance:punches:export',
  ATTENDANCE_SCHEDULES_READ: 'attendance:schedules:read',
  ATTENDANCE_SCHEDULES_WRITE: 'attendance:schedules:write',
  ATTENDANCE_HOLIDAYS_READ: 'attendance:holidays:read',
  ATTENDANCE_HOLIDAYS_WRITE: 'attendance:holidays:write',
  ATTENDANCE_EXCEPTIONS_READ: 'attendance:exceptions:read',
  ATTENDANCE_EXCEPTIONS_WRITE: 'attendance:exceptions:write',
  ATTENDANCE_SUMMARIES_READ: 'attendance:summaries:read',

  // Schedules & Holidays (M3)
  SCHEDULES_ALL: 'schedules:*',
  SCHEDULES_TEMPLATES_READ: 'schedules:templates:read',
  SCHEDULES_TEMPLATES_WRITE: 'schedules:templates:write',
  SCHEDULES_DAILY_READ: 'schedules:daily:read',
  SCHEDULES_DAILY_WRITE: 'schedules:daily:write',
  SCHEDULES_DAILY_IMPORT: 'schedules:daily:import',
  HOLIDAYS_READ: 'holidays:read',
  HOLIDAYS_WRITE: 'holidays:write',
  HOLIDAYS_IMPORT: 'holidays:import',

  // Leave (M3)
  LEAVE_ALL: 'leave:*',
  LEAVE_BALANCES_READ: 'leave:balances:read',
  LEAVE_BALANCES_WRITE: 'leave:balances:write',
  LEAVE_ENTITLEMENT_READ: 'leave:entitlement:read',
  LEAVE_REQUESTS_READ: 'leave:requests:read',
  LEAVE_REQUESTS_WRITE: 'leave:requests:write',
  LEAVE_REQUESTS_APPROVE: 'leave:requests:approve',
  LEAVE_REQUESTS_EXPORT: 'leave:requests:export',
  LEAVE_TYPES_READ: 'leave:types:read',
  LEAVE_TYPES_WRITE: 'leave:types:write',

  // Payroll & Compliance (M4)
  PAYROLL_ALL: 'payroll:*',
  PAYROLL_PAY_GROUPS_READ: 'payroll:pay-groups:read',
  PAYROLL_PAY_GROUPS_WRITE: 'payroll:pay-groups:write',
  PAYROLL_CYCLES_READ: 'payroll:cycles:read',
  PAYROLL_CYCLES_CALCULATE: 'payroll:cycles:calculate',
  PAYROLL_SETTLEMENT_CALCULATE: 'payroll:settlement:calculate',
  PAYROLL_CYCLES_APPROVE: 'payroll:cycles:approve',
  PAYROLL_CYCLES_MARK_PAID: 'payroll:cycles:mark-paid',
  PAYROLL_COMPONENTS_READ: 'payroll:components:read',
  PAYROLL_COMPONENTS_WRITE: 'payroll:components:write',
  PAYROLL_PAYSLIPS_READ: 'payroll:payslips:read',
  PAYROLL_PAYSLIPS_PDF: 'payroll:payslips:pdf',
  PAYROLL_PAYSLIPS_BULK_PDF: 'payroll:payslips:bulk-pdf',
  PAYROLL_PAYSLIPS_EXPORT: 'payroll:payslips:export',
  PAYROLL_PAYSLIPS_EXPLAIN: 'payroll:payslips:explain',
  PAYROLL_EXPORTS_READ: 'payroll:exports:read',

  // Recruitment (M5)
  RECRUITMENT_ALL: 'recruitment:*',
  RECRUITMENT_JOBS_READ: 'recruitment:jobs:read',
  RECRUITMENT_JOBS_WRITE: 'recruitment:jobs:write',
  RECRUITMENT_CANDIDATES_READ: 'recruitment:candidates:read',
  RECRUITMENT_CANDIDATES_WRITE: 'recruitment:candidates:write',
  RECRUITMENT_CANDIDATES_UPLOAD: 'recruitment:candidates:upload',
  RECRUITMENT_CANDIDATES_STAGE: 'recruitment:candidates:stage',
  RECRUITMENT_CANDIDATES_CONVERT: 'recruitment:candidates:convert',
  RECRUITMENT_PII_UNMASK: 'recruitment:pii:unmask',
  RECRUITMENT_ANALYTICS_READ: 'recruitment:analytics:read',

  // Integrations (M6)
  INTEGRATIONS_ALL: 'integrations:*',
  INTEGRATIONS_DEVICES_READ: 'integrations:devices:read',
  INTEGRATIONS_DEVICES_WRITE: 'integrations:devices:write',
  INTEGRATIONS_DEVICES_SYNC: 'integrations:devices:sync',
  INTEGRATIONS_DEVICES_IMPORT: 'integrations:devices:import',
  INTEGRATIONS_DEVICES_APPROVE: 'integrations:devices:approve',
  INTEGRATIONS_TELEGRAM_READ: 'integrations:telegram:read',
  INTEGRATIONS_TELEGRAM_WRITE: 'integrations:telegram:write',
  INTEGRATIONS_WEBHOOKS_READ: 'integrations:webhooks:read',
  INTEGRATIONS_WEBHOOKS_WRITE: 'integrations:webhooks:write',
  INTEGRATIONS_FX_READ: 'integrations:fx:read',
  INTEGRATIONS_FX_WRITE: 'integrations:fx:write',

  // Dynamic Config, Approvals, Audit, Reports & Utilities (M7 + M0)
  CONFIG_ALL: 'config:*',
  CONFIG_READ: 'config:read',
  CONFIG_WRITE: 'config:write',
  CONFIG_POLICY_OVERRIDES_WRITE: 'config:policy-overrides:write',
  CONFIG_CUSTOM_FIELDS_ALL: 'config:custom-fields:*',
  CONFIG_CUSTOM_FIELDS_READ: 'config:custom-fields:read',
  CONFIG_CUSTOM_FIELDS_WRITE: 'config:custom-fields:write',
  CONFIG_SNAPSHOTS_READ: 'config:snapshots:read',
  CONFIG_SNAPSHOTS_WRITE: 'config:snapshots:write',
  CONFIG_SNAPSHOTS_FREEZE: 'config:snapshots:freeze',
  CONFIG_SNAPSHOTS_ROLLBACK: 'config:snapshots:rollback',
  CONFIG_FEATURE_FLAGS_WRITE: 'config:feature-flags:write',
  CONFIG_VIEWS_WRITE: 'config:views:write',
  CONFIG_LAYOUTS_WRITE: 'config:layouts:write',
  APPROVALS_READ: 'approvals:read',
  APPROVALS_DECIDE: 'approvals:decide',
  APPROVALS_WRITE: 'approvals:write',
  APPROVALS_DELEGATIONS_WRITE: 'approvals:delegations:write',
  AUDIT_WORM_READ: 'audit:worm:read',
  AUDIT_WORM_WRITE: 'audit:worm:write',
  AUDIT_READ: 'audit:read',
  AUDIT_WRITE: 'audit:write',
  REPORTS_READ: 'reports:read',
  UTILITIES_SEARCH_READ: 'utilities:search:read',

  // RBAC & Break-Glass JIT (M1)
  RBAC_ALL: 'rbac:*',
  RBAC_ROLES_READ: 'rbac:roles:read',
  RBAC_ROLES_EXPORT: 'rbac:roles:export',
  RBAC_ROLES_WRITE: 'rbac:roles:write',
  RBAC_ROLES_UPDATE: 'rbac:roles:update',
  RBAC_ROLES_DELETE: 'rbac:roles:delete',
  RBAC_GRANTS_WRITE: 'rbac:grants:write',
  RBAC_USERS_READ: 'rbac:users:read',
  RBAC_USERS_ASSIGN: 'rbac:users:assign',
  RBAC_EVALUATE: 'rbac:evaluate',
  RBAC_BREAK_GLASS_READ: 'rbac:break-glass:read',
  RBAC_BREAK_GLASS_REQUEST: 'rbac:break-glass:request',
  RBAC_BREAK_GLASS_APPROVE: 'rbac:break-glass:approve',
  RBAC_BREAK_GLASS_REVOKE: 'rbac:break-glass:revoke',
} as const;

export const PERMISSION_CATALOG = PERMISSIONS;

export type PermissionTarget = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/**
 * 3-Pack ADM-15 PII Privacy Sets:
 * - Pack 2: HR Identity & Banking (`IDENTITY_BANKING`)
 * - Pack 3: Compensation & Payroll (`COMPENSATION_PAYROLL`)
 */
export const SENSITIVE_IDENTITY_BANKING_TARGETS = [
  PERMISSIONS.CORE_HR_PII_IDENTITY_READ,
  PERMISSIONS.CORE_HR_PII_IDENTITY_WRITE,
  PERMISSIONS.CORE_HR_PII_BANK_READ,
  PERMISSIONS.CORE_HR_PII_BANK_WRITE,
  PERMISSIONS.RECRUITMENT_PII_UNMASK,
] as const;

export const SENSITIVE_SALARY_PERMISSION_TARGETS = [
  PERMISSIONS.CORE_HR_CONTRACTS_READ,
  PERMISSIONS.CORE_HR_SALARY_READ,
] as const;

export const SENSITIVE_COMPENSATION_PAYROLL_TARGETS = [
  PERMISSIONS.CORE_HR_SALARY_READ,
  PERMISSIONS.CORE_HR_SALARY_WRITE,
  PERMISSIONS.CORE_HR_CONTRACTS_READ,
  PERMISSIONS.CORE_HR_CONTRACTS_WRITE,
  PERMISSIONS.CORE_HR_CONTRACTS_EXPORT,
  PERMISSIONS.CORE_HR_ADVANCES_READ,
  PERMISSIONS.CORE_HR_ADVANCES_WRITE,
  PERMISSIONS.CORE_HR_EMPLOYEES_OPENING_BALANCES_WRITE,
  PERMISSIONS.PAYROLL_CYCLES_READ,
  PERMISSIONS.PAYROLL_CYCLES_CALCULATE,
  PERMISSIONS.PAYROLL_SETTLEMENT_CALCULATE,
  PERMISSIONS.PAYROLL_CYCLES_APPROVE,
  PERMISSIONS.PAYROLL_CYCLES_MARK_PAID,
  PERMISSIONS.PAYROLL_PAYSLIPS_READ,
  PERMISSIONS.PAYROLL_PAYSLIPS_PDF,
  PERMISSIONS.PAYROLL_PAYSLIPS_BULK_PDF,
  PERMISSIONS.PAYROLL_PAYSLIPS_EXPORT,
  PERMISSIONS.PAYROLL_PAYSLIPS_EXPLAIN,
  PERMISSIONS.PAYROLL_EXPORTS_READ,
] as const;

const IDENTITY_BANKING_SET: ReadonlySet<string> = new Set(
  SENSITIVE_IDENTITY_BANKING_TARGETS,
);
const COMPENSATION_PAYROLL_SET: ReadonlySet<string> = new Set(
  SENSITIVE_COMPENSATION_PAYROLL_TARGETS,
);

/**
 * Default role-grant matrix mirroring `prisma/seed-jl-v1.ts` `ROLE_DEFS`.
 * Step 4 of DynamicRbacEngineService (`DENIED_SENSITIVE_WILDCARD`) forbids
 * wildcards (`*`) from satisfying `Sensitive` endpoints, so `OWNER` and `HR_ADMIN`
 * declare explicit non-wildcard `ALLOW` grants for every `Sensitive` target.
 */
export const ROLE_DEFAULT_GRANTS: Readonly<
  Record<SystemRoleKey, readonly RoleDefaultGrantDef[]>
> = {
  OWNER: [
    { effect: 'ALLOW', permissionTarget: '*:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:create', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:bulk-update', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:import', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:opening-balances:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:offboard', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:identity:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:identity:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:bank:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:bank:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:salary:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:salary:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:contracts:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:contracts:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:contracts:export', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:advances:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:advances:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:pay-groups:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:components:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:calculate', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:settlement:calculate', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:approve', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:mark-paid', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:pdf', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:bulk-pdf', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:export', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:explain', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:exports:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:upload', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:convert', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:pii:unmask', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:roles:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:roles:update', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:roles:delete', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:grants:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:users:assign', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:break-glass:approve', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:break-glass:revoke', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:snapshots:freeze', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:snapshots:rollback', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:devices:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:devices:import', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:devices:approve', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:telegram:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:webhooks:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:fx:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'audit:worm:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'audit:worm:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'audit:write', scopeTier: 'TENANT' },
  ],
  HR_ADMIN: [
    { effect: 'ALLOW', permissionTarget: 'core-hr:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:create', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:bulk-update', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:import', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:offboard', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:identity:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:identity:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:bank:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:pii:bank:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:salary:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:contracts:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:contracts:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:branches:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:branches:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:departments:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:departments:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'attendance:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'leave:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'schedules:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'holidays:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'holidays:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:calculate', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:components:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:components:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:pdf', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:exports:read', scopeTier: 'TENANT' },
    { effect: 'DENY', permissionTarget: 'payroll:cycles:approve', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:jobs:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:jobs:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:upload', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:candidates:convert', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:pii:unmask', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:analytics:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:devices:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:devices:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:devices:sync', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:telegram:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:fx:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:fx:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:custom-fields:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:custom-fields:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:custom-fields:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:snapshots:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:snapshots:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'approvals:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'approvals:decide', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'approvals:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'approvals:delegations:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'audit:worm:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'audit:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'reports:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:roles:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:users:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:evaluate', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:break-glass:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:break-glass:request', scopeTier: 'TENANT' },
  ],
  BRANCH_MANAGER: [
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:branches:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:departments:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:*', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:punches:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:punches:write', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:schedules:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:schedules:write', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:holidays:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:exceptions:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:exceptions:write', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:qr:issue', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:summaries:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'schedules:*', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'holidays:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'leave:types:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'leave:balances:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:write', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:approve', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'approvals:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'approvals:decide', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'approvals:delegations:write', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:pdf', scopeTier: 'SELF' },
  ],
  EMPLOYEE: [
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:modes:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:punches:write', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:punches:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:schedules:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:holidays:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:ot:preview', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:ot:request', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:summaries:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'schedules:templates:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'schedules:daily:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'holidays:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:types:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:balances:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:entitlement:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:write', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'approvals:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:pdf', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:explain', scopeTier: 'SELF' },
  ],
};

export const ALL_PERMISSION_TARGETS: readonly string[] = Array.from(
  new Set([
    ...Object.values(PERMISSIONS),
    ...FEATURE_REGISTRY.map((node) => node.permissionTarget),
    ...Object.values(ROLE_DEFAULT_GRANTS).flatMap((grants) =>
      grants.map((g) => g.permissionTarget),
    ),
  ]),
);

const KNOWN_PERMISSION_SET: ReadonlySet<string> = new Set(
  ALL_PERMISSION_TARGETS,
);

export function isKnownPermissionTarget(target: string): boolean {
  const normalized = target.trim();
  return KNOWN_PERMISSION_SET.has(normalized);
}

/**
 * Returns the canonical ADM-15 3-Pack PII tier (`BASIC_DIRECTORY` |
 * `IDENTITY_BANKING` | `COMPENSATION_PAYROLL`) for any permission target.
 */
export function getPiiTierForPermission(target: string): PiiPrivacyTier {
  const normalized = target.trim();
  const fromRegistry = getPiiTierForPermissionTarget(normalized);
  if (fromRegistry !== 'BASIC_DIRECTORY') {
    return fromRegistry;
  }
  if (COMPENSATION_PAYROLL_SET.has(normalized)) {
    return 'COMPENSATION_PAYROLL';
  }
  if (IDENTITY_BANKING_SET.has(normalized)) {
    return 'IDENTITY_BANKING';
  }
  return 'BASIC_DIRECTORY';
}
