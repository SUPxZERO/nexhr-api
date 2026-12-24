import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  CORE_HR_REPOSITORY,
  type ContractTypeValue,
  type ContractWithPriorTenureRecord,
  type ICoreHrRepository,
  type PayBasisValue,
} from '../../data-access/interfaces/core-hr.repository.interface';

/** Cambodia Labor Law statutory caps & probation durations (EMP-16, EMP-17, EMP-18). */
export const FDC_MAX_CUMULATIVE_MONTHS = 24;
export const FDC_WARN_90D_MONTHS = 21;
export const FDC_ALERT_THRESHOLDS_DAYS = [90, 60, 30, 15] as const;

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
  status: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateContractCommand {
  tenantId: string;
  employeeId: string;
  contractType: ContractTypeValue;
  payBasis: PayBasisValue;
  baseSalary: string;
  salaryCurrency?: string;
  validFrom: Date;
  validTo?: Date | null;
  supersedesContractId?: string | null;
  cumulativeFdcMonths?: number;
  priorCumulativeFdcMonths?: number;
  priorFdcStartDate?: Date | null;
  priorFdcGrossWagesTotal?: number;
  probationMonths?: number;
  status?: string;
}

export interface UpdateContractCommand {
  contractType?: ContractTypeValue;
  payBasis?: PayBasisValue;
  baseSalary?: string;
  salaryCurrency?: string;
  validFrom?: Date;
  validTo?: Date | null;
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

export function classifyFdcCapAlert(
  totalCumulativeFdcMonths: number,
  tacitFlag: boolean,
): FdcCapAlertCode {
  if (totalCumulativeFdcMonths >= FDC_MAX_CUMULATIVE_MONTHS || tacitFlag) {
    return 'TACIT_UDC_CONVERSION_PENDING';
  }
  if (totalCumulativeFdcMonths >= FDC_WARN_90D_MONTHS) {
    return 'WARN_90D_CAP';
  }
  return null;
}

/**
 * Computes total cumulative FDC tenure without double-counting `priorCumulativeFdcMonths`.
 * Each contract stores ONLY its own duration in `cumulativeFdcMonths`; `priorCumulativeFdcMonths`
 * represents Day-1 pre-system tenure carried on the record, so we take its maximum across FDC rows.
 */
export function computeTotalCumulativeFdcMonths(
  contracts: ReadonlyArray<
    Pick<
      ContractWithPriorTenureRecord,
      'contractType' | 'status' | 'cumulativeFdcMonths' | 'priorCumulativeFdcMonths'
    >
  >,
): number {
  const fdcContracts = contracts.filter(
    (c) =>
      c.contractType === 'FDC' &&
      c.status !== 'SUPERSEDED' &&
      c.status !== 'CANCELLED',
  );
  if (fdcContracts.length === 0) {
    return 0;
  }
  const priorMonths = fdcContracts.reduce(
    (max, c) => Math.max(max, c.priorCumulativeFdcMonths),
    0,
  );
  const currentContractsMonths = fdcContracts.reduce(
    (sum, c) => sum + c.cumulativeFdcMonths,
    0,
  );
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
    >
  >,
): FdcAlertSummary {
  const totalCumulativeFdcMonths = computeTotalCumulativeFdcMonths(contracts);
  const remainingMonths = Math.max(
    0,
    Number((FDC_MAX_CUMULATIVE_MONTHS - totalCumulativeFdcMonths).toFixed(2)),
  );
  const hasTacitFlag = contracts.some(
    (c) => c.contractType === 'FDC' && c.tacitUdcConversionPending,
  );
  const fdcCapAlert = classifyFdcCapAlert(
    totalCumulativeFdcMonths,
    hasTacitFlag,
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
  if (validTo !== null && validFrom.getTime() > validTo.getTime()) {
    throw new BadRequestException(
      'Contract validFrom date must be on or before validTo date.',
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

  private toDecryptedView(
    record: ContractWithPriorTenureRecord,
    includeSalary = true,
  ): DecryptedContractView {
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
      status: record.status,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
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
  ): Promise<DecryptedContractView> {
    const validTo = command.validTo ?? null;
    assertValidDateRange(command.validFrom, validTo);

    const existing = await this.repository.findContractsWithPriorTenure(
      command.tenantId,
      command.employeeId,
    );

    const nextStatus = command.status ?? 'RUNNING';
    if (nextStatus === 'RUNNING') {
      const overlapping = existing.find(
        (c) =>
          c.status === 'RUNNING' &&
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
        cumulativeFdcMonths: command.cumulativeFdcMonths ?? 0,
        priorCumulativeFdcMonths: command.priorCumulativeFdcMonths ?? 0,
      },
    ];
    const projectedTotal = computeTotalCumulativeFdcMonths(candidateContracts);

    if (
      command.contractType === 'FDC' &&
      projectedTotal >= FDC_MAX_CUMULATIVE_MONTHS
    ) {
      throw new ConflictException(
        `FDC cumulative tenure (${projectedTotal} months) meets or exceeds the ${FDC_MAX_CUMULATIVE_MONTHS}-month statutory cap. Convert contract to UDC instead.`,
      );
    }

    const baseSalaryEnc = this.fieldEncryption.isEncrypted(command.baseSalary)
      ? command.baseSalary
      : this.fieldEncryption.encrypt(command.baseSalary);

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
      cumulativeFdcMonths: command.cumulativeFdcMonths,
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
  ): Promise<DecryptedContractView> {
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

    const nextContractType = command.contractType ?? existing.contractType;
    const nextStatus = command.status ?? existing.status;

    const allContracts = await this.repository.findContractsWithPriorTenure(
      tenantId,
      employeeId,
    );

    if (nextStatus === 'RUNNING') {
      const overlapping = allContracts.find(
        (c) =>
          c.contractId !== contractId &&
          c.status === 'RUNNING' &&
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
            cumulativeFdcMonths:
              command.cumulativeFdcMonths ?? existing.cumulativeFdcMonths,
            priorCumulativeFdcMonths:
              command.priorCumulativeFdcMonths ??
              existing.priorCumulativeFdcMonths,
          }
        : c,
    );
    const projectedTotal = computeTotalCumulativeFdcMonths(projectedContracts);

    if (
      nextContractType === 'FDC' &&
      nextStatus === 'RUNNING' &&
      projectedTotal >= FDC_MAX_CUMULATIVE_MONTHS
    ) {
      throw new ConflictException(
        `FDC cumulative tenure (${projectedTotal} months) meets or exceeds the ${FDC_MAX_CUMULATIVE_MONTHS}-month statutory cap. Convert contract to UDC instead.`,
      );
    }

    const baseSalaryEnc =
      command.baseSalary !== undefined
        ? this.fieldEncryption.isEncrypted(command.baseSalary)
          ? command.baseSalary
          : this.fieldEncryption.encrypt(command.baseSalary)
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
        cumulativeFdcMonths: command.cumulativeFdcMonths,
        priorCumulativeFdcMonths: command.priorCumulativeFdcMonths,
        priorFdcStartDate: command.priorFdcStartDate,
        priorFdcGrossWagesTotal: command.priorFdcGrossWagesTotal,
        probationMonths: command.probationMonths,
        tacitUdcConversionPending: command.tacitUdcConversionPending,
        status: command.status,
      },
    );

    return this.toDecryptedView(updated, true);
  }

  async evaluateFdcTenure(
    tenantId: string,
    employeeId: string,
  ): Promise<FdcTenureEvaluation> {
    const contracts = await this.repository.findContractsWithPriorTenure(
      tenantId,
      employeeId,
    );
    const summary = buildFdcAlertSummary(contracts);

    const remainingDaysApprox = summary.remainingMonths * 30;
    const alertThresholdDays =
      FDC_ALERT_THRESHOLDS_DAYS.find((d) => remainingDaysApprox <= d) ?? null;

    return {
      employeeId,
      tenantId,
      ...summary,
      maxAllowedMonths: FDC_MAX_CUMULATIVE_MONTHS,
      probationCapMonths: PROBATION_MONTHS.SPECIALIZED,
      alertThresholdDays,
      contracts,
    };
  }
}
