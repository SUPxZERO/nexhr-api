import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  parseOpening6mWageHistory,
  type ApproveCyclePersistInput,
  BankExportArtifactInput,
  CreatePayGroupInput,
  CreatePayrollComponentInput,
  CreatePayrollCycleInput,
  IPayrollRepository,
  PayGroupRecord,
  PayrollComponentRecord,
  PayrollCycleSummary,
  PayrollEmployeeFact,
  PayslipDetailRecord,
  PayslipLineItemPersistRecord,
  PreviousCycleTotals,
  RuleTraceRecord,
  SavePayrollRunInput,
  StatutorySnapshotRecord,
} from '../interfaces/payroll.repository.interface';

interface PrismaLikeClient {
  knowledgeRuleSnapshot: {
    findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  };
  employee: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  };
  payGroup: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  payrollComponentDefinition: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  payrollCycle: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    update: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  payslip: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    createMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    update: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
    updateMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    aggregate: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  payslipLineItem: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    createMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  ruleExecutionTrace: {
    findFirst: (args: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
    createMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  wormAuditLog: {
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
}

function getCycleStartDate(periodMonth: string): Date {
  const match = /^(\d{4})-(\d{2})$/.exec(periodMonth.trim());
  if (!match) {
    return new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  return new Date(Date.UTC(year, month - 1, 1));
}

function maskAccountNumber(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, trimmed.length - 4))}${trimmed.slice(-4)}`;
}

@Injectable()
export class PrismaPayrollRepository implements IPayrollRepository {
  private readonly logger = new Logger(PrismaPayrollRepository.name);

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly encryption: FieldEncryptionService,
  ) {}

  private decryptField(value: unknown, fallback = '0'): string {
    if (typeof value !== 'string' || value.trim() === '') {
      return fallback;
    }
    try {
      return this.encryption.decrypt(value);
    } catch (err) {
      this.logger.warn(
        `Field decryption failed; returning fallback (${err instanceof Error ? err.message : String(err)})`,
      );
      return fallback;
    }
  }

  private mapPayGroup(row: Record<string, unknown>): PayGroupRecord {
    return {
      payGroupId: String(row.payGroupId),
      tenantId: String(row.tenantId),
      code: String(row.code),
      nameEn: String(row.nameEn),
      nameKh: String(row.nameKh),
      cycleType: String(row.cycleType),
      divisorMode: String(row.divisorMode),
      defaultCurrency: String(row.defaultCurrency),
      mtdTaxTrueUp: Boolean(row.mtdTaxTrueUp),
      minNetPayKhr: String(row.minNetPayKhr ?? '0'),
      version: Number(row.version ?? 1),
      createdAt: row.createdAt as Date,
    };
  }

  private mapComponent(row: Record<string, unknown>): PayrollComponentRecord {
    return {
      componentId: String(row.componentId),
      tenantId: String(row.tenantId),
      code: String(row.code),
      nameEn: String(row.nameEn),
      nameKh: String(row.nameKh),
      phase: String(row.phase),
      calcMode: String(row.calcMode),
      formulaAst: row.formulaAst ? String(row.formulaAst) : null,
      dependsOnCodes: Array.isArray(row.dependsOnCodes)
        ? (row.dependsOnCodes as unknown[]).map((c) => String(c))
        : [],
      currency: String(row.currency ?? 'KHR'),
      taxTreatment: String(row.taxTreatment ?? 'TAXABLE_TOS'),
      nssfIncludable: Boolean(row.nssfIncludable),
      seniorityBaseIncludable: Boolean(row.seniorityBaseIncludable),
      shortfallPolicy: String(row.shortfallPolicy ?? 'CARRY_FORWARD'),
      priorityOrder: Number(row.priorityOrder ?? 100),
      isSystemLocked: Boolean(row.isSystemLocked),
      isEnabled: Boolean(row.isEnabled ?? true),
      visibleOnPayslip: Boolean(row.visibleOnPayslip ?? true),
      version: Number(row.version ?? 1),
      status: String(row.status ?? 'PUBLISHED'),
      createdAt: row.createdAt as Date,
    };
  }

  private mapCycle(row: Record<string, unknown>): PayrollCycleSummary {
    const countObj = row._count as Record<string, unknown> | undefined;
    return {
      cycleId: String(row.cycleId),
      tenantId: String(row.tenantId),
      branchId: row.branchId ? String(row.branchId) : null,
      payGroupId: row.payGroupId ? String(row.payGroupId) : null,
      snapshotId: String(row.snapshotId),
      periodMonth: String(row.periodMonth),
      cycleCode: String(row.cycleCode),
      cycleType: String(row.cycleType),
      payCycleDays: Number(row.payCycleDays ?? 30),
      serviceStartDate: row.serviceStartDate as Date,
      serviceEndDate: row.serviceEndDate as Date,
      nbcUsdKhrRate: String(row.nbcUsdKhrRate),
      cycleStatus: String(row.cycleStatus),
      totalDisbursement: String(row.totalDisbursement ?? '0'),
      preparerId: String(row.preparerId),
      approverId: row.approverId ? String(row.approverId) : null,
      glExportBatchId: row.glExportBatchId ? String(row.glExportBatchId) : null,
      lockedAt: (row.lockedAt as Date | null) ?? null,
      createdAt: row.createdAt as Date,
      updatedAt: row.updatedAt as Date,
      payslipCount: countObj ? Number(countObj.payslips ?? 0) : undefined,
    };
  }

  private mapPayslipDetail(
    row: Record<string, unknown>,
    lineItems: PayslipLineItemPersistRecord[] = [],
  ): PayslipDetailRecord {
    const tenant = (row.tenant as Record<string, unknown> | undefined) ?? {};
    const employee = (row.employee as Record<string, unknown> | undefined) ?? {};
    const department = (employee.department as Record<string, unknown> | undefined) ?? {};
    const contracts = (employee.contracts as Array<Record<string, unknown>> | undefined) ?? [];
    const activeContract = contracts[0];
    const cycle = (row.payrollCycle as Record<string, unknown> | undefined) ?? {};
    const bankAccountPlain = employee.bankAccountEnc
      ? this.decryptField(employee.bankAccountEnc, '')
      : null;

    return {
      payslipId: `${String(row.cycleId)}:${Number(row.payslipSeq)}`,
      cycleId: String(row.cycleId),
      payslipSeq: Number(row.payslipSeq),
      tenantId: String(row.tenantId),
      companyNameEn: tenant.companyName ? String(tenant.companyName) : null,
      companyNameKh: tenant.khmerName ? String(tenant.khmerName) : null,
      employeeId: String(row.employeeId),
      employeeUserId: employee.userId ? String(employee.userId) : null,
      employeeCode: String(employee.employeeCode ?? ''),
      fullNameEn: String(employee.fullNameEn ?? ''),
      fullNameKh: String(employee.fullNameKh ?? ''),
      departmentName: department.deptName ? String(department.deptName) : null,
      positionTitle: employee.positionTitle ? String(employee.positionTitle) : null,
      contractType: activeContract?.contractType ? String(activeContract.contractType) : null,
      nssfId: employee.nssfId ? String(employee.nssfId) : null,
      bankCode: employee.bankCode ? String(employee.bankCode) : null,
      bankAccountMasked: maskAccountNumber(bankAccountPlain),
      periodMonth: String(cycle.periodMonth ?? ''),
      nbcUsdKhrRate: String(cycle.nbcUsdKhrRate ?? '0'),
      currency: String(row.currency ?? 'KHR'),
      grossPayKhr: this.decryptField(row.grossPayEnc, '0'),
      nssfContributions: (row.nssfContributions as Record<string, unknown>) ?? {},
      gdtTosTax: String(row.gdtTosTax ?? '0'),
      fbtEmployerTax: String(row.fbtEmployerTax ?? '0'),
      seniorityIndemnity: String(row.seniorityIndemnity ?? '0'),
      fdcSeverance: String(row.fdcSeverance ?? '0'),
      loanDeduction: String(row.loanDeduction ?? '0'),
      advanceDeduction: String(row.advanceDeduction ?? '0'),
      netPay: String(row.netPay ?? '0'),
      netPayRoundedKhr: String(row.netPayRoundedKhr ?? '0'),
      snapshotSetHash: row.snapshotSetHash ? String(row.snapshotSetHash) : null,
      status: String(row.status ?? 'CALCULATED'),
      pdfObjectKey: row.pdfObjectKey ? String(row.pdfObjectKey) : null,
      isReversed: Boolean(row.isReversed),
      createdAt: row.createdAt as Date,
      lineItems,
    };
  }

  private mapLineItem(row: Record<string, unknown>): PayslipLineItemPersistRecord {
    return {
      payslipSeq: Number(row.payslipSeq),
      lineSeq: Number(row.lineSeq),
      componentCode: String(row.componentCode),
      componentVer: Number(row.componentVer ?? 1),
      phase: String(row.phase) as PayslipLineItemPersistRecord['phase'],
      qty: String(row.qty ?? '1'),
      rate: String(row.rate ?? '0'),
      currency: String(row.currency ?? 'KHR'),
      amountNative: String(row.amountNative ?? '0'),
      amountKhr: String(row.amountKhr ?? '0'),
      fxRate: String(row.fxRate ?? '0'),
      explainText: row.explainText ? String(row.explainText) : null,
    };
  }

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
    periodMonth: string,
  ): Promise<PayrollEmployeeFact[]> {
    const cycleStartDate = getCycleStartDate(periodMonth);

    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const employees = await db.employee.findMany({
        where: {
          tenantId,
          OR: [
            { status: { in: ['ACTIVE', 'PROBATION', 'OFFBOARDING'] } },
            {
              status: 'TERMINATED',
              terminationDate: { gte: cycleStartDate },
            },
          ],
        },
        include: {
          department: {
            select: { deptName: true },
          },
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
        const department = (emp.department as Record<string, unknown> | undefined) ?? {};
        const openingWages = parseOpening6mWageHistory(emp.opening6mWageHistory);
        const decryptedBaseSalary = this.decryptField(activeContract?.baseSalaryEnc, '0');
        const bankAccountPlain = emp.bankAccountEnc
          ? this.decryptField(emp.bankAccountEnc, '')
          : null;

        return {
          employeeId: String(emp.employeeId),
          employeeCode: String(emp.employeeCode),
          fullNameEn: String(emp.fullNameEn),
          fullNameKh: String(emp.fullNameKh),
          departmentName: department.deptName ? String(department.deptName) : undefined,
          contractType: activeContract?.contractType === 'FDC' ? 'FDC' : 'UDC',
          residencyStatus: emp.residencyStatus === 'NON_RESIDENT' ? 'NON_RESIDENT' : 'RESIDENT',
          dependentsCount: Number(emp.dependentsCount ?? 0),
          enableSalaryTax: Boolean(emp.enableSalaryTax ?? true),
          enableSeniority: Boolean(emp.enableSeniority ?? true),
          baseSalaryAmount: decryptedBaseSalary,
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
          bankAccountMasked: maskAccountNumber(bankAccountPlain),
          nssfId: emp.nssfId ? String(emp.nssfId) : null,
        };
      });
    }, tenantId);
  }

  async savePayrollRunAndTraces(
    input: SavePayrollRunInput,
  ): Promise<{
    cycleId: string;
    savedPayslipCount: number;
    savedTraceCount: number;
    savedLineItemCount: number;
  }> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;

      await db.payslipLineItem.deleteMany({
        where: { tenantId: input.tenantId, cycleId: input.cycleId },
      });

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

      const lineItems = input.lineItems ?? [];
      const lineItemResult =
        lineItems.length > 0
          ? await db.payslipLineItem.createMany({
              data: lineItems.map((li) => ({
                tenantId: input.tenantId,
                cycleId: input.cycleId,
                payslipSeq: li.payslipSeq,
                lineSeq: li.lineSeq,
                componentCode: li.componentCode,
                componentVer: li.componentVer,
                phase: li.phase,
                qty: li.qty,
                rate: li.rate,
                currency: li.currency,
                amountNative: li.amountNative,
                amountKhr: li.amountKhr,
                fxRate: li.fxRate,
                explainText: li.explainText,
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
          nbcUsdKhrRate: input.nbcUsdKhrRate,
          approverId: input.approverId ?? null,
          lockedAt: input.cycleStatus === 'LOCKED' ? new Date() : undefined,
        },
      });

      return {
        cycleId: input.cycleId,
        savedPayslipCount: payslipResult.count,
        savedTraceCount: traceResult.count,
        savedLineItemCount: lineItemResult.count,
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

  async listPayGroups(tenantId: string): Promise<PayGroupRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const rows = await db.payGroup.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
      });
      return rows.map((r) => this.mapPayGroup(r));
    }, tenantId);
  }

  async createPayGroup(input: CreatePayGroupInput): Promise<PayGroupRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const created = await db.payGroup.create({
        data: {
          tenantId: input.tenantId,
          code: input.code,
          nameEn: input.nameEn,
          nameKh: input.nameKh,
          cycleType: input.cycleType ?? 'MONTHLY',
          divisorMode: input.divisorMode ?? 'FIXED_26',
          defaultCurrency: input.defaultCurrency ?? 'USD',
          mtdTaxTrueUp: input.mtdTaxTrueUp ?? true,
          minNetPayKhr: input.minNetPayKhr ?? '0',
        },
      });
      return this.mapPayGroup(created);
    }, input.tenantId);
  }

  async listComponents(tenantId: string): Promise<PayrollComponentRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const rows = await db.payrollComponentDefinition.findMany({
        where: { tenantId },
        orderBy: [{ priorityOrder: 'asc' }, { code: 'asc' }],
      });
      return rows.map((r) => this.mapComponent(r));
    }, tenantId);
  }

  async createComponent(input: CreatePayrollComponentInput): Promise<PayrollComponentRecord> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const created = await db.payrollComponentDefinition.create({
        data: {
          tenantId: input.tenantId,
          code: input.code,
          nameEn: input.nameEn,
          nameKh: input.nameKh,
          phase: input.phase,
          calcMode: input.calcMode,
          formulaAst: input.formulaAst ?? null,
          dependsOnCodes: input.dependsOnCodes ?? [],
          currency: input.currency ?? 'KHR',
          taxTreatment: input.taxTreatment ?? 'TAXABLE_TOS',
          nssfIncludable: input.nssfIncludable ?? false,
          seniorityBaseIncludable: input.seniorityBaseIncludable ?? false,
          shortfallPolicy: input.shortfallPolicy ?? 'CARRY_FORWARD',
          priorityOrder: input.priorityOrder ?? 100,
          visibleOnPayslip: input.visibleOnPayslip ?? true,
        },
      });
      return this.mapComponent(created);
    }, input.tenantId);
  }

  async listCycles(tenantId: string): Promise<PayrollCycleSummary[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const rows = await db.payrollCycle.findMany({
        where: { tenantId },
        orderBy: [{ periodMonth: 'desc' }, { cycleCode: 'asc' }],
        include: {
          _count: { select: { payslips: true } },
        },
      });
      return rows.map((r) => this.mapCycle(r));
    }, tenantId);
  }

  async findCycleById(tenantId: string, cycleId: string): Promise<PayrollCycleSummary | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const row = await db.payrollCycle.findFirst({
        where: { tenantId, cycleId },
        include: {
          _count: { select: { payslips: true } },
        },
      });
      return row ? this.mapCycle(row) : null;
    }, tenantId);
  }

  async createCycle(input: CreatePayrollCycleInput): Promise<PayrollCycleSummary> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const existing = await db.payrollCycle.findFirst({
        where: {
          tenantId: input.tenantId,
          periodMonth: input.periodMonth,
          cycleCode: input.cycleCode,
        },
      });
      if (existing) {
        throw new ConflictException(
          `Payroll cycle already exists for period ${input.periodMonth} and code ${input.cycleCode}`,
        );
      }
      const created = await db.payrollCycle.create({
        data: {
          tenantId: input.tenantId,
          branchId: input.branchId ?? null,
          payGroupId: input.payGroupId ?? null,
          snapshotId: input.snapshotId,
          periodMonth: input.periodMonth,
          cycleCode: input.cycleCode,
          cycleType: input.cycleType ?? 'MONTHLY',
          payCycleDays: input.payCycleDays ?? 30,
          serviceStartDate: input.serviceStartDate,
          serviceEndDate: input.serviceEndDate,
          nbcUsdKhrRate: input.nbcUsdKhrRate,
          cycleStatus: 'DRAFT',
          totalDisbursement: '0',
          preparerId: input.preparerId,
        },
        include: {
          _count: { select: { payslips: true } },
        },
      });
      return this.mapCycle(created);
    }, input.tenantId);
  }

  async approveCycleAndAudit(
    input: ApproveCyclePersistInput,
  ): Promise<{
    cycleId: string;
    cycleStatus: 'LOCKED';
    approverId: string;
    lockedAt: Date;
    auditId: string;
  }> {
    const lockedAt = new Date();
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      await db.payrollCycle.update({
        where: { cycleId: input.cycleId },
        data: {
          cycleStatus: 'LOCKED',
          approverId: input.approverId,
          lockedAt,
        },
      });

      await db.payslip.updateMany({
        where: { tenantId: input.tenantId, cycleId: input.cycleId },
        data: { status: 'LOCKED' },
      });

      const audit = await db.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.approverId,
          actorKind: 'HUMAN',
          action: 'PAYROLL_CYCLE_APPROVED_LOCKED',
          entityType: 'PayrollCycle',
          entityId: input.cycleId,
          isStatutoryOverride: false,
          summaryEn: input.summaryEn,
          beforeAfterJson: {
            preparerId: input.preparerId,
            approverId: input.approverId,
            cycleStatus: 'LOCKED',
            lockedAt: lockedAt.toISOString(),
          },
        },
      });

      return {
        cycleId: input.cycleId,
        cycleStatus: 'LOCKED',
        approverId: input.approverId,
        lockedAt,
        auditId: String(audit.auditId),
      };
    }, input.tenantId);
  }

  async listPayslipsForCycle(tenantId: string, cycleId: string): Promise<PayslipDetailRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const rows = await db.payslip.findMany({
        where: { tenantId, cycleId },
        orderBy: { payslipSeq: 'asc' },
        include: {
          tenant: {
            select: { companyName: true, khmerName: true },
          },
          employee: {
            select: {
              userId: true,
              employeeCode: true,
              fullNameEn: true,
              fullNameKh: true,
              nssfId: true,
              bankCode: true,
              bankAccountEnc: true,
              department: { select: { deptName: true } },
              contracts: {
                where: { status: 'RUNNING' },
                orderBy: { validFrom: 'desc' },
                take: 1,
                select: { contractType: true },
              },
            },
          },
          payrollCycle: {
            select: { periodMonth: true, nbcUsdKhrRate: true },
          },
        },
      });
      const allLines = await db.payslipLineItem.findMany({
        where: { tenantId, cycleId },
        orderBy: [{ payslipSeq: 'asc' }, { lineSeq: 'asc' }],
      });
      const linesBySeq = new Map<number, PayslipLineItemPersistRecord[]>();
      for (const lineRow of allLines) {
        const mapped = this.mapLineItem(lineRow);
        const list = linesBySeq.get(mapped.payslipSeq) ?? [];
        list.push(mapped);
        linesBySeq.set(mapped.payslipSeq, list);
      }

      return rows.map((r) =>
        this.mapPayslipDetail(r, linesBySeq.get(Number(r.payslipSeq)) ?? []),
      );
    }, tenantId);
  }

  async listPayslipsForUser(tenantId: string, userId: string): Promise<PayslipDetailRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const employee = await db.employee.findFirst({
        where: { tenantId, userId },
        select: { employeeId: true },
      });
      if (!employee) {
        return [];
      }
      const rows = await db.payslip.findMany({
        where: { tenantId, employeeId: String(employee.employeeId) },
        orderBy: { createdAt: 'desc' },
        include: {
          tenant: {
            select: { companyName: true, khmerName: true },
          },
          employee: {
            select: {
              userId: true,
              employeeCode: true,
              fullNameEn: true,
              fullNameKh: true,
              nssfId: true,
              bankCode: true,
              bankAccountEnc: true,
              department: { select: { deptName: true } },
              contracts: {
                where: { status: 'RUNNING' },
                orderBy: { validFrom: 'desc' },
                take: 1,
                select: { contractType: true },
              },
            },
          },
          payrollCycle: {
            select: { periodMonth: true, nbcUsdKhrRate: true },
          },
        },
      });
      return rows.map((r) => this.mapPayslipDetail(r, []));
    }, tenantId);
  }

  async findPayslipDetail(
    tenantId: string,
    cycleId: string,
    payslipSeq: number,
  ): Promise<PayslipDetailRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const row = await db.payslip.findFirst({
        where: { tenantId, cycleId, payslipSeq },
        include: {
          tenant: {
            select: { companyName: true, khmerName: true },
          },
          employee: {
            select: {
              userId: true,
              employeeCode: true,
              fullNameEn: true,
              fullNameKh: true,
              nssfId: true,
              bankCode: true,
              bankAccountEnc: true,
              department: { select: { deptName: true } },
              contracts: {
                where: { status: 'RUNNING' },
                orderBy: { validFrom: 'desc' },
                take: 1,
                select: { contractType: true },
              },
            },
          },
          payrollCycle: {
            select: { periodMonth: true, nbcUsdKhrRate: true },
          },
        },
      });
      if (!row) {
        return null;
      }
      const lineRows = await db.payslipLineItem.findMany({
        where: { tenantId, cycleId, payslipSeq },
        orderBy: { lineSeq: 'asc' },
      });
      return this.mapPayslipDetail(
        row,
        lineRows.map((l) => this.mapLineItem(l)),
      );
    }, tenantId);
  }

  async findPayslipTrace(
    tenantId: string,
    snapshotId: string | null,
    employeeId: string,
  ): Promise<RuleTraceRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const row = await db.ruleExecutionTrace.findFirst({
        where: {
          tenantId,
          moduleKey: 'PAYROLL',
          targetRecordId: employeeId,
          ...(snapshotId ? { snapshotId } : {}),
        },
        orderBy: { executedAt: 'desc' },
      });
      if (!row) {
        return null;
      }
      return {
        snapshotId: String(row.snapshotId),
        traceSeq: Number(row.traceSeq),
        targetRecordId: String(row.targetRecordId),
        factsSummary: (row.factsSummary as Record<string, unknown>) ?? {},
        filterVerdict: String(row.filterVerdict),
        rankPosition: row.rankPosition === null || row.rankPosition === undefined ? null : Number(row.rankPosition),
        explainJson: (row.explainJson as Record<string, unknown>) ?? {},
        executedAt: row.executedAt as Date,
      };
    }, tenantId);
  }

  async updatePayslipPdfKey(
    tenantId: string,
    cycleId: string,
    payslipSeq: number,
    pdfObjectKey: string,
  ): Promise<void> {
    await this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      await db.payslip.update({
        where: { cycleId_payslipSeq: { cycleId, payslipSeq } },
        data: { pdfObjectKey },
      });
    }, tenantId);
  }
}
