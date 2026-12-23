import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  CORE_HR_REPOSITORY,
  type EmployeeRecord,
  type ICoreHrRepository,
  type ListEmployeesQuery,
  type OffboardingBundleInput,
  type OffboardingBundleResult,
  type UpdateEmployeeInput,
  type UpsertEmployeeInput,
} from '../../data-access/interfaces/core-hr.repository.interface';
import {
  BiTemporalContractFdcService,
  type DecryptedContractView,
  type FdcTenureEvaluation,
} from './bitemporal-contract-fdc.service';

export const EMPLOYEE_OFFBOARDED_EVENT = 'core-hr.employee.offboarded';

export interface EmployeeOffboardedEventPayload {
  tenantId: string;
  employeeId: string;
  terminationDate: Date;
  departureReason: string;
  biometricWipeQueued: boolean;
  auditId: string;
}

export interface EmployeePublicView
  extends Omit<EmployeeRecord, 'nationalIdEnc' | 'bankAccountEnc'> {
  nationalIdMasked: string | null;
  bankAccountMasked: string | null;
}

export interface EmployeeDetailView extends EmployeePublicView {
  activeContract: DecryptedContractView | null;
  fdcTenure: FdcTenureEvaluation;
}

function maskTail(value: string | null | undefined, visibleChars = 4): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length <= visibleChars) {
    return '*'.repeat(trimmed.length);
  }
  return `${'*'.repeat(Math.max(4, trimmed.length - visibleChars))}${trimmed.slice(-visibleChars)}`;
}

@Injectable()
export class EmployeeLifecycleService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
    private readonly eventEmitter: EventEmitter2,
    private readonly fieldEncryption: FieldEncryptionService,
    private readonly biTemporalContractFdc: BiTemporalContractFdcService,
  ) {}

  private encryptIfPresent(
    value: string | null | undefined,
  ): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    if (this.fieldEncryption.isEncrypted(value)) return value;
    return this.fieldEncryption.encrypt(value);
  }

  private decryptToMask(value: string | null | undefined): string | null {
    if (!value) return null;
    const plaintext = this.fieldEncryption.decrypt(value);
    return maskTail(plaintext, 4);
  }

  private toPublicView(row: EmployeeRecord): EmployeePublicView {
    const { nationalIdEnc, bankAccountEnc, ...rest } = row;
    return {
      ...rest,
      nationalIdMasked: this.decryptToMask(nationalIdEnc),
      bankAccountMasked: this.decryptToMask(bankAccountEnc),
    };
  }

  async listEmployees(
    tenantId: string,
    query: ListEmployeesQuery,
  ): Promise<EmployeePublicView[]> {
    const rows = await this.repository.listEmployees(tenantId, query);
    return rows.map((row) => this.toPublicView(row));
  }

  async getEmployeeById(
    tenantId: string,
    employeeId: string,
  ): Promise<EmployeeDetailView> {
    const row = await this.repository.findEmployeeById(tenantId, employeeId);
    if (!row) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    const [contracts, fdcTenure] = await Promise.all([
      this.biTemporalContractFdc.listContracts(tenantId, employeeId),
      this.biTemporalContractFdc.evaluateFdcTenure(tenantId, employeeId),
    ]);

    const activeContract =
      contracts.find((c) => c.status === 'RUNNING') ?? contracts[0] ?? null;

    return {
      ...this.toPublicView(row),
      activeContract,
      fdcTenure,
    };
  }

  async createEmployee(
    input: UpsertEmployeeInput,
  ): Promise<EmployeePublicView> {
    const created = await this.repository.createEmployee({
      ...input,
      nationalIdEnc: this.encryptIfPresent(input.nationalIdEnc),
      bankAccountEnc: this.encryptIfPresent(input.bankAccountEnc),
    });
    return this.toPublicView(created);
  }

  async updateEmployee(
    tenantId: string,
    employeeId: string,
    input: UpdateEmployeeInput,
  ): Promise<EmployeePublicView> {
    const existing = await this.repository.findEmployeeById(
      tenantId,
      employeeId,
    );
    if (!existing) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    const updated = await this.repository.updateEmployee(tenantId, employeeId, {
      ...input,
      nationalIdEnc: this.encryptIfPresent(input.nationalIdEnc),
      bankAccountEnc: this.encryptIfPresent(input.bankAccountEnc),
    });
    return this.toPublicView(updated);
  }

  async upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    return this.repository.upsertEmployee({
      ...input,
      nationalIdEnc: this.encryptIfPresent(input.nationalIdEnc),
      bankAccountEnc: this.encryptIfPresent(input.bankAccountEnc),
    });
  }

  /**
   * Single-action atomic offboarding kill switch (EMP-20).
   * Closes active contracts, suspends linked account/tokens, writes WORM audit log,
   * and emits an event for downstream biometric wipe & Telegram revocation.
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
      auditId: result.auditId,
    };
    this.eventEmitter.emit(EMPLOYEE_OFFBOARDED_EVENT, payload);
    return result;
  }
}
