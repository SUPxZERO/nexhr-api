import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  REDACTED_SENSITIVE_MARKER,
  type ActorPiiClearance,
  type ApprovalDecisionMeta,
  type ApprovalEntityAdapter,
  type ApprovalReviewContext,
  type ApprovalReviewMetric,
  type ApprovalWorkflowRef,
} from '../../../../core/approvals';
import {
  PAYROLL_REPOSITORY,
  type CreateForwardPayrollAdjustmentInput,
  type IPayrollRepository,
  type PayrollAdjustmentRecord,
  type PayrollCycleSummary,
  type PayslipDetailRecord,
  type PreviousCycleTotals,
} from '../../data-access/interfaces/payroll.repository.interface';

const VARIANCE_WARNING_THRESHOLD_PCT = 15;

function formatKhr(amount: Decimal): string {
  const rounded = amount.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);
  return `${Number(rounded.toFixed(0)).toLocaleString('en-US')} KHR`;
}

function formatUsd(amountKhr: Decimal, fxRate: Decimal | null): string {
  if (!fxRate || fxRate.lte(0)) return 'N/A';
  const usd = amountKhr.div(fxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN);
  return `$${Number(usd.toFixed(2)).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function parsePositiveFx(rawRate: string | null | undefined): Decimal | null {
  const trimmed = String(rawRate ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new Decimal(trimmed);
    return parsed.isFinite() && parsed.gt(0) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Pattern A Native Workflow Adapter for `PayrollCycle` (`payroll.cycles.lock`)
 * plus Layer 3 forward-only post-cutoff `PayrollAdjustment` helper (D6/D19).
 */
@Injectable()
export class PayrollApprovalAdapterService implements OnModuleInit {
  readonly adapter: ApprovalEntityAdapter<ApprovalReviewContext>;

  constructor(
    @Inject(PAYROLL_REPOSITORY)
    private readonly payrollRepo: IPayrollRepository,
    @Optional()
    private readonly approvalRegistry?: ApprovalRegistryService,
  ) {
    this.adapter = {
      entityType: 'PayrollCycle',
      actionIds: ['payroll.cycles.lock'],
      loadReviewContext: (uow, tenantId, entityId, actorClearance) =>
        this.loadReviewContext(uow, tenantId, entityId, actorClearance),
      onFinalApproved: (uow, wf, decisionMeta) =>
        this.onFinalApproved(uow, wf, decisionMeta),
      onRejected: (uow, wf, decisionMeta) =>
        this.onRejected(uow, wf, decisionMeta),
      onRevisionRequested: (uow, wf, decisionMeta) =>
        this.onRevisionRequested(uow, wf, decisionMeta),
    };
  }

  onModuleInit(): void {
    this.approvalRegistry?.registerEntityAdapter(this.adapter);
  }

  async loadReviewContext(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string,
    actorClearance: ActorPiiClearance,
  ): Promise<ApprovalReviewContext> {
    const cycle = await this.loadCycle(uow, tenantId, entityId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle "${entityId}" not found.`);
    }

    const [payslips, previous] = await Promise.all([
      this.loadPayslips(uow, tenantId, entityId),
      this.loadPreviousTotals(uow, tenantId, cycle.periodMonth),
    ]);

    const headcount = payslips.length > 0 ? payslips.length : (cycle.payslipCount ?? 0);
    const fxRate = parsePositiveFx(cycle.nbcUsdKhrRate);

    let totalGrossKhr = new Decimal('0');
    let totalNetKhr = new Decimal('0');
    let totalTaxKhr = new Decimal('0');
    for (const p of payslips) {
      totalGrossKhr = totalGrossKhr.plus(p.grossPayKhr || '0');
      totalNetKhr = totalNetKhr.plus(p.netPayRoundedKhr || '0');
      totalTaxKhr = totalTaxKhr.plus(p.gdtTosTax || '0');
    }
    if (payslips.length === 0) {
      totalNetKhr = new Decimal(cycle.totalDisbursement || '0');
    }

    const warnings: string[] = [];
    if (headcount === 0) {
      warnings.push('Payroll cycle has 0 calculated payslips; run calculation before locking.');
    }
    if (cycle.cycleStatus === 'LOCKED' || cycle.cycleStatus === 'PAID') {
      warnings.push(`Payroll cycle is already in "${cycle.cycleStatus}" state.`);
    }

    let varianceText = 'First recorded cycle';
    let varianceTone: ApprovalReviewMetric['tone'] = 'neutral';
    if (previous) {
      const priorNet = new Decimal(previous.totalDisbursement || '0');
      if (priorNet.gt(0)) {
        const deltaPct = totalNetKhr
          .minus(priorNet)
          .div(priorNet)
          .mul(100)
          .toDecimalPlaces(1, Decimal.ROUND_HALF_EVEN);
        const sign = deltaPct.gte(0) ? '+' : '';
        varianceText = `${sign}${deltaPct.toFixed(1)}% vs ${previous.periodMonth}`;
        if (deltaPct.abs().gte(VARIANCE_WARNING_THRESHOLD_PCT)) {
          varianceTone = 'warning';
          warnings.push(
            `High payroll variance (${sign}${deltaPct.toFixed(1)}%) compared to ${previous.periodMonth} (${previous.cycleCode}).`,
          );
        } else {
          varianceTone = 'info';
        }
      }
    }

    const canViewComp = actorClearance.hasCompensationPayrollPii === true;
    const fmtMoney = (amt: Decimal) =>
      canViewComp
        ? `${formatUsd(amt, fxRate)} (${formatKhr(amt)})`
        : REDACTED_SENSITIVE_MARKER;

    const netDisplay = fmtMoney(totalNetKhr);
    const metrics: ApprovalReviewMetric[] = [
      { labelEn: 'Pay Period', labelKh: 'រយៈពេលបើកប្រាក់ខែ', value: `${cycle.periodMonth} (${cycle.cycleCode})`, tone: 'info' },
      { labelEn: 'Headcount', labelKh: 'ចំនួនបុគ្គលិក', value: `${headcount} employees`, tone: headcount > 0 ? 'neutral' : 'warning' },
      { labelEn: 'Total Gross Pay', labelKh: 'ប្រាក់បៀវត្សរ៍សរុបមុនកាត់', value: fmtMoney(totalGrossKhr), tone: 'neutral' },
      { labelEn: 'Total Net Disbursement', labelKh: 'ប្រាក់ត្រូវបើកជូនសរុប', value: netDisplay, tone: 'success' },
      { labelEn: 'GDT Tax on Salary', labelKh: 'ពន្ធលើប្រាក់បៀវត្សរ៍', value: fmtMoney(totalTaxKhr), tone: 'neutral' },
      { labelEn: 'Variance vs Prior Cycle', labelKh: 'ភាពខុសគ្នាធៀបខែមុន', value: canViewComp ? varianceText : REDACTED_SENSITIVE_MARKER, tone: varianceTone },
    ];

    return {
      titleEn: `Lock Payroll Cycle — ${cycle.periodMonth} (${cycle.cycleCode})`,
      titleKh: `អនុម័ត និងចាក់សោវដ្ដប្រាក់ខែ — ${cycle.periodMonth} (${cycle.cycleCode})`,
      summaryEn: canViewComp
        ? `Sign off and lock payroll cycle ${cycle.periodMonth} (${cycle.cycleCode}) covering ${headcount} employees with net disbursement ${netDisplay}. Locking freezes attendance summaries and daily schedules for this pay period.`
        : `Sign off and lock payroll cycle ${cycle.periodMonth} (${cycle.cycleCode}) covering ${headcount} employees. Monetary totals are redacted for your clearance tier.`,
      summaryKh: `អនុម័ត និងចាក់សោវដ្ដប្រាក់ខែ ${cycle.periodMonth} (${cycle.cycleCode}) សម្រាប់បុគ្គលិក ${headcount} នាក់។ ការចាក់សោនឹងបិទការកែប្រែវត្តមានក្នុងរយៈពេលនេះ។`,
      metrics,
      warnings,
      deepLinkPath: `/payroll/cycles/${entityId}`,
    };
  }

  async onFinalApproved(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown>> {
    const cycle = await this.loadCycle(uow, wf.tenantId, wf.targetEntityId);
    if (!cycle) {
      throw new NotFoundException(`Payroll cycle "${wf.targetEntityId}" not found during final approval.`);
    }
    if (cycle.cycleStatus === 'LOCKED' || cycle.cycleStatus === 'PAID') {
      return {
        cycleId: cycle.cycleId,
        cycleStatus: cycle.cycleStatus,
        alreadyLocked: true,
        approverId: cycle.approverId,
        lockedAt: cycle.lockedAt ? cycle.lockedAt.toISOString() : null,
      };
    }
    if (typeof this.payrollRepo.approveCycleAndAuditInUow !== 'function') {
      throw new BadRequestException('Payroll repository does not support transactional UnitOfWork cycle locking.');
    }

    const soloOwnerOverride = decisionMeta.soloOwnerOverride === true;
    const result = await this.payrollRepo.approveCycleAndAuditInUow(uow, {
      tenantId: wf.tenantId,
      cycleId: cycle.cycleId,
      approverId: decisionMeta.actorUserId,
      preparerId: cycle.preparerId,
      summaryEn: `Payroll cycle ${cycle.periodMonth} (${cycle.cycleCode}) approved & locked via workflow ${wf.workflowId}.`,
      soloOwnerOverride,
      overrideReason: soloOwnerOverride
        ? (decisionMeta.comment?.trim() || 'Approved via Solo-Owner Step-Up MFA approval workflow.')
        : null,
    });

    return {
      cycleId: result.cycleId,
      cycleStatus: result.cycleStatus,
      alreadyLocked: false,
      approverId: result.approverId,
      lockedAt: result.lockedAt.toISOString(),
      auditId: result.auditId,
      lockedAttendanceSummaryCount: result.lockedAttendanceSummaryCount ?? 0,
      lockedDailyScheduleCount: result.lockedDailyScheduleCount ?? 0,
    };
  }

  async onRejected(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown>> {
    if (typeof this.payrollRepo.recordWormAuditLogInUow === 'function') {
      await this.payrollRepo.recordWormAuditLogInUow(uow, {
        tenantId: wf.tenantId,
        actorUserId: decisionMeta.actorUserId,
        action: 'PAYROLL_CYCLE_APPROVAL_REJECTED',
        entityType: 'PayrollCycle',
        entityId: wf.targetEntityId,
        summaryEn: `Payroll cycle lock workflow ${wf.workflowId} was rejected: ${decisionMeta.comment ?? 'No comment provided.'}`,
        beforeAfterJson: { workflowId: wf.workflowId, decision: 'REJECTED', comment: decisionMeta.comment ?? null },
      });
    }
    return { cycleId: wf.targetEntityId, decision: 'REJECTED' };
  }

  async onRevisionRequested(
    uow: UnitOfWork,
    wf: ApprovalWorkflowRef,
    decisionMeta: ApprovalDecisionMeta,
  ): Promise<Record<string, unknown>> {
    if (typeof this.payrollRepo.recordWormAuditLogInUow === 'function') {
      await this.payrollRepo.recordWormAuditLogInUow(uow, {
        tenantId: wf.tenantId,
        actorUserId: decisionMeta.actorUserId,
        action: 'PAYROLL_CYCLE_REVISION_REQUESTED',
        entityType: 'PayrollCycle',
        entityId: wf.targetEntityId,
        summaryEn: `Payroll cycle lock workflow ${wf.workflowId} sent back for revision: ${decisionMeta.comment ?? 'No comment provided.'}`,
        beforeAfterJson: {
          workflowId: wf.workflowId,
          decision: 'REVISION_REQUESTED',
          revisionTargetStage: decisionMeta.revisionTargetStage ?? null,
          comment: decisionMeta.comment ?? null,
        },
      });
    }
    return { cycleId: wf.targetEntityId, decision: 'REVISION_REQUESTED' };
  }

  async createForwardPayrollAdjustmentInUow(
    uow: UnitOfWork,
    input: CreateForwardPayrollAdjustmentInput,
  ): Promise<PayrollAdjustmentRecord> {
    if (typeof this.payrollRepo.createForwardPayrollAdjustmentInUow !== 'function') {
      throw new BadRequestException('Payroll repository does not support createForwardPayrollAdjustmentInUow.');
    }
    return this.payrollRepo.createForwardPayrollAdjustmentInUow(uow, input);
  }

  private loadCycle(uow: UnitOfWork, tenantId: string, cycleId: string): Promise<PayrollCycleSummary | null> {
    return typeof this.payrollRepo.findCycleByIdInUow === 'function'
      ? this.payrollRepo.findCycleByIdInUow(uow, tenantId, cycleId)
      : this.payrollRepo.findCycleById(tenantId, cycleId);
  }

  private loadPayslips(uow: UnitOfWork, tenantId: string, cycleId: string): Promise<PayslipDetailRecord[]> {
    return typeof this.payrollRepo.listPayslipsForCycleInUow === 'function'
      ? this.payrollRepo.listPayslipsForCycleInUow(uow, tenantId, cycleId)
      : this.payrollRepo.listPayslipsForCycle(tenantId, cycleId);
  }

  private loadPreviousTotals(uow: UnitOfWork, tenantId: string, periodMonth: string): Promise<PreviousCycleTotals | null> {
    return typeof this.payrollRepo.findPreviousCycleTotalsInUow === 'function'
      ? this.payrollRepo.findPreviousCycleTotalsInUow(uow, tenantId, periodMonth)
      : this.payrollRepo.findPreviousCycleTotals(tenantId, periodMonth);
  }
}
