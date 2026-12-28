import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DynamicRbacEngineService } from '../auth-iam/services/sub-modules/dynamic-rbac-engine.service';
import type {
  ISearchRepository,
  SearchGroupRecord,
} from './data-access/interfaces/search.repository.interface';
import { SearchService } from './services/search.service';

function makeDecision(
  allowed: boolean,
  effectiveScope: 'SELF' | 'GROUP' | 'BRANCH' | 'TENANT' | null,
) {
  return {
    allowed,
    effectiveScope,
    roleVersion: 1,
    decisionCode: allowed ? ('ALLOWED' as const) : ('DENIED_NO_MATCHING_GRANT' as const),
    matchedAllowGrantIds: [],
    matchedDenyGrantIds: [],
    evaluatedRoles: [],
  };
}

describe('SearchService', () => {
  it('normalizes bilingual Khmer query and returns authorized groups with hrefs', async () => {
    const mockGroups: SearchGroupRecord[] = [
      {
        entityType: 'employees',
        totalEstimate: 1,
        items: [
          {
            id: 'emp-1',
            title: 'Sophea Chan',
            subtitle: 'EMP-001 · ចាន់ សុភា',
            badge: 'ACTIVE',
          },
        ],
      },
      {
        entityType: 'jobs',
        totalEstimate: 2,
        items: [
          {
            id: 'job-1',
            title: 'Line Supervisor',
            subtitle: 'Headcount: 2',
            badge: 'OPEN',
          },
        ],
      },
    ];

    const searchByTypes = vi.fn().mockResolvedValue(mockGroups);
    const repo: ISearchRepository = { searchByTypes };
    const evaluatePermission = vi.fn().mockImplementation(async (req) => {
      if (req.permissionTarget === 'core-hr:employees:read') {
        return makeDecision(true, 'TENANT');
      }
      if (req.permissionTarget === 'recruitment:jobs:read') {
        return makeDecision(true, 'TENANT');
      }
      return makeDecision(false, null);
    });
    const dynamicRbac = { evaluatePermission } as unknown as DynamicRbacEngineService;

    const service = new SearchService(repo, dynamicRbac);
    const result = await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'branch-1',
      actorDepartmentId: 'dept-1',
      query: '  សុ\u200Bភា   Chan ',
    });

    expect(result.query).toBe('  សុ\u200Bភា   Chan ');
    expect(result.normalizedQuery).toBe('សុភា Chan');
    expect(result.tookMs).toBeGreaterThanOrEqual(0);
    expect(searchByTypes).toHaveBeenCalledTimes(1);
    expect(searchByTypes).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      query: 'សុភា Chan',
      targets: [
        expect.objectContaining({ entityType: 'employees' }),
        expect.objectContaining({ entityType: 'jobs' }),
      ],
      limitPerType: 5,
    });
    expect(result.groups).toEqual([
      {
        entityType: 'employees',
        totalEstimate: 1,
        items: [
          {
            id: 'emp-1',
            title: 'Sophea Chan',
            subtitle: 'EMP-001 · ចាន់ សុភា',
            href: '/employees?employeeId=emp-1',
            badge: 'ACTIVE',
          },
        ],
      },
      {
        entityType: 'jobs',
        totalEstimate: 2,
        items: [
          {
            id: 'job-1',
            title: 'Line Supervisor',
            subtitle: 'Headcount: 2',
            href: '/recruitment?jobId=job-1',
            badge: 'OPEN',
          },
        ],
      },
    ]);
  });

  it('rejects query shorter than 2 characters after normalization', async () => {
    const repo: ISearchRepository = { searchByTypes: vi.fn() };
    const dynamicRbac = {
      evaluatePermission: vi.fn(),
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    await expect(
      service.search({
        tenantId: 'tenant-1',
        actorUserId: 'user-1',
        actorEmployeeId: null,
        actorBranchId: null,
        actorDepartmentId: null,
        query: ' \u200Ba\u200C ',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects query longer than 120 characters after normalization', async () => {
    const repo: ISearchRepository = { searchByTypes: vi.fn() };
    const dynamicRbac = {
      evaluatePermission: vi.fn(),
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    await expect(
      service.search({
        tenantId: 'tenant-1',
        actorUserId: 'user-1',
        actorEmployeeId: null,
        actorBranchId: null,
        actorDepartmentId: null,
        query: 'x'.repeat(121),
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('fails closed for BRANCH or GROUP scoped grants missing binding and skips repository call when nothing is authorized', async () => {
    const searchByTypes = vi.fn();
    const repo: ISearchRepository = { searchByTypes };
    const evaluatePermission = vi.fn().mockImplementation(async (req) => {
      if (req.permissionTarget === 'core-hr:branches:read') {
        return makeDecision(true, 'BRANCH');
      }
      if (req.permissionTarget === 'core-hr:departments:read') {
        return makeDecision(true, 'GROUP');
      }
      return makeDecision(false, null);
    });
    const dynamicRbac = { evaluatePermission } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    const result = await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      actorEmployeeId: null,
      actorBranchId: null,
      actorDepartmentId: null,
      query: 'Phnom Penh',
      types: ['branches', 'departments'],
    });

    expect(searchByTypes).not.toHaveBeenCalled();
    expect(result.groups).toEqual([]);
  });

  it('clamps limitPerType to max 10 and passes Sensitive requirement for audit_logs', async () => {
    const searchByTypes = vi.fn().mockResolvedValue([]);
    const repo: ISearchRepository = { searchByTypes };
    const evaluatePermission = vi.fn().mockResolvedValue(makeDecision(true, 'TENANT'));
    const dynamicRbac = { evaluatePermission } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'PAYROLL',
      types: ['audit_logs'],
      limitPerType: 99,
    });

    expect(evaluatePermission).toHaveBeenCalledWith(
      expect.objectContaining({
        permissionTarget: 'audit:worm:read',
        requestedScope: 'TENANT',
        fieldSensitivity: 'Sensitive',
      }),
    );
    expect(searchByTypes).toHaveBeenCalledWith(
      expect.objectContaining({ limitPerType: 10 }),
    );
  });

  it('defaults non-finite limitPerType safely to 5', async () => {
    const searchByTypes = vi.fn().mockResolvedValue([]);
    const repo: ISearchRepository = { searchByTypes };
    const evaluatePermission = vi
      .fn()
      .mockResolvedValue(makeDecision(true, 'TENANT'));
    const dynamicRbac = {
      evaluatePermission,
    } as unknown as DynamicRbacEngineService;
    const service = new SearchService(repo, dynamicRbac);

    await service.search({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'Sophea',
      types: ['employees'],
      limitPerType: Number.NaN,
    });

    expect(searchByTypes).toHaveBeenCalledWith(
      expect.objectContaining({ limitPerType: 5 }),
    );
  });
});
