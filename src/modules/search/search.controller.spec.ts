import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { HEADERS_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { ALLOW_AUTHENTICATED_KEY } from '../../common/decorators';
import {
  SearchGroupDto,
  SearchItemDto,
  SearchQueryDto,
  SearchResponseDto,
} from './api/dto/search.dto';
import { SearchController, parseSearchTypesCsv } from './api/search.controller';
import type { SearchService } from './services/search.service';

const SWAGGER_PROPS_ARRAY = 'swagger/apiModelPropertiesArray';
const SWAGGER_PROP_PREFIX = 'swagger/apiModelProperties';

function collectSwaggerPropertyTypes(
  dtoClass: new () => object,
): Array<{ field: string; type: unknown }> {
  const keys =
    (Reflect.getMetadata(SWAGGER_PROPS_ARRAY, dtoClass.prototype) as
      | string[]
      | undefined) ?? [];
  return keys.map((rawKey) => {
    const field = rawKey.replace(/^:/, '');
    const meta = Reflect.getMetadata(
      SWAGGER_PROP_PREFIX,
      dtoClass.prototype,
      field,
    ) as { type?: unknown } | undefined;
    return { field, type: meta?.type };
  });
}

describe('SearchController', () => {
  it('declares @AllowAuthenticated(), Cache-Control: no-store, X-Content-Type-Options: nosniff, and @Throttle(60/60s)', () => {
    const handler = SearchController.prototype.search;
    expect(Reflect.getMetadata(ALLOW_AUTHENTICATED_KEY, handler)).toBe(true);

    const headers = Reflect.getMetadata(HEADERS_METADATA, handler) as
      | Array<{ name: string; value: string }>
      | undefined;
    expect(headers).toEqual(
      expect.arrayContaining([
        { name: 'Cache-Control', value: 'no-store' },
        { name: 'X-Content-Type-Options', value: 'nosniff' },
      ]),
    );

    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(60);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60000);
  });

  it('declares explicit non-Object Swagger DTO types across all search DTOs', () => {
    for (const dto of [
      SearchQueryDto,
      SearchItemDto,
      SearchGroupDto,
      SearchResponseDto,
    ]) {
      const props = collectSwaggerPropertyTypes(dto);
      expect(props.length).toBeGreaterThan(0);
      for (const prop of props) {
        expect(prop.type).toBeDefined();
        expect(prop.type).not.toBe(Object);
      }
    }
  });

  it('rejects missing or blank tenant context with ForbiddenException', async () => {
    const search = vi.fn();
    const controller = new SearchController({ search } as unknown as SearchService);

    for (const badTenant of [null, '', '   ']) {
      await expect(
        controller.search(
          badTenant,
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
    }
    expect(search).not.toHaveBeenCalled();
  });

  it('rejects missing userId, tenant mismatch, or RBAC actor mismatch with ForbiddenException', async () => {
    const search = vi.fn();
    const controller = new SearchController({ search } as unknown as SearchService);

    await expect(
      controller.search(
        'tenant-1',
        undefined,
        {},
        { q: 'Sophea' },
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.search(
        'tenant-1',
        {
          userId: 'user-1',
          email: 'u@nexhr.io',
          tenantId: 'tenant-OTHER',
          roleKeys: ['EMPLOYEE'],
          tokenVersion: 1,
          sessionId: 'sess-1',
        },
        {},
        { q: 'Sophea' },
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      controller.search(
        'tenant-1',
        {
          userId: 'user-1',
          email: 'u@nexhr.io',
          tenantId: 'tenant-1',
          roleKeys: ['EMPLOYEE'],
          tokenVersion: 1,
          sessionId: 'sess-1',
        },
        {
          rbacContext: {
            effectiveScope: 'SELF',
            actorUserId: 'spoofed-user-2',
            actorEmployeeId: 'emp-2',
            actorBranchId: 'br-2',
            actorDepartmentId: 'dp-2',
          },
        },
        { q: 'Sophea' },
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(search).not.toHaveBeenCalled();
  });

  it('enforces strict CSV entity allowlist (allows blind-safe candidates; rejects payslips, leave, commas-only, >200 chars, and caps error reflection)', () => {
    expect(() => parseSearchTypesCsv('employees,payslips')).toThrow(
      BadRequestException,
    );
    expect(() => parseSearchTypesCsv('leave')).toThrow(BadRequestException);
    expect(() => parseSearchTypesCsv('   , , , ')).toThrow(BadRequestException);
    expect(() => parseSearchTypesCsv('a'.repeat(201))).toThrow(
      BadRequestException,
    );

    expect(parseSearchTypesCsv(undefined)).toBeUndefined();
    expect(parseSearchTypesCsv('   ')).toBeUndefined();
    expect(
      parseSearchTypesCsv('employees, jobs, candidates, employees'),
    ).toEqual(['employees', 'jobs', 'candidates']);

    try {
      parseSearchTypesCsv(
        'bad1,bad2,bad3,bad4,bad5,bad6,bad7',
      );
      expect.unreachable('Expected BadRequestException');
    } catch (err) {
      expect(err).toBeInstanceOf(BadRequestException);
      const msg = (err as BadRequestException).message;
      expect(msg).toContain('(+2 more)');
      expect(msg).not.toContain('bad6');
    }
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

  it('rejects out-of-range or non-integer limitPerType', async () => {
    const search = vi.fn();
    const controller = new SearchController({ search } as unknown as SearchService);

    for (const badLimit of [0, -1, 11, 25, 3.5]) {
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
          { q: 'Sophea', limitPerType: badLimit },
        ),
      ).rejects.toThrow(BadRequestException);
    }
    expect(search).not.toHaveBeenCalled();
  });
});
