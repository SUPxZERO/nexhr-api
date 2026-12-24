import type { GrantEffectType, ScopeTierType } from '../../modules/auth-iam/data-access/interfaces/auth-rbac.repository.interface';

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
 * Canonical NEXHR permission catalog — matches `prisma/seed-jl-v1.ts` `ROLE_DEFS` 1:1.
 */
export const PERMISSIONS = {
  ALL: '*:*',

  // Core HR
  CORE_HR_ALL: 'core-hr:*',
  CORE_HR_EMPLOYEES_READ: 'core-hr:employees:read',
  CORE_HR_EMPLOYEES_WRITE: 'core-hr:employees:write',
  CORE_HR_EMPLOYEES_OFFBOARD: 'core-hr:employees:offboard',
  CORE_HR_CONTRACTS_READ: 'core-hr:contracts:read',
  CORE_HR_CONTRACTS_WRITE: 'core-hr:contracts:write',

  // Attendance, Leave & Schedules
  ATTENDANCE_ALL: 'attendance:*',
  ATTENDANCE_QR_ISSUE: 'attendance:qr:issue',
  ATTENDANCE_PUNCHES_READ: 'attendance:punches:read',
  ATTENDANCE_PUNCHES_WRITE: 'attendance:punches:write',
  ATTENDANCE_SUMMARIES_READ: 'attendance:summaries:read',
  LEAVE_ALL: 'leave:*',
  LEAVE_BALANCES_READ: 'leave:balances:read',
  LEAVE_REQUESTS_READ: 'leave:requests:read',
  LEAVE_REQUESTS_WRITE: 'leave:requests:write',
  LEAVE_REQUESTS_APPROVE: 'leave:requests:approve',
  SCHEDULES_ALL: 'schedules:*',

  // Payroll
  PAYROLL_CYCLES_READ: 'payroll:cycles:read',
  PAYROLL_CYCLES_CALCULATE: 'payroll:cycles:calculate',
  PAYROLL_CYCLES_APPROVE: 'payroll:cycles:approve',
  PAYROLL_EXPORTS_READ: 'payroll:exports:read',
  PAYROLL_PAYSLIPS_READ: 'payroll:payslips:read',

  // Recruitment
  RECRUITMENT_ALL: 'recruitment:*',
  RECRUITMENT_PII_UNMASK: 'recruitment:pii:unmask',

  // RBAC
  RBAC_ROLES_READ: 'rbac:roles:read',
  RBAC_ROLES_WRITE: 'rbac:roles:write',
  RBAC_GRANTS_WRITE: 'rbac:grants:write',
  RBAC_EVALUATE: 'rbac:evaluate',
  RBAC_BREAK_GLASS_READ: 'rbac:break-glass:read',
  RBAC_BREAK_GLASS_REQUEST: 'rbac:break-glass:request',
  RBAC_BREAK_GLASS_APPROVE: 'rbac:break-glass:approve',

  // Dynamic Config
  CONFIG_CUSTOM_FIELDS_ALL: 'config:custom-fields:*',
  CONFIG_SNAPSHOTS_FREEZE: 'config:snapshots:freeze',
  CONFIG_SNAPSHOTS_ROLLBACK: 'config:snapshots:rollback',

  // Integrations
  INTEGRATIONS_TELEGRAM_WRITE: 'integrations:telegram:write',
  INTEGRATIONS_FX_WRITE: 'integrations:fx:write',
  INTEGRATIONS_DEVICES_WRITE: 'integrations:devices:write',

  // Audit
  AUDIT_READ: 'audit:read',
  AUDIT_WRITE: 'audit:write',
} as const;

export type PermissionTarget = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

/**
 * Default role-grant matrix mirroring `prisma/seed-jl-v1.ts` `ROLE_DEFS` 1:1.
 */
export const ROLE_DEFAULT_GRANTS: Readonly<
  Record<SystemRoleKey, readonly RoleDefaultGrantDef[]>
> = {
  OWNER: [
    { effect: 'ALLOW', permissionTarget: '*:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:offboard', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:contracts:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'core-hr:contracts:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:calculate', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:approve', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:exports:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:pii:unmask', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:roles:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'rbac:break-glass:approve', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:snapshots:freeze', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:snapshots:rollback', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:telegram:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:fx:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'integrations:devices:write', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'audit:write', scopeTier: 'TENANT' },
  ],
  HR_ADMIN: [
    { effect: 'ALLOW', permissionTarget: 'core-hr:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'attendance:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'leave:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'schedules:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:read', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'payroll:cycles:calculate', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'recruitment:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'config:custom-fields:*', scopeTier: 'TENANT' },
    { effect: 'ALLOW', permissionTarget: 'audit:read', scopeTier: 'TENANT' },
    { effect: 'DENY', permissionTarget: 'payroll:cycles:approve', scopeTier: 'TENANT' },
  ],
  BRANCH_MANAGER: [
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:*', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'attendance:qr:issue', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:read', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:approve', scopeTier: 'BRANCH' },
    { effect: 'ALLOW', permissionTarget: 'schedules:*', scopeTier: 'BRANCH' },
  ],
  EMPLOYEE: [
    { effect: 'ALLOW', permissionTarget: 'core-hr:employees:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:punches:write', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:punches:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'attendance:summaries:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:balances:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:read', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'leave:requests:write', scopeTier: 'SELF' },
    { effect: 'ALLOW', permissionTarget: 'payroll:payslips:read', scopeTier: 'SELF' },
  ],
};

export const ALL_PERMISSION_TARGETS: readonly string[] = Array.from(
  new Set([
    ...Object.values(PERMISSIONS),
    ...Object.values(ROLE_DEFAULT_GRANTS).flatMap((grants) =>
      grants.map((g) => g.permissionTarget),
    ),
  ]),
);
