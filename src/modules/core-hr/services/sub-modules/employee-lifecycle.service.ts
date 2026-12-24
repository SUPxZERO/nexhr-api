import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import {
  CORE_HR_REPOSITORY,
  type ContractWithPriorTenureRecord,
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
  buildFdcAlertSummary,
  type DecryptedContractView,
  type FdcAlertSummary,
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
  extends Omit<
    EmployeeRecord,
    'nationalIdEnc' | 'bankAccountEnc' | 'opening6mWageHistory' | 'devicePin'
  > {
  nationalIdMasked: string | null;
  bankAccountMasked: string | null;
  fdcAlert?: FdcAlertSummary;
}

export interface EmployeeDetailView extends EmployeePublicView {
  opening6mWageHistory?: unknown | null;
  devicePin?: string | null;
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

  private toPublicView(
    row: EmployeeRecord,
    fdcAlert?: FdcAlertSummary,
  ): EmployeePublicView {
    const {
      nationalIdEnc,
      bankAccountEnc,
      opening6mWageHistory: _opening6mWageHistory,
      devicePin: _devicePin,
      ...rest
    } = row;
    return {
      ...rest,
      nationalIdMasked: this.decryptToMask(nationalIdEnc),
      bankAccountMasked: this.decryptToMask(bankAccountEnc),
      ...(fdcAlert !== undefined ? { fdcAlert } : {}),
    };
  }

  private async verifyUserMembershipIfLinked(
    tenantId: string,
    userId: string | null | undefined,
  ): Promise<void> {
    if (!userId) return;
    const hasMembership = await this.repository.hasActiveTenantMembership(
      tenantId,
      userId,
    );
    if (!hasMembership) {
      throw new BadRequestException(
        `User ${userId} does not have an active membership in tenant ${tenantId}.`,
      );
    }
  }

  async listEmployees(
    tenantId: string,
    query: ListEmployeesQuery,
  ): Promise<EmployeePublicView[]> {
    const rows = await this.repository.listEmployees(tenantId, query);
    if (rows.length === 0) {
      return [];
    }

    // Batch-fetch contracts in a single query to avoid N+1 on /employees.
    const employeeIds = rows.map((r) => r.employeeId);
    const allContracts = await this.repository.listContractsByEmployeeIds(
      tenantId,
      employeeIds,
    );
    const contractsByEmp = new Map<string, ContractWithPriorTenureRecord[]>();
    for (const contract of allContracts) {
      const list = contractsByEmp.get(contract.employeeId);
      if (list) {
        list.push(contract);
      } else {
        contractsByEmp.set(contract.employeeId, [contract]);
      }
    }

    return rows.map((row) =>
      this.toPublicView(
        row,
        buildFdcAlertSummary(contractsByEmp.get(row.employeeId) ?? []),
      ),
    );
  }

  async getEmployeeById(
    tenantId: string,
    employeeId: string,
    options?: { includeSensitive?: boolean },
  ): Promise<EmployeeDetailView> {
    const row = await this.repository.findEmployeeById(tenantId, employeeId);
    if (!row) {
      throw new NotFoundException(`Employee ${employeeId} not found`);
    }

    const includeSensitive = options?.includeSensitive ?? false;

    const [contracts, fdcTenure] = await Promise.all([
      this.biTemporalContractFdc.listContracts(tenantId, employeeId, {
        includeSalary: includeSensitive,
      }),
      this.biTemporalContractFdc.evaluateFdcTenure(tenantId, employeeId),
    ]);

    const activeContract =
      contracts.find((c) => c.status === 'RUNNING') ?? contracts[0] ?? null;

    const base = this.toPublicView(row, {
      totalCumulativeFdcMonths: fdcTenure.totalCumulativeFdcMonths,
      remainingMonths: fdcTenure.remainingMonths,
      fdcCapAlert: fdcTenure.fdcCapAlert,
      tacitUdcConversionPending: fdcTenure.tacitUdcConversionPending,
    });

    if (includeSensitive) {
      return {
        ...base,
        opening6mWageHistory: row.opening6mWageHistory,
        devicePin: row.devicePin,
        activeContract,
        fdcTenure,
      };
    }

    return {
      ...base,
      activeContract,
      fdcTenure,
    };
  }

  async createEmployee(
    input: UpsertEmployeeInput,
  ): Promise<EmployeePublicView> {
    await this.verifyUserMembershipIfLinked(input.tenantId, input.userId);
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

    if (input.userId !== undefined) {
      await this.verifyUserMembershipIfLinked(tenantId, input.userId);
    }

    const updated = await this.repository.updateEmployee(tenantId, employeeId, {
      ...input,
      nationalIdEnc: this.encryptIfPresent(input.nationalIdEnc),
      bankAccountEnc: this.encryptIfPresent(input.bankAccountEnc),
    });
    return this.toPublicView(updated);
  }

  async upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    await this.verifyUserMembershipIfLinked(input.tenantId, input.userId);
    return this.repository.upsertEmployee({
      ...input,
      nationalIdEnc: this.encryptIfPresent(input.nationalIdEnc),
      bankAccountEnc: this.encryptIfPresent(input.bankAccountEnc),
    });
  }

  /**
   * Single-action atomic offboarding kill switch (EMP-20).
   * Revokes tenant membership/sessions, suspends global account only when no other
   * active memberships remain, closes active contracts, writes WORM audit log,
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
