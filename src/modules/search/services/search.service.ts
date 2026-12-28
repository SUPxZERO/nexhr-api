import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { PERMISSIONS } from '../../../common/constants/permissions.catalog';
import { normalizeBilingualQuery } from '../../../common/utils/bilingual-search.util';
import { DynamicRbacEngineService } from '../../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import {
  SEARCH_ENTITY_TYPES,
  SEARCH_REPOSITORY,
  type ISearchRepository,
  type SearchAuthorizedTarget,
  type SearchEntityType,
  type SearchScopeTier,
} from '../data-access/interfaces/search.repository.interface';

const MIN_QUERY_LENGTH = 2;
const MAX_QUERY_LENGTH = 120;
const DEFAULT_LIMIT_PER_TYPE = 5;
const MAX_LIMIT_PER_TYPE = 10;

interface EntityPermissionRule {
  permissionTarget: string;
  requestedScope: SearchScopeTier;
  fieldSensitivity?: 'Basic' | 'Personal' | 'Sensitive';
  buildHref: (id: string) => string;
}

const ENTITY_PERMISSION_RULES: Readonly<
  Record<SearchEntityType, EntityPermissionRule>
> = {
  employees: {
    permissionTarget: PERMISSIONS.CORE_HR_EMPLOYEES_READ,
    requestedScope: 'SELF',
    fieldSensitivity: 'Personal',
    buildHref: (id) => `/employees?employeeId=${encodeURIComponent(id)}`,
  },
  branches: {
    permissionTarget: PERMISSIONS.CORE_HR_BRANCHES_READ,
    requestedScope: 'BRANCH',
    buildHref: (id) => `/settings?tab=branches&branchId=${encodeURIComponent(id)}`,
  },
  departments: {
    permissionTarget: PERMISSIONS.CORE_HR_DEPARTMENTS_READ,
    requestedScope: 'GROUP',
    buildHref: (id) =>
      `/settings?tab=departments&departmentId=${encodeURIComponent(id)}`,
  },
  jobs: {
    permissionTarget: PERMISSIONS.RECRUITMENT_JOBS_READ,
    requestedScope: 'GROUP',
    buildHref: (id) => `/recruitment?jobId=${encodeURIComponent(id)}`,
  },
  devices: {
    permissionTarget: PERMISSIONS.INTEGRATIONS_DEVICES_READ,
    requestedScope: 'BRANCH',
    buildHref: (id) =>
      `/attendance?tab=devices&deviceId=${encodeURIComponent(id)}`,
  },
  payroll_cycles: {
    permissionTarget: PERMISSIONS.PAYROLL_CYCLES_READ,
    requestedScope: 'BRANCH',
    buildHref: (id) => `/payroll?cycleId=${encodeURIComponent(id)}`,
  },
  snapshots: {
    permissionTarget: PERMISSIONS.CONFIG_SNAPSHOTS_READ,
    requestedScope: 'TENANT',
    buildHref: (id) =>
      `/settings?tab=snapshots&snapshotId=${encodeURIComponent(id)}`,
  },
  audit_logs: {
    permissionTarget: PERMISSIONS.AUDIT_WORM_READ,
    requestedScope: 'TENANT',
    fieldSensitivity: 'Sensitive',
    buildHref: (id) => `/settings?tab=audit&auditId=${encodeURIComponent(id)}`,
  },
};

export interface GlobalSearchParams {
  tenantId: string;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
  query: string;
  types?: SearchEntityType[];
  limitPerType?: number;
}

export interface GlobalSearchItem {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  badge?: string;
}

export interface GlobalSearchGroup {
  entityType: SearchEntityType;
  totalEstimate: number;
  items: GlobalSearchItem[];
}

export interface GlobalSearchResult {
  query: string;
  normalizedQuery: string;
  groups: GlobalSearchGroup[];
  tookMs: number;
}

@Injectable()
export class SearchService {
  constructor(
    @Inject(SEARCH_REPOSITORY)
    private readonly searchRepo: ISearchRepository,
    private readonly dynamicRbac: DynamicRbacEngineService,
  ) {}

  async search(params: GlobalSearchParams): Promise<GlobalSearchResult> {
    const startedAt = Date.now();
    const rawQuery = params.query ?? '';
    const normalizedQuery = normalizeBilingualQuery(rawQuery);

    if (!normalizedQuery || normalizedQuery.length < MIN_QUERY_LENGTH) {
      throw new BadRequestException(
        `Search query "q" must contain at least ${MIN_QUERY_LENGTH} characters after normalization.`,
      );
    }
    if (normalizedQuery.length > MAX_QUERY_LENGTH) {
      throw new BadRequestException(
        `Search query "q" must not exceed ${MAX_QUERY_LENGTH} characters.`,
      );
    }

    const rawLimit =
      typeof params.limitPerType === 'number' &&
      Number.isFinite(params.limitPerType)
        ? Math.trunc(params.limitPerType)
        : DEFAULT_LIMIT_PER_TYPE;
    const limitPerType = Math.min(Math.max(rawLimit, 1), MAX_LIMIT_PER_TYPE);

    const requestedTypes =
      params.types && params.types.length > 0
        ? Array.from(new Set(params.types))
        : [...SEARCH_ENTITY_TYPES];

    const decisions = await Promise.all(
      requestedTypes.map(async (entityType) => {
        const rule = ENTITY_PERMISSION_RULES[entityType];
        const decision = await this.dynamicRbac.evaluatePermission({
          tenantId: params.tenantId,
          userId: params.actorUserId,
          permissionTarget: rule.permissionTarget,
          requestedScope: rule.requestedScope,
          fieldSensitivity: rule.fieldSensitivity,
          context: {
            actorEmployeeId: params.actorEmployeeId,
            branchId: params.actorBranchId,
            departmentId: params.actorDepartmentId,
          },
        });
        return { entityType, decision };
      }),
    );

    const authorizedTargets: SearchAuthorizedTarget[] = [];
    for (const { entityType, decision } of decisions) {
      if (!decision.allowed || !decision.effectiveScope) {
        continue;
      }

      const scope = decision.effectiveScope;
      // Fail closed when scoped actor lacks binding
      if (scope === 'BRANCH' && !params.actorBranchId) {
        continue;
      }
      if (scope === 'GROUP' && !params.actorDepartmentId) {
        continue;
      }
      if (
        entityType === 'employees' &&
        scope === 'SELF' &&
        !params.actorEmployeeId &&
        !params.actorUserId
      ) {
        continue;
      }

      authorizedTargets.push({
        entityType,
        scope: {
          effectiveScope: scope,
          actorUserId: params.actorUserId,
          actorEmployeeId: params.actorEmployeeId,
          actorBranchId: params.actorBranchId,
          actorDepartmentId: params.actorDepartmentId,
        },
      });
    }

    const rawGroups =
      authorizedTargets.length > 0
        ? await this.searchRepo.searchByTypes({
            tenantId: params.tenantId,
            query: normalizedQuery,
            targets: authorizedTargets,
            limitPerType,
          })
        : [];

    const groups: GlobalSearchGroup[] = rawGroups.map((group) => {
      const rule = ENTITY_PERMISSION_RULES[group.entityType];
      return {
        entityType: group.entityType,
        totalEstimate: group.totalEstimate,
        items: group.items.map((item) => ({
          id: item.id,
          title: item.title,
          ...(item.subtitle !== undefined ? { subtitle: item.subtitle } : {}),
          href: rule.buildHref(item.id),
          ...(item.badge !== undefined ? { badge: item.badge } : {}),
        })),
      };
    });

    return {
      query: rawQuery,
      normalizedQuery,
      groups,
      tookMs: Math.max(0, Date.now() - startedAt),
    };
  }
}
