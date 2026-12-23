import { Inject, Injectable, NotFoundException } from '@nestjs/common';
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

export interface DecryptedContractView {
  contractId: string;
  tenantId: string;
  employeeId: string;
  contractType: ContractTypeValue;
  payBasis: PayBasisValue;
  baseSalary: string;
  salaryCurrency: string;
  validFrom: Date;
  validTo: Date | null;
  systemValidFrom: Date;
  supersedesContractId: string | null;
  version: number;
  cumulativeFdcMonths: number;
  priorCumulativeFdcMonths: number;
  priorFdcStartDate: Date | null;
  priorFdcGrossWagesTotal: number;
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

export interface FdcTenureEvaluation {
  employeeId: string;
  tenantId: string;
  totalCumulativeFdcMonths: number;
  maxAllowedMonths: number;
  remainingMonths: number;
  tacitUdcConversionPending: boolean;
  fdcCapAlert: FdcCapAlertCode;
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
  ): DecryptedContractView {
    return {
      contractId: record.contractId,
      tenantId: record.tenantId,
      employeeId: record.employeeId,
      contractType: record.contractType,
      payBasis: record.payBasis,
      baseSalary: this.fieldEncryption.decrypt(record.baseSalaryEnc),
      salaryCurrency: record.salaryCurrency,
      validFrom: record.validFrom,
      validTo: record.validTo,
      systemValidFrom: record.systemValidFrom,
      supersedesContractId: record.supersedesContractId,
      version: record.version,
      cumulativeFdcMonths: record.cumulativeFdcMonths,
      priorCumulativeFdcMonths: record.priorCumulativeFdcMonths,
      priorFdcStartDate: record.priorFdcStartDate,
      priorFdcGrossWagesTotal: record.priorFdcGrossWagesTotal,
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
  ): Promise<DecryptedContractView[]> {
    const contracts = await this.repository.findContractsWithPriorTenure(
      tenantId,
      employeeId,
    );
    return contracts.map((c) => this.toDecryptedView(c));
  }

  async createContract(
    command: CreateContractCommand,
  ): Promise<DecryptedContractView> {
    const existing = await this.repository.findContractsWithPriorTenure(
      command.tenantId,
      command.employeeId,
    );
    const priorTotal = existing
      .filter((c) => c.contractType === 'FDC')
      .reduce(
        (sum, c) => sum + c.cumulativeFdcMonths + c.priorCumulativeFdcMonths,
        0,
      );

    const addedMonths =
      command.contractType === 'FDC'
        ? (command.cumulativeFdcMonths ?? 0) +
          (command.priorCumulativeFdcMonths ?? 0)
        : 0;
    const tacitUdcConversionPending =
      command.contractType === 'FDC' &&
      priorTotal + addedMonths >= FDC_MAX_CUMULATIVE_MONTHS;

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
      validTo: command.validTo ?? null,
      supersedesContractId: command.supersedesContractId ?? null,
      cumulativeFdcMonths: command.cumulativeFdcMonths,
      priorCumulativeFdcMonths: command.priorCumulativeFdcMonths,
      priorFdcStartDate: command.priorFdcStartDate ?? null,
      priorFdcGrossWagesTotal: command.priorFdcGrossWagesTotal,
      probationMonths: command.probationMonths,
      tacitUdcConversionPending,
      status: command.status,
    });

    return this.toDecryptedView(created);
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

    return this.toDecryptedView(updated);
  }

  async evaluateFdcTenure(
    tenantId: string,
    employeeId: string,
  ): Promise<FdcTenureEvaluation> {
    const contracts = await this.repository.findContractsWithPriorTenure(
      tenantId,
      employeeId,
    );

    const totalCumulativeFdcMonths = contracts
      .filter((c) => c.contractType === 'FDC')
      .reduce(
        (sum, c) => sum + c.cumulativeFdcMonths + c.priorCumulativeFdcMonths,
        0,
      );

    const remainingMonths = Math.max(
      0,
      Number((FDC_MAX_CUMULATIVE_MONTHS - totalCumulativeFdcMonths).toFixed(2)),
    );

    const hasTacitFlag = contracts.some((c) => c.tacitUdcConversionPending);
    const fdcCapAlert = classifyFdcCapAlert(
      totalCumulativeFdcMonths,
      hasTacitFlag,
    );
    const tacitUdcConversionPending =
      fdcCapAlert === 'TACIT_UDC_CONVERSION_PENDING';

    const remainingDaysApprox = remainingMonths * 30;
    const alertThresholdDays =
      FDC_ALERT_THRESHOLDS_DAYS.find((d) => remainingDaysApprox <= d) ?? null;

    return {
      employeeId,
      tenantId,
      totalCumulativeFdcMonths: Number(totalCumulativeFdcMonths.toFixed(2)),
      maxAllowedMonths: FDC_MAX_CUMULATIVE_MONTHS,
      remainingMonths,
      tacitUdcConversionPending,
      fdcCapAlert,
      probationCapMonths: PROBATION_MONTHS.SPECIALIZED,
      alertThresholdDays,
      contracts,
    };
  }
}
