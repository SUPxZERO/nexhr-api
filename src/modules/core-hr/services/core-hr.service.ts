import { Injectable } from '@nestjs/common';
import type {
  BranchRecord,
  EmployeeRecord,
  OffboardingBundleInput,
  OffboardingBundleResult,
  SaveOpeningBalancesInput,
  TenantRecord,
  UpsertBranchInput,
  UpsertEmployeeInput,
} from '../data-access/interfaces/core-hr.repository.interface';
import {
  BiTemporalContractFdcService,
  type FdcTenureEvaluation,
} from './sub-modules/bitemporal-contract-fdc.service';
import { EmployeeLifecycleService } from './sub-modules/employee-lifecycle.service';
import {
  ExtendedEmployeeAssetsService,
  type ExtendedModuleCapability,
} from './sub-modules/extended-employee-assets.service';
import { MigrationOpeningBalancesService } from './sub-modules/migration-opening-balances.service';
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

  upsertBranch(input: UpsertBranchInput): Promise<BranchRecord> {
    return this.tenantOrgHierarchy.upsertBranch(input);
  }

  upsertEmployee(input: UpsertEmployeeInput): Promise<EmployeeRecord> {
    return this.employeeLifecycle.upsertEmployee(input);
  }

  evaluateFdcTenure(
    tenantId: string,
    employeeId: string,
  ): Promise<FdcTenureEvaluation> {
    return this.biTemporalContractFdc.evaluateFdcTenure(tenantId, employeeId);
  }

  saveOpeningBalances(
    input: SaveOpeningBalancesInput,
  ): Promise<EmployeeRecord> {
    return this.migrationOpeningBalances.saveOpeningBalances(input);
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
