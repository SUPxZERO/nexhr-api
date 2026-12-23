import { Injectable } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import type {
  BankExportArtifactInput,
  IPayrollRepository,
  PayrollEmployeeFact,
  PreviousCycleTotals,
  SavePayrollRunInput,
  StatutorySnapshotRecord,
} from '../interfaces/payroll.repository.interface';

interface PrismaLikeClient {
  knowledgeRuleSnapshot: {
    findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  };
  employee: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  payrollCycle: {
    findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    update: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  payslip: {
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    createMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    aggregate: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  ruleExecutionTrace: {
    createMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  wormAuditLog: {
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
}

@Injectable()
export class PrismaPayrollRepository implements IPayrollRepository {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async findStatutorySnapshot(
    tenantId: string,
    asOfDate: Date = new Date(),
  ): Promise<StatutorySnapshotRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const row = await db.knowledgeRuleSnapshot.findFirst({
        where: {
          tenantId,
          moduleKey: 'PAYROLL',
          status: 'PUBLISHED',
          validFrom: { lte: asOfDate },
          OR: [{ validTo: null }, { validTo: { gte: asOfDate } }],
        },
        orderBy: { validFrom: 'desc' },
      });

      if (!row) {
        return null;
      }

      return {
        snapshotId: String(row.snapshotId),
        tenantId: String(row.tenantId),
        moduleKey: String(row.moduleKey),
        versionTag: String(row.versionTag),
        rulePayload: (row.rulePayload as Record<string, unknown>) ?? {},
        validFrom: row.validFrom as Date,
        validTo: (row.validTo as Date | null) ?? null,
        frozenHash: String(row.frozenHash),
        isStatutoryOverride: Boolean(row.isStatutoryOverride),
        status: String(row.status),
      };
    }, tenantId);
  }

  async loadPayrollFacts(
    tenantId: string,
    _cycleId: string,
    _periodMonth: string,
  ): Promise<PayrollEmployeeFact[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const employees = await db.employee.findMany({
        where: {
          tenantId,
          status: { in: ['ACTIVE', 'PROBATION', 'OFFBOARDING'] },
        },
        include: {
          contracts: {
            where: { status: 'RUNNING' },
            orderBy: { validFrom: 'desc' },
            take: 1,
          },
        },
      });

      return employees.map((emp) => {
        const contracts = (emp.contracts as Array<Record<string, unknown>> | undefined) ?? [];
        const activeContract = contracts[0];
        const openingWages = Array.isArray(emp.opening6mWageHistory)
          ? (emp.opening6mWageHistory as unknown[]).map((w) => String(w))
          : [];

        return {
          employeeId: String(emp.employeeId),
          employeeCode: String(emp.employeeCode),
          fullNameEn: String(emp.fullNameEn),
          fullNameKh: String(emp.fullNameKh),
          contractType: activeContract?.contractType === 'FDC' ? 'FDC' : 'UDC',
          residencyStatus: emp.residencyStatus === 'NON_RESIDENT' ? 'NON_RESIDENT' : 'RESIDENT',
          dependentsCount: Number(emp.dependentsCount ?? 0),
          enableSalaryTax: Boolean(emp.enableSalaryTax ?? true),
          enableSeniority: Boolean(emp.enableSeniority ?? true),
          baseSalaryAmount: '0',
          salaryCurrency: activeContract?.salaryCurrency === 'KHR' ? 'KHR' : 'USD',
          workedDaysInSemester: Number(emp.openingWorkedDaysInSemester ?? 0),
          opening6mWageHistoryKhr: openingWages,
          priorFdcGrossWagesTotalKhr: String(activeContract?.priorFdcGrossWagesTotal ?? '0'),
          currentFdcGrossWagesTotalKhr: '0',
          fringeBenefitAmountKhr: '0',
          loanDeductionKhr: '0',
          advanceDeductionKhr: '0',
          allowancesKhr: '0',
          overtimePayKhr: '0',
          bonusKhr: '0',
          bankCode: emp.bankCode ? String(emp.bankCode) : null,
          bankAccountMasked: null,
        };
      });
    }, tenantId);
  }

  async savePayrollRunAndTraces(
    input: SavePayrollRunInput,
  ): Promise<{ cycleId: string; savedPayslipCount: number; savedTraceCount: number }> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;

      await db.payslip.deleteMany({
        where: { tenantId: input.tenantId, cycleId: input.cycleId },
      });

      const payslipResult =
        input.payslips.length > 0
          ? await db.payslip.createMany({
              data: input.payslips.map((p) => ({
                cycleId: input.cycleId,
                payslipSeq: p.payslipSeq,
                tenantId: input.tenantId,
                employeeId: p.employeeId,
                currency: p.currency,
                grossPayEnc: p.grossPayEnc,
                nssfContributions: p.nssfContributions,
                gdtTosTax: p.gdtTosTax,
                fbtEmployerTax: p.fbtEmployerTax,
                seniorityIndemnity: p.seniorityIndemnity,
                fdcSeverance: p.fdcSeverance,
                loanDeduction: p.loanDeduction,
                advanceDeduction: p.advanceDeduction,
                netPay: p.netPay,
                netPayEnc: p.netPayEnc,
                netPayRoundedKhr: p.netPayRoundedKhr,
                snapshotSetHash: p.snapshotSetHash,
                status: p.status,
              })),
            })
          : { count: 0 };

      const traceResult =
        input.traces.length > 0
          ? await db.ruleExecutionTrace.createMany({
              data: input.traces.map((t) => ({
                snapshotId: t.snapshotId,
                traceSeq: t.traceSeq,
                tenantId: input.tenantId,
                moduleKey: 'PAYROLL',
                targetRecordId: t.targetRecordId,
                factsSummary: t.factsSummary,
                filterVerdict: t.filterVerdict,
                rankPosition: t.rankPosition,
                explainJson: t.explainJson,
              })),
              skipDuplicates: true,
            })
          : { count: 0 };

      await db.payrollCycle.update({
        where: { cycleId: input.cycleId },
        data: {
          cycleStatus: input.cycleStatus,
          totalDisbursement: input.totalDisbursement,
          approverId: input.approverId ?? null,
          lockedAt: input.cycleStatus === 'LOCKED' ? new Date() : undefined,
        },
      });

      return {
        cycleId: input.cycleId,
        savedPayslipCount: payslipResult.count,
        savedTraceCount: traceResult.count,
      };
    }, input.tenantId);
  }

  async findPreviousCycleTotals(
    tenantId: string,
    periodMonth: string,
  ): Promise<PreviousCycleTotals | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const previous = await db.payrollCycle.findFirst({
        where: {
          tenantId,
          periodMonth: { lt: periodMonth },
          cycleStatus: { in: ['CALCULATED', 'RECONCILED', 'APPROVED', 'LOCKED', 'PAID'] },
        },
        orderBy: { periodMonth: 'desc' },
      });

      if (!previous) {
        return null;
      }

      const cycleId = String(previous.cycleId);
      const agg = await db.payslip.aggregate({
        where: { tenantId, cycleId },
        _count: { payslipSeq: true },
        _sum: {
          gdtTosTax: true,
          seniorityIndemnity: true,
          fdcSeverance: true,
        },
      });

      const countObj = (agg._count as Record<string, unknown> | undefined) ?? {};
      const sumObj = (agg._sum as Record<string, unknown> | undefined) ?? {};

      return {
        cycleId,
        periodMonth: String(previous.periodMonth),
        cycleCode: String(previous.cycleCode),
        totalDisbursement: String(previous.totalDisbursement ?? '0'),
        payslipCount: Number(countObj.payslipSeq ?? 0),
        totalGdtTosTax: String(sumObj.gdtTosTax ?? '0'),
        totalSeniorityIndemnity: String(sumObj.seniorityIndemnity ?? '0'),
        totalFdcSeverance: String(sumObj.fdcSeverance ?? '0'),
      };
    }, tenantId);
  }

  async recordBankExportArtifact(
    input: BankExportArtifactInput,
  ): Promise<{ artifactId: string; batchId: string }> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;

      if (input.exportType === 'GL_JOURNAL') {
        await db.payrollCycle.update({
          where: { cycleId: input.cycleId },
          data: { glExportBatchId: input.batchId },
        });
      }

      const audit = await db.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.createdByUserId,
          actorKind: 'HUMAN',
          action: `PAYROLL_EXPORT_${input.exportType}`,
          entityType: 'PayrollCycle',
          entityId: input.cycleId,
          isStatutoryOverride: false,
          summaryEn: `Exported ${input.exportType} batch ${input.batchId} (${input.recordCount} records)`,
          beforeAfterJson: {
            batchId: input.batchId,
            exportType: input.exportType,
            bankCode: input.bankCode ?? null,
            objectKey: input.objectKey,
            recordCount: input.recordCount,
            totalAmountKhr: input.totalAmountKhr,
            sha256Checksum: input.sha256Checksum,
          },
        },
      });

      return {
        artifactId: String(audit.auditId),
        batchId: input.batchId,
      };
    }, input.tenantId);
  }
}
