import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { assertNoPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import { DynamicRbacEngineService } from '../../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import {
  DYNAMIC_CONFIG_REPOSITORY,
  type CreateSavedFilterViewInput,
  type FeatureFlagRecord,
  type IDynamicConfigRepository,
  type LayoutSurface,
  type RoleLayoutPreferenceRecord,
  type SavedFilterViewRecord,
  type UpdateSavedFilterViewInput,
  type UpsertFeatureFlagInput,
} from '../../data-access/interfaces/dynamic-config.repository.interface';

/**
 * Dynamic RBAC permissions authorizing tenant-wide shared/default saved views
 * and cross-owner saved-view administration (zero hardcoded role names).
 */
export const SAVED_VIEW_ADMIN_PERMISSIONS = [
  'config:views:write',
  'config:layouts:write',
  'config:write',
  'config:custom-fields:write',
] as const;

const ALLOWED_LAYOUT_SURFACES = new Set<string>(['sidebar', 'dashboard']);
const DANGEROUS_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeUuid(value: string): string {
  return value.trim().toLowerCase();
}

function assertValidLayoutSurface(surface: string): asserts surface is LayoutSurface {
  if (!ALLOWED_LAYOUT_SURFACES.has(surface)) {
    throw new BadRequestException(
      `Invalid layout surface "${surface}". Allowed surfaces: sidebar, dashboard.`,
    );
  }
}

function stripDangerousProtoKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripDangerousProtoKeys(item));
  }
  if (
    value !== null &&
    typeof value === 'object' &&
    !(value instanceof Date)
  ) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (DANGEROUS_PROTO_KEYS.has(k)) {
        continue;
      }
      out[k] = stripDangerousProtoKeys(v);
    }
    return out;
  }
  return value;
}

const DEFAULT_LAYOUTS: Readonly<Record<LayoutSurface, Record<string, unknown>>> = {
  sidebar: {
    collapsed: false,
    pinnedSections: [],
    hiddenItems: [],
    order: [],
  },
  dashboard: {
    widgets: [],
    columns: 3,
    compactMode: false,
  },
};

export interface MergedLayoutPreferenceResult {
  surface: LayoutSurface;
  source: 'user' | 'role' | 'default';
  layoutJson: Record<string, unknown>;
  roleId: string | null;
  userId: string | null;
  isLocked: boolean;
  updatedAt: Date | null;
}

export interface UpsertLayoutInput {
  tenantId: string;
  surface: LayoutSurface;
  actorUserId: string;
  actorRoleKeys?: string[];
  roleId?: string | null;
  layoutJson: Record<string, unknown>;
  isLocked?: boolean;
}

export interface ResetLayoutInput {
  tenantId: string;
  surface: LayoutSurface;
  actorUserId: string;
  roleId?: string | null;
}

export interface ResetLayoutResult {
  reset: true;
  surface: LayoutSurface;
  scope: 'user' | 'role';
  deleted: boolean;
}

@Injectable()
export class MetaConfigService {
  constructor(
    @Inject(DYNAMIC_CONFIG_REPOSITORY)
    private readonly repository: IDynamicConfigRepository,
    @Optional()
    private readonly dynamicRbac?: DynamicRbacEngineService,
  ) {}

  listSavedViews(
    tenantId: string,
    userId: string,
    entityKey?: string,
  ): Promise<SavedFilterViewRecord[]> {
    if (!this.repository.listSavedFilterViews) {
      throw new BadRequestException('Saved filter views repository is not configured.');
    }
    return this.repository.listSavedFilterViews(tenantId, userId, entityKey);
  }

  async createSavedView(
    input: CreateSavedFilterViewInput,
  ): Promise<SavedFilterViewRecord> {
    if (!this.repository.createSavedFilterView) {
      throw new BadRequestException('Saved filter views repository is not configured.');
    }
    assertNoPrototypePollution(input.queryJson, 'queryJson');
    if (input.columnsJson !== undefined && input.columnsJson !== null) {
      assertNoPrototypePollution(input.columnsJson, 'columnsJson');
    }

    const wantsSharedOrDefault =
      input.isShared === true || input.isDefault === true;
    if (wantsSharedOrDefault) {
      const canManageShared = await this.hasSharedSavedViewManagePermission(
        input.tenantId,
        input.ownerUserId,
      );
      if (!canManageShared) {
        throw new ForbiddenException(
          'Creating shared or default saved views requires config:views:write, config:layouts:write, or config:write permission.',
        );
      }
    }

    return this.repository.createSavedFilterView({
      ...input,
      isShared: wantsSharedOrDefault ? Boolean(input.isShared) : false,
      isDefault: wantsSharedOrDefault ? Boolean(input.isDefault) : false,
    });
  }

  async updateSavedView(
    input: UpdateSavedFilterViewInput,
    actorUserId: string,
    _actorRoleKeys: string[] = [],
  ): Promise<SavedFilterViewRecord> {
    if (
      !this.repository.findSavedFilterViewById ||
      !this.repository.updateSavedFilterView
    ) {
      throw new BadRequestException('Saved filter views repository is not configured.');
    }

    if (input.queryJson !== undefined) {
      assertNoPrototypePollution(input.queryJson, 'queryJson');
    }
    if (input.columnsJson !== undefined && input.columnsJson !== null) {
      assertNoPrototypePollution(input.columnsJson, 'columnsJson');
    }

    const existing = await this.repository.findSavedFilterViewById(
      input.tenantId,
      input.viewId,
    );
    if (!existing) {
      throw new NotFoundException(`Saved filter view "${input.viewId}" not found.`);
    }

    const isOwner =
      normalizeUuid(actorUserId) === normalizeUuid(existing.ownerUserId);
    const touchesSharedOrDefault =
      existing.isShared ||
      existing.isDefault ||
      input.isShared === true ||
      input.isDefault === true;

    if (!isOwner || touchesSharedOrDefault) {
      const canManageShared = await this.hasSharedSavedViewManagePermission(
        input.tenantId,
        actorUserId,
      );
      if (!canManageShared) {
        throw new ForbiddenException(
          touchesSharedOrDefault && isOwner
            ? 'Modifying shared or default saved views requires config:views:write, config:layouts:write, or config:write permission.'
            : 'Only the view owner (for private views) or a user with saved-view admin permission may modify this saved view.',
        );
      }
    }

    return this.repository.updateSavedFilterView(input);
  }

  async deleteSavedView(
    tenantId: string,
    viewId: string,
    actorUserId: string,
    _actorRoleKeys: string[] = [],
  ): Promise<{ deleted: true; viewId: string }> {
    if (
      !this.repository.findSavedFilterViewById ||
      !this.repository.deleteSavedFilterView
    ) {
      throw new BadRequestException('Saved filter views repository is not configured.');
    }

    const existing = await this.repository.findSavedFilterViewById(
      tenantId,
      viewId,
    );
    if (!existing) {
      throw new NotFoundException(`Saved filter view "${viewId}" not found.`);
    }

    const isOwner =
      normalizeUuid(actorUserId) === normalizeUuid(existing.ownerUserId);
    const isSharedOrDefault = existing.isShared || existing.isDefault;

    if (!isOwner || isSharedOrDefault) {
      const canManageShared = await this.hasSharedSavedViewManagePermission(
        tenantId,
        actorUserId,
      );
      if (!canManageShared) {
        throw new ForbiddenException(
          isSharedOrDefault && isOwner
            ? 'Deleting shared or default saved views requires config:views:write, config:layouts:write, or config:write permission.'
            : 'Only the view owner (for private views) or a user with saved-view admin permission may delete this saved view.',
        );
      }
    }

    await this.repository.deleteSavedFilterView(tenantId, viewId);
    return { deleted: true, viewId };
  }

  async listFeatureFlags(
    tenantId: string,
    branchId?: string,
  ): Promise<FeatureFlagRecord[]> {
    if (!this.repository.listFeatureFlags) {
      throw new BadRequestException('Feature flags repository is not configured.');
    }
    if (branchId !== undefined && !UUID_RE.test(branchId)) {
      throw new BadRequestException('branchId must be a valid UUID.');
    }
    const rows = await this.repository.listFeatureFlags(tenantId, branchId);
    if (!branchId) {
      return rows;
    }

    // Precedence: branch-specific override wins over tenant default (branchId === null)
    const effective = new Map<string, FeatureFlagRecord>();
    for (const row of rows) {
      if (row.branchId === null) {
        effective.set(row.flagKey, row);
      }
    }
    for (const row of rows) {
      if (row.branchId === branchId) {
        effective.set(row.flagKey, row);
      }
    }
    return Array.from(effective.values()).sort((a, b) =>
      a.flagKey.localeCompare(b.flagKey),
    );
  }

  upsertFeatureFlag(input: UpsertFeatureFlagInput): Promise<FeatureFlagRecord> {
    if (!this.repository.upsertFeatureFlagWithAudit) {
      throw new BadRequestException('Feature flags repository is not configured.');
    }
    if (!input.flagKey.trim()) {
      throw new BadRequestException('flagKey must be non-empty.');
    }
    if (
      input.branchId !== undefined &&
      input.branchId !== null &&
      !UUID_RE.test(input.branchId)
    ) {
      throw new BadRequestException('branchId must be a valid UUID.');
    }
    return this.repository.upsertFeatureFlagWithAudit(input);
  }

  async getLayoutPreference(
    tenantId: string,
    surface: LayoutSurface,
    userId: string,
  ): Promise<MergedLayoutPreferenceResult> {
    assertValidLayoutSurface(surface);
    if (!this.repository.findRoleLayoutPreferences) {
      throw new BadRequestException('Layout preferences repository is not configured.');
    }

    const actorContext = this.repository.getActorApprovalContext
      ? await this.repository.getActorApprovalContext(tenantId, userId)
      : { roleIds: [], roleNames: [] };

    const records = await this.repository.findRoleLayoutPreferences(
      tenantId,
      surface,
      userId,
      actorContext.roleIds,
    );

    const lockedRolePref = records.find(
      (r) => r.userId === null && r.roleId !== null && r.isLocked === true,
    );
    const rolePref =
      lockedRolePref ??
      records.find((r) => r.userId === null && r.roleId !== null);
    const userPref = lockedRolePref
      ? undefined
      : records.find((r) => r.userId === userId);
    const baseDefault = DEFAULT_LAYOUTS[surface];

    const sanitizedRoleLayout = rolePref
      ? (stripDangerousProtoKeys(rolePref.layoutJson) as Record<string, unknown>)
      : {};
    const sanitizedUserLayout = userPref
      ? (stripDangerousProtoKeys(userPref.layoutJson) as Record<string, unknown>)
      : {};

    const mergedLayout: Record<string, unknown> = {
      ...baseDefault,
      ...sanitizedRoleLayout,
      ...sanitizedUserLayout,
    };

    const source: 'user' | 'role' | 'default' = userPref
      ? 'user'
      : rolePref
        ? 'role'
        : 'default';

    return {
      surface,
      source,
      layoutJson: mergedLayout,
      roleId: userPref?.roleId ?? rolePref?.roleId ?? null,
      userId: userPref?.userId ?? null,
      isLocked: Boolean(lockedRolePref),
      updatedAt: userPref?.updatedAt ?? rolePref?.updatedAt ?? null,
    };
  }

  async upsertLayoutPreference(
    input: UpsertLayoutInput,
  ): Promise<RoleLayoutPreferenceRecord> {
    assertValidLayoutSurface(input.surface);
    if (!this.repository.upsertRoleLayoutPreference) {
      throw new BadRequestException('Layout preferences repository is not configured.');
    }

    const sanitizedLayout = stripDangerousProtoKeys(
      input.layoutJson,
    ) as Record<string, unknown>;

    if (input.roleId) {
      const canWriteConfig = await this.hasConfigWriteAccess(
        input.tenantId,
        input.actorUserId,
      );
      if (!canWriteConfig) {
        throw new ForbiddenException(
          'config:write permission is required to update a role layout template.',
        );
      }

      return this.repository.upsertRoleLayoutPreference({
        tenantId: input.tenantId,
        surface: input.surface,
        roleId: input.roleId,
        userId: null,
        layoutJson: sanitizedLayout,
        ...(input.isLocked !== undefined ? { isLocked: input.isLocked } : {}),
      });
    }

    // Enforce RoleLayoutPreference.isLocked when a user attempts a personal override
    if (this.repository.findRoleLayoutPreferences) {
      const actorContext =
        (this.repository.getActorApprovalContext
          ? await this.repository.getActorApprovalContext(
              input.tenantId,
              input.actorUserId,
            )
          : null) ?? { roleIds: [], roleNames: [] };
      const existingPrefs =
        (await this.repository.findRoleLayoutPreferences(
          input.tenantId,
          input.surface,
          input.actorUserId,
          actorContext.roleIds,
        )) ?? [];
      const lockedRole = existingPrefs.find(
        (pref) => pref.userId === null && pref.roleId !== null && pref.isLocked === true,
      );
      if (lockedRole) {
        throw new ForbiddenException(
          `Layout surface "${input.surface}" is locked by company role policy and cannot be overridden personally.`,
        );
      }
    }

    return this.repository.upsertRoleLayoutPreference({
      tenantId: input.tenantId,
      surface: input.surface,
      roleId: null,
      userId: input.actorUserId,
      layoutJson: sanitizedLayout,
      isLocked: false,
    });
  }

  async deleteLayoutPreference(
    input: ResetLayoutInput,
  ): Promise<ResetLayoutResult> {
    assertValidLayoutSurface(input.surface);
    if (!this.repository.deleteRoleLayoutPreference) {
      throw new BadRequestException(
        'Layout preferences delete repository is not configured.',
      );
    }

    if (input.roleId) {
      const canWriteConfig = await this.hasConfigWriteAccess(
        input.tenantId,
        input.actorUserId,
      );
      if (!canWriteConfig) {
        throw new ForbiddenException(
          'config:write permission is required to reset a role layout template.',
        );
      }
      const res = await this.repository.deleteRoleLayoutPreference({
        tenantId: input.tenantId,
        surface: input.surface,
        roleId: input.roleId,
        userId: null,
      });
      return {
        reset: true,
        surface: input.surface,
        scope: 'role',
        deleted: res.deleted,
      };
    }

    const res = await this.repository.deleteRoleLayoutPreference({
      tenantId: input.tenantId,
      surface: input.surface,
      roleId: null,
      userId: input.actorUserId,
    });
    return {
      reset: true,
      surface: input.surface,
      scope: 'user',
      deleted: res.deleted,
    };
  }

  private async hasSharedSavedViewManagePermission(
    tenantId: string,
    actorUserId: string,
  ): Promise<boolean> {
    // Fail closed when Dynamic RBAC engine is unavailable (zero hardcoded role-name bypasses).
    if (!this.dynamicRbac) {
      return false;
    }

    for (const permissionTarget of SAVED_VIEW_ADMIN_PERMISSIONS) {
      const decision = await this.dynamicRbac.evaluatePermission({
        tenantId,
        userId: actorUserId,
        permissionTarget,
        requestedScope: 'TENANT',
      });
      if (decision.decisionCode === 'DENIED_EXPLICIT_RULE') {
        return false;
      }
      if (decision.allowed) {
        return true;
      }
    }

    return false;
  }

  private async hasConfigWriteAccess(
    tenantId: string,
    actorUserId: string,
  ): Promise<boolean> {
    if (!this.dynamicRbac) {
      return false;
    }

    const decision = await this.dynamicRbac.evaluatePermission({
      tenantId,
      userId: actorUserId,
      permissionTarget: 'config:write',
      requestedScope: 'TENANT',
    });
    return decision.allowed;
  }
}
