import { Inject, Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  PAYROLL_REPOSITORY,
  type IPayrollRepository,
  type PayslipPersistRecord,
  type RuleTracePersistRecord,
} from '../data-access/interfaces/payroll.repository.interface';
import {
  GDT_DEPENDENT_RELIEF_KHR,
  GDT_FBT_EMPLOYER_RATE,
  GDT_NON_RESIDENT_TOS_RATE,
  GDT_TOS_BRACKETS_KHR,
  NET_PAY_ROUNDING_KHR,
  NSSF_HEALTH_EMPLOYER_CAP_KHR,
  NSSF_HEALTH_EMPLOYER_RATE,
  NSSF_PENSION_EMPLOYEE_RATE,
  NSSF_PENSION_EMPLOYER_RATE,
  NSSF_PENSION_MAX_KHR,
  NSSF_PENSION_MIN_KHR,
  NSSF_RISK_EMPLOYER_RATE,
  NSSF_RISK_HEALTH_MAX_KHR,
  NSSF_RISK_HEALTH_MIN_KHR,
  PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR,
  PRAKAS_443_WORKING_DAYS_DIVISOR,
  FDC_SEVERANCE_RATE,
} from './constants/cambodian-statutory.constants';
import {
  CambodianStatutoryEnginesService,
  type EmployeePayrollCalculation,
} from './sub-modules/cambodian-statutory-engines.service';
import { StatutoryInheritanceFormulaService } from './sub-modules/statutory-inheritance-formula.service';
import {
  PayrollCycleTwoPhaseCommitService,
  type CycleVarianceReport,
} from './sub-modules/payroll-cycle-two-phase-commit.service';
import { PayslipPdfDeliveryService } from './sub-modules/payslip-pdf-delivery.service';
import {
  StatutoryBankKhqrExportsService,
  type SupportedBankCode,
} from './sub-modules/statutory-bank-khqr-exports.service';

export interface CalculateCycleInput {
  tenantId: string;
  cycleId: string;
  periodMonth: string;
  cycleCode: string;
  nbcUsdKhrRate: string;
  preparerId: string;
  isSeniorityPayoutMonth?: boolean;
  isFdcFinalSettlement?: boolean;
}

export interface CalculateCycleResult {
  cycleId: string;
  periodMonth: string;
  snapshotVersionTag: string;
  processedEmployees: number;
  totalDisbursementKhr: string;
  variance: CycleVarianceReport;
  sampleCalculations: Array<{
    employeeId: string;
    explain: EmployeePayrollCalculation['explain'];
  }>;
}

export interface StatutoryPreviewInput {
  baseSalaryKhr: string;
  allowancesKhr?: string;
  overtimePayKhr?: string;
  bonusKhr?: string;
  fringeBenefitAmountKhr?: string;
  dependentsCount?: number;
  residencyStatus?: 'RESIDENT' | 'NON_RESIDENT';
  contractType?: 'UDC' | 'FDC';
  enableSalaryTax?: boolean;
  enableSeniority?: boolean;
  workedDaysInSemester?: number;
  opening6mWageHistoryKhr?: string[];
  isSeniorityPayoutMonth?: boolean;
  priorFdcGrossWagesTotalKhr?: string;
  currentFdcGrossWagesTotalKhr?: string;
  isFdcFinalSettlement?: boolean;
  loanDeductionKhr?: string;
  advanceDeductionKhr?: string;
}

@Injectable()
export class PayrollComplianceService {
  constructor(
    @Inject(PAYROLL_REPOSITORY)
    private readonly payrollRepo: IPayrollRepository,
    private readonly inheritanceService: StatutoryInheritanceFormulaService,
    private readonly statutoryEngine: CambodianStatutoryEnginesService,
    private readonly cycleCommitService: PayrollCycleTwoPhaseCommitService,
    private readonly payslipDeliveryService: PayslipPdfDeliveryService,
    private readonly exportsService: StatutoryBankKhqrExportsService,
  ) {}

  getStatutoryParameters(): Record<string, unknown> {
    return {
      precisionEngine: 'decimal.js (ROUND_HALF_EVEN)',
      nssf: {
        riskHealthClampKhr: [
          NSSF_RISK_HEALTH_MIN_KHR.toFixed(0),
          NSSF_RISK_HEALTH_MAX_KHR.toFixed(0),
        ],
        riskEmployerRate: NSSF_RISK_EMPLOYER_RATE.toFixed(3),
        healthEmployerRate: NSSF_HEALTH_EMPLOYER_RATE.toFixed(3),
        healthEmployerCapKhr: NSSF_HEALTH_EMPLOYER_CAP_KHR.toFixed(0),
        pensionClampKhr: [
          NSSF_PENSION_MIN_KHR.toFixed(0),
          NSSF_PENSION_MAX_KHR.toFixed(0),
        ],
        pensionEmployeeRate: NSSF_PENSION_EMPLOYEE_RATE.toFixed(3),
        pensionEmployerRate: NSSF_PENSION_EMPLOYER_RATE.toFixed(3),
      },
      prakas443: {
        workingDaysDivisor: PRAKAS_443_WORKING_DAYS_DIVISOR.toFixed(0),
        annualExemptionCapKhr: PRAKAS_443_ANNUAL_EXEMPTION_CAP_KHR.toFixed(0),
      },
      fdc: {
        severanceRate: FDC_SEVERANCE_RATE.toFixed(2),
      },
      gdtTos: {
        dependentReliefKhr: GDT_DEPENDENT_RELIEF_KHR.toFixed(0),
        nonResidentRate: GDT_NON_RESIDENT_TOS_RATE.toFixed(2),
        fbtEmployerRate: GDT_FBT_EMPLOYER_RATE.toFixed(2),
        bracketsKhr: GDT_TOS_BRACKETS_KHR.map((b) => ({
          minInclusiveKhr: b.minInclusiveKhr.toFixed(0),
          maxInclusiveKhr: b.maxInclusiveKhr?.toFixed(0) ?? null,
          rate: b.rate.toFixed(2),
          deductionKhr: b.deductionKhr.toFixed(0),
        })),
      },
      netRoundingKhr: NET_PAY_ROUNDING_KHR.toFixed(0),
    };
  }

  previewCalculation(input: StatutoryPreviewInput): EmployeePayrollCalculation['explain'] {
    const policy = this.inheritanceService.resolveEffectivePolicy(null, 'THESIS-BENCH-V1', false);
    const result = this.statutoryEngine.computeEmployeePayroll(
      {
        employeeId: 'preview',
        contractType: input.contractType ?? 'UDC',
        residencyStatus: input.residencyStatus ?? 'RESIDENT',
        dependentsCount: input.dependentsCount ?? 0,
        enableSalaryTax: input.enableSalaryTax ?? true,
        enableSeniority: input.enableSeniority ?? true,
        baseSalaryKhr: new Decimal(input.baseSalaryKhr || '0'),
        allowancesKhr: new Decimal(input.allowancesKhr ?? '0'),
        overtimePayKhr: new Decimal(input.overtimePayKhr ?? '0'),
        bonusKhr: new Decimal(input.bonusKhr ?? '0'),
        fringeBenefitAmountKhr: new Decimal(input.fringeBenefitAmountKhr ?? '0'),
        loanDeductionKhr: new Decimal(input.loanDeductionKhr ?? '0'),
        advanceDeductionKhr: new Decimal(input.advanceDeductionKhr ?? '0'),
        workedDaysInSemester: input.workedDaysInSemester ?? 0,
        opening6mWageHistoryKhr: (input.opening6mWageHistoryKhr ?? []).map((w) => new Decimal(w)),
        priorFdcGrossWagesTotalKhr: new Decimal(input.priorFdcGrossWagesTotalKhr ?? '0'),
        currentFdcGrossWagesTotalKhr: new Decimal(input.currentFdcGrossWagesTotalKhr ?? '0'),
        isSeniorityPayoutMonth: input.isSeniorityPayoutMonth ?? false,
        isFdcFinalSettlement: input.isFdcFinalSettlement ?? false,
      },
      policy,
    );
    return result.explain;
  }

  async calculateCycle(input: CalculateCycleInput): Promise<CalculateCycleResult> {
    const snapshot = await this.payrollRepo.findStatutorySnapshot(input.tenantId);
    const policy = this.inheritanceService.resolveEffectivePolicy(
      snapshot?.snapshotId ?? null,
      snapshot?.versionTag ?? 'THESIS-BENCH-V1',
      snapshot?.isStatutoryOverride ?? false,
      snapshot?.rulePayload,
    );

    const facts = await this.payrollRepo.loadPayrollFacts(
      input.tenantId,
      input.cycleId,
      input.periodMonth,
    );
    const fxRate = new Decimal(input.nbcUsdKhrRate || '4100');

    let totalDisbursementKhr = new Decimal('0');
    const payslips: PayslipPersistRecord[] = [];
    const traces: RuleTracePersistRecord[] = [];
    const sampleCalculations: CalculateCycleResult['sampleCalculations'] = [];

    for (let i = 0; i < facts.length; i += 1) {
      const fact = facts[i];
      const baseSalaryKhr =
        fact.salaryCurrency === 'USD'
          ? new Decimal(fact.baseSalaryAmount || '0').mul(fxRate)
          : new Decimal(fact.baseSalaryAmount || '0');

      const calc = this.statutoryEngine.computeEmployeePayroll(
        {
          employeeId: fact.employeeId,
          contractType: fact.contractType,
          residencyStatus: fact.residencyStatus,
          dependentsCount: fact.dependentsCount,
          enableSalaryTax: fact.enableSalaryTax,
          enableSeniority: fact.enableSeniority,
          baseSalaryKhr,
          allowancesKhr: new Decimal(fact.allowancesKhr || '0'),
          overtimePayKhr: new Decimal(fact.overtimePayKhr || '0'),
          bonusKhr: new Decimal(fact.bonusKhr || '0'),
          fringeBenefitAmountKhr: new Decimal(fact.fringeBenefitAmountKhr || '0'),
          loanDeductionKhr: new Decimal(fact.loanDeductionKhr || '0'),
          advanceDeductionKhr: new Decimal(fact.advanceDeductionKhr || '0'),
          workedDaysInSemester: fact.workedDaysInSemester,
          opening6mWageHistoryKhr: fact.opening6mWageHistoryKhr.map((w) => new Decimal(w)),
          priorFdcGrossWagesTotalKhr: new Decimal(fact.priorFdcGrossWagesTotalKhr || '0'),
          currentFdcGrossWagesTotalKhr: new Decimal(fact.currentFdcGrossWagesTotalKhr || '0'),
          isSeniorityPayoutMonth: input.isSeniorityPayoutMonth ?? false,
          isFdcFinalSettlement: input.isFdcFinalSettlement ?? false,
        },
        policy,
      );

      totalDisbursementKhr = totalDisbursementKhr.plus(calc.netPayRoundedKhr);

      payslips.push({
        payslipSeq: i + 1,
        employeeId: fact.employeeId,
        currency: 'KHR',
        grossPayEnc: calc.grossSalaryKhr.toFixed(0),
        nssfContributions: {
          riskHealthBaseKhr: calc.nssf.riskHealthBaseKhr.toFixed(0),
          pensionBaseKhr: calc.nssf.pensionBaseKhr.toFixed(0),
          riskEmployerKhr: calc.nssf.riskEmployerKhr.toFixed(0),
          healthEmployerKhr: calc.nssf.healthEmployerKhr.toFixed(0),
          healthEmployeeKhr: calc.nssf.healthEmployeeKhr.toFixed(0),
          pensionEmployeeKhr: calc.nssf.pensionEmployeeKhr.toFixed(0),
          pensionEmployerKhr: calc.nssf.pensionEmployerKhr.toFixed(0),
        },
        gdtTosTax: calc.gdtTos.taxOnSalaryKhr.toFixed(0),
        fbtEmployerTax: calc.gdtTos.fbtEmployerTaxKhr.toFixed(0),
        seniorityIndemnity: calc.prakas443.grossIndemnityKhr.toFixed(0),
        fdcSeverance: calc.fdcSeveranceKhr.toFixed(0),
        loanDeduction: new Decimal(fact.loanDeductionKhr || '0').toFixed(0),
        advanceDeduction: new Decimal(fact.advanceDeductionKhr || '0').toFixed(0),
        netPay: calc.netPayExactKhr.toFixed(2),
        netPayEnc: calc.netPayRoundedKhr.toFixed(0),
        netPayRoundedKhr: calc.netPayRoundedKhr.toFixed(0),
        snapshotSetHash: snapshot?.frozenHash ?? '0'.repeat(64),
        status: 'CALCULATED',
      });

      if (snapshot) {
        traces.push({
          snapshotId: snapshot.snapshotId,
          traceSeq: i + 1,
          targetRecordId: fact.employeeId,
          factsSummary: {
            contractType: fact.contractType,
            baseSalaryKhr: baseSalaryKhr.toFixed(0),
            dependentsCount: fact.dependentsCount,
          },
          filterVerdict: 'ELIGIBLE',
          rankPosition: i + 1,
          explainJson: calc.explain,
        });
      }

      if (sampleCalculations.length < 10) {
        sampleCalculations.push({ employeeId: fact.employeeId, explain: calc.explain });
      }
    }

    const previousTotals = await this.payrollRepo.findPreviousCycleTotals(
      input.tenantId,
      input.periodMonth,
    );
    const variance = this.cycleCommitService.evaluateVariance(totalDisbursementKhr, previousTotals);

    if (snapshot) {
      await this.payrollRepo.savePayrollRunAndTraces({
        tenantId: input.tenantId,
        cycleId: input.cycleId,
        snapshotId: snapshot.snapshotId,
        periodMonth: input.periodMonth,
        cycleCode: input.cycleCode,
        nbcUsdKhrRate: fxRate.toFixed(2),
        cycleStatus: 'CALCULATED',
        totalDisbursement: totalDisbursementKhr.toFixed(2),
        preparerId: input.preparerId,
        payslips,
        traces,
      });
    }

    return {
      cycleId: input.cycleId,
      periodMonth: input.periodMonth,
      snapshotVersionTag: policy.versionTag,
      processedEmployees: facts.length,
      totalDisbursementKhr: totalDisbursementKhr.toFixed(0),
      variance,
      sampleCalculations,
    };
  }

  queuePayslipPdfs(
    tenantId: string,
    cycleId: string,
    items: Array<{ employeeId: string; payslipSeq: number }>,
  ) {
    return this.payslipDeliveryService.enqueueBatch(tenantId, cycleId, items);
  }

  async exportBankFile(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    bankCode: SupportedBankCode,
    actorUserId: string,
  ) {
    const artifact = this.exportsService.buildBankCsvExport(cycleId, periodMonth, bankCode, []);
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'BANK_CSV',
      bankCode,
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  async exportGlJournal(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
  ) {
    const artifact = this.exportsService.buildGlJournalSummary(cycleId, periodMonth, []);
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'GL_JOURNAL',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  approveCycle(preparerId: string, approverId: string, blockingErrors: string[] = []) {
    this.cycleCommitService.assertZeroBlockingErrors(blockingErrors);
    this.cycleCommitService.assertFourEyesSod(preparerId, approverId);
    this.cycleCommitService.assertValidTransition('RECONCILED', 'APPROVED');
    return { status: 'APPROVED' as const, approverId };
  }
}
