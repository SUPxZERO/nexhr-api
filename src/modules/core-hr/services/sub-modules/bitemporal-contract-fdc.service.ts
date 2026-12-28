import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  CONTRACT_STATUSES,
  CORE_HR_REPOSITORY,
  type ContractStatusValue,
  type ContractTypeValue,
  type ContractWithPriorTenureRecord,
  type CreateContractInput,
  type ICoreHrRepository,
  type PayBasisValue,
} from '../../data-access/interfaces/core-hr.repository.interface';

/** Cambodia Labor Law statutory caps & probation durations (Art. 67 & Art. 68; EMP-16..18). */
export const FDC_MAX_CUMULATIVE_MONTHS = 24;
export const FDC_WARN_90D_MONTHS = 21;
export const FDC_ALERT_THRESHOLDS_DAYS = [90, 60, 30, 15] as const;

export interface CoreHrRuleSnapshot {
  snapshotId?: string;
  moduleKey?: string;
  isStatutoryOverride?: boolean;
  rulePayload?: {
    maxCumulativeFdcMonths?: number;
    warnMonths?: number;
    [key: string]: unknown;
  } | null;
}

export interface ResolvedFdcPolicyLimits {
  maxAllowedMonths: number;
  warnMonths: number;
  appliedSnapshotId: string | null;
  isStatutoryOverride: boolean;
}

/**
 * Resolves effective FDC cap limits. Keeps the 24-month statutory cap by default;
 * overrides are permitted ONLY when a frozen `KnowledgeRuleSnapshot` explicitly
 * sets `isStatutoryOverride: true`.
 */
export function resolveFdcPolicyLimits(
  snapshot?: CoreHrRuleSnapshot | null,
): ResolvedFdcPolicyLimits {
  if (!snapshot || snapshot.isStatutoryOverride !== true) {
    return {
      maxAllowedMonths: FDC_MAX_CUMULATIVE_MONTHS,
      warnMonths: FDC_WARN_90D_MONTHS,
      appliedSnapshotId: null,
      isStatutoryOverride: false,
    };
  }

  const rawMax = snapshot.rulePayload?.maxCumulativeFdcMonths;
  const maxAllowedMonths =
    typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0
      ? rawMax
      : FDC_MAX_CUMULATIVE_MONTHS;

  const rawWarn = snapshot.rulePayload?.warnMonths;
  const warnMonths =
    typeof rawWarn === 'number' &&
    Number.isFinite(rawWarn) &&
    rawWarn > 0 &&
    rawWarn <= maxAllowedMonths
      ? rawWarn
      : Math.max(0, maxAllowedMonths - 3);

  return {
    maxAllowedMonths,
    warnMonths,
    appliedSnapshotId: snapshot.snapshotId ?? null,
    isStatutoryOverride: true,
  };
}

export const PROBATION_MONTHS = {
  MANUAL: 1,
  SKILLED: 2,
  SPECIALIZED: 3,
} as const;

export type ProbationWorkerClass = keyof typeof PROBATION_MONTHS;

export type FdcCapAlertCode =
  | 'WARN_90D_CAP'
  | 'TACIT_UDC_CONVERSION_PENDING'
  | null;

export const PROBATION_APPRAISAL_LEAD_DAYS = 14;

export interface FdcAlertSummary {
  totalCumulativeFdcMonths: number;
  remainingMonths: number;
  fdcCapAlert: FdcCapAlertCode;
  tacitUdcConversionPending: boolean;
}

export interface DecryptedContractView {
  contractId: string;
  tenantId: string;
  employeeId: string;
  contractType: ContractTypeValue;
  payBasis: PayBasisValue;
  baseSalary: string | null;
  salaryCurrency: string | null;
  validFrom: Date;
  validTo: Date | null;
  systemValidFrom: Date;
  supersedesContractId: string | null;
  version: number;
  cumulativeFdcMonths: number;
  priorCumulativeFdcMonths: number;
  priorFdcStartDate: Date | null;
  priorFdcGrossWagesTotal: number | null;
  probationMonths: number;
  tacitUdcConversionPending: boolean;
  status: ContractStatusValue;
  createdAt: Date;
  updatedAt: Date;
}

export interface InitialContractCommand {
  contractType: ContractTypeValue;
  payBasis: PayBasisValue;
  baseSalary: string;
  salaryCurrency?: string;
  validFrom: Date;
  validTo?: Date | null;
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
  probationMonths?: number;
  status?: string;
}

export interface CreateContractCommand extends InitialContractCommand {
  tenantId: string;
  employeeId: string;
  supersedesContractId?: string | null;
  /** Ignored on write in favor of server-computed duration from `validFrom..validTo`. */
  cumulativeFdcMonths?: number;
}

export interface UpdateContractCommand {
  contractType?: ContractTypeValue;
  payBasis?: PayBasisValue;
  baseSalary?: string;
  salaryCurrency?: string;
  validFrom?: Date;
  validTo?: Date | null;
  /** Ignored on write in favor of server-computed duration from `validFrom..validTo`. */
  cumulativeFdcMonths?: number;
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
  probationMonths?: number;
  tacitUdcConversionPending?: boolean;
  status?: string;
}

export interface FdcTenureEvaluation extends FdcAlertSummary {
  employeeId: string;
  tenantId: string;
  maxAllowedMonths: number;
  probationCapMonths: number;
  alertThresholdDays: number | null;
  contracts: ContractWithPriorTenureRecord[];
}

const VALID_CONTRACT_STATUS_SET = new Set<string>(CONTRACT_STATUSES);

/**
 * Normalizes incoming contract status to canonical `ContractStatusValue`.
 * Maps legacy `'ACTIVE'` -> `'RUNNING'`, defaults omitted/blank values to `'RUNNING'`,
 * and rejects unrecognized statuses with HTTP 400.
 */
export function normalizeContractStatus(
  rawStatus?: string | null,
): ContractStatusValue {
  if (rawStatus === undefined || rawStatus === null || rawStatus.trim() === '') {
    return 'RUNNING';
  }
  const normalized = rawStatus.trim().toUpperCase();
  if (normalized === 'ACTIVE') {
    return 'RUNNING';
  }
  if (VALID_CONTRACT_STATUS_SET.has(normalized)) {
    return normalized as ContractStatusValue;
  }
  throw new BadRequestException(
    `Invalid contract status "${rawStatus}". Allowed values: ${CONTRACT_STATUSES.join(', ')}.`,
  );
}

export function assertValidProbationMonths(probationMonths?: number): void {
  if (probationMonths === undefined) return;
  if (
    !Number.isInteger(probationMonths) ||
    probationMonths < 0 ||
    probationMonths > PROBATION_MONTHS.SPECIALIZED
  ) {
    throw new BadRequestException(
      `probationMonths must be an integer between 0 and ${PROBATION_MONTHS.SPECIALIZED} under Cambodian Labor Law Art. 68.`,
    );
  }
}

function addClampedUtcMonths(
  year: number,
  monthIndex: number,
  day: number,
  monthsToAdd: number,
): number {
  const totalMonths = year * 12 + monthIndex + monthsToAdd;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const daysInTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  const clampedDay = Math.min(day, daysInTargetMonth);
  return Date.UTC(targetYear, targetMonth, clampedDay);
}

/**
 * Computes exact inclusive calendar-month duration between `[validFrom, validTo]`
 * under Cambodian Labor Law Art. 67 (e.g. `2026-01-01..2026-12-31` => `12`,
 * `2026-07-01..2026-12-31` => `6`, `2025-01-01..2026-12-31` => `24`).
 */
export function computeFdcDurationMonths(validFrom: Date, validTo: Date): number {
  const sY = validFrom.getUTCFullYear();
  const sM = validFrom.getUTCMonth();
  const sD = validFrom.getUTCDate();
  const startMs = Date.UTC(sY, sM, sD);
  const endExclusiveDate = new Date(
    Date.UTC(
      validTo.getUTCFullYear(),
      validTo.getUTCMonth(),
      validTo.getUTCDate() + 1,
    ),
  );
  const endExclusiveMs = endExclusiveDate.getTime();
  if (endExclusiveMs <= startMs) {
    return 0;
  }

  let wholeMonths =
    (endExclusiveDate.getUTCFullYear() - sY) * 12 +
    (endExclusiveDate.getUTCMonth() - sM);
  if (addClampedUtcMonths(sY, sM, sD, wholeMonths) > endExclusiveMs) {
    wholeMonths = Math.max(0, wholeMonths - 1);
  }

  const anchorMs = addClampedUtcMonths(sY, sM, sD, wholeMonths);
  const nextAnchorMs = addClampedUtcMonths(sY, sM, sD, wholeMonths + 1);
  const spanDays = Math.max(
    1,
    Math.round((nextAnchorMs - anchorMs) / 86_400_000),
  );
  const remainderDays = Math.max(
    0,
    Math.round((endExclusiveMs - anchorMs) / 86_400_000),
  );

  return Number((wholeMonths + remainderDays / spanDays).toFixed(2));
}

export function classifyFdcCapAlert(
  totalCumulativeFdcMonths: number,
  tacitFlag: boolean,
  limits?: Pick<ResolvedFdcPolicyLimits, 'maxAllowedMonths' | 'warnMonths'>,
): FdcCapAlertCode {
  const maxAllowedMonths = limits?.maxAllowedMonths ?? FDC_MAX_CUMULATIVE_MONTHS;
  const warnMonths = limits?.warnMonths ?? FDC_WARN_90D_MONTHS;
  if (totalCumulativeFdcMonths >= maxAllowedMonths || tacitFlag) {
    return 'TACIT_UDC_CONVERSION_PENDING';
  }
  if (totalCumulativeFdcMonths >= warnMonths) {
    return 'WARN_90D_CAP';
  }
  return null;
}

/**
 * Computes total cumulative FDC tenure without double-counting `priorCumulativeFdcMonths`.
 * Each contract stores ONLY its own duration in `cumulativeFdcMonths` (with automatic
 * `validFrom..validTo` fallback if a legacy row stored `0`); `priorCumulativeFdcMonths`
 * represents Day-1 pre-system tenure carried on the record, so we take its maximum across FDC rows.
 */
export function computeTotalCumulativeFdcMonths(
  contracts: ReadonlyArray<
    Pick<
      ContractWithPriorTenureRecord,
      | 'contractType'
      | 'status'
      | 'cumulativeFdcMonths'
      | 'priorCumulativeFdcMonths'
    > & {
      validFrom?: Date;
      validTo?: Date | null;
    }
  >,
): number {
  const fdcContracts = contracts.filter((c) => {
    const st = c.status === 'ACTIVE' ? 'RUNNING' : c.status;
    return c.contractType === 'FDC' && st !== 'SUPERSEDED' && st !== 'CANCELLED';
  });
  if (fdcContracts.length === 0) {
    return 0;
  }
  const priorMonths = fdcContracts.reduce(
    (max, c) => Math.max(max, c.priorCumulativeFdcMonths),
    0,
  );
  const currentContractsMonths = fdcContracts.reduce((sum, c) => {
    const ownMonths =
      c.cumulativeFdcMonths > 0
        ? c.cumulativeFdcMonths
        : c.validFrom && c.validTo
          ? computeFdcDurationMonths(c.validFrom, c.validTo)
          : 0;
    return sum + ownMonths;
  }, 0);
  return Number((priorMonths + currentContractsMonths).toFixed(2));
}

export function buildFdcAlertSummary(
  contracts: ReadonlyArray<
    Pick<
      ContractWithPriorTenureRecord,
      | 'contractType'
      | 'status'
      | 'cumulativeFdcMonths'
      | 'priorCumulativeFdcMonths'
      | 'tacitUdcConversionPending'
    > & {
      validFrom?: Date;
      validTo?: Date | null;
    }
  >,
  ruleSnapshot?: CoreHrRuleSnapshot | null,
): FdcAlertSummary {
  const limits = resolveFdcPolicyLimits(ruleSnapshot);
  const totalCumulativeFdcMonths = computeTotalCumulativeFdcMonths(contracts);
  const remainingMonths = Math.max(
    0,
    Number((limits.maxAllowedMonths - totalCumulativeFdcMonths).toFixed(2)),
  );
  const hasTacitFlag = contracts.some(
    (c) => c.contractType === 'FDC' && c.tacitUdcConversionPending,
  );
  const fdcCapAlert = classifyFdcCapAlert(
    totalCumulativeFdcMonths,
    hasTacitFlag,
    limits,
  );
  const tacitUdcConversionPending =
    fdcCapAlert === 'TACIT_UDC_CONVERSION_PENDING';

  return {
    totalCumulativeFdcMonths,
    remainingMonths,
    fdcCapAlert,
    tacitUdcConversionPending,
  };
}

function assertValidDateRange(validFrom: Date, validTo: Date | null): void {
  if (
    Number.isNaN(validFrom.getTime()) ||
    (validTo !== null && Number.isNaN(validTo.getTime()))
  ) {
    throw new BadRequestException('Invalid contract validFrom or validTo date.');
  }
  if (validTo !== null && validFrom.getTime() > validTo.getTime()) {
    throw new BadRequestException(
      'Contract validFrom date must be on or before validTo date.',
    );
  }
}

function assertFdcHasValidTo(
  contractType: ContractTypeValue,
  validTo: Date | null,
): asserts validTo is Date {
  if (contractType === 'FDC' && validTo === null) {
    throw new BadRequestException(
      'Fixed-Duration Contracts (FDC) require an explicit validTo end date under Cambodian Labor Law Art. 67.',
    );
  }
}

function datesOverlap(
  aStart: Date,
  aEnd: Date | null,
  bStart: Date,
  bEnd: Date | null,
): boolean {
  const aEndMs = aEnd ? aEnd.getTime() : Number.POSITIVE_INFINITY;
  const bEndMs = bEnd ? bEnd.getTime() : Number.POSITIVE_INFINITY;
  return aStart.getTime() <= bEndMs && bStart.getTime() <= aEndMs;
}

@Injectable()
export class BiTemporalContractFdcService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
    private readonly fieldEncryption: FieldEncryptionService,
  ) {}

  getStatutoryProbationMonths(workerClass: ProbationWorkerClass): number {
    return PROBATION_MONTHS[workerClass];
  }

  private encryptSalary(baseSalary: string): string {
    if (this.fieldEncryption.isEncrypted(baseSalary)) {
      try {
        this.fieldEncryption.decrypt(baseSalary);
        return baseSalary;
      } catch {
        return this.fieldEncryption.encrypt(baseSalary);
      }
    }
    return this.fieldEncryption.encrypt(baseSalary);
  }

  private toDecryptedView(
    record: ContractWithPriorTenureRecord,
    includeSalary = true,
  ): DecryptedContractView {
    const normalizedStatus = VALID_CONTRACT_STATUS_SET.has(record.status)
      ? (record.status as ContractStatusValue)
      : record.status === 'ACTIVE'
        ? 'RUNNING'
        : 'RUNNING';

    return {
      contractId: record.contractId,
      tenantId: record.tenantId,
      employeeId: record.employeeId,
      contractType: record.contractType,
      payBasis: record.payBasis,
      baseSalary: includeSalary
        ? this.fieldEncryption.decrypt(record.baseSalaryEnc)
        : null,
      salaryCurrency: includeSalary ? record.salaryCurrency : null,
      validFrom: record.validFrom,
      validTo: record.validTo,
      systemValidFrom: record.systemValidFrom,
      supersedesContractId: record.supersedesContractId,
      version: record.version,
      cumulativeFdcMonths: record.cumulativeFdcMonths,
      priorCumulativeFdcMonths: record.priorCumulativeFdcMonths,
      priorFdcStartDate: record.priorFdcStartDate,
      priorFdcGrossWagesTotal: includeSalary
        ? record.priorFdcGrossWagesTotal
        : null,
      probationMonths: record.probationMonths,
      tacitUdcConversionPending: record.tacitUdcConversionPending,
      status: normalizedStatus,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  /**
   * Validates and prepares an initial contract payload for atomic `Employee` + `EmploymentContract`
   * creation (`POST /employees` with `initialContract` and `POST /employees/import-csv`).
   */
  prepareInitialContractInput(
    tenantId: string,
    command: InitialContractCommand,
    ruleSnapshot?: CoreHrRuleSnapshot | null,
  ): Omit<CreateContractInput, 'employeeId'> {
    const limits = resolveFdcPolicyLimits(ruleSnapshot);
    const validTo = command.validTo ?? null;
    assertValidDateRange(command.validFrom, validTo);
    assertValidProbationMonths(command.probationMonths);
    if (command.contractType === 'FDC') {
      assertFdcHasValidTo(command.contractType, validTo);
    }

    const nextStatus = normalizeContractStatus(command.status);
    const computedFdcMonths =
      command.contractType === 'FDC' && validTo
        ? computeFdcDurationMonths(command.validFrom, validTo)
        : 0;
    const priorFdcMonths = command.priorCumulativeFdcMonths ?? 0;
    const projectedTotal = Number(
      (computedFdcMonths + priorFdcMonths).toFixed(2),
    );

    if (
      command.contractType === 'FDC' &&
      nextStatus !== 'SUPERSEDED' &&
      nextStatus !== 'CANCELLED' &&
      projectedTotal >= limits.maxAllowedMonths
    ) {
      throw new ConflictException(
        `FDC cumulative tenure (${projectedTotal} months) meets or exceeds the ${limits.maxAllowedMonths}-month statutory cap. Convert contract to UDC instead.`,
      );
    }

    return {
      tenantId,
      contractType: command.contractType,
      payBasis: command.payBasis,
      baseSalaryEnc: this.encryptSalary(command.baseSalary),
      salaryCurrency: command.salaryCurrency ?? 'USD',
      validFrom: command.validFrom,
      validTo,
      supersedesContractId: null,
      cumulativeFdcMonths: computedFdcMonths,
      priorCumulativeFdcMonths: priorFdcMonths,
      priorFdcStartDate: command.priorFdcStartDate ?? null,
      priorFdcGrossWagesTotal: command.priorFdcGrossWagesTotal ?? 0,
      probationMonths: command.probationMonths ?? PROBATION_MONTHS.SPECIALIZED,
      tacitUdcConversionPending: false,
      status: nextStatus,
    };
  }

  async listContracts(
    tenantId: string,
    employeeId: string,
    options?: { includeSalary?: boolean },
  ): Promise<DecryptedContractView[]> {
    const contracts = await this.repository.findContractsWithPriorTenure(
      tenantId,
      employeeId,
    );
    const includeSalary = options?.includeSalary ?? true;
    return contracts.map((c) => this.toDecryptedView(c, includeSalary));
  }

  async createContract(
    command: CreateContractCommand,
    ruleSnapshot?: CoreHrRuleSnapshot | null,
  ): Promise<DecryptedContractView> {
    const limits = resolveFdcPolicyLimits(ruleSnapshot);
    const validTo = command.validTo ?? null;
    assertValidDateRange(command.validFrom, validTo);
    assertValidProbationMonths(command.probationMonths);
    if (command.contractType === 'FDC') {
      assertFdcHasValidTo(command.contractType, validTo);
    }

    const nextStatus = normalizeContractStatus(command.status);
    const computedFdcMonths =
      command.contractType === 'FDC' && validTo
        ? computeFdcDurationMonths(command.validFrom, validTo)
        : 0;

    const existing = await this.repository.findContractsWithPriorTenure(
      command.tenantId,
      command.employeeId,
    );

    if (command.supersedesContractId) {
      const supersededTarget = existing.find(
        (c) => c.contractId === command.supersedesContractId,
      );
      if (!supersededTarget) {
        throw new BadRequestException(
          `supersedesContractId ${command.supersedesContractId} does not belong to employee ${command.employeeId}.`,
        );
      }
    }

    if (nextStatus === 'RUNNING') {
      const overlapping = existing.find(
        (c) =>
          (c.status === 'RUNNING' || c.status === 'ACTIVE') &&
          c.contractId !== command.supersedesContractId &&
          datesOverlap(command.validFrom, validTo, c.validFrom, c.validTo),
      );
      if (overlapping) {
        throw new ConflictException(
          `Contract dates overlap with existing RUNNING contract ${overlapping.contractId}.`,
        );
      }
    }

    const candidateContracts = [
      ...existing.filter((c) => c.contractId !== command.supersedesContractId),
      {
        contractType: command.contractType,
        status: nextStatus,
        cumulativeFdcMonths: computedFdcMonths,
        priorCumulativeFdcMonths: command.priorCumulativeFdcMonths ?? 0,
        validFrom: command.validFrom,
        validTo,
      },
    ];
    const projectedTotal = computeTotalCumulativeFdcMonths(candidateContracts);

    if (
      command.contractType === 'FDC' &&
      nextStatus !== 'SUPERSEDED' &&
      nextStatus !== 'CANCELLED' &&
      projectedTotal >= limits.maxAllowedMonths
    ) {
      throw new ConflictException(
        `FDC cumulative tenure (${projectedTotal} months) meets or exceeds the ${limits.maxAllowedMonths}-month statutory cap. Convert contract to UDC instead.`,
      );
    }

    const baseSalaryEnc = this.encryptSalary(command.baseSalary);

    const created = await this.repository.createContract({
      tenantId: command.tenantId,
      employeeId: command.employeeId,
      contractType: command.contractType,
      payBasis: command.payBasis,
      baseSalaryEnc,
      salaryCurrency: command.salaryCurrency,
      validFrom: command.validFrom,
      validTo,
      supersedesContractId: command.supersedesContractId ?? null,
      cumulativeFdcMonths: computedFdcMonths,
      priorCumulativeFdcMonths: command.priorCumulativeFdcMonths,
      priorFdcStartDate: command.priorFdcStartDate ?? null,
      priorFdcGrossWagesTotal: command.priorFdcGrossWagesTotal,
      probationMonths: command.probationMonths,
      tacitUdcConversionPending: false,
      status: nextStatus,
    });

    return this.toDecryptedView(created, true);
  }

  async updateContract(
    tenantId: string,
    employeeId: string,
    contractId: string,
    command: UpdateContractCommand,
    ruleSnapshot?: CoreHrRuleSnapshot | null,
  ): Promise<DecryptedContractView> {
    const limits = resolveFdcPolicyLimits(ruleSnapshot);
    const existing = await this.repository.findContractById(
      tenantId,
      employeeId,
      contractId,
    );
    if (!existing) {
      throw new NotFoundException(
        `Contract ${contractId} not found for employee ${employeeId}`,
      );
    }

    const nextValidFrom = command.validFrom ?? existing.validFrom;
    const nextValidTo =
      command.validTo === undefined ? existing.validTo : command.validTo;
    assertValidDateRange(nextValidFrom, nextValidTo);
    assertValidProbationMonths(command.probationMonths);

    const nextContractType = command.contractType ?? existing.contractType;
    if (nextContractType === 'FDC') {
      assertFdcHasValidTo(nextContractType, nextValidTo);
    }

    const nextStatus =
      command.status !== undefined
        ? normalizeContractStatus(command.status)
        : normalizeContractStatus(existing.status);

    const computedFdcMonths =
      nextContractType === 'FDC' && nextValidTo
        ? computeFdcDurationMonths(nextValidFrom, nextValidTo)
        : 0;

    const allContracts = await this.repository.findContractsWithPriorTenure(
      tenantId,
      employeeId,
    );

    if (nextStatus === 'RUNNING') {
      const overlapping = allContracts.find(
        (c) =>
          c.contractId !== contractId &&
          (c.status === 'RUNNING' || c.status === 'ACTIVE') &&
          datesOverlap(nextValidFrom, nextValidTo, c.validFrom, c.validTo),
      );
      if (overlapping) {
        throw new ConflictException(
          `Contract dates overlap with existing RUNNING contract ${overlapping.contractId}.`,
        );
      }
    }

    const projectedContracts = allContracts.map((c) =>
      c.contractId === contractId
        ? {
            contractType: nextContractType,
            status: nextStatus,
            cumulativeFdcMonths: computedFdcMonths,
            priorCumulativeFdcMonths:
              command.priorCumulativeFdcMonths ??
              existing.priorCumulativeFdcMonths,
            validFrom: nextValidFrom,
            validTo: nextValidTo,
          }
        : c,
    );
    const projectedTotal = computeTotalCumulativeFdcMonths(projectedContracts);

    if (
      nextContractType === 'FDC' &&
      nextStatus !== 'SUPERSEDED' &&
      nextStatus !== 'CANCELLED' &&
      projectedTotal >= limits.maxAllowedMonths
    ) {
      throw new ConflictException(
        `FDC cumulative tenure (${projectedTotal} months) meets or exceeds the ${limits.maxAllowedMonths}-month statutory cap. Convert contract to UDC instead.`,
      );
    }

    const baseSalaryEnc =
      command.baseSalary !== undefined
        ? this.encryptSalary(command.baseSalary)
        : undefined;

    const updated = await this.repository.updateContract(
      tenantId,
      employeeId,
      contractId,
      {
        contractType: command.contractType,
        payBasis: command.payBasis,
        baseSalaryEnc,
        salaryCurrency: command.salaryCurrency,
        validFrom: command.validFrom,
        validTo: command.validTo,
        cumulativeFdcMonths: computedFdcMonths,
        priorCumulativeFdcMonths: command.priorCumulativeFdcMonths,
        priorFdcStartDate: command.priorFdcStartDate,
        priorFdcGrossWagesTotal: command.priorFdcGrossWagesTotal,
        probationMonths: command.probationMonths,
        tacitUdcConversionPending: command.tacitUdcConversionPending,
        status: nextStatus,
      },
    );

    return this.toDecryptedView(updated, true);
  }

  async evaluateFdcTenure(
    tenantId: string,
    employeeId: string,
    ruleSnapshot?: CoreHrRuleSnapshot | null,
  ): Promise<FdcTenureEvaluation> {
    const limits = resolveFdcPolicyLimits(ruleSnapshot);
    const contracts = await this.repository.findContractsWithPriorTenure(
      tenantId,
      employeeId,
    );
    const summary = buildFdcAlertSummary(contracts, ruleSnapshot);

    const remainingDaysApprox = summary.remainingMonths * 30;
    const alertThresholdDays =
      FDC_ALERT_THRESHOLDS_DAYS.find((d) => remainingDaysApprox <= d) ?? null;

    return {
      employeeId,
      tenantId,
      ...summary,
      maxAllowedMonths: limits.maxAllowedMonths,
      probationCapMonths: PROBATION_MONTHS.SPECIALIZED,
      alertThresholdDays,
      contracts,
    };
  }
}
