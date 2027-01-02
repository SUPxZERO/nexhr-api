import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { authenticator } from 'otplib';
import { describe, expect, it, vi } from 'vitest';
import { REQUIRE_PERMISSION_KEY } from '../../common/decorators';
import {
  ACTION_KEY_META,
  ACTION_SCOPE_META,
} from '../../common/decorators/action.decorator';
import { FieldEncryptionService } from '../../core/crypto/field-encryption.service';
import type { TenantPrismaService } from '../../core/prisma/tenant-prisma.service';
import { RulePipelineRunner } from '../../core/rule-engine/rule-pipeline.runner';
import { PayrollComplianceController } from './api/payroll-compliance.controller';
import type {
  IPayrollRepository,
  PayrollCycleSummary,
} from './data-access/interfaces/payroll.repository.interface';
import { PrismaPayrollRepository } from './data-access/prisma/prisma-payroll.repository';
import { PayrollComplianceService } from './services/payroll-compliance.service';
import { CambodianStatutoryEnginesService } from './services/sub-modules/cambodian-statutory-engines.service';
import { PayrollCycleTwoPhaseCommitService } from './services/sub-modules/payroll-cycle-two-phase-commit.service';
import { PayslipPdfDeliveryService } from './services/sub-modules/payslip-pdf-delivery.service';
import { StatutoryBankKhqrExportsService } from './services/sub-modules/statutory-bank-khqr-exports.service';
import { StatutoryInheritanceFormulaService } from './services/sub-modules/statutory-inheritance-formula.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const CYCLE_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ID = '33333333-3333-4333-8333-333333333333';
const OTHER_APPROVER_ID = '44444444-4444-4444-8444-444444444444';
const TEST_PII_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TEST_TG_KEY =
  'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';

function makeCycle(overrides?: Partial<PayrollCycleSummary>): PayrollCycleSummary {
  return {
    cycleId: CYCLE_ID,
    tenantId: TENANT_ID,
    branchId: null,
    payGroupId: null,
    snapshotId: '55555555-5555-4555-8555-555555555555',
    periodMonth: '2026-12',
    cycleCode: 'MAIN',
    cycleType: 'MONTHLY',
    payCycleDays: 30,
    serviceStartDate: new Date('2026-12-01T00:00:00Z'),
    serviceEndDate: new Date('2026-12-31T00:00:00Z'),
    nbcUsdKhrRate: '4050.00',
    cycleStatus: 'CALCULATED',
    totalDisbursement: '2000000',
    preparerId: OWNER_ID,
    approverId: null,
    soloOwnerOverride: false,
    glExportBatchId: null,
    lockedAt: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

function createMockRepo(
  overrides?: Partial<IPayrollRepository>,
): IPayrollRepository {
  return {
    findStatutorySnapshot: vi.fn().mockResolvedValue(null),
    findSnapshotById: vi.fn().mockResolvedValue(null),
    loadPayrollFacts: vi.fn().mockResolvedValue([]),
    savePayrollRunAndTraces: vi.fn(),
    upsertFinalSettlementPayslip: vi.fn(),
    findPreviousCycleTotals: vi.fn().mockResolvedValue(null),
    recordBankExportArtifact: vi.fn(),
    findEmployeeDisbursementAccounts: vi.fn().mockResolvedValue(new Map()),
    findGlAccountMappings: vi.fn().mockResolvedValue([]),
    listPayGroups: vi.fn().mockResolvedValue([]),
    createPayGroup: vi.fn(),
    listComponents: vi.fn().mockResolvedValue([]),
    createComponent: vi.fn(),
    listCycles: vi.fn().mockResolvedValue([]),
    findCycleById: vi.fn().mockResolvedValue(makeCycle()),
    createCycle: vi.fn(),
    approveCycleAndAudit: vi.fn().mockResolvedValue({
      cycleId: CYCLE_ID,
      cycleStatus: 'LOCKED' as const,
      approverId: OWNER_ID,
      lockedAt: new Date('2026-12-30T00:00:00Z'),
      auditId: '99999999-9999-4999-8999-999999999999',
    }),
    markCyclePaidAndAudit: vi.fn(),
    listPayslipsForCycle: vi.fn().mockResolvedValue([
      {
        payslipId: `${CYCLE_ID}:1`,
        cycleId: CYCLE_ID,
        payslipSeq: 1,
        tenantId: TENANT_ID,
        companyNameEn: 'JL Enterprise',
        companyNameKh: 'សិប្បកម្ម ជេអិល',
        employeeId: '66666666-6666-4666-8666-666666666666',
        employeeUserId: '77777777-7777-4777-8777-777777777777',
        employeeCode: 'JL-001',
        fullNameEn: 'Sok Dara',
        fullNameKh: 'សុខ ដារ៉ា',
        departmentName: 'Production',
        positionTitle: 'Operator',
        contractType: 'UDC',
        nssfId: null,
        bankCode: 'ABA',
        bankAccountMasked: '****0001',
        periodMonth: '2026-12',
        nbcUsdKhrRate: '4050.00',
        currency: 'KHR',
        grossPayKhr: '2000000',
        nssfContributions: {},
        gdtTosTax: '0',
        fbtEmployerTax: '0',
        seniorityIndemnity: '0',
        fdcSeverance: '0',
        loanDeduction: '0',
        advanceDeduction: '0',
        netPay: '2000000',
        netPayRoundedKhr: '2000000',
        snapshotSetHash: 'a'.repeat(64),
        status: 'CALCULATED',
        pdfObjectKey: null,
        isReversed: false,
        createdAt: new Date('2026-12-01T00:00:00Z'),
        lineItems: [],
      },
    ]),
    listPayslipsForUser: vi.fn().mockResolvedValue([]),
    findPayslipDetail: vi.fn().mockResolvedValue(null),
    findPayslipTrace: vi.fn().mockResolvedValue(null),
    updatePayslipPdfKey: vi.fn().mockResolvedValue(undefined),
    resolveActorEmployeeScope: vi.fn().mockResolvedValue(null),
    getSoloOwnerOverrideEligibility: vi.fn().mockResolvedValue(null),
    recordWormAuditLog: vi.fn().mockResolvedValue({ auditId: 'worm-1' }),
    findCycleExportAggregates: vi.fn().mockResolvedValue(new Map()),
    ...overrides,
  };
}

function buildService(
  repo: IPayrollRepository,
  encryption: FieldEncryptionService,
): PayrollComplianceService {
  return new PayrollComplianceService(
    repo,
    new StatutoryInheritanceFormulaService(),
    new CambodianStatutoryEnginesService(),
    new PayrollCycleTwoPhaseCommitService(),
    new PayslipPdfDeliveryService(),
    new StatutoryBankKhqrExportsService(),
    encryption,
    new RulePipelineRunner() as never,
  );
}

describe('PayrollCompliance Phase 1B Hardening (ADM-15 Sensitive & Solo-Owner Override)', () => {
  it('enforces ADM-15 Sensitive metadata and canonical @Action keys on calculate, approve, and mark-paid routes', () => {
    const proto = PayrollComplianceController.prototype;

    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.calculateCycle),
    ).toEqual({
      target: 'payroll:cycles:calculate',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.calculateCycle)).toBe(
      'payroll.cycles.calculate',
    );

    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.createCycle),
    ).toEqual({
      target: 'payroll:cycles:calculate',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.previewCalculation),
    ).toEqual({
      target: 'payroll:cycles:calculate',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });

    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.approveCycle),
    ).toEqual({
      target: 'payroll:cycles:approve',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.approveCycle)).toBe(
      'payroll.cycles.lock',
    );

    expect(
      Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.markCyclePaid),
    ).toEqual({
      target: 'payroll:cycles:approve',
      scope: 'TENANT',
      sensitivity: 'Sensitive',
    });
    expect(Reflect.getMetadata(ACTION_KEY_META, proto.markCyclePaid)).toBe(
      'payroll.cycles.mark-paid',
    );
    expect(Reflect.getMetadata(ACTION_SCOPE_META, proto.markCyclePaid)).toBe(
      'TENANT',
    );
  });

  it('allows Solo-Owner override ONLY for sole active system OWNER with verified Step-Up MFA and non-empty reason, and blocks replay/ineligible attempts', async () => {
    const encryption = new FieldEncryptionService({
      piiKey: TEST_PII_KEY,
      telegramKey: TEST_TG_KEY,
    });
    const totpSecret = authenticator.generateSecret();
    const totpSecretEnc = encryption.encrypt(
      totpSecret,
      FieldEncryptionService.formatAad(
        OWNER_ID,
        'user_accounts',
        'totp_secret_enc',
      ),
    );
    const validTotpCode = authenticator.generate(totpSecret);

    const recordWormAuditLog = vi.fn().mockResolvedValue({ auditId: 'worm-sod' });
    const approveCycleAndAudit = vi.fn().mockResolvedValue({
      cycleId: CYCLE_ID,
      cycleStatus: 'LOCKED' as const,
      approverId: OWNER_ID,
      lockedAt: new Date('2026-12-30T00:00:00Z'),
      auditId: '99999999-9999-4999-8999-999999999999',
    });
    const getSoloOwnerOverrideEligibility = vi.fn();

    const repo = createMockRepo({
      recordWormAuditLog,
      approveCycleAndAudit,
      getSoloOwnerOverrideEligibility,
    });
    const service = buildService(repo, encryption);

    // 1. Missing overrideReason -> 400 BadRequestException
    await expect(
      service.approveCycle(TENANT_ID, CYCLE_ID, OWNER_ID, [], {
        soloOwnerOverride: true,
        overrideReason: '   ',
        stepUpMfaCode: validTotpCode,
      }),
    ).rejects.toThrow(BadRequestException);

    // 2. Multi-owner tenant (activeOwnerCount = 2) -> 403 + WORM denial
    getSoloOwnerOverrideEligibility.mockResolvedValueOnce({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 2,
      mfaEnabled: true,
      totpSecretEnc,
    });
    await expect(
      service.approveCycle(TENANT_ID, CYCLE_ID, OWNER_ID, [], {
        soloOwnerOverride: true,
        overrideReason: 'Urgent payroll run',
        stepUpMfaCode: validTotpCode,
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(recordWormAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'PAYROLL_CYCLE_APPROVE_SOD_DENIED',
        actorUserId: OWNER_ID,
      }),
    );

    // 3. Non-system-default OWNER -> 403
    getSoloOwnerOverrideEligibility.mockResolvedValueOnce({
      isActiveSystemDefaultOwner: false,
      activeOwnerCount: 1,
      mfaEnabled: true,
      totpSecretEnc,
    });
    await expect(
      service.approveCycle(TENANT_ID, CYCLE_ID, OWNER_ID, [], {
        soloOwnerOverride: true,
        overrideReason: 'Custom role attempt',
        stepUpMfaCode: validTotpCode,
      }),
    ).rejects.toThrow(ForbiddenException);

    // 4. Invalid / missing Step-Up MFA code -> 403
    getSoloOwnerOverrideEligibility.mockResolvedValueOnce({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 1,
      mfaEnabled: true,
      totpSecretEnc,
    });
    await expect(
      service.approveCycle(TENANT_ID, CYCLE_ID, OWNER_ID, [], {
        soloOwnerOverride: true,
        overrideReason: 'Single owner run',
        stepUpMfaCode: '000000',
      }),
    ).rejects.toThrow(ForbiddenException);

    // 5. Sole active system OWNER + MFA enabled + valid TOTP + non-empty reason -> SUCCEEDS
    getSoloOwnerOverrideEligibility.mockResolvedValueOnce({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 1,
      mfaEnabled: true,
      totpSecretEnc,
    });
    const res = await service.approveCycle(TENANT_ID, CYCLE_ID, OWNER_ID, [], {
      soloOwnerOverride: true,
      overrideReason: 'Single-owner SME monthly payroll lock',
      stepUpMfaCode: validTotpCode,
    });
    expect(res.status).toBe('LOCKED');
    expect(res.soloOwnerOverride).toBe(true);
    expect(approveCycleAndAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        cycleId: CYCLE_ID,
        approverId: OWNER_ID,
        soloOwnerOverride: true,
        overrideReason: 'Single-owner SME monthly payroll lock',
      }),
    );

    // 6. Replaying the same TOTP code is blocked
    getSoloOwnerOverrideEligibility.mockResolvedValueOnce({
      isActiveSystemDefaultOwner: true,
      activeOwnerCount: 1,
      mfaEnabled: true,
      totpSecretEnc,
    });
    await expect(
      service.approveCycle(TENANT_ID, CYCLE_ID, OWNER_ID, [], {
        soloOwnerOverride: true,
        overrideReason: 'Replayed code attempt',
        stepUpMfaCode: validTotpCode,
      }),
    ).rejects.toThrow(ForbiddenException);

    // 7. Distinct approver still works via standard Four-Eyes without soloOwnerOverride
    approveCycleAndAudit.mockResolvedValueOnce({
      cycleId: CYCLE_ID,
      cycleStatus: 'LOCKED' as const,
      approverId: OTHER_APPROVER_ID,
      lockedAt: new Date('2026-12-30T00:00:00Z'),
      auditId: '88888888-8888-4888-8888-888888888888',
    });
    const normalRes = await service.approveCycle(
      TENANT_ID,
      CYCLE_ID,
      OTHER_APPROVER_ID,
      [],
    );
    expect(normalRes.approverId).toBe(OTHER_APPROVER_ID);
    expect(normalRes.soloOwnerOverride).toBeUndefined();
  });

  it('persists soloOwnerOverride=true and writes SOLO_OWNER_OVERRIDE WORM log inside PrismaPayrollRepository.approveCycleAndAudit while rejecting >1 owners', async () => {
    const encryption = new FieldEncryptionService({
      piiKey: TEST_PII_KEY,
      telegramKey: TEST_TG_KEY,
    });
    const wormWrites: Array<Record<string, unknown>> = [];
    let ownerCountToReturn = 1;

    const mockTx = {
      $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join('?');
        if (sql.includes('FROM payroll_cycles') && sql.includes('FOR UPDATE')) {
          return [
            {
              cycle_id: CYCLE_ID,
              cycle_status: 'CALCULATED',
              preparer_id: OWNER_ID,
            },
          ];
        }
        return [
          {
            is_active_system_default_owner: true,
            active_owner_count: ownerCountToReturn,
            mfa_enabled: true,
            totp_secret_enc: 'v2:enc',
          },
        ];
      }),
      payrollCycle: {
        update: vi.fn().mockResolvedValue({}),
      },
      payslip: {
        updateMany: vi.fn().mockResolvedValue({ count: 3 }),
      },
      wormAuditLog: {
        create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
          wormWrites.push(data);
          return { auditId: `audit-${wormWrites.length}` };
        }),
      },
    };

    const tenantPrisma = {
      runInTenantTransaction: vi.fn(
        async (cb: (tx: unknown) => Promise<unknown>) => cb(mockTx),
      ),
    } as unknown as TenantPrismaService;

    const repo = new PrismaPayrollRepository(tenantPrisma, encryption);

    // 1. Rejects inside locked tx if tenant has >1 active OWNER
    ownerCountToReturn = 2;
    await expect(
      repo.approveCycleAndAudit({
        tenantId: TENANT_ID,
        cycleId: CYCLE_ID,
        approverId: OWNER_ID,
        preparerId: OWNER_ID,
        summaryEn: 'Override attempt',
        soloOwnerOverride: true,
        overrideReason: 'Should fail with 2 owners',
      }),
    ).rejects.toThrow(ForbiddenException);
    expect(mockTx.payrollCycle.update).not.toHaveBeenCalled();

    // 2. Succeeds when active_owner_count === 1, sets soloOwnerOverride=true & logs SOLO_OWNER_OVERRIDE WORM
    ownerCountToReturn = 1;
    const res = await repo.approveCycleAndAudit({
      tenantId: TENANT_ID,
      cycleId: CYCLE_ID,
      approverId: OWNER_ID,
      preparerId: OWNER_ID,
      summaryEn: 'Solo owner approved',
      soloOwnerOverride: true,
      overrideReason: 'Sole SME owner sign-off',
    });
    expect(res.cycleStatus).toBe('LOCKED');
    expect(mockTx.payrollCycle.update).toHaveBeenCalledWith({
      where: { cycleId: CYCLE_ID, tenantId: TENANT_ID },
      data: expect.objectContaining({
        cycleStatus: 'LOCKED',
        approverId: OWNER_ID,
        soloOwnerOverride: true,
      }),
    });
    expect(wormWrites.map((w) => w.action)).toEqual([
      'PAYROLL_CYCLE_APPROVED_LOCKED',
      'SOLO_OWNER_OVERRIDE',
    ]);
  });
});
