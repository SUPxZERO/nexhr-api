import { Module } from '@nestjs/common';
import { BranchesController } from './api/branches.controller';
import { ContractsController } from './api/contracts.controller';
import { DepartmentsController } from './api/departments.controller';
import { EmployeesController } from './api/employees.controller';
import { TenantsController } from './api/tenants.controller';
import { CORE_HR_REPOSITORY } from './data-access/interfaces/core-hr.repository.interface';
import { PrismaCoreHrRepository } from './data-access/prisma/prisma-core-hr.repository';
import { CoreHrService } from './services/core-hr.service';
import { BiTemporalContractFdcService } from './services/sub-modules/bitemporal-contract-fdc.service';
import { CoreHrMutationExecutorsService } from './services/sub-modules/core-hr-mutation-executors.service';
import { EmployeeLifecycleService } from './services/sub-modules/employee-lifecycle.service';
import { ExtendedEmployeeAssetsService } from './services/sub-modules/extended-employee-assets.service';
import { MigrationOpeningBalancesService } from './services/sub-modules/migration-opening-balances.service';
import { TenantBrandingConfigService } from './services/sub-modules/tenant-branding-config.service';
import { TenantOrgHierarchyService } from './services/sub-modules/tenant-org-hierarchy.service';

@Module({
  controllers: [
    TenantsController,
    BranchesController,
    DepartmentsController,
    EmployeesController,
    ContractsController,
  ],
  providers: [
    CoreHrService,
    TenantOrgHierarchyService,
    TenantBrandingConfigService,
    EmployeeLifecycleService,
    BiTemporalContractFdcService,
    CoreHrMutationExecutorsService,
    MigrationOpeningBalancesService,
    ExtendedEmployeeAssetsService,
    {
      provide: CORE_HR_REPOSITORY,
      useClass: PrismaCoreHrRepository,
    },
  ],
  exports: [
    CoreHrService,
    CORE_HR_REPOSITORY,
    TenantOrgHierarchyService,
    TenantBrandingConfigService,
    EmployeeLifecycleService,
    BiTemporalContractFdcService,
    CoreHrMutationExecutorsService,
    MigrationOpeningBalancesService,
    ExtendedEmployeeAssetsService,
  ],
})
export class CoreHrModule {}
