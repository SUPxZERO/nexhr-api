export const SEARCH_REPOSITORY = Symbol('SEARCH_REPOSITORY');

export const SEARCH_ENTITY_TYPES = [
  'employees',
  'branches',
  'departments',
  'jobs',
  'candidates',
  'devices',
  'payroll_cycles',
  'snapshots',
  'audit_logs',
] as const;

export type SearchEntityType = (typeof SEARCH_ENTITY_TYPES)[number];

export type SearchScopeTier = 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT';

export interface SearchScopeFilter {
  effectiveScope: SearchScopeTier;
  actorUserId: string;
  actorEmployeeId: string | null;
  actorBranchId: string | null;
  actorDepartmentId: string | null;
}

export interface SearchAuthorizedTarget {
  entityType: SearchEntityType;
  scope: SearchScopeFilter;
}

export interface SearchItemRecord {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
}

export interface SearchGroupRecord {
  entityType: SearchEntityType;
  totalEstimate: number;
  items: SearchItemRecord[];
}

export interface ISearchRepository {
  searchByTypes(params: {
    tenantId: string;
    query: string;
    targets: SearchAuthorizedTarget[];
    limitPerType: number;
  }): Promise<SearchGroupRecord[]>;
}
