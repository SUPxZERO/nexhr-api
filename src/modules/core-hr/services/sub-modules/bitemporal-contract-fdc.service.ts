import { Inject, Injectable } from '@nestjs/common';
import {
  CORE_HR_REPOSITORY,
  type ContractWithPriorTenureRecord,
  type ICoreHrRepository,
} from '../../data-access/interfaces/core-hr.repository.interface';

/** Cambodia Labor Law statutory caps & probation durations (EMP-16, EMP-17, EMP-18). */
export const FDC_MAX_CUMULATIVE_MONTHS = 24;
export const FDC_ALERT_THRESHOLDS_DAYS = [90, 60, 30, 15] as const;

export const PROBATION_MONTHS = {
  MANUAL: 1,
  SKILLED: 2,
  SPECIALIZED: 3,
} as const;

export type ProbationWorkerClass = keyof typeof PROBATION_MONTHS;

export const PROBATION_APPRAISAL_LEAD_DAYS = 14;

export interface FdcTenureEvaluation {
  employeeId: string;
  tenantId: string;
  totalCumulativeFdcMonths: number;
  maxAllowedMonths: number;
  remainingMonths: number;
  tacitUdcConversionPending: boolean;
  probationCapMonths: number;
  alertThresholdDays: number | null;
  contracts: ContractWithPriorTenureRecord[];
}

@Injectable()
export class BiTemporalContractFdcService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
  ) {}

  getStatutoryProbationMonths(workerClass: ProbationWorkerClass): number {
    return PROBATION_MONTHS[workerClass];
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

    const tacitUdcConversionPending =
      totalCumulativeFdcMonths >= FDC_MAX_CUMULATIVE_MONTHS ||
      contracts.some((c) => c.tacitUdcConversionPending);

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
      probationCapMonths: PROBATION_MONTHS.SPECIALIZED,
      alertThresholdDays,
      contracts,
    };
  }
}
