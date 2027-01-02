import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import {
  unwrapUnitOfWork,
  type UnitOfWork,
} from '../../../../common/types/unit-of-work';
import { TenantPrismaService } from '../../../../core/prisma/tenant-prisma.service';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  parseOpening6mWageHistory,
  type ActorEmployeeScopeRecord,
  type ApprovedPayrollAdjustmentFact,
  type ApproveCyclePersistInput,
  type ApproveCyclePersistResult,
  type BankExportArtifactInput,
  type CreateForwardPayrollAdjustmentInput,
  type CreatePayGroupInput,
  type CreatePayrollComponentInput,
  type CreatePayrollCycleInput,
  type DynamicContractComponentFact,
  type EmployeeDisbursementAccountRecord,
  type GlAccountMappingRecord,
  type IPayrollRepository,
  type MarkCyclePaidPersistInput,
  type MarkCyclePaidPersistResult,
  type PayGroupRecord,
  type PayrollAdjustmentRecord,
  type PayrollComponentRecord,
  type PayrollCycleExportAggregate,
  type PayrollCycleSummary,
  type PayrollEmployeeFact,
  type PayslipDetailRecord,
  type PayslipLineItemPersistRecord,
  type PreviousCycleTotals,
  type RecordPayrollWormAuditInput,
  type RuleTraceRecord,
  type SaveFinalSettlementInput,
  type SavePayrollRunInput,
  type SoloOwnerOverrideEligibilityRecord,
  type StatutorySnapshotRecord,
} from '../interfaces/payroll.repository.interface';

interface PrismaLikeClient {
  $queryRaw?: <T = unknown>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<T>;
  $executeRaw?: (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<number>;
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
  contractComponentAssignment?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  countableMetricDefinition?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  employeeMetricEntry?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  payrollAdjustment?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    create?: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  deductionCarryForward?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  dailyAttendanceSummary?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    updateMany?: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  savedDailySchedule?: {
    updateMany?: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  leaveRequest?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  leaveBalance?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  staffAdvance?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    update: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  staffAdvanceDeduction?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    deleteMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
  glAccountMapping?: {
    findMany: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
  };
  glExportBatch?: {
    upsert: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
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
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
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
    findMany?: (args: Record<string, unknown>) => Promise<Array<Record<string, unknown>>>;
    deleteMany?: (args: Record<string, unknown>) => Promise<{ count: number }>;
    createMany: (args: Record<string, unknown>) => Promise<{ count: number }>;
  };
  wormAuditLog: {
    create: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  };
}

function getPeriodBoundsUtc(periodMonth: string): { start: Date; end: Date } {
  const match = /^(\d{4})-(\d{2})$/.exec(periodMonth.trim());
  if (!match) {
    const now = new Date();
    return {
      start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      end: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)),
    };
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 0)),
  };
}

function toUtcDateOnly(value: Date | string): Date {
  const d = value instanceof Date ? value : new Date(value);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function toUtcEndOfDay(dateOnly: Date): Date {
  return new Date(
    Date.UTC(
      dateOnly.getUTCFullYear(),
      dateOnly.getUTCMonth(),
      dateOnly.getUTCDate(),
      23,
      59,
      59,
      999,
    ),
  );
}

function countCalendarDaysInclusive(start: Date, end: Date): number {
  const diffMs = end.getTime() - start.getTime();
  if (diffMs < 0) return 0;
  return Math.floor(diffMs / 86_400_000) + 1;
}

/**
 * Counts Monday..Saturday working days (excluding Sunday = 0) in `[start, end]`,
 * matching Cambodia Labor Law Art. 115 6-day / 26-day monthly payroll schedule.
 */
function countMonSatWorkingDaysInclusive(start: Date, end: Date): number {
  if (end.getTime() < start.getTime()) return 0;
  let count = 0;
  const cursor = new Date(start.getTime());
  while (cursor.getTime() <= end.getTime()) {
    if (cursor.getUTCDay() !== 0) {
      count += 1;
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return count;
}

/**
 * Computes completed whole months of service between `hireDate` and `referenceEndDate`
 * (treating the end of a month, e.g. `2026-08-01` .. `2026-11-30`, as 4 full months).
 */
export function computeTenureMonthsUtc(hireDate: Date, referenceEndDate: Date): number {
  const hire = toUtcDateOnly(hireDate);
  const endPlusOne = new Date(toUtcDateOnly(referenceEndDate).getTime() + 86_400_000);
  if (endPlusOne.getTime() <= hire.getTime()) {
    return 0;
  }
  let months =
    (endPlusOne.getUTCFullYear() - hire.getUTCFullYear()) * 12 +
    (endPlusOne.getUTCMonth() - hire.getUTCMonth());
  if (endPlusOne.getUTCDate() < hire.getUTCDate()) {
    months -= 1;
  }
  return Math.max(0, months);
}

export function requireValidFxRate(rawRate: unknown, context: string): Decimal {
  const normalized =
    rawRate === null || rawRate === undefined ? '' : String(rawRate).trim();
  if (!normalized) {
    throw new UnprocessableEntityException({
      code: 'MISSING_NBC_FX_RATE',
      message: `MISSING_NBC_FX_RATE: NBC USD/KHR exchange rate is required for ${context}.`,
    });
  }
  let parsed: Decimal;
  try {
    parsed = new Decimal(normalized);
  } catch {
    throw new UnprocessableEntityException({
      code: 'MISSING_NBC_FX_RATE',
      message: `MISSING_NBC_FX_RATE: Invalid NBC USD/KHR exchange rate "${normalized}" for ${context}.`,
    });
  }
  if (!parsed.isFinite() || parsed.lte(0)) {
    throw new UnprocessableEntityException({
      code: 'MISSING_NBC_FX_RATE',
      message: `MISSING_NBC_FX_RATE: NBC USD/KHR exchange rate must be a finite positive number for ${context} (got "${normalized}").`,
    });
  }
  return parsed;
}

export function computeMidPeriodProration(params: {
  periodStart: Date;
  periodEnd: Date;
  hireDate: Date;
  terminationDate: Date | null;
  divisorMode: string;
}): {
  prorated: boolean;
  ratio: Decimal;
  activeDays: number;
  divisorDays: number;
} {
  const pStart = toUtcDateOnly(params.periodStart);
  const pEnd = toUtcDateOnly(params.periodEnd);
  const hire = toUtcDateOnly(params.hireDate);
  const term = params.terminationDate ? toUtcDateOnly(params.terminationDate) : null;

  const isMidHire = hire.getTime() > pStart.getTime();
  const isMidExit = term !== null && term.getTime() <= pEnd.getTime();

  const mode = params.divisorMode || 'FIXED_26';
  const resolveDivisor = (): number => {
    if (mode === 'CALENDAR_DAYS') {
      return Math.max(1, countCalendarDaysInclusive(pStart, pEnd));
    }
    if (mode === 'SCHEDULED_WORKING_DAYS') {
      return Math.max(1, countMonSatWorkingDaysInclusive(pStart, pEnd));
    }
    return 26;
  };

  const divisorDays = resolveDivisor();
  if (!isMidHire && !isMidExit) {
    return {
      prorated: false,
      ratio: new Decimal('1'),
      activeDays: divisorDays,
      divisorDays,
    };
  }

  const activeStart = isMidHire ? hire : pStart;
  const activeEnd = term && term.getTime() < pEnd.getTime() ? term : pEnd;

  // If active window covers the full [pStart, pEnd] (e.g. terminated on last day of month with hire <= start)
  if (
    activeStart.getTime() === pStart.getTime() &&
    activeEnd.getTime() === pEnd.getTime()
  ) {
    return {
      prorated: false,
      ratio: new Decimal('1'),
      activeDays: divisorDays,
      divisorDays,
    };
  }

  if (activeStart.getTime() > activeEnd.getTime()) {
    return {
      prorated: true,
      ratio: new Decimal('0'),
      activeDays: 0,
      divisorDays,
    };
  }

  let activeDays: number;
  if (mode === 'CALENDAR_DAYS') {
    activeDays = countCalendarDaysInclusive(activeStart, activeEnd);
  } else if (mode === 'SCHEDULED_WORKING_DAYS') {
    activeDays = countMonSatWorkingDaysInclusive(activeStart, activeEnd);
  } else {
    activeDays = Math.min(26, countMonSatWorkingDaysInclusive(activeStart, activeEnd));
  }

  const ratio = Decimal.min(
    new Decimal('1'),
    new Decimal(activeDays).div(divisorDays),
  );
  return {
    prorated: true,
    ratio,
    activeDays,
    divisorDays,
  };
}

function maskAccountNumber(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 4) return '****';
  return `${'*'.repeat(Math.max(4, trimmed.length - 4))}${trimmed.slice(-4)}`;
}

const ROUND0 = (d: Decimal) => d.toDecimalPlaces(0, Decimal.ROUND_HALF_EVEN);

@Injectable()
export class PrismaPayrollRepository implements IPayrollRepository {
  private readonly logger = new Logger(PrismaPayrollRepository.name);

  constructor(
    private readonly tenantPrisma: TenantPrismaService,
    private readonly encryption: FieldEncryptionService,
  ) {}

  private decryptField(
    value: unknown,
    fallback = '0',
    aadContext?: { tenantId: string; table: string; column: string },
  ): string {
    if (typeof value !== 'string' || value.trim() === '') {
      return fallback;
    }
    try {
      const aad = aadContext
        ? FieldEncryptionService.formatAad(
            aadContext.tenantId,
            aadContext.table,
            aadContext.column,
          )
        : undefined;
      return this.encryption.decrypt(value, aad);
    } catch (err) {
      this.logger.warn(
        `Field decryption failed; returning fallback (${err instanceof Error ? err.message : String(err)})`,
      );
      return fallback;
    }
  }

  private mapSnapshot(row: Record<string, unknown>): StatutorySnapshotRecord {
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
      soloOwnerOverride: Boolean(row.soloOwnerOverride ?? false),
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
    const tenantId = String(row.tenantId);
    const tenant = (row.tenant as Record<string, unknown> | undefined) ?? {};
    const employee = (row.employee as Record<string, unknown> | undefined) ?? {};
    const branch = (employee.branch as Record<string, unknown> | undefined) ?? {};
    const department = (employee.department as Record<string, unknown> | undefined) ?? {};
    const contracts = (employee.contracts as Array<Record<string, unknown>> | undefined) ?? [];
    const activeContract =
      contracts.find((c) => c.status === 'RUNNING') ?? contracts[0];
    const cycle = (row.payrollCycle as Record<string, unknown> | undefined) ?? {};
    const bankAccountPlain = employee.bankAccountEnc
      ? this.decryptField(employee.bankAccountEnc, '', {
          tenantId,
          table: 'employees',
          column: 'bank_account_enc',
        })
      : null;

    return {
      payslipId: `${String(row.cycleId)}:${Number(row.payslipSeq)}`,
      cycleId: String(row.cycleId),
      payslipSeq: Number(row.payslipSeq),
      tenantId,
      companyNameEn: tenant.companyName ? String(tenant.companyName) : null,
      companyNameKh: tenant.khmerName ? String(tenant.khmerName) : null,
      employeeId: String(row.employeeId),
      employeeUserId: employee.userId ? String(employee.userId) : null,
      employeeCode: String(employee.employeeCode ?? ''),
      fullNameEn: String(employee.fullNameEn ?? ''),
      fullNameKh: String(employee.fullNameKh ?? ''),
      branchId: employee.branchId ? String(employee.branchId) : null,
      branchName: branch.branchName ? String(branch.branchName) : null,
      departmentId: employee.departmentId ? String(employee.departmentId) : null,
      departmentName: department.deptName ? String(department.deptName) : null,
      employeeManagerId: employee.managerId ? String(employee.managerId) : null,
      positionTitle: employee.positionTitle ? String(employee.positionTitle) : null,
      contractType: activeContract?.contractType ? String(activeContract.contractType) : null,
      nssfId: employee.nssfId ? String(employee.nssfId) : null,
      bankCode: employee.bankCode ? String(employee.bankCode) : null,
      bankAccountMasked: maskAccountNumber(bankAccountPlain),
      periodMonth: String(cycle.periodMonth ?? ''),
      nbcUsdKhrRate: String(cycle.nbcUsdKhrRate ?? '0'),
      currency: String(row.currency ?? 'KHR'),
      grossPayKhr: this.decryptField(row.grossPayEnc, '0', {
        tenantId,
        table: 'payslips',
        column: 'gross_pay_enc',
      }),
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
      lockedAt: (cycle.lockedAt as Date | null) ?? null,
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
      adjustmentId: row.adjustmentId ? String(row.adjustmentId) : null,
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

      return row ? this.mapSnapshot(row) : null;
    }, tenantId);
  }

  async findSnapshotById(
    tenantId: string,
    snapshotId: string,
  ): Promise<StatutorySnapshotRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const row = await db.knowledgeRuleSnapshot.findFirst({
        where: {
          tenantId,
          snapshotId,
          moduleKey: 'PAYROLL',
          status: { in: ['PUBLISHED', 'FROZEN', 'SUPERSEDED'] },
        },
      });
      return row ? this.mapSnapshot(row) : null;
    }, tenantId);
  }

  async loadPayrollFacts(
    tenantId: string,
    cycleId: string,
    periodMonth: string,
    fxRateKhr?: string,
  ): Promise<PayrollEmployeeFact[]> {
    const fallbackBounds = getPeriodBoundsUtc(periodMonth);

    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const cycle = cycleId
        ? await db.payrollCycle.findFirst({ where: { tenantId, cycleId } })
        : null;

      const periodStart = cycle?.serviceStartDate
        ? toUtcDateOnly(cycle.serviceStartDate as Date)
        : fallbackBounds.start;
      const periodEnd = cycle?.serviceEndDate
        ? toUtcDateOnly(cycle.serviceEndDate as Date)
        : fallbackBounds.end;
      const periodEndEod = toUtcEndOfDay(periodEnd);

      const safeFx = requireValidFxRate(
        fxRateKhr?.trim() || cycle?.nbcUsdKhrRate,
        `loadPayrollFacts(cycleId=${cycleId || 'none'}, periodMonth=${periodMonth})`,
      );

      const payGroups = await db.payGroup.findMany({ where: { tenantId } });
      const payGroupById = new Map<string, PayGroupRecord>();
      for (const pg of payGroups) {
        const mapped = this.mapPayGroup(pg);
        payGroupById.set(mapped.payGroupId, mapped);
      }

      const cycleBranchId = cycle?.branchId ? String(cycle.branchId) : null;
      const cyclePayGroupId = cycle?.payGroupId ? String(cycle.payGroupId) : null;

      const employees = await db.employee.findMany({
        where: {
          tenantId,
          ...(cycleBranchId ? { branchId: cycleBranchId } : {}),
          ...(cyclePayGroupId ? { payGroupId: cyclePayGroupId } : {}),
          hireDate: { lte: periodEnd },
          OR: [
            {
              status: { in: ['ACTIVE', 'PROBATION', 'OFFBOARDING'] },
              terminationDate: null,
            },
            {
              status: { in: ['ACTIVE', 'PROBATION', 'OFFBOARDING'] },
              terminationDate: { gte: periodStart },
            },
            {
              status: 'TERMINATED',
              terminationDate: { gte: periodStart },
            },
          ],
        },
        include: {
          department: {
            select: { deptName: true },
          },
          contracts: {
            where: {
              tenantId,
              status: { in: ['RUNNING', 'TERMINATED', 'EXPIRED'] },
              validFrom: { lte: periodEnd },
              OR: [{ validTo: null }, { validTo: { gte: periodStart } }],
            },
            orderBy: { validFrom: 'desc' },
          },
        },
      });

      const employeeIds = employees.map((e) => String(e.employeeId));
      if (employeeIds.length === 0) {
        return [];
      }

      // 1. Period-scoped finalized/approved DailyAttendanceSummary rows
      const attendanceByEmp = new Map<
        string,
        {
          dayOtMin: number;
          nightOtMin: number;
          nightDiffMin: number;
          holidayOtMin: number;
        }
      >();
      if (db.dailyAttendanceSummary) {
        const summaryRows = await db.dailyAttendanceSummary.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            workDate: { gte: periodStart, lte: periodEnd },
            status: { in: ['FINALIZED', 'APPROVED', 'LOCKED'] },
          },
          orderBy: [{ workDate: 'asc' }, { version: 'desc' }],
        });
        const seenEmpDate = new Set<string>();
        for (const s of summaryRows) {
          const empId = String(s.employeeId);
          const dateKey = `${empId}|${toUtcDateOnly(s.workDate as Date).toISOString().slice(0, 10)}`;
          if (seenEmpDate.has(dateKey)) continue;
          seenEmpDate.add(dateKey);

          const agg = attendanceByEmp.get(empId) ?? {
            dayOtMin: 0,
            nightOtMin: 0,
            nightDiffMin: 0,
            holidayOtMin: 0,
          };
          agg.dayOtMin += Number(s.dayOtMinutes ?? 0);
          agg.nightOtMin += Number(s.nightOt2205Minutes ?? 0);
          agg.nightDiffMin += Number(s.night2205NormalMinutes ?? 0);
          agg.holidayOtMin += Number(s.holidayOtMinutes ?? 0);
          attendanceByEmp.set(empId, agg);
        }
      }

      // 2. Period-scoped approved LeaveRequests (Unpaid & 3-tier Sick Leave) + LeaveBalance (AL encashment)
      const unpaidDaysByEmp = new Map<string, Decimal>();
      const sickTierWeightByEmp = new Map<string, Decimal>();
      if (db.leaveRequest) {
        const leaveRows = await db.leaveRequest.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            status: 'APPROVED',
            startDate: { lte: periodEndEod },
            endDate: { gte: periodStart },
          },
          include: {
            leaveTypeRef: { select: { code: true, isPaid: true } },
          },
          orderBy: { startDate: 'asc' },
        });

        const sickEmpIds = Array.from(
          new Set(
            leaveRows
              .filter((lr) => {
                const lt = (lr.leaveTypeRef as Record<string, unknown> | undefined) ?? {};
                return String(lt.code ?? lr.leaveType) === 'SL';
              })
              .map((lr) => String(lr.employeeId)),
          ),
        );

        const priorSickDaysByEmp = new Map<string, number>();
        if (sickEmpIds.length > 0) {
          const yearStart = new Date(Date.UTC(periodStart.getUTCFullYear(), 0, 1));
          const priorSickRows = await db.leaveRequest.findMany({
            where: {
              tenantId,
              employeeId: { in: sickEmpIds },
              leaveType: 'SL',
              status: 'APPROVED',
              startDate: { gte: yearStart, lt: periodStart },
            },
          });
          for (const ps of priorSickRows) {
            const empId = String(ps.employeeId);
            priorSickDaysByEmp.set(
              empId,
              (priorSickDaysByEmp.get(empId) ?? 0) +
                Math.round(Number(ps.totalDays ?? 0)),
            );
          }
        }

        for (const lr of leaveRows) {
          const empId = String(lr.employeeId);
          const lt = (lr.leaveTypeRef as Record<string, unknown> | undefined) ?? {};
          const code = String(lt.code ?? lr.leaveType);
          const isPaid = lt.isPaid !== undefined ? Boolean(lt.isPaid) : code !== 'UL';

          const reqStart = toUtcDateOnly(lr.startDate as Date);
          const reqEnd = toUtcDateOnly(lr.endDate as Date);
          const reqSpanDays = Math.max(1, countCalendarDaysInclusive(reqStart, reqEnd));
          const overlapStart = reqStart.getTime() > periodStart.getTime() ? reqStart : periodStart;
          const overlapEnd = reqEnd.getTime() < periodEnd.getTime() ? reqEnd : periodEnd;
          const overlapSpanDays = countCalendarDaysInclusive(overlapStart, overlapEnd);
          if (overlapSpanDays <= 0) continue;

          const totalDaysDec = new Decimal(String(lr.totalDays ?? '0'));
          const periodLeaveDays =
            overlapSpanDays >= reqSpanDays
              ? totalDaysDec
              : totalDaysDec.mul(overlapSpanDays).div(reqSpanDays);

          if (!isPaid || code === 'UL') {
            unpaidDaysByEmp.set(
              empId,
              (unpaidDaysByEmp.get(empId) ?? new Decimal('0')).plus(periodLeaveDays),
            );
          } else if (code === 'SL') {
            const explicitTier =
              lr.sickMonthTier === null || lr.sickMonthTier === undefined
                ? null
                : Number(lr.sickMonthTier);
            if (explicitTier === 2) {
              sickTierWeightByEmp.set(
                empId,
                (sickTierWeightByEmp.get(empId) ?? new Decimal('0')).plus(
                  periodLeaveDays.mul('0.4'),
                ),
              );
            } else if (explicitTier && explicitTier >= 3) {
              sickTierWeightByEmp.set(
                empId,
                (sickTierWeightByEmp.get(empId) ?? new Decimal('0')).plus(periodLeaveDays),
              );
            } else {
              const wholeDays = Math.round(periodLeaveDays.toNumber());
              const priorUsed = priorSickDaysByEmp.get(empId) ?? 0;
              let tier2 = 0;
              let tier3 = 0;
              for (let d = priorUsed + 1; d <= priorUsed + wholeDays; d += 1) {
                if (d >= 31 && d <= 90) tier2 += 1;
                else if (d >= 91) tier3 += 1;
              }
              priorSickDaysByEmp.set(empId, priorUsed + wholeDays);
              if (tier2 > 0 || tier3 > 0) {
                sickTierWeightByEmp.set(
                  empId,
                  (sickTierWeightByEmp.get(empId) ?? new Decimal('0')).plus(
                    new Decimal(tier2).mul('0.4').plus(tier3),
                  ),
                );
              }
            }
          }
        }
      }

      const unusedAlDaysByEmp = new Map<string, Decimal>();
      if (db.leaveBalance) {
        const balances = await db.leaveBalance.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            year: periodStart.getUTCFullYear(),
          },
          include: {
            leaveType: { select: { code: true } },
          },
        });
        for (const b of balances) {
          const lt = (b.leaveType as Record<string, unknown> | undefined) ?? {};
          if (String(lt.code ?? '') !== 'AL') continue;
          const remaining = Decimal.max(
            new Decimal('0'),
            new Decimal(String(b.openingDays ?? '0'))
              .plus(String(b.accruedDays ?? '0'))
              .plus(String(b.carriedDays ?? '0'))
              .minus(String(b.usedDays ?? '0')),
          );
          unusedAlDaysByEmp.set(String(b.employeeId), remaining);
        }
      }

      // 3. Period-scoped StaffAdvance FIFO balances (including any draft deductions already linked to this cycleId)
      const advanceKhrByEmp = new Map<string, Decimal>();
      if (db.staffAdvance) {
        const priorCycleDeductionByAdvance = new Map<string, Decimal>();
        if (cycleId && db.staffAdvanceDeduction) {
          const existingDeds = await db.staffAdvanceDeduction.findMany({
            where: { tenantId, cycleId },
          });
          for (const d of existingDeds) {
            const advId = String(d.advanceId);
            priorCycleDeductionByAdvance.set(
              advId,
              (priorCycleDeductionByAdvance.get(advId) ?? new Decimal('0')).plus(
                String(d.amount ?? '0'),
              ),
            );
          }
        }

        const advances = await db.staffAdvance.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            issuedDate: { lte: periodEnd },
            status: { in: ['ACTIVE', 'PAID_OFF'] },
          },
          orderBy: [{ issuedDate: 'asc' }, { createdAt: 'asc' }],
        });

        for (const adv of advances) {
          const advId = String(adv.advanceId);
          const restoredNative = new Decimal(String(adv.remainingAmt ?? '0')).plus(
            priorCycleDeductionByAdvance.get(advId) ?? new Decimal('0'),
          );
          if (restoredNative.lte(0)) continue;
          const currency = String(adv.currency ?? 'USD').toUpperCase();
          const balKhr =
            currency === 'USD'
              ? ROUND0(restoredNative.mul(safeFx))
              : ROUND0(restoredNative);
          const empId = String(adv.employeeId);
          advanceKhrByEmp.set(
            empId,
            (advanceKhrByEmp.get(empId) ?? new Decimal('0')).plus(balKhr),
          );
        }
      }

      // 4. Open DeductionCarryForward rows from prior cycles
      const carryForwardKhrByEmp = new Map<string, Decimal>();
      if (db.deductionCarryForward) {
        const carryRows = await db.deductionCarryForward.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            status: 'OPEN',
            ...(cycleId ? { originCycleId: { not: cycleId } } : {}),
            createdAt: { lte: periodEndEod },
          },
        });
        for (const c of carryRows) {
          const empId = String(c.employeeId);
          carryForwardKhrByEmp.set(
            empId,
            (carryForwardKhrByEmp.get(empId) ?? new Decimal('0')).plus(
              String(c.remainingKhr ?? '0'),
            ),
          );
        }
      }

      // 5. Dynamic ContractComponentAssignments, EmployeeMetricEntries, and approved PayrollAdjustments
      const effectiveContractByEmp = new Map<string, Record<string, unknown> | undefined>();
      const contractIds: string[] = [];
      for (const emp of employees) {
        const contracts = (emp.contracts as Array<Record<string, unknown>> | undefined) ?? [];
        const chosen = contracts.find((c) => c.status === 'RUNNING') ?? contracts[0];
        effectiveContractByEmp.set(String(emp.employeeId), chosen);
        if (chosen?.contractId) {
          contractIds.push(String(chosen.contractId));
        }
      }

      const assignmentsByContract = new Map<string, DynamicContractComponentFact[]>();
      if (contractIds.length > 0 && db.contractComponentAssignment) {
        const assignRows = await db.contractComponentAssignment.findMany({
          where: {
            tenantId,
            contractId: { in: contractIds },
            validFrom: { lte: periodEnd },
            OR: [{ validTo: null }, { validTo: { gte: periodStart } }],
          },
        });
        for (const a of assignRows) {
          const cId = String(a.contractId);
          const list = assignmentsByContract.get(cId) ?? [];
          list.push({
            componentCode: String(a.componentCode),
            rateOrAmount: String(a.rateOrAmount ?? '0'),
            currency: String(a.currency ?? 'USD'),
          });
          assignmentsByContract.set(cId, list);
        }
      }

      const metricsByEmp = new Map<string, Record<string, string>>();
      if (db.employeeMetricEntry && db.countableMetricDefinition) {
        const metricDefs = await db.countableMetricDefinition.findMany({
          where: { tenantId },
        });
        const keyByDefId = new Map<string, string>();
        for (const md of metricDefs) {
          keyByDefId.set(String(md.metricDefId), String(md.metricKey));
        }
        const entries = await db.employeeMetricEntry.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            status: 'APPROVED',
            OR: [
              ...(cycleId ? [{ cycleId }] : []),
              { cycleId: null, metricDate: { gte: periodStart, lte: periodEnd } },
            ],
          },
        });
        for (const entry of entries) {
          const metricKey = keyByDefId.get(String(entry.metricDefId));
          if (!metricKey) continue;
          const empId = String(entry.employeeId);
          const map = metricsByEmp.get(empId) ?? {};
          const prev = new Decimal(map[metricKey] ?? '0');
          map[metricKey] = prev.plus(String(entry.value ?? '0')).toFixed(4);
          metricsByEmp.set(empId, map);
        }
      }

      const adjustmentsByEmp = new Map<string, ApprovedPayrollAdjustmentFact[]>();
      if (cycleId && db.payrollAdjustment) {
        const adjRows = await db.payrollAdjustment.findMany({
          where: {
            tenantId,
            employeeId: { in: employeeIds },
            targetCycleId: cycleId,
            status: 'APPROVED',
          },
        });
        for (const adj of adjRows) {
          const empId = String(adj.employeeId);
          const list = adjustmentsByEmp.get(empId) ?? [];
          list.push({
            adjustmentId: String(adj.adjustmentId),
            componentCode: String(adj.componentCode),
            deltaAmountKhr: String(adj.deltaAmountKhr ?? '0'),
            sourceType: String(adj.sourceType ?? 'MANUAL'),
          });
          adjustmentsByEmp.set(empId, list);
        }
      }

      // 6. Prior LOCKED/PAID Payslips for cumulative FDC gross wages & rolling 6m Prakas 443 history
      const priorPayslipsByEmp = new Map<
        string,
        Array<{ periodMonth: string; serviceEndDate: Date | null; grossKhr: Decimal }>
      >();
      const priorSlips = await db.payslip.findMany({
        where: {
          tenantId,
          employeeId: { in: employeeIds },
          status: { in: ['LOCKED', 'PAID'] },
          ...(cycleId ? { cycleId: { not: cycleId } } : {}),
        },
        include: {
          payrollCycle: {
            select: {
              periodMonth: true,
              serviceStartDate: true,
              serviceEndDate: true,
            },
          },
        },
      });
      for (const ps of priorSlips) {
        const psCycle = (ps.payrollCycle as Record<string, unknown> | undefined) ?? {};
        const psPeriod = String(psCycle.periodMonth ?? '');
        if (psPeriod && psPeriod >= periodMonth) continue;
        const psEnd = psCycle.serviceEndDate
          ? toUtcDateOnly(psCycle.serviceEndDate as Date)
          : null;
        if (psEnd && psEnd.getTime() >= periodStart.getTime()) continue;
        const empId = String(ps.employeeId);
        const grossStr = this.decryptField(ps.grossPayEnc, '0', {
          tenantId,
          table: 'payslips',
          column: 'gross_pay_enc',
        });
        const list = priorPayslipsByEmp.get(empId) ?? [];
        list.push({
          periodMonth: psPeriod,
          serviceEndDate: psEnd,
          grossKhr: new Decimal(grossStr || '0'),
        });
        priorPayslipsByEmp.set(empId, list);
      }

      return employees.map((emp) => {
        const empId = String(emp.employeeId);
        const activeContract = effectiveContractByEmp.get(empId);
        const department = (emp.department as Record<string, unknown> | undefined) ?? {};
        const salaryCurrency: 'USD' | 'KHR' =
          activeContract?.salaryCurrency === 'KHR' ? 'KHR' : 'USD';
        const fullContractBaseStr = this.decryptField(
          activeContract?.baseSalaryEnc,
          '0',
          {
            tenantId,
            table: 'employment_contracts',
            column: 'base_salary_enc',
          },
        );
        const fullContractBaseDec = new Decimal(fullContractBaseStr || '0');
        const fullContractBaseKhr =
          salaryCurrency === 'USD'
            ? ROUND0(fullContractBaseDec.mul(safeFx))
            : ROUND0(fullContractBaseDec);

        const empPayGroup =
          (cyclePayGroupId ? payGroupById.get(cyclePayGroupId) : undefined) ??
          (emp.payGroupId ? payGroupById.get(String(emp.payGroupId)) : undefined);
        const divisorMode = empPayGroup?.divisorMode ?? 'FIXED_26';

        const hireDate = emp.hireDate as Date;
        const terminationDate = (emp.terminationDate as Date | null) ?? null;
        const proration = computeMidPeriodProration({
          periodStart,
          periodEnd,
          hireDate,
          terminationDate,
          divisorMode,
        });

        const proratedBaseAmount = proration.prorated
          ? salaryCurrency === 'KHR'
            ? ROUND0(fullContractBaseDec.mul(proration.ratio)).toFixed(0)
            : fullContractBaseDec
                .mul(proration.ratio)
                .toDecimalPlaces(4, Decimal.ROUND_HALF_EVEN)
                .toString()
          : fullContractBaseStr;

        const referenceEnd =
          terminationDate &&
          toUtcDateOnly(terminationDate).getTime() < periodEnd.getTime()
            ? toUtcDateOnly(terminationDate)
            : periodEnd;
        const tenureMonths = computeTenureMonthsUtc(hireDate, referenceEnd);

        // Overtime from period DailyAttendanceSummary rows (208h/month statutory divisor)
        const att = attendanceByEmp.get(empId);
        const hourlyRateKhr = fullContractBaseKhr.div(208);
        const dayOtHoursDec = new Decimal(att?.dayOtMin ?? 0).div(60);
        const nightOtHoursDec = new Decimal(att?.nightOtMin ?? 0).div(60);
        const nightDiffHoursDec = new Decimal(att?.nightDiffMin ?? 0).div(60);
        const holidayOtHoursDec = new Decimal(att?.holidayOtMin ?? 0).div(60);

        const dayOtPayKhr = ROUND0(hourlyRateKhr.mul(dayOtHoursDec).mul('1.5'));
        const nightDiffPayKhr = ROUND0(hourlyRateKhr.mul(nightDiffHoursDec).mul('0.3'));
        const nightOtPayKhr = ROUND0(hourlyRateKhr.mul(nightOtHoursDec).mul('2.0'));
        const holidayOtPayKhr = ROUND0(hourlyRateKhr.mul(holidayOtHoursDec).mul('2.0'));

        // Unpaid & Sick Leave deductions from period approved LeaveRequests
        const dailyRateKhr = fullContractBaseKhr.div(proration.divisorDays || 26);
        const unpaidDays = unpaidDaysByEmp.get(empId) ?? new Decimal('0');
        const unpaidDedKhr = ROUND0(dailyRateKhr.mul(unpaidDays));
        const sickWeightDays = sickTierWeightByEmp.get(empId) ?? new Decimal('0');
        const sickDedKhr = ROUND0(dailyRateKhr.mul(sickWeightDays));

        const netOvertimeAndLeaveAdjKhr = dayOtPayKhr
          .plus(nightDiffPayKhr)
          .plus(nightOtPayKhr)
          .plus(holidayOtPayKhr)
          .minus(unpaidDedKhr)
          .minus(sickDedKhr);

        // Rolling 6m wage history for Prakas 443
        const rawOpening = emp.opening6mWageHistory;
        const openingPeriods = new Set<string>();
        if (Array.isArray(rawOpening)) {
          for (const item of rawOpening) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
              const p = (item as Record<string, unknown>).period;
              if (typeof p === 'string' && p.trim()) openingPeriods.add(p.trim());
            }
          }
        }
        const openingWages = parseOpening6mWageHistory(rawOpening);
        const priorEmpSlips = (priorPayslipsByEmp.get(empId) ?? []).sort((a, b) =>
          a.periodMonth.localeCompare(b.periodMonth),
        );
        const extraLockedWages = priorEmpSlips
          .filter((ps) => !ps.periodMonth || !openingPeriods.has(ps.periodMonth))
          .map((ps) => ps.grossKhr.toFixed(0));
        const merged6mWages = [...openingWages, ...extraLockedWages].slice(-6);

        // FDC cumulative locked wages & contract expiry detection
        const contractType: 'UDC' | 'FDC' =
          activeContract?.contractType === 'FDC' ? 'FDC' : 'UDC';
        const contractValidFrom = activeContract?.validFrom
          ? toUtcDateOnly(activeContract.validFrom as Date)
          : null;
        const contractValidTo = activeContract?.validTo
          ? toUtcDateOnly(activeContract.validTo as Date)
          : null;
        const priorLockedNexhrFdcGross =
          contractType === 'FDC'
            ? priorEmpSlips
                .filter(
                  (ps) =>
                    !contractValidFrom ||
                    !ps.serviceEndDate ||
                    ps.serviceEndDate.getTime() >= contractValidFrom.getTime(),
                )
                .reduce((acc, ps) => acc.plus(ps.grossKhr), new Decimal('0'))
            : new Decimal('0');

        const customFields =
          emp.customFields && typeof emp.customFields === 'object' && !Array.isArray(emp.customFields)
            ? (emp.customFields as Record<string, unknown>)
            : {};
        const isFdcExpiryInPeriod =
          contractType === 'FDC' &&
          (Boolean(
            contractValidTo &&
              contractValidTo.getTime() >= periodStart.getTime() &&
              contractValidTo.getTime() <= periodEnd.getTime(),
          ) ||
            Boolean(
              terminationDate &&
                toUtcDateOnly(terminationDate).getTime() >= periodStart.getTime() &&
                toUtcDateOnly(terminationDate).getTime() <= periodEnd.getTime(),
            ) ||
            Boolean(customFields.is_fdc_expiry_month === true && cycle?.cycleType === 'OFF_CYCLE'));

        const totalActiveAdvanceKhr = advanceKhrByEmp.get(empId) ?? new Decimal('0');
        const carryForwardLoanKhr = carryForwardKhrByEmp.get(empId) ?? new Decimal('0');

        const bankAccountPlain = emp.bankAccountEnc
          ? this.decryptField(emp.bankAccountEnc, '', {
              tenantId,
              table: 'employees',
              column: 'bank_account_enc',
            })
          : null;

        const contractIdStr = activeContract?.contractId
          ? String(activeContract.contractId)
          : null;

        return {
          employeeId: empId,
          employeeCode: String(emp.employeeCode),
          fullNameEn: String(emp.fullNameEn),
          fullNameKh: String(emp.fullNameKh),
          departmentName: department.deptName ? String(department.deptName) : undefined,
          positionTitle: emp.positionTitle ? String(emp.positionTitle) : undefined,
          contractId: contractIdStr,
          contractType,
          residencyStatus:
            emp.residencyStatus === 'NON_RESIDENT' ? 'NON_RESIDENT' : 'RESIDENT',
          dependentsCount: Number(emp.dependentsCount ?? 0),
          enableSalaryTax: Boolean(emp.enableSalaryTax ?? true),
          enableSeniority: Boolean(emp.enableSeniority ?? true),
          baseSalaryAmount: proratedBaseAmount,
          fullContractBaseSalaryAmount: fullContractBaseStr,
          salaryCurrency,
          prorationFactor: proration.ratio.toDecimalPlaces(6, Decimal.ROUND_HALF_EVEN).toFixed(6),
          activeServiceDays: proration.activeDays,
          divisorDays: proration.divisorDays,
          divisorMode,
          hireDate,
          terminationDate,
          departureReason: emp.departureReason ? String(emp.departureReason) : null,
          isFdcExpiryInPeriod,
          priorLockedNexhrFdcGrossKhr: priorLockedNexhrFdcGross.toFixed(0),
          workedDaysInSemester: Number(emp.openingWorkedDaysInSemester ?? 0),
          tenureMonths,
          opening6mWageHistoryKhr: merged6mWages,
          priorFdcGrossWagesTotalKhr: String(
            activeContract?.priorFdcGrossWagesTotal ?? '0',
          ),
          currentFdcGrossWagesTotalKhr: '0',
          fringeBenefitAmountKhr: '0',
          loanDeductionKhr: carryForwardLoanKhr.toFixed(0),
          advanceDeductionKhr: totalActiveAdvanceKhr.toFixed(0),
          allowancesKhr: '0',
          overtimePayKhr: netOvertimeAndLeaveAdjKhr.toFixed(0),
          bonusKhr: '0',
          dayOtHours: dayOtHoursDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
          dayOtPayKhr: dayOtPayKhr.toFixed(0),
          nightOtHours: nightOtHoursDec.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
          nightOtPayKhr: nightOtPayKhr.plus(nightDiffPayKhr).toFixed(0),
          nightShiftDiffKhr: nightDiffPayKhr.toFixed(0),
          holidayOtPayKhr: holidayOtPayKhr.toFixed(0),
          unpaidLeaveDays: unpaidDays.toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN).toFixed(2),
          unpaidLeaveDeductionKhr: unpaidDedKhr.toFixed(0),
          sickLeaveDeductionKhr: sickDedKhr.toFixed(0),
          unusedAnnualLeaveDays: (unusedAlDaysByEmp.get(empId) ?? new Decimal('0')).toFixed(2),
          totalActiveAdvanceBalanceKhr: totalActiveAdvanceKhr.toFixed(0),
          dynamicComponentAssignments: contractIdStr
            ? (assignmentsByContract.get(contractIdStr) ?? [])
            : [],
          metricValues: metricsByEmp.get(empId) ?? {},
          approvedAdjustments: adjustmentsByEmp.get(empId) ?? [],
          bankCode: emp.bankCode ? String(emp.bankCode) : null,
          bankAccountMasked: maskAccountNumber(bankAccountPlain),
          nssfId: emp.nssfId ? String(emp.nssfId) : null,
        };
      });
    }, tenantId);
  }

  private async restorePriorCycleAdvanceDeductionsInTx(
    db: PrismaLikeClient,
    tenantId: string,
    cycleId: string,
    employeeId?: string,
  ): Promise<void> {
    if (!db.staffAdvanceDeduction || !db.staffAdvance) {
      return;
    }
    const existingDeds = await db.staffAdvanceDeduction.findMany({
      where: {
        tenantId,
        cycleId,
        ...(employeeId ? { staffAdvance: { tenantId, employeeId } } : {}),
      },
    });
    if (existingDeds.length === 0) {
      return;
    }

    const advanceIds = Array.from(new Set(existingDeds.map((d) => String(d.advanceId))));
    if (typeof db.$queryRaw === 'function') {
      await db.$queryRaw`
        SELECT advance_id
          FROM staff_advances
         WHERE tenant_id = ${tenantId}::uuid
           AND advance_id = ANY(${advanceIds}::uuid[])
         FOR UPDATE
      `;
    }

    const advances = await db.staffAdvance.findMany({
      where: {
        tenantId,
        advanceId: { in: advanceIds },
        ...(employeeId ? { employeeId } : {}),
      },
    });
    const scopedAdvanceIds = new Set(advances.map((a) => String(a.advanceId)));
    if (scopedAdvanceIds.size === 0) {
      return;
    }
    const remainingByAdvId = new Map<string, Decimal>();
    for (const a of advances) {
      remainingByAdvId.set(
        String(a.advanceId),
        new Decimal(String(a.remainingAmt ?? '0')),
      );
    }

    for (const d of existingDeds) {
      const advId = String(d.advanceId);
      if (!scopedAdvanceIds.has(advId)) continue;
      const nextRemaining = (remainingByAdvId.get(advId) ?? new Decimal('0')).plus(
        String(d.amount ?? '0'),
      );
      remainingByAdvId.set(advId, nextRemaining);
    }

    for (const [advId, nextRemaining] of remainingByAdvId.entries()) {
      await db.staffAdvance.update({
        where: { advanceId: advId, tenantId },
        data: {
          remainingAmt: nextRemaining.toFixed(2),
          status: nextRemaining.gt(0) ? 'ACTIVE' : 'PAID_OFF',
        },
      });
    }

    await db.staffAdvanceDeduction.deleteMany({
      where: {
        tenantId,
        cycleId,
        advanceId: { in: Array.from(scopedAdvanceIds) },
      },
    });
  }

  private async allocateFifoAdvanceDeductionsInTx(
    db: PrismaLikeClient,
    tenantId: string,
    cycleId: string,
    fxRate: Decimal,
    employeeDeductionsKhr: Array<{ employeeId: string; advanceDeductionKhr: Decimal }>,
  ): Promise<void> {
    if (!db.staffAdvance || !db.staffAdvanceDeduction) {
      return;
    }
    const nonZero = employeeDeductionsKhr.filter((item) => item.advanceDeductionKhr.gt(0));
    if (nonZero.length === 0) {
      return;
    }

    const empIds = nonZero.map((n) => n.employeeId);
    if (typeof db.$queryRaw === 'function') {
      await db.$queryRaw`
        SELECT advance_id
          FROM staff_advances
         WHERE tenant_id = ${tenantId}::uuid
           AND employee_id = ANY(${empIds}::uuid[])
           AND status = 'ACTIVE'
         ORDER BY issued_date ASC, created_at ASC
         FOR UPDATE
      `;
    }

    for (const { employeeId, advanceDeductionKhr } of nonZero) {
      let remainingToAllocateKhr = advanceDeductionKhr;
      const empAdvances = await db.staffAdvance.findMany({
        where: {
          tenantId,
          employeeId,
          status: 'ACTIVE',
        },
        orderBy: [{ issuedDate: 'asc' }, { createdAt: 'asc' }],
      });

      for (const adv of empAdvances) {
        if (remainingToAllocateKhr.lte(0)) break;
        const advId = String(adv.advanceId);
        const currency = String(adv.currency ?? 'USD').toUpperCase();
        const advRemNative = new Decimal(String(adv.remainingAmt ?? '0'));
        if (advRemNative.lte(0)) continue;

        const advRemKhr =
          currency === 'USD' ? ROUND0(advRemNative.mul(fxRate)) : ROUND0(advRemNative);
        const allocKhr = Decimal.min(remainingToAllocateKhr, advRemKhr);
        if (allocKhr.lte(0)) continue;

        const allocNative =
          currency === 'USD'
            ? allocKhr.eq(advRemKhr)
              ? advRemNative
              : Decimal.min(
                  advRemNative,
                  allocKhr.div(fxRate).toDecimalPlaces(2, Decimal.ROUND_HALF_EVEN),
                )
            : allocKhr;

        const newRemNative = Decimal.max(new Decimal('0'), advRemNative.minus(allocNative));
        await db.staffAdvance.update({
          where: { advanceId: advId, tenantId },
          data: {
            remainingAmt: newRemNative.toFixed(2),
            status: newRemNative.lte(0) ? 'PAID_OFF' : 'ACTIVE',
          },
        });
        await db.staffAdvanceDeduction.create({
          data: {
            tenantId,
            advanceId: advId,
            cycleId,
            amount: allocNative.toFixed(2),
          },
        });

        remainingToAllocateKhr = remainingToAllocateKhr.minus(allocKhr);
      }
    }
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

      // 1. Lock payroll_cycles row via SELECT ... FOR UPDATE & re-verify mutable status
      if (typeof db.$queryRaw === 'function') {
        const lockedRows = await db.$queryRaw<
          Array<{ cycle_id: string; cycle_status: string }>
        >`
          SELECT cycle_id, cycle_status
            FROM payroll_cycles
           WHERE tenant_id = ${input.tenantId}::uuid
             AND cycle_id = ${input.cycleId}::uuid
           FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
        }
        if (locked.cycle_status !== 'DRAFT' && locked.cycle_status !== 'CALCULATED') {
          throw new ConflictException(
            `Payroll cycle ${input.cycleId} is in status ${locked.cycle_status} and cannot be recalculated (only DRAFT or CALCULATED allowed).`,
          );
        }
      }

      // 2. Restore any prior draft FIFO StaffAdvanceDeductions for this cycle before re-allocating
      await this.restorePriorCycleAdvanceDeductionsInTx(
        db,
        input.tenantId,
        input.cycleId,
      );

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
                adjustmentId: li.adjustmentId ?? null,
              })),
            })
          : { count: 0 };

      // 3. Allocate FIFO StaffAdvance installments atomically under FOR UPDATE
      const fxRate = requireValidFxRate(
        input.nbcUsdKhrRate,
        `savePayrollRunAndTraces(cycleId=${input.cycleId})`,
      );
      await this.allocateFifoAdvanceDeductionsInTx(
        db,
        input.tenantId,
        input.cycleId,
        fxRate,
        input.payslips.map((p) => ({
          employeeId: p.employeeId,
          advanceDeductionKhr: new Decimal(p.advanceDeduction || '0'),
        })),
      );

      // 4. Delete stale rule_execution_traces for this cycle before createMany (zero stale traces!)
      const targetIds = input.traces.map((t) => t.targetRecordId);
      let baseTraceSeq = 0;
      if (typeof db.$executeRaw === 'function' && typeof db.$queryRaw === 'function') {
        if (targetIds.length > 0) {
          await db.$executeRaw`
            DELETE FROM rule_execution_traces
             WHERE tenant_id = ${input.tenantId}::uuid
               AND snapshot_id = ${input.snapshotId}::uuid
               AND module_key = 'PAYROLL'
               AND (
                 facts_summary->>'cycleId' = ${input.cycleId}
                 OR (
                   facts_summary->>'cycleId' IS NULL
                   AND target_record_id = ANY(${targetIds}::uuid[])
                 )
               )
          `;
        } else {
          await db.$executeRaw`
            DELETE FROM rule_execution_traces
             WHERE tenant_id = ${input.tenantId}::uuid
               AND snapshot_id = ${input.snapshotId}::uuid
               AND module_key = 'PAYROLL'
               AND facts_summary->>'cycleId' = ${input.cycleId}
          `;
        }
        const seqRows = await db.$queryRaw<Array<{ max_seq: number }>>`
          SELECT COALESCE(MAX(trace_seq), 0)::int AS max_seq
            FROM rule_execution_traces
           WHERE tenant_id = ${input.tenantId}::uuid
             AND snapshot_id = ${input.snapshotId}::uuid
        `;
        baseTraceSeq = Number(seqRows[0]?.max_seq ?? 0);
      } else if (typeof db.ruleExecutionTrace.deleteMany === 'function' && targetIds.length > 0) {
        await db.ruleExecutionTrace.deleteMany({
          where: {
            tenantId: input.tenantId,
            snapshotId: input.snapshotId,
            moduleKey: 'PAYROLL',
            targetRecordId: { in: targetIds },
          },
        });
      }

      const traceResult =
        input.traces.length > 0
          ? await db.ruleExecutionTrace.createMany({
              data: input.traces.map((t, idx) => ({
                snapshotId: t.snapshotId,
                traceSeq: baseTraceSeq + idx + 1,
                tenantId: input.tenantId,
                moduleKey: 'PAYROLL',
                targetRecordId: t.targetRecordId,
                factsSummary: {
                  ...t.factsSummary,
                  cycleId: input.cycleId,
                },
                filterVerdict: t.filterVerdict,
                rankPosition: t.rankPosition,
                explainJson: t.explainJson,
              })),
            })
          : { count: 0 };

      await db.payrollCycle.update({
        where: { cycleId: input.cycleId, tenantId: input.tenantId },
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

  async upsertFinalSettlementPayslip(
    input: SaveFinalSettlementInput,
  ): Promise<{ cycleId: string; payslipSeq: number; totalDisbursementKhr: string }> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;

      if (typeof db.$queryRaw === 'function') {
        const lockedRows = await db.$queryRaw<
          Array<{ cycle_id: string; cycle_status: string }>
        >`
          SELECT cycle_id, cycle_status
            FROM payroll_cycles
           WHERE tenant_id = ${input.tenantId}::uuid
             AND cycle_id = ${input.cycleId}::uuid
           FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
        }
        if (locked.cycle_status !== 'DRAFT' && locked.cycle_status !== 'CALCULATED') {
          throw new ConflictException(
            `Payroll cycle ${input.cycleId} is in status ${locked.cycle_status} and cannot accept final settlement mutations.`,
          );
        }
      }

      const existingPayslip = await db.payslip.findFirst({
        where: {
          tenantId: input.tenantId,
          cycleId: input.cycleId,
          employeeId: input.employeeId,
        },
      });

      let payslipSeq: number;
      if (existingPayslip) {
        payslipSeq = Number(existingPayslip.payslipSeq);
        // Restore prior draft StaffAdvance deductions for this employee in this cycle before re-allocating
        await this.restorePriorCycleAdvanceDeductionsInTx(
          db,
          input.tenantId,
          input.cycleId,
          input.employeeId,
        );
        await db.payslipLineItem.deleteMany({
          where: { tenantId: input.tenantId, cycleId: input.cycleId, payslipSeq },
        });
        await db.payslip.deleteMany({
          where: { tenantId: input.tenantId, cycleId: input.cycleId, payslipSeq },
        });
      } else {
        const allSlips = await db.payslip.findMany({
          where: { tenantId: input.tenantId, cycleId: input.cycleId },
          orderBy: { payslipSeq: 'desc' },
          take: 1,
        });
        payslipSeq = Number(allSlips[0]?.payslipSeq ?? 0) + 1;
      }

      await db.payslip.create({
        data: {
          cycleId: input.cycleId,
          payslipSeq,
          tenantId: input.tenantId,
          employeeId: input.payslip.employeeId,
          currency: input.payslip.currency,
          grossPayEnc: input.payslip.grossPayEnc,
          nssfContributions: input.payslip.nssfContributions,
          gdtTosTax: input.payslip.gdtTosTax,
          fbtEmployerTax: input.payslip.fbtEmployerTax,
          seniorityIndemnity: input.payslip.seniorityIndemnity,
          fdcSeverance: input.payslip.fdcSeverance,
          loanDeduction: input.payslip.loanDeduction,
          advanceDeduction: input.payslip.advanceDeduction,
          netPay: input.payslip.netPay,
          netPayEnc: input.payslip.netPayEnc,
          netPayRoundedKhr: input.payslip.netPayRoundedKhr,
          snapshotSetHash: input.payslip.snapshotSetHash,
          status: input.payslip.status,
        },
      });

      if (input.lineItems.length > 0) {
        await db.payslipLineItem.createMany({
          data: input.lineItems.map((li) => ({
            tenantId: input.tenantId,
            cycleId: input.cycleId,
            payslipSeq,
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
            adjustmentId: li.adjustmentId ?? null,
          })),
        });
      }

      const fxRate = requireValidFxRate(
        input.nbcUsdKhrRate,
        `upsertFinalSettlementPayslip(cycleId=${input.cycleId}, employeeId=${input.employeeId})`,
      );
      const advanceKhr = new Decimal(input.appliedAdvanceDeductionKhr || '0');
      if (advanceKhr.gt(0)) {
        await this.allocateFifoAdvanceDeductionsInTx(
          db,
          input.tenantId,
          input.cycleId,
          fxRate,
          [{ employeeId: input.employeeId, advanceDeductionKhr: advanceKhr }],
        );
      }

      let baseTraceSeq = 0;
      if (typeof db.$executeRaw === 'function' && typeof db.$queryRaw === 'function') {
        await db.$executeRaw`
          DELETE FROM rule_execution_traces
           WHERE tenant_id = ${input.tenantId}::uuid
             AND snapshot_id = ${input.snapshotId}::uuid
             AND module_key = 'PAYROLL'
             AND target_record_id = ${input.employeeId}::uuid
             AND (facts_summary->>'cycleId' = ${input.cycleId} OR facts_summary->>'cycleId' IS NULL)
        `;
        const seqRows = await db.$queryRaw<Array<{ max_seq: number }>>`
          SELECT COALESCE(MAX(trace_seq), 0)::int AS max_seq
            FROM rule_execution_traces
           WHERE tenant_id = ${input.tenantId}::uuid
             AND snapshot_id = ${input.snapshotId}::uuid
        `;
        baseTraceSeq = Number(seqRows[0]?.max_seq ?? 0);
      }

      await db.ruleExecutionTrace.createMany({
        data: [
          {
            snapshotId: input.trace.snapshotId,
            traceSeq: baseTraceSeq + 1,
            tenantId: input.tenantId,
            moduleKey: 'PAYROLL',
            targetRecordId: input.trace.targetRecordId,
            factsSummary: {
              ...input.trace.factsSummary,
              cycleId: input.cycleId,
            },
            filterVerdict: input.trace.filterVerdict,
            rankPosition: payslipSeq,
            explainJson: input.trace.explainJson,
          },
        ],
      });

      const allCycleSlips = await db.payslip.findMany({
        where: { tenantId: input.tenantId, cycleId: input.cycleId },
      });
      const totalDisbursement = allCycleSlips.reduce(
        (acc, p) => acc.plus(String(p.netPayRoundedKhr ?? '0')),
        new Decimal('0'),
      );

      await db.payrollCycle.update({
        where: { cycleId: input.cycleId, tenantId: input.tenantId },
        data: {
          cycleStatus: 'CALCULATED',
          totalDisbursement: totalDisbursement.toFixed(2),
          nbcUsdKhrRate: fxRate.toFixed(2),
        },
      });

      return {
        cycleId: input.cycleId,
        payslipSeq,
        totalDisbursementKhr: totalDisbursement.toFixed(0),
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

  async findEmployeeDisbursementAccounts(
    tenantId: string,
    employeeIds: string[],
  ): Promise<Map<string, EmployeeDisbursementAccountRecord>> {
    if (employeeIds.length === 0) {
      return new Map();
    }
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const rows = await db.employee.findMany({
        where: {
          tenantId,
          employeeId: { in: employeeIds },
        },
        select: {
          employeeId: true,
          employeeCode: true,
          bankCode: true,
          bankAccountEnc: true,
          customFields: true,
        },
      });

      const map = new Map<string, EmployeeDisbursementAccountRecord>();
      for (const r of rows) {
        const cf =
          r.customFields && typeof r.customFields === 'object' && !Array.isArray(r.customFields)
            ? (r.customFields as Record<string, unknown>)
            : {};
        const bakongId =
          typeof cf.bakong_account_id === 'string'
            ? cf.bakong_account_id
            : typeof cf.bakongAccountId === 'string'
              ? cf.bakongAccountId
              : null;
        map.set(String(r.employeeId), {
          employeeId: String(r.employeeId),
          employeeCode: String(r.employeeCode ?? ''),
          bankCode: r.bankCode ? String(r.bankCode) : null,
          bankAccountEnc: r.bankAccountEnc ? String(r.bankAccountEnc) : null,
          bakongAccountId: bakongId,
        });
      }
      return map;
    }, tenantId);
  }

  async findGlAccountMappings(tenantId: string): Promise<GlAccountMappingRecord[]> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      if (!db.glAccountMapping) {
        return [];
      }
      const rows = await db.glAccountMapping.findMany({
        where: { tenantId },
      });
      return rows.map((r) => ({
        componentCode: String(r.componentCode),
        debitAccount: String(r.debitAccount),
        creditAccount: String(r.creditAccount),
        costCenter: r.costCenter ? String(r.costCenter) : null,
      }));
    }, tenantId);
  }

  async recordBankExportArtifact(
    input: BankExportArtifactInput,
  ): Promise<{ artifactId: string; batchId: string }> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;

      if (input.exportType === 'GL_JOURNAL') {
        if (db.glExportBatch) {
          await db.glExportBatch.upsert({
            where: { batchCode: input.batchId, tenantId: input.tenantId },
            update: {
              journalJson: input.journalPayload ?? {},
              exportedAt: new Date(),
            },
            create: {
              tenantId: input.tenantId,
              cycleId: input.cycleId,
              batchCode: input.batchId,
              isReversal: false,
              journalJson: input.journalPayload ?? {},
            },
          });
        }
        await db.payrollCycle.update({
          where: { cycleId: input.cycleId, tenantId: input.tenantId },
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
          summaryEn:
            input.exportType === 'BANK_CSV'
              ? `Exported sensitive bank disbursement CSV batch ${input.batchId} (${input.bankCode ?? 'BANK'}, ${input.recordCount} beneficiaries)`
              : `Exported ${input.exportType} batch ${input.batchId} (${input.recordCount} records)`,
          beforeAfterJson: {
            batchId: input.batchId,
            exportType: input.exportType,
            bankCode: input.bankCode ?? null,
            sensitiveDisbursement: input.exportType === 'BANK_CSV',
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

  private async querySoloOwnerEligibilityInTx(
    db: PrismaLikeClient,
    tenantId: string,
    userId: string,
  ): Promise<SoloOwnerOverrideEligibilityRecord | null> {
    if (typeof db.$queryRaw !== 'function') {
      return null;
    }
    const rows = await db.$queryRaw<
      Array<{
        is_active_system_default_owner: boolean;
        active_owner_count: number | bigint | string;
        mfa_enabled: boolean;
        totp_secret_enc: string | null;
      }>
    >`
      SELECT
        EXISTS (
          SELECT 1
            FROM tenant_memberships tm
            JOIN user_roles ur
              ON ur.tenant_id = tm.tenant_id
             AND ur.membership_id = tm.membership_id
            JOIN roles r
              ON r.tenant_id = ur.tenant_id
             AND r.role_id = ur.role_id
            JOIN user_accounts ua
              ON ua.user_id = tm.user_id
           WHERE tm.tenant_id = ${tenantId}::uuid
             AND tm.user_id = ${userId}::uuid
             AND tm.status = 'ACTIVE'
             AND ua.status = 'ACTIVE'
             AND r.is_system_default = true
             AND UPPER(BTRIM(r.role_name)) = 'OWNER'
        ) AS is_active_system_default_owner,
        (
          SELECT COUNT(DISTINCT tm2.user_id)::int
            FROM tenant_memberships tm2
            JOIN user_roles ur2
              ON ur2.tenant_id = tm2.tenant_id
             AND ur2.membership_id = tm2.membership_id
            JOIN roles r2
              ON r2.tenant_id = ur2.tenant_id
             AND r2.role_id = ur2.role_id
            JOIN user_accounts ua2
              ON ua2.user_id = tm2.user_id
           WHERE tm2.tenant_id = ${tenantId}::uuid
             AND tm2.status = 'ACTIVE'
             AND ua2.status = 'ACTIVE'
             AND UPPER(BTRIM(r2.role_name)) = 'OWNER'
        ) AS active_owner_count,
        COALESCE(
          (SELECT ua3.mfa_enabled FROM user_accounts ua3 WHERE ua3.user_id = ${userId}::uuid AND ua3.status = 'ACTIVE'),
          false
        ) AS mfa_enabled,
        (
          SELECT ua4.totp_secret_enc FROM user_accounts ua4 WHERE ua4.user_id = ${userId}::uuid AND ua4.status = 'ACTIVE'
        ) AS totp_secret_enc
    `;
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      isActiveSystemDefaultOwner: Boolean(row.is_active_system_default_owner),
      activeOwnerCount: Number(row.active_owner_count ?? 0),
      mfaEnabled: Boolean(row.mfa_enabled),
      totpSecretEnc: row.totp_secret_enc ? String(row.totp_secret_enc) : null,
    };
  }

  async getSoloOwnerOverrideEligibility(
    tenantId: string,
    userId: string,
  ): Promise<SoloOwnerOverrideEligibilityRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      return this.querySoloOwnerEligibilityInTx(
        tx as PrismaLikeClient,
        tenantId,
        userId,
      );
    }, tenantId);
  }

  async approveCycleAndAudit(
    input: ApproveCyclePersistInput,
  ): Promise<ApproveCyclePersistResult> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      return this.approveCycleInTx(tx as PrismaLikeClient, input);
    }, input.tenantId);
  }

  async approveCycleAndAuditInUow(
    uow: UnitOfWork,
    input: ApproveCyclePersistInput,
  ): Promise<ApproveCyclePersistResult> {
    const db = unwrapUnitOfWork<PrismaLikeClient>(uow, input.tenantId);
    return this.approveCycleInTx(db, input);
  }

  private async approveCycleInTx(
    db: PrismaLikeClient,
    input: ApproveCyclePersistInput,
  ): Promise<ApproveCyclePersistResult> {
    const lockedAt = new Date();
    const useSoloOwnerOverride = input.soloOwnerOverride === true;
    const trimmedOverrideReason = input.overrideReason?.trim() ?? null;
    let isSamePreparerAndApprover = false;
    let serviceStartDate: Date | null = null;
    let serviceEndDate: Date | null = null;
    let payGroupId: string | null = null;
    let branchId: string | null = null;

    if (typeof db.$queryRaw === 'function') {
      const lockedRows = await db.$queryRaw<
        Array<{
          cycle_id: string;
          cycle_status: string;
          preparer_id: string;
          service_start_date?: Date | string | null;
          service_end_date?: Date | string | null;
          pay_group_id?: string | null;
          branch_id?: string | null;
        }>
      >`
        SELECT cycle_id, cycle_status, preparer_id,
               service_start_date, service_end_date, pay_group_id, branch_id
          FROM payroll_cycles
         WHERE tenant_id = ${input.tenantId}::uuid
           AND cycle_id = ${input.cycleId}::uuid
         FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
      }
      if (
        locked.cycle_status !== 'CALCULATED' &&
        locked.cycle_status !== 'RECONCILED' &&
        locked.cycle_status !== 'APPROVED'
      ) {
        throw new ConflictException(
          `Invalid payroll cycle transition from ${locked.cycle_status} to LOCKED`,
        );
      }
      isSamePreparerAndApprover =
        locked.preparer_id.trim().toLowerCase() ===
        input.approverId.trim().toLowerCase();
      serviceStartDate = locked.service_start_date
        ? toUtcDateOnly(locked.service_start_date)
        : null;
      serviceEndDate = locked.service_end_date
        ? toUtcDateOnly(locked.service_end_date)
        : null;
      payGroupId = locked.pay_group_id ? String(locked.pay_group_id) : null;
      branchId = locked.branch_id ? String(locked.branch_id) : null;
    } else {
      const existing = await db.payrollCycle.findFirst({
        where: { tenantId: input.tenantId, cycleId: input.cycleId },
      });
      if (!existing) {
        throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
      }
      const status = String(existing.cycleStatus);
      if (
        status !== 'CALCULATED' &&
        status !== 'RECONCILED' &&
        status !== 'APPROVED'
      ) {
        throw new ConflictException(
          `Invalid payroll cycle transition from ${status} to LOCKED`,
        );
      }
      isSamePreparerAndApprover =
        String(existing.preparerId).trim().toLowerCase() ===
        input.approverId.trim().toLowerCase();
      serviceStartDate = existing.serviceStartDate
        ? toUtcDateOnly(existing.serviceStartDate as Date | string)
        : null;
      serviceEndDate = existing.serviceEndDate
        ? toUtcDateOnly(existing.serviceEndDate as Date | string)
        : null;
      payGroupId = existing.payGroupId ? String(existing.payGroupId) : null;
      branchId = existing.branchId ? String(existing.branchId) : null;
    }

    if (isSamePreparerAndApprover) {
      if (!useSoloOwnerOverride) {
        const detail =
          'Four-Eyes Segregation of Duties violation: preparer cannot approve their own payroll cycle';
        throw new ForbiddenException({
          title: 'Four-Eyes Segregation of Duties Violation',
          message: detail,
          detail,
          code: 'PAYROLL_FOUR_EYES_SOD_VIOLATION',
        });
      }
      if (!trimmedOverrideReason) {
        throw new BadRequestException({
          title: 'Solo-Owner Override Reason Required',
          message:
            'overrideReason is required when approving a payroll cycle with soloOwnerOverride.',
          detail:
            'overrideReason is required when approving a payroll cycle with soloOwnerOverride.',
          code: 'SOLO_OWNER_OVERRIDE_REASON_REQUIRED',
        });
      }
      if (typeof db.$queryRaw === 'function') {
        const eligibility = await this.querySoloOwnerEligibilityInTx(
          db,
          input.tenantId,
          input.approverId,
        );
        if (
          !eligibility ||
          !eligibility.isActiveSystemDefaultOwner ||
          eligibility.activeOwnerCount !== 1
        ) {
          const detail =
            'Solo-Owner override rejected inside locked transaction: caller must be the sole active system-default OWNER in this tenant.';
          throw new ForbiddenException({
            title: 'Solo-Owner Override Denied',
            message: detail,
            detail,
            code: 'SOLO_OWNER_OVERRIDE_NOT_ELIGIBLE',
          });
        }
      }
    }

    const persistSoloOwnerOverride =
      isSamePreparerAndApprover && useSoloOwnerOverride;

    await db.payrollCycle.update({
      where: { cycleId: input.cycleId, tenantId: input.tenantId },
      data: {
        cycleStatus: 'LOCKED',
        approverId: input.approverId,
        lockedAt,
        ...(persistSoloOwnerOverride ? { soloOwnerOverride: true } : {}),
      },
    });

    await db.payslip.updateMany({
      where: { tenantId: input.tenantId, cycleId: input.cycleId },
      data: { status: 'LOCKED' },
    });

    // D6 Payroll Cutoff Lock: atomically lock DailyAttendanceSummary and SavedDailySchedule
    // rows within [serviceStartDate, serviceEndDate] for employees in this cycle's scope.
    let lockedAttendanceSummaryCount = 0;
    let lockedDailyScheduleCount = 0;
    const canLockAttendance =
      serviceStartDate !== null &&
      serviceEndDate !== null &&
      (typeof db.dailyAttendanceSummary?.updateMany === 'function' ||
        typeof db.savedDailySchedule?.updateMany === 'function');

    if (canLockAttendance && serviceStartDate && serviceEndDate) {
      let scopedEmployeeIds: string[] | null = null;
      if (payGroupId || branchId) {
        const empRows = await db.employee.findMany({
          where: {
            tenantId: input.tenantId,
            ...(payGroupId ? { payGroupId } : {}),
            ...(branchId ? { branchId } : {}),
          },
          select: { employeeId: true },
        });
        scopedEmployeeIds = empRows.map((row) => String(row.employeeId));
      }

      if (scopedEmployeeIds === null || scopedEmployeeIds.length > 0) {
        const cutoffWhere: Record<string, unknown> = {
          tenantId: input.tenantId,
          workDate: { gte: serviceStartDate, lte: serviceEndDate },
          lockedByCycleId: null,
          ...(scopedEmployeeIds !== null
            ? { employeeId: { in: scopedEmployeeIds } }
            : {}),
        };

        if (typeof db.dailyAttendanceSummary?.updateMany === 'function') {
          const summaryRes = await db.dailyAttendanceSummary.updateMany({
            where: cutoffWhere,
            data: {
              lockedByCycleId: input.cycleId,
              status: 'LOCKED',
            },
          });
          lockedAttendanceSummaryCount = Number(summaryRes?.count ?? 0);
        }

        if (typeof db.savedDailySchedule?.updateMany === 'function') {
          const schedRes = await db.savedDailySchedule.updateMany({
            where: cutoffWhere,
            data: {
              lockedByCycleId: input.cycleId,
              isLocked: true,
              lockedByUserId: input.approverId,
              lockedAt,
            },
          });
          lockedDailyScheduleCount = Number(schedRes?.count ?? 0);
        }
      }
    }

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
          soloOwnerOverride: persistSoloOwnerOverride,
          ...(persistSoloOwnerOverride
            ? { overrideReason: trimmedOverrideReason }
            : {}),
          lockedAttendanceSummaryCount,
          lockedDailyScheduleCount,
          lockedAt: lockedAt.toISOString(),
        },
      },
    });

    if (persistSoloOwnerOverride) {
      await db.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.approverId,
          actorKind: 'HUMAN',
          action: 'SOLO_OWNER_OVERRIDE',
          entityType: 'PayrollCycle',
          entityId: input.cycleId,
          isStatutoryOverride: false,
          summaryEn: `Solo-Owner Step-Up MFA override used to approve and lock payroll cycle ${input.cycleId}: ${trimmedOverrideReason}`,
          beforeAfterJson: {
            cycleId: input.cycleId,
            preparerId: input.preparerId,
            approverId: input.approverId,
            soloOwnerOverride: true,
            overrideReason: trimmedOverrideReason,
            activeOwnerCount: 1,
            lockedAt: lockedAt.toISOString(),
          },
        },
      });
    }

    return {
      cycleId: input.cycleId,
      cycleStatus: 'LOCKED',
      approverId: input.approverId,
      lockedAt,
      auditId: String(audit.auditId),
      lockedAttendanceSummaryCount,
      lockedDailyScheduleCount,
    };
  }

  async findCycleByIdInUow(
    uow: UnitOfWork,
    tenantId: string,
    cycleId: string,
  ): Promise<PayrollCycleSummary | null> {
    const db = unwrapUnitOfWork<PrismaLikeClient>(uow, tenantId);
    const row = await db.payrollCycle.findFirst({
      where: { tenantId, cycleId },
      include: {
        _count: { select: { payslips: true } },
      },
    });
    return row ? this.mapCycle(row) : null;
  }

  async listPayslipsForCycleInUow(
    uow: UnitOfWork,
    tenantId: string,
    cycleId: string,
  ): Promise<PayslipDetailRecord[]> {
    const db = unwrapUnitOfWork<PrismaLikeClient>(uow, tenantId);
    const rows = await db.payslip.findMany({
      where: { tenantId, cycleId },
      orderBy: { payslipSeq: 'asc' },
      include: {
        tenant: { select: { companyName: true, khmerName: true } },
        employee: {
          select: {
            userId: true,
            branchId: true,
            departmentId: true,
            managerId: true,
            employeeCode: true,
            fullNameEn: true,
            fullNameKh: true,
            nssfId: true,
            bankCode: true,
            bankAccountEnc: true,
            branch: { select: { branchName: true } },
            department: { select: { deptName: true } },
            contracts: {
              where: {
                tenantId,
                status: { in: ['RUNNING', 'TERMINATED', 'EXPIRED'] },
              },
              orderBy: { validFrom: 'desc' },
              take: 1,
              select: { contractType: true, status: true },
            },
          },
        },
        payrollCycle: {
          select: { periodMonth: true, nbcUsdKhrRate: true, lockedAt: true },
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
  }

  async findPreviousCycleTotalsInUow(
    uow: UnitOfWork,
    tenantId: string,
    periodMonth: string,
  ): Promise<PreviousCycleTotals | null> {
    const db = unwrapUnitOfWork<PrismaLikeClient>(uow, tenantId);
    const previous = await db.payrollCycle.findFirst({
      where: {
        tenantId,
        periodMonth: { lt: periodMonth },
        cycleStatus: { in: ['LOCKED', 'PAID', 'APPROVED', 'CALCULATED'] },
      },
      orderBy: [{ periodMonth: 'desc' }, { createdAt: 'desc' }],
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
  }

  /**
   * Forward-only post-cutoff adjustment (D6/D19): inserts a `PayrollAdjustment`
   * linked to the next open `PayrollCycle` (or queued with `targetCycleId = null`
   * until the next cycle opens) without ever mutating a `LOCKED` or `PAID` origin cycle.
   */
  async createForwardPayrollAdjustmentInUow(
    uow: UnitOfWork,
    input: CreateForwardPayrollAdjustmentInput,
  ): Promise<PayrollAdjustmentRecord> {
    const db = unwrapUnitOfWork<PrismaLikeClient>(uow, input.tenantId);
    if (typeof db.payrollAdjustment?.create !== 'function') {
      throw new BadRequestException(
        'Payroll adjustment delegate is not available on transaction client.',
      );
    }

    const originCycle = await db.payrollCycle.findFirst({
      where: { tenantId: input.tenantId, cycleId: input.originCycleId },
    });
    if (!originCycle) {
      throw new NotFoundException(
        `Origin payroll cycle ${input.originCycleId} not found.`,
      );
    }

    let resolvedTargetCycleId: string | null = input.targetCycleId ?? null;
    if (resolvedTargetCycleId) {
      const targetCycle = await db.payrollCycle.findFirst({
        where: { tenantId: input.tenantId, cycleId: resolvedTargetCycleId },
      });
      if (!targetCycle) {
        throw new NotFoundException(
          `Target payroll cycle ${resolvedTargetCycleId} not found.`,
        );
      }
      const targetStatus = String(targetCycle.cycleStatus);
      if (
        targetStatus === 'LOCKED' ||
        targetStatus === 'PAID' ||
        targetStatus === 'VOIDED'
      ) {
        throw new ConflictException(
          `Cannot route forward payroll adjustment into ${targetStatus} cycle ${resolvedTargetCycleId}; target cycle must be open.`,
        );
      }
    } else {
      const originEndDate = originCycle.serviceEndDate
        ? toUtcDateOnly(originCycle.serviceEndDate as Date | string)
        : null;
      const originPayGroupId = originCycle.payGroupId
        ? String(originCycle.payGroupId)
        : null;
      const nextOpen = await db.payrollCycle.findFirst({
        where: {
          tenantId: input.tenantId,
          cycleId: { not: input.originCycleId },
          cycleStatus: { in: ['DRAFT', 'CALCULATED'] },
          ...(originPayGroupId ? { payGroupId: originPayGroupId } : {}),
          ...(originEndDate ? { serviceStartDate: { gt: originEndDate } } : {}),
        },
        orderBy: [{ serviceStartDate: 'asc' }, { createdAt: 'asc' }],
      });
      resolvedTargetCycleId = nextOpen ? String(nextOpen.cycleId) : null;
    }

    let normalizedDeltaKhr: string;
    try {
      const parsed = new Decimal(String(input.deltaAmountKhr).trim());
      if (!parsed.isFinite()) {
        throw new Error('non-finite');
      }
      normalizedDeltaKhr = ROUND0(parsed).toFixed(0);
    } catch {
      throw new BadRequestException(
        `Invalid deltaAmountKhr "${String(input.deltaAmountKhr)}" for forward payroll adjustment.`,
      );
    }

    const created = await db.payrollAdjustment.create({
      data: {
        tenantId: input.tenantId,
        employeeId: input.employeeId,
        originCycleId: input.originCycleId,
        targetCycleId: resolvedTargetCycleId,
        componentCode: input.componentCode.trim().slice(0, 64),
        deltaAmountKhr: normalizedDeltaKhr,
        sourceType: input.sourceType.trim().slice(0, 32),
        diffJson: input.diffJson,
        status: input.status ?? 'APPROVED',
        approvalWorkflowId: input.approvalWorkflowId ?? null,
      },
    });

    await db.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        workflowId: input.approvalWorkflowId ?? null,
        action: 'PAYROLL_FORWARD_ADJUSTMENT_CREATED',
        entityType: 'PayrollAdjustment',
        entityId: String(created.adjustmentId),
        isStatutoryOverride: false,
        summaryEn:
          input.summaryEn ??
          `Created forward-only payroll adjustment (${input.sourceType}) from locked cycle ${input.originCycleId} to ${resolvedTargetCycleId ?? 'next open cycle queue'}.`,
        beforeAfterJson: {
          adjustmentId: String(created.adjustmentId),
          employeeId: input.employeeId,
          originCycleId: input.originCycleId,
          targetCycleId: resolvedTargetCycleId,
          componentCode: input.componentCode,
          sourceType: input.sourceType,
          status: String(created.status),
        },
      },
    });

    return {
      adjustmentId: String(created.adjustmentId),
      tenantId: String(created.tenantId),
      employeeId: String(created.employeeId),
      originCycleId: String(created.originCycleId),
      targetCycleId: created.targetCycleId ? String(created.targetCycleId) : null,
      componentCode: String(created.componentCode),
      deltaAmountKhr: String(created.deltaAmountKhr),
      sourceType: String(created.sourceType),
      diffJson:
        created.diffJson && typeof created.diffJson === 'object'
          ? (created.diffJson as Record<string, unknown>)
          : {},
      status: String(created.status),
      approvalWorkflowId: created.approvalWorkflowId
        ? String(created.approvalWorkflowId)
        : null,
      createdAt:
        created.createdAt instanceof Date
          ? created.createdAt
          : new Date(String(created.createdAt ?? new Date().toISOString())),
    };
  }

  async recordWormAuditLogInUow(
    uow: UnitOfWork,
    input: RecordPayrollWormAuditInput,
  ): Promise<{ auditId: string }> {
    const db = unwrapUnitOfWork<PrismaLikeClient>(uow, input.tenantId);
    const audit = await db.wormAuditLog.create({
      data: {
        tenantId: input.tenantId,
        actorUserId: input.actorUserId,
        actorKind: 'HUMAN',
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        isStatutoryOverride: false,
        summaryEn: input.summaryEn,
        beforeAfterJson: input.beforeAfterJson,
      },
    });
    return { auditId: String(audit.auditId) };
  }

  async markCyclePaidAndAudit(
    input: MarkCyclePaidPersistInput,
  ): Promise<MarkCyclePaidPersistResult> {
    const paidAt = new Date();
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;

      let totalDisbursementKhr = '0';
      let periodMonth = '';
      let cycleCode = '';

      if (typeof db.$queryRaw === 'function') {
        const lockedRows = await db.$queryRaw<
          Array<{
            cycle_id: string;
            cycle_status: string;
            preparer_id?: string | null;
            period_month: string;
            cycle_code: string;
            total_disbursement: string | number;
          }>
        >`
          SELECT cycle_id, cycle_status, preparer_id, period_month, cycle_code, total_disbursement
            FROM payroll_cycles
           WHERE tenant_id = ${input.tenantId}::uuid
             AND cycle_id = ${input.cycleId}::uuid
           FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
        }
        if (locked.cycle_status !== 'LOCKED') {
          throw new ConflictException(
            `Invalid payroll cycle transition from ${locked.cycle_status} to PAID (cycle must be LOCKED first).`,
          );
        }
        if (
          locked.preparer_id &&
          String(locked.preparer_id).trim().toLowerCase() ===
            input.paidByUserId.trim().toLowerCase()
        ) {
          const detail =
            'Four-Eyes Segregation of Duties violation: preparer cannot mark their own payroll cycle as PAID.';
          throw new ForbiddenException({
            title: 'Four-Eyes Segregation of Duties Violation',
            message: detail,
            detail,
            code: 'PAYROLL_FOUR_EYES_SOD_VIOLATION',
          });
        }
        totalDisbursementKhr = new Decimal(String(locked.total_disbursement ?? '0')).toFixed(0);
        periodMonth = String(locked.period_month ?? '');
        cycleCode = String(locked.cycle_code ?? '');
      } else {
        const existing = await db.payrollCycle.findFirst({
          where: { tenantId: input.tenantId, cycleId: input.cycleId },
        });
        if (!existing) {
          throw new NotFoundException(`Payroll cycle ${input.cycleId} not found`);
        }
        if (String(existing.cycleStatus) !== 'LOCKED') {
          throw new ConflictException(
            `Invalid payroll cycle transition from ${String(existing.cycleStatus)} to PAID (cycle must be LOCKED first).`,
          );
        }
        if (
          existing.preparerId &&
          String(existing.preparerId).trim().toLowerCase() ===
            input.paidByUserId.trim().toLowerCase()
        ) {
          const detail =
            'Four-Eyes Segregation of Duties violation: preparer cannot mark their own payroll cycle as PAID.';
          throw new ForbiddenException({
            title: 'Four-Eyes Segregation of Duties Violation',
            message: detail,
            detail,
            code: 'PAYROLL_FOUR_EYES_SOD_VIOLATION',
          });
        }
        totalDisbursementKhr = new Decimal(String(existing.totalDisbursement ?? '0')).toFixed(0);
        periodMonth = String(existing.periodMonth ?? '');
        cycleCode = String(existing.cycleCode ?? '');
      }

      // Strictly mutate ONLY cycleStatus -> 'PAID' (respecting migration 0004 trigger!)
      await db.payrollCycle.update({
        where: { cycleId: input.cycleId, tenantId: input.tenantId },
        data: {
          cycleStatus: 'PAID',
        },
      });

      const audit = await db.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.paidByUserId,
          actorKind: 'HUMAN',
          action: 'PAYROLL_CYCLE_MARKED_PAID',
          entityType: 'PayrollCycle',
          entityId: input.cycleId,
          isStatutoryOverride: false,
          summaryEn: `Payroll cycle ${periodMonth} (${cycleCode}) marked PAID (${totalDisbursementKhr} KHR)`,
          beforeAfterJson: {
            previousStatus: 'LOCKED',
            cycleStatus: 'PAID',
            totalDisbursementKhr,
            paymentReference: input.paymentReference ?? null,
            paidNote: input.paidNote ?? null,
            paidAt: paidAt.toISOString(),
          },
        },
      });

      return {
        cycleId: input.cycleId,
        cycleStatus: 'PAID',
        paidByUserId: input.paidByUserId,
        paidAt,
        totalDisbursementKhr,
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
              branchId: true,
              departmentId: true,
              managerId: true,
              employeeCode: true,
              fullNameEn: true,
              fullNameKh: true,
              nssfId: true,
              bankCode: true,
              bankAccountEnc: true,
              branch: { select: { branchName: true } },
              department: { select: { deptName: true } },
              contracts: {
                where: { tenantId, status: { in: ['RUNNING', 'TERMINATED', 'EXPIRED'] } },
                orderBy: { validFrom: 'desc' },
                take: 1,
                select: { contractType: true, status: true },
              },
            },
          },
          payrollCycle: {
            select: { periodMonth: true, nbcUsdKhrRate: true, lockedAt: true },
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
              branchId: true,
              departmentId: true,
              managerId: true,
              employeeCode: true,
              fullNameEn: true,
              fullNameKh: true,
              nssfId: true,
              bankCode: true,
              bankAccountEnc: true,
              branch: { select: { branchName: true } },
              department: { select: { deptName: true } },
              contracts: {
                where: { tenantId, status: { in: ['RUNNING', 'TERMINATED', 'EXPIRED'] } },
                orderBy: { validFrom: 'desc' },
                take: 1,
                select: { contractType: true, status: true },
              },
            },
          },
          payrollCycle: {
            select: { periodMonth: true, nbcUsdKhrRate: true, lockedAt: true },
          },
        },
      });
      if (rows.length === 0) {
        return [];
      }
      const cycleIds = Array.from(new Set(rows.map((r) => String(r.cycleId))));
      const allLines = await db.payslipLineItem.findMany({
        where: { tenantId, cycleId: { in: cycleIds } },
        orderBy: [{ payslipSeq: 'asc' }, { lineSeq: 'asc' }],
      });
      const linesByComposite = new Map<string, PayslipLineItemPersistRecord[]>();
      for (const lineRow of allLines) {
        const mapped = this.mapLineItem(lineRow);
        const key = `${String(lineRow.cycleId)}:${mapped.payslipSeq}`;
        const list = linesByComposite.get(key) ?? [];
        list.push(mapped);
        linesByComposite.set(key, list);
      }

      return rows.map((r) =>
        this.mapPayslipDetail(
          r,
          linesByComposite.get(`${String(r.cycleId)}:${Number(r.payslipSeq)}`) ?? [],
        ),
      );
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
              branchId: true,
              departmentId: true,
              managerId: true,
              employeeCode: true,
              fullNameEn: true,
              fullNameKh: true,
              nssfId: true,
              bankCode: true,
              bankAccountEnc: true,
              branch: { select: { branchName: true } },
              department: { select: { deptName: true } },
              contracts: {
                where: { tenantId, status: { in: ['RUNNING', 'TERMINATED', 'EXPIRED'] } },
                orderBy: { validFrom: 'desc' },
                take: 1,
                select: { contractType: true, status: true },
              },
            },
          },
          payrollCycle: {
            select: { periodMonth: true, nbcUsdKhrRate: true, lockedAt: true },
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
    cycleId?: string,
  ): Promise<RuleTraceRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      if (cycleId && typeof db.ruleExecutionTrace.findMany === 'function') {
        const candidates = await db.ruleExecutionTrace.findMany({
          where: {
            tenantId,
            moduleKey: 'PAYROLL',
            targetRecordId: employeeId,
            ...(snapshotId ? { snapshotId } : {}),
          },
          orderBy: { executedAt: 'desc' },
          take: 20,
        });
        const matched =
          candidates.find((r) => {
            const fs = (r.factsSummary as Record<string, unknown> | undefined) ?? {};
            return fs.cycleId === cycleId;
          }) ??
          candidates.find((r) => {
            const fs = (r.factsSummary as Record<string, unknown> | undefined) ?? {};
            return fs.cycleId === undefined || fs.cycleId === null;
          });
        if (!matched) {
          return null;
        }
        return {
          snapshotId: String(matched.snapshotId),
          traceSeq: Number(matched.traceSeq),
          targetRecordId: String(matched.targetRecordId),
          factsSummary: (matched.factsSummary as Record<string, unknown>) ?? {},
          filterVerdict: String(matched.filterVerdict),
          rankPosition:
            matched.rankPosition === null || matched.rankPosition === undefined
              ? null
              : Number(matched.rankPosition),
          explainJson: (matched.explainJson as Record<string, unknown>) ?? {},
          executedAt: matched.executedAt as Date,
        };
      }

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
        rankPosition:
          row.rankPosition === null || row.rankPosition === undefined
            ? null
            : Number(row.rankPosition),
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
        where: { cycleId_payslipSeq: { cycleId, payslipSeq }, tenantId },
        data: { pdfObjectKey },
      });
    }, tenantId);
  }

  async resolveActorEmployeeScope(
    tenantId: string,
    userId: string,
  ): Promise<ActorEmployeeScopeRecord | null> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const emp = await db.employee.findFirst({
        where: { tenantId, userId },
        select: {
          employeeId: true,
          branchId: true,
          departmentId: true,
        },
      });
      if (!emp) {
        return null;
      }
      return {
        employeeId: String(emp.employeeId),
        branchId: emp.branchId ? String(emp.branchId) : null,
        departmentId: emp.departmentId ? String(emp.departmentId) : null,
      };
    }, tenantId);
  }

  async recordWormAuditLog(
    input: RecordPayrollWormAuditInput,
  ): Promise<{ auditId: string }> {
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const audit = await db.wormAuditLog.create({
        data: {
          tenantId: input.tenantId,
          actorUserId: input.actorUserId,
          actorKind: 'HUMAN',
          action: input.action,
          entityType: input.entityType,
          entityId: input.entityId,
          isStatutoryOverride: false,
          summaryEn: input.summaryEn,
          beforeAfterJson: input.beforeAfterJson,
        },
      });
      return { auditId: String(audit.auditId) };
    }, input.tenantId);
  }

  async findCycleExportAggregates(
    tenantId: string,
    cycleIds: string[],
  ): Promise<Map<string, PayrollCycleExportAggregate>> {
    if (cycleIds.length === 0) {
      return new Map();
    }
    return this.tenantPrisma.runInTenantTransaction(async (tx) => {
      const db = tx as PrismaLikeClient;
      const rows = await db.payslip.findMany({
        where: { tenantId, cycleId: { in: cycleIds } },
        select: {
          cycleId: true,
          grossPayEnc: true,
          netPayRoundedKhr: true,
          gdtTosTax: true,
          nssfContributions: true,
        },
      });

      const acc = new Map<
        string,
        {
          employeeCount: number;
          gross: Decimal;
          net: Decimal;
          tax: Decimal;
          nssf: Decimal;
        }
      >();

      for (const row of rows) {
        const cId = String(row.cycleId);
        const bucket = acc.get(cId) ?? {
          employeeCount: 0,
          gross: new Decimal('0'),
          net: new Decimal('0'),
          tax: new Decimal('0'),
          nssf: new Decimal('0'),
        };
        const grossStr = this.decryptField(row.grossPayEnc, '0', {
          tenantId,
          table: 'payslips',
          column: 'gross_pay_enc',
        });
        const nssf = (row.nssfContributions as Record<string, unknown> | undefined) ?? {};
        const nssfTotal = new Decimal(String(nssf.riskEmployerKhr ?? '0'))
          .plus(String(nssf.healthEmployerKhr ?? '0'))
          .plus(String(nssf.healthEmployeeKhr ?? '0'))
          .plus(String(nssf.pensionEmployeeKhr ?? '0'))
          .plus(String(nssf.pensionEmployerKhr ?? '0'));

        bucket.employeeCount += 1;
        bucket.gross = bucket.gross.plus(grossStr || '0');
        bucket.net = bucket.net.plus(String(row.netPayRoundedKhr ?? '0'));
        bucket.tax = bucket.tax.plus(String(row.gdtTosTax ?? '0'));
        bucket.nssf = bucket.nssf.plus(nssfTotal);
        acc.set(cId, bucket);
      }

      const out = new Map<string, PayrollCycleExportAggregate>();
      for (const [cId, bucket] of acc.entries()) {
        out.set(cId, {
          cycleId: cId,
          employeeCount: bucket.employeeCount,
          totalGrossKhr: ROUND0(bucket.gross).toFixed(0),
          totalNetKhr: ROUND0(bucket.net).toFixed(0),
          totalTaxKhr: ROUND0(bucket.tax).toFixed(0),
          totalNssfKhr: ROUND0(bucket.nssf).toFixed(0),
        });
      }
      return out;
    }, tenantId);
  }
}
