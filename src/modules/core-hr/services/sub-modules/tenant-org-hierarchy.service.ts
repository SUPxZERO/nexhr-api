import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import {
  CORE_HR_REPOSITORY,
  type BranchRecord,
  type CreateBranchInput,
  type CreateDepartmentInput,
  type DepartmentRecord,
  type ICoreHrRepository,
  type TenantRecord,
  type TenantSummaryRecord,
  type UpdateBranchInput,
  type UpdateDepartmentInput,
  type UpdateTenantInput,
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

  async updateTenant(
    tenantId: string,
    input: UpdateTenantInput,
  ): Promise<TenantRecord> {
    await this.getTenantOrFail(tenantId);
    return this.repository.updateTenant(tenantId, input);
  }

  async getTenantSummary(tenantId: string): Promise<TenantSummaryRecord> {
    await this.getTenantOrFail(tenantId);
    return this.repository.getTenantSummary(tenantId);
  }

  async listBranches(tenantId: string): Promise<BranchRecord[]> {
    return this.repository.listBranches(tenantId);
  }

  async createBranch(input: CreateBranchInput): Promise<BranchRecord> {
    await this.getTenantOrFail(input.tenantId);
    return this.repository.createBranch(input);
  }

  async updateBranch(
    tenantId: string,
    branchId: string,
    input: UpdateBranchInput,
  ): Promise<BranchRecord> {
    const existing = await this.repository.findBranchById(tenantId, branchId);
    if (!existing) {
      throw new NotFoundException(`Branch ${branchId} not found`);
    }
    return this.repository.updateBranch(tenantId, branchId, input);
  }

  async upsertBranch(input: UpsertBranchInput): Promise<BranchRecord> {
    await this.getTenantOrFail(input.tenantId);
    return this.repository.upsertBranch(input);
  }

  async listDepartments(tenantId: string): Promise<DepartmentRecord[]> {
    return this.repository.listDepartments(tenantId);
  }

  async createDepartment(
    input: CreateDepartmentInput,
  ): Promise<DepartmentRecord> {
    await this.getTenantOrFail(input.tenantId);
    return this.repository.createDepartment(input);
  }

  async updateDepartment(
    tenantId: string,
    departmentId: string,
    input: UpdateDepartmentInput,
  ): Promise<DepartmentRecord> {
    const existing = await this.repository.findDepartmentById(
      tenantId,
      departmentId,
    );
    if (!existing) {
      throw new NotFoundException(`Department ${departmentId} not found`);
    }
    return this.repository.updateDepartment(tenantId, departmentId, input);
  }
}
