import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { ALLOW_AUTHENTICATED_KEY } from '../../common/decorators';
import { SearchController, parseSearchTypesCsv } from './api/search.controller';
import type { SearchService } from './services/search.service';

describe('SearchController', () => {
  it('declares @AllowAuthenticated() metadata on search handler', () => {
    const allowAuth = Reflect.getMetadata(
      ALLOW_AUTHENTICATED_KEY,
      SearchController.prototype.search,
    );
    expect(allowAuth).toBe(true);
  });

  it('rejects missing tenant context with ForbiddenException', async () => {
    const search = vi.fn();
    const controller = new SearchController({ search } as unknown as SearchService);

    await expect(
      controller.search(
        null,
        {
          userId: 'user-1',
          email: 'u@nexhr.io',
          tenantId: null,
          roleKeys: ['EMPLOYEE'],
          tokenVersion: 1,
          sessionId: 'sess-1',
        },
        {},
        { q: 'Sophea' },
      ),
    ).rejects.toThrow(ForbiddenException);
    expect(search).not.toHaveBeenCalled();
  });

  it('rejects invalid entity types in CSV allowlist', () => {
    expect(() => parseSearchTypesCsv('employees,candidates')).toThrow(
      BadRequestException,
    );
    expect(parseSearchTypesCsv('employees, jobs, employees')).toEqual([
      'employees',
      'jobs',
    ]);
  });

  it('delegates valid search requests with RBAC actor context', async () => {
    const expected = {
      query: 'Sophea',
      normalizedQuery: 'Sophea',
      groups: [],
      tookMs: 3,
    };
    const search = vi.fn().mockResolvedValue(expected);
    const controller = new SearchController({ search } as unknown as SearchService);

    const result = await controller.search(
      'tenant-1',
      {
        userId: 'user-1',
        email: 'u@nexhr.io',
        tenantId: 'tenant-1',
        roleKeys: ['HR_ADMIN'],
        tokenVersion: 1,
        sessionId: 'sess-1',
      },
      {
        rbacContext: {
          effectiveScope: 'SELF',
          actorUserId: 'user-1',
          actorEmployeeId: 'emp-1',
          actorBranchId: 'br-1',
          actorDepartmentId: 'dp-1',
        },
      },
      {
        q: 'Sophea',
        types: 'employees,departments',
        limitPerType: 7,
      },
    );

    expect(result).toEqual(expected);
    expect(search).toHaveBeenCalledWith({
      tenantId: 'tenant-1',
      actorUserId: 'user-1',
      actorEmployeeId: 'emp-1',
      actorBranchId: 'br-1',
      actorDepartmentId: 'dp-1',
      query: 'Sophea',
      types: ['employees', 'departments'],
      limitPerType: 7,
    });
  });

  it('rejects out-of-range limitPerType', async () => {
    const search = vi.fn();
    const controller = new SearchController({ search } as unknown as SearchService);

    await expect(
      controller.search(
        'tenant-1',
        {
          userId: 'user-1',
          email: 'u@nexhr.io',
          tenantId: 'tenant-1',
          roleKeys: ['HR_ADMIN'],
          tokenVersion: 1,
          sessionId: 'sess-1',
        },
        {},
        { q: 'Sophea', limitPerType: 25 },
      ),
    ).rejects.toThrow(BadRequestException);
    expect(search).not.toHaveBeenCalled();
  });
});
