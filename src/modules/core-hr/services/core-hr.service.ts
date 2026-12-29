import { Injectable } from '@nestjs/common';
import type { BulkActionResponseDto } from '../../../common/dto/bulk-action.dto';
import type { ListEnvelope } from '../../../common/dto/list-query.dto';
import type {
  BranchRecord,
  CreateBranchInput,
  CreateDepartmentInput,
  DepartmentRecord,
  EmployeeRecord,
  ListEmployeesQuery,
  OffboardingBundleInput,
  OffboardingBundleResult,
  SaveOpeningBalancesInput,
  TenantRecord,
  TenantSummaryRecord,
  UpdateBranchInput,
  UpdateDepartmentInput,
  UpdateEmployeeInput,
  UpdateTenantInput,
  UpsertBranchInput,
  UpsertEmployeeInput,
} from '../data-access/interfaces/core-hr.repository.interface';
import {
  BiTemporalContractFdcService,
  type CoreHrRuleSnapshot,
  type CreateContractCommand,
  type DecryptedContractView,
  type FdcTenureEvaluation,
  type UpdateContractCommand,
} from './sub-modules/bitemporal-contract-fdc.service';
import {
  EmployeeLifecycleService,
  type BulkEmployeesActionCommand,
  type CreateEmployeeCommand,
  type EmployeeDetailView,
  type EmployeePublicView,
  type ImportEmployeesCsvCommand,
  type ImportEmployeesCsvResult,
  type OrgTreeResult,
  type OrgTreeScopeFilter,
} from './sub-modules/employee-lifecycle.service';
import {
  ExtendedEmployeeAssetsService,
  type ExtendedModuleCapability,
} from './sub-modules/extended-employee-assets.service';
import {
  MigrationOpeningBalancesService,
  type ImportOpeningBalanceItem,
  type ImportOpeningBalancesResult,
  type ImportOpeningBalancesSpreadsheetCommand,
} from './sub-modules/migration-opening-balances.service';
import { TenantOrgHierarchyService } from './sub-modules/tenant-org-hierarchy.service';

@Injectable()
export class CoreHrService {
  constructor(
    private readonly tenantOrgHierarchy: TenantOrgHierarchyService,
    private readonly employeeLifecycle: EmployeeLifecycleService,
    private readonly biTemporalContractFdc: BiTemporalContractFdcService,
    private readonly migrationOpeningBalances: MigrationOpeningBalancesService,
    private readonly extendedEmployeeAssets: ExtendedEmployeeAssetsService,
  ) {}

  findTenantById(tenantId: string): Promise<TenantRecord> {
    return this.tenantOrgHierarchy.getTenantOrFail(tenantId);
  }

  updateTenant(
    tenantId: string,
    input: UpdateTenantInput,
  ): Promise<TenantRecord> {
    return this.tenantOrgHierarchy.updateTenant(tenantId, input);
  }

  getTenantSummary(tenantId: string): Promise<TenantSummaryRecord> {
    return this.tenantOrgHierarchy.getTenantSummary(tenantId);
  }

  listBranches(tenantId: string): Promise<BranchRecord[]> {
    return this.tenantOrgHierarchy.listBranches(tenantId);
  }

  createBranch(input: CreateBranchInput): Promise<BranchRecord> {
    return this.tenantOrgHierarchy.createBranch(input);
  }

  updateBranch(
    tenantId: string,
    branchId: string,
    input: UpdateBranchInput,
  ): Promise<BranchRecord> {
    return this.tenantOrgHierarchy.updateBranch(tenantId, branchId, input);
  }

  upsertBranch(input: UpsertBranchInput): Promise<BranchRecord> {
    return this.tenantOrgHierarchy.upsertBranch(input);
  }

  listDepartments(tenantId: string): Promise<DepartmentRecord[]> {
    return this.tenantOrgHierarchy.listDepartments(tenantId);
  }

  createDepartment(input: CreateDepartmentInput): Promise<DepartmentRecord> {
    return this.tenantOrgHierarchy.createDepartment(input);
  }

  updateDepartment(
    tenantId: string,
    departmentId: string,
    input: UpdateDepartmentInput,
  ): Promise<DepartmentRecord> {
    return this.tenantOrgHierarchy.updateDepartment(
      tenantId,
      departmentId,
      input,
    );
  }

  listEmployees(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: { includeSensitive?: boolean },
  ): Promise<EmployeePublicView[]> {
    return this.employeeLifecycle.listEmployees(tenantId, query, options);
  }

  listEmployeesPage(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: { includeSensitive?: boolean },
  ): Promise<ListEnvelope<EmployeePublicView>> {
    return this.employeeLifecycle.listEmployeesPage(tenantId, query, options);
  }

  getOrgTree(
    tenantId: string,
    scope: OrgTreeScopeFilter,
    q?: string,
  ): Promise<OrgTreeResult> {
    return this.employeeLifecycle.getOrgTree(tenantId, scope, q);
  }

  exportEmployeesCsv(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: { includeSensitive?: boolean },
  ): Promise<string> {
    return this.employeeLifecycle.exportEmployeesCsv(tenantId, query, options);
  }

  exportEmployeesXlsx(
    tenantId: string,
    query: ListEmployeesQuery,
    options?: { includeSensitive?: boolean },
  ): Promise<Buffer> {
    return this.employeeLifecycle.exportEmployeesXlsx(tenantId, query, options);
  }

  getEmployeesImportTemplateCsv(): string {
    return this.employeeLifecycle.getEmployeesImportTemplateCsv();
  }

  getEmployeesImportTemplateXlsx(): Promise<Buffer> {
    return this.employeeLifecycle.getEmployeesImportTemplateXlsx();
  }

  getOpeningBalancesTemplateCsv(): string {
    return this.employeeLifecycle.getOpeningBalancesTemplateCsv();
  }

  getOpeningBalancesTemplateXlsx(): Promise<Buffer> {
    return this.employeeLifecycle.getOpeningBalancesTemplateXlsx();
  }

  bulkUpdateEmployees(
    command: BulkEmployeesActionCommand,
  ): Promise<BulkActionResponseDto> {
    return this.employeeLifecycle.bulkUpdateEmployees(command);
  }

  getEmployeeById(
    tenantId: string,
    employeeId: string,
    options?: { includeSensitive?: boolean },
  ): Promise<EmployeeDetailView> {
    return this.employeeLifecycle.getEmployeeById(
      tenantId,
      employeeId,
      options,
    );
  }

  createEmployee(input: CreateEmployeeCommand): Promise<EmployeePublicView> {
    return this.employeeLifecycle.createEmployee(input);
  }

  importEmployeesCsv(
    tenantId: string,
    command: ImportEmployeesCsvCommand,
    actorUserId: string,
  ): Promise<ImportEmployeesCsvResult> {
    return this.employeeLifecycle.importEmployeesCsv(
      tenantId,
      command,
      actorUserId,
    );
  }

  updateEmployee(
    tenantId: string,
    employeeId: string,
    input: UpdateEmployeeInput,
  ): Promise<EmployeePublicView> {
    return this.employeeLifecycle.updateEmployee(tenantId, employeeId, input);
  }

  upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    return this.employeeLifecycle.upsertEmployee(input);
  }

  listContracts(
    tenantId: string,
    employeeId: string,
    options?: { includeSalary?: boolean },
  ): Promise<DecryptedContractView[]> {
    return this.biTemporalContractFdc.listContracts(
      tenantId,
      employeeId,
      options,
    );
  }

  createContract(
    command: CreateContractCommand,
    ruleSnapshot?: CoreHrRuleSnapshot | null,
  ): Promise<DecryptedContractView> {
    return this.biTemporalContractFdc.createContract(command, ruleSnapshot);
  }

  updateContract(
    tenantId: string,
    employeeId: string,
    contractId: string,
    command: UpdateContractCommand,
    ruleSnapshot?: CoreHrRuleSnapshot | null,
  ): Promise<DecryptedContractView> {
    return this.biTemporalContractFdc.updateContract(
      tenantId,
      employeeId,
      contractId,
      command,
      ruleSnapshot,
    );
  }

  evaluateFdcTenure(
    tenantId: string,
    employeeId: string,
    ruleSnapshot?: CoreHrRuleSnapshot | null,
  ): Promise<FdcTenureEvaluation> {
    return this.biTemporalContractFdc.evaluateFdcTenure(
      tenantId,
      employeeId,
      ruleSnapshot,
    );
  }

  saveOpeningBalances(
    input: SaveOpeningBalancesInput,
  ): Promise<EmployeeRecord> {
    return this.migrationOpeningBalances.saveOpeningBalances(input);
  }

  async saveOpeningBalancesView(
    input: SaveOpeningBalancesInput,
    options?: { includeSensitive?: boolean },
  ): Promise<EmployeePublicView> {
    const saved =
      await this.migrationOpeningBalances.saveOpeningBalances(input);
    return this.employeeLifecycle.toEmployeePublicView(saved, options);
  }

  importOpeningBalances(
    tenantId: string,
    items: ImportOpeningBalanceItem[],
    actorUserId: string,
    options?: { dryRun?: boolean },
  ): Promise<ImportOpeningBalancesResult> {
    return this.migrationOpeningBalances.importOpeningBalances(
      tenantId,
      items,
      actorUserId,
      options,
    );
  }

  importOpeningBalancesSpreadsheet(
    tenantId: string,
    command: ImportOpeningBalancesSpreadsheetCommand,
    actorUserId: string,
  ): Promise<ImportOpeningBalancesResult> {
    return this.migrationOpeningBalances.importOpeningBalancesSpreadsheet(
      tenantId,
      command,
      actorUserId,
    );
  }

  executeOffboardingBundle(
    input: OffboardingBundleInput,
  ): Promise<OffboardingBundleResult> {
    return this.employeeLifecycle.executeOffboardingBundle(input);
  }

  listExtendedCapabilities(): readonly ExtendedModuleCapability[] {
    return this.extendedEmployeeAssets.listCapabilities();
  }
}
