import { describe, expect, it } from 'vitest';
import {
  ALL_PERMISSION_TARGETS,
  PERMISSIONS,
  ROLE_DEFAULT_GRANTS,
  SENSITIVE_SALARY_PERMISSION_TARGETS,
} from './permissions.catalog';

describe('Canonical RBAC permissions catalog', () => {
  const requiredCanonicalTargets = [
    'core-hr:employees:read',
    'core-hr:employees:write',
    'core-hr:employees:offboard',
    'core-hr:salary:read',
    'core-hr:contracts:read',
    'core-hr:contracts:write',
    'core-hr:branches:read',
    'core-hr:branches:write',
    'core-hr:departments:read',
    'core-hr:departments:write',
    'attendance:punches:read',
    'attendance:punches:write',
    'attendance:schedules:read',
    'attendance:schedules:write',
    'attendance:holidays:read',
    'attendance:holidays:write',
    'attendance:exceptions:read',
    'attendance:exceptions:write',
    'leave:requests:read',
    'leave:requests:write',
    'leave:requests:approve',
    'leave:balances:read',
    'leave:balances:write',
    'leave:types:read',
    'leave:types:write',
    'payroll:cycles:read',
    'payroll:cycles:calculate',
    'payroll:cycles:approve',
    'payroll:components:read',
    'payroll:components:write',
    'payroll:payslips:read',
    'payroll:exports:read',
    'recruitment:jobs:read',
    'recruitment:jobs:write',
    'recruitment:candidates:read',
    'recruitment:candidates:write',
    'recruitment:pii:unmask',
    'recruitment:analytics:read',
    'integrations:devices:read',
    'integrations:devices:write',
    'integrations:devices:approve',
    'integrations:telegram:read',
    'integrations:telegram:write',
    'integrations:webhooks:read',
    'integrations:webhooks:write',
    'integrations:fx:read',
    'integrations:fx:write',
    'config:read',
    'config:write',
    'config:custom-fields:read',
    'config:custom-fields:write',
    'config:snapshots:read',
    'config:snapshots:write',
    'config:snapshots:freeze',
    'approvals:read',
    'approvals:decide',
    'audit:worm:read',
    'audit:worm:write',
    'reports:read',
    'rbac:roles:read',
    'rbac:roles:write',
    'rbac:grants:write',
    'rbac:evaluate',
    'rbac:break-glass:read',
    'rbac:break-glass:request',
    'rbac:break-glass:approve',
    'rbac:break-glass:revoke',
  ] as const;

  it('includes every canonical colon-segmented permission target across all modules', () => {
    const catalogValues = new Set<string>(Object.values(PERMISSIONS));
    for (const target of requiredCanonicalTargets) {
      expect(catalogValues.has(target), `Missing PERMISSIONS value: ${target}`).toBe(true);
      expect(ALL_PERMISSION_TARGETS).toContain(target);
    }
  });

  it('grants explicit non-wildcard Sensitive targets to OWNER and HR_ADMIN while enforcing Four-Eyes SoD', () => {
    const sensitiveHrTargets = [
      'core-hr:employees:read',
      'core-hr:employees:write',
      'core-hr:employees:offboard',
      'core-hr:contracts:read',
      'core-hr:contracts:write',
      'recruitment:candidates:read',
      'recruitment:candidates:write',
      'recruitment:pii:unmask',
      'payroll:payslips:read',
      'payroll:exports:read',
    ];

    const ownerAllows = new Set(
      ROLE_DEFAULT_GRANTS.OWNER.filter((g) => g.effect === 'ALLOW').map(
        (g) => g.permissionTarget,
      ),
    );
    const hrAdminAllows = new Set(
      ROLE_DEFAULT_GRANTS.HR_ADMIN.filter((g) => g.effect === 'ALLOW').map(
        (g) => g.permissionTarget,
      ),
    );
    const hrAdminDenies = new Set(
      ROLE_DEFAULT_GRANTS.HR_ADMIN.filter((g) => g.effect === 'DENY').map(
        (g) => g.permissionTarget,
      ),
    );

    for (const target of sensitiveHrTargets) {
      expect(ownerAllows.has(target), `OWNER missing explicit ${target}`).toBe(true);
      expect(hrAdminAllows.has(target), `HR_ADMIN missing explicit ${target}`).toBe(true);
    }

    expect(ownerAllows.has('payroll:cycles:approve')).toBe(true);
    expect(ownerAllows.has('rbac:grants:write')).toBe(true);
    expect(ownerAllows.has('rbac:break-glass:revoke')).toBe(true);
    expect(hrAdminDenies.has('payroll:cycles:approve')).toBe(true);
    expect(hrAdminAllows.has('rbac:break-glass:request')).toBe(true);
  });

  it('has no duplicate PERMISSIONS values and only valid ROLE_DEFAULT_GRANTS entries', () => {
    const values = Object.values(PERMISSIONS);
    expect(new Set(values).size).toBe(values.length);

    const catalogSet = new Set<string>(values);
    const validEffects = new Set(['ALLOW', 'DENY']);
    const validScopes = new Set(['SELF', 'GROUP', 'BRANCH', 'TENANT']);

    for (const [roleKey, grants] of Object.entries(ROLE_DEFAULT_GRANTS)) {
      const seen = new Set<string>();
      for (const grant of grants) {
        expect(validEffects.has(grant.effect), `${roleKey} invalid effect: ${grant.effect}`).toBe(true);
        expect(validScopes.has(grant.scopeTier), `${roleKey} invalid scope: ${grant.scopeTier}`).toBe(true);
        expect(catalogSet.has(grant.permissionTarget), `${roleKey} unknown target: ${grant.permissionTarget}`).toBe(true);

        const pairKey = `${grant.effect}:${grant.permissionTarget}`;
        expect(seen.has(pairKey), `${roleKey} duplicate grant: ${pairKey}`).toBe(false);
        seen.add(pairKey);
      }
    }

    const ownerExplicitAllows = new Set(
      ROLE_DEFAULT_GRANTS.OWNER.filter(
        (g) => g.effect === 'ALLOW' && !g.permissionTarget.includes('*'),
      ).map((g) => g.permissionTarget),
    );
    for (const salaryTarget of SENSITIVE_SALARY_PERMISSION_TARGETS) {
      expect(catalogSet.has(salaryTarget)).toBe(true);
      expect(salaryTarget.includes('*')).toBe(false);
      expect(
        ownerExplicitAllows.has(salaryTarget),
        `OWNER missing explicit Sensitive grant for PRM-13 protection: ${salaryTarget}`,
      ).toBe(true);
    }
  });

  it('enforces explicit non-wildcard M11 Sensitive grants for OWNER and denies OWNER-only Sensitive targets to HR_ADMIN', () => {
    const ownerExplicitAllows = new Set(
      ROLE_DEFAULT_GRANTS.OWNER.filter(
        (g) => g.effect === 'ALLOW' && !g.permissionTarget.includes('*'),
      ).map((g) => g.permissionTarget),
    );
    const hrAdminExplicitAllows = new Set(
      ROLE_DEFAULT_GRANTS.HR_ADMIN.filter(
        (g) => g.effect === 'ALLOW' && !g.permissionTarget.includes('*'),
      ).map((g) => g.permissionTarget),
    );
    const employeeExplicitSelfAllows = new Set(
      ROLE_DEFAULT_GRANTS.EMPLOYEE.filter(
        (g) =>
          g.effect === 'ALLOW' &&
          g.scopeTier === 'SELF' &&
          !g.permissionTarget.includes('*'),
      ).map((g) => g.permissionTarget),
    );

    const ownerOnlySensitiveTargets = [
      'core-hr:employees:opening-balances:write',
      'core-hr:contracts:export',
      'core-hr:salary:write',
      'payroll:pay-groups:write',
      'payroll:settlement:calculate',
      'payroll:payslips:export',
      'payroll:payslips:bulk-pdf',
      'payroll:payslips:explain',
      'integrations:devices:import',
      'integrations:telegram:write',
      'config:write',
      'config:snapshots:rollback',
    ] as const;

    for (const target of ownerOnlySensitiveTargets) {
      expect(
        ownerExplicitAllows.has(target),
        `OWNER missing explicit Sensitive target: ${target}`,
      ).toBe(true);
      expect(
        hrAdminExplicitAllows.has(target),
        `HR_ADMIN must NOT hold explicit OWNER-only Sensitive target: ${target}`,
      ).toBe(false);
    }

    // M06-14: EMPLOYEE retains SELF access to own payslip explain trace
    expect(employeeExplicitSelfAllows.has('payroll:payslips:explain')).toBe(
      true,
    );
  });
});
