import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { validateTenantBranding } from '../../../../common/utils/contrast-guard.util';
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

    let sanitizedInput = input;
    if (input.brandingJson && typeof input.brandingJson === 'object') {
      const validation = validateTenantBranding(input.brandingJson);
      if (
        !validation.valid ||
        (validation.darkRatio !== undefined && validation.darkRatio < 4.5)
      ) {
        throw new UnprocessableEntityException(
          validation.error ??
            `Derived dark-mode branding contrast (${validation.darkRatio}:1) is below WCAG 2.1 AA minimum (4.5:1).`,
        );
      }
      sanitizedInput = {
        ...input,
        brandingJson: {
          ...input.brandingJson,
          ...(validation.primaryHex
            ? { primaryHex: validation.primaryHex }
            : {}),
        },
      };
    }

    return this.repository.updateTenant(tenantId, sanitizedInput);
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

    if (input.branchId) {
      const branch = await this.repository.findBranchById(
        input.tenantId,
        input.branchId,
      );
      if (!branch) {
        throw new BadRequestException(
          `Branch ${input.branchId} not found in active tenant.`,
        );
      }
    }

    if (input.parentDeptId) {
      const parent = await this.repository.findDepartmentById(
        input.tenantId,
        input.parentDeptId,
      );
      if (!parent) {
        throw new BadRequestException(
          `Parent department ${input.parentDeptId} not found in active tenant.`,
        );
      }
      if (
        input.branchId &&
        parent.branchId &&
        parent.branchId !== input.branchId
      ) {
        throw new BadRequestException(
          `Parent department ${input.parentDeptId} belongs to branch ${parent.branchId}, which does not match department branch ${input.branchId}.`,
        );
      }
    }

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

    const nextBranchId =
      input.branchId === undefined ? existing.branchId : input.branchId;
    if (input.branchId !== undefined && input.branchId !== null) {
      const branch = await this.repository.findBranchById(
        tenantId,
        input.branchId,
      );
      if (!branch) {
        throw new BadRequestException(
          `Branch ${input.branchId} not found in active tenant.`,
        );
      }
    }

    const nextParentDeptId =
      input.parentDeptId === undefined
        ? existing.parentDeptId
        : input.parentDeptId;
    const branchChanged =
      input.branchId !== undefined && input.branchId !== existing.branchId;

    let cachedDepartments: DepartmentRecord[] | null = null;
    const loadDepartments = async (): Promise<DepartmentRecord[]> => {
      if (!cachedDepartments) {
        cachedDepartments = await this.repository.listDepartments(tenantId);
      }
      return cachedDepartments;
    };

    if (branchChanged && nextBranchId !== null) {
      const allDepartments = await loadDepartments();
      const mismatchedChild = allDepartments.find(
        (d) =>
          d.parentDeptId === departmentId &&
          d.branchId !== null &&
          d.branchId !== nextBranchId,
      );
      if (mismatchedChild) {
        throw new BadRequestException(
          `Cannot move department ${departmentId} to branch ${nextBranchId}: child department ${mismatchedChild.departmentId} belongs to branch ${mismatchedChild.branchId}.`,
        );
      }
    }

    if (nextParentDeptId) {
      if (nextParentDeptId === departmentId) {
        throw new BadRequestException(
          'Department cannot be its own parent (self-parenting cycle detected).',
        );
      }

      const allDepartments = await loadDepartments();
      const deptById = new Map(
        allDepartments.map((d) => [d.departmentId, d]),
      );
      const parent = deptById.get(nextParentDeptId);
      if (!parent) {
        throw new BadRequestException(
          `Parent department ${nextParentDeptId} not found in active tenant.`,
        );
      }
      if (
        nextBranchId &&
        parent.branchId &&
        parent.branchId !== nextBranchId
      ) {
        throw new BadRequestException(
          `Parent department ${nextParentDeptId} belongs to branch ${parent.branchId}, which does not match department branch ${nextBranchId}.`,
        );
      }

      // Walk ancestor chain to detect multi-hop cycles (e.g. A -> B -> A)
      const visited = new Set<string>([departmentId]);
      let cursor: string | null = nextParentDeptId;
      while (cursor) {
        if (visited.has(cursor)) {
          throw new BadRequestException(
            'Circular department hierarchy detected: parentDeptId creates an ancestor cycle.',
          );
        }
        visited.add(cursor);
        cursor = deptById.get(cursor)?.parentDeptId ?? null;
      }
    }

    return this.repository.updateDepartment(tenantId, departmentId, input);
  }
}
