import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { validateTenantBranding } from '../../../../common/utils/contrast-guard.util';
import { assertNoPrototypePollution } from '../../../../common/utils/prototype-pollution.util';
import { isValidUuid } from '../../../../common/utils/uuid.util';
import {
  AUTH_RBAC_REPOSITORY,
  type IAuthRbacRepository,
} from '../../../auth-iam/data-access/interfaces/auth-rbac.repository.interface';
import { DynamicRbacEngineService } from '../../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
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

const MIN_GEOFENCE_RADIUS_METERS = 10;
const MAX_GEOFENCE_RADIUS_METERS = 50_000;
const MAX_DEVICE_IPS = 200;
const MAX_DEVICE_IP_LENGTH = 64;
const MAX_GEOFENCE_VERTICES = 2_000;
const CURRENCY_CODE_REGEX = /^[A-Za-z]{3,8}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function assertTrimmedNonEmpty(
  value: string,
  fieldName: string,
  maxLength = 200,
): string {
  if (typeof value !== 'string') {
    throw new BadRequestException(`${fieldName} must be a non-empty string.`);
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    throw new BadRequestException(
      `${fieldName} must be between 1 and ${maxLength} non-whitespace characters.`,
    );
  }
  return trimmed;
}

function assertValidRadiusMeters(radiusMeters: number | undefined): void {
  if (radiusMeters === undefined) return;
  if (
    typeof radiusMeters !== 'number' ||
    !Number.isFinite(radiusMeters) ||
    !Number.isInteger(radiusMeters) ||
    radiusMeters < MIN_GEOFENCE_RADIUS_METERS ||
    radiusMeters > MAX_GEOFENCE_RADIUS_METERS
  ) {
    throw new BadRequestException(
      `radiusMeters must be an integer between ${MIN_GEOFENCE_RADIUS_METERS} and ${MAX_GEOFENCE_RADIUS_METERS}.`,
    );
  }
}

function assertValidCoordinate(
  value: number | null | undefined,
  fieldName: 'latitude' | 'longitude',
  min: number,
  max: number,
): void {
  if (value === undefined || value === null) return;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    throw new BadRequestException(
      `${fieldName} must be a finite number between ${min} and ${max}.`,
    );
  }
}

function assertValidDeviceIps(deviceIps: string[] | undefined): string[] | undefined {
  if (deviceIps === undefined) return undefined;
  if (!Array.isArray(deviceIps) || deviceIps.length > MAX_DEVICE_IPS) {
    throw new BadRequestException(
      `deviceIps must be an array of at most ${MAX_DEVICE_IPS} entries.`,
    );
  }
  const sanitized: string[] = [];
  for (let i = 0; i < deviceIps.length; i += 1) {
    const raw = deviceIps[i];
    if (typeof raw !== 'string') {
      throw new BadRequestException(`deviceIps[${i}] must be a string.`);
    }
    const trimmed = raw.trim();
    if (
      trimmed.length === 0 ||
      trimmed.length > MAX_DEVICE_IP_LENGTH ||
      CONTROL_CHAR_RE.test(trimmed)
    ) {
      throw new BadRequestException(
        `deviceIps[${i}] must be a non-empty string up to ${MAX_DEVICE_IP_LENGTH} characters without control characters.`,
      );
    }
    sanitized.push(trimmed);
  }
  return sanitized;
}

function validatePolygonRings(
  rings: unknown,
  state: { vertices: number },
): void {
  if (!Array.isArray(rings) || rings.length === 0) {
    throw new BadRequestException(
      'geofencePolygon coordinates must contain at least one linear ring.',
    );
  }
  for (const ring of rings) {
    if (!Array.isArray(ring) || ring.length < 4) {
      throw new BadRequestException(
        'Each geofencePolygon linear ring must have at least 4 [longitude, latitude] positions.',
      );
    }
    state.vertices += ring.length;
    if (state.vertices > MAX_GEOFENCE_VERTICES) {
      throw new BadRequestException(
        `geofencePolygon cannot exceed ${MAX_GEOFENCE_VERTICES} total vertices.`,
      );
    }
    for (const pos of ring) {
      if (
        !Array.isArray(pos) ||
        pos.length < 2 ||
        typeof pos[0] !== 'number' ||
        typeof pos[1] !== 'number' ||
        !Number.isFinite(pos[0]) ||
        !Number.isFinite(pos[1]) ||
        pos[0] < -180 ||
        pos[0] > 180 ||
        pos[1] < -90 ||
        pos[1] > 90
      ) {
        throw new BadRequestException(
          'geofencePolygon positions must be finite [longitude, latitude] pairs within [-180, 180] and [-90, 90].',
        );
      }
    }
    const first = ring[0] as [number, number];
    const last = ring[ring.length - 1] as [number, number];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      throw new BadRequestException(
        'Each geofencePolygon linear ring must be closed (first position must equal last position).',
      );
    }
  }
}

function assertValidGeofencePolygon(
  polygon: Record<string, unknown> | null | undefined,
): void {
  if (polygon === undefined || polygon === null) return;
  if (typeof polygon !== 'object' || Array.isArray(polygon)) {
    throw new BadRequestException(
      'geofencePolygon must be a GeoJSON Polygon or MultiPolygon object.',
    );
  }
  assertNoPrototypePollution(polygon, 'geofencePolygon', 8);

  const geoType = polygon.type;
  const coordinates = polygon.coordinates;
  const state = { vertices: 0 };

  if (geoType === 'Polygon') {
    validatePolygonRings(coordinates, state);
    return;
  }

  if (geoType === 'MultiPolygon') {
    if (!Array.isArray(coordinates) || coordinates.length === 0) {
      throw new BadRequestException(
        'geofencePolygon MultiPolygon must contain at least one polygon.',
      );
    }
    for (const poly of coordinates) {
      validatePolygonRings(poly, state);
    }
    return;
  }

  throw new BadRequestException(
    'geofencePolygon.type must be "Polygon" or "MultiPolygon".',
  );
}

function summarizeBranchForAudit(branch: BranchRecord): Record<string, unknown> {
  return {
    branchId: branch.branchId,
    branchName: branch.branchName,
    isPilot: branch.isPilot,
    radiusMeters: branch.radiusMeters,
    latitude: branch.latitude,
    longitude: branch.longitude,
    deviceIpsCount: branch.deviceIps.length,
    hasGeofencePolygon: branch.geofencePolygon !== null,
  };
}

function summarizeDepartmentForAudit(
  dept: DepartmentRecord,
): Record<string, unknown> {
  return {
    departmentId: dept.departmentId,
    deptName: dept.deptName,
    branchId: dept.branchId,
    parentDeptId: dept.parentDeptId,
    costCenterCode: dept.costCenterCode,
    defaultRoleId: dept.defaultRoleId ?? null,
    defaultApproverRef: dept.defaultApproverRef ?? null,
  };
}

function sanitizeOptionalApproverRef(
  value: string | null | undefined,
): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') {
    throw new BadRequestException('defaultApproverRef must be a string.');
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 128 || CONTROL_CHAR_RE.test(trimmed)) {
    throw new BadRequestException(
      'defaultApproverRef must be 1-128 printable characters without control characters.',
    );
  }
  return trimmed;
}

function summarizeTenantForAudit(tenant: TenantRecord): Record<string, unknown> {
  return {
    tenantId: tenant.tenantId,
    companyName: tenant.companyName,
    khmerName: tenant.khmerName,
    taxId: tenant.taxId,
    defaultCurrency: tenant.defaultCurrency,
    hasBrandingJson: tenant.brandingJson !== null,
    hasRetentionPolicyJson: tenant.retentionPolicyJson !== null,
  };
}

@Injectable()
export class TenantOrgHierarchyService {
  constructor(
    @Inject(CORE_HR_REPOSITORY)
    private readonly repository: ICoreHrRepository,
    @Optional()
    private readonly dynamicRbac?: DynamicRbacEngineService,
    @Optional()
    @Inject(AUTH_RBAC_REPOSITORY)
    private readonly authRbacRepo?: IAuthRbacRepository,
  ) {}

  private async validateDefaultRoleAssignment(
    tenantId: string,
    defaultRoleId: string,
    actorUserId?: string,
  ): Promise<void> {
    if (!isValidUuid(defaultRoleId)) {
      throw new BadRequestException('defaultRoleId must be a valid UUID.');
    }

    if (this.authRbacRepo) {
      const targetRole = this.authRbacRepo.findRoleById
        ? await this.authRbacRepo.findRoleById(tenantId, defaultRoleId)
        : ((await this.authRbacRepo.listRoles(tenantId)).find(
            (r) => r.roleId.toLowerCase() === defaultRoleId.toLowerCase(),
          ) ?? null);
      if (!targetRole) {
        throw new BadRequestException(
          `Default role ${defaultRoleId} not found in active tenant.`,
        );
      }
      if (
        targetRole.isSystemDefault === true &&
        targetRole.roleName.trim().toUpperCase() === 'OWNER'
      ) {
        throw new ForbiddenException(
          'DEFAULT_ROLE_OWNER_FORBIDDEN: System-default OWNER role cannot be assigned as a department default role.',
        );
      }

      if (this.dynamicRbac) {
        if (!actorUserId || !actorUserId.trim()) {
          throw new ForbiddenException(
            'PRM-13 violation: authenticated actor context is required to assign defaultRoleId.',
          );
        }
        const targetGrants = await this.authRbacRepo.findRoleGrants(tenantId, [
          targetRole.roleId,
        ]);
        await this.dynamicRbac.assertCallerCanAssignGrants(
          tenantId,
          actorUserId,
          targetGrants.map((g) => ({
            effect: g.effect,
            permissionTarget: g.permissionTarget,
            scopeTier: g.scopeTier,
            conditionsJson: g.conditionsJson,
          })),
        );
      }
      return;
    }

    if (this.repository.roleExistsInTenant) {
      const exists = await this.repository.roleExistsInTenant(
        tenantId,
        defaultRoleId,
      );
      if (!exists) {
        throw new BadRequestException(
          `Default role ${defaultRoleId} not found in active tenant.`,
        );
      }
    }
  }

  private async recordAuditIfAvailable(params: {
    tenantId: string;
    actorUserId?: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    summaryEn: string;
    summaryKh: string;
    beforeAfterJson: Record<string, unknown>;
  }): Promise<void> {
    if (
      !this.repository.writeAuditLog ||
      !params.actorUserId ||
      !isValidUuid(params.actorUserId)
    ) {
      return;
    }
    await this.repository.writeAuditLog({
      tenantId: params.tenantId,
      actorUserId: params.actorUserId,
      actorKind: 'HUMAN',
      action: params.action,
      entityType: params.entityType,
      entityId: params.entityId ?? null,
      summaryEn: params.summaryEn,
      summaryKh: params.summaryKh,
      beforeAfterJson: params.beforeAfterJson,
    });
  }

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
    const existing = await this.getTenantOrFail(tenantId);
    const { actorUserId, ...rawInput } = input;

    if (rawInput.companyName !== undefined) {
      rawInput.companyName = assertTrimmedNonEmpty(
        rawInput.companyName,
        'companyName',
        200,
      );
    }
    if (rawInput.khmerName !== undefined) {
      rawInput.khmerName = assertTrimmedNonEmpty(
        rawInput.khmerName,
        'khmerName',
        200,
      );
    }
    if (rawInput.defaultCurrency !== undefined) {
      const normalizedCurrency = rawInput.defaultCurrency.trim().toUpperCase();
      if (!CURRENCY_CODE_REGEX.test(normalizedCurrency)) {
        throw new BadRequestException(
          'defaultCurrency must be a 3-8 letter currency code.',
        );
      }
      rawInput.defaultCurrency = normalizedCurrency;
    }
    if (rawInput.retentionPolicyJson) {
      assertNoPrototypePollution(
        rawInput.retentionPolicyJson,
        'retentionPolicyJson',
      );
    }

    let sanitizedInput: UpdateTenantInput = rawInput;
    if (rawInput.brandingJson && typeof rawInput.brandingJson === 'object') {
      assertNoPrototypePollution(rawInput.brandingJson, 'brandingJson');
      const existingBranding =
        existing.brandingJson &&
        typeof existing.brandingJson === 'object' &&
        !Array.isArray(existing.brandingJson)
          ? (existing.brandingJson as Record<string, unknown>)
          : {};
      const mergedBranding: Record<string, unknown> = {
        ...existingBranding,
        ...rawInput.brandingJson,
      };
      if (
        rawInput.brandingJson.letterheadMeta &&
        typeof rawInput.brandingJson.letterheadMeta === 'object' &&
        !Array.isArray(rawInput.brandingJson.letterheadMeta) &&
        existingBranding.letterheadMeta &&
        typeof existingBranding.letterheadMeta === 'object' &&
        !Array.isArray(existingBranding.letterheadMeta)
      ) {
        mergedBranding.letterheadMeta = {
          ...(existingBranding.letterheadMeta as Record<string, unknown>),
          ...(rawInput.brandingJson.letterheadMeta as Record<string, unknown>),
        };
      }
      const validation = validateTenantBranding(mergedBranding);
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
        ...rawInput,
        brandingJson: {
          ...mergedBranding,
          ...(validation.primaryHex
            ? { primaryHex: validation.primaryHex }
            : {}),
        },
      };
    }

    const updated = await this.repository.updateTenant(tenantId, sanitizedInput);

    await this.recordAuditIfAvailable({
      tenantId,
      actorUserId,
      action: 'TENANT_UPDATED',
      entityType: 'Tenant',
      entityId: tenantId,
      summaryEn: `Updated organization profile for ${updated.companyName}`,
      summaryKh: `បានធ្វើបច្ចុប្បន្នភាពព័ត៌មានអង្គភាព ${updated.khmerName}`,
      beforeAfterJson: {
        before: summarizeTenantForAudit(existing),
        after: summarizeTenantForAudit(updated),
      },
    });

    return updated;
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
    const { actorUserId, ...rawInput } = input;
    const branchName = assertTrimmedNonEmpty(
      rawInput.branchName,
      'branchName',
      200,
    );
    assertValidRadiusMeters(rawInput.radiusMeters);
    assertValidCoordinate(rawInput.latitude, 'latitude', -90, 90);
    assertValidCoordinate(rawInput.longitude, 'longitude', -180, 180);

    const hasLat = typeof rawInput.latitude === 'number';
    const hasLng = typeof rawInput.longitude === 'number';
    if (hasLat !== hasLng) {
      throw new BadRequestException(
        'Both latitude and longitude must be provided together (or both omitted/null).',
      );
    }

    const deviceIps = assertValidDeviceIps(rawInput.deviceIps);
    assertValidGeofencePolygon(rawInput.geofencePolygon);

    const created = await this.repository.createBranch({
      ...rawInput,
      branchName,
      ...(deviceIps !== undefined ? { deviceIps } : {}),
    });

    await this.recordAuditIfAvailable({
      tenantId: input.tenantId,
      actorUserId,
      action: 'BRANCH_CREATED',
      entityType: 'Branch',
      entityId: created.branchId,
      summaryEn: `Created branch ${created.branchName}`,
      summaryKh: `បានបង្កើតសាខា ${created.branchName}`,
      beforeAfterJson: {
        before: null,
        after: summarizeBranchForAudit(created),
      },
    });

    return created;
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

    const { actorUserId, ...rawInput } = input;
    const sanitized: UpdateBranchInput = { ...rawInput };

    if (sanitized.branchName !== undefined) {
      sanitized.branchName = assertTrimmedNonEmpty(
        sanitized.branchName,
        'branchName',
        200,
      );
    }
    assertValidRadiusMeters(sanitized.radiusMeters);
    assertValidCoordinate(sanitized.latitude, 'latitude', -90, 90);
    assertValidCoordinate(sanitized.longitude, 'longitude', -180, 180);

    const latProvided = sanitized.latitude !== undefined;
    const lngProvided = sanitized.longitude !== undefined;
    if (latProvided || lngProvided) {
      const nextLat = latProvided ? sanitized.latitude : existing.latitude;
      const nextLng = lngProvided ? sanitized.longitude : existing.longitude;
      const nextHasLat = typeof nextLat === 'number';
      const nextHasLng = typeof nextLng === 'number';
      if (nextHasLat !== nextHasLng) {
        throw new BadRequestException(
          'Both latitude and longitude must be set together (or both cleared to null).',
        );
      }
      // Forward both coordinates so repository updates PostGIS center_point atomically
      sanitized.latitude = nextLat ?? null;
      sanitized.longitude = nextLng ?? null;
    }

    if (sanitized.deviceIps !== undefined) {
      sanitized.deviceIps = assertValidDeviceIps(sanitized.deviceIps);
    }
    assertValidGeofencePolygon(sanitized.geofencePolygon);

    const updated = await this.repository.updateBranch(
      tenantId,
      branchId,
      sanitized,
    );

    await this.recordAuditIfAvailable({
      tenantId,
      actorUserId,
      action: 'BRANCH_UPDATED',
      entityType: 'Branch',
      entityId: branchId,
      summaryEn: `Updated branch ${updated.branchName}`,
      summaryKh: `បានកែប្រែសាខា ${updated.branchName}`,
      beforeAfterJson: {
        before: summarizeBranchForAudit(existing),
        after: summarizeBranchForAudit(updated),
      },
    });

    return updated;
  }

  async upsertBranch(input: UpsertBranchInput): Promise<BranchRecord> {
    await this.getTenantOrFail(input.tenantId);
    const branchName = assertTrimmedNonEmpty(
      input.branchName,
      'branchName',
      200,
    );
    assertValidRadiusMeters(input.radiusMeters);
    assertValidCoordinate(input.latitude, 'latitude', -90, 90);
    assertValidCoordinate(input.longitude, 'longitude', -180, 180);

    const hasLat = typeof input.latitude === 'number';
    const hasLng = typeof input.longitude === 'number';
    if (hasLat !== hasLng) {
      throw new BadRequestException(
        'Both latitude and longitude must be provided together (or both omitted/null).',
      );
    }

    const deviceIps = assertValidDeviceIps(input.deviceIps);
    assertValidGeofencePolygon(input.geofencePolygon);

    return this.repository.upsertBranch({
      ...input,
      branchName,
      ...(deviceIps !== undefined ? { deviceIps } : {}),
    });
  }

  async listDepartments(tenantId: string): Promise<DepartmentRecord[]> {
    return this.repository.listDepartments(tenantId);
  }

  async createDepartment(
    input: CreateDepartmentInput,
  ): Promise<DepartmentRecord> {
    await this.getTenantOrFail(input.tenantId);
    const { actorUserId, ...rawInput } = input;
    const deptName = assertTrimmedNonEmpty(rawInput.deptName, 'deptName', 200);

    if (rawInput.branchId) {
      const branch = await this.repository.findBranchById(
        rawInput.tenantId,
        rawInput.branchId,
      );
      if (!branch) {
        throw new BadRequestException(
          `Branch ${rawInput.branchId} not found in active tenant.`,
        );
      }
    }

    if (rawInput.parentDeptId) {
      const parent = await this.repository.findDepartmentById(
        rawInput.tenantId,
        rawInput.parentDeptId,
      );
      if (!parent) {
        throw new BadRequestException(
          `Parent department ${rawInput.parentDeptId} not found in active tenant.`,
        );
      }
      if (
        rawInput.branchId &&
        parent.branchId &&
        parent.branchId !== rawInput.branchId
      ) {
        throw new BadRequestException(
          `Parent department ${rawInput.parentDeptId} belongs to branch ${parent.branchId}, which does not match department branch ${rawInput.branchId}.`,
        );
      }
    }

    if (rawInput.defaultRoleId) {
      await this.validateDefaultRoleAssignment(
        rawInput.tenantId,
        rawInput.defaultRoleId,
        actorUserId,
      );
    }

    const sanitizedApproverRef = sanitizeOptionalApproverRef(
      rawInput.defaultApproverRef,
    );

    const created = await this.repository.createDepartment({
      ...rawInput,
      deptName,
      ...(sanitizedApproverRef !== undefined
        ? { defaultApproverRef: sanitizedApproverRef }
        : {}),
    });

    await this.recordAuditIfAvailable({
      tenantId: input.tenantId,
      actorUserId,
      action: 'DEPARTMENT_CREATED',
      entityType: 'Department',
      entityId: created.departmentId,
      summaryEn: `Created department ${created.deptName}`,
      summaryKh: `បានបង្កើតផ្នែក ${created.deptName}`,
      beforeAfterJson: {
        before: null,
        after: summarizeDepartmentForAudit(created),
      },
    });

    return created;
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

    const { actorUserId, ...rawInput } = input;
    const sanitized: UpdateDepartmentInput = { ...rawInput };
    if (sanitized.deptName !== undefined) {
      sanitized.deptName = assertTrimmedNonEmpty(
        sanitized.deptName,
        'deptName',
        200,
      );
    }

    const nextBranchId =
      sanitized.branchId === undefined ? existing.branchId : sanitized.branchId;
    if (sanitized.branchId !== undefined && sanitized.branchId !== null) {
      const branch = await this.repository.findBranchById(
        tenantId,
        sanitized.branchId,
      );
      if (!branch) {
        throw new BadRequestException(
          `Branch ${sanitized.branchId} not found in active tenant.`,
        );
      }
    }

    const nextParentDeptId =
      sanitized.parentDeptId === undefined
        ? existing.parentDeptId
        : sanitized.parentDeptId;
    const branchChanged =
      sanitized.branchId !== undefined &&
      sanitized.branchId !== existing.branchId;

    let cachedDepartments: DepartmentRecord[] | null = null;
    const loadDepartments = async (): Promise<DepartmentRecord[]> => {
      if (!cachedDepartments) {
        cachedDepartments = await this.repository.listDepartments(tenantId);
      }
      return cachedDepartments;
    };

    if (branchChanged && nextBranchId !== null) {
      const allDepartments = await loadDepartments();
      const childrenByParent = new Map<string, DepartmentRecord[]>();
      for (const dept of allDepartments) {
        if (!dept.parentDeptId) continue;
        const list = childrenByParent.get(dept.parentDeptId) ?? [];
        list.push(dept);
        childrenByParent.set(dept.parentDeptId, list);
      }

      // Traverse all direct and transitive descendants (with cycle guard)
      const queue: DepartmentRecord[] = [
        ...(childrenByParent.get(departmentId) ?? []),
      ];
      const visitedDesc = new Set<string>([departmentId]);
      while (queue.length > 0) {
        const descendant = queue.shift()!;
        if (visitedDesc.has(descendant.departmentId)) continue;
        visitedDesc.add(descendant.departmentId);

        if (
          descendant.branchId !== null &&
          descendant.branchId !== nextBranchId
        ) {
          throw new BadRequestException(
            `Cannot move department ${departmentId} to branch ${nextBranchId}: descendant department ${descendant.departmentId} belongs to branch ${descendant.branchId}.`,
          );
        }
        const grandChildren = childrenByParent.get(descendant.departmentId);
        if (grandChildren) {
          queue.push(...grandChildren);
        }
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

    if (sanitized.defaultRoleId !== undefined && sanitized.defaultRoleId !== null) {
      await this.validateDefaultRoleAssignment(
        tenantId,
        sanitized.defaultRoleId,
        actorUserId,
      );
    }

    if (sanitized.defaultApproverRef !== undefined) {
      sanitized.defaultApproverRef = sanitizeOptionalApproverRef(
        sanitized.defaultApproverRef,
      );
    }

    const updated = await this.repository.updateDepartment(
      tenantId,
      departmentId,
      sanitized,
    );

    await this.recordAuditIfAvailable({
      tenantId,
      actorUserId,
      action: 'DEPARTMENT_UPDATED',
      entityType: 'Department',
      entityId: departmentId,
      summaryEn: `Updated department ${updated.deptName}`,
      summaryKh: `បានកែប្រែផ្នែក ${updated.deptName}`,
      beforeAfterJson: {
        before: summarizeDepartmentForAudit(existing),
        after: summarizeDepartmentForAudit(updated),
      },
    });

    return updated;
  }
}
