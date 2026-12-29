import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import { isValidUuid } from '../../../../common/utils/uuid.util';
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
const MAX_STATUTORY_OVERRIDE_FDC_MONTHS = 120;
const MAX_FDC_MONTHS_BOUND = 600;
const MAX_CONTRACT_MONETARY_AMOUNT = new Decimal('999999999999.99');
const STRICT_DECIMAL_REGEX = /^\d+(?:\.\d{1,4})?$/;
const STRICT_ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const SALARY_CURRENCY_REGEX = /^[A-Za-z]{3,8}$/;
const EMPLOYMENT_CONTRACTS_TABLE = 'employment_contracts';
const BASE_SALARY_ENC_COLUMN = 'base_salary_enc';

/**
 * Parses a strict ISO `YYYY-MM-DD` calendar date into a UTC midnight `Date`,
 * rejecting impossible calendar dates such as `2026-02-31` or `2026-02-29`
 * that V8 `new Date(...)` would otherwise silently roll over.
 */
export function parseStrictIsoCalendarDate(
  value: string,
  fieldName = 'date',
): Date {
  if (typeof value !== 'string' || !STRICT_ISO_DATE_REGEX.test(value)) {
    throw new BadRequestException(
      `Invalid ${fieldName}: expected ISO calendar date YYYY-MM-DD.`,
    );
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    throw new BadRequestException(
      `Invalid ${fieldName} "${value}": nonexistent calendar date.`,
    );
  }
  return dt;
}

function toUtcDateMs(date: Date): number {
  return Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
  );
}

function normalizeOptionalSalaryCurrency(
  currency: string | undefined,
): string | undefined {
  if (currency === undefined) return undefined;
  const normalized = currency.trim().toUpperCase();
  if (!SALARY_CURRENCY_REGEX.test(normalized)) {
    throw new BadRequestException(
      'salaryCurrency must be a 3-8 letter currency code (e.g. USD, KHR).',
    );
  }
  return normalized;
}

function summarizeContractForAudit(
  record: ContractWithPriorTenureRecord,
  extra?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    contractId: record.contractId,
    employeeId: record.employeeId,
    contractType: record.contractType,
    payBasis: record.payBasis,
    salaryCurrency: record.salaryCurrency,
    validFrom: record.validFrom.toISOString().slice(0, 10),
    validTo: record.validTo ? record.validTo.toISOString().slice(0, 10) : null,
    supersedesContractId: record.supersedesContractId,
    version: record.version,
    cumulativeFdcMonths: record.cumulativeFdcMonths,
    priorCumulativeFdcMonths: record.priorCumulativeFdcMonths,
    probationMonths: record.probationMonths,
    tacitUdcConversionPending: record.tacitUdcConversionPending,
    status: record.status,
    ...extra,
  };
}

export interface CoreHrRuleSnapshot {
  snapshotId?: string;
  moduleKey?: string;
  isStatutoryOverride?: boolean;
  overrideReason?: string | null;
  justification?: string | null;
  approvedByUserId?: string | null;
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
  overrideReason: string | null;
}

/**
 * Resolves effective FDC cap limits. Keeps the 24-month statutory cap by default;
 * overrides are permitted ONLY when a frozen `CORE_HR` `KnowledgeRuleSnapshot`
 * with a non-empty `snapshotId` explicitly sets `isStatutoryOverride: true`.
 */
export function resolveFdcPolicyLimits(
  snapshot?: CoreHrRuleSnapshot | null,
): ResolvedFdcPolicyLimits {
  const defaultLimits: ResolvedFdcPolicyLimits = {
    maxAllowedMonths: FDC_MAX_CUMULATIVE_MONTHS,
    warnMonths: FDC_WARN_90D_MONTHS,
    appliedSnapshotId: null,
    isStatutoryOverride: false,
    overrideReason: null,
  };

  if (!snapshot || snapshot.isStatutoryOverride !== true) {
    return defaultLimits;
  }
  if (snapshot.moduleKey !== undefined && snapshot.moduleKey !== 'CORE_HR') {
    return defaultLimits;
  }
  const snapshotId = snapshot.snapshotId?.trim();
  if (!snapshotId) {
    return defaultLimits;
  }

  const rawReason =
    snapshot.overrideReason !== undefined
      ? snapshot.overrideReason
      : snapshot.justification;
  if (typeof rawReason === 'string' && rawReason.trim() === '') {
    return defaultLimits;
  }
  const overrideReason =
    typeof rawReason === 'string' ? rawReason.trim() : null;

  const rawMax = snapshot.rulePayload?.maxCumulativeFdcMonths;
  const maxAllowedMonths =
    typeof rawMax === 'number' &&
    Number.isFinite(rawMax) &&
    rawMax > 0 &&
    rawMax <= MAX_STATUTORY_OVERRIDE_FDC_MONTHS
      ? new Decimal(rawMax).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
      : FDC_MAX_CUMULATIVE_MONTHS;

  const rawWarn = snapshot.rulePayload?.warnMonths;
  const warnMonths =
    typeof rawWarn === 'number' &&
    Number.isFinite(rawWarn) &&
    rawWarn > 0 &&
    rawWarn <= maxAllowedMonths
      ? new Decimal(rawWarn)
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          .toNumber()
      : Decimal.max(0, new Decimal(maxAllowedMonths).minus(3)).toNumber();

  return {
    maxAllowedMonths,
    warnMonths,
    appliedSnapshotId: snapshotId,
    isStatutoryOverride: true,
    overrideReason,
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
  actorUserId?: string;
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
  actorUserId?: string;
}

export interface FdcTenureEvaluation extends FdcAlertSummary {
  employeeId: string;
  tenantId: string;
  maxAllowedMonths: number;
  probationCapMonths: number;
  alertThresholdDays: number | null;
  appliedSnapshotId: string | null;
  isStatutoryOverride: boolean;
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

  return new Decimal(wholeMonths)
    .plus(new Decimal(remainderDays).div(spanDays))
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();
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
  const priorMonths = fdcContracts.reduce((max, c) => {
    const val = c.priorCumulativeFdcMonths;
    return Number.isFinite(val) && val > 0 ? Decimal.max(max, val) : max;
  }, new Decimal(0));
  const currentContractsMonths = fdcContracts.reduce((sum, c) => {
    const ownMonths =
      Number.isFinite(c.cumulativeFdcMonths) && c.cumulativeFdcMonths > 0
        ? c.cumulativeFdcMonths
        : c.validFrom && c.validTo
          ? computeFdcDurationMonths(c.validFrom, c.validTo)
          : 0;
    return sum.plus(ownMonths);
  }, new Decimal(0));
  return priorMonths
    .plus(currentContractsMonths)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();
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
  const remainingMonths = Decimal.max(
    0,
    new Decimal(limits.maxAllowedMonths).minus(totalCumulativeFdcMonths),
  )
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toNumber();
  const hasTacitFlag = contracts.some((c) => {
    const st = c.status === 'ACTIVE' ? 'RUNNING' : c.status;
    return (
      c.contractType === 'FDC' &&
      st !== 'SUPERSEDED' &&
      st !== 'CANCELLED' &&
      c.tacitUdcConversionPending
    );
  });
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

function assertValidMonetarySalaryString(rawSalary: string): string {
  if (typeof rawSalary !== 'string') {
    throw new BadRequestException('baseSalary must be a valid decimal string.');
  }
  const trimmed = rawSalary.trim();
  if (!STRICT_DECIMAL_REGEX.test(trimmed)) {
    throw new BadRequestException(
      'baseSalary must be a non-negative decimal amount with up to 4 decimal places.',
    );
  }
  let parsed: Decimal;
  try {
    parsed = new Decimal(trimmed);
  } catch {
    throw new BadRequestException('baseSalary must be a valid decimal number.');
  }
  if (!parsed.isFinite() || parsed.isNegative()) {
    throw new BadRequestException(
      'baseSalary must be a finite non-negative amount.',
    );
  }
  if (parsed.gt(MAX_CONTRACT_MONETARY_AMOUNT)) {
    throw new BadRequestException(
      `baseSalary exceeds maximum allowed amount (${MAX_CONTRACT_MONETARY_AMOUNT.toFixed(2)}).`,
    );
  }
  return trimmed;
}

function assertValidMonetaryNumber(
  value: number | undefined,
  fieldName: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new BadRequestException(
      `${fieldName} must be a finite non-negative number.`,
    );
  }
  const parsed = new Decimal(value);
  if (parsed.gt(MAX_CONTRACT_MONETARY_AMOUNT)) {
    throw new BadRequestException(
      `${fieldName} exceeds maximum allowed amount (${MAX_CONTRACT_MONETARY_AMOUNT.toFixed(2)}).`,
    );
  }
  return parsed.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

function assertValidPriorFdcMonths(
  value: number | undefined,
): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > MAX_FDC_MONTHS_BOUND
  ) {
    throw new BadRequestException(
      `priorCumulativeFdcMonths must be a finite number between 0 and ${MAX_FDC_MONTHS_BOUND}.`,
    );
  }
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
}

function assertValidOptionalDate(
  value: Date | null | undefined,
  fieldName: string,
): void {
  if (value === undefined || value === null) return;
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new BadRequestException(`Invalid ${fieldName} date.`);
  }
}

function assertValidDateRange(validFrom: Date, validTo: Date | null): void {
  if (
    !(validFrom instanceof Date) ||
    Number.isNaN(validFrom.getTime()) ||
    (validTo !== null &&
      (!(validTo instanceof Date) || Number.isNaN(validTo.getTime())))
  ) {
    throw new BadRequestException('Invalid contract validFrom or validTo date.');
  }
  if (validTo !== null && toUtcDateMs(validFrom) > toUtcDateMs(validTo)) {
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
  const aStartDay = toUtcDateMs(aStart);
  const bStartDay = toUtcDateMs(bStart);
  const aEndDay = aEnd ? toUtcDateMs(aEnd) : Number.POSITIVE_INFINITY;
  const bEndDay = bEnd ? toUtcDateMs(bEnd) : Number.POSITIVE_INFINITY;
  return aStartDay <= bEndDay && bStartDay <= aEndDay;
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

  private buildSalaryAad(tenantId: string): string {
    return FieldEncryptionService.formatAad(
      tenantId,
      EMPLOYMENT_CONTRACTS_TABLE,
      BASE_SALARY_ENC_COLUMN,
    );
  }

  private encryptSalary(tenantId: string, baseSalary: string): string {
    const aad = this.buildSalaryAad(tenantId);

    if (this.fieldEncryption.isV2Encrypted(baseSalary)) {
      let decrypted: string;
      try {
        decrypted = this.fieldEncryption.decryptStrict(baseSalary, aad);
      } catch {
        throw new BadRequestException(
          'Invalid encrypted baseSalary payload for active tenant/column context.',
        );
      }
      assertValidMonetarySalaryString(decrypted);
      return baseSalary;
    }

    if (this.fieldEncryption.isEncrypted(baseSalary)) {
      let decrypted: string | null = null;
      try {
        decrypted = this.fieldEncryption.decrypt(baseSalary);
      } catch {
        decrypted = null;
      }
      if (decrypted !== null) {
        const validatedLegacy = assertValidMonetarySalaryString(decrypted);
        // Always upgrade legacy v1 ciphertext to AAD-bound v2 on write.
        return this.fieldEncryption.encrypt(validatedLegacy, aad);
      }
    }

    const validated = assertValidMonetarySalaryString(baseSalary);
    return this.fieldEncryption.encrypt(validated, aad);
  }

  private async recordContractAuditIfAvailable(params: {
    tenantId: string;
    actorUserId?: string;
    action: string;
    entityId: string;
    summaryEn: string;
    summaryKh: string;
    beforeAfterJson: Record<string, unknown>;
  }): Promise<void> {
    if (
      !this.repository.writeAuditLog ||
      !params.actorUserId ||
      !isValidUuid(params.actorUserId)
    ) {
      return;
    }
    await this.repository.writeAuditLog({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      actorKind: 'HUMAN',
      action: params.action,
      entityType: 'EmploymentContract',
      entityId: params.entityId,
      summaryEn: params.summaryEn,
      summaryKh: params.summaryKh,
      beforeAfterJson: params.beforeAfterJson,
    });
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
    const salaryAad = includeSalary
      ? this.buildSalaryAad(record.tenantId)
      : undefined;

    return {
      contractId: record.contractId,
      tenantId: record.tenantId,
      employeeId: record.employeeId,
      contractType: record.contractType,
      payBasis: record.payBasis,
      baseSalary: includeSalary
        ? this.fieldEncryption.decrypt(record.baseSalaryEnc, salaryAad)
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
    assertValidOptionalDate(command.priorFdcStartDate, 'priorFdcStartDate');
    assertValidProbationMonths(command.probationMonths);
    const priorFdcMonths =
      assertValidPriorFdcMonths(command.priorCumulativeFdcMonths) ?? 0;
    const priorFdcGrossWagesTotal =
      assertValidMonetaryNumber(
        command.priorFdcGrossWagesTotal,
        'priorFdcGrossWagesTotal',
      ) ?? 0;
    if (command.contractType === 'FDC') {
      assertFdcHasValidTo(command.contractType, validTo);
    }

    const nextStatus = normalizeContractStatus(command.status);
    const computedFdcMonths =
      command.contractType === 'FDC' && validTo
        ? computeFdcDurationMonths(command.validFrom, validTo)
        : 0;
    const projectedTotal = new Decimal(computedFdcMonths)
      .plus(priorFdcMonths)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toNumber();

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
      baseSalaryEnc: this.encryptSalary(tenantId, command.baseSalary),
      salaryCurrency: normalizeOptionalSalaryCurrency(command.salaryCurrency) ?? 'USD',
      validFrom: command.validFrom,
      validTo,
      supersedesContractId: null,
      cumulativeFdcMonths: computedFdcMonths,
      priorCumulativeFdcMonths: priorFdcMonths,
      priorFdcStartDate: command.priorFdcStartDate ?? null,
      priorFdcGrossWagesTotal,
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
    assertValidOptionalDate(command.priorFdcStartDate, 'priorFdcStartDate');
    assertValidProbationMonths(command.probationMonths);
    const priorFdcMonths = assertValidPriorFdcMonths(
      command.priorCumulativeFdcMonths,
    );
    const priorFdcGrossWagesTotal = assertValidMonetaryNumber(
      command.priorFdcGrossWagesTotal,
      'priorFdcGrossWagesTotal',
    );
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
      const targetStatus = normalizeContractStatus(supersededTarget.status);
      if (targetStatus !== 'RUNNING') {
        throw new ConflictException(
          `Cannot supersede non-RUNNING contract ${command.supersedesContractId} (current status: ${targetStatus}).`,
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
        priorCumulativeFdcMonths: priorFdcMonths ?? 0,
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

    const salaryCurrency = normalizeOptionalSalaryCurrency(
      command.salaryCurrency,
    );
    const baseSalaryEnc = this.encryptSalary(
      command.tenantId,
      command.baseSalary,
    );

    const created = await this.repository.createContract({
      tenantId: command.tenantId,
      employeeId: command.employeeId,
      contractType: command.contractType,
      payBasis: command.payBasis,
      baseSalaryEnc,
      salaryCurrency,
      validFrom: command.validFrom,
      validTo,
      supersedesContractId: command.supersedesContractId ?? null,
      cumulativeFdcMonths: computedFdcMonths,
      priorCumulativeFdcMonths: priorFdcMonths,
      priorFdcStartDate: command.priorFdcStartDate ?? null,
      priorFdcGrossWagesTotal,
      probationMonths: command.probationMonths,
      tacitUdcConversionPending: false,
      status: nextStatus,
    });

    await this.recordContractAuditIfAvailable({
      tenantId: command.tenantId,
      actorUserId: command.actorUserId,
      action: 'CONTRACT_CREATED',
      entityId: created.contractId,
      summaryEn: `Created ${created.contractType} contract (${created.status}) for employee ${created.employeeId}`,
      summaryKh: `បានបង្កើតកិច្ចសន្យា ${created.contractType} សម្រាប់បុគ្គលិក ${created.employeeId}`,
      beforeAfterJson: {
        before: null,
        after: summarizeContractForAudit(created),
      },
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
    assertValidOptionalDate(command.priorFdcStartDate, 'priorFdcStartDate');
    assertValidProbationMonths(command.probationMonths);
    const priorFdcMonths = assertValidPriorFdcMonths(
      command.priorCumulativeFdcMonths,
    );
    const priorFdcGrossWagesTotal = assertValidMonetaryNumber(
      command.priorFdcGrossWagesTotal,
      'priorFdcGrossWagesTotal',
    );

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
              priorFdcMonths ?? existing.priorCumulativeFdcMonths,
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

    const salaryCurrency = normalizeOptionalSalaryCurrency(
      command.salaryCurrency,
    );
    const baseSalaryEnc =
      command.baseSalary !== undefined
        ? this.encryptSalary(tenantId, command.baseSalary)
        : undefined;

    const updated = await this.repository.updateContract(
      tenantId,
      employeeId,
      contractId,
      {
        contractType: command.contractType,
        payBasis: command.payBasis,
        baseSalaryEnc,
        salaryCurrency,
        validFrom: command.validFrom,
        validTo: command.validTo,
        cumulativeFdcMonths: computedFdcMonths,
        priorCumulativeFdcMonths: priorFdcMonths,
        priorFdcStartDate: command.priorFdcStartDate,
        priorFdcGrossWagesTotal,
        probationMonths: command.probationMonths,
        tacitUdcConversionPending: command.tacitUdcConversionPending,
        status: nextStatus,
      },
    );

    await this.recordContractAuditIfAvailable({
      tenantId,
      actorUserId: command.actorUserId,
      action: 'CONTRACT_UPDATED',
      entityId: contractId,
      summaryEn: `Updated ${updated.contractType} contract (${updated.status}) for employee ${employeeId}`,
      summaryKh: `បានកែប្រែកិច្ចសន្យា ${updated.contractType} សម្រាប់បុគ្គលិក ${employeeId}`,
      beforeAfterJson: {
        before: summarizeContractForAudit(existing),
        after: summarizeContractForAudit(updated, {
          salaryUpdated: command.baseSalary !== undefined,
        }),
      },
    });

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

    const remainingDaysApprox = new Decimal(summary.remainingMonths).mul(30);
    const alertThresholdDays =
      [...FDC_ALERT_THRESHOLDS_DAYS]
        .sort((a, b) => a - b)
        .find((d) => remainingDaysApprox.lte(d)) ?? null;

    return {
      employeeId,
      tenantId,
      ...summary,
      maxAllowedMonths: limits.maxAllowedMonths,
      probationCapMonths: PROBATION_MONTHS.SPECIALIZED,
      alertThresholdDays,
      appliedSnapshotId: limits.appliedSnapshotId,
      isStatutoryOverride: limits.isStatutoryOverride,
      contracts,
    };
  }
}
