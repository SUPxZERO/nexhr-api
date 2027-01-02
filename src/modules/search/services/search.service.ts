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
const MAX_RAW_QUERY_LENGTH = 256;
const DEFAULT_LIMIT_PER_TYPE = 5;
const MAX_LIMIT_PER_TYPE = 10;
const MAX_SNIPPET_LENGTH = 160;

// eslint-disable-next-line no-control-regex
const NON_WHITESPACE_CONTROL_CHARS_RE = /[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
// eslint-disable-next-line no-control-regex
const ALL_CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;
const EMAIL_PII_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE_PII_RE =
  /(?<![A-Za-z0-9_-])(?:\+\d{1,3}[\s.-]?(?:\d[\s.-]?){7,13}|0\d{1,2}[\s.-]\d{3}[\s.-]\d{3,4})(?![A-Za-z0-9_-])/g;
const SECRET_OR_ENVELOPE_RE =
  /(?:Bearer\s+[A-Za-z0-9._~+/=-]+|v[12]:[A-Za-z0-9+/=]{16,}:[A-Za-z0-9+/=]{16,}:[A-Za-z0-9+/=]{8,}|(?:postgres|postgresql|redis|rediss):\/\/[^\s]+)/gi;

const SCOPE_TIER_ORDER: Readonly<Record<SearchScopeTier, number>> = {
  SELF: 1,
  GROUP: 2,
  BRANCH: 3,
  TENANT: 4,
};

function isValidSearchScopeTier(scope: unknown): scope is SearchScopeTier {
  return (
    typeof scope === 'string' &&
    Object.prototype.hasOwnProperty.call(SCOPE_TIER_ORDER, scope)
  );
}

function normalizeOptionalBinding(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Strips control characters, caps snippet length, and (for free-text audit
 * summaries) redacts embedded emails, phone numbers, credentials, and
 * `v1:`/`v2:` encrypted PII envelopes so omnibox previews never leak PII.
 */
export function sanitizeSearchSnippet(
  value: string | undefined,
  options: { redactPii?: boolean } = {},
): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  let clean = value.replace(ALL_CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) {
    return undefined;
  }
  if (options.redactPii) {
    clean = clean
      .replace(SECRET_OR_ENVELOPE_RE, '[REDACTED]')
      .replace(EMAIL_PII_RE, '[REDACTED_EMAIL]')
      .replace(PHONE_PII_RE, '[REDACTED_PHONE]');
  }
  if (clean.length > MAX_SNIPPET_LENGTH) {
    return `${clean.slice(0, MAX_SNIPPET_LENGTH - 1)}…`;
  }
  return clean;
}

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
  candidates: {
    permissionTarget: PERMISSIONS.RECRUITMENT_CANDIDATES_READ,
    requestedScope: 'GROUP',
    buildHref: (id) => `/recruitment?applicationId=${encodeURIComponent(id)}`,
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
    if (typeof params.query !== 'string') {
      throw new BadRequestException('Search query "q" must be a string.');
    }
    const rawQuery = params.query;
    if (rawQuery.includes('\u0000')) {
      throw new BadRequestException(
        'Search query "q" must not contain null bytes.',
      );
    }
    if (rawQuery.length > MAX_RAW_QUERY_LENGTH) {
      throw new BadRequestException(
        `Search query "q" must not exceed ${MAX_QUERY_LENGTH} characters.`,
      );
    }

    const sanitizedRaw = rawQuery.replace(NON_WHITESPACE_CONTROL_CHARS_RE, '');
    const normalizedQuery = normalizeBilingualQuery(sanitizedRaw);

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

    const tenantId = normalizeOptionalBinding(params.tenantId);
    const actorUserId = normalizeOptionalBinding(params.actorUserId);
    const actorEmployeeId = normalizeOptionalBinding(params.actorEmployeeId);
    const actorBranchId = normalizeOptionalBinding(params.actorBranchId);
    const actorDepartmentId = normalizeOptionalBinding(params.actorDepartmentId);

    if (!tenantId || !actorUserId) {
      throw new BadRequestException(
        'Valid tenant and actor context are required for global search.',
      );
    }

    const rawLimit =
      typeof params.limitPerType === 'number' &&
      Number.isFinite(params.limitPerType)
        ? Math.trunc(params.limitPerType)
        : DEFAULT_LIMIT_PER_TYPE;
    const limitPerType = Math.min(Math.max(rawLimit, 1), MAX_LIMIT_PER_TYPE);

    const hasExplicitTypes =
      Array.isArray(params.types) && params.types.length > 0;
    const requestedTypes = hasExplicitTypes
      ? Array.from(
          new Set(
            params.types!.filter((t): t is SearchEntityType =>
              Object.prototype.hasOwnProperty.call(ENTITY_PERMISSION_RULES, t),
            ),
          ),
        )
      : [...SEARCH_ENTITY_TYPES];

    // Zero-audit pre-filter for default omnibox fan-out on Sensitive entities
    // (e.g., audit_logs): avoids flooding WORM permission-denial logs on every
    // Ctrl+K keystroke from EMPLOYEE/BRANCH_MANAGER users without explicit
    // non-wildcard grants, while explicit `types=audit_logs` probes still hit
    // evaluatePermission() directly so unauthorized probing is WORM-audited.
    let explicitNonWildcardPerms: ReadonlySet<string> | null = null;
    if (
      !hasExplicitTypes &&
      requestedTypes.some(
        (t) => ENTITY_PERMISSION_RULES[t].fieldSensitivity === 'Sensitive',
      ) &&
      typeof this.dynamicRbac.getEffectivePermissions === 'function'
    ) {
      const effective = await this.dynamicRbac.getEffectivePermissions(
        tenantId,
        actorUserId,
      );
      explicitNonWildcardPerms = new Set(
        (effective?.permissions ?? []).filter((perm) => !perm.includes('*')),
      );
    }

    const decisions = await Promise.all(
      requestedTypes.map(async (entityType) => {
        const rule = ENTITY_PERMISSION_RULES[entityType];
        if (
          !hasExplicitTypes &&
          rule.fieldSensitivity === 'Sensitive' &&
          explicitNonWildcardPerms !== null &&
          !explicitNonWildcardPerms.has(rule.permissionTarget)
        ) {
          return { entityType, decision: null };
        }

        const decision = await this.dynamicRbac.evaluatePermission({
          tenantId,
          userId: actorUserId,
          permissionTarget: rule.permissionTarget,
          requestedScope: rule.requestedScope,
          fieldSensitivity: rule.fieldSensitivity,
          context: {
            actorEmployeeId,
            branchId: actorBranchId,
            departmentId: actorDepartmentId,
          },
        });
        return { entityType, decision };
      }),
    );

    const authorizedTargets: SearchAuthorizedTarget[] = [];
    for (const { entityType, decision } of decisions) {
      if (!decision?.allowed || !isValidSearchScopeTier(decision.effectiveScope)) {
        continue;
      }

      const rule = ENTITY_PERMISSION_RULES[entityType];
      const scope = decision.effectiveScope;
      // Defense-in-depth: never allow an effective scope weaker than the entity's minimum tier
      if (SCOPE_TIER_ORDER[scope] < SCOPE_TIER_ORDER[rule.requestedScope]) {
        continue;
      }

      // Fail closed when scoped actor lacks required organizational binding
      if (scope === 'BRANCH' && !actorBranchId) {
        continue;
      }
      if (scope === 'GROUP' && !actorDepartmentId) {
        continue;
      }
      if (scope === 'SELF' && !actorEmployeeId && !actorUserId) {
        continue;
      }

      authorizedTargets.push({
        entityType,
        scope: {
          effectiveScope: scope,
          actorUserId,
          actorEmployeeId,
          actorBranchId,
          actorDepartmentId,
        },
      });
    }

    const rawGroups =
      authorizedTargets.length > 0
        ? await this.searchRepo.searchByTypes({
            tenantId,
            query: normalizedQuery,
            targets: authorizedTargets,
            limitPerType,
          })
        : [];

    const groups: GlobalSearchGroup[] = rawGroups.map((group) => {
      const rule = ENTITY_PERMISSION_RULES[group.entityType];
      const redactAuditPii = group.entityType === 'audit_logs';
      return {
        entityType: group.entityType,
        totalEstimate: group.totalEstimate,
        items: group.items.map((item) => {
          const safeTitle =
            sanitizeSearchSnippet(item.title, { redactPii: redactAuditPii }) ??
            item.id;
          const safeSubtitle = sanitizeSearchSnippet(item.subtitle, {
            redactPii: redactAuditPii,
          });
          const safeBadge = sanitizeSearchSnippet(item.badge);
          return {
            id: item.id,
            title: safeTitle,
            ...(safeSubtitle !== undefined ? { subtitle: safeSubtitle } : {}),
            href: rule.buildHref(item.id),
            ...(safeBadge !== undefined ? { badge: safeBadge } : {}),
          };
        }),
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
