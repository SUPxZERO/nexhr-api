import { BadRequestException, ConflictException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import type {
  ContractWithPriorTenureRecord,
  ICoreHrRepository,
} from '../../data-access/interfaces/core-hr.repository.interface';
import {
  BiTemporalContractFdcService,
  FDC_ALERT_THRESHOLDS_DAYS,
  FDC_MAX_CUMULATIVE_MONTHS,
  FDC_WARN_90D_MONTHS,
  PROBATION_APPRAISAL_LEAD_DAYS,
  PROBATION_MONTHS,
  computeTotalCumulativeFdcMonths,
  resolveFdcPolicyLimits,
} from './bitemporal-contract-fdc.service';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const EMP_ID = '44444444-4444-4444-8444-444444444441';
const CONTRACT_ID = '77777777-7777-4777-8777-777777777771';

function createTestEncryption(): FieldEncryptionService {
  return new FieldEncryptionService({
    piiKey: Buffer.alloc(32, 7).toString('base64'),
    telegramKey: Buffer.alloc(32, 9).toString('base64'),
  });
}

function makeContract(
  overrides: Partial<ContractWithPriorTenureRecord>,
  enc: FieldEncryptionService,
): ContractWithPriorTenureRecord {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    contractId: CONTRACT_ID,
    tenantId: TENANT_ID,
    employeeId: EMP_ID,
    contractType: 'FDC',
    payBasis: 'MONTHLY_FIXED',
    baseSalaryEnc: enc.encrypt('450.00'),
    salaryCurrency: 'USD',
    validFrom: new Date('2026-01-01T00:00:00.000Z'),
    validTo: new Date('2026-06-30T00:00:00.000Z'),
    systemValidFrom: now,
    supersedesContractId: null,
    version: 1,
    cumulativeFdcMonths: 6,
    priorCumulativeFdcMonths: 0,
    priorFdcStartDate: null,
    priorFdcGrossWagesTotal: 0,
    probationMonths: 3,
    tacitUdcConversionPending: false,
    status: 'RUNNING',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildService() {
  const enc = createTestEncryption();
  const repository = {
    findContractsWithPriorTenure: vi.fn().mockResolvedValue([]),
    findContractById: vi.fn().mockResolvedValue(null),
    createContract: vi.fn(),
    updateContract: vi.fn(),
  } as unknown as ICoreHrRepository;

  const service = new BiTemporalContractFdcService(repository, enc);
  return { service, repository, enc };
}

describe('BiTemporalContractFdcService — Wave 3 security & precision hardening', () => {
  it('enforces Cambodian Labor Law Art. 67/68 statutory constants', () => {
    expect(FDC_MAX_CUMULATIVE_MONTHS).toBe(24);
    expect(FDC_WARN_90D_MONTHS).toBe(21);
    expect(FDC_ALERT_THRESHOLDS_DAYS).toEqual([90, 60, 30, 15]);
    expect(PROBATION_MONTHS).toEqual({ MANUAL: 1, SKILLED: 2, SPECIALIZED: 3 });
    expect(PROBATION_APPRAISAL_LEAD_DAYS).toBe(14);
  });

  it('rejects negative, NaN, Infinity, non-numeric, oversized, and over-precision baseSalary', async () => {
    const { service } = buildService();
    const badSalaries = [
      '-500.00',
      'NaN',
      'Infinity',
      'abc',
      '1e10',
      '+450',
      '450.12345',
      '1000000000000.00',
      '',
      '   ',
    ];

    for (const salary of badSalaries) {
      await expect(
        service.createContract({
          tenantId: TENANT_ID,
          employeeId: EMP_ID,
          contractType: 'UDC',
          payBasis: 'MONTHLY_FIXED',
          baseSalary: salary,
          validFrom: new Date('2026-01-01T00:00:00.000Z'),
        }),
      ).rejects.toThrow(BadRequestException);
    }
  });

  it('validates already-encrypted ciphertext payload on write', async () => {
    const { service, enc } = buildService();
    const poisonedCiphertext = enc.encrypt('-999.00');
    await expect(
      service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'UDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: poisonedCiphertext,
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects negative, NaN, or Infinity priorCumulativeFdcMonths and priorFdcGrossWagesTotal', async () => {
    const { service } = buildService();

    await expect(
      service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'FDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: '450.00',
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: new Date('2026-12-31T00:00:00.000Z'),
        priorCumulativeFdcMonths: -12,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'FDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: '450.00',
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: new Date('2026-12-31T00:00:00.000Z'),
        priorCumulativeFdcMonths: Number.NaN,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'FDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: '450.00',
        validFrom: new Date('2026-01-01T00:00:00.000Z'),
        validTo: new Date('2026-12-31T00:00:00.000Z'),
        priorFdcGrossWagesTotal: -10,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects statutory override snapshots lacking snapshotId, wrong moduleKey, blank overrideReason, or out-of-range cap', () => {
    expect(
      resolveFdcPolicyLimits({
        moduleKey: 'CORE_HR',
        isStatutoryOverride: true,
        rulePayload: { maxCumulativeFdcMonths: 36 },
      }).maxAllowedMonths,
    ).toBe(24);

    expect(
      resolveFdcPolicyLimits({
        snapshotId: 'snap-wrong-mod',
        moduleKey: 'PAYROLL',
        isStatutoryOverride: true,
        rulePayload: { maxCumulativeFdcMonths: 36 },
      }).maxAllowedMonths,
    ).toBe(24);

    expect(
      resolveFdcPolicyLimits({
        snapshotId: 'snap-blank-reason',
        moduleKey: 'CORE_HR',
        isStatutoryOverride: true,
        overrideReason: '   ',
        rulePayload: { maxCumulativeFdcMonths: 36 },
      }).maxAllowedMonths,
    ).toBe(24);

    expect(
      resolveFdcPolicyLimits({
        snapshotId: 'snap-huge',
        moduleKey: 'CORE_HR',
        isStatutoryOverride: true,
        overrideReason: 'Board resolution #123',
        rulePayload: { maxCumulativeFdcMonths: 999 },
      }).maxAllowedMonths,
    ).toBe(24);

    const valid = resolveFdcPolicyLimits({
      snapshotId: 'snap-ok',
      moduleKey: 'CORE_HR',
      isStatutoryOverride: true,
      overrideReason: 'Special economic zone authorization',
      rulePayload: { maxCumulativeFdcMonths: 36, warnMonths: 33 },
    });
    expect(valid.maxAllowedMonths).toBe(36);
    expect(valid.warnMonths).toBe(33);
    expect(valid.isStatutoryOverride).toBe(true);
    expect(valid.overrideReason).toBe('Special economic zone authorization');
  });

  it('avoids floating point drift when summing fractional FDC durations', () => {
    expect(
      computeTotalCumulativeFdcMonths([
        {
          contractType: 'FDC',
          status: 'RUNNING',
          cumulativeFdcMonths: 0.1,
          priorCumulativeFdcMonths: 0,
        },
        {
          contractType: 'FDC',
          status: 'RUNNING',
          cumulativeFdcMonths: 0.2,
          priorCumulativeFdcMonths: 0,
        },
      ]),
    ).toBe(0.3);
  });

  it('rejects overlapping RUNNING contracts and missing FDC validTo', async () => {
    const { service, repository, enc } = buildService();
    vi.mocked(repository.findContractsWithPriorTenure).mockResolvedValue([
      makeContract({}, enc),
    ]);

    await expect(
      service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'FDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: '450.00',
        validFrom: new Date('2026-06-01T00:00:00.000Z'),
        validTo: new Date('2026-09-30T00:00:00.000Z'),
      }),
    ).rejects.toThrow(ConflictException);

    await expect(
      service.createContract({
        tenantId: TENANT_ID,
        employeeId: EMP_ID,
        contractType: 'FDC',
        payBasis: 'MONTHLY_FIXED',
        baseSalary: '450.00',
        validFrom: new Date('2026-07-01T00:00:00.000Z'),
        validTo: null,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
