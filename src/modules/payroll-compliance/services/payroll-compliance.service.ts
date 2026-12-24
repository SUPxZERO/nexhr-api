import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { FieldEncryptionService } from '../../../core/crypto/field-encryption.service';
import type { FrozenRuleContext } from '../../../core/rule-engine/rule-engine.interfaces';
import { RulePipelineRunner } from '../../../core/rule-engine/rule-pipeline.runner';
import type { PayslipRenderResult } from '../../../core/typst/typst-payslip.service';
import {
  PAYROLL_REPOSITORY,
  type IPayrollRepository,
  type PayGroupRecord,
  type PayrollComponentRecord,
  type PayrollCycleSummary,
  type PayrollEmployeeFact,
  type PayslipDetailRecord,
  type PayslipLineItemPersistRecord,
  type PayslipPersistRecord,
  type RuleTracePersistRecord,
} from '../data-access/interfaces/payroll.repository.interface';
import {
  FDC_SEVERANCE_RATE,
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
  PRAKAS_443_MID_SEMESTER_MIN_DAYS,
  PRAKAS_443_MIN_TENURE_MONTHS,
  PRAKAS_443_SEMESTER_DAYS_BASE,
  PRAKAS_443_WORKING_DAYS_DIVISOR,
  STATUTORY_DEFAULT_VERSION,
} from './constants/cambodian-statutory.constants';
import {
  CambodianStatutoryEnginesService,
  type EmployeePayrollCalculation,
} from './sub-modules/cambodian-statutory-engines.service';
import {
  StatutoryInheritanceFormulaService,
  type FormulaNode,
  type FormulaValidationResult,
} from './sub-modules/statutory-inheritance-formula.service';
import {
  PayrollCycleTwoPhaseCommitService,
  type CycleVarianceReport,
  type PayrollLifecycleStatus,
} from './sub-modules/payroll-cycle-two-phase-commit.service';
import { PayslipPdfDeliveryService } from './sub-modules/payslip-pdf-delivery.service';
import {
  StatutoryBankKhqrExportsService,
  type ExportLineItem,
  type SupportedBankCode,
} from './sub-modules/statutory-bank-khqr-exports.service';

export interface CreateCycleInput {
  tenantId: string;
  periodMonth: string;
  cycleCode: string;
  cycleType?: string;
  branchId?: string | null;
  payGroupId?: string | null;
  payCycleDays?: number;
  serviceStartDate?: string;
  serviceEndDate?: string;
  nbcUsdKhrRate: string;
  snapshotId?: string | null;
  preparerId: string;
}

export interface PayslipAccessActor {
  userId: string;
  roleKeys?: string[];
  hasTenantScope?: boolean;
}

const TENANT_PAYSLIP_ROLES = new Set([
  'OWNER',
  'SUPER_ADMIN',
  'TENANT_ADMIN',
  'HR_ADMIN',
  'HR_MANAGER',
  'PAYROLL_OFFICER',
  'PAYROLL_APPROVER',
]);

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
  savedLineItems: number;
  totalDisbursementKhr: string;
  variance: CycleVarianceReport;
  pipelineTrace: {
    traceId: string;
    snapshotId: string;
    frozenHash: string;
    ruleMatchesCount: number;
    filteredCount: number;
    rankedCount: number;
    stageTimingsMs: Record<string, number>;
  };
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
  tenureMonths?: number;
  opening6mWageHistoryKhr?: string[];
  isSeniorityPayoutMonth?: boolean;
  priorFdcGrossWagesTotalKhr?: string;
  currentFdcGrossWagesTotalKhr?: string;
  isFdcFinalSettlement?: boolean;
  loanDeductionKhr?: string;
  advanceDeductionKhr?: string;
}

export interface CreatePayGroupServiceInput {
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  cycleType?: string;
  divisorMode?: string;
  defaultCurrency?: string;
  mtdTaxTrueUp?: boolean;
  minNetPayKhr?: string;
}

export interface CreateComponentServiceInput {
  tenantId: string;
  code: string;
  nameEn: string;
  nameKh: string;
  phase: 'EARNING' | 'STATUTORY' | 'DEDUCTION' | 'EMPLOYER_CONTRIB';
  calcMode:
    | 'FIXED'
    | 'RATE_X_METRIC'
    | 'PERCENT_OF'
    | 'TIERED_BRACKET'
    | 'FORMULA_AST'
    | 'STATUTORY_NSSF'
    | 'STATUTORY_TOS'
    | 'STATUTORY_PRAKAS443'
    | 'STATUTORY_FDC';
  formulaAst?: FormulaNode | null;
  dependsOnCodes?: string[];
  currency?: string;
  taxTreatment?: 'TAXABLE_TOS' | 'FRINGE_BENEFIT_20PCT' | 'TAX_EXEMPT';
  nssfIncludable?: boolean;
  seniorityBaseIncludable?: boolean;
  shortfallPolicy?: 'CARRY_FORWARD' | 'PARTIAL' | 'WRITE_OFF_APPROVAL' | 'BLOCK';
  priorityOrder?: number;
  visibleOnPayslip?: boolean;
}

function parsePayslipCompositeId(id: string): { cycleId: string; payslipSeq: number } {
  const parts = id.split(':');
  if (parts.length !== 2) {
    throw new BadRequestException(
      'Invalid payslip id format. Expected "<cycleId>:<payslipSeq>".',
    );
  }
  const cycleId = parts[0].trim();
  const payslipSeq = Number.parseInt(parts[1], 10);
  if (!cycleId || !Number.isInteger(payslipSeq) || payslipSeq <= 0) {
    throw new BadRequestException(
      'Invalid payslip id format. Expected "<cycleId>:<positiveInt>".',
    );
  }
  return { cycleId, payslipSeq };
}

interface NormalizedPayrollFact {
  fact: PayrollEmployeeFact;
  baseSalaryKhr: Decimal;
}

interface EvaluatedPayrollFact {
  fact: PayrollEmployeeFact;
  baseSalaryKhr: Decimal;
  calc: EmployeePayrollCalculation;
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
    private readonly encryption: FieldEncryptionService,
    private readonly pipelineRunner: RulePipelineRunner<
      PayrollEmployeeFact[],
      NormalizedPayrollFact[],
      EvaluatedPayrollFact,
      EvaluatedPayrollFact[],
      Array<{ employeeId: string; explain: EmployeePayrollCalculation['explain'] }>
    >,
  ) {}

  private assertPayslipReadAccess(payslip: PayslipDetailRecord, actor?: PayslipAccessActor): void {
    if (!actor) {
      return;
    }
    if (payslip.employeeUserId && payslip.employeeUserId === actor.userId) {
      return;
    }
    if (actor.hasTenantScope) {
      return;
    }
    const roleKeys = actor.roleKeys ?? [];
    if (roleKeys.some((r) => TENANT_PAYSLIP_ROLES.has(r.toUpperCase()))) {
      return;
    }
    throw new ForbiddenException(
      'Access denied: you can only access your own payslip under SELF scope.',
    );
  }

  private parseRequiredFxRate(rawRate: string | undefined | null): Decimal {
    const trimmed = typeof rawRate === 'string' ? rawRate.trim() : '';
    if (!trimmed) {
      throw new UnprocessableEntityException({
        title: 'Missing NBC FX Rate',
        detail: 'A strictly positive NBC USD/KHR exchange rate is required for payroll calculation.',
        code: 'PAYROLL_FX_RATE_MISSING',
      });
    }
    let parsed: Decimal;
    try {
      parsed = new Decimal(trimmed);
    } catch {
      throw new UnprocessableEntityException({
        title: 'Invalid NBC FX Rate',
        detail: `NBC USD/KHR exchange rate "${trimmed}" is not a valid decimal number.`,
        code: 'PAYROLL_FX_RATE_INVALID',
      });
    }
    if (!parsed.isFinite() || parsed.lte(0)) {
      throw new UnprocessableEntityException({
        title: 'Invalid NBC FX Rate',
        detail: 'NBC USD/KHR exchange rate must be strictly greater than 0.',
        code: 'PAYROLL_FX_RATE_NON_POSITIVE',
      });
    }
    return parsed;
  }

  private encryptAmount(plaintext: string): string {
    return this.encryption.encrypt(plaintext);
  }

  private mapPayslipToExportItem(p: PayslipDetailRecord): ExportLineItem {
    const nssf = p.nssfContributions ?? {};
    const riskEr = new Decimal(String(nssf.riskEmployerKhr ?? '0'));
    const healthEr = new Decimal(String(nssf.healthEmployerKhr ?? '0'));
    const pensionEr = new Decimal(String(nssf.pensionEmployerKhr ?? '0'));
    const healthEe = new Decimal(String(nssf.healthEmployeeKhr ?? '0'));
    const pensionEe = new Decimal(String(nssf.pensionEmployeeKhr ?? '0'));

    return {
      employeeCode: p.employeeCode,
      fullNameEn: p.fullNameEn,
      fullNameKh: p.fullNameKh,
      nssfId: p.nssfId,
      bankCode: p.bankCode,
      bankAccountMasked: p.bankAccountMasked,
      netPayRoundedKhr: p.netPayRoundedKhr,
      gdtTosTaxKhr: p.gdtTosTax,
      fbtEmployerTaxKhr: p.fbtEmployerTax,
      nssfEmployeeKhr: healthEe.plus(pensionEe).toFixed(0),
      nssfEmployerKhr: riskEr.plus(healthEr).plus(pensionEr).toFixed(0),
    };
  }

  getStatutoryParameters(): Record<string, unknown> {
    return {
      rulesetVersion: STATUTORY_DEFAULT_VERSION,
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
        semesterDaysBase: PRAKAS_443_SEMESTER_DAYS_BASE,
        midSemesterMinDays: PRAKAS_443_MID_SEMESTER_MIN_DAYS,
        minTenureMonths: PRAKAS_443_MIN_TENURE_MONTHS,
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

  validateFormula(ast: FormulaNode): FormulaValidationResult {
    return this.inheritanceService.validateFormulaAst(ast);
  }

  listPayGroups(tenantId: string): Promise<PayGroupRecord[]> {
    return this.payrollRepo.listPayGroups(tenantId);
  }

  createPayGroup(input: CreatePayGroupServiceInput): Promise<PayGroupRecord> {
    return this.payrollRepo.createPayGroup(input);
  }

  listComponents(tenantId: string): Promise<PayrollComponentRecord[]> {
    return this.payrollRepo.listComponents(tenantId);
  }

  async createComponent(input: CreateComponentServiceInput): Promise<PayrollComponentRecord> {
    let formulaAstStr: string | null = null;
    if (input.formulaAst) {
      const validation = this.inheritanceService.validateFormulaAst(input.formulaAst);
      if (!validation.valid) {
        throw new UnprocessableEntityException({
          title: 'Invalid Payroll Formula AST',
          detail: validation.error ?? 'Formula AST validation failed.',
          code: 'PAYROLL_FORMULA_AST_INVALID',
        });
      }
      formulaAstStr = JSON.stringify(input.formulaAst);
    }

    return this.payrollRepo.createComponent({
      tenantId: input.tenantId,
      code: input.code,
      nameEn: input.nameEn,
      nameKh: input.nameKh,
      phase: input.phase,
      calcMode: input.calcMode,
      formulaAst: formulaAstStr,
      dependsOnCodes: input.dependsOnCodes,
      currency: input.currency,
      taxTreatment: input.taxTreatment,
      nssfIncludable: input.nssfIncludable,
      seniorityBaseIncludable: input.seniorityBaseIncludable,
      shortfallPolicy: input.shortfallPolicy,
      priorityOrder: input.priorityOrder,
      visibleOnPayslip: input.visibleOnPayslip,
    });
  }

  listCycles(tenantId: string): Promise<PayrollCycleSummary[]> {
    return this.payrollRepo.listCycles(tenantId);
  }

  async getCycleById(tenantId: string, cycleId: string): Promise<PayrollCycleSummary> {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }
    return cycle;
  }

  async createCycle(input: CreateCycleInput): Promise<PayrollCycleSummary> {
    const fxRate = this.parseRequiredFxRate(input.nbcUsdKhrRate);

    let snapshotId = input.snapshotId?.trim() || null;
    if (!snapshotId) {
      const snapshot = await this.payrollRepo.findStatutorySnapshot(input.tenantId);
      if (!snapshot) {
        throw new UnprocessableEntityException({
          title: 'No Published Payroll Snapshot',
          detail: 'A published PAYROLL knowledge rule snapshot is required to create a payroll cycle.',
          code: 'PAYROLL_SNAPSHOT_MISSING',
        });
      }
      snapshotId = snapshot.snapshotId;
    }

    const periodMatch = /^(\d{4})-(\d{2})$/.exec(input.periodMonth.trim());
    if (!periodMatch) {
      throw new BadRequestException('periodMonth must be in YYYY-MM format.');
    }
    const year = Number.parseInt(periodMatch[1], 10);
    const month = Number.parseInt(periodMatch[2], 10);
    const defaultStart = new Date(Date.UTC(year, month - 1, 1));
    const defaultEnd = new Date(Date.UTC(year, month, 0));

    return this.payrollRepo.createCycle({
      tenantId: input.tenantId,
      branchId: input.branchId ?? null,
      payGroupId: input.payGroupId ?? null,
      snapshotId,
      periodMonth: input.periodMonth.trim(),
      cycleCode: input.cycleCode.trim().toUpperCase(),
      cycleType: input.cycleType ?? 'MONTHLY',
      payCycleDays: input.payCycleDays ?? 30,
      serviceStartDate: input.serviceStartDate ? new Date(input.serviceStartDate) : defaultStart,
      serviceEndDate: input.serviceEndDate ? new Date(input.serviceEndDate) : defaultEnd,
      nbcUsdKhrRate: fxRate.toFixed(2),
      preparerId: input.preparerId,
    });
  }

  previewCalculation(input: StatutoryPreviewInput): EmployeePayrollCalculation['explain'] {
    const policy = this.inheritanceService.resolveEffectivePolicy(
      null,
      STATUTORY_DEFAULT_VERSION,
      false,
    );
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
        tenureMonths: input.tenureMonths,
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
    // Strictly reject missing or non-positive NBC FX rate (zero hardcoded '4100' fallback)
    const fxRate = this.parseRequiredFxRate(input.nbcUsdKhrRate);

    // Guard cycle lifecycle: only DRAFT or CALCULATED cycles may be calculated/recalculated
    const existingCycle = await this.payrollRepo.findCycleById(input.tenantId, input.cycleId);
    if (
      existingCycle &&
      existingCycle.cycleStatus !== 'DRAFT' &&
      existingCycle.cycleStatus !== 'CALCULATED'
    ) {
      throw new ConflictException(
        `Payroll cycle ${input.cycleId} is in status ${existingCycle.cycleStatus} and cannot be recalculated (only DRAFT or CALCULATED allowed).`,
      );
    }

    const snapshot = await this.payrollRepo.findStatutorySnapshot(input.tenantId);
    const policy = this.inheritanceService.resolveEffectivePolicy(
      snapshot?.snapshotId ?? null,
      snapshot?.versionTag ?? STATUTORY_DEFAULT_VERSION,
      snapshot?.isStatutoryOverride ?? false,
      snapshot?.rulePayload,
    );

    const facts = await this.payrollRepo.loadPayrollFacts(
      input.tenantId,
      input.cycleId,
      input.periodMonth,
    );

    const ctx: FrozenRuleContext = {
      snapshotId: snapshot?.snapshotId ?? 'default-policy',
      tenantId: input.tenantId,
      moduleKey: 'PAYROLL',
      frozenHash: snapshot?.frozenHash ?? '0'.repeat(64),
      validFrom: snapshot?.validFrom ?? new Date(),
      validTo: snapshot?.validTo ?? null,
      rulesPayload: snapshot?.rulePayload ?? {},
    };

    // Execute 5-stage deterministic rule pipeline: Facts -> Rule -> Filter -> Rank -> Explain
    const pipelineResult = await this.pipelineRunner.execute(
      facts,
      ctx,
      {
        factNormalizer: {
          normalize: (rawFacts) =>
            rawFacts.map((fact) => ({
              fact,
              baseSalaryKhr:
                fact.salaryCurrency === 'USD'
                  ? new Decimal(fact.baseSalaryAmount || '0').mul(fxRate)
                  : new Decimal(fact.baseSalaryAmount || '0'),
            })),
        },
        ruleEvaluator: {
          evaluate: (normalizedFacts) =>
            normalizedFacts.map(({ fact, baseSalaryKhr }) => ({
              fact,
              baseSalaryKhr,
              calc: this.statutoryEngine.computeEmployeePayroll(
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
                  tenureMonths: fact.tenureMonths,
                  opening6mWageHistoryKhr: fact.opening6mWageHistoryKhr.map((w) => new Decimal(w)),
                  priorFdcGrossWagesTotalKhr: new Decimal(fact.priorFdcGrossWagesTotalKhr || '0'),
                  currentFdcGrossWagesTotalKhr: new Decimal(fact.currentFdcGrossWagesTotalKhr || '0'),
                  isSeniorityPayoutMonth: input.isSeniorityPayoutMonth ?? false,
                  isFdcFinalSettlement: input.isFdcFinalSettlement ?? false,
                },
                policy,
              ),
            })),
        },
        filterStrategy: {
          filter: (evaluated) => evaluated,
        },
        rankStrategy: {
          rank: (filtered) =>
            [...filtered].sort((a, b) =>
              a.fact.employeeCode.localeCompare(b.fact.employeeCode),
            ),
        },
        explainBuilder: {
          build: (_normalized, ranked) =>
            ranked.slice(0, 10).map((item) => ({
              employeeId: item.fact.employeeId,
              explain: item.calc.explain,
            })),
        },
      },
      input.preparerId,
    );

    let totalDisbursementKhr = new Decimal('0');
    const payslips: PayslipPersistRecord[] = [];
    const lineItems: PayslipLineItemPersistRecord[] = [];
    const traces: RuleTracePersistRecord[] = [];
    const sampleCalculations = pipelineResult.explain;

    for (let i = 0; i < pipelineResult.ranked.length; i += 1) {
      const { fact, baseSalaryKhr, calc } = pipelineResult.ranked[i];
      const payslipSeq = i + 1;

      totalDisbursementKhr = totalDisbursementKhr.plus(calc.netPayRoundedKhr);

      const grossPlain = calc.grossSalaryKhr.toFixed(0);
      const netRoundedPlain = calc.netPayRoundedKhr.toFixed(0);

      payslips.push({
        payslipSeq,
        employeeId: fact.employeeId,
        currency: 'KHR',
        grossPayEnc: this.encryptAmount(grossPlain),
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
        netPayEnc: this.encryptAmount(netRoundedPlain),
        netPayRoundedKhr: netRoundedPlain,
        snapshotSetHash: snapshot?.frozenHash ?? '0'.repeat(64),
        status: 'CALCULATED',
      });

      // Persist structured dynamic PayslipLineItem rows
      let lineSeq = 1;
      const pushLine = (
        code: string,
        phase: PayslipLineItemPersistRecord['phase'],
        amountKhr: Decimal,
        explainText: string,
        currency = 'KHR',
        amountNative?: Decimal,
      ) => {
        if (amountKhr.isZero()) return;
        lineItems.push({
          payslipSeq,
          lineSeq: lineSeq++,
          componentCode: code,
          componentVer: 1,
          phase,
          qty: '1',
          rate: (amountNative ?? amountKhr).toFixed(2),
          currency,
          amountNative: (amountNative ?? amountKhr).toFixed(2),
          amountKhr: amountKhr.toFixed(0),
          fxRate: fxRate.toFixed(2),
          explainText,
        });
      };

      pushLine(
        'BASIC_SALARY',
        'EARNING',
        baseSalaryKhr,
        `Base salary (${fact.salaryCurrency}) converted at ${fxRate.toFixed(2)} KHR/USD`,
        fact.salaryCurrency,
        new Decimal(fact.baseSalaryAmount || '0'),
      );
      pushLine('ALLOWANCES', 'EARNING', new Decimal(fact.allowancesKhr || '0'), 'Allowances');
      pushLine('OVERTIME_PAY', 'EARNING', new Decimal(fact.overtimePayKhr || '0'), 'Overtime pay');
      pushLine('BONUS', 'EARNING', new Decimal(fact.bonusKhr || '0'), 'Bonus');
      pushLine(
        'PRAKAS_443_SENIORITY',
        'EARNING',
        calc.prakas443.grossIndemnityKhr,
        `Prakas 443 (${calc.prakas443.entitledDays.toFixed(2)} days)`,
      );
      pushLine('FDC_SEVERANCE_5PCT', 'EARNING', calc.fdcSeveranceKhr, 'FDC 5% severance (Art. 73)');
      pushLine('NSSF_PENSION_EE', 'STATUTORY', calc.nssf.pensionEmployeeKhr, 'NSSF Pension employee 2%');
      pushLine('GDT_TOS', 'STATUTORY', calc.gdtTos.taxOnSalaryKhr, `GDT ToS (${calc.gdtTos.appliedBracketRate.mul(100).toFixed(0)}%)`);
      pushLine('LOAN_DEDUCTION', 'DEDUCTION', new Decimal(fact.loanDeductionKhr || '0'), 'Loan deduction');
      pushLine('ADVANCE_DEDUCTION', 'DEDUCTION', new Decimal(fact.advanceDeductionKhr || '0'), 'Advance deduction');
      pushLine('NSSF_RISK_ER', 'EMPLOYER_CONTRIB', calc.nssf.riskEmployerKhr, 'NSSF Occupational Risk employer 0.8%');
      pushLine('NSSF_HEALTH_ER', 'EMPLOYER_CONTRIB', calc.nssf.healthEmployerKhr, 'NSSF Health Care employer 2.6%');
      pushLine('NSSF_PENSION_ER', 'EMPLOYER_CONTRIB', calc.nssf.pensionEmployerKhr, 'NSSF Pension employer 2%');
      pushLine('GDT_FBT_ER', 'EMPLOYER_CONTRIB', calc.gdtTos.fbtEmployerTaxKhr, 'GDT Fringe Benefit Tax employer 20%');

      if (snapshot) {
        traces.push({
          snapshotId: snapshot.snapshotId,
          traceSeq: payslipSeq,
          targetRecordId: fact.employeeId,
          factsSummary: {
            contractType: fact.contractType,
            baseSalaryKhr: baseSalaryKhr.toFixed(0),
            dependentsCount: fact.dependentsCount,
          },
          filterVerdict: 'ELIGIBLE',
          rankPosition: payslipSeq,
          explainJson: {
            ...calc.explain,
            pipelineTraceId: pipelineResult.trace.traceId,
          },
        });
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
        lineItems,
        traces,
      });
    }

    return {
      cycleId: input.cycleId,
      periodMonth: input.periodMonth,
      snapshotVersionTag: policy.versionTag,
      processedEmployees: pipelineResult.ranked.length,
      savedLineItems: lineItems.length,
      totalDisbursementKhr: totalDisbursementKhr.toFixed(0),
      variance,
      pipelineTrace: {
        traceId: pipelineResult.trace.traceId,
        snapshotId: pipelineResult.trace.snapshotId,
        frozenHash: pipelineResult.trace.frozenHash,
        ruleMatchesCount: pipelineResult.trace.ruleMatchesCount,
        filteredCount: pipelineResult.trace.filteredCount,
        rankedCount: pipelineResult.trace.rankedCount,
        stageTimingsMs: { ...pipelineResult.trace.stageTimingsMs },
      },
      sampleCalculations,
    };
  }

  async approveCycle(
    tenantId: string,
    cycleId: string,
    approverId: string,
    blockingErrors: string[] = [],
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    this.cycleCommitService.assertValidTransition(
      cycle.cycleStatus as PayrollLifecycleStatus,
      'LOCKED',
    );
    this.cycleCommitService.assertZeroBlockingErrors(blockingErrors);
    this.cycleCommitService.assertFourEyesSod(cycle.preparerId, approverId);

    const persisted = await this.payrollRepo.approveCycleAndAudit({
      tenantId,
      cycleId,
      approverId,
      preparerId: cycle.preparerId,
      summaryEn: `Payroll cycle ${cycle.periodMonth} (${cycle.cycleCode}) approved and locked by ${approverId}`,
    });

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const pdfBatch = await this.payslipDeliveryService.enqueueBatchSafe(
      tenantId,
      cycleId,
      payslips.map((p) => ({ employeeId: p.employeeId, payslipSeq: p.payslipSeq })),
    );

    return {
      cycleId: persisted.cycleId,
      status: persisted.cycleStatus,
      approverId: persisted.approverId,
      lockedAt: persisted.lockedAt,
      auditId: persisted.auditId,
      pdfQueue: {
        queue: pdfBatch.queue,
        concurrency: pdfBatch.concurrency,
        enqueuedCount: pdfBatch.jobs.length,
        dispatched: pdfBatch.dispatched,
      },
    };
  }

  listCyclePayslips(tenantId: string, cycleId: string): Promise<PayslipDetailRecord[]> {
    return this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
  }

  listMyPayslips(tenantId: string, userId: string): Promise<PayslipDetailRecord[]> {
    return this.payrollRepo.listPayslipsForUser(tenantId, userId);
  }

  async getPayslipExplain(
    tenantId: string,
    payslipId: string,
    actor?: PayslipAccessActor,
  ) {
    const { cycleId, payslipSeq } = parsePayslipCompositeId(payslipId);
    const payslip = await this.payrollRepo.findPayslipDetail(tenantId, cycleId, payslipSeq);
    if (!payslip) {
      throw new NotFoundException(`Payslip ${payslipId} not found`);
    }
    this.assertPayslipReadAccess(payslip, actor);

    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    const trace = await this.payrollRepo.findPayslipTrace(
      tenantId,
      cycle?.snapshotId ?? null,
      payslip.employeeId,
    );

    return {
      payslipId: payslip.payslipId,
      cycleId: payslip.cycleId,
      employeeId: payslip.employeeId,
      employeeCode: payslip.employeeCode,
      periodMonth: payslip.periodMonth,
      netPayRoundedKhr: payslip.netPayRoundedKhr,
      lineItems: payslip.lineItems,
      trace,
    };
  }

  async renderPayslipPdf(
    tenantId: string,
    payslipId: string,
    actor?: PayslipAccessActor,
  ): Promise<PayslipRenderResult & { filename: string; objectKey: string }> {
    const { cycleId, payslipSeq } = parsePayslipCompositeId(payslipId);
    const payslip = await this.payrollRepo.findPayslipDetail(tenantId, cycleId, payslipSeq);
    if (!payslip) {
      throw new NotFoundException(`Payslip ${payslipId} not found`);
    }
    this.assertPayslipReadAccess(payslip, actor);

    const fxRate = new Decimal(payslip.nbcUsdKhrRate || '0');
    const safeFx = fxRate.gt(0) ? fxRate : new Decimal('1');
    const toUsd = (khr: string) =>
      Number(new Decimal(khr || '0').div(safeFx).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2));

    const lineByCode = new Map<string, PayslipLineItemPersistRecord>();
    for (const li of payslip.lineItems) {
      lineByCode.set(li.componentCode, li);
    }

    const baseSalaryKhr = lineByCode.get('BASIC_SALARY')?.amountKhr ?? payslip.grossPayKhr;
    const allowancesKhr = lineByCode.get('ALLOWANCES')?.amountKhr ?? '0';
    const dayOtKhr = lineByCode.get('DAY_OT')?.amountKhr ?? lineByCode.get('OVERTIME_PAY')?.amountKhr ?? '0';
    const nightOtKhr = lineByCode.get('NIGHT_OT')?.amountKhr ?? '0';
    const dayOtHours = Number(lineByCode.get('DAY_OT')?.qty ?? '0');
    const nightOtHours = Number(lineByCode.get('NIGHT_OT')?.qty ?? '0');

    const nssf = payslip.nssfContributions ?? {};
    const grossKhr = new Decimal(payslip.grossPayKhr || '0');
    const gdtTosKhr = new Decimal(payslip.gdtTosTax || '0');
    const pensionEeKhr = new Decimal(String(nssf.pensionEmployeeKhr ?? '0'));
    const totalDeductionsKhr = pensionEeKhr
      .plus(gdtTosKhr)
      .plus(payslip.loanDeduction || '0')
      .plus(payslip.advanceDeduction || '0');
    const netKhr = new Decimal(payslip.netPayRoundedKhr || '0');
    const seniorityFdcKhr = new Decimal(payslip.seniorityIndemnity || '0').plus(
      payslip.fdcSeverance || '0',
    );

    const objectKey =
      payslip.pdfObjectKey ?? `tenants/${tenantId}/payroll/${cycleId}/payslip-${payslipSeq}.pdf`;

    const rendered = await this.payslipDeliveryService.renderAndStorePayslipPdf(objectKey, {
      companyNameKh: payslip.companyNameKh ?? payslip.companyNameEn ?? 'Organization',
      companyNameEn: payslip.companyNameEn ?? 'Organization',
      employeeNameKh: payslip.fullNameKh,
      employeeNameEn: payslip.fullNameEn,
      employeeCode: payslip.employeeCode,
      department: payslip.departmentName ?? 'N/A',
      position: payslip.positionTitle ?? 'Staff',
      contractType: payslip.contractType ?? 'N/A',
      payPeriod: payslip.periodMonth,
      payDate: new Date().toISOString().slice(0, 10),
      payslipSeq: payslip.payslipSeq,
      nbcFxRate: Number(safeFx.toFixed(2)),
      baseSalaryUsd: toUsd(baseSalaryKhr),
      dayOtHours,
      dayOtPayUsd: toUsd(dayOtKhr),
      nightOtHours,
      nightOtPayUsd: toUsd(nightOtKhr),
      allowancesUsd: toUsd(allowancesKhr),
      grossPayUsd: toUsd(grossKhr.toFixed(0)),
      grossPayKhr: Number(grossKhr.toFixed(0)),
      nssfHealthCareUsd: toUsd(String(nssf.healthEmployerKhr ?? '0')),
      nssfEmploymentInjuryUsd: toUsd(String(nssf.riskEmployerKhr ?? '0')),
      nssfPensionEmployeeUsd: toUsd(pensionEeKhr.toFixed(0)),
      gdtTosUsd: toUsd(gdtTosKhr.toFixed(0)),
      gdtTosKhr: Number(gdtTosKhr.toFixed(0)),
      prakas443FdcUsd: toUsd(seniorityFdcKhr.toFixed(0)),
      totalDeductionsUsd: toUsd(totalDeductionsKhr.toFixed(0)),
      totalDeductionsKhr: Number(totalDeductionsKhr.toFixed(0)),
      netPayUsd: toUsd(netKhr.toFixed(0)),
      netPayKhr: Number(netKhr.toFixed(0)),
    });

    if (rendered.stored && !payslip.pdfObjectKey) {
      await this.payrollRepo.updatePayslipPdfKey(tenantId, cycleId, payslipSeq, objectKey);
    }

    return {
      ...rendered,
      filename: `payslip-${payslip.employeeCode}-${payslip.periodMonth}.pdf`,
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
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    const effectivePeriod = periodMonth || cycle?.periodMonth;
    if (!effectivePeriod) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));

    const artifact = this.exportsService.buildBankCsvExport(
      cycleId,
      effectivePeriod,
      bankCode,
      exportItems,
    );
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
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    const effectivePeriod = periodMonth || cycle?.periodMonth;
    if (!effectivePeriod) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));

    const artifact = this.exportsService.buildGlJournalSummary(
      cycleId,
      effectivePeriod,
      exportItems,
    );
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

  async exportNssfPortal(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    const effectivePeriod = periodMonth || cycle?.periodMonth;
    if (!effectivePeriod) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));
    const artifact = this.exportsService.buildNssfPortalCsv(
      cycleId,
      effectivePeriod,
      exportItems,
    );
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'NSSF_PORTAL',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  async exportGdtEtax(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    const effectivePeriod = periodMonth || cycle?.periodMonth;
    if (!effectivePeriod) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));
    const artifact = this.exportsService.buildGdtEtaxCsv(
      cycleId,
      effectivePeriod,
      exportItems,
    );
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'GDT_ETAX',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }

  async exportBakongKhqr(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    actorUserId: string,
  ) {
    const cycle = await this.payrollRepo.findCycleById(tenantId, cycleId);
    const effectivePeriod = periodMonth || cycle?.periodMonth;
    if (!effectivePeriod) {
      throw new NotFoundException(`Payroll cycle ${cycleId} not found`);
    }

    const payslips = await this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
    const exportItems = payslips.map((p) => this.mapPayslipToExportItem(p));
    const artifact = this.exportsService.buildBakongKhqrBatch(
      cycleId,
      effectivePeriod,
      exportItems,
    );
    await this.payrollRepo.recordBankExportArtifact({
      tenantId,
      cycleId,
      exportType: 'BAKONG_KHQR',
      batchId: artifact.batchId,
      objectKey: `tenants/${tenantId}/exports/${artifact.filename}`,
      recordCount: artifact.recordCount,
      totalAmountKhr: artifact.totalAmountKhr,
      sha256Checksum: artifact.sha256Checksum,
      createdByUserId: actorUserId,
    });
    return artifact;
  }
}
