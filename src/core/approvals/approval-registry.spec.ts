import { describe, expect, it, vi } from 'vitest';
import {
  UOW_TX_SYMBOL,
  createUnitOfWork,
  isUnitOfWork,
  unwrapUnitOfWork,
  type UnitOfWork,
} from '../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  REDACTED_SENSITIVE_MARKER,
  canClearanceDecryptPiiTier,
  computeChangedFields,
  redactSensitivePayload,
  rehydrateReviewDiff,
  routeFieldDiffActions,
  sanitizeTelegramApprovalSummary,
  type ApprovalEntityAdapter,
  type MutationExecutor,
} from './index';

describe('Opaque UnitOfWork handle (5-Layer SoC boundary)', () => {
  it('wraps, verifies, and unwraps transaction handles with tenant isolation', () => {
    const fakeTx = { query: vi.fn() };
    const uow = createUnitOfWork('tenant-a', fakeTx);

    expect(isUnitOfWork(uow)).toBe(true);
    expect(uow.tenantId).toBe('tenant-a');
    expect(Object.isFrozen(uow)).toBe(true);
    expect(uow[UOW_TX_SYMBOL]).toBe(fakeTx);
    expect(unwrapUnitOfWork<typeof fakeTx>(uow, 'tenant-a')).toBe(fakeTx);

    expect(() => unwrapUnitOfWork(uow, 'tenant-b')).toThrow(
      /Cross-tenant UnitOfWork violation/,
    );
    expect(() => createUnitOfWork('  ', fakeTx)).toThrow(/non-empty tenantId/);
    expect(() =>
      createUnitOfWork('tenant-a', null as unknown as object),
    ).toThrow(/non-null transaction/);
    expect(isUnitOfWork({ tenantId: 'tenant-a' })).toBe(false);
    expect(() =>
      unwrapUnitOfWork({ tenantId: 'tenant-a' } as unknown as UnitOfWork),
    ).toThrow(/Invalid UnitOfWork/);
  });
});

describe('ApprovalRegistryService (Pattern A Adapters & Pattern B Executors)', () => {
  const makeAdapter = (
    entityType: string,
    actionIds: readonly string[],
  ): ApprovalEntityAdapter => ({
    entityType,
    actionIds,
    loadReviewContext: vi.fn().mockResolvedValue({
      titleEn: 'Leave Request',
      titleKh: 'សំណើសុំច្បាប់',
      summaryEn: '3 days annual leave',
      summaryKh: 'សុំច្បាប់ប្រចាំឆ្នាំ 3 ថ្ងៃ',
    }),
    onFinalApproved: vi.fn().mockResolvedValue({ committed: true }),
  });

  const makeExecutor = (
    actionId: string,
    entityType: string,
  ): MutationExecutor => ({
    actionId,
    entityType,
    loadBeforeSnapshot: vi.fn().mockResolvedValue({
      version: 2,
      snapshot: { bankCode: 'ABA' },
    }),
    execute: vi.fn().mockResolvedValue({ entityId: 'emp-1' }),
  });

  it('registers, resolves, and health-checks Pattern A adapters and Pattern B executors', () => {
    const registry = new ApprovalRegistryService();
    const leaveAdapter = makeAdapter('LeaveRequest', ['leave.requests.create']);
    const bankExecutor = makeExecutor(
      'core-hr.employees.bank.update',
      'Employee',
    );

    registry.registerEntityAdapter(leaveAdapter);
    registry.registerMutationExecutor(bankExecutor);

    expect(registry.getEntityAdapterByEntityType('LeaveRequest')).toBe(
      leaveAdapter,
    );
    expect(registry.getEntityAdapterByActionId('leave.requests.create')).toBe(
      leaveAdapter,
    );
    expect(
      registry.resolveEntityAdapter('LeaveRequest', 'leave.requests.create'),
    ).toBe(leaveAdapter);
    expect(registry.getMutationExecutor('core-hr.employees.bank.update')).toBe(
      bankExecutor,
    );
    expect(
      registry.requireMutationExecutor('core-hr.employees.bank.update'),
    ).toBe(bankExecutor);
    expect(registry.listRegisteredEntityTypes()).toEqual(['LeaveRequest']);
    expect(registry.listRegisteredAdapterActionIds()).toEqual([
      'leave.requests.create',
    ]);
    expect(registry.listRegisteredExecutorActionIds()).toEqual([
      'core-hr.employees.bank.update',
    ]);

    const phasedHealth = registry.assertRegistryHealth({
      requiredActionIds: [
        'leave.requests.create',
        'core-hr.employees.bank.update',
      ],
    });
    expect(phasedHealth.ok).toBe(true);
    expect(phasedHealth.registeredAdapters).toBe(1);
    expect(phasedHealth.registeredExecutors).toBe(1);
    expect(phasedHealth.missingRequiredActionIds).toEqual([]);
  });

  it('fails fast on unknown actions, duplicate handlers, DIRECT_ONLY anti-loop actions, and missing health targets', () => {
    const registry = new ApprovalRegistryService();

    expect(() =>
      registry.registerEntityAdapter(
        makeAdapter('Unknown', ['not.a.real.action']),
      ),
    ).toThrow(/Unknown FEATURE_REGISTRY actionId/);

    expect(() =>
      registry.registerEntityAdapter(
        makeAdapter('ApprovalSelf', ['approvals.inbox.decide']),
      ),
    ).toThrow(/DIRECT_ONLY anti-loop/);

    expect(() =>
      registry.registerMutationExecutor(
        makeExecutor('rbac.break-glass.revoke', 'BreakGlassLease'),
      ),
    ).toThrow(/DIRECT_ONLY anti-loop/);

    registry.registerEntityAdapter(
      makeAdapter('LeaveRequest', ['leave.requests.create']),
    );
    expect(() =>
      registry.registerEntityAdapter(
        makeAdapter('LeaveRequest', ['attendance.ot.request']),
      ),
    ).toThrow(/Duplicate ApprovalEntityAdapter registration for entityType/);

    expect(() =>
      registry.registerEntityAdapter(
        makeAdapter('LeaveRequestDuplicate', ['leave.requests.create']),
      ),
    ).toThrow(/Duplicate ApprovalEntityAdapter registration for actionId/);

    registry.registerMutationExecutor(
      makeExecutor('core-hr.contracts.salary.update', 'EmploymentContract'),
    );
    expect(() =>
      registry.registerMutationExecutor(
        makeExecutor('core-hr.contracts.salary.update', 'EmploymentContract'),
      ),
    ).toThrow(/Duplicate MutationExecutor/);

    expect(() =>
      registry.assertRegistryHealth({
        requiredActionIds: ['payroll.cycles.lock'],
      }),
    ).toThrow(/missing required handlers: \[payroll\.cycles\.lock\]/);

    expect(() =>
      registry.assertRegistryHealth({ requireAllDeclared: true }),
    ).toThrow(/missing Pattern A adapters/);
  });
});

describe('V1 Field-Diff Sub-Action Router', () => {
  const beforeEmployee = {
    fullNameEn: 'Sokha Chan',
    phone: '012345678',
    address: 'Phnom Penh',
    bankCode: 'ABA',
    bankAccount: '000123456',
    nationalId: '010203040',
    baseSalary: 650,
  };

  it('keeps routine phone/address edits on base action even when unchanged bank/salary fields are echoed', () => {
    const changed = computeChangedFields(beforeEmployee, {
      phone: '099888777',
      address: 'Toul Kork',
      bankCode: 'ABA', // unchanged echo
      baseSalary: 650, // unchanged echo
    });
    expect(changed).toEqual(['address', 'phone']);

    const route = routeFieldDiffActions({
      baseActionId: 'core-hr.employees.update',
      beforeSnapshot: beforeEmployee,
      proposedPatch: {
        phone: '099888777',
        address: 'Toul Kork',
        bankCode: 'ABA',
        baseSalary: 650,
      },
    });
    expect(route.hasRoutineOnlyChanges).toBe(true);
    expect(route.matchedGroups).toEqual([]);
    expect(route.resolvedActionIds).toEqual(['core-hr.employees.update']);
  });

  it('routes bank, salary, and identity diffs to dedicated sub-actions cleanly', () => {
    const bankOnly = routeFieldDiffActions({
      baseActionId: 'core-hr.employees.update',
      beforeSnapshot: beforeEmployee,
      proposedPatch: { bankAccount: '000999888' },
    });
    expect(bankOnly.hasRoutineOnlyChanges).toBe(false);
    expect(bankOnly.matchedGroups).toEqual(['bank']);
    expect(bankOnly.resolvedActionIds).toEqual([
      'core-hr.employees.bank.update',
    ]);

    const salaryOnContract = routeFieldDiffActions({
      baseActionId: 'core-hr.contracts.update',
      beforeSnapshot: { baseSalary: 650, probationMonths: 3 },
      proposedPatch: { baseSalary: 780 },
    });
    expect(salaryOnContract.matchedGroups).toEqual(['salary']);
    expect(salaryOnContract.resolvedActionIds).toEqual([
      'core-hr.contracts.salary.update',
    ]);

    const mixedIdentityAndRoutine = routeFieldDiffActions({
      baseActionId: 'core-hr.employees.update',
      beforeSnapshot: beforeEmployee,
      proposedPatch: { nationalId: '998877665', phone: '011222333' },
    });
    expect(mixedIdentityAndRoutine.matchedGroups).toEqual(['identity']);
    expect(mixedIdentityAndRoutine.routineChangedFields).toEqual(['phone']);
    expect(mixedIdentityAndRoutine.resolvedActionIds).toContain(
      'core-hr.employees.identity.update',
    );
    expect(mixedIdentityAndRoutine.resolvedActionIds).toContain(
      'core-hr.employees.update',
    );
  });
});

describe('Sensitive Payload Redactor & ADM-15 PII Rehydration', () => {
  it('strips nested sensitive fields into sensitiveBag without mutating caller inputs', () => {
    const before = {
      fullNameEn: 'Sokha Chan',
      bankCode: 'ABA',
      bankAccount: '000123456',
      nationalId: '010203040',
      compensation: { baseSalary: 650, opening6mWageHistory: [600, 650] },
      botToken: '123456:SECRET',
    };
    const proposed = {
      fullNameEn: 'Sokha Chan',
      bankCode: 'ACLEDA',
      bankAccount: '000999888',
      nationalId: '010203040',
      compensation: { baseSalary: 820, opening6mWageHistory: [650, 820] },
      botToken: '999999:NEW_SECRET',
    };
    const diff = [
      { field: 'fullNameEn', before: 'Sokha Chan', after: 'Sokha Chan' },
      { field: 'bankAccount', before: '000123456', after: '000999888' },
      { field: 'compensation.baseSalary', before: 650, after: 820 },
    ];

    const result = redactSensitivePayload({
      actionIdOrNode: 'core-hr.contracts.salary.update',
      before,
      proposed,
      diff,
    });

    // Inputs untouched (purity)
    expect(before.bankAccount).toBe('000123456');
    expect(proposed.compensation.baseSalary).toBe(820);

    // Safe copies strictly redacted
    expect(result.hasRedactedFields).toBe(true);
    expect(result.safeBefore?.fullNameEn).toBe('Sokha Chan');
    expect(result.safeBefore?.bankAccount).toBe(REDACTED_SENSITIVE_MARKER);
    expect(result.safeProposed?.bankAccount).toBe(REDACTED_SENSITIVE_MARKER);
    expect(result.safeProposed?.botToken).toBe(REDACTED_SENSITIVE_MARKER);
    expect(
      (result.safeProposed?.compensation as Record<string, unknown>).baseSalary,
    ).toBe(REDACTED_SENSITIVE_MARKER);
    expect(result.sensitiveBag?.proposed['bankAccount']).toBe('000999888');
    expect(result.sensitiveBag?.proposed['compensation.baseSalary']).toBe(820);

    // Telegram sanitizer drops all sensitive keys completely
    const tgSafe = sanitizeTelegramApprovalSummary(
      proposed,
      'core-hr.contracts.salary.update',
    );
    expect(tgSafe.fullNameEn).toBe('Sokha Chan');
    expect('bankAccount' in tgSafe).toBe(false);
    expect('botToken' in tgSafe).toBe(false);
    expect(
      'baseSalary' in (tgSafe.compensation as Record<string, unknown>),
    ).toBe(false);

    // ADM-15 PII tier rehydration: Branch Manager (basic only) sees redacted values
    const basicDiff = rehydrateReviewDiff(
      result.safeDiff,
      result.sensitiveBag,
      { hasIdentityBankingPii: false, hasCompensationPayrollPii: false },
      'core-hr.contracts.salary.update',
    );
    expect(basicDiff[1]?.after).toBe(REDACTED_SENSITIVE_MARKER);
    expect(basicDiff[1]?.redacted).toBe(true);
    expect(basicDiff[2]?.after).toBe(REDACTED_SENSITIVE_MARKER);
    expect(basicDiff[2]?.redacted).toBe(true);

    // Identity-only reviewer sees bankAccount, NOT baseSalary
    const identityOnlyDiff = rehydrateReviewDiff(
      result.safeDiff,
      result.sensitiveBag,
      { hasIdentityBankingPii: true, hasCompensationPayrollPii: false },
      'core-hr.contracts.salary.update',
    );
    expect(identityOnlyDiff[1]?.after).toBe('000999888');
    expect(identityOnlyDiff[1]?.redacted).toBe(false);
    expect(identityOnlyDiff[2]?.after).toBe(REDACTED_SENSITIVE_MARKER);
    expect(identityOnlyDiff[2]?.redacted).toBe(true);

    // Full Owner / Payroll reviewer sees both
    const fullDiff = rehydrateReviewDiff(
      result.safeDiff,
      result.sensitiveBag,
      { hasIdentityBankingPii: true, hasCompensationPayrollPii: true },
      'core-hr.contracts.salary.update',
    );
    expect(fullDiff[1]?.after).toBe('000999888');
    expect(fullDiff[2]?.after).toBe(820);
    expect(
      canClearanceDecryptPiiTier('BASIC_DIRECTORY', {
        hasIdentityBankingPii: false,
        hasCompensationPayrollPii: false,
      }),
    ).toBe(true);
  });
});
