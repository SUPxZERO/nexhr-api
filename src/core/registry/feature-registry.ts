import type {
  ActionNode,
  ModuleKey,
  ModuleMetadata,
  PiiPrivacyTier,
} from './action-types';
import { CONFIG_AUDIT_UTILITIES_ACTIONS } from './domains/config-utilities.registry';
import { CORE_HR_ORG_ACTIONS } from './domains/core-hr-org.registry';
import { CORE_HR_PEOPLE_ACTIONS } from './domains/core-hr-people.registry';
import { INTEGRATIONS_AND_APPROVALS_ACTIONS } from './domains/integrations-approvals.registry';
import { PAYROLL_AND_RECRUITMENT_ACTIONS } from './domains/payroll-recruitment.registry';
import { SHELL_AND_RBAC_ACTIONS } from './domains/shell-rbac.registry';
import { TIME_AND_LEAVE_ACTIONS } from './domains/time-leave.registry';

/**
 * Canonical module catalog covering M0–M7 + Cross-Cutting Utilities.
 */
export const MODULE_METADATA: readonly ModuleMetadata[] = [
  {
    key: 'auth',
    code: 'M0',
    labelEn: 'Account & Personal Security',
    labelKh: 'គណនី និងសុវត្ថិភាពផ្ទាល់ខ្លួន',
    descriptionEn: 'Sign-in session, passkeys, authenticator MFA, and home overview.',
    descriptionKh: 'ការចូលប្រើ Passkey ការផ្ទៀងផ្ទាត់ពីរជាន់ និងផ្ទាំងសង្ខេបការងារ។',
    routePath: '/',
    settingsSection: 'everyday',
    sortOrder: 0,
  },
  {
    key: 'core-hr',
    code: 'M2',
    labelEn: 'Employees & Organization',
    labelKh: 'បុគ្គលិក និងរចនាសម្ព័ន្ធក្រុមហ៊ុន',
    descriptionEn: 'Company branding, document templates, branches, departments, staff profiles, and contracts.',
    descriptionKh: 'ព័ត៌មានក្រុមហ៊ុន គំរូឯកសារ សាខា ផ្នែក បញ្ជីបុគ្គលិក និងកិច្ចសន្យា។',
    routePath: '/employees',
    sortOrder: 10,
  },
  {
    key: 'attendance',
    code: 'M3',
    labelEn: 'Time & Attendance',
    labelKh: 'វត្តមាន និងម៉ោងធ្វើការ',
    descriptionEn: 'Check-in punches, branch QR kiosk, 22:00–05:00 split OT, and attendance exceptions.',
    descriptionKh: 'ការស្កេនវត្តមាន QR សាខា ម៉ោង OT ថ្ងៃ-យប់ និងករណីវត្តមានមិនប្រក្រតី។',
    routePath: '/attendance',
    sortOrder: 20,
  },
  {
    key: 'schedules',
    code: 'M3',
    labelEn: 'Shifts & Daily Rosters',
    labelKh: 'វេនការងារ និងកាលវិភាគប្រចាំថ្ងៃ',
    descriptionEn: 'Shift templates, daily staff rosters, and shift swaps.',
    descriptionKh: 'គំរូវេនការងារ តារាងបែងចែកវេនប្រចាំថ្ងៃ និងការប្ដូរវេន។',
    routePath: '/attendance?tab=schedules',
    sortOrder: 25,
  },
  {
    key: 'holidays',
    code: 'M3',
    labelEn: 'Public Holidays',
    labelKh: 'ប្រតិទិនថ្ងៃបុណ្យជាតិ',
    descriptionEn: 'Cambodia statutory holiday calendar and branch observed dates.',
    descriptionKh: 'ប្រតិទិនថ្ងៃឈប់សម្រាកបុណ្យជាតិ និងថ្ងៃឈប់ជំនួសតាមសាខា។',
    routePath: '/leave',
    sortOrder: 28,
  },
  {
    key: 'leave',
    code: 'M3',
    labelEn: 'Leave Management',
    labelKh: 'ការគ្រប់គ្រងច្បាប់ឈប់សម្រាក',
    descriptionEn: 'Leave types, balances, tenure entitlement, and leave requests/approvals.',
    descriptionKh: 'ប្រភេទច្បាប់ សមតុល្យថ្ងៃឈប់ សិទ្ធិតាមអតីតភាព និងសំណើសុំច្បាប់។',
    routePath: '/leave',
    sortOrder: 30,
  },
  {
    key: 'payroll',
    code: 'M4',
    labelEn: 'Payroll & Compliance',
    labelKh: 'ប្រាក់បៀវត្សរ៍ និងអនុលោមភាពច្បាប់',
    descriptionEn: 'Pay groups, components, cycles, NSSF/GDT tax, payslips, and statutory exports.',
    descriptionKh: 'ក្រុមបើកប្រាក់ខែ វដ្ដគណនា ប.ស.ស. ពន្ធដារ បណ្ណប្រាក់ខែ និងឯកសារធនាគារ។',
    routePath: '/payroll',
    sortOrder: 40,
  },
  {
    key: 'recruitment',
    code: 'M5',
    labelEn: 'Recruitment & CV Screening',
    labelKh: 'ការជ្រើសរើសបុគ្គលិក និង CV',
    descriptionEn: 'Job requisitions, blind-screened candidates, CV scoring, and hiring analytics.',
    descriptionKh: 'តំណែងជ្រើសរើស ការវាយតម្លៃបេក្ខជន និងការបម្លែងជាបុគ្គលិកផ្លូវការ។',
    routePath: '/recruitment',
    sortOrder: 50,
  },
  {
    key: 'approvals',
    code: 'M7',
    labelEn: 'Approval Center & Rules',
    labelKh: 'មជ្ឈមណ្ឌលអនុម័ត និងច្បាប់អនុម័ត',
    descriptionEn: 'Unified approval inbox, out-of-office delegation, and workflow rules.',
    descriptionKh: 'ប្រអប់សំណើអនុម័ត ការផ្ទេរសិទ្ធិពេលឈប់ និងការកំណត់លំដាប់អ្នកអនុម័ត។',
    routePath: '/approvals',
    sortOrder: 60,
  },
  {
    key: 'utilities',
    code: 'M0',
    labelEn: 'Utilities & Bulk Imports',
    labelKh: 'ឧបករណ៍ជំនួយ និងនាំចូល Excel',
    descriptionEn: 'Global search, shared views, role layouts, and guided Excel bulk imports.',
    descriptionKh: 'ការស្វែងរករហ័ស តម្រងតារាង ប្លង់ម៉ឺនុយ និងការនាំចូលទិន្នន័យ Excel។',
    sortOrder: 70,
  },
  {
    key: 'rbac',
    code: 'M1',
    labelEn: 'People, Roles & Access',
    labelKh: 'គណនី តួនាទី និងសិទ្ធិប្រើប្រាស់',
    descriptionEn: 'Role studio, staff role/scope assignments, simulator, and emergency access.',
    descriptionKh: 'ការរៀបចំតួនាទី ផ្ដល់សិទ្ធិតាមសាខា សាកល្បងសិទ្ធិ និងសិទ្ធិបន្ទាន់។',
    routePath: '/settings?tab=rbac',
    settingsSection: 'everyday',
    sortOrder: 80,
  },
  {
    key: 'integrations',
    code: 'M6',
    labelEn: 'Devices, Telegram & FX',
    labelKh: 'ម៉ាស៊ីនស្កេន Telegram និងអត្រាប្ដូរប្រាក់',
    descriptionEn: 'Biometric terminals, Telegram bot notifications, and NBC official FX rates.',
    descriptionKh: 'ម៉ាស៊ីនស្កេនមុខ/ក្រយៅដៃ ប្រព័ន្ធជូនដំណឹង Telegram និងអត្រាប្ដូរប្រាក់ NBC។',
    routePath: '/settings?tab=integrations',
    settingsSection: 'everyday',
    sortOrder: 85,
  },
  {
    key: 'config',
    code: 'M7',
    labelEn: 'Policies, Fields & Sandbox',
    labelKh: 'គោលនយោបាយ វាលទិន្នន័យ និងកំណែសាកល្បង',
    descriptionEn: 'Custom data fields, branch overrides, policy snapshots, and feature switches.',
    descriptionKh: 'វាលទិន្នន័យបន្ថែម គោលនយោបាយសាខា កំណែគោលនយោបាយ និងបើក/បិទមុខងារ។',
    routePath: '/settings?tab=custom-fields',
    settingsSection: 'everyday',
    sortOrder: 90,
  },
  {
    key: 'reports',
    code: 'M7',
    labelEn: 'Custom Reports',
    labelKh: 'របាយការណ៍តាមតម្រូវការ',
    descriptionEn: 'Column-selected HR, attendance, and compliance exports.',
    descriptionKh: 'ការបង្កើត និងទាញយករបាយការណ៍តាមជួរឈរដែលជ្រើសរើស។',
    routePath: '/settings?tab=audit',
    settingsSection: 'governance',
    sortOrder: 95,
  },
  {
    key: 'audit',
    code: 'M7',
    labelEn: 'Permanent Audit History',
    labelKh: 'ប្រវត្តិប្រតិបត្តិការអចិន្ត្រៃយ៍',
    descriptionEn: 'Tamper-evident audit ledger and cryptographic integrity verification.',
    descriptionKh: 'កំណត់ត្រាសវនកម្មអចិន្ត្រៃយ៍ និងការផ្ទៀងផ្ទាត់សុវត្ថិភាពទិន្នន័យ។',
    routePath: '/settings?tab=audit',
    settingsSection: 'governance',
    sortOrder: 100,
  },
];

export const MODULE_METADATA_BY_KEY: ReadonlyMap<ModuleKey, ModuleMetadata> =
  new Map(MODULE_METADATA.map((item) => [item.key, item]));

/**
 * Single Source of Truth list of all canonical NEXHR actions.
 */
export const FEATURE_REGISTRY: readonly ActionNode[] = [
  ...SHELL_AND_RBAC_ACTIONS,
  ...CORE_HR_ORG_ACTIONS,
  ...CORE_HR_PEOPLE_ACTIONS,
  ...TIME_AND_LEAVE_ACTIONS,
  ...PAYROLL_AND_RECRUITMENT_ACTIONS,
  ...INTEGRATIONS_AND_APPROVALS_ACTIONS,
  ...CONFIG_AUDIT_UTILITIES_ACTIONS,
];

export type ActionId = (typeof FEATURE_REGISTRY)[number]['actionId'];

export const FEATURE_REGISTRY_BY_ID: ReadonlyMap<string, ActionNode> = new Map(
  FEATURE_REGISTRY.map((node) => [node.actionId, node]),
);

const byPermissionBuilder = new Map<string, ActionNode[]>();
for (const node of FEATURE_REGISTRY) {
  const existing = byPermissionBuilder.get(node.permissionTarget) ?? [];
  existing.push(node);
  byPermissionBuilder.set(node.permissionTarget, existing);
}

export const FEATURE_REGISTRY_BY_PERMISSION: ReadonlyMap<
  string,
  readonly ActionNode[]
> = byPermissionBuilder;

export function getActionNode(actionId: string): ActionNode | undefined {
  return FEATURE_REGISTRY_BY_ID.get(actionId.trim());
}

export function assertActionNode(actionId: string): ActionNode {
  const node = getActionNode(actionId);
  if (!node) {
    throw new Error(
      `Unknown FEATURE_REGISTRY actionId "${actionId}". Register it in src/core/registry/domains/*.registry.ts.`,
    );
  }
  return node;
}

export function getActionsByModule(moduleKey: ModuleKey): readonly ActionNode[] {
  return FEATURE_REGISTRY.filter((node) => node.module === moduleKey);
}

export function getActionsByPermissionTarget(
  permissionTarget: string,
): readonly ActionNode[] {
  return FEATURE_REGISTRY_BY_PERMISSION.get(permissionTarget.trim()) ?? [];
}

export function getPiiTierForAction(actionId: string): PiiPrivacyTier {
  return getActionNode(actionId)?.piiTier ?? 'BASIC_DIRECTORY';
}

const PII_TIER_RANK: Readonly<Record<PiiPrivacyTier, number>> = {
  BASIC_DIRECTORY: 0,
  IDENTITY_BANKING: 1,
  COMPENSATION_PAYROLL: 2,
};

export function getPiiTierForPermissionTarget(
  permissionTarget: string,
): PiiPrivacyTier {
  const nodes = getActionsByPermissionTarget(permissionTarget);
  let highest: PiiPrivacyTier = 'BASIC_DIRECTORY';
  for (const node of nodes) {
    if (PII_TIER_RANK[node.piiTier] > PII_TIER_RANK[highest]) {
      highest = node.piiTier;
    }
  }
  return highest;
}

export function getApprovableActions(): readonly ActionNode[] {
  return FEATURE_REGISTRY.filter(
    (node) => node.approval.mode !== 'DIRECT_ONLY',
  );
}

export function getDefaultEnabledApprovalActions(): readonly ActionNode[] {
  return FEATURE_REGISTRY.filter(
    (node) =>
      node.approval.mode !== 'DIRECT_ONLY' && node.approval.defaultEnabled,
  );
}

export function isDirectOnlyAction(actionId: string): boolean {
  const node = getActionNode(actionId);
  return !node || node.approval.mode === 'DIRECT_ONLY';
}

export function isMandatoryApprovalFloor(actionId: string): boolean {
  return getActionNode(actionId)?.approval.mode === 'APPROVAL_MANDATORY';
}
