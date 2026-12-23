import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  CORE_HR_REPOSITORY,
  type BranchRecord,
  type ICoreHrRepository,
  type TenantRecord,
  type UpsertBranchInput,
} from '../../data-access/interfaces/core-hr.repository.interface';

@Injectable()
export class TenantOrgHierarchyService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
  ) {}

  async getTenantOrFail(tenantId: string): Promise<TenantRecord> {
    const tenant = await this.repository.findTenantById(tenantId);
    if (!tenant) {
      throw new NotFoundException(`Tenant ${tenantId} not found`);
    }
    return tenant;
  }

  async upsertBranch(input: UpsertBranchInput): Promise<BranchRecord> {
    await this.getTenantOrFail(input.tenantId);
    return this.repository.upsertBranch(input);
  }
}
