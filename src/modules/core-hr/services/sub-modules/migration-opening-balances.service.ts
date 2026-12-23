import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import {
  CORE_HR_REPOSITORY,
  type EmployeeRecord,
  type ICoreHrRepository,
  type SaveOpeningBalancesInput,
} from '../../data-access/interfaces/core-hr.repository.interface';

const MAX_SEMESTER_WORKING_DAYS = 156;

@Injectable()
export class MigrationOpeningBalancesService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
  ) {}

  async saveOpeningBalances(
    input: SaveOpeningBalancesInput,
  ): Promise<EmployeeRecord> {
    if (
      input.openingWorkedDaysInSemester < 0 ||
      input.openingWorkedDaysInSemester > MAX_SEMESTER_WORKING_DAYS
    ) {
      throw new BadRequestException(
        `openingWorkedDaysInSemester must be between 0 and ${MAX_SEMESTER_WORKING_DAYS}`,
      );
    }

    if (
      input.priorCumulativeFdcMonths !== undefined &&
      input.priorCumulativeFdcMonths < 0
    ) {
      throw new BadRequestException(
        'priorCumulativeFdcMonths cannot be negative',
      );
    }

    if (
      input.priorFdcGrossWagesTotal !== undefined &&
      input.priorFdcGrossWagesTotal < 0
    ) {
      throw new BadRequestException(
        'priorFdcGrossWagesTotal cannot be negative',
      );
    }

    return this.repository.saveOpeningBalances(input);
  }
}
