import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { SYSTEM_ROLE_KEYS } from '../../../../common/constants/permissions.catalog';
import {
  MODULE_METADATA,
  ROLE_PRESETS,
  buildHierarchicalCatalogTree,
  getRolePreset,
} from '../../../../core/registry';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
  type AssignUserRoleEntryInput,
  type IAuthRbacRepository,
  type ListTenantUsersQuery,
  type RoleGrantInput,
  type RoleRecord,
  type UpdateRoleMetadataInput,
} from '../../data-access/interfaces/auth-rbac.repository.interface';
import { DynamicRbacEngineService } from './dynamic-rbac-engine.service';
import { RbacSafetyGuardService } from './rbac-safety-guard.service';
import {
  runRbacAccessSimulation,
  toGrantInputs,
  type AssignUserRolesResult,
  type AssignedRoleSummaryView,
  type CloneRoleInput,
  type PaginatedTenantUsersView,
  type RoleStudioView,
  type SimulateAccessInput,
  type SimulateAccessResult,
  type TenantUserWithRolesView,
} from './rbac-simulator.util';

export type {
  AssignUserRolesResult,
  AssignedRoleSummaryView,
  CloneRoleInput,
  PaginatedTenantUsersView,
  RoleStudioView,
  SimulateAccessInput,
  SimulateAccessResult,
  TenantUserWithRolesView,
};

const RESERVED_SYSTEM_ROLE_NAMES: ReadonlySet<string> = new Set(
  SYSTEM_ROLE_KEYS.map((k) => k.toUpperCase()),
);

const PII_TIERS_LIST = [
  'BASIC_DIRECTORY',
  'IDENTITY_BANKING',
  'COMPENSATION_PAYROLL',
] as const;

function isSystemDefaultOwner(
  role: Pick<ActiveUserRoleRecord | RoleRecord, 'roleName' | 'isSystemDefault'>,
): boolean {
  return (
    role.isSystemDefault === true &&
    role.roleName.trim().toUpperCase() === 'OWNER'
  );
}

/**
 * Layer 3 RBAC Studio Management Service:
 * - Role metadata CRUD, clone, delete, and preset reset
 * - User-role matrix listing & atomic assignment (PRM-13 + Last-Owner + cross-tenant scope validation)
 * - Zero-mutation "Preview as Role / User" access simulator
 */
@Injectable()
export class RbacManagementService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
    private readonly dynamicRbac: DynamicRbacEngineService,
    private readonly rbacSafetyGuard: RbacSafetyGuardService,
  ) {}

  getCatalog() {
    return {
      modules: MODULE_METADATA,
      tree: buildHierarchicalCatalogTree(),
      presets: ROLE_PRESETS,
      piiTiers: PII_TIERS_LIST,
    };
  }

  private async findRoleOrThrow(
    tenantId: string,
    roleId: string,
  ): Promise<RoleRecord> {
    const role = this.authRbacRepo.findRoleById
      ? await this.authRbacRepo.findRoleById(tenantId, roleId)
      : ((await this.authRbacRepo.listRoles(tenantId)).find(
          (r) => r.roleId === roleId,
        ) ?? null);
    if (!role || role.tenantId !== tenantId) {
      throw new NotFoundException('Role not found in active tenant.');
    }
    return role;
  }

  private async hydrateRoleView(
    tenantId: string,
    role: RoleRecord,
  ): Promise<RoleStudioView> {
    const grants = Array.isArray(role.grants)
      ? role.grants
      : await this.authRbacRepo.findRoleGrants(tenantId, [role.roleId]);
    return { ...role, grants };
  }

  async updateRole(
    tenantId: string,
    roleId: string,
    input: UpdateRoleMetadataInput,
    actorUserId: string,
  ): Promise<RoleStudioView> {
    const existing = await this.findRoleOrThrow(tenantId, roleId);
    const existingUpper = existing.roleName.trim().toUpperCase();

    if (input.roleName !== undefined) {
      const nextUpper = input.roleName.trim().toUpperCase();
      if (isSystemDefaultOwner(existing) && nextUpper !== 'OWNER') {
        throw new ForbiddenException(
          'System default OWNER role cannot be renamed.',
        );
      }
      if (
        nextUpper !== existingUpper &&
        RESERVED_SYSTEM_ROLE_NAMES.has(nextUpper)
      ) {
        throw new ForbiddenException(
          `Cannot rename role to reserved system role name '${nextUpper}'.`,
        );
      }
    }

    if (!this.authRbacRepo.updateRoleMetadata) {
      throw new BadRequestException(
        'Role metadata updates are not supported by the active repository.',
      );
    }

    const updated = await this.authRbacRepo.updateRoleMetadata(
      tenantId,
      roleId,
      {
        ...input,
        ...(input.roleName !== undefined
          ? { roleName: input.roleName.trim() }
          : {}),
      },
    );

    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    await this.authRbacRepo.logSecurityEvent({
      tenantId,
      actorUserId,
      action: 'ROLE_UPDATED',
      entityType: 'ROLE',
      entityId: roleId,
      summaryEn: `Updated metadata on role ${updated.roleName}.`,
      details: {
        roleId,
        previousRoleName: existing.roleName,
        roleName: updated.roleName,
        version: updated.version ?? null,
      },
    });
    return this.hydrateRoleView(tenantId, updated);
  }

  async deleteRole(
    tenantId: string,
    roleId: string,
    actorUserId: string,
  ): Promise<{ deleted: true; roleId: string }> {
    const existing = await this.findRoleOrThrow(tenantId, roleId);
    const assignedCount = this.authRbacRepo.countRoleAssignments
      ? await this.authRbacRepo.countRoleAssignments(tenantId, roleId)
      : (existing.assignedUserCount ?? 0);

    this.rbacSafetyGuard.assertRoleDeletable(existing, assignedCount);

    if (!this.authRbacRepo.deleteRole) {
      throw new BadRequestException(
        'Role deletion is not supported by the active repository.',
      );
    }

    await this.authRbacRepo.deleteRole(tenantId, roleId);
    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    await this.authRbacRepo.logSecurityEvent({
      tenantId,
      actorUserId,
      action: 'ROLE_DELETED',
      entityType: 'ROLE',
      entityId: roleId,
      summaryEn: `Deleted custom role ${existing.roleName}.`,
      details: { roleId, roleName: existing.roleName },
    });
    return { deleted: true, roleId };
  }

  async cloneRole(
    tenantId: string,
    sourceRoleId: string,
    input: CloneRoleInput,
    actorUserId: string,
  ): Promise<RoleStudioView> {
    const trimmedName = input.roleName.trim();
    if (RESERVED_SYSTEM_ROLE_NAMES.has(trimmedName.toUpperCase())) {
      throw new ForbiddenException(
        `Cannot clone into reserved system role name '${trimmedName.toUpperCase()}'.`,
      );
    }

    const source = await this.findRoleOrThrow(tenantId, sourceRoleId);
    const sourceGrants = Array.isArray(source.grants)
      ? source.grants
      : await this.authRbacRepo.findRoleGrants(tenantId, [source.roleId]);
    const clonedGrants = toGrantInputs(sourceGrants);

    if (clonedGrants.length > 0) {
      await this.dynamicRbac.assertCallerCanAssignGrants(
        tenantId,
        actorUserId,
        clonedGrants,
      );
    }

    const permissionStrings = clonedGrants.map((g) =>
      g.effect === 'DENY' ? `!${g.permissionTarget}` : g.permissionTarget,
    );

    const created = await this.authRbacRepo.createRole(
      tenantId,
      trimmedName,
      permissionStrings,
      {
        displayNameKh:
          input.displayNameKh !== undefined
            ? input.displayNameKh
            : (source.displayNameKh ?? null),
        descriptionEn:
          input.descriptionEn !== undefined
            ? input.descriptionEn
            : (source.descriptionEn ?? null),
        descriptionKh:
          input.descriptionKh !== undefined
            ? input.descriptionKh
            : (source.descriptionKh ?? null),
        landingRoute:
          input.landingRoute !== undefined
            ? input.landingRoute
            : (source.landingRoute ?? null),
        presetKey: null,
        grants: clonedGrants,
      },
    );

    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    await this.authRbacRepo.logSecurityEvent({
      tenantId,
      actorUserId,
      action: 'ROLE_CLONED',
      entityType: 'ROLE',
      entityId: created.roleId,
      summaryEn: `Cloned role ${source.roleName} to ${created.roleName} (${clonedGrants.length} grants).`,
      details: {
        sourceRoleId: source.roleId,
        sourceRoleName: source.roleName,
        newRoleId: created.roleId,
        newRoleName: created.roleName,
        grantCount: clonedGrants.length,
      },
    });
    return this.hydrateRoleView(tenantId, created);
  }

  async resetRoleToDefault(
    tenantId: string,
    roleId: string,
    actorUserId: string,
  ): Promise<RoleStudioView> {
    const existing = await this.findRoleOrThrow(tenantId, roleId);
    if (isSystemDefaultOwner(existing)) {
      throw new ForbiddenException(
        'System default OWNER role grants are immutable and cannot be reset.',
      );
    }

    const preset = getRolePreset(existing.presetKey ?? existing.roleName);
    if (!preset) {
      throw new BadRequestException(
        `No built-in role preset found for '${existing.roleName}'.`,
      );
    }

    const presetGrants: RoleGrantInput[] = preset.grants.map((g) => ({
      effect: g.effect,
      permissionTarget: g.permissionTarget,
      scopeTier: g.scopeTier,
      conditionsJson: null,
    }));

    await this.dynamicRbac.assertCallerCanAssignGrants(
      tenantId,
      actorUserId,
      presetGrants,
    );

    const callerRoles = await this.authRbacRepo.findActiveUserRoles(
      tenantId,
      actorUserId,
    );
    const callerGrants = await this.authRbacRepo.findRoleGrants(
      tenantId,
      callerRoles.map((r) => r.roleId),
    );
    this.rbacSafetyGuard.assertNotSelfStrippingRbac({
      callerRoles,
      callerGrants,
      targetRoleId: existing.roleId,
      nextGrants: presetGrants,
    });

    const replaced = await this.authRbacRepo.replaceRoleGrants(
      tenantId,
      existing.roleId,
      presetGrants,
    );

    const updatedRole = this.authRbacRepo.updateRoleMetadata
      ? await this.authRbacRepo.updateRoleMetadata(tenantId, existing.roleId, {
          displayNameKh: preset.labelKh,
          descriptionEn: preset.descriptionEn,
          descriptionKh: preset.descriptionKh,
          landingRoute: preset.landingRoute,
          presetKey: preset.key,
        })
      : existing;

    await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    await this.authRbacRepo.logSecurityEvent({
      tenantId,
      actorUserId,
      action: 'ROLE_RESET_TO_DEFAULT',
      entityType: 'ROLE',
      entityId: existing.roleId,
      summaryEn: `Reset role ${existing.roleName} to preset ${preset.key} (${replaced.length} grants).`,
      details: {
        roleId: existing.roleId,
        roleName: existing.roleName,
        presetKey: preset.key,
        grantCount: replaced.length,
      },
    });

    return {
      ...updatedRole,
      permissionStrings: replaced.map((g) =>
        g.effect === 'DENY' ? `!${g.permissionTarget}` : g.permissionTarget,
      ),
      grants: replaced,
    };
  }

  async listTenantUsers(
    tenantId: string,
    query: ListTenantUsersQuery,
  ): Promise<PaginatedTenantUsersView> {
    if (!this.authRbacRepo.listTenantUsersWithRoles) {
      throw new BadRequestException(
        'Listing tenant users with roles is not supported by the active repository.',
      );
    }
    const result = await this.authRbacRepo.listTenantUsersWithRoles(
      tenantId,
      query,
    );
    return {
      items: result.items.map((item) => ({
        ...item,
        roles: item.roles.map((r) => ({
          ...r,
          assignedAt:
            r.assignedAt instanceof Date
              ? r.assignedAt.toISOString()
              : String(r.assignedAt),
        })),
      })),
      total: result.total,
      page: result.page,
      limit: result.limit,
    };
  }

  async assignUserRoles(
    tenantId: string,
    targetUserId: string,
    rolesInput: AssignUserRoleEntryInput[],
    actorUserId: string,
  ): Promise<AssignUserRolesResult> {
    if (!Array.isArray(rolesInput) || rolesInput.length === 0) {
      throw new BadRequestException('At least one role assignment is required.');
    }

    const callerRoles = await this.authRbacRepo.findActiveUserRoles(
      tenantId,
      actorUserId,
    );
    const isCallerOwner = callerRoles.some((r) => isSystemDefaultOwner(r));

    if (
      !isCallerOwner &&
      actorUserId.trim().toLowerCase() === targetUserId.trim().toLowerCase()
    ) {
      await this.logEscalationBlock(tenantId, actorUserId, targetUserId, 'Blocked non-OWNER self-modification of user role assignments.', { targetUserId });
      throw new ForbiddenException('PRM-13 violation: non-OWNER administrators cannot modify their own role assignments.');
    }

    const seenRoleIds = new Set<string>();
    const sanitizedEntries: AssignUserRoleEntryInput[] = [];
    const allBranchIds: string[] = [];
    const allDepartmentIds: string[] = [];

    for (const entry of rolesInput) {
      const normalizedRoleId = entry.roleId.trim();
      const lower = normalizedRoleId.toLowerCase();
      if (seenRoleIds.has(lower)) {
        throw new BadRequestException(`Duplicate roleId '${normalizedRoleId}' in role assignment payload.`);
      }
      seenRoleIds.add(lower);

      const cleanBindings = this.rbacSafetyGuard.validateScopeBindingsShape(entry.scopeBindingsJson);
      if (cleanBindings?.branchIds) allBranchIds.push(...cleanBindings.branchIds);
      if (cleanBindings?.departmentIds) allDepartmentIds.push(...cleanBindings.departmentIds);
      sanitizedEntries.push({ roleId: normalizedRoleId, scopeBindingsJson: cleanBindings });
    }

    if ((allBranchIds.length > 0 || allDepartmentIds.length > 0) && this.authRbacRepo.validateScopeBindingIds) {
      const validation = await this.authRbacRepo.validateScopeBindingIds(tenantId, allBranchIds, allDepartmentIds);
      if (validation.invalidBranchIds.length > 0 || validation.invalidDepartmentIds.length > 0) {
        throw new BadRequestException(
          `Invalid or cross-tenant scope binding IDs (branches: ${validation.invalidBranchIds.join(', ') || 'none'}; departments: ${validation.invalidDepartmentIds.join(', ') || 'none'}).`,
        );
      }
    }

    const tenantRoles = await this.authRbacRepo.listRoles(tenantId);
    const roleMap = new Map(tenantRoles.map((r) => [r.roleId, r]));
    const requestedRoles = sanitizedEntries.map((entry) => {
      const found = roleMap.get(entry.roleId);
      if (!found || found.tenantId !== tenantId) {
        throw new NotFoundException(`Role '${entry.roleId}' not found in active tenant.`);
      }
      return found;
    });
    const requestedRoleIds = requestedRoles.map((r) => r.roleId);

    if (!isCallerOwner) {
      if (requestedRoles.some((r) => isSystemDefaultOwner(r))) {
        await this.logEscalationBlock(tenantId, actorUserId, targetUserId, 'Blocked non-OWNER attempt to assign OWNER role.', { targetUserId, requestedRoleIds });
        throw new ForbiddenException('PRM-13 violation: only an active OWNER can assign the OWNER role.');
      }

      const targetCurrentRoles = await this.authRbacRepo.findActiveUserRoles(tenantId, targetUserId);
      if (targetCurrentRoles.some((r) => isSystemDefaultOwner(r))) {
        await this.logEscalationBlock(tenantId, actorUserId, targetUserId, 'Blocked non-OWNER attempt to modify an active OWNER account.', { targetUserId, requestedRoleIds });
        throw new ForbiddenException('PRM-13 violation: only an active OWNER can modify an OWNER user role assignment.');
      }

      const requestedGrants = await this.authRbacRepo.findRoleGrants(tenantId, requestedRoleIds);
      if (requestedGrants.length > 0) {
        await this.dynamicRbac.assertCallerCanAssignGrants(tenantId, actorUserId, toGrantInputs(requestedGrants));
      }
    }

    await this.rbacSafetyGuard.assertNotRemovingLastOwner({ tenantId, targetUserId, actorUserId, nextRoleIds: requestedRoleIds });

    if (!this.authRbacRepo.assignUserRolesAtomic) {
      throw new BadRequestException('Atomic user role assignment is not supported by the active repository.');
    }

    const assigned = await this.authRbacRepo.assignUserRolesAtomic({
      tenantId,
      targetUserId,
      actorUserId,
      roles: sanitizedEntries,
    });

    const rbacVersion = await this.dynamicRbac.bumpTenantRoleVersion(tenantId);
    return {
      userId: targetUserId,
      tenantId,
      rbacVersion,
      roles: assigned.map((r) => ({
        ...r,
        assignedAt: r.assignedAt instanceof Date ? r.assignedAt.toISOString() : String(r.assignedAt),
      })),
    };
  }

  async simulateAccess(
    tenantId: string,
    input: SimulateAccessInput,
  ): Promise<SimulateAccessResult> {
    return runRbacAccessSimulation({
      tenantId,
      input,
      authRbacRepo: this.authRbacRepo,
      rbacSafetyGuard: this.rbacSafetyGuard,
    });
  }

  private async logEscalationBlock(
    tenantId: string,
    actorUserId: string,
    entityId: string,
    summaryEn: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await this.authRbacRepo.logSecurityEvent({
      tenantId,
      actorUserId,
      action: 'RBAC_PRIVILEGE_ESCALATION_BLOCKED',
      entityType: 'USER_ROLE',
      entityId,
      summaryEn,
      details,
    });
  }
}
