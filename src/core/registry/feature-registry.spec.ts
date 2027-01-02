import 'reflect-metadata';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSION_TARGETS,
  DEPRECATED_PERMISSION_ALIASES,
  getPiiTierForPermission,
  isKnownPermissionTarget,
} from '../../common/constants/permissions.catalog';
import {
  ACTION_KEY_META,
  ACTION_SCOPE_META,
  Action,
} from '../../common/decorators/action.decorator';
import {
  REQUIRE_PERMISSION_KEY,
  type PermissionRequirement,
} from '../../common/decorators/require-permission.decorator';
import {
  FEATURE_REGISTRY,
  FEATURE_REGISTRY_BY_ID,
  MODULE_METADATA,
  MODULE_METADATA_BY_KEY,
  ROLE_PRESETS,
  assertActionNode,
  buildHierarchicalCatalogTree,
  findDependentActions,
  getActionNode,
  getApprovableActions,
  getDefaultEnabledApprovalActions,
  getPiiTierForAction,
  getRolePreset,
  isDirectOnlyAction,
  isMandatoryApprovalFloor,
  resolveActionDependencies,
  resolveQuickLevel,
  validateDependencyGraphAcyclic,
} from './index';

describe('Single-Source FEATURE_REGISTRY invariants', () => {
  const DOT_ACTION_ID_RE = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*){2,3}$/;

  it('has zero duplicate actionIds and enforces canonical dot-format IDs', () => {
    expect(FEATURE_REGISTRY.length).toBeGreaterThanOrEqual(60);
    const seen = new Set<string>();
    for (const node of FEATURE_REGISTRY) {
      expect(
        DOT_ACTION_ID_RE.test(node.actionId),
        `Invalid actionId format: ${node.actionId}`,
      ).toBe(true);
      expect(
        seen.has(node.actionId),
        `Duplicate actionId: ${node.actionId}`,
      ).toBe(false);
      seen.add(node.actionId);
    }
    expect(FEATURE_REGISTRY_BY_ID.size).toBe(FEATURE_REGISTRY.length);
  });

  it('maps 100% of registry actions to known catalog targets with zero deprecated aliases', () => {
    const deprecatedSet = new Set(Object.keys(DEPRECATED_PERMISSION_ALIASES));
    const allTargets = new Set(ALL_PERMISSION_TARGETS);

    for (const node of FEATURE_REGISTRY) {
      expect(
        allTargets.has(node.permissionTarget),
        `Unregistered permissionTarget "${node.permissionTarget}" on "${node.actionId}"`,
      ).toBe(true);
      expect(isKnownPermissionTarget(node.permissionTarget)).toBe(true);
      expect(
        deprecatedSet.has(node.permissionTarget),
        `Deprecated alias "${node.permissionTarget}" leaked into FEATURE_REGISTRY (${node.actionId})`,
      ).toBe(false);
      expect(
        node.allowedScopes.includes(node.defaultScopeTier),
        `defaultScopeTier "${node.defaultScopeTier}" not in allowedScopes for ${node.actionId}`,
      ).toBe(true);
    }
  });

  it('covers every M0–M7 + utilities module with non-empty bilingual EN & Khmer labels', () => {
    for (const mod of MODULE_METADATA) {
      const actions = FEATURE_REGISTRY.filter((n) => n.module === mod.key);
      expect(
        actions.length,
        `Module "${mod.key}" has zero registered actions`,
      ).toBeGreaterThan(0);
      expect(mod.labelEn.trim().length).toBeGreaterThan(0);
      expect(mod.labelKh.trim().length).toBeGreaterThan(0);
    }

    for (const node of FEATURE_REGISTRY) {
      expect(MODULE_METADATA_BY_KEY.has(node.module)).toBe(true);
      expect(node.labelEn.trim().length).toBeGreaterThan(0);
      expect(node.labelKh.trim().length).toBeGreaterThan(0);
      expect(node.descriptionEn.trim().length).toBeGreaterThan(0);
      expect(node.descriptionKh.trim().length).toBeGreaterThan(0);
      // Natural Khmer copy should include Khmer Unicode characters
      expect(
        /[\u1780-\u17FF]/.test(node.labelKh),
        `Expected Khmer script in labelKh for ${node.actionId}: "${node.labelKh}"`,
      ).toBe(true);
    }
  });

  it('enforces strict anti-loop DIRECT_ONLY and mandatory Four-Eyes + MFA floors', () => {
    const mustBeDirectOnly = [
      'auth.dashboard.view',
      'auth.session.manage',
      'auth.passkeys.manage',
      'auth.mfa.totp.update',
      'attendance.punches.create',
      'rbac.break-glass.revoke',
      'approvals.inbox.view',
      'approvals.inbox.decide',
      'approvals.delegations.manage',
      'approval.policies.update',
      'audit.worm.view',
      'audit.worm.append',
    ];

    for (const actionId of mustBeDirectOnly) {
      expect(
        isDirectOnlyAction(actionId),
        `Anti-loop action "${actionId}" must be DIRECT_ONLY`,
      ).toBe(true);
    }

    const mandatoryFloors = [
      'payroll.cycles.lock',
      'config.snapshots.freeze',
      'rbac.grants.update',
      'rbac.break-glass.approve',
    ];
    for (const actionId of mandatoryFloors) {
      const node = assertActionNode(actionId);
      expect(isMandatoryApprovalFloor(actionId)).toBe(true);
      expect(node.approval.defaultEnabled).toBe(true);
      expect(node.approval.floor.fourEyes).toBe(true);
      expect(node.approval.floor.stepUpMfa).toBe(true);
      expect(node.approval.floor.allowTelegramTap).toBe(false);
    }

    expect(getApprovableActions().length).toBeGreaterThanOrEqual(20);
    expect(getDefaultEnabledApprovalActions().length).toBeGreaterThanOrEqual(7);
  });

  it('classifies all 3 ADM-15 PII privacy packs accurately across actions and permissions', () => {
    expect(getPiiTierForAction('core-hr.employees.view')).toBe(
      'BASIC_DIRECTORY',
    );
    expect(getPiiTierForAction('core-hr.employees.pii-identity.view')).toBe(
      'IDENTITY_BANKING',
    );
    expect(getPiiTierForAction('core-hr.employees.pii-bank.view')).toBe(
      'IDENTITY_BANKING',
    );
    expect(getPiiTierForAction('recruitment.candidates.pii-unmask')).toBe(
      'IDENTITY_BANKING',
    );
    expect(getPiiTierForAction('core-hr.employees.salary.view')).toBe(
      'COMPENSATION_PAYROLL',
    );
    expect(getPiiTierForAction('core-hr.contracts.salary.update')).toBe(
      'COMPENSATION_PAYROLL',
    );
    expect(getPiiTierForAction('payroll.cycles.lock')).toBe(
      'COMPENSATION_PAYROLL',
    );

    expect(getPiiTierForPermission('core-hr:employees:read')).toBe(
      'BASIC_DIRECTORY',
    );
    expect(getPiiTierForPermission('core-hr:pii:identity:read')).toBe(
      'IDENTITY_BANKING',
    );
    expect(getPiiTierForPermission('core-hr:pii:bank:write')).toBe(
      'IDENTITY_BANKING',
    );
    expect(getPiiTierForPermission('payroll:cycles:approve')).toBe(
      'COMPENSATION_PAYROLL',
    );
  });
});

describe('Feature dependency DAG & ADM-15 Quick-Level resolver', () => {
  it('validates every requires[] edge exists and the full graph is strictly acyclic', () => {
    for (const node of FEATURE_REGISTRY) {
      for (const reqId of node.requires) {
        expect(
          getActionNode(reqId),
          `Action "${node.actionId}" requires missing actionId "${reqId}"`,
        ).toBeDefined();
      }
    }
    const acyclic = validateDependencyGraphAcyclic();
    expect(acyclic.valid).toBe(true);
    expect(acyclic.cycles).toEqual([]);
  });

  it('auto-resolves transitive prerequisites and detects dependents on disable', () => {
    const resolved = resolveActionDependencies(['leave.requests.approve']);
    expect(resolved.resolved).toContain('leave.requests.approve');
    expect(resolved.resolved).toContain('leave.requests.view');
    expect(resolved.resolved).toContain('leave.balances.view');
    expect(resolved.resolved).toContain('leave.types.view');
    expect(resolved.resolved).toContain('core-hr.employees.view');
    expect(resolved.autoAdded['leave.requests.view']).toEqual([
      'leave.requests.approve',
    ]);

    const dependents = findDependentActions(
      'leave.types.view',
      resolved.resolved,
    );
    expect(dependents).toContain('leave.requests.view');
    expect(dependents).toContain('leave.balances.view');
    expect(dependents).toContain('leave.requests.approve');
  });

  it('enforces ADM-15 guard on resolveQuickLevel so Sensitive packs are never silently granted', () => {
    const coreFullSafe = resolveQuickLevel('core-hr', 'full', false);
    expect(coreFullSafe.actionIds.length).toBeGreaterThan(0);
    expect(coreFullSafe.excludedSensitiveActionIds).toContain(
      'core-hr.employees.salary.view',
    );
    expect(coreFullSafe.excludedSensitiveActionIds).toContain(
      'core-hr.employees.pii-bank.view',
    );
    for (const id of coreFullSafe.actionIds) {
      const node = assertActionNode(id);
      expect(node.sensitivity).not.toBe('Sensitive');
      expect(node.piiTier).toBe('BASIC_DIRECTORY');
    }

    const coreFullWithSensitive = resolveQuickLevel('core-hr', 'full', true);
    expect(coreFullWithSensitive.excludedSensitiveActionIds).toEqual([]);
    expect(coreFullWithSensitive.actionIds).toContain(
      'core-hr.employees.salary.view',
    );
    expect(coreFullWithSensitive.actionIds).toContain(
      'core-hr.contracts.salary.update',
    );

    const payrollFullSafe = resolveQuickLevel('payroll', 'full', false);
    expect(payrollFullSafe.excludedSensitiveActionIds).toContain(
      'payroll.cycles.lock',
    );
    expect(payrollFullSafe.actionIds).not.toContain('payroll.cycles.lock');
    expect(resolveQuickLevel('core-hr', 'off').actionIds).toEqual([]);
  });

  it('builds a complete hierarchical tree with zero orphan nodes and approval filtering', () => {
    const fullTree = buildHierarchicalCatalogTree();
    let count = 0;
    for (const mod of fullTree) {
      for (const sub of mod.subModules) {
        count += sub.directActions.length;
        for (const subSub of sub.subSubModules) {
          count += subSub.actions.length;
        }
      }
    }
    expect(count).toBe(FEATURE_REGISTRY.length);

    const approvalTree = buildHierarchicalCatalogTree({
      filterApprovalConfigurable: true,
    });
    for (const mod of approvalTree) {
      for (const sub of mod.subModules) {
        for (const a of sub.directActions) {
          expect(a.approval.mode).not.toBe('DIRECT_ONLY');
        }
        for (const ss of sub.subSubModules) {
          for (const a of ss.actions) {
            expect(a.approval.mode).not.toBe('DIRECT_ONLY');
          }
        }
      }
    }
  });
});

describe('Cambodian SME Role Presets & @Action() decorator', () => {
  it('defines all 6 SME presets with valid grants, OWNER lock, and payroll SoD', () => {
    const keys = ROLE_PRESETS.map((p) => p.key);
    expect(keys).toEqual([
      'OWNER',
      'HR_ADMIN',
      'PAYROLL_OFFICER',
      'BRANCH_MANAGER',
      'LINE_SUPERVISOR',
      'EMPLOYEE',
    ]);

    expect(getRolePreset('OWNER')?.isLocked).toBe(true);

    for (const preset of ROLE_PRESETS) {
      expect(/[\u1780-\u17FF]/.test(preset.labelKh)).toBe(true);
      expect(preset.landingRoute.startsWith('/')).toBe(true);
      for (const grant of preset.grants) {
        expect(
          isKnownPermissionTarget(grant.permissionTarget),
          `Preset ${preset.key} has unknown target ${grant.permissionTarget}`,
        ).toBe(true);
        if (grant.actionId) {
          expect(getActionNode(grant.actionId)).toBeDefined();
        }
      }
    }

    // Four-Eyes SoD on payroll preparers
    expect(
      getRolePreset('HR_ADMIN')?.grants.some(
        (g) =>
          g.effect === 'DENY' && g.permissionTarget === 'payroll:cycles:approve',
      ),
    ).toBe(true);
    expect(
      getRolePreset('PAYROLL_OFFICER')?.grants.some(
        (g) =>
          g.effect === 'DENY' && g.permissionTarget === 'payroll:cycles:approve',
      ),
    ).toBe(true);

    // Zero Sensitive salary/bank grants on Branch Manager & Line Supervisor
    for (const roleKey of ['BRANCH_MANAGER', 'LINE_SUPERVISOR', 'EMPLOYEE']) {
      const grants = getRolePreset(roleKey)?.grants ?? [];
      expect(
        grants.some((g) => g.permissionTarget === 'core-hr:salary:read'),
      ).toBe(false);
      expect(
        grants.some((g) => g.permissionTarget === 'core-hr:pii:bank:read'),
      ).toBe(false);
    }
  });

  it('composes @Action() metadata cleanly with TEAM/DEPARTMENT -> GROUP compat mapping', () => {
    class SampleController {
      @Action('core-hr.contracts.salary.update')
      updateSalary() {
        return true;
      }

      @Action('leave.requests.approve', 'TEAM')
      approveTeamLeave() {
        return true;
      }
    }

    const reflector = new Reflector();
    const salaryHandler = SampleController.prototype.updateSalary;
    expect(reflector.get<string>(ACTION_KEY_META, salaryHandler)).toBe(
      'core-hr.contracts.salary.update',
    );
    expect(reflector.get<string>(ACTION_SCOPE_META, salaryHandler)).toBe(
      'TENANT',
    );
    expect(
      reflector.get<PermissionRequirement>(
        REQUIRE_PERMISSION_KEY,
        salaryHandler,
      ),
    ).toEqual({
      target: 'core-hr:salary:write',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });

    const teamLeaveHandler = SampleController.prototype.approveTeamLeave;
    expect(reflector.get<string>(ACTION_KEY_META, teamLeaveHandler)).toBe(
      'leave.requests.approve',
    );
    expect(reflector.get<string>(ACTION_SCOPE_META, teamLeaveHandler)).toBe(
      'TEAM',
    );
    expect(
      reflector.get<PermissionRequirement>(
        REQUIRE_PERMISSION_KEY,
        teamLeaveHandler,
      ),
    ).toEqual({
      target: 'leave:requests:approve',
      scope: 'GROUP',
      sensitivity: 'Personal',
    });

    expect(() => Action('nonexistent.module.action')).toThrow(
      /Unknown FEATURE_REGISTRY actionId/,
    );
    expect(() => Action('payroll.cycles.lock', 'SELF')).toThrow(
      /Invalid scopeOverride/,
    );
  });
});
