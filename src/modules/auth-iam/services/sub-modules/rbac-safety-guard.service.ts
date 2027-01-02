import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { inspectPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import { isValidUuid } from '../../../../common/utils/uuid.util';
import {
  AUTH_RBAC_REPOSITORY,
  type ActiveUserRoleRecord,
  type IAuthRbacRepository,
  type RoleGrantInput,
  type RoleGrantRecord,
  type RoleRecord,
  type UserRoleScopeBindings,
} from '../../data-access/interfaces/auth-rbac.repository.interface';

const MAX_SCOPE_BINDING_IDS = 100;

const RBAC_ADMIN_CRITICAL_TARGETS: readonly string[] = [
  'rbac:grants:write',
  'rbac:roles:write',
];

function isSystemDefaultOwnerRole(
  role: Pick<ActiveUserRoleRecord | RoleRecord, 'roleName' | 'isSystemDefault'>,
): boolean {
  return (
    role.isSystemDefault === true &&
    role.roleName.trim().toUpperCase() === 'OWNER'
  );
}

/**
 * Layer 3 RBAC Safety Rails:
 * - Anti-lockout guard (`LAST_OWNER_LOCKOUT`) blocking removal of the last active OWNER
 * - Self-RBAC lockout guard (`SELF_RBAC_LOCKOUT`) blocking non-OWNER from stripping own RBAC write grants
 * - Role deletion guard blocking system defaults or in-use roles
 * - Strict `scopeBindingsJson` structural & prototype-pollution validation
 */
@Injectable()
export class RbacSafetyGuardService {
  constructor(
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo: IAuthRbacRepository,
  ) {}

  /**
   * Ensures removing/replacing roles for `targetUserId` cannot leave the tenant
   * with fewer than 1 active system-default `OWNER` account.
   *
   * Callers performing atomic transactions may pass pre-locked counts (`activeOwnerCountExcludingTarget`
   * obtained under `FOR UPDATE`); otherwise this falls back to `countActiveOwners`.
   */
  async assertNotRemovingLastOwner(params: {
    tenantId: string;
    targetUserId: string;
    actorUserId?: string;
    nextRoleIds?: readonly string[];
    ownerRoleId?: string | null;
    targetCurrentlyOwner?: boolean;
    activeOwnerCountExcludingTarget?: number;
  }): Promise<void> {
    const { tenantId, targetUserId } = params;

    let targetIsCurrentlyOwner = params.targetCurrentlyOwner;
    let ownerRoleId = params.ownerRoleId ?? null;

    if (targetIsCurrentlyOwner === undefined || ownerRoleId === null) {
      const currentRoles = await this.authRbacRepo.findActiveUserRoles(
        tenantId,
        targetUserId,
      );
      const foundOwner = currentRoles.find((r) => isSystemDefaultOwnerRole(r));
      if (targetIsCurrentlyOwner === undefined) {
        targetIsCurrentlyOwner = Boolean(foundOwner);
      }
      if (ownerRoleId === null && foundOwner) {
        ownerRoleId = foundOwner.roleId;
      }
    }

    if (!targetIsCurrentlyOwner) {
      return;
    }

    // If nextRoleIds still retains the OWNER role, no OWNER is being removed.
    if (
      ownerRoleId &&
      Array.isArray(params.nextRoleIds) &&
      params.nextRoleIds.includes(ownerRoleId)
    ) {
      return;
    }

    let remainingActiveOwners = params.activeOwnerCountExcludingTarget;
    if (remainingActiveOwners === undefined) {
      if (this.authRbacRepo.countActiveOwners) {
        remainingActiveOwners = await this.authRbacRepo.countActiveOwners(
          tenantId,
          targetUserId,
        );
      } else {
        remainingActiveOwners = 0;
      }
    }

    if (remainingActiveOwners < 1) {
      await this.authRbacRepo.logSecurityEvent({
        tenantId,
        actorUserId: params.actorUserId ?? targetUserId,
        action: 'RBAC_LAST_OWNER_LOCKOUT_BLOCKED',
        entityType: 'USER_ROLE',
        entityId: targetUserId,
        summaryEn:
          'Blocked role update that would leave tenant without an active OWNER.',
        details: {
          targetUserId,
          remainingActiveOwners,
        },
      });
      throw new ConflictException(
        'LAST_OWNER_LOCKOUT: Cannot remove the last active OWNER of this tenant.',
      );
    }
  }

  /**
   * Prevents a non-OWNER administrator from stripping their own `rbac:grants:write`
   * or `rbac:roles:write` capability when editing a role they currently hold,
   * unless another active role they hold still retains an explicit non-wildcard ALLOW.
   */
  assertNotSelfStrippingRbac(params: {
    callerRoles: readonly ActiveUserRoleRecord[];
    callerGrants: readonly RoleGrantRecord[];
    targetRoleId: string;
    nextGrants: readonly RoleGrantInput[];
  }): void {
    const isCallerOwner = params.callerRoles.some((r) =>
      isSystemDefaultOwnerRole(r),
    );
    if (isCallerOwner) {
      return;
    }

    const callerHoldsTargetRole = params.callerRoles.some(
      (r) => r.roleId === params.targetRoleId,
    );
    if (!callerHoldsTargetRole) {
      return;
    }

    const otherRoleIds = new Set(
      params.callerRoles
        .filter((r) => r.roleId !== params.targetRoleId)
        .map((r) => r.roleId),
    );
    const otherRoleGrants = params.callerGrants.filter((g) =>
      otherRoleIds.has(g.roleId),
    );

    const previouslyHeldCritical = RBAC_ADMIN_CRITICAL_TARGETS.filter(
      (target) =>
        params.callerGrants.some(
          (g) => g.effect === 'ALLOW' && g.permissionTarget.trim() === target,
        ) &&
        !params.callerGrants.some(
          (g) => g.effect === 'DENY' && g.permissionTarget.trim() === target,
        ),
    );

    for (const criticalTarget of previouslyHeldCritical) {
      const deniedInNext = params.nextGrants.some(
        (g) =>
          g.effect === 'DENY' && g.permissionTarget.trim() === criticalTarget,
      );
      if (deniedInNext) {
        throw new ForbiddenException(
          `SELF_RBAC_LOCKOUT: Cannot add DENY '${criticalTarget}' on a role you currently hold.`,
        );
      }

      const retainedInNext = params.nextGrants.some(
        (g) =>
          g.effect === 'ALLOW' && g.permissionTarget.trim() === criticalTarget,
      );
      const retainedInOtherRole = otherRoleGrants.some(
        (g) =>
          g.effect === 'ALLOW' && g.permissionTarget.trim() === criticalTarget,
      );

      if (!retainedInNext && !retainedInOtherRole) {
        throw new ForbiddenException(
          `SELF_RBAC_LOCKOUT: Removing '${criticalTarget}' from your own role would lock you out of RBAC administration.`,
        );
      }
    }
  }

  /**
   * Blocks deleting system-default roles or any role currently assigned to users.
   */
  assertRoleDeletable(
    role: Pick<RoleRecord, 'roleId' | 'roleName' | 'isSystemDefault'>,
    assignedUserCount: number,
  ): void {
    if (role.isSystemDefault) {
      throw new ForbiddenException(
        `System default role '${role.roleName}' cannot be deleted.`,
      );
    }
    if (assignedUserCount > 0) {
      throw new ConflictException(
        `ROLE_IN_USE: Cannot delete role '${role.roleName}' while assigned to ${assignedUserCount} active member(s). Reassign them first.`,
      );
    }
  }

  /**
   * Strictly validates `UserRole.scopeBindingsJson` shape, UUID syntax, and bounds.
   */
  validateScopeBindingsShape(raw: unknown): UserRoleScopeBindings | null {
    if (raw === undefined || raw === null) {
      return null;
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException(
        'scopeBindingsJson must be an object or null.',
      );
    }

    const pollution = inspectPrototypePollution(raw);
    if (!pollution.safe) {
      throw new ForbiddenException(
        `Unsafe scopeBindingsJson (${pollution.reason ?? 'PROTOTYPE_POLLUTION'}).`,
      );
    }

    const record = raw as Record<string, unknown>;
    const allowedKeys = new Set([
      'branchIds',
      'departmentIds',
      'includeSubDepts',
    ]);
    for (const key of Object.keys(record)) {
      if (!allowedKeys.has(key)) {
        throw new BadRequestException(
          `Unknown key '${key}' in scopeBindingsJson.`,
        );
      }
    }

    const parseUuidArrayField = (
      val: unknown,
      fieldName: string,
    ): string[] | undefined => {
      if (val === undefined) return undefined;
      if (!Array.isArray(val)) {
        throw new BadRequestException(`${fieldName} must be an array of UUIDs.`);
      }
      if (val.length > MAX_SCOPE_BINDING_IDS) {
        throw new BadRequestException(
          `${fieldName} cannot exceed ${MAX_SCOPE_BINDING_IDS} items.`,
        );
      }
      const deduped: string[] = [];
      const seen = new Set<string>();
      for (const item of val) {
        if (typeof item !== 'string' || !isValidUuid(item.trim())) {
          throw new BadRequestException(
            `${fieldName} contains invalid UUID '${String(item)}'.`,
          );
        }
        const normalized = item.trim();
        const lower = normalized.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          deduped.push(normalized);
        }
      }
      return deduped;
    };

    const branchIds = parseUuidArrayField(record.branchIds, 'branchIds');
    const departmentIds = parseUuidArrayField(
      record.departmentIds,
      'departmentIds',
    );
    if (
      record.includeSubDepts !== undefined &&
      typeof record.includeSubDepts !== 'boolean'
    ) {
      throw new BadRequestException('includeSubDepts must be a boolean.');
    }

    const includeSubDepts =
      record.includeSubDepts === true ? true : undefined;

    if (
      (!branchIds || branchIds.length === 0) &&
      (!departmentIds || departmentIds.length === 0) &&
      includeSubDepts === undefined
    ) {
      return null;
    }

    return {
      ...(branchIds && branchIds.length > 0 ? { branchIds } : {}),
      ...(departmentIds && departmentIds.length > 0 ? { departmentIds } : {}),
      ...(includeSubDepts ? { includeSubDepts } : {}),
    };
  }
}
