import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import Decimal from 'decimal.js';
import type { UnitOfWork } from '../../../../common/types/unit-of-work';
import {
  ApprovalRegistryService,
  type BeforeSnapshotResult,
  type MutationExecutionContext,
  type MutationExecutionResult,
  type MutationExecutor,
} from '../../../../core/approvals';
import { FieldEncryptionService } from '../../../../core/crypto/field-encryption.service';
import { getActionNode } from '../../../../core/registry';
import {
  CORE_HR_REPOSITORY,
  type ContractTypeValue,
  type DepartureReasonValue,
  type ICoreHrRepository,
  type PayBasisValue,
  type UpdateEmployeeInput,
} from '../../data-access/interfaces/core-hr.repository.interface';

const STRICT_SALARY_RE = /^\d+(?:\.\d{1,4})?$/;
const MAX_SALARY_AMOUNT = new Decimal('999999999999.99');

function optNullStr(v: unknown): string | null | undefined {
  return v === undefined ? undefined : v === null ? null : String(v);
}

/**
 * Pattern B Maker-Checker MutationExecutors for Core HR.
 * Registers typed executors on `ApprovalRegistryService` in `OnModuleInit`
 * so approved `ChangeRequest` payloads commit atomically inside `UnitOfWork`.
 */
@Injectable()
export class CoreHrMutationExecutorsService implements OnModuleInit {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
    private readonly fieldEncryption: FieldEncryptionService,
    @Optional()
    private readonly approvalRegistry?: ApprovalRegistryService,
  ) {}

  onModuleInit(): void {
    if (!this.approvalRegistry) return;
    const executors: MutationExecutor[] = [
      this.buildEmployeeFieldExecutor('core-hr.employees.bank.update', 'bank'),
      this.buildEmployeeFieldExecutor('core-hr.employees.update', 'profile'),
      this.buildContractSalaryExecutor(),
      this.buildContractCreateExecutor(),
      this.buildEmployeeOffboardExecutor(),
      this.buildBranchWriteExecutor(),
      this.buildDepartmentWriteExecutor(),
      this.buildTenantUpdateExecutor(),
    ];
    if (getActionNode('core-hr.employees.identity.update')) {
      executors.push(this.getEmployeeIdentityExecutor());
    }
    for (const executor of executors) {
      if (!this.approvalRegistry.getMutationExecutor(executor.actionId)) {
        this.approvalRegistry.registerMutationExecutor(executor);
      }
    }
  }

  /** Exposed for unit testing and conditional registry activation. */
  getEmployeeIdentityExecutor(): MutationExecutor {
    return this.buildEmployeeFieldExecutor('core-hr.employees.identity.update', 'identity');
  }

  private decryptSafe(
    tenantId: string,
    table: 'employees' | 'employment_contracts',
    column: 'national_id_enc' | 'bank_account_enc' | 'base_salary_enc',
    ciphertext: string | null | undefined,
  ): string | null {
    if (!ciphertext) return null;
    try {
      return this.fieldEncryption.decrypt(
        ciphertext,
        FieldEncryptionService.formatAad(tenantId, table, column),
      );
    } catch {
      return null;
    }
  }

  private encryptEmployeeField(
    tenantId: string,
    column: 'national_id_enc' | 'bank_account_enc',
    value: unknown,
  ): string | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const raw = String(value);
    const aad = FieldEncryptionService.formatAad(tenantId, 'employees', column);
    if (this.fieldEncryption.isV2Encrypted(raw)) {
      this.fieldEncryption.decryptStrict(raw, aad);
      return raw;
    }
    return this.fieldEncryption.encrypt(raw, aad);
  }

  private encryptValidatedSalary(tenantId: string, rawSalary: unknown): string {
    const str = String(rawSalary ?? '').trim();
    const aad = FieldEncryptionService.formatAad(tenantId, 'employment_contracts', 'base_salary_enc');
    const validate = (val: string) => {
      if (!STRICT_SALARY_RE.test(val)) {
        throw new BadRequestException('baseSalary must be a non-negative decimal string (max 4 decimals).');
      }
      const dec = new Decimal(val);
      if (!dec.isFinite() || dec.isNegative() || dec.gt(MAX_SALARY_AMOUNT)) {
        throw new BadRequestException('baseSalary is out of valid bounds.');
      }
    };
    if (this.fieldEncryption.isV2Encrypted(str)) {
      validate(this.fieldEncryption.decryptStrict(str, aad));
      return str;
    }
    validate(str);
    return this.fieldEncryption.encrypt(str, aad);
  }

  private async loadEmployeeSnapshot(
    uow: UnitOfWork,
    tenantId: string,
    entityId: string | null,
  ): Promise<BeforeSnapshotResult> {
    if (!entityId) return { version: 1, snapshot: null };
    const emp = await this.repository.findEmployeeById(tenantId, entityId, uow);
    if (!emp) throw new NotFoundException(`Employee ${entityId} not found.`);
    return {
      version: emp.version,
      snapshot: {
        employeeCode: emp.employeeCode,
        fullNameEn: emp.fullNameEn,
        fullNameKh: emp.fullNameKh,
        branchId: emp.branchId,
        departmentId: emp.departmentId,
        managerId: emp.managerId,
        status: emp.status,
        nssfId: emp.nssfId,
        bankCode: emp.bankCode,
        bankAccount: this.decryptSafe(tenantId, 'employees', 'bank_account_enc', emp.bankAccountEnc),
        nationalId: this.decryptSafe(tenantId, 'employees', 'national_id_enc', emp.nationalIdEnc),
        dependentsCount: emp.dependentsCount,
        residencyStatus: emp.residencyStatus,
        enableSalaryTax: emp.enableSalaryTax,
        enableSeniority: emp.enableSeniority,
        payGroupId: emp.payGroupId,
      },
      subjectEmployeeId: emp.employeeId,
      subjectUserId: emp.userId,
      branchId: emp.branchId,
      departmentId: emp.departmentId,
    };
  }

  private async auditAndReturn(
    uow: UnitOfWork,
    tenantId: string,
    ctx: MutationExecutionContext<Record<string, unknown>>,
    action: string,
    entityType: string,
    entityId: string,
    summaryEn: string,
    summaryKh: string,
    summary: Record<string, unknown>,
  ): Promise<MutationExecutionResult> {
    if (this.repository.writeAuditLog) {
      await this.repository.writeAuditLog(
        {
          tenantId,
          actorUserId: ctx.approverUserId,
          actorKind: 'HUMAN',
          action,
          entityType,
          entityId,
          summaryEn,
          summaryKh,
          beforeAfterJson: {
            requesterUserId: ctx.actorUserId,
            approverUserId: ctx.approverUserId,
            changeRequestId: ctx.changeRequestId,
            workflowId: ctx.workflowId ?? null,
            after: summary,
          },
        },
        uow,
      );
    }
    return { entityId, summary };
  }

  private buildEmployeeFieldExecutor(
    actionId: string,
    mode: 'bank' | 'identity' | 'profile',
  ): MutationExecutor {
    return {
      actionId,
      entityType: 'Employee',
      loadBeforeSnapshot: (uow, tenantId, id) => this.loadEmployeeSnapshot(uow, tenantId, id),
      execute: async (uow, tenantId, ctx) => {
        if (!ctx.entityId) throw new BadRequestException('Employee entityId is required.');
        const p = ctx.payload;
        const natRaw = p.nationalId !== undefined ? p.nationalId : p.nationalIdEnc;
        const bankRaw = p.bankAccount !== undefined ? p.bankAccount : p.bankAccountEnc;
        const patch: UpdateEmployeeInput = {};

        if (mode === 'bank' || mode === 'profile') {
          if (p.bankCode !== undefined) patch.bankCode = optNullStr(p.bankCode);
          if (bankRaw !== undefined) patch.bankAccountEnc = this.encryptEmployeeField(tenantId, 'bank_account_enc', bankRaw);
        }
        if (mode === 'identity' || mode === 'profile') {
          if (natRaw !== undefined) patch.nationalIdEnc = this.encryptEmployeeField(tenantId, 'national_id_enc', natRaw);
          if (p.nssfId !== undefined) patch.nssfId = optNullStr(p.nssfId);
          if (typeof p.dependentsCount === 'number') patch.dependentsCount = p.dependentsCount;
          if (typeof p.residencyStatus === 'string') patch.residencyStatus = p.residencyStatus as 'RESIDENT' | 'NON_RESIDENT';
        }
        if (mode === 'profile') {
          if (typeof p.branchId === 'string') patch.branchId = p.branchId;
          if (typeof p.departmentId === 'string') patch.departmentId = p.departmentId;
          if (p.managerId !== undefined) patch.managerId = optNullStr(p.managerId);
          if (typeof p.fullNameEn === 'string') patch.fullNameEn = p.fullNameEn;
          if (typeof p.fullNameKh === 'string') patch.fullNameKh = p.fullNameKh;
          if (typeof p.enableSalaryTax === 'boolean') patch.enableSalaryTax = p.enableSalaryTax;
          if (typeof p.enableSeniority === 'boolean') patch.enableSeniority = p.enableSeniority;
          if (typeof p.status === 'string') patch.status = p.status as UpdateEmployeeInput['status'];
        }

        const updated = await this.repository.updateEmployee(tenantId, ctx.entityId, patch, uow);
        const auditAction =
          mode === 'bank'
            ? 'EMPLOYEE_BANK_APPROVED_UPDATED'
            : mode === 'identity'
              ? 'EMPLOYEE_IDENTITY_APPROVED_UPDATED'
              : 'EMPLOYEE_APPROVED_UPDATED';
        return this.auditAndReturn(
          uow, tenantId, ctx, auditAction, 'Employee', updated.employeeId,
          `Committed approved ${mode} update for ${updated.employeeCode}`,
          `បានអនុវត្តការកែប្រែព័ត៌មានបុគ្គលិក ${updated.employeeCode}`,
          {
            employeeCode: updated.employeeCode,
            mode,
            bankCode: updated.bankCode,
            bankAccountUpdated: bankRaw !== undefined,
            nationalIdUpdated: natRaw !== undefined,
            status: updated.status,
          },
        );
      },
    };
  }

  private buildContractSalaryExecutor(): MutationExecutor {
    return {
      actionId: 'core-hr.contracts.salary.update',
      entityType: 'EmploymentContract',
      loadBeforeSnapshot: async (uow, tenantId, entityId) => {
        if (!entityId) return { version: 1, snapshot: null };
        const c = this.repository.findContractByIdOnly ? await this.repository.findContractByIdOnly(tenantId, entityId, uow) : null;
        if (!c) throw new NotFoundException(`Contract ${entityId} not found.`);
        const emp = await this.repository.findEmployeeById(tenantId, c.employeeId, uow);
        return {
          version: c.version,
          snapshot: {
            employeeId: c.employeeId,
            contractType: c.contractType,
            payBasis: c.payBasis,
            baseSalary: this.decryptSafe(tenantId, 'employment_contracts', 'base_salary_enc', c.baseSalaryEnc),
            salaryCurrency: c.salaryCurrency,
            status: c.status,
          },
          subjectEmployeeId: c.employeeId,
          subjectUserId: emp?.userId ?? null,
          branchId: emp?.branchId ?? null,
          departmentId: emp?.departmentId ?? null,
        };
      },
      execute: async (uow, tenantId, ctx) => {
        if (!ctx.entityId) throw new BadRequestException('Contract entityId is required.');
        const p = ctx.payload;
        const existing = this.repository.findContractByIdOnly
          ? await this.repository.findContractByIdOnly(tenantId, ctx.entityId, uow)
          : typeof p.employeeId === 'string'
            ? await this.repository.findContractById(tenantId, p.employeeId, ctx.entityId, uow)
            : null;
        if (!existing) throw new NotFoundException(`Contract ${ctx.entityId} not found.`);
        const baseSalaryEnc = p.baseSalary !== undefined ? this.encryptValidatedSalary(tenantId, p.baseSalary) : undefined;
        const updated = await this.repository.updateContract(
          tenantId, existing.employeeId, existing.contractId,
          {
            ...(baseSalaryEnc !== undefined ? { baseSalaryEnc } : {}),
            ...(typeof p.salaryCurrency === 'string' ? { salaryCurrency: p.salaryCurrency.trim().toUpperCase() } : {}),
            ...(typeof p.payBasis === 'string' ? { payBasis: p.payBasis as PayBasisValue } : {}),
            ...(typeof p.contractType === 'string' ? { contractType: p.contractType as ContractTypeValue } : {}),
          },
          uow,
        );
        return this.auditAndReturn(
          uow, tenantId, ctx, 'CONTRACT_SALARY_APPROVED_UPDATED', 'EmploymentContract',
          updated.contractId, `Committed approved salary update for ${updated.contractId}`,
          `បានអនុវត្តការកែប្រែប្រាក់ខែសម្រាប់កិច្ចសន្យា ${updated.contractId}`,
          {
            contractId: updated.contractId,
            employeeId: updated.employeeId,
            salaryCurrency: updated.salaryCurrency,
            payBasis: updated.payBasis,
            salaryUpdated: baseSalaryEnc !== undefined,
            version: updated.version,
          },
        );
      },
    };
  }

  private buildContractCreateExecutor(): MutationExecutor {
    return {
      actionId: 'core-hr.contracts.create',
      entityType: 'EmploymentContract',
      loadBeforeSnapshot: async (uow, tenantId, entityId) => {
        if (!entityId) return { version: 1, snapshot: null };
        const emp = await this.repository.findEmployeeById(tenantId, entityId, uow);
        return { version: emp?.version ?? 1, snapshot: null, subjectEmployeeId: emp?.employeeId ?? entityId, subjectUserId: emp?.userId ?? null, branchId: emp?.branchId ?? null, departmentId: emp?.departmentId ?? null };
      },
      execute: async (uow, tenantId, ctx) => {
        const p = ctx.payload;
        const employeeId = typeof p.employeeId === 'string' ? p.employeeId : ctx.entityId;
        if (!employeeId) throw new BadRequestException('employeeId is required.');
        const created = await this.repository.createContract(
          {
            tenantId,
            employeeId,
            contractType: (p.contractType as ContractTypeValue) ?? 'UDC',
            payBasis: (p.payBasis as PayBasisValue) ?? 'MONTHLY_FIXED',
            baseSalaryEnc: this.encryptValidatedSalary(tenantId, p.baseSalary),
            salaryCurrency: typeof p.salaryCurrency === 'string' ? p.salaryCurrency.trim().toUpperCase() : 'USD',
            validFrom: new Date(String(p.validFrom)),
            validTo: p.validTo ? new Date(String(p.validTo)) : null,
            supersedesContractId: typeof p.supersedesContractId === 'string' ? p.supersedesContractId : null,
          },
          uow,
        );
        return this.auditAndReturn(
          uow, tenantId, ctx, 'CONTRACT_APPROVED_CREATED', 'EmploymentContract',
          created.contractId, `Created approved contract ${created.contractId}`,
          `បានបង្កើតកិច្ចសន្យាដែលបានអនុម័ត ${created.contractId}`,
          { contractId: created.contractId, employeeId: created.employeeId, contractType: created.contractType, salaryCurrency: created.salaryCurrency },
        );
      },
    };
  }

  private buildEmployeeOffboardExecutor(): MutationExecutor {
    return {
      actionId: 'core-hr.employees.offboard',
      entityType: 'Employee',
      loadBeforeSnapshot: (uow, tenantId, id) => this.loadEmployeeSnapshot(uow, tenantId, id),
      execute: async (uow, tenantId, ctx) => {
        if (!ctx.entityId) throw new BadRequestException('Employee entityId is required.');
        const p = ctx.payload;
        const res = await this.repository.executeOffboardingBundle(
          {
            tenantId,
            employeeId: ctx.entityId,
            terminationDate: new Date(String(p.terminationDate)),
            departureReason: p.departureReason as DepartureReasonValue,
            actorUserId: ctx.approverUserId,
            reasonNote: typeof p.reasonNote === 'string' ? p.reasonNote : undefined,
          },
          uow,
        );
        return {
          entityId: res.employeeId,
          summary: { status: res.status, departureReason: res.departureReason, contractsClosedCount: res.contractsClosedCount, userAccountDeactivated: res.userAccountDeactivated, auditId: res.auditId },
        };
      },
    };
  }

  private buildBranchWriteExecutor(): MutationExecutor {
    return {
      actionId: 'core-hr.branches.create',
      entityType: 'Branch',
      loadBeforeSnapshot: async (uow, tenantId, entityId) => {
        if (!entityId) return { version: 1, snapshot: null };
        const b = await this.repository.findBranchById(tenantId, entityId, uow);
        if (!b) throw new NotFoundException(`Branch ${entityId} not found.`);
        return { version: 1, snapshot: { branchName: b.branchName, isPilot: b.isPilot, radiusMeters: b.radiusMeters }, branchId: b.branchId };
      },
      execute: async (uow, tenantId, ctx) => {
        const p = ctx.payload;
        const saved = ctx.entityId
          ? await this.repository.updateBranch(tenantId, ctx.entityId, {
              ...(typeof p.branchName === 'string' ? { branchName: p.branchName.trim() } : {}),
              ...(typeof p.isPilot === 'boolean' ? { isPilot: p.isPilot } : {}),
              ...(typeof p.radiusMeters === 'number' ? { radiusMeters: p.radiusMeters } : {}),
            }, uow)
          : await this.repository.createBranch({
              tenantId,
              branchName: String(p.branchName ?? '').trim(),
              isPilot: Boolean(p.isPilot),
              radiusMeters: typeof p.radiusMeters === 'number' ? p.radiusMeters : 150,
            }, uow);
        return this.auditAndReturn(
          uow, tenantId, ctx, ctx.entityId ? 'BRANCH_APPROVED_UPDATED' : 'BRANCH_APPROVED_CREATED',
          'Branch', saved.branchId, `Approved branch change: ${saved.branchName}`,
          `បានអនុវត្តការកែប្រែសាខា ${saved.branchName}`, { branchName: saved.branchName },
        );
      },
    };
  }

  private buildDepartmentWriteExecutor(): MutationExecutor {
    return {
      actionId: 'core-hr.departments.write',
      entityType: 'Department',
      loadBeforeSnapshot: async (uow, tenantId, entityId) => {
        if (!entityId) return { version: 1, snapshot: null };
        const d = await this.repository.findDepartmentById(tenantId, entityId, uow);
        if (!d) throw new NotFoundException(`Department ${entityId} not found.`);
        return {
          version: d.version ?? 1,
          snapshot: { deptName: d.deptName, branchId: d.branchId, costCenterCode: d.costCenterCode, defaultRoleId: d.defaultRoleId ?? null, defaultApproverRef: d.defaultApproverRef ?? null },
          branchId: d.branchId,
          departmentId: d.departmentId,
        };
      },
      execute: async (uow, tenantId, ctx) => {
        const p = ctx.payload;
        const saved = ctx.entityId
          ? await this.repository.updateDepartment(tenantId, ctx.entityId, {
              ...(typeof p.deptName === 'string' ? { deptName: p.deptName.trim() } : {}),
              ...(p.branchId !== undefined ? { branchId: optNullStr(p.branchId) } : {}),
              ...(p.costCenterCode !== undefined ? { costCenterCode: optNullStr(p.costCenterCode) } : {}),
              ...(p.defaultRoleId !== undefined ? { defaultRoleId: optNullStr(p.defaultRoleId) } : {}),
              ...(p.defaultApproverRef !== undefined ? { defaultApproverRef: optNullStr(p.defaultApproverRef) } : {}),
            }, uow)
          : await this.repository.createDepartment({
              tenantId,
              deptName: String(p.deptName ?? '').trim(),
              branchId: typeof p.branchId === 'string' ? p.branchId : null,
              costCenterCode: typeof p.costCenterCode === 'string' ? p.costCenterCode : null,
            }, uow);
        return this.auditAndReturn(
          uow, tenantId, ctx, ctx.entityId ? 'DEPARTMENT_APPROVED_UPDATED' : 'DEPARTMENT_APPROVED_CREATED',
          'Department', saved.departmentId, `Approved department change: ${saved.deptName}`,
          `បានអនុវត្តការកែប្រែផ្នែក ${saved.deptName}`, { deptName: saved.deptName },
        );
      },
    };
  }

  private buildTenantUpdateExecutor(): MutationExecutor {
    return {
      actionId: 'core-hr.tenant.update',
      entityType: 'Tenant',
      loadBeforeSnapshot: async (uow, tenantId) => {
        const t = await this.repository.findTenantById(tenantId, uow);
        if (!t) throw new NotFoundException(`Tenant ${tenantId} not found.`);
        return { version: 1, snapshot: { companyName: t.companyName, khmerName: t.khmerName, taxId: t.taxId, defaultCurrency: t.defaultCurrency } };
      },
      execute: async (uow, tenantId, ctx) => {
        const p = ctx.payload;
        const saved = await this.repository.updateTenant(tenantId, {
          ...(typeof p.companyName === 'string' ? { companyName: p.companyName.trim() } : {}),
          ...(typeof p.khmerName === 'string' ? { khmerName: p.khmerName.trim() } : {}),
          ...(typeof p.taxId === 'string' ? { taxId: p.taxId.trim() } : {}),
          ...(typeof p.defaultCurrency === 'string' ? { defaultCurrency: p.defaultCurrency.trim().toUpperCase() } : {}),
        }, uow);
        return this.auditAndReturn(
          uow, tenantId, ctx, 'TENANT_APPROVED_UPDATED', 'Tenant', saved.tenantId,
          `Approved tenant update: ${saved.companyName}`,
          `បានអនុវត្តការកែប្រែព័ត៌មានក្រុមហ៊ុន ${saved.companyName}`,
          { companyName: saved.companyName },
        );
      },
    };
  }
}
