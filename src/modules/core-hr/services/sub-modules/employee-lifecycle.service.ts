import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  CORE_HR_REPOSITORY,
  type EmployeeRecord,
  type ICoreHrRepository,
  type OffboardingBundleInput,
  type OffboardingBundleResult,
  type UpsertEmployeeInput,
} from '../../data-access/interfaces/core-hr.repository.interface';

export const EMPLOYEE_OFFBOARDED_EVENT = 'core-hr.employee.offboarded';

export interface EmployeeOffboardedEventPayload {
  tenantId: string;
  employeeId: string;
  terminationDate: Date;
  departureReason: string;
  biometricWipeQueued: boolean;
}

@Injectable()
export class EmployeeLifecycleService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    return this.repository.upsertEmployee(input);
  }

  /**
   * Single-action atomic offboarding kill switch (EMP-20).
   * Closes active contracts, suspends linked account/tokens, and emits
   * an event for downstream biometric wipe (deleteuser backupnum=12) & Telegram revocation.
   */
  async executeOffboardingBundle(
    input: OffboardingBundleInput,
  ): Promise<OffboardingBundleResult> {
    const result = await this.repository.executeOffboardingBundle(input);
    const payload: EmployeeOffboardedEventPayload = {
      tenantId: result.tenantId,
      employeeId: result.employeeId,
      terminationDate: result.terminationDate,
      departureReason: result.departureReason,
      biometricWipeQueued: result.biometricWipeQueued,
    };
    this.eventEmitter.emit(EMPLOYEE_OFFBOARDED_EVENT, payload);
    return result;
  }
}
