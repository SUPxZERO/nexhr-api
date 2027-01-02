/**
 * Pure declarative types for the NEXHR Single-Source-of-Truth FeatureRegistry.
 *
 * Layer boundary: src/core/registry/ MUST have zero Prisma, Express, NestJS, or
 * src/modules/* imports so it can be shared cleanly across Layers 2, 3, and 4
 * while passing `scripts/check-layer-boundaries.mjs`.
 */

export type ActionScopeTier =
  | 'SELF'
  | 'TEAM'
  | 'DEPARTMENT'
  | 'BRANCH'
  | 'TENANT';

export type LegacyScopeTier = 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';

export type ActionSensitivity = 'Basic' | 'Personal' | 'Sensitive';

export type PiiPrivacyTier =
  | 'BASIC_DIRECTORY'
  | 'IDENTITY_BANKING'
  | 'COMPENSATION_PAYROLL';

export type ActionVerb =
  | 'view'
  | 'create'
  | 'update'
  | 'delete'
  | 'approve'
  | 'export'
  | 'print'
  | 'execute';

export type ApprovalMode =
  | 'DIRECT_ONLY'
  | 'APPROVAL_OPTIONAL'
  | 'APPROVAL_MANDATORY';

export type ApprovalExecutionPattern =
  | 'NONE'
  | 'NATIVE_WORKFLOW'
  | 'MAKER_CHECKER_ENVELOPE';

export type QuickAccessLevel = 'off' | 'view' | 'staff' | 'manager' | 'full';

export type SettingsSectionKind = 'everyday' | 'governance';

export type ModuleKey =
  | 'auth'
  | 'rbac'
  | 'core-hr'
  | 'attendance'
  | 'schedules'
  | 'holidays'
  | 'leave'
  | 'payroll'
  | 'recruitment'
  | 'integrations'
  | 'approvals'
  | 'config'
  | 'audit'
  | 'reports'
  | 'utilities';

export interface ModuleMetadata {
  readonly key: ModuleKey;
  readonly code: 'M0' | 'M1' | 'M2' | 'M3' | 'M4' | 'M5' | 'M6' | 'M7';
  readonly labelEn: string;
  readonly labelKh: string;
  readonly descriptionEn: string;
  readonly descriptionKh: string;
  readonly routePath?: string;
  readonly settingsSection?: SettingsSectionKind;
  readonly sortOrder: number;
}

export interface ActionApprovalFloor {
  readonly fourEyes: boolean;
  readonly stepUpMfa: boolean;
  readonly allowTelegramTap: boolean;
}

export interface ActionApprovalConfig {
  readonly mode: ApprovalMode;
  readonly pattern: ApprovalExecutionPattern;
  readonly defaultEnabled: boolean;
  readonly floor: ActionApprovalFloor;
  readonly fieldDiffGroup?: string;
  readonly conditionFields?: readonly string[];
  readonly sensitiveFields?: readonly string[];
}

export interface ActionUiBinding {
  readonly routePath?: string;
  readonly settingsSection?: SettingsSectionKind;
  readonly buttonSlot?: string;
  readonly navVisibleWhenGranted?: boolean;
}

export interface ActionNode {
  /** Canonical dot-format identifier (e.g. `core-hr.contracts.salary.update`). */
  readonly actionId: string;
  /** 1:1 backward-compatible colon-format target used by RoleGrant & RbacGuard. */
  readonly permissionTarget: string;
  /** Optional parent wildcard permission alias (non-Sensitive only). */
  readonly parentWildcardTarget?: string;
  readonly module: ModuleKey;
  readonly subModule: string;
  readonly subModuleLabelEn: string;
  readonly subModuleLabelKh: string;
  readonly subSubModule?: string;
  readonly subSubModuleLabelEn?: string;
  readonly subSubModuleLabelKh?: string;
  readonly verb: ActionVerb;
  readonly labelEn: string;
  readonly labelKh: string;
  readonly descriptionEn: string;
  readonly descriptionKh: string;
  readonly bundleId: string;
  readonly allowedScopes: readonly ActionScopeTier[];
  readonly defaultScopeTier: ActionScopeTier;
  readonly sensitivity: ActionSensitivity;
  readonly piiTier: PiiPrivacyTier;
  /** Canonical dot-format actionIds required as prerequisites. */
  readonly requires: readonly string[];
  readonly approval: ActionApprovalConfig;
  readonly ui?: ActionUiBinding;
}

export interface HierarchicalSubSubModuleNode {
  readonly key: string;
  readonly labelEn: string;
  readonly labelKh: string;
  readonly actions: readonly ActionNode[];
}

export interface HierarchicalSubModuleNode {
  readonly key: string;
  readonly labelEn: string;
  readonly labelKh: string;
  readonly directActions: readonly ActionNode[];
  readonly subSubModules: readonly HierarchicalSubSubModuleNode[];
}

export interface HierarchicalModuleNode {
  readonly module: ModuleMetadata;
  readonly subModules: readonly HierarchicalSubModuleNode[];
  readonly totalActions: number;
  readonly sensitiveActions: number;
  readonly approvableActions: number;
}

export interface RolePresetGrant {
  readonly effect: 'ALLOW' | 'DENY';
  readonly actionId?: string;
  readonly permissionTarget: string;
  readonly scopeTier: ActionScopeTier;
}

export interface RolePresetDefinition {
  readonly key: string;
  readonly isSystemDefault: boolean;
  readonly isLocked: boolean;
  readonly labelEn: string;
  readonly labelKh: string;
  readonly descriptionEn: string;
  readonly descriptionKh: string;
  readonly landingRoute: string;
  readonly grants: readonly RolePresetGrant[];
}

export const SCOPE_TIER_ORDER: Readonly<Record<ActionScopeTier, number>> = {
  SELF: 1,
  TEAM: 2,
  DEPARTMENT: 3,
  BRANCH: 4,
  TENANT: 5,
};

/**
 * Maps 5-tier ActionScopeTier onto the legacy 4-tier RequiredScopeTier
 * (`TEAM` and `DEPARTMENT` map to `GROUP`) while keeping exact scope metadata
 * on `@Action()` for Phase 1B `RbacGuard`.
 */
export function toLegacyScopeTier(scope: ActionScopeTier): LegacyScopeTier {
  if (scope === 'TEAM' || scope === 'DEPARTMENT') {
    return 'GROUP';
  }
  return scope;
}

/**
 * Maps legacy 4-tier scope values onto canonical 5-tier ActionScopeTier
 * (`GROUP` maps to `DEPARTMENT`).
 */
export function fromLegacyScopeTier(scope: LegacyScopeTier): ActionScopeTier {
  if (scope === 'GROUP') {
    return 'DEPARTMENT';
  }
  return scope;
}

export const DIRECT_ONLY_APPROVAL: ActionApprovalConfig = {
  mode: 'DIRECT_ONLY',
  pattern: 'NONE',
  defaultEnabled: false,
  floor: {
    fourEyes: false,
    stepUpMfa: false,
    allowTelegramTap: false,
  },
};

export function optionalEnvelopeApproval(
  overrides: Partial<Omit<ActionApprovalConfig, 'mode' | 'pattern' | 'floor'>> & {
    floor?: Partial<ActionApprovalFloor>;
  } = {},
): ActionApprovalConfig {
  return {
    mode: 'APPROVAL_OPTIONAL',
    pattern: 'MAKER_CHECKER_ENVELOPE',
    defaultEnabled: overrides.defaultEnabled ?? false,
    floor: {
      fourEyes: overrides.floor?.fourEyes ?? false,
      stepUpMfa: overrides.floor?.stepUpMfa ?? false,
      allowTelegramTap: overrides.floor?.allowTelegramTap ?? false,
    },
    ...(overrides.fieldDiffGroup ? { fieldDiffGroup: overrides.fieldDiffGroup } : {}),
    ...(overrides.conditionFields ? { conditionFields: overrides.conditionFields } : {}),
    ...(overrides.sensitiveFields ? { sensitiveFields: overrides.sensitiveFields } : {}),
  };
}

export function nativeWorkflowApproval(
  overrides: Partial<Omit<ActionApprovalConfig, 'pattern' | 'floor'>> & {
    floor?: Partial<ActionApprovalFloor>;
  } = {},
): ActionApprovalConfig {
  return {
    mode: overrides.mode ?? 'APPROVAL_OPTIONAL',
    pattern: 'NATIVE_WORKFLOW',
    defaultEnabled: overrides.defaultEnabled ?? true,
    floor: {
      fourEyes: overrides.floor?.fourEyes ?? false,
      stepUpMfa: overrides.floor?.stepUpMfa ?? false,
      allowTelegramTap: overrides.floor?.allowTelegramTap ?? false,
    },
    ...(overrides.fieldDiffGroup ? { fieldDiffGroup: overrides.fieldDiffGroup } : {}),
    ...(overrides.conditionFields ? { conditionFields: overrides.conditionFields } : {}),
    ...(overrides.sensitiveFields ? { sensitiveFields: overrides.sensitiveFields } : {}),
  };
}
